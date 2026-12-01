-- =============================================================================
-- Worker & Vendor Account Provisioning Authorization (append-only forward migration)
--
-- Scope:
--   1. Extend capability constraints (`authz_role_capabilities_cap_chk`,
--      `authz_user_group_capabilities_cap_chk` preserving ended `vendor_referrer_manage`,
--      `authz_direct_capability_grants_cap_chk`) with `'worker_account_provision'`
--      and `'vendor_account_provision'`.
--   2. Extend `authz_direct_capability_grants_source_chk` to allow
--      `'DIRECT_ACCOUNT_GRANT'`.
--   3. Update `direct_entry_authz__trg_guard_user_group_capability()` to allow
--      both capabilities on SYSTEM_ADMIN and non-team department groups (forbid on
--      team groups), and seed both capabilities onto active SYSTEM_ADMIN and any
--      active group holding the Full Admin triple.
--   4. Update `direct_entry_authz_create_group_admin` and
--      `direct_entry_authz_update_group_admin` to keep `'worker_account_provision'`
--      and `'vendor_account_provision'` coupled on grant or revoke.
--   5. Add 3 Full-Admin-gated `service_role` RPCs for listing, granting, and
--      revoking coupled direct account grants (`DIRECT_ACCOUNT_GRANT` @ `ALL`),
--      refusing to target partner or worker accounts.
--   6. Update `direct_entry_authz__internal_resolve_effective_grants(uuid)` and
--      `direct_entry_resolve_actor_context(uuid)` to project `DIRECT_ACCOUNT_GRANT`
--      rows for `'worker_account_provision'` and `'vendor_account_provision'`.
--   7. Add internal guard `direct_entry_assert_actor_external_account_provisioner`
--      and update `partner_account_provision_begin`, `partner_account_provision_finalize`,
--      and `partner_account_preflight_conflicts_admin` (preserving exact signatures).
--   8. Fail-closed postcheck verifying owners, SECURITY DEFINER, search_path,
--      ACLs, and seeded group capabilities.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Extend Capability & Direct Grant Source Constraints
-- =============================================================================

alter table public.authz_role_capabilities
  drop constraint authz_role_capabilities_cap_chk;

alter table public.authz_role_capabilities
  add constraint authz_role_capabilities_cap_chk check (capability in (
    'entry_create',
    'entry_own',
    'entry_team',
    'entry_admin',
    'entry_restore',
    'submission_create',
    'change_request_create',
    'change_review',
    'entry_privileged_edit',
    'employment_status.request',
    'employment_status.review',
    'employment_status.apply',
    'document_upload',
    'document_view',
    'recruiter_master_manage',
    'team_master_manage',
    'audit_view',
    'catalog_master_manage',
    'team_manager_assign',
    'report_form_manage',
    'report_assign',
    'report_view',
    'report_analytics_view',
    'report_review',
    'report_delegate',
    'vendor_finance_view',
    'vendor_finance_record',
    'duplicate_cccd_withdraw',
    'worker_edit_history_view',
    'bulletin_manage',
    'worker_account_provision',
    'vendor_account_provision'
  ));

alter table public.authz_direct_capability_grants
  drop constraint authz_direct_capability_grants_cap_chk;

alter table public.authz_direct_capability_grants
  add constraint authz_direct_capability_grants_cap_chk check (capability in (
    'entry_create',
    'entry_own',
    'entry_team',
    'entry_admin',
    'entry_restore',
    'submission_create',
    'change_request_create',
    'change_review',
    'entry_privileged_edit',
    'employment_status.request',
    'employment_status.review',
    'employment_status.apply',
    'document_upload',
    'document_view',
    'recruiter_master_manage',
    'team_master_manage',
    'audit_view',
    'catalog_master_manage',
    'team_manager_assign',
    'report_form_manage',
    'report_assign',
    'report_view',
    'report_analytics_view',
    'report_review',
    'report_delegate',
    'vendor_finance_view',
    'vendor_finance_record',
    'duplicate_cccd_withdraw',
    'worker_edit_history_view',
    'bulletin_manage',
    'worker_account_provision',
    'vendor_account_provision'
  ));

alter table public.authz_direct_capability_grants
  drop constraint authz_direct_capability_grants_source_chk;

alter table public.authz_direct_capability_grants
  add constraint authz_direct_capability_grants_source_chk
  check (source_kind in ('EXCEPTION_GRANT', 'BACKFILL_EXCEPTION', 'DIRECT_ACCOUNT_GRANT'));

alter table public.authz_user_group_capabilities
  drop constraint authz_user_group_capabilities_cap_chk;

alter table public.authz_user_group_capabilities
  add constraint authz_user_group_capabilities_cap_chk check (
    capability in (
      'entry_create',
      'entry_own',
      'entry_team',
      'entry_admin',
      'entry_restore',
      'submission_create',
      'change_request_create',
      'change_review',
      'entry_privileged_edit',
      'employment_status.request',
      'employment_status.review',
      'employment_status.apply',
      'document_upload',
      'document_view',
      'recruiter_master_manage',
      'team_master_manage',
      'audit_view',
      'catalog_master_manage',
      'team_manager_assign',
      'report_form_manage',
      'report_assign',
      'report_view',
      'report_analytics_view',
      'report_review',
      'report_delegate',
      'vendor_finance_view',
      'vendor_finance_record',
      'duplicate_cccd_withdraw',
      'worker_edit_history_view',
      'bulletin_manage',
      'worker_account_provision',
      'vendor_account_provision'
    )
    or (capability = 'vendor_referrer_manage' and ended_at is not null)
  );

-- =============================================================================
-- SECTION 2: Guard Trigger & Role / Group Seeding
-- =============================================================================

create or replace function public.direct_entry_authz__trg_guard_user_group_capability()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_group public.authz_user_groups%rowtype;
begin
  if tg_op = 'DELETE' then
    raise exception 'AUTHZ_GROUP_CAPABILITY_DELETE_FORBIDDEN' using errcode = '55000';
  end if;

  select g.* into v_group
    from public.authz_user_groups g
   where g.group_id = new.group_id;
  if not found then
    raise exception 'GROUP_NOT_FOUND' using errcode = 'P0002';
  end if;

  if tg_op = 'UPDATE' then
    if old.ended_at is not null then
      raise exception 'AUTHZ_GROUP_CAPABILITY_HISTORY_IMMUTABLE' using errcode = '55000';
    end if;
    if old.group_id <> new.group_id
       or old.capability <> new.capability
       or old.started_at <> new.started_at then
      raise exception 'AUTHZ_GROUP_CAPABILITY_HISTORY_IMMUTABLE' using errcode = '55000';
    end if;
    if v_group.is_system_admin
       and new.ended_at is not null
       and not (old.capability = 'vendor_referrer_manage' and old.ended_at is null) then
      raise exception 'GROUP_SYSTEM_ADMIN_IMMUTABLE' using errcode = 'PT409';
    end if;
    return new;
  end if;

  -- Enforce strict group capability ceilings on INSERT
  -- ('worker_account_provision' & 'vendor_account_provision' allowed on SYSTEM_ADMIN and non-team department groups)
  if v_group.is_system_admin then
    if new.capability in (
      'catalog_master_manage',
      'team_manager_assign',
      'report_form_manage',
      'report_assign',
      'report_review',
      'report_delegate',
      'vendor_finance_view',
      'vendor_finance_record',
      'vendor_referrer_manage'
    ) then
      raise exception 'GROUP_CAPABILITY_FORBIDDEN_FOR_SYSTEM_ADMIN' using errcode = '22023';
    end if;
  elsif v_group.team_id is not null then
    if new.capability not in (
      'entry_team',
      'team_manager_assign',
      'change_review',
      'report_view',
      'report_analytics_view',
      'report_assign',
      'report_review',
      'report_delegate',
      'worker_edit_history_view',
      'entry_create',
      'entry_own',
      'submission_create',
      'document_upload',
      'document_view',
      'change_request_create',
      'employment_status.request'
    ) then
      raise exception 'GROUP_CAPABILITY_FORBIDDEN_FOR_TEAM_GROUP' using errcode = '22023';
    end if;
  else
    if new.capability in (
      'entry_admin',
      'entry_team',
      'entry_restore',
      'entry_privileged_edit',
      'change_review',
      'employment_status.review',
      'employment_status.apply',
      'team_manager_assign',
      'report_view',
      'report_analytics_view',
      'vendor_finance_record',
      'vendor_referrer_manage'
    ) then
      raise exception 'GROUP_CAPABILITY_FORBIDDEN_FOR_DEPARTMENT_GROUP' using errcode = '22023';
    end if;
  end if;

  return new;
end;
$function$;

revoke all on function public.direct_entry_authz__trg_guard_user_group_capability()
  from public, anon, authenticated, service_role;

insert into public.authz_role_capabilities (role_code, capability, scope_template, retired_compat, sort_order) values
  ('ADMIN', 'worker_account_provision', 'ALL', false, 23),
  ('ADMIN', 'vendor_account_provision', 'ALL', false, 24)
on conflict (role_code, capability) do nothing;

insert into public.authz_user_group_capabilities (group_id, capability, reason)
select g.group_id, cap.capability, 'Khởi tạo quyền cấp tài khoản NLĐ và Vendor cho nhóm quản trị'
  from public.authz_user_groups g
  cross join (values ('worker_account_provision'), ('vendor_account_provision')) as cap(capability)
 where g.active = true
   and g.team_id is null
   and (
     g.is_system_admin = true
     or (
       exists (
         select 1
           from public.authz_user_group_capabilities c
          where c.group_id = g.group_id
            and c.ended_at is null
            and c.capability = 'entry_admin'
       )
       and exists (
         select 1
           from public.authz_user_group_capabilities c
          where c.group_id = g.group_id
            and c.ended_at is null
            and c.capability = 'recruiter_master_manage'
       )
       and exists (
         select 1
           from public.authz_user_group_capabilities c
          where c.group_id = g.group_id
            and c.ended_at is null
            and c.capability = 'team_master_manage'
       )
     )
   )
on conflict (group_id, capability) where ended_at is null do nothing;

-- =============================================================================
-- SECTION 3: Coupled Create / Update Group Admin RPCs
-- =============================================================================

