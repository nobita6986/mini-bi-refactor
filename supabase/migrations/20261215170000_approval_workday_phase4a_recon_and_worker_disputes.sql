-- =============================================================================
-- Approval Hub & Workday Reconciliation - Phase 4A:
--   Workday Reconciliation Items, Worker Disputes & Workflow Integration
-- Migration #354
--
-- Additive forward migration introducing:
--   1. public.approval_templates.allow_worker_requester column + update to
--      approval__internal_build_request_ctx (compensation_amount_vnd),
--      approval__internal_validate_workflow_nodes (conditional BoD paired with
--      identical condition on ACTION_DISBURSE), and
--      approval__internal_resolve_node_assignees (fallback_chain / MODULE_ROLE
--      fallback support).
--   2. public.workday_recon_items (FORCE RLS, 0 client policies, REVOKE ALL) +
--      stale-item propagation from workday_payroll_publish_batch_v1.
--   3. Seed Version 1 (PUBLISHED) for WORKDAY_RECONCILIATION & WORKER_DISPUTE.
--   4. 8 service_role-only RPCs:
--      - approval_submit_workday_reconciliation_batch_v1
--      - approval_list_workday_recon_items_v1
--      - approval_review_workday_recon_item_v1
--      - approval_get_workday_partner_export_v1
--      - workday_payroll_search_workers_v1
--      - worker_portal_list_disputes_v1
--      - worker_portal_get_dispute_v1
--      - worker_portal_create_dispute_v1
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Schema Extensions & Phase 2 Workflow Engine Upgrades
-- -----------------------------------------------------------------------------
alter table public.approval_templates
  add column if not exists allow_worker_requester boolean not null default false;

create table if not exists public.workday_recon_items (
  item_id uuid primary key default gen_random_uuid(),
  request_id uuid not null
    references public.approval_requests(request_id) on delete cascade,
  period_id uuid not null
    references public.workday_recon_periods(period_id) on delete restrict,
  project_id text not null
    references public.direct_entry_projects(project_id) on delete restrict,
  worker_id uuid not null
    references public.worker_profiles(worker_id) on delete restrict,
  entry_id uuid null
    references public.direct_entries(entry_id) on delete restrict,
  payroll_row_id uuid null
    references public.payroll_import_rows(row_id) on delete restrict,
  policy_id uuid null
    references public.workday_recon_policies(policy_id) on delete restrict,
  policy_version integer null
    constraint workday_recon_items_policy_ver_chk check (policy_version is null or policy_version >= 1),
  reason_code text not null default 'WORKDAY_MISMATCH'
    constraint workday_recon_items_reason_code_chk check (pg_catalog.length(pg_catalog.btrim(reason_code)) between 2 and 64),
  reason_text text not null
    constraint workday_recon_items_reason_text_chk check (pg_catalog.length(pg_catalog.btrim(reason_text)) between 2 and 1000),
  note text null
    constraint workday_recon_items_note_chk check (note is null or pg_catalog.length(note) <= 2000),
  engine_result_json jsonb not null default '{}'::jsonb,
  policy_snapshot_json jsonb not null default '{}'::jsonb,
  decision_code text not null default 'PENDING'
    constraint workday_recon_items_decision_chk
    check (decision_code in ('PENDING', 'REJECT', 'FORWARD_PARTNER', 'COMPENSATE', 'NEED_INFO')),
  compensation_amount_vnd numeric(14, 2) not null default 0
    constraint workday_recon_items_comp_chk check (compensation_amount_vnd >= 0),
  decision_note text null
    constraint workday_recon_items_decision_note_chk check (decision_note is null or pg_catalog.length(decision_note) <= 2000),
  decided_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  decided_at timestamptz null,
  is_stale boolean not null default false,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index if not exists workday_recon_items_req_idx
  on public.workday_recon_items (request_id, is_stale, created_at asc);

create index if not exists workday_recon_items_period_worker_idx
  on public.workday_recon_items (period_id, worker_id, project_id);

create index if not exists workday_recon_items_payroll_row_idx
  on public.workday_recon_items (payroll_row_id)
  where payroll_row_id is not null;

alter table public.workday_recon_items enable row level security;
alter table public.workday_recon_items force row level security;
revoke all on table public.workday_recon_items from public, anon, authenticated, service_role;

-- Update approval__internal_build_request_ctx to expose compensation_amount_vnd
create or replace function public.approval__internal_build_request_ctx(
  p_req public.approval_requests
)
returns jsonb
language sql
immutable
set search_path = pg_catalog, public
as $function$
  select pg_catalog.jsonb_build_object(
    'request_id', p_req.request_id,
    'template_code', p_req.template_code,
    'project_id', p_req.project_id,
    'department_id', p_req.department_id,
    'amount_vnd', p_req.amount_vnd,
    'compensation_amount_vnd', coalesce(p_req.compensation_amount_vnd, 0),
    'disbursed_amount_vnd', p_req.disbursed_amount_vnd,
    'settled_amount_vnd', p_req.settled_amount_vnd,
    'settlement_mode', p_req.settlement_mode,
    'early_close_on_disburse', p_req.early_close_on_disburse,
    'parent_request_id', p_req.parent_request_id,
    'form_data', coalesce(p_req.form_data_json, '{}'::jsonb),
    'form', coalesce(p_req.form_data_json, '{}'::jsonb)
  );
$function$;

revoke all on function public.approval__internal_build_request_ctx(public.approval_requests)
  from public, anon, authenticated, service_role;

-- Update approval__internal_validate_workflow_nodes so BoD can share run_if_json
-- identically with ACTION_DISBURSE (so BoD is skipped ONLY when Disburse is also skipped).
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
      'REQUESTER',
      'DIRECT_TEAM_LEADER',
      'DEPARTMENT_HEAD',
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

-- Extend approval__internal_resolve_node_assignees to support fallback_chain
-- and MODULE_ROLE fallback cleanly (falling through to ADMIN_FALLBACK if empty).
create or replace function public.approval__internal_resolve_node_assignees(
  p_node jsonb,
  p_template_code text,
  p_requester_app_user_id uuid,
  p_project_id text default null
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
  v_today date := public.leave_management__internal_business_date();
  v_node_type text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_node->>'node_type', 'APPROVAL')));
  v_spec jsonb := coalesce(p_node->'assignee_spec', '{}'::jsonb);
  v_src text := pg_catalog.upper(pg_catalog.btrim(coalesce(v_spec->>'source', v_spec->>'type', '')));
  v_allow_self boolean := coalesce((p_node->>'allow_self_approve')::boolean, false)
    or v_src = 'REQUESTER'
    or v_node_type = 'ACTION_SUBMIT_EVIDENCE';
  v_fallback text := pg_catalog.upper(pg_catalog.btrim(
    coalesce(v_spec->>'fallback_policy', v_spec->>'fallback_assignee_policy', 'NONE')
  ));
  v_raw_uids uuid[] := array[]::uuid[];
  v_seen_uids uuid[] := array[]::uuid[];
  v_uid uuid;
  v_eff_uid uuid;
  v_del_id uuid;
  v_dept_id uuid;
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

    if v_dept_id is not null then
      v_uid := public.leave_management__internal_resolve_department_head_user(v_dept_id, v_now);
      if v_uid is not null then
        v_raw_uids := array[v_uid];
      end if;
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

      if v_fb_step = 'PROJECT_ACCOUNTANT' and p_project_id is not null then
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

revoke all on function public.approval__internal_resolve_node_assignees(jsonb, text, uuid, text)
  from public, anon, authenticated, service_role;

create or replace function public.approval__internal_can_view_request(
  p_actor_app_user_id uuid,
  p_req public.approval_requests
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today date := public.leave_management__internal_business_date();
  v_access jsonb;
  v_tpl public.approval_templates%rowtype;
  v_pa_info jsonb;
begin
  if p_req.requester_app_user_id = p_actor_app_user_id then
    return true;
  end if;

  v_access := public.approval__internal_actor_access(p_actor_app_user_id);
  if coalesce((v_access->>'can_view_all_monitoring')::boolean, false) then
    return true;
  end if;

  if exists (
    select 1
      from public.approval_tasks tk
     where tk.request_id = p_req.request_id
       and (
         tk.assignee_app_user_id = p_actor_app_user_id
         or tk.original_assignee_app_user_id = p_actor_app_user_id
       )
  ) then
    return true;
  end if;

  select t.*
    into v_tpl
    from public.approval_templates t
   where t.template_id = p_req.template_id;

  if coalesce((v_access->>'is_finance_reviewer')::boolean, false)
     and v_tpl.category in ('FINANCE_SPENDING', 'STAFF_ADVANCE') then
    return true;
  end if;

  if p_req.project_id is not null then
    if public.salary_advance__internal_is_effective_project_manager(p_actor_app_user_id, p_req.project_id, v_today) then
      return true;
    end if;
    v_pa_info := public.vendor_finance__internal_resolve_active_project_accountant(p_req.project_id, v_today);
    if coalesce((v_pa_info->>'has_assignment')::boolean, false)
       and coalesce((v_pa_info->>'accountant_active')::boolean, false)
       and nullif(v_pa_info->>'accountant_user_id', '') is not null
       and (v_pa_info->>'accountant_user_id')::uuid = p_actor_app_user_id then
      return true;
    end if;
  end if;

  return false;
end;
$function$;

revoke all on function public.approval__internal_can_view_request(uuid, public.approval_requests)
  from public, anon, authenticated, service_role;

-- Update approval_hub_list_inbox_v1 source_kind allowlist & workday_payroll_publish_batch_v1 stale items
create or replace function public.workday_payroll_publish_batch_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_batch_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_batch public.payroll_import_batches%rowtype;
  v_period public.workday_recon_periods%rowtype;
  v_stale_batches integer := 0;
  v_stale_items integer := 0;
begin
  perform public.workday_payroll__internal_assert_manager(p_auth_subject, p_app_user_id);

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id
   for update;

  if not found then
    raise exception 'WORKDAY_BATCH_NOT_FOUND' using errcode = '22023';
  end if;
  if v_batch.status = 'REJECTED' then
    raise exception 'WORKDAY_BATCH_REJECTED' using errcode = '22023';
  end if;
  if v_batch.status = 'PUBLISHED' then
    raise exception 'WORKDAY_BATCH_ALREADY_PUBLISHED' using errcode = '22023';
  end if;

  select p.*
    into v_period
    from public.workday_recon_periods p
   where p.period_id = v_batch.period_id
   for update;

  if v_period.status <> 'OPEN' then
    raise exception 'WORKDAY_PERIOD_CLOSED' using errcode = '22023';
  end if;

  update public.payroll_import_batches b
     set is_stale = true,
         updated_at = v_now
   where b.period_id = v_batch.period_id
     and b.batch_id <> v_batch.batch_id
     and b.status = 'PUBLISHED'
     and b.is_stale = false;
  get diagnostics v_stale_batches = row_count;

  update public.payroll_import_rows r
     set is_stale = true,
         updated_at = v_now
   where r.period_id = v_batch.period_id
     and r.batch_id <> v_batch.batch_id
     and r.is_stale = false;

  update public.workday_recon_items wi
     set is_stale = true,
         updated_at = v_now
    from public.approval_requests req
   where req.request_id = wi.request_id
     and wi.period_id = v_batch.period_id
     and wi.is_stale = false
     and req.status in ('DRAFT', 'IN_PROGRESS', 'CHANGES_REQUESTED')
     and (
       wi.payroll_row_id is null
       or exists (
         select 1
           from public.payroll_import_rows pr
          where pr.row_id = wi.payroll_row_id
            and pr.batch_id <> v_batch.batch_id
       )
     );
  get diagnostics v_stale_items = row_count;

  update public.payroll_import_batches
     set status = 'PUBLISHED',
         is_stale = false,
         published_by_app_user_id = p_app_user_id,
         published_at = v_now,
         updated_at = v_now
   where batch_id = v_batch.batch_id
   returning * into v_batch;

  return pg_catalog.jsonb_build_object(
    'batch', public.workday_payroll__internal_batch_json(v_batch),
    'stale_batch_count', coalesce(v_stale_batches, 0),
    'stale_item_count', coalesce(v_stale_items, 0)
  );
end;
$function$;

revoke all on function public.workday_payroll_publish_batch_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_publish_batch_v1(text, uuid, uuid)
  to service_role;

-- -----------------------------------------------------------------------------
-- 2. Seed Version 1 (PUBLISHED) for WORKDAY_RECONCILIATION & WORKER_DISPUTE
-- -----------------------------------------------------------------------------
do $seed$
declare
  v_wr_id uuid;
  v_wd_id uuid;
  v_comp_gt_zero jsonb := pg_catalog.jsonb_build_object(
    '>', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('var', 'compensation_amount_vnd'), 0)
  );
  v_wr_blueprint jsonb;
  v_wd_blueprint jsonb;
