-- =============================================================================
-- Phase 4 Worker Identity Web Contract RPCs & Identity Document Continuity
--
-- Scope (strictly additive, single transaction):
--   1. Shared internal helpers (revoked from all incl. service_role):
--      - worker_identity__internal_assert_review_hold_ops
--      - worker_identity__internal_can_view_episode
--   2. Excel/Grid Batch Preflight & Atomic Batch Commit:
--      - worker_identity_batch_preview(uuid, jsonb)
--      - worker_identity_batch_commit(uuid, text, text, jsonb)
--   3. Identity Document Continuity Across Project Change (exact signatures):
--      - direct_entry_read_projection(uuid, uuid, uuid)
--      - direct_entry_document_direct_context(uuid, uuid, uuid, uuid, text)
--   4. Directory Search Expansion & Filtered Directory RPC:
--      - direct_entry_list_workers_search(13 args, exact signature)
--      - worker_identity_list_workers_filtered(16 args w/ defaults)
--   5. Admin Edit History for Root Profiles:
--      - worker_identity_list_profile_edit_history(uuid, text, uuid, integer)
--   6. Review Holds Inspection & Resolution:
--      - worker_identity_list_review_holds(uuid, text, integer)
--      - worker_identity_resolve_review_hold(uuid, uuid, text, text, boolean)
--   7. Part D: Owner alignment and fail-closed SECURITY DEFINER / search_path / ACL postcheck.
-- =============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Shared Internal Helpers (revoked from public, anon, authenticated, service_role)
-- ---------------------------------------------------------------------------

create or replace function public.worker_identity__internal_assert_review_hold_ops(
  p_actor_app_user_id uuid
)
returns uuid
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_authz_managed boolean := false;
  v_is_full_admin boolean := false;
begin
  if p_actor_app_user_id is null then
    raise exception 'WORKER_REVIEW_HOLD_ACCESS_DENIED' using errcode = '42501';
  end if;

  select u.auth_subject, coalesce(u.authz_managed, false)
    into v_auth_subject, v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_actor_app_user_id
     and u.enabled;

  if not found or v_auth_subject is null then
    raise exception 'WORKER_REVIEW_HOLD_ACCESS_DENIED' using errcode = '42501';
  end if;

  perform public.direct_entry_assert_actor_mapping(v_auth_subject, p_actor_app_user_id);

  begin
    perform public.direct_entry_assert_actor_app_user_admin(v_auth_subject, p_actor_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  if v_is_full_admin then
    return v_auth_subject;
  end if;

  if v_authz_managed and (
    public.direct_entry_authz__internal_has_paired_capability(p_actor_app_user_id, 'entry_admin', 'ALL', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_actor_app_user_id, 'entry_privileged_edit', 'ALL', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_actor_app_user_id, 'change_review', 'ALL', null)
  ) then
    return v_auth_subject;
  end if;

  raise exception 'WORKER_REVIEW_HOLD_ACCESS_DENIED' using errcode = '42501';
end;
$function$;

revoke all on function public.worker_identity__internal_assert_review_hold_ops(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity__internal_can_view_episode(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid,
  p_submission_state text,
  p_created_by_user_id uuid,
  p_team_id uuid,
  p_project_id text,
  p_global_view boolean,
  p_authz_managed boolean,
  p_tl_team_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if coalesce(p_global_view, false) or p_created_by_user_id = p_app_user_id then
    return true;
  end if;

  if coalesce(p_submission_state, '') = 'DRAFT' then
    return false;
  end if;

  if public.direct_entry_actor_can_access_project(p_app_user_id, p_project_id) then
    return true;
  end if;

  if p_tl_team_id is not null and p_team_id = p_tl_team_id then
    return true;
  end if;

  if coalesce(p_authz_managed, false)
     and p_team_id is not null
     and (
       public.direct_entry_authz__internal_has_paired_capability(
         p_app_user_id, 'entry_privileged_edit', 'CONTEXT_TEAM', p_team_id::text
       )
       or public.direct_entry_authz__internal_has_paired_capability(
         p_app_user_id, 'change_review', 'CONTEXT_TEAM', p_team_id::text
       )
     ) then
    return true;
  end if;

  return public.direct_entry_resolve_submission_read_scope(
    p_auth_subject, p_app_user_id, p_entry_id
  ) is not null;
end;
$function$;

revoke all on function public.worker_identity__internal_can_view_episode(
  uuid, uuid, uuid, text, uuid, uuid, text, boolean, boolean, uuid
) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2a. Excel/Grid Batch Preflight (read-only)
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity_batch_preview(
  p_actor_app_user_id uuid,
  p_rows jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_authz_managed boolean := false;
  v_global_view boolean := false;
  v_tl_team_id uuid := null;
  v_today_vn date := public.direct_entry_authorization_date();
  v_row_count integer;
  v_item record;
  v_row_index integer;
  v_raw_nid text;
  v_cccd_12 text;
  v_project_id text;
  v_first_work_date date;
  v_inspect jsonb;
  v_inspect_status text;
  v_worker_id uuid;
  v_worker_code text;
  v_display_name text;
  v_status text;
  v_existing_entry_id uuid;
  v_existing_employee_code text;
  v_existing_visible boolean;
  v_will_pend boolean;
  v_conflicting_project_name text;
  v_in_batch_duplicate boolean;
  v_reason_code text;
  v_batch_key text;
  v_seen_keys text[] := '{}'::text[];
  v_existing_ep record;
  v_conflict_count integer;
  v_conflict_rec record;
  v_out_rows jsonb := '[]'::jsonb;
begin
  if p_actor_app_user_id is null then
    raise exception 'WORKER_IDENTITY_INTAKE_DENIED' using errcode = '42501';
  end if;

  select u.auth_subject, coalesce(u.authz_managed, false)
    into v_auth_subject, v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_actor_app_user_id
     and u.enabled;

  if not found or v_auth_subject is null then
    raise exception 'WORKER_IDENTITY_INTAKE_DENIED' using errcode = '42501';
  end if;

  if not public.worker_identity__internal_can_intake(v_auth_subject, p_actor_app_user_id) then
    raise exception 'WORKER_IDENTITY_INTAKE_DENIED' using errcode = '42501';
  end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'BATCH_ROWS_INVALID' using errcode = '22023';
  end if;

  v_row_count := pg_catalog.jsonb_array_length(p_rows);
  if v_row_count < 1 then
    raise exception 'BATCH_ROWS_INVALID' using errcode = '22023';
  end if;
  if v_row_count > 100 then
    raise exception 'BATCH_ROW_LIMIT_EXCEEDED' using errcode = '22023';
  end if;

  if public.direct_entry_contains_authority(p_rows) then
    raise exception 'CLIENT_AUTHORITY_FIELD_FORBIDDEN' using errcode = '22023';
  end if;

  v_global_view := public.worker_identity__internal_has_global_view(p_actor_app_user_id);
  begin
    v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
      v_auth_subject, p_actor_app_user_id, null
    );
  exception when insufficient_privilege then
    v_tl_team_id := null;
  end;

  for v_item in
    select elem, ord
      from pg_catalog.jsonb_array_elements(p_rows) with ordinality as t(elem, ord)
     order by ord asc
  loop
    if jsonb_typeof(v_item.elem) <> 'object' then
      raise exception 'BATCH_ROWS_INVALID' using errcode = '22023';
    end if;

    if not (v_item.elem ? 'row_index')
       or jsonb_typeof(v_item.elem->'row_index') <> 'number'
       or (v_item.elem->>'row_index') !~ '^-?[0-9]+$' then
      raise exception 'BATCH_ROWS_INVALID' using errcode = '22023';
    end if;
    v_row_index := (v_item.elem->>'row_index')::integer;

    if (v_item.elem ? 'national_id')
       and jsonb_typeof(v_item.elem->'national_id') not in ('string', 'null') then
      raise exception 'BATCH_ROWS_INVALID' using errcode = '22023';
    end if;
    v_raw_nid := case when jsonb_typeof(v_item.elem->'national_id') = 'string'
      then v_item.elem->>'national_id' else null end;
    v_cccd_12 := public.worker_identity_normalize_cccd_12(v_raw_nid);

    if not (v_item.elem ? 'project_id')
       or jsonb_typeof(v_item.elem->'project_id') <> 'string' then
      raise exception 'BATCH_ROWS_INVALID' using errcode = '22023';
    end if;
    v_project_id := nullif(pg_catalog.btrim(v_item.elem->>'project_id'), '');
    if v_project_id is null or v_project_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' then
      raise exception 'BATCH_ROWS_INVALID' using errcode = '22023';
    end if;

    if not (v_item.elem ? 'first_work_date')
       or jsonb_typeof(v_item.elem->'first_work_date') <> 'string' then
      raise exception 'PROFILE_DATE_INVALID' using errcode = '22023';
    end if;
    v_first_work_date := public.worker_identity__internal_parse_iso_date(
      v_item.elem->>'first_work_date', 'PROFILE_DATE_INVALID'
    );
    if v_first_work_date is null then
      raise exception 'PROFILE_DATE_INVALID' using errcode = '22023';
    end if;

    v_worker_id := null;
    v_worker_code := null;
    v_display_name := null;
    v_existing_entry_id := null;
    v_existing_employee_code := null;
    v_existing_visible := false;
    v_will_pend := false;
    v_conflicting_project_name := null;
    v_in_batch_duplicate := false;
    v_reason_code := null;

    if v_cccd_12 is null then
      v_status := 'INVALID_CCCD';
      v_reason_code := 'WORKER_NATIONAL_ID_INVALID';
    else
      v_inspect := public.worker_identity__internal_inspect_cccd(v_cccd_12);
      v_inspect_status := v_inspect->>'status';

      if v_inspect_status = 'NEEDS_RECONCILIATION' then
        v_status := 'NEEDS_RECONCILIATION';
        v_reason_code := v_inspect->>'reason';
      else
        if v_inspect_status = 'EXISTING_PROFILE' then
          v_worker_id := (v_inspect->>'worker_id')::uuid;
          v_worker_code := v_inspect->>'worker_code';
          v_display_name := v_inspect->>'display_name';
        end if;

        v_batch_key := v_cccd_12 || '|' || v_project_id || '|' || pg_catalog.to_char(v_first_work_date, 'YYYY-MM-DD');
        if v_batch_key = any(v_seen_keys) then
          v_status := 'DUPLICATE_EPISODE';
          v_in_batch_duplicate := true;
          v_reason_code := 'IN_BATCH_DUPLICATE_EPISODE';
        else
          v_seen_keys := pg_catalog.array_append(v_seen_keys, v_batch_key);

          if v_inspect_status = 'NOT_FOUND' then
            v_status := 'CREATE_NEW';
          else
            -- EXISTING_PROFILE: check for existing non-voided, non-deleted episode on (worker_id, project_id, first_work_date)
            select e.entry_id,
                   e.employee_code,
                   e.created_by_user_id,
                   e.team_id,
                   e.project_id,
                   s.state as submission_state
              into v_existing_ep
              from public.direct_entries e
              join public.direct_entry_submissions s
                on s.submission_id = e.submission_id
             where e.worker_id = v_worker_id
               and e.project_id = v_project_id
               and e.first_work_date = v_first_work_date
               and e.deleted_at is null
               and e.voided_at is null
               and s.state in ('SUBMITTED', 'DRAFT', 'REVIEW')
             order by
               case when s.state = 'SUBMITTED' then 0 when s.state = 'REVIEW' then 1 else 2 end asc,
               e.created_at asc,
               e.entry_id asc
             limit 1;

            if found then
              v_status := 'DUPLICATE_EPISODE';
              v_reason_code := 'EXISTING_EPISODE';
              v_existing_visible := public.worker_identity__internal_can_view_episode(
                v_auth_subject,
                p_actor_app_user_id,
                v_existing_ep.entry_id,
                v_existing_ep.submission_state,
                v_existing_ep.created_by_user_id,
                v_existing_ep.team_id,
                v_existing_ep.project_id,
                v_global_view,
                v_authz_managed,
                v_tl_team_id
              );
              if v_existing_visible then
                v_existing_entry_id := v_existing_ep.entry_id;
                v_existing_employee_code := v_existing_ep.employee_code;
              end if;
            else
              v_status := 'USE_EXISTING';

              if v_first_work_date <= v_today_vn then
                select count(*)::integer
                  into v_conflict_count
                  from public.direct_entries e
                  join public.direct_entry_submissions s
                    on s.submission_id = e.submission_id
                 where e.worker_id = v_worker_id
                   and s.state = 'SUBMITTED'
                   and e.deleted_at is null
                   and e.voided_at is null
                   and e.first_work_date <= v_today_vn
                   and e.project_id is distinct from v_project_id
                   and coalesce((
                     select ev.status
                       from public.direct_entry_employment_status_events ev
                      where ev.entry_id = e.entry_id
                        and ev.effective_date <= v_today_vn
                        and not exists (
                          select 1
                            from public.direct_entry_employment_status_events sup
                           where sup.supersedes_event_id = ev.event_id
                        )
                      order by ev.effective_date desc, ev.version desc
                      limit 1
                   ), 'UNCONFIRMED') = 'ON';

                if v_conflict_count >= 1 then
                  v_will_pend := true;
                  if v_conflict_count = 1 then
                    select e.entry_id,
                           e.created_by_user_id,
                           e.team_id,
                           e.project_id,
                           s.state as submission_state,
                           p.display_name as project_name
                      into v_conflict_rec
                      from public.direct_entries e
                      join public.direct_entry_submissions s
                        on s.submission_id = e.submission_id
                      join public.direct_entry_projects p
                        on p.project_id = e.project_id
                     where e.worker_id = v_worker_id
                       and s.state = 'SUBMITTED'
                       and e.deleted_at is null
                       and e.voided_at is null
                       and e.first_work_date <= v_today_vn
                       and e.project_id is distinct from v_project_id
                       and coalesce((
                         select ev.status
                           from public.direct_entry_employment_status_events ev
                          where ev.entry_id = e.entry_id
                            and ev.effective_date <= v_today_vn
                            and not exists (
                              select 1
                                from public.direct_entry_employment_status_events sup
                               where sup.supersedes_event_id = ev.event_id
                            )
                          order by ev.effective_date desc, ev.version desc
                          limit 1
                       ), 'UNCONFIRMED') = 'ON'
                     limit 1;

                    if found and public.worker_identity__internal_can_view_episode(
                      v_auth_subject,
                      p_actor_app_user_id,
                      v_conflict_rec.entry_id,
                      v_conflict_rec.submission_state,
                      v_conflict_rec.created_by_user_id,
                      v_conflict_rec.team_id,
                      v_conflict_rec.project_id,
                      v_global_view,
                      v_authz_managed,
                      v_tl_team_id
                    ) then
                      v_conflicting_project_name := v_conflict_rec.project_name;
                    end if;
                  end if;
                end if;
              end if;
            end if;
          end if;
        end if;
      end if;
    end if;

    v_out_rows := v_out_rows || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'row_index', v_row_index,
        'national_id_normalized', v_cccd_12,
        'status', v_status,
        'worker_id', v_worker_id,
        'worker_code', v_worker_code,
        'display_name', v_display_name,
        'existing_entry_id', v_existing_entry_id,
        'existing_employee_code', v_existing_employee_code,
        'existing_visible', v_existing_visible,
        'will_pend_confirmation', v_will_pend,
        'conflicting_project_name', v_conflicting_project_name,
        'in_batch_duplicate', v_in_batch_duplicate,
        'reason_code', v_reason_code
      )
    );
  end loop;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'rows', v_out_rows
  );