create or replace function public.direct_entry_authz_create_group_admin(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_code text,
  p_name text,
  p_description text,
  p_department_id uuid,
  p_team_id uuid,
  p_capabilities text[],
  p_module_roles jsonb,
  p_reason text,
  p_idempotency_key uuid,
  p_request_hash text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_op text := 'AUTHZ_GROUP_CREATED';
  v_code text := upper(nullif(pg_catalog.btrim(p_code), ''));
  v_name text := nullif(pg_catalog.btrim(p_name), '');
  v_desc text := coalesce(pg_catalog.btrim(p_description), '');
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_dept public.organization_departments%rowtype;
  v_team public.teams%rowtype;
  v_existing_idem public.authz_group_idempotency%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_group public.authz_user_groups%rowtype;
  v_raw_caps text[];
  v_cap text;
  v_mr jsonb;
  v_mr_module text;
  v_mr_role text;
  v_result jsonb;
begin
  perform public.direct_entry_authz__internal_assert_full_admin(p_auth_subject, p_actor_app_user_id);

  if v_code is null or v_code !~ '^[A-Z][A-Z0-9_]{1,63}$' or v_code = 'SYSTEM_ADMIN' then
    raise exception 'GROUP_CODE_INVALID' using errcode = '22023';
  end if;
  if v_name is null or pg_catalog.length(v_name) not between 2 and 128 then
    raise exception 'GROUP_NAME_INVALID' using errcode = '22023';
  end if;
  if pg_catalog.length(v_desc) > 500 then
    raise exception 'GROUP_DESCRIPTION_INVALID' using errcode = '22023';
  end if;
  if p_department_id is null then
    raise exception 'GROUP_DEPARTMENT_REQUIRED' using errcode = '22023';
  end if;
  if p_idempotency_key is null or p_request_hash is null or p_request_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'AUTHZ_VALIDATION_ERROR' using errcode = '22023';
  end if;
  if v_reason is not null and pg_catalog.length(v_reason) not between 3 and 500 then
    raise exception 'AUTHZ_REASON_INVALID' using errcode = '22023';
  end if;
  if p_module_roles is not null and pg_catalog.jsonb_typeof(p_module_roles) <> 'array' then
    raise exception 'GROUP_MODULE_ROLES_INVALID' using errcode = '22023';
  end if;

  -- Lock actor + idempotency slot
  perform 1
    from public.direct_entry_app_users u
   where u.app_user_id = p_actor_app_user_id
   for update;

  perform public.direct_entry_authz__internal_assert_full_admin(p_auth_subject, p_actor_app_user_id);

  select i.* into v_existing_idem
    from public.authz_group_idempotency i
   where i.actor_app_user_id = p_actor_app_user_id
     and i.operation_name = v_op
     and i.target_key = 'group_code:' || v_code
     and i.idempotency_key = p_idempotency_key::text
   for update;

  if found then
    if v_existing_idem.request_hash <> p_request_hash then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    return v_existing_idem.response_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  select d.* into v_dept
    from public.organization_departments d
   where d.department_id = p_department_id
     and d.is_active = true;
  if not found then
    raise exception 'DEPARTMENT_NOT_FOUND' using errcode = '22023';
  end if;

  if p_team_id is not null then
    select t.* into v_team
      from public.teams t
     where t.team_id = p_team_id
       and t.active = true
       and t.code <> '__system_vendor__';
    if not found then
      raise exception 'TEAM_NOT_FOUND' using errcode = '22023';
    end if;
  end if;

  if exists (select 1 from public.authz_user_groups g where g.code = v_code) then
    raise exception 'GROUP_CODE_CONFLICT' using errcode = 'PT409';
  end if;

  insert into public.authz_user_groups (
    code, name, description, department_id, team_id, is_system_admin, active,
    version, created_by_app_user_id, updated_by_app_user_id, created_at, updated_at
  ) values (
    v_code, v_name, v_desc, p_department_id, p_team_id, false, true,
    1, p_actor_app_user_id, p_actor_app_user_id, v_now, v_now
  ) returning * into v_group;

  v_raw_caps := coalesce(
    array(
      select distinct nullif(pg_catalog.btrim(x), '')
        from unnest(coalesce(p_capabilities, array[]::text[])) as x
       where nullif(pg_catalog.btrim(x), '') is not null
       order by 1 asc
    ),
    array[]::text[]
  );

  -- Couple worker_account_provision & vendor_account_provision on create
  if 'worker_account_provision' = any(v_raw_caps)
     or 'vendor_account_provision' = any(v_raw_caps) then
    v_raw_caps := array(
      select distinct c
        from unnest(v_raw_caps || array['worker_account_provision', 'vendor_account_provision']) as c
       order by 1 asc
    );
  end if;

  foreach v_cap in array v_raw_caps loop
    if p_team_id is not null then
      if v_cap not in (
        'entry_team', 'team_manager_assign', 'change_review',
        'report_view', 'report_analytics_view', 'report_assign',
        'report_review', 'report_delegate', 'worker_edit_history_view',
        'entry_create', 'entry_own', 'submission_create',
        'document_upload', 'document_view', 'change_request_create',
        'employment_status.request'
      ) then
        raise exception 'GROUP_CAPABILITY_FORBIDDEN_FOR_TEAM_GROUP' using errcode = '22023';
      end if;
    else
      if v_cap in (
        'entry_admin', 'entry_team', 'entry_restore', 'entry_privileged_edit',
        'change_review', 'employment_status.review', 'employment_status.apply',
        'team_manager_assign', 'report_view', 'report_analytics_view', 'vendor_finance_record',
        'vendor_referrer_manage'
      ) then
        raise exception 'GROUP_CAPABILITY_FORBIDDEN_FOR_DEPARTMENT_GROUP' using errcode = '22023';
      end if;
    end if;

    insert into public.authz_user_group_capabilities (
      group_id, capability, started_at, granted_by_app_user_id, reason, created_at
    ) values (
      v_group.group_id, v_cap, v_now, p_actor_app_user_id, v_reason, v_now
    );
  end loop;

  if p_module_roles is not null then
    for v_mr in
      select value from pg_catalog.jsonb_array_elements(p_module_roles)
    loop
      if pg_catalog.jsonb_typeof(v_mr) <> 'object' then
        raise exception 'GROUP_MODULE_ROLES_INVALID' using errcode = '22023';
      end if;
      v_mr_module := nullif(pg_catalog.btrim(v_mr->>'module_code'), '');
      v_mr_role := nullif(pg_catalog.btrim(v_mr->>'role_code'), '');
      if v_mr_module is null or v_mr_role is null then
        raise exception 'GROUP_MODULE_ROLES_INVALID' using errcode = '22023';
      end if;
      insert into public.authz_user_group_module_roles (
        group_id, module_code, role_code, started_at, granted_by_app_user_id, reason, created_at
      ) values (
        v_group.group_id, v_mr_module, v_mr_role, v_now, p_actor_app_user_id, v_reason, v_now
      )
      on conflict (group_id, module_code, role_code) where ended_at is null do nothing;
    end loop;
  end if;

  v_result := pg_catalog.jsonb_build_object(
    'group_id', v_group.group_id,
    'code', v_group.code,
    'name', v_group.name,
    'description', v_group.description,
    'department_id', v_group.department_id,
    'team_id', v_group.team_id,
    'is_system_admin', v_group.is_system_admin,
    'active', v_group.active,
    'version', v_group.version,
    'capabilities', coalesce((
      select pg_catalog.jsonb_agg(gc.capability order by gc.capability asc)
        from public.authz_user_group_capabilities gc
       where gc.group_id = v_group.group_id and gc.ended_at is null
    ), '[]'::jsonb),
    'module_roles', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object('module_code', mr.module_code, 'role_code', mr.role_code)
        order by mr.module_code asc, mr.role_code asc
      )
        from public.authz_user_group_module_roles mr
       where mr.group_id = v_group.group_id and mr.ended_at is null
    ), '[]'::jsonb),
    'replayed', false
  );

  insert into public.authz_group_audit_events (
    actor_auth_subject, actor_app_user_id, group_id, operation_name,
    before_payload, after_payload, reason, created_at
  ) values (
    p_auth_subject, p_actor_app_user_id, v_group.group_id, v_op,
    null, v_result, v_reason, v_now
  );

  insert into public.authz_group_idempotency (
    actor_app_user_id, operation_name, target_key, idempotency_key,
    request_hash, response_payload, created_at
  ) values (
    p_actor_app_user_id, v_op, 'group_code:' || v_code, p_idempotency_key::text,
    p_request_hash, v_result, v_now
  );

  return v_result;
end;
$function$;

revoke all on function public.direct_entry_authz_create_group_admin(uuid, uuid, text, text, text, uuid, uuid, text[], jsonb, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_authz_create_group_admin(uuid, uuid, text, text, text, uuid, uuid, text[], jsonb, text, uuid, text)
  to service_role;

create or replace function public.direct_entry_authz_update_group_admin(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_group_id uuid,
  p_expected_version integer,
  p_name text,
  p_description text,
  p_department_id uuid,
  p_team_id uuid,
  p_active boolean,
  p_capabilities text[],
  p_module_roles jsonb,
  p_reason text,
  p_idempotency_key uuid,
  p_request_hash text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_op text := 'AUTHZ_GROUP_UPDATED';
  v_name text := nullif(pg_catalog.btrim(p_name), '');
  v_desc text := coalesce(pg_catalog.btrim(p_description), '');
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_existing_idem public.authz_group_idempotency%rowtype;
  v_group public.authz_user_groups%rowtype;
  v_dept public.organization_departments%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_before jsonb;
  v_had_worker boolean := false;
  v_had_vendor boolean := false;
  v_new_caps text[];
  v_want_worker boolean := false;
  v_want_vendor boolean := false;
  v_cap text;
  v_mr jsonb;
  v_mr_module text;
  v_mr_role text;
  v_mr_pairs text[] := array[]::text[];
  v_member_id uuid;
  v_result jsonb;
begin
  perform public.direct_entry_authz__internal_assert_full_admin(p_auth_subject, p_actor_app_user_id);

  if p_group_id is null
     or p_expected_version is null
     or p_expected_version < 1
     or p_department_id is null
     or p_active is null
     or p_idempotency_key is null
     or p_request_hash is null
     or p_request_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'AUTHZ_VALIDATION_ERROR' using errcode = '22023';
  end if;
  if v_name is null or pg_catalog.length(v_name) not between 2 and 128 then
    raise exception 'GROUP_NAME_INVALID' using errcode = '22023';
  end if;
  if pg_catalog.length(v_desc) > 500 then
    raise exception 'GROUP_DESCRIPTION_INVALID' using errcode = '22023';
  end if;
  if v_reason is not null and pg_catalog.length(v_reason) not between 3 and 500 then
    raise exception 'AUTHZ_REASON_INVALID' using errcode = '22023';
  end if;
  if p_module_roles is not null and pg_catalog.jsonb_typeof(p_module_roles) <> 'array' then
    raise exception 'GROUP_MODULE_ROLES_INVALID' using errcode = '22023';
  end if;

  select g.* into v_group
    from public.authz_user_groups g
   where g.group_id = p_group_id
   for update;

  if not found then
    raise exception 'GROUP_NOT_FOUND' using errcode = 'P0002';
  end if;

  for v_member_id in
    select u.app_user_id
      from public.direct_entry_app_users u
     where u.app_user_id = p_actor_app_user_id
        or u.app_user_id in (
          select m.app_user_id
            from public.authz_user_group_members m
           where m.group_id = p_group_id
             and m.ended_at is null
        )
     order by u.app_user_id asc
     for update
  loop
    null;
  end loop;

  perform public.direct_entry_authz__internal_assert_full_admin(p_auth_subject, p_actor_app_user_id);

  select i.* into v_existing_idem
    from public.authz_group_idempotency i
   where i.actor_app_user_id = p_actor_app_user_id
     and i.operation_name = v_op
     and i.target_key = 'group:' || p_group_id::text
     and i.idempotency_key = p_idempotency_key::text
   for update;

  if found then
    if v_existing_idem.request_hash <> p_request_hash then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'PT409';
    end if;
    return v_existing_idem.response_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if v_group.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('current_version', v_group.version)::text;
  end if;

  if v_group.is_system_admin then
    raise exception 'GROUP_SYSTEM_ADMIN_IMMUTABLE' using errcode = 'PT409';
  end if;

  select d.* into v_dept
    from public.organization_departments d
   where d.department_id = p_department_id
     and d.is_active = true;
  if not found then
    raise exception 'DEPARTMENT_NOT_FOUND' using errcode = '22023';
  end if;

  if p_team_id is not null and not exists (
    select 1 from public.teams t
     where t.team_id = p_team_id and t.active = true and t.code <> '__system_vendor__'
  ) then
    raise exception 'TEAM_NOT_FOUND' using errcode = '22023';
  end if;

  v_before := pg_catalog.jsonb_build_object(
    'group_id', v_group.group_id,
    'name', v_group.name,
    'description', v_group.description,
    'department_id', v_group.department_id,
    'team_id', v_group.team_id,
    'active', v_group.active,
    'version', v_group.version,
    'capabilities', coalesce((
      select pg_catalog.jsonb_agg(gc.capability order by gc.capability asc)
        from public.authz_user_group_capabilities gc
       where gc.group_id = p_group_id and gc.ended_at is null
    ), '[]'::jsonb),
    'module_roles', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object('module_code', mr.module_code, 'role_code', mr.role_code)
        order by mr.module_code asc, mr.role_code asc
      )
        from public.authz_user_group_module_roles mr
       where mr.group_id = p_group_id and mr.ended_at is null
    ), '[]'::jsonb)
  );

  select
    exists (
      select 1
        from public.authz_user_group_capabilities gc
       where gc.group_id = p_group_id
         and gc.ended_at is null
         and gc.capability = 'worker_account_provision'
    ),
    exists (
      select 1
        from public.authz_user_group_capabilities gc
       where gc.group_id = p_group_id
         and gc.ended_at is null
         and gc.capability = 'vendor_account_provision'
    )
    into v_had_worker, v_had_vendor;

  update public.authz_user_groups g
     set name = v_name,
         description = v_desc,
         department_id = p_department_id,
         team_id = p_team_id,
         active = p_active,
         version = g.version + 1,
         updated_by_app_user_id = p_actor_app_user_id,
         updated_at = v_now
   where g.group_id = p_group_id
  returning * into v_group;

  v_new_caps := coalesce(
    array(
      select distinct nullif(pg_catalog.btrim(x), '')
        from unnest(coalesce(p_capabilities, array[]::text[])) as x
       where nullif(pg_catalog.btrim(x), '') is not null
       order by 1 asc
    ),
    array[]::text[]
  );

  v_want_worker := ('worker_account_provision' = any(v_new_caps));
  v_want_vendor := ('vendor_account_provision' = any(v_new_caps));

  -- Delta coupling against active rows:
  -- removing either removes both; adding either adds both.
  if (v_had_worker and not v_want_worker) or (v_had_vendor and not v_want_vendor) then
    v_new_caps := coalesce(
      array(
        select c
          from unnest(v_new_caps) as c
         where c not in ('worker_account_provision', 'vendor_account_provision')
         order by 1 asc
      ),
      array[]::text[]
    );
  elsif (not v_had_worker and v_want_worker) or (not v_had_vendor and v_want_vendor) then
    v_new_caps := array(
      select distinct c
        from unnest(v_new_caps || array['worker_account_provision', 'vendor_account_provision']) as c
       order by 1 asc
    );
  end if;

  update public.authz_user_group_capabilities gc
     set ended_at = v_now,
         ended_by_app_user_id = p_actor_app_user_id
   where gc.group_id = p_group_id
     and gc.ended_at is null
     and not (gc.capability = any(v_new_caps));

  foreach v_cap in array v_new_caps loop
    insert into public.authz_user_group_capabilities (
      group_id, capability, started_at, granted_by_app_user_id, reason, created_at
    ) values (
      p_group_id, v_cap, v_now, p_actor_app_user_id, v_reason, v_now
    )
    on conflict (group_id, capability) where ended_at is null do nothing;
  end loop;

  if p_team_id is not null then
    if exists (
      select 1
        from public.authz_user_group_capabilities gc
       where gc.group_id = p_group_id
         and gc.ended_at is null
         and gc.capability not in (
           'entry_team', 'team_manager_assign', 'change_review',
           'report_view', 'report_analytics_view', 'report_assign',
           'report_review', 'report_delegate', 'worker_edit_history_view',
           'entry_create', 'entry_own', 'submission_create',
           'document_upload', 'document_view', 'change_request_create',
           'employment_status.request'
         )
    ) then
      raise exception 'GROUP_CAPABILITY_FORBIDDEN_FOR_TEAM_GROUP' using errcode = '22023';
    end if;
  else
    if exists (
      select 1
        from public.authz_user_group_capabilities gc
       where gc.group_id = p_group_id
         and gc.ended_at is null
         and gc.capability in (
           'entry_admin', 'entry_team', 'entry_restore', 'entry_privileged_edit',
           'change_review', 'employment_status.review', 'employment_status.apply',
           'team_manager_assign', 'report_view', 'report_analytics_view', 'vendor_finance_record',
           'vendor_referrer_manage'
         )
    ) then
      raise exception 'GROUP_CAPABILITY_FORBIDDEN_FOR_DEPARTMENT_GROUP' using errcode = '22023';
    end if;
  end if;

  if p_module_roles is not null then
    for v_mr in
      select value from pg_catalog.jsonb_array_elements(p_module_roles)
    loop
      if pg_catalog.jsonb_typeof(v_mr) <> 'object' then
        raise exception 'GROUP_MODULE_ROLES_INVALID' using errcode = '22023';
      end if;
      v_mr_module := nullif(pg_catalog.btrim(v_mr->>'module_code'), '');
      v_mr_role := nullif(pg_catalog.btrim(v_mr->>'role_code'), '');
      if v_mr_module is null or v_mr_role is null then
        raise exception 'GROUP_MODULE_ROLES_INVALID' using errcode = '22023';
      end if;
      v_mr_pairs := array_append(v_mr_pairs, v_mr_module || ':' || v_mr_role);
    end loop;
  end if;

  update public.authz_user_group_module_roles mr
     set ended_at = v_now,
         ended_by_app_user_id = p_actor_app_user_id
   where mr.group_id = p_group_id
     and mr.ended_at is null
     and not ((mr.module_code || ':' || mr.role_code) = any(v_mr_pairs));

  if p_module_roles is not null then
    for v_mr in
      select value from pg_catalog.jsonb_array_elements(p_module_roles)
    loop
      v_mr_module := nullif(pg_catalog.btrim(v_mr->>'module_code'), '');
      v_mr_role := nullif(pg_catalog.btrim(v_mr->>'role_code'), '');
      insert into public.authz_user_group_module_roles (
        group_id, module_code, role_code, started_at, granted_by_app_user_id, reason, created_at
      ) values (
        p_group_id, v_mr_module, v_mr_role, v_now, p_actor_app_user_id, v_reason, v_now
      )
      on conflict (group_id, module_code, role_code) where ended_at is null do nothing;
    end loop;
  end if;

  if p_team_id is not null and exists (
    select 1
      from public.authz_user_group_module_roles mr
     where mr.group_id = p_group_id and mr.ended_at is null
  ) then
    raise exception 'GROUP_MODULE_ROLE_FORBIDDEN_FOR_TEAM_GROUP' using errcode = '22023';
  end if;

  v_result := pg_catalog.jsonb_build_object(
    'group_id', v_group.group_id,
    'code', v_group.code,
    'name', v_group.name,
    'description', v_group.description,
    'department_id', v_group.department_id,
    'team_id', v_group.team_id,
    'is_system_admin', v_group.is_system_admin,
    'active', v_group.active,
    'version', v_group.version,
    'capabilities', coalesce((
      select pg_catalog.jsonb_agg(gc.capability order by gc.capability asc)
        from public.authz_user_group_capabilities gc
       where gc.group_id = p_group_id and gc.ended_at is null
    ), '[]'::jsonb),
    'module_roles', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object('module_code', mr.module_code, 'role_code', mr.role_code)
        order by mr.module_code asc, mr.role_code asc
      )
        from public.authz_user_group_module_roles mr
       where mr.group_id = p_group_id and mr.ended_at is null
    ), '[]'::jsonb),
    'replayed', false
  );

  insert into public.authz_group_audit_events (
    actor_auth_subject, actor_app_user_id, group_id, operation_name,
    before_payload, after_payload, reason, created_at
  ) values (
    p_auth_subject, p_actor_app_user_id, p_group_id, v_op,
    v_before, v_result, v_reason, v_now
  );

  insert into public.authz_group_idempotency (
    actor_app_user_id, operation_name, target_key, idempotency_key,
    request_hash, response_payload, created_at
  ) values (
    p_actor_app_user_id, v_op, 'group:' || p_group_id::text, p_idempotency_key::text,
    p_request_hash, v_result, v_now
  );

  return v_result;