begin
  v_wr_blueprint := pg_catalog.jsonb_build_object(
    'form_schema', '[]'::jsonb,
    'settings', pg_catalog.jsonb_build_object(
      'resubmit_mode', 'RESUME_AT_NODE',
      'allow_early_close_on_disburse', true,
      'over_budget_policy', 'NONE'
    ),
    'nodes', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'node_position', 1,
        'node_key', 'ai_precheck',
        'title', 'AI Kiem tra doi soat so bo',
        'node_type', 'AI_PRECHECK',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', false,
        'run_if_json', null,
        'assignee_spec', pg_catalog.jsonb_build_object('source', 'AI_AGENT', 'agent_key', 'WORKDAY_RECON_PRECHECK')
      ),
      pg_catalog.jsonb_build_object(
        'node_position', 2,
        'node_key', 'accountant_review',
        'title', 'Ke toan du an doi soat cong',
        'node_type', 'REVIEW',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', false,
        'run_if_json', null,
        'assignee_spec', pg_catalog.jsonb_build_object(
          'source', 'PROJECT_ACCOUNTANT',
          'fallback_chain', pg_catalog.jsonb_build_array('MODULE_ROLE:APPROVAL_FINANCE_REVIEWER', 'ADMIN_FALLBACK')
        )
      ),
      pg_catalog.jsonb_build_object(
        'node_position', 3,
        'node_key', 'bod_approval',
        'title', 'Ban Giam Doc duyet chi bu cong',
        'node_type', 'APPROVAL',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', true,
        'allow_self_approve', false,
        'run_if_json', v_comp_gt_zero,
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
        'title', 'Ke toan chi bu cong cho NLD',
        'node_type', 'ACTION_DISBURSE',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', false,
        'run_if_json', v_comp_gt_zero,
        'assignee_spec', pg_catalog.jsonb_build_object(
          'source', 'PROJECT_ACCOUNTANT',
          'fallback_chain', pg_catalog.jsonb_build_array('MODULE_ROLE:APPROVAL_FINANCE_REVIEWER', 'ADMIN_FALLBACK')
        )
      )
    )
  );

  v_wd_blueprint := pg_catalog.jsonb_build_object(
    'form_schema', '[]'::jsonb,
    'settings', pg_catalog.jsonb_build_object(
      'resubmit_mode', 'RESUME_AT_NODE',
      'allow_early_close_on_disburse', true,
      'over_budget_policy', 'NONE'
    ),
    'nodes', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'node_position', 1,
        'node_key', 'pm_review',
        'title', 'QLDA xac minh khieu nai cong',
        'node_type', 'REVIEW',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', false,
        'run_if_json', null,
        'assignee_spec', pg_catalog.jsonb_build_object(
          'source', 'PROJECT_MANAGER',
          'fallback_chain', pg_catalog.jsonb_build_array('PROJECT_ACCOUNTANT', 'DEPARTMENT_HEAD', 'MODULE_ROLE:APPROVAL_FINANCE_REVIEWER', 'ADMIN_FALLBACK')
        )
      ),
      pg_catalog.jsonb_build_object(
        'node_position', 2,
        'node_key', 'accountant_review',
        'title', 'Ke toan doi soat khieu nai cong',
        'node_type', 'REVIEW',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', false,
        'run_if_json', null,
        'assignee_spec', pg_catalog.jsonb_build_object(
          'source', 'PROJECT_ACCOUNTANT',
          'fallback_chain', pg_catalog.jsonb_build_array('MODULE_ROLE:APPROVAL_FINANCE_REVIEWER', 'ADMIN_FALLBACK')
        )
      ),
      pg_catalog.jsonb_build_object(
        'node_position', 3,
        'node_key', 'bod_approval',
        'title', 'Ban Giam Doc duyet chi bu khieu nai',
        'node_type', 'APPROVAL',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', true,
        'allow_self_approve', false,
        'run_if_json', v_comp_gt_zero,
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
        'title', 'Ke toan chi bu khieu nai NLD',
        'node_type', 'ACTION_DISBURSE',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', false,
        'run_if_json', v_comp_gt_zero,
        'assignee_spec', pg_catalog.jsonb_build_object(
          'source', 'PROJECT_ACCOUNTANT',
          'fallback_chain', pg_catalog.jsonb_build_array('MODULE_ROLE:APPROVAL_FINANCE_REVIEWER', 'ADMIN_FALLBACK')
        )
      )
    )
  );

  insert into public.approval_templates (
    code, name, description, category, requires_bod_approval, supports_settlement, supports_project_scope, allow_worker_requester, active
  )
  values (
    'WORKDAY_RECONCILIATION',
    'Doi soat & khieu nai cong du an',
    'De xuat doi soat cong nhan vien theo lo du an tu nguon bang cong doi tac va cham cong BI.',
    'FINANCE_SPENDING',
    true,
    false,
    true,
    false,
    true
  )
  on conflict (code) do update
     set name = excluded.name,
         allow_worker_requester = excluded.allow_worker_requester
  returning template_id into v_wr_id;

  insert into public.approval_workflow_versions (
    template_id, version_number, status, title, blueprint_json, published_at
  )
  values (
    v_wr_id,
    1,
    'PUBLISHED',
    'Quy trinh doi soat cong v1 (4 buoc)',
    v_wr_blueprint,
    pg_catalog.clock_timestamp()
  )
  on conflict (template_id, version_number) do nothing;

  insert into public.approval_templates (
    code, name, description, category, requires_bod_approval, supports_settlement, supports_project_scope, allow_worker_requester, active
  )
  values (
    'WORKER_DISPUTE',
    'Khieu nai cong tu Cong NLD',
    'Khieu nai sai lech ngay cong duoc gui truc tiep tu Cong thong tin NLD.',
    'FINANCE_SPENDING',
    true,
    false,
    true,
    true,
    true
  )
  on conflict (code) do update
     set name = excluded.name,
         allow_worker_requester = excluded.allow_worker_requester
  returning template_id into v_wd_id;

  insert into public.approval_workflow_versions (
    template_id, version_number, status, title, blueprint_json, published_at
  )
  values (
    v_wd_id,
    1,
    'PUBLISHED',
    'Quy trinh khieu nai NLD v1 (4 buoc)',
    v_wd_blueprint,
    pg_catalog.clock_timestamp()
  )
  on conflict (template_id, version_number) do nothing;
end;
$seed$;

