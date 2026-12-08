-- Reconcile legacy episodes by CCCD and select each field from the latest valid input.
-- A missing birth date is stored as NULL. Preserve already verified account history.

begin;

create or replace function public.worker_identity__internal_parse_flexible_date(
  p_raw text
)
returns date
language plpgsql
immutable
set search_path = pg_catalog
as $function$
declare
  v_trimmed text := nullif(pg_catalog.btrim(coalesce(p_raw, '')), '');
  v_parts text[];
  v_year integer;
  v_month integer;
  v_day integer;
  v_date date;
begin
  if v_trimmed is null then
    return null;
  end if;

  if v_trimmed ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    v_year := pg_catalog.substr(v_trimmed, 1, 4)::integer;
    v_month := pg_catalog.substr(v_trimmed, 6, 2)::integer;
    v_day := pg_catalog.substr(v_trimmed, 9, 2)::integer;
  elsif v_trimmed ~ '^[0-9]{4}/[0-9]{1,2}/[0-9]{1,2}$' then
    v_year := pg_catalog.split_part(v_trimmed, '/', 1)::integer;
    v_month := pg_catalog.split_part(v_trimmed, '/', 2)::integer;
    v_day := pg_catalog.split_part(v_trimmed, '/', 3)::integer;
  elsif v_trimmed ~ '^[0-9]{1,2}[/\.-][0-9]{1,2}[/\.-][0-9]{4}$' then
    v_parts := pg_catalog.regexp_split_to_array(v_trimmed, '[/\.-]');
    if pg_catalog.array_length(v_parts, 1) <> 3 then
      return null;
    end if;
    v_day := v_parts[1]::integer;
    v_month := v_parts[2]::integer;
    v_year := v_parts[3]::integer;
  else
    return null;
  end if;

  if v_year < 1900 or v_year > 2100 or v_month < 1 or v_month > 12 or v_day < 1 or v_day > 31 then
    return null;
  end if;

  begin
    v_date := pg_catalog.make_date(v_year, v_month, v_day);
  exception when others then
    return null;
  end;

  return v_date;
end;
$function$;

revoke all on function public.worker_identity__internal_parse_flexible_date(text)
  from public, anon, authenticated, service_role;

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
        perform 1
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
      -- Use the latest valid values from the episodes. Preserve explicit edits.
      v_prop_fields := coalesce(v_proposal->'proposed_fields', '{}'::jsonb) - v_protected_fields;
      v_arg_display_name := nullif(v_prop_fields->>'display_name', '');
      v_arg_dob := nullif(v_prop_fields->>'date_of_birth', '')::date;
      v_arg_gender := nullif(v_prop_fields->>'gender', '');
      v_arg_phone := nullif(v_prop_fields->>'phone', '');
      v_arg_address := nullif(v_prop_fields->>'address', '');
      v_arg_issued_at := nullif(v_prop_fields->>'national_id_issued_at', '')::date;
      v_arg_issued_place := nullif(v_prop_fields->>'national_id_issued_place', '');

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

commit;