end;
$function$;

revoke all on function public.worker_identity_batch_preview(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_batch_preview(uuid, jsonb)
  to service_role;

-- ---------------------------------------------------------------------------
-- 2b. Atomic Batch Commit (single submission, global lock hierarchy, idempotent)
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity_batch_commit(
  p_actor_app_user_id uuid,
  p_idempotency_key text,
  p_submission_state text,
  p_rows jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_authz_managed boolean := false;
  v_key text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_submission_state text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_submission_state, '')));
  v_auth_date date := public.direct_entry_authorization_date();
  v_trim_chars text := E' \t\n\r' || chr(11) || chr(12) || chr(160) || chr(5760)
    || chr(8192) || chr(8193) || chr(8194) || chr(8195) || chr(8196) || chr(8197)
    || chr(8198) || chr(8199) || chr(8200) || chr(8201) || chr(8202) || chr(8232)
    || chr(8233) || chr(8239) || chr(8287) || chr(12288) || chr(65279);
  v_row_count integer;
  v_item record;
  v_row_index integer;
  v_cccd_12 text;
  v_display_name text;
  v_dob date;
  v_gender text;
  v_phone text;
  v_address text;
  v_issued_at date;
  v_issued_place text;
  v_project_id text;
  v_first_work_date date;
  v_create_auth text;
  v_recruiter_id uuid;
  v_requested_team_id uuid;
  v_requested_provider text;
  v_provider_type text;
  v_team_id uuid;
  v_vendor_id text;
  v_collaborator_id text;
  v_labor_type text;
  v_employment_status text;
  v_leave_date date;
  v_leave_reason_text text;
  v_general_note text;
  v_payment jsonb;
  v_payment_state text;
  v_account_number text;
  v_bank_id text;
  v_bank_name text;
  v_account_holder_name text;
  v_batch_key text;
  v_seen_keys text[] := '{}'::text[];
  v_norm_rows jsonb := '[]'::jsonb;
  v_prior jsonb;
  v_distinct_cccds text[] := '{}'::text[];
  v_cccd text;
  v_existing_worker_ids uuid[] := '{}'::uuid[];
  v_cccd_inspect_rec record;
  v_inspect jsonb;
  v_cccd_worker_map jsonb := '{}'::jsonb;
  v_existing_worker_id uuid;
  v_submission_id uuid := gen_random_uuid();
  v_wp public.worker_profiles%rowtype;
  v_created_profile boolean;
  v_created jsonb;
  v_worker_id uuid;
  v_before jsonb;
  v_next_display_name text;
  v_next_display_name_norm text;
  v_next_dob date;
  v_next_gender text;
  v_next_phone text;
  v_next_address text;
  v_next_issued_at date;
  v_next_issued_place text;
  v_changed_fields text[];
  v_distinct_years integer[] := '{}'::integer[];
  v_year integer;
  v_sequence integer;
  v_employee_code text;
  v_worker_details jsonb;
  v_candidate_id uuid;
  v_entry_id uuid;
  v_revision_id uuid;
  v_submission_revision_id uuid;
  v_written_items jsonb := '[]'::jsonb;
  v_final_items jsonb := '[]'::jsonb;
  v_result jsonb;