-- Upgrade approval_hub_get_counts_v1 to also expose WORKDAY_RECONCILIATION & WORKER_DISPUTE counts
create or replace function public.approval_hub_get_counts_v1(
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
  v_user public.direct_entry_app_users%rowtype;
  v_action_required_total integer := 0;
  v_my_submitted_open integer := 0;
  v_monitoring_total integer := 0;
  v_sa_count integer := 0;
  v_lv_count integer := 0;
  v_ae_count integer := 0;
  v_crm_count integer := 0;
  v_cr_count integer := 0;
  v_wr_count integer := 0;
  v_pe_count integer := 0;
  v_ssa_count integer := 0;
  v_wd_rec_count integer := 0;
  v_wd_dis_count integer := 0;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  with combined as (
    select *
      from public.approval__internal_inbox_rows(
        v_user.auth_subject,
        v_user.app_user_id,
        null,
        null,
        null
      )
    union all
    select *
      from public.approval__internal_dynamic_inbox_rows(
        v_user.auth_subject,
        v_user.app_user_id,
        null,
        null,
        null
      )
  )
  select
    pg_catalog.count(*) filter (where r.in_action_required)::integer,
    pg_catalog.count(*) filter (where r.in_my_submitted and r.is_open_submitted)::integer,
    pg_catalog.count(*) filter (where r.in_monitoring)::integer,
    pg_catalog.count(*) filter (where r.in_action_required and r.source_kind = 'SALARY_ADVANCE')::integer,
    pg_catalog.count(*) filter (where r.in_action_required and r.source_kind = 'LEAVE_REQUEST')::integer,
    pg_catalog.count(*) filter (where r.in_action_required and r.source_kind = 'ATTENDANCE_EXPLANATION')::integer,
    pg_catalog.count(*) filter (where r.in_action_required and r.source_kind = 'CRM_DISPUTE')::integer,
    pg_catalog.count(*) filter (where r.in_action_required and r.source_kind = 'CHANGE_REQUEST')::integer,
    pg_catalog.count(*) filter (where r.in_action_required and r.source_kind = 'WORK_REPORT')::integer,
    pg_catalog.count(*) filter (where r.in_action_required and r.source_kind = 'PROCUREMENT_EXPENSE')::integer,
    pg_catalog.count(*) filter (where r.in_action_required and r.source_kind = 'STAFF_SALARY_ADVANCE')::integer,
    pg_catalog.count(*) filter (where r.in_action_required and r.source_kind = 'WORKDAY_RECONCILIATION')::integer,
    pg_catalog.count(*) filter (where r.in_action_required and r.source_kind = 'WORKER_DISPUTE')::integer
  into
    v_action_required_total,
    v_my_submitted_open,
    v_monitoring_total,
    v_sa_count,
    v_lv_count,
    v_ae_count,
    v_crm_count,
    v_cr_count,
    v_wr_count,
    v_pe_count,
    v_ssa_count,
    v_wd_rec_count,
    v_wd_dis_count
  from combined r;

  return pg_catalog.jsonb_build_object(
    'action_required_total', coalesce(v_action_required_total, 0),
    'my_submitted_open', coalesce(v_my_submitted_open, 0),
    'monitoring_total', coalesce(v_monitoring_total, 0),
    'by_source', pg_catalog.jsonb_build_object(
      'SALARY_ADVANCE', coalesce(v_sa_count, 0),
      'LEAVE_REQUEST', coalesce(v_lv_count, 0),
      'ATTENDANCE_EXPLANATION', coalesce(v_ae_count, 0),
      'CRM_DISPUTE', coalesce(v_crm_count, 0),
      'CHANGE_REQUEST', coalesce(v_cr_count, 0),
      'WORK_REPORT', coalesce(v_wr_count, 0),
      'PROCUREMENT_EXPENSE', coalesce(v_pe_count, 0),
      'STAFF_SALARY_ADVANCE', coalesce(v_ssa_count, 0),
      'WORKDAY_RECONCILIATION', coalesce(v_wd_rec_count, 0),
      'WORKER_DISPUTE', coalesce(v_wd_dis_count, 0)
    )
  );
end;
$function$;

revoke all on function public.approval_hub_get_counts_v1(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_hub_get_counts_v1(text, uuid)
  to service_role;

-- -----------------------------------------------------------------------------
-- 3. Internal Worker Portal Auth & Identity Helpers (0 EXECUTE grants)
-- -----------------------------------------------------------------------------
create or replace function public.worker_portal__internal_assert_worker_actor(
  p_auth_subject text
)
returns public.worker_accounts
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_sub uuid;
  v_app_uid uuid;
begin
  begin
    v_sub := nullif(pg_catalog.btrim(coalesce(p_auth_subject, '')), '')::uuid;
  exception
    when invalid_text_representation then
      raise exception 'WORKER_PORTAL_FORBIDDEN' using errcode = '42501';
  end;

  if v_sub is null then
    raise exception 'WORKER_PORTAL_FORBIDDEN' using errcode = '42501';
  end if;

  select u.app_user_id
    into v_app_uid
    from public.direct_entry_app_users u
   where u.auth_subject = v_sub
     and u.enabled = true;

  if not found then
    raise exception 'WORKER_PORTAL_FORBIDDEN' using errcode = '42501';
  end if;

  return public.worker_account__internal_assert_worker_session(v_sub, v_app_uid);
end;
$function$;

revoke all on function public.worker_portal__internal_assert_worker_actor(text)
  from public, anon, authenticated, service_role;

create or replace function public.worker_portal__internal_resolve_worker_id(
  p_wa public.worker_accounts
)
returns uuid
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select coalesce(
    (
      select coalesce(wp.merged_into_worker_id, wp.worker_id)
        from public.worker_account_entry_links l
        join public.direct_entries e
          on e.entry_id = l.entry_id
         and e.deleted_at is null
         and e.voided_at is null
         and e.worker_id is not null
        join public.worker_profiles wp
          on wp.worker_id = e.worker_id
       where l.worker_account_id = p_wa.worker_account_id
         and l.link_state = 'VERIFIED'
       order by l.verified_at desc nulls last, l.created_at desc
       limit 1
    ),
    (
      select wp.worker_id
        from public.worker_profiles wp
       where wp.national_id_normalized = p_wa.cccd_normalized
         and wp.merged_into_worker_id is null
       limit 1
    )
  );
$function$;

revoke all on function public.worker_portal__internal_resolve_worker_id(public.worker_accounts)
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. Phase 4A Service Role RPCs (5 approval/workday + 3 worker_portal)
-- -----------------------------------------------------------------------------
create or replace function public.approval_submit_workday_reconciliation_batch_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_period_id uuid,
  p_rows jsonb,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_scope jsonb;
  v_can_all boolean := false;
  v_allowed text[] := array[]::text[];
  v_period public.workday_recon_periods%rowtype;
  v_tpl public.approval_templates%rowtype;
  v_ver public.approval_workflow_versions%rowtype;
  v_rows jsonb := coalesce(p_rows, '[]'::jsonb);
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_batch_sub_id uuid := gen_random_uuid();
  v_proj_rec record;
  v_item_row jsonb;
  v_req_id uuid;
  v_req_code text;
  v_proj_name text;
  v_sum_comp numeric(14, 0);
  v_item_id uuid;
  v_worker_id uuid;
  v_entry_id uuid;
  v_payroll_row_id uuid;
  v_policy_id uuid;
  v_policy_ver integer;
  v_item_comp numeric(14, 2);
  v_items_json jsonb;
  v_adv jsonb;
  v_req_out jsonb := '[]'::jsonb;
  v_existing_req record;
  v_existing_batch_id uuid;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);

  if pg_catalog.jsonb_typeof(v_rows) <> 'array' or pg_catalog.jsonb_array_length(v_rows) < 1 then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select p.*
    into v_period
    from public.workday_recon_periods p
   where p.period_id = p_period_id;

  if not found then
    raise exception 'WORKDAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  if not v_can_all and exists (
    select 1
      from pg_catalog.jsonb_array_elements(v_rows) r
     where nullif(pg_catalog.btrim(coalesce(r->>'project_id', '')), '') is null
        or not ((r->>'project_id') = any(v_allowed))
  ) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  if v_idem is not null then
    select r.batch_submission_id
      into v_existing_batch_id
      from public.approval_requests r
     where r.requester_app_user_id = p_app_user_id
       and r.template_code = 'WORKDAY_RECONCILIATION'
       and r.form_data_json->>'batch_idempotency_key' = v_idem
     order by r.created_at asc
     limit 1;

    if v_existing_batch_id is not null then
      for v_existing_req in
        select r.*, p.display_name as proj_name
          from public.approval_requests r
          left join public.direct_entry_projects p on p.project_id = r.project_id
         where r.batch_submission_id = v_existing_batch_id
         order by r.project_id asc
      loop
        select coalesce(
          pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'item_id', wi.item_id,
              'project_id', wi.project_id,
              'worker_id', wi.worker_id,
              'reason_code', wi.reason_code,
              'reason_text', wi.reason_text,
              'decision_code', wi.decision_code,
              'compensation_amount_vnd', wi.compensation_amount_vnd
            )
            order by wi.created_at asc
          ),
          '[]'::jsonb
        )
          into v_items_json
          from public.workday_recon_items wi
         where wi.request_id = v_existing_req.request_id;

        v_req_out := v_req_out || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'request_id', v_existing_req.request_id,
            'request_code', v_existing_req.request_code,
            'project_id', v_existing_req.project_id,
            'project_name', v_existing_req.proj_name,
            'status', v_existing_req.status,
            'item_count', pg_catalog.jsonb_array_length(v_items_json),
            'compensation_amount_vnd', coalesce(v_existing_req.compensation_amount_vnd, 0)::text,
            'new_task_assignee_ids', '[]'::jsonb,
            'items', v_items_json
          )
        );
      end loop;

      return pg_catalog.jsonb_build_object(
        'batch_submission_id', v_existing_batch_id,
        'period_id', v_period.period_id,
        'requests', v_req_out
      );
    end if;
  end if;

  select t.*
    into v_tpl
    from public.approval_templates t
   where t.code = 'WORKDAY_RECONCILIATION'
     and t.active = true;

  if not found then
    raise exception 'APPROVAL_TEMPLATE_NOT_FOUND' using errcode = '22023';
  end if;

  select v.*
    into v_ver
    from public.approval_workflow_versions v
   where v.template_id = v_tpl.template_id
     and v.status = 'PUBLISHED'
   limit 1;

  if not found then
    raise exception 'APPROVAL_NO_PUBLISHED_VERSION' using errcode = '22023';
  end if;

  for v_proj_rec in
    select pg_catalog.btrim(r->>'project_id') as proj_id,
           pg_catalog.jsonb_agg(r order by ord) as proj_rows
      from pg_catalog.jsonb_array_elements(v_rows) with ordinality as x(r, ord)
     group by pg_catalog.btrim(r->>'project_id')
     order by pg_catalog.btrim(r->>'project_id') asc
  loop
    if v_proj_rec.proj_id is null or v_proj_rec.proj_id = '' then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;

    select p.display_name
      into v_proj_name
      from public.direct_entry_projects p
     where p.project_id = v_proj_rec.proj_id;

    if not found then
      raise exception 'WORKDAY_PROJECT_NOT_FOUND' using errcode = '22023';
    end if;

    select coalesce(pg_catalog.sum(coalesce((x->>'compensation_amount_vnd')::numeric, 0)), 0)::numeric(14, 0)
      into v_sum_comp
      from pg_catalog.jsonb_array_elements(v_proj_rec.proj_rows) x;

    v_req_code := 'DX-' || pg_catalog.to_char(v_now at time zone 'Asia/Ho_Chi_Minh', 'YYYY')
      || '-' || pg_catalog.lpad(pg_catalog.nextval('public.approval_request_code_seq')::text, 6, '0');

    insert into public.approval_requests (
      request_code,
      template_id,
      template_code,
      workflow_version_id,
      blueprint_snapshot,
      requester_app_user_id,
      project_id,
      status,
      title,
      summary,
      amount_vnd,
      compensation_amount_vnd,
      form_data_json,
      batch_submission_id,
      period_id,
      settlement_mode,
      current_iteration,
      idempotency_key,
      submitted_at
    )
    values (
      v_req_code,
      v_tpl.template_id,
      v_tpl.code,
      v_ver.version_id,
      v_ver.blueprint_json,
      p_app_user_id,
      v_proj_rec.proj_id,
      'IN_PROGRESS',
      'Doi soat cong ' || v_period.period_code || ' - ' || v_proj_name,
      'Lo doi soat ' || pg_catalog.jsonb_array_length(v_proj_rec.proj_rows)::text || ' nhan su du an ' || v_proj_name,
      v_sum_comp,
      v_sum_comp,
      pg_catalog.jsonb_build_object(
        'period_id', v_period.period_id,
        'period_code', v_period.period_code,
        'batch_idempotency_key', v_idem
      ),
      v_batch_sub_id,
      v_period.period_id,
      'DIRECT_FINAL',
      1,
      case when v_idem is not null then v_idem || ':' || v_proj_rec.proj_id else null end,
      v_now
    )
    returning request_id into v_req_id;

    insert into public.approval_iterations (
      request_id,
      iteration_number,
      trigger_kind,
      entry_node_key,
      started_by_app_user_id,
      snapshot_form_data_json,
      snapshot_amount_vnd
    )
    values (
      v_req_id,
      1,
      'INITIAL_SUBMIT',
      'ai_precheck',
      p_app_user_id,
      pg_catalog.jsonb_build_object('period_id', v_period.period_id, 'project_id', v_proj_rec.proj_id),
      v_sum_comp
    );

    insert into public.approval_events (request_id, iteration_number, event_type, actor_app_user_id)
    values
      (v_req_id, 0, 'CREATED', p_app_user_id),
      (v_req_id, 1, 'SUBMITTED', p_app_user_id);

    v_items_json := '[]'::jsonb;
    for v_item_row in select value from pg_catalog.jsonb_array_elements(v_proj_rec.proj_rows)
    loop
      v_worker_id := (v_item_row->>'worker_id')::uuid;
      v_entry_id := nullif(pg_catalog.btrim(coalesce(v_item_row->>'entry_id', '')), '')::uuid;
      v_payroll_row_id := nullif(pg_catalog.btrim(coalesce(v_item_row->>'payroll_row_id', '')), '')::uuid;
      v_policy_id := nullif(pg_catalog.btrim(coalesce(v_item_row->>'policy_id', '')), '')::uuid;
      v_policy_ver := (v_item_row->>'policy_version')::integer;
      v_item_comp := greatest(0, coalesce((v_item_row->>'compensation_amount_vnd')::numeric(14, 2), 0));

      if not exists (select 1 from public.worker_profiles wp where wp.worker_id = v_worker_id) then
        raise exception 'WORKDAY_WORKER_NOT_FOUND' using errcode = '22023';
      end if;

      if v_payroll_row_id is null then
        select pr.row_id
          into v_payroll_row_id
          from public.payroll_import_batches pb
          join public.payroll_import_rows pr
            on pr.batch_id = pb.batch_id
         where pb.period_id = v_period.period_id
           and pb.status = 'PUBLISHED'
           and not pb.is_stale
           and not pr.is_stale
           and pr.project_id = v_proj_rec.proj_id
           and pr.resolved_worker_id = v_worker_id
         order by pb.revision desc, pr.row_index asc
         limit 1;
      end if;

      insert into public.workday_recon_items (
        request_id,
        period_id,
        project_id,
        worker_id,
        entry_id,
        payroll_row_id,
        policy_id,
        policy_version,
        reason_code,
        reason_text,
        note,
        engine_result_json,
        policy_snapshot_json,
        decision_code,
        compensation_amount_vnd
      )
      values (
        v_req_id,
        v_period.period_id,
        v_proj_rec.proj_id,
        v_worker_id,
        v_entry_id,
        v_payroll_row_id,
        v_policy_id,
        v_policy_ver,
        coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_item_row->>'reason_code', ''))), ''), 'WORKDAY_MISMATCH'),
        pg_catalog.btrim(coalesce(v_item_row->>'reason_text', '')),
        nullif(pg_catalog.btrim(coalesce(v_item_row->>'note', '')), ''),
        coalesce(v_item_row->'engine_result_json', '{}'::jsonb),
        coalesce(v_item_row->'policy_snapshot_json', '{}'::jsonb),
        coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_item_row->>'decision_code', ''))), ''), 'PENDING'),
        v_item_comp
      )
      returning item_id into v_item_id;

      v_items_json := v_items_json || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'item_id', v_item_id,
          'project_id', v_proj_rec.proj_id,
          'worker_id', v_worker_id,
          'reason_code', coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_item_row->>'reason_code', ''))), ''), 'WORKDAY_MISMATCH'),
          'reason_text', pg_catalog.btrim(coalesce(v_item_row->>'reason_text', '')),
          'decision_code', coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_item_row->>'decision_code', ''))), ''), 'PENDING'),
          'compensation_amount_vnd', v_item_comp
        )
      );
    end loop;

    v_adv := public.approval__internal_advance_request(v_req_id, 1, 1, p_app_user_id);

    v_req_out := v_req_out || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'request_id', v_req_id,
        'request_code', v_req_code,
        'project_id', v_proj_rec.proj_id,
        'project_name', v_proj_name,
        'status', 'IN_PROGRESS',
        'item_count', pg_catalog.jsonb_array_length(v_items_json),
        'compensation_amount_vnd', v_sum_comp::text,
        'new_task_assignee_ids', coalesce(v_adv->'new_task_assignee_ids', '[]'::jsonb),
        'items', v_items_json
      )
    );
  end loop;

  return pg_catalog.jsonb_build_object(
    'batch_submission_id', v_batch_sub_id,
    'period_id', v_period.period_id,
    'requests', v_req_out
  );
