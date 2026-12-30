-- =============================================================================
-- Migration #401: CRM Branch Leader Hard Branch Scoping & Telesale Control
--
-- Introduces:
--   1. public.crm_branch_leader_scopes (app_user_id <-> branch_id, 1 or many)
--   2. Internal helpers (0 external grants):
--      - public.crm__internal_user_branch_ids(uuid)
--      - public.crm__internal_user_in_branches(uuid, uuid[])
--      - public.crm__internal_actor_managed_branch_ids(uuid)
--   3. Additive branch-scope fields on crm_resolve_actor_access(uuid, uuid)
--      (Full Admin & CRM_ADMIN remain global; existing CRM_MANAGER without
--       branch scopes remains global for 100% backward compatibility).
--   4. Admin RPCs:
--      - public.crm_list_branch_leader_scopes_v1(uuid, uuid)
--      - public.crm_set_branch_leader_scopes_v1(uuid, uuid, uuid, uuid[], text)
--   5. Hard server-side branch scoping across leads, detail, assign/recall,
--      stop-care, pool cleanup, returned-to-work audit, omnichannel inbox,
--      analytics, dispatch weights (Telesale auto_dispatch_enabled & weight),
--      reconcile/disputes, and global config guards (tags/campaigns/policy).
--
-- (append-only forward migration; strict LF; zero CR; zero PGRST203 overloads)
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Branch Leader Scope Table & Internal Helpers
-- =============================================================================

create table if not exists public.crm_branch_leader_scopes (
  scope_id uuid primary key default gen_random_uuid(),
  app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete cascade,
  branch_id uuid not null
    references public.attendance_branches(branch_id) on delete restrict,
  created_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete set null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint crm_branch_leader_scopes_user_branch_key unique (app_user_id, branch_id)
);

create index if not exists crm_branch_leader_scopes_user_idx
  on public.crm_branch_leader_scopes (app_user_id);

create index if not exists crm_branch_leader_scopes_branch_idx
  on public.crm_branch_leader_scopes (branch_id);

alter table public.crm_branch_leader_scopes enable row level security;
alter table public.crm_branch_leader_scopes force row level security;
revoke all on table public.crm_branch_leader_scopes
  from public, anon, authenticated, service_role;

create or replace function public.crm__internal_user_branch_ids(
  p_app_user_id uuid
)
returns uuid[]
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select coalesce(
    array(
      select distinct aba.branch_id
        from public.attendance_branch_assignments aba
        join public.attendance_branches b
          on b.branch_id = aba.branch_id
         and b.active = true
       where aba.app_user_id = p_app_user_id
         and aba.revoked_at is null
         and aba.valid_from <= public.direct_entry_authorization_date()
         and (aba.valid_to is null or public.direct_entry_authorization_date() <= aba.valid_to)
       order by aba.branch_id asc
    ),
    array[]::uuid[]
  );
$function$;

revoke all on function public.crm__internal_user_branch_ids(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.crm__internal_user_in_branches(
  p_target_app_user_id uuid,
  p_branch_ids uuid[]
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select case
    when p_target_app_user_id is null
         or p_branch_ids is null
         or coalesce(pg_catalog.array_length(p_branch_ids, 1), 0) = 0
      then false
    else exists (
      select 1
        from public.attendance_branch_assignments aba
        join public.attendance_branches b
          on b.branch_id = aba.branch_id
         and b.active = true
       where aba.app_user_id = p_target_app_user_id
         and aba.branch_id = any(p_branch_ids)
         and aba.revoked_at is null
         and aba.valid_from <= public.direct_entry_authorization_date()
         and (aba.valid_to is null or public.direct_entry_authorization_date() <= aba.valid_to)
    )
  end;
$function$;

revoke all on function public.crm__internal_user_in_branches(uuid, uuid[])
  from public, anon, authenticated, service_role;

create or replace function public.crm__internal_actor_managed_branch_ids(
  p_app_user_id uuid
)
returns uuid[]
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select coalesce(
    array(
      select distinct s.branch_id
        from public.crm_branch_leader_scopes s
        join public.attendance_branches b
          on b.branch_id = s.branch_id
         and b.active = true
       where s.app_user_id = p_app_user_id
       order by s.branch_id asc
    ),
    array[]::uuid[]
  );
$function$;

revoke all on function public.crm__internal_actor_managed_branch_ids(uuid)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Admin RPCs for Managing CRM Branch Leader Scopes
-- =============================================================================

create or replace function public.crm_list_branch_leader_scopes_v1(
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
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_branches jsonb := '[]'::jsonb;
  v_leaders jsonb := '[]'::jsonb;
  v_eligible_staff jsonb := '[]'::jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ADMIN');

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'branch_id', b.branch_id,
        'branch_code', b.branch_code,
        'display_name', b.display_name,
        'branch_kind', b.branch_kind
      )
      order by (b.branch_kind = 'HO') desc, pg_catalog.lower(b.display_name) asc, b.branch_code asc
    ),
    '[]'::jsonb
  )
    into v_branches
    from public.attendance_branches b
   where b.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'app_user_id', r.app_user_id,
        'employee_code', r.employee_code,
        'display_name', r.display_name,
        'department_name', r.department_name,
        'branch_ids', pg_catalog.to_jsonb(r.branch_ids),
        'branches', r.branches
      )
      order by r.display_name asc, r.app_user_id asc
    ),
    '[]'::jsonb
  )
    into v_leaders
    from (
      select
        u.app_user_id,
        op.employee_code,
        public.crm__internal_resolve_user_display_name(u.app_user_id) as display_name,
        (
          select d.name
            from public.organization_person_department_memberships opdm
            join public.organization_departments d
              on d.department_id = opdm.department_id
             and d.is_active = true
           where opdm.person_id = op.person_id
             and opdm.ended_at is null
             and opdm.started_at <= v_now
           order by opdm.started_at desc, opdm.membership_id desc
           limit 1
        ) as department_name,
        pg_catalog.array_agg(b.branch_id order by pg_catalog.lower(b.display_name) asc, b.branch_code asc) as branch_ids,
        pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'branch_id', b.branch_id,
            'branch_code', b.branch_code,
            'display_name', b.display_name
          )
          order by pg_catalog.lower(b.display_name) asc, b.branch_code asc
        ) as branches
      from public.crm_branch_leader_scopes s
      join public.attendance_branches b
        on b.branch_id = s.branch_id
       and b.active = true
      join public.direct_entry_app_users u
        on u.app_user_id = s.app_user_id
      left join public.organization_persons op
        on op.person_id = public.crm__internal_resolve_active_person_id(u.app_user_id)
     group by u.app_user_id, op.employee_code, op.person_id
    ) r;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'app_user_id', r.app_user_id,
        'employee_code', r.employee_code,
        'display_name', r.display_name,
        'department_name', r.department_name,
        'is_telesale', r.is_telesale
      )
      order by r.display_name asc, r.app_user_id asc
    ),
    '[]'::jsonb
  )
    into v_eligible_staff
    from (
      select
        u.app_user_id,
        op.employee_code,
        public.crm__internal_resolve_user_display_name(u.app_user_id) as display_name,
        (
          select d.name
            from public.organization_person_department_memberships opdm
            join public.organization_departments d
              on d.department_id = opdm.department_id
             and d.is_active = true
           where opdm.person_id = op.person_id
             and opdm.ended_at is null
             and opdm.started_at <= v_now
           order by opdm.started_at desc, opdm.membership_id desc
           limit 1
        ) as department_name,
        coalesce(w.is_telesale, false) as is_telesale
      from public.direct_entry_app_users u
      left join public.crm_agent_dispatch_weights w
        on w.app_user_id = u.app_user_id
      left join public.organization_persons op
        on op.person_id = public.crm__internal_resolve_active_person_id(u.app_user_id)
     where u.enabled = true
       and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
       and not public.crm__internal_is_full_admin(u.app_user_id)
       and not exists (
         select 1
           from public.authz_user_group_members m
           join public.authz_user_groups g
             on g.group_id = m.group_id
            and g.active = true
            and g.team_id is null
            and g.is_system_admin = false
           join public.organization_departments d
             on d.department_id = g.department_id
            and d.is_active = true
           join public.authz_user_group_module_roles mr
             on mr.group_id = g.group_id
            and mr.module_code = 'crm'
            and mr.role_code = 'CRM_ADMIN'
            and mr.ended_at is null
            and mr.started_at <= v_now
          where m.app_user_id = u.app_user_id
            and m.ended_at is null
            and m.started_at <= v_now
       )
    ) r;

  return pg_catalog.jsonb_build_object(
    'branches', v_branches,
    'leaders', v_leaders,
    'eligible_staff', v_eligible_staff
  );
end;
$function$;

revoke all on function public.crm_list_branch_leader_scopes_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_branch_leader_scopes_v1(uuid, uuid)
  to service_role;

create or replace function public.crm_set_branch_leader_scopes_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_target_app_user_id uuid,
  p_branch_ids uuid[],
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'SET_BRANCH_LEADER_SCOPES';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_branch_ids uuid[] := coalesce(
    array(
      select distinct x
        from unnest(coalesce(p_branch_ids, array[]::uuid[])) as x
       where x is not null
       order by 1 asc
    ),
    array[]::uuid[]
  );
  v_branch_count integer := coalesce(pg_catalog.array_length(v_branch_ids, 1), 0);
  v_valid_branch_count integer := 0;
  v_hash text;
  v_replayed jsonb;
  v_branches_json jsonb := '[]'::jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ADMIN');

  if p_target_app_user_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if not exists (
    select 1
      from public.direct_entry_app_users u
     where u.app_user_id = p_target_app_user_id
       and u.enabled = true
  ) or public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
    raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
  end if;

  -- Global admins cannot be downgraded into branch-scoped leaders
  if public.crm__internal_is_full_admin(p_target_app_user_id)
     or exists (
       select 1
         from public.authz_user_group_members m
         join public.authz_user_groups g
           on g.group_id = m.group_id
          and g.active = true
          and g.team_id is null
          and g.is_system_admin = false
         join public.organization_departments d
           on d.department_id = g.department_id
          and d.is_active = true
         join public.authz_user_group_module_roles mr
           on mr.group_id = g.group_id
          and mr.module_code = 'crm'
          and mr.role_code = 'CRM_ADMIN'
          and mr.ended_at is null
          and mr.started_at <= v_now
        where m.app_user_id = p_target_app_user_id
          and m.ended_at is null
          and m.started_at <= v_now
     ) then
    raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
  end if;

  if v_branch_count > 0 then
    select pg_catalog.count(*)::integer
      into v_valid_branch_count
      from public.attendance_branches b
     where b.branch_id = any(v_branch_ids)
       and b.active = true;

    if v_valid_branch_count <> v_branch_count then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'target_app_user_id', p_target_app_user_id,
      'branch_ids', pg_catalog.to_jsonb(v_branch_ids)
    )
  );

  if p_idempotency_key is not null then
    v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
    if v_replayed is not null then
      return v_replayed;
    end if;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('branch_leader_scopes:' || p_target_app_user_id::text)
  );

  delete from public.crm_branch_leader_scopes s
   where s.app_user_id = p_target_app_user_id;

  if v_branch_count > 0 then
    insert into public.crm_branch_leader_scopes (
      app_user_id, branch_id, created_by_app_user_id, created_at
    )
    select p_target_app_user_id, b_id, p_app_user_id, v_now
      from unnest(v_branch_ids) as b_id;
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'branch_id', b.branch_id,
        'branch_code', b.branch_code,
        'display_name', b.display_name
      )
      order by pg_catalog.lower(b.display_name) asc, b.branch_code asc
    ),
    '[]'::jsonb
  )
    into v_branches_json
    from public.attendance_branches b
   where b.branch_id = any(v_branch_ids);

  if p_idempotency_key is not null then
    return public.crm__internal_idem_save(
      v_scope, v_op, p_idempotency_key, v_hash,
      pg_catalog.jsonb_build_object(
        'app_user_id', p_target_app_user_id,
        'display_name', public.crm__internal_resolve_user_display_name(p_target_app_user_id),
        'branch_ids', pg_catalog.to_jsonb(v_branch_ids),
        'branches', v_branches_json
      )
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'app_user_id', p_target_app_user_id,
    'display_name', public.crm__internal_resolve_user_display_name(p_target_app_user_id),
    'branch_ids', pg_catalog.to_jsonb(v_branch_ids),
    'branches', v_branches_json
  );
end;
$function$;

revoke all on function public.crm_set_branch_leader_scopes_v1(uuid, uuid, uuid, uuid[], text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_set_branch_leader_scopes_v1(uuid, uuid, uuid, uuid[], text)
  to service_role;


-- SECTION 3: crm_resolve_actor_access
create or replace function public.crm_resolve_actor_access(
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
  v_user public.direct_entry_app_users%rowtype;
  v_is_full_admin boolean := false;
  v_roles text[] := array[]::text[];
  v_actor_person_id uuid := null;
  v_has_admin boolean := false;
  v_has_manager boolean := false;
  v_has_agent boolean := false;
  v_has_bod boolean := false;
  v_has_dispute_resolver boolean := false;
  v_is_telesale boolean := false;
  v_can_manage boolean := false;
  v_can_resolve_disputes boolean := false;
  v_can_access boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_is_branch_scoped_manager boolean := false;
  v_managed_branches jsonb := '[]'::jsonb;
begin
  if p_auth_subject is null or p_app_user_id is null then
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  end if;

  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
     and u.auth_subject = p_auth_subject;

  if not found then
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  end if;

  if not v_user.enabled or public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    return pg_catalog.jsonb_build_object(
      'can_access', false,
      'is_full_admin', false,
      'roles', '[]'::jsonb,
      'can_operate_leads', false,
      'can_self_claim_queue', false,
      'can_manage_crm', false,
      'can_resolve_disputes', false,
      'can_admin_crm', false,
      'can_view_bod_analytics', false,
      'is_telesale', false,
      'is_branch_scoped_manager', false,
      'managed_branch_ids', '[]'::jsonb,
      'managed_branches', '[]'::jsonb,
      'actor_person_id', null
    );
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  v_is_full_admin := public.crm__internal_is_full_admin(p_app_user_id);

  select coalesce(
    array(
      select distinct mr.role_code
        from public.authz_user_group_members m
        join public.authz_user_groups g
          on g.group_id = m.group_id
         and g.active = true
         and g.team_id is null
         and g.is_system_admin = false
        join public.organization_departments d
          on d.department_id = g.department_id
         and d.is_active = true
        join public.authz_user_group_module_roles mr
          on mr.group_id = g.group_id
         and mr.module_code = 'crm'
         and mr.ended_at is null
         and mr.started_at <= pg_catalog.clock_timestamp()
       where m.app_user_id = p_app_user_id
         and m.ended_at is null
         and m.started_at <= pg_catalog.clock_timestamp()
       order by mr.role_code asc
    ),
    array[]::text[]
  ) into v_roles;

  select exists (
    select 1
      from public.crm_agent_dispatch_weights w
     where w.app_user_id = p_app_user_id
       and w.is_telesale = true
  ) into v_is_telesale;

  v_actor_person_id := public.crm__internal_resolve_active_person_id(p_app_user_id);

  v_has_admin := v_is_full_admin or ('CRM_ADMIN' = any(v_roles));
  v_has_manager := ('CRM_MANAGER' = any(v_roles));
  v_has_agent := ('CRM_AGENT' = any(v_roles));
  v_has_bod := ('CRM_BOD_VIEWER' = any(v_roles));
  v_has_dispute_resolver := ('CRM_DISPUTE_RESOLVER' = any(v_roles));
  if not v_has_admin then
    v_managed_branch_ids := public.crm__internal_actor_managed_branch_ids(p_app_user_id);
    v_is_branch_scoped_manager := coalesce(pg_catalog.array_length(v_managed_branch_ids, 1), 0) > 0;
  end if;

  if v_is_branch_scoped_manager then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'branch_id', b.branch_id,
          'branch_code', b.branch_code,
          'display_name', b.display_name
        )
        order by pg_catalog.lower(b.display_name) asc, b.branch_code asc
      ),
      '[]'::jsonb
    )
      into v_managed_branches
      from public.attendance_branches b
     where b.branch_id = any(v_managed_branch_ids);
  end if;

  v_can_manage := v_has_admin or v_has_manager or v_is_branch_scoped_manager;
  v_can_resolve_disputes := v_can_manage or v_has_dispute_resolver;
  v_can_access := v_can_manage or v_has_agent or v_is_telesale or v_has_bod or v_has_dispute_resolver;

  return pg_catalog.jsonb_build_object(
    'can_access', v_can_access,
    'is_full_admin', v_is_full_admin,
    'roles', coalesce(pg_catalog.to_jsonb(v_roles), '[]'::jsonb),
    'can_operate_leads', (v_can_manage or v_has_agent or v_is_telesale),
    'can_self_claim_queue', v_can_manage,
    'can_manage_crm', v_can_manage,
    'can_resolve_disputes', v_can_resolve_disputes,
    'can_admin_crm', v_has_admin,
    'can_view_bod_analytics', (v_can_manage or v_has_bod),
    'is_telesale', v_is_telesale,
    'is_branch_scoped_manager', v_is_branch_scoped_manager,
    'managed_branch_ids', coalesce(pg_catalog.to_jsonb(v_managed_branch_ids), '[]'::jsonb),
    'managed_branches', coalesce(v_managed_branches, '[]'::jsonb),
    'actor_person_id', v_actor_person_id
  );
end;
$function$;

revoke all on function public.crm_resolve_actor_access(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_resolve_actor_access(uuid, uuid)
  to service_role;


-- SECTION 4: crm_get_reference_catalogs_v1
create or replace function public.crm_get_reference_catalogs_v1(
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
  v_access jsonb;
  v_can_manage boolean;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_projects jsonb := '[]'::jsonb;
  v_parks jsonb := '[]'::jsonb;
  v_provinces jsonb := '[]'::jsonb;
  v_campaigns jsonb := '[]'::jsonb;
  v_tags jsonb := '[]'::jsonb;
  v_assignees jsonb := '[]'::jsonb;
  v_branches jsonb := '[]'::jsonb;
  v_channels jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ACCESS');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'project_id', p.project_id,
        'display_name', p.display_name,
        'branch_id', p.branch_id
      )
      order by p.display_name asc, p.project_id asc
    ),
    '[]'::jsonb
  )
    into v_projects
    from public.direct_entry_projects p
   where p.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'province_id', pr.province_id,
        'province_code', pr.province_code,
        'display_name', pr.display_name
      )
      order by pr.display_name asc, pr.province_code asc
    ),
    '[]'::jsonb
  )
    into v_provinces
    from public.administrative_provinces pr
   where pr.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'industrial_park_id', ip.industrial_park_id,
        'industrial_park_code', ip.industrial_park_code,
        'province_id', ip.province_id,
        'province_name', pr.display_name,
        'display_name', ip.display_name
      )
      order by ip.display_name asc, ip.industrial_park_code asc
    ),
    '[]'::jsonb
  )
    into v_parks
    from public.industrial_parks ip
    join public.administrative_provinces pr on pr.province_id = ip.province_id
   where ip.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'campaign_id', cm.campaign_id,
        'code', cm.code,
        'name', cm.name,
        'channel_hint', cm.channel_hint,
        'target_project_id', cm.target_project_id,
        'target_industrial_park_id', cm.target_industrial_park_id
      )
      order by pg_catalog.lower(cm.name) asc, cm.campaign_id asc
    ),
    '[]'::jsonb
  )
    into v_campaigns
    from public.crm_campaigns cm
   where cm.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'tag_id', t.tag_id,
        'code', t.code,
        'label', t.label,
        'color_key', t.color_key,
        'stage_hint', t.stage_hint,
        'sort_order', t.sort_order,
        'is_system_seed', t.is_system_seed,
        'active', t.active
      )
      order by t.sort_order asc, t.label asc, t.tag_id asc
    ),
    '[]'::jsonb
  )
    into v_tags
    from public.crm_tags t
   where t.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'branch_id', b.branch_id,
        'branch_code', b.branch_code,
        'display_name', b.display_name,
        'branch_kind', b.branch_kind
      )
      order by (b.branch_kind = 'HO') desc, pg_catalog.lower(b.display_name) asc, b.branch_code asc
    ),
    '[]'::jsonb
  )
    into v_branches
    from public.attendance_branches b
   where b.active = true
     and (not v_is_branch_scoped or b.branch_id = any(v_managed_branch_ids));

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'channel_account_id', ca.channel_account_id,
        'channel_kind', ca.channel_kind,
        'external_account_id', ca.external_account_id,
        'display_name', ca.display_name,
        'branch_id', ca.branch_id,
        'branch_code', b.branch_code,
        'branch_name', b.display_name,
        'routing_mode', ca.routing_mode,
        'active', ca.active
      )
      order by ca.active desc, ca.channel_kind asc, pg_catalog.lower(ca.display_name) asc, ca.channel_account_id asc
    ),
    '[]'::jsonb
  )
    into v_channels
    from public.crm_channel_accounts ca
    left join public.attendance_branches b
      on b.branch_id = ca.branch_id
   where (not v_is_branch_scoped or ca.branch_id = any(v_managed_branch_ids));

  if v_can_manage then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'app_user_id', r.app_user_id,
          'display_name', r.display_name,
          'roles', pg_catalog.to_jsonb(r.roles),
          'is_telesale', r.is_telesale
        )
        order by r.display_name asc, r.app_user_id asc
      ),
      '[]'::jsonb
    )
      into v_assignees
      from (
        select
          u.app_user_id,
          public.crm__internal_resolve_user_display_name(u.app_user_id) as display_name,
          coalesce(
            array(
              select distinct mr.role_code
                from public.authz_user_group_members m
                join public.authz_user_groups g
                  on g.group_id = m.group_id
                 and g.active = true
                 and g.team_id is null
                 and g.is_system_admin = false
                join public.organization_departments d
                  on d.department_id = g.department_id
                 and d.is_active = true
                join public.authz_user_group_module_roles mr
                  on mr.group_id = g.group_id
                 and mr.module_code = 'crm'
                 and mr.role_code in ('CRM_AGENT', 'CRM_MANAGER', 'CRM_ADMIN')
                 and mr.ended_at is null
                 and mr.started_at <= v_now
               where m.app_user_id = u.app_user_id
                 and m.ended_at is null
                 and m.started_at <= v_now
               order by mr.role_code asc
            ),
            array[]::text[]
          ) as roles,
          coalesce(w.is_telesale, false) as is_telesale
        from public.direct_entry_app_users u
        left join public.crm_agent_dispatch_weights w
          on w.app_user_id = u.app_user_id
       where u.enabled = true
         and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
         and (not v_is_branch_scoped or public.crm__internal_user_in_branches(u.app_user_id, v_managed_branch_ids))
         and (
           coalesce(w.is_telesale, false) = true
           or exists (
             select 1
               from public.authz_user_group_members m
               join public.authz_user_groups g
                 on g.group_id = m.group_id
                and g.active = true
                and g.team_id is null
                and g.is_system_admin = false
               join public.organization_departments d
                 on d.department_id = g.department_id
                and d.is_active = true
               join public.authz_user_group_module_roles mr
                 on mr.group_id = g.group_id
                and mr.module_code = 'crm'
                and mr.role_code in ('CRM_AGENT', 'CRM_MANAGER', 'CRM_ADMIN')
                and mr.ended_at is null
                and mr.started_at <= v_now
              where m.app_user_id = u.app_user_id
                and m.ended_at is null
                and m.started_at <= v_now
           )
         )
      ) r;
  end if;

  return pg_catalog.jsonb_build_object(
    'projects', v_projects,
    'industrial_parks', v_parks,
    'provinces', v_provinces,
    'active_campaigns', v_campaigns,
    'tags', v_tags,
    'crm_assignees', v_assignees,
    'branches', v_branches,
    'channels', v_channels
  );
end;
$function$;

revoke all on function public.crm_get_reference_catalogs_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_reference_catalogs_v1(uuid, uuid)
  to service_role;


-- SECTION 5: crm_list_care_cycles_v5
create or replace function public.crm_list_care_cycles_v5(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_queue_state text default null,
  p_stage text default null,
  p_source_channel text default null,
  p_assigned_app_user_id uuid default null,
  p_target_project_id text default null,
  p_target_industrial_park_id uuid default null,
  p_campaign_id uuid default null,
  p_search text default null,
  p_only_overdue boolean default false,
  p_only_new_inbound boolean default false,
  p_only_reapplied_dnc boolean default false,
  p_page integer default 1,
  p_page_size integer default 20,
  p_tag_ids uuid[] default null,
  p_schedule_filter text default null,
  p_pool_bucket text default 'ALL',
  p_pool_view text default null,
  p_offboarding_origin_kind text default null,
  p_min_off_days integer default null,
  p_only_with_phone boolean default null,
  p_only_stop_care_proposed boolean default false,
  p_stop_care_reason_code text default null,
  p_source_branch_id uuid default null,
  p_source_channel_account_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_manage boolean;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_auth_date date := public.direct_entry_authorization_date();
  v_queue_state text := nullif(pg_catalog.upper(pg_catalog.btrim(p_queue_state)), '');
  v_stage text := nullif(pg_catalog.upper(pg_catalog.btrim(p_stage)), '');
  v_source_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_source_channel)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_schedule_filter text := nullif(pg_catalog.upper(pg_catalog.btrim(p_schedule_filter)), '');
  v_pool_bucket text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_pool_bucket, 'ALL')));
  v_pool_view text := nullif(pg_catalog.upper(pg_catalog.btrim(p_pool_view)), '');
  v_offboarding_origin_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(p_offboarding_origin_kind)), '');
  v_stop_care_reason_code text := nullif(pg_catalog.upper(pg_catalog.btrim(p_stop_care_reason_code)), '');
  v_only_with_phone boolean := coalesce(p_only_with_phone, false);
  v_only_stop_care_proposed boolean := coalesce(p_only_stop_care_proposed, false);
  v_tag_ids uuid[] := coalesce(
    array(select distinct x from unnest(coalesce(p_tag_ids, array[]::uuid[])) as x where x is not null),
    array[]::uuid[]
  );
  v_has_tag_filter boolean := coalesce(pg_catalog.array_length(v_tag_ids, 1), 0) > 0;
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_search_digits text := nullif(pg_catalog.regexp_replace(coalesce(p_search, ''), '[^0-9]+', '', 'g'), '');
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset bigint;
  v_total_count integer := 0;
  v_total_pages integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_pool_counts jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );

  if v_queue_state is not null and v_queue_state not in ('QUEUED', 'ASSIGNED', 'CLOSED', 'OPEN') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_stage is not null and v_stage not in ('NEW', 'CONTACTING', 'INTERVIEW_SCHEDULED', 'PENDING_INTAKE', 'CONVERTED', 'CLOSED_NO_CONVERT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_source_channel is not null and v_source_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_schedule_filter is not null and v_schedule_filter not in ('OVERDUE', 'TODAY', 'TOMORROW', 'NEXT_7_DAYS', 'SCHEDULED', 'UNSCHEDULED', 'UNWORKED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_pool_bucket not in ('GENERAL', 'VENDOR_OFFBOARDING', 'ALL') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_pool_view is not null and v_pool_view not in ('COMMON_POOL', 'ASSIGNED', 'STOP_CARE', 'MINE') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_offboarding_origin_kind is not null and v_offboarding_origin_kind not in ('HRP_DIRECT', 'HRP_CTV', 'VENDOR') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_min_off_days is not null and p_min_off_days not between 0 and 3650 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_stop_care_reason_code is not null and v_stop_care_reason_code not in (
    'UNREACHABLE_OR_WRONG_NUMBER',
    'NO_LONGER_INTERESTED',
    'HAS_STABLE_JOB',
    'DISCIPLINARY_OR_INELIGIBLE',
    'OTHER'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_is_branch_scoped then
    if p_source_branch_id is not null and not (p_source_branch_id = any(v_managed_branch_ids)) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if p_assigned_app_user_id is not null
       and p_assigned_app_user_id is distinct from p_app_user_id
       and not public.crm__internal_user_in_branches(p_assigned_app_user_id, v_managed_branch_ids) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  if not v_can_manage then
    if v_pool_bucket = 'VENDOR_OFFBOARDING'
       or v_pool_view in ('COMMON_POOL', 'STOP_CARE')
       or v_offboarding_origin_kind = 'VENDOR'
       or (p_assigned_app_user_id is not null and p_assigned_app_user_id is distinct from p_app_user_id) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  if v_can_manage then
    select pg_catalog.jsonb_build_object(
      'common_pool_queued', pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care)::integer,
      'general_queued', pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care and c.offboarding_origin_kind is distinct from 'VENDOR')::integer,
      'vendor_offboarding_queued', pg_catalog.count(*) filter (where c.queue_state = 'QUEUED' and not c.archived_to_stop_care and c.offboarding_origin_kind = 'VENDOR')::integer,
      'assigned_active', pg_catalog.count(*) filter (where c.queue_state = 'ASSIGNED' and not c.archived_to_stop_care)::integer,
      'stop_care_proposed_count', pg_catalog.count(*) filter (where c.queue_state = 'ASSIGNED' and not c.archived_to_stop_care and c.stop_care_proposed_at is not null)::integer,
      'stop_care_archived', pg_catalog.count(*) filter (where c.archived_to_stop_care = true)::integer
    )
      into v_pool_counts
      from public.crm_care_cycles c
     where (not v_is_branch_scoped or c.source_branch_id = any(v_managed_branch_ids));
  else
    v_pool_counts := pg_catalog.jsonb_build_object(
      'common_pool_queued', 0,
      'general_queued', 0,
      'vendor_offboarding_queued', 0,
      'assigned_active', 0,
      'stop_care_proposed_count', 0,
      'stop_care_archived', 0
    );
  end if;

  with filtered as (
    select
      c.care_cycle_id,
      c.contact_id,
      c.queue_state,
      c.stage,
      c.assigned_app_user_id,
      c.assigned_person_id,
      c.assigned_at,
      c.assignment_origin,
      c.priority_reclaim_due_at,
      c.previous_assigned_app_user_id,
      c.last_reclaim_reason,
      c.reclaimed_to_pool_count,
      c.offboarding_origin_kind,
      c.offboarding_partner_name,
      c.offboarding_last_project_id,
      c.offboarding_last_off_date,
      c.offboarding_leave_reason,
      c.stop_care_proposed_at,
      c.stop_care_proposed_by_app_user_id,
      c.stop_care_proposed_reason_code,
      c.stop_care_proposed_note,
      c.archived_to_stop_care,
      c.stop_care_at,
      c.stop_care_by_app_user_id,
      c.stop_care_reason_code,
      c.stop_care_note,
      c.first_attempt_at,
      c.last_attempt_at,
      c.last_meaningful_touch_at,
      c.last_outcome_code,
      c.next_action_due_at,
      c.latest_source_channel,
      c.latest_source_at,
      c.source_channel_account_id,
      c.source_branch_id,
      c.source_external_account_id,
      c.source_external_account_name,
      c.latest_entry_type,
      c.latest_ad_id,
      c.latest_ad_name,
      c.latest_fb_campaign_name,
      c.target_project_id,
      c.target_industrial_park_id,
      c.target_brief_id,
      c.has_new_inbound_touch,
      c.reapplied_after_dnc,
      c.close_reason_code,
      c.closed_at,
      c.version,
      c.created_at,
      ct.full_name,
      ct.do_not_contact,
      ct.worker_id,
      wp.worker_code,
      sca.display_name as channel_account_name,
      sbr.branch_code as source_branch_code,
      sbr.display_name as source_branch_name
    from public.crm_care_cycles c
    join public.crm_contacts ct
      on ct.contact_id = c.contact_id
    left join public.worker_profiles wp
      on wp.worker_id = ct.worker_id
    left join public.crm_channel_accounts sca
      on sca.channel_account_id = c.source_channel_account_id
    left join public.attendance_branches sbr
      on sbr.branch_id = c.source_branch_id
    where (
            (v_can_manage and (
              not v_is_branch_scoped
              or c.source_branch_id = any(v_managed_branch_ids)
              or (v_pool_view = 'MINE' and c.assigned_app_user_id = p_app_user_id and not c.archived_to_stop_care)
            ))
            or (not v_can_manage and c.assigned_app_user_id = p_app_user_id and not c.archived_to_stop_care)
          )
      and (
        (v_pool_view = 'COMMON_POOL' and c.queue_state = 'QUEUED' and not c.archived_to_stop_care)
        or (v_pool_view = 'ASSIGNED' and c.queue_state = 'ASSIGNED' and not c.archived_to_stop_care)
        or (v_pool_view = 'STOP_CARE' and c.archived_to_stop_care = true)
        or (v_pool_view = 'MINE' and c.assigned_app_user_id = p_app_user_id and not c.archived_to_stop_care)
        or (v_pool_view is null and not c.archived_to_stop_care)
      )
      and (
        v_pool_bucket = 'ALL'
        or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
        or (v_pool_bucket = 'GENERAL' and (c.queue_state <> 'QUEUED' or c.offboarding_origin_kind is distinct from 'VENDOR'))
      )
      and (
        v_queue_state is null
        or (v_queue_state = 'OPEN' and c.queue_state in ('QUEUED', 'ASSIGNED'))
        or (v_queue_state <> 'OPEN' and c.queue_state = v_queue_state)
      )
      and (v_stage is null or c.stage = v_stage)
      and (v_source_channel is null or c.latest_source_channel = v_source_channel)
      and (p_source_branch_id is null or c.source_branch_id = p_source_branch_id)
      and (p_source_channel_account_id is null or c.source_channel_account_id = p_source_channel_account_id)
      and (v_offboarding_origin_kind is null or c.offboarding_origin_kind = v_offboarding_origin_kind)
      and (p_assigned_app_user_id is null or c.assigned_app_user_id = p_assigned_app_user_id)
      and (
        v_project_id is null
        or c.target_project_id = v_project_id
        or c.offboarding_last_project_id = v_project_id
      )
      and (
        p_target_industrial_park_id is null
        or c.target_industrial_park_id = p_target_industrial_park_id
        or ct.desired_industrial_park_id = p_target_industrial_park_id
        or (
          c.target_project_id is not null
          and exists (
            select 1
              from public.recruitment_project_briefs b
             where b.project_id = c.target_project_id
               and b.industrial_park_id = p_target_industrial_park_id
          )
        )
        or (
          c.offboarding_last_project_id is not null
          and exists (
            select 1
              from public.recruitment_project_briefs b
             where b.project_id = c.offboarding_last_project_id
               and b.industrial_park_id = p_target_industrial_park_id
          )
        )
      )
      and (
        p_min_off_days is null
        or (
          c.offboarding_last_off_date is not null
          and c.offboarding_last_off_date <= v_auth_date - p_min_off_days
        )
      )
      and (
        not v_only_with_phone
        or exists (
          select 1
            from public.crm_contact_phones cp
           where cp.contact_id = c.contact_id
             and cp.active = true
        )
      )
      and (not v_only_stop_care_proposed or c.stop_care_proposed_at is not null)
      and (
        v_stop_care_reason_code is null
        or c.stop_care_reason_code = v_stop_care_reason_code
        or c.stop_care_proposed_reason_code = v_stop_care_reason_code
      )
      and (
        p_campaign_id is null
        or exists (
          select 1 from public.crm_lead_sources ls
           where ls.care_cycle_id = c.care_cycle_id
             and ls.campaign_id = p_campaign_id
        )
      )
      and (
        not coalesce(p_only_overdue, false)
        or (
          c.queue_state = 'ASSIGNED'
          and c.stage <> 'PENDING_INTAKE'
          and c.next_action_due_at is not null
          and c.next_action_due_at < v_now
        )
      )
      and (not coalesce(p_only_new_inbound, false) or c.has_new_inbound_touch = true)
      and (not coalesce(p_only_reapplied_dnc, false) or c.reapplied_after_dnc = true)
      and (
        not v_has_tag_filter
        or exists (
          select 1
            from public.crm_care_cycle_tags cct
           where cct.care_cycle_id = c.care_cycle_id
             and cct.tag_id = any(v_tag_ids)
        )
      )
      and (
        v_schedule_filter is null
        or (
          v_schedule_filter = 'OVERDUE'
          and c.queue_state = 'ASSIGNED'
          and c.stage <> 'PENDING_INTAKE'
          and c.next_action_due_at is not null
          and c.next_action_due_at < v_now
        )
        or (
          v_schedule_filter = 'TODAY'
          and c.queue_state <> 'CLOSED'
          and (
            (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date = v_today_vn
            or exists (
              select 1 from public.crm_appointments a
               where a.care_cycle_id = c.care_cycle_id
                 and a.status = 'SCHEDULED'
                 and a.scheduled_date_vn = v_today_vn
            )
          )
        )
        or (
          v_schedule_filter = 'TOMORROW'
          and c.queue_state <> 'CLOSED'
          and (
            (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date = v_today_vn + 1
            or exists (
              select 1 from public.crm_appointments a
               where a.care_cycle_id = c.care_cycle_id
                 and a.status = 'SCHEDULED'
                 and a.scheduled_date_vn = v_today_vn + 1
            )
          )
        )
        or (
          v_schedule_filter = 'NEXT_7_DAYS'
          and c.queue_state <> 'CLOSED'
          and (
            (c.next_action_due_at at time zone 'Asia/Ho_Chi_Minh')::date between v_today_vn and v_today_vn + 7
            or exists (
              select 1 from public.crm_appointments a
               where a.care_cycle_id = c.care_cycle_id
                 and a.status = 'SCHEDULED'
                 and a.scheduled_date_vn between v_today_vn and v_today_vn + 7
            )
          )
        )
        or (
          v_schedule_filter = 'SCHEDULED'
          and c.queue_state <> 'CLOSED'
          and (
            c.next_action_due_at is not null
            or exists (
              select 1 from public.crm_appointments a
               where a.care_cycle_id = c.care_cycle_id
                 and a.status = 'SCHEDULED'
            )
          )
        )
        or (
          v_schedule_filter = 'UNSCHEDULED'
          and c.queue_state <> 'CLOSED'
          and c.next_action_due_at is null
          and not exists (
            select 1 from public.crm_appointments a
             where a.care_cycle_id = c.care_cycle_id
               and a.status = 'SCHEDULED'
          )
        )
        or (
          v_schedule_filter = 'UNWORKED'
          and c.queue_state <> 'CLOSED'
          and c.first_attempt_at is null
        )
      )
      and (
        v_search_folded is null
        or ct.full_name_folded like '%' || v_search_folded || '%'
        or (
          wp.worker_code is not null
          and pg_catalog.lower(wp.worker_code) like '%' || v_search_folded || '%'
        )
        or (
          c.offboarding_leave_reason is not null
          and public.crm__internal_fold_vietnamese(c.offboarding_leave_reason) like '%' || v_search_folded || '%'
        )
        or (
          coalesce(sca.display_name, c.source_external_account_name) is not null
          and public.crm__internal_fold_vietnamese(coalesce(sca.display_name, c.source_external_account_name)) like '%' || v_search_folded || '%'
        )
        or (
          sbr.display_name is not null
          and public.crm__internal_fold_vietnamese(sbr.display_name) like '%' || v_search_folded || '%'
        )
        or (
          c.latest_ad_name is not null
          and public.crm__internal_fold_vietnamese(c.latest_ad_name) like '%' || v_search_folded || '%'
        )
        or (
          v_can_manage
          and (
            (
              c.offboarding_partner_name is not null
              and public.crm__internal_fold_vietnamese(c.offboarding_partner_name) like '%' || v_search_folded || '%'
            )
            or exists (
              select 1
                from public.crm_lead_sources ls
               where ls.care_cycle_id = c.care_cycle_id
                 and ls.source_channel = 'OFFBOARDING'
                 and public.crm__internal_fold_vietnamese(
                   coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name', '')
                 ) like '%' || v_search_folded || '%'
            )
          )
        )
        or (
          v_search_digits is not null
          and exists (
            select 1
              from public.crm_contact_phones cp
             where cp.contact_id = ct.contact_id
               and cp.active = true
               and (
                 case
                   when c.queue_state = 'QUEUED' and not v_can_manage then
                     pg_catalog.char_length(v_search_digits) = 4
                     and pg_catalog.right(cp.phone_normalized, 4) = v_search_digits
                   else
                     pg_catalog.char_length(v_search_digits) >= 3
                     and cp.phone_normalized like '%' || v_search_digits || '%'
                 end
               )
          )
        )
      )
  )
  select
    (select pg_catalog.count(*)::integer from filtered),
    coalesce((
      select pg_catalog.jsonb_agg(sub.item order by sub.ord)
        from (
          select
            row_number() over (
              order by
                case when v_pool_view = 'STOP_CARE' then f.stop_care_at else null end desc nulls last,
                case when v_only_stop_care_proposed then f.stop_care_proposed_at else null end desc nulls last,
                f.has_new_inbound_touch desc,
                f.reapplied_after_dnc desc,
                f.next_action_due_at asc nulls last,
                f.latest_source_at desc nulls last,
                f.created_at desc,
                f.care_cycle_id desc
            ) as ord,
            pg_catalog.jsonb_build_object(
              'care_cycle_id', f.care_cycle_id,
              'contact_id', f.contact_id,
              'full_name', f.full_name,
              'primary_phone', (
                select case
                  when not v_can_manage and f.queue_state = 'QUEUED'
                    then public.crm__internal_mask_phone(cp.phone_normalized)
                  else cp.phone_normalized
                end
                  from public.crm_contact_phones cp
                 where cp.contact_id = f.contact_id and cp.active = true
                 order by cp.is_primary desc, cp.created_at asc
                 limit 1
              ),
              'phone_masked', (not v_can_manage and f.queue_state = 'QUEUED'),
              'do_not_contact', f.do_not_contact,
              'worker_id', f.worker_id,
              'worker_code', f.worker_code,
              'queue_state', f.queue_state,
              'stage', f.stage,
              'assigned_app_user_id', f.assigned_app_user_id,
              'assigned_display_name', public.crm__internal_resolve_user_display_name(f.assigned_app_user_id),
              'assigned_person_id', f.assigned_person_id,
              'assigned_at', public.crm__internal_iso_utc(f.assigned_at),
              'assignment_origin', f.assignment_origin,
              'priority_reclaim_due_at', public.crm__internal_iso_utc(f.priority_reclaim_due_at),
              'previous_assigned_app_user_id', f.previous_assigned_app_user_id,
              'last_reclaim_reason', f.last_reclaim_reason,
              'reclaimed_to_pool_count', f.reclaimed_to_pool_count,
              'offboarding_origin_kind', case
                when not v_can_manage and f.offboarding_origin_kind = 'VENDOR' then null
                else f.offboarding_origin_kind
              end,
              'offboarding_partner_name', case
                when not v_can_manage and f.offboarding_origin_kind = 'VENDOR' then null
                else coalesce(
                  f.offboarding_partner_name,
                  (
                    select case
                      when not v_can_manage then ls.raw_context->>'collaborator_name'
                      else coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name')
                    end
                      from public.crm_lead_sources ls
                     where ls.care_cycle_id = f.care_cycle_id
                       and ls.source_channel = 'OFFBOARDING'
                     order by ls.captured_at desc, ls.lead_source_id desc
                     limit 1
                  )
                )
              end,
              'offboarding_last_project_id', f.offboarding_last_project_id,
              'offboarding_last_project_name', off_prj.display_name,
              'offboarding_last_off_date', f.offboarding_last_off_date,
              'days_since_off', case
                when f.offboarding_last_off_date is not null
                  then (v_auth_date - f.offboarding_last_off_date)::integer
                else null
              end,
              'offboarding_leave_reason', f.offboarding_leave_reason,
              'stop_care_proposed_at', public.crm__internal_iso_utc(f.stop_care_proposed_at),
              'stop_care_proposed_by_app_user_id', f.stop_care_proposed_by_app_user_id,
              'stop_care_proposed_by_display_name', public.crm__internal_resolve_user_display_name(f.stop_care_proposed_by_app_user_id),
              'stop_care_proposed_reason_code', f.stop_care_proposed_reason_code,
              'stop_care_proposed_note', f.stop_care_proposed_note,
              'archived_to_stop_care', f.archived_to_stop_care,
              'stop_care_at', public.crm__internal_iso_utc(f.stop_care_at),
              'stop_care_by_app_user_id', f.stop_care_by_app_user_id,
              'stop_care_by_display_name', public.crm__internal_resolve_user_display_name(f.stop_care_by_app_user_id),
              'stop_care_reason_code', f.stop_care_reason_code,
              'stop_care_note', f.stop_care_note
            ) || pg_catalog.jsonb_build_object(
              'previous_assigned_display_name', public.crm__internal_resolve_user_display_name(f.previous_assigned_app_user_id),
              'first_attempt_at', public.crm__internal_iso_utc(f.first_attempt_at),
              'last_attempt_at', public.crm__internal_iso_utc(f.last_attempt_at),
              'last_meaningful_touch_at', public.crm__internal_iso_utc(f.last_meaningful_touch_at),
              'last_outcome_code', f.last_outcome_code,
              'next_action_due_at', public.crm__internal_iso_utc(f.next_action_due_at),
              'latest_appointment_kind', case
                when not v_can_manage and f.queue_state = 'QUEUED' then null
                else la.appointment_kind
              end,
              'latest_appointment_status', case
                when not v_can_manage and f.queue_state = 'QUEUED' then null
                else la.status
              end,
              'latest_appointment_at', case
                when not v_can_manage and f.queue_state = 'QUEUED' then null
                else public.crm__internal_iso_utc(la.scheduled_at)
              end,
              'latest_source_channel', f.latest_source_channel,
              'latest_source_at', public.crm__internal_iso_utc(f.latest_source_at),
              'source_channel_account_id', f.source_channel_account_id,
              'source_channel_name', coalesce(f.channel_account_name, f.source_external_account_name),
              'source_external_account_id', f.source_external_account_id,
              'source_branch_id', f.source_branch_id,
              'source_branch_code', f.source_branch_code,
              'source_branch_name', f.source_branch_name,
              'latest_entry_type', f.latest_entry_type,
              'latest_ad_id', f.latest_ad_id,
              'latest_ad_name', f.latest_ad_name,
              'latest_fb_campaign_name', f.latest_fb_campaign_name,
              'unconfigured_facebook_page', (f.source_channel_account_id is null and f.source_external_account_id is not null),
              'target_project_id', f.target_project_id,
              'target_project_name', prj.display_name,
              'target_industrial_park_id', f.target_industrial_park_id,
              'target_industrial_park_name', ip.display_name,
              'target_brief_id', f.target_brief_id,
              'has_new_inbound_touch', f.has_new_inbound_touch,
              'reapplied_after_dnc', f.reapplied_after_dnc,
              'close_reason_code', f.close_reason_code,
              'closed_at', public.crm__internal_iso_utc(f.closed_at),
              'version', f.version,
              'created_at', public.crm__internal_iso_utc(f.created_at),
              'intake_status', case
                when not v_can_manage and f.queue_state = 'QUEUED' then null
                else public.crm__internal_build_cycle_intake_status(f.care_cycle_id)
              end,
              'tags', coalesce((
                select pg_catalog.jsonb_agg(
                  pg_catalog.jsonb_build_object(
                    'tag_id', t.tag_id,
                    'code', t.code,
                    'label', t.label,
                    'color_key', t.color_key,
                    'stage_hint', t.stage_hint
                  )
                  order by t.sort_order asc, t.label asc, t.tag_id asc
                )
                  from public.crm_care_cycle_tags cct
                  join public.crm_tags t on t.tag_id = cct.tag_id
                 where cct.care_cycle_id = f.care_cycle_id
              ), '[]'::jsonb)
            ) as item
          from filtered f
          left join lateral (
            select
              a.appointment_kind,
              a.status,
              a.scheduled_at
              from public.crm_appointments a
             where a.care_cycle_id = f.care_cycle_id
             order by
               (a.status = 'SCHEDULED') desc,
               a.scheduled_at desc,
               a.updated_at desc,
               a.appointment_id desc
             limit 1
          ) la on true
          left join public.direct_entry_projects prj on prj.project_id = f.target_project_id
          left join public.direct_entry_projects off_prj on off_prj.project_id = f.offboarding_last_project_id
          left join public.industrial_parks ip on ip.industrial_park_id = f.target_industrial_park_id
          order by
            case when v_pool_view = 'STOP_CARE' then f.stop_care_at else null end desc nulls last,
            case when v_only_stop_care_proposed then f.stop_care_proposed_at else null end desc nulls last,
            f.has_new_inbound_touch desc,
            f.reapplied_after_dnc desc,
            f.next_action_due_at asc nulls last,
            f.latest_source_at desc nulls last,
            f.created_at desc,
            f.care_cycle_id desc
          limit v_page_size
          offset v_offset
        ) sub
    ), '[]'::jsonb)
  into v_total_count, v_items;

  v_total_pages := case
    when v_total_count = 0 then 0
    else ((v_total_count + v_page_size - 1) / v_page_size)::integer
  end;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'pool_counts', v_pool_counts,
    'pagination', pg_catalog.jsonb_build_object(
      'page', v_page,
      'page_size', v_page_size,
      'total_count', v_total_count,
      'total_pages', v_total_pages
    )
  );
end;
$function$;

revoke all on function public.crm_list_care_cycles_v5(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text, text, text, integer, boolean, boolean, text, uuid, uuid
) from public, anon, authenticated, service_role;
grant execute on function public.crm_list_care_cycles_v5(
  uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text, text, text, integer, boolean, boolean, text, uuid, uuid
) to service_role;


-- SECTION 6: crm_get_care_cycle_detail_v1
create or replace function public.crm_get_care_cycle_detail_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_care_cycle_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_manage boolean;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_auth_date date := public.direct_entry_authorization_date();
  v_mask_phone boolean;
  v_redact_vendor boolean;
  v_cycle public.crm_care_cycles%rowtype;
  v_contact public.crm_contacts%rowtype;
  v_tags jsonb := '[]'::jsonb;
  v_offboarding_partner_name text;
  v_linked_worker_profile jsonb := null;
  v_intake_status jsonb := null;
  v_root_worker_id uuid := null;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );

  if p_care_cycle_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = p_care_cycle_id;

  if not found then
    raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not v_can_manage
     and (
       v_cycle.assigned_app_user_id is distinct from p_app_user_id
       or coalesce(v_cycle.archived_to_stop_care, false)
     ) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if v_is_branch_scoped
     and (v_cycle.source_branch_id is null or not (v_cycle.source_branch_id = any(v_managed_branch_ids)))
     and not (
       v_cycle.queue_state = 'ASSIGNED'
       and v_cycle.assigned_app_user_id = p_app_user_id
       and not coalesce(v_cycle.archived_to_stop_care, false)
     ) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  v_mask_phone := (not v_can_manage and v_cycle.queue_state = 'QUEUED');
  v_redact_vendor := (not v_can_manage and coalesce(v_cycle.offboarding_origin_kind = 'VENDOR', false));

  select ct.*
    into v_contact
    from public.crm_contacts ct
   where ct.contact_id = v_cycle.contact_id;

  if not v_mask_phone
     and not public.crm__internal_is_bod_viewer_only(p_app_user_id) then
    v_intake_status := public.crm__internal_build_cycle_intake_status(v_cycle.care_cycle_id);
  end if;

  if not v_mask_phone
     and not public.crm__internal_is_bod_viewer_only(p_app_user_id)
     and v_contact.worker_id is not null then
    v_root_worker_id := coalesce(public.crm__internal_resolve_root_worker_id(v_contact.worker_id), v_contact.worker_id);
    select pg_catalog.jsonb_build_object(
      'worker_id', wp.worker_id,
      'worker_code', wp.worker_code,
      'has_cccd_12', coalesce(wp.national_id_kind = 'CCCD_12' and wp.national_id_normalized ~ '^[0-9]{12}$', false),
      'national_id_12', case
        when coalesce(wp.national_id_kind = 'CCCD_12' and wp.national_id_normalized ~ '^[0-9]{12}$', false)
          then wp.national_id_normalized
        else null
      end,
      'display_name', wp.display_name,
      'date_of_birth', wp.date_of_birth,
      'gender', wp.gender,
      'address', wp.address
    )
      into v_linked_worker_profile
      from public.worker_profiles wp
     where wp.worker_id = v_root_worker_id;
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'tag_id', t.tag_id,
        'code', t.code,
        'label', t.label,
        'color_key', t.color_key,
        'stage_hint', t.stage_hint
      )
      order by t.sort_order asc, t.label asc, t.tag_id asc
    ),
    '[]'::jsonb
  )
    into v_tags
    from public.crm_care_cycle_tags cct
    join public.crm_tags t on t.tag_id = cct.tag_id
   where cct.care_cycle_id = v_cycle.care_cycle_id;

  if v_redact_vendor then
    v_offboarding_partner_name := null;
  else
    select coalesce(
      case
        when not v_can_manage and v_cycle.offboarding_origin_kind = 'VENDOR' then null
        else v_cycle.offboarding_partner_name
      end,
      (
        select case
          when not v_can_manage then ls.raw_context->>'collaborator_name'
          else coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name')
        end
          from public.crm_lead_sources ls
         where ls.care_cycle_id = v_cycle.care_cycle_id
           and ls.source_channel = 'OFFBOARDING'
         order by ls.captured_at desc, ls.lead_source_id desc
         limit 1
      )
    ) into v_offboarding_partner_name;
  end if;

  return pg_catalog.jsonb_build_object(
    'cycle', pg_catalog.jsonb_build_object(
      'care_cycle_id', v_cycle.care_cycle_id,
      'contact_id', v_cycle.contact_id,
      'queue_state', v_cycle.queue_state,
      'stage', v_cycle.stage,
      'phone_masked', v_mask_phone,
      'tags', v_tags,
      'assigned_app_user_id', v_cycle.assigned_app_user_id,
      'assigned_display_name', public.crm__internal_resolve_user_display_name(v_cycle.assigned_app_user_id),
      'assigned_person_id', v_cycle.assigned_person_id,
      'assigned_at', public.crm__internal_iso_utc(v_cycle.assigned_at),
      'assignment_origin', v_cycle.assignment_origin,
      'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at),
      'previous_assigned_app_user_id', v_cycle.previous_assigned_app_user_id,
      'last_reclaim_reason', v_cycle.last_reclaim_reason,
      'reclaimed_to_pool_count', v_cycle.reclaimed_to_pool_count,
      'offboarding_origin_kind', case
        when v_redact_vendor then null
        else v_cycle.offboarding_origin_kind
      end,
      'offboarding_partner_name', case
        when v_redact_vendor then null
        else v_offboarding_partner_name
      end,
      'offboarding_last_project_id', v_cycle.offboarding_last_project_id,
      'offboarding_last_project_name', (
        select prj.display_name from public.direct_entry_projects prj where prj.project_id = v_cycle.offboarding_last_project_id
      ),
      'offboarding_last_off_date', v_cycle.offboarding_last_off_date,
      'days_since_off', case
        when v_cycle.offboarding_last_off_date is not null
          then (v_auth_date - v_cycle.offboarding_last_off_date)::integer
        else null
      end,
      'offboarding_leave_reason', v_cycle.offboarding_leave_reason,
      'stop_care_proposed_at', public.crm__internal_iso_utc(v_cycle.stop_care_proposed_at),
      'stop_care_proposed_by_app_user_id', v_cycle.stop_care_proposed_by_app_user_id,
      'stop_care_proposed_by_display_name', public.crm__internal_resolve_user_display_name(v_cycle.stop_care_proposed_by_app_user_id),
      'stop_care_proposed_reason_code', v_cycle.stop_care_proposed_reason_code,
      'stop_care_proposed_note', v_cycle.stop_care_proposed_note,
      'archived_to_stop_care', v_cycle.archived_to_stop_care,
      'stop_care_at', public.crm__internal_iso_utc(v_cycle.stop_care_at),
      'stop_care_by_app_user_id', v_cycle.stop_care_by_app_user_id,
      'stop_care_by_display_name', public.crm__internal_resolve_user_display_name(v_cycle.stop_care_by_app_user_id),
      'stop_care_reason_code', v_cycle.stop_care_reason_code,
      'stop_care_note', v_cycle.stop_care_note
    ) || pg_catalog.jsonb_build_object(
      'previous_assigned_display_name', public.crm__internal_resolve_user_display_name(v_cycle.previous_assigned_app_user_id),
      'first_attempt_at', public.crm__internal_iso_utc(v_cycle.first_attempt_at),
      'last_attempt_at', public.crm__internal_iso_utc(v_cycle.last_attempt_at),
      'last_meaningful_touch_at', public.crm__internal_iso_utc(v_cycle.last_meaningful_touch_at),
      'last_outcome_code', v_cycle.last_outcome_code,
      'next_action_due_at', public.crm__internal_iso_utc(v_cycle.next_action_due_at),
      'latest_source_channel', v_cycle.latest_source_channel,
      'latest_source_at', public.crm__internal_iso_utc(v_cycle.latest_source_at),
      'target_project_id', v_cycle.target_project_id,
      'target_project_name', (
        select prj.display_name from public.direct_entry_projects prj where prj.project_id = v_cycle.target_project_id
      ),
      'target_industrial_park_id', v_cycle.target_industrial_park_id,
      'target_industrial_park_name', (
        select ip.display_name from public.industrial_parks ip where ip.industrial_park_id = v_cycle.target_industrial_park_id
      ),
      'target_brief_id', v_cycle.target_brief_id,
      'has_new_inbound_touch', v_cycle.has_new_inbound_touch,
      'reapplied_after_dnc', v_cycle.reapplied_after_dnc,
      'close_reason_code', v_cycle.close_reason_code,
      'close_note', v_cycle.close_note,
      'closed_at', public.crm__internal_iso_utc(v_cycle.closed_at),
      'version', v_cycle.version,
      'created_at', public.crm__internal_iso_utc(v_cycle.created_at),
      'updated_at', public.crm__internal_iso_utc(v_cycle.updated_at)
    ),
    'protection_expires_at', public.crm__internal_iso_utc(
      public.crm__internal_cycle_protection_expires_at(v_cycle.care_cycle_id)
    ),
    'contact', pg_catalog.jsonb_build_object(
      'contact_id', v_contact.contact_id,
      'full_name', v_contact.full_name,
      'birth_year', v_contact.birth_year,
      'gender', v_contact.gender,
      'desired_province_id', v_contact.desired_province_id,
      'desired_industrial_park_id', v_contact.desired_industrial_park_id,
      'desired_project_id', v_contact.desired_project_id,
      'area_text', v_contact.area_text,
      'demand_note', v_contact.demand_note,
      'do_not_contact', v_contact.do_not_contact,
      'dnc_reason', v_contact.dnc_reason,
      'dnc_marked_at', public.crm__internal_iso_utc(v_contact.dnc_marked_at),
      'worker_id', v_contact.worker_id,
      'worker_code', (select wp.worker_code from public.worker_profiles wp where wp.worker_id = coalesce(v_root_worker_id, v_contact.worker_id)),
      'version', v_contact.version
    ),
    'linked_worker_profile', v_linked_worker_profile,
    'intake_status', v_intake_status,
    'phones', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'contact_phone_id', cp.contact_phone_id,
          'phone_normalized', case
            when v_mask_phone then public.crm__internal_mask_phone(cp.phone_normalized)
            else cp.phone_normalized
          end,
          'is_primary', cp.is_primary,
          'is_shared_phone', cp.is_shared_phone,
          'active', cp.active
        )
        order by cp.is_primary desc, cp.created_at asc
      )
        from public.crm_contact_phones cp
       where cp.contact_id = v_contact.contact_id
         and cp.active = true
    ), '[]'::jsonb),
    'lead_sources', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'lead_source_id', ls.lead_source_id,
          'source_channel', ls.source_channel,
          'campaign_id', ls.campaign_id,
          'campaign_code', cm.code,
          'campaign_name', cm.name,
          'brief_id', ls.brief_id,
          'application_id', ls.application_id,
          'offboarding_entry_id', ls.offboarding_entry_id,
          'external_ref', ls.external_ref,
          'raw_context', case
            when not v_can_manage and (
              v_redact_vendor
              or ls.raw_context->>'offboarding_origin_kind' = 'VENDOR'
              or ls.raw_context->>'provider_type' = 'vendor'
              or ls.raw_context ? 'vendor_id'
              or ls.raw_context ? 'vendor_name'
              or ls.raw_context ? 'vendor_code'
              or ls.raw_context ? 'vendor_display_name'
              or ls.raw_context ? 'offboarding_partner_name'
            ) then
              (
                case
                  when v_mask_phone then public.crm__internal_scrub_phone_context(ls.raw_context)
                  else ls.raw_context
                end
              ) - array[
                'vendor_id',
                'vendor_name',
                'vendor_code',
                'vendor_display_name',
                'provider_type',
                'offboarding_origin_kind',
                'offboarding_partner_name'
              ]
            when v_mask_phone then public.crm__internal_scrub_phone_context(ls.raw_context)
            else ls.raw_context
          end,
          'captured_at', public.crm__internal_iso_utc(ls.captured_at)
        )
        order by ls.captured_at desc, ls.lead_source_id desc
      )
        from public.crm_lead_sources ls
        left join public.crm_campaigns cm on cm.campaign_id = ls.campaign_id
       where ls.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb),
    'attempts', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'attempt_id', atp.attempt_id,
          'actor_app_user_id', atp.actor_app_user_id,
          'actor_display_name', coalesce(public.crm__internal_resolve_user_display_name(atp.actor_app_user_id), atp.actor_display_name),
          'channel', atp.channel,
          'direction', atp.direction,
          'outcome_code', atp.outcome_code,
          'is_meaningful_two_way', atp.is_meaningful_two_way,
          'summary_note', atp.summary_note,
          'next_action_due_at', public.crm__internal_iso_utc(atp.next_action_due_at),
          'created_at', public.crm__internal_iso_utc(atp.created_at)
        )
        order by atp.created_at desc, atp.attempt_id desc
      )
        from public.crm_contact_attempts atp
       where atp.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb),
    'appointments', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'appointment_id', a.appointment_id,
          'appointment_kind', a.appointment_kind,
          'status', a.status,
          'scheduled_at', public.crm__internal_iso_utc(a.scheduled_at),
          'scheduled_date_vn', a.scheduled_date_vn,
          'target_project_id', a.target_project_id,
          'target_industrial_park_id', a.target_industrial_park_id,
          'handoff_phone_normalized', case
            when v_mask_phone then public.crm__internal_mask_phone(a.handoff_phone_normalized)
            else a.handoff_phone_normalized
          end,
          'note', a.note,
          'version', a.version
        )
        order by a.scheduled_at desc, a.appointment_id desc
      )
        from public.crm_appointments a
       where a.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb),
    'conversions', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'conversion_id', cv.conversion_id,
          'marketing_owner_app_user_id', cv.marketing_owner_app_user_id,
          'marketing_owner_person_id', cv.marketing_owner_person_id,
          'match_tier', cv.match_tier,
          'status', cv.status,
          'protection_expires_at', public.crm__internal_iso_utc(cv.protection_expires_at),
          'worker_id', cv.worker_id,
          'entry_id', cv.entry_id,
          'candidate_entry_id', cv.candidate_entry_id,
          'target_project_id', cv.target_project_id,
          'handoff_note', cv.handoff_note,
          'match_confidence_note', public.crm__internal_format_match_confidence_note_vi(cv.match_confidence_note),
          'reconcile_reason', public.crm__internal_format_match_confidence_note_vi(cv.reconcile_reason),
          'reconciled_at', public.crm__internal_iso_utc(cv.reconciled_at),
          'confirmed_at', public.crm__internal_iso_utc(cv.confirmed_at),
          'version', cv.version
        )
        order by cv.created_at desc, cv.conversion_id desc
      )
        from public.crm_conversions cv
       where cv.care_cycle_id = v_cycle.care_cycle_id
    ), '[]'::jsonb)
  );
end;
$function$;

revoke all on function public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)
  to service_role;


-- SECTION 7: crm_assign_or_claim_cycles_v3
create or replace function public.crm_assign_or_claim_cycles_v3(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_action text,
  p_care_cycle_ids uuid[] default null,
  p_target_app_user_id uuid default null,
  p_claim_count integer default null,
  p_reason text default null,
  p_idempotency_key text default null,
  p_pool_bucket text default 'ALL',
  p_source_channel text default null,
  p_offboarding_origin_kind text default null,
  p_project_id text default null,
  p_industrial_park_id uuid default null,
  p_min_off_days integer default null,
  p_only_with_phone boolean default true,
  p_search text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_manage boolean;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_branch_telesale_ids uuid[] := null;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'ASSIGN_OR_CLAIM_CYCLES';
  v_action text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_action, '')));
  v_pool_bucket text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_pool_bucket, 'ALL')));
  v_source_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_source_channel)), '');
  v_offboarding_origin_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(p_offboarding_origin_kind)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_only_with_phone boolean := coalesce(p_only_with_phone, true);
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_search_digits text := nullif(pg_catalog.regexp_replace(coalesce(p_search, ''), '[^0-9]+', '', 'g'), '');
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_claim_count integer := coalesce(p_claim_count, 1);
  v_dispatch_limit integer := coalesce(p_claim_count, 20);
  v_req_ids uuid[] := coalesce(
    array(select distinct x from unnest(coalesce(p_care_cycle_ids, array[]::uuid[])) as x where x is not null order by 1 asc),
    array[]::uuid[]
  );
  v_req_count integer := coalesce(pg_catalog.array_length(v_req_ids, 1), 0);
  v_target_user_id uuid;
  v_target_person_id uuid;
  v_policy public.crm_policy_settings%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_old_owner_id uuid;
  v_picked_user_id uuid;
  v_proj_id text;
  v_reclaim_due_at timestamptz;
  v_affected uuid[] := array[]::uuid[];
  v_skipped uuid[] := array[]::uuid[];
  v_skipped_no_pm_count integer := 0;
  v_assignments jsonb := '[]'::jsonb;
  v_dispatched_count integer := 0;
  v_locked_count integer := 0;
  v_batch_map jsonb := '{}'::jsonb;
  v_plan_cycle_ids uuid[] := array[]::uuid[];
  v_plan_user_ids uuid[] := array[]::uuid[];
  v_plan_project_ids text[] := array[]::text[];
  v_plan_origin_kinds text[] := array[]::text[];
  v_unassigned_ids uuid[] := array[]::uuid[];
  v_idx integer;
  v_plan_cycle_id uuid;
  v_plan_user_id uuid;
  v_plan_project_id text;
  v_plan_origin_kind text;
  v_plan_origin text;
  v_reclaim_reason text;
  v_is_priority_expired boolean;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );

  if v_action not in (
    'CLAIM',
    'ASSIGN',
    'REASSIGN',
    'RECLAIM_EXPIRED',
    'RELEASE_TO_QUEUE',
    'RECALL_TO_POOL',
    'AUTO_DISPATCH_WEIGHTED',
    'ASSIGN_TO_LAST_PROJECT_PM'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_pool_bucket not in ('ALL', 'GENERAL', 'VENDOR_OFFBOARDING') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_source_channel is not null and v_source_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_offboarding_origin_kind is not null and v_offboarding_origin_kind not in ('HRP_DIRECT', 'HRP_CTV', 'VENDOR') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_min_off_days is not null and p_min_off_days not between 0 and 3650 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_reason is not null and pg_catalog.char_length(v_reason) > 500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_action = 'CLAIM' then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_req_count = 0 and v_claim_count not between 1 and 20 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count > 50 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    v_target_user_id := p_app_user_id;
  elsif v_action = 'ASSIGN' then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if p_target_app_user_id is null or v_req_count > 100 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count = 0 and (p_claim_count is null or p_claim_count not between 1 and 100) then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if not exists (
      select 1 from public.direct_entry_app_users u
       where u.app_user_id = p_target_app_user_id and u.enabled = true
    ) or public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
      raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
    end if;
    v_target_user_id := p_target_app_user_id;
  elsif v_action = 'REASSIGN' then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if p_target_app_user_id is null or v_req_count not between 1 and 100 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if not exists (
      select 1 from public.direct_entry_app_users u
       where u.app_user_id = p_target_app_user_id and u.enabled = true
    ) or public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
      raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
    end if;
    v_target_user_id := p_target_app_user_id;
  elsif v_action = 'RELEASE_TO_QUEUE' then
    if v_reason is null or pg_catalog.char_length(v_reason) < 3 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count not between 1 and 50 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  elsif v_action = 'RECALL_TO_POOL' then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_reason is null or pg_catalog.char_length(v_reason) < 3 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count > 200 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count = 0 then
      if p_target_app_user_id is null then
        raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
      end if;
      if not exists (
        select 1 from public.direct_entry_app_users u
         where u.app_user_id = p_target_app_user_id
      ) then
        raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
      end if;
      v_target_user_id := p_target_app_user_id;
    elsif p_target_app_user_id is not null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  elsif v_action in ('AUTO_DISPATCH_WEIGHTED', 'ASSIGN_TO_LAST_PROJECT_PM') then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_req_count > 200 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if v_req_count = 0 and v_dispatch_limit not between 1 and 200 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  else
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'pool_bucket', v_pool_bucket,
      'care_cycle_ids', pg_catalog.to_jsonb(v_req_ids),
      'target_app_user_id', v_target_user_id,
      'claim_count', case
        when v_action in ('AUTO_DISPATCH_WEIGHTED', 'ASSIGN_TO_LAST_PROJECT_PM') then v_dispatch_limit
        when v_action = 'ASSIGN' and v_req_count = 0 then p_claim_count
        else v_claim_count
      end,
      'reason', v_reason,
      'source_channel', v_source_channel,
      'offboarding_origin_kind', v_offboarding_origin_kind,
      'project_id', v_project_id,
      'industrial_park_id', p_industrial_park_id,
      'min_off_days', p_min_off_days,
      'only_with_phone', v_only_with_phone,
      'search', v_search_folded
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  if v_is_branch_scoped then
    if v_action in ('ASSIGN', 'REASSIGN')
       and p_target_app_user_id is not null
       and not public.crm__internal_user_in_branches(p_target_app_user_id, v_managed_branch_ids) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_action = 'RECALL_TO_POOL'
       and v_req_count = 0
       and p_target_app_user_id is not null
       and not public.crm__internal_user_in_branches(p_target_app_user_id, v_managed_branch_ids) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_req_count > 0
       and v_action <> 'RELEASE_TO_QUEUE'
       and exists (
         select 1
           from public.crm_care_cycles c_chk
          where c_chk.care_cycle_id = any(v_req_ids)
            and (c_chk.source_branch_id is null or not (c_chk.source_branch_id = any(v_managed_branch_ids)))
       ) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;

    select coalesce(
      array(
        select distinct u.app_user_id
          from public.direct_entry_app_users u
          join public.crm_agent_dispatch_weights w
            on w.app_user_id = u.app_user_id
           and w.is_telesale = true
           and w.auto_dispatch_enabled = true
           and w.allocation_weight > 0
         where u.enabled = true
           and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
           and public.crm__internal_user_in_branches(u.app_user_id, v_managed_branch_ids)
         order by u.app_user_id asc
      ),
      array[]::uuid[]
    )
      into v_branch_telesale_ids;
  end if;

  if v_target_user_id is not null and v_action <> 'RECALL_TO_POOL' then
    v_target_person_id := public.crm__internal_resolve_active_person_id(v_target_user_id);
  end if;

  if v_action = 'CLAIM' then
    if v_req_count > 0 then
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
           and c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
         order by c.care_cycle_id asc
         for update skip locked
      loop
        update public.crm_care_cycles c
           set queue_state = 'ASSIGNED',
               assigned_app_user_id = v_target_user_id,
               assigned_person_id = v_target_person_id,
               assigned_at = v_now,
               assignment_origin = 'SELF_CLAIM',
               priority_reclaim_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, created_at
        ) values (
          v_cycle.care_cycle_id, 'SELF_CLAIM', null, v_target_user_id,
          p_app_user_id, v_reason, v_now
        );

        v_affected := array_append(v_affected, v_cycle.care_cycle_id);
      end loop;

      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    else
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
         where c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (not v_is_branch_scoped or c.source_branch_id = any(v_managed_branch_ids))
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
         order by c.reapplied_after_dnc desc,
                  c.latest_source_at asc nulls last,
                  c.created_at asc,
                  c.care_cycle_id asc
         limit v_claim_count
         for update skip locked
      loop
        update public.crm_care_cycles c
           set queue_state = 'ASSIGNED',
               assigned_app_user_id = v_target_user_id,
               assigned_person_id = v_target_person_id,
               assigned_at = v_now,
               assignment_origin = 'SELF_CLAIM',
               priority_reclaim_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, created_at
        ) values (
          v_cycle.care_cycle_id, 'SELF_CLAIM', null, v_target_user_id,
          p_app_user_id, v_reason, v_now
        );

        v_affected := array_append(v_affected, v_cycle.care_cycle_id);
      end loop;
    end if;

  elsif v_action = 'ASSIGN' then
    if v_req_count > 0 then
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
           and c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
         order by c.care_cycle_id asc
         for update
      loop
        update public.crm_care_cycles c
           set queue_state = 'ASSIGNED',
               assigned_app_user_id = v_target_user_id,
               assigned_person_id = v_target_person_id,
               assigned_at = v_now,
               assignment_origin = 'MANUAL_ASSIGN',
               priority_reclaim_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        ) values (
          v_cycle.care_cycle_id, 'MANUAL_ASSIGN', null, v_target_user_id,
          p_app_user_id, v_reason,
          pg_catalog.jsonb_build_object('pool_bucket', v_pool_bucket),
          v_now
        );

        v_affected := array_append(v_affected, v_cycle.care_cycle_id);
        v_dispatched_count := v_dispatched_count + 1;
        v_assignments := v_assignments || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'care_cycle_id', v_cycle.care_cycle_id,
            'assigned_app_user_id', v_target_user_id
          )
        );
      end loop;

      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    else
      -- Filter-aware proactive manual batch assignment (e.g. Kho Vendor -> specific staff)
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
          join public.crm_contacts ct
            on ct.contact_id = c.contact_id
          left join public.worker_profiles wp
            on wp.worker_id = ct.worker_id
         where c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (not v_is_branch_scoped or c.source_branch_id = any(v_managed_branch_ids))
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
           and (v_source_channel is null or c.latest_source_channel = v_source_channel)
           and (v_offboarding_origin_kind is null or c.offboarding_origin_kind = v_offboarding_origin_kind)
           and (
             v_project_id is null
             or c.target_project_id = v_project_id
             or c.offboarding_last_project_id = v_project_id
           )
           and (
             p_industrial_park_id is null
             or c.target_industrial_park_id = p_industrial_park_id
             or ct.desired_industrial_park_id = p_industrial_park_id
             or (
               c.target_project_id is not null
               and exists (
                 select 1
                   from public.recruitment_project_briefs b
                  where b.project_id = c.target_project_id
                    and b.industrial_park_id = p_industrial_park_id
               )
             )
             or (
               c.offboarding_last_project_id is not null
               and exists (
                 select 1
                   from public.recruitment_project_briefs b
                  where b.project_id = c.offboarding_last_project_id
                    and b.industrial_park_id = p_industrial_park_id
               )
             )
           )
           and (
             p_min_off_days is null
             or (
               c.offboarding_last_off_date is not null
               and c.offboarding_last_off_date <= v_auth_date - p_min_off_days
             )
           )
           and (
             not v_only_with_phone
             or exists (
               select 1
                 from public.crm_contact_phones cp
                where cp.contact_id = c.contact_id
                  and cp.active = true
             )
           )
           and (
             v_search_folded is null
             or ct.full_name_folded like '%' || v_search_folded || '%'
             or (
               wp.worker_code is not null
               and pg_catalog.lower(wp.worker_code) like '%' || v_search_folded || '%'
             )
             or (
               c.offboarding_leave_reason is not null
               and public.crm__internal_fold_vietnamese(c.offboarding_leave_reason) like '%' || v_search_folded || '%'
             )
             or (
               c.offboarding_partner_name is not null
               and public.crm__internal_fold_vietnamese(c.offboarding_partner_name) like '%' || v_search_folded || '%'
             )
             or exists (
               select 1
                 from public.crm_lead_sources ls
                where ls.care_cycle_id = c.care_cycle_id
                  and ls.source_channel = 'OFFBOARDING'
                  and public.crm__internal_fold_vietnamese(
                    coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name', '')
                  ) like '%' || v_search_folded || '%'
             )
             or (
               v_search_digits is not null
               and pg_catalog.char_length(v_search_digits) >= 3
               and exists (
                 select 1
                   from public.crm_contact_phones cp
                  where cp.contact_id = ct.contact_id
                    and cp.active = true
                    and cp.phone_normalized like '%' || v_search_digits || '%'
               )
             )
           )
         order by c.reapplied_after_dnc desc,
                  c.latest_source_at asc nulls last,
                  c.created_at asc,
                  c.care_cycle_id asc
         limit p_claim_count
         for update of c skip locked
      loop
        update public.crm_care_cycles c
           set queue_state = 'ASSIGNED',
               assigned_app_user_id = v_target_user_id,
               assigned_person_id = v_target_person_id,
               assigned_at = v_now,
               assignment_origin = 'MANUAL_ASSIGN',
               priority_reclaim_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;

        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        ) values (
          v_cycle.care_cycle_id, 'MANUAL_ASSIGN', null, v_target_user_id,
          p_app_user_id, coalesce(v_reason, 'MANUAL_BATCH_ASSIGN'),
          pg_catalog.jsonb_build_object(
            'pool_bucket', v_pool_bucket,
            'batch_filter_assign', true
          ),
          v_now
        );

        v_affected := array_append(v_affected, v_cycle.care_cycle_id);
        v_dispatched_count := v_dispatched_count + 1;
        v_assignments := v_assignments || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'care_cycle_id', v_cycle.care_cycle_id,
            'assigned_app_user_id', v_target_user_id
          )
        );
      end loop;
    end if;

  elsif v_action = 'REASSIGN' then
    for v_cycle in
      select c.*
        from public.crm_care_cycles c
       where c.care_cycle_id = any(v_req_ids)
         and c.queue_state in ('QUEUED', 'ASSIGNED')
         and not c.archived_to_stop_care
       order by c.care_cycle_id asc
       for update
    loop
      v_old_owner_id := v_cycle.assigned_app_user_id;

      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             previous_assigned_app_user_id = case
               when v_old_owner_id is not null and v_old_owner_id is distinct from v_target_user_id
                 then v_old_owner_id
               else c.previous_assigned_app_user_id
             end,
             assigned_app_user_id = v_target_user_id,
             assigned_person_id = v_target_person_id,
             assigned_at = v_now,
             assignment_origin = 'MANUAL_ASSIGN',
             priority_reclaim_due_at = null,
             stop_care_proposed_at = case
               when v_old_owner_id is distinct from v_target_user_id then null
               else c.stop_care_proposed_at
             end,
             stop_care_proposed_by_app_user_id = case
               when v_old_owner_id is distinct from v_target_user_id then null
               else c.stop_care_proposed_by_app_user_id
             end,
             stop_care_proposed_reason_code = case
               when v_old_owner_id is distinct from v_target_user_id then null
               else c.stop_care_proposed_reason_code
             end,
             stop_care_proposed_note = case
               when v_old_owner_id is distinct from v_target_user_id then null
               else c.stop_care_proposed_note
             end,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, created_at
      ) values (
        v_cycle.care_cycle_id, 'MANUAL_REASSIGN', v_old_owner_id, v_target_user_id,
        p_app_user_id, v_reason, v_now
      );

      v_affected := array_append(v_affected, v_cycle.care_cycle_id);
    end loop;

    v_skipped := coalesce(
      array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
      array[]::uuid[]
    );

  elsif v_action = 'RELEASE_TO_QUEUE' then
    select p.* into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';

    select pg_catalog.count(*)::integer
      into v_locked_count
      from (
        select c.care_cycle_id
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
         order by c.care_cycle_id asc
         for update
      ) l;

    if v_locked_count <> v_req_count then
      raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
    end if;

    for v_cycle in
      select c.*
        from public.crm_care_cycles c
       where c.care_cycle_id = any(v_req_ids)
       order by c.care_cycle_id asc
    loop
      if not v_can_manage and v_cycle.assigned_app_user_id is distinct from p_app_user_id then
        raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
      end if;

      if v_cycle.queue_state <> 'ASSIGNED' or v_cycle.archived_to_stop_care then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      v_old_owner_id := v_cycle.assigned_app_user_id;

      update public.crm_care_cycles c
         set queue_state = 'QUEUED',
             previous_assigned_app_user_id = v_old_owner_id,
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             assignment_origin = null,
             priority_reclaim_due_at = null,
             stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             last_reclaim_reason = v_reason,
             reclaimed_to_pool_count = c.reclaimed_to_pool_count + 1,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'RELEASE_TO_POOL',
        v_old_owner_id,
        null,
        p_app_user_id,
        v_reason,
        pg_catalog.jsonb_build_object('previous_assignment_origin', v_cycle.assignment_origin),
        v_now
      );

      v_affected := array_append(v_affected, v_cycle.care_cycle_id);

      -- Released VENDOR cycles return to Kho Vendor and NEVER auto-dispatch to Telesale
      if v_cycle.offboarding_origin_kind is distinct from 'VENDOR'
         and v_policy.auto_weighted_dispatch_enabled
         and exists (
           select 1
             from public.crm_contact_phones cp
            where cp.contact_id = v_cycle.contact_id
              and cp.active = true
         ) then
        v_picked_user_id := public.crm__internal_pick_weighted_agent(v_old_owner_id, v_branch_telesale_ids, '{}'::jsonb);
        if v_picked_user_id is not null and v_picked_user_id is distinct from v_old_owner_id then
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 assigned_app_user_id = v_picked_user_id,
                 assigned_person_id = public.crm__internal_resolve_active_person_id(v_picked_user_id),
                 assigned_at = v_now,
                 assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
                 priority_reclaim_due_at = null,
                 version = c.version + 1
           where c.care_cycle_id = v_cycle.care_cycle_id;

          insert into public.crm_assignment_events (
            care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
            actor_app_user_id, reason, metadata, created_at
          ) values (
            v_cycle.care_cycle_id,
            'WEIGHTED_AUTO_ASSIGN',
            null,
            v_picked_user_id,
            p_app_user_id,
            'POST_RELEASE_WEIGHTED_DISPATCH',
            pg_catalog.jsonb_build_object('excluded_previous_app_user_id', v_old_owner_id),
            v_now
          );

          v_dispatched_count := v_dispatched_count + 1;
          v_assignments := v_assignments || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'care_cycle_id', v_cycle.care_cycle_id,
              'from_app_user_id', v_old_owner_id,
              'assigned_app_user_id', v_picked_user_id
            )
          );
        end if;
      end if;
    end loop;

  elsif v_action = 'RECALL_TO_POOL' then
    -- Manager explicit recall to Kho chung (or Kho Vendor for VENDOR offboarding).
    -- Set-based O(N) SQL that ALWAYS keeps recalled cycles QUEUED in pool
    -- (never triggers POST_RELEASE_WEIGHTED_DISPATCH).
    if v_req_count > 0 then
      select pg_catalog.count(*)::integer
        into v_locked_count
        from (
          select c.care_cycle_id
            from public.crm_care_cycles c
           where c.care_cycle_id = any(v_req_ids)
           order by c.care_cycle_id asc
           for update
        ) l;

      if v_locked_count <> v_req_count then
        raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
      end if;

      with eligible as (
        select c.care_cycle_id, c.assigned_app_user_id, c.assignment_origin
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
           and c.queue_state = 'ASSIGNED'
           and not c.archived_to_stop_care
         order by c.care_cycle_id asc
      ),
      updated as (
        update public.crm_care_cycles c
           set queue_state = 'QUEUED',
               previous_assigned_app_user_id = e.assigned_app_user_id,
               assigned_app_user_id = null,
               assigned_person_id = null,
               assigned_at = null,
               assignment_origin = null,
               priority_reclaim_due_at = null,
               stop_care_proposed_at = null,
               stop_care_proposed_by_app_user_id = null,
               stop_care_proposed_reason_code = null,
               stop_care_proposed_note = null,
               last_reclaim_reason = v_reason,
               reclaimed_to_pool_count = c.reclaimed_to_pool_count + 1,
               version = c.version + 1
          from eligible e
         where c.care_cycle_id = e.care_cycle_id
        returning c.care_cycle_id, e.assigned_app_user_id as old_owner_id, e.assignment_origin as old_origin
      ),
      logged as (
        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        )
        select
          u.care_cycle_id,
          'RELEASE_TO_POOL',
          u.old_owner_id,
          null,
          p_app_user_id,
          v_reason,
          pg_catalog.jsonb_build_object(
            'previous_assignment_origin', u.old_origin,
            'skip_auto_weighted_dispatch', true,
            'recall_mode', 'SELECTED'
          ),
          v_now
        from updated u
        returning care_cycle_id
      )
      select coalesce(pg_catalog.array_agg(care_cycle_id order by care_cycle_id asc), array[]::uuid[])
        into v_affected
        from logged;

      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    else
      with locked as (
        select c.care_cycle_id, c.assigned_app_user_id, c.assignment_origin
          from public.crm_care_cycles c
         where c.assigned_app_user_id = v_target_user_id
           and c.queue_state = 'ASSIGNED'
           and not c.archived_to_stop_care
           and (not v_is_branch_scoped or c.source_branch_id = any(v_managed_branch_ids))
         order by c.care_cycle_id asc
         for update
      ),
      updated as (
        update public.crm_care_cycles c
           set queue_state = 'QUEUED',
               previous_assigned_app_user_id = l.assigned_app_user_id,
               assigned_app_user_id = null,
               assigned_person_id = null,
               assigned_at = null,
               assignment_origin = null,
               priority_reclaim_due_at = null,
               stop_care_proposed_at = null,
               stop_care_proposed_by_app_user_id = null,
               stop_care_proposed_reason_code = null,
               stop_care_proposed_note = null,
               last_reclaim_reason = v_reason,
               reclaimed_to_pool_count = c.reclaimed_to_pool_count + 1,
               version = c.version + 1
          from locked l
         where c.care_cycle_id = l.care_cycle_id
        returning c.care_cycle_id, l.assigned_app_user_id as old_owner_id, l.assignment_origin as old_origin
      ),
      logged as (
        insert into public.crm_assignment_events (
          care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
          actor_app_user_id, reason, metadata, created_at
        )
        select
          u.care_cycle_id,
          'RELEASE_TO_POOL',
          u.old_owner_id,
          null,
          p_app_user_id,
          v_reason,
          pg_catalog.jsonb_build_object(
            'previous_assignment_origin', u.old_origin,
            'skip_auto_weighted_dispatch', true,
            'recall_mode', 'BY_ASSIGNEE'
          ),
          v_now
        from updated u
        returning care_cycle_id
      )
      select coalesce(pg_catalog.array_agg(care_cycle_id order by care_cycle_id asc), array[]::uuid[])
        into v_affected
        from logged;
    end if;

  elsif v_action = 'AUTO_DISPATCH_WEIGHTED' then
    -- Dedicated Kho Vendor isolation: weighted auto-dispatch NEVER picks VENDOR offboarding cycles
    if v_req_count > 0 then
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
           and c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and c.offboarding_origin_kind is distinct from 'VENDOR'
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
         order by c.care_cycle_id asc
         for update skip locked
      loop
        v_picked_user_id := public.crm__internal_pick_weighted_agent(
          v_cycle.previous_assigned_app_user_id, v_branch_telesale_ids, v_batch_map
        );
        if v_picked_user_id is null then
          v_unassigned_ids := array_append(v_unassigned_ids, v_cycle.care_cycle_id);
        else
          v_batch_map := v_batch_map || pg_catalog.jsonb_build_object(
            v_picked_user_id::text,
            coalesce((v_batch_map->>(v_picked_user_id::text))::integer, 0) + 1
          );
          v_plan_cycle_ids := array_append(v_plan_cycle_ids, v_cycle.care_cycle_id);
          v_plan_user_ids := array_append(v_plan_user_ids, v_picked_user_id);
        end if;
      end loop;
    else
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
          join public.crm_contacts ct
            on ct.contact_id = c.contact_id
          left join public.worker_profiles wp
            on wp.worker_id = ct.worker_id
         where c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (not v_is_branch_scoped or c.source_branch_id = any(v_managed_branch_ids))
           and c.offboarding_origin_kind is distinct from 'VENDOR'
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
           and (v_source_channel is null or c.latest_source_channel = v_source_channel)
           and (v_offboarding_origin_kind is null or c.offboarding_origin_kind = v_offboarding_origin_kind)
           and (
             v_project_id is null
             or c.target_project_id = v_project_id
             or c.offboarding_last_project_id = v_project_id
           )
           and (
             p_industrial_park_id is null
             or c.target_industrial_park_id = p_industrial_park_id
             or ct.desired_industrial_park_id = p_industrial_park_id
             or (
               c.target_project_id is not null
               and exists (
                 select 1
                   from public.recruitment_project_briefs b
                  where b.project_id = c.target_project_id
                    and b.industrial_park_id = p_industrial_park_id
               )
             )
             or (
               c.offboarding_last_project_id is not null
               and exists (
                 select 1
                   from public.recruitment_project_briefs b
                  where b.project_id = c.offboarding_last_project_id
                    and b.industrial_park_id = p_industrial_park_id
               )
             )
           )
           and (
             p_min_off_days is null
             or (
               c.offboarding_last_off_date is not null
               and c.offboarding_last_off_date <= v_auth_date - p_min_off_days
             )
           )
           and (
             not v_only_with_phone
             or exists (
               select 1
                 from public.crm_contact_phones cp
                where cp.contact_id = c.contact_id
                  and cp.active = true
             )
           )
           and (
             v_search_folded is null
             or ct.full_name_folded like '%' || v_search_folded || '%'
             or (
               wp.worker_code is not null
               and pg_catalog.lower(wp.worker_code) like '%' || v_search_folded || '%'
             )
             or (
               c.offboarding_leave_reason is not null
               and public.crm__internal_fold_vietnamese(c.offboarding_leave_reason) like '%' || v_search_folded || '%'
             )
             or (
               c.offboarding_partner_name is not null
               and public.crm__internal_fold_vietnamese(c.offboarding_partner_name) like '%' || v_search_folded || '%'
             )
             or exists (
               select 1
                 from public.crm_lead_sources ls
                where ls.care_cycle_id = c.care_cycle_id
                  and ls.source_channel = 'OFFBOARDING'
                  and public.crm__internal_fold_vietnamese(
                    coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name', '')
                  ) like '%' || v_search_folded || '%'
             )
             or (
               v_search_digits is not null
               and pg_catalog.char_length(v_search_digits) >= 3
               and exists (
                 select 1
                   from public.crm_contact_phones cp
                  where cp.contact_id = ct.contact_id
                    and cp.active = true
                    and cp.phone_normalized like '%' || v_search_digits || '%'
               )
             )
           )
         order by c.reapplied_after_dnc desc,
                  c.latest_source_at asc nulls last,
                  c.created_at asc,
                  c.care_cycle_id asc
         limit v_dispatch_limit
         for update of c skip locked
      loop
        v_picked_user_id := public.crm__internal_pick_weighted_agent(
          v_cycle.previous_assigned_app_user_id, v_branch_telesale_ids, v_batch_map
        );
        if v_picked_user_id is null then
          v_unassigned_ids := array_append(v_unassigned_ids, v_cycle.care_cycle_id);
        else
          v_batch_map := v_batch_map || pg_catalog.jsonb_build_object(
            v_picked_user_id::text,
            coalesce((v_batch_map->>(v_picked_user_id::text))::integer, 0) + 1
          );
          v_plan_cycle_ids := array_append(v_plan_cycle_ids, v_cycle.care_cycle_id);
          v_plan_user_ids := array_append(v_plan_user_ids, v_picked_user_id);
        end if;
      end loop;
    end if;

    for v_idx in 1..coalesce(pg_catalog.array_length(v_plan_cycle_ids, 1), 0) loop
      v_plan_cycle_id := v_plan_cycle_ids[v_idx];
      v_plan_user_id := v_plan_user_ids[v_idx];

      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             assigned_app_user_id = v_plan_user_id,
             assigned_person_id = public.crm__internal_resolve_active_person_id(v_plan_user_id),
             assigned_at = v_now,
             assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
             priority_reclaim_due_at = null,
             version = c.version + 1
       where c.care_cycle_id = v_plan_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, created_at
      ) values (
        v_plan_cycle_id,
        'WEIGHTED_AUTO_ASSIGN',
        null,
        v_plan_user_id,
        p_app_user_id,
        coalesce(v_reason, 'AUTO_DISPATCH_WEIGHTED'),
        v_now
      );

      v_affected := array_append(v_affected, v_plan_cycle_id);
      v_dispatched_count := v_dispatched_count + 1;
      v_assignments := v_assignments || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'care_cycle_id', v_plan_cycle_id,
          'assigned_app_user_id', v_plan_user_id
        )
      );
    end loop;

    if v_req_count > 0 then
      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    else
      v_skipped := v_unassigned_ids;
    end if;

  elsif v_action = 'ASSIGN_TO_LAST_PROJECT_PM' then
    select p.* into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';
    v_reclaim_due_at := v_now + pg_catalog.make_interval(days => v_policy.vendor_offboarding_pm_priority_days);

    if v_req_count > 0 then
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
         where c.care_cycle_id = any(v_req_ids)
           and c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
           and (
             not v_only_with_phone
             or exists (
               select 1
                 from public.crm_contact_phones cp
                where cp.contact_id = c.contact_id
                  and cp.active = true
             )
           )
         order by c.care_cycle_id asc
         for update skip locked
      loop
        v_proj_id := coalesce(v_cycle.offboarding_last_project_id, v_cycle.target_project_id);
        v_picked_user_id := public.crm__internal_resolve_vendor_offboarding_priority_pm(
          v_proj_id, null, v_batch_map
        );
        if v_picked_user_id is null then
          v_unassigned_ids := array_append(v_unassigned_ids, v_cycle.care_cycle_id);
          v_skipped_no_pm_count := v_skipped_no_pm_count + 1;
        else
          v_batch_map := v_batch_map || pg_catalog.jsonb_build_object(
            v_picked_user_id::text,
            coalesce((v_batch_map->>(v_picked_user_id::text))::integer, 0) + 1
          );
          v_plan_cycle_ids := array_append(v_plan_cycle_ids, v_cycle.care_cycle_id);
          v_plan_user_ids := array_append(v_plan_user_ids, v_picked_user_id);
          v_plan_project_ids := array_append(v_plan_project_ids, v_proj_id);
          v_plan_origin_kinds := array_append(v_plan_origin_kinds, v_cycle.offboarding_origin_kind);
        end if;
      end loop;
    else
      for v_cycle in
        select c.*
          from public.crm_care_cycles c
          join public.crm_contacts ct
            on ct.contact_id = c.contact_id
          left join public.worker_profiles wp
            on wp.worker_id = ct.worker_id
         where c.queue_state = 'QUEUED'
           and not c.archived_to_stop_care
           and (not v_is_branch_scoped or c.source_branch_id = any(v_managed_branch_ids))
           and (
             v_pool_bucket = 'ALL'
             or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
             or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
           )
           and (v_source_channel is null or c.latest_source_channel = v_source_channel)
           and (v_offboarding_origin_kind is null or c.offboarding_origin_kind = v_offboarding_origin_kind)
           and (
             v_project_id is null
             or c.target_project_id = v_project_id
             or c.offboarding_last_project_id = v_project_id
           )
           and (
             p_industrial_park_id is null
             or c.target_industrial_park_id = p_industrial_park_id
             or ct.desired_industrial_park_id = p_industrial_park_id
             or (
               c.target_project_id is not null
               and exists (
                 select 1
                   from public.recruitment_project_briefs b
                  where b.project_id = c.target_project_id
                    and b.industrial_park_id = p_industrial_park_id
               )
             )
             or (
               c.offboarding_last_project_id is not null
               and exists (
                 select 1
                   from public.recruitment_project_briefs b
                  where b.project_id = c.offboarding_last_project_id
                    and b.industrial_park_id = p_industrial_park_id
               )
             )
           )
           and (
             p_min_off_days is null
             or (
               c.offboarding_last_off_date is not null
               and c.offboarding_last_off_date <= v_auth_date - p_min_off_days
             )
           )
           and (
             not v_only_with_phone
             or exists (
               select 1
                 from public.crm_contact_phones cp
                where cp.contact_id = c.contact_id
                  and cp.active = true
             )
           )
           and (
             v_search_folded is null
             or ct.full_name_folded like '%' || v_search_folded || '%'
             or (
               wp.worker_code is not null
               and pg_catalog.lower(wp.worker_code) like '%' || v_search_folded || '%'
             )
             or (
               c.offboarding_leave_reason is not null
               and public.crm__internal_fold_vietnamese(c.offboarding_leave_reason) like '%' || v_search_folded || '%'
             )
             or (
               c.offboarding_partner_name is not null
               and public.crm__internal_fold_vietnamese(c.offboarding_partner_name) like '%' || v_search_folded || '%'
             )
             or exists (
               select 1
                 from public.crm_lead_sources ls
                where ls.care_cycle_id = c.care_cycle_id
                  and ls.source_channel = 'OFFBOARDING'
                  and public.crm__internal_fold_vietnamese(
                    coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name', '')
                  ) like '%' || v_search_folded || '%'
             )
             or (
               v_search_digits is not null
               and pg_catalog.char_length(v_search_digits) >= 3
               and exists (
                 select 1
                   from public.crm_contact_phones cp
                  where cp.contact_id = ct.contact_id
                    and cp.active = true
                    and cp.phone_normalized like '%' || v_search_digits || '%'
               )
             )
           )
         order by c.reapplied_after_dnc desc,
                  c.latest_source_at asc nulls last,
                  c.created_at asc,
                  c.care_cycle_id asc
         limit greatest(v_dispatch_limit * 10, 500)
         for update of c skip locked
      loop
        v_proj_id := coalesce(v_cycle.offboarding_last_project_id, v_cycle.target_project_id);
        v_picked_user_id := public.crm__internal_resolve_vendor_offboarding_priority_pm(
          v_proj_id, null, v_batch_map
        );
        if v_picked_user_id is null then
          v_unassigned_ids := array_append(v_unassigned_ids, v_cycle.care_cycle_id);
          v_skipped_no_pm_count := v_skipped_no_pm_count + 1;
        else
          v_batch_map := v_batch_map || pg_catalog.jsonb_build_object(
            v_picked_user_id::text,
            coalesce((v_batch_map->>(v_picked_user_id::text))::integer, 0) + 1
          );
          v_plan_cycle_ids := array_append(v_plan_cycle_ids, v_cycle.care_cycle_id);
          v_plan_user_ids := array_append(v_plan_user_ids, v_picked_user_id);
          v_plan_project_ids := array_append(v_plan_project_ids, v_proj_id);
          v_plan_origin_kinds := array_append(v_plan_origin_kinds, v_cycle.offboarding_origin_kind);
          exit when coalesce(pg_catalog.array_length(v_plan_cycle_ids, 1), 0) >= v_dispatch_limit;
        end if;
      end loop;
    end if;

    for v_idx in 1..coalesce(pg_catalog.array_length(v_plan_cycle_ids, 1), 0) loop
      v_plan_cycle_id := v_plan_cycle_ids[v_idx];
      v_plan_user_id := v_plan_user_ids[v_idx];
      v_plan_project_id := v_plan_project_ids[v_idx];
      v_plan_origin_kind := v_plan_origin_kinds[v_idx];
      v_plan_origin := case
        when v_plan_origin_kind = 'VENDOR' then 'PRIORITY_OFFBOARDING_VENDOR_PM'
        else 'PRIORITY_WEB_PROJECT_PM'
      end;

      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             assigned_app_user_id = v_plan_user_id,
             assigned_person_id = public.crm__internal_resolve_active_person_id(v_plan_user_id),
             assigned_at = v_now,
             assignment_origin = v_plan_origin,
             priority_reclaim_due_at = v_reclaim_due_at,
             version = c.version + 1
       where c.care_cycle_id = v_plan_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_plan_cycle_id,
        'MANUAL_ASSIGN',
        null,
        v_plan_user_id,
        p_app_user_id,
        coalesce(v_reason, 'MANUAL_ASSIGN_LAST_PROJECT_PM'),
        pg_catalog.jsonb_build_object(
          'project_id', v_plan_project_id,
          'priority_days', v_policy.vendor_offboarding_pm_priority_days,
          'assignment_origin', v_plan_origin,
          'offboarding_origin_kind', v_plan_origin_kind
        ),
        v_now
      );

      v_affected := array_append(v_affected, v_plan_cycle_id);
      v_dispatched_count := v_dispatched_count + 1;
      v_assignments := v_assignments || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'care_cycle_id', v_plan_cycle_id,
          'project_id', v_plan_project_id,
          'assigned_app_user_id', v_plan_user_id,
          'assignment_origin', v_plan_origin,
          'priority_reclaim_due_at', public.crm__internal_iso_utc(v_reclaim_due_at)
        )
      );
    end loop;

    if v_req_count > 0 then
      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    else
      v_skipped := v_unassigned_ids;
    end if;

  else
    -- RECLAIM_EXPIRED: X1 & X2 flow to Telesale when enabled; VENDOR cycles ALWAYS return to Kho Vendor (QUEUED)
    select p.* into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';

    for v_cycle in
      select c.*
        from public.crm_care_cycles c
       where c.queue_state = 'ASSIGNED'
         and not c.archived_to_stop_care
         and c.stage <> 'CONVERTED'
         and (not v_is_branch_scoped or c.source_branch_id = any(v_managed_branch_ids))
         and (v_req_count = 0 or c.care_cycle_id = any(v_req_ids))
         and not exists (
           select 1 from public.crm_conversions cv
            where cv.care_cycle_id = c.care_cycle_id
              and cv.status in ('CONFIRMED', 'WAITING_ENTRY')
         )
         and (
           (c.priority_reclaim_due_at is not null and c.priority_reclaim_due_at <= v_now)
           or (
             c.priority_reclaim_due_at is null
             and c.first_attempt_at is null
             and c.assigned_at + pg_catalog.make_interval(hours => v_policy.unworked_reclaim_hours) <= v_now
           )
           or (
             c.priority_reclaim_due_at is null
             and public.crm__internal_cycle_protection_expires_at(c.care_cycle_id) <= v_now
           )
         )
       order by c.care_cycle_id asc
       for update skip locked
    loop
      v_old_owner_id := v_cycle.assigned_app_user_id;
      v_is_priority_expired := (
        v_cycle.priority_reclaim_due_at is not null
        and v_cycle.priority_reclaim_due_at <= v_now
      );
      v_reclaim_reason := pg_catalog.left(
        coalesce(
          v_reason,
          case
            when v_is_priority_expired
              then 'PRIORITY_WINDOW_EXPIRED:' || coalesce(v_cycle.assignment_origin, 'PRIORITY')
            else 'UNWORKED_OR_PROTECTION_EXPIRED'
          end
        ),
        500
      );

      update public.crm_care_cycles c
         set queue_state = 'QUEUED',
             previous_assigned_app_user_id = v_old_owner_id,
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             assignment_origin = null,
             priority_reclaim_due_at = null,
             stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             last_reclaim_reason = v_reclaim_reason,
             reclaimed_to_pool_count = c.reclaimed_to_pool_count + 1,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        case when v_is_priority_expired then 'RECLAIM_PRIORITY_EXPIRED' else 'RECLAIM_UNWORKED_EXPIRED' end,
        v_old_owner_id,
        null,
        p_app_user_id,
        v_reclaim_reason,
        pg_catalog.jsonb_build_object(
          'previous_assignment_origin', v_cycle.assignment_origin,
          'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at)
        ),
        v_now
      );

      v_affected := array_append(v_affected, v_cycle.care_cycle_id);

      -- Reclaimed VENDOR cycles return to Kho Vendor and NEVER auto-dispatch to Telesale
      if v_cycle.offboarding_origin_kind is distinct from 'VENDOR'
         and v_is_priority_expired
         and v_policy.auto_weighted_dispatch_enabled
         and exists (
           select 1
             from public.crm_contact_phones cp
            where cp.contact_id = v_cycle.contact_id
              and cp.active = true
         ) then
        v_picked_user_id := public.crm__internal_pick_weighted_agent(v_old_owner_id, v_branch_telesale_ids, '{}'::jsonb);
        if v_picked_user_id is not null and v_picked_user_id is distinct from v_old_owner_id then
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 assigned_app_user_id = v_picked_user_id,
                 assigned_person_id = public.crm__internal_resolve_active_person_id(v_picked_user_id),
                 assigned_at = v_now,
                 assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
                 priority_reclaim_due_at = null,
                 version = c.version + 1
           where c.care_cycle_id = v_cycle.care_cycle_id;

          insert into public.crm_assignment_events (
            care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
            actor_app_user_id, reason, metadata, created_at
          ) values (
            v_cycle.care_cycle_id,
            'WEIGHTED_AUTO_ASSIGN',
            null,
            v_picked_user_id,
            p_app_user_id,
            'POST_PRIORITY_RECLAIM_WEIGHTED_DISPATCH',
            pg_catalog.jsonb_build_object('excluded_previous_app_user_id', v_old_owner_id),
            v_now
          );

          v_dispatched_count := v_dispatched_count + 1;
          v_assignments := v_assignments || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'care_cycle_id', v_cycle.care_cycle_id,
              'from_app_user_id', v_old_owner_id,
              'assigned_app_user_id', v_picked_user_id
            )
          );
        end if;
      end if;
    end loop;

    if v_req_count > 0 then
      v_skipped := coalesce(
        array(select x from unnest(v_req_ids) as x where not (x = any(v_affected)) order by 1 asc),
        array[]::uuid[]
      );
    end if;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'affected_count', coalesce(pg_catalog.array_length(v_affected, 1), 0),
      'affected_cycle_ids', pg_catalog.to_jsonb(v_affected),
      'skipped_cycle_ids', pg_catalog.to_jsonb(v_skipped),
      'dispatched_count', v_dispatched_count,
      'skipped_count', coalesce(pg_catalog.array_length(v_skipped, 1), 0),
      'skipped_no_pm_count', v_skipped_no_pm_count,
      'assignments', v_assignments
    )
  );
end;
$function$;

revoke all on function public.crm_assign_or_claim_cycles_v3(
  uuid, uuid, text, uuid[], uuid, integer, text, text, text, text, text, text, uuid, integer, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_assign_or_claim_cycles_v3(
  uuid, uuid, text, uuid[], uuid, integer, text, text, text, text, text, text, uuid, integer, boolean, text
) to service_role;


-- SECTION 8: crm_manage_stop_care_v1
create or replace function public.crm_manage_stop_care_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_action text,
  p_care_cycle_ids uuid[],
  p_reason_code text default null,
  p_note text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_manage boolean;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'MANAGE_STOP_CARE';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_action text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_action, '')));
  v_reason_code text := nullif(pg_catalog.upper(pg_catalog.btrim(p_reason_code)), '');
  v_note text := nullif(pg_catalog.btrim(p_note), '');
  v_req_ids uuid[] := coalesce(
    array(
      select distinct x
        from unnest(coalesce(p_care_cycle_ids, array[]::uuid[])) as x
       where x is not null
       order by 1 asc
    ),
    array[]::uuid[]
  );
  v_req_count integer := coalesce(pg_catalog.array_length(v_req_ids, 1), 0);
  v_locked_count integer := 0;
  v_cycle public.crm_care_cycles%rowtype;
  v_eff_reason text;
  v_eff_note text;
  v_mark_dnc boolean := false;
  v_old_owner_id uuid;
  v_processed uuid[] := array[]::uuid[];
  v_skipped uuid[] := array[]::uuid[];
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );

  if v_action not in (
    'PROPOSE_STOP_CARE',
    'CANCEL_STOP_CARE_PROPOSAL',
    'MOVE_TO_STOP_CARE',
    'REJECT_STOP_CARE_PROPOSAL',
    'RESTORE_TO_POOL'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_reason_code is not null and v_reason_code not in (
    'UNREACHABLE_OR_WRONG_NUMBER',
    'NO_LONGER_INTERESTED',
    'HAS_STABLE_JOB',
    'DISCIPLINARY_OR_INELIGIBLE',
    'OTHER'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_note is not null and pg_catalog.char_length(v_note) > 500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_action = 'PROPOSE_STOP_CARE' then
    if v_req_count not between 1 and 20 or v_reason_code is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  elsif v_action = 'CANCEL_STOP_CARE_PROPOSAL' then
    if v_req_count not between 1 and (case when v_can_manage then 100 else 20 end) then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  else
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_req_count not between 1 and 100 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'care_cycle_ids', pg_catalog.to_jsonb(v_req_ids),
      'reason_code', v_reason_code,
      'note', v_note
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  select pg_catalog.count(*)::integer
    into v_locked_count
    from (
      select c.care_cycle_id
        from public.crm_care_cycles c
       where c.care_cycle_id = any(v_req_ids)
       order by c.care_cycle_id asc
       for update
    ) l;

  if v_locked_count <> v_req_count then
    raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_is_branch_scoped
     and v_action in ('MOVE_TO_STOP_CARE', 'REJECT_STOP_CARE_PROPOSAL', 'RESTORE_TO_POOL')
     and exists (
       select 1
         from public.crm_care_cycles c_chk
        where c_chk.care_cycle_id = any(v_req_ids)
          and (c_chk.source_branch_id is null or not (c_chk.source_branch_id = any(v_managed_branch_ids)))
     ) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if v_action in ('MOVE_TO_STOP_CARE', 'RESTORE_TO_POOL') then
    perform ct.contact_id
      from public.crm_contacts ct
     where ct.contact_id in (
       select distinct c.contact_id
         from public.crm_care_cycles c
        where c.care_cycle_id = any(v_req_ids)
     )
     order by ct.contact_id asc
     for update;
  end if;

  for v_cycle in
    select c.*
      from public.crm_care_cycles c
     where c.care_cycle_id = any(v_req_ids)
     order by c.care_cycle_id asc
  loop
    if v_action = 'PROPOSE_STOP_CARE' then
      if v_cycle.assigned_app_user_id is distinct from p_app_user_id then
        raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
      end if;
      if v_cycle.queue_state <> 'ASSIGNED' or v_cycle.archived_to_stop_care then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      update public.crm_care_cycles c
         set stop_care_proposed_at = v_now,
             stop_care_proposed_by_app_user_id = p_app_user_id,
             stop_care_proposed_reason_code = v_reason_code,
             stop_care_proposed_note = v_note,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'PROPOSE_STOP_CARE',
        v_cycle.assigned_app_user_id,
        v_cycle.assigned_app_user_id,
        p_app_user_id,
        pg_catalog.left(coalesce(v_note, v_reason_code), 500),
        pg_catalog.jsonb_build_object(
          'reason_code', v_reason_code,
          'note', v_note
        ),
        v_now
      );

      v_processed := array_append(v_processed, v_cycle.care_cycle_id);

    elsif v_action = 'CANCEL_STOP_CARE_PROPOSAL' then
      if not v_can_manage and v_cycle.assigned_app_user_id is distinct from p_app_user_id then
        raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
      end if;
      if v_cycle.queue_state <> 'ASSIGNED'
         or v_cycle.archived_to_stop_care
         or v_cycle.stop_care_proposed_at is null then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      update public.crm_care_cycles c
         set stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'CANCEL_STOP_CARE_PROPOSAL',
        v_cycle.assigned_app_user_id,
        v_cycle.assigned_app_user_id,
        p_app_user_id,
        pg_catalog.left(coalesce(v_note, 'CANCEL_STOP_CARE_PROPOSAL'), 500),
        pg_catalog.jsonb_build_object(
          'previous_reason_code', v_cycle.stop_care_proposed_reason_code
        ),
        v_now
      );

      v_processed := array_append(v_processed, v_cycle.care_cycle_id);

    elsif v_action = 'MOVE_TO_STOP_CARE' then
      if v_cycle.queue_state not in ('QUEUED', 'ASSIGNED') or v_cycle.archived_to_stop_care then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      v_eff_reason := coalesce(v_reason_code, v_cycle.stop_care_proposed_reason_code, 'OTHER');
      v_eff_note := coalesce(v_note, v_cycle.stop_care_proposed_note);
      v_mark_dnc := (v_eff_reason = 'DISCIPLINARY_OR_INELIGIBLE');
      v_old_owner_id := v_cycle.assigned_app_user_id;

      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CLOSED_NO_CONVERT',
             archived_to_stop_care = true,
             previous_assigned_app_user_id = coalesce(v_old_owner_id, c.previous_assigned_app_user_id),
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             assignment_origin = null,
             priority_reclaim_due_at = null,
             next_action_due_at = null,
             closed_at = v_now,
             close_reason_code = v_eff_reason,
             close_note = v_eff_note,
             stop_care_at = v_now,
             stop_care_by_app_user_id = p_app_user_id,
             stop_care_reason_code = v_eff_reason,
             stop_care_note = v_eff_note,
             stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      -- Only permanently blacklist do_not_contact for DISCIPLINARY_OR_INELIGIBLE;
      -- temporary reasons preserve phone contacts for future re-care campaigns.
      if v_mark_dnc then
        update public.crm_contacts ct
           set do_not_contact = true,
               dnc_reason = pg_catalog.left(coalesce(v_eff_note, v_eff_reason), 500),
               dnc_marked_at = v_now,
               dnc_marked_by_app_user_id = p_app_user_id,
               version = ct.version + 1
         where ct.contact_id = v_cycle.contact_id;
      end if;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'MOVE_TO_STOP_CARE',
        v_old_owner_id,
        null,
        p_app_user_id,
        pg_catalog.left(coalesce(v_eff_note, v_eff_reason), 500),
        pg_catalog.jsonb_build_object(
          'reason_code', v_eff_reason,
          'note', v_eff_note,
          'do_not_contact', v_mark_dnc,
          'was_proposed', (v_cycle.stop_care_proposed_at is not null),
          'proposed_by_app_user_id', v_cycle.stop_care_proposed_by_app_user_id
        ),
        v_now
      );

      v_processed := array_append(v_processed, v_cycle.care_cycle_id);

    elsif v_action = 'REJECT_STOP_CARE_PROPOSAL' then
      if v_cycle.queue_state <> 'ASSIGNED'
         or v_cycle.archived_to_stop_care
         or v_cycle.stop_care_proposed_at is null then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      update public.crm_care_cycles c
         set stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'REJECT_STOP_CARE_PROPOSAL',
        v_cycle.assigned_app_user_id,
        v_cycle.assigned_app_user_id,
        p_app_user_id,
        pg_catalog.left(coalesce(v_note, 'REJECT_STOP_CARE_PROPOSAL'), 500),
        pg_catalog.jsonb_build_object(
          'previous_reason_code', v_cycle.stop_care_proposed_reason_code,
          'proposed_by_app_user_id', v_cycle.stop_care_proposed_by_app_user_id
        ),
        v_now
      );

      v_processed := array_append(v_processed, v_cycle.care_cycle_id);

    else
      -- RESTORE_TO_POOL
      if not v_cycle.archived_to_stop_care then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      if exists (
        select 1
          from public.crm_care_cycles o
         where o.contact_id = v_cycle.contact_id
           and o.care_cycle_id <> v_cycle.care_cycle_id
           and o.queue_state in ('QUEUED', 'ASSIGNED')
      ) then
        v_skipped := array_append(v_skipped, v_cycle.care_cycle_id);
        continue;
      end if;

      update public.crm_care_cycles c
         set queue_state = 'QUEUED',
             stage = 'NEW',
             archived_to_stop_care = false,
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             assignment_origin = null,
             priority_reclaim_due_at = null,
             closed_at = null,
             close_reason_code = null,
             close_note = null,
             stop_care_at = null,
             stop_care_by_app_user_id = null,
             stop_care_reason_code = null,
             stop_care_note = null,
             stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             version = c.version + 1
       where c.care_cycle_id = v_cycle.care_cycle_id;

      update public.crm_contacts ct
         set do_not_contact = false,
             dnc_reason = null,
             dnc_marked_at = null,
             dnc_marked_by_app_user_id = null,
             version = ct.version + 1
       where ct.contact_id = v_cycle.contact_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_cycle.care_cycle_id,
        'RESTORE_FROM_STOP_CARE',
        null,
        null,
        p_app_user_id,
        pg_catalog.left(coalesce(v_note, 'RESTORE_TO_POOL'), 500),
        pg_catalog.jsonb_build_object(
          'previous_stop_care_reason_code', v_cycle.stop_care_reason_code
        ),
        v_now
      );

      v_processed := array_append(v_processed, v_cycle.care_cycle_id);
    end if;
  end loop;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'processed_count', coalesce(pg_catalog.array_length(v_processed, 1), 0),
      'processed_cycle_ids', pg_catalog.to_jsonb(v_processed),
      'skipped_count', coalesce(pg_catalog.array_length(v_skipped, 1), 0),
      'skipped_cycle_ids', pg_catalog.to_jsonb(v_skipped)
    )
  );
end;
$function$;

revoke all on function public.crm_manage_stop_care_v1(
  uuid, uuid, text, uuid[], text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_manage_stop_care_v1(
  uuid, uuid, text, uuid[], text, text, text
) to service_role;


-- SECTION 9: crm_cleanup_pool_by_standard_rules_v1
create or replace function public.crm_cleanup_pool_by_standard_rules_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_dry_run boolean default true,
  p_dispatch_residual_to_telesale boolean default true,
  p_archive_no_phone boolean default true,
  p_batch_limit integer default 500,
  p_idempotency_key text default null,
  p_pool_bucket text default 'ALL',
  p_source_channel text default null,
  p_offboarding_origin_kind text default null,
  p_project_id text default null,
  p_industrial_park_id uuid default null,
  p_min_off_days integer default null,
  p_search text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_branch_telesale_ids uuid[] := null;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'CLEANUP_POOL_STANDARD';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_pool_bucket text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_pool_bucket, 'ALL')));
  v_source_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_source_channel)), '');
  v_offboarding_origin_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(p_offboarding_origin_kind)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_search_digits text := nullif(pg_catalog.regexp_replace(coalesce(p_search, ''), '[^0-9]+', '', 'g'), '');
  v_policy public.crm_policy_settings%rowtype;
  v_active_telesale_count integer := 0;
  v_hash text;
  v_replayed jsonb;
  v_cycle public.crm_care_cycles%rowtype;
  v_has_phone boolean;
  v_recruiter_id uuid;
  v_brief_creator_uid uuid;
  v_proj_id text;
  v_target_user_id uuid;
  v_route_kind text;
  v_pm_batch_map jsonb := '{}'::jsonb;
  v_telesale_batch_map jsonb := '{}'::jsonb;

  v_total_matching integer := 0;
  v_to_original_recruiter_count integer := 0;
  v_to_vendor_pm_count integer := 0;
  v_to_web_pm_count integer := 0;
  v_to_telesale_count integer := 0;
  v_archive_no_phone_count integer := 0;
  v_skipped_no_phone_count integer := 0;
  v_remaining_queued_count integer := 0;
  v_remaining_actionable_count integer := 0;
  v_processed_count integer := 0;
  v_planned_count integer := 0;
  v_has_more boolean := false;

  v_plan_cycle_ids uuid[] := array[]::uuid[];
  v_plan_route_kinds text[] := array[]::text[];
  v_plan_user_ids uuid[] := array[]::uuid[];
  v_plan_project_ids text[] := array[]::text[];
  v_plan_recruiter_ids uuid[] := array[]::uuid[];
  v_idx integer;
  v_plan_cycle_id uuid;
  v_locked_cycle_id uuid;
  v_plan_route text;
  v_plan_user_id uuid;
  v_plan_project_id text;
  v_plan_recruiter_id uuid;
  v_reclaim_due_at timestamptz;
  v_result jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  if not coalesce((v_access->>'can_manage_crm')::boolean, false) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );

  if p_dry_run is null
     or p_dispatch_residual_to_telesale is null
     or p_archive_no_phone is null
     or p_batch_limit is null
     or p_batch_limit not between 1 and 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_pool_bucket not in ('ALL', 'GENERAL', 'VENDOR_OFFBOARDING') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_source_channel is not null
     and v_source_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_offboarding_origin_kind is not null
     and v_offboarding_origin_kind not in ('HRP_DIRECT', 'HRP_CTV', 'VENDOR') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_min_off_days is not null and p_min_off_days not between 0 and 3650 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if not p_dry_run then
    v_hash := public.crm__internal_hash_json(
      pg_catalog.jsonb_build_object(
        'dry_run', false,
        'dispatch_residual_to_telesale', p_dispatch_residual_to_telesale,
        'archive_no_phone', p_archive_no_phone,
        'batch_limit', p_batch_limit,
        'pool_bucket', v_pool_bucket,
        'source_channel', v_source_channel,
        'offboarding_origin_kind', v_offboarding_origin_kind,
        'project_id', v_project_id,
        'industrial_park_id', p_industrial_park_id,
        'min_off_days', p_min_off_days,
        'search', v_search_folded
      )
    );

    v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
    if v_replayed is not null then
      return v_replayed;
    end if;
  end if;

  select p.*
    into v_policy
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  select pg_catalog.count(*)::integer
    into v_active_telesale_count
    from public.direct_entry_app_users u
    join public.crm_agent_dispatch_weights w
      on w.app_user_id = u.app_user_id
   where u.enabled = true
     and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
     and w.is_telesale = true
     and w.auto_dispatch_enabled = true
     and w.allocation_weight > 0
             and (not v_is_branch_scoped or public.crm__internal_user_in_branches(u.app_user_id, v_managed_branch_ids))
     and (not v_is_branch_scoped or public.crm__internal_user_in_branches(u.app_user_id, v_managed_branch_ids));

  if v_is_branch_scoped then
    select coalesce(
      array(
        select distinct u.app_user_id
          from public.direct_entry_app_users u
          join public.crm_agent_dispatch_weights w
            on w.app_user_id = u.app_user_id
           and w.is_telesale = true
           and w.auto_dispatch_enabled = true
           and w.allocation_weight > 0
             and (not v_is_branch_scoped or public.crm__internal_user_in_branches(u.app_user_id, v_managed_branch_ids))
         where u.enabled = true
           and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
           and public.crm__internal_user_in_branches(u.app_user_id, v_managed_branch_ids)
         order by u.app_user_id asc
      ),
      array[]::uuid[]
    )
      into v_branch_telesale_ids;
  end if;

  if p_dry_run then
    -- Dry-run: scan ALL matching QUEUED rows with 0 DB writes and exact in-memory capacity tracking
    for v_cycle in
      select c.*
        from public.crm_care_cycles c
        join public.crm_contacts ct
          on ct.contact_id = c.contact_id
        left join public.worker_profiles wp
          on wp.worker_id = ct.worker_id
       where c.queue_state = 'QUEUED'
         and not c.archived_to_stop_care
         and (not v_is_branch_scoped or c.source_branch_id = any(v_managed_branch_ids))
         and (
           v_pool_bucket = 'ALL'
           or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
           or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
         )
         and (v_source_channel is null or c.latest_source_channel = v_source_channel)
         and (v_offboarding_origin_kind is null or c.offboarding_origin_kind = v_offboarding_origin_kind)
         and (
           v_project_id is null
           or c.target_project_id = v_project_id
           or c.offboarding_last_project_id = v_project_id
         )
         and (
           p_industrial_park_id is null
           or c.target_industrial_park_id = p_industrial_park_id
           or ct.desired_industrial_park_id = p_industrial_park_id
           or (
             c.target_project_id is not null
             and exists (
               select 1
                 from public.recruitment_project_briefs b
                where b.project_id = c.target_project_id
                  and b.industrial_park_id = p_industrial_park_id
             )
           )
           or (
             c.offboarding_last_project_id is not null
             and exists (
               select 1
                 from public.recruitment_project_briefs b
                where b.project_id = c.offboarding_last_project_id
                  and b.industrial_park_id = p_industrial_park_id
             )
           )
         )
         and (
           p_min_off_days is null
           or (
             c.offboarding_last_off_date is not null
             and c.offboarding_last_off_date <= v_auth_date - p_min_off_days
           )
         )
         and (
           v_search_folded is null
           or ct.full_name_folded like '%' || v_search_folded || '%'
           or (
             wp.worker_code is not null
             and pg_catalog.lower(wp.worker_code) like '%' || v_search_folded || '%'
           )
           or (
             c.offboarding_leave_reason is not null
             and public.crm__internal_fold_vietnamese(c.offboarding_leave_reason) like '%' || v_search_folded || '%'
           )
           or (
             c.offboarding_partner_name is not null
             and public.crm__internal_fold_vietnamese(c.offboarding_partner_name) like '%' || v_search_folded || '%'
           )
           or exists (
             select 1
               from public.crm_lead_sources ls
              where ls.care_cycle_id = c.care_cycle_id
                and ls.source_channel = 'OFFBOARDING'
                and public.crm__internal_fold_vietnamese(
                  coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name', '')
                ) like '%' || v_search_folded || '%'
           )
           or (
             v_search_digits is not null
             and pg_catalog.char_length(v_search_digits) >= 3
             and exists (
               select 1
                 from public.crm_contact_phones cp
                where cp.contact_id = ct.contact_id
                  and cp.active = true
                  and cp.phone_normalized like '%' || v_search_digits || '%'
             )
           )
         )
       order by c.reapplied_after_dnc desc,
                c.latest_source_at asc nulls last,
                c.created_at asc,
                c.care_cycle_id asc
    loop
      v_total_matching := v_total_matching + 1;
      v_route_kind := null;
      v_target_user_id := null;
      v_recruiter_id := null;
      v_proj_id := null;

      select exists (
        select 1
          from public.crm_contact_phones cp
         where cp.contact_id = v_cycle.contact_id
           and cp.active = true
      ) into v_has_phone;

      if not v_has_phone then
        if p_archive_no_phone then
          v_archive_no_phone_count := v_archive_no_phone_count + 1;
        else
          v_skipped_no_phone_count := v_skipped_no_phone_count + 1;
          v_remaining_queued_count := v_remaining_queued_count + 1;
        end if;
        continue;
      end if;

      if v_cycle.offboarding_origin_kind in ('HRP_DIRECT', 'HRP_CTV')
         and v_cycle.reclaimed_to_pool_count = 0 then
        select e.recruiter_id
          into v_recruiter_id
          from public.crm_lead_sources ls
          join public.direct_entries e
            on e.entry_id = ls.offboarding_entry_id
         where ls.care_cycle_id = v_cycle.care_cycle_id
           and ls.offboarding_entry_id is not null
         order by ls.captured_at desc, ls.lead_source_id desc
         limit 1;

        if v_recruiter_id is not null then
          v_target_user_id := public.crm__internal_resolve_offboarding_priority_recruiter(v_recruiter_id);
        end if;

        if v_target_user_id is not null then
          v_route_kind := 'ORIGINAL_RECRUITER';
          v_to_original_recruiter_count := v_to_original_recruiter_count + 1;
        end if;
      elsif v_cycle.offboarding_origin_kind = 'VENDOR'
         and v_cycle.reclaimed_to_pool_count = 0 then
        v_proj_id := coalesce(v_cycle.offboarding_last_project_id, v_cycle.target_project_id);
        v_target_user_id := public.crm__internal_resolve_vendor_offboarding_priority_pm(
          v_proj_id, null, v_pm_batch_map
        );
        if v_target_user_id is not null then
          v_pm_batch_map := v_pm_batch_map || pg_catalog.jsonb_build_object(
            v_target_user_id::text,
            coalesce((v_pm_batch_map->>(v_target_user_id::text))::integer, 0) + 1
          );
          v_route_kind := 'VENDOR_PM';
          v_to_vendor_pm_count := v_to_vendor_pm_count + 1;
        end if;
      elsif v_cycle.offboarding_origin_kind is null
         and coalesce(v_cycle.acquisition_source_channel, v_cycle.latest_source_channel) = 'WEB_PORTAL'
         and v_cycle.reclaimed_to_pool_count = 0
         and v_cycle.target_project_id is not null then
        v_brief_creator_uid := null;
        if v_cycle.target_brief_id is not null then
          select b.created_by_app_user_id
            into v_brief_creator_uid
            from public.recruitment_project_briefs b
           where b.brief_id = v_cycle.target_brief_id;
        end if;
        v_target_user_id := public.crm__internal_resolve_web_lead_priority_pm(
          v_cycle.target_project_id, v_brief_creator_uid
        );
        if v_target_user_id is not null then
          v_route_kind := 'WEB_PM';
          v_to_web_pm_count := v_to_web_pm_count + 1;
        end if;
      end if;

      if v_route_kind is null then
        if p_dispatch_residual_to_telesale then
          v_target_user_id := public.crm__internal_pick_weighted_agent(
            v_cycle.previous_assigned_app_user_id, null, v_telesale_batch_map
          );
          if v_target_user_id is not null
             and (v_cycle.previous_assigned_app_user_id is null
                  or v_target_user_id is distinct from v_cycle.previous_assigned_app_user_id) then
            v_telesale_batch_map := v_telesale_batch_map || pg_catalog.jsonb_build_object(
              v_target_user_id::text,
              coalesce((v_telesale_batch_map->>(v_target_user_id::text))::integer, 0) + 1
            );
            v_to_telesale_count := v_to_telesale_count + 1;
          else
            v_remaining_queued_count := v_remaining_queued_count + 1;
          end if;
        else
          v_remaining_queued_count := v_remaining_queued_count + 1;
        end if;
      end if;
    end loop;

    return pg_catalog.jsonb_build_object(
      'dry_run', true,
      'total_matching', v_total_matching,
      'processed_count', 0,
      'to_original_recruiter_count', v_to_original_recruiter_count,
      'to_vendor_pm_count', v_to_vendor_pm_count,
      'to_web_pm_count', v_to_web_pm_count,
      'to_telesale_count', v_to_telesale_count,
      'archive_no_phone_count', v_archive_no_phone_count,
      'skipped_no_phone_count', v_skipped_no_phone_count,
      'remaining_queued_count', v_remaining_queued_count,
      'remaining_actionable_count', (
        v_to_original_recruiter_count
        + v_to_vendor_pm_count
        + v_to_web_pm_count
        + v_to_telesale_count
        + v_archive_no_phone_count
      ),
      'has_more', (
        (
          v_to_original_recruiter_count
          + v_to_vendor_pm_count
          + v_to_web_pm_count
          + v_to_telesale_count
          + v_archive_no_phone_count
        ) > 0
      ),
      'active_telesale_count', v_active_telesale_count
    );
  end if;

  -- Execute Phase 1: read-only planning (NO table-wide FOR UPDATE lock).
  -- Plans up to p_batch_limit actionable rows and probes 1 extra actionable row
  -- (p_batch_limit + 1) to determine v_has_more in strict O(batch) time.
  for v_cycle in
    select c.*
      from public.crm_care_cycles c
      join public.crm_contacts ct
        on ct.contact_id = c.contact_id
      left join public.worker_profiles wp
        on wp.worker_id = ct.worker_id
     where c.queue_state = 'QUEUED'
       and not c.archived_to_stop_care
       and (not v_is_branch_scoped or c.source_branch_id = any(v_managed_branch_ids))
       and (
         v_pool_bucket = 'ALL'
         or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
         or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
       )
       and (v_source_channel is null or c.latest_source_channel = v_source_channel)
       and (v_offboarding_origin_kind is null or c.offboarding_origin_kind = v_offboarding_origin_kind)
       and (
         v_project_id is null
         or c.target_project_id = v_project_id
         or c.offboarding_last_project_id = v_project_id
       )
       and (
         p_industrial_park_id is null
         or c.target_industrial_park_id = p_industrial_park_id
         or ct.desired_industrial_park_id = p_industrial_park_id
         or (
           c.target_project_id is not null
           and exists (
             select 1
               from public.recruitment_project_briefs b
              where b.project_id = c.target_project_id
                and b.industrial_park_id = p_industrial_park_id
           )
         )
         or (
           c.offboarding_last_project_id is not null
           and exists (
             select 1
               from public.recruitment_project_briefs b
              where b.project_id = c.offboarding_last_project_id
                and b.industrial_park_id = p_industrial_park_id
           )
         )
       )
       and (
         p_min_off_days is null
         or (
           c.offboarding_last_off_date is not null
           and c.offboarding_last_off_date <= v_auth_date - p_min_off_days
         )
       )
       and (
         v_search_folded is null
         or ct.full_name_folded like '%' || v_search_folded || '%'
         or (
           wp.worker_code is not null
           and pg_catalog.lower(wp.worker_code) like '%' || v_search_folded || '%'
         )
         or (
           c.offboarding_leave_reason is not null
           and public.crm__internal_fold_vietnamese(c.offboarding_leave_reason) like '%' || v_search_folded || '%'
         )
         or (
           c.offboarding_partner_name is not null
           and public.crm__internal_fold_vietnamese(c.offboarding_partner_name) like '%' || v_search_folded || '%'
         )
         or exists (
           select 1
             from public.crm_lead_sources ls
            where ls.care_cycle_id = c.care_cycle_id
              and ls.source_channel = 'OFFBOARDING'
              and public.crm__internal_fold_vietnamese(
                coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name', '')
              ) like '%' || v_search_folded || '%'
         )
         or (
           v_search_digits is not null
           and pg_catalog.char_length(v_search_digits) >= 3
           and exists (
             select 1
               from public.crm_contact_phones cp
              where cp.contact_id = ct.contact_id
                and cp.active = true
                and cp.phone_normalized like '%' || v_search_digits || '%'
           )
         )
       )
     order by c.reapplied_after_dnc desc,
              c.latest_source_at asc nulls last,
              c.created_at asc,
              c.care_cycle_id asc
  loop
    v_route_kind := null;
    v_target_user_id := null;
    v_recruiter_id := null;
    v_brief_creator_uid := null;
    v_proj_id := null;

    select exists (
      select 1
        from public.crm_contact_phones cp
       where cp.contact_id = v_cycle.contact_id
         and cp.active = true
    ) into v_has_phone;

    if not v_has_phone then
      if p_archive_no_phone then
        v_route_kind := 'ARCHIVE_NO_PHONE';
      else
        if v_planned_count < p_batch_limit then
          v_skipped_no_phone_count := v_skipped_no_phone_count + 1;
        end if;
        continue;
      end if;
    else
      if v_cycle.offboarding_origin_kind in ('HRP_DIRECT', 'HRP_CTV')
         and v_cycle.reclaimed_to_pool_count = 0 then
        select e.recruiter_id
          into v_recruiter_id
          from public.crm_lead_sources ls
          join public.direct_entries e
            on e.entry_id = ls.offboarding_entry_id
         where ls.care_cycle_id = v_cycle.care_cycle_id
           and ls.offboarding_entry_id is not null
         order by ls.captured_at desc, ls.lead_source_id desc
         limit 1;

        if v_recruiter_id is not null then
          v_target_user_id := public.crm__internal_resolve_offboarding_priority_recruiter(v_recruiter_id);
        end if;

        if v_target_user_id is not null then
          v_route_kind := 'ORIGINAL_RECRUITER';
        end if;
      elsif v_cycle.offboarding_origin_kind = 'VENDOR'
         and v_cycle.reclaimed_to_pool_count = 0 then
        v_proj_id := coalesce(v_cycle.offboarding_last_project_id, v_cycle.target_project_id);
        v_target_user_id := public.crm__internal_resolve_vendor_offboarding_priority_pm(
          v_proj_id, null, v_pm_batch_map
        );
        if v_target_user_id is not null then
          v_route_kind := 'VENDOR_PM';
        end if;
      elsif v_cycle.offboarding_origin_kind is null
         and coalesce(v_cycle.acquisition_source_channel, v_cycle.latest_source_channel) = 'WEB_PORTAL'
         and v_cycle.reclaimed_to_pool_count = 0
         and v_cycle.target_project_id is not null then
        v_proj_id := v_cycle.target_project_id;
        if v_cycle.target_brief_id is not null then
          select b.created_by_app_user_id
            into v_brief_creator_uid
            from public.recruitment_project_briefs b
           where b.brief_id = v_cycle.target_brief_id;
        end if;
        v_target_user_id := public.crm__internal_resolve_web_lead_priority_pm(
          v_proj_id, v_brief_creator_uid
        );
        if v_target_user_id is not null then
          v_route_kind := 'WEB_PM';
        end if;
      end if;

      if v_route_kind is null and p_dispatch_residual_to_telesale then
        v_target_user_id := public.crm__internal_pick_weighted_agent(
          v_cycle.previous_assigned_app_user_id, null, v_telesale_batch_map
        );
        if v_target_user_id is not null
           and (v_cycle.previous_assigned_app_user_id is null
                or v_target_user_id is distinct from v_cycle.previous_assigned_app_user_id) then
          v_route_kind := 'TELESALE';
        end if;
      end if;
    end if;

    if v_route_kind is not null then
      if v_planned_count >= p_batch_limit then
        -- Found actionable row #(p_batch_limit + 1): stop immediately with v_has_more = true
        v_has_more := true;
        exit;
      end if;

      if v_route_kind = 'VENDOR_PM' then
        v_pm_batch_map := v_pm_batch_map || pg_catalog.jsonb_build_object(
          v_target_user_id::text,
          coalesce((v_pm_batch_map->>(v_target_user_id::text))::integer, 0) + 1
        );
      elsif v_route_kind = 'TELESALE' then
        v_telesale_batch_map := v_telesale_batch_map || pg_catalog.jsonb_build_object(
          v_target_user_id::text,
          coalesce((v_telesale_batch_map->>(v_target_user_id::text))::integer, 0) + 1
        );
      end if;

      v_plan_cycle_ids := array_append(v_plan_cycle_ids, v_cycle.care_cycle_id);
      v_plan_route_kinds := array_append(v_plan_route_kinds, v_route_kind);
      v_plan_user_ids := array_append(v_plan_user_ids, v_target_user_id);
      v_plan_project_ids := array_append(v_plan_project_ids, v_proj_id);
      v_plan_recruiter_ids := array_append(v_plan_recruiter_ids, v_recruiter_id);
      v_planned_count := v_planned_count + 1;
    end if;
  end loop;

  -- Execute Phase 2: lock ONLY the <= p_batch_limit planned rows via per-row FOR UPDATE SKIP LOCKED
  for v_idx in 1..v_planned_count loop
    v_plan_cycle_id := v_plan_cycle_ids[v_idx];
    v_plan_route := v_plan_route_kinds[v_idx];
    v_plan_user_id := v_plan_user_ids[v_idx];
    v_plan_project_id := v_plan_project_ids[v_idx];
    v_plan_recruiter_id := v_plan_recruiter_ids[v_idx];

    select c.care_cycle_id
      into v_locked_cycle_id
      from public.crm_care_cycles c
     where c.care_cycle_id = v_plan_cycle_id
       and c.queue_state = 'QUEUED'
       and not c.archived_to_stop_care
     for update skip locked;

    if not found then
      continue;
    end if;

    if v_plan_route = 'ARCHIVE_NO_PHONE' then
      -- Move to Stop Care WITHOUT setting crm_contacts.do_not_contact so future phone leads reopen cleanly
      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CLOSED_NO_CONVERT',
             archived_to_stop_care = true,
             assigned_app_user_id = null,
             assigned_person_id = null,
             assigned_at = null,
             assignment_origin = null,
             priority_reclaim_due_at = null,
             next_action_due_at = null,
             closed_at = v_now,
             close_reason_code = 'UNREACHABLE_OR_WRONG_NUMBER',
             close_note = 'Tự động dọn Kho Lead: hồ sơ thiếu SĐT',
             stop_care_at = v_now,
             stop_care_by_app_user_id = p_app_user_id,
             stop_care_reason_code = 'UNREACHABLE_OR_WRONG_NUMBER',
             stop_care_note = 'Tự động dọn Kho Lead: hồ sơ thiếu SĐT',
             stop_care_proposed_at = null,
             stop_care_proposed_by_app_user_id = null,
             stop_care_proposed_reason_code = null,
             stop_care_proposed_note = null,
             version = c.version + 1
       where c.care_cycle_id = v_plan_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_plan_cycle_id,
        'MOVE_TO_STOP_CARE',
        null,
        null,
        p_app_user_id,
        'STANDARD_RULE_CLEANUP_NO_PHONE',
        pg_catalog.jsonb_build_object(
          'reason_code', 'UNREACHABLE_OR_WRONG_NUMBER',
          'do_not_contact', false,
          'cleanup_standard', true
        ),
        v_now
      );

      v_archive_no_phone_count := v_archive_no_phone_count + 1;
      v_processed_count := v_processed_count + 1;

    elsif v_plan_route = 'ORIGINAL_RECRUITER' then
      v_reclaim_due_at := v_now + pg_catalog.make_interval(days => v_policy.recruiter_offboarding_priority_days);

      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             assigned_app_user_id = v_plan_user_id,
             assigned_person_id = public.crm__internal_resolve_active_person_id(v_plan_user_id),
             assigned_at = v_now,
             assignment_origin = 'PRIORITY_OFFBOARDING_RECRUITER',
             priority_reclaim_due_at = v_reclaim_due_at,
             version = c.version + 1
       where c.care_cycle_id = v_plan_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_plan_cycle_id,
        'MANUAL_ASSIGN',
        null,
        v_plan_user_id,
        p_app_user_id,
        'STANDARD_RULE_CLEANUP_RECRUITER',
        pg_catalog.jsonb_build_object(
          'recruiter_id', v_plan_recruiter_id,
          'priority_days', v_policy.recruiter_offboarding_priority_days,
          'assignment_origin', 'PRIORITY_OFFBOARDING_RECRUITER'
        ),
        v_now
      );

      v_to_original_recruiter_count := v_to_original_recruiter_count + 1;
      v_processed_count := v_processed_count + 1;

    elsif v_plan_route = 'VENDOR_PM' then
      v_reclaim_due_at := v_now + pg_catalog.make_interval(days => v_policy.vendor_offboarding_pm_priority_days);

      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             assigned_app_user_id = v_plan_user_id,
             assigned_person_id = public.crm__internal_resolve_active_person_id(v_plan_user_id),
             assigned_at = v_now,
             assignment_origin = 'PRIORITY_OFFBOARDING_VENDOR_PM',
             priority_reclaim_due_at = v_reclaim_due_at,
             version = c.version + 1
       where c.care_cycle_id = v_plan_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_plan_cycle_id,
        'MANUAL_ASSIGN',
        null,
        v_plan_user_id,
        p_app_user_id,
        'STANDARD_RULE_CLEANUP_VENDOR_PM',
        pg_catalog.jsonb_build_object(
          'project_id', v_plan_project_id,
          'priority_days', v_policy.vendor_offboarding_pm_priority_days,
          'assignment_origin', 'PRIORITY_OFFBOARDING_VENDOR_PM'
        ),
        v_now
      );

      v_to_vendor_pm_count := v_to_vendor_pm_count + 1;
      v_processed_count := v_processed_count + 1;

    elsif v_plan_route = 'WEB_PM' then
      v_reclaim_due_at := v_now + pg_catalog.make_interval(days => v_policy.web_lead_pm_priority_days);

      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             assigned_app_user_id = v_plan_user_id,
             assigned_person_id = public.crm__internal_resolve_active_person_id(v_plan_user_id),
             assigned_at = v_now,
             assignment_origin = 'PRIORITY_WEB_PROJECT_PM',
             priority_reclaim_due_at = v_reclaim_due_at,
             version = c.version + 1
       where c.care_cycle_id = v_plan_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_plan_cycle_id,
        'MANUAL_ASSIGN',
        null,
        v_plan_user_id,
        p_app_user_id,
        'STANDARD_RULE_CLEANUP_WEB_PM',
        pg_catalog.jsonb_build_object(
          'project_id', v_plan_project_id,
          'priority_days', v_policy.web_lead_pm_priority_days,
          'assignment_origin', 'PRIORITY_WEB_PROJECT_PM'
        ),
        v_now
      );

      v_to_web_pm_count := v_to_web_pm_count + 1;
      v_processed_count := v_processed_count + 1;

    elsif v_plan_route = 'TELESALE' then
      update public.crm_care_cycles c
         set queue_state = 'ASSIGNED',
             assigned_app_user_id = v_plan_user_id,
             assigned_person_id = public.crm__internal_resolve_active_person_id(v_plan_user_id),
             assigned_at = v_now,
             assignment_origin = 'WEIGHTED_AUTO_DISPATCH',
             priority_reclaim_due_at = null,
             version = c.version + 1
       where c.care_cycle_id = v_plan_cycle_id;

      insert into public.crm_assignment_events (
        care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
        actor_app_user_id, reason, metadata, created_at
      ) values (
        v_plan_cycle_id,
        'WEIGHTED_AUTO_ASSIGN',
        null,
        v_plan_user_id,
        p_app_user_id,
        'STANDARD_RULE_CLEANUP_TELESALE',
        pg_catalog.jsonb_build_object('cleanup_standard', true),
        v_now
      );

      v_to_telesale_count := v_to_telesale_count + 1;
      v_processed_count := v_processed_count + 1;
    end if;
  end loop;

  -- Execute Phase 3: single lightweight COUNT(*) for remaining_queued_count.
  -- v_has_more was already determined in O(batch) via Phase 1's (p_batch_limit + 1) lookahead.
  select pg_catalog.count(*)::integer
    into v_remaining_queued_count
    from public.crm_care_cycles c
    join public.crm_contacts ct
      on ct.contact_id = c.contact_id
    left join public.worker_profiles wp
      on wp.worker_id = ct.worker_id
   where c.queue_state = 'QUEUED'
     and not c.archived_to_stop_care
     and (not v_is_branch_scoped or c.source_branch_id = any(v_managed_branch_ids))
     and (
       v_pool_bucket = 'ALL'
       or (v_pool_bucket = 'VENDOR_OFFBOARDING' and c.offboarding_origin_kind = 'VENDOR')
       or (v_pool_bucket = 'GENERAL' and c.offboarding_origin_kind is distinct from 'VENDOR')
     )
     and (v_source_channel is null or c.latest_source_channel = v_source_channel)
     and (v_offboarding_origin_kind is null or c.offboarding_origin_kind = v_offboarding_origin_kind)
     and (
       v_project_id is null
       or c.target_project_id = v_project_id
       or c.offboarding_last_project_id = v_project_id
     )
     and (
       p_industrial_park_id is null
       or c.target_industrial_park_id = p_industrial_park_id
       or ct.desired_industrial_park_id = p_industrial_park_id
       or (
         c.target_project_id is not null
         and exists (
           select 1
             from public.recruitment_project_briefs b
            where b.project_id = c.target_project_id
              and b.industrial_park_id = p_industrial_park_id
         )
       )
       or (
         c.offboarding_last_project_id is not null
         and exists (
           select 1
             from public.recruitment_project_briefs b
            where b.project_id = c.offboarding_last_project_id
              and b.industrial_park_id = p_industrial_park_id
         )
       )
     )
     and (
       p_min_off_days is null
       or (
         c.offboarding_last_off_date is not null
         and c.offboarding_last_off_date <= v_auth_date - p_min_off_days
       )
     )
     and (
       v_search_folded is null
       or ct.full_name_folded like '%' || v_search_folded || '%'
       or (
         wp.worker_code is not null
         and pg_catalog.lower(wp.worker_code) like '%' || v_search_folded || '%'
       )
       or (
         c.offboarding_leave_reason is not null
         and public.crm__internal_fold_vietnamese(c.offboarding_leave_reason) like '%' || v_search_folded || '%'
       )
       or (
         c.offboarding_partner_name is not null
         and public.crm__internal_fold_vietnamese(c.offboarding_partner_name) like '%' || v_search_folded || '%'
       )
       or exists (
         select 1
           from public.crm_lead_sources ls
          where ls.care_cycle_id = c.care_cycle_id
            and ls.source_channel = 'OFFBOARDING'
            and public.crm__internal_fold_vietnamese(
              coalesce(ls.raw_context->>'vendor_name', ls.raw_context->>'collaborator_name', '')
            ) like '%' || v_search_folded || '%'
       )
       or (
         v_search_digits is not null
         and pg_catalog.char_length(v_search_digits) >= 3
         and exists (
           select 1
             from public.crm_contact_phones cp
            where cp.contact_id = ct.contact_id
              and cp.active = true
              and cp.phone_normalized like '%' || v_search_digits || '%'
         )
       )
     );

  v_has_more := (v_has_more and v_remaining_queued_count > 0);
  v_remaining_actionable_count := case when v_has_more then v_remaining_queued_count else 0 end;

  v_result := pg_catalog.jsonb_build_object(
    'dry_run', false,
    'total_matching', v_processed_count + v_remaining_queued_count,
    'processed_count', v_processed_count,
    'to_original_recruiter_count', v_to_original_recruiter_count,
    'to_vendor_pm_count', v_to_vendor_pm_count,
    'to_web_pm_count', v_to_web_pm_count,
    'to_telesale_count', v_to_telesale_count,
    'archive_no_phone_count', v_archive_no_phone_count,
    'skipped_no_phone_count', v_skipped_no_phone_count,
    'remaining_queued_count', v_remaining_queued_count,
    'remaining_actionable_count', v_remaining_actionable_count,
    'has_more', v_has_more,
    'active_telesale_count', v_active_telesale_count
  );

  return public.crm__internal_idem_save(v_scope, v_op, p_idempotency_key, v_hash, v_result);
end;
$function$;

revoke all on function public.crm_cleanup_pool_by_standard_rules_v1(
  uuid, uuid, boolean, boolean, boolean, integer, text, text, text, text, text, uuid, integer, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_cleanup_pool_by_standard_rules_v1(
  uuid, uuid, boolean, boolean, boolean, integer, text, text, text, text, text, uuid, integer, text
) to service_role;


-- SECTION 10: crm_audit_returned_to_work_leads_v1
create or replace function public.crm_audit_returned_to_work_leads_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_dry_run boolean default true,
  p_include_common_pool boolean default true,
  p_include_vendor_pool boolean default true,
  p_include_assigned_unworked boolean default true,
  p_include_assigned_worked boolean default false,
  p_include_phone_match boolean default false,
  p_batch_limit integer default 500,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'AUDIT_RETURNED_TO_WORK_LEADS';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_hash text;
  v_replayed jsonb;
  v_rec record;
  v_locked_id uuid;
  v_close_note text;
  v_worker_label text;
  v_notif_title text;
  v_notif_body text;
  v_notif_key text;

  v_common_pool_count integer := 0;
  v_vendor_pool_count integer := 0;
  v_assigned_unworked_count integer := 0;
  v_assigned_worked_count integer := 0;
  v_worker_id_match_count integer := 0;
  v_phone_match_count integer := 0;
  v_total_detected_count integer := 0;
  v_total_selected_count integer := 0;
  v_preview_items jsonb := '[]'::jsonb;

  v_closed_count integer := 0;
  v_closed_common_pool integer := 0;
  v_closed_vendor_pool integer := 0;
  v_closed_assigned_unworked integer := 0;
  v_closed_assigned_worked integer := 0;
  v_remaining_selected_count integer := 0;
  v_has_more boolean := false;
  v_result jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  if not coalesce((v_access->>'can_manage_crm')::boolean, false) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );

  if p_dry_run is null
     or p_include_common_pool is null
     or p_include_vendor_pool is null
     or p_include_assigned_unworked is null
     or p_include_assigned_worked is null
     or p_include_phone_match is null
     or p_batch_limit is null
     or p_batch_limit not between 1 and 500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if not p_dry_run then
    v_hash := public.crm__internal_hash_json(
      pg_catalog.jsonb_build_object(
        'dry_run', false,
        'include_common_pool', p_include_common_pool,
        'include_vendor_pool', p_include_vendor_pool,
        'include_assigned_unworked', p_include_assigned_unworked,
        'include_assigned_worked', p_include_assigned_worked,
        'include_phone_match', p_include_phone_match,
        'batch_limit', p_batch_limit
      )
    );

    v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
    if v_replayed is not null then
      return v_replayed;
    end if;
  end if;

  create temporary table if not exists pg_temp._crm_rtw_matches (
    care_cycle_id uuid primary key,
    contact_id uuid not null,
    full_name text not null,
    worker_code text,
    bucket text not null,
    match_kind text not null,
    queue_state text not null,
    stage text not null,
    latest_source_channel text,
    assigned_app_user_id uuid,
    assigned_display_name text,
    on_entry_id uuid not null,
    on_employee_code text not null,
    on_project_id text not null,
    on_project_name text not null,
    on_first_work_date date,
    lead_created_at timestamptz not null
  ) on commit drop;

  truncate table pg_temp._crm_rtw_matches;

  with active_on_entries as materialized (
    select distinct on (public.crm__internal_resolve_root_worker_id(e.worker_id))
      public.crm__internal_resolve_root_worker_id(e.worker_id) as root_worker_id,
      e.entry_id as on_entry_id,
      e.employee_code as on_employee_code,
      e.project_id as on_project_id,
      coalesce(nullif(pg_catalog.btrim(prj.display_name), ''), e.project_id) as on_project_name,
      e.first_work_date as on_first_work_date,
      wp.worker_code,
      public.crm__internal_normalize_phone(wp.phone) as wp_phone_norm
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
     and s.state = 'SUBMITTED'
    left join public.worker_profiles wp
      on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
    left join public.direct_entry_projects prj
      on prj.project_id = e.project_id
    where e.voided_at is null
      and e.deleted_at is null
      and e.loan_rejected_at is null
      and e.intake_confirmation_status = 'CONFIRMED'
      and e.worker_id is not null
      and public.crm__internal_entry_latest_status(e.entry_id) = 'ON'
    order by public.crm__internal_resolve_root_worker_id(e.worker_id), e.created_at desc, e.entry_id desc
  ),
  active_on_family as (
    select
      a.root_worker_id as match_worker_id,
      a.on_entry_id,
      a.on_employee_code,
      a.on_project_id,
      a.on_project_name,
      a.on_first_work_date,
      a.worker_code
    from active_on_entries a
    union all
    select
      wp.worker_id as match_worker_id,
      a.on_entry_id,
      a.on_employee_code,
      a.on_project_id,
      a.on_project_name,
      a.on_first_work_date,
      coalesce(a.worker_code, wp.worker_code) as worker_code
    from public.worker_profiles wp
    join active_on_entries a
      on wp.merged_into_worker_id = a.root_worker_id
  ),
  active_on_phones as (
    select distinct on (a.wp_phone_norm)
      a.wp_phone_norm,
      a.on_entry_id,
      a.on_employee_code,
      a.on_project_id,
      a.on_project_name,
      a.on_first_work_date,
      a.worker_code
    from active_on_entries a
    where p_include_phone_match
      and a.wp_phone_norm is not null
    order by a.wp_phone_norm, a.on_first_work_date desc nulls last, a.on_entry_id desc
  ),
  raw_matches as (
    select
      c.care_cycle_id,
      c.contact_id,
      ct.full_name,
      coalesce(af.worker_code, wp_ct.worker_code) as worker_code,
      case
        when c.queue_state = 'QUEUED' and c.offboarding_origin_kind = 'VENDOR' then 'VENDOR_POOL'
        when c.queue_state = 'QUEUED' then 'COMMON_POOL'
        when c.stage = 'NEW' and c.first_attempt_at is null then 'ASSIGNED_UNWORKED'
        else 'ASSIGNED_WORKED'
      end as bucket,
      'WORKER_ID'::text as match_kind,
      1 as match_priority,
      c.queue_state,
      c.stage,
      c.latest_source_channel,
      c.assigned_app_user_id,
      au.display_name as assigned_display_name,
      af.on_entry_id,
      af.on_employee_code,
      af.on_project_id,
      af.on_project_name,
      af.on_first_work_date,
      c.created_at as lead_created_at
    from public.crm_care_cycles c
    join public.crm_contacts ct
      on ct.contact_id = c.contact_id
    join active_on_family af
      on af.match_worker_id = ct.worker_id
    left join public.worker_profiles wp_ct
      on wp_ct.worker_id = ct.worker_id
    left join public.direct_entry_app_users au
      on au.app_user_id = c.assigned_app_user_id
    where c.queue_state in ('QUEUED', 'ASSIGNED')
      and not c.archived_to_stop_care
      and (not v_is_branch_scoped or c.source_branch_id = any(v_managed_branch_ids))
      and c.stage not in ('PENDING_INTAKE', 'CONVERTED', 'CLOSED_NO_CONVERT')
      and not exists (
        select 1
          from public.crm_conversions cv
         where cv.care_cycle_id = c.care_cycle_id
           and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
      )

    union all

    select
      c.care_cycle_id,
      c.contact_id,
      ct.full_name,
      ap.worker_code,
      case
        when c.queue_state = 'QUEUED' and c.offboarding_origin_kind = 'VENDOR' then 'VENDOR_POOL'
        when c.queue_state = 'QUEUED' then 'COMMON_POOL'
        when c.stage = 'NEW' and c.first_attempt_at is null then 'ASSIGNED_UNWORKED'
        else 'ASSIGNED_WORKED'
      end as bucket,
      'PHONE'::text as match_kind,
      2 as match_priority,
      c.queue_state,
      c.stage,
      c.latest_source_channel,
      c.assigned_app_user_id,
      au.display_name as assigned_display_name,
      ap.on_entry_id,
      ap.on_employee_code,
      ap.on_project_id,
      ap.on_project_name,
      ap.on_first_work_date,
      c.created_at as lead_created_at
    from public.crm_care_cycles c
    join public.crm_contacts ct
      on ct.contact_id = c.contact_id
    join public.crm_contact_phones cp
      on cp.contact_id = ct.contact_id
     and cp.active = true
     and cp.is_shared_phone = false
    join active_on_phones ap
      on ap.wp_phone_norm = cp.phone_normalized
    left join public.direct_entry_app_users au
      on au.app_user_id = c.assigned_app_user_id
    where p_include_phone_match
      and ct.worker_id is null
      and c.queue_state in ('QUEUED', 'ASSIGNED')
      and not c.archived_to_stop_care
      and (not v_is_branch_scoped or c.source_branch_id = any(v_managed_branch_ids))
      and c.stage not in ('PENDING_INTAKE', 'CONVERTED', 'CLOSED_NO_CONVERT')
      and not exists (
        select 1
          from public.crm_conversions cv
         where cv.care_cycle_id = c.care_cycle_id
           and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
      )
  )
  insert into pg_temp._crm_rtw_matches (
    care_cycle_id, contact_id, full_name, worker_code, bucket, match_kind,
    queue_state, stage, latest_source_channel, assigned_app_user_id, assigned_display_name,
    on_entry_id, on_employee_code, on_project_id, on_project_name, on_first_work_date, lead_created_at
  )
  select distinct on (rm.care_cycle_id)
    rm.care_cycle_id, rm.contact_id, rm.full_name, rm.worker_code, rm.bucket, rm.match_kind,
    rm.queue_state, rm.stage, rm.latest_source_channel, rm.assigned_app_user_id, rm.assigned_display_name,
    rm.on_entry_id, rm.on_employee_code, rm.on_project_id, rm.on_project_name, rm.on_first_work_date, rm.lead_created_at
  from raw_matches rm
  order by rm.care_cycle_id, rm.match_priority asc, rm.on_first_work_date desc nulls last;

  select
    pg_catalog.count(*) filter (where m.bucket = 'COMMON_POOL')::integer,
    pg_catalog.count(*) filter (where m.bucket = 'VENDOR_POOL')::integer,
    pg_catalog.count(*) filter (where m.bucket = 'ASSIGNED_UNWORKED')::integer,
    pg_catalog.count(*) filter (where m.bucket = 'ASSIGNED_WORKED')::integer,
    pg_catalog.count(*) filter (where m.match_kind = 'WORKER_ID')::integer,
    pg_catalog.count(*) filter (where m.match_kind = 'PHONE')::integer,
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) filter (
      where (p_include_common_pool and m.bucket = 'COMMON_POOL')
         or (p_include_vendor_pool and m.bucket = 'VENDOR_POOL')
         or (p_include_assigned_unworked and m.bucket = 'ASSIGNED_UNWORKED')
         or (p_include_assigned_worked and m.bucket = 'ASSIGNED_WORKED')
    )::integer
  into
    v_common_pool_count,
    v_vendor_pool_count,
    v_assigned_unworked_count,
    v_assigned_worked_count,
    v_worker_id_match_count,
    v_phone_match_count,
    v_total_detected_count,
    v_total_selected_count
  from pg_temp._crm_rtw_matches m;

  if p_dry_run then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'care_cycle_id', s.care_cycle_id,
          'contact_id', s.contact_id,
          'full_name', s.full_name,
          'worker_code', s.worker_code,
          'bucket', s.bucket,
          'match_kind', s.match_kind,
          'queue_state', s.queue_state,
          'stage', s.stage,
          'latest_source_channel', s.latest_source_channel,
          'assigned_display_name', s.assigned_display_name,
          'on_project_id', s.on_project_id,
          'on_project_name', s.on_project_name,
          'on_employee_code', s.on_employee_code,
          'on_first_work_date', s.on_first_work_date,
          'lead_created_at', public.crm__internal_iso_utc(s.lead_created_at)
        )
      ),
      '[]'::jsonb
    )
    into v_preview_items
    from (
      select m.*
        from pg_temp._crm_rtw_matches m
       where (p_include_common_pool and m.bucket = 'COMMON_POOL')
          or (p_include_vendor_pool and m.bucket = 'VENDOR_POOL')
          or (p_include_assigned_unworked and m.bucket = 'ASSIGNED_UNWORKED')
          or (p_include_assigned_worked and m.bucket = 'ASSIGNED_WORKED')
       order by m.lead_created_at desc, m.care_cycle_id asc
       limit 50
    ) s;

    return pg_catalog.jsonb_build_object(
      'dry_run', true,
      'total_detected_count', v_total_detected_count,
      'total_selected_count', v_total_selected_count,
      'common_pool_count', v_common_pool_count,
      'vendor_pool_count', v_vendor_pool_count,
      'assigned_unworked_count', v_assigned_unworked_count,
      'assigned_worked_count', v_assigned_worked_count,
      'worker_id_match_count', v_worker_id_match_count,
      'phone_match_count', v_phone_match_count,
      'closed_count', 0,
      'closed_common_pool_count', 0,
      'closed_vendor_pool_count', 0,
      'closed_assigned_unworked_count', 0,
      'closed_assigned_worked_count', 0,
      'remaining_selected_count', v_total_selected_count,
      'has_more', v_total_selected_count > p_batch_limit,
      'preview_items', v_preview_items
    );
  end if;

  for v_rec in
    select m.*
      from pg_temp._crm_rtw_matches m
     where (p_include_common_pool and m.bucket = 'COMMON_POOL')
        or (p_include_vendor_pool and m.bucket = 'VENDOR_POOL')
        or (p_include_assigned_unworked and m.bucket = 'ASSIGNED_UNWORKED')
        or (p_include_assigned_worked and m.bucket = 'ASSIGNED_WORKED')
     order by m.lead_created_at desc, m.care_cycle_id asc
     limit p_batch_limit
  loop
    select c.care_cycle_id
      into v_locked_id
      from public.crm_care_cycles c
     where c.care_cycle_id = v_rec.care_cycle_id
       and c.queue_state in ('QUEUED', 'ASSIGNED')
       and not c.archived_to_stop_care
       and (not v_is_branch_scoped or c.source_branch_id = any(v_managed_branch_ids))
       and c.stage not in ('PENDING_INTAKE', 'CONVERTED', 'CLOSED_NO_CONVERT')
       and not exists (
         select 1
           from public.crm_conversions cv
          where cv.care_cycle_id = c.care_cycle_id
            and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
       )
     for update skip locked;

    if v_locked_id is null then
      continue;
    end if;

    v_close_note := pg_catalog.left(
      'Rà soát thủ công: NLĐ đã đi làm lại tại '
      || v_rec.on_project_name || ' (' || v_rec.on_employee_code || ')',
      1000
    );

    update public.crm_care_cycles c
       set queue_state = 'CLOSED',
           stage = 'CLOSED_NO_CONVERT',
           next_action_due_at = null,
           priority_reclaim_due_at = null,
           stop_care_proposed_at = null,
           stop_care_proposed_by_app_user_id = null,
           stop_care_proposed_reason_code = null,
           stop_care_proposed_note = null,
           closed_at = coalesce(c.closed_at, v_now),
           close_reason_code = 'WORKER_RETURNED_TO_WORK',
           close_note = v_close_note,
           version = c.version + 1
     where c.care_cycle_id = v_locked_id;

    insert into public.crm_assignment_events (
      care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
      actor_app_user_id, reason, metadata, created_at
    ) values (
      v_locked_id,
      'CLOSE_RETURNED_TO_WORK',
      v_rec.assigned_app_user_id,
      null,
      p_app_user_id,
      pg_catalog.left(v_close_note, 500),
      pg_catalog.jsonb_build_object(
        'manual_audit', true,
        'bucket', v_rec.bucket,
        'match_kind', v_rec.match_kind,
        'entry_id', v_rec.on_entry_id,
        'employee_code', v_rec.on_employee_code,
        'project_id', v_rec.on_project_id,
        'project_name', v_rec.on_project_name,
        'previous_queue_state', v_rec.queue_state,
        'previous_stage', v_rec.stage
      ),
      v_now
    );

    if v_rec.assigned_app_user_id is not null
       and exists (
         select 1
           from public.direct_entry_app_users ru
          where ru.app_user_id = v_rec.assigned_app_user_id
            and ru.enabled = true
            and not public.direct_entry_authz__internal_is_external_account(ru.app_user_id)
            and not public.crm__internal_is_bod_viewer_only(ru.app_user_id)
       ) then
      v_worker_label := v_rec.full_name
        || case when v_rec.worker_code is not null then ' (' || v_rec.worker_code || ')' else '' end;
      v_notif_title := pg_catalog.left(
        'Hồ sơ CRM đã đóng qua rà soát NLĐ đi làm lại: ' || v_worker_label,
        300
      );
      v_notif_body := pg_catalog.left(
        'NLĐ ' || v_worker_label
        || ' đã đi làm lại (ON) tại dự án ' || v_rec.on_project_name
        || ' (mã đợt ' || v_rec.on_employee_code
        || '). Quản lý đã rà soát và đóng hồ sơ CRM để tránh gọi nhầm.',
        2000
      );
      v_notif_key := 'worker_returned_audit:' || v_rec.on_entry_id::text || ':cycle:' || v_locked_id::text;

      insert into public.crm_notifications (
        recipient_app_user_id, kind, event_key,
        care_cycle_id, project_id,
        title, body, deep_link_path
      ) values (
        v_rec.assigned_app_user_id,
        'WORKER_RETURNED_TO_WORK',
        v_notif_key,
        v_locked_id,
        v_rec.on_project_id,
        v_notif_title,
        v_notif_body,
        '/crm/leads?open_cycle_id=' || v_locked_id::text
      )
      on conflict (recipient_app_user_id, event_key) do update
        set care_cycle_id = excluded.care_cycle_id,
            project_id = excluded.project_id,
            title = excluded.title,
            body = excluded.body,
            deep_link_path = excluded.deep_link_path,
            read_at = null;
    end if;

    v_closed_count := v_closed_count + 1;
    if v_rec.bucket = 'COMMON_POOL' then
      v_closed_common_pool := v_closed_common_pool + 1;
    elsif v_rec.bucket = 'VENDOR_POOL' then
      v_closed_vendor_pool := v_closed_vendor_pool + 1;
    elsif v_rec.bucket = 'ASSIGNED_UNWORKED' then
      v_closed_assigned_unworked := v_closed_assigned_unworked + 1;
    else
      v_closed_assigned_worked := v_closed_assigned_worked + 1;
    end if;
  end loop;

  v_remaining_selected_count := greatest(v_total_selected_count - v_closed_count, 0);
  v_has_more := (v_remaining_selected_count > 0 and v_closed_count > 0);

  v_result := pg_catalog.jsonb_build_object(
    'dry_run', false,
    'total_detected_count', v_total_detected_count,
    'total_selected_count', v_total_selected_count,
    'common_pool_count', v_common_pool_count,
    'vendor_pool_count', v_vendor_pool_count,
    'assigned_unworked_count', v_assigned_unworked_count,
    'assigned_worked_count', v_assigned_worked_count,
    'worker_id_match_count', v_worker_id_match_count,
    'phone_match_count', v_phone_match_count,
    'closed_count', v_closed_count,
    'closed_common_pool_count', v_closed_common_pool,
    'closed_vendor_pool_count', v_closed_vendor_pool,
    'closed_assigned_unworked_count', v_closed_assigned_unworked,
    'closed_assigned_worked_count', v_closed_assigned_worked,
    'remaining_selected_count', v_remaining_selected_count,
    'has_more', v_has_more,
    'preview_items', '[]'::jsonb
  );

  return public.crm__internal_idem_save(v_scope, v_op, p_idempotency_key, v_hash, v_result);
end;
$function$;

revoke all on function public.crm_audit_returned_to_work_leads_v1(
  uuid, uuid, boolean, boolean, boolean, boolean, boolean, boolean, integer, text
) from public, anon, authenticated;

grant execute on function public.crm_audit_returned_to_work_leads_v1(
  uuid, uuid, boolean, boolean, boolean, boolean, boolean, boolean, integer, text
) to service_role;


-- SECTION 11: crm_list_conversations_v1
create or replace function public.crm_list_conversations_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_bucket text default null,
  p_channel_kind text default null,
  p_assigned_app_user_id uuid default null,
  p_only_sla_breached boolean default false,
  p_search text default null,
  p_page integer default 1,
  p_page_size integer default 20
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_manage boolean;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_sla_cutoff timestamptz := v_now - interval '10 minutes';
  v_bucket text := nullif(pg_catalog.upper(pg_catalog.btrim(p_bucket)), '');
  v_channel_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(p_channel_kind)), '');
  v_search_folded text := nullif(public.crm__internal_fold_vietnamese(p_search), '');
  v_search_digits text := nullif(pg_catalog.regexp_replace(coalesce(p_search, ''), '[^0-9]+', '', 'g'), '');
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset bigint;
  v_total_count integer := 0;
  v_total_pages integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_bucket_counts jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );

  if v_channel_kind is not null and v_channel_kind not in ('ZALO_OA', 'FACEBOOK_PAGE') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_is_branch_scoped
     and p_assigned_app_user_id is not null
     and p_assigned_app_user_id is distinct from p_app_user_id
     and not public.crm__internal_user_in_branches(p_assigned_app_user_id, v_managed_branch_ids) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if v_can_manage then
    v_bucket := coalesce(v_bucket, 'ALL');
    if v_bucket not in (
      'ALL', 'NEEDS_ASSIGNMENT', 'BOT_ACTIVE', 'HUMAN_ACTIVE',
      'CAPTURED_OR_CONVERTED', 'MY_ASSIGNED', 'CLAIMABLE_QUEUE'
    ) then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
  else
    v_bucket := coalesce(v_bucket, 'MY_ASSIGNED');
    if v_bucket not in ('MY_ASSIGNED', 'CLAIMABLE_QUEUE') then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if p_assigned_app_user_id is not null and p_assigned_app_user_id is distinct from p_app_user_id then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  with base as (
    select
      cv.conversation_id,
      cv.channel_account_id,
      ca.channel_kind,
      ca.display_name as channel_display_name,
      ca.external_account_id,
      cv.external_user_id,
      cv.external_display_name,
      cv.external_avatar_url,
      cv.contact_id,
      ct.full_name as contact_full_name,
      ct.full_name_folded,
      ct.do_not_contact,
      coalesce(c.care_cycle_id, cv.care_cycle_id) as care_cycle_id,
      c.queue_state,
      c.stage,
      c.assigned_app_user_id,
      c.assignment_origin,
      c.priority_reclaim_due_at,
      c.previous_assigned_app_user_id,
      c.last_reclaim_reason,
      c.reclaimed_to_pool_count,
      c.target_project_id,
      coalesce(c.archived_to_stop_care, false) as archived_to_stop_care,
      cv.has_phone,
      cv.inbound_turn_count,
      cv.needs_human_attention,
      cv.handover_mode,
      case
        when cv.handover_mode = 'HUMAN_TALKING'
             and cv.human_active_until is not null
             and cv.human_active_until > v_now
          then 'HUMAN_TALKING'
        else 'BOT_ACTIVE'
      end as effective_handover_mode,
      cv.human_active_until,
      cv.window_free_until,
      cv.window_api_until,
      (cv.window_free_until is not null and cv.window_free_until > v_now) as free_window_open,
      (cv.window_api_until is not null and cv.window_api_until > v_now) as api_window_open,
      public.crm__internal_effective_unread_count(
        cv.unread_count,
        rw.read_through_at,
        cv.conversation_id,
        cv.last_customer_message_at,
        cv.last_message_at
      ) as unread_count,
      cv.last_customer_message_at,
      cv.last_outbound_at,
      cv.first_agent_reply_at,
      cv.waiting_agent_reply_since,
      (
        cv.waiting_agent_reply_since is not null
        and cv.waiting_agent_reply_since <= v_sla_cutoff
        and coalesce(c.queue_state, 'OPEN') <> 'CLOSED'
      ) as sla_breached,
      cv.last_message_preview,
      cv.last_message_at,
      cv.version,
      (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED' and not coalesce(c.archived_to_stop_care, false)) as is_assigned_open,
      (
        c.care_cycle_id is not null
        and c.queue_state = 'ASSIGNED'
        and c.assigned_app_user_id = p_app_user_id
        and not coalesce(c.archived_to_stop_care, false)
      ) as is_assigned_to_me,
      (
        not coalesce(c.archived_to_stop_care, false)
        and not (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED')
        and (c.queue_state = 'QUEUED' or cv.needs_human_attention = true)
      ) as is_needs_assignment,
      (
        not coalesce(c.archived_to_stop_care, false)
        and not (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED')
        and coalesce(c.queue_state, 'NONE') <> 'CLOSED'
        and not (
          cv.handover_mode = 'HUMAN_TALKING'
          and cv.human_active_until is not null
          and cv.human_active_until > v_now
        )
      ) as is_bot_active,
      (
        (c.care_cycle_id is not null and c.queue_state = 'ASSIGNED' and not coalesce(c.archived_to_stop_care, false))
        or (
          not coalesce(c.archived_to_stop_care, false)
          and cv.handover_mode = 'HUMAN_TALKING'
          and cv.human_active_until is not null
          and cv.human_active_until > v_now
        )
      ) as is_human_active,
      (cv.has_phone = true or c.stage = 'CONVERTED') as is_captured_or_converted
    from public.crm_conversations cv
    join public.crm_channel_accounts ca
      on ca.channel_account_id = cv.channel_account_id
    join public.crm_contacts ct
      on ct.contact_id = cv.contact_id
    left join public.crm_inbox_read_watermarks rw
      on rw.app_user_id = p_app_user_id
     and rw.conversation_id = cv.conversation_id
    left join lateral (
      select c0.*
        from public.crm_care_cycles c0
       where c0.contact_id = cv.contact_id
         and (
           c0.queue_state in ('ASSIGNED', 'QUEUED')
           or c0.care_cycle_id = cv.care_cycle_id
         )
       order by (c0.queue_state in ('ASSIGNED', 'QUEUED')) desc,
                (c0.care_cycle_id = cv.care_cycle_id) desc,
                c0.created_at desc
       limit 1
    ) c on true
   where (v_channel_kind is null or ca.channel_kind = v_channel_kind)
     and (
       (v_can_manage and (
         not v_is_branch_scoped
         or coalesce(c.source_branch_id, ca.branch_id) = any(v_managed_branch_ids)
         or (
           v_bucket = 'MY_ASSIGNED'
           and c.care_cycle_id is not null
           and c.assigned_app_user_id = p_app_user_id
           and not coalesce(c.archived_to_stop_care, false)
         )
       ))
       or (
         not v_can_manage
         and c.care_cycle_id is not null
         and c.assigned_app_user_id = p_app_user_id
         and not coalesce(c.archived_to_stop_care, false)
       )
     )
  ),
  filtered as (
    select
      b.*,
      (not v_can_manage and not b.is_assigned_to_me) as must_mask
    from base b
    where (
            (v_bucket = 'ALL' and v_can_manage)
            or (v_bucket = 'NEEDS_ASSIGNMENT' and v_can_manage and b.is_needs_assignment)
            or (v_bucket = 'BOT_ACTIVE' and v_can_manage and b.is_bot_active)
            or (v_bucket = 'HUMAN_ACTIVE' and v_can_manage and b.is_human_active)
            or (v_bucket = 'CAPTURED_OR_CONVERTED' and v_can_manage and b.is_captured_or_converted)
            or (v_bucket = 'MY_ASSIGNED' and b.is_assigned_to_me)
            or (v_bucket = 'CLAIMABLE_QUEUE' and v_can_manage and b.is_needs_assignment)
          )
      and (p_assigned_app_user_id is null or b.assigned_app_user_id = p_assigned_app_user_id)
      and (not coalesce(p_only_sla_breached, false) or b.sla_breached = true)
      and (
        v_search_folded is null
        or b.full_name_folded like '%' || v_search_folded || '%'
        or public.crm__internal_fold_vietnamese(b.external_display_name) like '%' || v_search_folded || '%'
        or (
          v_search_digits is not null
          and exists (
            select 1
              from public.crm_contact_phones cp
             where cp.contact_id = b.contact_id
               and cp.active = true
               and (
                 case
                   when not v_can_manage and not b.is_assigned_to_me then
                     pg_catalog.char_length(v_search_digits) = 4
                     and pg_catalog.right(cp.phone_normalized, 4) = v_search_digits
                   else
                     pg_catalog.char_length(v_search_digits) >= 3
                     and cp.phone_normalized like '%' || v_search_digits || '%'
                 end
               )
          )
        )
      )
  )
  select
    (
      select case
        when v_can_manage then pg_catalog.jsonb_build_object(
          'all', pg_catalog.count(*)::integer,
          'needs_assignment', pg_catalog.count(*) filter (where b.is_needs_assignment)::integer,
          'bot_active', pg_catalog.count(*) filter (where b.is_bot_active)::integer,
          'human_active', pg_catalog.count(*) filter (where b.is_human_active)::integer,
          'sla_breached', pg_catalog.count(*) filter (where b.is_human_active and b.sla_breached)::integer,
          'captured_or_converted', pg_catalog.count(*) filter (where b.is_captured_or_converted)::integer,
          'my_assigned', pg_catalog.count(*) filter (where b.is_assigned_to_me)::integer,
          'claimable_queue', pg_catalog.count(*) filter (where b.is_needs_assignment)::integer
        )
        else pg_catalog.jsonb_build_object(
          'my_assigned', pg_catalog.count(*) filter (where b.is_assigned_to_me)::integer,
          'claimable_queue', 0,
          'sla_breached', pg_catalog.count(*) filter (where b.is_assigned_to_me and b.sla_breached)::integer
        )
      end
      from base b
    ),
    (select pg_catalog.count(*)::integer from filtered),
    coalesce((
      select pg_catalog.jsonb_agg(sub.item order by sub.ord)
        from (
          select
            row_number() over (
              order by f.sla_breached desc,
                       f.needs_human_attention desc,
                       (f.unread_count > 0) desc,
                       f.last_message_at desc,
                       f.conversation_id desc
            ) as ord,
            pg_catalog.jsonb_build_object(
              'conversation_id', f.conversation_id,
              'channel_account_id', f.channel_account_id,
              'channel_kind', f.channel_kind,
              'channel_display_name', f.channel_display_name,
              'external_account_id', f.external_account_id,
              'external_user_id', f.external_user_id,
              'external_display_name', f.external_display_name,
              'external_avatar_url', f.external_avatar_url,
              'contact_id', f.contact_id,
              'contact_full_name', f.contact_full_name,
              'primary_phone', (
                select case
                  when f.must_mask then public.crm__internal_mask_phone(cp.phone_normalized)
                  else cp.phone_normalized
                end
                  from public.crm_contact_phones cp
                 where cp.contact_id = f.contact_id and cp.active = true
                 order by cp.is_primary desc, cp.created_at asc
                 limit 1
              ),
              'phone_masked', f.must_mask,
              'has_phone', f.has_phone,
              'do_not_contact', f.do_not_contact,
              'care_cycle_id', f.care_cycle_id,
              'queue_state', f.queue_state,
              'stage', f.stage,
              'assigned_app_user_id', f.assigned_app_user_id,
              'assigned_display_name', public.crm__internal_resolve_user_display_name(f.assigned_app_user_id),
              'assignment_origin', f.assignment_origin,
              'priority_reclaim_due_at', public.crm__internal_iso_utc(f.priority_reclaim_due_at),
              'previous_assigned_app_user_id', f.previous_assigned_app_user_id,
              'last_reclaim_reason', f.last_reclaim_reason,
              'reclaimed_to_pool_count', f.reclaimed_to_pool_count,
              'target_project_id', f.target_project_id,
              'target_project_name', prj.display_name,
              'inbound_turn_count', f.inbound_turn_count,
              'needs_human_attention', f.needs_human_attention,
              'handover_mode', f.handover_mode,
              'effective_handover_mode', f.effective_handover_mode,
              'human_active_until', public.crm__internal_iso_utc(f.human_active_until),
              'window_free_until', public.crm__internal_iso_utc(f.window_free_until),
              'window_api_until', public.crm__internal_iso_utc(f.window_api_until),
              'free_window_open', f.free_window_open,
              'api_window_open', f.api_window_open,
              'unread_count', f.unread_count,
              'last_customer_message_at', public.crm__internal_iso_utc(f.last_customer_message_at),
              'last_outbound_at', public.crm__internal_iso_utc(f.last_outbound_at),
              'first_agent_reply_at', public.crm__internal_iso_utc(f.first_agent_reply_at),
              'waiting_agent_reply_since', public.crm__internal_iso_utc(f.waiting_agent_reply_since),
              'sla_breached', f.sla_breached,
              'last_message_preview', case
                when f.must_mask then public.crm__internal_redact_phones_in_text(f.last_message_preview)
                else f.last_message_preview
              end,
              'last_message_at', public.crm__internal_iso_utc(f.last_message_at),
              'version', f.version,
              'tags', case
                when f.care_cycle_id is null then '[]'::jsonb
                else coalesce((
                  select pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object(
                      'tag_id', t.tag_id,
                      'code', t.code,
                      'label', t.label,
                      'color_key', t.color_key,
                      'stage_hint', t.stage_hint
                    )
                    order by t.sort_order asc, t.label asc, t.tag_id asc
                  )
                    from public.crm_care_cycle_tags cct
                    join public.crm_tags t on t.tag_id = cct.tag_id
                   where cct.care_cycle_id = f.care_cycle_id
                ), '[]'::jsonb)
              end
            ) as item
          from filtered f
          left join public.direct_entry_app_users au on au.app_user_id = f.assigned_app_user_id
          left join public.direct_entry_projects prj on prj.project_id = f.target_project_id
          order by f.sla_breached desc,
                   f.needs_human_attention desc,
                   (f.unread_count > 0) desc,
                   f.last_message_at desc,
                   f.conversation_id desc
          limit v_page_size
          offset v_offset
        ) sub
    ), '[]'::jsonb)
  into v_bucket_counts, v_total_count, v_items;

  v_total_pages := case
    when v_total_count = 0 then 0
    else ((v_total_count + v_page_size - 1) / v_page_size)::integer
  end;

  return pg_catalog.jsonb_build_object(
    'bucket', v_bucket,
    'bucket_counts', v_bucket_counts,
    'items', v_items,
    'pagination', pg_catalog.jsonb_build_object(
      'page', v_page,
      'page_size', v_page_size,
      'total_count', coalesce(v_total_count, 0),
      'total_pages', coalesce(v_total_pages, 0)
    )
  );
end;
$function$;

revoke all on function public.crm_list_conversations_v1(
  uuid, uuid, text, text, uuid, boolean, text, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.crm_list_conversations_v1(
  uuid, uuid, text, text, uuid, boolean, text, integer, integer
) to service_role;


-- SECTION 12: crm_get_conversation_thread_v1
create or replace function public.crm_get_conversation_thread_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_conversation_id uuid default null,
  p_care_cycle_id uuid default null,
  p_contact_id uuid default null,
  p_limit integer default 60
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_manage boolean;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_conv_branch_id uuid := null;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_limit integer := coalesce(p_limit, 60);
  v_conv public.crm_conversations%rowtype;
  v_conv_found boolean := false;
  v_account public.crm_channel_accounts%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_cycle_found boolean := false;
  v_contact public.crm_contacts%rowtype;
  v_is_assigned_open boolean := false;
  v_is_assigned_to_me boolean := false;
  v_mask boolean := false;
  v_free_open boolean := false;
  v_api_open boolean := false;
  v_human_active boolean := false;
  v_sla_breached boolean := false;
  v_messages jsonb := '[]'::jsonb;
  v_tags jsonb := '[]'::jsonb;
  v_phones jsonb := '[]'::jsonb;
  v_linked_worker_profile jsonb := null;
  v_root_worker_id uuid := null;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );

  if p_conversation_id is null and p_care_cycle_id is null and p_contact_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_limit not between 1 and 200 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if p_conversation_id is not null then
    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.conversation_id = p_conversation_id;
    if not found then
      raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
    end if;
    v_conv_found := true;

    select ct.* into v_contact
      from public.crm_contacts ct
     where ct.contact_id = v_conv.contact_id;

    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_conv.contact_id
       and (
         c.queue_state in ('ASSIGNED', 'QUEUED')
         or c.care_cycle_id = v_conv.care_cycle_id
       )
     order by (c.queue_state in ('ASSIGNED', 'QUEUED')) desc,
              (c.care_cycle_id = v_conv.care_cycle_id) desc,
              c.created_at desc
     limit 1;
    v_cycle_found := found;
  elsif p_care_cycle_id is not null then
    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.care_cycle_id = p_care_cycle_id;
    if not found then
      raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
    end if;
    v_cycle_found := true;

    select ct.* into v_contact
      from public.crm_contacts ct
     where ct.contact_id = v_cycle.contact_id;

    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.care_cycle_id = v_cycle.care_cycle_id
        or cv.contact_id = v_cycle.contact_id
     order by (cv.care_cycle_id = v_cycle.care_cycle_id) desc, cv.last_message_at desc, cv.conversation_id desc
     limit 1;
    v_conv_found := found;
  else
    select ct.* into v_contact
      from public.crm_contacts ct
     where ct.contact_id = p_contact_id;
    if not found then
      raise exception 'CONTACT_NOT_FOUND' using errcode = 'P0002';
    end if;

    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.contact_id = v_contact.contact_id
     order by cv.last_message_at desc, cv.conversation_id desc
     limit 1;
    v_conv_found := found;

    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_contact.contact_id
     order by (c.queue_state in ('ASSIGNED', 'QUEUED')) desc,
              (v_conv_found and c.care_cycle_id = v_conv.care_cycle_id) desc,
              c.created_at desc
     limit 1;
    v_cycle_found := found;
  end if;

  v_is_assigned_open := (
    v_cycle_found
    and v_cycle.queue_state = 'ASSIGNED'
    and not coalesce(v_cycle.archived_to_stop_care, false)
  );
  v_is_assigned_to_me := (
    v_is_assigned_open
    and v_cycle.assigned_app_user_id = p_app_user_id
  );

  -- Non-managers MUST only access threads whose cycle is actively ASSIGNED to them
  -- and not archived to stop-care, with no newer open cycle owned by another agent.
  if not v_can_manage then
    if not v_is_assigned_to_me then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;

    if p_care_cycle_id is not null and exists (
      select 1
        from public.crm_care_cycles c2
       where c2.contact_id = v_cycle.contact_id
         and c2.care_cycle_id <> v_cycle.care_cycle_id
         and c2.queue_state in ('ASSIGNED', 'QUEUED')
         and not coalesce(c2.archived_to_stop_care, false)
         and c2.assigned_app_user_id is distinct from p_app_user_id
    ) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  if v_is_branch_scoped and not v_is_assigned_to_me then
    if v_conv_found then
      select ca.branch_id
        into v_conv_branch_id
        from public.crm_channel_accounts ca
       where ca.channel_account_id = v_conv.channel_account_id;
    end if;
    if coalesce(case when v_cycle_found then v_cycle.source_branch_id else null end, v_conv_branch_id) is null
       or not (coalesce(case when v_cycle_found then v_cycle.source_branch_id else null end, v_conv_branch_id) = any(v_managed_branch_ids)) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_mask := (not v_can_manage and not v_is_assigned_to_me);

  if not v_mask
     and not public.crm__internal_is_bod_viewer_only(p_app_user_id)
     and v_contact.worker_id is not null then
    v_root_worker_id := coalesce(public.crm__internal_resolve_root_worker_id(v_contact.worker_id), v_contact.worker_id);
    select pg_catalog.jsonb_build_object(
      'worker_id', wp.worker_id,
      'worker_code', wp.worker_code,
      'has_cccd_12', coalesce(wp.national_id_kind = 'CCCD_12' and wp.national_id_normalized ~ '^[0-9]{12}$', false),
      'national_id_12', case
        when coalesce(wp.national_id_kind = 'CCCD_12' and wp.national_id_normalized ~ '^[0-9]{12}$', false)
          then wp.national_id_normalized
        else null
      end,
      'display_name', wp.display_name,
      'date_of_birth', wp.date_of_birth,
      'gender', wp.gender,
      'address', wp.address
    )
      into v_linked_worker_profile
      from public.worker_profiles wp
     where wp.worker_id = v_root_worker_id;
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'contact_phone_id', cp.contact_phone_id,
        'phone_normalized', case
          when v_mask then public.crm__internal_mask_phone(cp.phone_normalized)
          else cp.phone_normalized
        end,
        'is_primary', cp.is_primary,
        'is_shared_phone', cp.is_shared_phone,
        'active', cp.active
      )
      order by cp.is_primary desc, cp.created_at asc
    ),
    '[]'::jsonb
  )
    into v_phones
    from public.crm_contact_phones cp
   where cp.contact_id = v_contact.contact_id
     and cp.active = true;

  if v_cycle_found then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'tag_id', t.tag_id,
          'code', t.code,
          'label', t.label,
          'color_key', t.color_key,
          'stage_hint', t.stage_hint
        )
        order by t.sort_order asc, t.label asc, t.tag_id asc
      ),
      '[]'::jsonb
    )
      into v_tags
      from public.crm_care_cycle_tags cct
      join public.crm_tags t on t.tag_id = cct.tag_id
     where cct.care_cycle_id = v_cycle.care_cycle_id;
  end if;

  if v_conv_found then
    select ca.* into v_account
      from public.crm_channel_accounts ca
     where ca.channel_account_id = v_conv.channel_account_id;

    v_free_open := (v_conv.window_free_until is not null and v_conv.window_free_until > v_now);
    v_api_open := (v_conv.window_api_until is not null and v_conv.window_api_until > v_now);
    v_human_active := (
      v_conv.handover_mode = 'HUMAN_TALKING'
      and v_conv.human_active_until is not null
      and v_conv.human_active_until > v_now
    );
    v_sla_breached := (
      v_conv.waiting_agent_reply_since is not null
      and v_conv.waiting_agent_reply_since <= v_now - interval '10 minutes'
      and coalesce(case when v_cycle_found then v_cycle.queue_state else 'OPEN' end, 'OPEN') <> 'CLOSED'
    );

    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'message_id', m.message_id,
          'conversation_id', m.conversation_id,
          'provider_msg_id', m.provider_msg_id,
          'sender_kind', m.sender_kind,
          'sender_app_user_id', m.sender_app_user_id,
          'sender_display_name', case
            when m.sender_app_user_id is not null
              then coalesce(public.crm__internal_resolve_user_display_name(m.sender_app_user_id), m.sender_display_name)
            else m.sender_display_name
          end,
          'content_type', m.content_type,
          'body_text', case
            when v_mask then public.crm__internal_redact_phones_in_text(m.body_text)
            else m.body_text
          end,
          'attachment_meta', case
            when v_mask then public.crm__internal_scrub_phone_context(m.attachment_meta)
            else m.attachment_meta
          end,
          'extracted_phone_normalized', case
            when v_mask then null
            else m.extracted_phone_normalized
          end,
          'delivery_status', m.delivery_status,
          'error_code', m.error_code,
          'created_at', public.crm__internal_iso_utc(m.created_at)
        )
        order by m.created_at asc, m.message_id asc
      ),
      '[]'::jsonb
    )
      into v_messages
      from (
        select cm.*
          from public.crm_conversation_messages cm
         where cm.conversation_id = v_conv.conversation_id
         order by cm.created_at desc, cm.message_id desc
         limit v_limit
      ) m;
  end if;

  return pg_catalog.jsonb_build_object(
    'conversation', case
      when not v_conv_found then null
      else pg_catalog.jsonb_build_object(
        'conversation_id', v_conv.conversation_id,
        'channel_account_id', v_conv.channel_account_id,
        'channel_kind', v_account.channel_kind,
        'channel_display_name', v_account.display_name,
        'external_account_id', v_account.external_account_id,
        'oa_public_url', v_account.oa_public_url,
        'has_zns_template', (v_account.zns_invite_template_id is not null),
        'external_user_id', v_conv.external_user_id,
        'external_display_name', v_conv.external_display_name,
        'external_avatar_url', v_conv.external_avatar_url,
        'contact_id', v_conv.contact_id,
        'care_cycle_id', coalesce(case when v_cycle_found then v_cycle.care_cycle_id else null end, v_conv.care_cycle_id),
        'has_phone', v_conv.has_phone,
        'inbound_turn_count', v_conv.inbound_turn_count,
        'needs_human_attention', v_conv.needs_human_attention,
        'handover_mode', v_conv.handover_mode,
        'effective_handover_mode', case when v_human_active then 'HUMAN_TALKING' else 'BOT_ACTIVE' end,
        'human_active_until', public.crm__internal_iso_utc(v_conv.human_active_until),
        'window_free_until', public.crm__internal_iso_utc(v_conv.window_free_until),
        'window_api_until', public.crm__internal_iso_utc(v_conv.window_api_until),
        'unread_count', v_conv.unread_count,
        'last_customer_message_at', public.crm__internal_iso_utc(v_conv.last_customer_message_at),
        'last_outbound_at', public.crm__internal_iso_utc(v_conv.last_outbound_at),
        'first_agent_reply_at', public.crm__internal_iso_utc(v_conv.first_agent_reply_at),
        'waiting_agent_reply_since', public.crm__internal_iso_utc(v_conv.waiting_agent_reply_since),
        'last_message_preview', case
          when v_mask then public.crm__internal_redact_phones_in_text(v_conv.last_message_preview)
          else v_conv.last_message_preview
        end,
        'last_message_at', public.crm__internal_iso_utc(v_conv.last_message_at),
        'version', v_conv.version
      )
    end,
    'messages', v_messages,
    'contact', pg_catalog.jsonb_build_object(
      'contact_id', v_contact.contact_id,
      'full_name', v_contact.full_name,
      'desired_project_id', v_contact.desired_project_id,
      'desired_industrial_park_id', v_contact.desired_industrial_park_id,
      'do_not_contact', v_contact.do_not_contact,
      'worker_id', v_contact.worker_id,
      'phones', v_phones,
      'primary_phone', case
        when pg_catalog.jsonb_array_length(v_phones) > 0 then v_phones->0->>'phone_normalized'
        else null
      end
    ),
    'linked_worker_profile', v_linked_worker_profile,
    'cycle', case
      when not v_cycle_found then null
      else pg_catalog.jsonb_build_object(
        'care_cycle_id', v_cycle.care_cycle_id,
        'queue_state', v_cycle.queue_state,
        'stage', v_cycle.stage,
        'assigned_app_user_id', v_cycle.assigned_app_user_id,
        'assigned_display_name', public.crm__internal_resolve_user_display_name(v_cycle.assigned_app_user_id),
        'assignment_origin', v_cycle.assignment_origin,
        'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at),
        'previous_assigned_app_user_id', v_cycle.previous_assigned_app_user_id,
        'last_reclaim_reason', v_cycle.last_reclaim_reason,
        'reclaimed_to_pool_count', v_cycle.reclaimed_to_pool_count,
        'target_project_id', v_cycle.target_project_id,
        'target_project_name', (
          select p.display_name from public.direct_entry_projects p where p.project_id = v_cycle.target_project_id
        ),
        'next_action_due_at', public.crm__internal_iso_utc(v_cycle.next_action_due_at),
        'has_new_inbound_touch', v_cycle.has_new_inbound_touch,
        'archived_to_stop_care', v_cycle.archived_to_stop_care,
        'stop_care_proposed_at', public.crm__internal_iso_utc(v_cycle.stop_care_proposed_at),
        'stop_care_proposed_reason_code', v_cycle.stop_care_proposed_reason_code,
        'version', v_cycle.version,
        'tags', v_tags
      )
    end,
    'free_window_open', v_free_open,
    'api_window_open', v_api_open,
    'human_active', v_human_active,
    'sla_breached', v_sla_breached,
    'phone_masked', v_mask
  );
end;
$function$;

revoke all on function public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)
  to service_role;


-- SECTION 13: crm_assign_or_claim_conversation_v1
create or replace function public.crm_assign_or_claim_conversation_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_action text,
  p_conversation_id uuid default null,
  p_target_app_user_id uuid default null,
  p_reason text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_manage boolean;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_conv_branch_id uuid := null;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'ASSIGN_OR_CLAIM_CONVERSATION';
  v_action text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_action, '')));
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_target_user_id uuid;
  v_target_person_id uuid;
  v_target_display_name text;
  v_old_owner_id uuid := null;
  v_hash text;
  v_replayed jsonb;
  v_conv public.crm_conversations%rowtype;
  v_contact public.crm_contacts%rowtype;
  v_cycle public.crm_care_cycles%rowtype;
  v_channel_kind text;
  v_source_channel text;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );

  if v_action not in ('CLAIM', 'ASSIGN', 'REASSIGN') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  -- Pillar 2: CLAIM is strictly forbidden for non-managers (PT403 CRM_FORBIDDEN)
  if v_action = 'CLAIM' then
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    v_target_user_id := p_app_user_id;
  else
    if not v_can_manage then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if p_conversation_id is null or p_target_app_user_id is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    if not exists (
      select 1 from public.direct_entry_app_users u
       where u.app_user_id = p_target_app_user_id and u.enabled = true
    ) or public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
      raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
    end if;
    if v_is_branch_scoped
       and not public.crm__internal_user_in_branches(p_target_app_user_id, v_managed_branch_ids) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    v_target_user_id := p_target_app_user_id;
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'conversation_id', p_conversation_id,
      'target_app_user_id', v_target_user_id,
      'reason', v_reason
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  v_target_person_id := public.crm__internal_resolve_active_person_id(v_target_user_id);
  v_target_display_name := public.crm__internal_resolve_user_display_name(v_target_user_id);

  -- Canonical lock order: (3) crm_conversations -> (4) crm_contacts -> (5) crm_care_cycles
  if v_action = 'CLAIM' then
    if p_conversation_id is not null then
      select cv.*
        into v_conv
        from public.crm_conversations cv
       where cv.conversation_id = p_conversation_id
       for update skip locked;

      if not found then
        if not exists (select 1 from public.crm_conversations x where x.conversation_id = p_conversation_id) then
          raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
        end if;
        raise exception 'CONVERSATION_ALREADY_CLAIMED' using errcode = 'PT409';
      end if;
    else
      select cv.*
        into v_conv
        from public.crm_conversations cv
        join public.crm_channel_accounts ca
          on ca.channel_account_id = cv.channel_account_id
       where (not v_is_branch_scoped or ca.branch_id = any(v_managed_branch_ids))
         and not exists (
               select 1 from public.crm_care_cycles oc
                where oc.contact_id = cv.contact_id
                  and oc.queue_state = 'ASSIGNED'
             )
         and (
               cv.needs_human_attention = true
               or exists (
                 select 1 from public.crm_care_cycles oc
                  where oc.contact_id = cv.contact_id
                    and oc.queue_state = 'QUEUED'
                    and not oc.archived_to_stop_care
               )
             )
       order by cv.needs_human_attention desc,
                (cv.waiting_agent_reply_since is not null) desc,
                cv.waiting_agent_reply_since asc nulls last,
                cv.last_message_at asc,
                cv.conversation_id asc
       limit 1
       for update of cv skip locked;

      if not found then
        return public.crm__internal_idem_save(
          v_scope, v_op, p_idempotency_key, v_hash,
          pg_catalog.jsonb_build_object(
            'claimed', false,
            'action', v_action,
            'conversation_id', null,
            'care_cycle_id', null
          )
        );
      end if;
    end if;
  else
    select cv.*
      into v_conv
      from public.crm_conversations cv
     where cv.conversation_id = p_conversation_id
     for update;

    if not found then
      raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
    end if;
  end if;

  select ct.*
    into v_contact
    from public.crm_contacts ct
   where ct.contact_id = v_conv.contact_id
   for update;

  select ca.channel_kind, ca.branch_id
    into v_channel_kind, v_conv_branch_id
    from public.crm_channel_accounts ca
   where ca.channel_account_id = v_conv.channel_account_id;

  v_source_channel := case when v_channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.contact_id = v_conv.contact_id
     and c.queue_state in ('QUEUED', 'ASSIGNED')
   for update;

  if v_is_branch_scoped then
    if coalesce(case when found then v_cycle.source_branch_id else null end, v_conv_branch_id) is null
       or not (coalesce(case when found then v_cycle.source_branch_id else null end, v_conv_branch_id) = any(v_managed_branch_ids)) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  if found then
    if v_cycle.queue_state = 'ASSIGNED'
       and v_cycle.assigned_app_user_id is distinct from v_target_user_id
       and v_action in ('CLAIM', 'ASSIGN') then
      raise exception 'CONVERSATION_ALREADY_ASSIGNED' using errcode = 'PT409';
    end if;

    v_old_owner_id := v_cycle.assigned_app_user_id;

    update public.crm_care_cycles c
       set queue_state = 'ASSIGNED',
           stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
           previous_assigned_app_user_id = case
             when v_old_owner_id is not null and v_old_owner_id is distinct from v_target_user_id
               then v_old_owner_id
             else c.previous_assigned_app_user_id
           end,
           assigned_app_user_id = v_target_user_id,
           assigned_person_id = v_target_person_id,
           assigned_at = v_now,
           assignment_origin = 'INBOX_ASSIGN',
           priority_reclaim_due_at = null,
           stop_care_proposed_at = case
             when v_old_owner_id is distinct from v_target_user_id then null
             else c.stop_care_proposed_at
           end,
           stop_care_proposed_by_app_user_id = case
             when v_old_owner_id is distinct from v_target_user_id then null
             else c.stop_care_proposed_by_app_user_id
           end,
           stop_care_proposed_reason_code = case
             when v_old_owner_id is distinct from v_target_user_id then null
             else c.stop_care_proposed_reason_code
           end,
           stop_care_proposed_note = case
             when v_old_owner_id is distinct from v_target_user_id then null
             else c.stop_care_proposed_note
           end,
           version = c.version + 1
     where c.care_cycle_id = v_cycle.care_cycle_id
     returning * into v_cycle;
  else
    insert into public.crm_care_cycles (
      contact_id, queue_state, stage,
      assigned_app_user_id, assigned_person_id, assigned_at,
      assignment_origin, priority_reclaim_due_at,
      acquisition_source_channel, latest_source_channel, latest_source_at,
      target_project_id, target_industrial_park_id,
      has_new_inbound_touch, reapplied_after_dnc,
      created_at, updated_at
    ) values (
      v_conv.contact_id, 'ASSIGNED', 'CONTACTING',
      v_target_user_id, v_target_person_id, v_now,
      'INBOX_ASSIGN', null,
      v_source_channel, v_source_channel, coalesce(v_conv.last_customer_message_at, v_now),
      v_contact.desired_project_id, v_contact.desired_industrial_park_id,
      (v_conv.waiting_agent_reply_since is not null), v_contact.do_not_contact,
      v_now, v_now
    ) returning * into v_cycle;

    insert into public.crm_lead_sources (
      contact_id, care_cycle_id, source_channel, idempotency_source_key,
      external_ref, raw_context, captured_at, created_by_app_user_id
    ) values (
      v_conv.contact_id,
      v_cycle.care_cycle_id,
      v_source_channel,
      'inbox_assign:' || v_conv.conversation_id::text || ':' || v_cycle.care_cycle_id::text,
      pg_catalog.left(v_conv.external_user_id, 160),
      pg_catalog.jsonb_build_object(
        'channel_account_id', v_conv.channel_account_id,
        'conversation_id', v_conv.conversation_id,
        'has_phone', v_conv.has_phone
      ),
      v_now,
      p_app_user_id
    ) on conflict (idempotency_source_key) do nothing;
  end if;

  insert into public.crm_assignment_events (
    care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
    actor_app_user_id, reason, metadata, created_at
  ) values (
    v_cycle.care_cycle_id,
    'INBOX_ASSIGN',
    v_old_owner_id,
    v_target_user_id,
    p_app_user_id,
    pg_catalog.left(v_reason, 500),
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'conversation_id', v_conv.conversation_id
    ),
    v_now
  );

  update public.crm_conversations cv
     set care_cycle_id = v_cycle.care_cycle_id,
         handover_mode = 'HUMAN_TALKING',
         human_active_until = v_now + interval '15 minutes',
         needs_human_attention = false,
         version = cv.version + 1
   where cv.conversation_id = v_conv.conversation_id
   returning * into v_conv;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'claimed', true,
      'action', v_action,
      'conversation_id', v_conv.conversation_id,
      'contact_id', v_conv.contact_id,
      'care_cycle_id', v_cycle.care_cycle_id,
      'assigned_app_user_id', v_cycle.assigned_app_user_id,
      'assigned_display_name', v_target_display_name,
      'assignment_origin', v_cycle.assignment_origin,
      'priority_reclaim_due_at', public.crm__internal_iso_utc(v_cycle.priority_reclaim_due_at),
      'queue_state', v_cycle.queue_state,
      'stage', v_cycle.stage,
      'has_phone', v_conv.has_phone,
      'handover_mode', v_conv.handover_mode,
      'human_active_until', public.crm__internal_iso_utc(v_conv.human_active_until),
      'version', v_conv.version
    )
  );
end;
$function$;

revoke all on function public.crm_assign_or_claim_conversation_v1(
  uuid, uuid, text, uuid, uuid, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_assign_or_claim_conversation_v1(
  uuid, uuid, text, uuid, uuid, text, text
) to service_role;


-- SECTION 14: crm_record_outbound_message_v1
create or replace function public.crm_record_outbound_message_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_conversation_id uuid default null,
  p_care_cycle_id uuid default null,
  p_contact_id uuid default null,
  p_channel_account_id uuid default null,
  p_sender_kind text default 'OUTBOUND_AGENT',
  p_content_type text default 'TEXT',
  p_body_text text default null,
  p_provider_msg_id text default null,
  p_attachment_meta jsonb default '{}'::jsonb,
  p_delivery_status text default 'SENT',
  p_error_code text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_manage boolean;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_conv_branch_id uuid := null;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'RECORD_OUTBOUND_MESSAGE';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_sender_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_sender_kind, 'OUTBOUND_AGENT')));
  v_content_type text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_content_type, 'TEXT')));
  v_delivery_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_delivery_status, 'SENT')));
  v_body_text text := nullif(pg_catalog.left(pg_catalog.btrim(p_body_text), 4000), '');
  v_provider_msg_id text := nullif(pg_catalog.btrim(p_provider_msg_id), '');
  v_error_code text := nullif(pg_catalog.left(pg_catalog.btrim(p_error_code), 200), '');
  v_attach jsonb := coalesce(p_attachment_meta, '{}'::jsonb);
  v_stored_attach jsonb;
  v_pre_send_fingerprint text := null;
  v_actor_name text;
  v_hash text;
  v_replayed jsonb;
  v_conv public.crm_conversations%rowtype;
  v_conv_found boolean := false;
  v_cycle public.crm_care_cycles%rowtype;
  v_cycle_found boolean := false;
  v_resolved_cycle_id uuid;
  v_resolved_contact_id uuid;
  v_msg_id uuid := null;
  v_attempt_id uuid := null;
  v_preview text;
  v_response jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );

  if v_sender_kind not in ('OUTBOUND_AGENT', 'OUTBOUND_ZNS') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_content_type not in ('TEXT', 'IMAGE', 'FILE', 'STICKER', 'ZNS_INVITE', 'POSTBACK') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_delivery_status not in ('SENT', 'DELIVERED', 'FAILED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_conversation_id is null and p_care_cycle_id is null and p_contact_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_sender_kind = 'OUTBOUND_AGENT' and v_content_type = 'TEXT' and v_body_text is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_provider_msg_id is not null and (pg_catalog.char_length(v_provider_msg_id) > 200 or v_provider_msg_id ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if pg_catalog.jsonb_typeof(v_attach) <> 'object' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_pre_send_fingerprint := nullif(pg_catalog.btrim(v_attach->>'pre_send_fingerprint'), '');
  if v_pre_send_fingerprint is not null
     and (pg_catalog.char_length(v_pre_send_fingerprint) > 128 or v_pre_send_fingerprint ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if p_channel_account_id is not null then
    v_attach := v_attach || pg_catalog.jsonb_build_object('channel_account_id', p_channel_account_id);
  end if;
  v_stored_attach := v_attach - 'pre_send_fingerprint';

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'conversation_id', p_conversation_id,
      'care_cycle_id', p_care_cycle_id,
      'contact_id', p_contact_id,
      'channel_account_id', p_channel_account_id,
      'sender_kind', v_sender_kind,
      'content_type', v_content_type,
      'body_text', v_body_text,
      'provider_msg_id', v_provider_msg_id,
      'attachment_meta', v_attach,
      'delivery_status', v_delivery_status,
      'error_code', v_error_code
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  -- Canonical lock order: (3) crm_conversations -> (5) crm_care_cycles
  if p_conversation_id is not null then
    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.conversation_id = p_conversation_id
     for update;
    if not found then
      raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
    end if;
    v_conv_found := true;
  elsif p_care_cycle_id is not null then
    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.care_cycle_id = p_care_cycle_id
        or cv.contact_id = (select c.contact_id from public.crm_care_cycles c where c.care_cycle_id = p_care_cycle_id)
     order by (cv.care_cycle_id = p_care_cycle_id) desc, cv.last_message_at desc, cv.conversation_id desc
     limit 1
     for update;
    v_conv_found := found;
  elsif p_contact_id is not null then
    select cv.* into v_conv
      from public.crm_conversations cv
     where cv.contact_id = p_contact_id
     order by cv.last_message_at desc, cv.conversation_id desc
     limit 1
     for update;
    v_conv_found := found;
  end if;

  if v_sender_kind = 'OUTBOUND_AGENT' and not v_conv_found then
    raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_resolved_cycle_id := p_care_cycle_id;
  v_resolved_contact_id := coalesce(case when v_conv_found then v_conv.contact_id else null end, p_contact_id);

  if v_resolved_cycle_id is not null then
    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.care_cycle_id = v_resolved_cycle_id
     for update;
    v_cycle_found := found;
    if v_cycle_found then
      v_resolved_contact_id := coalesce(v_resolved_contact_id, v_cycle.contact_id);
    end if;
  elsif v_resolved_contact_id is not null then
    -- Prefer contact's active open cycle over stale crm_conversations.care_cycle_id
    select c.* into v_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_resolved_contact_id
       and (
         c.queue_state in ('ASSIGNED', 'QUEUED')
         or (v_conv_found and c.care_cycle_id = v_conv.care_cycle_id)
       )
     order by (c.queue_state in ('ASSIGNED', 'QUEUED')) desc,
              (v_conv_found and c.care_cycle_id = v_conv.care_cycle_id) desc,
              c.created_at desc
     limit 1
     for update;
    v_cycle_found := found;
  end if;

  if not v_conv_found and not v_cycle_found then
    raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
  end if;

  -- Agent must own an active ASSIGNED cycle (claim/assign first); Manager/Admin allowed
  if not v_can_manage then
    if not v_cycle_found
       or v_cycle.queue_state <> 'ASSIGNED'
       or v_cycle.assigned_app_user_id is distinct from p_app_user_id then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  if v_is_branch_scoped
     and not (
       v_cycle_found
       and v_cycle.queue_state = 'ASSIGNED'
       and v_cycle.assigned_app_user_id = p_app_user_id
     ) then
    if v_conv_found then
      select ca.branch_id
        into v_conv_branch_id
        from public.crm_channel_accounts ca
       where ca.channel_account_id = v_conv.channel_account_id;
    end if;
    if coalesce(case when v_cycle_found then v_cycle.source_branch_id else null end, v_conv_branch_id) is null
       or not (coalesce(case when v_cycle_found then v_cycle.source_branch_id else null end, v_conv_branch_id) = any(v_managed_branch_ids)) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  v_actor_name := public.crm__internal_resolve_user_display_name(p_app_user_id);

  v_preview := case
    when v_body_text is not null then
      pg_catalog.left(
        pg_catalog.btrim(
          pg_catalog.regexp_replace(
            pg_catalog.regexp_replace(v_body_text, '[\x00-\x1F\x7F]+', ' ', 'g'),
            '\s+',
            ' ',
            'g'
          )
        ),
        280
      )
    when v_sender_kind = 'OUTBOUND_ZNS' or v_content_type = 'ZNS_INVITE' then '[Lời mời ZNS]'
    when v_content_type = 'IMAGE' then '[Hình ảnh]'
    when v_content_type = 'FILE' then '[Tệp đính kèm]'
    else '[Tin nhắn]'
  end;

  if v_sender_kind = 'OUTBOUND_AGENT' then
    -- Handle rare fast-echo race where provider_msg_id landed 50ms earlier
    if v_provider_msg_id is not null then
      select m.message_id into v_msg_id
        from public.crm_conversation_messages m
       where m.conversation_id = v_conv.conversation_id
         and m.provider_msg_id = v_provider_msg_id;
    end if;

    if v_msg_id is null then
      insert into public.crm_conversation_messages (
        conversation_id, provider_msg_id, sender_kind, sender_app_user_id, sender_display_name,
        content_type, body_text, attachment_meta, delivery_status, error_code, created_at
      ) values (
        v_conv.conversation_id, v_provider_msg_id, 'OUTBOUND_AGENT', p_app_user_id, v_actor_name,
        v_content_type, v_body_text, v_stored_attach, v_delivery_status, v_error_code, v_now
      ) returning message_id into v_msg_id;
    end if;

    if v_delivery_status <> 'FAILED' then
      update public.crm_conversations cv
         set care_cycle_id = case
               when v_cycle_found and v_cycle.queue_state in ('ASSIGNED', 'QUEUED') then v_cycle.care_cycle_id
               else cv.care_cycle_id
             end,
             unread_count = 0,
             waiting_agent_reply_since = null,
             needs_human_attention = false,
             first_agent_reply_at = coalesce(cv.first_agent_reply_at, v_now),
             last_outbound_at = v_now,
             handover_mode = 'HUMAN_TALKING',
             human_active_until = v_now + interval '30 minutes',
             last_message_preview = v_preview,
             last_message_at = greatest(cv.last_message_at, v_now),
             version = cv.version + 1
       where cv.conversation_id = v_conv.conversation_id
       returning * into v_conv;

      if v_cycle_found and v_cycle.queue_state <> 'CLOSED' then
        update public.crm_care_cycles c
           set first_attempt_at = coalesce(c.first_attempt_at, v_now),
               last_attempt_at = v_now,
               last_meaningful_touch_at = case
                 when v_conv.last_customer_message_at is not null
                   then greatest(coalesce(c.last_meaningful_touch_at, v_now), v_now)
                 else c.last_meaningful_touch_at
               end,
               has_new_inbound_touch = false,
               stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;
      end if;
    end if;
  else
    -- OUTBOUND_ZNS
    if v_conv_found then
      if v_provider_msg_id is not null then
        select m.message_id into v_msg_id
          from public.crm_conversation_messages m
         where m.conversation_id = v_conv.conversation_id
           and m.provider_msg_id = v_provider_msg_id;
      end if;

      if v_msg_id is null then
        insert into public.crm_conversation_messages (
          conversation_id, provider_msg_id, sender_kind, sender_app_user_id, sender_display_name,
          content_type, body_text, attachment_meta, delivery_status, error_code, created_at
        ) values (
          v_conv.conversation_id,
          v_provider_msg_id,
          'OUTBOUND_ZNS',
          p_app_user_id,
          v_actor_name,
          'ZNS_INVITE',
          coalesce(v_body_text, 'Đã gửi lời mời kết nối Zalo OA (ZNS)'),
          v_stored_attach,
          v_delivery_status,
          v_error_code,
          v_now
        ) returning message_id into v_msg_id;
      end if;

      if v_delivery_status <> 'FAILED' then
        update public.crm_conversations cv
           set last_outbound_at = v_now,
               last_message_preview = v_preview,
               last_message_at = greatest(cv.last_message_at, v_now),
               version = cv.version + 1
         where cv.conversation_id = v_conv.conversation_id
         returning * into v_conv;
      end if;
    end if;

    if v_cycle_found then
      insert into public.crm_contact_attempts (
        care_cycle_id, contact_id, actor_app_user_id, actor_display_name,
        channel, direction, outcome_code, is_meaningful_two_way,
        summary_note, created_at
      ) values (
        v_cycle.care_cycle_id,
        v_cycle.contact_id,
        p_app_user_id,
        v_actor_name,
        'ZALO',
        'OUTBOUND',
        'OTHER',
        false,
        pg_catalog.left(
          coalesce(v_body_text, 'Gửi lời mời kết nối Zalo OA (ZNS)')
          || case when v_delivery_status = 'FAILED' then ' [FAILED: ' || coalesce(v_error_code, 'UNKNOWN') || ']' else '' end,
          2000
        ),
        v_now
      ) returning attempt_id into v_attempt_id;

      if v_delivery_status <> 'FAILED' and v_cycle.queue_state <> 'CLOSED' then
        update public.crm_care_cycles c
           set first_attempt_at = coalesce(c.first_attempt_at, v_now),
               last_attempt_at = v_now,
               stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
               version = c.version + 1
         where c.care_cycle_id = v_cycle.care_cycle_id;
      end if;
    end if;
  end if;

  v_response := pg_catalog.jsonb_build_object(
    'message_id', v_msg_id,
    'attempt_id', v_attempt_id,
    'conversation_id', case when v_conv_found then v_conv.conversation_id else null end,
    'care_cycle_id', case when v_cycle_found then v_cycle.care_cycle_id else null end,
    'contact_id', v_resolved_contact_id,
    'sender_kind', v_sender_kind,
    'content_type', case when v_sender_kind = 'OUTBOUND_ZNS' then 'ZNS_INVITE' else v_content_type end,
    'delivery_status', v_delivery_status,
    'error_code', v_error_code,
    'handover_mode', case when v_conv_found then v_conv.handover_mode else null end,
    'human_active_until', case when v_conv_found then public.crm__internal_iso_utc(v_conv.human_active_until) else null end,
    'created_at', public.crm__internal_iso_utc(v_now)
  );
  if v_pre_send_fingerprint is not null then
    v_response := v_response || pg_catalog.jsonb_build_object('pre_send_fingerprint', v_pre_send_fingerprint);
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash, v_response
  );
end;
$function$;

revoke all on function public.crm_record_outbound_message_v1(
  uuid, uuid, uuid, uuid, uuid, uuid, text, text, text, text, jsonb, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_record_outbound_message_v1(
  uuid, uuid, uuid, uuid, uuid, uuid, text, text, text, text, jsonb, text, text, text
) to service_role;


-- SECTION 15: crm_attach_phone_to_social_contact_v1
create or replace function public.crm_attach_phone_to_social_contact_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_conversation_id uuid,
  p_phone text,
  p_is_shared_phone boolean default false,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_manage boolean;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_conv_branch_id uuid := null;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'ATTACH_PHONE_SOCIAL_CONTACT';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_phone text := public.crm__internal_normalize_phone(p_phone);
  v_is_shared boolean := coalesce(p_is_shared_phone, false);
  v_hash text;
  v_replayed jsonb;
  v_conv_meta record;
  v_conv public.crm_conversations%rowtype;
  v_conv_cycle public.crm_care_cycles%rowtype;
  v_conv_cycle_found boolean := false;
  v_existing_owner_id uuid := null;
  v_phone_already_shared boolean := false;
  v_owner_contact public.crm_contacts%rowtype;
  v_owner_cycle public.crm_care_cycles%rowtype;
  v_owner_cycle_found boolean := false;
  v_final_contact_id uuid;
  v_final_cycle public.crm_care_cycles%rowtype;
  v_merged boolean := false;
  v_reassigned_protected boolean := false;
  v_prot_expires timestamptz;
  v_channel_kind text;
  v_source_channel text;
  v_target_owner_user_id uuid;
  v_target_owner_person_id uuid;
  v_max_open_assigned integer := null;
  v_open_assigned_count integer := 0;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );

  if p_conversation_id is null or v_phone is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'conversation_id', p_conversation_id,
      'phone', v_phone,
      'is_shared_phone', v_is_shared
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  -- Pre-read external key so canonical advisory lock order (conv_ext -> phone) matches webhook ingest
  select cv.channel_account_id, cv.external_user_id, ca.channel_kind, ca.branch_id
    into v_conv_meta
    from public.crm_conversations cv
    join public.crm_channel_accounts ca on ca.channel_account_id = cv.channel_account_id
   where cv.conversation_id = p_conversation_id;

  if not found then
    raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_channel_kind := v_conv_meta.channel_kind;
  v_source_channel := case when v_channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end;

  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('conv_ext:' || v_conv_meta.channel_account_id::text || ':' || v_conv_meta.external_user_id)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('phone:' || v_phone)
  );

  select cv.*
    into v_conv
    from public.crm_conversations cv
   where cv.conversation_id = p_conversation_id
   for update;

  select c.* into v_conv_cycle
    from public.crm_care_cycles c
   where c.contact_id = v_conv.contact_id
     and (
       c.queue_state in ('ASSIGNED', 'QUEUED')
       or c.care_cycle_id = v_conv.care_cycle_id
     )
   order by (c.queue_state in ('ASSIGNED', 'QUEUED')) desc,
            (c.care_cycle_id = v_conv.care_cycle_id) desc,
            c.created_at desc
   limit 1;
  v_conv_cycle_found := found;

  v_conv_branch_id := v_conv_meta.branch_id;
  if v_is_branch_scoped
     and not (
       v_conv_cycle_found
       and v_conv_cycle.queue_state = 'ASSIGNED'
       and v_conv_cycle.assigned_app_user_id = p_app_user_id
     ) then
    if coalesce(case when v_conv_cycle_found then v_conv_cycle.source_branch_id else null end, v_conv_branch_id) is null
       or not (coalesce(case when v_conv_cycle_found then v_conv_cycle.source_branch_id else null end, v_conv_branch_id) = any(v_managed_branch_ids)) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  if not v_can_manage then
    if not v_conv_cycle_found
       or v_conv_cycle.queue_state <> 'ASSIGNED'
       or coalesce(v_conv_cycle.archived_to_stop_care, false)
       or v_conv_cycle.assigned_app_user_id is distinct from p_app_user_id then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  select exists (
    select 1 from public.crm_contact_phones cp
     where cp.phone_normalized = v_phone
       and cp.active = true
       and cp.is_shared_phone = true
  ) into v_phone_already_shared;

  -- Only CRM managers may convert an unshared phone across unrelated contacts into a shared phone
  if v_is_shared and not v_can_manage and not v_phone_already_shared then
    if exists (
      select 1
        from public.crm_contact_phones cp
       where cp.phone_normalized = v_phone
         and cp.active = true
         and cp.contact_id <> v_conv.contact_id
    ) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
  end if;

  if v_phone_already_shared then
    v_is_shared := true;
  end if;

  if not v_is_shared then
    select cp.contact_id
      into v_existing_owner_id
      from public.crm_contact_phones cp
     where cp.phone_normalized = v_phone
       and cp.active = true
       and cp.is_shared_phone = false
       and cp.contact_id <> v_conv.contact_id
     limit 1;
  end if;

  if v_existing_owner_id is not null and not v_is_shared then
    -- Lock both contacts ascending, then open cycles ascending
    perform 1
      from public.crm_contacts ct
     where ct.contact_id in (v_conv.contact_id, v_existing_owner_id)
     order by ct.contact_id asc
     for update;

    perform 1
      from public.crm_care_cycles c
     where c.contact_id in (v_conv.contact_id, v_existing_owner_id)
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     order by c.care_cycle_id asc
     for update;

    select ct.* into v_owner_contact
      from public.crm_contacts ct
     where ct.contact_id = v_existing_owner_id;

    -- Block non-managers from reopening do_not_contact or Stop-Care archived contacts
    if not v_can_manage and (
      coalesce(v_owner_contact.do_not_contact, false)
      or exists (
        select 1
          from public.crm_care_cycles sc
         where sc.contact_id = v_existing_owner_id
           and coalesce(sc.archived_to_stop_care, false)
      )
    ) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;

    select c.* into v_conv_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_conv.contact_id
       and c.queue_state in ('QUEUED', 'ASSIGNED');
    v_conv_cycle_found := found;

    select c.* into v_owner_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_existing_owner_id
       and c.queue_state in ('QUEUED', 'ASSIGNED');
    v_owner_cycle_found := found;

    v_merged := true;
    v_final_contact_id := v_existing_owner_id;

    if v_owner_cycle_found then
      if v_conv_cycle_found then
        update public.crm_care_cycles c
           set queue_state = 'CLOSED',
               stage = 'CLOSED_NO_CONVERT',
               priority_reclaim_due_at = null,
               close_reason_code = 'MERGED_INTO_EXISTING_CONTACT',
               close_note = pg_catalog.left('Merged into contact ' || v_existing_owner_id::text, 1000),
               closed_at = v_now,
               next_action_due_at = null,
               version = c.version + 1
         where c.care_cycle_id = v_conv_cycle.care_cycle_id;

        insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id, tagged_at)
        select v_owner_cycle.care_cycle_id, cct.tag_id, cct.tagged_by_app_user_id, cct.tagged_at
          from public.crm_care_cycle_tags cct
         where cct.care_cycle_id = v_conv_cycle.care_cycle_id
        on conflict (care_cycle_id, tag_id) do nothing;
      end if;

      if v_owner_cycle.queue_state = 'ASSIGNED' then
        v_target_owner_user_id := coalesce(
          case when v_conv_cycle_found then v_conv_cycle.assigned_app_user_id else null end,
          p_app_user_id
        );
        v_prot_expires := public.crm__internal_cycle_protection_expires_at(v_owner_cycle.care_cycle_id);
        if v_owner_cycle.assigned_app_user_id <> v_target_owner_user_id and v_prot_expires > v_now then
          v_reassigned_protected := true;
          update public.crm_care_cycles c
             set has_new_inbound_touch = true,
                 acquisition_source_channel = public.crm__internal_resolve_cycle_acquisition_channel(
                   c.acquisition_source_channel, c.queue_state, c.care_cycle_id, v_source_channel, v_now, v_prot_expires
                 ),
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        elsif v_owner_cycle.assigned_app_user_id <> v_target_owner_user_id and v_prot_expires <= v_now then
          if not v_can_manage then
            select w.max_open_assigned
              into v_max_open_assigned
              from public.crm_agent_dispatch_weights w
             where w.app_user_id = v_target_owner_user_id;
            if v_max_open_assigned is not null then
              select pg_catalog.count(*)::integer
                into v_open_assigned_count
                from public.crm_care_cycles c
               where c.queue_state = 'ASSIGNED'
                 and not coalesce(c.archived_to_stop_care, false)
                 and c.assigned_app_user_id = v_target_owner_user_id
                 and c.care_cycle_id <> v_owner_cycle.care_cycle_id;
              if v_open_assigned_count >= v_max_open_assigned then
                raise exception 'CRM_AGENT_CAPACITY_REACHED' using errcode = 'PT409';
              end if;
            end if;
          end if;

          v_target_owner_person_id := public.crm__internal_resolve_active_person_id(v_target_owner_user_id);
          update public.crm_care_cycles c
             set previous_assigned_app_user_id = c.assigned_app_user_id,
                 assigned_app_user_id = v_target_owner_user_id,
                 assigned_person_id = v_target_owner_person_id,
                 assigned_at = v_now,
                 assignment_origin = 'INBOX_ASSIGN',
                 priority_reclaim_due_at = null,
                 stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                 acquisition_source_channel = v_source_channel,
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        else
          update public.crm_care_cycles c
             set acquisition_source_channel = public.crm__internal_resolve_cycle_acquisition_channel(
                   c.acquisition_source_channel, c.queue_state, c.care_cycle_id, v_source_channel, v_now, v_prot_expires
                 ),
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        end if;
      else
        v_target_owner_user_id := case
          when v_conv_cycle_found and v_conv_cycle.assigned_app_user_id is not null then v_conv_cycle.assigned_app_user_id
          when not v_can_manage then p_app_user_id
          else null
        end;
        if v_target_owner_user_id is not null then
          if not v_can_manage then
            select w.max_open_assigned
              into v_max_open_assigned
              from public.crm_agent_dispatch_weights w
             where w.app_user_id = v_target_owner_user_id;
            if v_max_open_assigned is not null then
              select pg_catalog.count(*)::integer
                into v_open_assigned_count
                from public.crm_care_cycles c
               where c.queue_state = 'ASSIGNED'
                 and not coalesce(c.archived_to_stop_care, false)
                 and c.assigned_app_user_id = v_target_owner_user_id
                 and c.care_cycle_id <> v_owner_cycle.care_cycle_id;
              if v_open_assigned_count >= v_max_open_assigned then
                raise exception 'CRM_AGENT_CAPACITY_REACHED' using errcode = 'PT409';
              end if;
            end if;
          end if;

          v_target_owner_person_id := public.crm__internal_resolve_active_person_id(v_target_owner_user_id);
          update public.crm_care_cycles c
             set queue_state = 'ASSIGNED',
                 stage = case when c.stage = 'NEW' then 'CONTACTING' else c.stage end,
                 assigned_app_user_id = v_target_owner_user_id,
                 assigned_person_id = v_target_owner_person_id,
                 assigned_at = v_now,
                 assignment_origin = 'INBOX_ASSIGN',
                 priority_reclaim_due_at = null,
                 acquisition_source_channel = v_source_channel,
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        else
          update public.crm_care_cycles c
             set acquisition_source_channel = v_source_channel,
                 latest_source_channel = v_source_channel,
                 latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
                 version = c.version + 1
           where c.care_cycle_id = v_owner_cycle.care_cycle_id
           returning * into v_final_cycle;
        end if;
      end if;
    elsif v_conv_cycle_found then
      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CLOSED_NO_CONVERT',
             priority_reclaim_due_at = null,
             close_reason_code = 'MERGED_INTO_EXISTING_CONTACT',
             close_note = pg_catalog.left('Merged into contact ' || v_existing_owner_id::text, 1000),
             closed_at = v_now,
             next_action_due_at = null,
             version = c.version + 1
       where c.care_cycle_id = v_conv_cycle.care_cycle_id;

      if not v_can_manage and v_conv_cycle.queue_state = 'ASSIGNED' and v_conv_cycle.assigned_app_user_id is not null then
        select w.max_open_assigned
          into v_max_open_assigned
          from public.crm_agent_dispatch_weights w
         where w.app_user_id = v_conv_cycle.assigned_app_user_id;
        if v_max_open_assigned is not null then
          select pg_catalog.count(*)::integer
            into v_open_assigned_count
            from public.crm_care_cycles c
           where c.queue_state = 'ASSIGNED'
             and not coalesce(c.archived_to_stop_care, false)
             and c.assigned_app_user_id = v_conv_cycle.assigned_app_user_id;
          if v_open_assigned_count >= v_max_open_assigned then
            raise exception 'CRM_AGENT_CAPACITY_REACHED' using errcode = 'PT409';
          end if;
        end if;
      end if;

      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        assigned_app_user_id, assigned_person_id, assigned_at,
        first_attempt_at, last_attempt_at, last_meaningful_touch_at,
        last_outcome_code, next_action_due_at,
        acquisition_source_channel, latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id, target_brief_id,
        has_new_inbound_touch, reapplied_after_dnc, created_at, updated_at
      ) values (
        v_existing_owner_id, v_conv_cycle.queue_state, v_conv_cycle.stage,
        v_conv_cycle.assigned_app_user_id, v_conv_cycle.assigned_person_id, v_conv_cycle.assigned_at,
        v_conv_cycle.first_attempt_at, v_conv_cycle.last_attempt_at, v_conv_cycle.last_meaningful_touch_at,
        v_conv_cycle.last_outcome_code, v_conv_cycle.next_action_due_at,
        coalesce(v_conv_cycle.acquisition_source_channel, v_source_channel), v_source_channel, v_now,
        coalesce(v_conv_cycle.target_project_id, v_owner_contact.desired_project_id),
        coalesce(v_conv_cycle.target_industrial_park_id, v_owner_contact.desired_industrial_park_id),
        v_conv_cycle.target_brief_id,
        v_conv_cycle.has_new_inbound_touch, v_conv_cycle.reapplied_after_dnc or v_owner_contact.do_not_contact,
        v_now, v_now
      ) returning * into v_final_cycle;

      insert into public.crm_care_cycle_tags (care_cycle_id, tag_id, tagged_by_app_user_id, tagged_at)
      select v_final_cycle.care_cycle_id, cct.tag_id, cct.tagged_by_app_user_id, cct.tagged_at
        from public.crm_care_cycle_tags cct
       where cct.care_cycle_id = v_conv_cycle.care_cycle_id
      on conflict (care_cycle_id, tag_id) do nothing;
    else
      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        acquisition_source_channel, latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_existing_owner_id, 'QUEUED', 'NEW',
        v_source_channel, v_source_channel, v_now,
        v_owner_contact.desired_project_id, v_owner_contact.desired_industrial_park_id,
        v_owner_contact.do_not_contact, v_now, v_now
      ) returning * into v_final_cycle;
    end if;

    update public.crm_conversations cv
       set contact_id = v_final_contact_id,
           care_cycle_id = v_final_cycle.care_cycle_id,
           has_phone = true,
           version = cv.version + 1
     where cv.conversation_id = v_conv.conversation_id
     returning * into v_conv;
  else
    -- Attach phone directly to conversation's current contact
    select ct.* into v_owner_contact
      from public.crm_contacts ct
     where ct.contact_id = v_conv.contact_id
     for update;

    if not v_can_manage and (
      coalesce(v_owner_contact.do_not_contact, false)
      or exists (
        select 1
          from public.crm_care_cycles sc
         where sc.contact_id = v_conv.contact_id
           and coalesce(sc.archived_to_stop_care, false)
      )
    ) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;

    select c.* into v_final_cycle
      from public.crm_care_cycles c
     where c.contact_id = v_conv.contact_id
       and c.queue_state in ('QUEUED', 'ASSIGNED')
     for update;

    if v_is_shared and v_can_manage then
      update public.crm_contact_phones
         set is_shared_phone = true
       where phone_normalized = v_phone
         and active = true
         and is_shared_phone = false;
    end if;

    insert into public.crm_contact_phones (
      contact_id, phone_normalized, is_primary, is_shared_phone, active
    ) values (
      v_conv.contact_id,
      v_phone,
      not exists (
        select 1 from public.crm_contact_phones p
         where p.contact_id = v_conv.contact_id and p.active = true and p.is_primary = true
      ),
      v_is_shared,
      true
    )
    on conflict (contact_id, phone_normalized) do update
      set active = true,
          is_shared_phone = public.crm_contact_phones.is_shared_phone or excluded.is_shared_phone;

    v_final_contact_id := v_conv.contact_id;

    if v_final_cycle.care_cycle_id is null then
      insert into public.crm_care_cycles (
        contact_id, queue_state, stage,
        acquisition_source_channel, latest_source_channel, latest_source_at,
        target_project_id, target_industrial_park_id,
        reapplied_after_dnc, created_at, updated_at
      ) values (
        v_conv.contact_id, 'QUEUED', 'NEW',
        v_source_channel, v_source_channel, v_now,
        v_owner_contact.desired_project_id, v_owner_contact.desired_industrial_park_id,
        v_owner_contact.do_not_contact, v_now, v_now
      ) returning * into v_final_cycle;
    else
      update public.crm_care_cycles c
         set acquisition_source_channel = public.crm__internal_resolve_cycle_acquisition_channel(
               c.acquisition_source_channel, c.queue_state, c.care_cycle_id, v_source_channel, v_now, null
             ),
             latest_source_channel = v_source_channel,
             latest_source_at = greatest(coalesce(c.latest_source_at, v_now), v_now),
             version = c.version + 1
       where c.care_cycle_id = v_final_cycle.care_cycle_id
       returning * into v_final_cycle;
    end if;

    update public.crm_conversations cv
       set care_cycle_id = v_final_cycle.care_cycle_id,
           has_phone = true,
           version = cv.version + 1
     where cv.conversation_id = v_conv.conversation_id
     returning * into v_conv;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'conversation_id', v_conv.conversation_id,
      'contact_id', v_final_contact_id,
      'care_cycle_id', v_final_cycle.care_cycle_id,
      'phone_normalized', v_phone,
      'is_shared_phone', v_is_shared,
      'has_phone', true,
      'merged_contact', v_merged,
      'reassigned_to_protected_owner', v_reassigned_protected,
      'assigned_app_user_id', v_final_cycle.assigned_app_user_id,
      'queue_state', v_final_cycle.queue_state,
      'stage', v_final_cycle.stage
    )
  );
end;
$function$;

revoke all on function public.crm_attach_phone_to_social_contact_v1(
  uuid, uuid, uuid, text, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_attach_phone_to_social_contact_v1(
  uuid, uuid, uuid, text, boolean, text
) to service_role;


-- SECTION 16: crm_get_analytics_summary_v1
create or replace function public.crm_get_analytics_summary_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_date_from date default null,
  p_date_to date default null,
  p_source_channel text default null,
  p_campaign_id uuid default null,
  p_project_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := public.direct_entry_authorization_date();
  v_date_to date := coalesce(p_date_to, v_today_vn);
  v_date_from date := coalesce(p_date_from, v_date_to - 29);
  v_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_source_channel)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_funnel jsonb;
  v_by_channel jsonb := '[]'::jsonb;
  v_by_campaign jsonb := '[]'::jsonb;
  v_by_staff jsonb := '[]'::jsonb;
  v_by_project jsonb := '[]'::jsonb;
  v_by_tag jsonb := '[]'::jsonb;
  v_by_channel_account jsonb := '[]'::jsonb;
  v_by_branch jsonb := '[]'::jsonb;
  v_omnichannel jsonb;
  v_access jsonb;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'BOD_ANALYTICS');
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );

  if v_date_from > v_date_to then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_channel is not null and v_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  with scoped_cycles as materialized (
    select
      c.care_cycle_id,
      c.queue_state,
      c.stage,
      c.assigned_app_user_id,
      c.first_attempt_at,
      c.last_meaningful_touch_at,
      c.next_action_due_at,
      c.latest_source_channel,
      c.source_channel_account_id,
      c.source_branch_id,
      c.source_external_account_id,
      c.source_external_account_name,
      c.target_project_id,
      coalesce(
        (
          select ls0.source_channel
            from public.crm_lead_sources ls0
           where ls0.care_cycle_id = c.care_cycle_id
           order by ls0.captured_at asc, ls0.lead_source_id asc
           limit 1
        ),
        c.latest_source_channel
      ) as origin_channel
    from public.crm_care_cycles c
    where (c.created_at at time zone 'Asia/Ho_Chi_Minh')::date between v_date_from and v_date_to
      and (not v_is_branch_scoped or c.source_branch_id = any(v_managed_branch_ids))
      and (v_channel is null or c.latest_source_channel = v_channel)
      and (v_project_id is null or c.target_project_id = v_project_id)
      and (
        p_campaign_id is null
        or exists (
          select 1 from public.crm_lead_sources ls
           where ls.care_cycle_id = c.care_cycle_id
             and ls.campaign_id = p_campaign_id
        )
      )
  ),
  confirmed_cycles as materialized (
    select distinct cv.care_cycle_id, cv.marketing_owner_app_user_id
      from public.crm_conversions cv
     where cv.status = 'CONFIRMED'
       and cv.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
  ),
  scoped_sources as materialized (
    select ls.lead_source_id, ls.care_cycle_id, ls.source_channel, ls.campaign_id,
           ls.channel_account_id, ls.source_branch_id, ls.external_account_id, ls.external_account_name
      from public.crm_lead_sources ls
     where ls.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
       and (v_channel is null or ls.source_channel = v_channel)
       and (p_campaign_id is null or ls.campaign_id = p_campaign_id)
  ),
  cycle_attempt_counts as materialized (
    select
      atp.care_cycle_id,
      pg_catalog.count(*)::integer as attempt_count
    from public.crm_contact_attempts atp
    where atp.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
    group by atp.care_cycle_id
  ),
  cycle_appt_counts as materialized (
    select
      a.care_cycle_id,
      pg_catalog.count(*)::integer as scheduled_count
    from public.crm_appointments a
    where a.care_cycle_id in (select sc.care_cycle_id from scoped_cycles sc)
      and a.status = 'SCHEDULED'
    group by a.care_cycle_id
  ),
  scoped_conversations as materialized (
    select
      cv.conversation_id,
      ca.channel_kind,
      cv.has_phone,
      cv.waiting_agent_reply_since,
      cv.first_agent_reply_at,
      cv.created_at,
      c.queue_state
    from public.crm_conversations cv
    join public.crm_channel_accounts ca
      on ca.channel_account_id = cv.channel_account_id
    left join lateral (
      select c0.*
        from public.crm_care_cycles c0
       where c0.contact_id = cv.contact_id
         and (
           c0.queue_state in ('ASSIGNED', 'QUEUED')
           or c0.care_cycle_id = cv.care_cycle_id
         )
       order by (c0.queue_state in ('ASSIGNED', 'QUEUED')) desc,
                (c0.care_cycle_id = cv.care_cycle_id) desc,
                c0.created_at desc
       limit 1
    ) c on true
    where (cv.created_at at time zone 'Asia/Ho_Chi_Minh')::date between v_date_from and v_date_to
      and (not v_is_branch_scoped or coalesce(c.source_branch_id, ca.branch_id) = any(v_managed_branch_ids))
      and (
        v_channel is null
        or (case when ca.channel_kind = 'ZALO_OA' then 'ZALO_OA' else 'FACEBOOK' end) = v_channel
      )
      and (v_project_id is null or c.target_project_id = v_project_id)
      and (
        p_campaign_id is null
        or exists (
          select 1 from public.crm_lead_sources ls
           where ls.care_cycle_id = coalesce(c.care_cycle_id, cv.care_cycle_id)
             and ls.campaign_id = p_campaign_id
        )
      )
  )
  select
    (
      select pg_catalog.jsonb_build_object(
        'total_cycles', pg_catalog.count(*)::integer,
        'queued_count', pg_catalog.count(*) filter (where sc.queue_state = 'QUEUED')::integer,
        'assigned_count', pg_catalog.count(*) filter (where sc.queue_state = 'ASSIGNED')::integer,
        'contacting_count', pg_catalog.count(*) filter (where sc.stage = 'CONTACTING')::integer,
        'interview_scheduled_count', pg_catalog.count(*) filter (where sc.stage = 'INTERVIEW_SCHEDULED')::integer,
        'pending_intake_count', pg_catalog.count(*) filter (where sc.stage = 'PENDING_INTAKE')::integer,
        'waiting_intake_count', 0,
        'converted_count', pg_catalog.count(*) filter (where sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)::integer,
        'closed_no_convert_count', pg_catalog.count(*) filter (where sc.stage = 'CLOSED_NO_CONVERT')::integer,
        'pending_reconcile_count', (
          select pg_catalog.count(*)::integer
            from public.crm_conversions cv
           where cv.status = 'PENDING_RECONCILE'
             and cv.care_cycle_id in (select x.care_cycle_id from scoped_cycles x)
        ),
        'conversion_rate_pct', case
          when pg_catalog.count(*) = 0 then 0
          else pg_catalog.round(
            (pg_catalog.count(*) filter (where sc.stage = 'CONVERTED' or cc.care_cycle_id is not null))::numeric * 100.0
            / pg_catalog.count(*)::numeric,
            2
          )
        end,
        'first_contacted_count', pg_catalog.count(*) filter (where sc.first_attempt_at is not null)::integer,
        'total_attempts_count', coalesce(pg_catalog.sum(coalesce(cac.attempt_count, 0)), 0)::integer,
        'scheduled_appointments_count', coalesce(pg_catalog.sum(coalesce(cap.scheduled_count, 0)), 0)::integer,
        'overdue_open_count', pg_catalog.count(*) filter (
          where sc.queue_state = 'ASSIGNED'
            and sc.next_action_due_at is not null
            and sc.next_action_due_at < v_now
        )::integer,
        'converted_new_lead_count', pg_catalog.count(*) filter (
          where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
            and sc.origin_channel in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OTHER')
        )::integer,
        'converted_recare_off_count', pg_catalog.count(*) filter (
          where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
            and sc.origin_channel = 'OFFBOARDING'
        )::integer
      )
      from scoped_cycles sc
      left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
      left join cycle_attempt_counts cac on cac.care_cycle_id = sc.care_cycle_id
      left join cycle_appt_counts cap on cap.care_cycle_id = sc.care_cycle_id
    ),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'source_channel', ch.source_channel,
          'lead_source_count', ch.lead_source_count,
          'cycle_count', ch.cycle_count,
          'converted_count', ch.converted_count,
          'conversion_rate_pct', case
            when ch.cycle_count = 0 then 0
            else pg_catalog.round(ch.converted_count::numeric * 100.0 / ch.cycle_count::numeric, 2)
          end
        )
        order by ch.cycle_count desc, ch.source_channel asc
      )
      from (
        select
          ss.source_channel,
          pg_catalog.count(ss.lead_source_id)::integer as lead_source_count,
          pg_catalog.count(distinct ss.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_sources ss
        left join confirmed_cycles cc on cc.care_cycle_id = ss.care_cycle_id
        group by ss.source_channel
      ) ch
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'campaign_id', cp.campaign_id,
          'campaign_code', cp.code,
          'campaign_name', cp.name,
          'lead_source_count', cp.lead_source_count,
          'cycle_count', cp.cycle_count,
          'converted_count', cp.converted_count,
          'conversion_rate_pct', case
            when cp.cycle_count = 0 then 0
            else pg_catalog.round(cp.converted_count::numeric * 100.0 / cp.cycle_count::numeric, 2)
          end
        )
        order by cp.cycle_count desc, cp.code asc
      )
      from (
        select
          cm.campaign_id,
          cm.code,
          cm.name,
          pg_catalog.count(ss.lead_source_id)::integer as lead_source_count,
          pg_catalog.count(distinct ss.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_sources ss
        join public.crm_campaigns cm on cm.campaign_id = ss.campaign_id
        left join confirmed_cycles cc on cc.care_cycle_id = ss.care_cycle_id
        group by cm.campaign_id, cm.code, cm.name
      ) cp
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'app_user_id', st.staff_app_user_id,
          'display_name', st.display_name,
          'assigned_cycle_count', st.assigned_cycle_count,
          'meaningful_touched_count', st.meaningful_touched_count,
          'converted_count', st.converted_count,
          'conversion_rate_pct', case
            when st.assigned_cycle_count = 0 then 0
            else pg_catalog.round(st.converted_count::numeric * 100.0 / st.assigned_cycle_count::numeric, 2)
          end,
          'first_contacted_count', st.first_contacted_count,
          'total_attempts_count', st.total_attempts_count,
          'scheduled_appointments_count', st.scheduled_appointments_count,
          'overdue_open_count', st.overdue_open_count,
          'converted_new_lead_count', st.converted_new_lead_count,
          'converted_recare_off_count', st.converted_recare_off_count
        )
        order by st.converted_count desc, st.assigned_cycle_count desc, st.display_name asc
      )
      from (
        select
          coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id) as staff_app_user_id,
          public.crm__internal_resolve_user_display_name(u.app_user_id) as display_name,
          pg_catalog.count(distinct sc.care_cycle_id)::integer as assigned_cycle_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (where sc.last_meaningful_touch_at is not null)::integer as meaningful_touched_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (where sc.first_attempt_at is not null)::integer as first_contacted_count,
          coalesce(pg_catalog.sum(coalesce(cac.attempt_count, 0)), 0)::integer as total_attempts_count,
          coalesce(pg_catalog.sum(coalesce(cap.scheduled_count, 0)), 0)::integer as scheduled_appointments_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where sc.queue_state = 'ASSIGNED'
              and sc.next_action_due_at is not null
              and sc.next_action_due_at < v_now
          )::integer as overdue_open_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
              and sc.origin_channel in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OTHER')
          )::integer as converted_new_lead_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where (sc.stage = 'CONVERTED' or cc.care_cycle_id is not null)
              and sc.origin_channel = 'OFFBOARDING'
          )::integer as converted_recare_off_count
        from scoped_cycles sc
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        left join cycle_attempt_counts cac on cac.care_cycle_id = sc.care_cycle_id
        left join cycle_appt_counts cap on cap.care_cycle_id = sc.care_cycle_id
        join public.direct_entry_app_users u
          on u.app_user_id = coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id)
        where coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id) is not null
          and (not v_is_branch_scoped or public.crm__internal_user_in_branches(u.app_user_id, v_managed_branch_ids))
        group by coalesce(cc.marketing_owner_app_user_id, sc.assigned_app_user_id), u.app_user_id
      ) st
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'project_id', pr.project_id,
          'project_name', pr.display_name,
          'cycle_count', pr.cycle_count,
          'converted_count', pr.converted_count,
          'conversion_rate_pct', case
            when pr.cycle_count = 0 then 0
            else pg_catalog.round(pr.converted_count::numeric * 100.0 / pr.cycle_count::numeric, 2)
          end
        )
        order by pr.cycle_count desc, pr.project_id asc
      )
      from (
        select
          sc.target_project_id as project_id,
          coalesce(p.display_name, sc.target_project_id) as display_name,
          pg_catalog.count(distinct sc.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_cycles sc
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        left join public.direct_entry_projects p on p.project_id = sc.target_project_id
        where sc.target_project_id is not null
        group by sc.target_project_id, p.display_name
      ) pr
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'tag_id', tg.tag_id,
          'code', tg.code,
          'label', tg.label,
          'color_key', tg.color_key,
          'cycle_count', tg.cycle_count,
          'converted_count', tg.converted_count,
          'conversion_rate_pct', case
            when tg.cycle_count = 0 then 0
            else pg_catalog.round(tg.converted_count::numeric * 100.0 / tg.cycle_count::numeric, 2)
          end
        )
        order by tg.cycle_count desc, tg.sort_order asc, tg.code asc
      )
      from (
        select
          t.tag_id,
          t.code,
          t.label,
          t.color_key,
          t.sort_order,
          pg_catalog.count(distinct cct.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct sc.care_cycle_id) filter (
            where sc.stage = 'CONVERTED' or cc.care_cycle_id is not null
          )::integer as converted_count
        from public.crm_care_cycle_tags cct
        join public.crm_tags t on t.tag_id = cct.tag_id
        join scoped_cycles sc on sc.care_cycle_id = cct.care_cycle_id
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        group by t.tag_id, t.code, t.label, t.color_key, t.sort_order
      ) tg
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'channel_account_id', caa.channel_account_id,
          'external_account_id', caa.external_account_id,
          'channel_name', caa.channel_name,
          'branch_id', caa.branch_id,
          'branch_name', caa.branch_name,
          'lead_source_count', caa.lead_source_count,
          'cycle_count', caa.cycle_count,
          'converted_count', caa.converted_count,
          'conversion_rate_pct', case
            when caa.cycle_count = 0 then 0
            else pg_catalog.round(caa.converted_count::numeric * 100.0 / caa.cycle_count::numeric, 2)
          end
        )
        order by caa.cycle_count desc, caa.channel_name asc
      )
      from (
        select
          ss.channel_account_id,
          coalesce(ca.external_account_id, ss.external_account_id) as external_account_id,
          coalesce(ca.display_name, ss.external_account_name, ss.external_account_id) as channel_name,
          coalesce(ca.branch_id, ss.source_branch_id) as branch_id,
          br.display_name as branch_name,
          pg_catalog.count(ss.lead_source_id)::integer as lead_source_count,
          pg_catalog.count(distinct ss.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_sources ss
        left join public.crm_channel_accounts ca
          on ca.channel_account_id = ss.channel_account_id
        left join public.attendance_branches br
          on br.branch_id = coalesce(ca.branch_id, ss.source_branch_id)
        left join confirmed_cycles cc
          on cc.care_cycle_id = ss.care_cycle_id
        where ss.channel_account_id is not null or ss.external_account_id is not null
        group by
          ss.channel_account_id,
          coalesce(ca.external_account_id, ss.external_account_id),
          coalesce(ca.display_name, ss.external_account_name, ss.external_account_id),
          coalesce(ca.branch_id, ss.source_branch_id),
          br.display_name
      ) caa
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'branch_id', brr.branch_id,
          'branch_code', brr.branch_code,
          'branch_name', brr.branch_name,
          'cycle_count', brr.cycle_count,
          'converted_count', brr.converted_count,
          'conversion_rate_pct', case
            when brr.cycle_count = 0 then 0
            else pg_catalog.round(brr.converted_count::numeric * 100.0 / brr.cycle_count::numeric, 2)
          end
        )
        order by brr.cycle_count desc, brr.branch_name asc
      )
      from (
        select
          sc.source_branch_id as branch_id,
          br.branch_code,
          coalesce(br.display_name, 'Chưa gắn chi nhánh') as branch_name,
          pg_catalog.count(distinct sc.care_cycle_id)::integer as cycle_count,
          pg_catalog.count(distinct cc.care_cycle_id)::integer as converted_count
        from scoped_cycles sc
        left join public.attendance_branches br on br.branch_id = sc.source_branch_id
        left join confirmed_cycles cc on cc.care_cycle_id = sc.care_cycle_id
        where sc.source_branch_id is not null
        group by sc.source_branch_id, br.branch_code, br.display_name
      ) brr
    ), '[]'::jsonb),
    (
      select pg_catalog.jsonb_build_object(
        'total_conversations', pg_catalog.count(*)::integer,
        'zalo_conversations', pg_catalog.count(*) filter (where sv.channel_kind = 'ZALO_OA')::integer,
        'facebook_conversations', pg_catalog.count(*) filter (where sv.channel_kind = 'FACEBOOK_PAGE')::integer,
        'phone_captured_count', pg_catalog.count(*) filter (where sv.has_phone = true)::integer,
        'sla_breached_open_count', pg_catalog.count(*) filter (
          where sv.waiting_agent_reply_since is not null
            and sv.waiting_agent_reply_since <= v_now - interval '10 minutes'
            and coalesce(sv.queue_state, 'OPEN') <> 'CLOSED'
        )::integer,
        'avg_first_response_seconds', pg_catalog.round(
          pg_catalog.avg(
            greatest(0, extract(epoch from (sv.first_agent_reply_at - sv.created_at)))
          ) filter (where sv.first_agent_reply_at is not null)
        )::integer
      )
      from scoped_conversations sv
    )
  into v_funnel, v_by_channel, v_by_campaign, v_by_staff, v_by_project, v_by_tag, v_by_channel_account, v_by_branch, v_omnichannel;

  return pg_catalog.jsonb_build_object(
    'date_from', v_date_from,
    'date_to', v_date_to,
    'funnel', v_funnel,
    'by_source_channel', v_by_channel,
    'by_campaign', v_by_campaign,
    'by_mkt_staff', v_by_staff,
    'by_project', v_by_project,
    'by_tag', v_by_tag,
    'by_channel_account', v_by_channel_account,
    'by_branch', v_by_branch,
    'omnichannel', v_omnichannel
  );
end;
$function$;

revoke all on function public.crm_get_analytics_summary_v1(
  uuid, uuid, date, date, text, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_get_analytics_summary_v1(
  uuid, uuid, date, date, text, uuid, text
) to service_role;


-- SECTION 17: crm_list_dispatch_weights_v1
create or replace function public.crm_list_dispatch_weights_v1(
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
  v_access jsonb;
  v_is_full_admin boolean;
  v_roles text[];
  v_can_view boolean;
  v_can_manage_telesale boolean;
  v_can_edit_weights boolean;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_auto_dispatch boolean := false;
  v_auto_assign_ads boolean := true;
  v_active_telesale_count integer := 0;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_cutoff_7d timestamptz := v_now - interval '7 days';
  v_items jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ACCESS');
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );
  v_is_full_admin := coalesce((v_access->>'is_full_admin')::boolean, false);
  v_roles := coalesce(
    array(
      select pg_catalog.jsonb_array_elements_text(coalesce(v_access->'roles', '[]'::jsonb))
    ),
    array[]::text[]
  );

  v_can_view := coalesce((v_access->>'can_view_bod_analytics')::boolean, false)
             or coalesce((v_access->>'can_manage_crm')::boolean, false)
             or coalesce((v_access->>'can_admin_crm')::boolean, false);
  if not v_can_view then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  v_can_manage_telesale := (not v_is_branch_scoped) and (
    v_is_full_admin
    or ('CRM_ADMIN' = any(v_roles))
    or ('CRM_MANAGER' = any(v_roles))
  );
  v_can_edit_weights := v_can_manage_telesale
                     or v_is_branch_scoped
                     or ('CRM_BOD_VIEWER' = any(v_roles));

  select coalesce(p.auto_weighted_dispatch_enabled, false),
         coalesce(p.auto_assign_ads_lead_to_telesale, true)
    into v_auto_dispatch, v_auto_assign_ads
    from public.crm_policy_settings p
   where p.policy_key = 'DEFAULT';

  select pg_catalog.count(*)::integer
    into v_active_telesale_count
    from public.direct_entry_app_users u
    join public.crm_agent_dispatch_weights w
      on w.app_user_id = u.app_user_id
   where u.enabled = true
     and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
     and w.is_telesale = true
     and w.auto_dispatch_enabled = true
     and w.allocation_weight > 0
     and (not v_is_branch_scoped or public.crm__internal_user_in_branches(u.app_user_id, v_managed_branch_ids));

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'app_user_id', r.app_user_id,
        'employee_code', r.employee_code,
        'display_name', r.display_name,
        'department_name', r.department_name,
        'branch_ids', pg_catalog.to_jsonb(r.branch_ids),
        'branch_names', pg_catalog.to_jsonb(r.branch_names),
        'is_telesale', r.is_telesale,
        'has_base_crm_role', r.has_base_crm_role,
        'allocation_weight', r.allocation_weight,
        'auto_dispatch_enabled', r.auto_dispatch_enabled,
        'max_open_assigned', r.max_open_assigned,
        'weight_source', r.weight_source,
        'note', r.note,
        'version', r.version,
        'open_assigned_count', r.open_assigned_count,
        'overdue_open_count', r.overdue_open_count,
        'assigned_last_7d_count', r.assigned_last_7d_count,
        'converted_last_7d_count', r.converted_last_7d_count
      )
      order by r.is_telesale desc, r.display_name asc, r.app_user_id asc
    ),
    '[]'::jsonb
  )
    into v_items
    from (
      select
        u.app_user_id,
        op.employee_code,
        public.crm__internal_resolve_user_display_name(u.app_user_id) as display_name,
        coalesce(
          (
            select d.name
              from public.organization_person_department_memberships opdm
              join public.organization_departments d
                on d.department_id = opdm.department_id
               and d.is_active = true
             where opdm.person_id = op.person_id
               and opdm.ended_at is null
               and opdm.started_at <= v_now
             order by opdm.started_at desc, opdm.membership_id desc
             limit 1
          ),
          (
            select d.name
              from public.authz_user_group_members m
              join public.authz_user_groups g
                on g.group_id = m.group_id
               and g.active = true
               and g.team_id is null
               and g.is_system_admin = false
              join public.organization_departments d
                on d.department_id = g.department_id
               and d.is_active = true
             where m.app_user_id = u.app_user_id
               and m.ended_at is null
               and m.started_at <= v_now
             order by d.name asc
             limit 1
          )
        ) as department_name,
        public.crm__internal_user_branch_ids(u.app_user_id) as branch_ids,
        coalesce(
          array(
            select b.display_name
              from public.attendance_branches b
             where b.branch_id = any(public.crm__internal_user_branch_ids(u.app_user_id))
             order by pg_catalog.lower(b.display_name) asc, b.branch_code asc
          ),
          array[]::text[]
        ) as branch_names,
        coalesce(w.is_telesale, false) as is_telesale,
        (
          public.crm__internal_is_full_admin(u.app_user_id)
          or exists (
            select 1
              from public.authz_user_group_members m
              join public.authz_user_groups g
                on g.group_id = m.group_id
               and g.active = true
               and g.team_id is null
               and g.is_system_admin = false
              join public.organization_departments d
                on d.department_id = g.department_id
               and d.is_active = true
              join public.authz_user_group_module_roles mr
                on mr.group_id = g.group_id
               and mr.module_code = 'crm'
               and mr.role_code in ('CRM_AGENT', 'CRM_MANAGER', 'CRM_ADMIN')
               and mr.ended_at is null
               and mr.started_at <= v_now
             where m.app_user_id = u.app_user_id
               and m.ended_at is null
               and m.started_at <= v_now
          )
        ) as has_base_crm_role,
        coalesce(w.allocation_weight, 1.00) as allocation_weight,
        coalesce(w.auto_dispatch_enabled, true) as auto_dispatch_enabled,
        w.max_open_assigned,
        coalesce(w.weight_source, 'MANUAL_BOD') as weight_source,
        w.note,
        coalesce(w.version, 0) as version,
        (
          select pg_catalog.count(*)::integer
            from public.crm_care_cycles c
           where c.queue_state = 'ASSIGNED'
             and c.assigned_app_user_id = u.app_user_id
             and (not v_is_branch_scoped or c.source_branch_id = any(v_managed_branch_ids))
        ) as open_assigned_count,
        (
          select pg_catalog.count(*)::integer
            from public.crm_care_cycles c
           where c.queue_state = 'ASSIGNED'
             and c.assigned_app_user_id = u.app_user_id
             and c.next_action_due_at is not null
             and c.next_action_due_at < v_now
             and (not v_is_branch_scoped or c.source_branch_id = any(v_managed_branch_ids))
        ) as overdue_open_count,
        (
          select pg_catalog.count(*)::integer
            from public.crm_care_cycles c
           where c.assigned_app_user_id = u.app_user_id
             and c.assigned_at >= v_cutoff_7d
             and (not v_is_branch_scoped or c.source_branch_id = any(v_managed_branch_ids))
        ) as assigned_last_7d_count,
        (
          select pg_catalog.count(*)::integer
            from public.crm_conversions cv
           where cv.marketing_owner_app_user_id = u.app_user_id
             and cv.status = 'CONFIRMED'
             and cv.confirmed_at >= v_cutoff_7d
             and (
               not v_is_branch_scoped
               or exists (
                 select 1
                   from public.crm_care_cycles cx
                  where cx.care_cycle_id = cv.care_cycle_id
                    and cx.source_branch_id = any(v_managed_branch_ids)
               )
             )
        ) as converted_last_7d_count
      from public.direct_entry_app_users u
      left join public.crm_agent_dispatch_weights w
        on w.app_user_id = u.app_user_id
      left join public.organization_persons op
        on op.person_id = public.crm__internal_resolve_active_person_id(u.app_user_id)
     where u.enabled = true
       and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
       and (
         (v_is_branch_scoped and coalesce(w.is_telesale, false) = true and public.crm__internal_user_in_branches(u.app_user_id, v_managed_branch_ids))
         or (
           not v_is_branch_scoped
           and (
             v_can_manage_telesale
             or public.crm__internal_user_can_operate_leads(u.app_user_id)
           )
         )
       )
    ) r;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'can_edit_weights', v_can_edit_weights,
    'can_manage_telesale', v_can_manage_telesale,
    'auto_weighted_dispatch_enabled', v_auto_dispatch,
    'auto_assign_ads_lead_to_telesale', v_auto_assign_ads,
    'active_telesale_count', v_active_telesale_count
  );
end;
$function$;

revoke all on function public.crm_list_dispatch_weights_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_dispatch_weights_v1(uuid, uuid)
  to service_role;


-- SECTION 18: crm_upsert_dispatch_weight_v2
create or replace function public.crm_upsert_dispatch_weight_v2(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_target_app_user_id uuid,
  p_allocation_weight numeric,
  p_auto_dispatch_enabled boolean default true,
  p_max_open_assigned integer default null,
  p_note text default null,
  p_expected_version integer default null,
  p_idempotency_key text default null,
  p_is_telesale boolean default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_is_full_admin boolean;
  v_roles text[];
  v_can_manage_telesale boolean;
  v_can_edit_weights boolean;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'UPSERT_DISPATCH_WEIGHT';
  v_weight numeric(5,2);
  v_enabled boolean := p_auto_dispatch_enabled;
  v_note text := nullif(pg_catalog.btrim(p_note), '');
  v_hash text;
  v_replayed jsonb;
  v_existing public.crm_agent_dispatch_weights%rowtype;
  v_saved public.crm_agent_dispatch_weights%rowtype;
  v_current_is_telesale boolean := false;
  v_next_is_telesale boolean := false;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ACCESS');
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );
  v_is_full_admin := coalesce((v_access->>'is_full_admin')::boolean, false);
  v_roles := coalesce(
    array(
      select pg_catalog.jsonb_array_elements_text(coalesce(v_access->'roles', '[]'::jsonb))
    ),
    array[]::text[]
  );

  v_can_manage_telesale := (not v_is_branch_scoped) and (
    v_is_full_admin
    or ('CRM_ADMIN' = any(v_roles))
    or ('CRM_MANAGER' = any(v_roles))
  );
  v_can_edit_weights := v_can_manage_telesale
                     or v_is_branch_scoped
                     or ('CRM_BOD_VIEWER' = any(v_roles));

  if not v_can_edit_weights then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if p_target_app_user_id is null
     or p_allocation_weight is null
     or p_allocation_weight < 0
     or p_allocation_weight > 10.00
     or v_enabled is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_weight := pg_catalog.round(p_allocation_weight, 2);
  if v_weight < 0 or v_weight > 10.00 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if p_max_open_assigned is not null and p_max_open_assigned not between 1 and 5000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_note is not null and (pg_catalog.char_length(v_note) > 300 or v_note ~ '[\x00-\x1F\x7F]') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_expected_version is not null and p_expected_version < 0 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  -- Strictly require active internal employee (never Partner/Worker or disabled accounts)
  if not exists (
    select 1
      from public.direct_entry_app_users u
     where u.app_user_id = p_target_app_user_id
       and u.enabled = true
  ) or public.direct_entry_authz__internal_is_external_account(p_target_app_user_id) then
    raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'target_app_user_id', p_target_app_user_id,
      'allocation_weight', v_weight,
      'auto_dispatch_enabled', v_enabled,
      'max_open_assigned', p_max_open_assigned,
      'note', v_note,
      'expected_version', p_expected_version,
      'is_telesale', p_is_telesale
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('dispatch_weight:' || p_target_app_user_id::text)
  );

  select w.*
    into v_existing
    from public.crm_agent_dispatch_weights w
   where w.app_user_id = p_target_app_user_id
   for update;

  v_current_is_telesale := coalesce(v_existing.is_telesale, false);
  v_next_is_telesale := coalesce(p_is_telesale, v_current_is_telesale);

  -- Branch Leader & CRM_BOD_VIEWER cannot toggle is_telesale
  if not v_can_manage_telesale then
    if p_is_telesale is not null and p_is_telesale is distinct from v_current_is_telesale then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;
    if v_is_branch_scoped then
      if not v_current_is_telesale
         or not public.crm__internal_user_in_branches(p_target_app_user_id, v_managed_branch_ids) then
        raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
      end if;
    elsif not public.crm__internal_user_can_operate_leads(p_target_app_user_id) then
      raise exception 'CRM_TARGET_USER_INVALID' using errcode = 'PT400';
    end if;
  end if;

  if v_existing.app_user_id is null then
    if p_expected_version is not null and p_expected_version <> 0 then
      raise exception 'VERSION_CONFLICT'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('current_version', 0)::text;
    end if;

    insert into public.crm_agent_dispatch_weights (
      app_user_id, allocation_weight, auto_dispatch_enabled,
      max_open_assigned, weight_source, note, is_telesale, updated_by_app_user_id
    ) values (
      p_target_app_user_id, v_weight, v_enabled,
      p_max_open_assigned, 'MANUAL_BOD', v_note, v_next_is_telesale, p_app_user_id
    ) returning * into v_saved;
  else
    if p_expected_version is not null and v_existing.version <> p_expected_version then
      raise exception 'VERSION_CONFLICT'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('current_version', v_existing.version)::text;
    end if;

    update public.crm_agent_dispatch_weights w
       set allocation_weight = v_weight,
           auto_dispatch_enabled = v_enabled,
           max_open_assigned = p_max_open_assigned,
           weight_source = 'MANUAL_BOD',
           note = v_note,
           is_telesale = v_next_is_telesale,
           updated_by_app_user_id = p_app_user_id,
           version = w.version + 1
     where w.app_user_id = p_target_app_user_id
     returning * into v_saved;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'weight', pg_catalog.jsonb_build_object(
        'app_user_id', v_saved.app_user_id,
        'is_telesale', v_saved.is_telesale,
        'allocation_weight', v_saved.allocation_weight,
        'auto_dispatch_enabled', v_saved.auto_dispatch_enabled,
        'max_open_assigned', v_saved.max_open_assigned,
        'weight_source', v_saved.weight_source,
        'note', v_saved.note,
        'updated_by_app_user_id', v_saved.updated_by_app_user_id,
        'version', v_saved.version,
        'created_at', public.crm__internal_iso_utc(v_saved.created_at),
        'updated_at', public.crm__internal_iso_utc(v_saved.updated_at)
      )
    )
  );
end;
$function$;

revoke all on function public.crm_upsert_dispatch_weight_v2(
  uuid, uuid, uuid, numeric, boolean, integer, text, integer, text, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.crm_upsert_dispatch_weight_v2(
  uuid, uuid, uuid, numeric, boolean, integer, text, integer, text, boolean
) to service_role;


-- SECTION 19: crm_upsert_tag_v1
create or replace function public.crm_upsert_tag_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_tag_id uuid default null,
  p_expected_version integer default null,
  p_code text default null,
  p_label text default null,
  p_color_key text default 'blue',
  p_stage_hint text default null,
  p_sort_order integer default 100,
  p_active boolean default true,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'UPSERT_TAG';
  v_code text := nullif(pg_catalog.upper(pg_catalog.btrim(p_code)), '');
  v_label text := nullif(pg_catalog.btrim(p_label), '');
  v_color_key text := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_color_key, 'blue'))), '');
  v_stage_hint text := nullif(pg_catalog.upper(pg_catalog.btrim(p_stage_hint)), '');
  v_sort_order integer := coalesce(p_sort_order, 100);
  v_active boolean := coalesce(p_active, true);
  v_hash text;
  v_replayed jsonb;
  v_existing public.crm_tags%rowtype;
  v_saved public.crm_tags%rowtype;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'MANAGE');
  if coalesce((v_access->>'is_branch_scoped_manager')::boolean, false) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if v_color_key is null
     or v_color_key not in ('sky', 'teal', 'blue', 'indigo', 'amber', 'emerald', 'orange', 'rose', 'violet', 'slate') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_stage_hint is not null
     and v_stage_hint not in ('NEW', 'CONTACTING', 'INTERVIEW_SCHEDULED', 'PENDING_INTAKE', 'CONVERTED', 'CLOSED_NO_CONVERT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_label is not null and (
    v_label is null
    or pg_catalog.char_length(v_label) not between 1 and 80
    or v_label ~ '[\x00-\x1F\x7F]'
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_code is not null and v_code !~ '^[A-Z0-9][A-Z0-9_]{0,63}$' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_tag_id is null and (v_code is null or v_label is null) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_tag_id is not null and (p_expected_version is null or p_expected_version < 1) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'tag_id', p_tag_id,
      'expected_version', p_expected_version,
      'code', v_code,
      'label', v_label,
      'color_key', v_color_key,
      'stage_hint', v_stage_hint,
      'sort_order', v_sort_order,
      'active', v_active
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  if p_tag_id is null then
    if exists (select 1 from public.crm_tags t where t.code = v_code) then
      raise exception 'TAG_CODE_CONFLICT' using errcode = 'PT409';
    end if;

    insert into public.crm_tags (
      code, label, color_key, stage_hint, sort_order, is_system_seed, active
    ) values (
      v_code, v_label, v_color_key, v_stage_hint, v_sort_order, false, v_active
    ) returning * into v_saved;
  else
    select t.*
      into v_existing
      from public.crm_tags t
     where t.tag_id = p_tag_id
     for update;

    if not found then
      raise exception 'TAG_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_existing.version <> p_expected_version then
      raise exception 'VERSION_CONFLICT'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('current_version', v_existing.version)::text;
    end if;

    v_code := coalesce(v_code, v_existing.code);
    v_label := coalesce(v_label, v_existing.label);

    if v_existing.is_system_seed and v_code <> v_existing.code then
      raise exception 'SYSTEM_TAG_CODE_IMMUTABLE' using errcode = 'PT400';
    end if;
    if exists (select 1 from public.crm_tags t where t.code = v_code and t.tag_id <> p_tag_id) then
      raise exception 'TAG_CODE_CONFLICT' using errcode = 'PT409';
    end if;

    update public.crm_tags t
       set code = v_code,
           label = v_label,
           color_key = v_color_key,
           stage_hint = v_stage_hint,
           sort_order = v_sort_order,
           active = v_active,
           version = t.version + 1
     where t.tag_id = p_tag_id
     returning * into v_saved;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'tag', pg_catalog.jsonb_build_object(
        'tag_id', v_saved.tag_id,
        'code', v_saved.code,
        'label', v_saved.label,
        'color_key', v_saved.color_key,
        'stage_hint', v_saved.stage_hint,
        'sort_order', v_saved.sort_order,
        'is_system_seed', v_saved.is_system_seed,
        'active', v_saved.active,
        'version', v_saved.version,
        'created_at', public.crm__internal_iso_utc(v_saved.created_at),
        'updated_at', public.crm__internal_iso_utc(v_saved.updated_at)
      )
    )
  );
end;
$function$;

revoke all on function public.crm_upsert_tag_v1(
  uuid, uuid, uuid, integer, text, text, text, text, integer, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_upsert_tag_v1(
  uuid, uuid, uuid, integer, text, text, text, text, integer, boolean, text
) to service_role;


-- SECTION 20: crm_upsert_campaign_v1
create or replace function public.crm_upsert_campaign_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_campaign_id uuid default null,
  p_expected_version integer default null,
  p_code text default null,
  p_name text default null,
  p_channel_hint text default null,
  p_target_project_id text default null,
  p_target_industrial_park_id uuid default null,
  p_manager_app_user_id uuid default null,
  p_active boolean default true,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'UPSERT_CAMPAIGN';
  v_code text := nullif(pg_catalog.btrim(p_code), '');
  v_name text := nullif(pg_catalog.btrim(p_name), '');
  v_channel text := nullif(pg_catalog.upper(pg_catalog.btrim(p_channel_hint)), '');
  v_project_id text := nullif(pg_catalog.btrim(p_target_project_id), '');
  v_active boolean := coalesce(p_active, true);
  v_hash text;
  v_replayed jsonb;
  v_existing public.crm_campaigns%rowtype;
  v_saved public.crm_campaigns%rowtype;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'MANAGE');
  if coalesce((v_access->>'is_branch_scoped_manager')::boolean, false) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if v_code is null or v_code !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_name is null or pg_catalog.char_length(v_name) not between 1 and 160 or v_name ~ '[\x00-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_channel is not null and v_channel not in ('MANUAL', 'WEB_PORTAL', 'ZALO_OA', 'FACEBOOK', 'OFFBOARDING', 'OTHER') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_project_id is not null and not exists (
    select 1 from public.direct_entry_projects p where p.project_id = v_project_id
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_target_industrial_park_id is not null and not exists (
    select 1 from public.industrial_parks ip where ip.industrial_park_id = p_target_industrial_park_id
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if p_manager_app_user_id is not null and (
    not exists (select 1 from public.direct_entry_app_users u where u.app_user_id = p_manager_app_user_id and u.enabled = true)
    or public.direct_entry_authz__internal_is_external_account(p_manager_app_user_id)
  ) then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'campaign_id', p_campaign_id,
      'expected_version', p_expected_version,
      'code', v_code,
      'name', v_name,
      'channel_hint', v_channel,
      'target_project_id', v_project_id,
      'target_industrial_park_id', p_target_industrial_park_id,
      'manager_app_user_id', p_manager_app_user_id,
      'active', v_active
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  if p_campaign_id is null then
    if exists (select 1 from public.crm_campaigns cm where cm.code = v_code) then
      raise exception 'CAMPAIGN_CODE_CONFLICT' using errcode = 'PT409';
    end if;

    insert into public.crm_campaigns (
      code, name, channel_hint, target_project_id, target_industrial_park_id, manager_app_user_id, active
    ) values (
      v_code, v_name, v_channel, v_project_id, p_target_industrial_park_id, p_manager_app_user_id, v_active
    ) returning * into v_saved;
  else
    if p_expected_version is null or p_expected_version < 1 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;

    select cm.*
      into v_existing
      from public.crm_campaigns cm
     where cm.campaign_id = p_campaign_id
     for update;

    if not found then
      raise exception 'CAMPAIGN_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_existing.version <> p_expected_version then
      raise exception 'VERSION_CONFLICT'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('current_version', v_existing.version)::text;
    end if;
    if exists (select 1 from public.crm_campaigns cm where cm.code = v_code and cm.campaign_id <> p_campaign_id) then
      raise exception 'CAMPAIGN_CODE_CONFLICT' using errcode = 'PT409';
    end if;

    update public.crm_campaigns cm
       set code = v_code,
           name = v_name,
           channel_hint = v_channel,
           target_project_id = v_project_id,
           target_industrial_park_id = p_target_industrial_park_id,
           manager_app_user_id = p_manager_app_user_id,
           active = v_active,
           version = cm.version + 1
     where cm.campaign_id = p_campaign_id
     returning * into v_saved;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'campaign_id', v_saved.campaign_id,
      'code', v_saved.code,
      'name', v_saved.name,
      'channel_hint', v_saved.channel_hint,
      'target_project_id', v_saved.target_project_id,
      'target_industrial_park_id', v_saved.target_industrial_park_id,
      'manager_app_user_id', v_saved.manager_app_user_id,
      'active', v_saved.active,
      'version', v_saved.version,
      'updated_at', public.crm__internal_iso_utc(v_saved.updated_at)
    )
  );
end;
$function$;

revoke all on function public.crm_upsert_campaign_v1(
  uuid, uuid, uuid, integer, text, text, text, text, uuid, uuid, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_upsert_campaign_v1(
  uuid, uuid, uuid, integer, text, text, text, text, uuid, uuid, boolean, text
) to service_role;


-- SECTION 21: crm_list_reconcile_queue_v1
create or replace function public.crm_list_reconcile_queue_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_status text default 'PENDING_RECONCILE',
  p_page integer default 1,
  p_page_size integer default 20
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, 'PENDING_RECONCILE')));
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset bigint;
  v_total_count integer := 0;
  v_total_pages integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'RESOLVE_DISPUTE');
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );

  if v_status not in ('PENDING_RECONCILE', 'CONFIRMED', 'REJECTED', 'ALL') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  select pg_catalog.count(*)::integer
    into v_total_count
    from public.crm_conversions cv
    left join public.crm_care_cycles cy on cy.care_cycle_id = cv.care_cycle_id
   where (v_status = 'ALL' or cv.status = v_status)
     and (not v_is_branch_scoped or cy.source_branch_id = any(v_managed_branch_ids));

  v_total_pages := case
    when v_total_count = 0 then 0
    else ((v_total_count + v_page_size - 1) / v_page_size)::integer
  end;

  select coalesce(
    pg_catalog.jsonb_agg(sub.item order by sub.ord),
    '[]'::jsonb
  )
    into v_items
    from (
      select
        row_number() over (order by cv.created_at desc, cv.conversion_id desc) as ord,
        pg_catalog.jsonb_build_object(
          'conversion_id', cv.conversion_id,
          'care_cycle_id', cv.care_cycle_id,
          'contact_id', cv.contact_id,
          'contact_full_name', ct.full_name,
          'contact_primary_phone', (
            select cp.phone_normalized
              from public.crm_contact_phones cp
             where cp.contact_id = ct.contact_id and cp.active = true
             order by cp.is_primary desc, cp.created_at asc
             limit 1
          ),
          'marketing_owner_app_user_id', cv.marketing_owner_app_user_id,
          'marketing_owner_display_name', public.crm__internal_resolve_user_display_name(cv.marketing_owner_app_user_id),
          'match_tier', cv.match_tier,
          'status', cv.status,
          'protection_expires_at', public.crm__internal_iso_utc(cv.protection_expires_at),
          'worker_id', coalesce(cv.worker_id, ct.worker_id, ce.worker_id),
          'worker_code', coalesce(cwp_conv.worker_code, cwp_entry.worker_code),
          'entry_id', cv.entry_id,
          'candidate_entry_id', cv.candidate_entry_id,
          'candidate_worker_code', cwp_entry.worker_code,
          'candidate_employee_code', ce.employee_code,
          'candidate_worker_name', coalesce(cwp_entry.display_name, ce.worker_details->>'display_name'),
          'candidate_project_id', ce.project_id,
          'candidate_project_name', cprj.display_name,
          'candidate_first_work_date', ce.first_work_date,
          'candidate_intake_status', ce.intake_confirmation_status,
          'candidate_provider_type', ce.provider_type,
          'candidate_recruiter_id', ce.recruiter_id,
          'candidate_recruiter_name', case
            when ce.entry_id is null then null
            when ce.provider_type = 'vendor' then coalesce(cvnd.display_name, crec.display_name, 'Đối tác cung ứng')
            else coalesce(crec.display_name, 'Nội bộ HRP')
          end,
          'target_project_id', cv.target_project_id,
          'target_project_name', tprj.display_name,
          'match_confidence_note', public.crm__internal_format_match_confidence_note_vi(cv.match_confidence_note),
          'reconciled_by_app_user_id', cv.reconciled_by_app_user_id,
          'reconcile_reason', public.crm__internal_format_match_confidence_note_vi(cv.reconcile_reason),
          'reconciled_at', public.crm__internal_iso_utc(cv.reconciled_at),
          'confirmed_at', public.crm__internal_iso_utc(cv.confirmed_at),
          'version', cv.version,
          'created_at', public.crm__internal_iso_utc(cv.created_at)
        ) as item
      from public.crm_conversions cv
      join public.crm_contacts ct on ct.contact_id = cv.contact_id
      join public.direct_entry_app_users own on own.app_user_id = cv.marketing_owner_app_user_id
      left join public.worker_profiles cwp_conv
        on cwp_conv.worker_id = public.crm__internal_resolve_root_worker_id(coalesce(cv.worker_id, ct.worker_id))
      left join public.direct_entries ce on ce.entry_id = coalesce(cv.entry_id, cv.candidate_entry_id)
      left join public.worker_profiles cwp_entry
        on cwp_entry.worker_id = public.crm__internal_resolve_root_worker_id(ce.worker_id)
      left join public.direct_entry_projects cprj on cprj.project_id = ce.project_id
      left join public.direct_entry_projects tprj on tprj.project_id = cv.target_project_id
      left join public.recruiters crec on crec.recruiter_id = ce.recruiter_id
      left join public.vendors cvnd on cvnd.vendor_id = ce.vendor_id
      left join public.crm_care_cycles cy on cy.care_cycle_id = cv.care_cycle_id
     where (v_status = 'ALL' or cv.status = v_status)
       and (not v_is_branch_scoped or cy.source_branch_id = any(v_managed_branch_ids))
     order by cv.created_at desc, cv.conversion_id desc
     limit v_page_size
     offset v_offset
    ) sub;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'pagination', pg_catalog.jsonb_build_object(
      'page', v_page,
      'page_size', v_page_size,
      'total_count', coalesce(v_total_count, 0),
      'total_pages', coalesce(v_total_pages, 0)
    )
  );
end;
$function$;

revoke all on function public.crm_list_reconcile_queue_v1(uuid, uuid, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_reconcile_queue_v1(uuid, uuid, text, integer, integer)
  to service_role;


-- SECTION 22: crm_resolve_reconcile_conversion_v1
create or replace function public.crm_resolve_reconcile_conversion_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_conversion_id uuid,
  p_expected_version integer,
  p_decision text,
  p_reason text,
  p_entry_id uuid default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'RESOLVE_RECONCILE';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_decision text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_decision, '')));
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_conv public.crm_conversions%rowtype;
  v_lock_cycle_id uuid;
  v_pre_cand_entry_id uuid;
  v_pre_entry_id uuid;
  v_target_entry_id uuid;
  v_entry record;
  v_root_worker_id uuid;
  v_confirm_ts timestamptz;
  v_rec_sync jsonb := '{"updated":false}'::jsonb;
  v_rec_synced boolean := false;
  v_hash text;
  v_replayed jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'RESOLVE_DISPUTE');
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );

  if p_conversion_id is null or p_expected_version is null or p_expected_version < 1 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_decision not in ('APPROVE', 'REJECT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_reason is null or pg_catalog.char_length(v_reason) not between 3 and 1000 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'conversion_id', p_conversion_id,
      'expected_version', p_expected_version,
      'decision', v_decision,
      'reason', v_reason,
      'entry_id', p_entry_id
    )
  );

  v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
  if v_replayed is not null then
    return v_replayed;
  end if;

  select cv.care_cycle_id, cv.candidate_entry_id
    into v_lock_cycle_id, v_pre_cand_entry_id
    from public.crm_conversions cv
   where cv.conversion_id = p_conversion_id;

  if not found then
    raise exception 'CONVERSION_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_is_branch_scoped
     and not exists (
       select 1
         from public.crm_care_cycles c_chk
        where c_chk.care_cycle_id = v_lock_cycle_id
          and c_chk.source_branch_id = any(v_managed_branch_ids)
     ) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  v_pre_entry_id := coalesce(p_entry_id, v_pre_cand_entry_id);
  if v_decision = 'APPROVE' and v_pre_entry_id is not null then
    perform 1
      from public.direct_entry_submissions s
     where s.submission_id = (
       select e0.submission_id
         from public.direct_entries e0
        where e0.entry_id = v_pre_entry_id
     )
     for update;

    perform 1
      from public.direct_entries e0
     where e0.entry_id = v_pre_entry_id
     for update;
  end if;

  perform 1
    from public.crm_care_cycles c
   where c.care_cycle_id = v_lock_cycle_id
   for update;

  select cv.*
    into v_conv
    from public.crm_conversions cv
   where cv.conversion_id = p_conversion_id
   for update;

  if not found then
    raise exception 'CONVERSION_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_conv.status <> 'PENDING_RECONCILE' then
    raise exception 'CONVERSION_NOT_PENDING_RECONCILE' using errcode = 'PT409';
  end if;
  if v_conv.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('current_version', v_conv.version)::text;
  end if;

  if v_decision = 'REJECT' then
    update public.crm_conversions cv
       set status = 'REJECTED',
           candidate_entry_id = null,
           reconciled_by_app_user_id = p_app_user_id,
           reconcile_reason = v_reason,
           reconciled_at = v_now,
           version = cv.version + 1
     where cv.conversion_id = p_conversion_id
     returning * into v_conv;

    update public.crm_care_cycles c
       set queue_state = 'CLOSED',
           stage = 'CLOSED_NO_CONVERT',
           next_action_due_at = null,
           priority_reclaim_due_at = null,
           closed_at = coalesce(c.closed_at, v_now),
           close_reason_code = coalesce(c.close_reason_code, 'RECONCILE_REJECTED'),
           version = c.version + 1
     where c.care_cycle_id = v_conv.care_cycle_id
       and c.queue_state <> 'CLOSED'
       and c.stage = 'PENDING_INTAKE';
  else
    v_target_entry_id := coalesce(p_entry_id, v_conv.candidate_entry_id);
    if v_target_entry_id is null then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;

    perform pg_catalog.pg_advisory_xact_lock(public.crm__internal_lock_key('conv_entry:' || v_target_entry_id::text));

    select e.entry_id, e.worker_id, e.intake_confirmation_status, e.intake_confirmed_at,
           e.voided_at, e.deleted_at, s.state as submission_state
      into v_entry
      from public.direct_entries e
      join public.direct_entry_submissions s on s.submission_id = e.submission_id
     where e.entry_id = v_target_entry_id;

    if not found then
      raise exception 'ENTRY_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_entry.submission_state <> 'SUBMITTED' or v_entry.voided_at is not null or v_entry.deleted_at is not null then
      raise exception 'ENTRY_NOT_ELIGIBLE' using errcode = 'PT409';
    end if;
    if exists (
      select 1 from public.crm_conversions cx
       where cx.entry_id = v_target_entry_id
         and cx.status = 'CONFIRMED'
         and cx.conversion_id <> p_conversion_id
    ) then
      raise exception 'ENTRY_ALREADY_CONFIRMED' using errcode = 'PT409';
    end if;

    v_root_worker_id := public.crm__internal_resolve_root_worker_id(v_entry.worker_id);
    if v_root_worker_id is not null then
      update public.crm_contacts ct
         set worker_id = v_root_worker_id,
             version = ct.version + 1
       where ct.contact_id = v_conv.contact_id
         and ct.worker_id is null
         and not exists (select 1 from public.crm_contacts o where o.worker_id = v_root_worker_id);
    end if;

    if v_entry.intake_confirmation_status = 'CONFIRMED' then
      v_confirm_ts := coalesce(v_entry.intake_confirmed_at, v_now);
      update public.crm_conversions cv
         set match_tier = 'TIER3_MANAGER_RECONCILED',
             status = 'CONFIRMED',
             worker_id = coalesce(v_root_worker_id, cv.worker_id),
             entry_id = v_target_entry_id,
             candidate_entry_id = null,
             reconciled_by_app_user_id = p_app_user_id,
             reconcile_reason = v_reason,
             reconciled_at = v_now,
             confirmed_at = v_confirm_ts,
             version = cv.version + 1
       where cv.conversion_id = p_conversion_id
       returning * into v_conv;

      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CONVERTED',
             next_action_due_at = null,
             priority_reclaim_due_at = null,
             closed_at = coalesce(c.closed_at, v_confirm_ts),
             close_reason_code = coalesce(c.close_reason_code, 'CONVERTED_TIER3_RECONCILED'),
             version = c.version + 1
       where c.care_cycle_id = v_conv.care_cycle_id
         and c.queue_state <> 'CLOSED';
    else
      update public.crm_conversions cv
         set match_tier = 'TIER3_MANAGER_RECONCILED',
             status = 'WAITING_ENTRY',
             worker_id = coalesce(v_root_worker_id, cv.worker_id),
             candidate_entry_id = v_target_entry_id,
             reconciled_by_app_user_id = p_app_user_id,
             reconcile_reason = v_reason,
             reconciled_at = v_now,
             version = cv.version + 1
       where cv.conversion_id = p_conversion_id
       returning * into v_conv;
    end if;

    if v_conv.marketing_owner_app_user_id is not null then
      v_rec_sync := public.crm__internal_sync_entry_recruiter_on_approval(
        v_target_entry_id,
        v_conv.marketing_owner_app_user_id,
        p_auth_subject,
        p_app_user_id,
        v_reason
      );
      v_rec_synced := coalesce((v_rec_sync->>'updated')::boolean, false);
    end if;
  end if;

  return public.crm__internal_idem_save(
    v_scope, v_op, p_idempotency_key, v_hash,
    pg_catalog.jsonb_build_object(
      'conversion_id', v_conv.conversion_id,
      'status', v_conv.status,
      'entry_id', v_conv.entry_id,
      'candidate_entry_id', v_conv.candidate_entry_id,
      'care_cycle_id', v_conv.care_cycle_id,
      'entry_recruiter_updated', v_rec_synced,
      'updated_recruiter_id', v_rec_sync->'recruiter_id',
      'version', v_conv.version
    )
  );
end;
$function$;

revoke all on function public.crm_resolve_reconcile_conversion_v1(
  uuid, uuid, uuid, integer, text, text, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_resolve_reconcile_conversion_v1(
  uuid, uuid, uuid, integer, text, text, uuid, text
) to service_role;


-- SECTION 23: crm_list_attribution_disputes_v1
create or replace function public.crm_list_attribution_disputes_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_status text default null,
  p_page integer default 1,
  p_page_size integer default 20
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_operate boolean;
  v_can_resolve boolean;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_status text := nullif(pg_catalog.upper(pg_catalog.btrim(p_status)), '');
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset bigint;
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'ACCESS');
  v_can_operate := coalesce((v_access->>'can_operate_leads')::boolean, false);
  v_can_resolve := coalesce((v_access->>'can_resolve_disputes')::boolean, false);
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );

  if not v_can_operate and not v_can_resolve then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if v_status is not null and v_status not in ('OPEN', 'APPROVED_FOR_CLAIMANT', 'REJECTED', 'CANCELLED', 'ALL') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_status = 'ALL' then
    v_status := null;
  end if;
  if v_page < 1 or v_page_size not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  v_offset := (v_page::bigint - 1) * v_page_size::bigint;

  with scoped as (
    select d.*
      from public.crm_attribution_disputes d
     where (v_status is null or d.status = v_status)
       and (
         (v_can_resolve and (
           not v_is_branch_scoped
           or exists (
             select 1
               from public.crm_care_cycles c_chk
              where c_chk.care_cycle_id = d.care_cycle_id
                and c_chk.source_branch_id = any(v_managed_branch_ids)
           )
         ))
         or d.claimant_app_user_id = p_app_user_id
         or d.current_crm_owner_app_user_id = p_app_user_id
         or exists (
           select 1
             from public.crm_conversions cv
            where cv.conversion_id = d.conversion_id
              and cv.marketing_owner_app_user_id = p_app_user_id
         )
       )
  )
  select
    (select pg_catalog.count(*)::integer from scoped),
    coalesce((
      select pg_catalog.jsonb_agg(sub.item order by sub.ord)
        from (
          select
            row_number() over (
              order by (d.status = 'OPEN') desc,
                       (d.status = 'OPEN' and d.qlda_response_status = 'DECLINED') desc,
                       d.created_at desc,
                       d.dispute_id desc
            ) as ord,
            pg_catalog.jsonb_build_object(
              'dispute_id', d.dispute_id,
              'entry_id', d.entry_id,
              'worker_code', wp.worker_code,
              'employee_code', e.employee_code,
              'worker_name', coalesce(wp.display_name, e.worker_details->>'display_name'),
              'project_id', e.project_id,
              'project_name', prj.display_name,
              'first_work_date', e.first_work_date,
              'care_cycle_id', d.care_cycle_id,
              'conversion_id', d.conversion_id,
              'claimant_app_user_id', d.claimant_app_user_id,
              'claimant_display_name', public.crm__internal_resolve_user_display_name(d.claimant_app_user_id),
              'current_entry_recruiter_id', d.current_entry_recruiter_id,
              'current_entry_recruiter_name', r_ent.display_name,
              'live_entry_recruiter_id', e.recruiter_id,
              'live_entry_recruiter_name', case
                when e.provider_type = 'vendor' then coalesce(v_live.display_name, r_live.display_name, 'Đối tác cung ứng')
                else coalesce(r_live.display_name, 'Nội bộ HRP')
              end,
              'entry_created_by_app_user_id', e.created_by_user_id,
              'entry_created_by_display_name', public.crm__internal_resolve_user_display_name(e.created_by_user_id),
              'current_crm_owner_app_user_id', d.current_crm_owner_app_user_id,
              'current_crm_owner_display_name', public.crm__internal_resolve_user_display_name(d.current_crm_owner_app_user_id),
              'status', d.status,
              'reason', d.reason,
              'evidence_snapshot', case
                when v_can_resolve
                  or (
                    cy.care_cycle_id is not null
                    and cy.queue_state = 'ASSIGNED'
                    and not coalesce(cy.archived_to_stop_care, false)
                    and cy.assigned_app_user_id = p_app_user_id
                  )
                  then d.evidence_snapshot
                else public.crm__internal_filter_dispute_evidence(d.evidence_snapshot, p_app_user_id)
              end,
              'qlda_response_status', d.qlda_response_status,
              'qlda_response_note', d.qlda_response_note,
              'qlda_responded_by_app_user_id', d.qlda_responded_by_app_user_id,
              'qlda_responded_by_display_name', public.crm__internal_resolve_user_display_name(d.qlda_responded_by_app_user_id),
              'qlda_responded_at', public.crm__internal_iso_utc(d.qlda_responded_at),
              'resolution_note', d.resolution_note,
              'resolved_by_app_user_id', d.resolved_by_app_user_id,
              'resolved_by_display_name', public.crm__internal_resolve_user_display_name(d.resolved_by_app_user_id),
              'resolved_at', public.crm__internal_iso_utc(d.resolved_at),
              'version', d.version,
              'created_at', public.crm__internal_iso_utc(d.created_at),
              'updated_at', public.crm__internal_iso_utc(d.updated_at)
            ) as item
          from scoped d
          join public.direct_entries e on e.entry_id = d.entry_id
          join public.direct_entry_projects prj on prj.project_id = e.project_id
          left join public.crm_care_cycles cy on cy.care_cycle_id = d.care_cycle_id
          left join public.worker_profiles wp
            on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
          join public.direct_entry_app_users u_clm
            on u_clm.app_user_id = d.claimant_app_user_id
          left join public.recruiters r_ent
            on r_ent.recruiter_id = d.current_entry_recruiter_id
          left join public.recruiters r_live
            on r_live.recruiter_id = e.recruiter_id
          left join public.vendors v_live
            on v_live.vendor_id = e.vendor_id
          left join public.direct_entry_app_users u_own
            on u_own.app_user_id = d.current_crm_owner_app_user_id
          left join public.direct_entry_app_users u_res
            on u_res.app_user_id = d.resolved_by_app_user_id
          order by (d.status = 'OPEN') desc,
                   (d.status = 'OPEN' and d.qlda_response_status = 'DECLINED') desc,
                   d.created_at desc,
                   d.dispute_id desc
          limit v_page_size
          offset v_offset
        ) sub
    ), '[]'::jsonb)
  into v_total, v_items;

  return pg_catalog.jsonb_build_object(
    'page', v_page,
    'page_size', v_page_size,
    'total', coalesce(v_total, 0),
    'items', v_items
  );
end;
$function$;

revoke all on function public.crm_list_attribution_disputes_v1(uuid, uuid, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_attribution_disputes_v1(uuid, uuid, text, integer, integer)
  to service_role;


-- SECTION 24: crm_resolve_attribution_dispute_v1
create or replace function public.crm_resolve_attribution_dispute_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_dispute_id uuid,
  p_expected_version integer,
  p_decision text,
  p_resolution_note text,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_is_branch_scoped boolean := false;
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'RESOLVE_ATTRIBUTION_DISPUTE';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_decision text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_decision, '')));
  v_note text := nullif(pg_catalog.btrim(p_resolution_note), '');
  v_pre_dispute record;
  v_dispute public.crm_attribution_disputes%rowtype;
  v_entry record;
  v_root_worker_id uuid := null;
  v_entry_phone text := null;
  v_entry_worker_name text := null;
  v_lock_cycle_ids uuid[];
  v_existing_conv public.crm_conversions%rowtype;
  v_cycle_conv public.crm_conversions%rowtype;
  v_final_conv public.crm_conversions%rowtype;
  v_target_cycle public.crm_care_cycles%rowtype;
  v_target_contact_id uuid := null;
  v_prev_owner_app_user_id uuid := null;
  v_claimant_person_id uuid := null;
  v_claimant_name text := null;
  v_resolver_name text := null;
  v_policy public.crm_policy_settings%rowtype;
  v_confirm_ts timestamptz;
  v_protection_expires timestamptz;
  v_clean_name text;
  v_name_folded text;
  v_rec_sync jsonb := '{"updated":false}'::jsonb;
  v_rec_synced boolean := false;
  v_dispute_deep_link text;
  v_hash text;
  v_replayed jsonb;
  v_result jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'RESOLVE_DISPUTE');
  v_is_branch_scoped := coalesce((v_access->>'is_branch_scoped_manager')::boolean, false);
  v_managed_branch_ids := coalesce(
    array(
      select (pg_catalog.jsonb_array_elements_text(coalesce(v_access->'managed_branch_ids', '[]'::jsonb)))::uuid
    ),
    array[]::uuid[]
  );

  if p_dispute_id is null or p_expected_version is null or p_expected_version < 1 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_decision not in ('APPROVE_CLAIMANT', 'REJECT') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;
  if v_note is null or pg_catalog.char_length(v_note) not between 3 and 1500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'dispute_id', p_dispute_id,
      'expected_version', p_expected_version,
      'decision', v_decision,
      'resolution_note', v_note
    )
  );

  if p_idempotency_key is not null then
    v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
    if v_replayed is not null then
      return v_replayed;
    end if;
  end if;

  select d.dispute_id, d.entry_id, d.care_cycle_id, d.conversion_id, d.claimant_app_user_id
    into v_pre_dispute
    from public.crm_attribution_disputes d
   where d.dispute_id = p_dispute_id;

  if v_is_branch_scoped
     and v_pre_dispute.dispute_id is not null
     and not exists (
       select 1
         from public.crm_care_cycles c_chk
        where c_chk.care_cycle_id = v_pre_dispute.care_cycle_id
          and c_chk.source_branch_id = any(v_managed_branch_ids)
     ) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if not found then
    raise exception 'DISPUTE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_decision = 'APPROVE_CLAIMANT' then
    perform 1
      from public.direct_entry_submissions s
     where s.submission_id = (
       select e0.submission_id
         from public.direct_entries e0
        where e0.entry_id = v_pre_dispute.entry_id
     )
     for update;

    perform 1
      from public.direct_entries e0
     where e0.entry_id = v_pre_dispute.entry_id
     for update;
  end if;

  select
    e.entry_id,
    e.employee_code,
    e.project_id,
    e.worker_id,
    e.worker_details,
    e.intake_confirmation_status,
    e.intake_confirmed_at,
    e.voided_at,
    e.deleted_at,
    s.state as submission_state,
    prj.display_name as project_name,
    wp.worker_code as wp_worker_code,
    wp.display_name as wp_display_name,
    wp.phone as wp_phone
  into v_entry
  from public.direct_entries e
  join public.direct_entry_submissions s on s.submission_id = e.submission_id
  join public.direct_entry_projects prj on prj.project_id = e.project_id
  left join public.worker_profiles wp
    on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
  where e.entry_id = v_pre_dispute.entry_id;

  if not found then
    raise exception 'ENTRY_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_root_worker_id := public.crm__internal_resolve_root_worker_id(v_entry.worker_id);
  v_entry_worker_name := coalesce(v_entry.wp_display_name, v_entry.worker_details->>'display_name', v_entry.employee_code);
  v_entry_phone := coalesce(
    public.crm__internal_normalize_phone(v_entry.wp_phone),
    case
      when v_entry.worker_details->'phone'->>'state' = 'provided'
        then public.crm__internal_normalize_phone(v_entry.worker_details->'phone'->>'value')
      else null
    end
  );

  select coalesce(
    array(
      select distinct cid
        from (
          select v_pre_dispute.care_cycle_id as cid
           where v_pre_dispute.care_cycle_id is not null
          union
          select cv.care_cycle_id as cid
            from public.crm_conversions cv
           where cv.entry_id = v_pre_dispute.entry_id
              or cv.candidate_entry_id = v_pre_dispute.entry_id
              or (v_pre_dispute.conversion_id is not null and cv.conversion_id = v_pre_dispute.conversion_id)
          union
          select c.care_cycle_id as cid
            from public.crm_care_cycles c
            join public.crm_contacts ct on ct.contact_id = c.contact_id
           where c.queue_state in ('QUEUED', 'ASSIGNED')
             and (
               (v_root_worker_id is not null and ct.worker_id = v_root_worker_id)
               or (
                 v_entry_phone is not null
                 and exists (
                   select 1
                     from public.crm_contact_phones cp
                    where cp.contact_id = ct.contact_id
                      and cp.phone_normalized = v_entry_phone
                      and cp.active = true
                 )
               )
             )
        ) s
       where cid is not null
       order by cid asc
    ),
    array[]::uuid[]
  ) into v_lock_cycle_ids;

  if coalesce(pg_catalog.array_length(v_lock_cycle_ids, 1), 0) > 0 then
    perform 1
      from public.crm_care_cycles c
     where c.care_cycle_id = any(v_lock_cycle_ids)
     order by c.care_cycle_id asc
     for update;
  end if;

  perform 1
    from public.crm_conversions cv
   where cv.entry_id = v_pre_dispute.entry_id
      or cv.candidate_entry_id = v_pre_dispute.entry_id
      or (v_pre_dispute.conversion_id is not null and cv.conversion_id = v_pre_dispute.conversion_id)
      or (coalesce(pg_catalog.array_length(v_lock_cycle_ids, 1), 0) > 0 and cv.care_cycle_id = any(v_lock_cycle_ids))
   order by cv.conversion_id asc
   for update;

  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('conv_entry:' || v_pre_dispute.entry_id::text)
  );

  select d.*
    into v_dispute
    from public.crm_attribution_disputes d
   where d.dispute_id = p_dispute_id
   for update;

  if not found then
    raise exception 'DISPUTE_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_dispute.status <> 'OPEN' then
    raise exception 'DISPUTE_NOT_OPEN' using errcode = 'PT409';
  end if;
  if v_dispute.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT'
      using errcode = 'PT409',
            detail = pg_catalog.jsonb_build_object('current_version', v_dispute.version)::text;
  end if;

  v_prev_owner_app_user_id := v_dispute.current_crm_owner_app_user_id;
  v_dispute_deep_link := '/crm/leads?open_dispute=1&dispute_id=' || v_dispute.dispute_id::text;
  v_resolver_name := coalesce(public.crm__internal_resolve_user_display_name(p_app_user_id), 'Người giải quyết khiếu nại');

  if v_decision = 'REJECT' then
    update public.crm_attribution_disputes d
       set status = 'REJECTED',
           resolution_note = v_note,
           resolved_by_app_user_id = p_app_user_id,
           resolved_at = v_now,
           version = d.version + 1
     where d.dispute_id = p_dispute_id
     returning * into v_dispute;

    if v_dispute.care_cycle_id is not null then
      update public.crm_conversions cv
         set status = 'REJECTED',
             candidate_entry_id = null,
             reconciled_by_app_user_id = p_app_user_id,
             reconcile_reason = pg_catalog.left(v_note, 1000),
             reconciled_at = v_now,
             version = cv.version + 1
       where cv.care_cycle_id = v_dispute.care_cycle_id
         and cv.status = 'PENDING_RECONCILE'
         and (cv.candidate_entry_id is null or cv.candidate_entry_id = v_dispute.entry_id);

      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CLOSED_NO_CONVERT',
             next_action_due_at = null,
             priority_reclaim_due_at = null,
             closed_at = coalesce(c.closed_at, v_now),
             close_reason_code = coalesce(c.close_reason_code, 'DISPUTE_REJECTED'),
             version = c.version + 1
       where c.care_cycle_id = v_dispute.care_cycle_id
         and c.queue_state <> 'CLOSED'
         and c.stage = 'PENDING_INTAKE';
    end if;

    if exists (
      select 1 from public.direct_entry_app_users u
       where u.app_user_id = v_dispute.claimant_app_user_id and u.enabled = true
    ) and not public.direct_entry_authz__internal_is_external_account(v_dispute.claimant_app_user_id)
      and not public.crm__internal_is_bod_viewer_only(v_dispute.claimant_app_user_id) then
      insert into public.crm_notifications (
        recipient_app_user_id, kind, event_key,
        care_cycle_id, dispute_id, project_id,
        title, body, deep_link_path
      ) values (
        v_dispute.claimant_app_user_id,
        'ATTRIBUTION_DISPUTE_RESOLVED',
        'dispute:resolved:' || v_dispute.dispute_id::text || ':claimant',
        v_dispute.care_cycle_id,
        v_dispute.dispute_id,
        v_entry.project_id,
        pg_catalog.left('Khiếu nại ghi công không được duyệt: ' || v_entry_worker_name || ' (' || coalesce(v_entry.wp_worker_code, v_entry.employee_code) || ')', 300),
        pg_catalog.left(v_resolver_name || ' đã từ chối khiếu nại ghi công đợt làm việc ' || v_entry.employee_code || ' (' || v_entry_worker_name || '). Ghi chú: ' || v_note, 2000),
        v_dispute_deep_link
      )
      on conflict (recipient_app_user_id, event_key) do update
        set title = excluded.title,
            body = excluded.body,
            deep_link_path = excluded.deep_link_path,
            read_at = null;
    end if;
  else
    if v_entry.submission_state <> 'SUBMITTED' or v_entry.voided_at is not null or v_entry.deleted_at is not null then
      raise exception 'ENTRY_NOT_ELIGIBLE' using errcode = 'PT409';
    end if;

    v_claimant_person_id := public.crm__internal_resolve_active_person_id(v_dispute.claimant_app_user_id);
    v_confirm_ts := coalesce(v_entry.intake_confirmed_at, v_now);

    select * into v_policy from public.crm_policy_settings p where p.policy_key = 'DEFAULT';
    v_protection_expires := v_now + pg_catalog.make_interval(days => coalesce(v_policy.lead_protection_window_days, 30));

    select cv.*
      into v_existing_conv
      from public.crm_conversions cv
     where (cv.entry_id = v_dispute.entry_id and cv.status = 'CONFIRMED')
        or (cv.candidate_entry_id = v_dispute.entry_id and cv.status in ('PENDING_RECONCILE', 'WAITING_ENTRY'))
     order by (cv.status = 'CONFIRMED') desc,
              (cv.status = 'PENDING_RECONCILE') desc,
              cv.updated_at desc,
              cv.conversion_id desc
     limit 1;

    if v_existing_conv.conversion_id is not null then
      v_prev_owner_app_user_id := coalesce(v_existing_conv.marketing_owner_app_user_id, v_prev_owner_app_user_id);
    end if;

    if v_existing_conv.conversion_id is not null
       and (v_dispute.care_cycle_id is null or v_dispute.care_cycle_id = v_existing_conv.care_cycle_id) then
      update public.crm_conversions cv
         set match_tier = 'TIER3_MANAGER_RECONCILED',
             status = 'CONFIRMED',
             marketing_owner_app_user_id = v_dispute.claimant_app_user_id,
             marketing_owner_person_id = v_claimant_person_id,
             worker_id = coalesce(v_root_worker_id, cv.worker_id),
             entry_id = v_dispute.entry_id,
             candidate_entry_id = null,
             target_project_id = coalesce(cv.target_project_id, v_entry.project_id),
             match_confidence_note = 'Đã duyệt theo khiếu nại ghi công',
             reconciled_by_app_user_id = p_app_user_id,
             reconcile_reason = pg_catalog.left(v_note, 1000),
             reconciled_at = v_now,
             confirmed_at = coalesce(cv.confirmed_at, v_confirm_ts),
             version = cv.version + 1
       where cv.conversion_id = v_existing_conv.conversion_id
       returning * into v_final_conv;

      v_target_contact_id := v_final_conv.contact_id;

      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CONVERTED',
             next_action_due_at = null,
             priority_reclaim_due_at = null,
             closed_at = coalesce(c.closed_at, v_confirm_ts),
             close_reason_code = coalesce(c.close_reason_code, 'CONVERTED_DISPUTE_APPROVED'),
             version = c.version + 1
       where c.care_cycle_id = v_final_conv.care_cycle_id
         and c.queue_state <> 'CLOSED';
    else
      if v_existing_conv.conversion_id is not null then
        update public.crm_conversions cv
           set status = 'REJECTED',
               entry_id = null,
               candidate_entry_id = null,
               reconciled_by_app_user_id = p_app_user_id,
               reconcile_reason = pg_catalog.left('Đã chuyển ghi công theo khiếu nại được duyệt: ' || v_note, 1000),
               reconciled_at = v_now,
               version = cv.version + 1
         where cv.conversion_id = v_existing_conv.conversion_id;

        update public.crm_care_cycles c
           set queue_state = 'CLOSED',
               stage = 'CLOSED_NO_CONVERT',
               next_action_due_at = null,
               priority_reclaim_due_at = null,
               closed_at = coalesce(c.closed_at, v_now),
               close_reason_code = 'REATTRIBUTED_BY_DISPUTE',
               version = c.version + 1
         where c.care_cycle_id = v_existing_conv.care_cycle_id
           and (
             (c.queue_state = 'CLOSED' and c.stage = 'CONVERTED')
             or (c.queue_state <> 'CLOSED' and c.stage = 'PENDING_INTAKE')
           );
      end if;

      if v_dispute.care_cycle_id is not null then
        select c.*
          into v_target_cycle
          from public.crm_care_cycles c
         where c.care_cycle_id = v_dispute.care_cycle_id;
      end if;

      if v_target_cycle.care_cycle_id is null then
        select c.*
          into v_target_cycle
          from public.crm_care_cycles c
          join public.crm_contacts ct on ct.contact_id = c.contact_id
         where (v_root_worker_id is not null and ct.worker_id = v_root_worker_id)
            or (
              v_entry_phone is not null
              and exists (
                select 1
                  from public.crm_contact_phones cp
                 where cp.contact_id = ct.contact_id
                   and cp.phone_normalized = v_entry_phone
                   and cp.active = true
              )
            )
         order by (c.assigned_app_user_id = v_dispute.claimant_app_user_id) desc,
                  (c.queue_state = 'ASSIGNED') desc,
                  (c.queue_state = 'QUEUED') desc,
                  c.created_at desc,
                  c.care_cycle_id desc
         limit 1;
      end if;

      if v_target_cycle.care_cycle_id is not null then
        select cv.*
          into v_cycle_conv
          from public.crm_conversions cv
         where cv.care_cycle_id = v_target_cycle.care_cycle_id
           and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
         limit 1;

        if v_cycle_conv.conversion_id is not null
           and v_cycle_conv.status = 'CONFIRMED'
           and v_cycle_conv.entry_id is distinct from v_dispute.entry_id then
          v_target_contact_id := v_target_cycle.contact_id;
          v_target_cycle := null;
          v_cycle_conv := null;
        end if;
      end if;

      if v_target_cycle.care_cycle_id is null then
        if v_target_contact_id is null and v_root_worker_id is not null then
          select ct.contact_id
            into v_target_contact_id
            from public.crm_contacts ct
           where ct.worker_id = v_root_worker_id
           limit 1;
        end if;

        if v_target_contact_id is null and v_entry_phone is not null then
          select cp.contact_id
            into v_target_contact_id
            from public.crm_contact_phones cp
           where cp.phone_normalized = v_entry_phone
             and cp.active = true
           order by cp.is_primary desc, cp.created_at asc
           limit 1;
        end if;

        if v_target_contact_id is null then
          v_clean_name := pg_catalog.left(
            coalesce(nullif(pg_catalog.btrim(pg_catalog.regexp_replace(v_entry_worker_name, '[\x00-\x1F\x7F]+', ' ', 'g')), ''), v_entry.employee_code),
            160
          );
          v_name_folded := coalesce(nullif(public.crm__internal_fold_vietnamese(v_clean_name), ''), pg_catalog.lower(v_clean_name));

          insert into public.crm_contacts (
            full_name, full_name_norm, full_name_folded, worker_id
          ) values (
            v_clean_name, pg_catalog.lower(v_clean_name), v_name_folded, v_root_worker_id
          ) returning contact_id into v_target_contact_id;

          if v_entry_phone is not null then
            insert into public.crm_contact_phones (
              contact_id, phone_normalized, is_primary, is_shared_phone, active
            ) values (
              v_target_contact_id, v_entry_phone, true, false, true
            ) on conflict (contact_id, phone_normalized) do nothing;
          end if;
        end if;

        insert into public.crm_care_cycles (
          contact_id, queue_state, stage,
          assigned_app_user_id, assigned_person_id, assigned_at,
          latest_source_channel, latest_source_at,
          target_project_id, close_reason_code, closed_at
        ) values (
          v_target_contact_id, 'CLOSED', 'CONVERTED',
          v_dispute.claimant_app_user_id, v_claimant_person_id, v_now,
          'MANUAL', v_now,
          v_entry.project_id, 'CONVERTED_DISPUTE_APPROVED', v_confirm_ts
        ) returning * into v_target_cycle;
      end if;

      v_target_contact_id := v_target_cycle.contact_id;

      if v_cycle_conv.conversion_id is not null then
        update public.crm_conversions cv
           set match_tier = 'TIER3_MANAGER_RECONCILED',
               status = 'CONFIRMED',
               marketing_owner_app_user_id = v_dispute.claimant_app_user_id,
               marketing_owner_person_id = v_claimant_person_id,
               worker_id = coalesce(v_root_worker_id, cv.worker_id),
               entry_id = v_dispute.entry_id,
               candidate_entry_id = null,
               target_project_id = coalesce(cv.target_project_id, v_entry.project_id),
               match_confidence_note = 'Đã duyệt theo khiếu nại ghi công',
               reconciled_by_app_user_id = p_app_user_id,
               reconcile_reason = pg_catalog.left(v_note, 1000),
               reconciled_at = v_now,
               confirmed_at = coalesce(cv.confirmed_at, v_confirm_ts),
               version = cv.version + 1
         where cv.conversion_id = v_cycle_conv.conversion_id
         returning * into v_final_conv;
      else
        insert into public.crm_conversions (
          care_cycle_id, contact_id,
          marketing_owner_app_user_id, marketing_owner_person_id,
          match_tier, status, protection_expires_at,
          worker_id, entry_id, candidate_entry_id, target_project_id,
          match_confidence_note, reconciled_by_app_user_id, reconcile_reason,
          reconciled_at, confirmed_at
        ) values (
          v_target_cycle.care_cycle_id, v_target_cycle.contact_id,
          v_dispute.claimant_app_user_id, v_claimant_person_id,
          'TIER3_MANAGER_RECONCILED', 'CONFIRMED',
          greatest(
            v_protection_expires,
            coalesce(public.crm__internal_cycle_protection_expires_at(v_target_cycle.care_cycle_id), v_protection_expires)
          ),
          v_root_worker_id, v_dispute.entry_id, null, coalesce(v_target_cycle.target_project_id, v_entry.project_id),
          'Đã duyệt theo khiếu nại ghi công', p_app_user_id, pg_catalog.left(v_note, 1000),
          v_now, v_confirm_ts
        ) returning * into v_final_conv;
      end if;

      if v_target_cycle.queue_state <> 'CLOSED' then
        update public.crm_care_cycles c
           set queue_state = 'CLOSED',
               stage = 'CONVERTED',
               assigned_app_user_id = coalesce(c.assigned_app_user_id, v_dispute.claimant_app_user_id),
               assigned_person_id = coalesce(c.assigned_person_id, v_claimant_person_id),
               next_action_due_at = null,
               priority_reclaim_due_at = null,
               closed_at = coalesce(c.closed_at, v_confirm_ts),
               close_reason_code = coalesce(c.close_reason_code, 'CONVERTED_DISPUTE_APPROVED'),
               version = c.version + 1
         where c.care_cycle_id = v_target_cycle.care_cycle_id;
      end if;
    end if;

    if v_target_contact_id is not null then
      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CONVERTED',
             next_action_due_at = null,
             priority_reclaim_due_at = null,
             closed_at = coalesce(c.closed_at, v_confirm_ts),
             close_reason_code = coalesce(c.close_reason_code, 'CONVERTED_DISPUTE_APPROVED'),
             version = c.version + 1
       where c.contact_id = v_target_contact_id
         and c.assigned_app_user_id = v_dispute.claimant_app_user_id
         and c.queue_state <> 'CLOSED';

      if v_root_worker_id is not null then
        update public.crm_contacts ct
           set worker_id = v_root_worker_id,
               version = ct.version + 1
         where ct.contact_id = v_target_contact_id
           and ct.worker_id is null
           and not exists (select 1 from public.crm_contacts o where o.worker_id = v_root_worker_id);
      end if;
    end if;

    update public.crm_conversions cv
       set status = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED' then 'REJECTED'
             else cv.status
           end,
           candidate_entry_id = null,
           reconciled_by_app_user_id = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED' then p_app_user_id
             else cv.reconciled_by_app_user_id
           end,
           reconcile_reason = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED'
               then coalesce(cv.reconcile_reason, 'Đã khép lại theo quyết định duyệt khiếu nại ghi công')
             else cv.reconcile_reason
           end,
           reconciled_at = case
             when cv.status = 'PENDING_RECONCILE' and cv.match_tier = 'TIER3_MANAGER_RECONCILED'
               then coalesce(cv.reconciled_at, v_now)
             else cv.reconciled_at
           end,
           version = cv.version + 1
     where cv.candidate_entry_id = v_dispute.entry_id
       and cv.conversion_id <> v_final_conv.conversion_id
       and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE');

    update public.crm_attribution_disputes d
       set status = 'APPROVED_FOR_CLAIMANT',
           conversion_id = v_final_conv.conversion_id,
           care_cycle_id = coalesce(d.care_cycle_id, v_final_conv.care_cycle_id),
           resolution_note = v_note,
           resolved_by_app_user_id = p_app_user_id,
           resolved_at = v_now,
           version = d.version + 1
     where d.dispute_id = p_dispute_id
     returning * into v_dispute;

    v_rec_sync := public.crm__internal_sync_entry_recruiter_on_approval(
      v_dispute.entry_id,
      v_dispute.claimant_app_user_id,
      p_auth_subject,
      p_app_user_id,
      v_note
    );
    v_rec_synced := coalesce((v_rec_sync->>'updated')::boolean, false);

    v_claimant_name := public.crm__internal_resolve_user_display_name(v_dispute.claimant_app_user_id);

    if exists (
      select 1 from public.direct_entry_app_users u
       where u.app_user_id = v_dispute.claimant_app_user_id and u.enabled = true
    ) and not public.direct_entry_authz__internal_is_external_account(v_dispute.claimant_app_user_id)
      and not public.crm__internal_is_bod_viewer_only(v_dispute.claimant_app_user_id) then
      insert into public.crm_notifications (
        recipient_app_user_id, kind, event_key,
        care_cycle_id, dispute_id, project_id,
        title, body, deep_link_path
      ) values (
        v_dispute.claimant_app_user_id,
        'ATTRIBUTION_DISPUTE_RESOLVED',
        'dispute:resolved:' || v_dispute.dispute_id::text || ':claimant',
        v_dispute.care_cycle_id,
        v_dispute.dispute_id,
        v_entry.project_id,
        pg_catalog.left('Khiếu nại ghi công đã được duyệt: ' || v_entry_worker_name || ' (' || coalesce(v_entry.wp_worker_code, v_entry.employee_code) || ')', 300),
        pg_catalog.left(
          case
            when v_rec_synced then v_resolver_name || ' đã duyệt khiếu nại và chuyển nguồn tuyển sang bạn cho NLĐ '
            else v_resolver_name || ' đã duyệt ghi công cho bạn đối với NLĐ '
          end
          || v_entry_worker_name
          || case when v_entry.wp_worker_code is not null then ' (' || v_entry.wp_worker_code || ' · ' || v_entry.employee_code || ')' else ' (' || v_entry.employee_code || ')' end
          || ' tại ' || coalesce(v_entry.project_name, v_entry.project_id)
          || '. Ghi chú: ' || v_note,
          2000
        ),
        v_dispute_deep_link
      )
      on conflict (recipient_app_user_id, event_key) do update
        set title = excluded.title,
            body = excluded.body,
            deep_link_path = excluded.deep_link_path,
            read_at = null;
    end if;

    if v_prev_owner_app_user_id is not null
       and v_prev_owner_app_user_id <> v_dispute.claimant_app_user_id
       and exists (
         select 1 from public.direct_entry_app_users u
          where u.app_user_id = v_prev_owner_app_user_id and u.enabled = true
       )
       and not public.direct_entry_authz__internal_is_external_account(v_prev_owner_app_user_id)
       and not public.crm__internal_is_bod_viewer_only(v_prev_owner_app_user_id) then
      insert into public.crm_notifications (
        recipient_app_user_id, kind, event_key,
        care_cycle_id, dispute_id, project_id,
        title, body, deep_link_path
      ) values (
        v_prev_owner_app_user_id,
        'ATTRIBUTION_DISPUTE_RESOLVED',
        'dispute:resolved:' || v_dispute.dispute_id::text || ':prev_owner',
        v_dispute.care_cycle_id,
        v_dispute.dispute_id,
        v_entry.project_id,
        pg_catalog.left('Cập nhật ghi công: ' || v_entry_worker_name || ' (' || coalesce(v_entry.wp_worker_code, v_entry.employee_code) || ')', 300),
        pg_catalog.left(v_resolver_name || ' đã chuyển ghi công đợt làm việc ' || v_entry.employee_code || ' (' || v_entry_worker_name || ') cho ' || coalesce(v_claimant_name, 'nhân sự khác') || ' theo kết quả đối soát khiếu nại. Ghi chú: ' || v_note, 2000),
        v_dispute_deep_link
      )
      on conflict (recipient_app_user_id, event_key) do update
        set title = excluded.title,
            body = excluded.body,
            deep_link_path = excluded.deep_link_path,
            read_at = null;
    end if;
  end if;

  v_result := pg_catalog.jsonb_build_object(
    'dispute_id', v_dispute.dispute_id,
    'entry_id', v_dispute.entry_id,
    'care_cycle_id', v_dispute.care_cycle_id,
    'conversion_id', v_dispute.conversion_id,
    'claimant_app_user_id', v_dispute.claimant_app_user_id,
    'previous_crm_owner_app_user_id', v_prev_owner_app_user_id,
    'status', v_dispute.status,
    'qlda_response_status', v_dispute.qlda_response_status,
    'resolution_note', v_dispute.resolution_note,
    'resolved_by_app_user_id', v_dispute.resolved_by_app_user_id,
    'resolved_at', public.crm__internal_iso_utc(v_dispute.resolved_at),
    'entry_recruiter_updated', v_rec_synced,
    'updated_recruiter_id', v_rec_sync->'recruiter_id',
    'version', v_dispute.version
  );

  if p_idempotency_key is not null then
    return public.crm__internal_idem_save(v_scope, v_op, p_idempotency_key, v_hash, v_result);
  end if;

  return v_result || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;

revoke all on function public.crm_resolve_attribution_dispute_v1(
  uuid, uuid, uuid, integer, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.crm_resolve_attribution_dispute_v1(
  uuid, uuid, uuid, integer, text, text, text
) to service_role;


commit;
