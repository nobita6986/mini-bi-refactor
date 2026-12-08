-- =============================================================================
-- PR #87 UAT Hotfix Round 4:
--   1. Shared Verified Account Link Conflict Guard
--      (worker_identity__internal_check_account_link_conflicts)
--   2. Harden worker_identity_reconcile_legacy_hold (pre-mutation + pre-close
--      account link conflict guard + USE_EXISTING provenance over all episodes)
--      & worker_identity__internal_auto_link_worker_account_entry
--   3. Batch Auto-Merge RPC (worker_identity_auto_merge_legacy_holds)
--   4. Owner Alignment & Fail-Closed Security / ACL Postcheck
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Shared Verified Account Link Conflict Guard
-- =============================================================================

create or replace function public.worker_identity__internal_check_account_link_conflicts(
  p_cccd_12 text,
  p_target_worker_id uuid,
  p_entry_ids uuid[] default '{}'::uuid[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cccd text := coalesce(
    public.worker_identity_normalize_cccd_12(p_cccd_12),
    nullif(pg_catalog.btrim(coalesce(p_cccd_12, '')), '')
  );
  v_target_worker_id uuid := case
    when p_target_worker_id is not null then coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(p_target_worker_id),
      p_target_worker_id
    )
    else null
  end;
  v_entry_ids uuid[] := coalesce(p_entry_ids, '{}'::uuid[]);
  v_account_ids uuid[];
  v_wa public.worker_accounts%rowtype;
  v_wa_canonical_worker_id uuid;
  v_conflicting_worker_ids uuid[] := '{}'::uuid[];
  v_conflicting_entry_ids uuid[] := '{}'::uuid[];
  v_review_candidates uuid[] := '{}'::uuid[];
begin
  select coalesce(
           pg_catalog.array_agg(distinct wa.worker_account_id order by wa.worker_account_id asc),
           '{}'::uuid[]
         )
    into v_account_ids
    from public.worker_accounts wa
   where (v_cccd is not null and wa.cccd_normalized = v_cccd)
      or (v_target_worker_id is not null and wa.worker_id = v_target_worker_id)
      or exists (
        select 1
          from public.worker_account_entry_links l
         where l.worker_account_id = wa.worker_account_id
           and l.link_state = 'VERIFIED'
           and l.entry_id = any(v_entry_ids)
      );

  if coalesce(pg_catalog.cardinality(v_account_ids), 0) = 0 then
    return pg_catalog.jsonb_build_object(
      'has_conflict', false,
      'reason', null,
      'worker_account_id', null,
      'conflicting_worker_ids', '[]'::jsonb,
      'conflicting_entry_ids', '[]'::jsonb
    );
  end if;

  if pg_catalog.cardinality(v_account_ids) > 1 then
    select coalesce(pg_catalog.array_agg(distinct cw order by cw asc), '{}'::uuid[])
      into v_conflicting_worker_ids
      from (
        select coalesce(
                 public.worker_identity__internal_resolve_canonical_worker_id(wa.worker_id),
                 wa.worker_id
               ) as cw
          from public.worker_accounts wa
         where wa.worker_account_id = any(v_account_ids)
           and wa.worker_id is not null
      ) sub
     where v_target_worker_id is null or cw is distinct from v_target_worker_id;

    select coalesce(pg_catalog.array_agg(distinct l.entry_id order by l.entry_id asc), '{}'::uuid[])
      into v_conflicting_entry_ids
      from public.worker_account_entry_links l
     where l.worker_account_id = any(v_account_ids)
       and l.link_state = 'VERIFIED'
       and l.entry_id = any(v_entry_ids);

    return pg_catalog.jsonb_build_object(
      'has_conflict', true,
      'reason', 'MULTIPLE_WORKER_ACCOUNTS',
      'worker_account_id', null,
      'conflicting_worker_ids', pg_catalog.to_jsonb(v_conflicting_worker_ids),
      'conflicting_entry_ids', pg_catalog.to_jsonb(v_conflicting_entry_ids)
    );
  end if;

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.worker_account_id = v_account_ids[1];

  if v_wa.cccd_normalized is distinct from v_cccd then
    if v_wa.worker_id is not null then
      v_wa_canonical_worker_id := coalesce(
        public.worker_identity__internal_resolve_canonical_worker_id(v_wa.worker_id),
        v_wa.worker_id
      );
      if v_target_worker_id is null or v_wa_canonical_worker_id is distinct from v_target_worker_id then
        v_conflicting_worker_ids := array[v_wa_canonical_worker_id];
      end if;
    end if;

    return pg_catalog.jsonb_build_object(
      'has_conflict', true,
      'reason', 'ACCOUNT_CCCD_MISMATCH',
      'worker_account_id', v_wa.worker_account_id,
      'conflicting_worker_ids', pg_catalog.to_jsonb(v_conflicting_worker_ids),
      'conflicting_entry_ids', '[]'::jsonb
    );
  end if;

  if v_wa.worker_id is not null then
    v_wa_canonical_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(v_wa.worker_id),
      v_wa.worker_id
    );
    if v_target_worker_id is null or v_wa_canonical_worker_id is distinct from v_target_worker_id then
      return pg_catalog.jsonb_build_object(
        'has_conflict', true,
        'reason', 'ACCOUNT_OWNED_BY_OTHER_PROFILE',
        'worker_account_id', v_wa.worker_account_id,
        'conflicting_worker_ids', pg_catalog.jsonb_build_array(v_wa_canonical_worker_id),
        'conflicting_entry_ids', '[]'::jsonb
      );
    end if;
  end if;

  select coalesce(pg_catalog.array_agg(distinct sub.cw order by sub.cw asc), '{}'::uuid[]),
         coalesce(pg_catalog.array_agg(distinct sub.entry_id order by sub.entry_id asc), '{}'::uuid[])
    into v_conflicting_worker_ids,
         v_conflicting_entry_ids
    from (
      select coalesce(
               public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id),
               e.worker_id
             ) as cw,
             e.entry_id
        from public.worker_account_entry_links l
        join public.direct_entries e
          on e.entry_id = l.entry_id
       where l.worker_account_id = v_wa.worker_account_id
         and l.link_state = 'VERIFIED'
         and e.worker_id is not null
    ) sub
   where v_target_worker_id is null or sub.cw is distinct from v_target_worker_id;

  if coalesce(pg_catalog.cardinality(v_conflicting_entry_ids), 0) > 0 then
    return pg_catalog.jsonb_build_object(
      'has_conflict', true,
      'reason', 'ACCOUNT_HAS_OTHER_PROFILE_VERIFIED_LINK',
      'worker_account_id', v_wa.worker_account_id,
      'conflicting_worker_ids', pg_catalog.to_jsonb(v_conflicting_worker_ids),
      'conflicting_entry_ids', pg_catalog.to_jsonb(v_conflicting_entry_ids)
    );
  end if;

  select r.candidate_worker_ids
    into v_review_candidates
    from public.worker_account_mapping_reviews r
   where r.worker_account_id = v_wa.worker_account_id
     and r.review_status = 'OPEN'
     and r.review_reason in ('CONFLICTING_PROFILES', 'CONFLICTING_CCCD', 'PROFILE_ALREADY_HAS_ACCOUNT')
   limit 1;

  if found then
    select coalesce(pg_catalog.array_agg(distinct sub.cw order by sub.cw asc), '{}'::uuid[])
      into v_conflicting_worker_ids
      from (
        select coalesce(
                 public.worker_identity__internal_resolve_canonical_worker_id(cw_raw),
                 cw_raw
               ) as cw
          from pg_catalog.unnest(coalesce(v_review_candidates, '{}'::uuid[])) as cw_raw
      ) sub
     where v_target_worker_id is null or sub.cw is distinct from v_target_worker_id;

    return pg_catalog.jsonb_build_object(
      'has_conflict', true,
      'reason', 'ACCOUNT_MAPPING_REVIEW_CONFLICT',
      'worker_account_id', v_wa.worker_account_id,
      'conflicting_worker_ids', pg_catalog.to_jsonb(v_conflicting_worker_ids),
      'conflicting_entry_ids', '[]'::jsonb
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'has_conflict', false,
    'reason', null,
    'worker_account_id', v_wa.worker_account_id,
    'conflicting_worker_ids', '[]'::jsonb,
    'conflicting_entry_ids', '[]'::jsonb
  );
end;
$function$;

revoke all on function public.worker_identity__internal_check_account_link_conflicts(text, uuid, uuid[])
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Update worker_identity__internal_auto_link_worker_account_entry
--            and worker_identity_reconcile_legacy_hold (EXACT 13-arg signature)
-- =============================================================================