end;
$function$;

revoke all on function public.approval_submit_workday_reconciliation_batch_v1(text, uuid, uuid, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_submit_workday_reconciliation_batch_v1(text, uuid, uuid, jsonb, text)
  to service_role;

create or replace function public.approval_list_workday_recon_items_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_request_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_req public.approval_requests%rowtype;
  v_period public.workday_recon_periods%rowtype;
  v_batch_status jsonb := null;
  v_items jsonb := '[]'::jsonb;
  v_partner_rows jsonb := '{}'::jsonb;
  v_policy_map jsonb := '{}'::jsonb;
  v_bi_ctx jsonb := '{}'::jsonb;
  v_can_review boolean := false;
  v_is_mgr boolean := false;
  v_access jsonb;
  v_win_start date;
  v_win_end date;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  select r.*
    into v_req
    from public.approval_requests r
   where r.request_id = p_request_id;

  if not found then
    raise exception 'APPROVAL_REQUEST_NOT_FOUND' using errcode = '22023';
  end if;
  if not public.approval__internal_can_view_request(v_user.app_user_id, v_req) then
    raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
  end if;

  if v_req.period_id is not null then
    select p.*
      into v_period
      from public.workday_recon_periods p
     where p.period_id = v_req.period_id;

    select pg_catalog.jsonb_build_object(
      'batch_id', b.batch_id,
      'revision', b.revision,
      'status', b.status,
      'is_stale', b.is_stale,
      'published_at', public.project_hub__internal_iso_utc(b.published_at)
    )
      into v_batch_status
      from public.payroll_import_batches b
     where b.period_id = v_req.period_id
       and b.status = 'PUBLISHED'
     order by b.is_stale asc, b.revision desc
     limit 1;
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'item_id', wi.item_id,
        'request_id', wi.request_id,
        'period_id', wi.period_id,
        'project_id', wi.project_id,
        'project_name', prj.display_name,
        'worker_id', wi.worker_id,
        'worker_code', wp.worker_code,
        'worker_name', wp.display_name,
        'masked_cccd', case
          when wp.national_id_normalized is not null
          then '***' || pg_catalog.right(wp.national_id_normalized, 4)
          else null
        end,
        'entry_id', wi.entry_id,
        'payroll_row_id', wi.payroll_row_id,
        'policy_id', wi.policy_id,
        'policy_version', wi.policy_version,
        'reason_code', wi.reason_code,
        'reason_text', wi.reason_text,
        'note', wi.note,
        'engine_result_json', wi.engine_result_json,
        'policy_snapshot_json', wi.policy_snapshot_json,
        'decision_code', wi.decision_code,
        'compensation_amount_vnd', wi.compensation_amount_vnd,
        'decision_note', wi.decision_note,
        'decided_by_app_user_id', wi.decided_by_app_user_id,
        'decided_by_name', coalesce(dus.display_name, du.display_name),
        'decided_at', public.project_hub__internal_iso_utc(wi.decided_at),
        'is_stale', wi.is_stale,
        'created_at', public.project_hub__internal_iso_utc(wi.created_at),
        'updated_at', public.project_hub__internal_iso_utc(wi.updated_at)
      )
      order by wi.created_at asc, wi.item_id asc
    ),
    '[]'::jsonb
  )
    into v_items
    from public.workday_recon_items wi
    join public.worker_profiles wp on wp.worker_id = wi.worker_id
    left join public.direct_entry_projects prj on prj.project_id = wi.project_id
    left join public.direct_entry_app_users du on du.app_user_id = wi.decided_by_app_user_id
    left join lateral public.approval__internal_user_summary(du.app_user_id) dus on true
   where wi.request_id = v_req.request_id;

  select coalesce(
    pg_catalog.jsonb_object_agg(wi.item_id::text, wi.policy_snapshot_json),
    '{}'::jsonb
  )
    into v_policy_map
    from public.workday_recon_items wi
   where wi.request_id = v_req.request_id;

  if v_req.period_id is not null then
    select coalesce(
      pg_catalog.jsonb_object_agg(wk.worker_id::text, wk.rows_arr),
      '{}'::jsonb
    )
      into v_partner_rows
      from (
        select distinct_w.worker_id,
               coalesce((
                 select pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object(
                     'row_id', pr.row_id,
                     'batch_id', pr.batch_id,
                     'sheet_name', pr.sheet_name,
                     'row_index', pr.row_index,
                     'company_raw', pr.company_raw,
                     'worker_name_raw', pr.worker_name_raw,
                     'join_date', case when pr.join_date is not null then pr.join_date::text else null end,
                     'leave_date', case when pr.leave_date is not null then pr.leave_date::text else null end,
                     'prev_month_workdays', pr.prev_month_workdays,
                     'hc_workdays', pr.hc_workdays,
                     'cn_workdays', pr.cn_workdays,
                     'holiday_workdays', pr.holiday_workdays,
                     'total_workdays', pr.total_workdays,
                     'total_hours', pr.total_hours,
                     'recruiter_raw', pr.recruiter_raw,
                     'match_tier', pr.match_tier,
                     'match_score', pr.match_score,
                     'has_extracted_cccd', (pr.extracted_cccd_hash is not null),
                     'parse_issues', pr.parse_issues,
                     'is_stale', pr.is_stale
                   )
                   order by pb.revision desc, pr.row_index asc
                 )
                   from public.payroll_import_batches pb
                   join public.payroll_import_rows pr
                     on pr.batch_id = pb.batch_id
                  where pb.period_id = v_req.period_id
                    and pb.status = 'PUBLISHED'
                    and not pb.is_stale
                    and not pr.is_stale
                    and pr.project_id = distinct_w.project_id
                    and pr.resolved_worker_id = distinct_w.worker_id
               ), '[]'::jsonb) as rows_arr
          from (
            select distinct wi.worker_id, wi.project_id
              from public.workday_recon_items wi
             where wi.request_id = v_req.request_id
          ) distinct_w
      ) wk;

    v_win_start := (v_period.default_start_date - interval '15 days')::date;
    v_win_end := v_period.default_end_date;

    select coalesce(
      pg_catalog.jsonb_object_agg(wctx.worker_id::text, wctx.ctx_obj),
      '{}'::jsonb
    )
      into v_bi_ctx
      from (
        select distinct_w.worker_id,
               pg_catalog.jsonb_build_object(
                 'worker_id', wp.worker_id,
                 'worker_code', wp.worker_code,
                 'full_name', wp.display_name,
                 'episodes', coalesce((
                   select pg_catalog.jsonb_agg(
                     pg_catalog.jsonb_build_object(
                       'entry_id', e.entry_id,
                       'project_id', e.project_id,
                       'assignment_kind', e.assignment_kind,
                       'join_date', e.first_work_date::text,
                       'leave_date', case when ls.status = 'OFF' then coalesce(ls.leave_date, ls.effective_date)::text else null end,
                       'status', coalesce(ls.status, 'ON')
                     )
                     order by e.first_work_date desc
                   )
                     from public.direct_entries e
                     left join lateral (
                       select se.status, se.effective_date, se.leave_date
                         from public.direct_entry_employment_status_events se
                        where se.entry_id = e.entry_id
                        order by se.effective_date desc, se.applied_at desc, se.event_id desc
                        limit 1
                     ) ls on true
                    where e.worker_id = distinct_w.worker_id
                      and e.deleted_at is null
                      and e.loan_rejected_at is null
                 ), '[]'::jsonb),
                 'attendance_dates', coalesce((
                   select pg_catalog.jsonb_agg(distinct ae.shift_business_date::text order by ae.shift_business_date::text)
                     from public.direct_entries e2
                     join public.worker_attendance_events ae
                       on ae.entry_id = e2.entry_id
                      and ae.punch_type = 'CHECK_IN'
                      and ae.shift_business_date between v_win_start and v_win_end
                    where e2.worker_id = distinct_w.worker_id
                      and e2.project_id = distinct_w.project_id
                      and e2.deleted_at is null
                 ), '[]'::jsonb)
               ) as ctx_obj
          from (
            select distinct wi.worker_id, wi.project_id
              from public.workday_recon_items wi
             where wi.request_id = v_req.request_id
          ) distinct_w
          join public.worker_profiles wp on wp.worker_id = distinct_w.worker_id
      ) wctx;
  end if;

  v_access := public.approval__internal_actor_access(v_user.app_user_id);
  v_is_mgr := coalesce((v_access->>'is_full_admin')::boolean, false)
    or coalesce((v_access->>'is_finance_reviewer')::boolean, false)
    or coalesce((v_access->>'is_bod_approver')::boolean, false)
    or coalesce((v_access->>'is_config_admin')::boolean, false);

  v_can_review := (v_req.status in ('IN_PROGRESS', 'CHANGES_REQUESTED'))
    and (
      v_is_mgr
      or exists (
        select 1
          from public.approval_tasks tk
         where tk.request_id = v_req.request_id
           and tk.iteration_number = v_req.current_iteration
           and tk.assignee_app_user_id = v_user.app_user_id
           and tk.status = 'PENDING'
           and tk.node_type = 'REVIEW'
      )
    );

  return pg_catalog.jsonb_build_object(
    'request', public.approval__internal_request_json(v_req),
    'period', case when v_period.period_id is not null then pg_catalog.jsonb_build_object(
      'period_id', v_period.period_id,
      'period_code', v_period.period_code,
      'label', v_period.label,
      'default_start_date', v_period.default_start_date::text,
      'default_end_date', v_period.default_end_date::text,
      'status', v_period.status
    ) else null end,
    'batch_status', v_batch_status,
    'items', v_items,
    'partner_rows_by_worker', v_partner_rows,
    'policy_by_item', v_policy_map,
    'bi_context_by_worker', v_bi_ctx,
    'can_review_items', v_can_review,
    'can_export_partner', true
  );