begin
  if p_actor_app_user_id is null then
    raise exception 'WORKER_IDENTITY_INTAKE_DENIED' using errcode = '42501';
  end if;

  select u.auth_subject, coalesce(u.authz_managed, false)
    into v_auth_subject, v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_actor_app_user_id
     and u.enabled;

  if not found or v_auth_subject is null then
    raise exception 'WORKER_IDENTITY_INTAKE_DENIED' using errcode = '42501';
  end if;

  if not public.worker_identity__internal_can_intake(v_auth_subject, p_actor_app_user_id) then
    raise exception 'WORKER_IDENTITY_INTAKE_DENIED' using errcode = '42501';
  end if;

  if v_key is null or pg_catalog.length(v_key) > 128 then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  if v_submission_state not in ('DRAFT', 'SUBMITTED') then
    raise exception 'SUBMISSION_STATE_INVALID' using errcode = '22023';
  end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'BATCH_ROWS_INVALID' using errcode = '22023';
  end if;

  v_row_count := pg_catalog.jsonb_array_length(p_rows);
  if v_row_count < 1 then
    raise exception 'BATCH_ROWS_INVALID' using errcode = '22023';
  end if;
  if v_row_count > 100 then
    raise exception 'BATCH_ROW_LIMIT_EXCEEDED' using errcode = '22023';
  end if;

  if public.direct_entry_contains_authority(p_rows) then
    raise exception 'CLIENT_AUTHORITY_FIELD_FORBIDDEN' using errcode = '22023';
  end if;

  -- Phase A: Validate every row before idempotency & locking so bad payloads fail atomically with row_index
  for v_item in
    select elem, ord
      from pg_catalog.jsonb_array_elements(p_rows) with ordinality as t(elem, ord)
     order by ord asc
  loop
    if jsonb_typeof(v_item.elem) <> 'object' then
      raise exception 'BATCH_ROW_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_item.ord - 1, 'code', 'BATCH_ROW_INVALID')::text;
    end if;

    if not (v_item.elem ? 'row_index')
       or jsonb_typeof(v_item.elem->'row_index') <> 'number'
       or (v_item.elem->>'row_index') !~ '^-?[0-9]+$' then
      raise exception 'BATCH_ROW_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_item.ord - 1, 'code', 'BATCH_ROW_INVALID')::text;
    end if;
    v_row_index := (v_item.elem->>'row_index')::integer;

    if v_item.elem ?| array['worker_code', 'identity_status', 'merged_into_worker_id', 'profile_candidate_id', 'version', 'worker_id'] then
      raise exception 'WORKER_PROFILE_FIELD_FORBIDDEN'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_PROFILE_FIELD_FORBIDDEN')::text;
    end if;

    if (v_item.elem - array[
      'row_index', 'national_id', 'display_name', 'date_of_birth', 'gender',
      'phone', 'address', 'national_id_issued_at', 'national_id_issued_place',
      'project_id', 'first_work_date', 'recruiter_id', 'labor_type',
      'team_id', 'provider_type', 'collaborator_id',
      'employment_status', 'leave_date', 'leave_reason_text',
      'general_note', 'payment'
    ]) <> '{}'::jsonb then
      raise exception 'BATCH_ROW_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'BATCH_ROW_INVALID')::text;
    end if;

    if not (v_item.elem ? 'national_id') or jsonb_typeof(v_item.elem->'national_id') <> 'string' then
      raise exception 'WORKER_NATIONAL_ID_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_NATIONAL_ID_INVALID')::text;
    end if;
    v_cccd_12 := public.worker_identity_normalize_cccd_12(v_item.elem->>'national_id');
    if v_cccd_12 is null then
      raise exception 'WORKER_NATIONAL_ID_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_NATIONAL_ID_INVALID')::text;
    end if;

    if not (v_item.elem ? 'display_name') or jsonb_typeof(v_item.elem->'display_name') <> 'string' then
      raise exception 'WORKER_DISPLAY_NAME_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_DISPLAY_NAME_INVALID')::text;
    end if;
    v_display_name := pg_catalog.regexp_replace(
      pg_catalog.btrim(normalize(v_item.elem->>'display_name', NFC)),
      '\s+', ' ', 'g'
    );
    if pg_catalog.length(v_display_name) not between 1 and 256 or v_display_name ~ '[[:cntrl:]]' then
      raise exception 'WORKER_DISPLAY_NAME_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_DISPLAY_NAME_INVALID')::text;
    end if;

    v_dob := null;
    if v_item.elem ? 'date_of_birth' and jsonb_typeof(v_item.elem->'date_of_birth') <> 'null' then
      if jsonb_typeof(v_item.elem->'date_of_birth') <> 'string' then
        raise exception 'WORKER_DATE_OF_BIRTH_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_DATE_OF_BIRTH_INVALID')::text;
      end if;
      begin
        v_dob := public.worker_identity__internal_parse_iso_date(v_item.elem->>'date_of_birth', 'WORKER_DATE_OF_BIRTH_INVALID');
      exception when invalid_parameter_value then
        raise exception 'WORKER_DATE_OF_BIRTH_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_DATE_OF_BIRTH_INVALID')::text;
      end;
    end if;

    v_gender := null;
    if v_item.elem ? 'gender' and jsonb_typeof(v_item.elem->'gender') <> 'null' then
      if jsonb_typeof(v_item.elem->'gender') <> 'string' then
        raise exception 'WORKER_GENDER_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_GENDER_INVALID')::text;
      end if;
      v_gender := nullif(pg_catalog.btrim(v_item.elem->>'gender'), '');
      if v_gender is not null and v_gender not in ('MALE', 'FEMALE', 'OTHER') then
        raise exception 'WORKER_GENDER_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_GENDER_INVALID')::text;
      end if;
    end if;

    v_phone := null;
    if v_item.elem ? 'phone' and jsonb_typeof(v_item.elem->'phone') <> 'null' then
      if jsonb_typeof(v_item.elem->'phone') <> 'string' then
        raise exception 'WORKER_PHONE_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_PHONE_INVALID')::text;
      end if;
      v_phone := nullif(pg_catalog.btrim(v_item.elem->>'phone'), '');
      if v_phone is not null and (pg_catalog.length(v_phone) > 64 or v_phone ~ '[[:cntrl:]]') then
        raise exception 'WORKER_PHONE_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_PHONE_INVALID')::text;
      end if;
    end if;

    v_address := null;
    if v_item.elem ? 'address' and jsonb_typeof(v_item.elem->'address') <> 'null' then
      if jsonb_typeof(v_item.elem->'address') <> 'string' then
        raise exception 'WORKER_ADDRESS_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_ADDRESS_INVALID')::text;
      end if;
      v_address := nullif(pg_catalog.btrim(v_item.elem->>'address'), '');
      if v_address is not null and (pg_catalog.length(v_address) > 1024 or v_address ~ '[[:cntrl:]]') then
        raise exception 'WORKER_ADDRESS_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_ADDRESS_INVALID')::text;
      end if;
    end if;

    v_issued_at := null;
    if v_item.elem ? 'national_id_issued_at' and jsonb_typeof(v_item.elem->'national_id_issued_at') <> 'null' then
      if jsonb_typeof(v_item.elem->'national_id_issued_at') <> 'string' then
        raise exception 'WORKER_ISSUED_AT_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_ISSUED_AT_INVALID')::text;
      end if;
      begin
        v_issued_at := public.worker_identity__internal_parse_iso_date(v_item.elem->>'national_id_issued_at', 'WORKER_ISSUED_AT_INVALID');
      exception when invalid_parameter_value then
        raise exception 'WORKER_ISSUED_AT_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_ISSUED_AT_INVALID')::text;
      end;
    end if;

    v_issued_place := null;
    if v_item.elem ? 'national_id_issued_place' and jsonb_typeof(v_item.elem->'national_id_issued_place') <> 'null' then
      if jsonb_typeof(v_item.elem->'national_id_issued_place') <> 'string' then
        raise exception 'WORKER_ISSUED_PLACE_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_ISSUED_PLACE_INVALID')::text;
      end if;
      v_issued_place := nullif(pg_catalog.btrim(v_item.elem->>'national_id_issued_place'), '');
      if v_issued_place is not null and (pg_catalog.length(v_issued_place) > 256 or v_issued_place ~ '[[:cntrl:]]') then
        raise exception 'WORKER_ISSUED_PLACE_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_ISSUED_PLACE_INVALID')::text;
      end if;
    end if;

    if not (v_item.elem ? 'project_id') or jsonb_typeof(v_item.elem->'project_id') <> 'string' then
      raise exception 'PROJECT_NOT_ACTIVE'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PROJECT_NOT_ACTIVE')::text;
    end if;
    v_project_id := nullif(pg_catalog.btrim(v_item.elem->>'project_id'), '');
    if v_project_id is null
       or v_project_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
       or not exists (
         select 1 from public.direct_entry_projects p
          where p.project_id = v_project_id and p.active
       ) then
      raise exception 'PROJECT_NOT_ACTIVE'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PROJECT_NOT_ACTIVE')::text;
    end if;

    if not (v_item.elem ? 'first_work_date') or jsonb_typeof(v_item.elem->'first_work_date') <> 'string' then
      raise exception 'PROFILE_DATE_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PROFILE_DATE_INVALID')::text;
    end if;
    begin
      v_first_work_date := public.worker_identity__internal_parse_iso_date(v_item.elem->>'first_work_date', 'PROFILE_DATE_INVALID');
    exception when invalid_parameter_value then
      raise exception 'PROFILE_DATE_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PROFILE_DATE_INVALID')::text;
    end;
    if v_first_work_date is null then
      raise exception 'PROFILE_DATE_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PROFILE_DATE_INVALID')::text;
    end if;

    if not public.direct_entry_actor_can_access_project(p_actor_app_user_id, v_project_id) then
      raise exception 'PROJECT_SCOPE_DENIED'
        using errcode = '42501',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PROJECT_SCOPE_DENIED')::text;
    end if;

    begin
      v_create_auth := public.direct_entry_create_authority(
        v_auth_subject, p_actor_app_user_id, v_project_id, v_first_work_date
      );
    exception when insufficient_privilege then
      raise exception 'PROJECT_SCOPE_DENIED'
        using errcode = '42501',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PROJECT_SCOPE_DENIED')::text;
    end;

    if not (v_item.elem ? 'recruiter_id')
       or jsonb_typeof(v_item.elem->'recruiter_id') <> 'string'
       or coalesce(v_item.elem->>'recruiter_id', '') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception 'RECRUITER_NOT_ACTIVE'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'RECRUITER_NOT_ACTIVE')::text;
    end if;
    v_recruiter_id := (v_item.elem->>'recruiter_id')::uuid;
    if not exists (
      select 1 from public.recruiters r
       where r.recruiter_id = v_recruiter_id and r.active
    ) then
      raise exception 'RECRUITER_NOT_ACTIVE'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'RECRUITER_NOT_ACTIVE')::text;
    end if;

    v_requested_team_id := null;
    if v_item.elem ? 'team_id' and jsonb_typeof(v_item.elem->'team_id') <> 'null' then
      if jsonb_typeof(v_item.elem->'team_id') <> 'string'
         or coalesce(v_item.elem->>'team_id', '') !~*
            '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
        raise exception 'RECRUITER_MEMBERSHIP_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'RECRUITER_MEMBERSHIP_INVALID')::text;
      end if;
      v_requested_team_id := (v_item.elem->>'team_id')::uuid;
    end if;

    v_requested_provider := null;
    if v_item.elem ? 'provider_type' and jsonb_typeof(v_item.elem->'provider_type') <> 'null' then
      if jsonb_typeof(v_item.elem->'provider_type') <> 'string' then
        raise exception 'PROVIDER_TYPE_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PROVIDER_TYPE_INVALID')::text;
      end if;
      v_requested_provider := pg_catalog.lower(pg_catalog.btrim(v_item.elem->>'provider_type'));
      if v_requested_provider not in ('hrp', 'vendor', 'ctv') then
        raise exception 'PROVIDER_TYPE_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PROVIDER_TYPE_INVALID')::text;
      end if;
    end if;

    if (v_item.elem ? 'collaborator_id')
       and jsonb_typeof(v_item.elem->'collaborator_id') not in ('string', 'null') then
      raise exception 'BATCH_ROW_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'BATCH_ROW_INVALID')::text;
    end if;

    begin
      select rs.provider_type, rs.team_id, rs.vendor_id
        into v_provider_type, v_team_id, v_vendor_id
        from public.direct_entry__internal_resolve_recruiter_source(
          v_recruiter_id, '22023', 'RECRUITER_MEMBERSHIP_INVALID', 'RECRUITER_MEMBERSHIP_INVALID'
        ) rs;
    exception when invalid_parameter_value then
      raise exception 'RECRUITER_MEMBERSHIP_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'RECRUITER_MEMBERSHIP_INVALID')::text;
    end;

    if v_requested_team_id is not null and v_requested_team_id is distinct from v_team_id then
      raise exception 'RECRUITER_MEMBERSHIP_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'RECRUITER_MEMBERSHIP_INVALID')::text;
    end if;

    if v_requested_provider = 'vendor' and v_provider_type <> 'vendor' then
      raise exception 'RECRUITER_MEMBERSHIP_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'RECRUITER_MEMBERSHIP_INVALID')::text;
    elsif v_requested_provider in ('hrp', 'ctv') and v_provider_type <> 'hrp' then
      raise exception 'RECRUITER_MEMBERSHIP_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'RECRUITER_MEMBERSHIP_INVALID')::text;
    end if;

    begin
      v_collaborator_id := public.direct_entry_resolve_entry_collaborator_id(
        case when jsonb_typeof(v_item.elem->'collaborator_id') = 'string'
          then v_item.elem->>'collaborator_id' else null end,
        v_provider_type,
        true
      );
    exception when invalid_parameter_value then
      raise exception 'BATCH_ROW_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'BATCH_ROW_INVALID')::text;
    end;
    if v_requested_provider = 'ctv' and v_collaborator_id is null then
      raise exception 'COLLABORATOR_REQUIRED'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'COLLABORATOR_REQUIRED')::text;
    end if;

    if not (v_item.elem ? 'labor_type') or jsonb_typeof(v_item.elem->'labor_type') <> 'string' then
      raise exception 'LABOR_TYPE_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'LABOR_TYPE_INVALID')::text;
    end if;
    v_labor_type := nullif(pg_catalog.btrim(v_item.elem->>'labor_type'), '');
    if v_labor_type is null or not public.direct_entry_is_active_labor_type(v_labor_type) then
      raise exception 'LABOR_TYPE_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'LABOR_TYPE_INVALID')::text;
    end if;

    v_employment_status := 'ON';
    v_leave_date := null;
    v_leave_reason_text := null;
    if v_item.elem ? 'employment_status' and jsonb_typeof(v_item.elem->'employment_status') <> 'null' then
      if jsonb_typeof(v_item.elem->'employment_status') <> 'string' then
        raise exception 'EMPLOYMENT_STATUS_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'EMPLOYMENT_STATUS_INVALID')::text;
      end if;
      v_employment_status := pg_catalog.upper(pg_catalog.btrim(v_item.elem->>'employment_status'));
      if v_employment_status not in ('ON', 'UNCONFIRMED', 'OFF') then
        raise exception 'EMPLOYMENT_STATUS_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'EMPLOYMENT_STATUS_INVALID')::text;
      end if;
    end if;

    if v_employment_status = 'OFF' then
      if v_create_auth <> 'manager' then
        if not v_authz_managed or not (
          public.direct_entry_authz__internal_has_paired_capability(p_actor_app_user_id, 'employment_status.apply', 'ALL', null)
          or public.direct_entry_authz__internal_has_paired_capability(p_actor_app_user_id, 'employment_status.apply', 'OWN', null)
        ) then
          raise exception 'CAPABILITY_DENIED'
            using errcode = '42501',
                  detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'CAPABILITY_DENIED')::text;
        end if;
      end if;

      if jsonb_typeof(v_item.elem->'leave_date') <> 'string' then
        raise exception 'OFF_REQUIRES_DATE_AND_REASON'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'OFF_REQUIRES_DATE_AND_REASON')::text;
      end if;
      begin
        v_leave_date := public.worker_identity__internal_parse_iso_date(
          v_item.elem->>'leave_date', 'OFF_REQUIRES_DATE_AND_REASON'
        );
      exception when invalid_parameter_value then
        raise exception 'OFF_REQUIRES_DATE_AND_REASON'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'OFF_REQUIRES_DATE_AND_REASON')::text;
      end;
      v_leave_reason_text := case when jsonb_typeof(v_item.elem->'leave_reason_text') = 'string'
        then nullif(pg_catalog.btrim(v_item.elem->>'leave_reason_text'), '') else null end;
      if v_leave_date is null
         or v_leave_date < v_first_work_date
         or v_leave_date > v_auth_date
         or v_leave_reason_text is null
         or pg_catalog.length(v_leave_reason_text) > 4000 then
        raise exception 'OFF_REQUIRES_DATE_AND_REASON'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'OFF_REQUIRES_DATE_AND_REASON')::text;
      end if;
    elsif (v_item.elem ? 'leave_date' and jsonb_typeof(v_item.elem->'leave_date') <> 'null')
          or (v_item.elem ? 'leave_reason_text' and jsonb_typeof(v_item.elem->'leave_reason_text') <> 'null') then
      raise exception 'BATCH_ROW_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'BATCH_ROW_INVALID')::text;
    end if;

    v_general_note := null;
    if v_item.elem ? 'general_note' and jsonb_typeof(v_item.elem->'general_note') <> 'null' then
      if jsonb_typeof(v_item.elem->'general_note') <> 'string' then
        raise exception 'GENERAL_NOTE_TOO_LONG'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'GENERAL_NOTE_TOO_LONG')::text;
      end if;
      v_general_note := nullif(pg_catalog.btrim(v_item.elem->>'general_note'), '');
      if v_general_note is not null and pg_catalog.length(v_general_note) > 4000 then
        raise exception 'GENERAL_NOTE_TOO_LONG'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'GENERAL_NOTE_TOO_LONG')::text;
      end if;
    end if;

    v_payment := nullif(v_item.elem->'payment', 'null'::jsonb);
    v_payment_state := null;
    v_account_number := null;
    v_bank_id := null;
    v_bank_name := null;
    v_account_holder_name := null;
    if v_payment is not null then
      if jsonb_typeof(v_payment) <> 'object'
         or (v_payment - array['state', 'account_number', 'bank_id', 'bank_name', 'account_holder_name']) <> '{}'::jsonb
         or not (v_payment ? 'state') then
        raise exception 'PAYMENT_DETAILS_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PAYMENT_DETAILS_INVALID')::text;
      end if;
      v_payment_state := v_payment->>'state';
      if v_payment_state not in ('omitted', 'unknown', 'intentionally_blank', 'provided') then
        raise exception 'PAYMENT_DETAILS_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PAYMENT_DETAILS_INVALID')::text;
      end if;
      v_account_number := nullif(pg_catalog.btrim(v_payment->>'account_number', v_trim_chars), '');
      v_bank_id := nullif(pg_catalog.btrim(v_payment->>'bank_id'), '');
      v_bank_name := nullif(pg_catalog.btrim(v_payment->>'bank_name', v_trim_chars), '');
      v_account_holder_name := nullif(pg_catalog.btrim(v_payment->>'account_holder_name', v_trim_chars), '');
      if (v_payment ? 'account_number' and jsonb_typeof(v_payment->'account_number') not in ('string', 'null'))
         or (v_payment ? 'bank_id' and jsonb_typeof(v_payment->'bank_id') not in ('string', 'null'))
         or (v_payment ? 'bank_name' and jsonb_typeof(v_payment->'bank_name') not in ('string', 'null'))
         or (v_payment ? 'account_holder_name' and jsonb_typeof(v_payment->'account_holder_name') not in ('string', 'null'))
         or (v_account_number is not null and (pg_catalog.length(v_account_number) not between 1 and 64 or v_account_number ~ '[[:cntrl:]]'))
         or (v_bank_name is not null and (pg_catalog.length(v_bank_name) not between 1 and 256 or v_bank_name ~ '[[:cntrl:]]'))
         or (v_account_holder_name is not null and (pg_catalog.length(v_account_holder_name) not between 1 and 256 or v_account_holder_name ~ '[[:cntrl:]]'))
         or (v_bank_id is not null and v_bank_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$') then
        raise exception 'PAYMENT_DETAILS_INVALID'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PAYMENT_DETAILS_INVALID')::text;
      end if;
      if v_bank_id is not null and not exists (
        select 1 from public.direct_entry_banks b
         where b.bank_id = v_bank_id and b.active
      ) then
        raise exception 'BANK_NOT_ACTIVE'
          using errcode = '22023',
                detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'BANK_NOT_ACTIVE')::text;
      end if;
      if v_payment_state <> 'provided' then
        if v_account_number is not null or v_bank_id is not null or v_bank_name is not null or v_account_holder_name is not null then
          raise exception 'PAYMENT_DETAILS_INVALID'
            using errcode = '22023',
                  detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PAYMENT_DETAILS_INVALID')::text;
        end if;
      elsif v_account_number is null and v_bank_name is null and v_account_holder_name is null then
        if v_bank_id is not null then
          raise exception 'PAYMENT_DETAILS_INVALID'
            using errcode = '22023',
                  detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'PAYMENT_DETAILS_INVALID')::text;
        end if;
        v_payment_state := 'omitted';
      end if;
    end if;

    -- In-batch duplicate (normalized_cccd, project_id, first_work_date) fails atomically
    v_batch_key := v_cccd_12 || '|' || v_project_id || '|' || pg_catalog.to_char(v_first_work_date, 'YYYY-MM-DD');
    if v_batch_key = any(v_seen_keys) then
      raise exception 'WORKER_DUPLICATE_EPISODE'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_DUPLICATE_EPISODE')::text;
    end if;
    v_seen_keys := pg_catalog.array_append(v_seen_keys, v_batch_key);

    v_norm_rows := v_norm_rows || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'row_index', v_row_index,
        'national_id', v_cccd_12,
        'display_name', v_display_name,
        'date_of_birth', case when v_dob is null then null else pg_catalog.to_char(v_dob, 'YYYY-MM-DD') end,
        'gender', v_gender,
        'phone', v_phone,
        'address', v_address,
        'national_id_issued_at', case when v_issued_at is null then null else pg_catalog.to_char(v_issued_at, 'YYYY-MM-DD') end,
        'national_id_issued_place', v_issued_place,
        'project_id', v_project_id,
        'first_work_date', pg_catalog.to_char(v_first_work_date, 'YYYY-MM-DD'),
        'recruiter_id', v_recruiter_id,
        'team_id', v_team_id,
        'provider_type', v_provider_type,
        'vendor_id', v_vendor_id,
        'collaborator_id', v_collaborator_id,
        'labor_type', v_labor_type,
        'employment_status', v_employment_status,
        'leave_date', case when v_leave_date is null then null else pg_catalog.to_char(v_leave_date, 'YYYY-MM-DD') end,
        'leave_reason_text', v_leave_reason_text,
        'general_note', v_general_note,
        'payment_state', v_payment_state,
        'account_number', v_account_number,
        'bank_id', v_bank_id,
        'bank_name', v_bank_name,
        'account_holder_name', v_account_holder_name
      )
    );
  end loop;

  -- Phase B: Idempotency check (translating hash mismatch to PT409 IDEMPOTENCY_CONFLICT)
  begin
    v_prior := public.direct_entry_idempotency_begin(
      p_actor_app_user_id,
      'worker_identity_batch_commit',
      v_key,
      public.direct_entry_payload_hash(
        pg_catalog.jsonb_build_object(
          'submission_state', v_submission_state,
          'rows', v_norm_rows
        )
      )
    );
  exception when invalid_parameter_value then
    if sqlerrm = 'idempotency key reused with different input' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    raise;
  end;

  if v_prior is not null then
    return v_prior || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  -- Phase C: Global lock hierarchy (#629):
  --   1. advisory(worker_cccd:...) asc C
  --   2. worker_identity__internal_lock_cccds asc C
  --   3. worker_profiles FOR UPDATE asc worker_id
  --   4. direct_entries FOR UPDATE asc entry_id
  select coalesce(pg_catalog.array_agg(c order by c collate "C" asc), '{}'::text[])
    into v_distinct_cccds
    from (
      select distinct (r->>'national_id') as c
        from pg_catalog.jsonb_array_elements(v_norm_rows) as r
    ) d;

  foreach v_cccd in array v_distinct_cccds loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_cccd, 0)
    );
  end loop;

  perform public.worker_identity__internal_lock_cccds(v_distinct_cccds);

  select coalesce(pg_catalog.array_agg(wp.worker_id order by wp.worker_id asc), '{}'::uuid[])
    into v_existing_worker_ids
    from public.worker_profiles wp
   where wp.national_id_kind = 'CCCD_12'
     and wp.national_id_normalized = any(v_distinct_cccds)
     and wp.merged_into_worker_id is null;

  if pg_catalog.cardinality(v_existing_worker_ids) > 0 then
    perform 1
      from public.worker_profiles wp
     where wp.worker_id = any(v_existing_worker_ids)
     order by wp.worker_id asc
     for update;

    perform 1
      from public.direct_entries e
     where e.worker_id = any(v_existing_worker_ids)
     order by e.entry_id asc
     for update;
  end if;

  -- Phase D: Under locks, fail-closed verification across ALL rows before ANY write
  for v_cccd_inspect_rec in
    select (r->>'national_id') as cccd,
           min((r->>'row_index')::integer) as first_row_index
      from pg_catalog.jsonb_array_elements(v_norm_rows) as r
     group by (r->>'national_id')
     order by min((r->>'row_index')::integer) asc
  loop
    v_inspect := public.worker_identity__internal_inspect_cccd(v_cccd_inspect_rec.cccd);
    if v_inspect->>'status' = 'NEEDS_RECONCILIATION' then
      raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object(
                'row_index', v_cccd_inspect_rec.first_row_index,
                'code', 'WORKER_IDENTITY_REVIEW_REQUIRED'
              )::text;
    elsif v_inspect->>'status' = 'EXISTING_PROFILE' then
      v_cccd_worker_map := pg_catalog.jsonb_set(
        v_cccd_worker_map,
        array[v_cccd_inspect_rec.cccd],
        pg_catalog.to_jsonb(v_inspect->>'worker_id'),
        true
      );
    end if;
  end loop;

  for v_item in
    select elem, ord
      from pg_catalog.jsonb_array_elements(v_norm_rows) with ordinality as t(elem, ord)
     order by ord asc
  loop
    v_cccd_12 := v_item.elem->>'national_id';
    if v_cccd_worker_map ? v_cccd_12 then
      v_existing_worker_id := (v_cccd_worker_map->>v_cccd_12)::uuid;
      if exists (
        select 1
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
         where e.worker_id = v_existing_worker_id
           and e.project_id = v_item.elem->>'project_id'
           and e.first_work_date = (v_item.elem->>'first_work_date')::date
           and e.deleted_at is null
           and e.voided_at is null
           and s.state in ('SUBMITTED', 'DRAFT', 'REVIEW')
      ) then
        raise exception 'WORKER_DUPLICATE_EPISODE'
          using errcode = 'PT409',
                detail = pg_catalog.jsonb_build_object(
                  'row_index', (v_item.elem->>'row_index')::integer,
                  'code', 'WORKER_DUPLICATE_EPISODE'
                )::text;
      end if;
    end if;
  end loop;

  -- Pre-lock distinct employee_year counters in ascending order before Phase E writes (P2 #2)
  select coalesce(pg_catalog.array_agg(yr order by yr asc), '{}'::integer[])
    into v_distinct_years
    from (
      select distinct extract(year from (r->>'first_work_date')::date)::integer as yr
        from pg_catalog.jsonb_array_elements(v_norm_rows) as r
    ) y;

  insert into public.direct_entry_employee_code_counters (employee_year, last_sequence)
  select yr, 0
    from pg_catalog.unnest(v_distinct_years) as yr
   order by yr asc
  on conflict (employee_year) do nothing;

  perform 1
    from public.direct_entry_employee_code_counters c
   where c.employee_year = any(v_distinct_years)
   order by c.employee_year asc
   for update;

  -- Phase E: Atomic batch write under ONE direct_entry_submissions row
  insert into public.direct_entry_submissions (
    submission_id, created_by_user_id, state, submitted_at
  ) values (
    v_submission_id,
    p_actor_app_user_id,
    v_submission_state,
    case when v_submission_state = 'SUBMITTED' then now() else null end
  );

  for v_item in
    select elem, ord
      from pg_catalog.jsonb_array_elements(v_norm_rows) with ordinality as t(elem, ord)
     order by ord asc
  loop
    v_row_index := (v_item.elem->>'row_index')::integer;
    v_cccd_12 := v_item.elem->>'national_id';
    v_display_name := v_item.elem->>'display_name';
    v_dob := case when v_item.elem->>'date_of_birth' is not null then (v_item.elem->>'date_of_birth')::date else null end;
    v_gender := v_item.elem->>'gender';
    v_phone := v_item.elem->>'phone';
    v_address := v_item.elem->>'address';
    v_issued_at := case when v_item.elem->>'national_id_issued_at' is not null then (v_item.elem->>'national_id_issued_at')::date else null end;
    v_issued_place := v_item.elem->>'national_id_issued_place';
    v_project_id := v_item.elem->>'project_id';
    v_first_work_date := (v_item.elem->>'first_work_date')::date;
    v_recruiter_id := (v_item.elem->>'recruiter_id')::uuid;
    v_team_id := case when v_item.elem->>'team_id' is not null then (v_item.elem->>'team_id')::uuid else null end;
    v_provider_type := v_item.elem->>'provider_type';
    v_vendor_id := v_item.elem->>'vendor_id';
    v_collaborator_id := v_item.elem->>'collaborator_id';
    v_labor_type := v_item.elem->>'labor_type';
    v_employment_status := v_item.elem->>'employment_status';
    v_leave_date := case when v_item.elem->>'leave_date' is not null then (v_item.elem->>'leave_date')::date else null end;
    v_leave_reason_text := v_item.elem->>'leave_reason_text';
    v_general_note := v_item.elem->>'general_note';
    v_payment_state := v_item.elem->>'payment_state';
    v_account_number := v_item.elem->>'account_number';
    v_bank_id := v_item.elem->>'bank_id';
    v_bank_name := v_item.elem->>'bank_name';
    v_account_holder_name := v_item.elem->>'account_holder_name';

    if v_cccd_worker_map ? v_cccd_12 then
      v_worker_id := (v_cccd_worker_map->>v_cccd_12)::uuid;
      v_created_profile := false;

      select wp.*
        into v_wp
        from public.worker_profiles wp
       where wp.worker_id = v_worker_id;

      -- Update personal fields ONLY when non-null & changed; NEVER change CCCD, NEVER blank existing fields
      v_changed_fields := '{}'::text[];
      v_next_display_name := v_wp.display_name;
      v_next_display_name_norm := v_wp.display_name_norm;
      if v_display_name is not null and v_display_name is distinct from v_wp.display_name then
        v_next_display_name := v_display_name;
        v_next_display_name_norm := public.worker_identity_normalize_name(v_display_name);
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'display_name');
      end if;

      v_next_dob := v_wp.date_of_birth;
      if v_dob is not null and v_dob is distinct from v_wp.date_of_birth then
        v_next_dob := v_dob;
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'date_of_birth');
      end if;

      v_next_gender := v_wp.gender;
      if v_gender is not null and v_gender is distinct from v_wp.gender then
        v_next_gender := v_gender;
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'gender');
      end if;

      v_next_phone := v_wp.phone;
      if v_phone is not null and v_phone is distinct from v_wp.phone then
        v_next_phone := v_phone;
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'phone');
      end if;

      v_next_address := v_wp.address;
      if v_address is not null and v_address is distinct from v_wp.address then
        v_next_address := v_address;
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'address');
      end if;

      v_next_issued_at := v_wp.national_id_issued_at;
      if v_issued_at is not null and v_issued_at is distinct from v_wp.national_id_issued_at then
        v_next_issued_at := v_issued_at;
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_at');
      end if;

      v_next_issued_place := v_wp.national_id_issued_place;
      if v_issued_place is not null and v_issued_place is distinct from v_wp.national_id_issued_place then
        v_next_issued_place := v_issued_place;
        v_changed_fields := pg_catalog.array_append(v_changed_fields, 'national_id_issued_place');
      end if;

      if pg_catalog.cardinality(v_changed_fields) > 0 then
        v_before := pg_catalog.to_jsonb(v_wp);
        update public.worker_profiles
           set display_name = v_next_display_name,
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
          worker_id, version, source_flow, actor_user_id, changed_fields,
          before_snapshot, after_snapshot, reason_id, reason_note
        ) values (
          v_wp.worker_id, v_wp.version, 'INTAKE_UPDATE', p_actor_app_user_id, v_changed_fields,
          v_before, pg_catalog.to_jsonb(v_wp), null, 'batch_commit'
        );
      end if;
    else
      v_created := public.worker_identity_create_profile_guarded(
        'PENDING_VERIFICATION',
        v_display_name,
        v_cccd_12,
        'CCCD_12',
        v_dob,
        v_gender,
        v_phone,
        v_address,
        v_issued_at,
        v_issued_place,
        null,
        p_actor_app_user_id,
        'INTAKE_CREATE',
        null,
        'batch_commit'
      );
      v_worker_id := (v_created->>'worker_id')::uuid;
      v_created_profile := true;
      v_cccd_worker_map := pg_catalog.jsonb_set(
        v_cccd_worker_map,
        array[v_cccd_12],
        pg_catalog.to_jsonb(v_worker_id::text),
        true
      );

      select wp.*
        into v_wp
        from public.worker_profiles wp
       where wp.worker_id = v_worker_id;
    end if;

    v_year := extract(year from v_first_work_date)::integer;
    insert into public.direct_entry_employee_code_counters (employee_year, last_sequence)
      values (v_year, 0)
      on conflict (employee_year) do nothing;

    update public.direct_entry_employee_code_counters
       set last_sequence = last_sequence + 1
     where employee_year = v_year
       and last_sequence < 999999
     returning last_sequence into v_sequence;

    if not found then
      raise exception 'EMPLOYEE_CODE_SEQUENCE_EXHAUSTED'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'EMPLOYEE_CODE_SEQUENCE_EXHAUSTED')::text;
    end if;

    v_employee_code := 'hrp-' || v_year::text || '-' || pg_catalog.lpad(v_sequence::text, 6, '0');

    v_worker_details := pg_catalog.jsonb_build_object(
      'display_name', v_wp.display_name,
      'gender', case when v_wp.gender in ('MALE', 'FEMALE', 'OTHER')
        then pg_catalog.jsonb_build_object('state', 'provided', 'value', v_wp.gender)
        else '{"state":"omitted"}'::jsonb end,
      'date_of_birth', case when v_wp.date_of_birth is not null
        then pg_catalog.jsonb_build_object('state', 'provided', 'value', pg_catalog.to_char(v_wp.date_of_birth, 'YYYY-MM-DD'))
        else '{"state":"omitted"}'::jsonb end,
      'national_id', case when v_wp.national_id_normalized is not null
        then pg_catalog.jsonb_build_object('state', 'provided', 'value', v_wp.national_id_normalized)
        else '{"state":"omitted"}'::jsonb end,
      'national_id_issued_at', case when v_wp.national_id_issued_at is not null
        then pg_catalog.jsonb_build_object('state', 'provided', 'value', pg_catalog.to_char(v_wp.national_id_issued_at, 'YYYY-MM-DD'))
        else '{"state":"omitted"}'::jsonb end,
      'national_id_issued_place', pg_catalog.jsonb_build_object(
        'state', 'provided',
        'value', coalesce(nullif(pg_catalog.btrim(v_wp.national_id_issued_place), ''), 'Bộ Công An')
      ),
      'address', case when nullif(pg_catalog.btrim(coalesce(v_wp.address, '')), '') is not null
        then pg_catalog.jsonb_build_object('state', 'provided', 'value', pg_catalog.btrim(v_wp.address))
        else '{"state":"omitted"}'::jsonb end,
      'phone', case when nullif(pg_catalog.btrim(coalesce(v_wp.phone, '')), '') is not null
        then pg_catalog.jsonb_build_object('state', 'provided', 'value', pg_catalog.btrim(v_wp.phone))
        else '{"state":"omitted"}'::jsonb end
    );

    if not public.direct_entry_valid_worker_details(v_worker_details) then
      raise exception 'WORKER_PROFILE_SNAPSHOT_INVALID'
        using errcode = '22023',
              detail = pg_catalog.jsonb_build_object('row_index', v_row_index, 'code', 'WORKER_PROFILE_SNAPSHOT_INVALID')::text;
    end if;

    insert into public.direct_entry_candidates default values
      returning candidate_id into v_candidate_id;

    insert into public.direct_entries (
      submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
      employee_code, worker_details, recruiter_id, team_id, provider_type,
      vendor_id, collaborator_id, labor_type, general_note, worker_id
    ) values (
      v_submission_id, v_candidate_id, p_actor_app_user_id, v_project_id, v_first_work_date,
      v_employee_code, v_worker_details, v_recruiter_id, v_team_id, v_provider_type,
      v_vendor_id, v_collaborator_id, v_labor_type, v_general_note, v_worker_id
    ) returning entry_id into v_entry_id;

    if v_employment_status = 'OFF' then
      perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', 'true', true);
    end if;

    insert into public.direct_entry_employment_status_events (
      entry_id, status, effective_date, version, actor_user_id, reason_id
    ) values (
      v_entry_id,
      case when v_employment_status = 'UNCONFIRMED' then 'UNCONFIRMED' else 'ON' end,
      v_first_work_date,
      1,
      p_actor_app_user_id,
      null
    );

    if v_employment_status = 'OFF' then
      perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', '', true);

      insert into public.direct_entry_employment_status_events (
        entry_id, status, effective_date, leave_date, leave_reason_text,
        version, actor_user_id, reason_id
      ) values (
        v_entry_id, 'OFF', v_leave_date, v_leave_date, v_leave_reason_text,
        2, p_actor_app_user_id, null
      );
    end if;

    if v_submission_state = 'SUBMITTED' then
      perform public.worker_identity__internal_auto_link_worker_account_entry(v_entry_id);
    end if;

    if v_payment_state is not null and v_payment_state <> 'omitted' then
      insert into public.direct_entry_payments (
        entry_id, state, account_number, bank_id, bank_name, account_holder_name
      ) values (
        v_entry_id, v_payment_state, v_account_number, v_bank_id, v_bank_name, v_account_holder_name
      );
    end if;

    insert into public.direct_entry_cccd_reconciliations (
      entry_id, candidate_id, status, entered_national_id
    ) values (
      v_entry_id, v_candidate_id, 'PENDING', v_cccd_12
    )
    on conflict (entry_id) do update
      set entered_national_id = excluded.entered_national_id,
          updated_at = pg_catalog.clock_timestamp();

    perform public.worker_identity__internal_register_entry_alias(
      v_worker_id, v_entry_id, v_employee_code
    );

    v_revision_id := public.direct_entry_write_revision(
      v_entry_id, p_actor_app_user_id, null, null,
      public.direct_entry_entry_snapshot(v_entry_id), 1
    );

    v_written_items := v_written_items || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'row_index', v_row_index,
        'worker_id', v_worker_id,
        'worker_code', v_wp.worker_code,
        'entry_id', v_entry_id,
        'employee_code', v_employee_code,
        'created_profile', v_created_profile
      )
    );
  end loop;

  v_submission_revision_id := public.direct_entry_write_submission_revision(
    v_submission_id, p_actor_app_user_id, null, null,
    pg_catalog.jsonb_build_object(
      'state', v_submission_state,
      'version', 1,
      'entry_count', v_row_count,
      'submitted_at', case when v_submission_state = 'SUBMITTED' then now() else null end
    ),
    1
  );

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, submission_revision_id, changed_fields
  ) values (
    v_auth_subject,
    p_actor_app_user_id,
    'worker_identity_batch_commit',
    'entry_create',
    v_submission_id::text,
    'own',
    'APPLIED',
    null,
    v_submission_revision_id,
    array['batch_entries_created', 'worker_id_linked']
  );

  -- Read final post-trigger transfer & hold state for every created item
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'row_index', (w.item->>'row_index')::integer,
               'worker_id', (w.item->>'worker_id')::uuid,
               'worker_code', w.item->>'worker_code',
               'entry_id', e.entry_id,
               'employee_code', w.item->>'employee_code',
               'created_profile', (w.item->>'created_profile')::boolean,
               'intake_confirmation_status', e.intake_confirmation_status,
               'transfer_source_entry_id', e.transfer_source_entry_id,
               'reconciliation_hold_id', h.hold_id
             )
             order by w.ord asc
           ),
           '[]'::jsonb
         )
    into v_final_items
    from pg_catalog.jsonb_array_elements(v_written_items) with ordinality as w(item, ord)
    join public.direct_entries e
      on e.entry_id = (w.item->>'entry_id')::uuid
    left join lateral (
      select rh.hold_id
        from public.worker_identity_review_holds rh
       where rh.target_entry_id = e.entry_id
         and rh.hold_status = 'OPEN'
         and rh.hold_reason = 'AMBIGUOUS_MULTI_SOURCE_TRANSFER'
       limit 1
    ) h on true;

  v_result := pg_catalog.jsonb_build_object(
    'ok', true,
    'replayed', false,
    'submission_id', v_submission_id,
    'state', v_submission_state,
    'version', 1,
    'items', v_final_items
  );

  perform public.direct_entry_idempotency_finish(
    p_actor_app_user_id, 'worker_identity_batch_commit', v_key, v_result
  );

  return v_result;
