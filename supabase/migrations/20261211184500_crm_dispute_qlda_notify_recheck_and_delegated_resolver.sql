-- =============================================================================
-- Migration: 20261211184500_crm_dispute_qlda_notify_recheck_and_delegated_resolver.sql
-- Purpose:
--   1. Delegable Dispute Resolution Role ('CRM_DISPUTE_RESOLVER' on module 'crm'):
--      - Extend authz_user_group_module_roles_domain_chk so any department permission
--        group across the company can be granted CRM_DISPUTE_RESOLVER independently.
--      - Extend crm_resolve_actor_access with additive can_resolve_disputes boolean
--        and crm__internal_assert_access with 'RESOLVE_DISPUTE' mode.
--      - Allow delegated dispute resolvers on crm_list_reconcile_queue_v1,
--        crm_resolve_reconcile_conversion_v1, crm_list_attribution_disputes_v1,
--        crm_resolve_attribution_dispute_v1, and crm_list/mark_notifications_v1.
--   2. Two-Tier QLDA Attribution Dispute Notification & Synchronous QLDA Actions:
--      - Add qlda_response_status ('PENDING' | 'HANDLED' | 'DECLINED'),
--        qlda_response_note, qlda_responded_by_app_user_id, qlda_responded_at
--        on public.crm_attribution_disputes.
--      - Update crm_create_attribution_dispute_v1 to notify the QLDA who entered
--        the worker (direct_entries.created_by_user_id + active PMs of entry.project_id)
--        linking directly to '/direct-entry/workers?tab=crm-handoff', while preferring
--        explicit CRM_DISPUTE_RESOLVER / CRM_MANAGER / CRM_ADMIN holders over Full Admin
--        (BoD) so BoD is not spammed once resolvers exist.
--      - Extend crm_list_pm_pending_handoffs_v1 with additive qlda_disputes array,
--        qlda_disputes_count, and actionable_total_count.
--      - Add service_role-only RPC public.crm_respond_qlda_attribution_dispute_v1
--        for QLDA's 'Đã xử lý' (HANDLED -> auto-sync recruiter_id & confirm credit)
--        and 'Từ chối xử lý khiếu nại' (DECLINED -> escalate to dispute resolvers).
--   3. Refresh / Recheck RPC on CRM Dispute & Mismatch Alert Box:
--      - Add service_role-only RPC public.crm_recheck_cycle_dispute_status_v1 so
--        clicking the Refresh icon on a Column 4 / Drawer / Dispute card checks live
--        direct_entries & conversion state, auto-confirms & closes the cycle/dispute
--        when QLDA or someone corrected the project/recruiter, and lets the UI notify
--        the CRM specialist and hide the worker card immediately.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Schema & Constraint Extensions (Idempotent)
-- =============================================================================

-- 1A. Allow 'CRM_DISPUTE_RESOLVER' under module_code = 'crm' on any department group
alter table public.authz_user_group_module_roles
  drop constraint if exists authz_user_group_module_roles_domain_chk;

alter table public.authz_user_group_module_roles
  add constraint authz_user_group_module_roles_domain_chk check (
    (
      module_code = 'vendor_finance'
      and role_code in (
        'GLOBAL_VIEWER',
        'GLOBAL_RECONCILER',
        'CASH_HOLDER',
        'CASH_HOLDER_RECORD_BEHALF'
      )
    )
    or (
      module_code = 'leave'
      and role_code in (
        'HR_REPORT_VIEWER',
        'HR_LEAVE_OPERATOR',
        'LEAVE_ADMIN_BOD_APPROVER'
      )
    )
    or (
      module_code = 'crm'
      and role_code in (
        'CRM_AGENT',
        'CRM_MANAGER',
        'CRM_ADMIN',
        'CRM_BOD_VIEWER',
        'CRM_DISPUTE_RESOLVER'
      )
    )
  );

-- 1B. Add QLDA response tracking columns on public.crm_attribution_disputes
alter table public.crm_attribution_disputes
  add column if not exists qlda_response_status text not null default 'PENDING',
  add column if not exists qlda_response_note text null,
  add column if not exists qlda_responded_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  add column if not exists qlda_responded_at timestamptz null;

alter table public.crm_attribution_disputes
  drop constraint if exists crm_attribution_disputes_qlda_status_chk;

alter table public.crm_attribution_disputes
  add constraint crm_attribution_disputes_qlda_status_chk check (
    qlda_response_status in ('PENDING', 'HANDLED', 'DECLINED')
  );

alter table public.crm_attribution_disputes
  drop constraint if exists crm_attribution_disputes_qlda_note_chk;

alter table public.crm_attribution_disputes
  add constraint crm_attribution_disputes_qlda_note_chk check (
    qlda_response_note is null
    or pg_catalog.char_length(pg_catalog.btrim(qlda_response_note)) <= 1000
  );

drop index if exists public.crm_attribution_disputes_open_qlda_pending_idx;

create index crm_attribution_disputes_open_qlda_pending_idx
  on public.crm_attribution_disputes (entry_id, created_at desc, dispute_id desc)
  where status = 'OPEN' and qlda_response_status = 'PENDING';

-- =============================================================================
-- SECTION 2: Internal Helpers (ZERO Execute Grants)
-- =============================================================================

