-- =============================================================================
-- HRP Staff Profile — Unify `organization_persons.joined_on` and
-- `leave_employee_profiles.work_start_date` (Hạng mục 2.1)
--
-- Scope (100% forward migration, single transaction):
--   1. Update all 4 Write RPCs with ONE canonical deadlock-safe lock order
--      (`Tier 0: leave_management_emp_v1(U)` -> `Tier 1: P -> D -> M` ->
--       `Tier 2: U` -> `Tier 3: R_full` -> `Tier 4: leave_employee_profiles +
--       accrual sync`) and automatic 2-way date sync:
--        - `public.leave_management_upsert_employee_profile_admin` (13-arg)
--        - `public.org_department_create_person_admin` (12-arg)
--        - `public.org_department_update_person_admin` (11-arg)
--        - `public.org_department_link_account_person_admin` (10-arg)
--   2. Update `public.hrp_profile__internal_build_unified` (7-arg, STABLE) to
--      expose unified `joined_on` and stop emitting `leave_work_start_date`
--      inside `person.missing_fields` while preserving backward-compatible keys
--      in `employment_dates`.
--   3. Idempotent 1-transaction backfill sync across all open internal linked
--      `(organization_persons, leave_employee_profiles)` pairs prioritizing
--      `leave_employee_profiles.work_start_date` when both exist.
--   4. Owner alignment & fail-closed `$postcheck$` (BYPASSRLS, SECURITY
--      DEFINER, search_path, STABLE/VOLATILE, ACL, and zero remaining drift).
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Update leave_management_upsert_employee_profile_admin (13-arg)
-- =============================================================================

create or replace function public.leave_management_upsert_employee_profile_admin(
  p_actor_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_target_app_user_id uuid,
  p_employment_status text,
  p_unit_kind text,
  p_work_start_date date,
  p_official_effective_date date,
  p_next_seniority_effective_date date,
  p_next_seniority_units integer,
  p_expected_row_version integer,
  p_reason text,
  p_idempotency_key text,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz;
  v_today date := public.leave_management__internal_business_date();
  v_year integer := pg_catalog.date_part('year', v_today)::integer;
  v_auth jsonb;
  v_reason text;
  v_idem_key text := pg_catalog.btrim(coalesce(p_idempotency_key, ''));
  v_fingerprint text := pg_catalog.btrim(coalesce(p_request_fingerprint, ''));
  v_existing_idem public.leave_idempotency_records%rowtype;
  v_target_user public.direct_entry_app_users%rowtype;
  v_linked_person_id uuid := null;
  v_rechecked_person_id uuid := null;
  v_linked_person public.organization_persons%rowtype;
  v_has_linked_person boolean := false;
  v_existing_profile public.leave_employee_profiles%rowtype;
  v_has_existing boolean := false;
  v_emp_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_employment_status, 'UNCONFIGURED')));
  v_requested_unit_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_unit_kind, ''))), '');
  v_org_dept_id uuid := null;
  v_unit_kind text := 'UNCLASSIFIED';
  v_official_date date := p_official_effective_date;
  v_sen_units integer := coalesce(p_next_seniority_units, 0);
  v_seniority_changed boolean := false;
  v_profile public.leave_employee_profiles%rowtype;
  v_response jsonb;
begin
  v_auth := public.leave_management__internal_resolve_authority(p_actor_auth_subject, p_actor_app_user_id);
  if not coalesce((v_auth->>'can_manage_config')::boolean, false) then
    raise exception 'LEAVE_ADMIN_FORBIDDEN'
      using errcode = '42501';
  end if;

  if v_idem_key = '' or pg_catalog.length(v_idem_key) > 200 or v_fingerprint = '' then
    raise exception 'LEAVE_IDEMPOTENCY_KEY_INVALID'
      using errcode = '22023';
  end if;

  v_reason := case
    when nullif(pg_catalog.btrim(coalesce(p_reason, '')), '') is null then null
    else public.leave_management__internal_validate_reason(p_reason, 'LEAVE_REASON_INVALID')
  end;

  if p_target_app_user_id is null then
    raise exception 'LEAVE_TARGET_USER_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  select u.*
    into v_target_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_target_app_user_id;

  if not found then
    raise exception 'LEAVE_TARGET_USER_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  -- Tier 0 (Leave employee advisory lock): acquired BEFORE Tier 1 (P) and Tier 2 (U)
  -- to match leave_management_create_request and all Org <-> Leave sync RPCs.
  perform public.leave_management__internal_lock_employee(p_target_app_user_id);

  select ir.*
    into v_existing_idem
    from public.leave_idempotency_records ir
   where ir.operation_code = 'UPSERT_EMPLOYEE_PROFILE_ADMIN'
     and ir.actor_app_user_id = p_actor_app_user_id
     and ir.idempotency_key = v_idem_key;

  if found then
    if v_existing_idem.request_fingerprint <> v_fingerprint then
      raise exception 'LEAVE_IDEMPOTENCY_FINGERPRINT_MISMATCH'
        using errcode = '22023';
    end if;
    return v_existing_idem.response_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if v_emp_status not in ('UNCONFIGURED', 'PROBATION', 'OFFICIAL')
     or (
       v_requested_unit_kind is not null
       and v_requested_unit_kind not in ('UNCLASSIFIED', 'RECRUITMENT', 'MARKETING', 'IT', 'ACCOUNTING', 'MANAGEMENT_BOD')
     )
     or v_sen_units < 0
     or v_sen_units > 60 then
    raise exception 'LEAVE_PROFILE_INVALID'
      using errcode = '22023';
  end if;

  if v_emp_status in ('PROBATION', 'OFFICIAL') and p_work_start_date is null then
    raise exception 'LEAVE_PROFILE_WORK_START_DATE_REQUIRED'
      using errcode = '22023';
  end if;

  if v_emp_status = 'OFFICIAL' then
    v_official_date := coalesce(v_official_date, p_work_start_date);
    if v_official_date is null or v_official_date < p_work_start_date then
      raise exception 'LEAVE_PROFILE_OFFICIAL_DATE_INVALID'
        using errcode = '22023';
    end if;
  elsif v_official_date is not null and p_work_start_date is not null and v_official_date < p_work_start_date then
    raise exception 'LEAVE_PROFILE_OFFICIAL_DATE_INVALID'
      using errcode = '22023';
  end if;

  -- Tier 1 (P): lock active linked organization_persons BEFORE Tier 2 (U) and Tier 4 (leave_employee_profiles)
  if not public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
    select l.person_id
      into v_linked_person_id
      from public.organization_account_person_links l
     where l.app_user_id = p_target_app_user_id
       and l.ended_at is null
     order by l.started_at desc, l.link_id desc
     limit 1;
  end if;

  if v_linked_person_id is not null then
    perform public.org_department__internal_lock_person(v_linked_person_id);
    select p.*
      into v_linked_person
      from public.organization_persons p
     where p.person_id = v_linked_person_id
     for update;
    if found then
      v_has_linked_person := true;
    end if;
  end if;

  -- Tier 2 (U): lock direct_entry_app_users (actor + target) in ascending UUID order
  -- BEFORE leave_employee_profiles so FK FOR KEY SHARE checks never deadlock against
  -- Org RPCs holding Tier-2 U FOR UPDATE -> leave_employee_profiles UPDATE.
  perform u.app_user_id
    from public.direct_entry_app_users u
   where u.app_user_id = any(array[p_actor_app_user_id, p_target_app_user_id])
   order by u.app_user_id asc
   for key share;

  -- Post-lock completeness guard on open link (never reverse-lock Tier 1 after Tier 2)
  if not public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
    select l.person_id
      into v_rechecked_person_id
      from public.organization_account_person_links l
     where l.app_user_id = p_target_app_user_id
       and l.ended_at is null
     order by l.started_at desc, l.link_id desc
     limit 1;
  end if;

  if v_rechecked_person_id is null then
    v_has_linked_person := false;
  elsif v_rechecked_person_id is distinct from v_linked_person_id then
    raise exception 'LEAVE_ROW_VERSION_CONFLICT'
      using errcode = 'PT409';
  end if;

  -- Tier 4 (Leave profile)
  select p.*
    into v_existing_profile
    from public.leave_employee_profiles p
   where p.app_user_id = p_target_app_user_id
   for update;

  if found then
    v_has_existing := true;
    if p_expected_row_version is null or v_existing_profile.row_version <> p_expected_row_version then
      raise exception 'LEAVE_ROW_VERSION_CONFLICT'
        using errcode = 'PT409';
    end if;
    v_seniority_changed := (
      v_existing_profile.next_seniority_effective_date is distinct from p_next_seniority_effective_date
      or v_existing_profile.next_seniority_units is distinct from v_sen_units
    );
  else
    if coalesce(p_expected_row_version, 0) <> 0 then
      raise exception 'LEAVE_ROW_VERSION_CONFLICT'
        using errcode = 'PT409';
    end if;
    v_seniority_changed := (
      p_next_seniority_effective_date is not null
      or v_sen_units > 0
    );
  end if;

  if v_seniority_changed and not (
    coalesce((v_auth->>'is_full_admin')::boolean, false)
    or coalesce((v_auth->>'is_bod')::boolean, false)
  ) then
    raise exception 'LEAVE_SENIORITY_CONFIG_FORBIDDEN'
      using errcode = '42501';
  end if;

  -- Finalize v_now AFTER all locks and precondition checks so a concurrent Org
  -- transfer that committed while we waited on locks is reflected in classification.
  v_now := pg_catalog.clock_timestamp();

  -- Ignore p_unit_kind on write; derive classification strictly from Org for audit & response
  select c.department_id, c.unit_kind
    into v_org_dept_id, v_unit_kind
    from public.org_department__internal_resolve_leave_classification(p_target_app_user_id, v_now) c;

  v_unit_kind := coalesce(v_unit_kind, 'UNCLASSIFIED');

  if v_has_existing then
    update public.leave_employee_profiles
       set employment_status = v_emp_status,
           work_start_date = p_work_start_date,
           official_effective_date = v_official_date,
           next_seniority_effective_date = p_next_seniority_effective_date,
           next_seniority_units = v_sen_units,
           notes = v_reason,
           row_version = row_version + 1,
           updated_at = pg_catalog.timezone('utc', pg_catalog.now()),
           updated_by_app_user_id = p_actor_app_user_id
     where app_user_id = p_target_app_user_id
     returning * into v_profile;
  else
    insert into public.leave_employee_profiles (
      app_user_id,
      employment_status,
      work_start_date,
      official_effective_date,
      next_seniority_effective_date,
      next_seniority_units,
      notes,
      row_version,
      updated_by_app_user_id
    )
    values (
      p_target_app_user_id,
      v_emp_status,
      p_work_start_date,
      v_official_date,
      p_next_seniority_effective_date,
      v_sen_units,
      v_reason,
      1,
      p_actor_app_user_id
    )
    returning * into v_profile;
  end if;

  -- Automatic 2-way sync: propagate work_start_date -> organization_persons.joined_on
  -- (row lock already held from Tier 1).
  if v_has_linked_person
     and (p_work_start_date is not null or v_emp_status = 'UNCONFIGURED')
     and v_linked_person.joined_on is distinct from p_work_start_date then
    update public.organization_persons
       set joined_on = p_work_start_date,
           version = version + 1,
           updated_at = v_now,
           updated_by_app_user_id = p_actor_app_user_id
     where person_id = v_linked_person.person_id;
  end if;

  perform public.leave_management__internal_sync_employee_accruals(p_target_app_user_id, v_today);

  insert into public.leave_audit_events (
    event_type,
    actor_app_user_id,
    target_app_user_id,
    reason,
    payload
  )
  values (
    'EMPLOYEE_PROFILE_UPSERTED',
    p_actor_app_user_id,
    p_target_app_user_id,
    v_reason,
    pg_catalog.jsonb_build_object(
      'employment_status', v_profile.employment_status,
      'unit_kind', v_unit_kind,
      'work_start_date', v_profile.work_start_date,
      'official_effective_date', v_profile.official_effective_date,
      'next_seniority_effective_date', v_profile.next_seniority_effective_date,
      'next_seniority_units', v_profile.next_seniority_units,
      'row_version', v_profile.row_version
    )
  );

  v_response := pg_catalog.jsonb_build_object(
    'replayed', false,
    'profile', pg_catalog.jsonb_build_object(
      'app_user_id', v_profile.app_user_id,
      'employment_status', v_profile.employment_status,
      'unit_kind', v_unit_kind,
      'work_start_date', v_profile.work_start_date,
      'official_effective_date', v_profile.official_effective_date,
      'next_seniority_effective_date', v_profile.next_seniority_effective_date,
      'next_seniority_units', v_profile.next_seniority_units,
      'notes', v_profile.notes,
      'row_version', v_profile.row_version
    ),
    'routing', public.leave_management__internal_resolve_routing(p_target_app_user_id, v_today),
    'balance', public.leave_management__internal_compute_balance_summary(p_target_app_user_id, v_year, v_today)
  );

  insert into public.leave_idempotency_records (
    operation_code,
    actor_app_user_id,
    idempotency_key,
    request_fingerprint,
    response_payload
  )
  values (
    'UPSERT_EMPLOYEE_PROFILE_ADMIN',
    p_actor_app_user_id,
    v_idem_key,
    v_fingerprint,
    v_response
  );

  return v_response;
end;
$function$;

revoke all on function public.leave_management_upsert_employee_profile_admin(
  uuid, uuid, uuid, text, text, date, date, date, integer, integer, text, text, text
) from public, anon, authenticated, service_role;

grant execute on function public.leave_management_upsert_employee_profile_admin(
  uuid, uuid, uuid, text, text, date, date, date, integer, integer, text, text, text
) to service_role;

-- =============================================================================
-- SECTION 2: Update org_department_create_person_admin (12-arg)
-- =============================================================================

