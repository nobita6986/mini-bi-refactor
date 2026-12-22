-- =============================================================================
-- Migration #378:
--   1. Support explicit department_code / department_id on DEPARTMENT_HEAD nodes
--   2. Expose active organization_departments + accented role labels in
--      approval_admin_list_assignee_directory_v1
--   3. Polish Vietnamese diacritics on the 4 core approval templates
--   4. Publish PROCUREMENT_EXPENSE v3:
--      Nhan vien -> To truong / Truong phong -> Phong Van hanh (IT) -> BoD
--      -> Ke toan giai ngan -> Nop hoa don (neu chua du chung tu) -> Ke toan doi soat
--   5. Soft-disable (active = false) the 8 unused seeded business templates
--      when they have no requests yet (zero data loss; re-enableable anytime)
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Extend approval__internal_resolve_node_assignees_v2 for
--            DEPARTMENT_HEAD targeting a specific department_id / department_code
-- =============================================================================

create or replace function public.approval__internal_resolve_node_assignees_v2(
  p_node jsonb,
  p_template_code text,
  p_requester_app_user_id uuid,
  p_project_id text default null,
  p_branch_id uuid default null
)
returns table(
  app_user_id uuid,
  original_app_user_id uuid,
  delegation_id uuid,
  resolved_source_kind text,
  is_ai boolean
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today date := coalesce(
    nullif(pg_catalog.current_setting('direct_entry.test_authorization_date', true), '')::date,
    public.leave_management__internal_business_date()
  );
  v_node_type text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_node->>'node_type', 'APPROVAL')));
  v_spec jsonb := coalesce(p_node->'assignee_spec', '{}'::jsonb);
  v_src text := pg_catalog.upper(pg_catalog.btrim(coalesce(v_spec->>'source', v_spec->>'type', '')));
  v_allow_self boolean := coalesce((p_node->>'allow_self_approve')::boolean, false)
    or v_src = 'REQUESTER'
    or v_node_type = 'ACTION_SUBMIT_EVIDENCE';
  v_fallback text := pg_catalog.upper(pg_catalog.btrim(
    coalesce(
      v_spec->>'fallback_policy',
      v_spec->>'fallback_kind',
      v_spec->>'fallback_assignee_policy',
      'NONE'
    )
  ));
  v_raw_uids uuid[] := array[]::uuid[];
  v_seen_uids uuid[] := array[]::uuid[];
  v_uid uuid;
  v_eff_uid uuid;
  v_del_id uuid;
  v_dept_id uuid;
  v_target_dept_id_text text;
  v_target_dept_code text;
  v_module_code text;
  v_role_code text;
  v_group_id uuid;
  v_group_code text;
  v_count integer := 0;
  v_fb_steps jsonb;
  v_fb_step text;
  v_fb_role text;
  v_pa_info jsonb;