end;
$function$;

revoke all on function public.direct_entry_authz_update_group_admin(uuid, uuid, uuid, integer, text, text, uuid, uuid, boolean, text[], jsonb, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_authz_update_group_admin(uuid, uuid, uuid, integer, text, text, uuid, uuid, boolean, text[], jsonb, text, uuid, text)
  to service_role;

-- =============================================================================
-- SECTION 4: Direct-to-Account Coupled Provisioning Capability RPCs
-- =============================================================================

-- Internal helper extended in migration 20261201120000 to also detect worker accounts.
create or replace function public.direct_entry_authz__internal_is_external_account(
  p_app_user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select public.partner__internal_is_partner_app_user(p_app_user_id)
$function$;

revoke all on function public.direct_entry_authz__internal_is_external_account(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.direct_entry_authz_list_account_direct_capabilities_admin(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_target_app_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_target public.direct_entry_app_users%rowtype;
  v_grants jsonb := '[]'::jsonb;
begin
  perform public.direct_entry_authz__internal_assert_full_admin(p_auth_subject, p_actor_app_user_id);

  if p_target_app_user_id is null then
    raise exception 'AUTHZ_VALIDATION_ERROR' using errcode = '22023';
  end if;

  select u.* into v_target
    from public.direct_entry_app_users u
   where u.app_user_id = p_target_app_user_id;

  if not found then
    raise exception 'ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
    raise exception 'AUTHZ_EXTERNAL_ACCOUNT_FORBIDDEN' using errcode = 'PT409';
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'direct_grant_id', dg.direct_grant_id,
        'capability', dg.capability,
        'scope_kind', dg.scope_kind,
        'scope_id', dg.scope_id,
        'source_kind', dg.source_kind,
        'reason', dg.reason,
        'started_at', public.org_department__internal_iso_utc(dg.started_at),
        'granted_by_app_user_id', dg.granted_by_app_user_id
      )
      order by dg.capability asc, dg.started_at asc, dg.direct_grant_id asc
    ),
    '[]'::jsonb
  )
    into v_grants
    from public.authz_direct_capability_grants dg
   where dg.app_user_id = p_target_app_user_id
     and dg.ended_at is null
     and dg.started_at <= v_now;

  return pg_catalog.jsonb_build_object(
    'as_of', public.org_department__internal_iso_utc(v_now),
    'account_ref', v_target.app_user_id,
    'account_version', v_target.version,
    'enabled', v_target.enabled,
    'direct_grants', v_grants,
    'has_external_account_provision', exists (
      select 1
        from public.authz_direct_capability_grants dg
       where dg.app_user_id = p_target_app_user_id
         and dg.ended_at is null
         and dg.started_at <= v_now
         and dg.scope_kind = 'ALL'
         and dg.scope_id is null
         and dg.capability in ('worker_account_provision', 'vendor_account_provision')
    )
  );
end;
$function$;

revoke all on function public.direct_entry_authz_list_account_direct_capabilities_admin(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_authz_list_account_direct_capabilities_admin(uuid, uuid, uuid)
  to service_role;

create or replace function public.direct_entry_authz_grant_direct_capability_admin(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_target_app_user_id uuid,
  p_capability text,
  p_reason text,
  p_idempotency_key uuid,
  p_request_hash text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_op text := 'AUTHZ_DIRECT_CAPABILITY_GRANT';
  v_target_key text := 'cap_pair:external_account_provision';
  v_cap text := nullif(pg_catalog.btrim(coalesce(p_capability, '')), '');
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_locked_id uuid;
  v_target public.direct_entry_app_users%rowtype;
  v_prior jsonb;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_before jsonb;
  v_after jsonb;
  v_pair_caps text[] := array['vendor_account_provision', 'worker_account_provision'];
  v_pair_cap text;
  v_first_grant_id uuid;
  v_inserted_id uuid;
  v_inserted_count integer := 0;
  v_result jsonb;
begin
  perform public.direct_entry_authz__internal_assert_full_admin(p_auth_subject, p_actor_app_user_id);

  if p_target_app_user_id is null
     or p_idempotency_key is null
     or p_request_hash is null
     or p_request_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'AUTHZ_VALIDATION_ERROR' using errcode = '22023';
  end if;
  if v_cap is null or v_cap not in ('worker_account_provision', 'vendor_account_provision') then
    raise exception 'CAPABILITY_INVALID' using errcode = '22023';
  end if;
  if v_reason is null or pg_catalog.length(v_reason) not between 3 and 500 then
    raise exception 'AUTHZ_REASON_INVALID' using errcode = '22023';
  end if;

  for v_locked_id in
    select u.app_user_id
      from public.direct_entry_app_users u
     where u.app_user_id in (p_actor_app_user_id, p_target_app_user_id)
     order by u.app_user_id asc
     for update
  loop
    null;
  end loop;

  perform public.direct_entry_authz__internal_assert_full_admin(p_auth_subject, p_actor_app_user_id);

  select u.* into v_target
    from public.direct_entry_app_users u
   where u.app_user_id = p_target_app_user_id;

  if not found then
    raise exception 'ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
    raise exception 'AUTHZ_EXTERNAL_ACCOUNT_FORBIDDEN' using errcode = 'PT409';
  end if;

  v_prior := public.direct_entry_authz__internal_assert_idempotency(
    p_actor_app_user_id,
    p_target_app_user_id,
    v_op,
    v_target_key,
    p_idempotency_key::text,
    p_request_hash
  );
  if v_prior is not null then
    return v_prior;
  end if;

  if not v_target.enabled then
    raise exception 'ACCOUNT_DISABLED' using errcode = 'PT409';
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'direct_grant_id', dg.direct_grant_id,
        'capability', dg.capability,
        'scope_kind', dg.scope_kind,
        'source_kind', dg.source_kind
      )
      order by dg.capability asc
    ),
    '[]'::jsonb
  )
    into v_before
    from public.authz_direct_capability_grants dg
   where dg.app_user_id = p_target_app_user_id
     and dg.ended_at is null;

  foreach v_pair_cap in array v_pair_caps loop
    v_inserted_id := null;
    insert into public.authz_direct_capability_grants (
      app_user_id, capability, scope_kind, scope_id, source_kind, reason,
      started_at, granted_by_app_user_id, created_at
    ) values (
      p_target_app_user_id, v_pair_cap, 'ALL', null, 'DIRECT_ACCOUNT_GRANT', v_reason,
      v_now, p_actor_app_user_id, v_now
    )
    on conflict (app_user_id, capability, scope_kind, coalesce(scope_id, '')) where ended_at is null
    do nothing
    returning direct_grant_id into v_inserted_id;

    if v_inserted_id is not null then
      v_inserted_count := v_inserted_count + 1;
      if v_first_grant_id is null then
        v_first_grant_id := v_inserted_id;
      end if;
    end if;
  end loop;

  if v_inserted_count > 0 or not coalesce(v_target.authz_managed, false) then
    update public.direct_entry_app_users u
       set authz_managed = true,
           version = u.version + 1,
           updated_at = v_now
     where u.app_user_id = p_target_app_user_id
    returning * into v_target;
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'direct_grant_id', dg.direct_grant_id,
        'capability', dg.capability,
        'scope_kind', dg.scope_kind,
        'scope_id', dg.scope_id,
        'source_kind', dg.source_kind,
        'reason', dg.reason,
        'started_at', public.org_department__internal_iso_utc(dg.started_at),
        'granted_by_app_user_id', dg.granted_by_app_user_id
      )
      order by dg.capability asc, dg.started_at asc, dg.direct_grant_id asc
    ),
    '[]'::jsonb
  )
    into v_after
    from public.authz_direct_capability_grants dg
   where dg.app_user_id = p_target_app_user_id
     and dg.ended_at is null;

  v_result := pg_catalog.jsonb_build_object(
    'account_ref', p_target_app_user_id,
    'account_version', v_target.version,
    'requested_capability', v_cap,
    'granted_capabilities', pg_catalog.to_jsonb(v_pair_caps),
    'direct_grants', v_after,
    'has_external_account_provision', true,
    'replayed', false
  );

  insert into public.authz_audit_events (
    actor_auth_subject, actor_app_user_id, target_app_user_id, operation_name,
    direct_grant_id, before_payload, after_payload, reason, created_at
  ) values (
    p_auth_subject, p_actor_app_user_id, p_target_app_user_id, v_op,
    v_first_grant_id, v_before, v_result, v_reason, v_now
  );

  insert into public.authz_idempotency (
    actor_app_user_id, target_app_user_id, operation_name, target_key,
    idempotency_key, request_hash, response_payload, created_at
  ) values (
    p_actor_app_user_id, p_target_app_user_id, v_op, v_target_key,
    p_idempotency_key::text, p_request_hash, v_result, v_now
  );

  return v_result;
end;
$function$;