create or replace function public.org_department_create_person_admin(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_employee_code text,
  p_full_name text,
  p_joined_on date default null::date,
  p_initial_department_id uuid default null::uuid,
  p_account_ref uuid default null::uuid,
  p_expected_account_version integer default null::integer,
  p_recruiter_id uuid default null::uuid,
  p_reason text default null::text,
  p_idempotency_key uuid default null::uuid,
  p_request_fingerprint text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_action text := 'PERSON_CREATED';
  v_today date := public.direct_entry_authorization_date();
  v_code text;
  v_auto_code boolean := false;
  v_idem_target_ref text;
  v_constraint_name text;
  v_name text;
  v_reason text;
  v_replay jsonb;
  v_dept public.organization_departments%rowtype;
  v_account public.direct_entry_app_users%rowtype;
  v_recruiter public.recruiters%rowtype;
  v_acct_recruiter_id uuid := null;
  v_resolved_recruiter_id uuid := p_recruiter_id;
  v_person public.organization_persons%rowtype;
  v_effective_joined_on date := p_joined_on;
  v_leave_profile public.leave_employee_profiles%rowtype;
  v_sync_leave_work_start boolean := false;
  v_now timestamptz;
  v_reason_id uuid;
  v_prev_display_name text;
  v_proj jsonb;
  v_result jsonb;
  v_locked_user_ids uuid[];
  v_all_user_ids uuid[];
  v_locked_recruiter_ids uuid[];
  v_lock_id uuid;
  v_before_leave_dept_id uuid := null;
  v_before_leave_unit_kind text := 'UNCLASSIFIED';
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);

  v_code := pg_catalog.btrim(coalesce(p_employee_code, ''));
  v_auto_code := (v_code = '');
  v_name := pg_catalog.btrim(coalesce(p_full_name, ''));
  if not v_auto_code then
    if pg_catalog.length(v_code) < 2 or pg_catalog.length(v_code) > 64 or v_code ~ '[\x00-\x1F\x7F]' then
      raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
    end if;
    if v_code ~* '^hrp-[0-9]{4}-[0-9]{6}$' then
      raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
    end if;
  end if;
  if pg_catalog.length(v_name) < 1 or pg_catalog.length(v_name) > 160 or v_name ~ '[\x00-\x1F\x7F]' then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
  end if;
  v_reason := public.org_department__internal_normalize_reason(p_reason);

  if p_account_ref is not null and (p_expected_account_version is null or p_expected_account_version < 1) then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
  end if;

  -- Deterministic target_ref BEFORE any sequence allocation so replay/conflict never advances the sequence.
  if v_auto_code then
    v_idem_target_ref := 'person:create:auto:' || pg_catalog.encode(
      pg_catalog.sha256(
        pg_catalog.convert_to(
          pg_catalog.jsonb_build_object(
            'full_name', v_name,
            'joined_on', p_joined_on,
            'initial_department_id', p_initial_department_id,
            'account_ref', p_account_ref,
            'expected_account_version', p_expected_account_version,
            'recruiter_id', p_recruiter_id,
            'reason', v_reason
          )::text,
          'UTF8'
        )
      ),
      'hex'
    );
  else
    v_idem_target_ref := 'person:create:' || pg_catalog.lower(v_code);
  end if;

  v_replay := public.org_department__internal_assert_idempotency(
    p_app_user_id,
    p_idempotency_key,
    v_action,
    v_idem_target_ref,
    p_request_fingerprint
  );
  if v_replay is not null then
    return v_replay;
  end if;

  -- Tier 0 (Leave employee advisory lock) BEFORE Tier 1..3
  if p_account_ref is not null then
    perform public.leave_management__internal_lock_employee(p_account_ref);
  end if;

  -- Tier 1 (D): initial department
  if p_initial_department_id is not null then
    perform public.org_department__internal_lock_department(p_initial_department_id);
    select d.* into v_dept
      from public.organization_departments d
     where d.department_id = p_initial_department_id
     for update;
    if not found then
      raise exception 'DEPARTMENT_NOT_FOUND' using errcode = 'P0002';
    end if;
  end if;

  -- Tier 2 (U): p_account_ref plus any verified active/suspended account linked to p_recruiter_id
  select coalesce(array_agg(distinct uid order by uid), array[]::uuid[])
    into v_locked_user_ids
    from (
      select p_account_ref as uid
      union
      select rl.app_user_id as uid
        from public.direct_entry_app_user_recruiter_links rl
       where p_recruiter_id is not null
         and rl.recruiter_id = p_recruiter_id
         and rl.verified = true
         and (rl.is_current = true or rl.suspended_by_account_disable = true)
    ) s
   where uid is not null;

  foreach v_lock_id in array v_locked_user_ids loop
    perform public.org_department__internal_lock_app_user(v_lock_id);
  end loop;

  select coalesce(array_agg(distinct uid order by uid), array[]::uuid[])
    into v_all_user_ids
    from (
      select p_app_user_id as uid
      union all
      select unnest(v_locked_user_ids) as uid
    ) s
   where uid is not null;

  foreach v_lock_id in array v_all_user_ids loop
    if v_lock_id = any(v_locked_user_ids) then
      perform u.app_user_id
        from public.direct_entry_app_users u
       where u.app_user_id = v_lock_id
       for update;
    else
      perform u.app_user_id
        from public.direct_entry_app_users u
       where u.app_user_id = v_lock_id
       for share;
    end if;
  end loop;

  if p_account_ref is not null then
    select u.* into v_account
      from public.direct_entry_app_users u
     where u.app_user_id = p_account_ref;
    if not found then
      raise exception 'TARGET_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
    end if;
    if public.direct_entry_authz__internal_is_external_account(p_account_ref) then
      raise exception 'EXTERNAL_ACCOUNT_FORBIDDEN' using errcode = 'PT409';
    end if;
  end if;

  -- Tier 3 (R_full): lock all candidate recruiters ascending BEFORE evaluation
  select coalesce(array_agg(distinct rid order by rid), array[]::uuid[])
    into v_locked_recruiter_ids
    from (
      select p_recruiter_id as rid
      union
      select rl.recruiter_id as rid
        from public.direct_entry_app_user_recruiter_links rl
       where rl.app_user_id = any(v_locked_user_ids)
         and rl.verified = true
         and (rl.is_current = true or rl.suspended_by_account_disable = true)
      union
      select a.leader_recruiter_id as rid
        from public.direct_entry_team_leader_assignments a
       where a.leader_app_user_id = any(v_locked_user_ids)
         and (a.is_current = true or a.suspended_by_account_disable = true)
    ) s
   where rid is not null;

  if cardinality(v_locked_recruiter_ids) > 0 then
    perform r.recruiter_id
      from public.recruiters r
     where r.recruiter_id = any(v_locked_recruiter_ids)
     order by r.recruiter_id asc
     for update;
  end if;

  -- Post-lock completeness guard
  if exists (
    select 1
      from public.direct_entry_app_user_recruiter_links rl
     where rl.app_user_id = any(v_locked_user_ids)
       and rl.verified = true
       and (rl.is_current = true or rl.suspended_by_account_disable = true)
       and not (rl.recruiter_id = any(v_locked_recruiter_ids))
  ) or exists (
    select 1
      from public.direct_entry_app_user_recruiter_links rl
     where p_recruiter_id is not null
       and rl.recruiter_id = p_recruiter_id
       and rl.verified = true
       and (rl.is_current = true or rl.suspended_by_account_disable = true)
       and not (rl.app_user_id = any(v_locked_user_ids))
  ) or exists (
    select 1
      from public.direct_entry_team_leader_assignments a
     where a.leader_app_user_id = any(v_locked_user_ids)
       and (a.is_current = true or a.suspended_by_account_disable = true)
       and not (a.leader_recruiter_id = any(v_locked_recruiter_ids))
  ) then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  if p_account_ref is not null then
    if v_account.version <> p_expected_account_version then
      raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
    end if;
    if exists (
      select 1 from public.organization_account_person_links l
       where l.app_user_id = p_account_ref
         and l.ended_at is null
    ) then
      raise exception 'ACCOUNT_OR_PERSON_ALREADY_LINKED' using errcode = 'PT409';
    end if;

    select rl.recruiter_id
      into v_acct_recruiter_id
      from public.direct_entry_app_user_recruiter_links rl
     where rl.app_user_id = p_account_ref
       and rl.verified = true
       and rl.is_current = true
     order by rl.valid_from desc, rl.link_id desc
     limit 1;

    if v_acct_recruiter_id is not null and p_recruiter_id is not null and v_acct_recruiter_id <> p_recruiter_id then
      raise exception 'RECRUITER_LINK_MISMATCH' using errcode = 'PT409';
    end if;
    if v_resolved_recruiter_id is null and v_acct_recruiter_id is not null then
      v_resolved_recruiter_id := v_acct_recruiter_id;
    end if;
  end if;

  if v_resolved_recruiter_id is not null then
    select r.* into v_recruiter
      from public.recruiters r
     where r.recruiter_id = v_resolved_recruiter_id;
    if not found then
      raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
    end if;
    if exists (select 1 from public.organization_persons p where p.recruiter_id = v_resolved_recruiter_id) then
      raise exception 'RECRUITER_IDENTITY_CONFLICT' using errcode = 'PT409';
    end if;
    if exists (
      select 1
        from public.direct_entry_app_user_recruiter_links rl
       where rl.recruiter_id = v_resolved_recruiter_id
         and rl.verified = true
         and rl.is_current = true
         and (p_account_ref is null or rl.app_user_id <> p_account_ref)
    ) then
      raise exception 'RECRUITER_ALREADY_LINKED_TO_OTHER_ACCOUNT' using errcode = 'PT409';
    end if;
  end if;

  -- Cross-domain guard: any active initial department is required when blocking team/TL assignment exists
  if (v_resolved_recruiter_id is not null or p_account_ref is not null)
     and public.org_department__internal_subject_has_blocking_team_assignment(
       v_locked_recruiter_ids,
       v_locked_user_ids,
       v_today
     )
     and (
       p_initial_department_id is null
       or not v_dept.is_active
     ) then
    raise exception 'PERSON_HAS_ACTIVE_TEAM_ASSIGNMENT' using errcode = 'PT409';
  end if;

  if p_initial_department_id is not null and not v_dept.is_active then
    raise exception 'DEPARTMENT_INACTIVE' using errcode = 'PT409';
  end if;

  if not v_auto_code and exists (
    select 1 from public.organization_persons p
     where pg_catalog.lower(p.employee_code) = pg_catalog.lower(v_code)
  ) then
    raise exception 'DUPLICATE_CODE' using errcode = 'PT409';
  end if;

  -- Tier 4 (Leave profile): lock & validate date unification BEFORE auto-code allocation & insert
  if p_account_ref is not null then
    select lp.*
      into v_leave_profile
      from public.leave_employee_profiles lp
     where lp.app_user_id = p_account_ref
     for update;

    if found then
      if p_joined_on is null and v_leave_profile.work_start_date is not null then
        v_effective_joined_on := v_leave_profile.work_start_date;
      elsif p_joined_on is not null then
        if v_leave_profile.official_effective_date is not null
           and v_leave_profile.official_effective_date < p_joined_on then
          raise exception 'ORG_VALIDATION_ERROR: joined_on cannot be after leave official_effective_date'
            using errcode = 'PT400';
        end if;
        if v_leave_profile.work_start_date is distinct from p_joined_on then
          v_sync_leave_work_start := true;
        end if;
      end if;
    end if;
  end if;

  v_now := pg_catalog.clock_timestamp();

  if p_account_ref is not null then
    select c.department_id, c.unit_kind
      into v_before_leave_dept_id, v_before_leave_unit_kind
      from public.org_department__internal_resolve_leave_classification(p_account_ref, v_now) c;
  end if;

  if v_auto_code then
    loop
      v_code := public.org_department__internal_allocate_employee_code();
      begin
        insert into public.organization_persons (
          employee_code,
          full_name,
          joined_on,
          status,
          recruiter_id,
          version,
          created_by_app_user_id,
          updated_by_app_user_id,
          created_at,
          updated_at
        )
        values (
          v_code,
          v_name,
          v_effective_joined_on,
          'ACTIVE',
          v_resolved_recruiter_id,
          1,
          p_app_user_id,
          p_app_user_id,
          v_now,
          v_now
        )
        returning * into v_person;
        exit;
      exception
        when unique_violation then
          get stacked diagnostics v_constraint_name = constraint_name;
          if v_constraint_name not in ('organization_persons_employee_code_uk', 'organization_persons_lower_code_uidx') then
            raise;
          end if;
      end;
    end loop;
  else
    insert into public.organization_persons (
      employee_code,
      full_name,
      joined_on,
      status,
      recruiter_id,
      version,
      created_by_app_user_id,
      updated_by_app_user_id,
      created_at,
      updated_at
    )
    values (
      v_code,
      v_name,
      v_effective_joined_on,
      'ACTIVE',
      v_resolved_recruiter_id,
      1,
      p_app_user_id,
      p_app_user_id,
      v_now,
      v_now
    )
    returning * into v_person;
  end if;

  if p_initial_department_id is not null then
    insert into public.organization_person_department_memberships (
      person_id,
      department_id,
      started_at,
      ended_at,
      source_kind,
      version,
      reason,
      created_by_app_user_id,
      created_at,
      updated_at
    )
    values (
      v_person.person_id,
      p_initial_department_id,
      v_now,
      null,
      'ADMIN_MUTATION',
      1,
      v_reason,
      p_app_user_id,
      v_now,
      v_now
    );
  end if;

  if v_resolved_recruiter_id is not null and v_recruiter.display_name is distinct from v_person.full_name then
    v_reason_id := coalesce(v_reason_id, public.direct_entry_reason(p_app_user_id, v_reason));
    update public.recruiters
       set display_name = v_person.full_name
     where recruiter_id = v_resolved_recruiter_id;

    perform public.direct_entry_bump_personnel_version(
      v_resolved_recruiter_id,
      p_app_user_id,
      v_reason_id,
      public.direct_entry_personnel_snapshot(v_recruiter),
      pg_catalog.jsonb_set(
        public.direct_entry_personnel_snapshot(v_recruiter),
        '{display_name}',
        pg_catalog.to_jsonb(v_person.full_name),
        true
      )
    );
  end if;

  if p_account_ref is not null then
    insert into public.organization_account_person_links (
      app_user_id,
      person_id,
      started_at,
      source_kind,
      version,
      reason,
      created_by_app_user_id,
      created_at,
      updated_at
    )
    values (
      p_account_ref,
      v_person.person_id,
      v_now,
      'ADMIN_MUTATION',
      1,
      v_reason,
      p_app_user_id,
      v_now,
      v_now
    );

    v_prev_display_name := v_account.display_name;
    v_reason_id := coalesce(v_reason_id, public.direct_entry_reason(p_app_user_id, v_reason));

    update public.direct_entry_app_users
       set display_name = v_person.full_name,
           version = v_account.version + 1,
           updated_at = v_now
     where app_user_id = p_account_ref
     returning * into v_account;

    if v_prev_display_name is distinct from v_person.full_name then
      insert into public.direct_entry_app_user_revisions (
        app_user_id, version, actor_user_id, action, before_snapshot, after_snapshot, reason_id
      )
      values (
        p_account_ref,
        v_account.version,
        p_app_user_id,
        'display_name_update',
        pg_catalog.jsonb_build_object('display_name', v_prev_display_name),
        pg_catalog.jsonb_build_object('display_name', v_person.full_name),
        v_reason_id
      );
    else
      insert into public.direct_entry_app_user_revisions (
        app_user_id, version, actor_user_id, action, before_snapshot, after_snapshot, reason_id
      )
      values (
        p_account_ref,
        v_account.version,
        p_app_user_id,
        'link_create',
        pg_catalog.jsonb_build_object('person_id', null),
        pg_catalog.jsonb_build_object('person_id', v_person.person_id),
        v_reason_id
      );
    end if;

    perform public.org_department__internal_sync_accounting_projection(
      p_account_ref,
      p_app_user_id,
      v_reason,
      v_now
    );

    if v_sync_leave_work_start then
      update public.leave_employee_profiles
         set work_start_date = p_joined_on,
             row_version = row_version + 1,
             updated_at = pg_catalog.timezone('utc', pg_catalog.now()),
             updated_by_app_user_id = p_app_user_id
       where app_user_id = p_account_ref;

      perform public.leave_management__internal_sync_employee_accruals(p_account_ref, v_today);
    else
      perform public.org_department__internal_bump_leave_profile_version_on_org_change(
        p_account_ref,
        v_before_leave_dept_id,
        v_before_leave_unit_kind,
        p_app_user_id,
        v_now
      );
    end if;
  end if;

  v_proj := public.org_department__internal_person_detail_projection(v_person, v_now);

  insert into public.organization_department_audit_events (
    department_id,
    target_app_user_id,
    target_person_id,
    actor_user_id,
    action,
    reason,
    before_snapshot,
    after_snapshot,
    idempotency_key,
    created_at
  )
  values (
    p_initial_department_id,
    p_account_ref,
    v_person.person_id,
    p_app_user_id,
    v_action,
    v_reason,
    null,
    v_proj,
    p_idempotency_key,
    v_now
  );

  v_result := pg_catalog.jsonb_build_object(
    'replayed', false,
    'person', v_proj
  );

  insert into public.organization_department_idempotency (
    actor_user_id,
    idempotency_key,
    action,
    target_ref,
    request_fingerprint,
    result_payload,
    created_at
  )
  values (
    p_app_user_id,
    p_idempotency_key,
    v_action,
    v_idem_target_ref,
    p_request_fingerprint,
    v_result,
    v_now
  );

  return v_result;