end;
$function$;

revoke all on function public.approval_list_workday_recon_items_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_list_workday_recon_items_v1(text, uuid, uuid)
  to service_role;

create or replace function public.approval_review_workday_recon_item_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_item_id uuid,
  p_decision_code text,
  p_compensation_amount_vnd numeric default 0,
  p_decision_note text default null,
  p_engine_result_json jsonb default null,
  p_policy_snapshot_json jsonb default null,
  p_policy_id uuid default null,
  p_policy_version integer default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_user public.direct_entry_app_users%rowtype;
  v_item public.workday_recon_items%rowtype;
  v_req public.approval_requests%rowtype;
  v_decision text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_decision_code, '')));
  v_comp numeric(14, 2) := pg_catalog.round(coalesce(p_compensation_amount_vnd, 0), 2);
  v_note text := nullif(pg_catalog.btrim(coalesce(p_decision_note, '')), '');
  v_access jsonb;
  v_is_mgr boolean := false;
  v_sum_comp numeric(14, 0) := 0;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_decision not in ('PENDING', 'REJECT', 'FORWARD_PARTNER', 'COMPENSATE', 'NEED_INFO') then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_decision = 'COMPENSATE' then
    if coalesce(v_comp, 0) <= 0 then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;
  else
    v_comp := 0;
  end if;

  select wi.*
    into v_item
    from public.workday_recon_items wi
   where wi.item_id = p_item_id;

  if not found then
    raise exception 'WORKDAY_ITEM_NOT_FOUND' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('approval-req:' || v_item.request_id::text, 0));

  select r.*
    into v_req
    from public.approval_requests r
   where r.request_id = v_item.request_id
   for update;

  select wi.*
    into v_item
    from public.workday_recon_items wi
   where wi.item_id = p_item_id
   for update;

  if v_req.status not in ('IN_PROGRESS', 'CHANGES_REQUESTED') then
    raise exception 'APPROVAL_INVALID_STATUS' using errcode = '22023';
  end if;

  v_access := public.approval__internal_actor_access(v_user.app_user_id);
  v_is_mgr := coalesce((v_access->>'is_full_admin')::boolean, false)
    or coalesce((v_access->>'is_finance_reviewer')::boolean, false)
    or coalesce((v_access->>'is_bod_approver')::boolean, false)
    or coalesce((v_access->>'is_config_admin')::boolean, false);

  if not (
    v_is_mgr
    or exists (
      select 1
        from public.approval_tasks tk
       where tk.request_id = v_req.request_id
         and tk.iteration_number = v_req.current_iteration
         and tk.assignee_app_user_id = v_user.app_user_id
         and tk.status = 'PENDING'
         and tk.node_type = 'REVIEW'
    )
  ) then
    raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
  end if;

  update public.workday_recon_items
     set decision_code = v_decision,
         compensation_amount_vnd = v_comp,
         decision_note = v_note,
         decided_by_app_user_id = v_user.app_user_id,
         decided_at = v_now,
         engine_result_json = coalesce(p_engine_result_json, engine_result_json),
         policy_snapshot_json = coalesce(p_policy_snapshot_json, policy_snapshot_json),
         policy_id = coalesce(p_policy_id, policy_id),
         policy_version = coalesce(p_policy_version, policy_version),
         updated_at = v_now
   where item_id = v_item.item_id
   returning * into v_item;

  select coalesce(pg_catalog.sum(wi.compensation_amount_vnd), 0)::numeric(14, 0)
    into v_sum_comp
    from public.workday_recon_items wi
   where wi.request_id = v_req.request_id
     and not wi.is_stale;

  update public.approval_requests
     set compensation_amount_vnd = v_sum_comp,
         amount_vnd = v_sum_comp,
         updated_at = v_now
   where request_id = v_req.request_id;

  return pg_catalog.jsonb_build_object(
    'item', pg_catalog.jsonb_build_object(
      'item_id', v_item.item_id,
      'request_id', v_item.request_id,
      'decision_code', v_item.decision_code,
      'compensation_amount_vnd', v_item.compensation_amount_vnd,
      'decision_note', v_item.decision_note,
      'decided_by_app_user_id', v_item.decided_by_app_user_id,
      'decided_at', public.project_hub__internal_iso_utc(v_item.decided_at),
      'updated_at', public.project_hub__internal_iso_utc(v_item.updated_at)
    ),
    'request_compensation_amount_vnd', v_sum_comp::text
  );
end;
$function$;