end;
$function$;

revoke all on function public.worker_identity_batch_commit(uuid, text, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_batch_commit(uuid, text, text, jsonb)
  to service_role;

-- ---------------------------------------------------------------------------
-- 3. Identity Document Continuity Across Project Change (exact signatures)
-- ---------------------------------------------------------------------------

-- 3a. direct_entry_read_projection (exact 3-arg signature preserved)
create or replace function public.direct_entry_read_projection(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authz_managed boolean := false;
  v_entry public.direct_entries%rowtype;
  v_sub_state text;
  v_worker_code text := null;
  v_latest_status text := null;
  v_cccd_canonical text := null;
  v_can_withdraw_all boolean := false;
  v_can_self_withdraw boolean := false;
  v_scope text;
  v_result jsonb;
  v_pii boolean;
  v_payment boolean;
  v_documents boolean;
begin
  select * into v_entry from public.direct_entries
   where entry_id = p_entry_id and deleted_at is null;
  if not found then
    raise exception 'entry not found' using errcode = 'P0002';
  end if;
  v_scope := public.direct_entry_resolve_submission_read_scope(
    p_auth_subject, p_app_user_id, v_entry.entry_id
  );
  if v_scope is null then
    v_scope := public.direct_entry_assert_entry_access(
      p_auth_subject, p_app_user_id, 'entry_privileged_edit',
      v_entry.created_by_user_id, v_entry.team_id, v_entry.first_work_date
    );
  end if;
  if v_scope is null then
    raise exception 'entry scope/capability denied' using errcode = '42501';
  end if;

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  select s.state
    into v_sub_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;

  if v_entry.worker_id is not null then
    select wp.worker_code
      into v_worker_code
      from public.worker_profiles wp
     where wp.worker_id = v_entry.worker_id;
  end if;

  select st.status
    into v_latest_status
    from public.direct_entry_employment_status_events st
   where st.entry_id = p_entry_id
   order by st.version desc
   limit 1;

  if v_entry.voided_at is null
     and v_sub_state = 'SUBMITTED'
     and v_latest_status in ('ON', 'OFF')
     and v_entry.worker_details->'national_id'->>'state' = 'provided' then
    v_cccd_canonical := public.direct_entry_canonical_national_id(
      v_entry.worker_details->'national_id'->>'value'
    );
    if v_cccd_canonical is not null then
      v_can_withdraw_all :=
        coalesce(v_authz_managed, false)
        and public.direct_entry_authz__internal_has_paired_capability(
          p_app_user_id, 'duplicate_cccd_withdraw', 'ALL', null
        );
      if (
        v_entry.created_by_user_id = p_app_user_id
        or v_can_withdraw_all
        or public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, v_entry.project_id)
      ) and exists (
        select 1
          from public.direct_entries dup
          join public.direct_entry_submissions ds
            on ds.submission_id = dup.submission_id
          join lateral (
            select ev.status
              from public.direct_entry_employment_status_events ev
             where ev.entry_id = dup.entry_id
             order by ev.version desc
             limit 1
          ) dst on true
         where dup.entry_id <> v_entry.entry_id
           and dup.deleted_at is null
           and dup.voided_at is null
           and ds.state = 'SUBMITTED'
           and dup.project_id = v_entry.project_id
           and dup.first_work_date = v_entry.first_work_date
           and dst.status in ('ON', 'OFF')
           and dup.worker_details->'national_id'->>'state' = 'provided'
           and public.direct_entry_canonical_national_id(dup.worker_details->'national_id'->>'value') = v_cccd_canonical
      ) then
        v_can_self_withdraw := true;
      end if;
    end if;
  end if;

  v_pii := true;
  v_payment := true;
  if coalesce(v_authz_managed, false) then
    v_documents :=
      public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'ALL', null)
      or (
        public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'OWN', null)
        and (
          v_entry.created_by_user_id = p_app_user_id
          or v_scope in ('project', 'team', 'team_review', 'recruited')
        )
      )
      or (
        v_entry.team_id is not null
        and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'CONTEXT_TEAM', v_entry.team_id::text)
      )
      or (
        v_scope = 'project'
        and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'CONTEXT_PROJECT', v_entry.project_id)
      )
      or (
        v_entry.created_by_user_id = p_app_user_id
        and v_scope = 'project'
        and v_sub_state = 'DRAFT'
      );
  else
    v_documents := false;
  end if;

  if v_scope = 'project' and v_sub_state = 'SUBMITTED' then
    v_pii := true;
    v_payment := true;
  end if;

  v_result := jsonb_build_object(
    'created_at', pg_catalog.to_char(v_entry.created_at at time zone 'UTC', 'YYYY-MM-DD')
      || 'T' || pg_catalog.to_char(v_entry.created_at at time zone 'UTC', 'HH24:MI:SS.US') || 'Z',
    'created_by', (
      select jsonb_build_object(
        'display_name', coalesce(
          recruiter.display_name,
          nullif(creator.display_name, login.login_id)
        ),
        'login_id', login.login_id
      )
        from public.direct_entry_app_users creator
        left join auth.users auth_user on auth_user.id = creator.auth_subject
        cross join lateral (
          select lower(nullif(split_part(to_jsonb(auth_user)->>'email', pg_catalog.chr(64), 1), '')) as login_id
        ) login
        left join lateral (
          select r.display_name
            from public.direct_entry_app_user_recruiter_links l
            join public.recruiters r on r.recruiter_id = l.recruiter_id
           where l.app_user_id = creator.app_user_id
             and l.verified
             and l.is_current
           order by l.valid_from desc, l.link_id desc
           limit 1
        ) recruiter on true
       where creator.app_user_id = v_entry.created_by_user_id
    ),
    'entry_id', v_entry.entry_id, 'submission_id', v_entry.submission_id,
    'project_id', v_entry.project_id, 'first_work_date', v_entry.first_work_date,
    'employee_code', v_entry.employee_code,
    'worker_id', v_entry.worker_id,
    'worker_code', v_worker_code,
    'intake_confirmation_status', v_entry.intake_confirmation_status,
    'intake_confirmed_at', case
      when v_entry.intake_confirmed_at is not null
        then pg_catalog.to_char(v_entry.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'transfer_source_entry_id', v_entry.transfer_source_entry_id,
    'can_self_withdraw', v_can_self_withdraw,
    'worker_details', case when v_pii then v_entry.worker_details else jsonb_build_object(
      'display_name', jsonb_build_object('present', v_entry.worker_details ? 'display_name'),
      'gender', jsonb_build_object('state', v_entry.worker_details->'gender'->>'state'),
      'date_of_birth', jsonb_build_object('state', v_entry.worker_details->'date_of_birth'->>'state'),
      'national_id', jsonb_build_object('state', v_entry.worker_details->'national_id'->>'state'),
      'national_id_issued_at', jsonb_build_object(
        'state', v_entry.worker_details->'national_id_issued_at'->>'state'
      ),
      'national_id_issued_place', jsonb_build_object(
        'state', v_entry.worker_details->'national_id_issued_place'->>'state'
      ),
      'address', jsonb_build_object('state', v_entry.worker_details->'address'->>'state'),
      'phone', jsonb_build_object('state', v_entry.worker_details->'phone'->>'state')
    ) end,
    'general_note', case when v_entry.general_note is null then null
      when v_pii then to_jsonb(v_entry.general_note)
      else jsonb_build_object('present', true) end,
    'recruiter_id', v_entry.recruiter_id, 'team_id', v_entry.team_id,
    'provider_type', v_entry.provider_type,
    'collaborator_id', v_entry.collaborator_id,
    'collaborator_display_name', (select c.display_name from public.collaborators c where c.collaborator_id = v_entry.collaborator_id),
    'labor_type', v_entry.labor_type,
    'labor_type_display', (select lt.display_name from public.direct_entry_labor_types lt
      where lt.labor_type_key = v_entry.labor_type),
    'cccd_locked', public.worker_account__internal_entry_cccd_locked(p_entry_id),
    'version', v_entry.version, 'scope_kind', v_scope,
    'payment', (
      select case when v_payment then jsonb_build_object(
        'state', p.state, 'account_number', p.account_number, 'bank_id', p.bank_id,
        'bank_name', p.bank_name, 'account_holder_name', p.account_holder_name,
        'version', p.version
      ) else jsonb_build_object(
        'state', p.state,
        'account_number', case when p.account_number is null then null
          else repeat('•', greatest(length(p.account_number) - 4, 0)) ||
            right(p.account_number, 4) end,
        'version', p.version
      ) end
        from public.direct_entry_payments p
       where p.entry_id = p_entry_id
    ),
    'employment_status', (
      select jsonb_build_object(
        'status', st.status, 'effective_date', st.effective_date, 'version', st.version
      )
        from public.direct_entry_employment_status_events st
       where st.entry_id = p_entry_id
       order by st.version desc
       limit 1
    ),
    'worker_portrait', case when v_documents then (
      select jsonb_build_object(
        'origin', case
          when current_document.document_id is not null then c.worker_portrait_origin
          when inherited_portrait.document_id is not null then inherited_portrait.resolved_origin
          else c.worker_portrait_origin
        end,
        'added_at', case
          when current_document.document_id is not null then c.worker_portrait_added_at
          when inherited_portrait.document_id is not null then inherited_portrait.resolved_added_at
          else c.worker_portrait_added_at
        end,
        'status', case
          when current_document.document_id is not null then coalesce(latest.upload_status, 'READY')
          when inherited_portrait.document_id is not null then coalesce(latest.upload_status, 'READY')
          else coalesce(latest.upload_status, 'MISSING')
        end,
        'current', case
          when current_document.document_id is not null then jsonb_build_object(
            'document_id', current_document.document_id,
            'version', current_document.version,
            'checksum_sha256', current_document.checksum_sha256,
            'mime_type', current_document.mime_type,
            'size_bytes', current_document.size_bytes
          )
          when inherited_portrait.document_id is not null then jsonb_build_object(
            'document_id', inherited_portrait.document_id,
            'version', inherited_portrait.version,
            'checksum_sha256', inherited_portrait.checksum_sha256,
            'mime_type', inherited_portrait.mime_type,
            'size_bytes', inherited_portrait.size_bytes
          )
          else null
        end
      )
        from public.direct_entry_candidates c
        left join lateral (
          select e.upload_status
            from public.direct_entry_document_versions d
            join lateral (
              select ev.upload_status
                from public.direct_entry_document_events ev
               where ev.document_id = d.document_id
               order by ev.version desc
               limit 1
            ) e on true
           where d.candidate_id = c.candidate_id
             and d.document_type = 'WORKER_PORTRAIT'
           order by d.version desc
           limit 1
        ) latest on true
        left join lateral (
          select cd.document_id, cd.version, cd.checksum_sha256, cd.mime_type, cd.size_bytes
            from public.direct_entry_current_documents cd
           where cd.candidate_id = c.candidate_id
             and cd.document_type = 'WORKER_PORTRAIT'
        ) current_document on true
        left join lateral (
          select cd.document_id,
                 cd.version,
                 cd.checksum_sha256,
                 cd.mime_type,
                 cd.size_bytes,
                 coalesce(sc.worker_portrait_origin, 'ENROLLMENT') as resolved_origin,
                 case
                   when coalesce(sc.worker_portrait_origin, 'ENROLLMENT') = 'LEGACY_ADDED'
                     then coalesce(sc.worker_portrait_added_at, cd.updated_at)
                   else null
                 end as resolved_added_at
            from public.direct_entries se
            join public.direct_entry_candidates sc
              on sc.candidate_id = se.candidate_id
            join public.direct_entry_current_documents cd
              on cd.candidate_id = se.candidate_id
             and cd.document_type = 'WORKER_PORTRAIT'
           where v_entry.worker_id is not null
             and se.worker_id = v_entry.worker_id
             and se.entry_id <> v_entry.entry_id
             and se.deleted_at is null
             and se.voided_at is null
             and cd.checksum_sha256 is not null
           order by cd.updated_at desc, se.created_at desc, cd.document_id desc
           limit 1
        ) inherited_portrait on current_document.document_id is null
       where c.candidate_id = v_entry.candidate_id
    ) else null end,
    'documents', case when v_documents then (
      with own_docs as (
        select d.document_id,
               d.document_type,
               d.version,
               d.size_bytes,
               d.mime_type,
               d.upload_status,
               d.scan_status,
               d.validation_status,
               null::uuid as inherited_from_entry_id
          from public.direct_entry_current_documents d
         where d.candidate_id = v_entry.candidate_id
           and d.document_type <> 'WORKER_PORTRAIT'
      ),
      inherited_identity_docs as (
        select distinct on (cd.document_type)
               cd.document_id,
               cd.document_type,
               cd.version,
               cd.size_bytes,
               cd.mime_type,
               cd.upload_status,
               cd.scan_status,
               cd.validation_status,
               se.entry_id as inherited_from_entry_id
          from public.direct_entries se
          join public.direct_entry_current_documents cd
            on cd.candidate_id = se.candidate_id
         where v_entry.worker_id is not null
           and se.worker_id = v_entry.worker_id
           and se.entry_id <> v_entry.entry_id
           and se.deleted_at is null
           and se.voided_at is null
           and cd.document_type in ('CCCD_FRONT', 'CCCD_BACK')
           and not exists (
             select 1 from own_docs od where od.document_type = cd.document_type
           )
         order by cd.document_type, cd.updated_at desc, se.created_at desc, cd.document_id desc
      ),
      combined as (
        select * from own_docs
        union all
        select * from inherited_identity_docs
      )
      select coalesce(jsonb_agg(
        case
          when d.inherited_from_entry_id is null then jsonb_build_object(
            'document_id', d.document_id, 'document_type', d.document_type,
            'version', d.version, 'size_bytes', d.size_bytes, 'mime_type', d.mime_type,
            'upload_status', d.upload_status, 'scan_status', d.scan_status,
            'validation_status', d.validation_status
          )
          else jsonb_build_object(
            'document_id', d.document_id, 'document_type', d.document_type,
            'version', d.version, 'size_bytes', d.size_bytes, 'mime_type', d.mime_type,
            'upload_status', d.upload_status, 'scan_status', d.scan_status,
            'validation_status', d.validation_status,
            'inherited_from_entry_id', d.inherited_from_entry_id
          )
        end
        order by d.document_type, d.version
      ), '[]'::jsonb)
        from combined d
    ) else '[]'::jsonb end
  );
  return v_result;
end;
$function$;

revoke all on function public.direct_entry_read_projection(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_read_projection(uuid, uuid, uuid)
  to service_role;

-- 3b. direct_entry_document_direct_context (exact 5-arg signature & exact 11-key return preserved)
create or replace function public.direct_entry_document_direct_context(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid,
  p_document_id uuid,
  p_purpose text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authz_managed boolean := false;
  v_entry public.direct_entries%rowtype;
  v_document public.direct_entry_document_versions%rowtype;
  v_doc_is_inherited boolean := false;
  v_scope text;
  v_latest public.direct_entry_document_events%rowtype;
begin
  if p_purpose not in ('finalize', 'download', 'preview', 'cccd_preview') then
    raise exception 'invalid document context purpose' using errcode = '22023';
  end if;
  select * into v_entry from public.direct_entries
   where entry_id = p_entry_id and deleted_at is null;
  if not found then
    raise exception 'entry not found' using errcode = 'P0002';
  end if;

  if p_purpose = 'finalize' then
    perform public.direct_entry_assert_document_upload_access(
      p_auth_subject, p_app_user_id, p_entry_id
    );
  else
    -- Resolve document (own candidate first; identity-doc fallback across same worker_id non-voided non-deleted episodes)
    select * into v_document from public.direct_entry_document_versions d
     where d.document_id = p_document_id and d.candidate_id = v_entry.candidate_id;

    if not found and v_entry.worker_id is not null then
      select d.*
        into v_document
        from public.direct_entry_document_versions d
        join public.direct_entries src
          on src.candidate_id = d.candidate_id
       where d.document_id = p_document_id
         and d.document_type in ('CCCD_FRONT', 'CCCD_BACK', 'WORKER_PORTRAIT')
         and src.worker_id = v_entry.worker_id
         and src.entry_id <> v_entry.entry_id
         and src.deleted_at is null
         and src.voided_at is null
       limit 1;
      if found then
        v_doc_is_inherited := true;
      end if;
    end if;

    if p_purpose = 'download' then
      v_scope := public.direct_entry_assert_document_download_access(
        p_auth_subject, p_app_user_id, v_entry.entry_id, p_document_id, v_entry.created_by_user_id,
        v_entry.team_id, v_entry.first_work_date
      );
    elsif p_purpose = 'cccd_preview' then
      if v_document.document_id is null or v_document.document_type not in ('CCCD_FRONT', 'CCCD_BACK') then
        raise exception 'document is not a CCCD image' using errcode = 'P0002';
      end if;
      v_scope := public.direct_entry_resolve_submission_read_scope(
        p_auth_subject, p_app_user_id, v_entry.entry_id
      );
      if v_scope is null and v_entry.created_by_user_id = p_app_user_id
         and exists (
           select 1
             from public.direct_entry_cccd_reconciliations r
            where r.entry_id = v_entry.entry_id
         ) then
        v_scope := 'own';
      end if;
      if v_scope is null then
        v_scope := public.direct_entry_assert_entry_access(
          p_auth_subject, p_app_user_id, 'document_view',
          v_entry.created_by_user_id, v_entry.team_id, v_entry.first_work_date
        );
      end if;
    else
      if v_document.document_id is null then
        raise exception 'document not found' using errcode = 'P0002';
      end if;
      if v_document.document_type <> 'WORKER_PORTRAIT' then
        raise exception 'private preview is portrait-only' using errcode = 'P0002';
      end if;
      v_scope := public.direct_entry_resolve_submission_read_scope(
        p_auth_subject, p_app_user_id, v_entry.entry_id
      );
      if v_scope is null then
        v_scope := public.direct_entry_assert_entry_access(
          p_auth_subject, p_app_user_id, 'entry_privileged_edit',
          v_entry.created_by_user_id, v_entry.team_id, v_entry.first_work_date
        );
      end if;
    end if;

    select coalesce(u.authz_managed, false)
      into v_authz_managed
      from public.direct_entry_app_users u
     where u.app_user_id = p_app_user_id;

    if not coalesce(v_authz_managed, false) or not (
      public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'ALL', null)
      or (
        (v_scope = 'own' or v_entry.created_by_user_id = p_app_user_id)
        and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'OWN', null)
      )
      or (
        v_scope in ('team', 'team_review')
        and (
          (
            v_entry.team_id is not null
            and public.direct_entry_authz__internal_has_paired_capability(
              p_app_user_id, 'document_view', 'CONTEXT_TEAM', v_entry.team_id::text
            )
          )
          or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'OWN', null)
        )
      )
      or (
        v_scope = 'project'
        and (
          public.direct_entry_authz__internal_has_paired_capability(
            p_app_user_id, 'document_view', 'CONTEXT_PROJECT', v_entry.project_id
          )
          or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'OWN', null)
        )
      )
      or (
        v_scope = 'recruited'
        and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'OWN', null)
      )
    ) then
      raise exception 'document view denied' using errcode = '42501';
    end if;
  end if;

  if p_purpose = 'finalize' then
    select * into v_document from public.direct_entry_document_versions d
     where d.document_id = p_document_id and d.candidate_id = v_entry.candidate_id;
    if not found then
      raise exception 'document not found' using errcode = 'P0002';
    end if;
  elsif v_document.document_id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;

  select * into v_latest from public.direct_entry_document_events e
   where e.document_id = p_document_id order by e.version desc limit 1;
  if p_purpose = 'download' and v_document.document_type = 'WORKER_PORTRAIT' then
    raise exception 'portrait requires private preview' using errcode = 'P0002';
  end if;
  if p_purpose = 'preview' and (
    v_document.document_type <> 'WORKER_PORTRAIT'
    or (
      not v_doc_is_inherited
      and not exists (
        select 1 from public.direct_entry_current_documents cd
         where cd.document_id = p_document_id
           and cd.candidate_id = v_entry.candidate_id
           and cd.document_type = 'WORKER_PORTRAIT'
      )
    )
    or (
      v_doc_is_inherited
      and (
        exists (
          select 1 from public.direct_entry_current_documents own_cd
           where own_cd.candidate_id = v_entry.candidate_id
             and own_cd.document_type = 'WORKER_PORTRAIT'
        )
        or not exists (
          select 1 from public.direct_entry_current_documents cd
           where cd.document_id = p_document_id
             and cd.candidate_id = v_document.candidate_id
             and cd.document_type = 'WORKER_PORTRAIT'
        )
      )
    )
  ) then
    raise exception 'portrait is not current' using errcode = 'P0002';
  end if;
  if p_purpose in ('download', 'preview', 'cccd_preview') and not (
    v_latest.upload_status = 'READY' and v_latest.validation_status = 'VALIDATED'
    and v_latest.scan_status in ('CLEAN', 'NOT_REQUIRED')
  ) then
    raise exception 'document not eligible' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'document_id', v_document.document_id, 'document_type', v_document.document_type,
    'version', v_document.version, 'storage_key', v_document.storage_key,
    'size_bytes', coalesce((
      select o.size_bytes from public.direct_entry_document_objects o
       where o.document_id = v_document.document_id
    ), v_document.size_bytes),
    'mime_type', v_document.mime_type,
    'checksum_sha256', (
      select o.checksum_sha256 from public.direct_entry_document_objects o
       where o.document_id = v_document.document_id
    ),
    'upload_status', v_latest.upload_status, 'scan_status', v_latest.scan_status,
    'validation_status', v_latest.validation_status, 'entry_version', v_entry.version
  );
