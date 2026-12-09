-- =============================================================================
-- HRP Staff Profile: Auto Employee Code (`HRP0001`..`HRP9999`..`HRP10000`+),
-- Bulk Normalization of Non-Compliant `employee_code` Values, and Idempotent
-- Auto Backfill of Unlinked Internal Accounts
--
-- Scope (100% forward migration, single transaction):
--   1. Create `public.organization_persons_employee_code_seq` + internal
--      `SECURITY DEFINER` allocator `public.org_department__internal_allocate_employee_code()`
--      (revoked from PUBLIC/anon/authenticated/service_role).
--   2. Update `public.org_department_create_person_admin(...)` (exact 12-arg
--      signature preserved) to auto-allocate `HRPxxxx` when `p_employee_code` is
--      NULL or blank/whitespace, checking deterministic auto-code idempotency
--      BEFORE advancing the sequence, while preserving all explicit-code guards.
--   3. Idempotent DO block (never modifies `direct_entry_app_users` login/email
--      or `auth.users.email`):
--      - 3.A Normalize existing `public.organization_persons` rows whose
--            `employee_code` does not match `^HRP[0-9]{4,}$` (handling case
--            collisions against `organization_persons_lower_code_uidx`) and
--            sync the sequence to the max existing numeric suffix.
--      - 3.B Auto backfill unlinked internal accounts (`not is_external_account`,
--            no active link, resolved `login_id` not in `('ngattt', 'admin')`)
--            with safe HRP recruiter binding, `ACTIVE`/`INACTIVE` status,
--            `RECRUITMENT` membership on active blocking team assignments, and
--            non-destructive leave classification version sync.
--   4. Owner alignment & fail-closed `$postcheck$`.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Auto Employee Code Sequence & Internal Allocator
-- =============================================================================

create sequence if not exists public.organization_persons_employee_code_seq
  as bigint
  start with 1
  increment by 1
  minvalue 1
  no maxvalue
  cache 1;

revoke all on sequence public.organization_persons_employee_code_seq
  from public, anon, authenticated, service_role;

create or replace function public.org_department__internal_allocate_employee_code()
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_num bigint;
  v_code text;
begin
  loop
    v_num := pg_catalog.nextval('public.organization_persons_employee_code_seq');
    v_code := 'HRP' || case
      when v_num < 10000 then pg_catalog.lpad(v_num::text, 4, '0')
      else v_num::text
    end;

    if not exists (
      select 1
        from public.organization_persons p
       where pg_catalog.lower(p.employee_code) = pg_catalog.lower(v_code)
    ) then
      return v_code;
    end if;
  end loop;
end;
$function$;

revoke all on function public.org_department__internal_allocate_employee_code()
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Update org_department_create_person_admin (Auto-Code + Idempotency)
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
          p_joined_on,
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
      p_joined_on,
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

    perform public.org_department__internal_bump_leave_profile_version_on_org_change(
      p_account_ref,
      v_before_leave_dept_id,
      v_before_leave_unit_kind,
      p_app_user_id,
      v_now
    );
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
-- SECTION 3: Idempotent Bulk Normalization & Auto Backfill (Single Transaction)
-- =============================================================================

do $normalize_and_backfill$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today date := public.direct_entry_authorization_date();
  v_norm_person_ids uuid[];
  v_person_id uuid;
  v_candidate_num bigint := 1;
  v_candidate_code text;
  v_max_code_num bigint;
  v_recruitment_dept_id uuid := null;
  v_user record;
  v_cand_recruiter_id uuid;
  v_recruiter_display_name text;
  v_bind_recruiter_id uuid;
  v_clean_disp text;
  v_clean_rec text;
  v_clean_login text;
  v_full_name text;
  v_code text;
  v_new_person_id uuid;
  v_link_started_at timestamptz;
  v_before_leave_dept_id uuid;
  v_before_leave_unit_kind text;
  v_sync_leave_reg pg_catalog.regprocedure := pg_catalog.to_regprocedure(
    'public.org_department__internal_sync_leave_classification(uuid, timestamptz)'
  );