revoke all on function public.direct_entry_authz_grant_direct_capability_admin(uuid, uuid, uuid, text, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_authz_grant_direct_capability_admin(uuid, uuid, uuid, text, text, uuid, text)
  to service_role;

create or replace function public.direct_entry_authz_revoke_direct_capability_admin(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_target_app_user_id uuid,
  p_capability text,
  p_reason text,
  p_idempotency_key uuid,
  p_request_hash text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_op text := 'AUTHZ_DIRECT_CAPABILITY_REVOKE';
  v_target_key text := 'cap_pair:external_account_provision';
  v_cap text := nullif(pg_catalog.btrim(coalesce(p_capability, '')), '');
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_locked_id uuid;
  v_target public.direct_entry_app_users%rowtype;
  v_prior jsonb;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_before jsonb;
  v_after jsonb;
  v_ended_ids uuid[];
  v_revoked_caps text[];
  v_result jsonb;
begin
  perform public.direct_entry_authz__internal_assert_full_admin(p_auth_subject, p_actor_app_user_id);

  if p_target_app_user_id is null
     or p_idempotency_key is null
     or p_request_hash is null
     or p_request_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'AUTHZ_VALIDATION_ERROR' using errcode = '22023';
  end if;
  if v_cap is null or v_cap not in ('worker_account_provision', 'vendor_account_provision') then
    raise exception 'CAPABILITY_INVALID' using errcode = '22023';
  end if;
  if v_reason is null or pg_catalog.length(v_reason) not between 3 and 500 then
    raise exception 'AUTHZ_REASON_INVALID' using errcode = '22023';
  end if;

  for v_locked_id in
    select u.app_user_id
      from public.direct_entry_app_users u
     where u.app_user_id in (p_actor_app_user_id, p_target_app_user_id)
     order by u.app_user_id asc
     for update
  loop
    null;
  end loop;

  perform public.direct_entry_authz__internal_assert_full_admin(p_auth_subject, p_actor_app_user_id);

  select u.* into v_target
    from public.direct_entry_app_users u
   where u.app_user_id = p_target_app_user_id;

  if not found then
    raise exception 'ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
    raise exception 'AUTHZ_EXTERNAL_ACCOUNT_FORBIDDEN' using errcode = 'PT409';
  end if;

  v_prior := public.direct_entry_authz__internal_assert_idempotency(
    p_actor_app_user_id,
    p_target_app_user_id,
    v_op,
    v_target_key,
    p_idempotency_key::text,
    p_request_hash
  );
  if v_prior is not null then
    return v_prior;
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'direct_grant_id', dg.direct_grant_id,
        'capability', dg.capability,
        'scope_kind', dg.scope_kind,
        'source_kind', dg.source_kind
      )
      order by dg.capability asc
    ),
    '[]'::jsonb
  )
    into v_before
    from public.authz_direct_capability_grants dg
   where dg.app_user_id = p_target_app_user_id
     and dg.ended_at is null;

  with ended_rows as (
    update public.authz_direct_capability_grants dg
       set ended_at = v_now,
           ended_reason = v_reason,
           ended_by_app_user_id = p_actor_app_user_id
     where dg.app_user_id = p_target_app_user_id
       and dg.source_kind = 'DIRECT_ACCOUNT_GRANT'
       and dg.capability in ('worker_account_provision', 'vendor_account_provision')
       and dg.scope_kind = 'ALL'
       and dg.scope_id is null
       and dg.ended_at is null
    returning dg.direct_grant_id, dg.capability
  )
  select
    coalesce(array_agg(er.direct_grant_id order by er.capability asc), array[]::uuid[]),
    coalesce(array_agg(er.capability order by er.capability asc), array[]::text[])
    into v_ended_ids, v_revoked_caps
    from ended_rows er;

  if coalesce(array_length(v_ended_ids, 1), 0) > 0 then
    update public.direct_entry_app_users u
       set version = u.version + 1,
           updated_at = v_now
     where u.app_user_id = p_target_app_user_id
    returning * into v_target;
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'direct_grant_id', dg.direct_grant_id,
        'capability', dg.capability,
        'scope_kind', dg.scope_kind,
        'scope_id', dg.scope_id,
        'source_kind', dg.source_kind,
        'reason', dg.reason,
        'started_at', public.org_department__internal_iso_utc(dg.started_at),
        'granted_by_app_user_id', dg.granted_by_app_user_id
      )
      order by dg.capability asc, dg.started_at asc, dg.direct_grant_id asc
    ),
    '[]'::jsonb
  )
    into v_after
    from public.authz_direct_capability_grants dg
   where dg.app_user_id = p_target_app_user_id
     and dg.ended_at is null;

  v_result := pg_catalog.jsonb_build_object(
    'account_ref', p_target_app_user_id,
    'account_version', v_target.version,
    'requested_capability', v_cap,
    'revoked_capabilities', pg_catalog.to_jsonb(v_revoked_caps),
    'direct_grants', v_after,
    'has_external_account_provision', exists (
      select 1
        from public.authz_direct_capability_grants dg
       where dg.app_user_id = p_target_app_user_id
         and dg.ended_at is null
         and dg.started_at <= v_now
         and dg.scope_kind = 'ALL'
         and dg.scope_id is null
         and dg.capability in ('worker_account_provision', 'vendor_account_provision')
    ),
    'replayed', false
  );

  insert into public.authz_audit_events (
    actor_auth_subject, actor_app_user_id, target_app_user_id, operation_name,
    direct_grant_id, before_payload, after_payload, reason, created_at
  ) values (
    p_auth_subject, p_actor_app_user_id, p_target_app_user_id, v_op,
    v_ended_ids[1], v_before, v_result, v_reason, v_now
  );

  insert into public.authz_idempotency (
    actor_app_user_id, target_app_user_id, operation_name, target_key,
    idempotency_key, request_hash, response_payload, created_at
  ) values (
    p_actor_app_user_id, p_target_app_user_id, v_op, v_target_key,
    p_idempotency_key::text, p_request_hash, v_result, v_now
  );

  return v_result;
end;
$function$;

revoke all on function public.direct_entry_authz_revoke_direct_capability_admin(uuid, uuid, uuid, text, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_authz_revoke_direct_capability_admin(uuid, uuid, uuid, text, text, uuid, text)
  to service_role;

-- =============================================================================
-- SECTION 5: Effective Grants & Actor Context Resolution (+ Direct Account Grants)
-- =============================================================================

create or replace function public.direct_entry_authz__internal_resolve_effective_grants(
  p_app_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today date := public.direct_entry_authorization_date();
  v_result jsonb := '[]'::jsonb;
begin
  if p_app_user_id is null then
    return '[]'::jsonb;
  end if;

  if public.partner__internal_is_partner_app_user(p_app_user_id) then
    return '[]'::jsonb;
  end if;

  select u.* into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  if not found or not v_user.enabled or not coalesce(v_user.authz_managed, false) then
    return '[]'::jsonb;
  end if;

  with
  group_bundle_grants as (
    select
      gc.capability,
      case
        when g.is_system_admin then
          case when gc.capability = 'entry_own' then 'OWN'::text else 'ALL'::text end
        when g.team_id is not null then
          case
            when gc.capability in (
              'entry_create',
              'entry_own',
              'submission_create',
              'document_upload',
              'document_view',
              'change_request_create',
              'employment_status.request'
            ) then 'OWN'::text
            else 'CONTEXT_TEAM'::text
          end
        else
          case
            when gc.capability in (
              'entry_create',
              'entry_own',
              'submission_create',
              'document_upload',
              'change_request_create',
              'employment_status.request'
            ) then 'OWN'::text
            when gc.capability = 'document_view' then
              case
                when exists (
                  select 1
                    from public.authz_user_group_capabilities gc2
                   where gc2.group_id = g.group_id
                     and gc2.ended_at is null
                     and gc2.started_at <= v_now
                     and gc2.capability in (
                       'recruiter_master_manage',
                       'team_master_manage',
                       'catalog_master_manage',
                       'audit_view'
                     )
                ) then 'ALL'::text
                else 'OWN'::text
              end
            else 'ALL'::text
          end
      end as scope_kind,
      case
        when g.team_id is not null
             and gc.capability not in (
               'entry_create',
               'entry_own',
               'submission_create',
               'document_upload',
               'document_view',
               'change_request_create',
               'employment_status.request'
             ) then g.team_id::text
        else null::text
      end as scope_id,
      case
        when g.team_id is not null
             and gc.capability not in (
               'entry_create',
               'entry_own',
               'submission_create',
               'document_upload',
               'document_view',
               'change_request_create',
               'employment_status.request'
             ) then 'CONTEXTUAL_ASSIGNMENT'::text
        else 'ROLE_BUNDLE'::text
      end as source_type,
      m.membership_id::text as source_id,
      case
        when g.team_id is not null
             and gc.capability not in (
               'entry_create',
               'entry_own',
               'submission_create',
               'document_upload',
               'document_view',
               'change_request_create',
               'employment_status.request'
             ) then coalesce(t.display_name, t.code)
        when g.is_system_admin then
          case when gc.capability = 'entry_own' then 'OWN'::text else 'ALL'::text end
        when gc.capability in (
          'entry_create',
          'entry_own',
          'submission_create',
          'document_upload',
          'change_request_create',
          'employment_status.request'
        ) then 'OWN'::text
        when gc.capability = 'document_view' then
          case
            when exists (
              select 1
                from public.authz_user_group_capabilities gc2
               where gc2.group_id = g.group_id
                 and gc2.ended_at is null
                 and gc2.started_at <= v_now
                 and gc2.capability in (
                   'recruiter_master_manage',
                   'team_master_manage',
                   'catalog_master_manage',
                   'audit_view'
                 )
            ) then 'ALL'::text
            else 'OWN'::text
          end
        else 'ALL'::text
      end as scope_label
    from public.authz_user_group_members m
    join public.authz_user_groups g
      on g.group_id = m.group_id
     and g.active = true
    join public.organization_departments d
      on d.department_id = g.department_id
     and d.is_active = true
    left join public.teams t
      on t.team_id = g.team_id
     and t.active = true
     and t.code <> '__system_vendor__'
    join public.authz_user_group_capabilities gc
      on gc.group_id = g.group_id
     and gc.ended_at is null
     and gc.started_at <= v_now
    where m.app_user_id = p_app_user_id
      and m.ended_at is null
      and m.started_at <= v_now
      and (g.team_id is null or t.team_id is not null)
      and gc.capability <> 'vendor_referrer_manage'
  ),
  contextual_tl_grants as (
    select
      rc.capability,
      'CONTEXT_TEAM'::text as scope_kind,
      t.team_id::text as scope_id,
      'CONTEXTUAL_ASSIGNMENT'::text as source_type,
      tla.assignment_id::text as source_id,
      coalesce(t.display_name, t.code) as scope_label
    from public.direct_entry_team_leader_assignments tla
    join public.teams t
      on t.team_id = tla.team_id
     and t.active
     and t.code <> '__system_vendor__'
    join public.authz_role_capabilities rc
      on rc.role_code = 'TEAM_LEADER'
    where tla.leader_app_user_id = p_app_user_id
      and public.direct_entry__internal_team_leader_assignment_effective(tla.assignment_id, v_today)
  ),
  contextual_tl_wr_review_grants as (
    select
      'report_review'::text as capability,
      'CONTEXT_TEAM'::text as scope_kind,
      t.team_id::text as scope_id,
      'CONTEXTUAL_ASSIGNMENT'::text as source_type,
      tla.assignment_id::text as source_id,
      coalesce(t.display_name, t.code) as scope_label
    from public.direct_entry_team_leader_assignments tla
    join public.teams t
      on t.team_id = tla.team_id
     and t.active
     and t.code <> '__system_vendor__'
    where tla.leader_app_user_id = p_app_user_id
      and public.direct_entry__internal_team_leader_assignment_effective(tla.assignment_id, v_today)
  ),
  contextual_pa_grants as (
    select
      rc.capability,
      'CONTEXT_PROJECT'::text as scope_kind,
      pa.project_id as scope_id,
      'CONTEXTUAL_ASSIGNMENT'::text as source_type,
      pa.assignment_id::text as source_id,
      coalesce(pr.display_name, pa.project_id) as scope_label
    from public.vendor_finance_project_accountants pa
    join public.direct_entry_projects pr
      on pr.project_id = pa.project_id
     and pr.active
    join public.authz_role_capabilities rc
      on rc.role_code = 'PROJECT_ACCOUNTANT'
    where pa.accountant_user_id = p_app_user_id
      and pa.ended_at is null
      and pa.valid_from <= v_today
      and (pa.valid_to is null or (pa.valid_to > pa.valid_from and v_today < pa.valid_to))
  ),
  direct_account_grants as (
    select
      dg.capability,
      'ALL'::text as scope_kind,
      null::text as scope_id,
      'DIRECT_GRANT'::text as source_type,
      dg.direct_grant_id::text as source_id,
      'ALL'::text as scope_label
    from public.authz_direct_capability_grants dg
    where dg.app_user_id = p_app_user_id
      and dg.source_kind = 'DIRECT_ACCOUNT_GRANT'
      and dg.capability in ('worker_account_provision', 'vendor_account_provision')
      and dg.scope_kind = 'ALL'
      and dg.scope_id is null
      and dg.ended_at is null
      and dg.started_at <= v_now
  ),
  all_grants as (
    select * from group_bundle_grants
    union all
    select * from contextual_tl_grants
    union all
    select * from contextual_tl_wr_review_grants
    union all
    select * from contextual_pa_grants
    union all
    select * from direct_account_grants
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'capability', g.capability,
        'scope_kind', g.scope_kind,
        'scope_id', g.scope_id,
        'source_type', g.source_type,
        'source_id', g.source_id,
        'scope_label', g.scope_label
      )
      order by g.capability, g.scope_kind, g.scope_id nulls first, g.source_type, g.source_id
    ),
    '[]'::jsonb
  )
    into v_result
    from all_grants g;

  return coalesce(v_result, '[]'::jsonb);
