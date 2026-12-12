-- =============================================================================
-- PR #104 Enhancement:
--   1. Allow uploader or Full Admin (BoD/Admin) to cancel intake rows/batches
--      that are still in PENDING confirmation (Cho xac nhan), with 0 new authz
--      capabilities, rolling back recruitment counts, transfer/loan holds &
--      notifications, CRM conversions/disputes, pending change requests, open
--      salary advance requests, and soft-archiving brand-new orphan NLD profiles
--      (with in-place worker_code reactivation if the same CCCD returns later).
--   2. Allow clicking any intake batch in "Toi da nhap" (historical & future,
--      plus all-QLDA scope toggle for Full Admin) to inspect all workers
--      entered in that batch.
--   3. Project submission_id, can_cancel_pending_intake, and
--      sibling_pending_intake_count on worker directory rows.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Soft-void columns on worker_profiles + batch-void revision source flows
-- -----------------------------------------------------------------------------

alter table public.worker_profiles
  add column if not exists voided_at timestamp with time zone null,
  add column if not exists voided_by_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  add column if not exists void_reason_id uuid null
    references public.direct_entry_restricted_reasons(reason_id) on delete restrict;

alter table public.worker_profiles
  drop constraint if exists worker_profiles_void_consistency_chk;

alter table public.worker_profiles
  add constraint worker_profiles_void_consistency_chk
  check (
    (voided_at is null and voided_by_user_id is null and void_reason_id is null)
    or (voided_at is not null and voided_by_user_id is not null)
  );

alter table public.worker_profile_revisions
  drop constraint if exists worker_profile_revisions_source_flow_check;

alter table public.worker_profile_revisions
  add constraint worker_profile_revisions_source_flow_check
  check (
    source_flow = any (
      array[
        'INTAKE_CREATE'::text,
        'INTAKE_UPDATE'::text,
        'PRIVILEGED_EDIT'::text,
        'ADMIN_CCCD_CORRECT'::text,
        'BACKFILL_APPLY'::text,
        'RECONCILE_MERGE'::text,
        'MAPPING_CORRECTION'::text,
        'BATCH_VOID_REVERT'::text,
        'BATCH_VOID_ARCHIVE'::text
      ]
    )
  );

drop index if exists public.worker_profiles_active_cccd12_uidx;
create unique index worker_profiles_active_cccd12_uidx
  on public.worker_profiles (national_id_normalized)
  where national_id_normalized is not null
    and national_id_kind = 'CCCD_12'
    and merged_into_worker_id is null
    and voided_at is null;

-- -----------------------------------------------------------------------------
-- 2. Exclude soft-voided orphan worker_profiles from read/lookup/hold guards
--    and reactivate original NLD worker_code in-place when CCCD is re-entered
-- -----------------------------------------------------------------------------

create or replace function public.worker_identity__trg_review_holds_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if new.hold_status = 'OPEN'
     and new.hold_reason not in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED') then
    perform pg_catalog.pg_advisory_xact_lock(
      public.worker_identity_cccd_lock_key(new.national_id_normalized)
    );

    if coalesce(pg_catalog.current_setting('app.worker_identity_resolving_hold', true), '') <> 'true'
       and exists (
         select 1
           from public.worker_profiles wp
          where wp.national_id_normalized = new.national_id_normalized
            and wp.national_id_kind = 'CCCD_12'
            and wp.merged_into_worker_id is null
            and wp.voided_at is null
       ) then
      raise exception 'WORKER_IDENTITY_PROFILE_ALREADY_EXISTS' using errcode = 'PT409';
    end if;
  end if;

  return new;
end;
$function$;

revoke all on function public.worker_identity__trg_review_holds_guard()
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_resolve_canonical_worker_id(
  p_worker_id uuid
)
returns uuid
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cur uuid := p_worker_id;
  v_next uuid;
  v_voided_at timestamp with time zone;
  v_hops integer := 0;
begin
  if p_worker_id is null then
    return null;
  end if;

  loop
    select wp.merged_into_worker_id, wp.voided_at
      into v_next, v_voided_at
      from public.worker_profiles wp
     where wp.worker_id = v_cur;

    if not found then
      return null;
    end if;

    if v_next is null then
      if v_voided_at is not null then
        return null;
      end if;
      return v_cur;
    end if;

    v_hops := v_hops + 1;
    if v_hops > 16 then
      raise exception 'WORKER_PROFILE_MERGE_CYCLE' using errcode = '55000';
    end if;
    v_cur := v_next;
  end loop;
end;
$function$;