begin
  -- ---------------------------------------------------------------------------
  -- 3.A Bulk normalize existing non-compliant organization_persons.employee_code
  -- ---------------------------------------------------------------------------
  select coalesce(
           pg_catalog.array_agg(
             p.person_id
             order by coalesce(p.joined_on::timestamptz, p.created_at) asc,
                      p.created_at asc,
                      p.person_id asc
           ),
           array[]::uuid[]
         )
    into v_norm_person_ids
    from public.organization_persons p
   where p.employee_code !~ '^HRP[0-9]{4,}$';

  if cardinality(v_norm_person_ids) > 0 then
    -- Park non-compliant rows first so case variants like 'hrp0001' never collide on lower_code_uidx.
    update public.organization_persons p
       set employee_code = '__MIG_NORM_' || pg_catalog.replace(p.person_id::text, '-', '')
     where p.person_id = any(v_norm_person_ids);

    foreach v_person_id in array v_norm_person_ids loop
      loop
        v_candidate_code := 'HRP' || case
          when v_candidate_num < 10000 then pg_catalog.lpad(v_candidate_num::text, 4, '0')
          else v_candidate_num::text
        end;
        exit when not exists (
          select 1
            from public.organization_persons p
           where pg_catalog.lower(p.employee_code) = pg_catalog.lower(v_candidate_code)
              or (
                p.employee_code ~ '^HRP[0-9]{4,}$'
                and pg_catalog.ltrim(pg_catalog.substr(p.employee_code, 4), '0') = v_candidate_num::text
              )
        );
        v_candidate_num := v_candidate_num + 1;
      end loop;

      update public.organization_persons p
         set employee_code = v_candidate_code,
             version = p.version + 1,
             updated_at = v_now
       where p.person_id = v_person_id;

      v_candidate_num := v_candidate_num + 1;
    end loop;
  end if;

  select pg_catalog.max(pg_catalog.substr(p.employee_code, 4)::bigint)
    into v_max_code_num
    from public.organization_persons p
   where p.employee_code ~ '^HRP[0-9]{4,}$'
     and pg_catalog.length(pg_catalog.ltrim(pg_catalog.substr(p.employee_code, 4), '0')) <= 18;

  if v_max_code_num is not null and v_max_code_num >= 1 then
    perform pg_catalog.setval('public.organization_persons_employee_code_seq', v_max_code_num, true);
  else
    perform pg_catalog.setval('public.organization_persons_employee_code_seq', 1, false);
  end if;

  -- ---------------------------------------------------------------------------
  -- 3.B Auto backfill unlinked internal accounts (never touch login_id/email)
  -- ---------------------------------------------------------------------------
  select d.department_id
    into v_recruitment_dept_id
    from public.organization_departments d
   where d.code = 'RECRUITMENT'
     and d.is_active = true
   order by (d.system_key = 'RECRUITMENT') desc, d.created_at asc, d.department_id asc
   limit 1;

  for v_user in
    select u.app_user_id,
           u.display_name,
           u.enabled,
           u.created_at,
           u.updated_at,
           coalesce(
             nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(pg_catalog.to_jsonb(u)->>'login_id', ''))), ''),
             pg_catalog.lower(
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
             ''
           ) as resolved_login_id
      from public.direct_entry_app_users u
      left join auth.users au on au.id = u.auth_subject
     where not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
       and not exists (
         select 1
           from public.organization_account_person_links l
          where l.app_user_id = u.app_user_id
            and l.ended_at is null
       )
       and coalesce(
             nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(pg_catalog.to_jsonb(u)->>'login_id', ''))), ''),
             pg_catalog.lower(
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
             ''
           ) not in ('ngattt', 'admin')
     order by u.created_at asc, u.app_user_id asc
  loop
    v_cand_recruiter_id := null;
    v_recruiter_display_name := null;
    v_bind_recruiter_id := null;

    select rl.recruiter_id, r.display_name
      into v_cand_recruiter_id, v_recruiter_display_name
      from public.direct_entry_app_user_recruiter_links rl
      join public.recruiters r on r.recruiter_id = rl.recruiter_id
     where rl.app_user_id = v_user.app_user_id
       and rl.verified = true
       and (rl.is_current = true or rl.suspended_by_account_disable = true)
     order by rl.is_current desc, rl.valid_from desc, rl.link_id desc
     limit 1;

    if v_cand_recruiter_id is not null
       and exists (
         select 1
           from public.recruiter_provider_memberships rm
          where rm.recruiter_id = v_cand_recruiter_id
            and rm.provider_type = 'hrp'
            and rm.vendor_id is null
       )
       and not exists (
         select 1
           from public.organization_persons p
          where p.recruiter_id = v_cand_recruiter_id
       )
       and not exists (
         select 1
           from public.direct_entry_app_user_recruiter_links rl2
          where rl2.recruiter_id = v_cand_recruiter_id
            and rl2.verified = true
            and rl2.is_current = true
            and rl2.app_user_id <> v_user.app_user_id
       ) then
      v_bind_recruiter_id := v_cand_recruiter_id;
    end if;

    v_code := public.org_department__internal_allocate_employee_code();

    v_clean_disp := pg_catalog.btrim(
      pg_catalog.regexp_replace(coalesce(v_user.display_name, ''), '[\x00-\x1F\x7F]+', ' ', 'g')
    );
    v_clean_rec := pg_catalog.btrim(
      pg_catalog.regexp_replace(coalesce(v_recruiter_display_name, ''), '[\x00-\x1F\x7F]+', ' ', 'g')
    );
    v_clean_login := pg_catalog.btrim(
      pg_catalog.regexp_replace(coalesce(v_user.resolved_login_id, ''), '[\x00-\x1F\x7F]+', ' ', 'g')
    );

    if v_clean_disp <> '' and (v_clean_login = '' or pg_catalog.lower(v_clean_disp) <> pg_catalog.lower(v_clean_login)) then
      v_full_name := v_clean_disp;
    elsif v_clean_rec <> '' and (v_clean_login = '' or pg_catalog.lower(v_clean_rec) <> pg_catalog.lower(v_clean_login)) then
      v_full_name := v_clean_rec;
    else
      v_full_name := coalesce(nullif(v_clean_disp, ''), nullif(v_clean_rec, ''), nullif(v_clean_login, ''), v_code);
    end if;

    v_full_name := pg_catalog.btrim(pg_catalog.left(v_full_name, 160));
    if v_full_name = '' then
      v_full_name := v_code;
    end if;

    select greatest(v_now, coalesce(pg_catalog.max(l.ended_at), v_now))
      into v_link_started_at
      from public.organization_account_person_links l
     where l.app_user_id = v_user.app_user_id;

    v_before_leave_dept_id := null;
    v_before_leave_unit_kind := 'UNCLASSIFIED';
    if v_user.enabled then
      select c.department_id, c.unit_kind
        into v_before_leave_dept_id, v_before_leave_unit_kind
        from public.org_department__internal_resolve_leave_classification(v_user.app_user_id, v_now) c;
    end if;

    insert into public.organization_persons (
      employee_code,
      full_name,
      joined_on,
      status,
      recruiter_id,
      version,
      deactivated_at,
      deactivated_by_user_id,
      deactivate_reason,
      created_by_app_user_id,
      updated_by_app_user_id,
      created_at,
      updated_at
    )
    values (
      v_code,
      v_full_name,
      null,
      case when v_user.enabled then 'ACTIVE' else 'INACTIVE' end,
      v_bind_recruiter_id,
      1,
      case when v_user.enabled then null else coalesce(v_user.updated_at, v_now) end,
      null,
      case when v_user.enabled then null else 'Backfill tự động cho tài khoản nội bộ đã khóa đăng nhập' end,
      null,
      null,
      v_now,
      v_now
    )
    returning person_id into v_new_person_id;

    insert into public.organization_account_person_links (
      app_user_id,
      person_id,
      started_at,
      ended_at,
      source_kind,
      evidence_date,
      version,
      reason,
      created_by_app_user_id,
      created_at,
      updated_at
    )
    values (
      v_user.app_user_id,
      v_new_person_id,
      v_link_started_at,
      null,
      'BACKFILL_CURRENT_STATE_ONLY',
      null,
      1,
      'Backfill tự động hồ sơ nhân sự từ tài khoản nội bộ',
      null,
      v_now,
      v_now
    );

    if v_user.enabled then
      if v_recruitment_dept_id is not null
         and public.org_department__internal_subject_has_blocking_team_assignment(
           case when v_bind_recruiter_id is not null then array[v_bind_recruiter_id] else array[]::uuid[] end,
           array[v_user.app_user_id],
           v_today
         ) then
        insert into public.organization_person_department_memberships (
          person_id,
          department_id,
          started_at,
          ended_at,
          source_kind,
          evidence_date,
          version,
          reason,
          created_by_app_user_id,
          created_at,
          updated_at
        )
        values (
          v_new_person_id,
          v_recruitment_dept_id,
          v_link_started_at,
          null,
          'BACKFILL_CURRENT_STATE_ONLY',
          null,
          1,
          'Backfill tự động phòng Tuyển dụng do đang gắn team tuyển dụng',
          null,
          v_now,
          v_now
        );
      end if;

      perform public.org_department__internal_bump_leave_profile_version_on_org_change(
        v_user.app_user_id,
        v_before_leave_dept_id,
        v_before_leave_unit_kind,
        null::uuid,
        v_now
      );

      if v_sync_leave_reg is not null then
        execute 'select public.org_department__internal_sync_leave_classification($1, $2)'
          using v_user.app_user_id, v_now;
      end if;
    end if;
  end loop;