end;
$function$;

revoke all on function public.direct_entry_authz__internal_resolve_effective_grants(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.direct_entry_resolve_actor_context(
  p_auth_subject uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_app_user_id uuid;
  v_enabled boolean;
  v_authz_managed boolean := false;
  v_capabilities jsonb := '[]'::jsonb;
  v_recruiter_links jsonb := '[]'::jsonb;
  v_teams jsonb := '[]'::jsonb;
  v_team_scope_grants jsonb := '[]'::jsonb;
  v_all_scope_grants jsonb := '[]'::jsonb;
  v_review_scopes jsonb := '[]'::jsonb;
  v_team_leader_team_id uuid := null;
  v_allowed_worker_tabs jsonb := '[]'::jsonb;
  v_effective_grants jsonb := '[]'::jsonb;
  v_assigned_roles jsonb := '[]'::jsonb;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today date := public.direct_entry_authorization_date();
  v_has_active_person boolean := false;
  v_is_non_employee boolean := false;
  v_has_tl_effective_grant boolean := false;
  v_partner public.partner_accounts%rowtype;
  v_partner_active boolean := false;
  v_partner_display_name text := null;
  v_partner_enabled boolean := false;
  v_partner_context jsonb := null;
begin
  select u.app_user_id, u.enabled, coalesce(u.authz_managed, false)
    into v_app_user_id, v_enabled, v_authz_managed
    from public.direct_entry_app_users u
   where u.auth_subject = p_auth_subject;
  if not found then return null; end if;

  if not v_authz_managed then
    raise exception 'actor account is not authz managed' using errcode = '42501';
  end if;

  select pa.*
    into v_partner
    from public.partner_accounts pa
   where pa.app_user_id = v_app_user_id;

  if found then
    if v_partner.partner_kind = 'VENDOR' then
      select v.active, v.display_name
        into v_partner_active, v_partner_display_name
        from public.vendors v
       where v.vendor_id = v_partner.vendor_id;
    else
      select c.active, c.display_name
        into v_partner_active, v_partner_display_name
        from public.collaborators c
       where c.collaborator_id = v_partner.collaborator_id;
    end if;

    v_partner_enabled := coalesce(v_enabled, false)
      and coalesce(v_partner_active, false)
      and v_partner.activated_at is not null
      and v_partner.account_state in ('ACTIVE_MUST_CHANGE_PASSWORD', 'ACTIVE');

    v_partner_context := pg_catalog.jsonb_build_object(
      'partner_account_id', v_partner.partner_account_id,
      'partner_kind', v_partner.partner_kind,
      'vendor_id', v_partner.vendor_id,
      'collaborator_id', v_partner.collaborator_id,
      'partner_id', coalesce(v_partner.vendor_id, v_partner.collaborator_id),
      'partner_display_name', v_partner_display_name,
      'partner_active', coalesce(v_partner_active, false),
      'canonical_code', v_partner.canonical_code,
      'username', v_partner.username,
      'account_state', v_partner.account_state,
      'activated_at', v_partner.activated_at,
      'must_change_password', v_partner.must_change_password,
      'password_changed_at', v_partner.password_changed_at
    );

    return (
      select pg_catalog.jsonb_build_object(
        'auth_subject', u.auth_subject,
        'app_user_id', u.app_user_id,
        'display_name', u.display_name,
        'enabled', v_partner_enabled,
        'capabilities', '[]'::jsonb,
        'recruiter_links', '[]'::jsonb,
        'teams', '[]'::jsonb,
        'team_scope_grants', '[]'::jsonb,
        'all_scope_grants', '[]'::jsonb,
        'allowed_worker_tabs', '[]'::jsonb,
        'effective_grants', '[]'::jsonb,
        'assigned_roles', '[]'::jsonb,
        'partner_account', v_partner_context
      )
      from public.direct_entry_app_users u
      where u.app_user_id = v_app_user_id
    );
  end if;

  if v_enabled then
    v_effective_grants := public.direct_entry_authz__internal_resolve_effective_grants(v_app_user_id);

    with valid_paired_grants as (
      select
        g.capability,
        g.scope_kind,
        g.scope_id
      from pg_catalog.jsonb_to_recordset(v_effective_grants) as g(
        capability text,
        scope_kind text,
        scope_id text
      )
      where (
        (
          g.capability in ('entry_create', 'submission_create', 'employment_status.request')
          and g.scope_kind in ('OWN', 'ALL')
          and g.scope_id is null
        )
        or (
          g.capability = 'entry_own'
          and g.scope_kind = 'OWN'
          and g.scope_id is null
        )
        or (
          g.capability in (
            'entry_team',
            'change_review',
            'report_assign',
            'report_view',
            'report_analytics_view',
            'report_review',
            'report_delegate'
          )
          and (
            (g.scope_kind = 'ALL' and g.scope_id is null)
            or (
              g.scope_kind = 'CONTEXT_TEAM'
              and g.scope_id is not null
              and pg_catalog.btrim(g.scope_id) <> ''
            )
          )
        )
        or (
          g.capability in (
            'entry_admin',
            'employment_status.review',
            'recruiter_master_manage',
            'team_master_manage',
            'audit_view',
            'entry_restore',
            'catalog_master_manage',
            'report_form_manage',
            'vendor_finance_view',
            'vendor_finance_record',
            'duplicate_cccd_withdraw',
            'worker_edit_history_view',
            'bulletin_manage',
            'worker_account_provision',
            'vendor_account_provision'
          )
          and g.scope_kind = 'ALL'
          and g.scope_id is null
        )
        or (
          g.capability in ('change_request_create', 'document_upload', 'document_view')
          and (
            (g.scope_kind in ('OWN', 'ALL') and g.scope_id is null)
            or (
              g.scope_kind in ('CONTEXT_TEAM', 'CONTEXT_PROJECT')
              and g.scope_id is not null
              and pg_catalog.btrim(g.scope_id) <> ''
            )
          )
        )
        or (
          g.capability in ('entry_privileged_edit', 'employment_status.apply')
          and (
            (g.scope_kind in ('OWN', 'ALL') and g.scope_id is null)
            or (
              g.scope_kind = 'CONTEXT_TEAM'
              and g.scope_id is not null
              and pg_catalog.btrim(g.scope_id) <> ''
            )
          )
        )
        or (
          g.capability = 'team_manager_assign'
          and g.scope_kind = 'CONTEXT_TEAM'
          and g.scope_id is not null
          and pg_catalog.btrim(g.scope_id) <> ''
        )
      )
    ),
    valid_active_teams as (
      select distinct
        t.team_id,
        t.code,
        t.display_name,
        t.active
      from valid_paired_grants pg
      join public.teams t
        on t.team_id::text = pg.scope_id
       and t.active
       and t.code <> '__system_vendor__'
      where pg.scope_kind = 'CONTEXT_TEAM'
    )
    select
      coalesce((
        select pg_catalog.jsonb_agg(distinct pg.capability order by pg.capability)
          from valid_paired_grants pg
      ), '[]'::jsonb),
      coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'team_id', vt.team_id,
            'code', vt.code,
            'display', vt.display_name,
            'active', vt.active
          )
          order by vt.team_id
        )
          from valid_active_teams vt
      ), '[]'::jsonb),
      coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'team_id', vt.team_id,
            'valid_from', v_today::text,
            'valid_to', null
          )
          order by vt.team_id
        )
          from valid_active_teams vt
      ), '[]'::jsonb),
      case
        when exists (
          select 1
            from valid_paired_grants pg
           where pg.scope_kind = 'ALL'
             and pg.scope_id is null
        )
        then pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'valid_from', v_today::text,
            'valid_to', null
          )
        )
        else '[]'::jsonb
      end
    into v_capabilities, v_teams, v_team_scope_grants, v_all_scope_grants;

    select coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'app_user_id', l.app_user_id,
          'recruiter_id', l.recruiter_id,
          'verified', l.verified,
          'valid_from', l.valid_from,
          'valid_to', l.valid_to
        )
        order by l.valid_from, l.recruiter_id
      )
        from public.direct_entry_app_user_recruiter_links l
        join public.recruiters r
          on r.recruiter_id = l.recruiter_id
         and r.active
       where l.app_user_id = v_app_user_id
         and l.verified
         and l.is_current
    ), '[]'::jsonb)
      into v_recruiter_links;

    select coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'kind', s.kind,
        'team_id', s.team_id,
        'label', s.label
      ) order by case when s.kind = 'all' then 0 else 1 end, s.label, s.team_id)
        from (
          select distinct
            raw_scopes.kind,
            raw_scopes.team_id,
            raw_scopes.label
          from (
            select 'all'::text as kind, null::uuid as team_id, 'Toàn công ty'::text as label
             where exists (
               select 1
                 from pg_catalog.jsonb_to_recordset(v_effective_grants) as g(capability text, scope_kind text, scope_id text)
                where g.capability = 'report_review'
                  and g.scope_kind = 'ALL'
                  and g.scope_id is null
             )
            union all
            select 'team'::text as kind, t.team_id, coalesce(t.display_name, t.code) as label
              from pg_catalog.jsonb_to_recordset(v_effective_grants) as g(capability text, scope_kind text, scope_id text)
              join public.teams t
                on t.team_id::text = g.scope_id
               and t.active
               and t.code <> '__system_vendor__'
             where g.capability = 'report_review'
               and g.scope_kind = 'CONTEXT_TEAM'
               and g.scope_id is not null
               and pg_catalog.btrim(g.scope_id) <> ''
            union all
            select d.scope_kind as kind,
                   case when d.scope_kind = 'team' then d.scope_team_id else null end as team_id,
                   case when d.scope_kind = 'all' then 'Toàn công ty' else coalesce(tm.display_name, tm.code, 'Nhóm') end as label
              from public.work_report_delegations d
              left join public.teams tm on tm.team_id = d.scope_team_id
             where d.delegate_app_user_id = v_app_user_id
               and d.capability = 'report_review'
               and d.state = 'ACTIVE'
               and d.is_current
               and statement_timestamp() >= d.effective_from
               and (d.effective_to is null or statement_timestamp() <= d.effective_to)
               and public.work_report__internal_is_delegation_effective(d.delegation_id, statement_timestamp())
          ) raw_scopes
        ) s
    ), '[]'::jsonb)
      into v_review_scopes;

    select exists (
      select 1
        from pg_catalog.jsonb_to_recordset(v_effective_grants) as g(capability text, scope_kind text, scope_id text)
       where g.capability = 'team_manager_assign'
         and g.scope_kind = 'CONTEXT_TEAM'
         and g.scope_id is not null
         and pg_catalog.btrim(g.scope_id) <> ''
    ) into v_has_tl_effective_grant;

    if coalesce(v_has_tl_effective_grant, false) then
      begin
        v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
          p_auth_subject, v_app_user_id, null
        );
      exception when insufficient_privilege then
        v_team_leader_team_id := null;
      end;
    end if;

    select coalesce(
      jsonb_agg(t.tab_id order by t.ord),
      '[]'::jsonb
    )
    into v_allowed_worker_tabs
    from (
      select 'uploader'::text as tab_id, 1 as ord
       where public.direct_entry_authz__internal_has_paired_capability(v_app_user_id, 'submission_create', 'OWN', null)
          or public.direct_entry_authz__internal_has_paired_capability(v_app_user_id, 'submission_create', 'ALL', null)
          or public.direct_entry_actor_has_project_assignment(v_app_user_id)
      union all
      select 'recruited'::text as tab_id, 2 as ord
       where (
         select count(*)::integer
           from public.direct_entry_app_user_recruiter_links l
          where l.app_user_id = v_app_user_id
            and l.verified
            and l.is_current
       ) = 1
       and exists (
         select 1
           from public.direct_entry_app_user_recruiter_links l
           join public.recruiters r
             on r.recruiter_id = l.recruiter_id
            and r.active
           join public.direct_entry_app_users u
             on u.app_user_id = l.app_user_id
            and u.enabled
          where l.app_user_id = v_app_user_id
            and l.verified
            and l.is_current
            and not l.suspended_by_account_disable
            and l.valid_from <= v_today
            and (l.valid_to is null or (l.valid_to > l.valid_from and v_today < l.valid_to))
       )
      union all
      select 'managed'::text as tab_id, 3 as ord
       where public.direct_entry_actor_has_project_assignment(v_app_user_id)
      union all
      select 'team'::text as tab_id, 4 as ord
       where v_team_leader_team_id is not null
      union all
      select 'all'::text as tab_id, 5 as ord
       where public.direct_entry_authz__internal_has_paired_capability(v_app_user_id, 'entry_admin', 'ALL', null)
          or public.direct_entry_authz__internal_has_paired_capability(v_app_user_id, 'change_review', 'ALL', null)
    ) t;

    v_is_non_employee := public.attendance__internal_is_non_employee_account(v_app_user_id, v_now);

    select exists (
      select 1
        from public.organization_account_person_links l
        join public.organization_persons p on p.person_id = l.person_id and p.status = 'ACTIVE'
       where l.app_user_id = v_app_user_id
         and l.ended_at is null
         and l.started_at <= v_now
    ) into v_has_active_person;

    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'role_code', ar.role_code,
          'display_name', ar.display_name,
          'assignment_mode', ar.assignment_mode,
          'scope_kind', ar.scope_kind,
          'scope_id', ar.scope_id,
          'assignment_id', ar.assignment_id,
          'is_protected', ar.is_protected,
          'can_revoke', ar.can_revoke,
          'cannot_revoke_reason', ar.cannot_revoke_reason
        )
        order by ar.sort_order, ar.role_code, ar.scope_id nulls first
      ),
      '[]'::jsonb
    )
      into v_assigned_roles
      from (
        select
          case
            when g.is_system_admin then 4
            when g.code = 'HR_CATALOG_OPERATOR' then 3
            when g.code = 'RECRUITER_OPERATIONS' then 2
            else 1
          end as sort_order,
          case
            when g.is_system_admin then 'ADMIN'::text
            when g.code = 'HR_CATALOG_OPERATOR' then 'HR_OPERATOR'::text
            when g.code = 'RECRUITER_OPERATIONS' then 'RECRUITER'::text
          end as role_code,
          g.name as display_name,
          case when g.team_id is not null then 'CONTEXTUAL'::text else 'GLOBAL'::text end as assignment_mode,
          case when g.team_id is not null then 'CONTEXT_TEAM'::text else null::text end as scope_kind,
          g.team_id::text as scope_id,
          m.membership_id::text as assignment_id,
          m.is_protected,
          (not m.is_protected) as can_revoke,
          case when m.is_protected then 'PROTECTED_OWNER_ADMIN' else null end as cannot_revoke_reason
        from public.authz_user_group_members m
        join public.authz_user_groups g
          on g.group_id = m.group_id
         and g.active = true
        join public.organization_departments d
          on d.department_id = g.department_id
         and d.is_active = true
        left join public.teams t
          on t.team_id = g.team_id
         and t.active = true
         and t.code <> '__system_vendor__'
        where m.app_user_id = v_app_user_id
          and m.ended_at is null
          and m.started_at <= v_now
          and (g.team_id is null or t.team_id is not null)
        union all
        select
          5 as sort_order,
          'TEAM_LEADER'::text as role_code,
          'Trưởng nhóm (Team Leader)'::text as display_name,
          'CONTEXTUAL'::text as assignment_mode,
          'CONTEXT_TEAM'::text as scope_kind,
          t.team_id::text as scope_id,
          tla.assignment_id::text as assignment_id,
          false as is_protected,
          false as can_revoke,
          null::text as cannot_revoke_reason
        from public.direct_entry_team_leader_assignments tla
        join public.teams t on t.team_id = tla.team_id and t.active and t.code <> '__system_vendor__'
        where tla.leader_app_user_id = v_app_user_id
          and public.direct_entry__internal_team_leader_assignment_effective(tla.assignment_id, v_today)
        union all
        select
          6 as sort_order,
          'DEPARTMENT_HEAD'::text as role_code,
          'Trưởng phòng ban'::text as display_name,
          'CONTEXTUAL'::text as assignment_mode,
          'CONTEXT_DEPARTMENT'::text as scope_kind,
          dh.department_id::text as scope_id,
          dh.head_assignment_id::text as assignment_id,
          false as is_protected,
          false as can_revoke,
          null::text as cannot_revoke_reason
        from public.organization_account_person_links apl
        join public.organization_department_heads dh
          on dh.person_id = apl.person_id
         and dh.ended_at is null
         and dh.started_at <= v_now
        join public.organization_departments dm
          on dm.department_id = dh.department_id
         and dm.is_active
        join public.organization_person_department_memberships pm
          on pm.person_id = apl.person_id
         and pm.department_id = dh.department_id
         and pm.ended_at is null
         and pm.started_at <= v_now
        where apl.app_user_id = v_app_user_id
          and apl.ended_at is null
          and apl.started_at <= v_now
          and coalesce(v_has_active_person, false)
          and not v_is_non_employee
        union all
        select
          7 as sort_order,
          'PROJECT_MANAGER'::text as role_code,
          'Quản lý dự án (PM)'::text as display_name,
          'CONTEXTUAL'::text as assignment_mode,
          'CONTEXT_PROJECT'::text as scope_kind,
          pma.project_id as scope_id,
          pma.assignment_id::text as assignment_id,
          false as is_protected,
          false as can_revoke,
          null::text as cannot_revoke_reason
        from public.direct_entry_project_manager_assignments pma
        join public.direct_entry_projects pr on pr.project_id = pma.project_id and pr.active
        join public.recruiters r on r.recruiter_id = pma.manager_recruiter_id and r.active
        join public.direct_entry_app_user_recruiter_links rl
          on rl.recruiter_id = pma.manager_recruiter_id
         and rl.app_user_id = v_app_user_id
         and rl.verified = true
         and rl.is_current = true
         and not rl.suspended_by_account_disable
         and (rl.valid_to is null or v_today < rl.valid_to)
        where pma.is_current = true
          and pma.revoked_at is null
          and (pma.valid_to is null or (pma.valid_to > pma.valid_from and v_today < pma.valid_to))
          and pma.valid_from <= v_today
          and rl.valid_from <= v_today
          and (rl.valid_to > rl.valid_from or rl.valid_to is null)
          and public.direct_entry_actor_is_assigned_project_manager(v_app_user_id, pr.project_id)
        union all
        select
          8 as sort_order,
          'PROJECT_ACCOUNTANT'::text as role_code,
          'Kế toán dự án'::text as display_name,
          'CONTEXTUAL'::text as assignment_mode,
          'CONTEXT_PROJECT'::text as scope_kind,
          pa.project_id as scope_id,
          pa.assignment_id::text as assignment_id,
          false as is_protected,
          false as can_revoke,
          null::text as cannot_revoke_reason
        from public.vendor_finance_project_accountants pa
        join public.direct_entry_projects pr on pr.project_id = pa.project_id and pr.active
        where pa.accountant_user_id = v_app_user_id
          and pa.ended_at is null
          and pa.valid_from <= v_today
          and (pa.valid_to is null or (pa.valid_to > pa.valid_from and v_today < pa.valid_to))
      ) ar
      where ar.role_code is not null;
  end if;

  return (
    select pg_catalog.jsonb_build_object(
      'auth_subject', u.auth_subject,
      'app_user_id', u.app_user_id,
      'display_name', u.display_name,
      'enabled', u.enabled,
      'capabilities', coalesce(v_capabilities, '[]'::jsonb),
      'recruiter_links', coalesce(v_recruiter_links, '[]'::jsonb),
      'teams', coalesce(v_teams, '[]'::jsonb),
      'team_scope_grants', coalesce(v_team_scope_grants, '[]'::jsonb),
      'all_scope_grants', coalesce(v_all_scope_grants, '[]'::jsonb),
      'allowed_worker_tabs', coalesce(v_allowed_worker_tabs, '[]'::jsonb),
      'effective_grants', coalesce(v_effective_grants, '[]'::jsonb),
      'assigned_roles', coalesce(v_assigned_roles, '[]'::jsonb)
    ) || case
      when pg_catalog.jsonb_array_length(v_review_scopes) > 0
        then pg_catalog.jsonb_build_object('effective_report_review_scopes', v_review_scopes)
      else '{}'::jsonb
    end
    from public.direct_entry_app_users u
    where u.app_user_id = v_app_user_id
  );