end;
$function$;

revoke all on function public.org_department_create_person_admin(
  uuid, uuid, text, text, date, uuid, uuid, integer, uuid, text, uuid, text
) from public, anon, authenticated, service_role;

grant execute on function public.org_department_create_person_admin(
  uuid, uuid, text, text, date, uuid, uuid, integer, uuid, text, uuid, text
) to service_role;

-- =============================================================================
-- SECTION 3: Update org_department_update_person_admin (11-arg)
-- =============================================================================

create or replace function public.org_department_update_person_admin(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_person_id uuid,
  p_expected_person_version integer,
  p_employee_code text,
  p_full_name text,
  p_joined_on date,
  p_status text,
  p_reason text,
  p_idempotency_key uuid,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_action text := 'PERSON_UPDATED';
  v_today date := public.direct_entry_authorization_date();
  v_code text;
  v_name text;
  v_reason text;
  v_replay jsonb;
  v_person public.organization_persons%rowtype;
  v_updated public.organization_persons%rowtype;
  v_now timestamptz;
  v_reason_id uuid;
  v_before jsonb;
  v_after jsonb;
  v_result jsonb;
  v_acc_row public.direct_entry_app_users%rowtype;
  v_rec_row public.recruiters%rowtype;
  v_lp public.leave_employee_profiles%rowtype;
  v_prelocked_leave_user_ids uuid[] := array[]::uuid[];
  v_did_sync_leave_date boolean := false;
  v_locked_dept_ids uuid[];
  v_locked_user_ids uuid[];
  v_all_user_ids uuid[];
  v_locked_recruiter_ids uuid[];
  v_lock_id uuid;
  v_prev_name text;
  v_before_leave_dept_id uuid := null;
  v_before_leave_unit_kind text := 'UNCLASSIFIED';
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);

  if p_person_id is null or p_expected_person_version is null or p_expected_person_version < 1 then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
  end if;

  v_code := pg_catalog.btrim(coalesce(p_employee_code, ''));
  v_name := pg_catalog.btrim(coalesce(p_full_name, ''));
  if pg_catalog.length(v_code) < 2 or pg_catalog.length(v_code) > 64 or v_code ~ '[\x00-\x1F\x7F]' then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
  end if;
  if v_code ~* '^hrp-[0-9]{4}-[0-9]{6}$' then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
  end if;
  if pg_catalog.length(v_name) < 1 or pg_catalog.length(v_name) > 160 or v_name ~ '[\x00-\x1F\x7F]' then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
  end if;
  if p_status is null or p_status not in ('ACTIVE', 'INACTIVE') then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
  end if;
  v_reason := public.org_department__internal_normalize_reason(p_reason);

  v_replay := public.org_department__internal_assert_idempotency(
    p_app_user_id,
    p_idempotency_key,
    v_action,
    'person:' || p_person_id::text,
    p_request_fingerprint
  );
  if v_replay is not null then
    return v_replay;
  end if;

  -- Tier 0 (Leave employee advisory lock) BEFORE Tier 1 (P) -> Tier 2 (U) -> Tier 3 (R) -> Tier 4 (Leave)
  select coalesce(pg_catalog.array_agg(distinct l.app_user_id order by l.app_user_id), array[]::uuid[])
    into v_prelocked_leave_user_ids
    from public.organization_account_person_links l
   where l.person_id = p_person_id
     and l.ended_at is null
     and not public.direct_entry_authz__internal_is_external_account(l.app_user_id);

  foreach v_lock_id in array v_prelocked_leave_user_ids loop
    perform public.leave_management__internal_lock_employee(v_lock_id);
  end loop;

  -- Tier 1 (P -> D -> M)
  perform public.org_department__internal_lock_person(p_person_id);

  select p.* into v_person
    from public.organization_persons p
   where p.person_id = p_person_id
   for update;

  if not found then
    raise exception 'PERSON_NOT_FOUND' using errcode = 'P0002';
  end if;

  select coalesce(array_agg(distinct m.department_id order by m.department_id), array[]::uuid[])
    into v_locked_dept_ids
    from public.organization_person_department_memberships m
   where m.person_id = p_person_id
     and m.ended_at is null;

  foreach v_lock_id in array v_locked_dept_ids loop
    perform public.org_department__internal_lock_department(v_lock_id);
  end loop;

  if cardinality(v_locked_dept_ids) > 0 then
    perform d.department_id
      from public.organization_departments d
     where d.department_id = any(v_locked_dept_ids)
     order by d.department_id asc
     for update;

    perform m.membership_id
      from public.organization_person_department_memberships m
     where m.person_id = p_person_id
       and m.ended_at is null
     order by m.membership_id asc
     for update;
  end if;

  -- Tier 2 (U) & Tier 3 (R_full) lifted BEFORE any update
  select coalesce(array_agg(distinct uid order by uid), array[]::uuid[])
    into v_locked_user_ids
    from (
      select l.app_user_id as uid
        from public.organization_account_person_links l
       where l.person_id = p_person_id
         and l.ended_at is null
      union
      select rl.app_user_id as uid
        from public.direct_entry_app_user_recruiter_links rl
       where v_person.recruiter_id is not null
         and rl.recruiter_id = v_person.recruiter_id
         and rl.verified = true
         and (rl.is_current = true or rl.suspended_by_account_disable = true)
    ) s
   where uid is not null;

  foreach v_lock_id in array v_locked_user_ids loop
    perform public.org_department__internal_lock_app_user(v_lock_id);
  end loop;

  select coalesce(array_agg(distinct uid order by uid), array[]::uuid[])
    into v_all_user_ids
    from (
      select p_app_user_id as uid
      union all
      select unnest(v_locked_user_ids) as uid
    ) s
   where uid is not null;

  foreach v_lock_id in array v_all_user_ids loop
    if v_lock_id = any(v_locked_user_ids) then
      perform u.app_user_id
        from public.direct_entry_app_users u
       where u.app_user_id = v_lock_id
       for update;
    else
      perform u.app_user_id
        from public.direct_entry_app_users u
       where u.app_user_id = v_lock_id
       for share;
    end if;
  end loop;

  select coalesce(array_agg(distinct rid order by rid), array[]::uuid[])
    into v_locked_recruiter_ids
    from (
      select v_person.recruiter_id as rid
      union
      select rl.recruiter_id as rid
        from public.direct_entry_app_user_recruiter_links rl
       where rl.app_user_id = any(v_locked_user_ids)
         and rl.verified = true
         and (rl.is_current = true or rl.suspended_by_account_disable = true)
      union
      select a.leader_recruiter_id as rid
        from public.direct_entry_team_leader_assignments a
       where a.leader_app_user_id = any(v_locked_user_ids)
         and (a.is_current = true or a.suspended_by_account_disable = true)
    ) s
   where rid is not null;

  if cardinality(v_locked_recruiter_ids) > 0 then
    perform r.recruiter_id
      from public.recruiters r
     where r.recruiter_id = any(v_locked_recruiter_ids)
     order by r.recruiter_id asc
     for update;
  end if;

  -- Post-lock completeness guard (includes Tier 0 leave-lock completeness)
  if exists (
    select 1
      from public.organization_account_person_links l
     where l.person_id = p_person_id
       and l.ended_at is null
       and not (l.app_user_id = any(v_locked_user_ids))
  ) or exists (
    select 1
      from public.organization_account_person_links l
     where l.person_id = p_person_id
       and l.ended_at is null
       and not public.direct_entry_authz__internal_is_external_account(l.app_user_id)
       and not (l.app_user_id = any(v_prelocked_leave_user_ids))
  ) or exists (
    select 1
      from public.direct_entry_app_user_recruiter_links rl
     where rl.app_user_id = any(v_locked_user_ids)
       and rl.verified = true
       and (rl.is_current = true or rl.suspended_by_account_disable = true)
       and not (rl.recruiter_id = any(v_locked_recruiter_ids))
  ) or exists (
    select 1
      from public.direct_entry_team_leader_assignments a
     where a.leader_app_user_id = any(v_locked_user_ids)
       and (a.is_current = true or a.suspended_by_account_disable = true)
       and not (a.leader_recruiter_id = any(v_locked_recruiter_ids))
  ) then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  if v_person.version <> p_expected_person_version then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  if exists (
    select 1 from public.organization_persons p2
     where pg_catalog.lower(p2.employee_code) = pg_catalog.lower(v_code)
       and p2.person_id <> p_person_id
  ) then
    raise exception 'DUPLICATE_CODE' using errcode = 'PT409';
  end if;

  if p_status = 'INACTIVE' and exists (
    select 1 from public.organization_department_heads h
     where h.person_id = p_person_id
       and h.ended_at is null
  ) then
    raise exception 'PERSON_IS_ACTIVE_DEPARTMENT_HEAD' using errcode = 'PT409';
  end if;

  if p_status = 'INACTIVE'
     and public.org_department__internal_person_has_blocking_team_assignment(p_person_id, v_today) then
    raise exception 'PERSON_HAS_ACTIVE_TEAM_ASSIGNMENT' using errcode = 'PT409';
  end if;

  -- Tier 4 (Leave profile): validate joined_on changes against active linked leave profiles
  if p_joined_on is distinct from v_person.joined_on then
    for v_lp in
      select lp.*
        from public.leave_employee_profiles lp
       where exists (
         select 1
           from public.organization_account_person_links l
          where l.person_id = p_person_id
            and l.app_user_id = lp.app_user_id
            and l.ended_at is null
            and not public.direct_entry_authz__internal_is_external_account(l.app_user_id)
       )
       order by lp.app_user_id asc
       for update
    loop
      if v_lp.employment_status in ('PROBATION', 'OFFICIAL') and p_joined_on is null then
        raise exception 'ORG_VALIDATION_ERROR: active probation/official leave profile requires joined_on'
          using errcode = 'PT400';
      end if;
      if v_lp.official_effective_date is not null
         and p_joined_on is not null
         and v_lp.official_effective_date < p_joined_on then
        raise exception 'ORG_VALIDATION_ERROR: joined_on cannot be after leave official_effective_date'
          using errcode = 'PT400';
      end if;
    end loop;
  end if;

  v_now := pg_catalog.clock_timestamp();

  select c.department_id, c.unit_kind
    into v_before_leave_dept_id, v_before_leave_unit_kind
    from public.org_department__internal_resolve_person_leave_classification(p_person_id, v_now) c;

  v_before := public.org_department__internal_person_detail_projection(v_person, v_now);

  update public.organization_persons
     set employee_code = v_code,
         full_name = v_name,
         joined_on = p_joined_on,
         status = p_status,
         deactivated_at = case
           when p_status = 'INACTIVE' then coalesce(v_person.deactivated_at, v_now)
           else null
         end,
         deactivated_by_user_id = case
           when p_status = 'INACTIVE' then coalesce(v_person.deactivated_by_user_id, p_app_user_id)
           else null
         end,
         deactivate_reason = case
           when p_status = 'INACTIVE' then coalesce(v_person.deactivate_reason, v_reason)
           else null
         end,
         version = v_person.version + 1,
         updated_at = v_now,
         updated_by_app_user_id = p_app_user_id
   where person_id = p_person_id
   returning * into v_updated;

  for v_acc_row in
    select u.*
      from public.direct_entry_app_users u
     where exists (
       select 1
         from public.organization_account_person_links l
        where l.person_id = p_person_id
          and l.app_user_id = u.app_user_id
          and l.ended_at is null
     )
     order by u.app_user_id
  loop
    if v_updated.full_name is distinct from v_acc_row.display_name then
      v_prev_name := v_acc_row.display_name;
      v_reason_id := coalesce(v_reason_id, public.direct_entry_reason(p_app_user_id, v_reason));

      update public.direct_entry_app_users
         set display_name = v_updated.full_name,
             version = v_acc_row.version + 1,
             updated_at = v_now
       where app_user_id = v_acc_row.app_user_id;

      insert into public.direct_entry_app_user_revisions (
        app_user_id, version, actor_user_id, action, before_snapshot, after_snapshot, reason_id
      )
      values (
        v_acc_row.app_user_id,
        v_acc_row.version + 1,
        p_app_user_id,
        'display_name_update',
        pg_catalog.jsonb_build_object('display_name', v_prev_name),
        pg_catalog.jsonb_build_object('display_name', v_updated.full_name),
        v_reason_id
      );
    end if;

    perform public.org_department__internal_sync_accounting_projection(
      v_acc_row.app_user_id,
      p_app_user_id,
      v_reason,
      v_now
    );

    v_did_sync_leave_date := false;
    if p_joined_on is distinct from v_person.joined_on
       and not public.direct_entry_authz__internal_is_external_account(v_acc_row.app_user_id) then
      update public.leave_employee_profiles
         set work_start_date = p_joined_on,
             row_version = row_version + 1,
             updated_at = pg_catalog.timezone('utc', pg_catalog.now()),
             updated_by_app_user_id = p_app_user_id
       where app_user_id = v_acc_row.app_user_id
         and work_start_date is distinct from p_joined_on;

      if found then
        v_did_sync_leave_date := true;
        perform public.leave_management__internal_sync_employee_accruals(v_acc_row.app_user_id, v_today);
      end if;
    end if;

    if not v_did_sync_leave_date then
      perform public.org_department__internal_bump_leave_profile_version_on_org_change(
        v_acc_row.app_user_id,
        v_before_leave_dept_id,
        v_before_leave_unit_kind,
        p_app_user_id,
        v_now
      );
    end if;
  end loop;

  if v_updated.full_name is distinct from v_person.full_name then
    for v_rec_row in
      select r.*
        from public.recruiters r
       where (
         v_updated.recruiter_id = r.recruiter_id
         or exists (
           select 1
             from public.organization_account_person_links l
             join public.direct_entry_app_user_recruiter_links rl
               on rl.app_user_id = l.app_user_id
              and rl.verified = true
              and rl.is_current = true
            where l.person_id = p_person_id
              and l.ended_at is null
              and rl.recruiter_id = r.recruiter_id
         )
       )
       order by r.recruiter_id
    loop
      if v_rec_row.display_name is distinct from v_updated.full_name then
        v_reason_id := coalesce(v_reason_id, public.direct_entry_reason(p_app_user_id, v_reason));
        update public.recruiters
           set display_name = v_updated.full_name
         where recruiter_id = v_rec_row.recruiter_id;

        perform public.direct_entry_bump_personnel_version(
          v_rec_row.recruiter_id,
          p_app_user_id,
          v_reason_id,
          public.direct_entry_personnel_snapshot(v_rec_row),
          pg_catalog.jsonb_set(
            public.direct_entry_personnel_snapshot(v_rec_row),
            '{display_name}',
            pg_catalog.to_jsonb(v_updated.full_name),
            true
          )
        );
      end if;
    end loop;
  end if;

  v_after := public.org_department__internal_person_detail_projection(v_updated, v_now);

  insert into public.organization_department_audit_events (
    target_person_id,
    actor_user_id,
    action,
    reason,
    before_snapshot,
    after_snapshot,
    idempotency_key,
    created_at
  )
  values (
    p_person_id,
    p_app_user_id,
    v_action,
    v_reason,
    v_before,
    v_after,
    p_idempotency_key,
    v_now
  );

  v_result := pg_catalog.jsonb_build_object(
    'replayed', false,
    'person', v_after
  );

  insert into public.organization_department_idempotency (
    actor_user_id,
    idempotency_key,
    action,
    target_ref,
    request_fingerprint,
    result_payload,
    created_at
  )
  values (
    p_app_user_id,
    p_idempotency_key,
    v_action,
    'person:' || p_person_id::text,
    p_request_fingerprint,
    v_result,
    v_now
  );

  return v_result;