revoke all on function public.worker_identity__internal_resolve_canonical_worker_id(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_can_view_profile(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_worker_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today date := public.direct_entry_authorization_date();
  v_wp public.worker_profiles%rowtype;
  v_authz_managed boolean := false;
  v_tl_team_id uuid := null;
  v_link_count integer := 0;
  v_recruiter_id uuid := null;
  v_target_root_worker_id uuid := null;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if p_worker_id is null then
    return false;
  end if;

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = p_worker_id;

  if not found or v_wp.voided_at is not null then
    return false;
  end if;

  if public.worker_identity__internal_has_global_view(p_app_user_id) then
    return true;
  end if;

  if v_wp.created_by_user_id = p_app_user_id then
    return true;
  end if;

  if not public.direct_entry_authz__internal_is_external_account(p_app_user_id)
     and not public.crm__internal_is_bod_viewer_only(p_app_user_id) then
    v_target_root_worker_id := coalesce(
      public.crm__internal_resolve_root_worker_id(p_worker_id),
      p_worker_id
    );
    if exists (
      select 1
        from public.crm_conversions cv
        join public.crm_care_cycles c
          on c.care_cycle_id = cv.care_cycle_id
       where cv.status = 'WAITING_ENTRY'
         and cv.match_tier = 'TIER1_WORKER_ID'
         and cv.candidate_entry_id is null
         and cv.worker_id is not null
         and cv.target_project_id is not null
         and c.queue_state <> 'CLOSED'
         and not coalesce(c.archived_to_stop_care, false)
         and (
           cv.worker_id = v_target_root_worker_id
           or coalesce(public.crm__internal_resolve_root_worker_id(cv.worker_id), cv.worker_id) = v_target_root_worker_id
         )
         and public.salary_advance__internal_is_effective_project_manager(
               p_app_user_id,
               cv.target_project_id,
               v_today
             )
    ) then
      return true;
    end if;
  end if;

  begin
    v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_tl_team_id := null;
  end;

  select count(*)::integer
    into v_link_count
    from public.direct_entry_app_user_recruiter_links l
   where l.app_user_id = p_app_user_id
     and l.verified
     and l.is_current;

  if v_link_count = 1 then
    select l.recruiter_id
      into v_recruiter_id
      from public.direct_entry_app_user_recruiter_links l
      join public.recruiters r
        on r.recruiter_id = l.recruiter_id
       and r.active
      join public.direct_entry_app_users u
        on u.app_user_id = l.app_user_id
       and u.enabled
     where l.app_user_id = p_app_user_id
       and l.verified
       and l.is_current
       and not l.suspended_by_account_disable
       and l.valid_from <= v_today
       and (l.valid_to is null or (l.valid_to > l.valid_from and v_today < l.valid_to));
  end if;

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  return exists (
    select 1
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where e.worker_id = p_worker_id
       and e.deleted_at is null
       and e.voided_at is null
       and (
         e.created_by_user_id = p_app_user_id
         or (
           s.state <> 'DRAFT'
           and (
             public.direct_entry_actor_can_access_project(p_app_user_id, e.project_id)
             or (v_recruiter_id is not null and e.recruiter_id = v_recruiter_id)
             or (v_tl_team_id is not null and e.team_id = v_tl_team_id)
             or (
               coalesce(v_authz_managed, false)
               and e.team_id is not null
               and (
                 public.direct_entry_authz__internal_has_paired_capability(
                   p_app_user_id, 'entry_privileged_edit', 'CONTEXT_TEAM', e.team_id::text
                 )
                 or public.direct_entry_authz__internal_has_paired_capability(
                   p_app_user_id, 'change_review', 'CONTEXT_TEAM', e.team_id::text
                 )
               )
             )
           )
         )
       )
  );
end;
$function$;

revoke all on function public.worker_identity__internal_can_view_profile(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_inspect_cccd(
  p_cccd_12 text,
  p_exclude_entry_id uuid default null,
  p_exclude_worker_id uuid default null,
  p_exclude_worker_account_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cccd text := public.worker_identity_normalize_cccd_12(p_cccd_12);
  v_hold public.worker_identity_review_holds%rowtype;
  v_profile public.worker_profiles%rowtype;
  v_unmapped_count integer := 0;
  v_unmapped_ids uuid[] := '{}'::uuid[];
begin
  if v_cccd is null then
    raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
  end if;

  select count(*)::integer,
         coalesce((pg_catalog.array_agg(e.entry_id order by e.created_at asc, e.entry_id asc))[1:20], '{}'::uuid[])
    into v_unmapped_count, v_unmapped_ids
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
   where s.state = 'SUBMITTED'
     and e.deleted_at is null
     and e.voided_at is null
     and e.worker_id is null
     and (p_exclude_entry_id is null or e.entry_id <> p_exclude_entry_id)
     and (
       p_exclude_worker_account_id is null
       or not exists (
         select 1
           from public.worker_account_entry_links l
          where l.entry_id = e.entry_id
            and l.worker_account_id = p_exclude_worker_account_id
            and l.link_state = 'VERIFIED'
       )
     )
     and e.worker_details->'national_id'->>'state' = 'provided'
     and public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') = v_cccd;

  select h.*
    into v_hold
    from public.worker_identity_review_holds h
   where h.national_id_normalized = v_cccd
     and h.hold_status = 'OPEN'
     and h.hold_reason not in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED')
   limit 1;

  if found then
    return pg_catalog.jsonb_build_object(
      'status', 'NEEDS_RECONCILIATION',
      'reason', 'HOLD_OPEN',
      'hold_id', v_hold.hold_id,
      'hold_reason', v_hold.hold_reason,
      'unmapped_entry_count', v_unmapped_count,
      'unmapped_entry_ids', pg_catalog.to_jsonb(v_unmapped_ids)
    );
  end if;

  if v_unmapped_count > 0 then
    return pg_catalog.jsonb_build_object(
      'status', 'NEEDS_RECONCILIATION',
      'reason', 'UNMAPPED_LEGACY_ENTRIES',
      'hold_id', null,
      'hold_reason', null,
      'unmapped_entry_count', v_unmapped_count,
      'unmapped_entry_ids', pg_catalog.to_jsonb(v_unmapped_ids)
    );
  end if;

  select wp.*
    into v_profile
    from public.worker_profiles wp
   where wp.national_id_normalized = v_cccd
     and wp.national_id_kind = 'CCCD_12'
     and wp.merged_into_worker_id is null
     and wp.voided_at is null
     and (p_exclude_worker_id is null or wp.worker_id <> p_exclude_worker_id)
   limit 1;

  if found then
    return pg_catalog.jsonb_build_object(
      'status', 'EXISTING_PROFILE',
      'worker_id', v_profile.worker_id,
      'worker_code', v_profile.worker_code,
      'identity_status', v_profile.identity_status,
      'display_name', v_profile.display_name,
      'version', v_profile.version,
      'unmapped_entry_count', v_unmapped_count
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'status', 'NOT_FOUND',
    'unmapped_entry_count', 0
  );
end;
$function$;

revoke all on function public.worker_identity__internal_inspect_cccd(text, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity_create_profile_guarded(
  p_identity_status text,
  p_display_name text,
  p_national_id text default null,
  p_national_id_kind text default null,
  p_date_of_birth date default null,
  p_gender text default null,
  p_phone text default null,
  p_address text default null,
  p_national_id_issued_at date default null,
  p_national_id_issued_place text default null,
  p_profile_candidate_id uuid default null,
  p_actor_user_id uuid default null,
  p_source_flow text default 'INTAKE_CREATE'::text,
  p_reason_id uuid default null,
  p_reason_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_display_name text;
  v_display_name_norm text;
  v_nid_kind text;
  v_nid_norm text;
  v_stripped_nid text;
  v_worker_code text;
  v_profile public.worker_profiles%rowtype;
  v_voided_profile public.worker_profiles%rowtype;
  v_before_voided jsonb := null;
  v_field_provenance jsonb := null;
begin
  v_field_provenance := nullif(
    pg_catalog.current_setting('app.worker_identity_revision_field_provenance', true),
    ''
  )::jsonb;
  perform pg_catalog.set_config('app.worker_identity_revision_field_provenance', '', true);

  if p_identity_status is null
     or p_identity_status not in ('VERIFIED', 'PENDING_VERIFICATION', 'LEGACY_UNVERIFIED') then
    raise exception 'WORKER_IDENTITY_STATUS_INVALID' using errcode = '22023';
  end if;

  if p_source_flow is null
     or p_source_flow not in (
       'INTAKE_CREATE',
       'INTAKE_UPDATE',
       'PRIVILEGED_EDIT',
       'ADMIN_CCCD_CORRECT',
       'BACKFILL_APPLY',
       'RECONCILE_MERGE',
       'MAPPING_CORRECTION'
     ) then
    raise exception 'WORKER_IDENTITY_SOURCE_FLOW_INVALID' using errcode = '22023';
  end if;

  v_display_name := pg_catalog.regexp_replace(
    pg_catalog.btrim(normalize(coalesce(p_display_name, ''), NFC)),
    '\s+',
    ' ',
    'g'
  );
  if pg_catalog.length(v_display_name) < 1 or pg_catalog.length(v_display_name) > 256 then
    raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;
  v_display_name_norm := public.worker_identity_normalize_name(v_display_name);

  if p_identity_status in ('VERIFIED', 'PENDING_VERIFICATION') then
    if p_national_id_kind is not null and p_national_id_kind <> 'CCCD_12' then
      raise exception 'WORKER_NATIONAL_ID_KIND_INVALID' using errcode = '22023';
    end if;
    v_nid_kind := 'CCCD_12';
    v_nid_norm := public.worker_identity_normalize_cccd_12(p_national_id);
    if v_nid_norm is null then
      raise exception 'WORKER_CCCD_12_INVALID' using errcode = '22023';
    end if;
  else
    if p_national_id is null or pg_catalog.btrim(p_national_id) = '' then
      if p_national_id_kind is not null then
        raise exception 'WORKER_NATIONAL_ID_KIND_INVALID' using errcode = '22023';
      end if;
      v_nid_kind := null;
      v_nid_norm := null;
    else
      v_stripped_nid := pg_catalog.regexp_replace(p_national_id, '[\s.-]+', '', 'g');
      if p_national_id_kind = 'CMND_9' then
        if v_stripped_nid !~ '^[0-9]{9}$' or v_stripped_nid = '000000000' then
          raise exception 'WORKER_CMND_9_INVALID' using errcode = '22023';
        end if;
        v_nid_kind := 'CMND_9';
        v_nid_norm := v_stripped_nid;
      elsif p_national_id_kind = 'CCCD_12' then
        v_nid_norm := public.worker_identity_normalize_cccd_12(p_national_id);
        if v_nid_norm is null then
          raise exception 'WORKER_CCCD_12_INVALID' using errcode = '22023';
        end if;
        v_nid_kind := 'CCCD_12';
      elsif p_national_id_kind is null then
        v_nid_norm := public.worker_identity_normalize_cccd_12(p_national_id);
        if v_nid_norm is not null then
          v_nid_kind := 'CCCD_12';
        elsif v_stripped_nid ~ '^[0-9]{9}$' and v_stripped_nid <> '000000000' then
          v_nid_kind := 'CMND_9';
          v_nid_norm := v_stripped_nid;
        else
          raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
        end if;
      else
        raise exception 'WORKER_NATIONAL_ID_KIND_INVALID' using errcode = '22023';
      end if;
    end if;
  end if;

  if v_nid_kind = 'CCCD_12' and v_nid_norm is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      public.worker_identity_cccd_lock_key(v_nid_norm)
    );

    if coalesce(pg_catalog.current_setting('app.worker_identity_resolving_hold', true), '') <> 'true'
       and exists (
         select 1
           from public.worker_identity_review_holds h
          where h.national_id_normalized = v_nid_norm
            and h.hold_status = 'OPEN'
       ) then
      raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED' using errcode = 'PT409';
    end if;

    if exists (
      select 1
        from public.worker_profiles wp
       where wp.national_id_normalized = v_nid_norm
         and wp.national_id_kind = 'CCCD_12'
         and wp.merged_into_worker_id is null
         and wp.voided_at is null
    ) then
      raise exception 'WORKER_IDENTITY_DUPLICATE_CCCD' using errcode = '23505';
    end if;

    select wp.*
      into v_voided_profile
      from public.worker_profiles wp
     where wp.national_id_normalized = v_nid_norm
       and wp.national_id_kind = 'CCCD_12'
       and wp.merged_into_worker_id is null
       and wp.voided_at is not null
     order by wp.updated_at desc, wp.worker_id asc
     limit 1
     for update;

    if found then
      v_before_voided := pg_catalog.to_jsonb(v_voided_profile);

      update public.worker_profiles
         set identity_status = p_identity_status,
             display_name = v_display_name,
             display_name_norm = v_display_name_norm,
             date_of_birth = p_date_of_birth,
             gender = p_gender,
             phone = p_phone,
             address = p_address,
             national_id_issued_at = p_national_id_issued_at,
             national_id_issued_place = p_national_id_issued_place,
             profile_candidate_id = p_profile_candidate_id,
             voided_at = null,
             voided_by_user_id = null,
             void_reason_id = null,
             created_by_user_id = coalesce(p_actor_user_id, created_by_user_id),
             updated_by_user_id = p_actor_user_id,
             version = version + 1
       where worker_id = v_voided_profile.worker_id
       returning * into v_profile;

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
      )
      values (
        v_profile.worker_id,
        v_profile.version,
        p_source_flow,
        p_actor_user_id,
        array[
          'identity_status',
          'display_name',
          'date_of_birth',
          'gender',
          'phone',
          'address',
          'national_id_issued_at',
          'national_id_issued_place',
          'profile_candidate_id',
          'voided_at'
        ],
        v_before_voided,
        pg_catalog.to_jsonb(v_profile),
        p_reason_id,
        coalesce(p_reason_note, 'reactivated_from_voided_intake'),
        v_field_provenance
      );

      return pg_catalog.to_jsonb(v_profile);
    end if;
  end if;

  v_worker_code := public.worker_identity_allocate_worker_code();

  insert into public.worker_profiles (
    worker_code,
    identity_status,
    national_id_normalized,
    national_id_kind,
    display_name,
    display_name_norm,
    date_of_birth,
    gender,
    phone,
    address,
    national_id_issued_at,
    national_id_issued_place,
    profile_candidate_id,
    created_by_user_id,
    updated_by_user_id
  )
  values (
    v_worker_code,
    p_identity_status,
    v_nid_norm,
    v_nid_kind,
    v_display_name,
    v_display_name_norm,
    p_date_of_birth,
    p_gender,
    p_phone,
    p_address,
    p_national_id_issued_at,
    p_national_id_issued_place,
    p_profile_candidate_id,
    p_actor_user_id,
    p_actor_user_id
  )
  returning * into v_profile;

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
  )
  values (
    v_profile.worker_id,
    1,
    p_source_flow,
    p_actor_user_id,
    array[
      'worker_code',
      'identity_status',
      'national_id_normalized',
      'national_id_kind',
      'display_name',
      'date_of_birth',
      'gender',
      'phone',
      'address',
      'national_id_issued_at',
      'national_id_issued_place',
      'profile_candidate_id'
    ],
    null,
    pg_catalog.to_jsonb(v_profile),
    p_reason_id,
    p_reason_note,
    v_field_provenance
  );

  return pg_catalog.to_jsonb(v_profile);
end;
$function$;

revoke all on function public.worker_identity_create_profile_guarded(
  text, text, text, text, date, text, text, text, date, text, uuid, uuid, text, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_create_profile_guarded(
  text, text, text, text, date, text, text, text, date, text, uuid, uuid, text, uuid, text
) to service_role;

create or replace function public.worker_identity_resolve_code(
  p_code text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_raw text := pg_catalog.btrim(coalesce(p_code, ''));
  v_code text;
  v_alias public.worker_code_aliases%rowtype;
  v_profile public.worker_profiles%rowtype;
  v_entry record;
  v_orig_worker_id uuid := null;
  v_hops integer := 0;
begin
  if v_raw = '' then
    return jsonb_build_object(
      'found', false,
      'input_code', p_code,
      'resolution_kind', null,
      'worker_id', null,
      'worker_code', null,
      'entry_id', null,
      'identity_status', null,
      'merged_from_worker_id', null
    );
  end if;

  if v_raw ~* '^NLD-[0-9]{7,}$' then
    v_code := pg_catalog.upper(v_raw);
  elsif v_raw ~* '^hrp-[0-9]{4}-[0-9]{6}$' then
    v_code := pg_catalog.lower(v_raw);
  else
    v_code := v_raw;
  end if;

  select *
    into v_alias
    from public.worker_code_aliases a
   where a.alias_code = v_code
     and a.is_active = true;

  if found then
    select *
      into v_profile
      from public.worker_profiles wp
     where wp.worker_id = v_alias.worker_id;

    v_orig_worker_id := v_profile.worker_id;
    while found and v_profile.merged_into_worker_id is not null and v_hops < 16 loop
      v_hops := v_hops + 1;
      select *
        into v_profile
        from public.worker_profiles wp
       where wp.worker_id = v_profile.merged_into_worker_id;
    end loop;

    if found and v_profile.voided_at is null then
      return jsonb_build_object(
        'found', true,
        'input_code', v_code,
        'resolution_kind', v_alias.alias_kind,
        'worker_id', v_profile.worker_id,
        'worker_code', v_profile.worker_code,
        'entry_id', v_alias.entry_id,
        'identity_status', v_profile.identity_status,
        'merged_from_worker_id', case when v_hops > 0 then v_orig_worker_id else null end
      );
    end if;
  end if;

  select *
    into v_profile
    from public.worker_profiles wp
   where wp.worker_code = v_code;

  if found then
    v_orig_worker_id := v_profile.worker_id;
    while found and v_profile.merged_into_worker_id is not null and v_hops < 16 loop
      v_hops := v_hops + 1;
      select *
        into v_profile
        from public.worker_profiles wp
       where wp.worker_id = v_profile.merged_into_worker_id;
    end loop;

    if found and v_profile.voided_at is null then
      return jsonb_build_object(
        'found', true,
        'input_code', v_code,
        'resolution_kind', case when v_hops > 0 then 'MERGED_WORKER_PROFILE' else 'ACTIVE_WORKER_PROFILE' end,
        'worker_id', v_profile.worker_id,
        'worker_code', v_profile.worker_code,
        'entry_id', null,
        'identity_status', v_profile.identity_status,
        'merged_from_worker_id', case when v_hops > 0 then v_orig_worker_id else null end
      );
    end if;
  end if;

  select de.entry_id, de.worker_id
    into v_entry
    from public.direct_entries de
   where de.employee_code = v_code
     and de.deleted_at is null
     and de.voided_at is null
   limit 1;

  if found then
    if v_entry.worker_id is not null then
      select *
        into v_profile
        from public.worker_profiles wp
       where wp.worker_id = v_entry.worker_id;

      v_orig_worker_id := v_profile.worker_id;
      while found and v_profile.merged_into_worker_id is not null and v_hops < 16 loop
        v_hops := v_hops + 1;
        select *
          into v_profile
          from public.worker_profiles wp
         where wp.worker_id = v_profile.merged_into_worker_id;
      end loop;

      if found and v_profile.voided_at is null then
        return jsonb_build_object(
          'found', true,
          'input_code', v_code,
          'resolution_kind', 'DIRECT_ENTRY_MAPPED',
          'worker_id', v_profile.worker_id,
          'worker_code', v_profile.worker_code,
          'entry_id', v_entry.entry_id,
          'identity_status', v_profile.identity_status,
          'merged_from_worker_id', case when v_hops > 0 then v_orig_worker_id else null end
        );
      end if;
    end if;

    return jsonb_build_object(
      'found', true,
      'input_code', v_code,
      'resolution_kind', 'UNMAPPED_LEGACY_ENTRY',
      'worker_id', null,
      'worker_code', null,
      'entry_id', v_entry.entry_id,
      'identity_status', null,
      'merged_from_worker_id', null
    );
  end if;

  return jsonb_build_object(
    'found', false,
    'input_code', v_code,
    'resolution_kind', null,
    'worker_id', null,
    'worker_code', null,
    'entry_id', null,
    'identity_status', null,
    'merged_from_worker_id', null
  );
end;
$function$;

revoke all on function public.worker_identity_resolve_code(text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_resolve_code(text)
  to service_role;

create or replace function public.worker_identity__internal_assert_no_closed_episode_overlap(
  p_worker_id uuid,
  p_national_id_12 text,
  p_candidate_start date,
  p_candidate_end date default null,
  p_exclude_entry_id uuid default null,
  p_same_submission_id uuid default null,
  p_exclude_entry_ids uuid[] default null,
  p_candidate_temp_loan_project_id text default null
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_worker_id uuid;
  v_cccd_12 text;
  v_conflict record;
begin
  if p_candidate_start is null then
    return;
  end if;

  if p_candidate_end is not null and p_candidate_end < p_candidate_start then
    raise exception 'PROFILE_DATE_INVALID' using errcode = '22023';
  end if;

  v_worker_id := case
    when p_worker_id is not null then coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id),
      p_worker_id
    )
    else null
  end;

  v_cccd_12 := public.worker_identity_normalize_cccd_12(p_national_id_12);
  if v_cccd_12 is null and v_worker_id is not null then
    select wp.national_id_normalized
      into v_cccd_12
      from public.worker_profiles wp
     where wp.worker_id = v_worker_id
       and wp.national_id_kind = 'CCCD_12'
       and wp.voided_at is null;
  elsif v_worker_id is null and v_cccd_12 is not null then
    select wp.worker_id
      into v_worker_id
      from public.worker_profiles wp
     where wp.national_id_kind = 'CCCD_12'
       and wp.national_id_normalized = v_cccd_12
       and wp.merged_into_worker_id is null
       and wp.voided_at is null
     limit 1;
  end if;

  if v_worker_id is null and v_cccd_12 is null then
    return;
  end if;

  select e.entry_id,
         e.project_id,
         coalesce(prj.display_name, e.project_id) as project_name,
         e.first_work_date,
         st.closed_end_date
    into v_conflict
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
    left join public.direct_entry_projects prj
      on prj.project_id = e.project_id
    cross join lateral (
      select ev.status,
             coalesce(ev.leave_date, ev.effective_date) as closed_end_date
        from public.direct_entry_employment_status_events ev
       where ev.entry_id = e.entry_id
         and not exists (
           select 1
             from public.direct_entry_employment_status_events sup
            where sup.supersedes_event_id = ev.event_id
         )
       order by ev.version desc
       limit 1
    ) st
   where e.deleted_at is null
     and e.voided_at is null
     and e.loan_rejected_at is null
     and (
       s.state in ('SUBMITTED', 'REVIEW')
       or (p_same_submission_id is not null and e.submission_id = p_same_submission_id)
     )
     and (p_exclude_entry_id is null or e.entry_id <> p_exclude_entry_id)
     and (p_exclude_entry_id is null or e.loan_home_entry_id is distinct from p_exclude_entry_id)
     and (p_exclude_entry_ids is null or not (e.entry_id = any(p_exclude_entry_ids)))
     and (
       p_candidate_temp_loan_project_id is null
       or not (
         e.assignment_kind = 'TEMPORARY_LOAN'
         and e.project_id is distinct from p_candidate_temp_loan_project_id
         and e.first_work_date = st.closed_end_date
         and p_candidate_start = st.closed_end_date
       )
     )
     and (
       (
         v_worker_id is not null
         and (
           e.worker_id = v_worker_id
           or exists (
             select 1
               from public.worker_profiles wp_alias
              where wp_alias.worker_id = e.worker_id
                and wp_alias.merged_into_worker_id = v_worker_id
           )
         )
       )
       or (
         v_cccd_12 is not null
         and coalesce(e.worker_details->'national_id'->>'state', 'omitted') = 'provided'
         and public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') = v_cccd_12
       )
     )
     and st.status = 'OFF'
     and st.closed_end_date is not null
     and p_candidate_start <= st.closed_end_date
     and (p_candidate_end is null or e.first_work_date <= p_candidate_end)
   order by e.first_work_date asc, e.entry_id asc
   limit 1;

  if found then
    raise exception 'worker_closed_episode_overlap'
      using errcode = '23P01',
            detail = pg_catalog.jsonb_build_object(
              'code', 'WORKER_CLOSED_EPISODE_OVERLAP',
              'conflicting_entry_id', v_conflict.entry_id,
              'conflicting_project_id', v_conflict.project_id,
              'conflicting_project_name', v_conflict.project_name,
              'closed_start_date', pg_catalog.to_char(v_conflict.first_work_date, 'YYYY-MM-DD'),
              'closed_end_date', pg_catalog.to_char(v_conflict.closed_end_date, 'YYYY-MM-DD')
            )::text;
  end if;
end;
$function$;

revoke all on function public.worker_identity__internal_assert_no_closed_episode_overlap(
  uuid, text, date, date, uuid, uuid, uuid[], text
) from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_assert_no_reopen_active_conflict(
  p_entry public.direct_entries
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_worker_id uuid := null;
  v_cccd_12 text := null;
begin
  if p_entry.assignment_kind = 'TEMPORARY_LOAN' then
    if p_entry.loan_rejected_at is not null then
      raise exception 'LOAN_ALREADY_REJECTED' using errcode = 'PT409';
    end if;
  end if;

  if p_entry.worker_id is not null then
    v_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(p_entry.worker_id),
      p_entry.worker_id
    );
  end if;
  if coalesce(p_entry.worker_details->'national_id'->>'state', 'omitted') = 'provided' then
    v_cccd_12 := public.worker_identity_normalize_cccd_12(p_entry.worker_details->'national_id'->>'value');
  end if;
  if v_cccd_12 is null and v_worker_id is not null then
    select wp.national_id_normalized
      into v_cccd_12
      from public.worker_profiles wp
     where wp.worker_id = v_worker_id
       and wp.national_id_kind = 'CCCD_12'
       and wp.voided_at is null;
  elsif v_worker_id is null and v_cccd_12 is not null then
    select wp.worker_id
      into v_worker_id
      from public.worker_profiles wp
     where wp.national_id_kind = 'CCCD_12'
       and wp.national_id_normalized = v_cccd_12
       and wp.merged_into_worker_id is null
       and wp.voided_at is null
     limit 1;
  end if;

  if v_worker_id is null and v_cccd_12 is null then
    return;
  end if;

  if p_entry.assignment_kind = 'TEMPORARY_LOAN' then
    if exists (
      select 1
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
        cross join lateral (
          select ev.status
            from public.direct_entry_employment_status_events ev
           where ev.entry_id = e.entry_id
             and not exists (
               select 1
                 from public.direct_entry_employment_status_events sup
                where sup.supersedes_event_id = ev.event_id
             )
           order by ev.version desc
           limit 1
        ) st
       where e.entry_id <> p_entry.entry_id
         and e.project_id = p_entry.project_id
         and e.deleted_at is null
         and e.voided_at is null
         and s.state in ('SUBMITTED', 'REVIEW')
         and (
           (v_worker_id is not null and e.worker_id = v_worker_id)
           or (
             v_cccd_12 is not null
             and coalesce(e.worker_details->'national_id'->>'state', 'omitted') = 'provided'
             and public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') = v_cccd_12
           )
         )
         and coalesce(st.status, 'UNCONFIRMED') in ('ON', 'UNCONFIRMED')
    ) then
      raise exception 'LOAN_ALREADY_ACTIVE_AT_PROJECT' using errcode = 'PT409';
    end if;
    return;
  end if;

  if exists (
    select 1
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      cross join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
           and not exists (
             select 1
               from public.direct_entry_employment_status_events sup
              where sup.supersedes_event_id = ev.event_id
           )
         order by ev.version desc
         limit 1
      ) st
     where e.entry_id <> p_entry.entry_id
       and e.assignment_kind = 'STANDARD'
       and e.deleted_at is null
       and e.voided_at is null
       and s.state in ('SUBMITTED', 'REVIEW')
       and (
         (
           v_worker_id is not null
           and (
             e.worker_id = v_worker_id
             or exists (
               select 1
                 from public.worker_profiles wp_alias
                where wp_alias.worker_id = e.worker_id
                  and wp_alias.merged_into_worker_id = v_worker_id
             )
           )
         )
         or (
           v_cccd_12 is not null
           and coalesce(e.worker_details->'national_id'->>'state', 'omitted') = 'provided'
           and public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') = v_cccd_12
         )
       )
       and coalesce(st.status, 'UNCONFIRMED') in ('ON', 'UNCONFIRMED')
  ) then
    raise exception 'worker_active_episode_exists' using errcode = '23505';
  end if;
end;
$function$;

revoke all on function public.worker_identity__internal_assert_no_reopen_active_conflict(
  public.direct_entries
) from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_assert_no_duplicate_episode(
  p_worker_id uuid,
  p_project_id text,
  p_first_work_date date,
  p_exclude_entry_id uuid default null,
  p_same_submission_id uuid default null,
  p_national_id_12 text default null
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_worker_id uuid;
  v_cccd_12 text;
  v_candidate_end date := null;
  v_entry_status text := null;
  v_entry_end date := null;
begin
  if p_project_id is null or p_first_work_date is null then
    return;
  end if;

  v_worker_id := case
    when p_worker_id is not null then coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id),
      p_worker_id
    )
    else null
  end;

  v_cccd_12 := public.worker_identity_normalize_cccd_12(p_national_id_12);
  if v_cccd_12 is null and v_worker_id is not null then
    select wp.national_id_normalized
      into v_cccd_12
      from public.worker_profiles wp
     where wp.worker_id = v_worker_id
       and wp.national_id_kind = 'CCCD_12'
       and wp.voided_at is null;
  elsif v_worker_id is null and v_cccd_12 is not null then
    select wp.worker_id
      into v_worker_id
      from public.worker_profiles wp
     where wp.national_id_kind = 'CCCD_12'
       and wp.national_id_normalized = v_cccd_12
       and wp.merged_into_worker_id is null
       and wp.voided_at is null
     limit 1;
  end if;

  if v_worker_id is null and v_cccd_12 is null then
    return;
  end if;

  if exists (
    select 1
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where e.project_id = p_project_id
       and e.first_work_date = p_first_work_date
       and e.deleted_at is null
       and e.voided_at is null
       and (
         s.state in ('SUBMITTED', 'REVIEW')
         or (p_same_submission_id is not null and e.submission_id = p_same_submission_id)
       )
       and (p_exclude_entry_id is null or e.entry_id <> p_exclude_entry_id)
       and (
         (v_worker_id is not null and e.worker_id = v_worker_id)
         or (
           v_cccd_12 is not null
           and coalesce(e.worker_details->'national_id'->>'state', 'omitted') = 'provided'
           and public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') = v_cccd_12
         )
       )
  ) then
    raise exception 'WORKER_DUPLICATE_EPISODE' using errcode = 'PT409';
  end if;

  if coalesce(pg_catalog.current_setting('app.worker_identity_skip_overlap_in_dup_check', true), '') <> 'true' then
    if p_exclude_entry_id is not null then
      select ev.status, coalesce(ev.leave_date, ev.effective_date)
        into v_entry_status, v_entry_end
        from public.direct_entry_employment_status_events ev
       where ev.entry_id = p_exclude_entry_id
         and not exists (
           select 1
             from public.direct_entry_employment_status_events sup
            where sup.supersedes_event_id = ev.event_id
         )
       order by ev.version desc
       limit 1;
      if v_entry_status = 'OFF' then
        v_candidate_end := v_entry_end;
      end if;
    end if;

    if v_candidate_end is null then
      v_candidate_end := nullif(pg_catalog.current_setting('app.worker_identity_candidate_end_date', true), '')::date;
    end if;

    perform public.worker_identity__internal_assert_no_closed_episode_overlap(
      v_worker_id,
      v_cccd_12,
      p_first_work_date,
      v_candidate_end,
      p_exclude_entry_id,
      p_same_submission_id,
      null
    );
  end if;
end;
$function$;

revoke all on function public.worker_identity__internal_assert_no_duplicate_episode(
  uuid, text, date, uuid, uuid, text
) from public, anon, authenticated, service_role;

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
         and wp.voided_at is null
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
         and wp.voided_at is null
      union
      select wp.worker_id as cw
        from public.worker_profiles wp
       where v_hold.worker_id is not null
         and wp.worker_id = coalesce(
           public.worker_identity__internal_resolve_canonical_worker_id(v_hold.worker_id),
           v_hold.worker_id
         )
         and wp.merged_into_worker_id is null
         and wp.voided_at is null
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

  -- Identity is matched by CCCD. A valid name is required only to create a new profile.
  if v_profile_mode = 'CREATE_NEW' and not exists (
    select 1
      from public.direct_entries e
     where e.entry_id = any(v_unlinked_ids)
       and public.worker_identity__internal_normalize_field_value('display_name', e.worker_details) is not null
  ) then
    return pg_catalog.jsonb_build_object(
      'eligible', false,
      'skip_reason', 'MISSING_DISPLAY_NAME',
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

  -- Binding a legacy account changes portal reads to filter by worker_id.
  -- Leave it for review when a visible verified episode is outside this merge.
  if exists (
    select 1
      from public.worker_accounts wa
      join public.worker_account_entry_links l
        on l.worker_account_id = wa.worker_account_id
       and l.link_state = 'VERIFIED'
      join public.direct_entries e on e.entry_id = l.entry_id
      join public.direct_entry_submissions s on s.submission_id = e.submission_id
     where wa.worker_account_id = (v_acct_check->>'worker_account_id')::uuid
       and wa.worker_id is null
       and wa.account_state = 'ACTIVE'
       and e.worker_id is null
       and not (e.entry_id = any(v_unlinked_ids))
       and e.deleted_at is null
       and e.voided_at is null
       and s.state = 'SUBMITTED'
  ) then
    return pg_catalog.jsonb_build_object(
      'eligible', false,
      'skip_reason', 'ACCOUNT_LINK_CONFLICT',
      'acct_reason', 'ACCOUNT_HAS_UNLINKED_VERIFIED_HISTORY'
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
         and wp.voided_at is null
    ) then
      raise exception 'WORKER_IDENTITY_DUPLICATE_CCCD' using errcode = 'PT409';
    end if;
  else
    select wp.*
      into v_wp
      from public.worker_profiles wp
     where wp.worker_id = p_existing_worker_id
       and wp.merged_into_worker_id is null
       and wp.voided_at is null;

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
             and other_wp.voided_at is null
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

create or replace function public.worker_account_correct_cccd_admin(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_worker_account_id uuid,
  p_new_cccd text,
  p_reason text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_new_cccd text := public.worker_account__internal_normalize_cccd(p_new_cccd);
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_wa public.worker_accounts%rowtype;
  v_old_cccd text;
  v_peek_worker_id uuid := null;
  v_old_masked text;
  v_new_masked text;
  v_reason_id uuid;
  v_preserved_count integer := 0;
  v_entry_rec record;
  v_entry_before jsonb;
  v_entry_after jsonb;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_prior jsonb;
  v_result jsonb;
  v_wp public.worker_profiles%rowtype;
  v_profile_id uuid := null;
  v_wp_before jsonb;
  v_inspect jsonb;
  v_sib record;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_actor_app_user_id);

  if p_worker_account_id is null then
    raise exception 'WORKER_ACCOUNT_REQUIRED' using errcode = '22023';
  end if;
  if v_new_cccd is null then
    raise exception 'WORKER_CCCD_INVALID' using errcode = '22023';
  end if;
  if v_reason is not null and pg_catalog.length(v_reason) > 4000 then
    raise exception 'reason exceeds maximum length' using errcode = '22023';
  end if;
  if p_idempotency_key is null or pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) = 0
     or pg_catalog.length(p_idempotency_key) > 128 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_actor_app_user_id,
    'worker_account_correct_cccd_admin',
    p_idempotency_key,
    public.direct_entry_payload_hash(pg_catalog.jsonb_build_object(
      'worker_account_id', p_worker_account_id,
      'new_cccd', v_new_cccd,
      'reason', v_reason
    ))
  );
  if v_prior is not null then
    return v_prior;
  end if;

  select wa.cccd_normalized, wa.worker_id
    into v_old_cccd, v_peek_worker_id
    from public.worker_accounts wa
   where wa.worker_account_id = p_worker_account_id;

  if not found then
    raise exception 'WORKER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_peek_worker_id is not null then
    v_peek_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(v_peek_worker_id);
    if v_peek_worker_id is not null then
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('worker_identity_profile:' || v_peek_worker_id::text, 0)
      );
    end if;
  end if;

  if v_old_cccd < v_new_cccd then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_old_cccd, 0));
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_new_cccd, 0));
  elsif v_new_cccd < v_old_cccd then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_new_cccd, 0));
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_old_cccd, 0));
  else
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker_cccd:' || v_new_cccd, 0));
  end if;
  perform public.worker_identity__internal_lock_cccd_pair(v_old_cccd, v_new_cccd);

  select wa.*
    into v_wa
    from public.worker_accounts wa
   where wa.worker_account_id = p_worker_account_id
   for update;

  if not found then
    raise exception 'WORKER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_wa.cccd_normalized is distinct from v_old_cccd then
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;

  if v_wa.account_state = 'PROVISIONING' then
    raise exception 'WORKER_ACCOUNT_NOT_PROVISIONED' using errcode = 'PT409';
  end if;

  if exists (
    select 1
      from public.worker_accounts other
     where other.cccd_normalized = v_new_cccd
       and other.worker_account_id <> v_wa.worker_account_id
  ) then
    raise exception 'WORKER_CCCD_CONFLICT' using errcode = 'PT409';
  end if;

  if v_wa.worker_id is not null then
    v_profile_id := public.worker_identity__internal_resolve_canonical_worker_id(v_wa.worker_id);
    if v_profile_id is not null then
      select wp.*
        into v_wp
        from public.worker_profiles wp
       where wp.worker_id = v_profile_id
         and wp.merged_into_worker_id is null
         and wp.voided_at is null
       for update;
      if not found then
        v_profile_id := null;
      end if;
    end if;
  end if;

  if v_profile_id is null then
    select wp.*
      into v_wp
      from public.worker_profiles wp
     where wp.national_id_normalized = v_wa.cccd_normalized
       and wp.national_id_kind = 'CCCD_12'
       and wp.merged_into_worker_id is null
       and wp.voided_at is null
     for update;

    if found then
      v_profile_id := v_wp.worker_id;
    end if;
  end if;

  if v_new_cccd is distinct from v_wa.cccd_normalized then
    v_inspect := public.worker_identity__internal_inspect_cccd(
      v_new_cccd,
      p_exclude_worker_id => v_profile_id,
      p_exclude_worker_account_id => v_wa.worker_account_id
    );
    if v_inspect->>'status' = 'NEEDS_RECONCILIATION' then
      raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED' using errcode = 'PT409';
    elsif v_inspect->>'status' = 'EXISTING_PROFILE' then
      raise exception 'WORKER_CCCD_CONFLICT' using errcode = 'PT409';
    end if;
  end if;

  v_old_masked := public.worker_account__internal_mask_cccd(v_wa.cccd_normalized);
  v_new_masked := public.worker_account__internal_mask_cccd(v_new_cccd);
  v_reason_id := public.direct_entry_reason(
    p_actor_app_user_id,
    coalesce(v_reason, 'Hiệu chỉnh CCCD chủ sở hữu tài khoản NLĐ')
  );

  perform pg_catalog.set_config('app.worker_cccd_owner_correction', v_wa.worker_account_id::text, true);

  update public.worker_accounts
     set cccd_normalized = v_new_cccd,
         cccd_last4 = pg_catalog.right(v_new_cccd, 4),
         worker_id = coalesce(worker_id, v_profile_id),
         version = version + 1
   where worker_account_id = v_wa.worker_account_id
   returning * into v_wa;

  if v_profile_id is not null and (v_wp.national_id_normalized is distinct from v_new_cccd or v_wp.national_id_kind is distinct from 'CCCD_12') then
    v_wp_before := pg_catalog.to_jsonb(v_wp);

    update public.worker_profiles
       set national_id_normalized = v_new_cccd,
           national_id_kind = 'CCCD_12',
           version = version + 1,
           updated_by_user_id = p_actor_app_user_id
     where worker_id = v_profile_id
     returning * into v_wp;

    insert into public.worker_profile_revisions (
      worker_id, version, source_flow, actor_user_id, changed_fields,
      before_snapshot, after_snapshot, reason_id, reason_note
    ) values (
      v_wp.worker_id, v_wp.version, 'ADMIN_CCCD_CORRECT', p_actor_app_user_id,
      array['national_id_normalized'],
      v_wp_before, pg_catalog.to_jsonb(v_wp), v_reason_id, v_reason
    );
  end if;

  perform 1
    from public.direct_entries e
   where e.deleted_at is null
     and e.voided_at is null
     and (
       (v_profile_id is not null and e.worker_id = v_profile_id)
       or exists (
         select 1
           from public.worker_account_entry_links l
           join public.direct_entry_submissions s
             on s.submission_id = e.submission_id
          where l.entry_id = e.entry_id
            and l.worker_account_id = v_wa.worker_account_id
            and l.link_state = 'VERIFIED'
            and s.state = 'SUBMITTED'
       )
     )
   order by e.entry_id asc
   for update;

  for v_entry_rec in
    select l.link_id, e.entry_id, e.version, e.worker_details
      from public.worker_account_entry_links l
      join public.direct_entries e on e.entry_id = l.entry_id
      join public.direct_entry_submissions s on s.submission_id = e.submission_id
     where l.worker_account_id = v_wa.worker_account_id
       and l.link_state = 'VERIFIED'
       and s.state = 'SUBMITTED'
       and e.deleted_at is null
       and e.voided_at is null
     order by e.entry_id asc
     for update of l, e
  loop
    v_preserved_count := v_preserved_count + 1;

    if public.worker_account__internal_normalize_cccd(v_entry_rec.worker_details->'national_id'->>'value')
       is distinct from v_new_cccd then
      v_entry_before := public.direct_entry_entry_snapshot(v_entry_rec.entry_id);

      update public.direct_entries e
         set worker_details = pg_catalog.jsonb_set(
               e.worker_details,
               '{national_id}',
               pg_catalog.jsonb_build_object('state', 'provided', 'value', v_new_cccd),
               true
             ),
             version = e.version + 1
       where e.entry_id = v_entry_rec.entry_id
      returning e.version into v_entry_rec.version;

      v_entry_after := public.direct_entry_entry_snapshot(v_entry_rec.entry_id);
      perform public.direct_entry_write_revision(
        v_entry_rec.entry_id,
        p_actor_app_user_id,
        v_reason_id,
        v_entry_before,
        v_entry_after,
        v_entry_rec.version
      );

      update public.direct_entry_cccd_reconciliations
         set entered_national_id = v_new_cccd,
             updated_at = pg_catalog.clock_timestamp()
       where entry_id = v_entry_rec.entry_id;
    end if;

    update public.worker_account_entry_links l
       set verified_cccd_snapshot = v_new_cccd,
           verified_entry_version = v_entry_rec.version
     where l.link_id = v_entry_rec.link_id;
  end loop;

  if v_profile_id is not null and v_new_cccd is distinct from v_old_cccd then
    for v_sib in
      select e.entry_id, e.version, e.worker_details
        from public.direct_entries e
       where e.worker_id = v_profile_id
         and e.deleted_at is null
         and e.voided_at is null
         and (
           coalesce(e.worker_details->'national_id'->>'state', 'omitted') <> 'provided'
           or public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') is distinct from v_new_cccd
         )
       order by e.entry_id asc
       for update
    loop
      v_entry_before := public.direct_entry_entry_snapshot(v_sib.entry_id);

      update public.direct_entries e
         set worker_details = pg_catalog.jsonb_set(
               e.worker_details,
               '{national_id}',
               pg_catalog.jsonb_build_object('state', 'provided', 'value', v_new_cccd),
               true
             ),
             version = e.version + 1
       where e.entry_id = v_sib.entry_id;

      v_entry_after := public.direct_entry_entry_snapshot(v_sib.entry_id);
      perform public.direct_entry_write_revision(
        v_sib.entry_id,
        p_actor_app_user_id,
        v_reason_id,
        v_entry_before,
        v_entry_after,
        v_sib.version + 1
      );

      update public.direct_entry_cccd_reconciliations
         set entered_national_id = v_new_cccd,
             updated_at = pg_catalog.clock_timestamp()
       where entry_id = v_sib.entry_id;
    end loop;
  end if;

  perform pg_catalog.set_config('app.worker_cccd_owner_correction', '', true);

  insert into public.worker_account_events (
    worker_account_id, event_type, actor_auth_subject, actor_app_user_id,
    cccd_masked, payload, reason, created_at
  ) values (
    v_wa.worker_account_id,
    'CCCD_CORRECTED',
    p_auth_subject,
    p_actor_app_user_id,
    v_new_masked,
    pg_catalog.jsonb_build_object(
      'previous_cccd_masked', v_old_masked,
      'new_cccd_masked', v_new_masked,
      'worker_id', v_profile_id,
      'preserved_verified_link_count', v_preserved_count
    ),
    v_reason,
    v_now
  );

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields
  ) values (
    p_auth_subject, p_actor_app_user_id, 'worker_account_correct_cccd', 'entry_admin',
    v_wa.internal_login_code, 'all', 'APPLIED', v_reason_id,
    array['cccd_normalized', 'cccd_last4']
  );

  v_result := pg_catalog.jsonb_build_object(
    'ok', true,
    'worker_account_id', v_wa.worker_account_id,
    'worker_id', v_profile_id,
    'cccd_masked', v_new_masked,
    'cccd_last4', v_wa.cccd_last4,
    'previous_cccd_masked', v_old_masked,
    'preserved_verified_link_count', v_preserved_count,
    'version', v_wa.version
  );

  perform public.direct_entry_idempotency_finish(
    p_actor_app_user_id, 'worker_account_correct_cccd_admin', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.worker_account_correct_cccd_admin(uuid, uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_account_correct_cccd_admin(uuid, uuid, uuid, text, text, text)
  to service_role;

create or replace function public.crm__internal_resolve_root_worker_id(p_worker_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_curr uuid := p_worker_id;
  v_next uuid;
  v_voided timestamptz;
  v_hops integer := 0;
begin
  if v_curr is null then
    return null;
  end if;

  while v_hops < 8 loop
    select wp.merged_into_worker_id, wp.voided_at
      into v_next, v_voided
      from public.worker_profiles wp
     where wp.worker_id = v_curr;

    if not found then
      return null;
    end if;

    if v_next is null then
      if v_voided is not null then
        return null;
      end if;
      exit;
    end if;
    v_curr := v_next;
    v_hops := v_hops + 1;
  end loop;

  return v_curr;
end;
$function$;

revoke all on function public.crm__internal_resolve_root_worker_id(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.crm_check_phone_live_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_phone text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_phone text := public.crm__internal_normalize_phone(p_phone);
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_has_crm boolean := false;
  v_is_shared boolean := false;
  v_dnc boolean := false;
  v_open_cycle public.crm_care_cycles%rowtype;
  v_open_found boolean := false;
  v_prot_expires timestamptz := null;
  v_assigned_name text := null;
  v_existing_crm jsonb := null;
  v_former_worker jsonb := null;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');

  if v_phone is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  select
    pg_catalog.count(*) > 0,
    coalesce(pg_catalog.bool_or(cp.is_shared_phone), false),
    coalesce(pg_catalog.bool_or(ct.do_not_contact), false)
    into v_has_crm, v_is_shared, v_dnc
    from public.crm_contact_phones cp
    join public.crm_contacts ct on ct.contact_id = cp.contact_id
   where cp.phone_normalized = v_phone
     and cp.active = true;

  if v_has_crm then
    select c.*
      into v_open_cycle
      from public.crm_contact_phones cp
      join public.crm_care_cycles c on c.contact_id = cp.contact_id
     where cp.phone_normalized = v_phone
       and cp.active = true
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     order by (c.queue_state = 'ASSIGNED') desc, c.created_at desc
     limit 1;

    v_open_found := found;
    if v_open_found and v_open_cycle.queue_state = 'ASSIGNED' then
      v_prot_expires := public.crm__internal_cycle_protection_expires_at(v_open_cycle.care_cycle_id);
      v_assigned_name := public.crm__internal_resolve_user_display_name(v_open_cycle.assigned_app_user_id);
    end if;

    v_existing_crm := pg_catalog.jsonb_build_object(
      'exists', true,
      'is_shared_phone', v_is_shared,
      'do_not_contact', v_dnc,
      'open_queue_state', case when v_open_found then v_open_cycle.queue_state else null end,
      'is_protected', (
        v_open_found
        and v_open_cycle.queue_state = 'ASSIGNED'
        and v_prot_expires is not null
        and v_prot_expires > v_now
      ),
      'assigned_display_name', v_assigned_name,
      'protection_expires_at', public.crm__internal_iso_utc(v_prot_expires)
    );
  end if;

  with recursive matched_workers(worker_id) as (
    select wp.worker_id
      from public.worker_profiles wp
     where wp.merged_into_worker_id is null
       and wp.voided_at is null
       and wp.phone is not null
       and public.crm__internal_normalize_phone(wp.phone) = v_phone
    union
    select child.worker_id
      from public.worker_profiles child
      join matched_workers mw on child.merged_into_worker_id = mw.worker_id
  ),
  candidate_entry_ids as (
    select e.entry_id
      from public.direct_entries e
     where e.worker_id in (select mw.worker_id from matched_workers mw)
       and e.deleted_at is null
       and e.voided_at is null
    union
    select e.entry_id
      from public.direct_entries e
     where e.deleted_at is null
       and e.voided_at is null
       and (e.worker_details->'phone'->>'state') = 'provided'
       and public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value') = v_phone
  ),
  matched_entries as materialized (
    select
      e.entry_id,
      e.project_id,
      e.first_work_date,
      e.intake_confirmation_status,
      e.transfer_activation_pending,
      public.crm__internal_resolve_root_worker_id(e.worker_id) as root_worker_id,
      coalesce(wp.display_name, e.worker_details->>'display_name') as display_name,
      wp.worker_code,
      coalesce(
        'w:' || public.crm__internal_resolve_root_worker_id(e.worker_id)::text,
        case
          when e.worker_details->'national_id'->>'state' = 'provided'
               and public.direct_entry_is_canonical_national_id(
                 public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
               )
            then 'nid:' || public.direct_entry_canonical_national_id(e.worker_details->'national_id'->>'value')
          else 'e:' || e.entry_id::text
        end
      ) as person_key
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
     and s.state = 'SUBMITTED'
    left join public.worker_profiles wp
      on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
   where e.entry_id in (select ce.entry_id from candidate_entry_ids ce)
     and e.deleted_at is null
     and e.voided_at is null
  ),
  non_superseded_events as materialized (
    select ev.event_id, ev.entry_id, ev.status, ev.effective_date, ev.version
      from public.direct_entry_employment_status_events ev
     where ev.entry_id in (select me.entry_id from matched_entries me)
       and ev.effective_date <= v_auth_date
       and not exists (
         select 1 from public.direct_entry_employment_status_events r
          where r.supersedes_event_id = ev.event_id
       )
  ),
  latest_entry_status as (
    select distinct on (nse.entry_id)
      nse.entry_id,
      nse.status as latest_status
    from non_superseded_events nse
    order by nse.entry_id, nse.effective_date desc, nse.version desc, nse.event_id desc
  ),
  latest_entry_off as (
    select distinct on (nse.entry_id)
      nse.entry_id,
      nse.effective_date as last_off_date
    from non_superseded_events nse
    where nse.status = 'OFF'
    order by nse.entry_id, nse.effective_date desc, nse.version desc, nse.event_id desc
  ),
  ep as (
    select
      me.*,
      les.latest_status,
      leo.last_off_date
    from matched_entries me
    left join latest_entry_status les on les.entry_id = me.entry_id
    left join latest_entry_off leo on leo.entry_id = me.entry_id
  ),
  person_pool as (
    select
      ep.person_key,
      (pg_catalog.array_agg(ep.root_worker_id order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as worker_id,
      (pg_catalog.array_agg(ep.worker_code order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as worker_code,
      (pg_catalog.array_agg(ep.display_name order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as display_name,
      case
        when coalesce(pg_catalog.bool_or(ep.latest_status = 'ON'), false) then 'ON'
        when coalesce(pg_catalog.bool_or(ep.intake_confirmation_status = 'PENDING' or ep.transfer_activation_pending = true), false) then 'PENDING'
        when pg_catalog.max(ep.last_off_date) is not null then 'OFF'
        else 'UNKNOWN'
      end as current_status,
      (pg_catalog.array_agg(ep.project_id order by ep.last_off_date desc nulls last, ep.first_work_date desc, ep.entry_id desc))[1] as last_project_id,
      pg_catalog.max(ep.last_off_date) as last_off_date
    from ep
    group by ep.person_key
  )
  select pg_catalog.jsonb_build_object(
    'worker_id', pp.worker_id,
    'worker_code', pp.worker_code,
    'display_name', pp.display_name,
    'current_status', pp.current_status,
    'last_project_name', prj.display_name,
    'last_off_date', pp.last_off_date,
    'days_since_off', case
      when pp.last_off_date is not null then (v_auth_date - pp.last_off_date)::integer
      else null
    end
  )
    into v_former_worker
    from person_pool pp
    left join public.direct_entry_projects prj on prj.project_id = pp.last_project_id
   order by (pp.current_status = 'OFF') desc, pp.last_off_date desc nulls last, pp.worker_code asc nulls last
   limit 1;

  if v_former_worker is null then
    select pg_catalog.jsonb_build_object(
      'worker_id', wp.worker_id,
      'worker_code', wp.worker_code,
      'display_name', wp.display_name,
      'current_status', 'NO_ENTRIES',
      'last_project_name', null,
      'last_off_date', null,
      'days_since_off', null
    )
      into v_former_worker
      from public.worker_profiles wp
     where wp.merged_into_worker_id is null
       and wp.voided_at is null
       and wp.phone is not null
       and public.crm__internal_normalize_phone(wp.phone) = v_phone
     order by wp.created_at desc, wp.worker_id asc
     limit 1;
  end if;

  return pg_catalog.jsonb_build_object(
    'phone_normalized', v_phone,
    'existing_crm', v_existing_crm,
    'former_worker', v_former_worker
  );
end;
$function$;

revoke all on function public.crm_check_phone_live_v1(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_check_phone_live_v1(uuid, uuid, text)
  to service_role;

-- -----------------------------------------------------------------------------
-- 3. Project submission_id, can_cancel_pending_intake, and
--    sibling_pending_intake_count on worker directory rows
-- -----------------------------------------------------------------------------

create or replace function public.worker_identity_list_workers_filtered(
  p_actor_app_user_id uuid,
  p_scope text,
  p_worker_id uuid default null,
  p_intake_confirmation_status text default null,
  p_project_id text default null,
  p_search text default null,
  p_page_size integer default 25,
  p_authorization_date date default null,
  p_recruiter_id uuid default null,
  p_employment_status text default null,
  p_cursor text default null,
  p_first_work_date_from date default null,
  p_first_work_date_to date default null,
  p_provider_type text default null,
  p_labor_type text default null,
  p_include_worker_account_state boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_audience jsonb;
  v_scope text;
  v_recruiter_ids uuid[];
  v_project_ids text[];
  v_team_id uuid;
  v_is_full_admin boolean := false;
  v_can_own_submission boolean := false;
  v_can_provision boolean := false;
  v_team_leader_team_id uuid := null;
  v_page_size integer := coalesce(p_page_size, 25);
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_intake_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_intake_confirmation_status, ''))), '');
  v_provider_type text := nullif(pg_catalog.btrim(coalesce(p_provider_type, '')), '');
  v_labor_type text := nullif(pg_catalog.btrim(coalesce(p_labor_type, '')), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_target_worker_id uuid := null;
  v_cursor_stamp timestamp with time zone := null;
  v_cursor_id uuid := null;
  v_scanned integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_next_cursor text := null;
  v_summary jsonb := pg_catalog.jsonb_build_object('total_workers', 0, 'project_count', 0, 'recruiter_count', 0);
begin
  if p_actor_app_user_id is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  select u.auth_subject
    into v_auth_subject
    from public.direct_entry_app_users u
   where u.app_user_id = p_actor_app_user_id
     and u.enabled;

  if not found or v_auth_subject is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  v_audience := public.direct_entry_worker_directory_audience(
    v_auth_subject, p_actor_app_user_id, p_scope, v_project_id
  );
  v_scope := v_audience->>'scope';
  v_team_id := nullif(v_audience->>'team_id', '')::uuid;
  v_recruiter_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'recruiter_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'recruiter_ids')::uuid)
  end;
  v_project_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'project_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'project_ids'))
  end;

  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;
  if v_intake_status is not null and v_intake_status not in ('PENDING', 'CONFIRMED') then
    raise exception 'invalid intake confirmation status filter' using errcode = '22023';
  end if;
  if p_employment_status is not null and p_employment_status not in ('UNCONFIRMED', 'ON', 'OFF') then
    raise exception 'invalid employment status filter' using errcode = '22023';
  end if;
  if v_provider_type is not null and v_provider_type not in ('hrp', 'hrp_direct', 'hrp_ctv', 'vendor') then
    raise exception 'invalid provider type filter' using errcode = '22023';
  end if;
  if v_labor_type is not null and v_labor_type !~ '^[A-Z][A-Z0-9_]{0,63}$' then
    raise exception 'invalid labor type filter' using errcode = '22023';
  end if;
  if p_first_work_date_from is not null
     and p_first_work_date_to is not null
     and p_first_work_date_from > p_first_work_date_to then
    raise exception 'invalid first work date range' using errcode = '22023';
  end if;
  if p_cursor is not null then
    if p_cursor !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'invalid cursor' using errcode = '22023';
    end if;
    v_cursor_stamp := pg_catalog.split_part(p_cursor, '|', 1)::timestamp with time zone;
    v_cursor_id := pg_catalog.split_part(p_cursor, '|', 2)::uuid;
  end if;
  if v_search is not null then
    if pg_catalog.char_length(v_search) > 100 or v_search ~ '[[:cntrl:]]' then
      raise exception 'invalid worker search' using errcode = '22023';
    end if;
  end if;

  if p_worker_id is not null then
    v_target_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id),
      p_worker_id
    );
  end if;

  begin
    perform public.direct_entry_assert_actor_app_user_admin(v_auth_subject, p_actor_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  v_can_own_submission :=
    public.direct_entry_authz__internal_has_paired_capability(p_actor_app_user_id, 'submission_create', 'OWN', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_actor_app_user_id, 'submission_create', 'ALL', null);

  if coalesce(p_include_worker_account_state, false) then
    begin
      perform public.direct_entry_assert_actor_external_account_provisioner(v_auth_subject, p_actor_app_user_id);
      v_can_provision := true;
    exception when insufficient_privilege then
      v_can_provision := false;
    end;
  end if;

  begin
    v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      v_auth_subject, p_actor_app_user_id, null
    );
  exception when insufficient_privilege then
    v_team_leader_team_id := null;
  end;

  with candidates as (
    select e.entry_id,
           e.submission_id,
           s.created_by_user_id as submission_created_by_user_id,
           e.created_at,
           e.version,
           e.project_id,
           e.team_id,
           e.created_by_user_id,
           e.first_work_date,
           e.employee_code,
           e.worker_details,
           e.recruiter_id,
           e.provider_type,
           e.collaborator_id,
           col.display_name as collaborator_display_name,
           e.labor_type,
           (select lt.display_name from public.direct_entry_labor_types lt
             where lt.labor_type_key = e.labor_type) as labor_type_display,
           s.state,
           pr.display_name as project_display,
           rc.display_name as recruiter_display,
           st.status as employment_status,
           pay.state as payment_state,
           pay.account_number,
           pay.bank_id,
           pay.account_holder_name,
           pay.version as payment_version,
           e.worker_id,
           wp.worker_code,
           wp.version as worker_profile_version,
           wp.national_id_kind as wp_national_id_kind,
           wp.national_id_normalized as wp_national_id_normalized,
           e.intake_confirmation_status,
           e.intake_confirmed_at,
           e.transfer_source_entry_id,
           e.assignment_kind,
           e.loan_home_entry_id,
           loan_hp.display_name as loan_home_project_name,
           e.counts_for_recruitment_kpi
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      join public.recruiters rc
        on rc.recruiter_id = e.recruiter_id
      left join public.worker_profiles wp
        on wp.worker_id = e.worker_id
      left join public.collaborators col
        on col.collaborator_id = e.collaborator_id
      left join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.version desc
         limit 1
      ) st on true
      left join public.direct_entries loan_he
        on loan_he.entry_id = e.loan_home_entry_id
      left join public.direct_entry_projects loan_hp
        on loan_hp.project_id = loan_he.project_id
      left join public.direct_entry_payments pay
        on pay.entry_id = e.entry_id
     where e.deleted_at is null and e.voided_at is null
       and s.state = 'SUBMITTED'
       and (
         v_scope = 'all'
         or (v_scope = 'recruited' and e.recruiter_id = any(v_recruiter_ids))
         or (v_scope = 'managed' and e.project_id = any(v_project_ids))
         or (v_scope = 'team' and e.team_id = v_team_id)
       )
       and (v_target_worker_id is null or e.worker_id = v_target_worker_id)
       and (v_intake_status is null or e.intake_confirmation_status = v_intake_status)
       and (v_project_id is null or e.project_id = v_project_id)
       and (p_recruiter_id is null or e.recruiter_id = p_recruiter_id)
       and (p_employment_status is null or st.status = p_employment_status)
       and (p_first_work_date_from is null or e.first_work_date >= p_first_work_date_from)
       and (p_first_work_date_to is null or e.first_work_date <= p_first_work_date_to)
       and (
         v_provider_type is null
         or (v_provider_type = 'hrp' and e.provider_type = 'hrp')
         or (v_provider_type = 'hrp_direct' and e.provider_type = 'hrp' and e.collaborator_id is null)
         or (v_provider_type = 'hrp_ctv' and e.provider_type = 'hrp' and e.collaborator_id is not null)
         or (v_provider_type = 'vendor' and e.provider_type = 'vendor')
       )
       and (v_labor_type is null or e.labor_type = v_labor_type)
       and (
         v_search is null
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.worker_details->>'display_name', '')), pg_catalog.lower(v_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.employee_code, '')), pg_catalog.lower(v_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(wp.worker_code, '')), pg_catalog.lower(v_search)) > 0
         or (
           e.worker_id is not null
           and exists (
             select 1
               from public.worker_code_aliases wca
              where wca.worker_id = e.worker_id
                and wca.is_active
                and pg_catalog.strpos(pg_catalog.lower(wca.alias_code), pg_catalog.lower(v_search)) > 0
           )
         )
       )
  ),
  summary as (
    select count(*)::bigint as total_workers,
           count(distinct project_id)::bigint as project_count,
           count(distinct recruiter_id)::bigint as recruiter_count
      from candidates
  ),
  page as (
    select c.*,
           pg_catalog.to_char(c.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
             || '|' || c.entry_id::text as cursor
      from candidates c
     where v_cursor_stamp is null
        or (c.created_at, c.entry_id) < (v_cursor_stamp, v_cursor_id)
     order by c.created_at desc, c.entry_id desc
     limit v_page_size + 1
  ),
  trimmed as (
    select * from page order by created_at desc, entry_id desc limit v_page_size
  )
  select
    (select count(*)::int from page),
    (
      select coalesce(pg_catalog.jsonb_agg(
               (
                 pg_catalog.jsonb_build_object(
                   'entry_id', t.entry_id,
                   'submission_id', t.submission_id,
                   'entry_version', t.version,
                   'submission_state', t.state,
                   'employee_code', t.employee_code,
                   'display_name', t.worker_details->>'display_name',
                   'project_id', t.project_id,
                   'project_display', t.project_display,
                   'first_work_date', pg_catalog.to_char(t.first_work_date, 'YYYY-MM-DD'),
                   'labor_type', t.labor_type,
                   'labor_type_display', t.labor_type_display,
                   'employment_status', t.employment_status,
                   'recruiter_id', t.recruiter_id,
                   'recruiter_display', t.recruiter_display,
                   'provider_type', t.provider_type,
                   'collaborator_id', t.collaborator_id,
                   'collaborator_display_name', t.collaborator_display_name,
                   'worker_id', t.worker_id,
                   'worker_code', t.worker_code,
                   'intake_confirmation_status', t.intake_confirmation_status,
                   'intake_confirmed_at', case
                     when t.intake_confirmed_at is not null
                       then pg_catalog.to_char(t.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                     else null
                   end,
                   'transfer_source_entry_id', t.transfer_source_entry_id,
                   'assignment_kind', t.assignment_kind,
                   'loan_home_entry_id', t.loan_home_entry_id,
                   'loan_home_project_name', t.loan_home_project_name,
                   'counts_for_recruitment_kpi', t.counts_for_recruitment_kpi,
                   'active_loan_out_project_name', home_loan.active_loan_out_project_name,
                   'pending_loan_target_entry_id', home_loan.pending_loan_target_entry_id,
                   'pending_loan_target_project_name', home_loan.pending_loan_target_project_name,
                   'can_self_withdraw', false,
                   'can_cancel_pending_intake', (
                     t.intake_confirmation_status = 'PENDING'
                     and (
                       v_is_full_admin
                       or (
                         v_can_own_submission
                         and (
                           t.created_by_user_id = p_actor_app_user_id
                           or t.submission_created_by_user_id = p_actor_app_user_id
                         )
                       )
                     )
                   ),
                   'sibling_pending_intake_count', case
                     when t.intake_confirmation_status = 'PENDING'
                       and (
                         v_is_full_admin
                         or (
                           v_can_own_submission
                           and (
                             t.created_by_user_id = p_actor_app_user_id
                             or t.submission_created_by_user_id = p_actor_app_user_id
                           )
                         )
                       )
                       then coalesce(sib_pend.sibling_pending_count, 0)
                     else 0
                   end,
                   'payment', case
                     when t.payment_state is not null then pg_catalog.jsonb_build_object(
                       'state', t.payment_state,
                       'account_number', t.account_number,
                       'bank_id', t.bank_id,
                       'account_holder_name', t.account_holder_name,
                       'version', t.payment_version
                     )
                     else null
                   end,
                   'pending_request', case when pr.request_id is null then null else pg_catalog.jsonb_build_object(
                     'request_id', pr.request_id,
                     'state', 'PENDING',
                     'version', pr.version
                   ) end,
                   'last_decision', case when ld.state is null then null else pg_catalog.jsonb_build_object(
                     'state', ld.state,
                     'decided_at', pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'YYYY-MM-DD')
                       || 'T' || pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'HH24:MI:SS.US')
                       || 'Z'
                   ) end,
                   'is_project_manager', sw_ctx.is_pm,
                   'allowed_actions', pg_catalog.jsonb_build_object(
                     'view', true,
                     'view_pii', true,
                     'view_payment', true,
                     'direct_edit', public.direct_entry_resolve_direct_edit_authority(
                       v_auth_subject, p_actor_app_user_id, t.created_by_user_id, t.team_id,
                       t.project_id, v_is_full_admin, v_team_leader_team_id
                     ) is not null,
                     'propose_change', sw_ctx.is_pm,
                     'propose_change_code', case
                       when sw_ctx.is_pm then null
                       else 'NOT_PROJECT_MANAGER'
                     end
                   )
                 ) || case
                   when coalesce(p_include_worker_account_state, false) then pg_catalog.jsonb_build_object(
                     'worker_profile_version', t.worker_profile_version,
                     'worker_account_linked', l.is_linked,
                     'can_reset_worker_password', (v_is_full_admin and l.is_linked),
                     'cccd_locked', l.is_linked
                   ) || case
                     when v_can_provision then pg_catalog.jsonb_build_object(
                       'worker_account_state', case
                         when c.resolved_cccd is null then 'MISSING_CCCD'
                         when wa.account_state in ('ACTIVE', 'LOCKED') then 'EXISTS'
                         else 'AVAILABLE'
                       end
                     )
                     else '{}'::jsonb
                   end
                   else '{}'::jsonb
                 end
               )
               order by t.created_at desc, t.entry_id desc
             ), '[]'::jsonb)
        from trimmed t
        cross join lateral (
          select coalesce(public.direct_entry_actor_is_assigned_project_manager(p_actor_app_user_id, t.project_id), false) as is_pm
        ) sw_ctx
        left join lateral public.worker_identity__internal_home_entry_loan_state(t.entry_id) home_loan on true
        left join lateral (
          select count(*)::integer as sibling_pending_count
            from public.direct_entries sib
           where sib.submission_id = t.submission_id
             and sib.entry_id <> t.entry_id
             and sib.deleted_at is null
             and sib.voided_at is null
             and sib.intake_confirmation_status = 'PENDING'
        ) sib_pend on (t.intake_confirmation_status = 'PENDING')
        cross join lateral (
          select coalesce(
                   case
                     when t.wp_national_id_kind = 'CCCD_12'
                       then public.worker_account__internal_normalize_cccd(t.wp_national_id_normalized)
                     else null
                   end,
                   case
                     when t.worker_details->'national_id'->>'state' = 'provided'
                       then public.worker_account__internal_normalize_cccd(t.worker_details->'national_id'->>'value')
                     else null
                   end
                 ) as resolved_cccd
        ) c
        left join lateral (
          select wa_row.*
            from public.worker_accounts wa_row
           where (t.worker_id is not null and wa_row.worker_id = t.worker_id)
              or (t.worker_id is null and c.resolved_cccd is not null and wa_row.cccd_normalized = c.resolved_cccd)
              or (t.worker_id is not null and wa_row.worker_id is null and c.resolved_cccd is not null and wa_row.cccd_normalized = c.resolved_cccd)
           order by (t.worker_id is not null and wa_row.worker_id = t.worker_id) desc,
                    wa_row.created_at asc
           limit 1
        ) wa on true
        cross join lateral (
          select (
            public.worker_account__internal_entry_cccd_locked(t.entry_id)
            or (
              t.worker_id is not null
              and wa.worker_account_id is not null
              and wa.worker_id = t.worker_id
              and wa.account_state in ('ACTIVE', 'LOCKED')
            )
          ) as is_linked
        ) l
        left join lateral (
          select r.request_id, r.version
            from public.direct_entry_change_requests r
            join public.direct_entry_change_request_items i
              on i.request_id = r.request_id
           where i.entry_id = t.entry_id
             and r.state = 'PENDING'
           order by r.created_at desc, r.request_id desc
           limit 1
        ) pr on true
        left join lateral (
          select r.state, r.decided_at
            from public.direct_entry_change_requests r
            join public.direct_entry_change_request_items i
              on i.request_id = r.request_id
           where i.entry_id = t.entry_id
             and r.state in ('APPROVED', 'REJECTED')
           order by r.decided_at desc nulls last, r.request_id desc
           limit 1
        ) ld on true
    ),
    (
      select t.cursor from trimmed t
       order by t.created_at asc, t.entry_id asc
       limit 1
    ),
    (
      select pg_catalog.jsonb_build_object(
        'total_workers', s.total_workers,
        'project_count', s.project_count,
        'recruiter_count', s.recruiter_count
      ) from summary s
    )
  into v_scanned, v_items, v_next_cursor, v_summary;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'scope', v_scope,
    'page_size', v_page_size,
    'has_more', v_scanned > v_page_size,
    'next_cursor', case when v_scanned > v_page_size then v_next_cursor else null end,
    'summary', v_summary,
    'authorization_date', coalesce(p_authorization_date, public.direct_entry_authorization_date())
  );
end;
$function$;

revoke all on function public.worker_identity_list_workers_filtered(
  uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_list_workers_filtered(
  uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean
) to service_role;

create or replace function public.worker_identity_get_worker_directory_by_entry(
  p_actor_app_user_id uuid,
  p_scope text,
  p_entry_id uuid,
  p_project_id text default null,
  p_authorization_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_audience jsonb;
  v_scope text;
  v_team_id uuid;
  v_recruiter_ids uuid[];
  v_project_ids text[];
  v_is_full_admin boolean := false;
  v_can_own_submission boolean := false;
  v_can_provision boolean := false;
  v_team_leader_team_id uuid := null;
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_items jsonb := '[]'::jsonb;
  v_summary jsonb := pg_catalog.jsonb_build_object('total_workers', 0, 'project_count', 0, 'recruiter_count', 0);
begin
  if p_actor_app_user_id is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;
  if p_entry_id is null then
    raise exception 'invalid entry_id' using errcode = '22023';
  end if;

  select u.auth_subject
    into v_auth_subject
    from public.direct_entry_app_users u
   where u.app_user_id = p_actor_app_user_id
     and u.enabled;

  if not found or v_auth_subject is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  v_audience := public.direct_entry_worker_directory_audience(
    v_auth_subject, p_actor_app_user_id, p_scope, v_project_id
  );
  v_scope := v_audience->>'scope';
  v_team_id := nullif(v_audience->>'team_id', '')::uuid;
  v_recruiter_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'recruiter_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'recruiter_ids')::uuid)
  end;
  v_project_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'project_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'project_ids'))
  end;

  begin
    perform public.direct_entry_assert_actor_app_user_admin(v_auth_subject, p_actor_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  v_can_own_submission :=
    public.direct_entry_authz__internal_has_paired_capability(p_actor_app_user_id, 'submission_create', 'OWN', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_actor_app_user_id, 'submission_create', 'ALL', null);

  begin
    perform public.direct_entry_assert_actor_external_account_provisioner(v_auth_subject, p_actor_app_user_id);
    v_can_provision := true;
  exception when insufficient_privilege then
    v_can_provision := false;
  end;

  begin
    v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      v_auth_subject, p_actor_app_user_id, null
    );
  exception when insufficient_privilege then
    v_team_leader_team_id := null;
  end;

  with matched as (
    select e.entry_id,
           e.submission_id,
           s.created_by_user_id as submission_created_by_user_id,
           e.version,
           e.project_id,
           e.team_id,
           e.created_by_user_id,
           e.first_work_date,
           e.employee_code,
           e.worker_details,
           e.recruiter_id,
           e.provider_type,
           e.collaborator_id,
           col.display_name as collaborator_display_name,
           e.labor_type,
           (select lt.display_name from public.direct_entry_labor_types lt
             where lt.labor_type_key = e.labor_type) as labor_type_display,
           s.state,
           pr.display_name as project_display,
           rc.display_name as recruiter_display,
           st.status as employment_status,
           pay.state as payment_state,
           pay.account_number,
           pay.bank_id,
           pay.account_holder_name,
           pay.version as payment_version,
           e.worker_id,
           wp.worker_code,
           e.intake_confirmation_status,
           e.intake_confirmed_at,
           e.transfer_source_entry_id,
           e.assignment_kind,
           e.loan_home_entry_id,
           loan_hp.display_name as loan_home_project_name,
           e.counts_for_recruitment_kpi,
           public.worker_account__internal_entry_cccd_locked(e.entry_id) as is_linked,
           case when e.worker_details->'national_id'->>'state' = 'provided'
             then public.worker_account__internal_normalize_cccd(e.worker_details->'national_id'->>'value')
             else null
           end as normalized_cccd
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      join public.recruiters rc
        on rc.recruiter_id = e.recruiter_id
      left join public.worker_profiles wp
        on wp.worker_id = e.worker_id
      left join public.collaborators col
        on col.collaborator_id = e.collaborator_id
      left join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.version desc
         limit 1
      ) st on true
      left join public.direct_entries loan_he
        on loan_he.entry_id = e.loan_home_entry_id
      left join public.direct_entry_projects loan_hp
        on loan_hp.project_id = loan_he.project_id
      left join public.direct_entry_payments pay
        on pay.entry_id = e.entry_id
     where e.entry_id = p_entry_id
       and e.deleted_at is null
       and e.voided_at is null
       and s.state = 'SUBMITTED'
       and (
         v_scope = 'all'
         or (v_scope = 'recruited' and e.recruiter_id = any(v_recruiter_ids))
         or (v_scope = 'managed' and e.project_id = any(v_project_ids))
         or (v_scope = 'team' and e.team_id = v_team_id)
       )
       and (v_project_id is null or e.project_id = v_project_id)
     limit 1
  )
  select
    coalesce(pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'entry_id', t.entry_id,
        'submission_id', t.submission_id,
        'entry_version', t.version,
        'submission_state', t.state,
        'employee_code', t.employee_code,
        'display_name', t.worker_details->>'display_name',
        'project_id', t.project_id,
        'project_display', t.project_display,
        'first_work_date', pg_catalog.to_char(t.first_work_date, 'YYYY-MM-DD'),
        'labor_type', t.labor_type,
        'labor_type_display', t.labor_type_display,
        'employment_status', t.employment_status,
        'recruiter_id', t.recruiter_id,
        'recruiter_display', t.recruiter_display,
        'provider_type', t.provider_type,
        'collaborator_id', t.collaborator_id,
        'collaborator_display_name', t.collaborator_display_name,
        'worker_id', t.worker_id,
        'worker_code', t.worker_code,
        'intake_confirmation_status', t.intake_confirmation_status,
        'intake_confirmed_at', case
          when t.intake_confirmed_at is not null
            then pg_catalog.to_char(t.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
          else null
        end,
        'transfer_source_entry_id', t.transfer_source_entry_id,
        'assignment_kind', t.assignment_kind,
        'loan_home_entry_id', t.loan_home_entry_id,
        'loan_home_project_name', t.loan_home_project_name,
        'counts_for_recruitment_kpi', t.counts_for_recruitment_kpi,
        'active_loan_out_project_name', home_loan.active_loan_out_project_name,
        'pending_loan_target_entry_id', home_loan.pending_loan_target_entry_id,
        'pending_loan_target_project_name', home_loan.pending_loan_target_project_name,
        'can_self_withdraw', false,
        'can_cancel_pending_intake', (
          t.intake_confirmation_status = 'PENDING'
          and (
            v_is_full_admin
            or (
              v_can_own_submission
              and (
                t.created_by_user_id = p_actor_app_user_id
                or t.submission_created_by_user_id = p_actor_app_user_id
              )
            )
          )
        ),
        'sibling_pending_intake_count', case
          when t.intake_confirmation_status = 'PENDING'
            and (
              v_is_full_admin
              or (
                v_can_own_submission
                and (
                  t.created_by_user_id = p_actor_app_user_id
                  or t.submission_created_by_user_id = p_actor_app_user_id
                )
              )
            )
            then coalesce(sib_pend.sibling_pending_count, 0)
          else 0
        end,
        'worker_account_linked', t.is_linked,
        'can_reset_worker_password', (v_is_full_admin and t.is_linked),
        'cccd_locked', t.is_linked,
        'payment', case
          when t.payment_state is not null then pg_catalog.jsonb_build_object(
            'state', t.payment_state,
            'account_number', t.account_number,
            'bank_id', t.bank_id,
            'account_holder_name', t.account_holder_name,
            'version', t.payment_version
          )
          else null
        end,
        'pending_request', case when pr.request_id is null then null else pg_catalog.jsonb_build_object(
          'request_id', pr.request_id,
          'state', 'PENDING',
          'version', pr.version
        ) end,
        'last_decision', case when ld.state is null then null else pg_catalog.jsonb_build_object(
          'state', ld.state,
          'decided_at', pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'YYYY-MM-DD')
            || 'T' || pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'HH24:MI:SS.US')
            || 'Z'
        ) end,
        'is_project_manager', sw_ctx.is_pm,
        'allowed_actions', pg_catalog.jsonb_build_object(
          'view', true,
          'view_pii', true,
          'view_payment', true,
          'direct_edit', public.direct_entry_resolve_direct_edit_authority(
            v_auth_subject, p_actor_app_user_id, t.created_by_user_id, t.team_id,
            t.project_id, v_is_full_admin, v_team_leader_team_id
          ) is not null,
          'propose_change', sw_ctx.is_pm,
          'propose_change_code', case
            when sw_ctx.is_pm then null
            else 'NOT_PROJECT_MANAGER'
          end
        )
      ) || case
        when v_can_provision then pg_catalog.jsonb_build_object(
          'worker_account_state', case
            when t.normalized_cccd is null then 'MISSING_CCCD'
            when wa.account_state in ('ACTIVE', 'LOCKED') then 'EXISTS'
            else 'AVAILABLE'
          end
        )
        else '{}'::jsonb
      end
    ), '[]'::jsonb),
    pg_catalog.jsonb_build_object(
      'total_workers', count(*)::bigint,
      'project_count', count(distinct t.project_id)::bigint,
      'recruiter_count', count(distinct t.recruiter_id)::bigint
    )
    into v_items, v_summary
    from matched t
    cross join lateral (
      select coalesce(public.direct_entry_actor_is_assigned_project_manager(p_actor_app_user_id, t.project_id), false) as is_pm
    ) sw_ctx
    left join lateral public.worker_identity__internal_home_entry_loan_state(t.entry_id) home_loan on true
    left join lateral (
      select count(*)::integer as sibling_pending_count
        from public.direct_entries sib
       where sib.submission_id = t.submission_id
         and sib.entry_id <> t.entry_id
         and sib.deleted_at is null
         and sib.voided_at is null
         and sib.intake_confirmation_status = 'PENDING'
    ) sib_pend on (t.intake_confirmation_status = 'PENDING')
    left join public.worker_accounts wa
      on wa.cccd_normalized = t.normalized_cccd
    left join lateral (
      select r.request_id, r.version
        from public.direct_entry_change_requests r
        join public.direct_entry_change_request_items i
          on i.request_id = r.request_id
       where i.entry_id = t.entry_id
         and r.state = 'PENDING'
       order by r.created_at desc, r.request_id desc
       limit 1
    ) pr on true
    left join lateral (
      select r.state, r.decided_at
        from public.direct_entry_change_requests r
        join public.direct_entry_change_request_items i
          on i.request_id = r.request_id
       where i.entry_id = t.entry_id
         and r.state in ('APPROVED', 'REJECTED')
       order by r.decided_at desc nulls last, r.request_id desc
       limit 1
    ) ld on true;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'scope', v_scope,
    'page_size', 1,
    'has_more', false,
    'next_cursor', null,
    'summary', v_summary,
    'authorization_date', coalesce(p_authorization_date, public.direct_entry_authorization_date())
  );