begin
  if v_src = 'AI_AGENT' then
    return query select null::uuid, null::uuid, null::uuid, 'AI_AGENT'::text, true;
    return;
  end if;

  if v_src = 'REQUESTER' then
    v_raw_uids := array[p_requester_app_user_id];
  elsif v_src = 'SPECIFIC_USERS' then
    select coalesce(array(
      select u.app_user_id
        from pg_catalog.jsonb_array_elements_text(coalesce(v_spec->'user_ids', '[]'::jsonb)) with ordinality as x(val, ord)
        join public.direct_entry_app_users u
          on u.app_user_id = x.val::uuid
       where u.enabled = true
         and not public.partner__internal_is_partner_app_user(u.app_user_id)
         and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
         and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
       order by x.ord asc
    ), array[]::uuid[])
      into v_raw_uids;
  elsif v_src = 'DIRECT_TEAM_LEADER' then
    select coalesce(array(
      select distinct tla.leader_app_user_id
        from (
          select rtm.team_id
            from public.direct_entry_app_user_recruiter_links l
            join public.recruiter_provider_memberships rpm
              on rpm.recruiter_id = l.recruiter_id
             and rpm.is_current = true
            join public.recruiter_team_memberships rtm
              on rtm.recruiter_id = l.recruiter_id
             and rtm.is_current = true
           where l.app_user_id = p_requester_app_user_id
             and l.verified = true
             and l.is_current = true
          union
          select g.team_id
            from public.authz_user_group_members gm
            join public.authz_user_groups g
              on g.group_id = gm.group_id
             and g.active = true
             and g.team_id is not null
           where gm.app_user_id = p_requester_app_user_id
             and gm.ended_at is null
             and gm.started_at <= v_now
        ) req_teams
        join public.direct_entry_team_leader_assignments tla
          on tla.team_id = req_teams.team_id
         and public.direct_entry__internal_team_leader_assignment_effective(tla.assignment_id, v_today)
        join public.direct_entry_app_users u
          on u.app_user_id = tla.leader_app_user_id
         and u.enabled = true
         and not public.partner__internal_is_partner_app_user(u.app_user_id)
         and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
       order by tla.leader_app_user_id asc
    ), array[]::uuid[])
      into v_raw_uids;
  elsif v_src = 'DEPARTMENT_HEAD' then
    v_dept_id := null;
    v_target_dept_id_text := nullif(pg_catalog.btrim(coalesce(v_spec->>'department_id', '')), '');
    v_target_dept_code := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_spec->>'department_code', ''))), '');

    if v_target_dept_id_text is not null
       and v_target_dept_id_text ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      select d.department_id
        into v_dept_id
        from public.organization_departments d
       where d.department_id = v_target_dept_id_text::uuid
         and d.is_active = true
       limit 1;
    elsif v_target_dept_code is not null then
      select d.department_id
        into v_dept_id
        from public.organization_departments d
       where d.is_active = true
         and (
           pg_catalog.upper(coalesce(d.code, '')) = v_target_dept_code
           or pg_catalog.upper(coalesce(d.system_key, '')) = v_target_dept_code
         )
       order by (pg_catalog.upper(coalesce(d.code, '')) = v_target_dept_code) desc, d.department_id asc
       limit 1;
    else
      select coalesce(
        (
          select opdm.department_id
            from public.organization_account_person_links oapl
            join public.organization_persons op
              on op.person_id = oapl.person_id
             and op.status = 'ACTIVE'
            join public.organization_person_department_memberships opdm
              on opdm.person_id = oapl.person_id
             and opdm.started_at <= v_now
             and (opdm.ended_at is null or (opdm.ended_at > opdm.started_at and v_now < opdm.ended_at))
           where oapl.app_user_id = p_requester_app_user_id
             and oapl.started_at <= v_now
             and (oapl.ended_at is null or (oapl.ended_at > oapl.started_at and v_now < oapl.ended_at))
           order by opdm.started_at desc, opdm.membership_id desc
           limit 1
        ),
        (
          select g.department_id
            from public.authz_user_group_members gm
            join public.authz_user_groups g
              on g.group_id = gm.group_id
             and g.active = true
           where gm.app_user_id = p_requester_app_user_id
             and gm.ended_at is null
             and gm.started_at <= v_now
           order by gm.started_at desc
           limit 1
        )
      ) into v_dept_id;
    end if;

    if v_dept_id is not null then
      v_uid := public.leave_management__internal_resolve_department_head_user(v_dept_id, v_now);
      if v_uid is not null then
        v_raw_uids := array[v_uid];
      end if;
    end if;
  elsif v_src = 'BRANCH_MANAGER' then
    if p_branch_id is not null then
      select coalesce(array(
        select a.app_user_id
          from public.branch_manager_assignments a
          join public.direct_entry_app_users u
            on u.app_user_id = a.app_user_id
           and u.enabled = true
         where a.branch_id = p_branch_id
           and a.role_kind = 'MANAGER'
           and a.revoked_at is null
           and a.valid_from <= v_today
           and (a.valid_to is null or v_today <= a.valid_to)
           and not public.partner__internal_is_partner_app_user(u.app_user_id)
           and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
           and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
         order by a.valid_from desc, a.app_user_id asc
      ), array[]::uuid[])
        into v_raw_uids;
    end if;
  elsif v_src = 'PROJECT_MANAGER' then
    if p_project_id is not null then
      select coalesce(array(
        select u.app_user_id
          from public.direct_entry_app_users u
         where u.enabled = true
           and not public.partner__internal_is_partner_app_user(u.app_user_id)
           and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
           and public.salary_advance__internal_is_effective_project_manager(u.app_user_id, p_project_id, v_today)
         order by u.app_user_id asc
      ), array[]::uuid[])
        into v_raw_uids;
    end if;
  elsif v_src = 'PROJECT_ACCOUNTANT' then
    if p_project_id is not null then
      v_pa_info := public.vendor_finance__internal_resolve_active_project_accountant(p_project_id, v_today);
      if coalesce((v_pa_info->>'has_assignment')::boolean, false)
         and coalesce((v_pa_info->>'accountant_active')::boolean, false)
         and nullif(v_pa_info->>'accountant_user_id', '') is not null then
        v_uid := (v_pa_info->>'accountant_user_id')::uuid;
        v_raw_uids := array[v_uid];
      end if;
    end if;
  elsif v_src = 'USER_GROUP' then
    v_group_id := nullif(pg_catalog.btrim(coalesce(v_spec->>'group_id', '')), '')::uuid;
    v_group_code := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_spec->>'group_code', ''))), '');

    select coalesce(array(
      select distinct gm.app_user_id
        from public.authz_user_groups g
        join public.authz_user_group_members gm
          on gm.group_id = g.group_id
         and gm.ended_at is null
         and gm.started_at <= v_now
        join public.direct_entry_app_users u
          on u.app_user_id = gm.app_user_id
         and u.enabled = true
         and not public.partner__internal_is_partner_app_user(u.app_user_id)
         and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
       where g.active = true
         and (
           (v_group_id is not null and g.group_id = v_group_id)
           or (v_group_code is not null and g.code = v_group_code)
         )
       order by gm.app_user_id asc
    ), array[]::uuid[])
      into v_raw_uids;
  elsif v_src = 'MODULE_ROLE' then
    v_module_code := coalesce(nullif(pg_catalog.lower(pg_catalog.btrim(v_spec->>'module_code')), ''), 'approvals');
    v_role_code := pg_catalog.upper(pg_catalog.btrim(coalesce(v_spec->>'role_code', '')));

    select coalesce(array(
      select u.app_user_id
        from public.direct_entry_app_users u
       where u.enabled = true
         and not public.partner__internal_is_partner_app_user(u.app_user_id)
         and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
         and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
         and public.direct_entry_authz__internal_group_has_module_role(u.app_user_id, v_module_code, v_role_code)
       order by u.app_user_id asc
    ), array[]::uuid[])
      into v_raw_uids;
  end if;

  foreach v_uid in array v_raw_uids
  loop
    if v_uid is null then
      continue;
    end if;

    if not v_allow_self and v_uid = p_requester_app_user_id then
      continue;
    end if;

    v_del_id := null;
    v_eff_uid := v_uid;

    select d.delegation_id, d.delegate_app_user_id
      into v_del_id, v_eff_uid
      from public.approval_delegations d
      join public.direct_entry_app_users du
        on du.app_user_id = d.delegate_app_user_id
       and du.enabled = true
     where d.delegator_app_user_id = v_uid
       and d.status = 'ACTIVE'
       and v_today between d.valid_from and d.valid_to
       and (d.template_code is null or d.template_code = p_template_code)
       and not public.partner__internal_is_partner_app_user(du.app_user_id)
       and not public.worker_account__internal_is_worker_app_user(du.app_user_id)
     order by (d.template_code is not null) desc, d.created_at desc, d.delegation_id desc
     limit 1;

    if v_eff_uid is null then
      v_del_id := null;
      v_eff_uid := v_uid;
    end if;

    if not v_allow_self and v_eff_uid = p_requester_app_user_id then
      continue;
    end if;

    if not (v_eff_uid = any(v_seen_uids)) then
      v_seen_uids := pg_catalog.array_append(v_seen_uids, v_eff_uid);
      v_count := v_count + 1;
      return query select v_eff_uid, case when v_del_id is not null then v_uid else null::uuid end, v_del_id, v_src, false;
    end if;
  end loop;

  if v_count > 0 then
    return;
  end if;

  v_fb_steps := coalesce(v_spec->'fallback_chain', pg_catalog.jsonb_build_array(v_fallback));
  if pg_catalog.jsonb_typeof(v_fb_steps) = 'array' then
    for v_fb_step in select pg_catalog.upper(pg_catalog.btrim(value #>> '{}')) from pg_catalog.jsonb_array_elements(v_fb_steps)
    loop
      exit when v_count > 0;

      if v_fb_step = 'BRANCH_MANAGER' and p_branch_id is not null then
        for v_uid in
          select a.app_user_id
            from public.branch_manager_assignments a
            join public.direct_entry_app_users u
              on u.app_user_id = a.app_user_id
             and u.enabled = true
           where a.branch_id = p_branch_id
             and a.role_kind = 'MANAGER'
             and a.revoked_at is null
             and a.valid_from <= v_today
             and (a.valid_to is null or v_today <= a.valid_to)
             and not public.partner__internal_is_partner_app_user(u.app_user_id)
             and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
             and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
             and (v_allow_self or u.app_user_id <> p_requester_app_user_id)
           order by a.valid_from desc, a.app_user_id asc
        loop
          v_count := v_count + 1;
          return query select v_uid, null::uuid, null::uuid, 'FALLBACK_BRANCH_MANAGER'::text, false;
        end loop;
      elsif v_fb_step = 'PROJECT_ACCOUNTANT' and p_project_id is not null then
        v_pa_info := public.vendor_finance__internal_resolve_active_project_accountant(p_project_id, v_today);
        if coalesce((v_pa_info->>'has_assignment')::boolean, false)
           and coalesce((v_pa_info->>'accountant_active')::boolean, false)
           and nullif(v_pa_info->>'accountant_user_id', '') is not null then
          v_uid := (v_pa_info->>'accountant_user_id')::uuid;
          if v_uid is not null and (v_allow_self or v_uid <> p_requester_app_user_id) then
            v_count := v_count + 1;
            return query select v_uid, null::uuid, null::uuid, 'FALLBACK_PROJECT_ACCOUNTANT'::text, false;
          end if;
        end if;
      elsif v_fb_step = 'DEPARTMENT_HEAD' then
        select coalesce(
          (
            select opdm.department_id
              from public.organization_account_person_links oapl
              join public.organization_person_department_memberships opdm
                on opdm.person_id = oapl.person_id
               and opdm.started_at <= v_now
               and (opdm.ended_at is null or opdm.ended_at > v_now)
             where oapl.app_user_id = p_requester_app_user_id
               and oapl.started_at <= v_now
               and (oapl.ended_at is null or oapl.ended_at > v_now)
             order by opdm.started_at desc
             limit 1
          ),
          null
        ) into v_dept_id;
        if v_dept_id is not null then
          v_uid := public.leave_management__internal_resolve_department_head_user(v_dept_id, v_now);
          if v_uid is not null and (v_allow_self or v_uid <> p_requester_app_user_id) then
            v_count := v_count + 1;
            return query select v_uid, null::uuid, null::uuid, 'FALLBACK_DEPARTMENT_HEAD'::text, false;
          end if;
        end if;
      elsif v_fb_step like 'MODULE_ROLE:%' or v_fb_step = 'MODULE_ROLE' then
        v_fb_role := case
          when v_fb_step like 'MODULE_ROLE:%' then pg_catalog.substr(v_fb_step, 13)
          else pg_catalog.upper(pg_catalog.btrim(coalesce(v_spec->>'fallback_role_code', 'APPROVAL_FINANCE_REVIEWER')))
        end;
        for v_uid in
          select u.app_user_id
            from public.direct_entry_app_users u
           where u.enabled = true
             and not public.partner__internal_is_partner_app_user(u.app_user_id)
             and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
             and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
             and (v_allow_self or u.app_user_id <> p_requester_app_user_id)
             and public.direct_entry_authz__internal_group_has_module_role(u.app_user_id, 'approvals', v_fb_role)
           order by u.app_user_id asc
        loop
          v_count := v_count + 1;
          return query select v_uid, null::uuid, null::uuid, ('FALLBACK_' || v_fb_role)::text, false;
        end loop;
      elsif v_fb_step = 'ADMIN_FALLBACK' then
        for v_uid in
          select u.app_user_id
            from public.direct_entry_app_users u
           where u.enabled = true
             and not public.partner__internal_is_partner_app_user(u.app_user_id)
             and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
             and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
             and (v_allow_self or u.app_user_id <> p_requester_app_user_id)
             and (
               public.crm__internal_is_full_admin(u.app_user_id)
               or public.direct_entry_authz__internal_group_has_module_role(u.app_user_id, 'approvals', 'APPROVAL_CONFIG_ADMIN')
             )
           order by u.app_user_id asc
        loop
          v_count := v_count + 1;
          return query select v_uid, null::uuid, null::uuid, 'FALLBACK_ADMIN'::text, false;
        end loop;
      elsif v_fb_step = 'SPECIFIC_USERS' then
        for v_uid in
          select u.app_user_id
            from pg_catalog.jsonb_array_elements_text(coalesce(v_spec->'fallback_user_ids', '[]'::jsonb)) with ordinality as x(val, ord)
            join public.direct_entry_app_users u
              on u.app_user_id = x.val::uuid
           where u.enabled = true
             and not public.partner__internal_is_partner_app_user(u.app_user_id)
             and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
             and (v_allow_self or u.app_user_id <> p_requester_app_user_id)
           order by x.ord asc
        loop
          v_count := v_count + 1;
          return query select v_uid, null::uuid, null::uuid, 'FALLBACK_SPECIFIC_USERS'::text, false;
        end loop;
      end if;
    end loop;
  end if;

  if v_count = 0 then
    raise exception 'APPROVAL_NODE_UNRESOLVED' using errcode = '22023';
  end if;
end;
$function$;

revoke all on function public.approval__internal_resolve_node_assignees_v2(jsonb, text, uuid, text, uuid)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Include active departments & accented role labels in assignee directory
-- =============================================================================

create or replace function public.approval_admin_list_assignee_directory_v1(
  p_auth_subject text,
  p_app_user_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_users jsonb := '[]'::jsonb;
  v_groups jsonb := '[]'::jsonb;
  v_roles jsonb := '[]'::jsonb;
  v_departments jsonb := '[]'::jsonb;
begin
  perform public.approval__internal_assert_config_admin(p_auth_subject, p_app_user_id);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'app_user_id', u.app_user_id,
        'display_name', coalesce(us.display_name, u.display_name),
        'employee_code', us.employee_code,
        'department_name', (
          select d.name
            from public.organization_account_person_links l
            join public.organization_person_department_memberships m
              on m.person_id = l.person_id
             and m.started_at <= v_now
             and (m.ended_at is null or m.ended_at > v_now)
            join public.organization_departments d
              on d.department_id = m.department_id
           where l.app_user_id = u.app_user_id
             and l.started_at <= v_now
             and (l.ended_at is null or l.ended_at > v_now)
           order by m.started_at desc
           limit 1
        )
      )
      order by u.display_name asc, u.app_user_id asc
    ),
    '[]'::jsonb
  )
    into v_users
    from public.direct_entry_app_users u
    left join lateral public.approval__internal_user_summary(u.app_user_id) us on true
   where u.enabled = true
     and not public.partner__internal_is_partner_app_user(u.app_user_id)
     and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
     and not public.direct_entry_authz__internal_is_external_account(u.app_user_id);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'group_id', g.group_id,
        'code', g.code,
        'name', g.name
      )
      order by g.code asc
    ),
    '[]'::jsonb
  )
    into v_groups
    from public.authz_user_groups g
   where g.active = true;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'department_id', d.department_id,
        'code', d.code,
        'name', d.name
      )
      order by d.code asc, d.department_id asc
    ),
    '[]'::jsonb
  )
    into v_departments
    from public.organization_departments d
   where d.is_active = true;

  v_roles := pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object('module_code', 'approvals', 'role_code', 'APPROVAL_CONFIG_ADMIN', 'label', 'Quản trị quy trình duyệt'),
    pg_catalog.jsonb_build_object('module_code', 'approvals', 'role_code', 'APPROVAL_FINANCE_REVIEWER', 'label', 'Kế toán / Chi ngân'),
    pg_catalog.jsonb_build_object('module_code', 'approvals', 'role_code', 'APPROVAL_BOD_APPROVER', 'label', 'Ban Giám đốc phê duyệt'),
    pg_catalog.jsonb_build_object('module_code', 'approvals', 'role_code', 'APPROVAL_AUDITOR', 'label', 'Giám sát / Kiểm toán')
  );

  return pg_catalog.jsonb_build_object(
    'users', v_users,
    'groups', v_groups,
    'module_roles', v_roles,
    'departments', v_departments
  );