revoke all on function public.approval_review_workday_recon_item_v1(text, uuid, uuid, text, numeric, text, jsonb, jsonb, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_review_workday_recon_item_v1(text, uuid, uuid, text, numeric, text, jsonb, jsonb, uuid, integer)
  to service_role;

create or replace function public.approval_get_workday_partner_export_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_request_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_req public.approval_requests%rowtype;
  v_period_code text;
  v_rows jsonb := '[]'::jsonb;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  select r.*
    into v_req
    from public.approval_requests r
   where r.request_id = p_request_id;

  if not found then
    raise exception 'APPROVAL_REQUEST_NOT_FOUND' using errcode = '22023';
  end if;
  if not public.approval__internal_can_view_request(v_user.app_user_id, v_req) then
    raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
  end if;

  select p.period_code
    into v_period_code
    from public.workday_recon_periods p
   where p.period_id = v_req.period_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'period_code', coalesce(v_period_code, ''),
        'request_code', v_req.request_code,
        'project_name', coalesce(prj.display_name, wi.project_id),
        'worker_code', wp.worker_code,
        'worker_name', wp.display_name,
        'bi_join_date', case when ent.first_work_date is not null then ent.first_work_date::text else null end,
        'bi_leave_date', case when ls.status = 'OFF' then coalesce(ls.leave_date, ls.effective_date)::text else null end,
        'payroll_workdays', coalesce((wi.engine_result_json->>'payroll_workdays')::numeric, coalesce(pr.total_workdays, 0)),
        'bi_workdays', coalesce((wi.engine_result_json->>'bi_workdays')::numeric, 0),
        'discrepancy_workdays', coalesce((wi.engine_result_json->>'discrepancy_workdays')::numeric, 0),
        'scenario_codes', coalesce(wi.engine_result_json->'scenario_codes', '[]'::jsonb),
        'decision_code', wi.decision_code,
        'decision_label', (
          case wi.decision_code
            when 'FORWARD_PARTNER' then 'Chuyen doi tac chi tra'
            when 'COMPENSATE' then 'Cong ty chi bu cong'
            when 'REJECT' then 'Tu choi'
            when 'NEED_INFO' then 'Can bo sung thong tin'
            else 'Cho xu ly'
          end
        ),
        'note', coalesce(wi.decision_note, wi.note, wi.reason_text)
      )
      order by wi.created_at asc, wi.item_id asc
    ),
    '[]'::jsonb
  )
    into v_rows
    from public.workday_recon_items wi
    join public.worker_profiles wp on wp.worker_id = wi.worker_id
    left join public.direct_entry_projects prj on prj.project_id = wi.project_id
    left join public.direct_entries ent on ent.entry_id = wi.entry_id
    left join public.payroll_import_rows pr on pr.row_id = wi.payroll_row_id
    left join lateral (
      select se.status, se.effective_date, se.leave_date
        from public.direct_entry_employment_status_events se
       where se.entry_id = ent.entry_id
       order by se.effective_date desc, se.applied_at desc, se.event_id desc
       limit 1
    ) ls on true
   where wi.request_id = v_req.request_id
     and not wi.is_stale;

  return pg_catalog.jsonb_build_object(
    'request', public.approval__internal_request_json(v_req),
    'period_code', coalesce(v_period_code, ''),
    'rows', v_rows
  );
end;
$function$;

revoke all on function public.approval_get_workday_partner_export_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_get_workday_partner_export_v1(text, uuid, uuid)
  to service_role;

create or replace function public.workday_payroll_search_workers_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_id text,
  p_search text default null,
  p_limit integer default 20
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope jsonb;
  v_can_all boolean := false;
  v_allowed text[] := array[]::text[];
  v_proj text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_like text := null;
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 50));
  v_workers jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);

  if v_proj is null then
    raise exception 'WORKDAY_INVALID_QUERY' using errcode = '22023';
  end if;
  if not v_can_all and not (v_proj = any(v_allowed)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  if v_search is not null then
    v_search_like := '%' || pg_catalog.replace(
      pg_catalog.replace(pg_catalog.replace(pg_catalog.lower(v_search), '\', '\\'), '%', '\%'),
      '_', '\_'
    ) || '%';
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'worker_id', x.worker_id,
        'worker_code', x.worker_code,
        'full_name', x.full_name,
        'entry_id', x.entry_id,
        'assignment_kind', x.assignment_kind,
        'join_date', x.first_work_date::text,
        'leave_date', x.leave_date
      )
      order by x.full_name asc, x.worker_code asc
    ),
    '[]'::jsonb
  )
    into v_workers
    from (
      select distinct on (coalesce(wp.merged_into_worker_id, wp.worker_id))
             coalesce(wp.merged_into_worker_id, wp.worker_id) as worker_id,
             wp.worker_code,
             wp.display_name as full_name,
             e.entry_id,
             e.assignment_kind,
             e.first_work_date,
             case when ls.status = 'OFF' then coalesce(ls.leave_date, ls.effective_date)::text else null end as leave_date
        from public.direct_entries e
        join public.worker_profiles wp on wp.worker_id = e.worker_id
        left join lateral (
          select se.status, se.effective_date, se.leave_date
            from public.direct_entry_employment_status_events se
           where se.entry_id = e.entry_id
           order by se.effective_date desc, se.applied_at desc, se.event_id desc
           limit 1
        ) ls on true
       where e.project_id = v_proj
         and e.deleted_at is null
         and e.loan_rejected_at is null
         and e.worker_id is not null
         and (
           v_search_like is null
           or pg_catalog.lower(wp.worker_code) like v_search_like escape '\'
           or pg_catalog.lower(wp.display_name) like v_search_like escape '\'
           or pg_catalog.lower(wp.display_name_norm) like v_search_like escape '\'
         )
       order by coalesce(wp.merged_into_worker_id, wp.worker_id), e.first_work_date desc
       limit v_limit
    ) x;

  return pg_catalog.jsonb_build_object(
    'project_id', v_proj,
    'workers', v_workers
  );
end;
$function$;

revoke all on function public.workday_payroll_search_workers_v1(text, uuid, text, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_search_workers_v1(text, uuid, text, text, integer)
  to service_role;

create or replace function public.worker_portal_list_disputes_v1(
  p_auth_subject text,
  p_period_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_worker_id uuid;
  v_wp public.worker_profiles%rowtype;
  v_periods jsonb := '[]'::jsonb;
  v_episodes jsonb := '[]'::jsonb;
  v_disputes jsonb := '[]'::jsonb;
begin
  v_wa := public.worker_portal__internal_assert_worker_actor(p_auth_subject);
  v_worker_id := public.worker_portal__internal_resolve_worker_id(v_wa);

  if v_worker_id is not null then
    select wp.*
      into v_wp
      from public.worker_profiles wp
     where wp.worker_id = v_worker_id;
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'period_id', p.period_id,
        'period_code', p.period_code,
        'label', p.label,
        'default_start_date', p.default_start_date::text,
        'default_end_date', p.default_end_date::text,
        'status', p.status
      )
      order by p.default_start_date desc, p.period_code desc
    ),
    '[]'::jsonb
  )
    into v_periods
    from public.workday_recon_periods p;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'entry_id', e.entry_id,
        'employee_code', e.employee_code,
        'project_id', e.project_id,
        'project_name', prj.display_name,
        'assignment_kind', e.assignment_kind,
        'first_work_date', e.first_work_date::text,
        'verified_payroll_rows', coalesce((
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'row_id', pr.row_id,
              'period_id', pr.period_id,
              'total_workdays', pr.total_workdays,
              'hc_workdays', pr.hc_workdays,
              'cn_workdays', pr.cn_workdays,
              'holiday_workdays', pr.holiday_workdays,
              'prev_month_workdays', pr.prev_month_workdays,
              'total_hours', pr.total_hours,
              'match_tier', pr.match_tier
            )
            order by pb.revision desc, pr.row_index asc
          )
            from public.payroll_import_batches pb
            join public.payroll_import_rows pr on pr.batch_id = pb.batch_id
           where pb.status = 'PUBLISHED'
             and not pb.is_stale
             and not pr.is_stale
             and (p_period_id is null or pb.period_id = p_period_id)
             and pr.project_id = e.project_id
             and pr.resolved_worker_id = v_worker_id
             and pr.match_tier in ('CONFIRMED_MANUAL', 'AUTO_DETERMINISTIC')
        ), '[]'::jsonb)
      )
      order by e.first_work_date desc, e.entry_id desc
    ),
    '[]'::jsonb
  )
    into v_episodes
    from public.worker_account_entry_links l
    join public.direct_entries e
      on e.entry_id = l.entry_id
     and e.deleted_at is null
     and e.voided_at is null
    join public.direct_entry_projects prj on prj.project_id = e.project_id
   where l.worker_account_id = v_wa.worker_account_id
     and l.link_state = 'VERIFIED';

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'request_id', r.request_id,
        'request_code', r.request_code,
        'period_id', r.period_id,
        'period_code', p.period_code,
        'project_id', r.project_id,
        'project_name', prj.display_name,
        'status', r.status,
        'title', r.title,
        'current_node_key', r.current_node_key,
        'current_node_title', r.current_node_title,
        'compensation_amount_vnd', coalesce(r.compensation_amount_vnd, 0)::text,
        'disbursed_amount_vnd', r.disbursed_amount_vnd::text,
        'reason_code', wi.reason_code,
        'reason_text', wi.reason_text,
        'decision_code', wi.decision_code,
        'decision_note', wi.decision_note,
        'created_at', public.project_hub__internal_iso_utc(r.created_at),
        'updated_at', public.project_hub__internal_iso_utc(r.updated_at)
      )
      order by r.created_at desc, r.request_id desc
    ),
    '[]'::jsonb
  )
    into v_disputes
    from public.approval_requests r
    left join public.workday_recon_periods p on p.period_id = r.period_id
    left join public.direct_entry_projects prj on prj.project_id = r.project_id
    left join lateral (
      select wi0.*
        from public.workday_recon_items wi0
       where wi0.request_id = r.request_id
       order by wi0.created_at asc
       limit 1
    ) wi on true
   where r.template_code = 'WORKER_DISPUTE'
     and (p_period_id is null or r.period_id = p_period_id)
     and (
       r.requester_app_user_id = v_wa.app_user_id
       or (v_worker_id is not null and wi.worker_id = v_worker_id)
     );

  return pg_catalog.jsonb_build_object(
    'worker', pg_catalog.jsonb_build_object(
      'worker_account_id', v_wa.worker_account_id,
      'worker_id', v_worker_id,
      'worker_code', v_wp.worker_code,
      'display_name', v_wa.display_name
    ),
    'periods', v_periods,
    'episodes', v_episodes,
    'disputes', v_disputes
  );
end;
$function$;