end;
$function$;

revoke all on function public.direct_entry_document_direct_context(uuid, uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_document_direct_context(uuid, uuid, uuid, uuid, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- 4. Directory Search (NLD- / hrp- / alias / CCCD) & Filtered Directory RPC
-- ---------------------------------------------------------------------------

-- 4a. direct_entry_list_workers_search (internal, revoked from ALL incl. service_role, exact 13-arg signature)
create or replace function public.direct_entry_list_workers_search(
  p_search text,
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_scope text,
  p_project_id text,
  p_recruiter_id uuid,
  p_employment_status text,
  p_cursor text,
  p_page_size integer,
  p_first_work_date_from date,
  p_first_work_date_to date,
  p_provider_type text,
  p_labor_type text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_audience jsonb;
  v_scope text;
  v_recruiter_ids uuid[];
  v_project_ids text[];
  v_view_pii boolean;
  v_view_payment boolean;
  v_is_full_admin boolean := false;
  v_team_leader_team_id uuid;
  v_page_size integer;
  v_cursor_stamp timestamptz;
  v_cursor_id uuid;
  v_scanned integer;
  v_items jsonb;
  v_next_cursor text;
  v_summary jsonb;
  v_team_id uuid;
  v_search_cccd text := null;
begin
  v_audience := public.direct_entry_worker_directory_audience(
    p_auth_subject, p_app_user_id, p_scope, p_project_id
  );
  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    null;
  end;
  begin
    v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_team_leader_team_id := null;
  end;
  v_scope := v_audience->>'scope';
  v_team_id := nullif(v_audience->>'team_id', '')::uuid;
  v_view_pii := true;
  v_view_payment := true;
  v_recruiter_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'recruiter_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'recruiter_ids')::uuid)
  end;
  v_project_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'project_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'project_ids'))
  end;

  v_page_size := coalesce(p_page_size, 25);
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;
  if p_employment_status is not null
     and p_employment_status not in ('UNCONFIRMED', 'ON', 'OFF') then
    raise exception 'invalid employment status filter' using errcode = '22023';
  end if;
  p_provider_type := nullif(pg_catalog.btrim(p_provider_type), '');
  if p_provider_type is not null
     and p_provider_type not in ('hrp', 'hrp_direct', 'hrp_ctv', 'vendor') then
    raise exception 'invalid provider type filter' using errcode = '22023';
  end if;
  p_labor_type := nullif(pg_catalog.btrim(p_labor_type), '');
  if p_labor_type is not null
     and p_labor_type !~ '^[A-Z][A-Z0-9_]{0,63}$' then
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
    v_cursor_stamp := pg_catalog.split_part(p_cursor, '|', 1)::timestamptz;
    v_cursor_id := pg_catalog.split_part(p_cursor, '|', 2)::uuid;
  end if;

  p_search := nullif(pg_catalog.btrim(p_search), '');
  if p_search is not null and
     (pg_catalog.char_length(p_search) > 100 or p_search ~ '[[:cntrl:]]') then
    raise exception 'invalid worker search' using errcode = '22023';
  end if;
  if p_search is not null then
    v_search_cccd := public.worker_identity_normalize_cccd_12(p_search);
  end if;

  with candidates as (
    select e.entry_id,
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
           e.intake_confirmation_status,
           e.intake_confirmed_at,
           e.transfer_source_entry_id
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
       and (p_project_id is null or e.project_id = p_project_id)
       and (p_recruiter_id is null or e.recruiter_id = p_recruiter_id)
       and (p_employment_status is null or st.status = p_employment_status)
       and (p_first_work_date_from is null or e.first_work_date >= p_first_work_date_from)
       and (p_first_work_date_to is null or e.first_work_date <= p_first_work_date_to)
       and (
         p_provider_type is null
         or (p_provider_type = 'hrp' and e.provider_type = 'hrp')
         or (p_provider_type = 'hrp_direct' and e.provider_type = 'hrp' and e.collaborator_id is null)
         or (p_provider_type = 'hrp_ctv' and e.provider_type = 'hrp' and e.collaborator_id is not null)
         or (p_provider_type = 'vendor' and e.provider_type = 'vendor')
       )
       and (p_labor_type is null or e.labor_type = p_labor_type)
       and (
         p_search is null
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.worker_details->>'display_name', '')), pg_catalog.lower(p_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.employee_code, '')), pg_catalog.lower(p_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(wp.worker_code, '')), pg_catalog.lower(p_search)) > 0
         or (
           e.worker_id is not null
           and exists (
             select 1
               from public.worker_code_aliases wca
              where wca.worker_id = e.worker_id
                and wca.is_active
                and pg_catalog.strpos(pg_catalog.lower(wca.alias_code), pg_catalog.lower(p_search)) > 0
           )
         )
         or (
           v_search_cccd is not null
           and (
             (wp.national_id_kind = 'CCCD_12' and wp.national_id_normalized = v_search_cccd)
             or (
               e.worker_details->'national_id'->>'state' = 'provided'
               and public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') = v_search_cccd
             )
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
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'entry_id', t.entry_id,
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
               'payment', case
                 when v_view_payment and t.payment_state is not null then pg_catalog.jsonb_build_object(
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
               'is_project_manager',
                 public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, t.project_id),
               'allowed_actions', pg_catalog.jsonb_build_object(
                 'view', true,
                 'view_pii', v_view_pii,
                 'view_payment', v_view_payment,
                 'direct_edit', public.direct_entry_resolve_direct_edit_authority(
                   p_auth_subject, p_app_user_id, t.created_by_user_id, t.team_id,
                   t.project_id, v_is_full_admin, v_team_leader_team_id
                 ) is not null,
                 'propose_change',
                   public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, t.project_id),
                 'propose_change_code', case
                   when public.direct_entry_actor_is_assigned_project_manager(
                     p_app_user_id, t.project_id
                   ) then null
                   else 'NOT_PROJECT_MANAGER'
                 end
               )
             ) order by t.created_at desc, t.entry_id desc), '[]'::jsonb)
        from trimmed t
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
    'authorization_date', public.direct_entry_authorization_date()
  );