end;
$function$;

revoke all on function public.approval_admin_list_assignee_directory_v1(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_admin_list_assignee_directory_v1(text, uuid)
  to service_role;

-- =============================================================================
-- SECTION 3: Polish Vietnamese diacritics, publish PROCUREMENT_EXPENSE v3,
--            and soft-disable unused seeded business templates
-- =============================================================================

do $approval_procurement_v3_and_cleanup$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_tpl_id uuid;
  v_next_ver integer;
  v_v3_title text := 'Quy trình mua sắm v3 (Tổ trưởng/Trưởng phòng -> Phòng Vận hành -> BoD)';
  v_pe_v3_blueprint jsonb;
begin
  -- 3.1 Polish Vietnamese diacritics on the 4 older templates
  update public.approval_templates
     set name = 'Đề xuất mua sắm / chi phí',
         description = 'Đề xuất mua sắm, chi phí: Nhân viên -> Tổ trưởng/Trưởng phòng -> Phòng Vận hành -> Ban Giám đốc -> Kế toán giải ngân & quyết toán.',
         active = true,
         updated_at = v_now
   where code = 'PROCUREMENT_EXPENSE';

  update public.approval_templates
     set name = 'Tạm ứng lương nhân viên nội bộ',
         description = 'Đề xuất tạm ứng lương cho nhân viên nội bộ.',
         updated_at = v_now
   where code = 'STAFF_SALARY_ADVANCE';

  update public.approval_templates
     set name = 'Đối soát & khiếu nại công dự án',
         description = 'Quy trình đối soát bảng công dự án với đối tác và phê duyệt chi bù công.',
         active = true,
         updated_at = v_now
   where code = 'WORKDAY_RECONCILIATION';

  update public.approval_templates
     set name = 'Khiếu nại công từ Cổng NLĐ',
         description = 'Khiếu nại ngày công / bảng lương do người lao động gửi từ Cổng NLĐ.',
         active = true,
         updated_at = v_now
   where code = 'WORKER_DISPUTE';

  -- 3.2 Publish PROCUREMENT_EXPENSE v3 (idempotent)
  select t.template_id
    into v_tpl_id
    from public.approval_templates t
   where t.code = 'PROCUREMENT_EXPENSE';

  if v_tpl_id is not null
     and not exists (
       select 1
         from public.approval_workflow_versions v
        where v.template_id = v_tpl_id
          and v.title = v_v3_title
     ) then
    v_pe_v3_blueprint := pg_catalog.jsonb_build_object(
      'form_schema', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('key', 'vendor_or_payee', 'label', 'Nhà cung cấp / Người nhận', 'type', 'text', 'required', true),
        pg_catalog.jsonb_build_object('key', 'expense_category', 'label', 'Hạng mục chi', 'type', 'text', 'required', false),
        pg_catalog.jsonb_build_object('key', 'bank_info', 'label', 'Thông tin thanh toán', 'type', 'textarea', 'required', false)
      ),
      'settings', pg_catalog.jsonb_build_object(
        'resubmit_mode', 'RESUME_AT_NODE',
        'allow_early_close_on_disburse', true,
        'over_budget_policy', 'SPAWN_SUPPLEMENT_TO_BOD'
      ),
      'nodes', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'node_position', 1,
          'node_key', 'team_or_dept_review',
          'title', 'Tổ trưởng / Trưởng phòng xác nhận',
          'node_type', 'APPROVAL',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', false,
          'run_if_json', null,
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'DIRECT_TEAM_LEADER',
            'fallback_policy', 'DEPARTMENT_HEAD',
            'fallback_chain', pg_catalog.jsonb_build_array('DEPARTMENT_HEAD', 'BRANCH_MANAGER', 'ADMIN_FALLBACK')
          )
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 2,
          'node_key', 'ops_department_review',
          'title', 'Phòng Vận hành xác nhận',
          'node_type', 'APPROVAL',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', false,
          'run_if_json', null,
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'DEPARTMENT_HEAD',
            'department_code', 'IT',
            'fallback_policy', 'ADMIN_FALLBACK',
            'fallback_chain', pg_catalog.jsonb_build_array('ADMIN_FALLBACK')
          )
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 3,
          'node_key', 'bod_approval',
          'title', 'Ban Giám đốc (BoD) phê duyệt',
          'node_type', 'APPROVAL',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', true,
          'allow_self_approve', false,
          'run_if_json', null,
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'MODULE_ROLE',
            'module_code', 'approvals',
            'role_code', 'APPROVAL_BOD_APPROVER',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 4,
          'node_key', 'finance_disburse',
          'title', 'Kế toán giải ngân chi phí',
          'node_type', 'ACTION_DISBURSE',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', false,
          'run_if_json', null,
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'MODULE_ROLE',
            'module_code', 'approvals',
            'role_code', 'APPROVAL_FINANCE_REVIEWER',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 5,
          'node_key', 'submit_settlement_evidence',
          'title', 'Người đề xuất nộp hóa đơn quyết toán',
          'node_type', 'ACTION_SUBMIT_EVIDENCE',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', true,
          'run_if_json', pg_catalog.jsonb_build_object(
            '!=', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('var', 'early_close_on_disburse'), true)
          ),
          'assignee_spec', pg_catalog.jsonb_build_object('source', 'REQUESTER')
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 6,
          'node_key', 'finance_settlement_review',
          'title', 'Kế toán đối soát quyết toán',
          'node_type', 'REVIEW',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', false,
          'run_if_json', pg_catalog.jsonb_build_object(
            '!=', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('var', 'early_close_on_disburse'), true)
          ),
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'MODULE_ROLE',
            'module_code', 'approvals',
            'role_code', 'APPROVAL_FINANCE_REVIEWER',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        )
      )
    );

    perform public.approval__internal_validate_workflow_nodes(v_tpl_id, v_pe_v3_blueprint, true);

    update public.approval_workflow_versions v
       set status = 'ARCHIVED',
           updated_at = v_now
     where v.template_id = v_tpl_id
       and v.status = 'PUBLISHED';

    select coalesce(pg_catalog.max(v.version_number), 0) + 1
      into v_next_ver
      from public.approval_workflow_versions v
     where v.template_id = v_tpl_id;

    insert into public.approval_workflow_versions (
      template_id,
      version_number,
      status,
      title,
      blueprint_json,
      published_at,
      created_at,
      updated_at
    )
    values (
      v_tpl_id,
      v_next_ver,
      'PUBLISHED',
      v_v3_title,
      v_pe_v3_blueprint,
      v_now,
      v_now,
      v_now
    );
  end if;

  -- 3.3 Soft-disable the 8 unused seeded business templates (only when 0 requests exist)
  update public.approval_templates t
     set active = false,
         updated_at = v_now
   where t.code in (
     'STAFF_SALARY_ADVANCE',
     'ASSET_TRANSFER',
     'ASSET_DISPOSAL',
     'BUSINESS_TRIP_REQUEST',
     'BRANCH_RECURRING_PAYMENT',
     'ASSET_ALLOCATION_REQUEST',
     'RECRUITMENT_REQUEST',
     'CONTRACT_SIGNING_REQUEST'
   )
     and t.active = true
     and not exists (
       select 1
         from public.approval_requests r
        where r.template_id = t.template_id
     );
end
$approval_procurement_v3_and_cleanup$;

commit;