revoke all on function public.worker_portal_list_disputes_v1(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_list_disputes_v1(text, uuid)
  to service_role;

create or replace function public.worker_portal_get_dispute_v1(
  p_auth_subject text,
  p_request_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_worker_id uuid;
  v_req public.approval_requests%rowtype;
  v_period public.workday_recon_periods%rowtype;
  v_proj_name text;
  v_items jsonb := '[]'::jsonb;
  v_attachments jsonb := '[]'::jsonb;
  v_timeline jsonb := '[]'::jsonb;
  v_payroll_rows jsonb := '[]'::jsonb;
begin
  v_wa := public.worker_portal__internal_assert_worker_actor(p_auth_subject);
  v_worker_id := public.worker_portal__internal_resolve_worker_id(v_wa);

  select r.*
    into v_req
    from public.approval_requests r
   where r.request_id = p_request_id
     and r.template_code = 'WORKER_DISPUTE';

  if not found then
    raise exception 'WORKER_DISPUTE_NOT_FOUND' using errcode = '22023';
  end if;

  if v_req.requester_app_user_id <> v_wa.app_user_id
     and not (
       v_worker_id is not null
       and exists (
         select 1
           from public.workday_recon_items wi
          where wi.request_id = v_req.request_id
            and wi.worker_id = v_worker_id
       )
     ) then
    raise exception 'WORKER_PORTAL_FORBIDDEN' using errcode = '42501';
  end if;

  if v_req.period_id is not null then
    select p.* into v_period from public.workday_recon_periods p where p.period_id = v_req.period_id;
  end if;
  if v_req.project_id is not null then
    select display_name into v_proj_name from public.direct_entry_projects where project_id = v_req.project_id;
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'item_id', wi.item_id,
        'entry_id', wi.entry_id,
        'reason_code', wi.reason_code,
        'reason_text', wi.reason_text,
        'note', wi.note,
        'decision_code', wi.decision_code,
        'compensation_amount_vnd', wi.compensation_amount_vnd,
        'decision_note', wi.decision_note,
        'decided_at', public.project_hub__internal_iso_utc(wi.decided_at),
        'is_stale', wi.is_stale,
        'created_at', public.project_hub__internal_iso_utc(wi.created_at)
      )
      order by wi.created_at asc
    ),
    '[]'::jsonb
  )
    into v_items
    from public.workday_recon_items wi
   where wi.request_id = v_req.request_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'event_id', ev.event_id,
        'event_type', ev.event_type,
        'node_key', ev.node_key,
        'comment_text', ev.comment_text,
        'created_at', public.project_hub__internal_iso_utc(ev.created_at)
      )
      order by ev.created_at asc, ev.event_id asc
    ),
    '[]'::jsonb
  )
    into v_timeline
    from public.approval_events ev
   where ev.request_id = v_req.request_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'attachment_id', att.attachment_id,
        'request_id', att.request_id,
        'task_id', att.task_id,
        'attachment_kind', att.attachment_kind,
        'file_name', att.file_name,
        'mime_type', att.mime_type,
        'storage_key', att.storage_key,
        'byte_size', att.byte_size,
        'sha256', att.sha256,
        'created_at', public.project_hub__internal_iso_utc(att.created_at)
      )
      order by att.created_at asc, att.attachment_id asc
    ),
    '[]'::jsonb
  )
    into v_attachments
    from public.approval_attachments att
   where att.request_id = v_req.request_id;

  if v_worker_id is not null and v_req.period_id is not null then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'row_id', pr.row_id,
          'total_workdays', pr.total_workdays,
          'hc_workdays', pr.hc_workdays,
          'cn_workdays', pr.cn_workdays,
          'holiday_workdays', pr.holiday_workdays,
          'prev_month_workdays', pr.prev_month_workdays,
          'total_hours', pr.total_hours,
          'match_tier', pr.match_tier
        )
        order by pb.revision desc, pr.row_index asc
      ),
      '[]'::jsonb
    )
      into v_payroll_rows
      from public.payroll_import_batches pb
      join public.payroll_import_rows pr on pr.batch_id = pb.batch_id
     where pb.period_id = v_req.period_id
       and pb.status = 'PUBLISHED'
       and not pb.is_stale
       and not pr.is_stale
       and pr.project_id = v_req.project_id
       and pr.resolved_worker_id = v_worker_id
       and pr.match_tier in ('CONFIRMED_MANUAL', 'AUTO_DETERMINISTIC');
  end if;

  return pg_catalog.jsonb_build_object(
    'dispute', pg_catalog.jsonb_build_object(
      'request_id', v_req.request_id,
      'request_code', v_req.request_code,
      'period_id', v_req.period_id,
      'period_code', v_period.period_code,
      'project_id', v_req.project_id,
      'project_name', v_proj_name,
      'status', v_req.status,
      'title', v_req.title,
      'current_node_key', v_req.current_node_key,
      'current_node_title', v_req.current_node_title,
      'compensation_amount_vnd', coalesce(v_req.compensation_amount_vnd, 0)::text,
      'disbursed_amount_vnd', v_req.disbursed_amount_vnd::text,
      'created_at', public.project_hub__internal_iso_utc(v_req.created_at),
      'updated_at', public.project_hub__internal_iso_utc(v_req.updated_at)
    ),
    'items', v_items,
    'attachments', v_attachments,
    'timeline', v_timeline,
    'verified_payroll_rows', v_payroll_rows
  );
end;
$function$;

revoke all on function public.worker_portal_get_dispute_v1(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_get_dispute_v1(text, uuid)
  to service_role;

create or replace function public.worker_portal_register_dispute_attachment_v1(
  p_auth_subject text,
  p_request_id uuid,
  p_attachment_kind text,
  p_file_name text,
  p_mime_type text,
  p_storage_key text,
  p_byte_size integer,
  p_sha256 text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wa public.worker_accounts%rowtype;
  v_worker_id uuid;
  v_req public.approval_requests%rowtype;
  v_kind text := coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_attachment_kind, ''))), ''), 'REQUEST_DOC');
  v_name text := pg_catalog.btrim(coalesce(p_file_name, ''));
  v_mime text := pg_catalog.btrim(coalesce(p_mime_type, ''));
  v_key text := pg_catalog.btrim(coalesce(p_storage_key, ''));
  v_sha text := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_sha256, ''))), '');
  v_att public.approval_attachments%rowtype;
begin
  v_wa := public.worker_portal__internal_assert_worker_actor(p_auth_subject);
  v_worker_id := public.worker_portal__internal_resolve_worker_id(v_wa);

  select r.*
    into v_req
    from public.approval_requests r
   where r.request_id = p_request_id
     and r.template_code = 'WORKER_DISPUTE'
   for update;

  if not found then
    raise exception 'WORKER_DISPUTE_NOT_FOUND' using errcode = '22023';
  end if;

  if v_req.requester_app_user_id <> v_wa.app_user_id
     and not (
       v_worker_id is not null
       and exists (
         select 1
           from public.workday_recon_items wi
          where wi.request_id = v_req.request_id
            and wi.worker_id = v_worker_id
       )
     ) then
    raise exception 'WORKER_PORTAL_FORBIDDEN' using errcode = '42501';
  end if;

  if v_req.status not in ('DRAFT', 'IN_PROGRESS', 'CHANGES_REQUESTED') then
    raise exception 'WORKER_DISPUTE_CLOSED' using errcode = '22023';
  end if;

  if v_kind not in ('REQUEST_DOC', 'OTHER')
     or pg_catalog.length(v_name) not between 1 and 255
     or pg_catalog.length(v_mime) not between 3 and 128
     or pg_catalog.length(v_key) not between 3 and 512
     or coalesce(p_byte_size, 0) not between 1 and 52428800
     or (v_sha is not null and v_sha !~ '^[0-9a-f]{64}$') then
    raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
  end if;

  insert into public.approval_attachments (
    request_id,
    task_id,
    iteration_number,
    uploaded_by_app_user_id,
    attachment_kind,
    file_name,
    mime_type,
    storage_key,
    byte_size,
    sha256
  )
  values (
    v_req.request_id,
    null,
    v_req.current_iteration,
    v_wa.app_user_id,
    v_kind,
    v_name,
    v_mime,
    v_key,
    p_byte_size,
    v_sha
  )
  returning * into v_att;

  insert into public.approval_events (
    request_id, iteration_number, task_id, event_type, actor_app_user_id, payload_json
  )
  values (
    v_req.request_id,
    v_req.current_iteration,
    null,
    'ATTACHMENT_ADDED',
    v_wa.app_user_id,
    pg_catalog.jsonb_build_object(
      'attachment_id', v_att.attachment_id,
      'file_name', v_att.file_name,
      'attachment_kind', v_att.attachment_kind
    )
  );

  return pg_catalog.jsonb_build_object(
    'attachment', pg_catalog.jsonb_build_object(
      'attachment_id', v_att.attachment_id,
      'request_id', v_att.request_id,
      'task_id', v_att.task_id,
      'attachment_kind', v_att.attachment_kind,
      'file_name', v_att.file_name,
      'mime_type', v_att.mime_type,
      'storage_key', v_att.storage_key,
      'byte_size', v_att.byte_size,
      'sha256', v_att.sha256,
      'created_at', public.project_hub__internal_iso_utc(v_att.created_at)
    )
  );
end;
$function$;

revoke all on function public.worker_portal_register_dispute_attachment_v1(text, uuid, text, text, text, text, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_register_dispute_attachment_v1(text, uuid, text, text, text, text, integer, text)
  to service_role;

create or replace function public.worker_portal_create_dispute_v1(
  p_auth_subject text,
  p_entry_id uuid,
  p_period_id uuid,
  p_reason_code text,
  p_reason_text text,
  p_expected_workdays numeric default null,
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
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_wa public.worker_accounts%rowtype;
  v_entry public.direct_entries%rowtype;
  v_worker_id uuid;
  v_period public.workday_recon_periods%rowtype;
  v_proj_name text;
  v_tpl public.approval_templates%rowtype;
  v_ver public.approval_workflow_versions%rowtype;
  v_reason_code text := coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_reason_code, ''))), ''), 'WORKDAY_DISPUTE');
  v_reason_text text := nullif(pg_catalog.btrim(coalesce(p_reason_text, '')), '');
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_existing_req public.approval_requests%rowtype;
  v_existing_item public.workday_recon_items%rowtype;
  v_req_id uuid;
  v_req_code text;
  v_payroll_row_id uuid;
  v_item_id uuid;
  v_adv jsonb;