end;
$function$;

revoke all on function public.direct_entry_list_workers_search(
  text, uuid, uuid, text, text, uuid, text, text, integer, date, date, text, text
) from public, anon, authenticated, service_role;

-- 4b. SQL-level filtered directory RPC (eliminates Phase 3 JS post-filter shortcut)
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
  v_can_provision boolean := false;
  v_team_leader_team_id uuid := null;
  v_page_size integer := coalesce(p_page_size, 25);
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_intake_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_intake_confirmation_status, ''))), '');
  v_provider_type text := nullif(pg_catalog.btrim(coalesce(p_provider_type, '')), '');
  v_labor_type text := nullif(pg_catalog.btrim(coalesce(p_labor_type, '')), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_cccd text := null;
  v_target_worker_id uuid := null;
  v_cursor_stamp timestamptz := null;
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
    v_cursor_stamp := pg_catalog.split_part(p_cursor, '|', 1)::timestamptz;
    v_cursor_id := pg_catalog.split_part(p_cursor, '|', 2)::uuid;
  end if;
  if v_search is not null then
    if pg_catalog.char_length(v_search) > 100 or v_search ~ '[[:cntrl:]]' then
      raise exception 'invalid worker search' using errcode = '22023';
    end if;
    v_search_cccd := public.worker_identity_normalize_cccd_12(v_search);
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
           e.intake_confirmation_status,
           e.intake_confirmed_at,
           e.transfer_source_entry_id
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
         or (
           v_search_cccd is not null
           and (
             (wp.national_id_kind = 'CCCD_12' and wp.national_id_normalized = v_search_cccd)
             or (
               e.worker_details->'national_id'->>'state' = 'provided'
               and public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') = v_search_cccd
             )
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
                   'is_project_manager',
                     public.direct_entry_actor_is_assigned_project_manager(p_actor_app_user_id, t.project_id),
                   'allowed_actions', pg_catalog.jsonb_build_object(
                     'view', true,
                     'view_pii', true,
                     'view_payment', true,
                     'direct_edit', public.direct_entry_resolve_direct_edit_authority(
                       v_auth_subject, p_actor_app_user_id, t.created_by_user_id, t.team_id,
                       t.project_id, v_is_full_admin, v_team_leader_team_id
                     ) is not null,
                     'propose_change',
                       public.direct_entry_actor_is_assigned_project_manager(p_actor_app_user_id, t.project_id),
                     'propose_change_code', case
                       when public.direct_entry_actor_is_assigned_project_manager(
                         p_actor_app_user_id, t.project_id
                       ) then null
                       else 'NOT_PROJECT_MANAGER'
                     end
                   )
                 ) || case
                   when coalesce(p_include_worker_account_state, false) then pg_catalog.jsonb_build_object(
                     'worker_account_linked', l.is_linked,
                     'can_reset_worker_password', (v_is_full_admin and l.is_linked),
                     'cccd_locked', l.is_linked
                   ) || case
                     when v_can_provision then pg_catalog.jsonb_build_object(
                       'worker_account_state', case
                         when c.cccd is null then 'MISSING_CCCD'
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
          select public.worker_account__internal_entry_cccd_locked(t.entry_id) as is_linked
        ) l
        cross join lateral (
          select case when t.worker_details->'national_id'->>'state' = 'provided'
            then public.worker_account__internal_normalize_cccd(t.worker_details->'national_id'->>'value')
          end as cccd
        ) c
        left join public.worker_accounts wa
          on wa.cccd_normalized = c.cccd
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

-- ---------------------------------------------------------------------------
-- 5. Admin Edit History for Root Profiles (NLD- / worker_id)
-- ---------------------------------------------------------------------------
create or replace function public.worker_identity_list_profile_edit_history(
  p_actor_app_user_id uuid,
  p_worker_code text default null,
  p_worker_id uuid default null,
  p_limit integer default 50
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_worker_code text := nullif(pg_catalog.btrim(coalesce(p_worker_code, '')), '');
  v_limit integer := coalesce(p_limit, 50);
  v_canonical_worker_id uuid := null;
  v_items jsonb := '[]'::jsonb;
begin
  if p_actor_app_user_id is null then
    raise exception 'WORKER_EDIT_HISTORY_ACCESS_DENIED' using errcode = '42501';
  end if;

  select u.auth_subject
    into v_auth_subject
    from public.direct_entry_app_users u
   where u.app_user_id = p_actor_app_user_id
     and u.enabled;

  if not found or v_auth_subject is null then
    raise exception 'WORKER_EDIT_HISTORY_ACCESS_DENIED' using errcode = '42501';
  end if;

  perform public.worker_edit_history_assert_actor(v_auth_subject, p_actor_app_user_id);

  if v_limit < 1 or v_limit > 100 then
    raise exception 'WORKER_EDIT_HISTORY_QUERY_INVALID' using errcode = '22023';
  end if;

  if v_worker_code is not null and (
    pg_catalog.char_length(v_worker_code) > 64
    or v_worker_code ~ E'[\\x00-\\x1F\\x7F\\s]'
  ) then
    raise exception 'WORKER_EDIT_HISTORY_QUERY_INVALID' using errcode = '22023';
  end if;

  if p_worker_id is not null then
    v_canonical_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id),
      p_worker_id
    );
  end if;

  with matched as (
    select r.revision_id,
           r.worker_id,
           wp.worker_code,
           r.version as revision_no,
           r.source_flow as edit_channel,
           coalesce(rr.reason_text, r.reason_note) as reason,
           r.changed_fields,
           r.before_snapshot,
           r.after_snapshot,
           r.actor_user_id as actor_app_user_id,
           coalesce(au.display_name, r.actor_user_id::text, 'Hệ thống') as actor_display_name,
           r.created_at
      from public.worker_profile_revisions r
      join public.worker_profiles wp
        on wp.worker_id = r.worker_id
      left join public.direct_entry_app_users au
        on au.app_user_id = r.actor_user_id
      left join public.direct_entry_restricted_reasons rr
        on rr.reason_id = r.reason_id
     where (
       p_worker_id is null
       or r.worker_id in (p_worker_id, v_canonical_worker_id)
     )
       and (
         v_worker_code is null
         or pg_catalog.strpos(pg_catalog.lower(wp.worker_code), pg_catalog.lower(v_worker_code)) > 0
         or exists (
           select 1
             from public.worker_code_aliases wca
            where wca.worker_id = wp.worker_id
              and pg_catalog.lower(wca.alias_code) = pg_catalog.lower(v_worker_code)
         )
       )
     order by r.created_at desc, r.version desc, r.revision_id desc
     limit v_limit
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'revision_id', m.revision_id,
               'worker_id', m.worker_id,
               'worker_code', m.worker_code,
               'revision_no', m.revision_no,
               'edit_channel', m.edit_channel,
               'reason', m.reason,
               'changed_fields', pg_catalog.to_jsonb(m.changed_fields),
               'before_snapshot', m.before_snapshot,
               'after_snapshot', m.after_snapshot,
               'actor_app_user_id', m.actor_app_user_id,
               'actor_display_name', m.actor_display_name,
               'created_at', pg_catalog.to_char(m.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
             )
             order by m.created_at desc, m.revision_no desc, m.revision_id desc
           ),
           '[]'::jsonb
         )
    into v_items
    from matched m;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'items', v_items
  );