end;
$function$;

revoke all on function public.worker_identity_get_worker_directory_by_entry(uuid, text, uuid, text, date)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_get_worker_directory_by_entry(uuid, text, uuid, text, date)
  to service_role;

-- -----------------------------------------------------------------------------
-- 4. Intake batches list + batch worker entries detail + cancel pending intake
-- -----------------------------------------------------------------------------

create or replace function public.direct_entry_list_intake_batches(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_scope text default 'own',
  p_only_pending_confirmation boolean default false,
  p_search text default null,
  p_page_size integer default 25,
  p_cursor text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authz_managed boolean := false;
  v_is_full_admin boolean := false;
  v_can_list_own boolean := false;
  v_has_project_assignment boolean := false;
  v_scope text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_scope, 'own')));
  v_only_pending boolean := coalesce(p_only_pending_confirmation, false);
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_clean text := null;
  v_page_size integer := coalesce(p_page_size, 25);
  v_cursor_stamp text := null;
  v_cursor_id uuid := null;
  v_scanned integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_next_cursor text := null;
  v_has_more boolean := false;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  if not coalesce(v_authz_managed, false)
     or public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    raise exception 'submission scope denied' using errcode = '42501';
  end if;

  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  v_can_list_own :=
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'OWN', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'ALL', null);

  v_has_project_assignment := public.direct_entry_actor_has_project_assignment(p_app_user_id);

  if not v_is_full_admin and not v_can_list_own and not v_has_project_assignment then
    raise exception 'submission scope denied' using errcode = '42501';
  end if;

  if v_scope not in ('own', 'all') then
    raise exception 'invalid intake batch scope' using errcode = '22023';
  end if;

  if v_scope = 'all' and not v_is_full_admin then
    raise exception 'intake batch all-scope denied' using errcode = '42501';
  end if;

  if v_page_size < 1 or v_page_size > 50 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;

  if v_search is not null then
    if pg_catalog.char_length(v_search) > 100 or v_search ~ '[[:cntrl:]]' then
      raise exception 'invalid batch search' using errcode = '22023';
    end if;
    v_search_clean := pg_catalog.lower(pg_catalog.regexp_replace(v_search, '^#+', ''));
  end if;

  if p_cursor is not null then
    if p_cursor !~ '^[0-9]{20}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'invalid cursor' using errcode = '22023';
    end if;
    v_cursor_stamp := pg_catalog.split_part(p_cursor, ':', 1);
    v_cursor_id := pg_catalog.split_part(p_cursor, ':', 2)::uuid;
  end if;

  with assigned_project_candidates as materialized (
    select distinct a.project_id
      from public.direct_entry_project_manager_assignments a
      join public.direct_entry_app_user_recruiter_links l
        on l.recruiter_id = a.manager_recruiter_id
       and l.app_user_id = p_app_user_id
       and l.verified
       and l.is_current
       and not l.suspended_by_account_disable
     where v_scope = 'own'
       and v_has_project_assignment
       and a.is_current
       and a.revoked_at is null
  ),
  effective_projects as materialized (
    select p.project_id
      from assigned_project_candidates p
     where public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, p.project_id)
  ),
  candidates as (
    select s.submission_id,
           s.state,
           s.version,
           s.created_at,
           s.updated_at,
           s.submitted_at,
           s.created_by_user_id,
           coalesce(
             public.crm__internal_resolve_user_display_name(s.created_by_user_id),
             u.display_name,
             'Không rõ'
           ) as creator_display_name,
           case
             when v_scope = 'all' then false
             when (v_can_list_own or v_is_full_admin) and s.created_by_user_id = p_app_user_id then false
             else true
           end as project_scoped
      from public.direct_entry_submissions s
      left join public.direct_entry_app_users u
        on u.app_user_id = s.created_by_user_id
     where s.state <> 'DELETED'
       and (
         (
           v_scope = 'all'
           and s.state = 'SUBMITTED'
           and exists (
             select 1
               from public.direct_entries e
              where e.submission_id = s.submission_id
                and e.deleted_at is null
           )
         )
         or (
           v_scope = 'own'
           and (
             ((v_can_list_own or v_is_full_admin) and s.created_by_user_id = p_app_user_id)
             or (
               s.state = 'SUBMITTED'
               and v_has_project_assignment
               and exists (
                 select 1
                   from public.direct_entries e
                  where e.submission_id = s.submission_id
                    and e.deleted_at is null
                    and exists (
                      select 1 from effective_projects p where p.project_id = e.project_id
                    )
               )
             )
           )
         )
       )
       and (
         not v_only_pending
         or (
           s.state = 'SUBMITTED'
           and exists (
             select 1
               from public.direct_entries e
              where e.submission_id = s.submission_id
                and e.deleted_at is null
                and e.voided_at is null
                and e.intake_confirmation_status = 'PENDING'
                and (
                  v_scope = 'all'
                  or ((v_can_list_own or v_is_full_admin) and s.created_by_user_id = p_app_user_id)
                  or exists (select 1 from effective_projects p where p.project_id = e.project_id)
                )
           )
         )
       )
       and (
         v_search_clean is null
         or pg_catalog.strpos(pg_catalog.lower(s.submission_id::text), v_search_clean) > 0
         or pg_catalog.strpos(
              pg_catalog.lower(coalesce(public.crm__internal_resolve_user_display_name(s.created_by_user_id), u.display_name, '')),
              v_search_clean
            ) > 0
         or exists (
           select 1
             from public.direct_entries e
             left join public.direct_entry_projects pr
               on pr.project_id = e.project_id
             left join public.worker_profiles wp
               on wp.worker_id = e.worker_id
            where e.submission_id = s.submission_id
              and e.deleted_at is null
              and (
                v_scope = 'all'
                or ((v_can_list_own or v_is_full_admin) and s.created_by_user_id = p_app_user_id)
                or exists (select 1 from effective_projects p where p.project_id = e.project_id)
              )
              and (
                pg_catalog.strpos(pg_catalog.lower(coalesce(e.worker_details->>'display_name', '')), v_search_clean) > 0
                or pg_catalog.strpos(pg_catalog.lower(coalesce(e.employee_code, '')), v_search_clean) > 0
                or pg_catalog.strpos(pg_catalog.lower(coalesce(wp.worker_code, '')), v_search_clean) > 0
                or pg_catalog.strpos(pg_catalog.lower(coalesce(pr.display_name, e.project_id, '')), v_search_clean) > 0
              )
         )
       )
       and (
         v_cursor_stamp is null
         or (
              pg_catalog.to_char(s.created_at at time zone 'UTC', 'YYYYMMDDHH24MISSUS'),
              s.submission_id::text
            ) < (v_cursor_stamp, v_cursor_id::text)
       )
  ),
  page as (
    select c.*,
           pg_catalog.to_char(c.created_at at time zone 'UTC', 'YYYYMMDDHH24MISSUS')
             || ':' || c.submission_id::text as cursor
      from candidates c
     order by c.created_at desc, c.submission_id desc
     limit v_page_size + 1
  ),
  trimmed as (
    select * from page order by created_at desc, submission_id desc limit v_page_size
  )
  select
    (select count(*)::integer from page),
    (
      select coalesce(
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'submission_id', t.submission_id,
                   'state', t.state,
                   'version', t.version,
                   'created_at',
                     pg_catalog.to_char(t.created_at at time zone 'UTC', 'YYYY-MM-DD')
                     || 'T' || pg_catalog.to_char(t.created_at at time zone 'UTC', 'HH24:MI:SS.US')
                     || 'Z',
                   'updated_at',
                     pg_catalog.to_char(t.updated_at at time zone 'UTC', 'YYYY-MM-DD')
                     || 'T' || pg_catalog.to_char(t.updated_at at time zone 'UTC', 'HH24:MI:SS.US')
                     || 'Z',
                   'submitted_at', case when t.submitted_at is null then null else
                     pg_catalog.to_char(t.submitted_at at time zone 'UTC', 'YYYY-MM-DD')
                     || 'T' || pg_catalog.to_char(t.submitted_at at time zone 'UTC', 'HH24:MI:SS.US')
                     || 'Z' end,
                   'creator_user_id', t.created_by_user_id,
                   'creator_display_name', t.creator_display_name,
                   'project_scoped', t.project_scoped,
                   'total_entry_count', coalesce(stats.total_entry_count, 0),
                   'active_entry_count', coalesce(stats.active_entry_count, 0),
                   'pending_confirmation_count', coalesce(stats.pending_confirmation_count, 0),
                   'voided_entry_count', coalesce(stats.voided_entry_count, 0),
                   'project_names', coalesce(stats.project_names, '[]'::jsonb),
                   'sample_worker_names', coalesce(stats.sample_worker_names, '[]'::jsonb),
                   'can_cancel_pending', (
                     t.state = 'SUBMITTED'
                     and coalesce(stats.cancellable_pending_count, 0) > 0
                   ),
                   'allowed_transitions', case
                     when t.created_by_user_id = p_app_user_id and t.state = 'DRAFT' then pg_catalog.jsonb_build_array('SUBMITTED')
                     when t.created_by_user_id = p_app_user_id and t.state = 'REVIEW' then pg_catalog.jsonb_build_array('DRAFT', 'SUBMITTED')
                     else pg_catalog.jsonb_build_array()
                   end
                 )
                 order by t.created_at desc, t.submission_id desc
               ),
               '[]'::jsonb
             )
        from trimmed t
        left join lateral (
          with scoped_entries as (
            select e.entry_id,
                   e.employee_code,
                   e.created_at,
                   e.created_by_user_id,
                   e.voided_at,
                   e.intake_confirmation_status,
                   coalesce(pr.display_name, e.project_id) as project_name,
                   coalesce(nullif(pg_catalog.btrim(e.worker_details->>'display_name'), ''), e.employee_code) as worker_name
              from public.direct_entries e
              left join public.direct_entry_projects pr
                on pr.project_id = e.project_id
             where e.submission_id = t.submission_id
               and e.deleted_at is null
               and (
                 not t.project_scoped
                 or exists (select 1 from effective_projects p where p.project_id = e.project_id)
               )
          )
          select count(*)::integer as total_entry_count,
                 count(*) filter (where se.voided_at is null)::integer as active_entry_count,
                 count(*) filter (where se.voided_at is null and se.intake_confirmation_status = 'PENDING')::integer as pending_confirmation_count,
                 count(*) filter (where se.voided_at is not null)::integer as voided_entry_count,
                 count(*) filter (
                   where se.voided_at is null
                     and se.intake_confirmation_status = 'PENDING'
                     and (
                       v_is_full_admin
                       or (
                         v_can_list_own
                         and (
                           t.created_by_user_id = p_app_user_id
                           or se.created_by_user_id = p_app_user_id
                         )
                       )
                     )
                 )::integer as cancellable_pending_count,
                 coalesce(
                   (
                     select pg_catalog.jsonb_agg(pn order by pn asc)
                       from (
                         select distinct se2.project_name as pn
                           from scoped_entries se2
                          where se2.project_name is not null
                          order by se2.project_name asc
                          limit 4
                       ) proj_sub
                   ),
                   '[]'::jsonb
                 ) as project_names,
                 coalesce(
                   (
                     select pg_catalog.jsonb_agg(wn order by ord asc)
                       from (
                         select se3.worker_name as wn,
                                row_number() over (
                                  order by (se3.voided_at is not null) asc, se3.created_at asc, se3.employee_code asc, se3.entry_id asc
                                ) as ord
                           from scoped_entries se3
                          order by (se3.voided_at is not null) asc, se3.created_at asc, se3.employee_code asc, se3.entry_id asc
                          limit 4
                       ) worker_sub
                   ),
                   '[]'::jsonb
                 ) as sample_worker_names
            from scoped_entries se
        ) stats on true
    ),
    (
      select t.cursor from trimmed t
       order by t.created_at asc, t.submission_id asc
       limit 1
    )
  into v_scanned, v_items, v_next_cursor;

  v_has_more := v_scanned > v_page_size;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'scope', v_scope,
    'is_full_admin', v_is_full_admin,
    'page_size', v_page_size,
    'has_more', v_has_more,
    'next_cursor', case when v_has_more then v_next_cursor else null end
  );