end;
$function$;

revoke all on function public.direct_entry_resolve_actor_context(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_resolve_actor_context(uuid)
  to service_role;

-- =============================================================================
-- SECTION 6: External Account Provisioner Guard & Partner Provisioning RPCs
-- =============================================================================

create or replace function public.direct_entry_assert_actor_external_account_provisioner(
  p_auth_subject uuid,
  p_app_user_id uuid
)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if public.direct_entry_authz__internal_has_paired_capability(
       p_app_user_id, 'worker_account_provision', 'ALL', null
     )
     or public.direct_entry_authz__internal_has_paired_capability(
       p_app_user_id, 'vendor_account_provision', 'ALL', null
     ) then
    return 'external_account_provision';
  end if;

  raise exception 'actor is not authorized for external account provisioning' using errcode = '42501';
end;
$function$;

revoke all on function public.direct_entry_assert_actor_external_account_provisioner(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.partner_account_preflight_conflicts_admin(
  p_auth_subject uuid,
  p_app_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_intra jsonb := '[]'::jsonb;
  v_cross jsonb := '[]'::jsonb;
  v_unregistered jsonb := '[]'::jsonb;
  v_email_collisions jsonb := '[]'::jsonb;
  v_total_conflicts integer := 0;
begin
  begin
    perform public.direct_entry_assert_catalog_operator(p_auth_subject, p_app_user_id);
  exception when insufficient_privilege then
    perform public.direct_entry_assert_actor_external_account_provisioner(p_auth_subject, p_app_user_id);
  end;

  with catalog_entries as (
    select
      'VENDOR'::text as partner_kind,
      v.vendor_id as partner_id,
      pg_catalog.lower(pg_catalog.btrim(v.vendor_id)) as canonical_code,
      v.display_name,
      v.active
    from public.vendors v
    where v.vendor_id <> '__system_vendor__'
    union all
    select
      'COLLABORATOR'::text as partner_kind,
      c.collaborator_id as partner_id,
      pg_catalog.lower(pg_catalog.btrim(c.collaborator_id)) as canonical_code,
      c.display_name,
      c.active
    from public.collaborators c
    where c.collaborator_id <> '__system_vendor__'
  ),
  intra_groups as (
    select
      ce.partner_kind,
      ce.canonical_code,
      count(*)::integer as row_count,
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'partner_id', ce.partner_id,
          'display_name', ce.display_name,
          'active', ce.active
        )
        order by ce.partner_id asc
      ) as rows
    from catalog_entries ce
    group by ce.partner_kind, ce.canonical_code
    having count(*) > 1
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'partner_kind', ig.partner_kind,
        'canonical_code', ig.canonical_code,
        'row_count', ig.row_count,
        'rows', ig.rows
      )
      order by ig.partner_kind asc, ig.canonical_code asc
    ),
    '[]'::jsonb
  )
    into v_intra
    from intra_groups ig;

  with catalog_entries as (
    select
      'VENDOR'::text as partner_kind,
      v.vendor_id as partner_id,
      pg_catalog.lower(pg_catalog.btrim(v.vendor_id)) as canonical_code,
      v.display_name,
      v.active
    from public.vendors v
    where v.vendor_id <> '__system_vendor__'
    union all
    select
      'COLLABORATOR'::text as partner_kind,
      c.collaborator_id as partner_id,
      pg_catalog.lower(pg_catalog.btrim(c.collaborator_id)) as canonical_code,
      c.display_name,
      c.active
    from public.collaborators c
    where c.collaborator_id <> '__system_vendor__'
  ),
  cross_groups as (
    select
      ce.canonical_code,
      count(distinct ce.partner_kind)::integer as kind_count,
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'partner_kind', ce.partner_kind,
          'partner_id', ce.partner_id,
          'display_name', ce.display_name,
          'active', ce.active
        )
        order by ce.partner_kind asc, ce.partner_id asc
      ) as rows
    from catalog_entries ce
    group by ce.canonical_code
    having count(distinct ce.partner_kind) > 1
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'canonical_code', cg.canonical_code,
        'rows', cg.rows
      )
      order by cg.canonical_code asc
    ),
    '[]'::jsonb
  )
    into v_cross
    from cross_groups cg;

  with catalog_entries as (
    select
      'VENDOR'::text as partner_kind,
      v.vendor_id as partner_id,
      pg_catalog.lower(pg_catalog.btrim(v.vendor_id)) as canonical_code,
      v.display_name,
      v.active
    from public.vendors v
    where v.vendor_id <> '__system_vendor__'
    union all
    select
      'COLLABORATOR'::text as partner_kind,
      c.collaborator_id as partner_id,
      pg_catalog.lower(pg_catalog.btrim(c.collaborator_id)) as canonical_code,
      c.display_name,
      c.active
    from public.collaborators c
    where c.collaborator_id <> '__system_vendor__'
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'partner_kind', ce.partner_kind,
        'partner_id', ce.partner_id,
        'canonical_code', ce.canonical_code,
        'display_name', ce.display_name,
        'active', ce.active
      )
      order by ce.canonical_code asc, ce.partner_kind asc, ce.partner_id asc
    ),
    '[]'::jsonb
  )
    into v_unregistered
    from catalog_entries ce
   where not exists (
     select 1
       from public.partner_code_registry r
      where r.canonical_code = ce.canonical_code
        and (
          (ce.partner_kind = 'VENDOR' and r.vendor_id = ce.partner_id)
          or
          (ce.partner_kind = 'COLLABORATOR' and r.collaborator_id = ce.partner_id)
        )
   );

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'email', c.email,
        'canonical_code', c.canonical_code,
        'auth_subject', c.auth_subject
      )
      order by c.email asc, c.auth_subject asc
    ),
    '[]'::jsonb
  )
    into v_email_collisions
    from public.partner__internal_list_auth_email_collisions() c;

  v_total_conflicts := pg_catalog.jsonb_array_length(v_intra)
    + pg_catalog.jsonb_array_length(v_cross)
    + pg_catalog.jsonb_array_length(v_unregistered)
    + pg_catalog.jsonb_array_length(v_email_collisions);

  return pg_catalog.jsonb_build_object(
    'checked_at', pg_catalog.clock_timestamp(),
    'has_conflicts', v_total_conflicts > 0,
    'conflict_count', v_total_conflicts,
    'intra_catalog_duplicates', v_intra,
    'cross_catalog_duplicates', v_cross,
    'unregistered_catalog_rows', v_unregistered,
    'auth_email_collisions', v_email_collisions
  );
