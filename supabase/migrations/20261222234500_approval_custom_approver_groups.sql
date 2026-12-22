-- =============================================================================
-- Migration #380: Reusable custom approver groups for Approval Hub
--   1. Table public.approval_custom_groups (RLS forced, zero direct table grants)
--   2. Extend approval__internal_validate_workflow_nodes &
--      approval__internal_resolve_node_assignees_v2 for CUSTOM_GROUP
--   3. Include custom_groups in approval_admin_list_assignee_directory_v1
--   4. Add service_role RPCs:
--      - approval_admin_upsert_custom_group_v1
--      - approval_admin_delete_custom_group_v1
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Reusable custom approver groups table
-- =============================================================================

create table if not exists public.approval_custom_groups (
  custom_group_id uuid primary key default gen_random_uuid(),
  name text not null check (pg_catalog.length(pg_catalog.btrim(name)) between 1 and 120),
  description text null check (description is null or pg_catalog.length(description) <= 400),
  member_app_user_ids uuid[] not null check (coalesce(pg_catalog.array_length(member_app_user_ids, 1), 0) >= 1),
  is_active boolean not null default true,
  created_by_app_user_id uuid null references public.direct_entry_app_users(app_user_id),
  updated_by_app_user_id uuid null references public.direct_entry_app_users(app_user_id),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create unique index if not exists idx_approval_custom_groups_active_name_unique
  on public.approval_custom_groups (pg_catalog.lower(pg_catalog.btrim(name)))
  where is_active = true;

alter table public.approval_custom_groups enable row level security;
alter table public.approval_custom_groups force row level security;
revoke all on table public.approval_custom_groups from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Extend workflow node validator to accept CUSTOM_GROUP
-- =============================================================================

create or replace function public.approval__internal_validate_workflow_nodes(
  p_template_id uuid,
  p_blueprint jsonb,
  p_enforce_bod boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_tpl public.approval_templates%rowtype;
  v_norm jsonb;
  v_nodes jsonb;
  v_node jsonb;
  v_seen_keys text[] := array[]::text[];
  v_key text;
  v_title text;
  v_type text;
  v_consensus text;
  v_spec jsonb;
  v_src text;
  v_first_disburse_pos integer := 999999;
  v_first_disburse_run_if jsonb := null;
  v_has_bod_before_disburse boolean := false;
  v_pos integer := 0;
  v_resubmit_mode text;
  v_node_run_if jsonb;
  v_custom_group_id text;
begin
  select t.*
    into v_tpl
    from public.approval_templates t
   where t.template_id = p_template_id;

  if not found then
    raise exception 'APPROVAL_TEMPLATE_NOT_FOUND' using errcode = '22023';
  end if;

  v_norm := public.approval__internal_normalize_blueprint(p_blueprint);
  v_resubmit_mode := v_norm->'settings'->>'resubmit_mode';
  if v_resubmit_mode not in ('RESUME_AT_NODE', 'RESTART_FROM_FIRST') then
    raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
  end if;

  v_nodes := v_norm->'nodes';
  if pg_catalog.jsonb_array_length(v_nodes) < 1 or pg_catalog.jsonb_array_length(v_nodes) > 30 then
    raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
  end if;

  for v_node in select value from pg_catalog.jsonb_array_elements(v_nodes)
  loop
    v_pos := (v_node->>'node_position')::integer;
    v_key := v_node->>'node_key';
    v_title := v_node->>'title';
    v_type := v_node->>'node_type';
    v_consensus := v_node->>'consensus_mode';
    v_spec := v_node->'assignee_spec';
    v_src := pg_catalog.upper(pg_catalog.btrim(coalesce(v_spec->>'source', v_spec->>'type', '')));

    if v_key !~ '^[a-z][a-z0-9_]{1,63}$' or v_key = any(v_seen_keys) then
      raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
    end if;
    v_seen_keys := pg_catalog.array_append(v_seen_keys, v_key);

    if pg_catalog.length(v_title) < 2 or pg_catalog.length(v_title) > 160 then
      raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
    end if;

    if v_type not in ('APPROVAL', 'REVIEW', 'ACTION_DISBURSE', 'ACTION_SUBMIT_EVIDENCE', 'AI_PRECHECK') then
      raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
    end if;

    if v_consensus not in ('PARALLEL_ANY', 'PARALLEL_ALL', 'MAJORITY', 'SEQUENTIAL') then
      raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
    end if;

    if v_src not in (
      'SPECIFIC_USERS',
      'CUSTOM_GROUP',
      'REQUESTER',
      'DIRECT_TEAM_LEADER',
      'DEPARTMENT_HEAD',
      'BRANCH_MANAGER',
      'PROJECT_MANAGER',
      'PROJECT_ACCOUNTANT',
      'USER_GROUP',
      'MODULE_ROLE',
      'AI_AGENT'
    ) then
      raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
    end if;

    if v_type = 'AI_PRECHECK' and v_src <> 'AI_AGENT' then
      raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
    end if;
    if v_type <> 'AI_PRECHECK' and v_src = 'AI_AGENT' then
      raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
    end if;

    if v_src = 'SPECIFIC_USERS' and (
      pg_catalog.jsonb_typeof(v_spec->'user_ids') <> 'array'
      or pg_catalog.jsonb_array_length(v_spec->'user_ids') < 1
    ) then
      raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
    end if;

    if v_src = 'CUSTOM_GROUP' then
      v_custom_group_id := pg_catalog.btrim(coalesce(v_spec->>'custom_group_id', ''));
      if v_custom_group_id !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
        raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
      end if;
    end if;

    if v_src = 'MODULE_ROLE' and pg_catalog.btrim(coalesce(v_spec->>'role_code', '')) = '' then
      raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
    end if;

    if v_src = 'USER_GROUP'
       and pg_catalog.btrim(coalesce(v_spec->>'group_id', '')) = ''
       and pg_catalog.btrim(coalesce(v_spec->>'group_code', '')) = '' then
      raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
    end if;

    perform public.approval__internal_validate_json_logic(v_node->'run_if_json', 0);

    if v_type = 'ACTION_DISBURSE' and v_pos < v_first_disburse_pos then
      v_first_disburse_pos := v_pos;
      v_first_disburse_run_if := v_node->'run_if_json';
    end if;
  end loop;

  if p_enforce_bod and (v_tpl.requires_bod_approval or v_tpl.category in ('FINANCE_SPENDING', 'STAFF_ADVANCE')) then
    for v_node in select value from pg_catalog.jsonb_array_elements(v_nodes)
    loop
      v_pos := (v_node->>'node_position')::integer;
      v_type := v_node->>'node_type';
      v_spec := v_node->'assignee_spec';
      v_src := pg_catalog.upper(pg_catalog.btrim(coalesce(v_spec->>'source', v_spec->>'type', '')));
      v_node_run_if := v_node->'run_if_json';

      if v_type = 'APPROVAL'
         and coalesce((v_node->>'requires_bod_role')::boolean, false) = true
         and v_pos < v_first_disburse_pos
         and v_src <> 'REQUESTER'
         and (
           v_node_run_if is null
           or pg_catalog.jsonb_typeof(v_node_run_if) = 'null'
           or (
             v_first_disburse_pos < 999999
             and v_first_disburse_run_if is not null
             and pg_catalog.jsonb_typeof(v_first_disburse_run_if) <> 'null'
             and v_node_run_if = v_first_disburse_run_if
           )
         ) then
        v_has_bod_before_disburse := true;
      end if;
    end loop;

    if not v_has_bod_before_disburse then
      raise exception 'APPROVAL_SPENDING_REQUIRES_BOD' using errcode = '22023';
    end if;
  end if;

  return v_norm;
end;
$function$;

revoke all on function public.approval__internal_validate_workflow_nodes(uuid, jsonb, boolean)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Extend assignee resolution for CUSTOM_GROUP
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
  v_custom_group_id_text text;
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
  elsif v_src = 'CUSTOM_GROUP' then
    v_custom_group_id_text := nullif(pg_catalog.btrim(coalesce(v_spec->>'custom_group_id', '')), '');
    if v_custom_group_id_text is not null
       and v_custom_group_id_text ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      select coalesce(array(
        select u.app_user_id
          from public.approval_custom_groups cg
          cross join lateral unnest(cg.member_app_user_ids) with ordinality as m(uid, ord)
          join public.direct_entry_app_users u
            on u.app_user_id = m.uid
         where cg.custom_group_id = v_custom_group_id_text::uuid
           and cg.is_active = true
           and u.enabled = true
           and not public.partner__internal_is_partner_app_user(u.app_user_id)
           and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
           and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
         order by m.ord asc
      ), array[]::uuid[])
        into v_raw_uids;
    end if;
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
      elsif v_fb_step = 'CUSTOM_GROUP' then
        v_custom_group_id_text := nullif(pg_catalog.btrim(coalesce(v_spec->>'fallback_custom_group_id', '')), '');
        if v_custom_group_id_text is not null
           and v_custom_group_id_text ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
          for v_uid in
            select u.app_user_id
              from public.approval_custom_groups cg
              cross join lateral unnest(cg.member_app_user_ids) with ordinality as m(uid, ord)
              join public.direct_entry_app_users u
                on u.app_user_id = m.uid
             where cg.custom_group_id = v_custom_group_id_text::uuid
               and cg.is_active = true
               and u.enabled = true
               and not public.partner__internal_is_partner_app_user(u.app_user_id)
               and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
               and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
               and (v_allow_self or u.app_user_id <> p_requester_app_user_id)
             order by m.ord asc
          loop
            v_count := v_count + 1;
            return query select v_uid, null::uuid, null::uuid, 'FALLBACK_CUSTOM_GROUP'::text, false;
          end loop;
        end if;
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
-- SECTION 4: Include custom_groups in assignee directory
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
  v_custom_groups jsonb := '[]'::jsonb;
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

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'custom_group_id', cg.custom_group_id,
        'name', cg.name,
        'description', cg.description,
        'member_app_user_ids', coalesce(to_jsonb(cg.member_app_user_ids), '[]'::jsonb),
        'members', coalesce((
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'app_user_id', u.app_user_id,
              'display_name', coalesce(us.display_name, u.display_name),
              'employee_code', us.employee_code
            )
            order by m.ord asc
          )
            from unnest(cg.member_app_user_ids) with ordinality as m(uid, ord)
            join public.direct_entry_app_users u
              on u.app_user_id = m.uid
             and u.enabled = true
            left join lateral public.approval__internal_user_summary(u.app_user_id) us on true
        ), '[]'::jsonb),
        'updated_at', public.project_hub__internal_iso_utc(cg.updated_at)
      )
      order by pg_catalog.lower(cg.name) asc, cg.custom_group_id asc
    ),
    '[]'::jsonb
  )
    into v_custom_groups
    from public.approval_custom_groups cg
   where cg.is_active = true;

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
    'departments', v_departments,
    'custom_groups', v_custom_groups
  );