create or replace function public.worker_identity__internal_auto_link_worker_account_entry(
  p_entry_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_sub_state text;
  v_worker_id uuid;
  v_wp public.worker_profiles%rowtype;
  v_entry_cccd text;
  v_acct_check jsonb;
  v_wa public.worker_accounts%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_link_id uuid := null;
begin
  if p_entry_id is null then
    return false;
  end if;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id;

  if not found
     or v_entry.deleted_at is not null
     or v_entry.voided_at is not null
     or v_entry.worker_id is null then
    return false;
  end if;

  select s.state
    into v_sub_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;

  if v_sub_state is distinct from 'SUBMITTED' then
    return false;
  end if;

  v_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(v_entry.worker_id);
  if v_worker_id is null then
    return false;
  end if;

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id
     and wp.merged_into_worker_id is null;

  if not found
     or v_wp.national_id_kind <> 'CCCD_12'
     or v_wp.national_id_normalized is null then
    return false;
  end if;

  v_entry_cccd := case
    when v_entry.worker_details->'national_id'->>'state' = 'provided'
      then public.worker_account__internal_normalize_cccd(v_entry.worker_details->'national_id'->>'value')
    else null
  end;

  if v_entry_cccd is null or v_entry_cccd is distinct from v_wp.national_id_normalized then
    return false;
  end if;

  if exists (
    select 1
      from public.worker_account_entry_links l
     where l.entry_id = v_entry.entry_id
       and (
         l.link_state in ('VERIFIED', 'NEEDS_RECONCILIATION', 'REVOKED')
         or l.revoked_at is not null
       )
  ) then
    return false;
  end if;

  if exists (
    select 1
      from public.worker_identity_review_holds h
     where h.hold_status = 'OPEN'
       and h.hold_reason not in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
       and (
         h.national_id_normalized = v_entry_cccd
         or h.worker_id = v_worker_id
       )
  ) then
    return false;
  end if;

  if exists (
    select 1
      from public.worker_account_mapping_reviews r
      join public.worker_accounts wa_r
        on wa_r.worker_account_id = r.worker_account_id
     where r.review_status = 'OPEN'
       and (
         v_worker_id = any(r.candidate_worker_ids)
         or wa_r.worker_id = v_worker_id
         or wa_r.cccd_normalized = v_entry_cccd
       )
  ) then
    return false;
  end if;

  v_acct_check := public.worker_identity__internal_check_account_link_conflicts(
    v_entry_cccd,
    v_worker_id,
    array[v_entry.entry_id]
  );
  if coalesce((v_acct_check->>'has_conflict')::boolean, false) then
    return false;
  end if;

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.account_state = 'ACTIVE'
     and (
       wa.worker_id = v_worker_id
       or (wa.worker_id is null and wa.cccd_normalized = v_entry_cccd)
     )
   order by (wa.worker_id = v_worker_id) desc, wa.created_at asc
   limit 1;

  if not found then
    return false;
  end if;

  if v_wa.worker_id is not null and v_wa.worker_id is distinct from v_worker_id then
    return false;
  end if;

  insert into public.worker_account_entry_links (
    worker_account_id,
    entry_id,
    link_state,
    verified_cccd_snapshot,
    verified_entry_version,
    verified_at,
    verified_by_app_user_id
  ) values (
    v_wa.worker_account_id,
    v_entry.entry_id,
    'VERIFIED',
    v_entry_cccd,
    v_entry.version,
    v_now,
    v_entry.created_by_user_id
  )
  on conflict (entry_id) where link_state = 'VERIFIED' do nothing
  returning link_id into v_link_id;

  if v_link_id is null then
    return false;
  end if;

  insert into public.worker_account_events (
    worker_account_id,
    entry_id,
    event_type,
    actor_app_user_id,
    cccd_masked,
    payload,
    reason,
    created_at
  ) values (
    v_wa.worker_account_id,
    v_entry.entry_id,
    'ENTRY_LINK_AUTO_VERIFIED',
    v_entry.created_by_user_id,
    public.worker_account__internal_mask_cccd(v_entry_cccd),
    pg_catalog.jsonb_build_object(
      'link_id', v_link_id,
      'worker_id', v_worker_id,
      'entry_version', v_entry.version
    ),
    'AUTO_LINK_EXISTING_WORKER_ACCOUNT',
    v_now
  );

  return true;
end;
$function$;

revoke all on function public.worker_identity__internal_auto_link_worker_account_entry(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity_reconcile_legacy_hold(
  p_actor_app_user_id uuid,
  p_hold_id uuid,
  p_entry_ids uuid[],
  p_profile_mode text,
  p_existing_worker_id uuid default null,
  p_display_name text default null,
  p_date_of_birth date default null,
  p_gender text default null,
  p_phone text default null,
  p_address text default null,
  p_national_id_issued_at date default null,
  p_national_id_issued_place text default null,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_profile_mode text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_profile_mode, '')));
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_stored_note text;
  v_partial_note text;
  v_display_name text := nullif(
    pg_catalog.regexp_replace(
      pg_catalog.btrim(normalize(coalesce(p_display_name, ''), NFC)),
      '\s+',
      ' ',
      'g'
    ),
    ''
  );
  v_gender text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_gender, ''))), '');
  v_phone text := nullif(pg_catalog.btrim(coalesce(p_phone, '')), '');
  v_address text := nullif(pg_catalog.btrim(coalesce(p_address, '')), '');
  v_issued_place text := nullif(pg_catalog.btrim(coalesce(p_national_id_issued_place, '')), '');
  v_entry_ids uuid[];
  v_proposal_entry_ids uuid[];
  v_peek record;
  v_existing_cccd text := null;
  v_lock_cccds text[];
  v_cccd_iter text;
  v_hold public.worker_identity_review_holds%rowtype;
  v_wp public.worker_profiles%rowtype;
  v_target_existing_worker_id uuid := null;
  v_canonical_worker_id uuid := null;
  v_worker_code text := null;
  v_created_profile boolean := false;
  v_created_json jsonb := null;
  v_before_snapshot jsonb := null;
  v_next_display_name text;
  v_next_display_name_norm text;
  v_next_dob date;
  v_next_gender text;
  v_next_phone text;
  v_next_address text;
  v_next_issued_at date;
  v_next_issued_place text;
  v_next_identity_status text;
  v_changed_fields text[] := '{}'::text[];
  v_eid uuid;
  v_entry record;
  v_entry_cccd text;
  v_entry_canonical_worker_id uuid;
  v_alias_code text;
  v_alias_worker_id uuid;
  v_before_guc_key text;
  v_had_before_guc boolean;
  v_attached_entry_ids uuid[] := '{}'::uuid[];
  v_attached_count integer := 0;
  v_aliases_created_count integer := 0;
  v_remaining_entry_ids uuid[] := '{}'::uuid[];
  v_remaining_count integer := 0;
  v_account_links_created_count integer := 0;
  v_linked boolean := false;
  v_row_count integer := 0;
  v_proposal jsonb := '{}'::jsonb;
  v_prop_fields jsonb := '{}'::jsonb;
  v_prop_prov jsonb := '{}'::jsonb;
  v_field_provenance jsonb := '{}'::jsonb;
  v_f text;
  v_final_val text;
  v_prop_val text;
  v_had_param boolean;
  v_acct_check jsonb;
  v_wa_unlinked public.worker_accounts%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  v_auth_subject := public.worker_identity__internal_assert_review_hold_ops(p_actor_app_user_id);

  if p_hold_id is null then
    raise exception 'REVIEW_HOLD_ID_REQUIRED' using errcode = '22023';
  end if;

  if v_profile_mode not in ('CREATE_NEW', 'USE_EXISTING') then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if (v_profile_mode = 'CREATE_NEW' and p_existing_worker_id is not null)
     or (v_profile_mode = 'USE_EXISTING' and p_existing_worker_id is null) then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if p_entry_ids is null
     or pg_catalog.cardinality(p_entry_ids) = 0
     or pg_catalog.cardinality(p_entry_ids) > 100
     or exists (select 1 from pg_catalog.unnest(p_entry_ids) as u(id) where u.id is null) then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  select pg_catalog.array_agg(distinct u.id order by u.id asc)
    into v_entry_ids
    from pg_catalog.unnest(p_entry_ids) as u(id);

  if v_entry_ids is null or pg_catalog.cardinality(v_entry_ids) = 0 then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if v_note is not null and (pg_catalog.length(v_note) > 1000 or v_note ~ '[[:cntrl:]]') then
    raise exception 'REVIEW_HOLD_NOTE_INVALID' using errcode = '22023';
  end if;

  if v_profile_mode = 'CREATE_NEW' and v_display_name is null then
    raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;

  if v_display_name is not null
     and (pg_catalog.char_length(v_display_name) > 256 or v_display_name ~ '[[:cntrl:]]') then
    raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;

  if v_gender is not null and v_gender not in ('MALE', 'FEMALE', 'OTHER') then
    raise exception 'WORKER_GENDER_INVALID' using errcode = '22023';
  end if;

  if (v_phone is not null and (pg_catalog.char_length(v_phone) > 64 or v_phone ~ '[[:cntrl:]]'))
     or (v_address is not null and (pg_catalog.char_length(v_address) > 500 or v_address ~ '[[:cntrl:]]'))
     or (v_issued_place is not null and (pg_catalog.char_length(v_issued_place) > 256 or v_issued_place ~ '[[:cntrl:]]')) then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  select h.national_id_normalized, h.source_entry_ids
    into v_peek
    from public.worker_identity_review_holds h
   where h.hold_id = p_hold_id;

  if not found then
    raise exception 'REVIEW_HOLD_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_peek.national_id_normalized is null then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if p_existing_worker_id is not null then
    select case when wp.national_id_kind = 'CCCD_12' then wp.national_id_normalized else null end
      into v_existing_cccd
      from public.worker_profiles wp
     where wp.worker_id = p_existing_worker_id;
  end if;

  select coalesce(pg_catalog.array_agg(distinct (c collate "C") order by (c collate "C") asc), '{}'::text[])
    into v_lock_cccds
    from pg_catalog.unnest(array[v_peek.national_id_normalized, v_existing_cccd]) as t(c)
   where c is not null;

  foreach v_cccd_iter in array v_lock_cccds loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_cccd_iter, 0)
    );
  end loop;
  perform public.worker_identity__internal_lock_cccds(v_lock_cccds);

  perform 1
    from public.worker_profiles wp
   where wp.national_id_normalized = v_peek.national_id_normalized
      or (p_existing_worker_id is not null and wp.worker_id = p_existing_worker_id)
   order by wp.worker_id asc
   for update;

  perform 1
    from public.direct_entries e
   where e.entry_id = any(coalesce(v_peek.source_entry_ids, '{}'::uuid[]) || v_entry_ids)
      or (p_existing_worker_id is not null and e.worker_id = p_existing_worker_id)
   order by e.entry_id asc
   for update;

  select h.*
    into v_hold
    from public.worker_identity_review_holds h
   where h.hold_id = p_hold_id
   for update;

  if not found then
    raise exception 'REVIEW_HOLD_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_hold.hold_status <> 'OPEN' then
    raise exception 'REVIEW_HOLD_ALREADY_RESOLVED' using errcode = 'PT409';
  end if;

  if v_hold.hold_reason not in ('LEGACY_IDENTITY_CONFLICT', 'LEGACY_MISSING_DOB')
     or v_hold.national_id_normalized is null then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if v_profile_mode = 'CREATE_NEW' then
    if exists (
      select 1
        from public.worker_profiles wp
       where wp.national_id_kind = 'CCCD_12'
         and wp.national_id_normalized = v_hold.national_id_normalized
         and wp.merged_into_worker_id is null
    ) then
      raise exception 'WORKER_IDENTITY_DUPLICATE_CCCD' using errcode = 'PT409';
    end if;
  else
    select wp.*
      into v_wp
      from public.worker_profiles wp
     where wp.worker_id = p_existing_worker_id
       and wp.merged_into_worker_id is null;

    if not found then
      raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
    end if;

    if not (
      (v_wp.national_id_kind = 'CCCD_12' and v_wp.national_id_normalized = v_hold.national_id_normalized)
      or (
        coalesce(v_wp.national_id_kind, '') <> 'CCCD_12'
        and not exists (
          select 1
            from public.worker_profiles other_wp
           where other_wp.national_id_kind = 'CCCD_12'
             and other_wp.national_id_normalized = v_hold.national_id_normalized
             and other_wp.merged_into_worker_id is null
             and other_wp.worker_id <> v_wp.worker_id
        )
      )
    ) then
      raise exception 'WORKER_IDENTITY_DUPLICATE_CCCD' using errcode = 'PT409';
    end if;

    v_target_existing_worker_id := v_wp.worker_id;
  end if;

  foreach v_eid in array v_entry_ids loop
    select e.entry_id,
           e.worker_id,
           e.employee_code,
           e.worker_details,
           e.deleted_at,
           e.voided_at,
           s.state as submission_state
      into v_entry
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where e.entry_id = v_eid;

    if not found
       or v_entry.deleted_at is not null
       or v_entry.voided_at is not null
       or v_entry.submission_state is distinct from 'SUBMITTED' then
      raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
    end if;

    v_entry_cccd := case
      when v_entry.worker_details->'national_id'->>'state' = 'provided'
        then public.worker_identity_normalize_cccd_12(v_entry.worker_details->'national_id'->>'value')
      else null
    end;

    if v_hold.national_id_normalized is null
       or not coalesce(v_eid = any(coalesce(v_hold.source_entry_ids, '{}'::uuid[])), false)
       or v_entry_cccd is null
       or v_entry_cccd is distinct from v_hold.national_id_normalized then
      raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
    end if;

    if v_entry.worker_id is not null then
      v_entry_canonical_worker_id := coalesce(
        public.worker_identity__internal_resolve_canonical_worker_id(v_entry.worker_id),
        v_entry.worker_id
      );
      if v_profile_mode = 'CREATE_NEW'
         or v_entry_canonical_worker_id is distinct from v_target_existing_worker_id then
        raise exception 'REVIEW_HOLD_ENTRY_ALREADY_LINKED' using errcode = 'PT409';
      end if;
    end if;

    v_alias_code := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(v_entry.employee_code, ''))), '');
    if v_alias_code is not null then
      select coalesce(
               public.worker_identity__internal_resolve_canonical_worker_id(a.worker_id),
               a.worker_id
             )
        into v_alias_worker_id
        from public.worker_code_aliases a
       where a.alias_code = v_alias_code
         and a.is_active = true;

      if found and (
        v_profile_mode = 'CREATE_NEW'
        or v_alias_worker_id is distinct from v_target_existing_worker_id
      ) then
        raise exception 'REVIEW_HOLD_ENTRY_ALREADY_LINKED' using errcode = 'PT409';
      end if;
    end if;
  end loop;

  -- Pre-mutation verified account link conflict guard (fail-closed: hold stays OPEN, 0 mutations)
  v_acct_check := public.worker_identity__internal_check_account_link_conflicts(
    v_hold.national_id_normalized,
    v_target_existing_worker_id,
    v_entry_ids
  );
  if coalesce((v_acct_check->>'has_conflict')::boolean, false) then
    raise exception 'REVIEW_HOLD_ACCOUNT_CONFLICT'
      using errcode = 'PT409',
            detail = v_acct_check::text;
  end if;

  v_stored_note := case
    when v_note is not null then '[RECONCILE_MERGE] ' || v_note
    else '[RECONCILE_MERGE]'
  end;

  if v_profile_mode = 'USE_EXISTING' then
    select coalesce(
             pg_catalog.array_agg(distinct x.eid order by x.eid asc),
             v_entry_ids
           )
      into v_proposal_entry_ids
      from (
        select unnest(v_entry_ids) as eid
        union
        select e.entry_id as eid
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
         where e.worker_id = v_target_existing_worker_id
           and e.deleted_at is null
           and e.voided_at is null
           and s.state = 'SUBMITTED'
      ) x;
  else
    v_proposal_entry_ids := v_entry_ids;
  end if;

  v_proposal := public.worker_identity__internal_propose_profile_fields(v_proposal_entry_ids);
  v_prop_fields := coalesce(v_proposal->'proposed_fields', '{}'::jsonb);
  v_prop_prov := coalesce(v_proposal->'field_provenance', '{}'::jsonb);

  if v_profile_mode = 'CREATE_NEW' then
    v_next_display_name := v_display_name;
    v_next_dob := p_date_of_birth;
    v_next_gender := v_gender;
    v_next_phone := v_phone;
    v_next_address := v_address;
    v_next_issued_at := p_national_id_issued_at;
    v_next_issued_place := v_issued_place;
  else
    v_next_display_name := coalesce(v_display_name, v_wp.display_name);
    v_next_dob := coalesce(p_date_of_birth, v_wp.date_of_birth);
    v_next_gender := coalesce(v_gender, v_wp.gender);
    v_next_phone := coalesce(v_phone, v_wp.phone);
    v_next_address := coalesce(v_address, v_wp.address);
    v_next_issued_at := coalesce(p_national_id_issued_at, v_wp.national_id_issued_at);
    v_next_issued_place := coalesce(v_issued_place, v_wp.national_id_issued_place);
  end if;

  foreach v_f in array array[
    'display_name',
    'date_of_birth',
    'gender',
    'phone',
    'address',
    'national_id_issued_at',
    'national_id_issued_place'
  ] loop
    v_final_val := case v_f
      when 'display_name' then v_next_display_name
      when 'date_of_birth' then case when v_next_dob is not null then pg_catalog.to_char(v_next_dob, 'YYYY-MM-DD') else null end
      when 'gender' then v_next_gender
      when 'phone' then v_next_phone
      when 'address' then v_next_address
      when 'national_id_issued_at' then case when v_next_issued_at is not null then pg_catalog.to_char(v_next_issued_at, 'YYYY-MM-DD') else null end
      when 'national_id_issued_place' then v_next_issued_place
    end;
    v_had_param := case v_f
      when 'display_name' then (v_display_name is not null)
      when 'date_of_birth' then (p_date_of_birth is not null)
      when 'gender' then (v_gender is not null)
      when 'phone' then (v_phone is not null)
      when 'address' then (v_address is not null)
      when 'national_id_issued_at' then (p_national_id_issued_at is not null)
      when 'national_id_issued_place' then (v_issued_place is not null)
    end;
    v_prop_val := v_prop_fields->>v_f;

    if v_final_val is null then
      v_field_provenance := v_field_provenance || pg_catalog.jsonb_build_object(
        v_f,
        pg_catalog.jsonb_build_object('source_kind', 'EMPTY', 'value', null)
      );
    elsif v_had_param and v_prop_val is not null and v_final_val = v_prop_val and (v_prop_prov ? v_f) then
      v_field_provenance := v_field_provenance || pg_catalog.jsonb_build_object(
        v_f,
        (v_prop_prov->v_f) || pg_catalog.jsonb_build_object('source_kind', 'EPISODE_SELECTION')
      );
    elsif not v_had_param and v_profile_mode = 'USE_EXISTING' then
      v_field_provenance := v_field_provenance || pg_catalog.jsonb_build_object(
        v_f,
        pg_catalog.jsonb_build_object('source_kind', 'EXISTING_PROFILE', 'value', v_final_val)
      );
    else
      v_field_provenance := v_field_provenance || pg_catalog.jsonb_build_object(
        v_f,
        pg_catalog.jsonb_build_object('source_kind', 'ADMIN_OVERRIDE', 'value', v_final_val)
      );
    end if;
  end loop;

  perform pg_catalog.set_config('app.worker_identity_resolving_hold', 'true', true);

  if v_profile_mode = 'CREATE_NEW' then
    perform pg_catalog.set_config('app.worker_identity_revision_field_provenance', v_field_provenance::text, true);

    v_created_json := public.worker_identity_create_profile_guarded(
      p_identity_status => 'VERIFIED',
      p_display_name => v_display_name,
      p_national_id => v_hold.national_id_normalized,
      p_national_id_kind => 'CCCD_12',
      p_date_of_birth => p_date_of_birth,
      p_gender => v_gender,
      p_phone => v_phone,
      p_address => v_address,
      p_national_id_issued_at => p_national_id_issued_at,
      p_national_id_issued_place => v_issued_place,
      p_profile_candidate_id => null,
      p_actor_user_id => p_actor_app_user_id,
      p_source_flow => 'RECONCILE_MERGE',
      p_reason_id => null,
      p_reason_note => v_stored_note
    );

    perform pg_catalog.set_config('app.worker_identity_revision_field_provenance', '', true);

    v_canonical_worker_id := (v_created_json->>'worker_id')::uuid;
    v_worker_code := v_created_json->>'worker_code';
    v_created_profile := true;
  else
    v_before_snapshot := pg_catalog.to_jsonb(v_wp);
    v_next_display_name_norm := public.worker_identity_normalize_name(v_next_display_name);
    v_next_identity_status := case
      when v_wp.identity_status = 'LEGACY_UNVERIFIED' then 'VERIFIED'
      else v_wp.identity_status
    end;

    if v_next_identity_status is distinct from v_wp.identity_status then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'identity_status');
    end if;
    if v_wp.national_id_kind is distinct from 'CCCD_12' then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_kind');
    end if;
    if v_wp.national_id_normalized is distinct from v_hold.national_id_normalized then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_normalized');
    end if;
    if v_next_display_name is distinct from v_wp.display_name then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'display_name');
    end if;
    if v_next_dob is distinct from v_wp.date_of_birth then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'date_of_birth');
    end if;
    if v_next_gender is distinct from v_wp.gender then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'gender');
    end if;
    if v_next_phone is distinct from v_wp.phone then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'phone');
    end if;
    if v_next_address is distinct from v_wp.address then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'address');
    end if;
    if v_next_issued_at is distinct from v_wp.national_id_issued_at then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_at');
    end if;
    if v_next_issued_place is distinct from v_wp.national_id_issued_place then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_place');
    end if;

    update public.worker_profiles
       set identity_status = v_next_identity_status,
           national_id_kind = 'CCCD_12',
           national_id_normalized = v_hold.national_id_normalized,
           display_name = v_next_display_name,
           display_name_norm = v_next_display_name_norm,
           date_of_birth = v_next_dob,
           gender = v_next_gender,
           phone = v_next_phone,
           address = v_next_address,
           national_id_issued_at = v_next_issued_at,
           national_id_issued_place = v_next_issued_place,
           version = version + 1,
           updated_by_user_id = p_actor_app_user_id
     where worker_id = v_wp.worker_id
     returning * into v_wp;

    insert into public.worker_profile_revisions (
      worker_id,
      version,
      source_flow,
      actor_user_id,
      changed_fields,
      before_snapshot,
      after_snapshot,
      reason_id,
      reason_note,
      field_provenance
    ) values (
      v_wp.worker_id,
      v_wp.version,
      'RECONCILE_MERGE',
      p_actor_app_user_id,
      v_changed_fields,
      v_before_snapshot,
      pg_catalog.to_jsonb(v_wp),
      null,
      v_stored_note,
      v_field_provenance
    );

    v_canonical_worker_id := v_wp.worker_id;
    v_worker_code := v_wp.worker_code;
    v_created_profile := false;
  end if;

  perform pg_catalog.set_config('app.worker_identity_resolving_hold', '', true);

  foreach v_eid in array v_entry_ids loop
    v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_eid::text, '-', '');
    v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

    perform pg_catalog.set_config('app.worker_identity_linking', 'true', true);
    perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', 'true', true);

    update public.direct_entries
       set worker_id = v_canonical_worker_id
     where entry_id = v_eid
       and worker_id is null;
    get diagnostics v_row_count = row_count;

    perform pg_catalog.set_config('app.worker_identity_linking', '', true);
    perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', '', true);
    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;

    if v_row_count > 0 then
      v_attached_entry_ids := pg_catalog.array_append(v_attached_entry_ids, v_eid);
      v_attached_count := v_attached_count + 1;
    end if;

    select e.employee_code
      into v_alias_code
      from public.direct_entries e
     where e.entry_id = v_eid;

    v_alias_code := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(v_alias_code, ''))), '');
    if v_alias_code is not null then
      insert into public.worker_code_aliases (
        alias_code,
        alias_kind,
        worker_id,
        entry_id,
        is_active
      ) values (
        v_alias_code,
        'LEGACY_ENTRY_CODE',
        v_canonical_worker_id,
        v_eid,
        true
      )
      on conflict (alias_code) do nothing;
      get diagnostics v_row_count = row_count;
      v_aliases_created_count := v_aliases_created_count + v_row_count;
    end if;
  end loop;

  select coalesce(pg_catalog.array_agg(e.entry_id order by e.entry_id asc), '{}'::uuid[])
    into v_remaining_entry_ids
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
   where e.entry_id = any(coalesce(v_hold.source_entry_ids, '{}'::uuid[]))
     and e.deleted_at is null
     and e.voided_at is null
     and s.state = 'SUBMITTED'
     and e.worker_id is null;

  v_remaining_count := coalesce(pg_catalog.cardinality(v_remaining_entry_ids), 0);

  if v_remaining_count > 0 then
    v_partial_note := case
      when v_note is not null then '[RECONCILE_PARTIAL] ' || v_note
      else '[RECONCILE_PARTIAL]'
    end;

    perform pg_catalog.set_config('app.worker_identity_resolving_hold', 'true', true);
    update public.worker_identity_review_holds
       set hold_status = 'OPEN',
           source_entry_ids = v_remaining_entry_ids,
           worker_id = v_canonical_worker_id,
           resolved_worker_id = null,
           resolved_by_user_id = null,
           resolved_at = null,
           resolution_note = v_partial_note,
           updated_at = now()
     where hold_id = v_hold.hold_id
     returning * into v_hold;
    perform pg_catalog.set_config('app.worker_identity_resolving_hold', '', true);

    v_account_links_created_count := 0;
  else
    -- Pre-close verified account link conflict guard right before RESOLVED & worker_account bind
    v_acct_check := public.worker_identity__internal_check_account_link_conflicts(
      v_hold.national_id_normalized,
      v_canonical_worker_id,
      v_entry_ids
    );
    if coalesce((v_acct_check->>'has_conflict')::boolean, false) then
      raise exception 'REVIEW_HOLD_ACCOUNT_CONFLICT'
        using errcode = 'PT409',
              detail = v_acct_check::text;
    end if;

    update public.worker_identity_review_holds
       set hold_status = 'RESOLVED',
           worker_id = coalesce(worker_id, v_canonical_worker_id),
           resolved_worker_id = v_canonical_worker_id,
           resolved_by_user_id = p_actor_app_user_id,
           resolved_at = now(),
           resolution_note = v_stored_note,
           updated_at = now()
     where hold_id = v_hold.hold_id
     returning * into v_hold;

    -- Bind unlinked legacy worker_account matching canonical CCCD if no other account owns v_canonical_worker_id
    select wa.*
      into v_wa_unlinked
      from public.worker_accounts wa
     where wa.cccd_normalized = v_hold.national_id_normalized
       and wa.worker_id is null
       and not exists (
         select 1
           from public.worker_accounts existing_wa
          where existing_wa.worker_id = v_canonical_worker_id
       )
     for update;

    if found then
      update public.worker_accounts
         set worker_id = v_canonical_worker_id,
             version = version + 1
       where worker_account_id = v_wa_unlinked.worker_account_id;

      update public.worker_account_mapping_reviews
         set review_status = 'RESOLVED',
             resolved_worker_id = v_canonical_worker_id,
             resolved_by_user_id = p_actor_app_user_id,
             resolved_at = v_now,
             updated_at = v_now
       where worker_account_id = v_wa_unlinked.worker_account_id
         and review_status = 'OPEN'
         and review_reason in ('IDENTITY_REVIEW_HOLD_OPEN', 'MISSING_PROFILE');

      insert into public.worker_account_events (
        worker_account_id, event_type, actor_auth_subject, actor_app_user_id,
        cccd_masked, payload, reason, created_at
      ) values (
        v_wa_unlinked.worker_account_id,
        'WORKER_PROFILE_LINKED',
        v_auth_subject,
        p_actor_app_user_id,
        public.worker_account__internal_mask_cccd(v_hold.national_id_normalized),
        pg_catalog.jsonb_build_object(
          'worker_id', v_canonical_worker_id,
          'worker_code', v_worker_code,
          'source', 'RECONCILE_MERGE'
        ),
        'RECONCILE_HOLD_RESOLVED',
        v_now
      );
    end if;

    -- Step 4: Auto-link active worker_account AFTER hold_status = 'RESOLVED'
    for v_eid in
      select e.entry_id
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where e.worker_id = v_canonical_worker_id
         and e.deleted_at is null
         and e.voided_at is null
         and s.state = 'SUBMITTED'
       order by e.entry_id asc
    loop
      v_linked := public.worker_identity__internal_auto_link_worker_account_entry(v_eid);
      if coalesce(v_linked, false) then
        v_account_links_created_count := v_account_links_created_count + 1;
      end if;
    end loop;
  end if;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, changed_fields
  ) values (
    v_auth_subject,
    p_actor_app_user_id,
    'worker_identity_reconcile_legacy_hold',
    'entry_admin',
    v_hold.hold_id::text,
    'all',
    'APPLIED',
    null,
    case when v_remaining_count > 0
      then array['review_hold_reconciled_partial', 'worker_profile_linked']
      else array['review_hold_reconciled', 'worker_profile_linked']
    end
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'hold_id', v_hold.hold_id,
    'hold_status', v_hold.hold_status,
    'hold_reason', v_hold.hold_reason,
    'resolution', 'RECONCILE_MERGE',
    'resolution_note', v_hold.resolution_note,
    'resolved_by_user_id', v_hold.resolved_by_user_id,
    'resolved_at', case
      when v_hold.resolved_at is not null
        then pg_catalog.to_char(v_hold.resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'worker_id', v_canonical_worker_id,
    'worker_code', v_worker_code,
    'created_profile', v_created_profile,
    'attached_entry_ids', pg_catalog.to_jsonb(v_attached_entry_ids),
    'attached_count', v_attached_count,
    'aliases_created_count', v_aliases_created_count,
    'remaining_entry_ids', pg_catalog.to_jsonb(v_remaining_entry_ids),
    'remaining_count', v_remaining_count,
    'account_links_created_count', v_account_links_created_count,
    'field_provenance', v_field_provenance
  );
end;
$function$;

revoke all on function public.worker_identity_reconcile_legacy_hold(
  uuid, uuid, uuid[], text, uuid, text, date, text, text, text, date, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_reconcile_legacy_hold(
  uuid, uuid, uuid[], text, uuid, text, date, text, text, text, date, text, text
) to service_role;

-- =============================================================================
-- SECTION 3: Legacy Hold Auto-Merge Cluster Evaluator & Batch RPC
-- =============================================================================

create or replace function public.worker_identity__internal_evaluate_legacy_hold_cluster(
  p_hold_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_hold public.worker_identity_review_holds%rowtype;
  v_cccd text;
  v_active_entry_ids uuid[];
  v_unlinked_ids uuid[];
  v_mismatch_count integer := 0;
  v_candidate_worker_ids uuid[];
  v_profile_mode text;
  v_existing_worker_id uuid := null;
  v_existing_wp public.worker_profiles%rowtype;
  v_distinct_names text[];
  v_distinct_dobs date[];
  v_name_count integer := 0;
  v_dob_count integer := 0;
  v_alias_conflict boolean := false;
  v_acct_check jsonb;
begin
  select h.*
    into v_hold
    from public.worker_identity_review_holds h
   where h.hold_id = p_hold_id;

  if not found or v_hold.hold_status <> 'OPEN' then
    return pg_catalog.jsonb_build_object(
      'eligible', false,
      'skip_reason', 'ALREADY_RESOLVED_CONCURRENTLY',
      'acct_reason', null
    );
  end if;

  if v_hold.hold_reason not in ('LEGACY_IDENTITY_CONFLICT', 'LEGACY_MISSING_DOB') then
    return pg_catalog.jsonb_build_object(
      'eligible', false,
      'skip_reason', 'INVALID_HOLD_REASON',
      'acct_reason', null
    );
  end if;

  v_cccd := public.worker_identity_normalize_cccd_12(v_hold.national_id_normalized);
  if v_cccd is null or v_cccd is distinct from v_hold.national_id_normalized then
    return pg_catalog.jsonb_build_object(
      'eligible', false,
      'skip_reason', 'INVALID_HOLD_CCCD',
      'acct_reason', null
    );
  end if;

  select coalesce(pg_catalog.array_agg(e.entry_id order by e.entry_id asc), '{}'::uuid[]),
         coalesce(pg_catalog.array_agg(e.entry_id order by e.entry_id asc) filter (where e.worker_id is null), '{}'::uuid[]),
         count(*) filter (
           where e.worker_id is null
             and (
               case
                 when e.worker_details->'national_id'->>'state' = 'provided'
                   then public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value')
                 else null
               end
             ) is distinct from v_cccd
         )::integer
    into v_active_entry_ids,
         v_unlinked_ids,
         v_mismatch_count
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
   where e.entry_id = any(coalesce(v_hold.source_entry_ids, '{}'::uuid[]))
     and e.deleted_at is null
     and e.voided_at is null
     and s.state = 'SUBMITTED';

  if coalesce(pg_catalog.cardinality(v_unlinked_ids), 0) = 0 then
    return pg_catalog.jsonb_build_object(
      'eligible', false,
      'skip_reason', 'NO_UNLINKED_ENTRIES',
      'acct_reason', null
    );
  end if;

  if v_mismatch_count > 0 then
    return pg_catalog.jsonb_build_object(
      'eligible', false,
      'skip_reason', 'ENTRY_CCCD_MISMATCH',
      'acct_reason', null
    );
  end if;

  -- Step 2: Resolve canonical existing unmerged profile across CCCD_12, linked entries, and h.worker_id
  select coalesce(pg_catalog.array_agg(distinct cw order by cw asc), '{}'::uuid[])
    into v_candidate_worker_ids
    from (
      select wp.worker_id as cw
        from public.worker_profiles wp
       where wp.national_id_kind = 'CCCD_12'
         and wp.national_id_normalized = v_cccd
         and wp.merged_into_worker_id is null
      union
      select wp.worker_id as cw
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
        join public.worker_profiles wp
          on wp.worker_id = coalesce(
            public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id),
            e.worker_id
          )
       where e.entry_id = any(v_active_entry_ids)
         and e.worker_id is not null
         and e.deleted_at is null
         and e.voided_at is null
         and s.state = 'SUBMITTED'
         and wp.merged_into_worker_id is null
      union
      select wp.worker_id as cw
        from public.worker_profiles wp
       where v_hold.worker_id is not null
         and wp.worker_id = coalesce(
           public.worker_identity__internal_resolve_canonical_worker_id(v_hold.worker_id),
           v_hold.worker_id
         )
         and wp.merged_into_worker_id is null
    ) cands
   where cw is not null;

  if coalesce(pg_catalog.cardinality(v_candidate_worker_ids), 0) > 1 then
    return pg_catalog.jsonb_build_object(
      'eligible', false,
      'skip_reason', 'MULTIPLE_EXISTING_PROFILES',
      'acct_reason', null
    );
  elsif coalesce(pg_catalog.cardinality(v_candidate_worker_ids), 0) = 1 then
    v_profile_mode := 'USE_EXISTING';
    v_existing_worker_id := v_candidate_worker_ids[1];
    select wp.*
      into v_existing_wp
      from public.worker_profiles wp
     where wp.worker_id = v_existing_worker_id
       and wp.merged_into_worker_id is null;

    if v_existing_wp.national_id_kind = 'CCCD_12'
       and v_existing_wp.national_id_normalized is distinct from v_cccd then
      return pg_catalog.jsonb_build_object(
        'eligible', false,
        'skip_reason', 'MULTIPLE_EXISTING_PROFILES',
        'acct_reason', null
      );
    end if;
  else
    v_profile_mode := 'CREATE_NEW';
    v_existing_worker_id := null;
  end if;

  -- Step 3: Same-person check across all active SUBMITTED entries in source_entry_ids (+ existing profile)
  select coalesce(pg_catalog.array_agg(distinct n order by n asc), '{}'::text[])
    into v_distinct_names
    from (
      select public.worker_identity_normalize_name(
               public.worker_identity__internal_normalize_field_value('display_name', e.worker_details)
             ) as n
        from public.direct_entries e
       where e.entry_id = any(v_active_entry_ids)
      union all
      select public.worker_identity_normalize_name(v_existing_wp.display_name) as n
       where v_profile_mode = 'USE_EXISTING'
         and nullif(pg_catalog.btrim(coalesce(v_existing_wp.display_name, '')), '') is not null
    ) names
   where n is not null and n <> '';

  v_name_count := coalesce(pg_catalog.cardinality(v_distinct_names), 0);
  if v_name_count = 0 then
    return pg_catalog.jsonb_build_object(
      'eligible', false,
      'skip_reason', 'MISSING_DISPLAY_NAME',
      'acct_reason', null
    );
  elsif v_name_count > 1 then
    return pg_catalog.jsonb_build_object(
      'eligible', false,
      'skip_reason', 'NAME_CONFLICT',
      'acct_reason', null
    );
  end if;

  select coalesce(pg_catalog.array_agg(distinct d order by d asc), '{}'::date[])
    into v_distinct_dobs
    from (
      select public.worker_identity__internal_parse_flexible_date(
               case
                 when e.worker_details->'date_of_birth'->>'state' = 'provided'
                   then e.worker_details->'date_of_birth'->>'value'
                 else null
               end
             ) as d
        from public.direct_entries e
       where e.entry_id = any(v_active_entry_ids)
      union all
      select v_existing_wp.date_of_birth as d
       where v_profile_mode = 'USE_EXISTING'
         and v_existing_wp.date_of_birth is not null
    ) dobs
   where d is not null;

  v_dob_count := coalesce(pg_catalog.cardinality(v_distinct_dobs), 0);
  if v_dob_count = 0 then
    return pg_catalog.jsonb_build_object(
      'eligible', false,
      'skip_reason', 'INSUFFICIENT_DOB_EVIDENCE',
      'acct_reason', null
    );
  elsif v_dob_count > 1 then
    return pg_catalog.jsonb_build_object(
      'eligible', false,
      'skip_reason', 'DOB_CONFLICT',
      'acct_reason', null
    );
  end if;

  -- Step 4: worker_code_aliases conflict check
  select exists (
    select 1
      from public.direct_entries e
      join public.worker_code_aliases a
        on a.alias_code = nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(e.employee_code, ''))), '')
       and a.is_active = true
     where e.entry_id = any(v_unlinked_ids)
       and (
         v_profile_mode = 'CREATE_NEW'
         or coalesce(
              public.worker_identity__internal_resolve_canonical_worker_id(a.worker_id),
              a.worker_id
            ) is distinct from v_existing_worker_id
       )
  ) into v_alias_conflict;

  if v_alias_conflict then
    return pg_catalog.jsonb_build_object(
      'eligible', false,
      'skip_reason', 'ALIAS_CONFLICT',
      'acct_reason', null
    );
  end if;

  -- Step 5: Shared verified account link conflict check
  v_acct_check := public.worker_identity__internal_check_account_link_conflicts(
    v_cccd,
    v_existing_worker_id,
    v_active_entry_ids
  );
  if coalesce((v_acct_check->>'has_conflict')::boolean, false) then
    return pg_catalog.jsonb_build_object(
      'eligible', false,
      'skip_reason', 'ACCOUNT_LINK_CONFLICT',
      'acct_reason', v_acct_check->>'reason'
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'eligible', true,
    'cccd', v_cccd,
    'profile_mode', v_profile_mode,
    'existing_worker_id', v_existing_worker_id,
    'existing_worker_code', case when v_profile_mode = 'USE_EXISTING' then v_existing_wp.worker_code else null end,
    'unlinked_ids', pg_catalog.to_jsonb(v_unlinked_ids),
    'active_entry_ids', pg_catalog.to_jsonb(v_active_entry_ids),
    'unlinked_count', pg_catalog.cardinality(v_unlinked_ids),
    'active_count', pg_catalog.cardinality(v_active_entry_ids)
  );