begin
  v_wa := public.worker_portal__internal_assert_worker_actor(p_auth_subject);

  if v_reason_text is null or pg_catalog.length(v_reason_text) not between 2 and 1000 then
    raise exception 'WORKER_DISPUTE_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_idem is not null then
    select r.*
      into v_existing_req
      from public.approval_requests r
     where r.requester_app_user_id = v_wa.app_user_id
       and r.template_code = 'WORKER_DISPUTE'
       and r.idempotency_key = v_idem;

    if found then
      select wi.*
        into v_existing_item
        from public.workday_recon_items wi
       where wi.request_id = v_existing_req.request_id
       order by wi.created_at asc
       limit 1;

      return pg_catalog.jsonb_build_object(
        'dispute', pg_catalog.jsonb_build_object(
          'request_id', v_existing_req.request_id,
          'request_code', v_existing_req.request_code,
          'status', v_existing_req.status,
          'project_id', v_existing_req.project_id,
          'period_id', v_existing_req.period_id,
          'created_at', public.project_hub__internal_iso_utc(v_existing_req.created_at)
        ),
        'item', pg_catalog.jsonb_build_object(
          'item_id', v_existing_item.item_id,
          'decision_code', v_existing_item.decision_code
        )
      );
    end if;
  end if;

  select e.*
    into v_entry
    from public.worker_account_entry_links l
    join public.direct_entries e
      on e.entry_id = l.entry_id
     and e.deleted_at is null
     and e.voided_at is null
   where l.worker_account_id = v_wa.worker_account_id
     and l.entry_id = p_entry_id
     and l.link_state = 'VERIFIED';

  if not found or v_entry.worker_id is null then
    raise exception 'WORKER_PORTAL_FORBIDDEN' using errcode = '42501';
  end if;

  select coalesce(wp.merged_into_worker_id, wp.worker_id)
    into v_worker_id
    from public.worker_profiles wp
   where wp.worker_id = v_entry.worker_id;

  select p.*
    into v_period
    from public.workday_recon_periods p
   where p.period_id = p_period_id;

  if not found then
    raise exception 'WORKDAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  select display_name into v_proj_name from public.direct_entry_projects where project_id = v_entry.project_id;

  select t.*
    into v_tpl
    from public.approval_templates t
   where t.code = 'WORKER_DISPUTE'
     and t.active = true;

  select v.*
    into v_ver
    from public.approval_workflow_versions v
   where v.template_id = v_tpl.template_id
     and v.status = 'PUBLISHED'
   limit 1;

  select pr.row_id
    into v_payroll_row_id
    from public.payroll_import_batches pb
    join public.payroll_import_rows pr on pr.batch_id = pb.batch_id
   where pb.period_id = v_period.period_id
     and pb.status = 'PUBLISHED'
     and not pb.is_stale
     and not pr.is_stale
     and pr.project_id = v_entry.project_id
     and pr.resolved_worker_id = v_worker_id
     and pr.match_tier in ('CONFIRMED_MANUAL', 'AUTO_DETERMINISTIC')
   order by pb.revision desc, pr.row_index asc
   limit 1;

  v_req_code := 'DX-' || pg_catalog.to_char(v_now at time zone 'Asia/Ho_Chi_Minh', 'YYYY')
    || '-' || pg_catalog.lpad(pg_catalog.nextval('public.approval_request_code_seq')::text, 6, '0');

  insert into public.approval_requests (
    request_code,
    template_id,
    template_code,
    workflow_version_id,
    blueprint_snapshot,
    requester_app_user_id,
    project_id,
    status,
    title,
    summary,
    amount_vnd,
    compensation_amount_vnd,
    form_data_json,
    period_id,
    settlement_mode,
    current_iteration,
    idempotency_key,
    submitted_at
  )
  values (
    v_req_code,
    v_tpl.template_id,
    v_tpl.code,
    v_ver.version_id,
    v_ver.blueprint_json,
    v_wa.app_user_id,
    v_entry.project_id,
    'IN_PROGRESS',
    'Khieu nai cong ' || v_period.period_code || ' - ' || coalesce(v_proj_name, v_entry.project_id),
    v_reason_text,
    0,
    0,
    pg_catalog.jsonb_build_object(
      'period_id', v_period.period_id,
      'period_code', v_period.period_code,
      'entry_id', v_entry.entry_id,
      'expected_workdays', p_expected_workdays
    ),
    v_period.period_id,
    'DIRECT_FINAL',
    1,
    v_idem,
    v_now
  )
  returning request_id into v_req_id;

  insert into public.approval_iterations (
    request_id,
    iteration_number,
    trigger_kind,
    entry_node_key,
    started_by_app_user_id,
    snapshot_form_data_json,
    snapshot_amount_vnd
  )
  values (
    v_req_id,
    1,
    'INITIAL_SUBMIT',
    'pm_review',
    v_wa.app_user_id,
    pg_catalog.jsonb_build_object('entry_id', v_entry.entry_id, 'expected_workdays', p_expected_workdays),
    0
  );

  insert into public.approval_events (request_id, iteration_number, event_type, actor_app_user_id)
  values
    (v_req_id, 0, 'CREATED', v_wa.app_user_id),
    (v_req_id, 1, 'SUBMITTED', v_wa.app_user_id);

  insert into public.workday_recon_items (
    request_id,
    period_id,
    project_id,
    worker_id,
    entry_id,
    payroll_row_id,
    reason_code,
    reason_text,
    note,
    engine_result_json,
    decision_code,
    compensation_amount_vnd
  )
  values (
    v_req_id,
    v_period.period_id,
    v_entry.project_id,
    v_worker_id,
    v_entry.entry_id,
    v_payroll_row_id,
    v_reason_code,
    v_reason_text,
    v_note,
    pg_catalog.jsonb_build_object('requester_channel', 'WORKER', 'expected_workdays', p_expected_workdays),
    'PENDING',
    0
  )
  returning item_id into v_item_id;

  v_adv := public.approval__internal_advance_request(v_req_id, 1, 1, v_wa.app_user_id);

  return pg_catalog.jsonb_build_object(
    'dispute', pg_catalog.jsonb_build_object(
      'request_id', v_req_id,
      'request_code', v_req_code,
      'status', 'IN_PROGRESS',
      'project_id', v_entry.project_id,
      'period_id', v_period.period_id,
      'new_task_assignee_ids', coalesce(v_adv->'new_task_assignee_ids', '[]'::jsonb),
      'created_at', public.project_hub__internal_iso_utc(v_now)
    ),
    'item', pg_catalog.jsonb_build_object(
      'item_id', v_item_id,
      'decision_code', 'PENDING'
    )
  );
end;
$function$;

revoke all on function public.worker_portal_create_dispute_v1(text, uuid, uuid, text, text, numeric, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_create_dispute_v1(text, uuid, uuid, text, text, numeric, text, text)
  to service_role;

-- -----------------------------------------------------------------------------
-- 5. Owner Alignment (to owner of public.direct_entries)
-- -----------------------------------------------------------------------------
do $owner_align$
declare
  v_owner_oid oid;
  v_owner name;
  v_owner_bypassrls boolean := false;
  v_obj record;
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_owner_oid, v_owner, v_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_owner is null or v_owner_oid is null or not coalesce(v_owner_bypassrls, false) then
    raise exception 'PHASE4A_OWNER_LOOKUP_FAILED';
  end if;

  if not pg_catalog.pg_has_role(current_user, v_owner_oid, 'SET') then
    return;
  end if;

  if exists (
    select 1
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = 'workday_recon_items'
       and c.relowner is distinct from v_owner_oid
  ) then
    execute pg_catalog.format('alter table public.workday_recon_items owner to %I', v_owner);
  end if;

  for v_obj in
    select p.oid::regprocedure as sig
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proowner is distinct from v_owner_oid
       and (
         p.proname like 'approval\_%' escape '\'
         or p.proname like 'approval\_\_internal\_%' escape '\'
         or p.proname like 'workday\_payroll\_%' escape '\'
         or p.proname like 'worker\_portal\_%dispute%' escape '\'
         or p.proname like 'worker\_portal\_\_internal\_%' escape '\'
       )
  loop
    execute pg_catalog.format('alter function %s owner to %I', v_obj.sig, v_owner);
  end loop;
end;
$owner_align$;

-- -----------------------------------------------------------------------------
-- 6. Postcheck
-- -----------------------------------------------------------------------------
do $postcheck$
declare
  v_rls boolean;
  v_force boolean;
  v_fn text;
  v_has_client_grant boolean;
  v_has_svc_grant boolean;
  v_secdef boolean;
begin
  select c.relrowsecurity, c.relforcerowsecurity
    into v_rls, v_force
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relname = 'workday_recon_items'
     and c.relkind = 'r';

  if not found or not coalesce(v_rls, false) or not coalesce(v_force, false) then
    raise exception 'PHASE4A_RLS_POSTCHECK_FAILED: workday_recon_items';
  end if;

  foreach v_fn in array array[
    'worker_portal__internal_assert_worker_actor(text)',
    'worker_portal__internal_resolve_worker_id(worker_accounts)'
  ]
  loop
    select exists (
      select 1
        from pg_catalog.unnest(array['public', 'anon', 'authenticated', 'service_role']) as r
       where (
         case r
           when 'public' then pg_catalog.has_function_privilege('public', ('public.' || v_fn)::regprocedure, 'EXECUTE')
           else pg_catalog.has_function_privilege(r, ('public.' || v_fn)::regprocedure, 'EXECUTE')
         end
       )
    ) into v_has_client_grant;

    if v_has_client_grant then
      raise exception 'PHASE4A_INTERNAL_GRANT_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;

  foreach v_fn in array array[
    'approval_submit_workday_reconciliation_batch_v1(text,uuid,uuid,jsonb,text)',
    'approval_list_workday_recon_items_v1(text,uuid,uuid)',
    'approval_review_workday_recon_item_v1(text,uuid,uuid,text,numeric,text,jsonb,jsonb,uuid,integer)',
    'approval_get_workday_partner_export_v1(text,uuid,uuid)',
    'workday_payroll_search_workers_v1(text,uuid,text,text,integer)',
    'worker_portal_list_disputes_v1(text,uuid)',
    'worker_portal_get_dispute_v1(text,uuid)',
    'worker_portal_create_dispute_v1(text,uuid,uuid,text,text,numeric,text,text)',
    'worker_portal_register_dispute_attachment_v1(text,uuid,text,text,text,text,integer,text)'
  ]
  loop
    select p.prosecdef
      into v_secdef
      from pg_catalog.pg_proc p
     where p.oid = ('public.' || v_fn)::regprocedure;

    if not coalesce(v_secdef, false) then
      raise exception 'PHASE4A_RPC_SECDEF_POSTCHECK_FAILED: %', v_fn;
    end if;

    select exists (
      select 1
        from pg_catalog.unnest(array['public', 'anon', 'authenticated']) as r
       where (
         case r
           when 'public' then pg_catalog.has_function_privilege('public', ('public.' || v_fn)::regprocedure, 'EXECUTE')
           else pg_catalog.has_function_privilege(r, ('public.' || v_fn)::regprocedure, 'EXECUTE')
         end
       )
    ) into v_has_client_grant;

    v_has_svc_grant := pg_catalog.has_function_privilege('service_role', ('public.' || v_fn)::regprocedure, 'EXECUTE');

    if v_has_client_grant or not v_has_svc_grant then
      raise exception 'PHASE4A_RPC_ACL_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;

  if (
    select pg_catalog.count(*)::integer
      from public.approval_templates t
      join public.approval_workflow_versions v
        on v.template_id = t.template_id
       and v.status = 'PUBLISHED'
     where t.code in ('WORKDAY_RECONCILIATION', 'WORKER_DISPUTE')
  ) <> 2 then
    raise exception 'PHASE4A_SEED_POSTCHECK_FAILED';
  end if;
end;
$postcheck$;

commit;