end;
$function$;

revoke all on function public.approval_admin_list_assignee_directory_v1(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_admin_list_assignee_directory_v1(text, uuid)
  to service_role;

-- =============================================================================
-- SECTION 5: CRUD RPCs for custom approver groups (service_role only)
-- =============================================================================

create or replace function public.approval_admin_upsert_custom_group_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_custom_group_id uuid,
  p_name text,
  p_description text,
  p_member_app_user_ids uuid[]
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_name text := pg_catalog.btrim(coalesce(p_name, ''));
  v_desc text := nullif(pg_catalog.btrim(coalesce(p_description, '')), '');
  v_valid_members uuid[];
  v_row public.approval_custom_groups%rowtype;
  v_members jsonb := '[]'::jsonb;
begin
  perform public.approval__internal_assert_config_admin(p_auth_subject, p_app_user_id);

  if pg_catalog.length(v_name) < 1 or pg_catalog.length(v_name) > 120 then
    raise exception 'APPROVAL_INPUT_INVALID' using errcode = '22023';
  end if;
  if v_desc is not null and pg_catalog.length(v_desc) > 400 then
    raise exception 'APPROVAL_INPUT_INVALID' using errcode = '22023';
  end if;

  select coalesce(array(
    select dedup.uid
      from (
        select m.uid, min(m.ord) as first_ord
          from unnest(coalesce(p_member_app_user_ids, array[]::uuid[])) with ordinality as m(uid, ord)
          join public.direct_entry_app_users u
            on u.app_user_id = m.uid
           and u.enabled = true
           and not public.partner__internal_is_partner_app_user(u.app_user_id)
           and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
           and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
         group by m.uid
      ) dedup
     order by dedup.first_ord asc
  ), array[]::uuid[])
    into v_valid_members;

  if coalesce(pg_catalog.array_length(v_valid_members, 1), 0) < 1 then
    raise exception 'APPROVAL_INPUT_INVALID' using errcode = '22023';
  end if;

  if exists (
    select 1
      from public.approval_custom_groups cg
     where cg.is_active = true
       and pg_catalog.lower(pg_catalog.btrim(cg.name)) = pg_catalog.lower(v_name)
       and (p_custom_group_id is null or cg.custom_group_id <> p_custom_group_id)
  ) then
    raise exception 'APPROVAL_CUSTOM_GROUP_NAME_TAKEN' using errcode = '23505';
  end if;

  if p_custom_group_id is null then
    insert into public.approval_custom_groups (
      name,
      description,
      member_app_user_ids,
      is_active,
      created_by_app_user_id,
      updated_by_app_user_id,
      created_at,
      updated_at
    )
    values (
      v_name,
      v_desc,
      v_valid_members,
      true,
      p_app_user_id,
      p_app_user_id,
      v_now,
      v_now
    )
    returning * into v_row;
  else
    update public.approval_custom_groups
       set name = v_name,
           description = v_desc,
           member_app_user_ids = v_valid_members,
           updated_by_app_user_id = p_app_user_id,
           updated_at = v_now
     where custom_group_id = p_custom_group_id
       and is_active = true
     returning * into v_row;

    if not found then
      raise exception 'APPROVAL_CUSTOM_GROUP_NOT_FOUND' using errcode = '22023';
    end if;
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'app_user_id', u.app_user_id,
        'display_name', coalesce(us.display_name, u.display_name),
        'employee_code', us.employee_code
      )
      order by m.ord asc
    ),
    '[]'::jsonb
  )
    into v_members
    from unnest(v_row.member_app_user_ids) with ordinality as m(uid, ord)
    join public.direct_entry_app_users u
      on u.app_user_id = m.uid
     and u.enabled = true
    left join lateral public.approval__internal_user_summary(u.app_user_id) us on true;

  return pg_catalog.jsonb_build_object(
    'custom_group', pg_catalog.jsonb_build_object(
      'custom_group_id', v_row.custom_group_id,
      'name', v_row.name,
      'description', v_row.description,
      'member_app_user_ids', coalesce(to_jsonb(v_row.member_app_user_ids), '[]'::jsonb),
      'members', v_members,
      'updated_at', public.project_hub__internal_iso_utc(v_row.updated_at)
    )
  );