end;
$function$;

revoke all on function public.worker_identity__internal_evaluate_legacy_hold_cluster(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity_auto_merge_legacy_holds(
  p_actor_app_user_id uuid,
  p_dry_run boolean default true,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_dry_run boolean := coalesce(p_dry_run, true);
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_effective_note text;
  v_hold_row record;
  v_lock_cccd text;
  v_eval jsonb;
  v_cccd text;
  v_profile_mode text;
  v_existing_worker_id uuid;
  v_existing_wp public.worker_profiles%rowtype;
  v_unlinked_ids uuid[];
  v_proposal_entry_ids uuid[];
  v_proposal jsonb;
  v_prop_fields jsonb;
  v_protected_fields text[];
  v_arg_display_name text;
  v_arg_dob date;
  v_arg_gender text;
  v_arg_phone text;
  v_arg_address text;
  v_arg_issued_at date;
  v_arg_issued_place text;
  v_rec_res jsonb;
  v_total_open_legacy_holds integer := 0;
  v_transfer_holds_untouched_count integer := 0;
  v_eligible_count integer := 0;
  v_needs_manual_count integer := 0;
  v_merged_count integer := 0;
  v_created_profiles_count integer := 0;
  v_reused_profiles_count integer := 0;
  v_attached_entries_count integer := 0;
  v_account_links_created_count integer := 0;
  v_skipped_count integer := 0;
  v_remaining_open_holds_count integer := 0;
  v_remaining_by_reason jsonb := '{}'::jsonb;
  v_eligible_items jsonb := '[]'::jsonb;
  v_merged_items jsonb := '[]'::jsonb;
  v_skipped_items jsonb := '[]'::jsonb;
  v_err_msg text;
  v_err_detail text;
  v_skip_reason text;
  v_acct_reason text;
begin
  v_auth_subject := public.worker_identity__internal_assert_review_hold_ops(p_actor_app_user_id);

  if v_note is not null and (pg_catalog.length(v_note) > 1000 or v_note ~ '[[:cntrl:]]') then
    raise exception 'REVIEW_HOLD_NOTE_INVALID' using errcode = '22023';
  end if;

  v_effective_note := coalesce(v_note, 'AUTO_MERGE');

  for v_hold_row in
    select h.hold_id,
           h.hold_reason,
           h.national_id_normalized
      from public.worker_identity_review_holds h
     where h.hold_status = 'OPEN'
       and h.hold_reason in ('LEGACY_IDENTITY_CONFLICT', 'LEGACY_MISSING_DOB')
     order by h.national_id_normalized asc nulls last,
              h.created_at asc,
              h.hold_id asc
  loop
    v_total_open_legacy_holds := v_total_open_legacy_holds + 1;

    if v_dry_run then
      v_eval := public.worker_identity__internal_evaluate_legacy_hold_cluster(v_hold_row.hold_id);

      if coalesce((v_eval->>'eligible')::boolean, false) then
        v_eligible_count := v_eligible_count + 1;
        v_cccd := v_eval->>'cccd';
        v_eligible_items := v_eligible_items || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'hold_id', v_hold_row.hold_id,
            'hold_reason', v_hold_row.hold_reason,
            'cccd_masked', public.worker_identity__internal_mask_cccd(v_cccd),
            'cccd_ref', public.worker_identity__internal_cccd_ref(v_cccd),
            'profile_mode', v_eval->>'profile_mode',
            'existing_worker_id', v_eval->>'existing_worker_id',
            'existing_worker_code', v_eval->>'existing_worker_code',
            'unlinked_entry_count', (v_eval->>'unlinked_count')::integer,
            'active_entry_count', (v_eval->>'active_count')::integer
          )
        );
      else
        v_needs_manual_count := v_needs_manual_count + 1;
        v_skipped_count := v_skipped_count + 1;
        v_skipped_items := v_skipped_items || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'hold_id', v_hold_row.hold_id,
            'hold_reason', v_hold_row.hold_reason,
            'cccd_masked', public.worker_identity__internal_mask_cccd(v_hold_row.national_id_normalized),
            'cccd_ref', public.worker_identity__internal_cccd_ref(v_hold_row.national_id_normalized),
            'reason', v_eval->>'skip_reason',
            'acct_reason', v_eval->>'acct_reason'
          )
        );
      end if;

      continue;
    end if;

    -- Execute mode: per-cluster subtransaction so one conflicting cluster never rolls back others
    begin
      v_lock_cccd := public.worker_identity_normalize_cccd_12(v_hold_row.national_id_normalized);
      if v_lock_cccd is not null then
        perform pg_catalog.pg_advisory_xact_lock(
          pg_catalog.hashtextextended('worker_cccd:' || v_lock_cccd, 0)
        );
        perform public.worker_identity__internal_lock_cccds(array[v_lock_cccd]);
      end if;

      perform 1
        from public.worker_identity_review_holds h
       where h.hold_id = v_hold_row.hold_id
         and h.hold_status = 'OPEN'
         for update;

      if not found then
        v_skipped_count := v_skipped_count + 1;
        v_skipped_items := v_skipped_items || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'hold_id', v_hold_row.hold_id,
            'hold_reason', v_hold_row.hold_reason,
            'cccd_masked', public.worker_identity__internal_mask_cccd(v_hold_row.national_id_normalized),
            'cccd_ref', public.worker_identity__internal_cccd_ref(v_hold_row.national_id_normalized),
            'reason', 'ALREADY_RESOLVED_CONCURRENTLY',
            'acct_reason', null
          )
        );
        continue;
      end if;

      v_eval := public.worker_identity__internal_evaluate_legacy_hold_cluster(v_hold_row.hold_id);

      if not coalesce((v_eval->>'eligible')::boolean, false) then
        if (v_eval->>'skip_reason') is distinct from 'ALREADY_RESOLVED_CONCURRENTLY' then
          v_needs_manual_count := v_needs_manual_count + 1;
        end if;
        v_skipped_count := v_skipped_count + 1;
        v_skipped_items := v_skipped_items || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'hold_id', v_hold_row.hold_id,
            'hold_reason', v_hold_row.hold_reason,
            'cccd_masked', public.worker_identity__internal_mask_cccd(v_hold_row.national_id_normalized),
            'cccd_ref', public.worker_identity__internal_cccd_ref(v_hold_row.national_id_normalized),
            'reason', v_eval->>'skip_reason',
            'acct_reason', v_eval->>'acct_reason'
          )
        );
        continue;
      end if;

      v_cccd := v_eval->>'cccd';
      v_profile_mode := v_eval->>'profile_mode';
      v_existing_worker_id := nullif(v_eval->>'existing_worker_id', '')::uuid;

      select coalesce(pg_catalog.array_agg(u.val::uuid order by u.val::uuid asc), '{}'::uuid[])
        into v_unlinked_ids
        from pg_catalog.jsonb_array_elements_text(v_eval->'unlinked_ids') as u(val);

      if v_profile_mode = 'USE_EXISTING' then
        select wp.*
          into v_existing_wp
          from public.worker_profiles wp
         where wp.worker_id = v_existing_worker_id
           and wp.merged_into_worker_id is null
           for update;

        select coalesce(
                 pg_catalog.array_agg(distinct x.eid order by x.eid asc),
                 v_unlinked_ids
               )
          into v_proposal_entry_ids
          from (
            select unnest(v_unlinked_ids) as eid
            union
            select e.entry_id as eid
              from public.direct_entries e
              join public.direct_entry_submissions s
                on s.submission_id = e.submission_id
             where e.worker_id = v_existing_worker_id
               and e.deleted_at is null
               and e.voided_at is null
               and s.state = 'SUBMITTED'
          ) x;

        select coalesce(pg_catalog.array_agg(distinct cf.field_name), '{}'::text[])
          into v_protected_fields
          from public.worker_profile_revisions r
          cross join lateral pg_catalog.unnest(r.changed_fields) as cf(field_name)
         where r.worker_id = v_existing_worker_id
           and r.source_flow in ('INTAKE_UPDATE', 'PRIVILEGED_EDIT');
      else
        v_proposal_entry_ids := v_unlinked_ids;
        v_protected_fields := '{}'::text[];
      end if;

      v_proposal := public.worker_identity__internal_propose_profile_fields(v_proposal_entry_ids);
      v_prop_fields := coalesce(v_proposal->'proposed_fields', '{}'::jsonb);

      if v_profile_mode = 'CREATE_NEW' then
        v_arg_display_name := nullif(v_prop_fields->>'display_name', '');
        v_arg_dob := nullif(v_prop_fields->>'date_of_birth', '')::date;
        v_arg_gender := nullif(v_prop_fields->>'gender', '');
        v_arg_phone := nullif(v_prop_fields->>'phone', '');
        v_arg_address := nullif(v_prop_fields->>'address', '');
        v_arg_issued_at := nullif(v_prop_fields->>'national_id_issued_at', '')::date;
        v_arg_issued_place := nullif(v_prop_fields->>'national_id_issued_place', '');
      else
        -- Preserve existing non-null fields AND any field explicitly touched by INTAKE_UPDATE / PRIVILEGED_EDIT
        v_arg_display_name := null;
        v_arg_dob := case
          when v_existing_wp.date_of_birth is null and not ('date_of_birth' = any(v_protected_fields))
            then nullif(v_prop_fields->>'date_of_birth', '')::date
          else null
        end;
        v_arg_gender := case
          when nullif(pg_catalog.btrim(coalesce(v_existing_wp.gender, '')), '') is null
               and not ('gender' = any(v_protected_fields))
            then nullif(v_prop_fields->>'gender', '')
          else null
        end;
        v_arg_phone := case
          when nullif(pg_catalog.btrim(coalesce(v_existing_wp.phone, '')), '') is null
               and not ('phone' = any(v_protected_fields))
            then nullif(v_prop_fields->>'phone', '')
          else null
        end;
        v_arg_address := case
          when nullif(pg_catalog.btrim(coalesce(v_existing_wp.address, '')), '') is null
               and not ('address' = any(v_protected_fields))
            then nullif(v_prop_fields->>'address', '')
          else null
        end;
        v_arg_issued_at := case
          when v_existing_wp.national_id_issued_at is null
               and not ('national_id_issued_at' = any(v_protected_fields))
            then nullif(v_prop_fields->>'national_id_issued_at', '')::date
          else null
        end;
        v_arg_issued_place := case
          when nullif(pg_catalog.btrim(coalesce(v_existing_wp.national_id_issued_place, '')), '') is null
               and not ('national_id_issued_place' = any(v_protected_fields))
            then nullif(v_prop_fields->>'national_id_issued_place', '')
          else null
        end;
      end if;

      v_rec_res := public.worker_identity_reconcile_legacy_hold(
        p_actor_app_user_id => p_actor_app_user_id,
        p_hold_id => v_hold_row.hold_id,
        p_entry_ids => v_unlinked_ids,
        p_profile_mode => v_profile_mode,
        p_existing_worker_id => v_existing_worker_id,
        p_display_name => v_arg_display_name,
        p_date_of_birth => v_arg_dob,
        p_gender => v_arg_gender,
        p_phone => v_arg_phone,
        p_address => v_arg_address,
        p_national_id_issued_at => v_arg_issued_at,
        p_national_id_issued_place => v_arg_issued_place,
        p_note => v_effective_note
      );

      v_eligible_count := v_eligible_count + 1;
      v_merged_count := v_merged_count + 1;
      if coalesce((v_rec_res->>'created_profile')::boolean, false) then
        v_created_profiles_count := v_created_profiles_count + 1;
      else
        v_reused_profiles_count := v_reused_profiles_count + 1;
      end if;
      v_attached_entries_count := v_attached_entries_count + coalesce((v_rec_res->>'attached_count')::integer, 0);
      v_account_links_created_count := v_account_links_created_count + coalesce((v_rec_res->>'account_links_created_count')::integer, 0);

      v_eligible_items := v_eligible_items || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'hold_id', v_hold_row.hold_id,
          'hold_reason', v_hold_row.hold_reason,
          'cccd_masked', public.worker_identity__internal_mask_cccd(v_cccd),
          'cccd_ref', public.worker_identity__internal_cccd_ref(v_cccd),
          'profile_mode', v_profile_mode,
          'existing_worker_id', v_existing_worker_id,
          'existing_worker_code', v_eval->>'existing_worker_code',
          'unlinked_entry_count', (v_eval->>'unlinked_count')::integer,
          'active_entry_count', (v_eval->>'active_count')::integer
        )
      );

      v_merged_items := v_merged_items || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'hold_id', v_hold_row.hold_id,
          'hold_reason', v_hold_row.hold_reason,
          'cccd_masked', public.worker_identity__internal_mask_cccd(v_cccd),
          'cccd_ref', public.worker_identity__internal_cccd_ref(v_cccd),
          'profile_mode', v_profile_mode,
          'created_profile', (v_rec_res->>'created_profile')::boolean,
          'worker_id', v_rec_res->>'worker_id',
          'worker_code', v_rec_res->>'worker_code',
          'attached_count', (v_rec_res->>'attached_count')::integer,
          'aliases_created_count', (v_rec_res->>'aliases_created_count')::integer,
          'account_links_created_count', (v_rec_res->>'account_links_created_count')::integer
        )
      );
    exception
      when sqlstate 'PT409' or unique_violation or serialization_failure then
        get stacked diagnostics
          v_err_msg = message_text,
          v_err_detail = pg_exception_detail;
        perform pg_catalog.set_config('app.worker_identity_resolving_hold', '', true);
        perform pg_catalog.set_config('app.worker_identity_revision_field_provenance', '', true);
        perform pg_catalog.set_config('app.worker_identity_linking', '', true);
        perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', '', true);

        v_acct_reason := null;
        if v_err_msg = 'REVIEW_HOLD_ALREADY_RESOLVED' then
          v_skip_reason := 'ALREADY_RESOLVED_CONCURRENTLY';
        elsif v_err_msg = 'REVIEW_HOLD_ACCOUNT_CONFLICT' then
          v_skip_reason := 'ACCOUNT_LINK_CONFLICT';
          v_needs_manual_count := v_needs_manual_count + 1;
          begin
            v_acct_reason := (v_err_detail::jsonb)->>'reason';
          exception when others then
            v_acct_reason := null;
          end;
        else
          v_skip_reason := 'CONCURRENT_CONFLICT';
          v_needs_manual_count := v_needs_manual_count + 1;
        end if;

        v_skipped_count := v_skipped_count + 1;
        v_skipped_items := v_skipped_items || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'hold_id', v_hold_row.hold_id,
            'hold_reason', v_hold_row.hold_reason,
            'cccd_masked', public.worker_identity__internal_mask_cccd(v_hold_row.national_id_normalized),
            'cccd_ref', public.worker_identity__internal_cccd_ref(v_hold_row.national_id_normalized),
            'reason', v_skip_reason,
            'acct_reason', v_acct_reason
          )
        );
    end;
  end loop;

  if not v_dry_run then
    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, capability, resource_ref,
      scope_kind, outcome, reason_id, changed_fields
    ) values (
      v_auth_subject,
      p_actor_app_user_id,
      'worker_identity_auto_merge_legacy_holds',
      'entry_admin',
      'legacy_review_holds_batch',
      'all',
      'APPLIED',
      null,
      array['auto_merge_legacy_holds']
    );
  end if;

  select count(*)::integer,
         count(*) filter (
           where h.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
         )::integer
    into v_remaining_open_holds_count,
         v_transfer_holds_untouched_count
    from public.worker_identity_review_holds h
   where h.hold_status = 'OPEN';

  select coalesce(
           pg_catalog.jsonb_object_agg(r.hold_reason, r.cnt),
           '{}'::jsonb
         )
    into v_remaining_by_reason
    from (
      select h.hold_reason, count(*)::integer as cnt
        from public.worker_identity_review_holds h
       where h.hold_status = 'OPEN'
       group by h.hold_reason
    ) r;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'dry_run', v_dry_run,
    'total_open_legacy_holds', v_total_open_legacy_holds,
    'transfer_holds_untouched_count', v_transfer_holds_untouched_count,
    'eligible_count', v_eligible_count,
    'needs_manual_count', v_needs_manual_count,
    'merged_count', v_merged_count,
    'created_profiles_count', v_created_profiles_count,
    'reused_profiles_count', v_reused_profiles_count,
    'attached_entries_count', v_attached_entries_count,
    'account_links_created_count', v_account_links_created_count,
    'skipped_count', v_skipped_count,
    'remaining_open_holds_count', v_remaining_open_holds_count,
    'remaining_by_reason', v_remaining_by_reason,
    'eligible_items', v_eligible_items,
    'merged_items', v_merged_items,
    'skipped_items', v_skipped_items
  );