end;
$function$;

revoke all on function public.org_department_update_person_admin(
  uuid, uuid, uuid, integer, text, text, date, text, text, uuid, text
) from public, anon, authenticated, service_role;

grant execute on function public.org_department_update_person_admin(
  uuid, uuid, uuid, integer, text, text, date, text, text, uuid, text
) to service_role;

-- =============================================================================
-- SECTION 4: Update org_department_link_account_person_admin (10-arg)
-- =============================================================================

create or replace function public.org_department_link_account_person_admin(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_target_app_user_id uuid,
  p_person_id uuid,
  p_expected_account_version integer,
  p_expected_person_version integer,
  p_confirmed_recruiter_id uuid default null::uuid,
  p_reason text default null::text,
  p_idempotency_key uuid default null::uuid,
  p_request_fingerprint text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_action text := 'ACCOUNT_PERSON_LINKED';
  v_today date := public.direct_entry_authorization_date();
  v_reason text;
  v_replay jsonb;
  v_account public.direct_entry_app_users%rowtype;
  v_person public.organization_persons%rowtype;
  v_recruiter public.recruiters%rowtype;
  v_acct_recruiter_id uuid := null;
  v_effective_recruiter_id uuid := null;
  v_new_link public.organization_account_person_links%rowtype;
  v_updated_account public.direct_entry_app_users%rowtype;
  v_updated_person public.organization_persons%rowtype;
  v_leave_profile public.leave_employee_profiles%rowtype;
  v_has_leave_profile boolean := false;
  v_unified_date date := null;
  v_did_sync_leave_date boolean := false;
  v_now timestamptz;
  v_reason_id uuid;
  v_before jsonb;
  v_after jsonb;
  v_next_ver integer := 1;
  v_result jsonb;
  v_locked_dept_ids uuid[];
  v_locked_user_ids uuid[];
  v_all_user_ids uuid[];
  v_locked_recruiter_ids uuid[];
  v_lock_id uuid;
  v_before_leave_dept_id uuid := null;
  v_before_leave_unit_kind text := 'UNCLASSIFIED';
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);

  if p_target_app_user_id is null
     or p_person_id is null
     or p_expected_account_version is null or p_expected_account_version < 1
     or p_expected_person_version is null or p_expected_person_version < 1 then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
  end if;
  v_reason := public.org_department__internal_normalize_reason(p_reason);

  v_replay := public.org_department__internal_assert_idempotency(
    p_app_user_id,
    p_idempotency_key,
    v_action,
    'account:' || p_target_app_user_id::text || ':person_link:' || p_person_id::text,
    p_request_fingerprint
  );
  if v_replay is not null then
    return v_replay;
  end if;

  -- Tier 0 (Leave employee advisory lock) BEFORE Tier 1 (P) -> Tier 2 (U) -> Tier 3 (R) -> Tier 4 (Leave)
  perform public.leave_management__internal_lock_employee(p_target_app_user_id);

  -- Tier 1 (P): person lock first
  perform public.org_department__internal_lock_person(p_person_id);

  select p.* into v_person
    from public.organization_persons p
   where p.person_id = p_person_id
   for update;

  if not found then
    raise exception 'PERSON_NOT_FOUND' using errcode = 'P0002';
  end if;

  -- Tier 1 (D -> M): current open department membership of p_person_id
  select coalesce(array_agg(distinct m.department_id order by m.department_id), array[]::uuid[])
    into v_locked_dept_ids
    from public.organization_person_department_memberships m
   where m.person_id = p_person_id
     and m.ended_at is null;

  foreach v_lock_id in array v_locked_dept_ids loop
    perform public.org_department__internal_lock_department(v_lock_id);
  end loop;

  if cardinality(v_locked_dept_ids) > 0 then
    perform d.department_id
      from public.organization_departments d
     where d.department_id = any(v_locked_dept_ids)
     order by d.department_id asc
     for update;

    perform m.membership_id
      from public.organization_person_department_memberships m
     where m.person_id = p_person_id
       and m.ended_at is null
     order by m.membership_id asc
     for update;
  end if;

  -- Tier 2 (U): candidate accounts in ascending order
  select coalesce(array_agg(distinct uid order by uid), array[]::uuid[])
    into v_locked_user_ids
    from (
      select p_target_app_user_id as uid
      union
      select rl.app_user_id as uid
        from public.direct_entry_app_user_recruiter_links rl
       where v_person.recruiter_id is not null
         and rl.recruiter_id = v_person.recruiter_id
         and rl.verified = true
         and (rl.is_current = true or rl.suspended_by_account_disable = true)
    ) s
   where uid is not null;

  foreach v_lock_id in array v_locked_user_ids loop
    perform public.org_department__internal_lock_app_user(v_lock_id);
  end loop;

  select coalesce(array_agg(distinct uid order by uid), array[]::uuid[])
    into v_all_user_ids
    from (
      select p_app_user_id as uid
      union all
      select unnest(v_locked_user_ids) as uid
    ) s
   where uid is not null;

  foreach v_lock_id in array v_all_user_ids loop
    if v_lock_id = any(v_locked_user_ids) then
      perform u.app_user_id
        from public.direct_entry_app_users u
       where u.app_user_id = v_lock_id
       for update;
    else
      perform u.app_user_id
        from public.direct_entry_app_users u
       where u.app_user_id = v_lock_id
       for share;
    end if;
  end loop;

  select u.* into v_account
    from public.direct_entry_app_users u
   where u.app_user_id = p_target_app_user_id;

  if not found then
    raise exception 'TARGET_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
    raise exception 'EXTERNAL_ACCOUNT_FORBIDDEN' using errcode = 'PT409';
  end if;

  -- Tier 3 (R_full): discover & lock all related recruiters before child checks
  select coalesce(array_agg(distinct rid order by rid), array[]::uuid[])
    into v_locked_recruiter_ids
    from (
      select v_person.recruiter_id as rid
      union
      select p_confirmed_recruiter_id as rid
      union
      select rl.recruiter_id as rid
        from public.direct_entry_app_user_recruiter_links rl
       where rl.app_user_id = any(v_locked_user_ids)
         and rl.verified = true
         and (rl.is_current = true or rl.suspended_by_account_disable = true)
      union
      select a.leader_recruiter_id as rid
        from public.direct_entry_team_leader_assignments a
       where a.leader_app_user_id = any(v_locked_user_ids)
         and (a.is_current = true or a.suspended_by_account_disable = true)
    ) s
   where rid is not null;

  if cardinality(v_locked_recruiter_ids) > 0 then
    perform r.recruiter_id
      from public.recruiters r
     where r.recruiter_id = any(v_locked_recruiter_ids)
     order by r.recruiter_id asc
     for update;
  end if;

  -- Post-lock completeness guard
  if exists (
    select 1
      from public.direct_entry_app_user_recruiter_links rl
     where rl.app_user_id = any(v_locked_user_ids)
       and rl.verified = true
       and (rl.is_current = true or rl.suspended_by_account_disable = true)
       and not (rl.recruiter_id = any(v_locked_recruiter_ids))
  ) or exists (
    select 1
      from public.direct_entry_app_user_recruiter_links rl
     where v_person.recruiter_id is not null
       and rl.recruiter_id = v_person.recruiter_id
       and rl.verified = true
       and (rl.is_current = true or rl.suspended_by_account_disable = true)
       and not (rl.app_user_id = any(v_locked_user_ids))
  ) or exists (
    select 1
      from public.direct_entry_team_leader_assignments a
     where a.leader_app_user_id = any(v_locked_user_ids)
       and (a.is_current = true or a.suspended_by_account_disable = true)
       and not (a.leader_recruiter_id = any(v_locked_recruiter_ids))
  ) then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  if v_account.version <> p_expected_account_version
     or v_person.version <> p_expected_person_version then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  if exists (
    select 1 from public.organization_account_person_links l
     where (l.app_user_id = p_target_app_user_id or l.person_id = p_person_id)
       and l.ended_at is null
  ) then
    raise exception 'ACCOUNT_OR_PERSON_ALREADY_LINKED' using errcode = 'PT409';
  end if;

  select rl.recruiter_id
    into v_acct_recruiter_id
    from public.direct_entry_app_user_recruiter_links rl
   where rl.app_user_id = p_target_app_user_id
     and rl.verified = true
     and rl.is_current = true
   order by rl.valid_from desc, rl.link_id desc
   limit 1;

  -- R-INV-2 exact validation order
  if v_acct_recruiter_id is not null and v_person.recruiter_id is not null and v_acct_recruiter_id <> v_person.recruiter_id then
    raise exception 'RECRUITER_IDENTITY_CONFLICT' using errcode = 'PT409';
  end if;

  if v_acct_recruiter_id is not null and v_person.recruiter_id is null then
    if exists (
      select 1 from public.organization_persons p2
       where p2.recruiter_id = v_acct_recruiter_id
         and p2.person_id <> p_person_id
    ) then
      raise exception 'RECRUITER_IDENTITY_CONFLICT' using errcode = 'PT409';
    end if;
    if p_confirmed_recruiter_id is distinct from v_acct_recruiter_id then
      raise exception 'RECRUITER_LINK_MISMATCH' using errcode = 'PT409';
    end if;
  end if;

  v_effective_recruiter_id := coalesce(v_person.recruiter_id, v_acct_recruiter_id);

  if p_confirmed_recruiter_id is not null and v_effective_recruiter_id is distinct from p_confirmed_recruiter_id then
    raise exception 'RECRUITER_LINK_MISMATCH' using errcode = 'PT409';
  end if;

  if v_effective_recruiter_id is not null then
    select r.* into v_recruiter
      from public.recruiters r
     where r.recruiter_id = v_effective_recruiter_id;

    if exists (
      select 1
        from public.direct_entry_app_user_recruiter_links rl2
       where rl2.recruiter_id = v_effective_recruiter_id
         and rl2.verified = true
         and rl2.is_current = true
         and rl2.app_user_id <> p_target_app_user_id
    ) then
      raise exception 'RECRUITER_ALREADY_LINKED_TO_OTHER_ACCOUNT' using errcode = 'PT409';
    end if;
  end if;

  v_now := pg_catalog.clock_timestamp();

  -- Cross-domain guard under full locks
  if public.org_department__internal_subject_has_blocking_team_assignment(
       v_locked_recruiter_ids,
       v_locked_user_ids,
       v_today
     )
     and not public.org_department__internal_person_is_active_in_org(p_person_id, v_now) then
    raise exception 'PERSON_HAS_ACTIVE_TEAM_ASSIGNMENT' using errcode = 'PT409';
  end if;

  if v_person.status <> 'ACTIVE' then
    raise exception 'PERSON_INACTIVE' using errcode = 'PT409';
  end if;

  -- Tier 4 (Leave profile): lock & compute unified date immediately upon linking
  select lp.*
    into v_leave_profile
    from public.leave_employee_profiles lp
   where lp.app_user_id = p_target_app_user_id
   for update;

  if found then
    v_has_leave_profile := true;
  end if;

  v_unified_date := coalesce(
    case when v_has_leave_profile then v_leave_profile.work_start_date else null::date end,
    v_person.joined_on
  );

  select c.department_id, c.unit_kind
    into v_before_leave_dept_id, v_before_leave_unit_kind
    from public.org_department__internal_resolve_leave_classification(p_target_app_user_id, v_now) c;

  v_before := pg_catalog.jsonb_build_object(
    'account', public.direct_entry_app_user_projection(v_account),
    'person', public.org_department__internal_person_summary_projection(v_person, v_now)
  );

  select coalesce(max(l2.version), 0) + 1
    into v_next_ver
    from public.organization_account_person_links l2
   where l2.person_id = p_person_id;

  insert into public.organization_account_person_links (
    app_user_id,
    person_id,
    started_at,
    ended_at,
    source_kind,
    version,
    reason,
    created_by_app_user_id,
    created_at,
    updated_at
  )
  values (
    p_target_app_user_id,
    p_person_id,
    v_now,
    null,
    'ADMIN_MUTATION',
    v_next_ver,
    v_reason,
    p_app_user_id,
    v_now,
    v_now
  )
  returning * into v_new_link;

  v_reason_id := public.direct_entry_reason(p_app_user_id, v_reason);

  update public.direct_entry_app_users
     set display_name = v_person.full_name,
         version = v_account.version + 1,
         updated_at = v_now
   where app_user_id = p_target_app_user_id
   returning * into v_updated_account;

  if v_account.display_name is distinct from v_person.full_name then
    insert into public.direct_entry_app_user_revisions (
      app_user_id, version, actor_user_id, action, before_snapshot, after_snapshot, reason_id
    )
    values (
      p_target_app_user_id,
      v_updated_account.version,
      p_app_user_id,
      'display_name_update',
      pg_catalog.jsonb_build_object('display_name', v_account.display_name),
      pg_catalog.jsonb_build_object('display_name', v_person.full_name),
      v_reason_id
    );
  else
    insert into public.direct_entry_app_user_revisions (
      app_user_id, version, actor_user_id, action, before_snapshot, after_snapshot, reason_id
    )
    values (
      p_target_app_user_id,
      v_updated_account.version,
      p_app_user_id,
      'link_create',
      pg_catalog.jsonb_build_object('person_id', null),
      pg_catalog.jsonb_build_object('person_id', p_person_id),
      v_reason_id
    );
  end if;

  update public.organization_persons
     set recruiter_id = v_effective_recruiter_id,
         joined_on = coalesce(v_unified_date, v_person.joined_on),
         version = v_person.version + 1,
         updated_at = v_now,
         updated_by_app_user_id = p_app_user_id
   where person_id = p_person_id
   returning * into v_updated_person;

  if v_effective_recruiter_id is not null and v_recruiter.display_name is distinct from v_person.full_name then
    update public.recruiters
       set display_name = v_person.full_name
     where recruiter_id = v_effective_recruiter_id;

    perform public.direct_entry_bump_personnel_version(
      v_effective_recruiter_id,
      p_app_user_id,
      v_reason_id,
      public.direct_entry_personnel_snapshot(v_recruiter),
      pg_catalog.jsonb_set(
        public.direct_entry_personnel_snapshot(v_recruiter),
        '{display_name}',
        pg_catalog.to_jsonb(v_person.full_name),
        true
      )
    );
  end if;

  perform public.org_department__internal_sync_accounting_projection(
    p_target_app_user_id,
    p_app_user_id,
    v_reason,
    v_now
  );

  if v_has_leave_profile
     and v_unified_date is not null
     and v_leave_profile.work_start_date is distinct from v_unified_date
     and (
       v_leave_profile.official_effective_date is null
       or v_leave_profile.official_effective_date >= v_unified_date
     ) then
    update public.leave_employee_profiles
       set work_start_date = v_unified_date,
           row_version = row_version + 1,
           updated_at = pg_catalog.timezone('utc', pg_catalog.now()),
           updated_by_app_user_id = p_app_user_id
     where app_user_id = p_target_app_user_id;

    v_did_sync_leave_date := true;
    perform public.leave_management__internal_sync_employee_accruals(p_target_app_user_id, v_today);
  end if;

  if not v_did_sync_leave_date then
    perform public.org_department__internal_bump_leave_profile_version_on_org_change(
      p_target_app_user_id,
      v_before_leave_dept_id,
      v_before_leave_unit_kind,
      p_app_user_id,
      v_now
    );
  end if;

  v_after := pg_catalog.jsonb_build_object(
    'account', public.direct_entry_app_user_projection(v_updated_account),
    'person', public.org_department__internal_person_summary_projection(v_updated_person, v_now)
  );

  insert into public.organization_department_audit_events (
    target_app_user_id,
    target_person_id,
    link_id,
    actor_user_id,
    action,
    reason,
    before_snapshot,
    after_snapshot,
    idempotency_key,
    created_at
  )
  values (
    p_target_app_user_id,
    p_person_id,
    v_new_link.link_id,
    p_app_user_id,
    v_action,
    v_reason,
    v_before,
    v_after,
    p_idempotency_key,
    v_now
  );

  v_result := pg_catalog.jsonb_build_object(
    'replayed', false,
    'account_version', v_updated_account.version,
    'person_version', v_updated_person.version,
    'link', pg_catalog.jsonb_build_object(
      'link_id', v_new_link.link_id,
      'account_ref', p_target_app_user_id,
      'person_id', p_person_id,
      'employee_code', v_updated_person.employee_code,
      'full_name', v_updated_person.full_name,
      'started_at', public.org_department__internal_iso_utc(v_new_link.started_at),
      'source_kind', v_new_link.source_kind,
      'evidence_date', null,
      'version', v_new_link.version
    )
  );

  insert into public.organization_department_idempotency (
    actor_user_id,
    idempotency_key,
    action,
    target_ref,
    request_fingerprint,
    result_payload,
    created_at
  )
  values (
    p_app_user_id,
    p_idempotency_key,
    v_action,
    'account:' || p_target_app_user_id::text || ':person_link:' || p_person_id::text,
    p_request_fingerprint,
    v_result,
    v_now
  );

  return v_result;