end;
$function$;

revoke all on function public.partner_account_preflight_conflicts_admin(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.partner_account_preflight_conflicts_admin(uuid, uuid)
  to service_role;

create or replace function public.partner_account_provision_begin(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_partner_kind text,
  p_partner_id text,
  p_reason text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_partner_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_partner_kind, '')));
  v_partner_id text := pg_catalog.btrim(coalesce(p_partner_id, ''));
  v_canonical_code text;
  v_parent_display_name text;
  v_parent_active boolean := false;
  v_reason text;
  v_reason_id uuid;
  v_pa public.partner_accounts%rowtype;
  v_intent public.direct_entry_account_operation_intents%rowtype;
  v_conflict_count integer := 0;
  v_prior jsonb;
  v_result jsonb;
  v_auth_email text;
begin
  perform public.direct_entry_assert_actor_external_account_provisioner(p_auth_subject, p_actor_app_user_id);

  if v_partner_kind not in ('VENDOR', 'COLLABORATOR') then
    raise exception 'PARTNER_KIND_INVALID' using errcode = '22023';
  end if;
  if v_partner_id = '' or v_partner_id = '__system_vendor__' then
    raise exception 'PARTNER_ID_INVALID' using errcode = '22023';
  end if;
  v_canonical_code := pg_catalog.lower(v_partner_id);
  if not public.direct_entry_is_canonical_login_id(v_canonical_code) then
    raise exception 'PARTNER_USERNAME_FORMAT_INVALID' using errcode = '22023';
  end if;
  if p_reason is not null and pg_catalog.length(p_reason) > 4000 then
    raise exception 'reason exceeds maximum length' using errcode = '22023';
  end if;
  v_reason := nullif(pg_catalog.btrim(p_reason), '');
  if p_idempotency_key is null or pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) = 0
     or pg_catalog.length(p_idempotency_key) > 128 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_actor_app_user_id,
    'partner_account_provision_begin',
    p_idempotency_key,
    public.direct_entry_payload_hash(pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'reason', v_reason
    ))
  );
  if v_prior is not null then
    return v_prior;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('partner_code:' || v_canonical_code, 0)
  );

  if v_partner_kind = 'VENDOR' then
    select v.display_name, v.active
      into v_parent_display_name, v_parent_active
      from public.vendors v
     where v.vendor_id = v_partner_id
       and v.vendor_id <> '__system_vendor__'
     for update;
  else
    select c.display_name, c.active
      into v_parent_display_name, v_parent_active
      from public.collaborators c
     where c.collaborator_id = v_partner_id
       and c.collaborator_id <> '__system_vendor__'
     for update;
  end if;

  if not found then
    raise exception 'PARTNER_NOT_FOUND' using errcode = 'P0002';
  end if;
  if not coalesce(v_parent_active, false) then
    raise exception 'PARTNER_PARENT_INACTIVE' using errcode = 'PT409';
  end if;

  select count(*)::integer
    into v_conflict_count
    from (
      select 1
        from public.vendors v
       where v.vendor_id <> '__system_vendor__'
         and pg_catalog.lower(pg_catalog.btrim(v.vendor_id)) = v_canonical_code
      union all
      select 1
        from public.collaborators c
       where c.collaborator_id <> '__system_vendor__'
         and pg_catalog.lower(pg_catalog.btrim(c.collaborator_id)) = v_canonical_code
    ) x;

  if v_conflict_count <> 1
     or not exists (
       select 1
         from public.partner_code_registry r
        where r.canonical_code = v_canonical_code
          and r.partner_kind = v_partner_kind
          and (
            (v_partner_kind = 'VENDOR' and r.vendor_id = v_partner_id)
            or
            (v_partner_kind = 'COLLABORATOR' and r.collaborator_id = v_partner_id)
          )
     ) then
    raise exception 'PARTNER_CODE_CONFLICT' using errcode = 'PT409';
  end if;

  select pa.*
    into v_pa
    from public.partner_accounts pa
   where pa.canonical_code = v_canonical_code
   for update;

  if not found then
    insert into public.partner_accounts (
      partner_kind,
      vendor_id,
      collaborator_id,
      canonical_code,
      account_state
    ) values (
      v_partner_kind,
      case when v_partner_kind = 'VENDOR' then v_partner_id else null end,
      case when v_partner_kind = 'COLLABORATOR' then v_partner_id else null end,
      v_canonical_code,
      'UNPROVISIONED'
    )
    returning * into v_pa;
  end if;

  if v_pa.account_state <> 'UNPROVISIONED' or v_pa.app_user_id is not null then
    raise exception 'PARTNER_ACCOUNT_ALREADY_PROVISIONED' using errcode = 'PT409';
  end if;

  v_auth_email := v_canonical_code || '@hrpartner.vn';

  if v_pa.provision_intent_id is not null then
    select i.*
      into v_intent
      from public.direct_entry_account_operation_intents i
     where i.intent_id = v_pa.provision_intent_id
     for update;

    if found and v_intent.kind = 'CREATE_ACCOUNT' and v_intent.login_id = v_canonical_code then
      if v_intent.state in ('BLOCKED', 'CONFLICT') then
        raise exception 'PARTNER_PROVISION_INTENT_BLOCKED' using errcode = 'PT409';
      end if;
      if v_intent.state in ('PENDING', 'IN_FLIGHT', 'INDETERMINATE') then
        update public.direct_entry_account_operation_intents
           set state = case when state = 'PENDING' then 'IN_FLIGHT' else state end,
               claimed_at = coalesce(claimed_at, pg_catalog.clock_timestamp()),
               updated_at = pg_catalog.clock_timestamp()
         where intent_id = v_intent.intent_id
         returning * into v_intent;

        v_result := pg_catalog.jsonb_build_object(
          'intent_id', v_intent.intent_id,
          'intent_token', v_intent.intent_token,
          'state', v_intent.state,
          'resumed', true,
          'partner_account_id', v_pa.partner_account_id,
          'partner_kind', v_pa.partner_kind,
          'partner_id', v_partner_id,
          'canonical_code', v_canonical_code,
          'username', v_canonical_code,
          'auth_email', v_auth_email,
          'display_name', pg_catalog.btrim(v_parent_display_name)
        );
        perform public.direct_entry_idempotency_finish(
          p_actor_app_user_id, 'partner_account_provision_begin', p_idempotency_key, v_result
        );
        return v_result;
      end if;
    end if;
  end if;

  if exists (
    select 1
      from public.direct_entry_account_operation_intents i
     where i.kind = 'CREATE_ACCOUNT'
       and i.login_id = v_canonical_code
       and i.state in ('PENDING', 'IN_FLIGHT', 'INDETERMINATE', 'BLOCKED', 'CONFLICT')
  ) then
    raise exception 'PARTNER_LOGIN_CONFLICT' using errcode = 'PT409';
  end if;

  if public.partner__internal_auth_email_exists(v_auth_email) then
    raise exception 'PARTNER_AUTH_EMAIL_CONFLICT' using errcode = 'PT409';
  end if;

  v_reason_id := public.direct_entry_reason(p_actor_app_user_id, v_reason);

  insert into public.direct_entry_account_operation_intents (
    kind,
    state,
    login_id,
    display_name,
    account_ref,
    auth_subject,
    idempotency_key,
    reason_id,
    claimed_at
  ) values (
    'CREATE_ACCOUNT',
    'IN_FLIGHT',
    v_canonical_code,
    pg_catalog.btrim(v_parent_display_name),
    null,
    null,
    p_idempotency_key,
    v_reason_id,
    pg_catalog.clock_timestamp()
  ) returning * into v_intent;

  update public.partner_accounts
     set provision_intent_id = v_intent.intent_id,
         version = version + 1
   where partner_account_id = v_pa.partner_account_id
   returning * into v_pa;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields
  ) values (
    p_auth_subject, p_actor_app_user_id, 'partner_account_provision_begin', 'vendor_account_provision',
    v_canonical_code, 'all', 'APPLIED', v_reason_id,
    array['provision_intent_id']
  );

  v_result := pg_catalog.jsonb_build_object(
    'intent_id', v_intent.intent_id,
    'intent_token', v_intent.intent_token,
    'state', v_intent.state,
    'resumed', false,
    'partner_account_id', v_pa.partner_account_id,
    'partner_kind', v_pa.partner_kind,
    'partner_id', v_partner_id,
    'canonical_code', v_canonical_code,
    'username', v_canonical_code,
    'auth_email', v_auth_email,
    'display_name', pg_catalog.btrim(v_parent_display_name)
  );
  perform public.direct_entry_idempotency_finish(
    p_actor_app_user_id, 'partner_account_provision_begin', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.partner_account_provision_begin(uuid, uuid, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.partner_account_provision_begin(uuid, uuid, text, text, text, text)
  to service_role;

create or replace function public.partner_account_provision_finalize(
  p_auth_subject uuid,
  p_actor_app_user_id uuid,
  p_partner_kind text,
  p_partner_id text,
  p_intent_id uuid,
  p_intent_token uuid,
  p_created_auth_subject uuid,
  p_activation_code_hash text,
  p_activation_expires_at timestamp with time zone,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_partner_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_partner_kind, '')));
  v_partner_id text := pg_catalog.btrim(coalesce(p_partner_id, ''));
  v_canonical_code text;
  v_hash text := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_activation_code_hash, ''))), '');
  v_intent public.direct_entry_account_operation_intents%rowtype;
  v_pa public.partner_accounts%rowtype;
  v_parent_display_name text;
  v_parent_active boolean := false;
  v_app_user public.direct_entry_app_users%rowtype;
  v_revision_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_prior jsonb;
  v_result jsonb;
