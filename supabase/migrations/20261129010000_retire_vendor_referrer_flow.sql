-- =============================================================================
-- Retire Vendor Referrer Attribution Flow (append-only forward migration)
--
-- Scope (100% forward migration; zero historical migration edits):
--   1. Preserve historical data: keep public.vendor_referrer_links,
--      public.vendor_referrer_audit_events, their triggers
--      (vendor_referrer_links_interval_guard_trg,
--      vendor_referrer_audit_events_immutable_trg),
--      public.direct_entry_vendor_referrer__internal_guard_link(), and
--      direct_entries.vendor_id / direct_entry__internal_resolve_recruiter_source
--      / 20261128120000 snapshot & early-date logic untouched (FORCE RLS + 0
--      policies + REVOKE ALL preserved).
--   2. Retire capability 'vendor_referrer_manage' cleanly without losing history:
--      - Update direct_entry_authz__trg_guard_user_group_capability() to reject
--        INSERT of 'vendor_referrer_manage' unconditionally across SYSTEM_ADMIN,
--        team groups, and department groups, while allowing UPDATE to close
--        ended_at on active 'vendor_referrer_manage' rows (even on SYSTEM_ADMIN).
--      - Close all active 'vendor_referrer_manage' rows in
--        authz_user_group_capabilities.
--      - Replace authz_user_group_capabilities_cap_chk to allow only the 30
--        active tokens when ended_at is null, plus historical ended
--        'vendor_referrer_manage' rows.
--      - Update direct_entry_authz_create_group_admin &
--        direct_entry_authz_update_group_admin to remove the MANAGEMENT_BOD
--        carve-out and reject 'vendor_referrer_manage'.
--      - Update direct_entry_authz__internal_resolve_effective_grants(uuid) &
--        direct_entry_resolve_actor_context(uuid) from 20261128190000 (keeping
--        partner__internal_is_partner_app_user & partner_account isolation 100%
--        intact) without 'vendor_referrer_manage'.
--   3. Revoke & drop with RESTRICT the 7 direct_entry_vendor_referrer_* RPCs
--      and 3 internal helpers.
--   4. Fail-closed postcheck aligning owners, SECURITY DEFINER, search_path,
--      ACLs, 10 dropped routines, 0 active 'vendor_referrer_manage' rows, and
--      historical table FORCE RLS + 0 policies + 0 grants.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Retire 'vendor_referrer_manage' Capability Without Losing History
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

  -- Enforce strict group capability ceilings on INSERT (reject retired capability unconditionally)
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

-- Close active 'vendor_referrer_manage' rows while preserving historical rows
update public.authz_user_group_capabilities
   set ended_at = greatest(started_at, pg_catalog.clock_timestamp())
 where capability = 'vendor_referrer_manage'
   and ended_at is null;

alter table public.authz_user_group_capabilities
  drop constraint if exists authz_user_group_capabilities_cap_chk;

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
      'bulletin_manage'
    )
    or (capability = 'vendor_referrer_manage' and ended_at is not null)
  );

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

  if p_capabilities is not null then
    for v_cap in
      select distinct nullif(pg_catalog.btrim(x), '')
        from unnest(p_capabilities) as x
       where nullif(pg_catalog.btrim(x), '') is not null
       order by 1 asc
    loop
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
  v_new_caps text[];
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