end;
$function$;

revoke all on function public.org_department_link_account_person_admin(
  uuid, uuid, uuid, uuid, integer, integer, uuid, text, uuid, text
) from public, anon, authenticated, service_role;

grant execute on function public.org_department_link_account_person_admin(
  uuid, uuid, uuid, uuid, integer, integer, uuid, text, uuid, text
) to service_role;

-- =============================================================================
-- SECTION 5: Update hrp_profile__internal_build_unified (STABLE Read-Only)
-- =============================================================================

create or replace function public.hrp_profile__internal_build_unified(
  p_person_id uuid,
  p_unlinked_app_user_id uuid,
  p_viewer_mode text,
  p_can_edit_fields boolean,
  p_from_date date,
  p_to_date date,
  p_as_of_date date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today date := public.direct_entry_authorization_date();
  v_as_of date := coalesce(p_as_of_date, v_today);
  v_from date;
  v_to date;

  v_person public.organization_persons%rowtype;
  v_has_person boolean := false;
  v_active_link public.organization_account_person_links%rowtype;
  v_has_active_link boolean := false;

  v_target_app_user_id uuid := null;
  v_target_user public.direct_entry_app_users%rowtype;
  v_has_target_user boolean := false;
  v_target_login_id text := null;
  v_all_linked_app_user_ids uuid[] := array[]::uuid[];

  v_profile_state text;
  v_guidance text := null;

  v_leave_json jsonb;
  v_leave_work_start date := null;
  v_leave_official_date date := null;
  v_leave_emp_status text := 'UNCONFIGURED';
  v_effective_joined_on date := null;
  v_date_sync_status text := 'BOTH_MISSING';
  v_missing_fields text[] := array[]::text[];

  v_person_json jsonb := null;
  v_employment_dates_json jsonb;
  v_account_json jsonb := null;
  v_account_link_history jsonb := '[]'::jsonb;

  v_active_dept_id uuid := null;
  v_active_dept_json jsonb := null;
  v_dept_history jsonb := '[]'::jsonb;
  v_dept_head_assignments jsonb := '[]'::jsonb;
  v_has_active_dept_head boolean := false;

  v_recruiter_id uuid := null;
  v_recruiter_row public.recruiters%rowtype;
  v_has_recruiter boolean := false;
  v_rec_link_verified boolean := false;
  v_rec_link_is_current boolean := false;
  v_rec_link_suspended boolean := false;
  v_recruiter_json jsonb := null;
  v_current_teams jsonb := '[]'::jsonb;
  v_team_history jsonb := '[]'::jsonb;

  v_tl_assignments jsonb := '[]'::jsonb;
  v_has_effective_tl boolean := false;
  v_pm_assignments jsonb := '[]'::jsonb;
  v_has_effective_pm boolean := false;
  v_pa_assignments jsonb := '[]'::jsonb;
  v_has_effective_pa boolean := false;
  v_business_roles text[] := array[]::text[];
  v_app_authz_groups jsonb := '[]'::jsonb;

  v_hired_confirmed integer := 0;
  v_hired_direct integer := 0;
  v_hired_ctv integer := 0;
  v_proxy_by_others integer := 0;
  v_entered_for_others integer := 0;
  v_pending_transfer integer := 0;
  v_kpi_by_project jsonb := '[]'::jsonb;
  v_kpi_by_team jsonb := '[]'::jsonb;
  v_hist_recruiter_links jsonb := '[]'::jsonb;
  v_recruitment_kpi_json jsonb;

  v_branch_name text := 'Trụ sở chính (HQ)';
  v_slot_policy_name text := 'Mặc định';
  v_checkin_days integer := 0;
  v_pending_explanations integer := 0;
  v_approved_explanations integer := 0;
  v_attendance_json jsonb;

  v_active_obligations integer := 0;
  v_overdue_obligations integer := 0;
  v_submitted_reports integer := 0;
  v_active_delegations integer := 0;
  v_work_reports_json jsonb;

  v_approval_duties jsonb := '[]'::jsonb;
  v_leave_auth jsonb := null;
  v_is_full_admin boolean := false;
  v_can_review_changes boolean := false;
  v_can_review_holds boolean := false;
  v_can_review_work_reports boolean := false;

  v_audit_history jsonb := '[]'::jsonb;
begin
  -- Resolve period bounds
  if p_from_date is null and p_to_date is null then
    v_from := pg_catalog.make_date(
      pg_catalog.date_part('year', v_today)::integer,
      pg_catalog.date_part('month', v_today)::integer,
      1
    );
    v_to := v_today;
  elsif p_from_date is not null and p_to_date is null then
    v_from := p_from_date;
    v_to := v_today;
  elsif p_from_date is null and p_to_date is not null then
    v_from := pg_catalog.make_date(
      pg_catalog.date_part('year', p_to_date)::integer,
      pg_catalog.date_part('month', p_to_date)::integer,
      1
    );
    v_to := p_to_date;
  else
    v_from := p_from_date;
    v_to := p_to_date;
  end if;

  if v_from > v_to then
    raise exception 'HRP_PROFILE_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  -- Resolve identity state: LINKED | PERSON_ONLY | UNLINKED_ACCOUNT
  if p_person_id is not null then
    select p.*
      into v_person
      from public.organization_persons p
     where p.person_id = p_person_id;

    if not found then
      raise exception 'PERSON_NOT_FOUND' using errcode = 'PT404';
    end if;
    v_has_person := true;

    select l.*
      into v_active_link
      from public.organization_account_person_links l
     where l.person_id = p_person_id
       and l.ended_at is null
       and not public.direct_entry_authz__internal_is_external_account(l.app_user_id)
     order by l.started_at desc, l.link_id desc
     limit 1;

    if found then
      v_has_active_link := true;
      v_target_app_user_id := v_active_link.app_user_id;
      v_profile_state := 'LINKED';
    else
      v_profile_state := 'PERSON_ONLY';
    end if;

    select coalesce(pg_catalog.array_agg(distinct l.app_user_id), array[]::uuid[])
      into v_all_linked_app_user_ids
      from public.organization_account_person_links l
     where l.person_id = p_person_id;
  else
    v_profile_state := 'UNLINKED_ACCOUNT';
    v_target_app_user_id := p_unlinked_app_user_id;
    v_guidance := 'Tài khoản HRP này chưa được liên kết với hồ sơ nhân sự (organization_persons). Vui lòng liên hệ Quản trị viên để liên kết tài khoản tại trang Quản lý nhân sự tổ chức (/admin/organization/persons).';
    if v_target_app_user_id is not null then
      v_all_linked_app_user_ids := array[v_target_app_user_id];
    end if;
  end if;

  if v_target_app_user_id is not null then
    select u.*
      into v_target_user
      from public.direct_entry_app_users u
     where u.app_user_id = v_target_app_user_id;

    if found then
      v_has_target_user := true;
      select pg_catalog.lower(
               nullif(
                 pg_catalog.btrim(
                   pg_catalog.split_part(
                     coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                     pg_catalog.chr(64),
                     1
                   )
                 ),
                 ''
               )
             )
        into v_target_login_id
        from auth.users au
       where au.id = v_target_user.auth_subject;
    end if;
  end if;

  -- Compute leave readonly early so unified joined_on & missing_fields stay 100% aligned
  v_leave_json := public.hrp_profile__internal_compute_leave_readonly(v_target_app_user_id, v_as_of);
  v_leave_emp_status := coalesce(v_leave_json->>'employment_status', 'UNCONFIGURED');
  v_leave_work_start := nullif(v_leave_json->>'work_start_date', '')::date;
  v_leave_official_date := nullif(v_leave_json->>'official_effective_date', '')::date;
  v_effective_joined_on := case
    when v_has_person then coalesce(v_person.joined_on, v_leave_work_start)
    else v_leave_work_start
  end;
  v_date_sync_status := case
    when v_effective_joined_on is not null then 'MATCH'
    else 'BOTH_MISSING'
  end;

  if v_has_person then
    if v_person.phone is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'phone'); end if;
    if v_person.contact_email is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'contact_email'); end if;
    if v_person.address is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'address'); end if;
    if v_person.job_title is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'job_title'); end if;
    if v_effective_joined_on is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'joined_on'); end if;
    if v_leave_official_date is null then v_missing_fields := pg_catalog.array_append(v_missing_fields, 'leave_official_effective_date'); end if;

    v_person_json := pg_catalog.jsonb_build_object(
      'person_id', v_person.person_id,
      'employee_code', v_person.employee_code,
      'full_name', v_person.full_name,
      'status', v_person.status,
      'joined_on', case when v_effective_joined_on is null then null else v_effective_joined_on::text end,
      'phone', v_person.phone,
      'contact_email', v_person.contact_email,
      'address', v_person.address,
      'job_title', v_person.job_title,
      'recruiter_id', v_person.recruiter_id,
      'deactivated_at', public.org_department__internal_iso_utc(v_person.deactivated_at),
      'deactivate_reason', v_person.deactivate_reason,
      'version', v_person.version,
      'updated_at', public.org_department__internal_iso_utc(v_person.updated_at),
      'missing_fields', pg_catalog.to_jsonb(v_missing_fields)
    );
  end if;

  v_employment_dates_json := pg_catalog.jsonb_build_object(
    'joined_on', case when v_effective_joined_on is not null then v_effective_joined_on::text else null end,
    'org_joined_on', case when v_effective_joined_on is not null then v_effective_joined_on::text else null end,
    'leave_work_start_date', case when v_effective_joined_on is not null then v_effective_joined_on::text else null end,
    'leave_official_effective_date', case when v_leave_official_date is not null then v_leave_official_date::text else null end,
    'leave_employment_status', v_leave_emp_status,
    'date_sync_status', v_date_sync_status
  );

  -- Account & Account Link History
  if v_has_target_user then
    v_account_json := pg_catalog.jsonb_build_object(
      'app_user_id', v_target_user.app_user_id,
      'login_id', v_target_login_id,
      'display_name', v_target_user.display_name,
      'enabled', v_target_user.enabled,
      'started_at', case when v_has_active_link then public.org_department__internal_iso_utc(v_active_link.started_at) else null end,
      'source_kind', case when v_has_active_link then v_active_link.source_kind else null end,
      'evidence_date', case when v_has_active_link and v_active_link.evidence_date is not null then v_active_link.evidence_date::text else null end,
      'account_created_at', public.org_department__internal_iso_utc(v_target_user.created_at),
      'created_at', public.org_department__internal_iso_utc(v_target_user.created_at)
    );
  end if;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'link_id', l.link_id,
               'person_id', l.person_id,
               'app_user_id', l.app_user_id,
               'login_id', pg_catalog.lower(
                 nullif(
                   pg_catalog.btrim(
                     pg_catalog.split_part(
                       coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                       pg_catalog.chr(64),
                       1
                     )
                   ),
                   ''
                 )
               ),
               'display_name', u.display_name,
               'enabled', u.enabled,
               'is_active', (l.ended_at is null),
               'started_at', public.org_department__internal_iso_utc(l.started_at),
               'ended_at', public.org_department__internal_iso_utc(l.ended_at),
               'source_kind', l.source_kind,
               'evidence_date', case when l.evidence_date is null then null else l.evidence_date::text end,
               'reason', l.reason,
               'ended_reason', l.ended_reason
             )
             order by l.started_at desc, l.link_id desc
           ),
           '[]'::jsonb
         )
    into v_account_link_history
    from public.organization_account_person_links l
    join public.direct_entry_app_users u
      on u.app_user_id = l.app_user_id
    left join auth.users au
      on au.id = u.auth_subject
   where (v_has_person and l.person_id = p_person_id)
      or (not v_has_person and v_target_app_user_id is not null and l.app_user_id = v_target_app_user_id);

  -- Organization Departments & Department Head Assignments
  if v_has_person then
    select m.department_id,
           pg_catalog.jsonb_build_object(
             'membership_id', m.membership_id,
             'department_id', d.department_id,
             'system_key', d.system_key,
             'code', d.code,
             'name', d.name,
             'started_at', public.org_department__internal_iso_utc(m.started_at),
             'source_kind', m.source_kind,
             'evidence_date', case when m.evidence_date is null then null else m.evidence_date::text end
           )
      into v_active_dept_id, v_active_dept_json
      from public.organization_person_department_memberships m
      join public.organization_departments d
        on d.department_id = m.department_id
     where m.person_id = p_person_id
       and m.ended_at is null
     order by m.started_at desc, m.membership_id desc
     limit 1;

    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'membership_id', m.membership_id,
                 'department_id', d.department_id,
                 'system_key', d.system_key,
                 'code', d.code,
                 'name', d.name,
                 'is_active', (m.ended_at is null),
                 'started_at', public.org_department__internal_iso_utc(m.started_at),
                 'ended_at', public.org_department__internal_iso_utc(m.ended_at),
                 'source_kind', m.source_kind,
                 'evidence_date', case when m.evidence_date is null then null else m.evidence_date::text end,
                 'reason', m.reason,
                 'ended_reason', m.ended_reason
               )
               order by m.started_at desc, m.membership_id desc
             ),
             '[]'::jsonb
           )
      into v_dept_history
      from public.organization_person_department_memberships m
      join public.organization_departments d
        on d.department_id = m.department_id
     where m.person_id = p_person_id;

    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'head_assignment_id', h.head_assignment_id,
                 'department_id', d.department_id,
                 'system_key', d.system_key,
                 'code', d.code,
                 'name', d.name,
                 'is_active', (h.ended_at is null and d.is_active),
                 'started_at', public.org_department__internal_iso_utc(h.started_at),
                 'ended_at', public.org_department__internal_iso_utc(h.ended_at),
                 'source_kind', h.source_kind,
                 'evidence_date', case when h.evidence_date is null then null else h.evidence_date::text end
               )
               order by h.started_at desc, h.head_assignment_id desc
             ),
             '[]'::jsonb
           ),
           coalesce(bool_or(h.ended_at is null and d.is_active), false)
      into v_dept_head_assignments, v_has_active_dept_head
      from public.organization_department_heads h
      join public.organization_departments d
        on d.department_id = h.department_id
     where h.person_id = p_person_id;
  end if;

  -- Recruiter & Teams
  if v_has_person and v_person.recruiter_id is not null then
    v_recruiter_id := v_person.recruiter_id;
  elsif v_target_app_user_id is not null then
    select rl.recruiter_id
      into v_recruiter_id
      from public.direct_entry_app_user_recruiter_links rl
     where rl.app_user_id = v_target_app_user_id
     order by (rl.verified and rl.is_current) desc,
              (rl.verified and rl.suspended_by_account_disable) desc,
              rl.valid_from desc,
              rl.created_at desc,
              rl.link_id desc
     limit 1;
  end if;

  if v_recruiter_id is not null then
    select r.*
      into v_recruiter_row
      from public.recruiters r
     where r.recruiter_id = v_recruiter_id;

    if found then
      v_has_recruiter := true;

      if v_target_app_user_id is not null then
        select coalesce(rl.verified, false),
               coalesce(rl.is_current, false),
               coalesce(rl.suspended_by_account_disable, false)
          into v_rec_link_verified, v_rec_link_is_current, v_rec_link_suspended
          from public.direct_entry_app_user_recruiter_links rl
         where rl.app_user_id = v_target_app_user_id
           and rl.recruiter_id = v_recruiter_id
         order by (rl.verified and rl.is_current) desc,
                  rl.valid_from desc,
                  rl.created_at desc,
                  rl.link_id desc
         limit 1;
      end if;

      select coalesce(
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'membership_id', tm.membership_id,
                   'team_id', t.team_id,
                   'team_code', t.code,
                   'team_name', t.display_name,
                   'team_active', t.active,
                   'valid_from', tm.valid_from::text,
                   'valid_to', case when tm.valid_to is null then null else tm.valid_to::text end,
                   'is_current', tm.is_current
                 )
                 order by tm.valid_from desc, tm.created_at desc, tm.membership_id desc
               ) filter (where tm.is_current),
               '[]'::jsonb
             ),
             coalesce(
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'membership_id', tm.membership_id,
                   'team_id', t.team_id,
                   'team_code', t.code,
                   'team_name', t.display_name,
                   'team_active', t.active,
                   'valid_from', tm.valid_from::text,
                   'valid_to', case when tm.valid_to is null then null else tm.valid_to::text end,
                   'is_current', tm.is_current
                 )
                 order by tm.valid_from desc, tm.created_at desc, tm.membership_id desc
               ),
               '[]'::jsonb
             )
        into v_current_teams, v_team_history
        from public.recruiter_team_memberships tm
        join public.teams t
          on t.team_id = tm.team_id
       where tm.recruiter_id = v_recruiter_id;

      v_recruiter_json := pg_catalog.jsonb_build_object(
        'recruiter_id', v_recruiter_row.recruiter_id,
        'personnel_code', v_recruiter_row.personnel_code,
        'display_name', v_recruiter_row.display_name,
        'personnel_position', v_recruiter_row.personnel_position,
        'active', v_recruiter_row.active,
        'link_verified', coalesce(v_rec_link_verified, false),
        'link_is_current', coalesce(v_rec_link_is_current, false),
        'link_suspended_by_disable', coalesce(v_rec_link_suspended, false),
        'current_teams', coalesce(v_current_teams, '[]'::jsonb),
        'team_history', coalesce(v_team_history, '[]'::jsonb)
      );
    end if;
  end if;

  -- Team Leader Assignments (current & historical across active/historical accounts or recruiter)
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'assignment_id', row_data.assignment_id,
               'team_id', row_data.team_id,
               'team_code', row_data.team_code,
               'team_name', row_data.team_name,
               'team_active', row_data.team_active,
               'leader_app_user_id', row_data.leader_app_user_id,
               'leader_recruiter_id', row_data.leader_recruiter_id,
               'valid_from', row_data.valid_from::text,
               'valid_to', case when row_data.valid_to is null then null else row_data.valid_to::text end,
               'is_current', row_data.is_current,
               'suspended_by_account_disable', row_data.suspended_by_account_disable,
               'runtime_effective', row_data.runtime_effective
             )
             order by row_data.is_current desc, row_data.valid_from desc, row_data.created_at desc, row_data.assignment_id desc
           ),
           '[]'::jsonb
         ),
         coalesce(bool_or(row_data.runtime_effective and row_data.leader_app_user_id = v_target_app_user_id), false)
    into v_tl_assignments, v_has_effective_tl
    from (
      select tla.assignment_id,
             tla.team_id,
             t.code as team_code,
             t.display_name as team_name,
             t.active as team_active,
             tla.leader_app_user_id,
             tla.leader_recruiter_id,
             tla.valid_from,
             tla.valid_to,
             tla.is_current,
             tla.suspended_by_account_disable,
             tla.created_at,
             public.direct_entry__internal_team_leader_assignment_effective(tla.assignment_id, v_as_of) as runtime_effective
        from public.direct_entry_team_leader_assignments tla
        join public.teams t
          on t.team_id = tla.team_id
       where (
               pg_catalog.cardinality(v_all_linked_app_user_ids) > 0
               and tla.leader_app_user_id = any(v_all_linked_app_user_ids)
             )
          or (v_recruiter_id is not null and tla.leader_recruiter_id = v_recruiter_id)
    ) row_data;

  -- Project Manager Assignments (current & historical with runtime_effective + drift_reason)
  if v_recruiter_id is not null then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'assignment_id', pm.assignment_id,
                 'project_id', pm.project_id,
                 'project_name', pm.project_name,
                 'project_active', pm.project_active,
                 'valid_from', pm.valid_from::text,
                 'valid_to', case when pm.valid_to is null then null else pm.valid_to::text end,
                 'is_current', pm.is_current,
                 'revoked_at', public.org_department__internal_iso_utc(pm.revoked_at),
                 'runtime_effective', pm.runtime_effective,
                 'drift_reason', pm.drift_reason
               )
               order by pm.is_current desc, pm.valid_from desc, pm.created_at desc, pm.assignment_id desc
             ),
             '[]'::jsonb
           ),
           coalesce(bool_or(pm.runtime_effective), false)
      into v_pm_assignments, v_has_effective_pm
      from (
        select a.assignment_id,
               a.project_id,
               p.display_name as project_name,
               p.active as project_active,
               a.valid_from,
               a.valid_to,
               a.is_current,
               a.revoked_at,
               a.created_at,
               (
                 a.is_current
                 and a.revoked_at is null
                 and v_target_app_user_id is not null
                 and public.salary_advance__internal_is_effective_project_manager(
                   v_target_app_user_id, a.project_id, v_as_of
                 )
               ) as runtime_effective,
               case
                 when a.revoked_at is not null or a.valid_to is not null then null
                 when v_target_app_user_id is null then 'NO_ACTIVE_ACCOUNT_LINK'
                 when not coalesce(v_target_user.enabled, false) then 'ACCOUNT_DISABLED'
                 when not coalesce(v_recruiter_row.active, false) then 'RECRUITER_INACTIVE'
                 when not (coalesce(v_rec_link_verified, false) and coalesce(v_rec_link_is_current, false) and not coalesce(v_rec_link_suspended, false))
                   then 'RECRUITER_LINK_INACTIVE_OR_UNVERIFIED'
                 when a.valid_from > v_as_of
                   then 'OUTSIDE_EFFECTIVE_DATE'
                 when not a.is_current
                   then 'ASSIGNMENT_NOT_CURRENT'
                 when not public.salary_advance__internal_is_effective_project_manager(
                   v_target_app_user_id, a.project_id, v_as_of
                 ) then 'RECRUITER_LINK_CONFLICT'
                 when not p.active then 'PROJECT_INACTIVE'
                 else null
               end as drift_reason
          from public.direct_entry_project_manager_assignments a
          join public.direct_entry_projects p
            on p.project_id = a.project_id
         where a.manager_recruiter_id = v_recruiter_id
      ) pm;
  end if;

  -- Project Accountant Assignments (current & historical, with in_accounting_dept)
  if pg_catalog.cardinality(v_all_linked_app_user_ids) > 0 then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'assignment_id', pa_row.assignment_id,
                 'project_id', pa_row.project_id,
                 'project_name', pa_row.project_name,
                 'project_active', pa_row.project_active,
                 'accountant_user_id', pa_row.accountant_user_id,
                 'valid_from', pa_row.valid_from::text,
                 'valid_to', case when pa_row.valid_to is null then null else pa_row.valid_to::text end,
                 'is_current', pa_row.is_current,
                 'ended_at', public.org_department__internal_iso_utc(pa_row.ended_at),
                 'in_accounting_dept', pa_row.in_accounting_dept,
                 'runtime_effective', pa_row.runtime_effective
               )
               order by pa_row.is_current desc, pa_row.valid_from desc, pa_row.created_at desc, pa_row.assignment_id desc
             ),
             '[]'::jsonb
           ),
           coalesce(bool_or(pa_row.runtime_effective), false)
      into v_pa_assignments, v_has_effective_pa
      from (
        select pa.assignment_id,
               pa.project_id,
               p.display_name as project_name,
               p.active as project_active,
               pa.accountant_user_id,
               pa.valid_from,
               pa.valid_to,
               (pa.valid_to is null) as is_current,
               pa.ended_at,
               pa.created_at,
               public.org_department__internal_has_active_membership(
                 pa.accountant_user_id, 'ACCOUNTING', v_as_of
               ) as in_accounting_dept,
               (
                 pa.valid_to is null
                 and pa.valid_from <= v_as_of
                 and pa.accountant_user_id = v_target_app_user_id
                 and coalesce(v_target_user.enabled, false)
                 and public.org_department__internal_has_active_membership(
                   pa.accountant_user_id, 'ACCOUNTING', v_as_of
                 )
               ) as runtime_effective
          from public.vendor_finance_project_accountants pa
          join public.direct_entry_projects p
            on p.project_id = pa.project_id
         where pa.accountant_user_id = any(v_all_linked_app_user_ids)
      ) pa_row;
  end if;

  -- Business / contextual roles (explicitly separated from app_authz_groups)
  if v_has_active_dept_head then
    v_business_roles := pg_catalog.array_append(v_business_roles, 'DEPARTMENT_HEAD');
  end if;
  if v_has_effective_tl then
    v_business_roles := pg_catalog.array_append(v_business_roles, 'TEAM_LEADER');
  end if;
  if v_has_effective_pm then
    v_business_roles := pg_catalog.array_append(v_business_roles, 'PROJECT_MANAGER');
  end if;
  if v_has_effective_pa then
    v_business_roles := pg_catalog.array_append(v_business_roles, 'PROJECT_ACCOUNTANT');
  end if;

  -- App Authz Permission Groups (with cross_department_drift check)
  if v_target_app_user_id is not null then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'membership_id', gm.membership_id,
                 'group_id', g.group_id,
                 'group_code', g.code,
                 'group_name', g.name,
                 'is_system_admin', g.is_system_admin,
                 'group_active', g.active,
                 'department_id', g.department_id,
                 'department_code', gd.code,
                 'department_name', gd.name,
                 'department_system_key', gd.system_key,
                 'team_id', g.team_id,
                 'team_code', gt.code,
                 'team_name', gt.display_name,
                 'started_at', public.org_department__internal_iso_utc(gm.started_at),
                 'source_kind', gm.source_kind,
                 'is_protected', gm.is_protected,
                 'cross_department_drift', (
                   v_active_dept_id is not null
                   and g.department_id is distinct from v_active_dept_id
                 )
               )
               order by g.is_system_admin desc, g.code asc, gm.membership_id asc
             ),
             '[]'::jsonb
           )
      into v_app_authz_groups
      from public.authz_user_group_members gm
      join public.authz_user_groups g
        on g.group_id = gm.group_id
      join public.organization_departments gd
        on gd.department_id = g.department_id
      left join public.teams gt
        on gt.team_id = g.team_id
     where gm.app_user_id = v_target_app_user_id
       and gm.ended_at is null;
  end if;

  -- Recruitment KPI (strictly recruiter_id-keyed, 100% parity with Dashboard reporting)
  if v_recruiter_id is not null then
    with confirmed_entries as materialized (
      select e.entry_id,
             e.project_id,
             p.display_name as project_name,
             e.team_id,
             t.code as team_code,
             t.display_name as team_name,
             t.active as team_active,
             e.provider_type,
             e.collaborator_id,
             e.created_by_user_id
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
        join public.direct_entry_projects p
          on p.project_id = e.project_id
        left join public.teams t
          on t.team_id = e.team_id
       where s.state = 'SUBMITTED'
         and e.deleted_at is null
         and e.voided_at is null
         and e.recruiter_id = v_recruiter_id
         and e.intake_confirmation_status = 'CONFIRMED'
         and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) >= v_from
         and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) <= v_to
    )
    select count(*)::integer,
           count(*) filter (where ce.provider_type = 'hrp' and ce.collaborator_id is null)::integer,
           count(*) filter (where ce.provider_type = 'hrp' and ce.collaborator_id is not null)::integer,
           count(*) filter (where ce.created_by_user_id is distinct from v_target_app_user_id)::integer,
           coalesce((
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'project_id', bp.project_id,
                        'project_name', bp.project_name,
                        'hired_confirmed_count', bp.hired_confirmed_count,
                        'hired_direct_count', bp.hired_direct_count,
                        'hired_ctv_count', bp.hired_ctv_count
                      )
                      order by bp.hired_confirmed_count desc, bp.project_id asc
                    )
               from (
                 select ce2.project_id,
                        ce2.project_name,
                        count(*)::integer as hired_confirmed_count,
                        count(*) filter (where ce2.provider_type = 'hrp' and ce2.collaborator_id is null)::integer as hired_direct_count,
                        count(*) filter (where ce2.provider_type = 'hrp' and ce2.collaborator_id is not null)::integer as hired_ctv_count
                   from confirmed_entries ce2
                  group by ce2.project_id, ce2.project_name
               ) bp
           ), '[]'::jsonb),
           coalesce((
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'team_id', bt.team_id,
                        'team_code', bt.team_code,
                        'team_name', bt.team_name,
                        'team_active', bt.team_active,
                        'hired_confirmed_count', bt.hired_confirmed_count,
                        'hired_direct_count', bt.hired_direct_count,
                        'hired_ctv_count', bt.hired_ctv_count
                      )
                      order by bt.hired_confirmed_count desc, bt.team_code asc nulls last, bt.team_id asc nulls last
                    )
               from (
                 select ce3.team_id,
                        ce3.team_code,
                        ce3.team_name,
                        ce3.team_active,
                        count(*)::integer as hired_confirmed_count,
                        count(*) filter (where ce3.provider_type = 'hrp' and ce3.collaborator_id is null)::integer as hired_direct_count,
                        count(*) filter (where ce3.provider_type = 'hrp' and ce3.collaborator_id is not null)::integer as hired_ctv_count
                   from confirmed_entries ce3
                  group by ce3.team_id, ce3.team_code, ce3.team_name, ce3.team_active
               ) bt
           ), '[]'::jsonb)
      into v_hired_confirmed,
           v_hired_direct,
           v_hired_ctv,
           v_proxy_by_others,
           v_kpi_by_project,
           v_kpi_by_team
      from confirmed_entries ce;

    select count(*)::integer
      into v_pending_transfer
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where s.state = 'SUBMITTED'
       and e.deleted_at is null
       and e.voided_at is null
       and e.recruiter_id = v_recruiter_id
       and e.intake_confirmation_status = 'PENDING';
  end if;

  if v_target_app_user_id is not null then
    select count(*)::integer
      into v_entered_for_others
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where s.state = 'SUBMITTED'
       and e.deleted_at is null
       and e.voided_at is null
       and e.intake_confirmation_status = 'CONFIRMED'
       and e.created_by_user_id = v_target_app_user_id
       and e.recruiter_id is distinct from v_recruiter_id
       and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) >= v_from
       and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) <= v_to;
  end if;

  -- Historical account recruiter links (for account swaps with distinct recruiter_ids)
  if pg_catalog.cardinality(v_all_linked_app_user_ids) > 0 then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'app_user_id', hl.app_user_id,
                 'recruiter_id', hl.recruiter_id,
                 'personnel_code', hl.personnel_code,
                 'display_name', hl.display_name,
                 'valid_from', hl.valid_from::text,
                 'valid_to', case when hl.valid_to is null then null else hl.valid_to::text end,
                 'is_current', hl.is_current,
                 'hired_confirmed_count_in_period', hl.hired_confirmed_count_in_period
               )
               order by hl.valid_from desc, hl.recruiter_id asc
             ),
             '[]'::jsonb
           )
      into v_hist_recruiter_links
      from (
        select distinct on (rl.app_user_id, rl.recruiter_id)
               rl.app_user_id,
               rl.recruiter_id,
               r.personnel_code,
               r.display_name,
               rl.valid_from,
               rl.valid_to,
               rl.is_current,
               (
                 select count(*)::integer
                   from public.direct_entries e
                   join public.direct_entry_submissions s
                     on s.submission_id = e.submission_id
                  where s.state = 'SUBMITTED'
                    and e.deleted_at is null
                    and e.voided_at is null
                    and e.intake_confirmation_status = 'CONFIRMED'
                    and e.recruiter_id = rl.recruiter_id
                    and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) >= v_from
                    and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) <= v_to
               ) as hired_confirmed_count_in_period
          from public.direct_entry_app_user_recruiter_links rl
          join public.recruiters r
            on r.recruiter_id = rl.recruiter_id
         where rl.app_user_id = any(v_all_linked_app_user_ids)
           and rl.recruiter_id is distinct from v_recruiter_id
         order by rl.app_user_id, rl.recruiter_id, rl.valid_from desc, rl.created_at desc
      ) hl;
  end if;

  v_recruitment_kpi_json := pg_catalog.jsonb_build_object(
    'recruiter_id', v_recruiter_id,
    'has_recruiter_profile', v_has_recruiter,
    'hired_confirmed_count', coalesce(v_hired_confirmed, 0),
    'hired_direct_count', coalesce(v_hired_direct, 0),
    'hired_ctv_count', coalesce(v_hired_ctv, 0),
    'proxy_entered_by_others_count', coalesce(v_proxy_by_others, 0),
    'entered_for_others_count', coalesce(v_entered_for_others, 0),
    'pending_transfer_count', coalesce(v_pending_transfer, 0),
    'by_project', coalesce(v_kpi_by_project, '[]'::jsonb),
    'by_team_snapshot', coalesce(v_kpi_by_team, '[]'::jsonb),
    'historical_account_recruiter_links', coalesce(v_hist_recruiter_links, '[]'::jsonb)
  );

  -- Attendance (strictly read-only)
  if v_target_app_user_id is not null then
    select coalesce(
             (
               select b.display_name
                 from public.attendance_branch_assignments ba
                 join public.attendance_branches b
                   on b.branch_id = ba.branch_id
                where ba.app_user_id = v_target_app_user_id
                  and ba.revoked_at is null
                  and ba.valid_from <= v_as_of
                  and (ba.valid_to is null or v_as_of < ba.valid_to)
                order by ba.valid_from desc, ba.created_at desc, ba.assignment_id desc
                limit 1
             ),
             'Trụ sở chính (HQ)'
           )
      into v_branch_name;

    select coalesce(
             (
               select sp.display_name
                 from public.attendance_slot_policy_assignments pa
                 join public.attendance_slot_policy_profiles sp
                   on sp.profile_id = pa.profile_id
                where pa.app_user_id = v_target_app_user_id
                  and not pa.superseded_same_day
                  and pa.revoked_at is null
                  and pa.valid_from <= v_as_of
                  and (pa.valid_to is null or v_as_of < pa.valid_to)
                order by pa.valid_from desc, pa.assigned_at desc, pa.assignment_id desc
                limit 1
             ),
             'Mặc định'
           )
      into v_slot_policy_name;

    select count(distinct c.business_date)::integer
      into v_checkin_days
      from public.attendance_checkins c
     where c.app_user_id = v_target_app_user_id
       and c.business_date >= v_from
       and c.business_date <= v_to;

    select count(*) filter (where ae.status = 'PENDING')::integer,
           count(*) filter (
             where ae.status = 'APPROVED'
               and ae.business_date >= v_from
               and ae.business_date <= v_to
           )::integer
      into v_pending_explanations, v_approved_explanations
      from public.attendance_explanations ae
     where ae.app_user_id = v_target_app_user_id;
  end if;

  v_attendance_json := pg_catalog.jsonb_build_object(
    'branch_name', v_branch_name,
    'slot_policy_name', v_slot_policy_name,
    'period_checkin_days_count', coalesce(v_checkin_days, 0),
    'pending_explanations_count', coalesce(v_pending_explanations, 0),
    'approved_explanations_count', coalesce(v_approved_explanations, 0),
    'deep_link', case when p_viewer_mode = 'ADMIN' then '/admin/attendance' else '/leave?tab=explanations' end
  );

  -- Work Reports (strictly read-only)
  if v_target_app_user_id is not null then
    select count(*) filter (
             where o.obligation_status = 'ACTIVE'
               and o.period_start_date <= v_to
               and o.period_end_date >= v_from
           )::integer,
           count(*) filter (
             where o.obligation_status = 'ACTIVE'
               and o.due_at < v_now
               and (o.reopened_until is null or o.reopened_until < v_now)
               and not exists (
                 select 1
                   from public.work_report_submissions ws
                  where ws.obligation_id = o.obligation_id
                    and ws.state in ('COMPLETED', 'PENDING_REVIEW', 'APPROVED')
               )
           )::integer
      into v_active_obligations, v_overdue_obligations
      from public.work_report_obligations o
     where o.assignee_app_user_id = v_target_app_user_id;

    select count(*)::integer
      into v_submitted_reports
      from public.work_report_submissions ws
     where ws.assignee_app_user_id = v_target_app_user_id
       and ws.state in ('COMPLETED', 'PENDING_REVIEW', 'APPROVED', 'REJECTED')
       and ws.first_submitted_at is not null
       and (ws.first_submitted_at at time zone 'Asia/Ho_Chi_Minh')::date >= v_from
       and (ws.first_submitted_at at time zone 'Asia/Ho_Chi_Minh')::date <= v_to;

    select count(*)::integer
      into v_active_delegations
      from public.work_report_delegations wd
     where (wd.delegate_app_user_id = v_target_app_user_id or wd.grantor_user_id = v_target_app_user_id)
       and wd.state = 'ACTIVE'
       and wd.is_current = true
       and wd.effective_from <= v_now
       and wd.effective_to >= v_now;
  end if;

  v_work_reports_json := pg_catalog.jsonb_build_object(
    'active_obligations_count', coalesce(v_active_obligations, 0),
    'overdue_obligations_count', coalesce(v_overdue_obligations, 0),
    'submitted_in_period_count', coalesce(v_submitted_reports, 0),
    'active_delegations_count', coalesce(v_active_delegations, 0),
    'deep_link', '/work-reports/my-reports'
  );

  -- Approval Responsibilities (read-only list of active duties with exact deep-link paths)
  if v_has_target_user
     and v_target_user.enabled
     and not public.direct_entry_authz__internal_is_external_account(v_target_user.app_user_id) then
    begin
      v_leave_auth := public.leave_management__internal_resolve_authority(
        v_target_user.auth_subject,
        v_target_user.app_user_id
      );
    exception when insufficient_privilege then
      v_leave_auth := null;
    end;

    if coalesce((v_leave_auth->>'can_approve_requests')::boolean, false) then
      v_approval_duties := v_approval_duties || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'code', 'LEAVE_AND_EXPLANATION_APPROVER',
          'label', 'Duyệt đơn nghỉ phép & giải trình chấm công',
          'scope_summary', case
            when coalesce((v_leave_auth->>'is_full_admin')::boolean, false) or coalesce((v_leave_auth->>'is_bod')::boolean, false)
              then 'Toàn công ty (Admin/BoD)'
            when coalesce((v_leave_auth->>'is_department_approver')::boolean, false)
              then 'Trưởng bộ phận'
            when coalesce((v_leave_auth->>'is_team_leader')::boolean, false)
              then 'Trưởng nhóm (Team Leader)'
            else 'Đơn chờ duyệt được chỉ định'
          end,
          'deep_link', '/leave?tab=approvals'
        )
      );
    end if;

    v_is_full_admin := (
      public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'entry_admin', 'ALL', null)
      and public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'recruiter_master_manage', 'ALL', null)
      and public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'team_master_manage', 'ALL', null)
    );

    v_can_review_changes := (
      v_is_full_admin
      or v_has_effective_pm
      or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'change_review', 'ALL', null)
      or exists (
        select 1
          from public.teams t
         where t.active
           and t.code <> '__system_vendor__'
           and public.direct_entry_authz__internal_has_paired_capability(
             v_target_user.app_user_id, 'change_review', 'CONTEXT_TEAM', t.team_id::text
           )
      )
    );

    if v_can_review_changes then
      v_approval_duties := v_approval_duties || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'code', 'CHANGE_REQUEST_REVIEWER',
          'label', 'Duyệt yêu cầu thay đổi hồ sơ NLĐ',
          'scope_summary', case
            when v_is_full_admin or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'change_review', 'ALL', null)
              then 'Toàn hệ thống'
            when v_has_effective_pm
              then 'Dự án phụ trách (PM)'
            else 'Phạm vi nhóm (Team)'
          end,
          'deep_link', '/direct-entry/change-requests'
        )
      );
    end if;

    v_can_review_holds := (
      v_is_full_admin
      or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'entry_admin', 'ALL', null)
      or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'entry_privileged_edit', 'ALL', null)
      or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'change_review', 'ALL', null)
    );

    if v_can_review_holds then
      v_approval_duties := v_approval_duties || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'code', 'WORKER_REVIEW_HOLD_REVIEWER',
          'label', 'Xử lý hồ sơ NLĐ chờ duyệt định danh / trùng CCCD',
          'scope_summary', 'Toàn hệ thống',
          'deep_link', '/direct-entry'
        )
      );
    end if;

    if v_has_effective_pa then
      v_approval_duties := v_approval_duties || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'code', 'SALARY_ADVANCE_PROJECT_ACCOUNTANT',
          'label', 'Kế toán dự án duyệt ứng lương & quyết toán',
          'scope_summary', 'Dự án được phân công (Phòng Kế toán)',
          'deep_link', '/salary-advances'
        )
      );
    end if;

    v_can_review_work_reports := (
      v_is_full_admin
      or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'report_review', 'ALL', null)
      or exists (
        select 1
          from public.teams t
         where t.active
           and t.code <> '__system_vendor__'
           and public.direct_entry_authz__internal_has_paired_capability(
             v_target_user.app_user_id, 'report_review', 'CONTEXT_TEAM', t.team_id::text
           )
      )
      or exists (
        select 1
          from public.work_report_delegations wd
         where wd.delegate_app_user_id = v_target_user.app_user_id
           and wd.capability = 'report_review'
           and wd.state = 'ACTIVE'
           and wd.is_current = true
           and wd.effective_from <= v_now
           and wd.effective_to >= v_now
      )
    );

    if v_can_review_work_reports then
      v_approval_duties := v_approval_duties || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'code', 'WORK_REPORT_REVIEWER_OR_DELEGATE',
          'label', 'Duyệt báo cáo công việc (hoặc được ủy quyền duyệt)',
          'scope_summary', case
            when v_is_full_admin or public.direct_entry_authz__internal_has_paired_capability(v_target_user.app_user_id, 'report_review', 'ALL', null)
              then 'Toàn hệ thống'
            else 'Phạm vi nhóm / Ủy quyền'
          end,
          'deep_link', '/work-reports/reviews'
        )
      );
    end if;
  end if;

  -- Audit History (latest 30 org audit events for person_id; plus for ADMIN, latest 15 account revisions)
  if v_has_person then
    with org_audits as (
      select 'ORG_AUDIT'::text as source,
             ae.audit_event_id as event_id,
             ae.action,
             ae.reason,
             ae.actor_user_id as actor_app_user_id,
             actor_u.display_name as actor_display_name,
             null::uuid as target_app_user_id,
             null::integer as version,
             ae.before_snapshot,
             ae.after_snapshot,
             ae.created_at
        from public.organization_department_audit_events ae
        left join public.direct_entry_app_users actor_u
          on actor_u.app_user_id = ae.actor_user_id
       where ae.target_person_id = p_person_id
       order by ae.created_at desc, ae.audit_event_id desc
       limit 30
    ),
    account_revs as (
      select 'ACCOUNT_REVISION'::text as source,
             rev.revision_id as event_id,
             rev.action,
             rr.reason_text as reason,
             rev.actor_user_id as actor_app_user_id,
             actor_u.display_name as actor_display_name,
             rev.app_user_id as target_app_user_id,
             rev.version,
             rev.before_snapshot,
             rev.after_snapshot,
             rev.created_at
        from public.direct_entry_app_user_revisions rev
        left join public.direct_entry_restricted_reasons rr
          on rr.reason_id = rev.reason_id
        left join public.direct_entry_app_users actor_u
          on actor_u.app_user_id = rev.actor_user_id
       where p_viewer_mode = 'ADMIN'
         and pg_catalog.cardinality(v_all_linked_app_user_ids) > 0
         and rev.app_user_id = any(v_all_linked_app_user_ids)
       order by rev.created_at desc, rev.version desc, rev.revision_id desc
       limit 15
    ),
    combined_audit as (
      select * from org_audits
      union all
      select * from account_revs
    )
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'source', ca.source,
                 'event_id', ca.event_id,
                 'action', ca.action,
                 'reason', ca.reason,
                 'actor_app_user_id', ca.actor_app_user_id,
                 'actor_display_name', ca.actor_display_name,
                 'target_app_user_id', ca.target_app_user_id,
                 'version', ca.version,
                 'before_snapshot', ca.before_snapshot,
                 'after_snapshot', ca.after_snapshot,
                 'created_at', public.org_department__internal_iso_utc(ca.created_at)
               )
               order by ca.created_at desc, ca.event_id desc
             ),
             '[]'::jsonb
           )
      into v_audit_history
      from combined_audit ca;
  end if;

  return pg_catalog.jsonb_build_object(
    'profile_state', v_profile_state,
    'viewer_mode', p_viewer_mode,
    'can_edit_fields', p_can_edit_fields,
    'guidance', v_guidance,
    'period', pg_catalog.jsonb_build_object(
      'from_date', v_from::text,
      'to_date', v_to::text,
      'as_of_date', v_as_of::text
    ),
    'person', v_person_json,
    'employment_dates', v_employment_dates_json,
    'account', v_account_json,
    'account_link_history', coalesce(v_account_link_history, '[]'::jsonb),
    'organization_and_projects', pg_catalog.jsonb_build_object(
      'active_department', v_active_dept_json,
      'department_history', coalesce(v_dept_history, '[]'::jsonb),
      'department_head_assignments', coalesce(v_dept_head_assignments, '[]'::jsonb),
      'recruiter', v_recruiter_json,
      'team_leader_assignments', coalesce(v_tl_assignments, '[]'::jsonb),
      'project_manager_assignments', coalesce(v_pm_assignments, '[]'::jsonb),
      'project_accountant_assignments', coalesce(v_pa_assignments, '[]'::jsonb),
      'business_roles', pg_catalog.to_jsonb(v_business_roles),
      'app_authz_groups', coalesce(v_app_authz_groups, '[]'::jsonb)
    ),
    'recruitment_kpi', v_recruitment_kpi_json,
    'attendance_leave_work', pg_catalog.jsonb_build_object(
      'leave', v_leave_json,
      'attendance', v_attendance_json,
      'work_reports', v_work_reports_json,
      'approval_responsibilities', coalesce(v_approval_duties, '[]'::jsonb)
    ),
    'audit_history', coalesce(v_audit_history, '[]'::jsonb)
  );