end;
$function$;

revoke all on function public.direct_entry_list_intake_batches(
  uuid, uuid, text, boolean, text, integer, text
) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_intake_batches(
  uuid, uuid, text, boolean, text, integer, text
) to service_role;

create or replace function public.direct_entry_get_intake_batch_entries(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_submission_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authz_managed boolean := false;
  v_is_full_admin boolean := false;
  v_can_read_own boolean := false;
  v_has_project_assignment boolean := false;
  v_project_scoped boolean := false;
  v_submission public.direct_entry_submissions%rowtype;
  v_creator_display_name text;
  v_entries jsonb := '[]'::jsonb;
  v_total_count integer := 0;
  v_active_count integer := 0;
  v_pending_count integer := 0;
  v_voided_count integer := 0;
  v_cancellable_pending_count integer := 0;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  if not coalesce(v_authz_managed, false)
     or public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    raise exception 'submission scope denied' using errcode = '42501';
  end if;

  if p_submission_id is null then
    raise exception 'submission not found' using errcode = 'P0002';
  end if;

  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  v_can_read_own :=
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'OWN', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'ALL', null);

  v_has_project_assignment := public.direct_entry_actor_has_project_assignment(p_app_user_id);

  if not v_is_full_admin and not v_can_read_own and not v_has_project_assignment then
    raise exception 'submission scope denied' using errcode = '42501';
  end if;

  select s.*
    into v_submission
    from public.direct_entry_submissions s
   where s.submission_id = p_submission_id
     and s.state <> 'DELETED';

  if not found then
    raise exception 'submission not found' using errcode = 'P0002';
  end if;

  if v_is_full_admin or ((v_can_read_own or v_is_full_admin) and v_submission.created_by_user_id = p_app_user_id) then
    v_project_scoped := false;
  else
    v_project_scoped := true;
    if v_submission.state <> 'SUBMITTED'
       or not exists (
         select 1
           from public.direct_entries e
          where e.submission_id = v_submission.submission_id
            and e.deleted_at is null
            and public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, e.project_id)
       ) then
      raise exception 'submission not found' using errcode = 'P0002';
    end if;
  end if;

  select coalesce(
           public.crm__internal_resolve_user_display_name(v_submission.created_by_user_id),
           u.display_name,
           'Không rõ'
         )
    into v_creator_display_name
    from public.direct_entry_app_users u
   where u.app_user_id = v_submission.created_by_user_id;

  with batch_rows as (
    select e.entry_id,
           e.employee_code,
           e.worker_id,
           wp.worker_code,
           coalesce(wp.voided_at is not null, false) as worker_profile_voided,
           coalesce(nullif(pg_catalog.btrim(e.worker_details->>'display_name'), ''), wp.display_name, e.employee_code) as display_name,
           public.worker_identity__internal_mask_cccd(
             coalesce(
               case when wp.national_id_kind = 'CCCD_12' then wp.national_id_normalized else null end,
               case when e.worker_details->'national_id'->>'state' = 'provided' then e.worker_details->'national_id'->>'value' else null end
             )
           ) as cccd_masked,
           e.project_id,
           coalesce(pr.display_name, e.project_id) as project_display,
           e.first_work_date,
           e.labor_type,
           coalesce(lt.display_name, e.labor_type) as labor_type_display,
           e.recruiter_id,
           coalesce(rc.display_name, 'Không rõ') as recruiter_display,
           e.provider_type,
           col.display_name as collaborator_display_name,
           vnd.display_name as vendor_display_name,
           st.status as employment_status,
           e.intake_confirmation_status,
           e.assignment_kind,
           loan_hp.display_name as loan_home_project_name,
           e.voided_at,
           coalesce(
             public.crm__internal_resolve_user_display_name(e.voided_by_user_id),
             vu.display_name
           ) as voided_by_display_name,
           rr.reason_text as void_reason_text,
           e.created_at,
           (
             v_submission.state = 'SUBMITTED'
             and e.voided_at is null
             and e.intake_confirmation_status = 'PENDING'
             and (
               v_is_full_admin
               or (
                 v_can_read_own
                 and (
                   v_submission.created_by_user_id = p_app_user_id
                   or e.created_by_user_id = p_app_user_id
                 )
               )
             )
           ) as can_cancel_pending_entry
      from public.direct_entries e
      left join public.worker_profiles wp
        on wp.worker_id = e.worker_id
      left join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      left join public.direct_entry_labor_types lt
        on lt.labor_type_key = e.labor_type
      left join public.recruiters rc
        on rc.recruiter_id = e.recruiter_id
      left join public.collaborators col
        on col.collaborator_id = e.collaborator_id
      left join public.vendors vnd
        on vnd.vendor_id = e.vendor_id
      left join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.version desc
         limit 1
      ) st on true
      left join public.direct_entries loan_he
        on loan_he.entry_id = e.loan_home_entry_id
      left join public.direct_entry_projects loan_hp
        on loan_hp.project_id = loan_he.project_id
      left join public.direct_entry_app_users vu
        on vu.app_user_id = e.voided_by_user_id
      left join public.direct_entry_restricted_reasons rr
        on rr.reason_id = e.void_reason_id
     where e.submission_id = v_submission.submission_id
       and e.deleted_at is null
       and (
         not v_project_scoped
         or public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, e.project_id)
       )
  )
  select count(*)::integer,
         count(*) filter (where br.voided_at is null)::integer,
         count(*) filter (where br.voided_at is null and br.intake_confirmation_status = 'PENDING')::integer,
         count(*) filter (where br.voided_at is not null)::integer,
         count(*) filter (where br.can_cancel_pending_entry)::integer,
         coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'entry_id', br.entry_id,
               'employee_code', br.employee_code,
               'worker_id', case when br.worker_profile_voided then null else br.worker_id end,
               'worker_code', br.worker_code,
               'worker_profile_voided', br.worker_profile_voided,
               'display_name', br.display_name,
               'cccd_masked', br.cccd_masked,
               'project_id', br.project_id,
               'project_display', br.project_display,
               'first_work_date', case when br.first_work_date is null then null else pg_catalog.to_char(br.first_work_date, 'YYYY-MM-DD') end,
               'labor_type', br.labor_type,
               'labor_type_display', br.labor_type_display,
               'recruiter_id', br.recruiter_id,
               'recruiter_display', br.recruiter_display,
               'provider_type', br.provider_type,
               'collaborator_display_name', br.collaborator_display_name,
               'vendor_display_name', br.vendor_display_name,
               'employment_status', br.employment_status,
               'intake_confirmation_status', br.intake_confirmation_status,
               'assignment_kind', br.assignment_kind,
               'loan_home_project_name', br.loan_home_project_name,
               'voided_at', case when br.voided_at is null then null else
                 pg_catalog.to_char(br.voided_at at time zone 'UTC', 'YYYY-MM-DD')
                 || 'T' || pg_catalog.to_char(br.voided_at at time zone 'UTC', 'HH24:MI:SS.US')
                 || 'Z' end,
               'voided_by_display_name', br.voided_by_display_name,
               'void_reason_text', br.void_reason_text,
               'can_cancel_pending_entry', br.can_cancel_pending_entry
             )
             order by br.created_at asc, br.employee_code asc, br.entry_id asc
           ),
           '[]'::jsonb
         )
    into v_total_count,
         v_active_count,
         v_pending_count,
         v_voided_count,
         v_cancellable_pending_count,
         v_entries
    from batch_rows br;

  return pg_catalog.jsonb_build_object(
    'submission_id', v_submission.submission_id,
    'state', v_submission.state,
    'version', v_submission.version,
    'created_at',
      pg_catalog.to_char(v_submission.created_at at time zone 'UTC', 'YYYY-MM-DD')
      || 'T' || pg_catalog.to_char(v_submission.created_at at time zone 'UTC', 'HH24:MI:SS.US')
      || 'Z',
    'updated_at',
      pg_catalog.to_char(v_submission.updated_at at time zone 'UTC', 'YYYY-MM-DD')
      || 'T' || pg_catalog.to_char(v_submission.updated_at at time zone 'UTC', 'HH24:MI:SS.US')
      || 'Z',
    'submitted_at', case when v_submission.submitted_at is null then null else
      pg_catalog.to_char(v_submission.submitted_at at time zone 'UTC', 'YYYY-MM-DD')
      || 'T' || pg_catalog.to_char(v_submission.submitted_at at time zone 'UTC', 'HH24:MI:SS.US')
      || 'Z' end,
    'creator_user_id', v_submission.created_by_user_id,
    'creator_display_name', coalesce(v_creator_display_name, 'Không rõ'),
    'project_scoped', v_project_scoped,
    'total_entry_count', coalesce(v_total_count, 0),
    'active_entry_count', coalesce(v_active_count, 0),
    'pending_confirmation_count', coalesce(v_pending_count, 0),
    'voided_entry_count', coalesce(v_voided_count, 0),
    'can_cancel_pending', (
      v_submission.state = 'SUBMITTED'
      and coalesce(v_cancellable_pending_count, 0) > 0
    ),
    'entries', v_entries
  );