-- 2A. True when enabled internal user holds explicit CRM_DISPUTE_RESOLVER / CRM_MANAGER / CRM_ADMIN
--     (excludes implicit Full Admin / BoD unless explicitly granted a CRM resolver/manager role)
create or replace function public.crm__internal_user_has_explicit_dispute_or_manage_role(
  p_app_user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select p_app_user_id is not null
     and exists (
       select 1
         from public.direct_entry_app_users u
        where u.app_user_id = p_app_user_id
          and u.enabled = true
     )
     and not public.direct_entry_authz__internal_is_external_account(p_app_user_id)
     and exists (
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
          and mr.role_code in ('CRM_MANAGER', 'CRM_ADMIN', 'CRM_DISPUTE_RESOLVER')
          and mr.ended_at is null
          and mr.started_at <= pg_catalog.clock_timestamp()
        where m.app_user_id = p_app_user_id
          and m.ended_at is null
          and m.started_at <= pg_catalog.clock_timestamp()
     );
$function$;

revoke all on function public.crm__internal_user_has_explicit_dispute_or_manage_role(uuid)
  from public, anon, authenticated, service_role;

-- 2B. True when enabled internal user can resolve CRM disputes & conversion reconciliations
--     (Full Admin OR CRM_MANAGER OR CRM_ADMIN OR CRM_DISPUTE_RESOLVER)
create or replace function public.crm__internal_user_can_resolve_disputes(
  p_app_user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select p_app_user_id is not null
     and exists (
       select 1
         from public.direct_entry_app_users u
        where u.app_user_id = p_app_user_id
          and u.enabled = true
     )
     and not public.direct_entry_authz__internal_is_external_account(p_app_user_id)
     and (
       public.crm__internal_is_full_admin(p_app_user_id)
       or public.crm__internal_user_has_explicit_dispute_or_manage_role(p_app_user_id)
     );
$function$;

revoke all on function public.crm__internal_user_can_resolve_disputes(uuid)
  from public, anon, authenticated, service_role;

-- 2C. Update crm__internal_is_bod_viewer_only so an account holding CRM_BOD_VIEWER
--     PLUS delegated CRM_DISPUTE_RESOLVER is NOT treated as 0-PII viewer-only.
create or replace function public.crm__internal_is_bod_viewer_only(p_app_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select p_app_user_id is not null
     and not public.crm__internal_user_can_operate_leads(p_app_user_id)
     and not public.crm__internal_user_can_resolve_disputes(p_app_user_id)
     and exists (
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
          and mr.role_code = 'CRM_BOD_VIEWER'
          and mr.ended_at is null
          and mr.started_at <= pg_catalog.clock_timestamp()
        where m.app_user_id = p_app_user_id
          and m.ended_at is null
          and m.started_at <= pg_catalog.clock_timestamp()
     );
$function$;

revoke all on function public.crm__internal_is_bod_viewer_only(uuid)
  from public, anon, authenticated, service_role;

-- 2D. True when enabled internal user is the QLDA / entry creator for p_entry_id,
--     an active effective Project Manager of p_entry_id's project, or Global Admin.
create or replace function public.crm__internal_is_qlda_for_entry(
  p_app_user_id uuid,
  p_entry_id uuid,
  p_as_of date default public.direct_entry_authorization_date()
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select p_app_user_id is not null
     and p_entry_id is not null
     and p_as_of is not null
     and exists (
       select 1
         from public.direct_entry_app_users u
        where u.app_user_id = p_app_user_id
          and u.enabled = true
     )
     and not public.direct_entry_authz__internal_is_external_account(p_app_user_id)
     and not public.crm__internal_is_bod_viewer_only(p_app_user_id)
     and (
       public.crm__internal_is_full_admin(p_app_user_id)
       or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)
       or exists (
         select 1
           from public.direct_entries e
          where e.entry_id = p_entry_id
            and e.voided_at is null
            and e.deleted_at is null
            and (
              e.created_by_user_id = p_app_user_id
              or (
                e.project_id is not null
                and public.salary_advance__internal_is_effective_project_manager(
                      p_app_user_id,
                      e.project_id,
                      p_as_of
                    )
              )
            )
       )
     );
$function$;

revoke all on function public.crm__internal_is_qlda_for_entry(uuid, uuid, date)
  from public, anon, authenticated, service_role;

-- 2E. Enrich crm__internal_build_cycle_intake_status with open dispute QLDA response fields
create or replace function public.crm__internal_build_cycle_intake_status(
  p_care_cycle_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_cycle public.crm_care_cycles%rowtype;
  v_conv public.crm_conversions%rowtype;
  v_owner_app_user_id uuid;
  v_expected_project_id text;
  v_expected_project_name text;
  v_actual_entry_id uuid := null;
  v_found_entry_id uuid := null;
  v_actual_employee_code text := null;
  v_actual_project_id text := null;
  v_actual_project_name text := null;
  v_actual_provider_type text := null;
  v_actual_recruiter_id uuid := null;
  v_actual_recruiter_name text := null;
  v_intake_conf_status text := null;
  v_first_work_date date := null;
  v_entry_found boolean := false;
  v_project_mismatch boolean := false;
  v_source_mismatch boolean := false;
  v_open_dispute_id uuid := null;
  v_open_dispute_qlda_status text := null;
  v_open_dispute_qlda_note text := null;
  v_open_dispute_qlda_responder_id uuid := null;
  v_advisor_recruiter_id uuid := null;
begin
  if p_care_cycle_id is null then
    return null;
  end if;

  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = p_care_cycle_id;

  if not found then
    return null;
  end if;

  select cv.*
    into v_conv
    from public.crm_conversions cv
   where cv.care_cycle_id = p_care_cycle_id
     and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED')
   order by (cv.status = 'PENDING_RECONCILE') desc,
            (cv.status = 'WAITING_ENTRY') desc,
            cv.updated_at desc,
            cv.conversion_id desc
   limit 1;

  if not found then
    return null;
  end if;

  v_owner_app_user_id := coalesce(v_conv.marketing_owner_app_user_id, v_cycle.assigned_app_user_id);
  v_advisor_recruiter_id := public.crm__internal_resolve_advisor_hrp_recruiter_id(v_owner_app_user_id);
  v_expected_project_id := coalesce(v_conv.target_project_id, v_cycle.target_project_id);

  if v_expected_project_id is not null then
    select coalesce(prj.display_name, v_expected_project_id)
      into v_expected_project_name
      from public.direct_entry_projects prj
     where prj.project_id = v_expected_project_id;
  end if;

  v_actual_entry_id := coalesce(v_conv.entry_id, v_conv.candidate_entry_id);
  if v_actual_entry_id is not null then
    select
      e.entry_id,
      e.employee_code,
      e.project_id,
      coalesce(act_prj.display_name, e.project_id),
      e.provider_type,
      e.recruiter_id,
      case
        when e.provider_type = 'vendor' then coalesce(v.display_name, r.display_name, 'Đối tác cung ứng')
        else coalesce(r.display_name, 'Nội bộ HRP')
      end,
      e.intake_confirmation_status,
      e.first_work_date
    into
      v_found_entry_id,
      v_actual_employee_code,
      v_actual_project_id,
      v_actual_project_name,
      v_actual_provider_type,
      v_actual_recruiter_id,
      v_actual_recruiter_name,
      v_intake_conf_status,
      v_first_work_date
    from public.direct_entries e
    left join public.direct_entry_projects act_prj
      on act_prj.project_id = e.project_id
    left join public.recruiters r
      on r.recruiter_id = e.recruiter_id
    left join public.vendors v
      on v.vendor_id = e.vendor_id
    where e.entry_id = v_actual_entry_id
      and e.voided_at is null
      and e.deleted_at is null;

    v_entry_found := found;
    if v_entry_found then
      v_project_mismatch := (
        v_expected_project_id is not null
        and v_actual_project_id is distinct from v_expected_project_id
      );
      v_source_mismatch := not public.crm__internal_entry_matches_advisor_source(
        v_found_entry_id,
        v_owner_app_user_id
      );
    end if;
  end if;

  select
    d.dispute_id,
    d.qlda_response_status,
    d.qlda_response_note,
    d.qlda_responded_by_app_user_id
    into
      v_open_dispute_id,
      v_open_dispute_qlda_status,
      v_open_dispute_qlda_note,
      v_open_dispute_qlda_responder_id
    from public.crm_attribution_disputes d
   where d.status = 'OPEN'
     and (
       d.care_cycle_id = p_care_cycle_id
       or (
         v_actual_entry_id is not null
         and d.entry_id = v_actual_entry_id
         and v_owner_app_user_id is not null
         and d.claimant_app_user_id = v_owner_app_user_id
       )
     )
   order by d.created_at desc, d.dispute_id desc
   limit 1;

  return pg_catalog.jsonb_build_object(
    'conversion_id', v_conv.conversion_id,
    'conversion_status', v_conv.status,
    'match_tier', v_conv.match_tier,
    'target_project_id', v_expected_project_id,
    'target_project_name', coalesce(v_expected_project_name, v_expected_project_id),
    'advisor_app_user_id', v_owner_app_user_id,
    'advisor_display_name', public.crm__internal_resolve_user_display_name(v_owner_app_user_id),
    'advisor_recruiter_id', v_advisor_recruiter_id,
    'handoff_note', v_conv.handoff_note,
    'candidate_entry_id', case when v_entry_found then v_found_entry_id else null end,
    'actual_employee_code', case when v_entry_found then v_actual_employee_code else null end,
    'actual_project_id', case when v_entry_found then v_actual_project_id else null end,
    'actual_project_name', case when v_entry_found then v_actual_project_name else null end,
    'actual_provider_type', case when v_entry_found then v_actual_provider_type else null end,
    'actual_recruiter_id', case when v_entry_found then v_actual_recruiter_id else null end,
    'actual_recruiter_name', case when v_entry_found then v_actual_recruiter_name else null end,
    'intake_confirmation_status', case when v_entry_found then v_intake_conf_status else null end,
    'first_work_date', case when v_entry_found and v_first_work_date is not null then v_first_work_date::text else null end,
    'project_mismatch', v_project_mismatch,
    'source_mismatch', v_source_mismatch,
    'has_mismatch', (
      v_conv.status = 'PENDING_RECONCILE'
      and v_entry_found
      and (v_project_mismatch or v_source_mismatch)
    ),
    'match_confidence_note', public.crm__internal_format_match_confidence_note_vi(v_conv.match_confidence_note),
    'open_dispute_id', v_open_dispute_id,
    'open_dispute_qlda_status', v_open_dispute_qlda_status,
    'open_dispute_qlda_note', v_open_dispute_qlda_note,
    'open_dispute_qlda_responder_name', case
      when v_open_dispute_qlda_responder_id is not null
        then public.crm__internal_resolve_user_display_name(v_open_dispute_qlda_responder_id)
      else null
    end,
    'can_acknowledge_or_dispute', (
      v_conv.status = 'PENDING_RECONCILE'
      and v_entry_found
      and v_open_dispute_id is null
      and v_cycle.queue_state = 'ASSIGNED'
    )
  );
end;
$function$;

revoke all on function public.crm__internal_build_cycle_intake_status(uuid)
  from public, anon, authenticated, service_role;

-- 2F. Extend crm__internal_assert_access with 'RESOLVE_DISPUTE'
create or replace function public.crm__internal_assert_access(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_required text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_allowed boolean := false;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  v_access := public.crm_resolve_actor_access(p_auth_subject, p_app_user_id);

  v_allowed := case p_required
    when 'ACCESS' then coalesce((v_access->>'can_access')::boolean, false)
    when 'OPERATE' then coalesce((v_access->>'can_operate_leads')::boolean, false)
    when 'RESOLVE_DISPUTE' then coalesce((v_access->>'can_resolve_disputes')::boolean, false)
    when 'MANAGE' then coalesce((v_access->>'can_manage_crm')::boolean, false)
    when 'ADMIN' then coalesce((v_access->>'can_admin_crm')::boolean, false)
    when 'BOD_ANALYTICS' then coalesce((v_access->>'can_view_bod_analytics')::boolean, false)
    else false
  end;

  if not v_allowed then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  return v_access;
end;
$function$;

revoke all on function public.crm__internal_assert_access(uuid, uuid, text)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Updated Public CRM RPCs (Preserving Exact Signatures)
-- =============================================================================

-- 3A. crm_resolve_actor_access: additive can_resolve_disputes for CRM_DISPUTE_RESOLVER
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
  v_can_manage boolean := false;
  v_can_resolve_disputes boolean := false;
  v_can_access boolean := false;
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

  v_actor_person_id := public.crm__internal_resolve_active_person_id(p_app_user_id);

  v_has_admin := v_is_full_admin or ('CRM_ADMIN' = any(v_roles));
  v_has_manager := ('CRM_MANAGER' = any(v_roles));
  v_has_agent := ('CRM_AGENT' = any(v_roles));
  v_has_bod := ('CRM_BOD_VIEWER' = any(v_roles));
  v_has_dispute_resolver := ('CRM_DISPUTE_RESOLVER' = any(v_roles));
  v_can_manage := v_has_admin or v_has_manager;
  v_can_resolve_disputes := v_can_manage or v_has_dispute_resolver;
  v_can_access := v_can_manage or v_has_agent or v_has_bod or v_has_dispute_resolver;

  return pg_catalog.jsonb_build_object(
    'can_access', v_can_access,
    'is_full_admin', v_is_full_admin,
    'roles', coalesce(pg_catalog.to_jsonb(v_roles), '[]'::jsonb),
    'can_operate_leads', (v_can_manage or v_has_agent),
    'can_self_claim_queue', v_can_manage,
    'can_manage_crm', v_can_manage,
    'can_resolve_disputes', v_can_resolve_disputes,
    'can_admin_crm', v_has_admin,
    'can_view_bod_analytics', (v_can_manage or v_has_bod),
    'actor_person_id', v_actor_person_id
  );
end;
$function$;

revoke all on function public.crm_resolve_actor_access(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_resolve_actor_access(uuid, uuid)
  to service_role;

-- 3B. crm_list_notifications_v1 & crm_mark_notifications_read_v1:
--     Allow delegated CRM_DISPUTE_RESOLVER and internal entry creators (QLDA)
--     who hold notifications addressed directly to them (0-PII preserved for BoD-only).
create or replace function public.crm_list_notifications_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_limit integer default 30
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_auth_date date := public.direct_entry_authorization_date();
  v_limit integer := coalesce(p_limit, 30);
  v_unread_count integer := 0;
  v_items jsonb := '[]'::jsonb;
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
      'unread_count', 0,
      'items', '[]'::jsonb
    );
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if v_limit not between 1 and 100 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if public.crm__internal_is_bod_viewer_only(p_app_user_id)
     or (
       not public.crm__internal_user_can_operate_leads(p_app_user_id)
       and not public.crm__internal_user_can_resolve_disputes(p_app_user_id)
       and not public.crm__internal_is_any_active_project_manager(p_app_user_id, v_auth_date)
       and not exists (
         select 1
           from public.crm_notifications n0
           join public.crm_attribution_disputes d0
             on d0.dispute_id = n0.dispute_id
          where n0.recipient_app_user_id = p_app_user_id
            and public.crm__internal_is_qlda_for_entry(p_app_user_id, d0.entry_id, v_auth_date)
       )
     ) then
    return pg_catalog.jsonb_build_object(
      'unread_count', 0,
      'items', '[]'::jsonb
    );
  end if;

  select pg_catalog.count(*)::integer
    into v_unread_count
    from public.crm_notifications n
   where n.recipient_app_user_id = p_app_user_id
     and n.read_at is null;

  select coalesce(
    pg_catalog.jsonb_agg(sub.item order by sub.ord),
    '[]'::jsonb
  )
    into v_items
    from (
      select
        row_number() over (
          order by (n.read_at is null) desc, n.created_at desc, n.notification_id desc
        ) as ord,
        pg_catalog.jsonb_build_object(
          'notification_id', n.notification_id,
          'kind', n.kind,
          'care_cycle_id', n.care_cycle_id,
          'appointment_id', n.appointment_id,
          'dispute_id', n.dispute_id,
          'project_id', n.project_id,
          'title', n.title,
          'body', n.body,
          'deep_link_path', n.deep_link_path,
          'is_read', (n.read_at is not null),
          'read_at', public.crm__internal_iso_utc(n.read_at),
          'created_at', public.crm__internal_iso_utc(n.created_at)
        ) as item
      from public.crm_notifications n
     where n.recipient_app_user_id = p_app_user_id
     order by (n.read_at is null) desc, n.created_at desc, n.notification_id desc
     limit v_limit
    ) sub;

  return pg_catalog.jsonb_build_object(
    'unread_count', coalesce(v_unread_count, 0),
    'items', v_items
  );
end;
$function$;

revoke all on function public.crm_list_notifications_v1(uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_notifications_v1(uuid, uuid, integer)
  to service_role;

create or replace function public.crm_mark_notifications_read_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_notification_ids uuid[] default null,
  p_mark_all boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_auth_date date := public.direct_entry_authorization_date();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_mark_all boolean := coalesce(p_mark_all, false);
  v_ids uuid[] := coalesce(
    array(select distinct x from unnest(coalesce(p_notification_ids, array[]::uuid[])) as x where x is not null),
    array[]::uuid[]
  );
  v_updated_count integer := 0;
  v_unread_count integer := 0;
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
      'updated_count', 0,
      'unread_count', 0
    );
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if coalesce(pg_catalog.array_length(v_ids, 1), 0) > 200 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if public.crm__internal_is_bod_viewer_only(p_app_user_id)
     or (
       not public.crm__internal_user_can_operate_leads(p_app_user_id)
       and not public.crm__internal_user_can_resolve_disputes(p_app_user_id)
       and not public.crm__internal_is_any_active_project_manager(p_app_user_id, v_auth_date)
       and not exists (
         select 1
           from public.crm_notifications n0
           join public.crm_attribution_disputes d0
             on d0.dispute_id = n0.dispute_id
          where n0.recipient_app_user_id = p_app_user_id
            and public.crm__internal_is_qlda_for_entry(p_app_user_id, d0.entry_id, v_auth_date)
       )
     ) then
    return pg_catalog.jsonb_build_object(
      'updated_count', 0,
      'unread_count', 0
    );
  end if;

  if v_mark_all then
    update public.crm_notifications n
       set read_at = v_now
     where n.recipient_app_user_id = p_app_user_id
       and n.read_at is null;
    get diagnostics v_updated_count = row_count;
  elsif coalesce(pg_catalog.array_length(v_ids, 1), 0) > 0 then
    update public.crm_notifications n
       set read_at = v_now
     where n.recipient_app_user_id = p_app_user_id
       and n.read_at is null
       and n.notification_id = any(v_ids);
    get diagnostics v_updated_count = row_count;
  end if;

  select pg_catalog.count(*)::integer
    into v_unread_count
    from public.crm_notifications n
   where n.recipient_app_user_id = p_app_user_id
     and n.read_at is null;

  return pg_catalog.jsonb_build_object(
    'updated_count', coalesce(v_updated_count, 0),
    'unread_count', coalesce(v_unread_count, 0)
  );
end;
$function$;

revoke all on function public.crm_mark_notifications_read_v1(uuid, uuid, uuid[], boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_mark_notifications_read_v1(uuid, uuid, uuid[], boolean)
  to service_role;

-- 3C. crm_create_attribution_dispute_v1:
--     Simultaneously notify QLDA who entered the worker (created_by_user_id + active PMs)
--     AND delegated dispute resolvers / CRM managers (avoiding BoD bell spam when explicit
--     resolvers/managers exist).
create or replace function public.crm_create_attribution_dispute_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid,
  p_reason text,
  p_care_cycle_id uuid default null,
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
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'CREATE_ATTRIBUTION_DISPUTE';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_auth_date date := public.direct_entry_authorization_date();
  v_reason text := nullif(pg_catalog.btrim(p_reason), '');
  v_entry record;
  v_root_worker_id uuid;
  v_entry_phone text;
  v_entry_worker_name text;
  v_cycle public.crm_care_cycles%rowtype;
  v_effective_cycle_id uuid := null;
  v_effective_contact_id uuid := null;
  v_current_conv public.crm_conversions%rowtype;
  v_evidence jsonb;
  v_cycle_snapshot jsonb := null;
  v_attempts_json jsonb := '[]'::jsonb;
  v_attempts_count integer := 0;
  v_appts_json jsonb := '[]'::jsonb;
  v_appts_count integer := 0;
  v_msgs_json jsonb := '[]'::jsonb;
  v_msgs_count integer := 0;
  v_dispute public.crm_attribution_disputes%rowtype;
  v_claimant_name text;
  v_has_explicit_resolvers boolean := false;
  v_resolver_ids uuid[] := array[]::uuid[];
  v_mgr_id uuid;
  v_qlda_id uuid;
  v_notif_title text;
  v_notif_body text;
  v_qlda_notif_title text;
  v_qlda_notif_body text;
  v_hash text;
  v_replayed jsonb;
  v_result jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);

  if p_entry_id is null or v_reason is null or pg_catalog.char_length(v_reason) not between 10 and 1500 then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'entry_id', p_entry_id,
      'reason', v_reason,
      'care_cycle_id', p_care_cycle_id
    )
  );

  if p_idempotency_key is not null then
    v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
    if v_replayed is not null then
      return v_replayed;
    end if;
  end if;

  select
    e.entry_id,
    e.employee_code,
    e.project_id,
    e.recruiter_id,
    e.created_by_user_id,
    e.first_work_date,
    e.worker_id,
    e.worker_details,
    e.voided_at,
    e.deleted_at,
    s.state as submission_state,
    prj.display_name as project_name,
    r.display_name as recruiter_name,
    wp.worker_code,
    wp.display_name as wp_display_name,
    wp.phone as wp_phone
  into v_entry
  from public.direct_entries e
  join public.direct_entry_submissions s
    on s.submission_id = e.submission_id
  join public.direct_entry_projects prj
    on prj.project_id = e.project_id
  join public.recruiters r
    on r.recruiter_id = e.recruiter_id
  left join public.worker_profiles wp
    on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
  where e.entry_id = p_entry_id;

  if not found then
    raise exception 'ENTRY_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_entry.submission_state <> 'SUBMITTED' or v_entry.voided_at is not null or v_entry.deleted_at is not null then
    raise exception 'ENTRY_NOT_ELIGIBLE' using errcode = 'PT409';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    public.crm__internal_lock_key('dispute_create:' || p_entry_id::text || ':' || p_app_user_id::text)
  );

  if exists (
    select 1
      from public.crm_attribution_disputes d
     where d.entry_id = p_entry_id
       and d.claimant_app_user_id = p_app_user_id
       and d.status = 'OPEN'
  ) then
    raise exception 'DISPUTE_ALREADY_OPEN' using errcode = 'PT409';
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

  select cv.*
    into v_current_conv
    from public.crm_conversions cv
   where (cv.entry_id = p_entry_id and cv.status = 'CONFIRMED')
      or (cv.candidate_entry_id = p_entry_id and cv.status in ('PENDING_RECONCILE', 'WAITING_ENTRY'))
   order by (cv.status = 'CONFIRMED') desc,
            (cv.status = 'PENDING_RECONCILE') desc,
            cv.updated_at desc,
            cv.conversion_id desc
   limit 1;

  if p_care_cycle_id is not null then
    select c.*
      into v_cycle
      from public.crm_care_cycles c
     where c.care_cycle_id = p_care_cycle_id;

    if not found then
      raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
    end if;

    if not v_can_manage
       and v_cycle.assigned_app_user_id is distinct from p_app_user_id
       and v_cycle.previous_assigned_app_user_id is distinct from p_app_user_id
       and not exists (
         select 1
           from public.crm_contact_attempts atp
          where atp.care_cycle_id = v_cycle.care_cycle_id
            and atp.actor_app_user_id = p_app_user_id
       )
       and not exists (
         select 1
           from public.crm_appointments a
          where a.care_cycle_id = v_cycle.care_cycle_id
            and a.created_by_app_user_id = p_app_user_id
       )
       and not exists (
         select 1
           from public.crm_conversation_messages m
           join public.crm_conversations cv on cv.conversation_id = m.conversation_id
          where cv.care_cycle_id = v_cycle.care_cycle_id
            and m.sender_app_user_id = p_app_user_id
       ) then
      raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
    end if;

    v_effective_cycle_id := v_cycle.care_cycle_id;
    v_effective_contact_id := v_cycle.contact_id;
  else
    select c.*
      into v_cycle
      from public.crm_care_cycles c
      join public.crm_contacts ct on ct.contact_id = c.contact_id
     where (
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
       and (
             v_can_manage
             or c.assigned_app_user_id = p_app_user_id
             or c.previous_assigned_app_user_id = p_app_user_id
             or exists (
               select 1
                 from public.crm_contact_attempts atp
                where atp.care_cycle_id = c.care_cycle_id
                  and atp.actor_app_user_id = p_app_user_id
             )
             or exists (
               select 1
                 from public.crm_appointments a
                where a.care_cycle_id = c.care_cycle_id
                  and a.created_by_app_user_id = p_app_user_id
             )
             or exists (
               select 1
                 from public.crm_conversation_messages m
                 join public.crm_conversations cv on cv.conversation_id = m.conversation_id
                where cv.care_cycle_id = c.care_cycle_id
                  and m.sender_app_user_id = p_app_user_id
             )
           )
     order by (c.assigned_app_user_id = p_app_user_id) desc,
              (c.previous_assigned_app_user_id = p_app_user_id) desc,
              (c.queue_state = 'ASSIGNED') desc,
              c.created_at desc,
              c.care_cycle_id desc
     limit 1;

    if found then
      v_effective_cycle_id := v_cycle.care_cycle_id;
      v_effective_contact_id := v_cycle.contact_id;
    elsif v_current_conv.conversion_id is not null
       and (v_can_manage or v_current_conv.marketing_owner_app_user_id = p_app_user_id) then
      v_effective_contact_id := v_current_conv.contact_id;
    end if;
  end if;

  if v_effective_cycle_id is not null then
    v_cycle_snapshot := pg_catalog.jsonb_build_object(
      'care_cycle_id', v_cycle.care_cycle_id,
      'contact_id', v_cycle.contact_id,
      'queue_state', v_cycle.queue_state,
      'stage', v_cycle.stage,
      'assigned_app_user_id', v_cycle.assigned_app_user_id,
      'previous_assigned_app_user_id', v_cycle.previous_assigned_app_user_id,
      'target_project_id', v_cycle.target_project_id,
      'latest_source_channel', v_cycle.latest_source_channel,
      'first_attempt_at', public.crm__internal_iso_utc(v_cycle.first_attempt_at),
      'last_meaningful_touch_at', public.crm__internal_iso_utc(v_cycle.last_meaningful_touch_at),
      'created_at', public.crm__internal_iso_utc(v_cycle.created_at)
    );
  end if;

  if v_effective_cycle_id is not null or v_effective_contact_id is not null then
    select
      pg_catalog.count(*)::integer,
      coalesce(
        (
          select pg_catalog.jsonb_agg(sub.item order by sub.ord)
            from (
              select
                row_number() over (order by atp.created_at desc, atp.attempt_id desc) as ord,
                pg_catalog.jsonb_build_object(
                  'attempt_id', atp.attempt_id,
                  'actor_app_user_id', atp.actor_app_user_id,
                  'actor_display_name', atp.actor_display_name,
                  'channel', atp.channel,
                  'direction', atp.direction,
                  'outcome_code', atp.outcome_code,
                  'is_meaningful_two_way', atp.is_meaningful_two_way,
                  'summary_note', pg_catalog.left(atp.summary_note, 300),
                  'created_at', public.crm__internal_iso_utc(atp.created_at)
                ) as item
              from public.crm_contact_attempts atp
             where (v_effective_cycle_id is not null and atp.care_cycle_id = v_effective_cycle_id)
                or (v_effective_cycle_id is null and atp.contact_id = v_effective_contact_id)
             order by atp.created_at desc, atp.attempt_id desc
             limit 20
            ) sub
        ),
        '[]'::jsonb
      )
      into v_attempts_count, v_attempts_json
      from public.crm_contact_attempts atp
     where (v_effective_cycle_id is not null and atp.care_cycle_id = v_effective_cycle_id)
        or (v_effective_cycle_id is null and atp.contact_id = v_effective_contact_id);

    select
      pg_catalog.count(*)::integer,
      coalesce(
        (
          select pg_catalog.jsonb_agg(sub.item order by sub.ord)
            from (
              select
                row_number() over (order by a.scheduled_at desc, a.appointment_id desc) as ord,
                pg_catalog.jsonb_build_object(
                  'appointment_id', a.appointment_id,
                  'appointment_kind', a.appointment_kind,
                  'status', a.status,
                  'scheduled_at', public.crm__internal_iso_utc(a.scheduled_at),
                  'target_project_id', a.target_project_id,
                  'handoff_phone_normalized', a.handoff_phone_normalized,
                  'note', pg_catalog.left(a.note, 300),
                  'created_by_app_user_id', a.created_by_app_user_id
                ) as item
              from public.crm_appointments a
             where (v_effective_cycle_id is not null and a.care_cycle_id = v_effective_cycle_id)
                or (v_effective_cycle_id is null and a.contact_id = v_effective_contact_id)
             order by a.scheduled_at desc, a.appointment_id desc
             limit 10
            ) sub
        ),
        '[]'::jsonb
      )
      into v_appts_count, v_appts_json
      from public.crm_appointments a
     where (v_effective_cycle_id is not null and a.care_cycle_id = v_effective_cycle_id)
        or (v_effective_cycle_id is null and a.contact_id = v_effective_contact_id);

    select
      pg_catalog.count(*)::integer,
      coalesce(
        (
          select pg_catalog.jsonb_agg(sub.item order by sub.ord)
            from (
              select
                row_number() over (order by m.created_at desc, m.message_id desc) as ord,
                pg_catalog.jsonb_build_object(
                  'message_id', m.message_id,
                  'conversation_id', m.conversation_id,
                  'sender_kind', m.sender_kind,
                  'sender_app_user_id', m.sender_app_user_id,
                  'sender_display_name', m.sender_display_name,
                  'content_type', m.content_type,
                  'body_text', pg_catalog.left(m.body_text, 300),
                  'created_at', public.crm__internal_iso_utc(m.created_at)
                ) as item
              from public.crm_conversation_messages m
              join public.crm_conversations cv on cv.conversation_id = m.conversation_id
             where (v_effective_cycle_id is not null and cv.care_cycle_id = v_effective_cycle_id)
                or (v_effective_contact_id is not null and cv.contact_id = v_effective_contact_id)
             order by m.created_at desc, m.message_id desc
             limit 20
            ) sub
        ),
        '[]'::jsonb
      )
      into v_msgs_count, v_msgs_json
      from public.crm_conversation_messages m
      join public.crm_conversations cv on cv.conversation_id = m.conversation_id
     where (v_effective_cycle_id is not null and cv.care_cycle_id = v_effective_cycle_id)
        or (v_effective_contact_id is not null and cv.contact_id = v_effective_contact_id);
  end if;

  v_evidence := pg_catalog.jsonb_build_object(
    'captured_at', public.crm__internal_iso_utc(v_now),
    'entry_summary', pg_catalog.jsonb_build_object(
      'entry_id', v_entry.entry_id,
      'employee_code', v_entry.employee_code,
      'worker_code', v_entry.worker_code,
      'worker_name', v_entry_worker_name,
      'project_id', v_entry.project_id,
      'project_name', v_entry.project_name,
      'first_work_date', v_entry.first_work_date,
      'recruiter_id', v_entry.recruiter_id,
      'recruiter_name', v_entry.recruiter_name
    ),
    'cycle', v_cycle_snapshot,
    'contact_attempts_count', coalesce(v_attempts_count, 0),
    'recent_attempts', coalesce(v_attempts_json, '[]'::jsonb),
    'appointments_count', coalesce(v_appts_count, 0),
    'appointments', coalesce(v_appts_json, '[]'::jsonb),
    'chat_messages_count', coalesce(v_msgs_count, 0),
    'recent_chat_messages', coalesce(v_msgs_json, '[]'::jsonb)
  );

  begin
    insert into public.crm_attribution_disputes (
      entry_id, care_cycle_id, conversion_id,
      claimant_app_user_id, current_entry_recruiter_id, current_crm_owner_app_user_id,
      status, reason, evidence_snapshot, qlda_response_status
    ) values (
      p_entry_id,
      v_effective_cycle_id,
      v_current_conv.conversion_id,
      p_app_user_id,
      v_entry.recruiter_id,
      v_current_conv.marketing_owner_app_user_id,
      'OPEN',
      v_reason,
      v_evidence,
      'PENDING'
    ) returning * into v_dispute;
  exception
    when unique_violation then
      raise exception 'DISPUTE_ALREADY_OPEN' using errcode = 'PT409';
  end;

  v_claimant_name := public.crm__internal_resolve_user_display_name(p_app_user_id);

  -- Determine dispute resolver recipients: prefer explicit CRM_DISPUTE_RESOLVER / CRM_MANAGER / CRM_ADMIN
  -- so BoD (Full Admin) is not spammed once delegated resolvers exist; fallback to Full Admin if none exist.
  select exists (
    select 1
      from public.direct_entry_app_users u0
     where u0.enabled = true
       and u0.app_user_id <> p_app_user_id
       and public.crm__internal_user_has_explicit_dispute_or_manage_role(u0.app_user_id)
  ) into v_has_explicit_resolvers;

  v_notif_title := pg_catalog.left(
    'Khiếu nại ghi công mới: ' || v_entry_worker_name || ' (' || coalesce(v_entry.worker_code, v_entry.employee_code) || ')',
    300
  );
  v_notif_body := pg_catalog.left(
    coalesce(v_claimant_name, 'NVTD')
    || ' gửi khiếu nại ghi công hồ sơ ' || v_entry.employee_code
    || ' (' || v_entry_worker_name || ' — ' || coalesce(v_entry.project_name, v_entry.project_id)
    || '). Lý do: ' || pg_catalog.left(v_reason, 240),
    2000
  );

  for v_mgr_id in
    select u.app_user_id
      from public.direct_entry_app_users u
     where u.enabled = true
       and u.app_user_id <> p_app_user_id
       and (
         case
           when v_has_explicit_resolvers
             then public.crm__internal_user_has_explicit_dispute_or_manage_role(u.app_user_id)
           else public.crm__internal_user_can_resolve_disputes(u.app_user_id)
         end
       )
     order by u.app_user_id asc
  loop
    v_resolver_ids := pg_catalog.array_append(v_resolver_ids, v_mgr_id);

    insert into public.crm_notifications (
      recipient_app_user_id, kind, event_key,
      care_cycle_id, dispute_id, project_id,
      title, body, deep_link_path
    ) values (
      v_mgr_id,
      'ATTRIBUTION_DISPUTE_OPENED',
      'dispute:open:' || v_dispute.dispute_id::text,
      v_dispute.care_cycle_id,
      v_dispute.dispute_id,
      v_entry.project_id,
      v_notif_title,
      v_notif_body,
      '/crm/management?tab=reconcile'
    )
    on conflict (recipient_app_user_id, event_key) do nothing;
  end loop;

  -- Simultaneously notify QLDA who entered the worker (created_by_user_id) & active PMs of the project
  v_qlda_notif_title := pg_catalog.left(
    'Khiếu nại nguồn tuyển từ CRM: ' || v_entry_worker_name || ' (' || coalesce(v_entry.worker_code, v_entry.employee_code) || ')',
    300
  );
  v_qlda_notif_body := pg_catalog.left(
    coalesce(v_claimant_name, 'Chuyên viên CRM')
    || ' phản ánh lệch thông tin tiếp nhận NLĐ ' || v_entry_worker_name
    || ' (' || coalesce(v_entry.worker_code || ' · ', '') || v_entry.employee_code
    || ' — ' || coalesce(v_entry.project_name, v_entry.project_id)
    || '). Vui lòng kiểm tra và bấm Đã xử lý hoặc Từ chối xử lý khiếu nại. Lý do: '
    || pg_catalog.left(v_reason, 240),
    2000
  );

  for v_qlda_id in
    select distinct u.app_user_id
      from public.direct_entry_app_users u
     where u.enabled = true
       and u.app_user_id <> p_app_user_id
       and not (u.app_user_id = any(v_resolver_ids))
       and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
       and not public.crm__internal_is_bod_viewer_only(u.app_user_id)
       and (
         u.app_user_id = v_entry.created_by_user_id
         or (
           v_entry.project_id is not null
           and public.salary_advance__internal_is_effective_project_manager(
                 u.app_user_id,
                 v_entry.project_id,
                 v_auth_date
               )
         )
       )
     order by u.app_user_id asc
  loop
    insert into public.crm_notifications (
      recipient_app_user_id, kind, event_key,
      care_cycle_id, dispute_id, project_id,
      title, body, deep_link_path
    ) values (
      v_qlda_id,
      'ATTRIBUTION_DISPUTE_OPENED',
      'dispute:open:qlda:' || v_dispute.dispute_id::text,
      v_dispute.care_cycle_id,
      v_dispute.dispute_id,
      v_entry.project_id,
      v_qlda_notif_title,
      v_qlda_notif_body,
      '/direct-entry/workers?tab=crm-handoff'
    )
    on conflict (recipient_app_user_id, event_key) do nothing;
  end loop;

  v_result := pg_catalog.jsonb_build_object(
    'dispute_id', v_dispute.dispute_id,
    'entry_id', v_dispute.entry_id,
    'care_cycle_id', v_dispute.care_cycle_id,
    'conversion_id', v_dispute.conversion_id,
    'claimant_app_user_id', v_dispute.claimant_app_user_id,
    'current_entry_recruiter_id', v_dispute.current_entry_recruiter_id,
    'current_crm_owner_app_user_id', v_dispute.current_crm_owner_app_user_id,
    'status', v_dispute.status,
    'reason', v_dispute.reason,
    'evidence_snapshot', v_dispute.evidence_snapshot,
    'qlda_response_status', v_dispute.qlda_response_status,
    'version', v_dispute.version,
    'created_at', public.crm__internal_iso_utc(v_dispute.created_at)
  );

  if p_idempotency_key is not null then
    return public.crm__internal_idem_save(v_scope, v_op, p_idempotency_key, v_hash, v_result);
  end if;

  return v_result || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;

revoke all on function public.crm_create_attribution_dispute_v1(uuid, uuid, uuid, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_create_attribution_dispute_v1(uuid, uuid, uuid, text, uuid, text)
  to service_role;

-- 3D. crm_list_reconcile_queue_v1: allow RESOLVE_DISPUTE (CRM_DISPUTE_RESOLVER | CRM_MANAGER | CRM_ADMIN | Full Admin)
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
  v_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, 'PENDING_RECONCILE')));
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset bigint;
  v_total_count integer := 0;
  v_total_pages integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'RESOLVE_DISPUTE');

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
   where (v_status = 'ALL' or cv.status = v_status);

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
     where (v_status = 'ALL' or cv.status = v_status)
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