end;
$function$;

revoke all on function public.hrp_profile__internal_build_unified(uuid, uuid, text, boolean, date, date, date)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 6: Idempotent 1-Transaction Backfill Sync (joined_on <-> work_start_date)
-- =============================================================================

do $backfill_unify_dates$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_pair record;
  v_unified_date date;
begin
  for v_pair in
    select p.person_id,
           p.joined_on as person_joined_on,
           l.app_user_id,
           (lp.app_user_id is not null) as has_leave_profile,
           lp.work_start_date as leave_work_start_date,
           lp.official_effective_date as leave_official_effective_date
      from public.organization_account_person_links l
      join public.organization_persons p
        on p.person_id = l.person_id
      left join public.leave_employee_profiles lp
        on lp.app_user_id = l.app_user_id
     where l.ended_at is null
       and not public.direct_entry_authz__internal_is_external_account(l.app_user_id)
     order by p.person_id asc, l.app_user_id asc
  loop
    -- Prioritize leave_employee_profiles.work_start_date so official_effective_date >= work_start_date
    -- and existing leave_lots accrual history are never violated.
    v_unified_date := coalesce(v_pair.leave_work_start_date, v_pair.person_joined_on);

    if v_unified_date is not null then
      if v_pair.person_joined_on is distinct from v_unified_date then
        update public.organization_persons
           set joined_on = v_unified_date,
               version = version + 1,
               updated_at = v_now
         where person_id = v_pair.person_id;
      end if;

      if v_pair.has_leave_profile
         and v_pair.leave_work_start_date is distinct from v_unified_date
         and (
           v_pair.leave_official_effective_date is null
           or v_pair.leave_official_effective_date >= v_unified_date
         ) then
        update public.leave_employee_profiles
           set work_start_date = v_unified_date,
               row_version = row_version + 1,
               updated_at = pg_catalog.timezone('utc', pg_catalog.now())
         where app_user_id = v_pair.app_user_id;
      end if;
    end if;
  end loop;