end;
$function$;

revoke all on function public.worker_identity_auto_merge_legacy_holds(uuid, boolean, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_auto_merge_legacy_holds(uuid, boolean, text)
  to service_role;

-- =============================================================================
-- SECTION 4: Owner Alignment & Fail-Closed Security / ACL Postcheck
-- =============================================================================

do $align_and_verify_worker_identity_uat_hotfix_r4$
declare
  v_service_rpcs text[] := array[
    'public.worker_identity_reconcile_legacy_hold(uuid, uuid, uuid[], text, uuid, text, date, text, text, text, date, text, text)',
    'public.worker_identity_auto_merge_legacy_holds(uuid, boolean, text)'
  ];
  v_internal_secdef_fns text[] := array[
    'public.worker_identity__internal_check_account_link_conflicts(text, uuid, uuid[])',
    'public.worker_identity__internal_auto_link_worker_account_entry(uuid)',
    'public.worker_identity__internal_evaluate_legacy_hold_cluster(uuid)'
  ];
  v_unique_fn_names text[] := array[
    'worker_identity__internal_check_account_link_conflicts',
    'worker_identity__internal_auto_link_worker_account_entry',
    'worker_identity__internal_evaluate_legacy_hold_cluster',
    'worker_identity_reconcile_legacy_hold',
    'worker_identity_auto_merge_legacy_holds'
  ];
  v_fn_name text;
  v_overload_count integer;
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_base_owner_oid oid;
  v_base_owner name;
  v_base_owner_bypassrls boolean := false;
  v_can_set_owner boolean := false;
  v_rec record;
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Worker Identity UAT hotfix R4 postcheck failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  foreach v_fn_name in array v_unique_fn_names loop
    select count(*)::integer
      into v_overload_count
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = v_fn_name;

    if v_overload_count <> 1 then
      raise exception 'Worker Identity UAT hotfix R4 postcheck failed: expected exactly 1 overload for %, got %', v_fn_name, v_overload_count
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity UAT hotfix R4 postcheck failed: missing service RPC %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);
    execute pg_catalog.format('grant execute on function %s to service_role', v_sig);

    select p.prosecdef, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'Worker Identity UAT hotfix R4 postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity UAT hotfix R4 postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_secdef_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity UAT hotfix R4 postcheck failed: missing internal secdef fn %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);

    select p.prosecdef, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'Worker Identity UAT hotfix R4 postcheck failed: internal definer/search_path/BYPASSRLS invalid on %', v_sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity UAT hotfix R4 postcheck failed: internal ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;
end
$align_and_verify_worker_identity_uat_hotfix_r4$;

commit;