-- 3E. crm_list_attribution_disputes_v1: allow OPERATE or RESOLVE_DISPUTE, company-wide
--     visibility for RESOLVE_DISPUTE, plus additive QLDA response & entry creator fields.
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

  -- Strictly block CRM_BOD_VIEWER-only (0-PII)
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
         v_can_resolve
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
              'evidence_snapshot', d.evidence_snapshot,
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

-- 3F. crm_resolve_attribution_dispute_v1: allow RESOLVE_DISPUTE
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
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'RESOLVE_DISPUTE');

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

-- 3G. crm_resolve_reconcile_conversion_v1: allow RESOLVE_DISPUTE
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
  perform public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'RESOLVE_DISPUTE');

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

-- 3H. crm_list_pm_pending_handoffs_v1: keep total_count & items untouched, add additive
--     qlda_disputes, qlda_disputes_count, and actionable_total_count for QLDA / entry creators.
create or replace function public.crm_list_pm_pending_handoffs_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_auth_date date := public.direct_entry_authorization_date();
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_is_global_admin boolean := false;
  v_managed_project_ids text[] := array[]::text[];
  v_items jsonb := '[]'::jsonb;
  v_qlda_disputes jsonb := '[]'::jsonb;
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

  if not v_user.enabled
     or public.direct_entry_authz__internal_is_external_account(p_app_user_id)
     or public.crm__internal_is_bod_viewer_only(p_app_user_id) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  v_is_global_admin :=
    public.crm__internal_is_full_admin(p_app_user_id)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null);

  if not v_is_global_admin then
    select coalesce(
      array(
        select distinct a.project_id
          from public.direct_entry_project_manager_assignments a
          join public.direct_entry_app_user_recruiter_links rl
            on rl.recruiter_id = a.manager_recruiter_id
           and rl.app_user_id = p_app_user_id
           and rl.is_current = true
           and rl.verified = true
           and not rl.suspended_by_account_disable
         where a.is_current = true
           and a.revoked_at is null
           and public.salary_advance__internal_is_effective_project_manager(
                 p_app_user_id,
                 a.project_id,
                 v_auth_date
               )
         order by a.project_id asc
      ),
      array[]::text[]
    ) into v_managed_project_ids;
  end if;

  if v_is_global_admin or coalesce(pg_catalog.array_length(v_managed_project_ids, 1), 0) > 0 then
    select coalesce(
      pg_catalog.jsonb_agg(sub.item order by sub.created_at desc, sub.conversion_id desc),
      '[]'::jsonb
    )
      into v_items
      from (
        select
          cv.created_at,
          cv.conversion_id,
          pg_catalog.jsonb_build_object(
            'conversion_id', cv.conversion_id,
            'care_cycle_id', cv.care_cycle_id,
            'worker_id', wp.worker_id,
            'worker_code', wp.worker_code,
            'full_name', coalesce(nullif(pg_catalog.btrim(wp.display_name), ''), ct.full_name),
            'national_id', wp.national_id_normalized,
            'national_id_masked', public.worker_identity__internal_mask_cccd(wp.national_id_normalized),
            'phone', coalesce(
              (
                select cp.phone_normalized
                  from public.crm_contact_phones cp
                 where cp.contact_id = cv.contact_id
                   and cp.active = true
                 order by cp.is_primary desc, cp.created_at asc
                 limit 1
              ),
              public.crm__internal_normalize_phone(wp.phone),
              nullif(pg_catalog.btrim(wp.phone), '')
            ),
            'target_project_id', cv.target_project_id,
            'target_project_name', coalesce(prj.display_name, cv.target_project_id),
            'advisor_app_user_id', cv.marketing_owner_app_user_id,
            'advisor_display_name', public.crm__internal_resolve_user_display_name(cv.marketing_owner_app_user_id),
            'advisor_recruiter_id', public.crm__internal_resolve_advisor_hrp_recruiter_id(cv.marketing_owner_app_user_id),
            'handoff_note', cv.handoff_note,
            'created_at', public.crm__internal_iso_utc(cv.created_at),
            'protection_expires_at', public.crm__internal_iso_utc(cv.protection_expires_at)
          ) as item
        from public.crm_conversions cv
        join public.crm_care_cycles c
          on c.care_cycle_id = cv.care_cycle_id
        join public.crm_contacts ct
          on ct.contact_id = cv.contact_id
        join public.worker_profiles wp
          on wp.worker_id = coalesce(public.crm__internal_resolve_root_worker_id(cv.worker_id), cv.worker_id)
        left join public.direct_entry_projects prj
          on prj.project_id = cv.target_project_id
       where cv.status = 'WAITING_ENTRY'
         and cv.match_tier = 'TIER1_WORKER_ID'
         and cv.candidate_entry_id is null
         and cv.worker_id is not null
         and cv.target_project_id is not null
         and c.queue_state <> 'CLOSED'
         and not coalesce(c.archived_to_stop_care, false)
         and (v_project_id is null or cv.target_project_id = v_project_id)
         and (v_is_global_admin or cv.target_project_id = any(v_managed_project_ids))
      ) sub;
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(sub.item order by sub.created_at desc, sub.dispute_id desc),
    '[]'::jsonb
  )
    into v_qlda_disputes
    from (
      select
        d.created_at,
        d.dispute_id,
        pg_catalog.jsonb_build_object(
          'dispute_id', d.dispute_id,
          'entry_id', d.entry_id,
          'care_cycle_id', d.care_cycle_id,
          'worker_id', wp.worker_id,
          'worker_code', wp.worker_code,
          'employee_code', e.employee_code,
          'full_name', coalesce(nullif(pg_catalog.btrim(wp.display_name), ''), e.worker_details->>'display_name', e.employee_code),
          'national_id_masked', public.worker_identity__internal_mask_cccd(wp.national_id_normalized),
          'phone', coalesce(
            public.crm__internal_normalize_phone(wp.phone),
            case
              when e.worker_details->'phone'->>'state' = 'provided'
                then public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value')
              else null
            end
          ),
          'project_id', e.project_id,
          'project_name', coalesce(prj.display_name, e.project_id),
          'first_work_date', e.first_work_date,
          'live_entry_recruiter_name', case
            when e.provider_type = 'vendor' then coalesce(v_live.display_name, r_live.display_name, 'Đối tác cung ứng')
            else coalesce(r_live.display_name, 'Nội bộ HRP')
          end,
          'entry_created_by_display_name', public.crm__internal_resolve_user_display_name(e.created_by_user_id),
          'claimant_app_user_id', d.claimant_app_user_id,
          'claimant_display_name', public.crm__internal_resolve_user_display_name(d.claimant_app_user_id),
          'reason', d.reason,
          'qlda_response_status', d.qlda_response_status,
          'version', d.version,
          'created_at', public.crm__internal_iso_utc(d.created_at)
        ) as item
      from public.crm_attribution_disputes d
      join public.direct_entries e
        on e.entry_id = d.entry_id
       and e.voided_at is null
       and e.deleted_at is null
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
       and s.state = 'SUBMITTED'
      join public.direct_entry_projects prj
        on prj.project_id = e.project_id
      left join public.worker_profiles wp
        on wp.worker_id = public.crm__internal_resolve_root_worker_id(e.worker_id)
      left join public.recruiters r_live
        on r_live.recruiter_id = e.recruiter_id
      left join public.vendors v_live
        on v_live.vendor_id = e.vendor_id
     where d.status = 'OPEN'
       and d.qlda_response_status = 'PENDING'
       and (v_project_id is null or e.project_id = v_project_id)
       and (v_is_global_admin or d.claimant_app_user_id <> p_app_user_id)
       and (
         v_is_global_admin
         or e.created_by_user_id = p_app_user_id
         or (
           coalesce(pg_catalog.array_length(v_managed_project_ids, 1), 0) > 0
           and e.project_id = any(v_managed_project_ids)
         )
       )
    ) sub;

  return pg_catalog.jsonb_build_object(
    'total_count', pg_catalog.jsonb_array_length(v_items),
    'items', v_items,
    'qlda_disputes_count', pg_catalog.jsonb_array_length(v_qlda_disputes),
    'qlda_disputes', v_qlda_disputes,
    'actionable_total_count', (pg_catalog.jsonb_array_length(v_items) + pg_catalog.jsonb_array_length(v_qlda_disputes))
  );