end;
$function$;

revoke all on function public.approval_admin_upsert_custom_group_v1(text, uuid, uuid, text, text, uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.approval_admin_upsert_custom_group_v1(text, uuid, uuid, text, text, uuid[])
  to service_role;

create or replace function public.approval_admin_delete_custom_group_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_custom_group_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_row public.approval_custom_groups%rowtype;
begin
  perform public.approval__internal_assert_config_admin(p_auth_subject, p_app_user_id);

  if p_custom_group_id is null then
    raise exception 'APPROVAL_INPUT_INVALID' using errcode = '22023';
  end if;

  select cg.*
    into v_row
    from public.approval_custom_groups cg
   where cg.custom_group_id = p_custom_group_id
   for update;

  if not found then
    raise exception 'APPROVAL_CUSTOM_GROUP_NOT_FOUND' using errcode = '22023';
  end if;

  if exists (
    select 1
      from public.approval_workflow_versions v
      cross join lateral pg_catalog.jsonb_array_elements(coalesce(v.blueprint_json->'nodes', '[]'::jsonb)) as n(node)
     where v.status in ('PUBLISHED', 'DRAFT')
       and (
         (
           pg_catalog.upper(coalesce(n.node->'assignee_spec'->>'source', '')) = 'CUSTOM_GROUP'
           and pg_catalog.lower(coalesce(n.node->'assignee_spec'->>'custom_group_id', '')) = pg_catalog.lower(p_custom_group_id::text)
         )
         or (
           pg_catalog.upper(coalesce(n.node->'assignee_spec'->>'fallback_policy', '')) = 'CUSTOM_GROUP'
           and pg_catalog.lower(coalesce(n.node->'assignee_spec'->>'fallback_custom_group_id', '')) = pg_catalog.lower(p_custom_group_id::text)
         )
       )
  ) then
    raise exception 'APPROVAL_CUSTOM_GROUP_IN_USE' using errcode = '22023';
  end if;

  delete from public.approval_custom_groups
   where custom_group_id = v_row.custom_group_id;

  return pg_catalog.jsonb_build_object(
    'deleted', true,
    'custom_group_id', v_row.custom_group_id
  );
end;
$function$;

revoke all on function public.approval_admin_delete_custom_group_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_admin_delete_custom_group_v1(text, uuid, uuid)
  to service_role;

commit;