end;
$function$;

revoke all on function public.worker_identity_list_profile_edit_history(uuid, text, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_list_profile_edit_history(uuid, text, uuid, integer)
  to service_role;

-- ---------------------------------------------------------------------------
-- 6. Review Holds Inspection & Resolution (privileged ops/admin only)
-- ---------------------------------------------------------------------------

-- 6a. List review holds
create or replace function public.worker_identity_list_review_holds(
  p_actor_app_user_id uuid,
  p_status text default 'OPEN',
  p_limit integer default 50
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, 'OPEN')));
  v_limit integer := coalesce(p_limit, 50);
  v_items jsonb := '[]'::jsonb;
begin
  perform public.worker_identity__internal_assert_review_hold_ops(p_actor_app_user_id);

  if v_status not in ('OPEN', 'RESOLVED', 'ALL') then
    raise exception 'REVIEW_HOLD_QUERY_INVALID' using errcode = '22023';
  end if;
  if v_limit < 1 or v_limit > 100 then
    raise exception 'REVIEW_HOLD_QUERY_INVALID' using errcode = '22023';
  end if;

  with matched as (
    select h.hold_id,
           h.hold_status,
           h.hold_reason,
           h.national_id_normalized,
           h.worker_id,
           wp.worker_code,
           wp.display_name as worker_display_name,
           h.target_entry_id,
           te.employee_code as target_employee_code,
           te.project_id as target_project_id,
           tp.display_name as target_project_name,
           te.intake_confirmation_status as target_intake_confirmation_status,
           h.source_entry_ids,
           h.source_reconciliation_ids,
           h.resolved_worker_id,
           h.resolved_by_user_id,
           ru.display_name as resolved_by_display_name,
           h.resolved_at,
           h.resolution_note,
           h.created_at,
           h.updated_at
      from public.worker_identity_review_holds h
      left join public.worker_profiles wp
        on wp.worker_id = coalesce(h.worker_id, h.resolved_worker_id)
      left join public.direct_entries te
        on te.entry_id = h.target_entry_id
      left join public.direct_entry_projects tp
        on tp.project_id = te.project_id
      left join public.direct_entry_app_users ru
        on ru.app_user_id = h.resolved_by_user_id
     where v_status = 'ALL' or h.hold_status = v_status
     order by
       case when h.hold_status = 'OPEN' then 0 else 1 end asc,
       h.created_at desc,
       h.hold_id desc
     limit v_limit
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'hold_id', m.hold_id,
               'hold_status', m.hold_status,
               'hold_reason', m.hold_reason,
               'national_id', m.national_id_normalized,
               'national_id_masked', public.worker_identity__internal_mask_cccd(m.national_id_normalized),
               'cccd_ref', public.worker_identity__internal_cccd_ref(m.national_id_normalized),
               'worker_id', m.worker_id,
               'worker_code', m.worker_code,
               'worker_display_name', m.worker_display_name,
               'target_entry_id', m.target_entry_id,
               'target_employee_code', m.target_employee_code,
               'target_project_id', m.target_project_id,
               'target_project_name', m.target_project_name,
               'target_intake_confirmation_status', m.target_intake_confirmation_status,
               'source_entry_ids', pg_catalog.to_jsonb(m.source_entry_ids),
               'source_reconciliation_ids', pg_catalog.to_jsonb(m.source_reconciliation_ids),
               'resolved_worker_id', m.resolved_worker_id,
               'resolved_by_user_id', m.resolved_by_user_id,
               'resolved_by_display_name', m.resolved_by_display_name,
               'resolved_at', case
                 when m.resolved_at is not null
                   then pg_catalog.to_char(m.resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                 else null
               end,
               'resolution_note', m.resolution_note,
               'created_at', pg_catalog.to_char(m.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
               'updated_at', pg_catalog.to_char(m.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
             )
             order by
               case when m.hold_status = 'OPEN' then 0 else 1 end asc,
               m.created_at desc,
               m.hold_id desc
           ),
           '[]'::jsonb
         )
    into v_items
    from matched m;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'items', v_items
  );