end;
$function$;

revoke all on function public.crm_list_pm_pending_handoffs_v1(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_list_pm_pending_handoffs_v1(uuid, uuid, text)
  to service_role;

-- =============================================================================
-- SECTION 4: 2 New Public CRM RPCs (59 -> 61 Public crm_* RPCs, service_role ONLY)
-- =============================================================================

-- 4A. crm_recheck_cycle_dispute_status_v1 (4 args, VOLATILE):
--     Called by the Refresh icon on a Column 4 / Drawer / Dispute card.
--     Checks whether QLDA or an authorized editor has fixed direct_entries (project + recruiter)
--     or whether a dispute/reconcile decision has settled the cycle. When matched,
--     atomically confirms conversion, closes care cycle + open dispute, and returns settled=true.
create or replace function public.crm_recheck_cycle_dispute_status_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_care_cycle_id uuid,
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
  v_can_resolve boolean;
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'RECHECK_CYCLE_DISPUTE_STATUS';
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_pre_cycle public.crm_care_cycles%rowtype;
  v_pre_conv public.crm_conversions%rowtype;
  v_pre_dispute public.crm_attribution_disputes%rowtype;
  v_cand_entry_id uuid := null;
  v_cycle public.crm_care_cycles%rowtype;
  v_conv public.crm_conversions%rowtype;
  v_open_dispute public.crm_attribution_disputes%rowtype;
  v_owner_app_user_id uuid := null;
  v_advisor_recruiter_id uuid := null;
  v_expected_project_id text := null;
  v_entry record;
  v_entry_found boolean := false;
  v_project_ok boolean := false;
  v_source_ok boolean := false;
  v_disputed_source_fixed boolean := false;
  v_other_confirmed_exists boolean := false;
  v_root_worker_id uuid := null;
  v_confirm_ts timestamptz;
  v_hash text;
  v_replayed jsonb;
  v_result jsonb;
begin
  v_access := public.crm__internal_assert_access(p_auth_subject, p_app_user_id, 'OPERATE');
  v_can_manage := coalesce((v_access->>'can_manage_crm')::boolean, false);
  v_can_resolve := coalesce((v_access->>'can_resolve_disputes')::boolean, false);

  if p_care_cycle_id is null then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object('care_cycle_id', p_care_cycle_id)
  );

  if p_idempotency_key is not null then
    v_replayed := public.crm__internal_idem_begin(v_scope, v_op, p_idempotency_key, v_hash, false);
    if v_replayed is not null then
      return v_replayed;
    end if;
  end if;

  select c.*
    into v_pre_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = p_care_cycle_id;

  if not found then
    raise exception 'CARE_CYCLE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not v_can_manage
     and not v_can_resolve
     and v_pre_cycle.assigned_app_user_id is distinct from p_app_user_id
     and v_pre_cycle.previous_assigned_app_user_id is distinct from p_app_user_id then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  select cv.*
    into v_pre_conv
    from public.crm_conversions cv
   where cv.care_cycle_id = p_care_cycle_id
     and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED', 'REJECTED')
   order by (cv.status = 'CONFIRMED') desc,
            (cv.status = 'PENDING_RECONCILE') desc,
            (cv.status = 'WAITING_ENTRY') desc,
            cv.updated_at desc,
            cv.conversion_id desc
   limit 1;

  select d.*
    into v_pre_dispute
    from public.crm_attribution_disputes d
   where d.status = 'OPEN'
     and (
       d.care_cycle_id = p_care_cycle_id
       or (
         coalesce(v_pre_conv.entry_id, v_pre_conv.candidate_entry_id) is not null
         and d.entry_id = coalesce(v_pre_conv.entry_id, v_pre_conv.candidate_entry_id)
         and d.claimant_app_user_id = coalesce(v_pre_conv.marketing_owner_app_user_id, v_pre_cycle.assigned_app_user_id)
       )
     )
   order by d.created_at desc, d.dispute_id desc
   limit 1;

  v_cand_entry_id := coalesce(v_pre_conv.entry_id, v_pre_conv.candidate_entry_id, v_pre_dispute.entry_id);

  -- Canonical lock order: (1) crm_care_cycles -> (2) crm_conversions -> (3) conv_entry advisory -> (4) crm_attribution_disputes
  select c.*
    into v_cycle
    from public.crm_care_cycles c
   where c.care_cycle_id = p_care_cycle_id
   for update;

  perform 1
    from public.crm_conversions cv
   where cv.care_cycle_id = p_care_cycle_id
   order by cv.conversion_id asc
   for update;

  if v_cand_entry_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      public.crm__internal_lock_key('conv_entry:' || v_cand_entry_id::text)
    );
  end if;

  perform 1
    from public.crm_attribution_disputes d
   where d.care_cycle_id = p_care_cycle_id
      or (v_cand_entry_id is not null and d.entry_id = v_cand_entry_id)
   order by d.dispute_id asc
   for update;

  select cv.*
    into v_conv
    from public.crm_conversions cv
   where cv.care_cycle_id = p_care_cycle_id
     and cv.status in ('WAITING_ENTRY', 'PENDING_RECONCILE', 'CONFIRMED', 'REJECTED')
   order by (cv.status = 'CONFIRMED') desc,
            (cv.status = 'PENDING_RECONCILE') desc,
            (cv.status = 'WAITING_ENTRY') desc,
            cv.updated_at desc,
            cv.conversion_id desc
   limit 1;

  v_owner_app_user_id := coalesce(v_conv.marketing_owner_app_user_id, v_cycle.assigned_app_user_id);

  select d.*
    into v_open_dispute
    from public.crm_attribution_disputes d
   where d.status = 'OPEN'
     and (
       d.care_cycle_id = p_care_cycle_id
       or (
         v_cand_entry_id is not null
         and d.entry_id = v_cand_entry_id
         and v_owner_app_user_id is not null
         and d.claimant_app_user_id = v_owner_app_user_id
       )
     )
   order by d.created_at desc, d.dispute_id desc
   limit 1;

  -- Case A: Already confirmed (e.g. QLDA clicked 'Đã xử lý' or Dispute Resolver approved)
  if (v_conv.conversion_id is not null and v_conv.status = 'CONFIRMED')
     or (v_cycle.queue_state = 'CLOSED' and v_cycle.stage = 'CONVERTED') then
    if v_cycle.queue_state <> 'CLOSED' then
      update public.crm_care_cycles c
         set queue_state = 'CLOSED',
             stage = 'CONVERTED',
             next_action_due_at = null,
             priority_reclaim_due_at = null,
             closed_at = coalesce(c.closed_at, v_conv.confirmed_at, v_now),
             close_reason_code = coalesce(c.close_reason_code, 'CONVERTED_DISPUTE_APPROVED'),
             version = c.version + 1
       where c.care_cycle_id = p_care_cycle_id
       returning * into v_cycle;
    end if;

    if v_open_dispute.dispute_id is not null
       and v_conv.conversion_id is not null
       and v_conv.status = 'CONFIRMED'
       and v_conv.marketing_owner_app_user_id = v_open_dispute.claimant_app_user_id then
      update public.crm_attribution_disputes d
         set status = 'APPROVED_FOR_CLAIMANT',
             conversion_id = coalesce(d.conversion_id, v_conv.conversion_id),
             qlda_response_status = case when d.qlda_response_status = 'PENDING' then 'HANDLED' else d.qlda_response_status end,
             resolution_note = coalesce(d.resolution_note, 'Hồ sơ đã được xác nhận ghi công cho chuyên viên CRM'),
             resolved_by_app_user_id = coalesce(d.resolved_by_app_user_id, p_app_user_id),
             resolved_at = coalesce(d.resolved_at, v_now),
             version = d.version + 1
       where d.dispute_id = v_open_dispute.dispute_id;
    end if;

    v_result := pg_catalog.jsonb_build_object(
      'settled', true,
      'outcome', 'CONFIRMED_FOR_ADVISOR',
      'auto_fixed', false,
      'care_cycle_id', p_care_cycle_id,
      'queue_state', 'CLOSED',
      'stage', 'CONVERTED',
      'intake_status', null
    );
  -- Case B: Already closed without conversion (e.g. Dispute Resolver rejected or advisor acknowledged)
  elsif v_cycle.queue_state = 'CLOSED' and v_cycle.stage = 'CLOSED_NO_CONVERT' then
    v_result := pg_catalog.jsonb_build_object(
      'settled', true,
      'outcome', 'CLOSED_NO_CONVERT',
      'auto_fixed', false,
      'care_cycle_id', p_care_cycle_id,
      'queue_state', 'CLOSED',
      'stage', 'CLOSED_NO_CONVERT',
      'intake_status', null
    );
  else
    -- Case C: Inspect live direct_entries row to see if QLDA or Admin fixed project / recruiter
    v_cand_entry_id := coalesce(v_conv.entry_id, v_conv.candidate_entry_id, v_open_dispute.entry_id);
    if v_cand_entry_id is not null then
      select
        e.entry_id,
        e.employee_code,
        e.project_id,
        e.recruiter_id,
        e.worker_id,
        e.intake_confirmation_status,
        e.intake_confirmed_at,
        e.voided_at,
        e.deleted_at,
        s.state as submission_state
      into v_entry
      from public.direct_entries e
      join public.direct_entry_submissions s on s.submission_id = e.submission_id
      where e.entry_id = v_cand_entry_id;

      v_entry_found := (
        found
        and v_entry.submission_state = 'SUBMITTED'
        and v_entry.voided_at is null
        and v_entry.deleted_at is null
      );
    end if;

    if v_entry_found and v_entry.intake_confirmation_status = 'CONFIRMED' and v_owner_app_user_id is not null then
      v_expected_project_id := coalesce(v_conv.target_project_id, v_cycle.target_project_id);
      v_advisor_recruiter_id := public.crm__internal_resolve_advisor_hrp_recruiter_id(v_owner_app_user_id);
      v_project_ok := (v_expected_project_id is null or v_entry.project_id = v_expected_project_id);
      v_source_ok := public.crm__internal_entry_matches_advisor_source(v_entry.entry_id, v_owner_app_user_id);
      v_disputed_source_fixed := (
        v_open_dispute.dispute_id is not null
        and v_open_dispute.entry_id = v_entry.entry_id
        and v_source_ok
        and (
          v_project_ok
          or (v_advisor_recruiter_id is not null and v_entry.recruiter_id = v_advisor_recruiter_id)
        )
      );

      select exists (
        select 1
          from public.crm_conversions cx
         where cx.entry_id = v_entry.entry_id
           and cx.status = 'CONFIRMED'
           and (v_conv.conversion_id is null or cx.conversion_id <> v_conv.conversion_id)
      ) into v_other_confirmed_exists;

      if ((v_project_ok and v_source_ok) or v_disputed_source_fixed)
         and (not v_other_confirmed_exists or (v_disputed_source_fixed and v_advisor_recruiter_id is not null and v_entry.recruiter_id = v_advisor_recruiter_id)) then
        v_confirm_ts := coalesce(v_entry.intake_confirmed_at, v_now);
        v_root_worker_id := public.crm__internal_resolve_root_worker_id(v_entry.worker_id);

        if v_other_confirmed_exists then
          update public.crm_conversions cx
             set status = 'REJECTED',
                 entry_id = null,
                 candidate_entry_id = null,
                 reconciled_by_app_user_id = p_app_user_id,
                 reconcile_reason = 'Đã chuyển ghi công do Người tuyển trên hồ sơ NLĐ đã được cập nhật cho chuyên viên khiếu nại',
                 reconciled_at = v_now,
                 version = cx.version + 1
           where cx.entry_id = v_entry.entry_id
             and cx.status = 'CONFIRMED'
             and (v_conv.conversion_id is null or cx.conversion_id <> v_conv.conversion_id);
        end if;

        if v_conv.conversion_id is not null then
          update public.crm_conversions cv
             set status = 'CONFIRMED',
                 worker_id = coalesce(v_root_worker_id, cv.worker_id),
                 entry_id = v_entry.entry_id,
                 candidate_entry_id = null,
                 match_confidence_note = 'Thông tin tiếp nhận và Người tuyển đã được cập nhật khớp',
                 reconciled_by_app_user_id = coalesce(cv.reconciled_by_app_user_id, p_app_user_id),
                 reconcile_reason = coalesce(cv.reconcile_reason, 'Tự động xác nhận sau khi kiểm tra thông tin tiếp nhận đã sửa đúng'),
                 reconciled_at = coalesce(cv.reconciled_at, v_now),
                 confirmed_at = coalesce(cv.confirmed_at, v_confirm_ts),
                 version = cv.version + 1
           where cv.conversion_id = v_conv.conversion_id
           returning * into v_conv;
        end if;

        update public.crm_care_cycles c
           set queue_state = 'CLOSED',
               stage = 'CONVERTED',
               next_action_due_at = null,
               priority_reclaim_due_at = null,
               closed_at = coalesce(c.closed_at, v_confirm_ts),
               close_reason_code = coalesce(c.close_reason_code, 'CONVERTED_SOURCE_FIXED'),
               version = c.version + 1
         where c.care_cycle_id = p_care_cycle_id
         returning * into v_cycle;

        if v_open_dispute.dispute_id is not null then
          update public.crm_attribution_disputes d
             set status = 'APPROVED_FOR_CLAIMANT',
                 conversion_id = coalesce(v_conv.conversion_id, d.conversion_id),
                 qlda_response_status = case when d.qlda_response_status = 'PENDING' then 'HANDLED' else d.qlda_response_status end,
                 resolution_note = 'Tự động xác nhận ghi công do thông tin dự án / Người tuyển đã được sửa đúng',
                 resolved_by_app_user_id = p_app_user_id,
                 resolved_at = v_now,
                 version = d.version + 1
           where d.dispute_id = v_open_dispute.dispute_id;
        end if;

        v_result := pg_catalog.jsonb_build_object(
          'settled', true,
          'outcome', 'CONFIRMED_FOR_ADVISOR',
          'auto_fixed', true,
          'care_cycle_id', p_care_cycle_id,
          'queue_state', 'CLOSED',
          'stage', 'CONVERTED',
          'intake_status', null
        );
      end if;
    end if;

    if v_result is null then
      v_result := pg_catalog.jsonb_build_object(
        'settled', false,
        'outcome', 'STILL_PENDING',
        'auto_fixed', false,
        'care_cycle_id', p_care_cycle_id,
        'queue_state', v_cycle.queue_state,
        'stage', v_cycle.stage,
        'intake_status', public.crm__internal_build_cycle_intake_status(p_care_cycle_id)
      );
    end if;
  end if;

  if p_idempotency_key is not null then
    return public.crm__internal_idem_save(v_scope, v_op, p_idempotency_key, v_hash, v_result);
  end if;

  return v_result || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;