end
$backfill_unify_dates$;

-- =============================================================================
-- SECTION 7: Owner Alignment & Fail-Closed Security / ACL / Parity Postcheck
-- =============================================================================

do $postcheck$
declare
  v_write_rpcs text[] := array[
    'public.leave_management_upsert_employee_profile_admin(uuid, uuid, uuid, text, text, date, date, date, integer, integer, text, text, text)',
    'public.org_department_create_person_admin(uuid, uuid, text, text, date, uuid, uuid, integer, uuid, text, uuid, text)',
    'public.org_department_update_person_admin(uuid, uuid, uuid, integer, text, text, date, text, text, uuid, text)',
    'public.org_department_link_account_person_admin(uuid, uuid, uuid, uuid, integer, integer, uuid, text, uuid, text)'
  ];
  v_read_rpcs text[] := array[
    'public.hrp_profile_get_me(uuid, uuid, date, date, date)',
    'public.hrp_profile_get_detail_admin(uuid, uuid, uuid, date, date, date)'
  ];
  v_internal_read_fns text[] := array[
    'public.hrp_profile__internal_build_unified(uuid, uuid, text, boolean, date, date, date)'
  ];
  v_unique_fn_names text[] := array[
    'leave_management_upsert_employee_profile_admin',
    'org_department_create_person_admin',
    'org_department_update_person_admin',
    'org_department_link_account_person_admin',
    'hrp_profile_get_me',
    'hrp_profile_get_detail_admin',
    'hrp_profile__internal_build_unified'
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
  v_drift_count integer := 0;
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'HRP unify joined_on/work_start_date postcheck failed: base owner missing or lacks BYPASSRLS'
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
      raise exception 'HRP unify joined_on/work_start_date postcheck failed: expected 1 overload for %, got %', v_fn_name, v_overload_count
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_write_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'HRP unify joined_on/work_start_date postcheck failed: missing write RPC %', v_sig
        using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);
    execute pg_catalog.format('grant execute on function %s to service_role', v_sig);

    select p.prosecdef, p.provolatile, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or v_rec.provolatile <> 'v'
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'HRP unify joined_on/work_start_date postcheck failed: definer/VOLATILE/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'HRP unify joined_on/work_start_date postcheck failed: write RPC ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_read_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'HRP unify joined_on/work_start_date postcheck failed: missing read RPC %', v_sig
        using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);
    execute pg_catalog.format('grant execute on function %s to service_role', v_sig);

    select p.prosecdef, p.provolatile, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or v_rec.provolatile <> 's'
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'HRP unify joined_on/work_start_date postcheck failed: definer/STABLE/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'HRP unify joined_on/work_start_date postcheck failed: read RPC ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_read_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'HRP unify joined_on/work_start_date postcheck failed: missing internal fn %', v_sig
        using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);

    select p.prosecdef, p.provolatile, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or v_rec.provolatile <> 's'
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'HRP unify joined_on/work_start_date postcheck failed: internal definer/STABLE/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'HRP unify joined_on/work_start_date postcheck failed: internal ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  -- Assert 0 open linked internal pairs remain with p.joined_on distinct from lp.work_start_date
  -- (whenever lp exists and the official_effective_date >= work_start_date constraint permits syncing).
  select count(*)::integer
    into v_drift_count
    from public.organization_account_person_links l
    join public.organization_persons p
      on p.person_id = l.person_id
    join public.leave_employee_profiles lp
      on lp.app_user_id = l.app_user_id
   where l.ended_at is null
     and not public.direct_entry_authz__internal_is_external_account(l.app_user_id)
     and p.joined_on is distinct from lp.work_start_date
     and (
       lp.work_start_date is not null
       or lp.official_effective_date is null
       or lp.official_effective_date >= p.joined_on
     );

  if v_drift_count > 0 then
    raise exception 'HRP unify joined_on/work_start_date postcheck failed: % open linked internal pair(s) still have date drift', v_drift_count
      using errcode = '55000';
  end if;
end
$postcheck$;

commit;