end;
$function$;

revoke all on function public.worker_identity_list_review_holds(uuid, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_list_review_holds(uuid, text, integer)
  to service_role;

-- 6b. Resolve review hold (optional target entry confirmation on AMBIGUOUS_MULTI_SOURCE_TRANSFER)
create or replace function public.worker_identity_resolve_review_hold(
  p_actor_app_user_id uuid,
  p_hold_id uuid,
  p_resolution text,
  p_note text default null,
  p_confirm_target_entry boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_resolution text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_resolution, '')));
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_stored_note text;
  v_today_vn date := public.direct_entry_authorization_date();
  v_peek record;
  v_canonical_worker_id uuid := null;
  v_hold public.worker_identity_review_holds%rowtype;
  v_target public.direct_entries%rowtype;
  v_target_sub_state text := null;
  v_target_had_on boolean := false;
  v_target_confirmed boolean := false;
  v_before_guc_key text;
  v_had_before_guc boolean;
begin
  v_auth_subject := public.worker_identity__internal_assert_review_hold_ops(p_actor_app_user_id);

  if p_hold_id is null then
    raise exception 'REVIEW_HOLD_ID_REQUIRED' using errcode = '22023';
  end if;

  if v_resolution not in ('RESOLVED', 'CONFIRMED_TARGET', 'KEPT_PENDING', 'MERGED', 'DISMISSED') then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if (v_resolution in ('KEPT_PENDING', 'DISMISSED') and coalesce(p_confirm_target_entry, false))
     or (v_resolution = 'CONFIRMED_TARGET' and not coalesce(p_confirm_target_entry, false)) then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if v_note is not null and (pg_catalog.length(v_note) > 1000 or v_note ~ '[[:cntrl:]]') then
    raise exception 'REVIEW_HOLD_NOTE_INVALID' using errcode = '22023';
  end if;

  select h.national_id_normalized, h.worker_id
    into v_peek
    from public.worker_identity_review_holds h
   where h.hold_id = p_hold_id;

  if not found then
    raise exception 'REVIEW_HOLD_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_peek.worker_id is not null then
    v_canonical_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(v_peek.worker_id),
      v_peek.worker_id
    );
  end if;

  -- Strict global lock order (#629) before locking hold & direct_entries
  if v_peek.national_id_normalized is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_peek.national_id_normalized, 0)
    );
    perform public.worker_identity__internal_lock_cccds(array[v_peek.national_id_normalized]);
  elsif v_canonical_worker_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_canonical_worker_id::text, 0)
    );
  end if;

  if v_canonical_worker_id is not null then
    perform 1
      from public.worker_profiles wp
     where wp.worker_id = v_canonical_worker_id
     for update;

    perform 1
      from public.direct_entries e
     where e.worker_id = v_canonical_worker_id
     order by e.entry_id asc
     for update;
  end if;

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

  v_stored_note := case
    when v_note is not null then '[' || v_resolution || '] ' || v_note
    else '[' || v_resolution || ']'
  end;

  update public.worker_identity_review_holds
     set hold_status = 'RESOLVED',
         resolved_by_user_id = p_actor_app_user_id,
         resolved_at = now(),
         resolution_note = v_stored_note,
         resolved_worker_id = coalesce(resolved_worker_id, v_canonical_worker_id)
   where hold_id = v_hold.hold_id
   returning * into v_hold;

  if v_hold.target_entry_id is not null then
    select e.*
      into v_target
      from public.direct_entries e
     where e.entry_id = v_hold.target_entry_id;

    if found and coalesce(p_confirm_target_entry, false)
       and v_hold.hold_reason = 'AMBIGUOUS_MULTI_SOURCE_TRANSFER'
       and v_target.deleted_at is null
       and v_target.voided_at is null
       and v_target.intake_confirmation_status = 'PENDING'
       and v_target.first_work_date <= v_today_vn then
      select s.state
        into v_target_sub_state
        from public.direct_entry_submissions s
       where s.submission_id = v_target.submission_id;

      select exists (
               select 1
                 from public.direct_entry_employment_status_events ev
                where ev.entry_id = v_target.entry_id
                  and ev.status = 'ON'
                  and ev.effective_date <= v_today_vn
                  and not exists (
                    select 1
                      from public.direct_entry_employment_status_events sup
                     where sup.supersedes_event_id = ev.event_id
                  )
             )
        into v_target_had_on;

      if v_target_sub_state = 'SUBMITTED' and v_target_had_on then
        v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_target.entry_id::text, '-', '');
        v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

        perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
        update public.direct_entries
           set intake_confirmation_status = 'CONFIRMED',
               intake_confirmed_at = now(),
               transfer_activation_pending = false
         where entry_id = v_target.entry_id
         returning * into v_target;
        perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
        if not v_had_before_guc then
          perform pg_catalog.set_config(v_before_guc_key, '', true);
        end if;

        update public.worker_identity_transfer_notifications n
           set channel_state = 'RESOLVED',
               resolved_at = now(),
               resolution_reason = 'HOLD_RESOLVED_CONFIRMED'
         where n.target_entry_id = v_target.entry_id
           and n.resolved_at is null;

        v_target_confirmed := true;
      end if;
    end if;
  end if;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, changed_fields
  ) values (
    v_auth_subject,
    p_actor_app_user_id,
    'worker_identity_resolve_review_hold',
    'entry_admin',
    v_hold.hold_id::text,
    'all',
    'APPLIED',
    null,
    case when v_target_confirmed
      then array['review_hold_resolved', 'intake_confirmation_confirmed']
      else array['review_hold_resolved']
    end
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'hold_id', v_hold.hold_id,
    'hold_status', v_hold.hold_status,
    'hold_reason', v_hold.hold_reason,
    'resolution', v_resolution,
    'resolution_note', v_hold.resolution_note,
    'resolved_by_user_id', v_hold.resolved_by_user_id,
    'resolved_at', pg_catalog.to_char(v_hold.resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'target_entry_id', v_hold.target_entry_id,
    'target_entry_confirmed', v_target_confirmed,
    'target_intake_confirmation_status', case when v_target.entry_id is not null then v_target.intake_confirmation_status else null end,
    'target_intake_confirmed_at', case
      when v_target.entry_id is not null and v_target.intake_confirmed_at is not null
        then pg_catalog.to_char(v_target.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end
  );
end;
$function$;

revoke all on function public.worker_identity_resolve_review_hold(uuid, uuid, text, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_resolve_review_hold(uuid, uuid, text, text, boolean)
  to service_role;

-- ---------------------------------------------------------------------------
-- 7. Part D: Owner Alignment & Fail-Closed SECURITY DEFINER / ACL Postcheck
-- ---------------------------------------------------------------------------
do $align_and_verify_worker_identity_phase4$
declare
  v_service_rpcs text[] := array[
    'public.worker_identity_batch_preview(uuid, jsonb)',
    'public.worker_identity_batch_commit(uuid, text, text, jsonb)',
    'public.worker_identity_list_workers_filtered(uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean)',
    'public.worker_identity_list_profile_edit_history(uuid, text, uuid, integer)',
    'public.worker_identity_list_review_holds(uuid, text, integer)',
    'public.worker_identity_resolve_review_hold(uuid, uuid, text, text, boolean)',
    'public.direct_entry_read_projection(uuid, uuid, uuid)',
    'public.direct_entry_document_direct_context(uuid, uuid, uuid, uuid, text)'
  ];
  v_internal_secdef_fns text[] := array[
    'public.worker_identity__internal_assert_review_hold_ops(uuid)',
    'public.worker_identity__internal_can_view_episode(uuid, uuid, uuid, text, uuid, uuid, text, boolean, boolean, uuid)',
    'public.direct_entry_list_workers_search(text, uuid, uuid, text, text, uuid, text, text, integer, date, date, text, text)'
  ];
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_base_owner_oid oid;
  v_base_owner name;
  v_base_owner_bypassrls boolean := false;
  v_can_set_owner boolean := false;
  v_rec record;
  v_tbl text;
  v_rls_forced boolean;
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Worker Identity Phase 4 postcheck failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  -- Verify existing worker_identity tables still enforce FORCE RLS and zero client grants
  foreach v_tbl in array array[
    'public.worker_profiles',
    'public.worker_identity_review_holds',
    'public.worker_code_aliases',
    'public.worker_profile_revisions',
    'public.worker_identity_transfer_notifications'
  ] loop
    select (c.relrowsecurity and c.relforcerowsecurity)
      into v_rls_forced
      from pg_catalog.pg_class c
     where c.oid = v_tbl::pg_catalog.regclass;

    if not coalesce(v_rls_forced, false)
       or pg_catalog.has_table_privilege('public', v_tbl, 'SELECT,INSERT,UPDATE,DELETE')
       or pg_catalog.has_table_privilege('anon', v_tbl, 'SELECT,INSERT,UPDATE,DELETE')
       or pg_catalog.has_table_privilege('authenticated', v_tbl, 'SELECT,INSERT,UPDATE,DELETE') then
      raise exception 'Worker Identity Phase 4 postcheck failed: table RLS/ACL drift on %', v_tbl
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity Phase 4 postcheck failed: missing service RPC %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);
    execute pg_catalog.format('grant execute on function %s to service_role', v_sig);

    select p.prosecdef, p.proconfig
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'Worker Identity Phase 4 postcheck failed: definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity Phase 4 postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_secdef_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker Identity Phase 4 postcheck failed: missing internal fn %', v_sig using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);

    select p.prosecdef, p.proconfig
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'Worker Identity Phase 4 postcheck failed: internal definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Worker Identity Phase 4 postcheck failed: internal ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;
end
$align_and_verify_worker_identity_phase4$;

commit;