revoke all on function public.crm_recheck_cycle_dispute_status_v1(uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_recheck_cycle_dispute_status_v1(uuid, uuid, uuid, text)
  to service_role;

-- 4B. crm_respond_qlda_attribution_dispute_v1 (6 args, VOLATILE):
--     Synchronous QLDA actions on '/direct-entry/workers?tab=crm-handoff':
--       - p_decision = 'HANDLED': QLDA confirms handling / accepts claimant's attribution,
--         auto-syncs direct_entries.recruiter_id via crm__internal_sync_entry_recruiter_on_approval,
--         confirms conversion + closes care cycle + marks dispute APPROVED_FOR_CLAIMANT,
--         and notifies CRM claimant.
--       - p_decision = 'DECLINED': QLDA declines to change entry (requires note 3..1000 chars),
--         records qlda_response_status = 'DECLINED', keeps dispute OPEN for final arbitration,
--         and notifies delegated dispute resolvers + CRM claimant.
create or replace function public.crm_respond_qlda_attribution_dispute_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_dispute_id uuid,
  p_decision text,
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
  v_user public.direct_entry_app_users%rowtype;
  v_auth_date date := public.direct_entry_authorization_date();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_scope text := 'user:' || p_app_user_id::text;
  v_op text := 'RESPOND_QLDA_ATTRIBUTION_DISPUTE';
  v_decision text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_decision, '')));
  v_raw_note text := nullif(pg_catalog.btrim(p_note), '');
  v_effective_note text;
  v_is_global_admin boolean := false;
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
  v_claimant_person_id uuid := null;
  v_qlda_name text := null;
  v_policy public.crm_policy_settings%rowtype;
  v_confirm_ts timestamptz;
  v_protection_expires timestamptz;
  v_clean_name text;
  v_name_folded text;
  v_rec_sync jsonb := '{"updated":false}'::jsonb;
  v_rec_synced boolean := false;
  v_has_explicit_resolvers boolean := false;
  v_resolver_id uuid;
  v_dispute_deep_link text;
  v_hash text;
  v_replayed jsonb;
  v_result jsonb;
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

  if not v_user.enabled
     or public.direct_entry_authz__internal_is_external_account(p_app_user_id)
     or public.crm__internal_is_bod_viewer_only(p_app_user_id) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if p_dispute_id is null or v_decision not in ('HANDLED', 'DECLINED') then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_raw_note is not null and v_raw_note ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
  end if;

  if v_decision = 'DECLINED' then
    if v_raw_note is null or pg_catalog.char_length(v_raw_note) not between 3 and 1000 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    v_effective_note := v_raw_note;
  else
    if v_raw_note is not null and pg_catalog.char_length(v_raw_note) > 1000 then
      raise exception 'CRM_VALIDATION_ERROR' using errcode = 'PT400';
    end if;
    v_effective_note := coalesce(
      v_raw_note,
      'QLDA xác nhận đã xử lý và cập nhật nguồn tuyển cho chuyên viên CRM'
    );
  end if;

  v_hash := public.crm__internal_hash_json(
    pg_catalog.jsonb_build_object(
      'dispute_id', p_dispute_id,
      'decision', v_decision,
      'note', v_raw_note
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

  if not found then
    raise exception 'DISPUTE_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_is_global_admin :=
    public.crm__internal_is_full_admin(p_app_user_id)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null);

  if not public.crm__internal_is_qlda_for_entry(p_app_user_id, v_pre_dispute.entry_id, v_auth_date) then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if not v_is_global_admin and p_app_user_id = v_pre_dispute.claimant_app_user_id then
    raise exception 'CRM_FORBIDDEN' using errcode = 'PT403';
  end if;

  if v_decision = 'HANDLED' then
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
  v_qlda_name := coalesce(public.crm__internal_resolve_user_display_name(p_app_user_id), 'QLDA');

  if v_decision = 'DECLINED' then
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
    if v_dispute.qlda_response_status <> 'PENDING' then
      raise exception 'DISPUTE_QLDA_ALREADY_RESPONDED' using errcode = 'PT409';
    end if;

    update public.crm_attribution_disputes d
       set qlda_response_status = 'DECLINED',
           qlda_response_note = v_effective_note,
           qlda_responded_by_app_user_id = p_app_user_id,
           qlda_responded_at = v_now,
           version = d.version + 1
     where d.dispute_id = p_dispute_id
     returning * into v_dispute;

    v_dispute_deep_link := '/crm/leads?open_dispute=1&dispute_id=' || v_dispute.dispute_id::text;

    -- Escalate to delegated dispute resolvers / CRM managers
    select exists (
      select 1
        from public.direct_entry_app_users u0
       where u0.enabled = true
         and u0.app_user_id <> p_app_user_id
         and u0.app_user_id <> v_dispute.claimant_app_user_id
         and public.crm__internal_user_has_explicit_dispute_or_manage_role(u0.app_user_id)
    ) into v_has_explicit_resolvers;

    for v_resolver_id in
      select u.app_user_id
        from public.direct_entry_app_users u
       where u.enabled = true
         and u.app_user_id <> p_app_user_id
         and u.app_user_id <> v_dispute.claimant_app_user_id
         and (
           case
             when v_has_explicit_resolvers
               then public.crm__internal_user_has_explicit_dispute_or_manage_role(u.app_user_id)
             else public.crm__internal_user_can_resolve_disputes(u.app_user_id)
           end
         )
       order by u.app_user_id asc
    loop
      insert into public.crm_notifications (
        recipient_app_user_id, kind, event_key,
        care_cycle_id, dispute_id, project_id,
        title, body, deep_link_path
      ) values (
        v_resolver_id,
        'ATTRIBUTION_DISPUTE_OPENED',
        'dispute:qlda_declined:' || v_dispute.dispute_id::text,
        v_dispute.care_cycle_id,
        v_dispute.dispute_id,
        v_entry.project_id,
        pg_catalog.left('QLDA từ chối xử lý khiếu nại — cần phán quyết: ' || v_entry_worker_name || ' (' || coalesce(v_entry.wp_worker_code, v_entry.employee_code) || ')', 300),
        pg_catalog.left(
          v_qlda_name || ' đã từ chối chỉnh sửa đợt làm việc ' || v_entry.employee_code
          || ' (' || v_entry_worker_name || ' — ' || coalesce(v_entry.project_name, v_entry.project_id)
          || '). Phản hồi QLDA: ' || pg_catalog.left(v_effective_note, 300),
          2000
        ),
        '/crm/management?tab=reconcile'
      )
      on conflict (recipient_app_user_id, event_key) do update
        set title = excluded.title,
            body = excluded.body,
            read_at = null;
    end loop;

    -- Notify CRM claimant that QLDA declined and the dispute was escalated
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
        'ATTRIBUTION_DISPUTE_OPENED',
        'dispute:qlda_declined:claimant:' || v_dispute.dispute_id::text,
        v_dispute.care_cycle_id,
        v_dispute.dispute_id,
        v_entry.project_id,
        pg_catalog.left('QLDA từ chối xử lý khiếu nại: ' || v_entry_worker_name || ' (' || coalesce(v_entry.wp_worker_code, v_entry.employee_code) || ')', 300),
        pg_catalog.left(
          v_qlda_name || ' từ chối điều chỉnh đợt làm việc ' || v_entry.employee_code
          || ' (' || v_entry_worker_name || ') — khiếu nại đang chờ người có thẩm quyền phán quyết. Lý do QLDA: '
          || pg_catalog.left(v_effective_note, 300),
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
  else
    -- HANDLED: QLDA accepts claimant's attribution
    if v_entry.submission_state <> 'SUBMITTED' or v_entry.voided_at is not null or v_entry.deleted_at is not null then
      raise exception 'ENTRY_NOT_ELIGIBLE' using errcode = 'PT409';
    end if;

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
    if v_dispute.qlda_response_status <> 'PENDING' then
      raise exception 'DISPUTE_QLDA_ALREADY_RESPONDED' using errcode = 'PT409';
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
             match_confidence_note = 'QLDA xác nhận xử lý theo khiếu nại ghi công',
             reconciled_by_app_user_id = p_app_user_id,
             reconcile_reason = pg_catalog.left(v_effective_note, 1000),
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
               reconcile_reason = pg_catalog.left('QLDA chuyển ghi công theo khiếu nại: ' || v_effective_note, 1000),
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
        select c.* into v_target_cycle from public.crm_care_cycles c where c.care_cycle_id = v_dispute.care_cycle_id;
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
          select ct.contact_id into v_target_contact_id from public.crm_contacts ct where ct.worker_id = v_root_worker_id limit 1;
        end if;
        if v_target_contact_id is null and v_entry_phone is not null then
          select cp.contact_id into v_target_contact_id
            from public.crm_contact_phones cp
           where cp.phone_normalized = v_entry_phone and cp.active = true
           order by cp.is_primary desc, cp.created_at asc limit 1;
        end if;
        if v_target_contact_id is null then
          v_clean_name := pg_catalog.left(
            coalesce(nullif(pg_catalog.btrim(pg_catalog.regexp_replace(v_entry_worker_name, '[\x00-\x1F\x7F]+', ' ', 'g')), ''), v_entry.employee_code),
            160
          );
          v_name_folded := coalesce(nullif(public.crm__internal_fold_vietnamese(v_clean_name), ''), pg_catalog.lower(v_clean_name));

          insert into public.crm_contacts (full_name, full_name_norm, full_name_folded, worker_id)
          values (v_clean_name, pg_catalog.lower(v_clean_name), v_name_folded, v_root_worker_id)
          returning contact_id into v_target_contact_id;

          if v_entry_phone is not null then
            insert into public.crm_contact_phones (contact_id, phone_normalized, is_primary, is_shared_phone, active)
            values (v_target_contact_id, v_entry_phone, true, false, true)
            on conflict (contact_id, phone_normalized) do nothing;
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
               match_confidence_note = 'QLDA xác nhận xử lý theo khiếu nại ghi công',
               reconciled_by_app_user_id = p_app_user_id,
               reconcile_reason = pg_catalog.left(v_effective_note, 1000),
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
          'QLDA xác nhận xử lý theo khiếu nại ghi công', p_app_user_id, pg_catalog.left(v_effective_note, 1000),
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
               then coalesce(cv.reconcile_reason, 'Đã khép lại theo xác nhận xử lý khiếu nại của QLDA')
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
           qlda_response_status = 'HANDLED',
           qlda_response_note = v_effective_note,
           qlda_responded_by_app_user_id = p_app_user_id,
           qlda_responded_at = v_now,
           resolution_note = pg_catalog.left('QLDA xác nhận đã xử lý: ' || v_effective_note, 1500),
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
      v_effective_note
    );
    v_rec_synced := coalesce((v_rec_sync->>'updated')::boolean, false);

    v_dispute_deep_link := '/crm/leads?open_dispute=1&dispute_id=' || v_dispute.dispute_id::text;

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
        pg_catalog.left('QLDA đã xử lý khiếu nại ghi công: ' || v_entry_worker_name || ' (' || coalesce(v_entry.wp_worker_code, v_entry.employee_code) || ')', 300),
        pg_catalog.left(
          v_qlda_name
          || case
               when v_rec_synced then ' đã xác nhận xử lý và chuyển nguồn tuyển sang bạn cho NLĐ '
               else ' đã xác nhận xử lý ghi công cho bạn đối với NLĐ '
             end
          || v_entry_worker_name
          || case when v_entry.wp_worker_code is not null then ' (' || v_entry.wp_worker_code || ' · ' || v_entry.employee_code || ')' else ' (' || v_entry.employee_code || ')' end
          || ' tại ' || coalesce(v_entry.project_name, v_entry.project_id)
          || '. Ghi chú: ' || v_effective_note,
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
  end if;

  v_result := pg_catalog.jsonb_build_object(
    'dispute_id', v_dispute.dispute_id,
    'entry_id', v_dispute.entry_id,
    'care_cycle_id', v_dispute.care_cycle_id,
    'conversion_id', v_dispute.conversion_id,
    'status', v_dispute.status,
    'qlda_response_status', v_dispute.qlda_response_status,
    'qlda_response_note', v_dispute.qlda_response_note,
    'qlda_responded_by_app_user_id', v_dispute.qlda_responded_by_app_user_id,
    'qlda_responded_at', public.crm__internal_iso_utc(v_dispute.qlda_responded_at),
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

revoke all on function public.crm_respond_qlda_attribution_dispute_v1(uuid, uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_respond_qlda_attribution_dispute_v1(uuid, uuid, uuid, text, text, text)
  to service_role;

-- =============================================================================
-- SECTION 5: Strict Security, Overload & ACL Postcheck
-- =============================================================================

do $postcheck$
declare
  v_target_owner_oid oid;
  v_target_owner text;
  v_can_set_owner boolean := false;
  v_overload_names text;
  v_actual_public_crm_rpc_count integer;
  v_sig text;
  v_oid oid;
  v_rec record;
  v_touched_public_rpcs text[] := array[
    'public.crm_resolve_actor_access(uuid, uuid)',
    'public.crm_list_notifications_v1(uuid, uuid, integer)',
    'public.crm_mark_notifications_read_v1(uuid, uuid, uuid[], boolean)',
    'public.crm_create_attribution_dispute_v1(uuid, uuid, uuid, text, uuid, text)',
    'public.crm_list_reconcile_queue_v1(uuid, uuid, text, integer, integer)',
    'public.crm_list_attribution_disputes_v1(uuid, uuid, text, integer, integer)',
    'public.crm_resolve_attribution_dispute_v1(uuid, uuid, uuid, integer, text, text, text)',
    'public.crm_resolve_reconcile_conversion_v1(uuid, uuid, uuid, integer, text, text, uuid, text)',
    'public.crm_list_pm_pending_handoffs_v1(uuid, uuid, text)',
    'public.crm_recheck_cycle_dispute_status_v1(uuid, uuid, uuid, text)',
    'public.crm_respond_qlda_attribution_dispute_v1(uuid, uuid, uuid, text, text, text)'
  ];
begin
  select c.relowner, r.rolname
    into v_target_owner_oid, v_target_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_target_owner_oid is null or v_target_owner is null then
    raise exception 'CRM Dispute QLDA & Resolver postcheck failed: public.direct_entries owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'SET');

  select pg_catalog.string_agg(ov.proname, ', ' order by ov.proname)
    into v_overload_names
    from (
      select p.proname
        from pg_catalog.pg_proc p
        join pg_catalog.pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and p.proname like 'crm\_%' escape '\'
       group by p.proname
      having pg_catalog.count(*) > 1
    ) ov;

  if v_overload_names is not null then
    raise exception 'CRM Dispute QLDA & Resolver postcheck failed: PGRST203 overloads detected on %', v_overload_names using errcode = '55000';
  end if;

  select pg_catalog.count(*)::integer
    into v_actual_public_crm_rpc_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname like 'crm\_%' escape '\'
     and p.proname not like 'crm\_\_internal\_%' escape '\';

  if v_actual_public_crm_rpc_count < 61 then
    raise exception 'CRM Dispute QLDA & Resolver postcheck failed: expected at least 61 public crm_* RPCs, found %',
      v_actual_public_crm_rpc_count
      using errcode = '55000';
  end if;

  foreach v_sig in array v_touched_public_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'CRM Dispute QLDA & Resolver postcheck failed: missing RPC %', v_sig using errcode = '55000';
    end if;

    select p.proowner, p.prosecdef, p.provolatile::text as provolatile, p.proconfig, p.proacl
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_target_owner);
      select p.proowner, p.prosecdef, p.provolatile::text as provolatile, p.proconfig, p.proacl
        into v_rec
        from pg_catalog.pg_proc p
       where p.oid = v_oid;
    end if;

    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      raise exception 'CRM Dispute QLDA & Resolver postcheck failed: owner mismatch on %', v_sig using errcode = '55000';
    end if;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'CRM Dispute QLDA & Resolver postcheck failed: SECURITY DEFINER / search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or exists (
         select 1
           from pg_catalog.aclexplode(coalesce(v_rec.proacl, pg_catalog.acldefault('f', v_rec.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
       ) then
      raise exception 'CRM Dispute QLDA & Resolver postcheck failed: EXECUTE ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;

  for v_rec in
    select p.oid, p.oid::pg_catalog.regprocedure::text as sig, p.proowner, p.prosecdef, p.proconfig, p.proacl
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname like 'crm\_\_internal\_%' escape '\'
     order by p.oid::pg_catalog.regprocedure::text asc
  loop
    if v_can_set_owner and v_rec.proowner is distinct from v_target_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_rec.sig, v_target_owner);
      select p.proowner, p.proacl
        into v_rec.proowner, v_rec.proacl
        from pg_catalog.pg_proc p
       where p.oid = v_rec.oid;
    end if;

    if v_rec.prosecdef
       and not (
         'search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))
         or 'search_path=pg_catalog' = any(coalesce(v_rec.proconfig, array[]::text[]))
       ) then
      raise exception 'CRM Dispute QLDA & Resolver postcheck failed: unsafe search_path on internal %', v_rec.sig using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('service_role', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_rec.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_rec.oid, 'EXECUTE')
       or exists (
         select 1
           from pg_catalog.aclexplode(coalesce(v_rec.proacl, pg_catalog.acldefault('f', v_rec.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
       ) then
      raise exception 'CRM Dispute QLDA & Resolver postcheck failed: internal function % has non-zero EXECUTE grant', v_rec.sig using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;