end;
$function$;

revoke all on function public.direct_entry_get_intake_batch_entries(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_get_intake_batch_entries(uuid, uuid, uuid)
  to service_role;

create or replace function public.direct_entry_cancel_pending_intake(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_submission_id uuid,
  p_entry_id uuid default null,
  p_reason text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authz_managed boolean := false;
  v_is_full_admin boolean := false;
  v_can_own_submission boolean := false;
  v_key text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_canonical_payload jsonb;
  v_prior jsonb;
  v_submission public.direct_entry_submissions%rowtype;
  v_single_entry public.direct_entries%rowtype;
  v_peek_worker_ids uuid[] := '{}'::uuid[];
  v_target_entry_ids uuid[] := '{}'::uuid[];
  v_affected_worker_ids uuid[] := '{}'::uuid[];
  v_distinct_cccds text[] := '{}'::text[];
  v_cccd text;
  v_reason_id uuid;
  v_audit_scope text;
  v_audit_capability text;
  v_target public.direct_entries%rowtype;
  v_wid uuid;
  v_wp public.worker_profiles%rowtype;
  v_wp_before jsonb;
  v_latest_rev public.worker_profile_revisions%rowtype;
  v_restored_name text;
  v_restored_name_norm text;
  v_archived_profile_count integer := 0;
  v_reverted_profile_count integer := 0;
  v_result jsonb;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  if not coalesce(v_authz_managed, false)
     or public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    raise exception 'INTAKE_CANCEL_FORBIDDEN' using errcode = '42501';
  end if;

  if p_submission_id is null then
    raise exception 'SUBMISSION_ID_REQUIRED' using errcode = '22023';
  end if;

  if v_key is null or pg_catalog.length(v_key) > 128 then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  if v_reason is null
     or pg_catalog.char_length(v_reason) < 3
     or pg_catalog.char_length(v_reason) > 2000
     or v_reason ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'INTAKE_CANCEL_REASON_INVALID' using errcode = '22023';
  end if;

  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  v_can_own_submission :=
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'OWN', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'ALL', null);

  v_canonical_payload := pg_catalog.jsonb_build_object(
    'submission_id', p_submission_id,
    'entry_id', p_entry_id,
    'reason', v_reason
  );

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id,
    'direct_entry_cancel_pending_intake',
    v_key,
    public.direct_entry_payload_hash(v_canonical_payload)
  );
  if v_prior is not null then
    return v_prior || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  -- Global worker-identity lock order:
  --   1) advisory('worker_cccd:' || cccd) + worker_identity__internal_lock_cccds
  --   2) advisory('worker_identity_profile:' || worker_id)
  --   3) worker_profiles FOR UPDATE ORDER BY worker_id ASC
  --   4) direct_entry_submissions FOR UPDATE
  --   5) direct_entries FOR UPDATE ORDER BY entry_id ASC
  select coalesce(pg_catalog.array_agg(distinct pw.wid order by pw.wid asc), '{}'::uuid[])
    into v_peek_worker_ids
    from (
      select e.worker_id as wid
        from public.direct_entries e
       where e.submission_id = p_submission_id
         and (p_entry_id is null or e.entry_id = p_entry_id)
         and e.deleted_at is null
         and e.worker_id is not null
      union
      select public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id) as wid
        from public.direct_entries e
       where e.submission_id = p_submission_id
         and (p_entry_id is null or e.entry_id = p_entry_id)
         and e.deleted_at is null
         and e.worker_id is not null
    ) pw
   where pw.wid is not null;

  select coalesce(pg_catalog.array_agg(distinct (pc.cccd collate "C") order by (pc.cccd collate "C") asc), '{}'::text[])
    into v_distinct_cccds
    from (
      select wp.national_id_normalized as cccd
        from public.worker_profiles wp
       where wp.worker_id = any(v_peek_worker_ids)
         and wp.national_id_kind = 'CCCD_12'
         and wp.national_id_normalized is not null
      union
      select public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') as cccd
        from public.direct_entries e
       where e.submission_id = p_submission_id
         and (p_entry_id is null or e.entry_id = p_entry_id)
         and e.deleted_at is null
         and coalesce(e.worker_details->'national_id'->>'state', 'omitted') = 'provided'
    ) pc
   where pc.cccd is not null;

  foreach v_cccd in array v_distinct_cccds loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_cccd, 0)
    );
  end loop;
  perform public.worker_identity__internal_lock_cccds(v_distinct_cccds);

  foreach v_wid in array v_peek_worker_ids loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_wid::text, 0)
    );
  end loop;

  if pg_catalog.cardinality(v_peek_worker_ids) > 0 then
    perform 1
      from public.worker_profiles wp
     where wp.worker_id = any(v_peek_worker_ids)
     order by wp.worker_id asc
     for update;
  end if;

  select s.*
    into v_submission
    from public.direct_entry_submissions s
   where s.submission_id = p_submission_id
     and s.state <> 'DELETED'
   for update;

  if not found then
    raise exception 'INTAKE_BATCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_submission.state <> 'SUBMITTED' then
    raise exception 'INTAKE_BATCH_NOT_SUBMITTED' using errcode = 'PT409';
  end if;

  if p_entry_id is not null then
    select e.*
      into v_single_entry
      from public.direct_entries e
     where e.entry_id = p_entry_id
       and e.submission_id = p_submission_id
       and e.deleted_at is null
     for update;

    if not found then
      raise exception 'INTAKE_ENTRY_NOT_FOUND' using errcode = 'P0002';
    end if;

    if not v_is_full_admin
       and not (
         v_can_own_submission
         and (
           v_submission.created_by_user_id = p_app_user_id
           or v_single_entry.created_by_user_id = p_app_user_id
         )
       ) then
      raise exception 'INTAKE_CANCEL_FORBIDDEN' using errcode = '42501';
    end if;

    if v_single_entry.voided_at is not null then
      raise exception 'INTAKE_ALREADY_VOIDED' using errcode = 'PT409';
    end if;

    if v_single_entry.intake_confirmation_status is distinct from 'PENDING' then
      raise exception 'INTAKE_NOT_PENDING_CONFIRMATION' using errcode = 'PT409';
    end if;

    v_target_entry_ids := array[v_single_entry.entry_id];
  else
    if not v_is_full_admin
       and not (
         v_can_own_submission
         and (
           v_submission.created_by_user_id = p_app_user_id
           or exists (
             select 1
               from public.direct_entries e
              where e.submission_id = p_submission_id
                and e.deleted_at is null
                and e.created_by_user_id = p_app_user_id
           )
         )
       ) then
      raise exception 'INTAKE_CANCEL_FORBIDDEN' using errcode = '42501';
    end if;

    select coalesce(pg_catalog.array_agg(locked.entry_id order by locked.entry_id asc), '{}'::uuid[])
      into v_target_entry_ids
      from (
        select e.entry_id
          from public.direct_entries e
         where e.submission_id = p_submission_id
           and e.deleted_at is null
           and e.voided_at is null
           and e.intake_confirmation_status = 'PENDING'
           and (
             v_is_full_admin
             or (
               v_can_own_submission
               and (
                 v_submission.created_by_user_id = p_app_user_id
                 or e.created_by_user_id = p_app_user_id
               )
             )
           )
         order by e.entry_id asc
         for update
      ) locked;

    if coalesce(pg_catalog.cardinality(v_target_entry_ids), 0) = 0 then
      raise exception 'INTAKE_NO_PENDING_ENTRIES' using errcode = 'PT409';
    end if;
  end if;

  if exists (
    select 1
      from public.salary_advance_requests sar
     where sar.worker_entry_id = any(v_target_entry_ids)
       and sar.request_state in ('APPROVED', 'HANDLED_EXTERNALLY')
  ) then
    raise exception 'INTAKE_HAS_APPROVED_SALARY_ADVANCE' using errcode = 'PT409';
  end if;

  select coalesce(pg_catalog.array_agg(w.worker_id order by w.worker_id asc), '{}'::uuid[])
    into v_affected_worker_ids
    from (
      select distinct e.worker_id
        from public.direct_entries e
       where e.entry_id = any(v_target_entry_ids)
         and e.worker_id is not null
    ) w;

  if exists (
    select 1
      from pg_catalog.unnest(v_affected_worker_ids) as aw(wid)
     where not (aw.wid = any(v_peek_worker_ids))
  ) then
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;

  v_reason_id := public.direct_entry_reason(p_app_user_id, v_reason);
  if v_is_full_admin and v_submission.created_by_user_id is distinct from p_app_user_id then
    v_audit_scope := 'all';
    v_audit_capability := 'entry_admin';
  else
    v_audit_scope := 'own';
    v_audit_capability := 'submission_create';
  end if;

  for v_target in
    select e.*
      from public.direct_entries e
     where e.entry_id = any(v_target_entry_ids)
     order by e.entry_id asc
  loop
    perform pg_catalog.set_config('salary_advance.write_marker', 'on', true);
    update public.salary_advance_requests
       set request_state = 'WITHDRAWN',
           withdrawn_by_user_id = p_app_user_id,
           withdrawn_at = now(),
           withdrawn_note = pg_catalog.left('Tự động rút do hủy đợt nhập chờ xác nhận: ' || v_reason, 1000),
           pending_upload_id = null,
           pending_upload_storage_key = null,
           pending_upload_mime_type = null,
           pending_upload_size_bytes = null,
           pending_upload_checksum_sha256 = null,
           pending_upload_caption_note = null,
           pending_upload_reserved_by_user_id = null,
           pending_upload_expires_at = null,
           last_activity_at = now(),
           last_actor_user_id = p_app_user_id,
           version = version + 1
     where worker_entry_id = v_target.entry_id
       and request_state in ('OPEN', 'NEEDS_INFO');
    perform pg_catalog.set_config('salary_advance.write_marker', '', true);

    update public.direct_entry_change_requests r
       set state = 'REJECTED',
           decided_by_user_id = p_app_user_id,
           decided_at = now(),
           decision_reason_id = v_reason_id,
           version = r.version + 1
     where r.state = 'PENDING'
       and exists (
         select 1
           from public.direct_entry_change_request_items i
          where i.request_id = r.request_id
            and i.entry_id = v_target.entry_id
       );

    update public.crm_attribution_disputes d
       set status = 'CANCELLED',
           resolution_note = pg_catalog.left('Tự động hủy do đợt nhập chờ xác nhận đã bị hủy: ' || v_reason, 1500),
           resolved_by_app_user_id = p_app_user_id,
           resolved_at = now(),
           version = d.version + 1
     where d.entry_id = v_target.entry_id
       and d.status = 'OPEN';

    update public.worker_code_aliases
       set is_active = false
     where entry_id = v_target.entry_id
       and is_active = true;

    perform public.direct_entry__internal_apply_entry_void(
      p_auth_subject,
      p_app_user_id,
      v_target.entry_id,
      v_target.version,
      v_reason_id,
      'pending_intake_cancel',
      v_audit_capability,
      v_audit_scope,
      null
    );

    perform public.worker_identity__internal_close_offboarding_crm_cycle(v_target.entry_id);
  end loop;

  foreach v_wid in array v_affected_worker_ids loop
    select wp.*
      into v_wp
      from public.worker_profiles wp
     where wp.worker_id = v_wid;

    if not found or v_wp.merged_into_worker_id is not null or v_wp.voided_at is not null then
      continue;
    end if;

    if not exists (
         select 1
           from public.direct_entries e
          where e.worker_id = v_wp.worker_id
            and e.deleted_at is null
            and e.voided_at is null
       )
       and not exists (
         select 1
           from public.direct_entries e
          where e.worker_id = v_wp.worker_id
            and e.submission_id is distinct from p_submission_id
       )
       and not exists (
         select 1
           from public.worker_accounts wa
          where (
            wa.worker_id = v_wp.worker_id
            or (
              v_wp.national_id_kind = 'CCCD_12'
              and v_wp.national_id_normalized is not null
              and wa.cccd_normalized = v_wp.national_id_normalized
            )
          )
       )
       and not exists (
         select 1
           from public.crm_contacts ct
          where ct.worker_id = v_wp.worker_id
       )
       and not exists (
         select 1
           from public.crm_conversions cv
          where cv.worker_id = v_wp.worker_id
       ) then
      v_wp_before := pg_catalog.to_jsonb(v_wp);

      update public.worker_profiles
         set voided_at = now(),
             voided_by_user_id = p_app_user_id,
             void_reason_id = v_reason_id,
             updated_by_user_id = p_app_user_id,
             version = version + 1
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
        reason_note
      ) values (
        v_wp.worker_id,
        v_wp.version,
        'BATCH_VOID_ARCHIVE',
        p_app_user_id,
        array['voided_at', 'voided_by_user_id', 'void_reason_id'],
        v_wp_before,
        pg_catalog.to_jsonb(v_wp),
        v_reason_id,
        v_reason
      );

      v_archived_profile_count := v_archived_profile_count + 1;
    else
      select rev.*
        into v_latest_rev
        from public.worker_profile_revisions rev
       where rev.worker_id = v_wp.worker_id
       order by rev.version desc
       limit 1;

      if found
         and v_latest_rev.source_flow = 'INTAKE_UPDATE'
         and v_latest_rev.before_snapshot is not null
         and v_latest_rev.actor_user_id = v_submission.created_by_user_id
         and not exists (
           select 1
             from public.direct_entries still_active
            where still_active.submission_id = p_submission_id
              and still_active.worker_id = v_wp.worker_id
              and still_active.deleted_at is null
              and still_active.voided_at is null
         )
         and (
           (
             coalesce(v_latest_rev.reason_note, '') = 'batch_commit'
             and v_latest_rev.created_at = v_submission.created_at
           )
           or (
             coalesce(v_latest_rev.reason_note, '') <> 'batch_commit'
             and v_latest_rev.created_at >= v_submission.created_at - interval '2 minutes'
             and v_latest_rev.created_at <= coalesce(v_submission.submitted_at, v_submission.updated_at) + interval '2 minutes'
             and not exists (
               select 1
                 from public.direct_entries other_e
                where other_e.worker_id = v_wp.worker_id
                  and other_e.submission_id is distinct from p_submission_id
                  and other_e.created_at >= v_latest_rev.created_at - interval '5 seconds'
                  and other_e.created_at <= coalesce(v_submission.submitted_at, v_submission.updated_at) + interval '2 minutes'
             )
           )
         ) then
        v_restored_name := coalesce(
          nullif(pg_catalog.btrim(v_latest_rev.before_snapshot->>'display_name'), ''),
          v_wp.display_name
        );
        v_restored_name_norm := public.worker_identity_normalize_name(v_restored_name);
        v_wp_before := pg_catalog.to_jsonb(v_wp);

        update public.worker_profiles
           set display_name = v_restored_name,
               display_name_norm = v_restored_name_norm,
               date_of_birth = case
                 when nullif(pg_catalog.btrim(coalesce(v_latest_rev.before_snapshot->>'date_of_birth', '')), '') is not null
                   then (v_latest_rev.before_snapshot->>'date_of_birth')::date
                 else null
               end,
               gender = nullif(pg_catalog.btrim(coalesce(v_latest_rev.before_snapshot->>'gender', '')), ''),
               phone = nullif(pg_catalog.btrim(coalesce(v_latest_rev.before_snapshot->>'phone', '')), ''),
               address = nullif(pg_catalog.btrim(coalesce(v_latest_rev.before_snapshot->>'address', '')), ''),
               national_id_issued_at = case
                 when nullif(pg_catalog.btrim(coalesce(v_latest_rev.before_snapshot->>'national_id_issued_at', '')), '') is not null
                   then (v_latest_rev.before_snapshot->>'national_id_issued_at')::date
                 else null
               end,
               national_id_issued_place = nullif(pg_catalog.btrim(coalesce(v_latest_rev.before_snapshot->>'national_id_issued_place', '')), ''),
               updated_by_user_id = p_app_user_id,
               version = version + 1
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
          reason_note
        ) values (
          v_wp.worker_id,
          v_wp.version,
          'BATCH_VOID_REVERT',
          p_app_user_id,
          v_latest_rev.changed_fields,
          v_wp_before,
          pg_catalog.to_jsonb(v_wp),
          v_reason_id,
          v_reason
        );

        v_reverted_profile_count := v_reverted_profile_count + 1;
      end if;
    end if;
  end loop;

  v_result := pg_catalog.jsonb_build_object(
    'ok', true,
    'replayed', false,
    'submission_id', p_submission_id,
    'cancelled_entry_ids', pg_catalog.to_jsonb(v_target_entry_ids),
    'cancelled_count', coalesce(pg_catalog.cardinality(v_target_entry_ids), 0),
    'remaining_pending_count', (
      select count(*)::integer
        from public.direct_entries e
       where e.submission_id = p_submission_id
         and e.deleted_at is null
         and e.voided_at is null
         and e.intake_confirmation_status = 'PENDING'
    ),
    'archived_profile_count', v_archived_profile_count,
    'reverted_profile_count', v_reverted_profile_count
  );

  perform public.direct_entry_idempotency_finish(
    p_app_user_id,
    'direct_entry_cancel_pending_intake',
    v_key,
    v_result
  );

  return v_result;
end;
$function$;

revoke all on function public.direct_entry_cancel_pending_intake(
  uuid, uuid, uuid, uuid, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_cancel_pending_intake(
  uuid, uuid, uuid, uuid, text, text
) to service_role;

commit;