-- Preserve 20261128190000 partner__internal_is_partner_app_user & partner_account isolation,
-- while excluding retired capability 'vendor_referrer_manage'.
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
  all_grants as (
    select * from group_bundle_grants
    union all
    select * from contextual_tl_grants
    union all
    select * from contextual_tl_wr_review_grants
    union all
    select * from contextual_pa_grants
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
            'bulletin_manage'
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
-- SECTION 2: Revoke & Drop Retired Vendor Referrer RPCs + 3 Internal Helpers
-- =============================================================================

revoke all on function public.direct_entry_vendor_referrer_get_actor_access(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.direct_entry_vendor_referrer_list_candidates(uuid, uuid, text, integer)
  from public, anon, authenticated, service_role;
revoke all on function public.direct_entry_vendor_referrer_list_vendors(uuid, uuid, text, boolean, integer, integer)
  from public, anon, authenticated, service_role;
revoke all on function public.direct_entry_vendor_referrer_get_history(uuid, uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function public.direct_entry_vendor_referrer_assign(uuid, uuid, text, uuid, date, uuid, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.direct_entry_vendor_referrer_revoke(uuid, uuid, text, date, uuid, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.direct_entry_vendor_referrer_monthly_report(uuid, uuid, text, uuid, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.direct_entry_vendor_referrer__internal_assert_bod_actor(uuid, uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.direct_entry_vendor_referrer__internal_person_is_eligible_hrp_recruiter(uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.org_department__internal_user_is_active_bod(uuid, timestamptz)
  from public, anon, authenticated, service_role;

-- Dependency order: 7 RPCs first, then the 3 internal helpers with RESTRICT.
drop function public.direct_entry_vendor_referrer_get_actor_access(uuid, uuid) restrict;
drop function public.direct_entry_vendor_referrer_list_candidates(uuid, uuid, text, integer) restrict;
drop function public.direct_entry_vendor_referrer_list_vendors(uuid, uuid, text, boolean, integer, integer) restrict;
drop function public.direct_entry_vendor_referrer_get_history(uuid, uuid, text) restrict;
drop function public.direct_entry_vendor_referrer_assign(uuid, uuid, text, uuid, date, uuid, text, text) restrict;
drop function public.direct_entry_vendor_referrer_revoke(uuid, uuid, text, date, uuid, text, text) restrict;
drop function public.direct_entry_vendor_referrer_monthly_report(uuid, uuid, text, uuid, text, text) restrict;
drop function public.direct_entry_vendor_referrer__internal_assert_bod_actor(uuid, uuid, timestamptz) restrict;
drop function public.direct_entry_vendor_referrer__internal_person_is_eligible_hrp_recruiter(uuid, timestamptz) restrict;
drop function public.org_department__internal_user_is_active_bod(uuid, timestamptz) restrict;

-- =============================================================================
-- SECTION 3: Fail-Closed Postcheck
-- =============================================================================

do $postcheck$
declare
  v_service_rpcs text[] := array[
    'public.direct_entry_authz_create_group_admin(uuid, uuid, text, text, text, uuid, uuid, text[], jsonb, text, uuid, text)',
    'public.direct_entry_authz_update_group_admin(uuid, uuid, uuid, integer, text, text, uuid, uuid, boolean, text[], jsonb, text, uuid, text)',
    'public.direct_entry_resolve_actor_context(uuid)'
  ];
  v_internal_fns text[] := array[
    'public.direct_entry_authz__trg_guard_user_group_capability()',
    'public.direct_entry_authz__internal_resolve_effective_grants(uuid)'
  ];
  v_dropped_fns text[] := array[
    'public.direct_entry_vendor_referrer_get_actor_access(uuid, uuid)',
    'public.direct_entry_vendor_referrer_list_candidates(uuid, uuid, text, integer)',
    'public.direct_entry_vendor_referrer_list_vendors(uuid, uuid, text, boolean, integer, integer)',
    'public.direct_entry_vendor_referrer_get_history(uuid, uuid, text)',
    'public.direct_entry_vendor_referrer_assign(uuid, uuid, text, uuid, date, uuid, text, text)',
    'public.direct_entry_vendor_referrer_revoke(uuid, uuid, text, date, uuid, text, text)',
    'public.direct_entry_vendor_referrer_monthly_report(uuid, uuid, text, uuid, text, text)',
    'public.direct_entry_vendor_referrer__internal_assert_bod_actor(uuid, uuid, timestamptz)',
    'public.direct_entry_vendor_referrer__internal_person_is_eligible_hrp_recruiter(uuid, timestamptz)',
    'public.org_department__internal_user_is_active_bod(uuid, timestamptz)'
  ];
  v_hist_tables text[] := array[
    'public.vendor_referrer_links',
    'public.vendor_referrer_audit_events'
  ];
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_base_owner_oid oid;
  v_base_owner name;
  v_can_set_owner boolean := false;
  v_rec record;
  v_active_vr_cap_count integer := 0;
  v_tbl text;
  v_tbl_oid oid;
  v_tbl_rec record;
begin
  select c.relowner, r.rolname
    into v_base_owner_oid, v_base_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entry_app_users'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null then
    raise exception 'Vendor referrer retirement postcheck failed: base owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Vendor referrer retirement postcheck failed: missing RPC %', v_sig using errcode = '55000';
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
      raise exception 'Vendor referrer retirement postcheck failed: definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Vendor referrer retirement postcheck failed: RPC ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Vendor referrer retirement postcheck failed: missing internal fn %', v_sig using errcode = '55000';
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
      raise exception 'Vendor referrer retirement postcheck failed: internal definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Vendor referrer retirement postcheck failed: internal ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_dropped_fns loop
    if pg_catalog.to_regprocedure(v_sig) is not null then
      raise exception 'Vendor referrer retirement postcheck failed: retired routine still exists %', v_sig using errcode = '55000';
    end if;
  end loop;

  select count(*)::integer
    into v_active_vr_cap_count
    from public.authz_user_group_capabilities gc
   where gc.capability = 'vendor_referrer_manage'
     and gc.ended_at is null;

  if v_active_vr_cap_count <> 0 then
    raise exception 'Vendor referrer retirement postcheck failed: % active vendor_referrer_manage rows remain', v_active_vr_cap_count using errcode = '55000';
  end if;

  foreach v_tbl in array v_hist_tables loop
    v_tbl_oid := pg_catalog.to_regclass(v_tbl);
    if v_tbl_oid is null then
      raise exception 'Vendor referrer retirement postcheck failed: missing historical table %', v_tbl using errcode = '55000';
    end if;

    select
      c.relrowsecurity,
      c.relforcerowsecurity,
      (select count(*)::integer from pg_catalog.pg_policy pol where pol.polrelid = c.oid) as policy_count,
      pg_catalog.has_table_privilege('public', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as pub_priv,
      pg_catalog.has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as anon_priv,
      pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as auth_priv,
      pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as svc_priv
      into v_tbl_rec
      from pg_catalog.pg_class c
     where c.oid = v_tbl_oid;

    if not coalesce(v_tbl_rec.relrowsecurity, false)
       or not coalesce(v_tbl_rec.relforcerowsecurity, false)
       or coalesce(v_tbl_rec.policy_count, -1) <> 0
       or v_tbl_rec.pub_priv
       or v_tbl_rec.anon_priv
       or v_tbl_rec.auth_priv
       or v_tbl_rec.svc_priv then
      raise exception 'Vendor referrer retirement postcheck failed: historical table RLS/ACL drift on %', v_tbl using errcode = '55000';
    end if;
  end loop;

  if pg_catalog.to_regprocedure('public.direct_entry_vendor_referrer__internal_guard_link()') is null then
    raise exception 'Vendor referrer retirement postcheck failed: missing interval guard helper' using errcode = '55000';
  end if;
end
$postcheck$;

commit;