begin
  perform public.direct_entry_assert_actor_external_account_provisioner(p_auth_subject, p_actor_app_user_id);

  if v_partner_kind not in ('VENDOR', 'COLLABORATOR') or v_partner_id = '' then
    raise exception 'PARTNER_TARGET_INVALID' using errcode = '22023';
  end if;
  if p_intent_id is null or p_intent_token is null or p_created_auth_subject is null then
    raise exception 'PARTNER_PROVISION_PARAMS_REQUIRED' using errcode = '22023';
  end if;
  if v_hash is not null and v_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'PARTNER_ACTIVATION_HASH_INVALID' using errcode = '22023';
  end if;
  if p_activation_expires_at is not null and p_activation_expires_at <= v_now then
    raise exception 'PARTNER_ACTIVATION_EXPIRY_INVALID' using errcode = '22023';
  end if;
  if p_idempotency_key is null or pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) = 0
     or pg_catalog.length(p_idempotency_key) > 128 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  v_canonical_code := pg_catalog.lower(v_partner_id);

  v_prior := public.direct_entry_idempotency_begin(
    p_actor_app_user_id,
    'partner_account_provision_finalize',
    p_idempotency_key,
    public.direct_entry_payload_hash(pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'intent_id', p_intent_id,
      'intent_token', p_intent_token,
      'created_auth_subject', p_created_auth_subject,
      'activation_code_hash', v_hash,
      'activation_expires_at', p_activation_expires_at
    ))
  );
  if v_prior is not null then
    return v_prior;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('partner_code:' || v_canonical_code, 0)
  );

  v_intent := public.direct_entry_lock_account_operation(p_intent_id);
  if v_intent.kind <> 'CREATE_ACCOUNT' or v_intent.login_id <> v_canonical_code then
    raise exception 'PARTNER_PROVISION_INTENT_MISMATCH' using errcode = '22023';
  end if;

  select pa.*
    into v_pa
    from public.partner_accounts pa
   where pa.canonical_code = v_canonical_code
     and pa.partner_kind = v_partner_kind
     and (
       (v_partner_kind = 'VENDOR' and pa.vendor_id = v_partner_id)
       or
       (v_partner_kind = 'COLLABORATOR' and pa.collaborator_id = v_partner_id)
     )
   for update;

  if not found then
    raise exception 'PARTNER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_pa.provision_intent_id is distinct from p_intent_id then
    raise exception 'PARTNER_PROVISION_INTENT_MISMATCH' using errcode = 'PT409';
  end if;

  if v_pa.account_state <> 'UNPROVISIONED' or v_pa.app_user_id is not null then
    raise exception 'PARTNER_ACCOUNT_ALREADY_PROVISIONED' using errcode = 'PT409';
  end if;

  if v_intent.state not in ('PENDING', 'IN_FLIGHT', 'INDETERMINATE') then
    raise exception 'PARTNER_PROVISION_INTENT_NOT_CLAIMABLE' using errcode = 'PT409';
  end if;

  if v_intent.intent_token <> p_intent_token then
    update public.direct_entry_account_operation_intents
       set state = 'BLOCKED',
           resolved_at = v_now,
           updated_at = v_now
     where intent_id = p_intent_id;
    raise exception 'PARTNER_PROVISION_PROVENANCE_MISMATCH' using errcode = 'PT409';
  end if;

  if v_partner_kind = 'VENDOR' then
    select v.display_name, v.active
      into v_parent_display_name, v_parent_active
      from public.vendors v
     where v.vendor_id = v_partner_id
     for share;
  else
    select c.display_name, c.active
      into v_parent_display_name, v_parent_active
      from public.collaborators c
     where c.collaborator_id = v_partner_id
     for share;
  end if;

  if not found then
    raise exception 'PARTNER_NOT_FOUND' using errcode = 'P0002';
  end if;
  if not coalesce(v_parent_active, false) then
    raise exception 'PARTNER_PARENT_INACTIVE' using errcode = 'PT409';
  end if;

  if exists (
    select 1
      from public.direct_entry_app_users u
     where u.auth_subject = p_created_auth_subject
  ) then
    raise exception 'PARTNER_AUTH_SUBJECT_ALREADY_LINKED' using errcode = 'PT409';
  end if;

  insert into public.direct_entry_app_users (
    auth_subject, enabled, display_name, authz_managed
  ) values (
    p_created_auth_subject, true, pg_catalog.btrim(v_parent_display_name), true
  ) returning * into v_app_user;

  insert into public.direct_entry_app_user_revisions (
    app_user_id, version, actor_user_id, action, before_snapshot, after_snapshot, reason_id
  ) values (
    v_app_user.app_user_id,
    v_app_user.version,
    p_actor_app_user_id,
    'account_created',
    null,
    jsonb_build_object('display_name', v_app_user.display_name, 'enabled', true),
    v_intent.reason_id
  ) returning revision_id into v_revision_id;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields, app_user_revision_id
  ) values (
    p_auth_subject, p_actor_app_user_id, 'partner_account_provision_finalize', 'vendor_account_provision',
    v_canonical_code, 'all', 'APPLIED', v_intent.reason_id,
    array['app_user_id', 'username', 'account_state', 'activated_at'], v_revision_id
  );

  update public.direct_entry_account_operation_intents
     set state = 'APPLIED',
         resolved_at = v_now,
         updated_at = v_now,
         auth_subject = p_created_auth_subject,
         account_ref = v_app_user.app_user_id
   where intent_id = p_intent_id;

  update public.partner_accounts
     set app_user_id = v_app_user.app_user_id,
         username = v_canonical_code,
         account_state = 'ACTIVE',
         activation_code_hash = null,
         activation_expires_at = null,
         activation_attempts = 0,
         activated_at = v_now,
         must_change_password = false,
         version = version + 1
   where partner_account_id = v_pa.partner_account_id
   returning * into v_pa;

  v_result := pg_catalog.jsonb_build_object(
    'partner_account_id', v_pa.partner_account_id,
    'partner_kind', v_pa.partner_kind,
    'partner_id', v_partner_id,
    'canonical_code', v_pa.canonical_code,
    'username', v_pa.username,
    'app_user_id', v_app_user.app_user_id,
    'auth_subject', p_created_auth_subject,
    'account_state', v_pa.account_state,
    'activated_at', v_pa.activated_at,
    'activation_expires_at', v_pa.activation_expires_at,
    'must_change_password', v_pa.must_change_password,
    'version', v_pa.version,
    'revision_id', v_revision_id,
    'intent_id', p_intent_id
  );

  perform public.direct_entry_idempotency_finish(
    p_actor_app_user_id, 'partner_account_provision_finalize', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.partner_account_provision_finalize(uuid, uuid, text, text, uuid, uuid, uuid, text, timestamp with time zone, text)
  from public, anon, authenticated, service_role;
grant execute on function public.partner_account_provision_finalize(uuid, uuid, text, text, uuid, uuid, uuid, text, timestamp with time zone, text)
  to service_role;

create or replace function public.direct_entry_list_vendors_admin(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_search text default null,
  p_include_inactive boolean default true,
  p_page integer default 1,
  p_page_size integer default 25
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_search text;
  v_include_inactive boolean := coalesce(p_include_inactive, true);
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_total integer;
  v_vendors jsonb;
begin
  begin
    perform public.direct_entry_assert_catalog_operator(p_auth_subject, p_app_user_id);
  exception when insufficient_privilege then
    perform public.direct_entry_assert_actor_external_account_provisioner(p_auth_subject, p_app_user_id);
  end;

  if p_search is not null and length(btrim(p_search)) > 256 then
    raise exception 'invalid vendor search' using errcode = '22023';
  end if;
  v_search := nullif(btrim(coalesce(p_search, '')), '');
  if v_page < 1 or v_page > 1000 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;

  select count(*)::int into v_total
    from public.vendors v
   where v.vendor_id <> '__system_vendor__'
     and (v_include_inactive or v.active)
     and (
       v_search is null
       or v.display_name ilike '%' || v_search || '%'
       or v.vendor_id ilike '%' || v_search || '%'
     );

  select coalesce(jsonb_agg(t.projection order by t.display_name, t.vendor_id), '[]'::jsonb)
    into v_vendors
    from (
      select public.direct_entry_vendor_admin_projection(
               v, rev.revision_count,
               public.direct_entry_vendor_representation_recruiter(v.vendor_id)
             ) as projection,
             v.display_name,
             v.vendor_id
        from public.vendors v
        left join lateral (
          select count(*)::int as revision_count
            from public.direct_entry_vendor_revisions r
           where r.vendor_id = v.vendor_id
        ) rev on true
       where v.vendor_id <> '__system_vendor__'
         and (v_include_inactive or v.active)
         and (
           v_search is null
           or v.display_name ilike '%' || v_search || '%'
           or v.vendor_id ilike '%' || v_search || '%'
         )
       order by v.display_name, v.vendor_id
       limit v_page_size offset (v_page - 1) * v_page_size
    ) t;

  return jsonb_build_object(
    'authorization_date', public.direct_entry_authorization_date(),
    'include_inactive', v_include_inactive,
    'search', v_search,
    'page', v_page,
    'page_size', v_page_size,
    'total', v_total,
    'vendors', v_vendors
  );
end;
$function$;

revoke all on function public.direct_entry_list_vendors_admin(uuid, uuid, text, boolean, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_vendors_admin(uuid, uuid, text, boolean, integer, integer)
  to service_role;

create or replace function public.direct_entry_get_vendor_admin(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_vendor_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_vendor jsonb;
begin
  begin
    perform public.direct_entry_assert_catalog_operator(p_auth_subject, p_app_user_id);
  exception when insufficient_privilege then
    perform public.direct_entry_assert_actor_external_account_provisioner(p_auth_subject, p_app_user_id);
  end;

  if p_vendor_id is null or btrim(p_vendor_id) = '' then
    raise exception 'vendor required' using errcode = '22023';
  end if;

  select public.direct_entry_vendor_admin_projection(
           v, rev.revision_count,
           public.direct_entry_vendor_representation_recruiter(v.vendor_id)
         )
    into v_vendor
    from public.vendors v
    left join lateral (
      select count(*)::int as revision_count
        from public.direct_entry_vendor_revisions r
       where r.vendor_id = v.vendor_id
    ) rev on true
   where v.vendor_id = p_vendor_id
     and v.vendor_id <> '__system_vendor__';

  if v_vendor is null then
    raise exception 'vendor not found' using errcode = 'P0002';
  end if;
  return v_vendor;
end;
$function$;

revoke all on function public.direct_entry_get_vendor_admin(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_get_vendor_admin(uuid, uuid, text)
  to service_role;

create or replace function public.direct_entry_list_collaborators_admin(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_search text default null,
  p_include_inactive boolean default false,
  p_page integer default 1,
  p_page_size integer default 25
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_search text;
  v_include_inactive boolean := coalesce(p_include_inactive, false);
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_total integer;
  v_items jsonb;
begin
  begin
    perform public.direct_entry_assert_catalog_operator(p_auth_subject, p_app_user_id);
  exception when insufficient_privilege then
    perform public.direct_entry_assert_actor_external_account_provisioner(p_auth_subject, p_app_user_id);
  end;

  if p_search is not null and length(btrim(p_search)) > 256 then
    raise exception 'invalid collaborator search' using errcode = '22023';
  end if;
  v_search := nullif(btrim(coalesce(p_search, '')), '');
  if v_page < 1 or v_page > 1000 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;

  select count(*)::int into v_total
    from public.collaborators c
   where c.collaborator_id <> '__system_vendor__'
     and (v_include_inactive or c.active)
     and (
       v_search is null
       or c.display_name ilike '%' || v_search || '%'
       or c.collaborator_id ilike '%' || v_search || '%'
     );

  select coalesce(jsonb_agg(t.projection order by t.display_name, t.collaborator_id), '[]'::jsonb)
    into v_items
    from (
      select public.direct_entry_collaborator_admin_projection(c) as projection,
             c.display_name,
             c.collaborator_id
        from public.collaborators c
       where c.collaborator_id <> '__system_vendor__'
         and (v_include_inactive or c.active)
         and (
           v_search is null
           or c.display_name ilike '%' || v_search || '%'
           or c.collaborator_id ilike '%' || v_search || '%'
         )
       order by c.display_name, c.collaborator_id
       limit v_page_size offset (v_page - 1) * v_page_size
    ) t;

  return jsonb_build_object(
    'items', v_items,
    'total', v_total,
    'page', v_page,
    'page_size', v_page_size
  );
end;
$function$;

revoke all on function public.direct_entry_list_collaborators_admin(uuid, uuid, text, boolean, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_collaborators_admin(uuid, uuid, text, boolean, integer, integer)
  to service_role;

create or replace function public.direct_entry_get_collaborator_admin(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_collaborator_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_item jsonb;
begin
  begin
    perform public.direct_entry_assert_catalog_operator(p_auth_subject, p_app_user_id);
  exception when insufficient_privilege then
    perform public.direct_entry_assert_actor_external_account_provisioner(p_auth_subject, p_app_user_id);
  end;

  if p_collaborator_id is null or btrim(p_collaborator_id) = '' then
    raise exception 'collaborator required' using errcode = '22023';
  end if;

  select public.direct_entry_collaborator_admin_projection(c)
    into v_item
    from public.collaborators c
   where c.collaborator_id = btrim(p_collaborator_id)
     and c.collaborator_id <> '__system_vendor__';

  if v_item is null then
    raise exception 'collaborator not found' using errcode = 'P0002';
  end if;
  return v_item;
end;
$function$;

revoke all on function public.direct_entry_get_collaborator_admin(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_get_collaborator_admin(uuid, uuid, text)
  to service_role;

-- =============================================================================
-- SECTION 7: Fail-Closed Postcheck
-- =============================================================================

do $postcheck$
declare
  v_service_rpcs text[] := array[
    'public.direct_entry_authz_create_group_admin(uuid, uuid, text, text, text, uuid, uuid, text[], jsonb, text, uuid, text)',
    'public.direct_entry_authz_update_group_admin(uuid, uuid, uuid, integer, text, text, uuid, uuid, boolean, text[], jsonb, text, uuid, text)',
    'public.direct_entry_authz_list_account_direct_capabilities_admin(uuid, uuid, uuid)',
    'public.direct_entry_authz_grant_direct_capability_admin(uuid, uuid, uuid, text, text, uuid, text)',
    'public.direct_entry_authz_revoke_direct_capability_admin(uuid, uuid, uuid, text, text, uuid, text)',
    'public.direct_entry_resolve_actor_context(uuid)',
    'public.partner_account_preflight_conflicts_admin(uuid, uuid)',
    'public.partner_account_provision_begin(uuid, uuid, text, text, text, text)',
    'public.partner_account_provision_finalize(uuid, uuid, text, text, uuid, uuid, uuid, text, timestamp with time zone, text)',
    'public.direct_entry_list_vendors_admin(uuid, uuid, text, boolean, integer, integer)',
    'public.direct_entry_get_vendor_admin(uuid, uuid, text)',
    'public.direct_entry_list_collaborators_admin(uuid, uuid, text, boolean, integer, integer)',
    'public.direct_entry_get_collaborator_admin(uuid, uuid, text)'
  ];
  v_internal_fns text[] := array[
    'public.direct_entry_authz__trg_guard_user_group_capability()',
    'public.direct_entry_authz__internal_is_external_account(uuid)',
    'public.direct_entry_authz__internal_resolve_effective_grants(uuid)',
    'public.direct_entry_assert_actor_external_account_provisioner(uuid, uuid)'
  ];
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_base_owner_oid oid;
  v_base_owner name;
  v_can_set_owner boolean := false;
  v_rec record;
  v_missing_sysadmin_caps integer := 0;
begin
  select c.relowner, r.rolname
    into v_base_owner_oid, v_base_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entry_app_users'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null then
    raise exception 'Worker authz migration postcheck failed: base owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker authz migration postcheck failed: missing RPC %', v_sig using errcode = '55000';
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
      raise exception 'Worker authz migration postcheck failed: definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Worker authz migration postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Worker authz migration postcheck failed: missing internal fn %', v_sig using errcode = '55000';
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
      raise exception 'Worker authz migration postcheck failed: internal definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Worker authz migration postcheck failed: internal ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  select count(*)::integer
    into v_missing_sysadmin_caps
    from public.authz_user_groups g
    cross join (values ('worker_account_provision'), ('vendor_account_provision')) as cap(capability)
   where g.is_system_admin = true
     and g.active = true
     and not exists (
       select 1
         from public.authz_user_group_capabilities gc
        where gc.group_id = g.group_id
          and gc.ended_at is null
          and gc.capability = cap.capability
     );

  if v_missing_sysadmin_caps <> 0 then
    raise exception 'Worker authz migration postcheck failed: SYSTEM_ADMIN missing % seeded provision capability row(s)', v_missing_sysadmin_caps using errcode = '55000';
  end if;
end
$postcheck$;

commit;
