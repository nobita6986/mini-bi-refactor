-- Migration #342: Change closed-episode overlap guard from [x, y] to half-open [x, y)
-- Allows a worker leaving a project on date y (OFF) to start a new episode on date y.
begin;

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
     and p_candidate_start < st.closed_end_date
     and (p_candidate_end is null or e.first_work_date < p_candidate_end)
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
  v_in_batch_conflict record;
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

  -- In-batch closed-episode overlap guard
  select (r2.elem->>'row_index')::integer as row_index,
         (r1.elem->>'project_id') as conflicting_project_id,
         (r1.elem->>'first_work_date') as closed_start_date,
         (r1.elem->>'leave_date') as closed_end_date
    into v_in_batch_conflict
    from pg_catalog.jsonb_array_elements(v_norm_rows) with ordinality as r1(elem, ord1)
    join pg_catalog.jsonb_array_elements(v_norm_rows) with ordinality as r2(elem, ord2)
      on r1.ord1 <> r2.ord2
     and r1.elem->>'national_id' = r2.elem->>'national_id'
   where r1.elem->>'employment_status' = 'OFF'
     and (r2.elem->>'first_work_date')::date < (r1.elem->>'leave_date')::date
     and (
       (r2.elem->>'employment_status') <> 'OFF'
       or (r1.elem->>'first_work_date')::date < (r2.elem->>'leave_date')::date
     )
   order by r2.ord2 asc, r1.ord1 asc
   limit 1;

  if found then
    raise exception 'worker_closed_episode_overlap'
      using errcode = '23P01',
            detail = pg_catalog.jsonb_build_object(
              'row_index', v_in_batch_conflict.row_index,
              'code', 'WORKER_CLOSED_EPISODE_OVERLAP',
              'conflicting_project_id', v_in_batch_conflict.conflicting_project_id,
              'closed_start_date', v_in_batch_conflict.closed_start_date,
              'closed_end_date', v_in_batch_conflict.closed_end_date
            )::text;
  end if;

  -- Phase B: Idempotency check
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

  -- Phase C: Global lock hierarchy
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
    v_row_index := (v_item.elem->>'row_index')::integer;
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
                  'row_index', v_row_index,
                  'code', 'WORKER_DUPLICATE_EPISODE'
                )::text;
      end if;
    else
      v_existing_worker_id := null;
    end if;

    begin
      perform public.worker_identity__internal_assert_no_closed_episode_overlap(
        v_existing_worker_id,
        v_cccd_12,
        (v_item.elem->>'first_work_date')::date,
        case when v_item.elem->>'employment_status' = 'OFF' then (v_item.elem->>'leave_date')::date else null end,
        null,
        null,
        null
      );
    exception when sqlstate '23P01' then
      raise exception 'worker_closed_episode_overlap'
        using errcode = '23P01',
              detail = pg_catalog.jsonb_build_object(
                'row_index', v_row_index,
                'code', 'WORKER_CLOSED_EPISODE_OVERLAP'
              )::text;
    end;
  end loop;

  -- Pre-lock distinct employee_year counters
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

do $postcheck$
declare
  v_service_rpcs text[] := array[
    'public.worker_identity_batch_commit(uuid, text, text, jsonb)'
  ];
  v_internal_fns text[] := array[
    'public.worker_identity__internal_assert_no_closed_episode_overlap(uuid, text, date, date, uuid, uuid, uuid[], text)'
  ];
  v_unique_fn_names text[] := array[
    'worker_identity__internal_assert_no_closed_episode_overlap',
    'worker_identity_batch_commit'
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
  v_def text;
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Migration 20261213104000 postcheck failed: base owner missing or lacks BYPASSRLS'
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
      raise exception 'Migration 20261213104000 postcheck failed: expected exactly 1 overload for %, got %', v_fn_name, v_overload_count
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261213104000 postcheck failed: missing service RPC %', v_sig
        using errcode = '55000';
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
      raise exception 'Migration 20261213104000 postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Migration 20261213104000 postcheck failed: RPC ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261213104000 postcheck failed: missing internal fn %', v_sig
        using errcode = '55000';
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
      raise exception 'Migration 20261213104000 postcheck failed: internal definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Migration 20261213104000 postcheck failed: internal ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  v_def := pg_catalog.pg_get_functiondef(
    'public.worker_identity__internal_assert_no_closed_episode_overlap(uuid, text, date, date, uuid, uuid, uuid[], text)'::pg_catalog.regprocedure
  );
  if pg_catalog.strpos(v_def, 'p_candidate_start < st.closed_end_date') = 0
     or pg_catalog.strpos(v_def, 'e.first_work_date < p_candidate_end') = 0
     or pg_catalog.strpos(v_def, 'wp.voided_at is null') = 0
     or pg_catalog.strpos(v_def, 'p_candidate_start <= st.closed_end_date') > 0
     or pg_catalog.strpos(v_def, 'e.first_work_date <= p_candidate_end') > 0 then
    raise exception 'Migration 20261213104000 postcheck failed: closed-episode overlap helper half-open check invalid'
      using errcode = '55000';
  end if;

  v_def := pg_catalog.pg_get_functiondef(
    'public.worker_identity_batch_commit(uuid, text, text, jsonb)'::pg_catalog.regprocedure
  );
  if pg_catalog.strpos(v_def, '(r2.elem->>''first_work_date'')::date < (r1.elem->>''leave_date'')::date') = 0
     or pg_catalog.strpos(v_def, '(r1.elem->>''first_work_date'')::date < (r2.elem->>''leave_date'')::date') = 0
     or pg_catalog.strpos(v_def, '(r2.elem->>''first_work_date'')::date <= (r1.elem->>''leave_date'')::date') > 0
     or pg_catalog.strpos(v_def, '(r1.elem->>''first_work_date'')::date <= (r2.elem->>''leave_date'')::date') > 0 then
    raise exception 'Migration 20261213104000 postcheck failed: worker_identity_batch_commit half-open check invalid'
      using errcode = '55000';
  end if;
end
$postcheck$;

commit;