end
$normalize_and_backfill$;

-- =============================================================================
-- SECTION 4: Owner Alignment & Fail-Closed Postcheck
-- =============================================================================

do $postcheck$
declare
  v_service_rpcs text[] := array[
    'public.org_department_create_person_admin(uuid, uuid, text, text, date, uuid, uuid, integer, uuid, text, uuid, text)'
  ];
  v_internal_secdef_fns text[] := array[
    'public.org_department__internal_allocate_employee_code()'
  ];
  v_unique_fn_names text[] := array[
    'org_department_create_person_admin',
    'org_department__internal_allocate_employee_code'
  ];
  v_fn_name text;
  v_overload_count integer;
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_seq_oid oid;
  v_seq_owner oid;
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
    raise exception 'HRP auto employee code postcheck failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  -- Sequence existence, owner alignment, and zero non-owner privileges
  v_seq_oid := pg_catalog.to_regclass('public.organization_persons_employee_code_seq');
  if v_seq_oid is null then
    raise exception 'HRP auto employee code postcheck failed: sequence missing'
      using errcode = '55000';
  end if;

  select c.relowner into v_seq_owner from pg_catalog.pg_class c where c.oid = v_seq_oid;
  if v_can_set_owner and v_seq_owner is distinct from v_base_owner_oid then
    execute pg_catalog.format('alter sequence public.organization_persons_employee_code_seq owner to %I', v_base_owner);
  end if;
  revoke all on sequence public.organization_persons_employee_code_seq
    from public, anon, authenticated, service_role;

  if pg_catalog.has_sequence_privilege('public', v_seq_oid, 'USAGE, SELECT, UPDATE')
     or pg_catalog.has_sequence_privilege('anon', v_seq_oid, 'USAGE, SELECT, UPDATE')
     or pg_catalog.has_sequence_privilege('authenticated', v_seq_oid, 'USAGE, SELECT, UPDATE')
     or pg_catalog.has_sequence_privilege('service_role', v_seq_oid, 'USAGE, SELECT, UPDATE') then
    raise exception 'HRP auto employee code postcheck failed: sequence ACL exposed'
      using errcode = '55000';
  end if;

  -- Verify FORCE RLS & guard triggers remain intact
  if not exists (
    select 1
      from pg_catalog.pg_class c
     where c.oid = 'public.organization_persons'::pg_catalog.regclass
       and c.relrowsecurity = true
       and c.relforcerowsecurity = true
  ) then
    raise exception 'HRP auto employee code postcheck failed: organization_persons missing FORCE RLS'
      using errcode = '55000';
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_trigger t
     where t.tgrelid = 'public.organization_persons'::pg_catalog.regclass
       and t.tgname = 'organization_persons_guard_trg'
       and not t.tgisinternal
       and t.tgenabled <> 'D'
  ) then
    raise exception 'HRP auto employee code postcheck failed: organization_persons_guard_trg missing or disabled'
      using errcode = '55000';
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_trigger t
     where t.tgrelid = 'public.organization_account_person_links'::pg_catalog.regclass
       and t.tgname = 'organization_account_person_links_invariants_guard_trg'
       and not t.tgisinternal
       and t.tgenabled <> 'D'
  ) then
    raise exception 'HRP auto employee code postcheck failed: link invariants trigger missing or disabled'
      using errcode = '55000';
  end if;

  -- Verify normalization and backfill completeness
  if exists (
    select 1
      from public.organization_persons p
     where p.employee_code !~ '^HRP[0-9]{4,}$'
  ) then
    raise exception 'HRP auto employee code postcheck failed: non-compliant employee_code remains'
      using errcode = '55000';
  end if;

  if exists (
    select 1
      from public.direct_entry_app_users u
      left join auth.users au on au.id = u.auth_subject
     where not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
       and not exists (
         select 1
           from public.organization_account_person_links l
          where l.app_user_id = u.app_user_id
            and l.ended_at is null
       )
       and coalesce(
             nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(pg_catalog.to_jsonb(u)->>'login_id', ''))), ''),
             pg_catalog.lower(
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
             ''
           ) not in ('ngattt', 'admin')
  ) then
    raise exception 'HRP auto employee code postcheck failed: unlinked eligible internal account remains'
      using errcode = '55000';
  end if;

  foreach v_fn_name in array v_unique_fn_names loop
    select count(*)::integer
      into v_overload_count
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = v_fn_name;

    if v_overload_count <> 1 then
      raise exception 'HRP auto employee code postcheck failed: expected 1 overload for %, got %', v_fn_name, v_overload_count
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'HRP auto employee code postcheck failed: missing service RPC %', v_sig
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
      raise exception 'HRP auto employee code postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'HRP auto employee code postcheck failed: RPC ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_secdef_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'HRP auto employee code postcheck failed: missing internal fn %', v_sig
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
      raise exception 'HRP auto employee code postcheck failed: internal definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'HRP auto employee code postcheck failed: internal ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;
