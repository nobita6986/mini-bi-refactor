-- =============================================================================
-- Migration #411: Project Payroll Schedule, Project-Scoped Workday Batches,
--                 Project Cycle Instances & Worker Workday Check Flow (PR 1)
--
-- Forward-only additive migration:
--   1. Extends public.direct_entry_projects with 6 schedule columns + ordering
--      CHECK constraint; updates direct_entry_project_snapshot,
--      project_hub__internal_resolve_permissions, project_hub_create_project_v1,
--      project_hub_update_profile_v1, project_hub_get_project_detail_v1,
--      project_hub_list_projects_v1, project_hub_list_timeline_v1; adds
--      dedicated project_hub_update_payroll_schedule_v1.
--   2. Extends public.payroll_import_batches with scope_project_id,
--      check_opened_at, check_deadline_at, workday_finalized_at,
--      workday_finalized_by_app_user_id; replaces unique(period_id, revision)
--      with 2 partial unique indexes (company-wide null vs project-scoped);
--      updates workday_payroll__internal_resolve_actor_scope and batch/row RPCs
--      for PROJECT_ACCOUNTANT isolation + cross-project row rejection; adds
--      workday_payroll_finalize_workday_v1 & workday_payroll_list_project_cycles_v1.
--   3. Creates 2 Group B tables (FORCE RLS, 0 client policies, REVOKE ALL):
--      - public.project_payroll_cycle_instances
--      - public.worker_workday_confirmations
--   4. Adds Worker Portal zero-PII RPCs:
--      - public.worker_portal_list_workday_checks_v1
--      - public.worker_portal_confirm_workday_v1
--      and updates worker_portal_create_dispute_v1 to sync DISPUTED state.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Extend public.direct_entry_projects (+6 schedule columns)
-- =============================================================================

alter table public.direct_entry_projects
  add column if not exists workday_cutoff_day smallint null,
  add column if not exists workday_check_window_days smallint null,
  add column if not exists payroll_publish_day smallint null,
  add column if not exists payroll_publish_month_offset smallint not null default 1,
  add column if not exists payroll_payout_day smallint null,
  add column if not exists payroll_payout_month_offset smallint not null default 1;

alter table public.direct_entry_projects
  drop constraint if exists direct_entry_projects_workday_cutoff_day_chk,
  drop constraint if exists direct_entry_projects_workday_check_window_days_chk,
  drop constraint if exists direct_entry_projects_payroll_publish_day_chk,
  drop constraint if exists direct_entry_projects_payroll_publish_month_offset_chk,
  drop constraint if exists direct_entry_projects_payroll_payout_day_chk,
  drop constraint if exists direct_entry_projects_payroll_payout_month_offset_chk,
  drop constraint if exists direct_entry_projects_payroll_schedule_order_chk;

alter table public.direct_entry_projects
  add constraint direct_entry_projects_workday_cutoff_day_chk
    check (workday_cutoff_day is null or workday_cutoff_day between 1 and 31),
  add constraint direct_entry_projects_workday_check_window_days_chk
    check (workday_check_window_days is null or workday_check_window_days between 1 and 15),
  add constraint direct_entry_projects_payroll_publish_day_chk
    check (payroll_publish_day is null or payroll_publish_day between 1 and 31),
  add constraint direct_entry_projects_payroll_publish_month_offset_chk
    check (payroll_publish_month_offset in (0, 1)),
  add constraint direct_entry_projects_payroll_payout_day_chk
    check (payroll_payout_day is null or payroll_payout_day between 1 and 31),
  add constraint direct_entry_projects_payroll_payout_month_offset_chk
    check (payroll_payout_month_offset in (0, 1)),
  add constraint direct_entry_projects_payroll_schedule_order_chk
    check (
      payroll_publish_day is null
      or payroll_payout_day is null
      or (payroll_payout_month_offset * 31 + payroll_payout_day)
         >= (payroll_publish_month_offset * 31 + payroll_publish_day)
    );

create or replace function public.direct_entry_project_snapshot(
  p_project public.direct_entry_projects
)
returns jsonb
language sql
immutable
security definer
set search_path = pg_catalog, public
as $$
  select jsonb_build_object(
    'project_id', p_project.project_id,
    'display_name', p_project.display_name,
    'active', p_project.active,
    'version', p_project.version,
    'lifecycle_status', p_project.lifecycle_status,
    'priority_level', p_project.priority_level,
    'customer_name', p_project.customer_name,
    'manufacturing_industry', p_project.manufacturing_industry,
    'default_province_id', p_project.default_province_id,
    'default_industrial_park_id', p_project.default_industrial_park_id,
    'rehire_policy', p_project.rehire_policy,
    'rehire_cooldown_days', p_project.rehire_cooldown_days,
    'operational_notes', p_project.operational_notes,
    'workday_cutoff_day', p_project.workday_cutoff_day,
    'workday_check_window_days', p_project.workday_check_window_days,
    'payroll_publish_day', p_project.payroll_publish_day,
    'payroll_publish_month_offset', p_project.payroll_publish_month_offset,
    'payroll_payout_day', p_project.payroll_payout_day,
    'payroll_payout_month_offset', p_project.payroll_payout_month_offset,
    'location', case
      when p_project.location_latitude is not null and p_project.location_longitude is not null then
        jsonb_build_object(
          'address', p_project.location_address,
          'latitude', p_project.location_latitude::double precision,
          'longitude', p_project.location_longitude::double precision,
          'radius_meters', p_project.location_radius_meters,
          'confirmed_at', p_project.location_confirmed_at,
          'confirmed_by_user_id', p_project.location_confirmed_by_user_id
        )
      else null
    end
  );
$$;

revoke all on function public.direct_entry_project_snapshot(public.direct_entry_projects)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Extend public.payroll_import_batches (Project-Scoped Isolation)
-- =============================================================================

alter table public.payroll_import_batches
  add column if not exists scope_project_id text null
    references public.direct_entry_projects(project_id) on delete restrict,
  add column if not exists check_opened_at timestamptz null,
  add column if not exists check_deadline_at timestamptz null,
  add column if not exists workday_finalized_at timestamptz null,
  add column if not exists workday_finalized_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict;

alter table public.payroll_import_batches
  drop constraint if exists payroll_import_batches_period_rev_uniq;

create unique index if not exists payroll_import_batches_company_period_rev_uidx
  on public.payroll_import_batches (period_id, revision)
  where scope_project_id is null;

create unique index if not exists payroll_import_batches_project_period_rev_uidx
  on public.payroll_import_batches (period_id, scope_project_id, revision)
  where scope_project_id is not null;

create index if not exists payroll_import_batches_period_scope_status_idx
  on public.payroll_import_batches (period_id, scope_project_id, status, revision desc);

-- =============================================================================
-- SECTION 3: 2 New Group B Tables (FORCE RLS, 0 Client Policies, REVOKE ALL)
-- =============================================================================

create table if not exists public.project_payroll_cycle_instances (
  cycle_id uuid primary key default gen_random_uuid(),
  period_id uuid not null
    references public.workday_recon_periods(period_id) on delete restrict,
  project_id text not null
    references public.direct_entry_projects(project_id) on delete restrict,
  cutoff_due_date date null,
  check_deadline_at timestamptz null,
  payslip_due_date date null,
  payout_due_date date null,
  assigned_accountant_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  cycle_status text not null default 'NOT_STARTED'
    constraint project_payroll_cycle_instances_status_chk
    check (cycle_status in ('NOT_STARTED', 'WORKDAY_CHECKING', 'WORKDAY_FINALIZED', 'PAYSLIP_PUBLISHED', 'PAID')),
  workday_published_at timestamptz null,
  workday_finalized_at timestamptz null,
  payslip_published_at timestamptz null,
  payroll_paid_at timestamptz null,
  latest_workday_batch_id uuid null
    references public.payroll_import_batches(batch_id) on delete restrict,
  latest_payslip_batch_id uuid null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint project_payroll_cycle_instances_period_project_uniq unique (period_id, project_id)
);

create index if not exists project_payroll_cycle_instances_period_status_idx
  on public.project_payroll_cycle_instances (period_id, cycle_status, project_id);

create index if not exists project_payroll_cycle_instances_project_updated_idx
  on public.project_payroll_cycle_instances (project_id, updated_at desc);

alter table public.project_payroll_cycle_instances enable row level security;
alter table public.project_payroll_cycle_instances force row level security;
revoke all on table public.project_payroll_cycle_instances from public, anon, authenticated, service_role;

create table if not exists public.worker_workday_confirmations (
  confirmation_id uuid primary key default gen_random_uuid(),
  row_id uuid not null unique
    references public.payroll_import_rows(row_id) on delete cascade,
  period_id uuid not null
    references public.workday_recon_periods(period_id) on delete restrict,
  project_id text not null
    references public.direct_entry_projects(project_id) on delete restrict,
  worker_id uuid not null
    references public.worker_profiles(worker_id) on delete restrict,
  confirmation_state text not null
    constraint worker_workday_confirmations_state_chk
    check (confirmation_state in ('CONFIRMED_BY_WORKER', 'DISPUTED', 'AUTO_CONFIRMED')),
  confirmed_at timestamptz not null default pg_catalog.clock_timestamp(),
  confirmed_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  dispute_request_id uuid null
    references public.approval_requests(request_id) on delete set null,
  worker_note text null
    constraint worker_workday_confirmations_note_chk
    check (worker_note is null or pg_catalog.length(worker_note) <= 1000),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index if not exists worker_workday_confirmations_period_proj_state_idx
  on public.worker_workday_confirmations (period_id, project_id, confirmation_state);

create index if not exists worker_workday_confirmations_worker_period_idx
  on public.worker_workday_confirmations (worker_id, period_id);

alter table public.worker_workday_confirmations enable row level security;
alter table public.worker_workday_confirmations force row level security;
revoke all on table public.worker_workday_confirmations from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 4: Internal Helpers (0 EXECUTE Grants)
-- =============================================================================

create or replace function public.project_hub__internal_payroll_schedule_authority(
  p_app_user_id uuid,
  p_project_id text default null
)
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := public.direct_entry_authorization_date();
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
begin
  if p_app_user_id is null then
    return null;
  end if;

  if public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null) then
    return 'entry_admin';
  end if;

  if public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'catalog_master_manage', 'ALL', null) then
    return 'catalog_master_manage';
  end if;

  if public.direct_entry_authz__internal_group_has_module_role(p_app_user_id, 'approvals', 'APPROVAL_BOD_APPROVER')
     or public.org_department__internal_has_active_membership(p_app_user_id, 'MANAGEMENT_BOD', v_today_vn) then
    return 'bod_approver';
  end if;

  if public.direct_entry_authz__internal_group_has_module_role(p_app_user_id, 'approvals', 'APPROVAL_FINANCE_REVIEWER') then
    return 'approval_finance_reviewer';
  end if;

  if v_project_id is not null and exists (
    select 1
      from public.vendor_finance_project_accountants pa
     where pa.project_id = v_project_id
       and pa.accountant_user_id = p_app_user_id
       and pa.valid_from <= v_today_vn
       and (pa.valid_to is null or pa.valid_to > v_today_vn)
       and (pa.valid_to is null or pa.valid_to > pa.valid_from)
  ) then
    return 'project_accountant';
  end if;

  return null;
end;
$function$;

revoke all on function public.project_hub__internal_payroll_schedule_authority(uuid, text)
  from public, anon, authenticated, service_role;

create or replace function public.project_hub__internal_resolve_permissions(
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
  v_today_vn date := public.direct_entry_authorization_date();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_is_entry_admin boolean := false;
  v_can_edit_master boolean := false;
  v_is_effective_pm boolean := false;
  v_can_edit_gps boolean := false;
  v_op_authority text := null;
  v_tl_team_id uuid := null;
  v_can_manage_pms boolean := false;
  v_can_manage_team_scopes boolean := false;
  v_vfin_auth jsonb := '{}'::jsonb;
  v_can_manage_accountants boolean := false;
  v_has_crm_bod_viewer boolean := false;
  v_tl_has_project_scope boolean := false;
  v_can_view_workforce_stats boolean := false;
  v_can_view_finance_summary boolean := false;
  v_has_active_park boolean := false;
  v_has_active_labor_type boolean := false;
  v_can_create_recruitment_brief boolean := false;
  v_can_edit_payroll_schedule boolean := false;
begin
  v_is_entry_admin := public.direct_entry_authz__internal_has_paired_capability(
    p_app_user_id, 'entry_admin', 'ALL', null
  );
  v_can_edit_master := v_is_entry_admin
    or public.direct_entry_authz__internal_has_paired_capability(
      p_app_user_id, 'catalog_master_manage', 'ALL', null
    );

  if v_project_id is not null then
    v_is_effective_pm := public.salary_advance__internal_is_effective_project_manager(
      p_app_user_id, v_project_id, v_today_vn
    );
  end if;
  v_can_edit_gps := v_can_edit_master or v_is_effective_pm;

  begin
    select a.authority, a.team_id
      into v_op_authority, v_tl_team_id
      from public.direct_entry_assert_project_operation_authority(
        p_auth_subject, p_app_user_id
      ) a;
  exception
    when sqlstate '42501' then
      v_op_authority := null;
      v_tl_team_id := null;
  end;

  if v_op_authority is not null and v_op_authority <> 'team_manager_assign' then
    v_can_manage_pms := true;
  elsif v_op_authority = 'team_manager_assign' and v_project_id is not null and v_tl_team_id is not null then
    v_can_manage_pms := public.direct_entry_project_team_scope_effective(v_project_id, v_tl_team_id);
  else
    v_can_manage_pms := false;
  end if;

  v_can_manage_team_scopes := v_is_entry_admin;

  v_vfin_auth := public.vendor_finance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  v_can_manage_accountants := coalesce((v_vfin_auth->>'can_manage_project_assignments')::boolean, false);

  if v_tl_team_id is null then
    begin
      v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
        p_auth_subject, p_app_user_id, null
      );
    exception
      when sqlstate '42501' then
        v_tl_team_id := null;
    end;
  end if;

  if v_project_id is not null and v_tl_team_id is not null then
    select exists (
             select 1
               from public.direct_entry_project_team_scopes s
               join public.direct_entry_projects p
                 on p.project_id = s.project_id
               join public.teams t
                 on t.team_id = s.team_id
                and t.active = true
              where s.project_id = v_project_id
                and s.team_id = v_tl_team_id
                and s.valid_to is null
                and s.revoked_at is null
                and s.valid_from <= v_today_vn
                and (
                  (p.active = true and s.is_current = true)
                  or p.lifecycle_status = 'PREPARING'
                )
           )
      into v_tl_has_project_scope;
  end if;

  select exists (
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
              and mr.started_at <= v_now
            where m.app_user_id = p_app_user_id
              and m.ended_at is null
              and m.started_at <= v_now
         )
    into v_has_crm_bod_viewer;

  v_can_view_workforce_stats := v_can_edit_master
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'report_view', 'ALL', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_privileged_edit', 'ALL', null)
    or v_has_crm_bod_viewer
    or (v_project_id is not null and (v_is_effective_pm or v_tl_has_project_scope));

  v_can_view_finance_summary := (
    coalesce(v_vfin_auth->>'visibility_scope', 'NONE') = 'ALL'
    or (
      v_project_id is not null
      and coalesce(v_vfin_auth->>'visibility_scope', 'NONE') = 'PROJECT_SCOPED'
      and exists (
        select 1
          from public.vendor_finance_project_accountants pa
         where pa.project_id = v_project_id
           and pa.accountant_user_id = p_app_user_id
           and pa.valid_from <= v_today_vn
           and (pa.valid_to is null or pa.valid_to > v_today_vn)
           and (pa.valid_to is null or pa.valid_to > pa.valid_from)
      )
    )
  );

  select exists (
           select 1
             from public.industrial_parks ip
             join public.administrative_provinces prov
               on prov.province_id = ip.province_id
            where ip.active = true
              and prov.active = true
         )
    into v_has_active_park;

  select exists (
           select 1
             from public.direct_entry_labor_types lt
            where lt.active = true
         )
    into v_has_active_labor_type;

  if v_has_active_park and v_has_active_labor_type then
    if v_project_id is not null then
      select exists (
               select 1
                 from public.direct_entry_projects p
                where p.project_id = v_project_id
                  and p.active = true
                  and public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, p.project_id)
             )
        into v_can_create_recruitment_brief;
    else
      select exists (
               select 1
                 from public.direct_entry_projects p
                where p.active = true
                  and public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, p.project_id)
             )
        into v_can_create_recruitment_brief;
    end if;
  end if;

  v_can_edit_payroll_schedule := (
    public.project_hub__internal_payroll_schedule_authority(p_app_user_id, v_project_id) is not null
  );

  return pg_catalog.jsonb_build_object(
    'can_create_project', v_can_edit_master,
    'can_edit_master', v_can_edit_master,
    'can_edit_gps', v_can_edit_gps,
    'can_manage_pms', v_can_manage_pms,
    'can_manage_team_scopes', v_can_manage_team_scopes,
    'can_manage_accountants', v_can_manage_accountants,
    'can_view_workforce_stats', v_can_view_workforce_stats,
    'can_view_finance_summary', v_can_view_finance_summary,
    'can_create_recruitment_brief', v_can_create_recruitment_brief,
    'can_manage_media', (v_can_edit_master or v_is_effective_pm or v_tl_has_project_scope),
    'can_edit_payroll_schedule', v_can_edit_payroll_schedule
  );
end;
$function$;

revoke all on function public.project_hub__internal_resolve_permissions(uuid, uuid, text)
  from public, anon, authenticated, service_role;

create or replace function public.workday_payroll__internal_resolve_calendar_date(
  p_period_month date,
  p_day smallint,
  p_month_offset smallint default 0
)
returns date
language plpgsql
immutable
set search_path = pg_catalog
as $function$
declare
  v_target_month date;
  v_last_day integer;
  v_clamped_day integer;
begin
  if p_period_month is null or p_day is null then
    return null;
  end if;

  v_target_month := (
    pg_catalog.date_trunc('month', p_period_month::timestamp)
    + pg_catalog.make_interval(months => coalesce(p_month_offset, 0)::integer)
  )::date;

  v_last_day := pg_catalog.date_part(
    'day', ((v_target_month + interval '1 month') - interval '1 day')
  )::integer;

  v_clamped_day := least(greatest(p_day::integer, 1), v_last_day);

  return (v_target_month + (v_clamped_day - 1))::date;
end;
$function$;

revoke all on function public.workday_payroll__internal_resolve_calendar_date(date, smallint, smallint)
  from public, anon, authenticated, service_role;

create or replace function public.workday_payroll__internal_resolve_actor_scope(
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
  v_access jsonb;
  v_sa_auth jsonb;
  v_is_full_admin boolean := false;
  v_is_finance boolean := false;
  v_is_bod boolean := false;
  v_is_config boolean := false;
  v_is_auditor boolean := false;
  v_can_manage boolean := false;
  v_can_read_all boolean := false;
  v_pm_ids text[] := array[]::text[];
  v_acct_ids text[] := array[]::text[];
  v_recruited_ids text[] := array[]::text[];
  v_allowed_ids text[] := array[]::text[];
  v_manageable_ids text[] := array[]::text[];
  v_can_manage_scoped boolean := false;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);
  v_access := public.approval__internal_actor_access(v_user.app_user_id);
  v_sa_auth := public.salary_advance__internal_resolve_authority(v_user.auth_subject, v_user.app_user_id);

  v_is_full_admin := coalesce((v_access->>'is_full_admin')::boolean, false);
  v_is_finance := coalesce((v_access->>'is_finance_reviewer')::boolean, false);
  v_is_bod := coalesce((v_access->>'is_bod_approver')::boolean, false);
  v_is_config := coalesce((v_access->>'is_config_admin')::boolean, false);
  v_is_auditor := coalesce((v_access->>'is_auditor')::boolean, false)
    or public.direct_entry_authz__internal_group_has_module_role(v_user.app_user_id, 'vendor_finance', 'GLOBAL_VIEWER')
    or public.direct_entry_authz__internal_group_has_module_role(v_user.app_user_id, 'vendor_finance', 'GLOBAL_RECONCILER');

  v_can_manage := v_is_full_admin or v_is_finance or v_is_bod or v_is_config;
  v_can_read_all := v_can_manage or v_is_auditor;

  v_pm_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_sa_auth->'managed_project_ids')), array[]::text[]);
  v_acct_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_sa_auth->'accountant_project_ids')), array[]::text[]);

  select coalesce(array(
    select distinct e.project_id
      from public.direct_entries e
      left join public.direct_entry_app_user_recruiter_links l
        on l.recruiter_id = e.recruiter_id
       and l.verified = true
       and l.is_current = true
     where e.deleted_at is null
       and e.provider_type = 'hrp'
       and (e.created_by_user_id = v_user.app_user_id or l.app_user_id = v_user.app_user_id)
     order by e.project_id asc
  ), array[]::text[])
    into v_recruited_ids;

  select coalesce(array(
    select distinct x
      from pg_catalog.unnest(v_pm_ids || v_acct_ids || v_recruited_ids) as x
     order by x asc
  ), array[]::text[])
    into v_allowed_ids;

  if not v_can_read_all and coalesce(pg_catalog.array_length(v_allowed_ids, 1), 0) = 0 then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  if v_can_manage then
    select coalesce(pg_catalog.array_agg(p.project_id order by p.project_id asc), array[]::text[])
      into v_manageable_ids
      from public.direct_entry_projects p;
  else
    v_manageable_ids := v_acct_ids;
  end if;

  v_can_manage_scoped := v_can_manage or coalesce(pg_catalog.array_length(v_acct_ids, 1), 0) > 0;

  return pg_catalog.jsonb_build_object(
    'app_user_id', v_user.app_user_id,
    'display_name', v_access->>'display_name',
    'employee_code', v_access->>'employee_code',
    'is_full_admin', v_is_full_admin,
    'can_manage_payroll', v_can_manage,
    'can_manage_scoped_payroll', v_can_manage_scoped,
    'can_read_all_projects', v_can_read_all,
    'is_project_scoped_readonly', (not v_can_read_all and not v_can_manage_scoped),
    'managed_project_ids', pg_catalog.to_jsonb(v_pm_ids),
    'accountant_project_ids', pg_catalog.to_jsonb(v_acct_ids),
    'manageable_project_ids', pg_catalog.to_jsonb(v_manageable_ids),
    'recruited_project_ids', pg_catalog.to_jsonb(v_recruited_ids),
    'allowed_project_ids', pg_catalog.to_jsonb(v_allowed_ids)
  );
end;
$function$;

revoke all on function public.workday_payroll__internal_resolve_actor_scope(text, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.workday_payroll__internal_assert_project_manager_or_accountant(
  p_auth_subject text,
  p_app_user_id uuid,
  p_scope_project_id text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope jsonb;
  v_can_manage boolean := false;
  v_acct_ids text[] := array[]::text[];
  v_scope_proj text := nullif(pg_catalog.btrim(coalesce(p_scope_project_id, '')), '');
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_manage := coalesce((v_scope->>'can_manage_payroll')::boolean, false);

  if v_can_manage then
    return v_scope;
  end if;

  if v_scope_proj is null then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  v_acct_ids := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')),
    array[]::text[]
  );

  if not (v_scope_proj = any(v_acct_ids)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  return v_scope;
end;
$function$;

revoke all on function public.workday_payroll__internal_assert_project_manager_or_accountant(text, uuid, text)
  from public, anon, authenticated, service_role;

create or replace function public.workday_payroll__internal_batch_json(
  p_batch public.payroll_import_batches
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select pg_catalog.jsonb_build_object(
    'batch_id', p_batch.batch_id,
    'period_id', p_batch.period_id,
    'scope_project_id', p_batch.scope_project_id,
    'scope_project_name', (
      select prj.display_name
        from public.direct_entry_projects prj
       where prj.project_id = p_batch.scope_project_id
    ),
    'revision', p_batch.revision,
    'file_name', p_batch.file_name,
    'file_sha256', p_batch.file_sha256,
    'file_size_bytes', p_batch.file_size_bytes,
    'schema_version', p_batch.schema_version,
    'status', p_batch.status,
    'is_stale', p_batch.is_stale,
    'summary_json', p_batch.summary_json,
    'uploaded_by_app_user_id', p_batch.uploaded_by_app_user_id,
    'published_by_app_user_id', p_batch.published_by_app_user_id,
    'published_at', public.project_hub__internal_iso_utc(p_batch.published_at),
    'check_opened_at', public.project_hub__internal_iso_utc(p_batch.check_opened_at),
    'check_deadline_at', public.project_hub__internal_iso_utc(p_batch.check_deadline_at),
    'workday_finalized_at', public.project_hub__internal_iso_utc(p_batch.workday_finalized_at),
    'workday_finalized_by_app_user_id', p_batch.workday_finalized_by_app_user_id,
    'rejected_by_app_user_id', p_batch.rejected_by_app_user_id,
    'rejected_at', public.project_hub__internal_iso_utc(p_batch.rejected_at),
    'rejection_reason', p_batch.rejection_reason,
    'created_at', public.project_hub__internal_iso_utc(p_batch.created_at),
    'updated_at', public.project_hub__internal_iso_utc(p_batch.updated_at)
  );
$function$;

revoke all on function public.workday_payroll__internal_batch_json(public.payroll_import_batches)
  from public, anon, authenticated, service_role;

create or replace function public.workday_payroll__internal_upsert_project_cycle(
  p_period_id uuid,
  p_project_id text,
  p_batch_id uuid,
  p_published_at timestamptz,
  p_check_deadline_at timestamptz
)
returns public.project_payroll_cycle_instances
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := public.direct_entry_authorization_date();
  v_period public.workday_recon_periods%rowtype;
  v_project public.direct_entry_projects%rowtype;
  v_period_month date;
  v_cutoff_due date;
  v_payslip_due date;
  v_payout_due date;
  v_acct_info jsonb;
  v_acct_uid uuid := null;
  v_cycle public.project_payroll_cycle_instances%rowtype;
begin
  select p.*
    into v_period
    from public.workday_recon_periods p
   where p.period_id = p_period_id;

  select prj.*
    into v_project
    from public.direct_entry_projects prj
   where prj.project_id = p_project_id;

  if not found then
    raise exception 'WORKDAY_PROJECT_NOT_FOUND' using errcode = '22023';
  end if;

  v_period_month := pg_catalog.to_date(pg_catalog.left(v_period.period_code, 7) || '-01', 'YYYY-MM-DD');
  v_cutoff_due := public.workday_payroll__internal_resolve_calendar_date(
    v_period_month, v_project.workday_cutoff_day, 0::smallint
  );
  v_payslip_due := public.workday_payroll__internal_resolve_calendar_date(
    v_period_month, v_project.payroll_publish_day, v_project.payroll_publish_month_offset
  );
  v_payout_due := public.workday_payroll__internal_resolve_calendar_date(
    v_period_month, v_project.payroll_payout_day, v_project.payroll_payout_month_offset
  );

  v_acct_info := public.vendor_finance__internal_resolve_active_project_accountant(p_project_id, v_today_vn);
  if coalesce((v_acct_info->>'has_assignment')::boolean, false)
     and nullif(v_acct_info->>'accountant_user_id', '') is not null then
    v_acct_uid := (v_acct_info->>'accountant_user_id')::uuid;
  end if;

  insert into public.project_payroll_cycle_instances (
    period_id,
    project_id,
    cutoff_due_date,
    check_deadline_at,
    payslip_due_date,
    payout_due_date,
    assigned_accountant_user_id,
    cycle_status,
    workday_published_at,
    workday_finalized_at,
    latest_workday_batch_id,
    created_at,
    updated_at
  )
  values (
    p_period_id,
    p_project_id,
    v_cutoff_due,
    p_check_deadline_at,
    v_payslip_due,
    v_payout_due,
    v_acct_uid,
    'WORKDAY_CHECKING',
    p_published_at,
    null,
    p_batch_id,
    v_now,
    v_now
  )
  on conflict (period_id, project_id) do update
     set cutoff_due_date = excluded.cutoff_due_date,
         check_deadline_at = excluded.check_deadline_at,
         payslip_due_date = excluded.payslip_due_date,
         payout_due_date = excluded.payout_due_date,
         assigned_accountant_user_id = coalesce(excluded.assigned_accountant_user_id, public.project_payroll_cycle_instances.assigned_accountant_user_id),
         cycle_status = case
           when public.project_payroll_cycle_instances.cycle_status in ('PAYSLIP_PUBLISHED', 'PAID')
             then public.project_payroll_cycle_instances.cycle_status
           else 'WORKDAY_CHECKING'
         end,
         workday_published_at = excluded.workday_published_at,
         workday_finalized_at = case
           when public.project_payroll_cycle_instances.cycle_status in ('PAYSLIP_PUBLISHED', 'PAID')
             then public.project_payroll_cycle_instances.workday_finalized_at
           else null
         end,
         latest_workday_batch_id = excluded.latest_workday_batch_id,
         updated_at = v_now
  returning * into v_cycle;

  return v_cycle;
end;
$function$;

revoke all on function public.workday_payroll__internal_upsert_project_cycle(uuid, text, uuid, timestamptz, timestamptz)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 5: Updated & New Project Hub RPCs (service_role ONLY)
-- =============================================================================

create or replace function public.project_hub_list_projects_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_search text default null,
  p_lifecycle_group text default 'ALL',
  p_priority_level text default null,
  p_province_id uuid default null,
  p_industrial_park_id uuid default null,
  p_manager_recruiter_id uuid default null,
  p_accountant_user_id uuid default null,
  p_missing_gps_only boolean default false,
  p_only_my_projects boolean default false,
  p_limit integer default 50,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := public.direct_entry_authorization_date();
  v_search_raw text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_folded text := null;
  v_lifecycle_group text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_lifecycle_group, 'ALL')));
  v_priority_level text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_priority_level, ''))), '');
  v_missing_gps_only boolean := coalesce(p_missing_gps_only, false);
  v_only_my_projects boolean := coalesce(p_only_my_projects, false);
  v_limit integer := coalesce(p_limit, 50);
  v_offset integer := coalesce(p_offset, 0);
  v_tl_team_id uuid := null;
  v_permissions jsonb;
  v_can_view_workforce_global boolean := false;
  v_facets jsonb;
  v_items jsonb;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_search_raw is not null then
    if pg_catalog.char_length(v_search_raw) > 120 or v_search_raw ~ '[\x00-\x1F\x7F]' then
      raise exception 'PROJECT_HUB_FILTER_INVALID' using errcode = '22023';
    end if;
    v_search_folded := nullif(public.crm__internal_fold_vietnamese(v_search_raw), '');
  end if;

  if v_lifecycle_group not in ('ALL', 'ACTIVE', 'PREPARING', 'INACTIVE_OR_CLOSED', 'PAUSED', 'CLOSED') then
    raise exception 'PROJECT_HUB_FILTER_INVALID' using errcode = '22023';
  end if;

  if v_priority_level is not null and v_priority_level not in ('URGENT', 'HIGH', 'NORMAL') then
    raise exception 'PROJECT_HUB_FILTER_INVALID' using errcode = '22023';
  end if;

  if v_limit < 1 or v_limit > 100 or v_offset < 0 then
    raise exception 'PROJECT_HUB_FILTER_INVALID' using errcode = '22023';
  end if;

  begin
    v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception
    when sqlstate '42501' then
      v_tl_team_id := null;
  end;

  v_permissions := public.project_hub__internal_resolve_permissions(
    p_auth_subject, p_app_user_id, null
  );
  v_can_view_workforce_global := coalesce((v_permissions->>'can_view_workforce_stats')::boolean, false);

  with project_base as (
    select p.*,
           prov.display_name as default_province_name,
           ip.display_name as default_industrial_park_name,
           (p.location_latitude is not null and p.location_longitude is not null) as has_gps,
           (
             public.salary_advance__internal_is_effective_project_manager(p_app_user_id, p.project_id, v_today_vn)
             or exists (
               select 1
                 from public.vendor_finance_project_accountants pa
                where pa.project_id = p.project_id
                  and pa.accountant_user_id = p_app_user_id
                  and pa.valid_from <= v_today_vn
                  and (pa.valid_to is null or pa.valid_to > v_today_vn)
                  and (pa.valid_to is null or pa.valid_to > pa.valid_from)
             )
             or (
               v_tl_team_id is not null
               and exists (
                 select 1
                   from public.direct_entry_project_team_scopes s
                   join public.teams t
                     on t.team_id = s.team_id
                    and t.active = true
                  where s.project_id = p.project_id
                    and s.team_id = v_tl_team_id
                    and s.valid_to is null
                    and s.revoked_at is null
                    and s.valid_from <= v_today_vn
                    and (
                      (p.active = true and s.is_current = true)
                      or p.lifecycle_status = 'PREPARING'
                    )
               )
             )
           ) as is_my_project,
           (
             v_can_view_workforce_global
             or public.salary_advance__internal_is_effective_project_manager(p_app_user_id, p.project_id, v_today_vn)
             or (
               v_tl_team_id is not null
               and exists (
                 select 1
                   from public.direct_entry_project_team_scopes s
                   join public.teams t
                     on t.team_id = s.team_id
                    and t.active = true
                  where s.project_id = p.project_id
                    and s.team_id = v_tl_team_id
                    and s.valid_to is null
                    and s.revoked_at is null
                    and s.valid_from <= v_today_vn
                    and (
                      (p.active = true and s.is_current = true)
                      or p.lifecycle_status = 'PREPARING'
                    )
               )
             )
           ) as can_view_workforce_stats
      from public.direct_entry_projects p
      left join public.administrative_provinces prov
        on prov.province_id = p.default_province_id
      left join public.industrial_parks ip
        on ip.industrial_park_id = p.default_industrial_park_id
  ),
  filtered_projects as (
    select pb.*
      from project_base pb
     where (
       v_search_folded is null
       or pg_catalog.strpos(
            public.crm__internal_fold_vietnamese(
              pb.project_id
              || ' ' || pb.display_name
              || ' ' || coalesce(pb.customer_name, '')
              || ' ' || coalesce(pb.manufacturing_industry, '')
              || ' ' || coalesce(pb.default_province_name, '')
              || ' ' || coalesce(pb.default_industrial_park_name, '')
            ),
            v_search_folded
          ) > 0
     )
       and (
         v_lifecycle_group = 'ALL'
         or (v_lifecycle_group = 'ACTIVE' and pb.lifecycle_status = 'ACTIVE')
         or (v_lifecycle_group = 'PREPARING' and pb.lifecycle_status = 'PREPARING')
         or (v_lifecycle_group = 'PAUSED' and pb.lifecycle_status = 'PAUSED')
         or (v_lifecycle_group = 'CLOSED' and pb.lifecycle_status = 'CLOSED')
         or (v_lifecycle_group = 'INACTIVE_OR_CLOSED' and pb.lifecycle_status in ('PAUSED', 'CLOSED'))
       )
       and (v_priority_level is null or pb.priority_level = v_priority_level)
       and (p_province_id is null or pb.default_province_id = p_province_id)
       and (p_industrial_park_id is null or pb.default_industrial_park_id = p_industrial_park_id)
       and (
         p_manager_recruiter_id is null
         or exists (
           select 1
             from public.direct_entry_project_manager_assignments a
             join public.recruiters r
               on r.recruiter_id = a.manager_recruiter_id
            where a.project_id = pb.project_id
              and a.manager_recruiter_id = p_manager_recruiter_id
              and a.is_current = true
              and a.revoked_at is null
              and a.valid_to is null
              and a.valid_from <= v_today_vn
              and coalesce(r.active, false) = true
         )
       )
       and (
         p_accountant_user_id is null
         or exists (
           select 1
             from public.vendor_finance_project_accountants pa
            where pa.project_id = pb.project_id
              and pa.accountant_user_id = p_accountant_user_id
              and pa.valid_from <= v_today_vn
              and (pa.valid_to is null or pa.valid_to > v_today_vn)
              and (pa.valid_to is null or pa.valid_to > pa.valid_from)
         )
       )
       and (not v_missing_gps_only or not pb.has_gps)
       and (not v_only_my_projects or pb.is_my_project)
  ),
  paged_projects as (
    select fp.*
      from filtered_projects fp
     order by
       (case fp.lifecycle_status
          when 'ACTIVE' then 0
          when 'PREPARING' then 1
          when 'PAUSED' then 2
          else 3
        end) asc,
       (case fp.priority_level
          when 'URGENT' then 0
          when 'HIGH' then 1
          else 2
        end) asc,
       pg_catalog.lower(fp.display_name) asc,
       fp.project_id asc
     limit v_limit offset v_offset
  ),
  active_mgrs as (
    select a.project_id,
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'recruiter_id', a.manager_recruiter_id,
               'display_name', coalesce(
                 public.project_hub__internal_resolve_display_name(lnk.app_user_id, r.display_name),
                 r.display_name
               )
             )
             order by pg_catalog.lower(r.display_name) asc, a.manager_recruiter_id asc
           ) as managers_json
      from public.direct_entry_project_manager_assignments a
      join paged_projects pp
        on pp.project_id = a.project_id
      join public.recruiters r
        on r.recruiter_id = a.manager_recruiter_id
       and r.active = true
      left join lateral (
        select l.app_user_id
          from public.direct_entry_app_user_recruiter_links l
          join public.direct_entry_app_users u
            on u.app_user_id = l.app_user_id
         where l.recruiter_id = a.manager_recruiter_id
           and l.verified = true
           and l.is_current = true
           and not coalesce(l.suspended_by_account_disable, false)
           and l.valid_from <= v_today_vn
           and (l.valid_to is null or l.valid_to > v_today_vn)
           and u.enabled = true
         order by l.valid_from desc, l.link_id desc
         limit 1
      ) lnk on true
     where a.is_current = true
       and a.revoked_at is null
       and a.valid_to is null
       and a.valid_from <= v_today_vn
       and lnk.app_user_id is not null
     group by a.project_id
  ),
  active_accts as (
    select pa.project_id,
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'app_user_id', pa.accountant_user_id,
               'display_name', coalesce(
                 public.project_hub__internal_resolve_display_name(pa.accountant_user_id, u.display_name),
                 u.display_name,
                 pa.accountant_user_id::text
               )
             )
             order by pa.valid_from desc, pa.assignment_id asc
           ) as accountants_json
      from public.vendor_finance_project_accountants pa
      join paged_projects pp
        on pp.project_id = pa.project_id
      join public.direct_entry_app_users u
        on u.app_user_id = pa.accountant_user_id
     where pa.valid_from <= v_today_vn
       and (pa.valid_to is null or pa.valid_to > v_today_vn)
       and (pa.valid_to is null or pa.valid_to > pa.valid_from)
     group by pa.project_id
  ),
  team_counts as (
    select s.project_id,
           pg_catalog.count(*)::integer as active_team_count
      from public.direct_entry_project_team_scopes s
      join paged_projects pp
        on pp.project_id = s.project_id
      join public.teams t
        on t.team_id = s.team_id
       and t.active = true
     where s.valid_to is null
       and s.revoked_at is null
       and s.valid_from <= v_today_vn
     group by s.project_id
  ),
  worker_counts as (
    select de.project_id,
           pg_catalog.count(*)::integer as active_on_worker_count
      from public.direct_entries de
      join paged_projects pp
        on pp.project_id = de.project_id
       and pp.can_view_workforce_stats = true
      join public.direct_entry_submissions sub
        on sub.submission_id = de.submission_id
       and sub.state = 'SUBMITTED'
      join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = de.entry_id
           and not exists (
             select 1
               from public.direct_entry_employment_status_events r
              where r.supersedes_event_id = ev.event_id
           )
         order by ev.effective_date desc, ev.version desc, ev.applied_at desc, ev.event_id desc
         limit 1
      ) st on st.status = 'ON'
     where de.deleted_at is null
       and de.voided_at is null
     group by de.project_id
  ),
  brief_counts as (
    select b.project_id,
           pg_catalog.count(*) filter (where b.status = 'PUBLISHED')::integer as published_brief_count
      from public.recruitment_project_briefs b
      join paged_projects pp
        on pp.project_id = b.project_id
     group by b.project_id
  ),
  facet_agg as (
    select pg_catalog.count(*)::integer as total_count,
           pg_catalog.count(*) filter (where pb.lifecycle_status = 'ACTIVE')::integer as active_count,
           pg_catalog.count(*) filter (where pb.lifecycle_status = 'PREPARING')::integer as preparing_count,
           pg_catalog.count(*) filter (where pb.lifecycle_status = 'PAUSED')::integer as paused_count,
           pg_catalog.count(*) filter (where pb.lifecycle_status = 'CLOSED')::integer as closed_count,
           pg_catalog.count(*) filter (where pb.lifecycle_status in ('PAUSED', 'CLOSED'))::integer as inactive_or_closed_count,
           pg_catalog.count(*) filter (where pb.is_my_project)::integer as my_projects_count,
           pg_catalog.count(*) filter (where not pb.has_gps)::integer as missing_gps_count,
           (select pg_catalog.count(*)::integer from filtered_projects) as filtered_count,
           (select pg_catalog.count(*)::integer from paged_projects) as page_count
      from project_base pb
  ),
  items_agg as (
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'project_id', pp.project_id,
                 'display_name', pp.display_name,
                 'active', pp.active,
                 'version', pp.version,
                 'lifecycle_status', pp.lifecycle_status,
                 'priority_level', pp.priority_level,
                 'customer_name', pp.customer_name,
                 'manufacturing_industry', pp.manufacturing_industry,
                 'default_province_id', pp.default_province_id,
                 'default_province_name', pp.default_province_name,
                 'default_industrial_park_id', pp.default_industrial_park_id,
                 'default_industrial_park_name', pp.default_industrial_park_name,
                 'rehire_policy', pp.rehire_policy,
                 'rehire_cooldown_days', pp.rehire_cooldown_days,
                 'workday_cutoff_day', pp.workday_cutoff_day,
                 'workday_check_window_days', pp.workday_check_window_days,
                 'payroll_publish_day', pp.payroll_publish_day,
                 'payroll_publish_month_offset', pp.payroll_publish_month_offset,
                 'payroll_payout_day', pp.payroll_payout_day,
                 'payroll_payout_month_offset', pp.payroll_payout_month_offset,
                 'has_gps', pp.has_gps,
                 'location_address', pp.location_address,
                 'location_radius_meters', pp.location_radius_meters,
                 'location_confirmed_at', public.project_hub__internal_iso_utc(pp.location_confirmed_at),
                 'active_managers', coalesce(am.managers_json, '[]'::jsonb),
                 'active_accountants', coalesce(aa.accountants_json, '[]'::jsonb),
                 'active_team_count', coalesce(tc.active_team_count, 0),
                 'active_on_worker_count', case
                   when pp.can_view_workforce_stats then coalesce(wc.active_on_worker_count, 0)
                   else null
                 end,
                 'published_brief_count', coalesce(bc.published_brief_count, 0),
                 'is_my_project', pp.is_my_project,
                 'updated_at', public.project_hub__internal_iso_utc(pp.updated_at)
               )
               order by
                 (case pp.lifecycle_status
                    when 'ACTIVE' then 0
                    when 'PREPARING' then 1
                    when 'PAUSED' then 2
                    else 3
                  end) asc,
                 (case pp.priority_level
                    when 'URGENT' then 0
                    when 'HIGH' then 1
                    else 2
                  end) asc,
                 pg_catalog.lower(pp.display_name) asc,
                 pp.project_id asc
             ),
             '[]'::jsonb
           ) as items_json
      from paged_projects pp
      left join active_mgrs am on am.project_id = pp.project_id
      left join active_accts aa on aa.project_id = pp.project_id
      left join team_counts tc on tc.project_id = pp.project_id
      left join worker_counts wc on wc.project_id = pp.project_id
      left join brief_counts bc on bc.project_id = pp.project_id
  )
  select pg_catalog.jsonb_build_object(
           'total_count', fa.total_count,
           'active_count', fa.active_count,
           'preparing_count', fa.preparing_count,
           'paused_count', fa.paused_count,
           'closed_count', fa.closed_count,
           'inactive_or_closed_count', fa.inactive_or_closed_count,
           'my_projects_count', fa.my_projects_count,
           'missing_gps_count', fa.missing_gps_count,
           'filtered_count', fa.filtered_count,
           'limit', v_limit,
           'offset', v_offset,
           'has_more', ((v_offset + fa.page_count) < fa.filtered_count)
         ),
         ia.items_json
    into v_facets, v_items
    from facet_agg fa
    cross join items_agg ia;

  return pg_catalog.jsonb_build_object(
    'facets', v_facets,
    'permissions', v_permissions,
    'items', v_items
  );
end;
$function$;

revoke all on function public.project_hub_list_projects_v1(
  uuid, uuid, text, text, text, uuid, uuid, uuid, uuid, boolean, boolean, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.project_hub_list_projects_v1(
  uuid, uuid, text, text, text, uuid, uuid, uuid, uuid, boolean, boolean, integer, integer
) to service_role;

create or replace function public.project_hub_get_project_detail_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := public.direct_entry_authorization_date();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_project public.direct_entry_projects%rowtype;
  v_prov_code text := null;
  v_prov_name text := null;
  v_park_code text := null;
  v_park_name text := null;
  v_first_rev_at timestamptz := null;
  v_permissions jsonb;
  v_latest_cycle jsonb := null;
  v_profile jsonb;
  v_managers jsonb := '[]'::jsonb;
  v_accountants jsonb := '[]'::jsonb;
  v_next_acct_version integer := 1;
  v_team_scopes jsonb := '[]'::jsonb;
  v_organization jsonb;
  v_workforce_summary jsonb := null;
  v_recruitment_crm_summary jsonb;
  v_finance_summary jsonb := null;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_project_id is null then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  select p.*
    into v_project
    from public.direct_entry_projects p
   where p.project_id = v_project_id;

  if not found then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  select prov.province_code, prov.display_name
    into v_prov_code, v_prov_name
    from public.administrative_provinces prov
   where prov.province_id = v_project.default_province_id;

  select ip.industrial_park_code, ip.display_name
    into v_park_code, v_park_name
    from public.industrial_parks ip
   where ip.industrial_park_id = v_project.default_industrial_park_id;

  select min(r.created_at)
    into v_first_rev_at
    from public.direct_entry_project_revisions r
   where r.project_id = v_project.project_id;

  v_permissions := public.project_hub__internal_resolve_permissions(
    p_auth_subject, p_app_user_id, v_project.project_id
  );

  if coalesce((v_permissions->>'can_view_finance_summary')::boolean, false)
     or coalesce((v_permissions->>'can_edit_payroll_schedule')::boolean, false) then
    select pg_catalog.jsonb_build_object(
             'cycle_id', cyc.cycle_id,
             'period_id', cyc.period_id,
             'period_code', per.period_code,
             'period_label', per.label,
             'cycle_status', cyc.cycle_status,
             'cutoff_due_date', case when cyc.cutoff_due_date is not null then cyc.cutoff_due_date::text else null end,
             'check_deadline_at', public.project_hub__internal_iso_utc(cyc.check_deadline_at),
             'payslip_due_date', case when cyc.payslip_due_date is not null then cyc.payslip_due_date::text else null end,
             'payout_due_date', case when cyc.payout_due_date is not null then cyc.payout_due_date::text else null end,
             'workday_published_at', public.project_hub__internal_iso_utc(cyc.workday_published_at),
             'workday_finalized_at', public.project_hub__internal_iso_utc(cyc.workday_finalized_at),
             'payslip_published_at', public.project_hub__internal_iso_utc(cyc.payslip_published_at),
             'payroll_paid_at', public.project_hub__internal_iso_utc(cyc.payroll_paid_at),
             'latest_workday_batch_id', cyc.latest_workday_batch_id,
             'latest_payslip_batch_id', cyc.latest_payslip_batch_id
           )
      into v_latest_cycle
      from public.project_payroll_cycle_instances cyc
      join public.workday_recon_periods per on per.period_id = cyc.period_id
     where cyc.project_id = v_project.project_id
     order by per.default_start_date desc, cyc.updated_at desc
     limit 1;
  end if;

  v_profile := pg_catalog.jsonb_build_object(
    'project_id', v_project.project_id,
    'display_name', v_project.display_name,
    'active', v_project.active,
    'version', v_project.version,
    'lifecycle_status', v_project.lifecycle_status,
    'priority_level', v_project.priority_level,
    'customer_name', v_project.customer_name,
    'manufacturing_industry', v_project.manufacturing_industry,
    'default_province_id', v_project.default_province_id,
    'default_province_code', v_prov_code,
    'default_province_name', v_prov_name,
    'default_industrial_park_id', v_project.default_industrial_park_id,
    'default_industrial_park_code', v_park_code,
    'default_industrial_park_name', v_park_name,
    'rehire_policy', v_project.rehire_policy,
    'rehire_cooldown_days', v_project.rehire_cooldown_days,
    'operational_notes', v_project.operational_notes,
    'workday_cutoff_day', v_project.workday_cutoff_day,
    'workday_check_window_days', v_project.workday_check_window_days,
    'payroll_publish_day', v_project.payroll_publish_day,
    'payroll_publish_month_offset', v_project.payroll_publish_month_offset,
    'payroll_payout_day', v_project.payroll_payout_day,
    'payroll_payout_month_offset', v_project.payroll_payout_month_offset,
    'latest_payroll_cycle', v_latest_cycle,
    'location', case
      when v_project.location_latitude is not null and v_project.location_longitude is not null then
        pg_catalog.jsonb_build_object(
          'address', v_project.location_address,
          'latitude', v_project.location_latitude::double precision,
          'longitude', v_project.location_longitude::double precision,
          'radius_meters', v_project.location_radius_meters,
          'confirmed_at', public.project_hub__internal_iso_utc(v_project.location_confirmed_at),
          'confirmed_by_user_id', v_project.location_confirmed_by_user_id,
          'confirmed_by_display_name', case
            when v_project.location_confirmed_by_user_id is not null
              then public.project_hub__internal_resolve_display_name(v_project.location_confirmed_by_user_id, null)
            else null
          end
        )
      else null
    end,
    'created_at', public.project_hub__internal_iso_utc(coalesce(v_first_rev_at, v_project.updated_at)),
    'updated_at', public.project_hub__internal_iso_utc(v_project.updated_at)
  );

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'assignment_id', a.assignment_id,
               'project_id', a.project_id,
               'project_version', v_project.version,
               'manager_recruiter_id', a.manager_recruiter_id,
               'display_name', coalesce(
                 public.project_hub__internal_resolve_display_name(lnk.app_user_id, r.display_name),
                 r.display_name
               ),
               'personnel_code', r.personnel_code,
               'personnel_position', r.personnel_position,
               'valid_from', a.valid_from::text,
               'valid_to', case when a.valid_to is null then null else a.valid_to::text end,
               'effective', (
                 a.is_current = true
                 and a.revoked_at is null
                 and a.valid_to is null
                 and a.valid_from <= v_today_vn
                 and coalesce(r.active, false) = true
                 and lnk.app_user_id is not null
               ),
               'version', a.version,
               'revoked_at', public.project_hub__internal_iso_utc(a.revoked_at),
               'created_at', public.project_hub__internal_iso_utc(a.created_at),
               'updated_at', public.project_hub__internal_iso_utc(a.updated_at)
             )
             order by (a.is_current and a.revoked_at is null) desc, a.valid_from desc, a.assignment_id asc
           ),
           '[]'::jsonb
         )
    into v_managers
    from public.direct_entry_project_manager_assignments a
    left join public.recruiters r
      on r.recruiter_id = a.manager_recruiter_id
    left join lateral (
      select l.app_user_id
        from public.direct_entry_app_user_recruiter_links l
        join public.direct_entry_app_users u
          on u.app_user_id = l.app_user_id
       where l.recruiter_id = a.manager_recruiter_id
         and l.verified = true
         and l.is_current = true
         and not coalesce(l.suspended_by_account_disable, false)
         and l.valid_from <= v_today_vn
         and (l.valid_to is null or l.valid_to > v_today_vn)
         and u.enabled = true
         and u.auth_subject is not null
       order by l.valid_from desc, l.link_id desc
       limit 1
    ) lnk on true
   where a.project_id = v_project.project_id;

  select coalesce(max(pa.version), 0)::integer + 1
    into v_next_acct_version
    from public.vendor_finance_project_accountants pa
   where pa.project_id = v_project.project_id;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'assignment_id', pa.assignment_id,
               'project_id', pa.project_id,
               'version', pa.version,
               'accountant_user_id', pa.accountant_user_id,
               'display_name', coalesce(
                 public.project_hub__internal_resolve_display_name(pa.accountant_user_id, u.display_name),
                 u.display_name,
                 pa.accountant_user_id::text
               ),
               'employee_code', per.employee_code,
               'in_accounting_department', public.org_department__internal_has_active_membership(
                 pa.accountant_user_id, 'ACCOUNTING', v_today_vn
               ),
               'valid_from', pa.valid_from::text,
               'valid_to', case when pa.valid_to is null then null else pa.valid_to::text end,
               'state', case
                 when pa.valid_to is not null and pa.valid_to = pa.valid_from then 'CANCELLED'
                 when pa.valid_to is not null and pa.valid_to <= v_today_vn then 'ENDED'
                 when pa.valid_from > v_today_vn then 'SCHEDULED'
                 else 'ACTIVE'
               end,
               'ended_at', public.project_hub__internal_iso_utc(pa.ended_at),
               'created_at', public.project_hub__internal_iso_utc(pa.created_at),
               'updated_at', public.project_hub__internal_iso_utc(pa.updated_at)
             )
             order by (pa.valid_to is null) desc, pa.valid_from desc, pa.version desc, pa.assignment_id asc
           ),
           '[]'::jsonb
         )
    into v_accountants
    from public.vendor_finance_project_accountants pa
    join public.direct_entry_app_users u
      on u.app_user_id = pa.accountant_user_id
    left join lateral (
      select p.employee_code
        from public.organization_account_person_links l
        join public.organization_persons p
          on p.person_id = l.person_id
       where l.app_user_id = pa.accountant_user_id
         and l.ended_at is null
         and l.started_at <= v_now
       order by l.started_at desc, l.link_id desc
       limit 1
    ) per on true
   where pa.project_id = v_project.project_id;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'mapping_id', s.mapping_id,
               'project_id', s.project_id,
               'team_id', s.team_id,
               'team_code', t.code,
               'team_display_name', t.display_name,
               'team_active', t.active,
               'valid_from', s.valid_from::text,
               'valid_to', case when s.valid_to is null then null else s.valid_to::text end,
               'is_current', s.is_current,
               'effective', (s.is_current and s.revoked_at is null and v_project.active and t.active),
               'version', s.version,
               'revoked_at', public.project_hub__internal_iso_utc(s.revoked_at),
               'created_at', public.project_hub__internal_iso_utc(s.created_at),
               'updated_at', public.project_hub__internal_iso_utc(s.updated_at)
             )
             order by (s.valid_to is null and s.revoked_at is null) desc, s.valid_from desc, pg_catalog.lower(t.display_name) asc, s.mapping_id asc
           ),
           '[]'::jsonb
         )
    into v_team_scopes
    from public.direct_entry_project_team_scopes s
    join public.teams t
      on t.team_id = s.team_id
   where s.project_id = v_project.project_id;

  v_organization := pg_catalog.jsonb_build_object(
    'managers', v_managers,
    'accountants', v_accountants,
    'next_accountant_version', v_next_acct_version,
    'team_scopes', v_team_scopes
  );

  if coalesce((v_permissions->>'can_view_workforce_stats')::boolean, false) then
    declare
      v_active_on integer := 0;
      v_unconfirmed integer := 0;
      v_off_count integer := 0;
      v_pending_confirm integer := 0;
      v_hrp_self_on integer := 0;
      v_hrp_ads_on integer := 0;
      v_hrp_ctv_on integer := 0;
      v_vendor_on integer := 0;
      v_temp_loan_in_on integer := 0;
      v_temp_loan_out_on integer := 0;
      v_hired_30d integer := 0;
      v_off_30d integer := 0;
      v_early_off_7d integer := 0;
      v_avg_off_lag double precision := null;
      v_missing_checkout_7d integer := 0;
      v_mid_shift_7d integer := 0;
      v_open_shift_7d integer := 0;
      v_out_of_radius_7d integer := 0;
      v_att_anomalies_7d integer := 0;
    begin
      with entry_current as (
        select de.entry_id,
               de.provider_type,
               de.collaborator_id,
               de.is_ads_lead,
               de.assignment_kind,
               de.loan_rejected_at,
               de.intake_confirmation_status,
               de.intake_confirmed_at,
               de.first_work_date,
               st.status as current_status
          from public.direct_entries de
          join public.direct_entry_submissions sub
            on sub.submission_id = de.submission_id
           and sub.state = 'SUBMITTED'
          left join lateral (
            select ev.status
              from public.direct_entry_employment_status_events ev
             where ev.entry_id = de.entry_id
               and not exists (
                 select 1
                   from public.direct_entry_employment_status_events r
                  where r.supersedes_event_id = ev.event_id
               )
             order by ev.effective_date desc, ev.version desc, ev.applied_at desc, ev.event_id desc
             limit 1
          ) st on true
         where de.project_id = v_project.project_id
           and de.deleted_at is null
           and de.voided_at is null
      )
      select pg_catalog.count(*) filter (where ec.current_status = 'ON')::integer,
             pg_catalog.count(*) filter (where ec.current_status = 'UNCONFIRMED')::integer,
             pg_catalog.count(*) filter (where ec.current_status = 'OFF')::integer,
             pg_catalog.count(*) filter (where ec.intake_confirmation_status = 'PENDING')::integer,
             pg_catalog.count(*) filter (
               where ec.current_status = 'ON'
                 and ec.assignment_kind = 'STANDARD'
                 and ec.provider_type = 'hrp'
                 and ec.collaborator_id is null
                 and not coalesce(ec.is_ads_lead, false)
             )::integer,
             pg_catalog.count(*) filter (
               where ec.current_status = 'ON'
                 and ec.assignment_kind = 'STANDARD'
                 and ec.provider_type = 'hrp'
                 and ec.collaborator_id is null
                 and coalesce(ec.is_ads_lead, false) = true
             )::integer,
             pg_catalog.count(*) filter (
               where ec.current_status = 'ON'
                 and ec.assignment_kind = 'STANDARD'
                 and ec.provider_type = 'hrp'
                 and ec.collaborator_id is not null
             )::integer,
             pg_catalog.count(*) filter (
               where ec.current_status = 'ON'
                 and ec.provider_type = 'vendor'
             )::integer,
             pg_catalog.count(*) filter (
               where ec.current_status = 'ON'
                 and ec.assignment_kind = 'TEMPORARY_LOAN'
                 and ec.loan_rejected_at is null
             )::integer,
             pg_catalog.count(*) filter (
               where ec.intake_confirmation_status = 'CONFIRMED'
                 and coalesce((ec.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, ec.first_work_date)
                     between (v_today_vn - 30) and v_today_vn
             )::integer
        into v_active_on, v_unconfirmed, v_off_count, v_pending_confirm,
             v_hrp_self_on, v_hrp_ads_on, v_hrp_ctv_on, v_vendor_on,
             v_temp_loan_in_on, v_hired_30d
        from entry_current ec;

      select pg_catalog.count(*)::integer
        into v_temp_loan_out_on
        from public.direct_entries out_e
        join public.direct_entry_submissions out_sub
          on out_sub.submission_id = out_e.submission_id
         and out_sub.state = 'SUBMITTED'
        join public.direct_entries home_e
          on home_e.entry_id = out_e.loan_home_entry_id
         and home_e.project_id = v_project.project_id
         and home_e.deleted_at is null
         and home_e.voided_at is null
        join lateral (
          select ev.status
            from public.direct_entry_employment_status_events ev
           where ev.entry_id = out_e.entry_id
             and not exists (
               select 1
                 from public.direct_entry_employment_status_events r
                where r.supersedes_event_id = ev.event_id
             )
           order by ev.effective_date desc, ev.version desc, ev.applied_at desc, ev.event_id desc
           limit 1
        ) st on st.status = 'ON'
       where out_e.assignment_kind = 'TEMPORARY_LOAN'
         and out_e.loan_rejected_at is null
         and out_e.project_id <> v_project.project_id
         and out_e.deleted_at is null
         and out_e.voided_at is null;

      select pg_catalog.count(distinct ev.entry_id) filter (
               where ev.effective_date between (v_today_vn - 30) and v_today_vn
             )::integer,
             pg_catalog.count(distinct ev.entry_id) filter (
               where ev.effective_date between (v_today_vn - 30) and v_today_vn
                 and (ev.effective_date - de.first_work_date) < 7
             )::integer,
             pg_catalog.round(
               pg_catalog.avg(((ev.applied_at at time zone 'Asia/Ho_Chi_Minh')::date - ev.effective_date)::numeric)
                 filter (where ev.effective_date between (v_today_vn - 60) and v_today_vn),
               2
             )::double precision
        into v_off_30d, v_early_off_7d, v_avg_off_lag
        from public.direct_entry_employment_status_events ev
        join public.direct_entries de
          on de.entry_id = ev.entry_id
        join public.direct_entry_submissions sub
          on sub.submission_id = de.submission_id
         and sub.state = 'SUBMITTED'
       where de.project_id = v_project.project_id
         and de.deleted_at is null
         and de.voided_at is null
         and ev.status = 'OFF'
         and not exists (
           select 1
             from public.direct_entry_employment_status_events r
            where r.supersedes_event_id = ev.event_id
         );

      select pg_catalog.count(*) filter (where wr.shift_status = 'MISSING_CHECKOUT')::integer,
             pg_catalog.count(*) filter (where wr.shift_status = 'PROJECT_CHANGED_MID_SHIFT')::integer,
             pg_catalog.count(*) filter (where wr.shift_status = 'OPEN')::integer
        into v_missing_checkout_7d, v_mid_shift_7d, v_open_shift_7d
        from public.worker_attendance__internal_reconciliation_rows(
          v_now,
          v_today_vn,
          v_today_vn - 7,
          v_today_vn,
          true,
          array[]::text[],
          array[]::uuid[],
          array[]::uuid[],
          v_project.project_id,
          null,
          null,
          16
        ) wr;

      select pg_catalog.count(*)::integer
        into v_out_of_radius_7d
        from public.worker_attendance_events wae
       where wae.project_id = v_project.project_id
         and wae.shift_business_date between (v_today_vn - 7) and v_today_vn
         and wae.distance_meters_exact > wae.radius_meters_used::double precision;

      v_att_anomalies_7d := v_missing_checkout_7d + v_mid_shift_7d + v_out_of_radius_7d;

      v_workforce_summary := pg_catalog.jsonb_build_object(
        'active_on_count', v_active_on,
        'unconfirmed_count', v_unconfirmed,
        'off_count', v_off_count,
        'pending_confirm_count', v_pending_confirm,
        'channel_split', pg_catalog.jsonb_build_object(
          'hrp_self_on', v_hrp_self_on,
          'hrp_ads_on', v_hrp_ads_on,
          'hrp_ctv_on', v_hrp_ctv_on,
          'vendor_on', v_vendor_on,
          'temp_loan_in_on', v_temp_loan_in_on,
          'temp_loan_out_on', v_temp_loan_out_on
        ),
        'hired_30d_count', v_hired_30d,
        'off_30d_count', v_off_30d,
        'early_off_lt_7d_30d_count', v_early_off_7d,
        'avg_off_reporting_lag_days_60d', v_avg_off_lag,
        'attendance_anomalies_7d', v_att_anomalies_7d,
        'attendance_anomalies_breakdown', pg_catalog.jsonb_build_object(
          'missing_checkout_count', v_missing_checkout_7d,
          'project_changed_mid_shift_count', v_mid_shift_7d,
          'out_of_radius_count', v_out_of_radius_7d,
          'open_shift_count', v_open_shift_7d
        )
      );
    end;
  end if;

  declare
    v_pub_briefs integer := 0;
    v_withdrawn_briefs integer := 0;
    v_total_apps integer := 0;
    v_unread_apps integer := 0;
    v_crm_open_total integer := 0;
    v_crm_new integer := 0;
    v_crm_contacting integer := 0;
    v_crm_interview integer := 0;
    v_crm_converted integer := 0;
    v_crm_closed_no_conv integer := 0;
    v_crm_waiting_entry integer := 0;
    v_crm_pending_reconcile integer := 0;
    v_crm_active_desired integer := 0;
    v_crm_open_disputes integer := 0;
    v_briefs_json jsonb := '[]'::jsonb;
  begin
    select pg_catalog.count(*) filter (where b.status = 'PUBLISHED')::integer,
           pg_catalog.count(*) filter (where b.status = 'WITHDRAWN')::integer
      into v_pub_briefs, v_withdrawn_briefs
      from public.recruitment_project_briefs b
     where b.project_id = v_project.project_id;

    select pg_catalog.count(*)::integer,
           pg_catalog.count(*) filter (where a.read_at is null)::integer
      into v_total_apps, v_unread_apps
      from public.recruitment_job_applications a
      join public.recruitment_project_briefs b
        on b.brief_id = a.brief_id
     where b.project_id = v_project.project_id;

    select pg_catalog.count(*) filter (where cc.queue_state in ('QUEUED', 'ASSIGNED') and not coalesce(cc.archived_to_stop_care, false))::integer,
           pg_catalog.count(*) filter (where cc.stage = 'NEW')::integer,
           pg_catalog.count(*) filter (where cc.stage = 'CONTACTING')::integer,
           pg_catalog.count(*) filter (where cc.stage = 'INTERVIEW_SCHEDULED')::integer,
           pg_catalog.count(*) filter (where cc.stage = 'CONVERTED')::integer,
           pg_catalog.count(*) filter (where cc.stage = 'CLOSED_NO_CONVERT')::integer
      into v_crm_open_total, v_crm_new, v_crm_contacting,
           v_crm_interview, v_crm_converted, v_crm_closed_no_conv
      from public.crm_care_cycles cc
     where cc.target_project_id = v_project.project_id;

    select pg_catalog.count(*) filter (where cv.status = 'WAITING_ENTRY')::integer,
           pg_catalog.count(*) filter (where cv.status = 'PENDING_RECONCILE')::integer
      into v_crm_waiting_entry, v_crm_pending_reconcile
      from public.crm_conversions cv
      left join public.crm_care_cycles cc
        on cc.care_cycle_id = cv.care_cycle_id
     where cv.target_project_id = v_project.project_id
        or cc.target_project_id = v_project.project_id;

    select pg_catalog.count(distinct cc.care_cycle_id)::integer
      into v_crm_active_desired
      from public.crm_care_cycles cc
      join public.crm_contacts ct
        on ct.contact_id = cc.contact_id
     where cc.queue_state in ('QUEUED', 'ASSIGNED')
       and not coalesce(cc.archived_to_stop_care, false)
       and (
         cc.target_project_id = v_project.project_id
         or ct.desired_project_id = v_project.project_id
       );

    select pg_catalog.count(*)::integer
      into v_crm_open_disputes
      from public.crm_attribution_disputes d
      join public.direct_entries de
        on de.entry_id = d.entry_id
     where d.status = 'OPEN'
       and de.project_id = v_project.project_id
       and de.deleted_at is null
       and de.voided_at is null;

    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'brief_id', b.brief_id,
                 'status', b.status,
                 'version', b.version,
                 'customer_name', b.customer_name,
                 'shift_pattern', b.shift_pattern,
                 'expected_headcount', b.expected_headcount,
                 'base_salary_vnd', b.base_salary_vnd,
                 'average_income_min_vnd', b.average_income_min_vnd,
                 'average_income_max_vnd', b.average_income_max_vnd,
                 'industrial_park_id', b.industrial_park_id,
                 'industrial_park_name', ip.display_name,
                 'published_at', public.project_hub__internal_iso_utc(b.published_at),
                 'updated_at', public.project_hub__internal_iso_utc(b.updated_at),
                 'withdrawn_at', public.project_hub__internal_iso_utc(b.withdrawn_at),
                 'application_count', coalesce(app_cnt.total_count, 0),
                 'unread_application_count', coalesce(app_cnt.unread_count, 0)
               )
               order by (b.status = 'PUBLISHED') desc, b.published_at desc, b.brief_id desc
             ),
             '[]'::jsonb
           )
      into v_briefs_json
      from (
        select b0.*
          from public.recruitment_project_briefs b0
         where b0.project_id = v_project.project_id
         order by (b0.status = 'PUBLISHED') desc, b0.published_at desc, b0.brief_id desc
         limit 50
      ) b
      join public.industrial_parks ip
        on ip.industrial_park_id = b.industrial_park_id
      left join lateral (
        select pg_catalog.count(*)::integer as total_count,
               pg_catalog.count(*) filter (where a.read_at is null)::integer as unread_count
          from public.recruitment_job_applications a
         where a.brief_id = b.brief_id
      ) app_cnt on true;

    v_recruitment_crm_summary := pg_catalog.jsonb_build_object(
      'published_brief_count', v_pub_briefs,
      'withdrawn_brief_count', v_withdrawn_briefs,
      'total_applications_count', v_total_apps,
      'unread_applications_count', v_unread_apps,
      'crm_funnel', pg_catalog.jsonb_build_object(
        'open_total', v_crm_open_total,
        'new_count', v_crm_new,
        'contacting_count', v_crm_contacting,
        'interview_scheduled_count', v_crm_interview,
        'converted_count', v_crm_converted,
        'closed_no_convert_count', v_crm_closed_no_conv,
        'waiting_entry_handoffs_count', v_crm_waiting_entry,
        'pending_reconcile_conversions', v_crm_pending_reconcile,
        'active_desired_leads_count', v_crm_active_desired,
        'open_attribution_disputes_count', v_crm_open_disputes
      ),
      'briefs', v_briefs_json
    );
  end;

  if coalesce((v_permissions->>'can_view_finance_summary')::boolean, false) then
    declare
      v_total_payable_num numeric := 0::numeric;
      v_total_advance_num numeric := 0::numeric;
      v_net_balance_num numeric := 0::numeric;
      v_overdue_payable_num numeric := 0::numeric;
      v_overdue_entry_count integer := 0;
      v_due_today_payable_num numeric := 0::numeric;
      v_due_today_entry_count integer := 0;
      v_open_periods jsonb := '[]'::jsonb;
      v_sa_open_count integer := 0;
      v_sa_open_vnd numeric := 0::numeric;
      v_sa_approved_count integer := 0;
      v_sa_approved_vnd numeric := 0::numeric;
      v_sa_pending_evidence integer := 0;
    begin
      with project_subledgers as (
        select distinct e.partner_kind,
               coalesce(e.vendor_id, e.collaborator_id) as partner_id,
               e.ledger_scope,
               e.project_id,
               e.responsible_accountant_user_id as accountant_ref,
               e.contract_type
          from public.vendor_finance_entries e
         where e.project_id = v_project.project_id
      ),
      subledger_balances as (
        select ps.*,
               coalesce(lat.balance_after_minor, 0)::bigint as current_balance_minor
          from project_subledgers ps
          left join lateral (
            select e.balance_after_minor
              from public.vendor_finance_entries e
             where e.partner_kind = ps.partner_kind
               and coalesce(e.vendor_id, e.collaborator_id) = ps.partner_id
               and e.ledger_scope = ps.ledger_scope
               and e.project_id is not distinct from ps.project_id
               and e.responsible_accountant_user_id is not distinct from ps.accountant_ref
               and e.contract_type = ps.contract_type
             order by e.vendor_sequence desc
             limit 1
          ) lat on true
      ),
      active_entries as (
        select e.entry_id,
               e.partner_kind,
               coalesce(e.vendor_id, e.collaborator_id) as partner_id,
               e.ledger_scope,
               e.project_id,
               e.responsible_accountant_user_id as accountant_ref,
               e.contract_type,
               e.vendor_sequence,
               e.amount_minor,
               e.balance_delta_minor,
               e.effective_date,
               e.due_date
          from public.vendor_finance_entries e
         where e.project_id = v_project.project_id
           and e.effective_date <= v_today_vn
           and e.entry_type <> 'REVERSAL'
           and not exists (
             select 1
               from public.vendor_finance_entries rev
              where rev.reverses_entry_id = e.entry_id
                and rev.effective_date <= v_today_vn
           )
      ),
      subledger_reductions as (
        select ae.partner_kind,
               ae.partner_id,
               ae.ledger_scope,
               ae.project_id,
               ae.accountant_ref,
               ae.contract_type,
               coalesce(sum(ae.amount_minor::numeric) filter (where ae.balance_delta_minor < 0), 0::numeric) as total_reduction_num
          from active_entries ae
         group by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
      ),
      charge_fifo as (
        select ae.entry_id,
               ae.due_date,
               (
                 ae.amount_minor::numeric - greatest(
                   0::numeric,
                   least(
                     ae.amount_minor::numeric,
                     coalesce(sr.total_reduction_num, 0::numeric) - (
                       sum(ae.amount_minor::numeric) over (
                         partition by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
                         order by ae.effective_date asc, ae.vendor_sequence asc
                         rows between unbounded preceding and current row
                       ) - ae.amount_minor::numeric
                     )
                   )
                 )
               ) as remaining_payable_num
          from active_entries ae
          left join subledger_reductions sr
            on sr.partner_kind = ae.partner_kind
           and sr.partner_id = ae.partner_id
           and sr.ledger_scope = ae.ledger_scope
           and sr.project_id is not distinct from ae.project_id
           and sr.accountant_ref is not distinct from ae.accountant_ref
           and sr.contract_type = ae.contract_type
         where ae.balance_delta_minor > 0
      )
      select coalesce((select sum(sb.current_balance_minor::numeric) from subledger_balances sb where sb.current_balance_minor > 0), 0::numeric),
             coalesce((select sum((-sb.current_balance_minor::numeric)) from subledger_balances sb where sb.current_balance_minor < 0), 0::numeric),
             coalesce((select sum(sb.current_balance_minor::numeric) from subledger_balances sb), 0::numeric),
             coalesce((select sum(cf.remaining_payable_num) from charge_fifo cf where cf.remaining_payable_num > 0 and cf.due_date is not null and cf.due_date < v_today_vn), 0::numeric),
             coalesce((select pg_catalog.count(*)::integer from charge_fifo cf where cf.remaining_payable_num > 0 and cf.due_date is not null and cf.due_date < v_today_vn), 0),
             coalesce((select sum(cf.remaining_payable_num) from charge_fifo cf where cf.remaining_payable_num > 0 and cf.due_date = v_today_vn), 0::numeric),
             coalesce((select pg_catalog.count(*)::integer from charge_fifo cf where cf.remaining_payable_num > 0 and cf.due_date = v_today_vn), 0)
        into v_total_payable_num, v_total_advance_num, v_net_balance_num,
             v_overdue_payable_num, v_overdue_entry_count,
             v_due_today_payable_num, v_due_today_entry_count;

      select coalesce(
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'period_id', fp.period_id,
                   'period_code', fp.period_code,
                   'label', fp.label,
                   'start_date', fp.start_date::text,
                   'end_date', fp.end_date::text,
                   'status', fp.status
                 )
                 order by fp.start_date asc, fp.period_id asc
               ),
               '[]'::jsonb
             )
        into v_open_periods
        from public.finance_accounting_periods fp
       where fp.status = 'OPEN';

      select pg_catalog.count(*) filter (where r.request_state in ('OPEN', 'NEEDS_INFO'))::integer,
             coalesce(sum(r.requested_amount_vnd::numeric) filter (where r.request_state in ('OPEN', 'NEEDS_INFO')), 0::numeric),
             pg_catalog.count(*) filter (where r.request_state = 'APPROVED')::integer,
             coalesce(sum(r.requested_amount_vnd::numeric) filter (where r.request_state = 'APPROVED'), 0::numeric),
             pg_catalog.count(*) filter (
               where r.request_state = 'APPROVED'
                 and r.evidence_review_state in ('NOT_UPLOADED', 'RETAKE_REQUIRED')
             )::integer
        into v_sa_open_count, v_sa_open_vnd,
             v_sa_approved_count, v_sa_approved_vnd,
             v_sa_pending_evidence
        from public.salary_advance_requests r
       where r.project_id = v_project.project_id;

      v_finance_summary := pg_catalog.jsonb_build_object(
        'total_payable_minor', pg_catalog.trunc(v_total_payable_num, 0)::text,
        'total_advance_minor', pg_catalog.trunc(v_total_advance_num, 0)::text,
        'net_balance_minor', pg_catalog.trunc(v_net_balance_num, 0)::text,
        'overdue_payable_minor', pg_catalog.trunc(v_overdue_payable_num, 0)::text,
        'overdue_entry_count', v_overdue_entry_count,
        'due_today_payable_minor', pg_catalog.trunc(v_due_today_payable_num, 0)::text,
        'due_today_entry_count', v_due_today_entry_count,
        'open_periods', v_open_periods,
        'latest_payroll_cycle', v_latest_cycle,
        'salary_advance_summary', pg_catalog.jsonb_build_object(
          'open_count', v_sa_open_count,
          'open_amount_vnd', pg_catalog.trunc(v_sa_open_vnd, 0)::text,
          'approved_count', v_sa_approved_count,
          'approved_amount_vnd', pg_catalog.trunc(v_sa_approved_vnd, 0)::text,
          'pending_evidence_count', v_sa_pending_evidence
        )
      );
    end;
  end if;

  return pg_catalog.jsonb_build_object(
    'profile', v_profile,
    'permissions', v_permissions,
    'organization', v_organization,
    'workforce_summary', v_workforce_summary,
    'recruitment_crm_summary', v_recruitment_crm_summary,
    'finance_summary', v_finance_summary
  );
end;
$function$;

revoke all on function public.project_hub_get_project_detail_v1(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.project_hub_get_project_detail_v1(uuid, uuid, text)
  to service_role;

create or replace function public.project_hub_create_project_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_display_name text,
  p_lifecycle_status text default 'ACTIVE',
  p_priority_level text default 'NORMAL',
  p_customer_name text default null,
  p_manufacturing_industry text default null,
  p_default_province_id uuid default null,
  p_default_industrial_park_id uuid default null,
  p_rehire_policy text default 'ALLOWED',
  p_rehire_cooldown_days integer default null,
  p_operational_notes text default null,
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
  v_authority text;
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_display_name text := nullif(pg_catalog.btrim(coalesce(p_display_name, '')), '');
  v_lifecycle text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_lifecycle_status, 'ACTIVE')));
  v_priority text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_priority_level, 'NORMAL')));
  v_customer text := nullif(pg_catalog.btrim(coalesce(p_customer_name, '')), '');
  v_industry text := nullif(pg_catalog.btrim(coalesce(p_manufacturing_industry, '')), '');
  v_rehire_policy text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_rehire_policy, 'ALLOWED')));
  v_cooldown integer := p_rehire_cooldown_days;
  v_notes text := nullif(pg_catalog.btrim(coalesce(p_operational_notes, '')), '');
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_prior jsonb;
  v_reason_id uuid;
  v_project public.direct_entry_projects%rowtype;
  v_revision_id uuid;
  v_result jsonb;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null) then
    v_authority := 'entry_admin';
  elsif public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'catalog_master_manage', 'ALL', null) then
    v_authority := 'catalog_master_manage';
  else
    raise exception 'PROJECT_ADMIN_DENIED' using errcode = '42501';
  end if;

  if v_project_id is null or v_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'PROJECT_ID_INVALID' using errcode = '22023';
  end if;
  if v_display_name is null
     or pg_catalog.length(v_display_name) not between 1 and 256
     or v_display_name ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'PROJECT_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;
  if v_lifecycle not in ('PREPARING', 'ACTIVE', 'PAUSED', 'CLOSED') then
    raise exception 'PROJECT_LIFECYCLE_STATUS_INVALID' using errcode = '22023';
  end if;
  if v_priority not in ('URGENT', 'HIGH', 'NORMAL') then
    raise exception 'PROJECT_PRIORITY_LEVEL_INVALID' using errcode = '22023';
  end if;
  if v_customer is not null and (
    pg_catalog.length(v_customer) not between 1 and 256
    or v_customer ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
  ) then
    raise exception 'PROJECT_CUSTOMER_NAME_INVALID' using errcode = '22023';
  end if;
  if v_industry is not null and (
    pg_catalog.length(v_industry) not between 1 and 256
    or v_industry ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
  ) then
    raise exception 'PROJECT_INDUSTRY_INVALID' using errcode = '22023';
  end if;
  if v_rehire_policy not in ('ALLOWED', 'AFTER_COOLDOWN', 'NOT_ALLOWED') then
    raise exception 'PROJECT_REHIRE_POLICY_INVALID' using errcode = '22023';
  end if;
  if v_rehire_policy = 'AFTER_COOLDOWN' then
    if v_cooldown is null or v_cooldown not between 1 and 3650 then
      raise exception 'PROJECT_REHIRE_COOLDOWN_INVALID' using errcode = '22023';
    end if;
  else
    if v_cooldown is not null then
      raise exception 'PROJECT_REHIRE_COOLDOWN_INVALID' using errcode = '22023';
    end if;
  end if;
  if v_notes is not null and (
    pg_catalog.length(v_notes) not between 1 and 4000
    or v_notes ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
  ) then
    raise exception 'PROJECT_OPERATIONAL_NOTES_INVALID' using errcode = '22023';
  end if;
  if v_reason is null
     or pg_catalog.length(v_reason) not between 1 and 4000
     or v_reason ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'REASON_REQUIRED' using errcode = '22023';
  end if;
  if v_idem is null or pg_catalog.length(v_idem) not between 1 and 128 then
    raise exception 'IDEMPOTENCY_KEY_REQUIRED' using errcode = '22023';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id,
    'project_hub_create',
    v_idem,
    public.direct_entry_payload_hash(
      pg_catalog.jsonb_build_object(
        'project_id', v_project_id,
        'display_name', v_display_name,
        'lifecycle_status', v_lifecycle,
        'priority_level', v_priority,
        'customer_name', v_customer,
        'manufacturing_industry', v_industry,
        'default_province_id', p_default_province_id,
        'default_industrial_park_id', p_default_industrial_park_id,
        'rehire_policy', v_rehire_policy,
        'rehire_cooldown_days', v_cooldown,
        'operational_notes', v_notes,
        'reason', v_reason
      )
    )
  );
  if v_prior is not null then
    return v_prior;
  end if;

  if exists (select 1 from public.direct_entry_projects p where p.project_id = v_project_id) then
    raise exception 'PROJECT_ALREADY_EXISTS' using errcode = '23505';
  end if;

  if p_default_province_id is not null and not exists (
    select 1 from public.administrative_provinces ap where ap.province_id = p_default_province_id
  ) then
    raise exception 'PROVINCE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if p_default_industrial_park_id is not null and not exists (
    select 1 from public.industrial_parks ip where ip.industrial_park_id = p_default_industrial_park_id
  ) then
    raise exception 'INDUSTRIAL_PARK_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_reason_id := public.direct_entry_reason(p_app_user_id, v_reason);

  insert into public.direct_entry_projects (
    project_id,
    display_name,
    active,
    version,
    lifecycle_status,
    priority_level,
    customer_name,
    manufacturing_industry,
    default_province_id,
    default_industrial_park_id,
    rehire_policy,
    rehire_cooldown_days,
    operational_notes,
    updated_at
  )
  values (
    v_project_id,
    v_display_name,
    (v_lifecycle = 'ACTIVE'),
    1,
    v_lifecycle,
    v_priority,
    v_customer,
    v_industry,
    p_default_province_id,
    p_default_industrial_park_id,
    v_rehire_policy,
    v_cooldown,
    v_notes,
    pg_catalog.clock_timestamp()
  )
  returning * into v_project;

  v_revision_id := public.direct_entry_write_project_revision(
    v_project.project_id,
    v_project.version,
    p_app_user_id,
    v_reason_id,
    null,
    public.direct_entry_project_snapshot(v_project)
  );

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields, project_revision_id
  ) values (
    p_auth_subject, p_app_user_id, 'project_hub_create', v_authority,
    v_project.project_id, 'all', 'APPLIED', v_reason_id,
    array['project_id', 'display_name', 'active', 'lifecycle_status', 'priority_level'],
    v_revision_id
  );

  v_result := pg_catalog.jsonb_build_object(
    'project_id', v_project.project_id,
    'display_name', v_project.display_name,
    'active', v_project.active,
    'version', v_project.version,
    'revision_id', v_revision_id,
    'lifecycle_status', v_project.lifecycle_status,
    'priority_level', v_project.priority_level,
    'customer_name', v_project.customer_name,
    'manufacturing_industry', v_project.manufacturing_industry,
    'default_province_id', v_project.default_province_id,
    'default_industrial_park_id', v_project.default_industrial_park_id,
    'rehire_policy', v_project.rehire_policy,
    'rehire_cooldown_days', v_project.rehire_cooldown_days,
    'operational_notes', v_project.operational_notes,
    'workday_cutoff_day', v_project.workday_cutoff_day,
    'workday_check_window_days', v_project.workday_check_window_days,
    'payroll_publish_day', v_project.payroll_publish_day,
    'payroll_publish_month_offset', v_project.payroll_publish_month_offset,
    'payroll_payout_day', v_project.payroll_payout_day,
    'payroll_payout_month_offset', v_project.payroll_payout_month_offset,
    'created', true
  );

  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'project_hub_create', v_idem, v_result
  );

  return v_result;
end;
$function$;

revoke all on function public.project_hub_create_project_v1(
  uuid, uuid, text, text, text, text, text, text, uuid, uuid, text, integer, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.project_hub_create_project_v1(
  uuid, uuid, text, text, text, text, text, text, uuid, uuid, text, integer, text, text, text
) to service_role;

create or replace function public.project_hub_update_profile_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_expected_version integer,
  p_patch jsonb,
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
  v_authority text;
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_prior jsonb;
  v_current public.direct_entry_projects%rowtype;
  v_after public.direct_entry_projects%rowtype;
  v_before_snap jsonb;
  v_reason_id uuid;
  v_project_version integer;
  v_revision_id uuid;
  v_changed_fields text[] := '{}'::text[];
  v_next_display_name text;
  v_next_lifecycle text;
  v_next_priority text;
  v_next_customer text;
  v_next_industry text;
  v_next_province_id uuid;
  v_next_park_id uuid;
  v_next_rehire_policy text;
  v_next_cooldown integer;
  v_next_notes text;
  v_next_cutoff_day smallint;
  v_next_check_window smallint;
  v_next_publish_day smallint;
  v_next_publish_offset smallint;
  v_next_payout_day smallint;
  v_next_payout_offset smallint;
  v_raw text;
  v_result jsonb;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null) then
    v_authority := 'entry_admin';
  elsif public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'catalog_master_manage', 'ALL', null) then
    v_authority := 'catalog_master_manage';
  else
    raise exception 'PROJECT_ADMIN_DENIED' using errcode = '42501';
  end if;

  if v_project_id is null then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'EXPECTED_VERSION_REQUIRED' using errcode = '22023';
  end if;
  if p_patch is null
     or pg_catalog.jsonb_typeof(p_patch) <> 'object'
     or p_patch = '{}'::jsonb then
    raise exception 'PROJECT_PROFILE_PATCH_INVALID' using errcode = '22023';
  end if;
  if (p_patch - array[
    'display_name',
    'lifecycle_status',
    'priority_level',
    'customer_name',
    'manufacturing_industry',
    'default_province_id',
    'default_industrial_park_id',
    'rehire_policy',
    'rehire_cooldown_days',
    'operational_notes',
    'workday_cutoff_day',
    'workday_check_window_days',
    'payroll_publish_day',
    'payroll_publish_month_offset',
    'payroll_payout_day',
    'payroll_payout_month_offset'
  ]) <> '{}'::jsonb then
    raise exception 'PROJECT_PROFILE_PATCH_INVALID' using errcode = '22023';
  end if;
  if v_reason is null
     or pg_catalog.length(v_reason) not between 1 and 4000
     or v_reason ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'REASON_REQUIRED' using errcode = '22023';
  end if;
  if v_idem is null or pg_catalog.length(v_idem) not between 1 and 128 then
    raise exception 'IDEMPOTENCY_KEY_REQUIRED' using errcode = '22023';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id,
    'project_hub_update_profile',
    v_idem,
    public.direct_entry_payload_hash(
      pg_catalog.jsonb_build_object(
        'project_id', v_project_id,
        'expected_version', p_expected_version,
        'patch', p_patch,
        'reason', v_reason
      )
    )
  );
  if v_prior is not null then
    return v_prior;
  end if;

  begin
    v_current := public.direct_entry_lock_project(v_project_id, p_expected_version);
  exception
    when sqlstate 'P0002' then
      raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
    when sqlstate '40001' or sqlstate 'PT409' then
      raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end;

  v_next_display_name := v_current.display_name;
  v_next_lifecycle := v_current.lifecycle_status;
  v_next_priority := v_current.priority_level;
  v_next_customer := v_current.customer_name;
  v_next_industry := v_current.manufacturing_industry;
  v_next_province_id := v_current.default_province_id;
  v_next_park_id := v_current.default_industrial_park_id;
  v_next_rehire_policy := v_current.rehire_policy;
  v_next_cooldown := v_current.rehire_cooldown_days;
  v_next_notes := v_current.operational_notes;
  v_next_cutoff_day := v_current.workday_cutoff_day;
  v_next_check_window := v_current.workday_check_window_days;
  v_next_publish_day := v_current.payroll_publish_day;
  v_next_publish_offset := v_current.payroll_publish_month_offset;
  v_next_payout_day := v_current.payroll_payout_day;
  v_next_payout_offset := v_current.payroll_payout_month_offset;

  if p_patch ? 'display_name' then
    if pg_catalog.jsonb_typeof(p_patch->'display_name') <> 'string' then
      raise exception 'PROJECT_DISPLAY_NAME_INVALID' using errcode = '22023';
    end if;
    v_next_display_name := nullif(pg_catalog.btrim(p_patch->>'display_name'), '');
    if v_next_display_name is null
       or pg_catalog.length(v_next_display_name) not between 1 and 256
       or v_next_display_name ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
      raise exception 'PROJECT_DISPLAY_NAME_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'lifecycle_status' then
    if pg_catalog.jsonb_typeof(p_patch->'lifecycle_status') <> 'string' then
      raise exception 'PROJECT_LIFECYCLE_STATUS_INVALID' using errcode = '22023';
    end if;
    v_next_lifecycle := pg_catalog.upper(pg_catalog.btrim(p_patch->>'lifecycle_status'));
    if v_next_lifecycle not in ('PREPARING', 'ACTIVE', 'PAUSED', 'CLOSED') then
      raise exception 'PROJECT_LIFECYCLE_STATUS_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'priority_level' then
    if pg_catalog.jsonb_typeof(p_patch->'priority_level') <> 'string' then
      raise exception 'PROJECT_PRIORITY_LEVEL_INVALID' using errcode = '22023';
    end if;
    v_next_priority := pg_catalog.upper(pg_catalog.btrim(p_patch->>'priority_level'));
    if v_next_priority not in ('URGENT', 'HIGH', 'NORMAL') then
      raise exception 'PROJECT_PRIORITY_LEVEL_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'customer_name' then
    if pg_catalog.jsonb_typeof(p_patch->'customer_name') = 'null' then
      v_next_customer := null;
    elsif pg_catalog.jsonb_typeof(p_patch->'customer_name') = 'string' then
      v_next_customer := nullif(pg_catalog.btrim(p_patch->>'customer_name'), '');
      if v_next_customer is not null and (
        pg_catalog.length(v_next_customer) not between 1 and 256
        or v_next_customer ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      ) then
        raise exception 'PROJECT_CUSTOMER_NAME_INVALID' using errcode = '22023';
      end if;
    else
      raise exception 'PROJECT_CUSTOMER_NAME_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'manufacturing_industry' then
    if pg_catalog.jsonb_typeof(p_patch->'manufacturing_industry') = 'null' then
      v_next_industry := null;
    elsif pg_catalog.jsonb_typeof(p_patch->'manufacturing_industry') = 'string' then
      v_next_industry := nullif(pg_catalog.btrim(p_patch->>'manufacturing_industry'), '');
      if v_next_industry is not null and (
        pg_catalog.length(v_next_industry) not between 1 and 256
        or v_next_industry ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      ) then
        raise exception 'PROJECT_INDUSTRY_INVALID' using errcode = '22023';
      end if;
    else
      raise exception 'PROJECT_INDUSTRY_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'default_province_id' then
    if pg_catalog.jsonb_typeof(p_patch->'default_province_id') = 'null' then
      v_next_province_id := null;
    elsif pg_catalog.jsonb_typeof(p_patch->'default_province_id') = 'string' then
      v_raw := nullif(pg_catalog.btrim(p_patch->>'default_province_id'), '');
      if v_raw is null then
        v_next_province_id := null;
      else
        begin
          v_next_province_id := v_raw::uuid;
        exception when others then
          raise exception 'PROVINCE_ID_INVALID' using errcode = '22023';
        end;
        if not exists (select 1 from public.administrative_provinces ap where ap.province_id = v_next_province_id) then
          raise exception 'PROVINCE_NOT_FOUND' using errcode = 'P0002';
        end if;
      end if;
    else
      raise exception 'PROVINCE_ID_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'default_industrial_park_id' then
    if pg_catalog.jsonb_typeof(p_patch->'default_industrial_park_id') = 'null' then
      v_next_park_id := null;
    elsif pg_catalog.jsonb_typeof(p_patch->'default_industrial_park_id') = 'string' then
      v_raw := nullif(pg_catalog.btrim(p_patch->>'default_industrial_park_id'), '');
      if v_raw is null then
        v_next_park_id := null;
      else
        begin
          v_next_park_id := v_raw::uuid;
        exception when others then
          raise exception 'INDUSTRIAL_PARK_ID_INVALID' using errcode = '22023';
        end;
        if not exists (select 1 from public.industrial_parks ip where ip.industrial_park_id = v_next_park_id) then
          raise exception 'INDUSTRIAL_PARK_NOT_FOUND' using errcode = 'P0002';
        end if;
      end if;
    else
      raise exception 'INDUSTRIAL_PARK_ID_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'rehire_policy' then
    if pg_catalog.jsonb_typeof(p_patch->'rehire_policy') <> 'string' then
      raise exception 'PROJECT_REHIRE_POLICY_INVALID' using errcode = '22023';
    end if;
    v_next_rehire_policy := pg_catalog.upper(pg_catalog.btrim(p_patch->>'rehire_policy'));
    if v_next_rehire_policy not in ('ALLOWED', 'AFTER_COOLDOWN', 'NOT_ALLOWED') then
      raise exception 'PROJECT_REHIRE_POLICY_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'rehire_cooldown_days' then
    if pg_catalog.jsonb_typeof(p_patch->'rehire_cooldown_days') = 'null' then
      v_next_cooldown := null;
    elsif pg_catalog.jsonb_typeof(p_patch->'rehire_cooldown_days') = 'number' then
      if (p_patch->>'rehire_cooldown_days') !~ '^-?[0-9]+$' then
        raise exception 'PROJECT_REHIRE_COOLDOWN_INVALID' using errcode = '22023';
      end if;
      v_next_cooldown := (p_patch->>'rehire_cooldown_days')::integer;
    else
      raise exception 'PROJECT_REHIRE_COOLDOWN_INVALID' using errcode = '22023';
    end if;
  elsif v_next_rehire_policy <> 'AFTER_COOLDOWN' then
    v_next_cooldown := null;
  end if;

  if v_next_rehire_policy = 'AFTER_COOLDOWN' then
    if v_next_cooldown is null or v_next_cooldown not between 1 and 3650 then
      raise exception 'PROJECT_REHIRE_COOLDOWN_INVALID' using errcode = '22023';
    end if;
  elsif v_next_cooldown is not null then
    raise exception 'PROJECT_REHIRE_COOLDOWN_INVALID' using errcode = '22023';
  end if;

  if p_patch ? 'operational_notes' then
    if pg_catalog.jsonb_typeof(p_patch->'operational_notes') = 'null' then
      v_next_notes := null;
    elsif pg_catalog.jsonb_typeof(p_patch->'operational_notes') = 'string' then
      v_next_notes := nullif(pg_catalog.btrim(p_patch->>'operational_notes'), '');
      if v_next_notes is not null and (
        pg_catalog.length(v_next_notes) not between 1 and 4000
        or v_next_notes ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      ) then
        raise exception 'PROJECT_OPERATIONAL_NOTES_INVALID' using errcode = '22023';
      end if;
    else
      raise exception 'PROJECT_OPERATIONAL_NOTES_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'workday_cutoff_day' then
    if pg_catalog.jsonb_typeof(p_patch->'workday_cutoff_day') = 'null' then
      v_next_cutoff_day := null;
    elsif pg_catalog.jsonb_typeof(p_patch->'workday_cutoff_day') = 'number'
          and (p_patch->>'workday_cutoff_day') ~ '^[0-9]+$' then
      v_next_cutoff_day := (p_patch->>'workday_cutoff_day')::smallint;
    else
      raise exception 'PROJECT_PAYROLL_SCHEDULE_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'workday_check_window_days' then
    if pg_catalog.jsonb_typeof(p_patch->'workday_check_window_days') = 'null' then
      v_next_check_window := null;
    elsif pg_catalog.jsonb_typeof(p_patch->'workday_check_window_days') = 'number'
          and (p_patch->>'workday_check_window_days') ~ '^[0-9]+$' then
      v_next_check_window := (p_patch->>'workday_check_window_days')::smallint;
    else
      raise exception 'PROJECT_PAYROLL_SCHEDULE_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'payroll_publish_day' then
    if pg_catalog.jsonb_typeof(p_patch->'payroll_publish_day') = 'null' then
      v_next_publish_day := null;
    elsif pg_catalog.jsonb_typeof(p_patch->'payroll_publish_day') = 'number'
          and (p_patch->>'payroll_publish_day') ~ '^[0-9]+$' then
      v_next_publish_day := (p_patch->>'payroll_publish_day')::smallint;
    else
      raise exception 'PROJECT_PAYROLL_SCHEDULE_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'payroll_publish_month_offset' then
    if pg_catalog.jsonb_typeof(p_patch->'payroll_publish_month_offset') = 'number'
       and (p_patch->>'payroll_publish_month_offset') ~ '^[0-9]+$' then
      v_next_publish_offset := (p_patch->>'payroll_publish_month_offset')::smallint;
    else
      raise exception 'PROJECT_PAYROLL_SCHEDULE_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'payroll_payout_day' then
    if pg_catalog.jsonb_typeof(p_patch->'payroll_payout_day') = 'null' then
      v_next_payout_day := null;
    elsif pg_catalog.jsonb_typeof(p_patch->'payroll_payout_day') = 'number'
          and (p_patch->>'payroll_payout_day') ~ '^[0-9]+$' then
      v_next_payout_day := (p_patch->>'payroll_payout_day')::smallint;
    else
      raise exception 'PROJECT_PAYROLL_SCHEDULE_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_patch ? 'payroll_payout_month_offset' then
    if pg_catalog.jsonb_typeof(p_patch->'payroll_payout_month_offset') = 'number'
       and (p_patch->>'payroll_payout_month_offset') ~ '^[0-9]+$' then
      v_next_payout_offset := (p_patch->>'payroll_payout_month_offset')::smallint;
    else
      raise exception 'PROJECT_PAYROLL_SCHEDULE_INVALID' using errcode = '22023';
    end if;
  end if;

  if (v_next_cutoff_day is not null and v_next_cutoff_day not between 1 and 31)
     or (v_next_check_window is not null and v_next_check_window not between 1 and 15)
     or (v_next_publish_day is not null and v_next_publish_day not between 1 and 31)
     or v_next_publish_offset not in (0, 1)
     or (v_next_payout_day is not null and v_next_payout_day not between 1 and 31)
     or v_next_payout_offset not in (0, 1) then
    raise exception 'PROJECT_PAYROLL_SCHEDULE_INVALID' using errcode = '22023';
  end if;

  if v_next_publish_day is not null
     and v_next_payout_day is not null
     and (v_next_payout_offset * 31 + v_next_payout_day) < (v_next_publish_offset * 31 + v_next_publish_day) then
    raise exception 'PROJECT_PAYROLL_SCHEDULE_ORDER_INVALID' using errcode = '22023';
  end if;

  if v_next_display_name is not distinct from v_current.display_name
     and v_next_lifecycle is not distinct from v_current.lifecycle_status
     and v_next_priority is not distinct from v_current.priority_level
     and v_next_customer is not distinct from v_current.customer_name
     and v_next_industry is not distinct from v_current.manufacturing_industry
     and v_next_province_id is not distinct from v_current.default_province_id
     and v_next_park_id is not distinct from v_current.default_industrial_park_id
     and v_next_rehire_policy is not distinct from v_current.rehire_policy
     and v_next_cooldown is not distinct from v_current.rehire_cooldown_days
     and v_next_notes is not distinct from v_current.operational_notes
     and v_next_cutoff_day is not distinct from v_current.workday_cutoff_day
     and v_next_check_window is not distinct from v_current.workday_check_window_days
     and v_next_publish_day is not distinct from v_current.payroll_publish_day
     and v_next_publish_offset is not distinct from v_current.payroll_publish_month_offset
     and v_next_payout_day is not distinct from v_current.payroll_payout_day
     and v_next_payout_offset is not distinct from v_current.payroll_payout_month_offset then
    raise exception 'PROJECT_PROFILE_UNCHANGED' using errcode = '22023';
  end if;

  if v_next_display_name is distinct from v_current.display_name then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'display_name');
  end if;
  if v_next_lifecycle is distinct from v_current.lifecycle_status then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'lifecycle_status');
    if (v_next_lifecycle = 'ACTIVE') is distinct from v_current.active then
      v_changed_fields := pg_catalog.array_append(v_changed_fields, 'active');
    end if;
  end if;
  if v_next_priority is distinct from v_current.priority_level then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'priority_level');
  end if;
  if v_next_customer is distinct from v_current.customer_name then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'customer_name');
  end if;
  if v_next_industry is distinct from v_current.manufacturing_industry then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'manufacturing_industry');
  end if;
  if v_next_province_id is distinct from v_current.default_province_id then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'default_province_id');
  end if;
  if v_next_park_id is distinct from v_current.default_industrial_park_id then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'default_industrial_park_id');
  end if;
  if v_next_rehire_policy is distinct from v_current.rehire_policy then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'rehire_policy');
  end if;
  if v_next_cooldown is distinct from v_current.rehire_cooldown_days then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'rehire_cooldown_days');
  end if;
  if v_next_notes is distinct from v_current.operational_notes then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'operational_notes');
  end if;
  if v_next_cutoff_day is distinct from v_current.workday_cutoff_day then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'workday_cutoff_day');
  end if;
  if v_next_check_window is distinct from v_current.workday_check_window_days then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'workday_check_window_days');
  end if;
  if v_next_publish_day is distinct from v_current.payroll_publish_day then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'payroll_publish_day');
  end if;
  if v_next_publish_offset is distinct from v_current.payroll_publish_month_offset then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'payroll_publish_month_offset');
  end if;
  if v_next_payout_day is distinct from v_current.payroll_payout_day then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'payroll_payout_day');
  end if;
  if v_next_payout_offset is distinct from v_current.payroll_payout_month_offset then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'payroll_payout_month_offset');
  end if;

  v_before_snap := public.direct_entry_project_snapshot(v_current);
  v_reason_id := public.direct_entry_reason(p_app_user_id, v_reason);

  update public.direct_entry_projects
     set display_name = v_next_display_name,
         active = (v_next_lifecycle = 'ACTIVE'),
         lifecycle_status = v_next_lifecycle,
         priority_level = v_next_priority,
         customer_name = v_next_customer,
         manufacturing_industry = v_next_industry,
         default_province_id = v_next_province_id,
         default_industrial_park_id = v_next_park_id,
         rehire_policy = v_next_rehire_policy,
         rehire_cooldown_days = v_next_cooldown,
         operational_notes = v_next_notes,
         workday_cutoff_day = v_next_cutoff_day,
         workday_check_window_days = v_next_check_window,
         payroll_publish_day = v_next_publish_day,
         payroll_publish_month_offset = v_next_publish_offset,
         payroll_payout_day = v_next_payout_day,
         payroll_payout_month_offset = v_next_payout_offset,
         updated_at = pg_catalog.clock_timestamp()
   where project_id = v_project_id
  returning * into v_after;

  select b.project_version, b.revision_id
    into v_project_version, v_revision_id
    from public.direct_entry_bump_project_version(
      v_project_id,
      p_app_user_id,
      v_reason_id,
      v_before_snap,
      public.direct_entry_project_snapshot(v_after)
    ) b;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields, project_revision_id
  ) values (
    p_auth_subject, p_app_user_id, 'project_hub_update_profile', v_authority,
    v_project_id, 'all', 'APPLIED', v_reason_id,
    pg_catalog.array_append(v_changed_fields, 'version'),
    v_revision_id
  );

  v_result := pg_catalog.jsonb_build_object(
    'project_id', v_after.project_id,
    'display_name', v_after.display_name,
    'active', v_after.active,
    'version', v_project_version,
    'revision_id', v_revision_id,
    'lifecycle_status', v_after.lifecycle_status,
    'priority_level', v_after.priority_level,
    'customer_name', v_after.customer_name,
    'manufacturing_industry', v_after.manufacturing_industry,
    'default_province_id', v_after.default_province_id,
    'default_industrial_park_id', v_after.default_industrial_park_id,
    'rehire_policy', v_after.rehire_policy,
    'rehire_cooldown_days', v_after.rehire_cooldown_days,
    'operational_notes', v_after.operational_notes,
    'workday_cutoff_day', v_after.workday_cutoff_day,
    'workday_check_window_days', v_after.workday_check_window_days,
    'payroll_publish_day', v_after.payroll_publish_day,
    'payroll_publish_month_offset', v_after.payroll_publish_month_offset,
    'payroll_payout_day', v_after.payroll_payout_day,
    'payroll_payout_month_offset', v_after.payroll_payout_month_offset
  );

  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'project_hub_update_profile', v_idem, v_result
  );

  return v_result;
end;
$function$;

revoke all on function public.project_hub_update_profile_v1(
  uuid, uuid, text, integer, jsonb, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.project_hub_update_profile_v1(
  uuid, uuid, text, integer, jsonb, text, text
) to service_role;

create or replace function public.project_hub_list_timeline_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_limit integer default 30,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_limit integer := coalesce(p_limit, 30);
  v_offset integer := coalesce(p_offset, 0);
  v_perms jsonb;
  v_can_view_finance boolean := false;
  v_can_view_governance boolean := false;
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_project_id is null or not exists (
    select 1 from public.direct_entry_projects p where p.project_id = v_project_id
  ) then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_limit < 1 or v_limit > 100 or v_offset < 0 then
    raise exception 'PROJECT_HUB_FILTER_INVALID' using errcode = '22023';
  end if;

  v_perms := public.project_hub__internal_resolve_permissions(
    p_auth_subject, p_app_user_id, v_project_id
  );
  v_can_view_finance := coalesce((v_perms->>'can_view_finance_summary')::boolean, false);
  v_can_view_governance := (
    coalesce((v_perms->>'can_edit_master')::boolean, false)
    or coalesce((v_perms->>'can_edit_gps')::boolean, false)
    or coalesce((v_perms->>'can_manage_pms')::boolean, false)
    or coalesce((v_perms->>'can_manage_team_scopes')::boolean, false)
    or coalesce((v_perms->>'can_manage_media')::boolean, false)
  );

  with rev_events as (
    select r.*,
           au.display_name as actor_raw_name,
           rr.reason_text,
           exists (
             select 1
               from public.direct_entry_audit_events ae
              where ae.project_revision_id = r.revision_id
                and ae.action = 'project_hub_update_payroll_schedule'
           ) as is_payroll_schedule_edit
      from public.direct_entry_project_revisions r
      join public.direct_entry_app_users au
        on au.app_user_id = r.actor_user_id
      left join public.direct_entry_restricted_reasons rr
        on rr.reason_id = r.reason_id
     where r.project_id = v_project_id
  ),
  events_all as (
    select r.revision_id::text as event_id,
           'PROJECT_REVISION'::text as event_kind,
           r.created_at as occurred_at,
           r.actor_user_id,
           coalesce(
             public.project_hub__internal_resolve_display_name(r.actor_user_id, r.actor_raw_name),
             r.actor_raw_name,
             r.actor_user_id::text
           ) as actor_display_name,
           case
             when v_can_view_governance or (v_can_view_finance and r.is_payroll_schedule_edit)
               then r.reason_text
             else null
           end as reason,
           case
             when r.before_snapshot is null then 'Tạo hồ sơ dự án'
             when (r.after_snapshot ? 'assignment_change') then 'Cập nhật phân công QLDA (v' || r.version || ')'
             when r.is_payroll_schedule_edit then 'Cập nhật lịch công–lương dự án (v' || r.version || ')'
             else 'Cập nhật hồ sơ dự án (v' || r.version || ')'
           end as summary,
           pg_catalog.jsonb_build_object(
             'version', r.version,
             'before_snapshot', case
               when v_can_view_governance or (v_can_view_finance and r.is_payroll_schedule_edit)
                 then public.project_hub__internal_normalize_revision_snapshot(r.before_snapshot)
               else null
             end,
             'after_snapshot', case
               when v_can_view_governance or (v_can_view_finance and r.is_payroll_schedule_edit)
                 then public.project_hub__internal_normalize_revision_snapshot(r.after_snapshot)
               else null
             end
           ) as metadata
      from rev_events r

    union all

    select (s.mapping_id::text || ':grant') as event_id,
           'TEAM_SCOPE_GRANTED'::text as event_kind,
           s.created_at as occurred_at,
           s.granted_by_user_id as actor_user_id,
           coalesce(
             public.project_hub__internal_resolve_display_name(s.granted_by_user_id, gu.display_name),
             gu.display_name,
             s.granted_by_user_id::text
           ) as actor_display_name,
           case when v_can_view_governance then gr.reason_text else null end as reason,
           'Phân quyền tổ đội: ' || t.display_name as summary,
           pg_catalog.jsonb_build_object(
             'mapping_id', s.mapping_id,
             'team_id', s.team_id,
             'team_code', t.code,
             'team_display_name', t.display_name,
             'valid_from', s.valid_from::text,
             'version', s.version
           ) as metadata
      from public.direct_entry_project_team_scopes s
      join public.teams t
        on t.team_id = s.team_id
      join public.direct_entry_app_users gu
        on gu.app_user_id = s.granted_by_user_id
      left join public.direct_entry_restricted_reasons gr
        on gr.reason_id = s.reason_id
     where s.project_id = v_project_id

    union all

    select (s.mapping_id::text || ':revoke') as event_id,
           'TEAM_SCOPE_REVOKED'::text as event_kind,
           s.revoked_at as occurred_at,
           s.revoked_by_user_id as actor_user_id,
           coalesce(
             public.project_hub__internal_resolve_display_name(s.revoked_by_user_id, ru.display_name),
             ru.display_name,
             s.revoked_by_user_id::text
           ) as actor_display_name,
           case when v_can_view_governance then rr.reason_text else null end as reason,
           'Thu hồi tổ đội: ' || t.display_name as summary,
           pg_catalog.jsonb_build_object(
             'mapping_id', s.mapping_id,
             'team_id', s.team_id,
             'team_code', t.code,
             'team_display_name', t.display_name,
             'valid_to', case when s.valid_to is null then null else s.valid_to::text end,
             'version', s.version
           ) as metadata
      from public.direct_entry_project_team_scopes s
      join public.teams t
        on t.team_id = s.team_id
      join public.direct_entry_app_users ru
        on ru.app_user_id = s.revoked_by_user_id
      left join public.direct_entry_restricted_reasons rr
        on rr.reason_id = s.revoke_reason_id
     where s.project_id = v_project_id
       and s.revoked_at is not null

    union all

    select (pa.assignment_id::text || ':assign') as event_id,
           'ACCOUNTANT_ASSIGNED'::text as event_kind,
           pa.created_at as occurred_at,
           pa.assigned_by_user_id as actor_user_id,
           coalesce(
             public.project_hub__internal_resolve_display_name(pa.assigned_by_user_id, aby.display_name),
             aby.display_name,
             pa.assigned_by_user_id::text
           ) as actor_display_name,
           case when v_can_view_finance then pa.assign_reason else null end as reason,
           'Phân công kế toán dự án: ' || coalesce(
             public.project_hub__internal_resolve_display_name(pa.accountant_user_id, acc.display_name),
             acc.display_name,
             pa.accountant_user_id::text
           ) as summary,
           pg_catalog.jsonb_build_object(
             'assignment_id', pa.assignment_id,
             'accountant_user_id', pa.accountant_user_id,
             'accountant_display_name', coalesce(
               public.project_hub__internal_resolve_display_name(pa.accountant_user_id, acc.display_name),
               acc.display_name,
               pa.accountant_user_id::text
             ),
             'valid_from', pa.valid_from::text,
             'version', pa.version
           ) as metadata
      from public.vendor_finance_project_accountants pa
      join public.direct_entry_app_users aby
        on aby.app_user_id = pa.assigned_by_user_id
      join public.direct_entry_app_users acc
        on acc.app_user_id = pa.accountant_user_id
     where pa.project_id = v_project_id

    union all

    select (pa.assignment_id::text || ':end') as event_id,
           'ACCOUNTANT_ENDED'::text as event_kind,
           pa.ended_at as occurred_at,
           pa.ended_by_user_id as actor_user_id,
           coalesce(
             public.project_hub__internal_resolve_display_name(pa.ended_by_user_id, eby.display_name),
             eby.display_name,
             pa.ended_by_user_id::text
           ) as actor_display_name,
           case when v_can_view_finance then pa.end_reason else null end as reason,
           'Kết thúc kế toán dự án: ' || coalesce(
             public.project_hub__internal_resolve_display_name(pa.accountant_user_id, acc.display_name),
             acc.display_name,
             pa.accountant_user_id::text
           ) as summary,
           pg_catalog.jsonb_build_object(
             'assignment_id', pa.assignment_id,
             'accountant_user_id', pa.accountant_user_id,
             'accountant_display_name', coalesce(
               public.project_hub__internal_resolve_display_name(pa.accountant_user_id, acc.display_name),
               acc.display_name,
               pa.accountant_user_id::text
             ),
             'valid_to', case when pa.valid_to is null then null else pa.valid_to::text end,
             'version', pa.version
           ) as metadata
      from public.vendor_finance_project_accountants pa
      join public.direct_entry_app_users eby
        on eby.app_user_id = pa.ended_by_user_id
      join public.direct_entry_app_users acc
        on acc.app_user_id = pa.accountant_user_id
     where pa.project_id = v_project_id
       and pa.ended_at is not null
  ),
  paged_events as (
    select ea.*
      from events_all ea
     order by ea.occurred_at desc, ea.event_id desc
     limit v_limit offset v_offset
  )
  select (select pg_catalog.count(*)::integer from events_all),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'event_id', pe.event_id,
                        'event_kind', pe.event_kind,
                        'occurred_at', public.project_hub__internal_iso_utc(pe.occurred_at),
                        'actor_user_id', pe.actor_user_id,
                        'actor_display_name', pe.actor_display_name,
                        'reason', pe.reason,
                        'summary', pe.summary,
                        'metadata', pe.metadata
                      )
                      order by pe.occurred_at desc, pe.event_id desc
                    )
               from paged_events pe
           ),
           '[]'::jsonb
         )
    into v_total, v_items;

  return pg_catalog.jsonb_build_object(
    'project_id', v_project_id,
    'total_count', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'has_more', ((v_offset + pg_catalog.jsonb_array_length(v_items)) < v_total),
    'items', v_items
  );
end;
$function$;

revoke all on function public.project_hub_list_timeline_v1(uuid, uuid, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.project_hub_list_timeline_v1(uuid, uuid, text, integer, integer)
  to service_role;

-- NEW Dedicated RPC: public.project_hub_update_payroll_schedule_v1
create or replace function public.project_hub_update_payroll_schedule_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_expected_version integer,
  p_workday_cutoff_day smallint default null,
  p_workday_check_window_days smallint default null,
  p_payroll_publish_day smallint default null,
  p_payroll_publish_month_offset smallint default 1,
  p_payroll_payout_day smallint default null,
  p_payroll_payout_month_offset smallint default 1,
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
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_authority text;
  v_publish_offset smallint := coalesce(p_payroll_publish_month_offset, 1);
  v_payout_offset smallint := coalesce(p_payroll_payout_month_offset, 1);
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_prior jsonb;
  v_current public.direct_entry_projects%rowtype;
  v_after public.direct_entry_projects%rowtype;
  v_before_snap jsonb;
  v_reason_id uuid;
  v_project_version integer;
  v_revision_id uuid;
  v_changed_fields text[] := '{}'::text[];
  v_result jsonb;
begin
  perform public.project_hub__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_project_id is null then
    raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_authority := public.project_hub__internal_payroll_schedule_authority(p_app_user_id, v_project_id);
  if v_authority is null then
    raise exception 'PROJECT_PAYROLL_SCHEDULE_DENIED' using errcode = '42501';
  end if;

  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'EXPECTED_VERSION_REQUIRED' using errcode = '22023';
  end if;

  if (p_workday_cutoff_day is not null and p_workday_cutoff_day not between 1 and 31)
     or (p_workday_check_window_days is not null and p_workday_check_window_days not between 1 and 15)
     or (p_payroll_publish_day is not null and p_payroll_publish_day not between 1 and 31)
     or v_publish_offset not in (0, 1)
     or (p_payroll_payout_day is not null and p_payroll_payout_day not between 1 and 31)
     or v_payout_offset not in (0, 1) then
    raise exception 'PROJECT_PAYROLL_SCHEDULE_INVALID' using errcode = '22023';
  end if;

  if p_payroll_publish_day is not null
     and p_payroll_payout_day is not null
     and (v_payout_offset * 31 + p_payroll_payout_day) < (v_publish_offset * 31 + p_payroll_publish_day) then
    raise exception 'PROJECT_PAYROLL_SCHEDULE_ORDER_INVALID' using errcode = '22023';
  end if;

  if v_reason is null
     or pg_catalog.length(v_reason) not between 1 and 4000
     or v_reason ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'REASON_REQUIRED' using errcode = '22023';
  end if;
  if v_idem is null or pg_catalog.length(v_idem) not between 1 and 128 then
    raise exception 'IDEMPOTENCY_KEY_REQUIRED' using errcode = '22023';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id,
    'project_hub_update_payroll_schedule',
    v_idem,
    public.direct_entry_payload_hash(
      pg_catalog.jsonb_build_object(
        'project_id', v_project_id,
        'expected_version', p_expected_version,
        'workday_cutoff_day', p_workday_cutoff_day,
        'workday_check_window_days', p_workday_check_window_days,
        'payroll_publish_day', p_payroll_publish_day,
        'payroll_publish_month_offset', v_publish_offset,
        'payroll_payout_day', p_payroll_payout_day,
        'payroll_payout_month_offset', v_payout_offset,
        'reason', v_reason
      )
    )
  );
  if v_prior is not null then
    return v_prior;
  end if;

  begin
    v_current := public.direct_entry_lock_project(v_project_id, p_expected_version);
  exception
    when sqlstate 'P0002' then
      raise exception 'PROJECT_NOT_FOUND' using errcode = 'P0002';
    when sqlstate '40001' or sqlstate 'PT409' then
      raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end;

  if p_workday_cutoff_day is not distinct from v_current.workday_cutoff_day
     and p_workday_check_window_days is not distinct from v_current.workday_check_window_days
     and p_payroll_publish_day is not distinct from v_current.payroll_publish_day
     and v_publish_offset is not distinct from v_current.payroll_publish_month_offset
     and p_payroll_payout_day is not distinct from v_current.payroll_payout_day
     and v_payout_offset is not distinct from v_current.payroll_payout_month_offset then
    raise exception 'PROJECT_PROFILE_UNCHANGED' using errcode = '22023';
  end if;

  if p_workday_cutoff_day is distinct from v_current.workday_cutoff_day then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'workday_cutoff_day');
  end if;
  if p_workday_check_window_days is distinct from v_current.workday_check_window_days then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'workday_check_window_days');
  end if;
  if p_payroll_publish_day is distinct from v_current.payroll_publish_day then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'payroll_publish_day');
  end if;
  if v_publish_offset is distinct from v_current.payroll_publish_month_offset then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'payroll_publish_month_offset');
  end if;
  if p_payroll_payout_day is distinct from v_current.payroll_payout_day then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'payroll_payout_day');
  end if;
  if v_payout_offset is distinct from v_current.payroll_payout_month_offset then
    v_changed_fields := pg_catalog.array_append(v_changed_fields, 'payroll_payout_month_offset');
  end if;

  v_before_snap := public.direct_entry_project_snapshot(v_current);
  v_reason_id := public.direct_entry_reason(p_app_user_id, v_reason);

  update public.direct_entry_projects
     set workday_cutoff_day = p_workday_cutoff_day,
         workday_check_window_days = p_workday_check_window_days,
         payroll_publish_day = p_payroll_publish_day,
         payroll_publish_month_offset = v_publish_offset,
         payroll_payout_day = p_payroll_payout_day,
         payroll_payout_month_offset = v_payout_offset,
         updated_at = v_now
   where project_id = v_project_id
  returning * into v_after;

  select b.project_version, b.revision_id
    into v_project_version, v_revision_id
    from public.direct_entry_bump_project_version(
      v_project_id,
      p_app_user_id,
      v_reason_id,
      v_before_snap,
      public.direct_entry_project_snapshot(v_after)
    ) b;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields, project_revision_id
  ) values (
    p_auth_subject, p_app_user_id, 'project_hub_update_payroll_schedule', v_authority,
    v_project_id, 'all', 'APPLIED', v_reason_id,
    pg_catalog.array_append(v_changed_fields, 'version'),
    v_revision_id
  );

  v_result := pg_catalog.jsonb_build_object(
    'project_id', v_after.project_id,
    'version', v_project_version,
    'revision_id', v_revision_id,
    'workday_cutoff_day', v_after.workday_cutoff_day,
    'workday_check_window_days', v_after.workday_check_window_days,
    'payroll_publish_day', v_after.payroll_publish_day,
    'payroll_publish_month_offset', v_after.payroll_publish_month_offset,
    'payroll_payout_day', v_after.payroll_payout_day,
    'payroll_payout_month_offset', v_after.payroll_payout_month_offset,
    'updated_at', public.project_hub__internal_iso_utc(v_after.updated_at)
  );

  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'project_hub_update_payroll_schedule', v_idem, v_result
  );

  return v_result;
end;
$function$;

revoke all on function public.project_hub_update_payroll_schedule_v1(
  uuid, uuid, text, integer, smallint, smallint, smallint, smallint, smallint, smallint, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.project_hub_update_payroll_schedule_v1(
  uuid, uuid, text, integer, smallint, smallint, smallint, smallint, smallint, smallint, text, text
) to service_role;

-- =============================================================================
-- SECTION 6: Updated & New Workday Payroll RPCs (service_role ONLY)
-- =============================================================================

create or replace function public.workday_payroll_list_batches_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_period_id uuid default null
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
  v_acct_ids text[] := array[]::text[];
  v_batches jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')),
    array[]::text[]
  );
  v_acct_ids := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')),
    array[]::text[]
  );

  select coalesce(
    pg_catalog.jsonb_agg(
      public.workday_payroll__internal_batch_json(b)
      order by b.created_at desc, b.revision desc
    ),
    '[]'::jsonb
  )
    into v_batches
    from public.payroll_import_batches b
   where (p_period_id is null or b.period_id = p_period_id)
     and (
       v_can_all
       or (b.scope_project_id is not null and b.scope_project_id = any(v_acct_ids))
       or (b.scope_project_id is not null and b.scope_project_id = any(v_allowed) and b.status = 'PUBLISHED')
       or (b.scope_project_id is null and b.status = 'PUBLISHED')
     );

  return pg_catalog.jsonb_build_object('batches', v_batches);
end;
$function$;

revoke all on function public.workday_payroll_list_batches_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_list_batches_v1(text, uuid, uuid)
  to service_role;

create or replace function public.workday_payroll_get_batch_v1(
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
  v_scope jsonb;
  v_can_all boolean := false;
  v_allowed text[] := array[]::text[];
  v_acct_ids text[] := array[]::text[];
  v_batch public.payroll_import_batches%rowtype;
  v_period public.workday_recon_periods%rowtype;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')),
    array[]::text[]
  );
  v_acct_ids := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')),
    array[]::text[]
  );

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id;

  if not found then
    raise exception 'WORKDAY_BATCH_NOT_FOUND' using errcode = '22023';
  end if;

  if not v_can_all then
    if v_batch.scope_project_id is not null then
      if not (v_batch.scope_project_id = any(v_allowed)) then
        raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
      end if;
      if v_batch.status <> 'PUBLISHED' and not (v_batch.scope_project_id = any(v_acct_ids)) then
        raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
      end if;
    elsif v_batch.status <> 'PUBLISHED' then
      raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
    end if;
  end if;

  select p.*
    into v_period
    from public.workday_recon_periods p
   where p.period_id = v_batch.period_id;

  return pg_catalog.jsonb_build_object(
    'batch', public.workday_payroll__internal_batch_json(v_batch),
    'period', pg_catalog.jsonb_build_object(
      'period_id', v_period.period_id,
      'period_code', v_period.period_code,
      'label', v_period.label,
      'default_start_date', v_period.default_start_date::text,
      'default_end_date', v_period.default_end_date::text,
      'status', v_period.status
    )
  );
end;
$function$;

revoke all on function public.workday_payroll_get_batch_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_get_batch_v1(text, uuid, uuid)
  to service_role;

create or replace function public.workday_payroll_create_batch_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_period_id uuid,
  p_file_name text,
  p_file_sha256 text,
  p_r2_object_key text,
  p_file_size_bytes bigint,
  p_schema_version text default 'schema_v1',
  p_summary_json jsonb default '{}'::jsonb,
  p_rows jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope_project_id text := nullif(pg_catalog.btrim(coalesce(p_summary_json->>'scope_project_id', '')), '');
  v_period public.workday_recon_periods%rowtype;
  v_next_rev integer := 1;
  v_batch public.payroll_import_batches%rowtype;
  v_rows jsonb := coalesce(p_rows, '[]'::jsonb);
  v_row jsonb;
  v_row_id uuid;
  v_comp_norm text;
  v_rec_norm text;
  v_explicit_proj_id text;
  v_alias_proj_id text;
  v_other_proj_id text;
  v_proj_id text;
  v_rec_uid uuid;
  v_pool_code text;
  v_metric jsonb;
  v_bmonth text;
  v_m_code text;
  v_m_val numeric;
  v_m_unit text;
  v_m_col text;
  v_prev_month text;
begin
  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_scope_project_id
  );

  if pg_catalog.jsonb_typeof(v_rows) <> 'array'
     or coalesce(p_schema_version, 'schema_v1') <> 'schema_v1'
     or coalesce(p_file_size_bytes, 0) not between 1 and 52428800
     or pg_catalog.btrim(coalesce(p_file_name, '')) = ''
     or pg_catalog.btrim(coalesce(p_r2_object_key, '')) = ''
     or coalesce(p_file_sha256, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_scope_project_id is not null and not exists (
    select 1 from public.direct_entry_projects prj where prj.project_id = v_scope_project_id
  ) then
    raise exception 'WORKDAY_PROJECT_NOT_FOUND' using errcode = '22023';
  end if;

  select p.*
    into v_period
    from public.workday_recon_periods p
   where p.period_id = p_period_id
   for update;

  if not found then
    raise exception 'WORKDAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;
  if v_period.status <> 'OPEN' then
    raise exception 'WORKDAY_PERIOD_CLOSED' using errcode = '22023';
  end if;

  v_bmonth := pg_catalog.left(v_period.period_code, 7);
  v_prev_month := pg_catalog.to_char((pg_catalog.to_date(v_bmonth || '-01', 'YYYY-MM-DD') - interval '1 month')::date, 'YYYY-MM');

  if v_scope_project_id is null then
    select coalesce(pg_catalog.max(b.revision), 0) + 1
      into v_next_rev
      from public.payroll_import_batches b
     where b.period_id = p_period_id
       and b.scope_project_id is null;
  else
    select coalesce(pg_catalog.max(b.revision), 0) + 1
      into v_next_rev
      from public.payroll_import_batches b
     where b.period_id = p_period_id
       and b.scope_project_id = v_scope_project_id;
  end if;

  insert into public.payroll_import_batches (
    period_id,
    scope_project_id,
    revision,
    file_name,
    file_sha256,
    r2_object_key,
    file_size_bytes,
    schema_version,
    status,
    summary_json,
    uploaded_by_app_user_id
  )
  values (
    p_period_id,
    v_scope_project_id,
    v_next_rev,
    pg_catalog.btrim(p_file_name),
    p_file_sha256,
    pg_catalog.btrim(p_r2_object_key),
    p_file_size_bytes,
    'schema_v1',
    'RECEIVED',
    coalesce(p_summary_json, '{}'::jsonb),
    p_app_user_id
  )
  returning * into v_batch;

  for v_row in select value from pg_catalog.jsonb_array_elements(v_rows)
  loop
    v_comp_norm := public.workday_payroll__internal_normalize_key(coalesce(v_row->>'company_raw', ''));
    v_rec_norm := public.workday_payroll__internal_normalize_key(coalesce(v_row->>'recruiter_raw', ''));

    v_explicit_proj_id := nullif(pg_catalog.btrim(coalesce(v_row->>'project_id', '')), '');
    v_alias_proj_id := null;
    if v_comp_norm <> '' then
      select a.project_id
        into v_alias_proj_id
        from public.payroll_company_aliases a
       where a.normalized_alias = v_comp_norm
         and a.active = true
       limit 1;
    end if;

    v_proj_id := coalesce(v_explicit_proj_id, v_alias_proj_id);

    if v_scope_project_id is not null then
      if v_explicit_proj_id is not null and v_explicit_proj_id <> v_scope_project_id then
        raise exception 'WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN' using errcode = '42501';
      end if;
      if v_alias_proj_id is not null and v_alias_proj_id <> v_scope_project_id then
        raise exception 'WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN' using errcode = '42501';
      end if;
      if v_proj_id is null and v_comp_norm <> '' then
        select prj.project_id
          into v_other_proj_id
          from public.direct_entry_projects prj
         where prj.project_id <> v_scope_project_id
           and (
             public.workday_payroll__internal_normalize_key(prj.project_id) = v_comp_norm
             or public.workday_payroll__internal_normalize_key(prj.display_name) = v_comp_norm
           )
         limit 1;
        if v_other_proj_id is not null then
          raise exception 'WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN' using errcode = '42501';
        end if;
      end if;
      v_proj_id := v_scope_project_id;
    end if;

    v_rec_uid := nullif(pg_catalog.btrim(coalesce(v_row->>'resolved_recruiter_user_id', '')), '')::uuid;
    v_pool_code := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_row->>'recruiter_pool_code', ''))), '');

    if v_rec_uid is null and v_pool_code is null then
      if v_rec_norm in ('', 'hr', 'mkt', 'ctv', 'vendor') then
        v_pool_code := 'SYSTEM_POOL';
      else
        select ra.app_user_id, ra.pool_code
          into v_rec_uid, v_pool_code
          from public.payroll_recruiter_aliases ra
         where ra.normalized_alias = v_rec_norm
           and ra.active = true
         limit 1;
      end if;
    end if;

    insert into public.payroll_import_rows (
      batch_id,
      period_id,
      sheet_name,
      row_index,
      company_raw,
      project_id,
      worker_name_raw,
      worker_name_norm,
      factory_worker_code_raw,
      extracted_cccd_hash,
      join_date,
      leave_date,
      recruiter_raw,
      resolved_recruiter_user_id,
      recruiter_pool_code,
      prev_month_workdays,
      hc_workdays,
      cn_workdays,
      holiday_workdays,
      total_workdays,
      total_hours,
      note_raw,
      resolved_worker_id,
      match_tier,
      match_score,
      match_candidates_json,
      ai_match_candidates,
      parse_issues,
      raw_row
    )
    values (
      v_batch.batch_id,
      p_period_id,
      coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'sheet_name', '')), ''), 'Bang_Cong_Chuan'),
      (v_row->>'row_index')::integer,
      coalesce(v_row->>'company_raw', ''),
      v_proj_id,
      coalesce(v_row->>'worker_name_raw', ''),
      coalesce(
        nullif(pg_catalog.btrim(coalesce(v_row->>'worker_name_norm', '')), ''),
        public.workday_payroll__internal_normalize_key(coalesce(v_row->>'worker_name_raw', ''))
      ),
      nullif(pg_catalog.btrim(coalesce(v_row->>'factory_worker_code_raw', '')), ''),
      nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(v_row->>'extracted_cccd_hash', ''))), ''),
      nullif(pg_catalog.btrim(coalesce(v_row->>'join_date', '')), '')::date,
      nullif(pg_catalog.btrim(coalesce(v_row->>'leave_date', '')), '')::date,
      coalesce(v_row->>'recruiter_raw', ''),
      v_rec_uid,
      v_pool_code,
      (v_row->>'prev_month_workdays')::numeric(10, 2),
      (v_row->>'hc_workdays')::numeric(10, 2),
      (v_row->>'cn_workdays')::numeric(10, 2),
      (v_row->>'holiday_workdays')::numeric(10, 2),
      (v_row->>'total_workdays')::numeric(10, 2),
      (v_row->>'total_hours')::numeric(10, 2),
      nullif(pg_catalog.btrim(coalesce(v_row->>'note_raw', '')), ''),
      nullif(pg_catalog.btrim(coalesce(v_row->>'resolved_worker_id', '')), '')::uuid,
      coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_row->>'match_tier', ''))), ''), 'UNMATCHED'),
      (v_row->>'match_score')::numeric(5, 2),
      coalesce(v_row->'match_candidates_json', '[]'::jsonb),
      coalesce(v_row->'ai_match_candidates', '[]'::jsonb),
      coalesce(v_row->'parse_issues', '[]'::jsonb),
      coalesce(v_row->'raw_row', '{}'::jsonb)
    )
    returning row_id into v_row_id;

    if pg_catalog.jsonb_typeof(v_row->'metrics') = 'array' and pg_catalog.jsonb_array_length(v_row->'metrics') > 0 then
      for v_metric in select value from pg_catalog.jsonb_array_elements(v_row->'metrics')
      loop
        v_m_code := pg_catalog.upper(pg_catalog.btrim(v_metric->>'metric_code'));
        v_m_val := (v_metric->>'numeric_value')::numeric(12, 4);
        v_m_unit := coalesce(nullif(pg_catalog.btrim(v_metric->>'unit'), ''), 'days');
        v_m_col := coalesce(nullif(pg_catalog.btrim(v_metric->>'source_column'), ''), 'J');
        insert into public.payroll_import_row_metrics (
          row_id, metric_code, business_month, numeric_value, unit, source_column
        )
        values (
          v_row_id,
          v_m_code,
          coalesce(
            nullif(pg_catalog.btrim(coalesce(v_metric->>'business_month', '')), ''),
            case when v_m_code = 'PREV_MONTH_WORKDAYS' then v_prev_month else v_bmonth end
          ),
          v_m_val,
          v_m_unit,
          v_m_col
        )
        on conflict (row_id, metric_code, business_month) do update
           set numeric_value = excluded.numeric_value;
      end loop;
    else
      insert into public.payroll_import_row_metrics (
        row_id, metric_code, business_month, numeric_value, unit, source_column
      )
      select
        v_row_id,
        m.mc,
        case when m.mc = 'PREV_MONTH_WORKDAYS' then v_prev_month else v_bmonth end,
        m.mv,
        m.mu,
        m.mcol
      from (
        values
          ('PREV_MONTH_WORKDAYS', (v_row->>'prev_month_workdays')::numeric(12, 4), 'days', 'F'),
          ('HC_WORKDAYS', (v_row->>'hc_workdays')::numeric(12, 4), 'days', 'G'),
          ('CN_WORKDAYS', (v_row->>'cn_workdays')::numeric(12, 4), 'days', 'H'),
          ('HOLIDAY_WORKDAYS', (v_row->>'holiday_workdays')::numeric(12, 4), 'days', 'I'),
          ('TOTAL_WORKDAYS', (v_row->>'total_workdays')::numeric(12, 4), 'days', 'J'),
          ('TOTAL_HOURS', (v_row->>'total_hours')::numeric(12, 4), 'hours', 'K')
      ) as m(mc, mv, mu, mcol)
      where m.mv is not null
      on conflict (row_id, metric_code, business_month) do update
         set numeric_value = excluded.numeric_value;
    end if;
  end loop;

  perform public.workday_payroll__internal_recompute_batch_state(v_batch.batch_id);

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = v_batch.batch_id;

  return pg_catalog.jsonb_build_object('batch', public.workday_payroll__internal_batch_json(v_batch));
end;
$function$;

revoke all on function public.workday_payroll_create_batch_v1(text, uuid, uuid, text, text, text, bigint, text, jsonb, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_create_batch_v1(text, uuid, uuid, text, text, text, bigint, text, jsonb, jsonb)
  to service_role;

create or replace function public.workday_payroll_rematch_batch_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_batch_id uuid,
  p_row_updates jsonb default '[]'::jsonb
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
  v_updates jsonb := coalesce(p_row_updates, '[]'::jsonb);
  v_upd jsonb;
  v_upd_row_id uuid;
  v_upd_row_idx integer;
begin
  if pg_catalog.jsonb_typeof(v_updates) <> 'array' then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id
   for update;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'WORKDAY_BATCH_NOT_FOUND' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_batch.scope_project_id
  );

  if v_batch.status = 'REJECTED' then
    raise exception 'WORKDAY_BATCH_REJECTED' using errcode = '22023';
  end if;

  if v_batch.scope_project_id is null then
    update public.payroll_import_rows r
       set project_id = a.project_id,
           updated_at = v_now
      from public.payroll_company_aliases a
     where r.batch_id = p_batch_id
       and r.match_tier <> 'CONFIRMED_MANUAL'
       and a.active = true
       and a.normalized_alias = public.workday_payroll__internal_normalize_key(r.company_raw);
  else
    update public.payroll_import_rows r
       set project_id = v_batch.scope_project_id,
           updated_at = v_now
     where r.batch_id = p_batch_id
       and r.project_id is distinct from v_batch.scope_project_id;
  end if;

  update public.payroll_import_rows r
     set resolved_recruiter_user_id = ra.app_user_id,
         recruiter_pool_code = ra.pool_code,
         updated_at = v_now
    from public.payroll_recruiter_aliases ra
   where r.batch_id = p_batch_id
     and r.match_tier <> 'CONFIRMED_MANUAL'
     and ra.active = true
     and ra.normalized_alias = public.workday_payroll__internal_normalize_key(r.recruiter_raw);

  for v_upd in select value from pg_catalog.jsonb_array_elements(v_updates)
  loop
    v_upd_row_id := nullif(pg_catalog.btrim(coalesce(v_upd->>'row_id', '')), '')::uuid;
    v_upd_row_idx := (v_upd->>'row_index')::integer;

    update public.payroll_import_rows r
       set resolved_worker_id = nullif(pg_catalog.btrim(coalesce(v_upd->>'resolved_worker_id', '')), '')::uuid,
           match_tier = coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_upd->>'match_tier', ''))), ''), r.match_tier),
           match_score = coalesce((v_upd->>'match_score')::numeric(5, 2), r.match_score),
           match_candidates_json = coalesce(v_upd->'match_candidates_json', r.match_candidates_json),
           ai_match_candidates = coalesce(v_upd->'ai_match_candidates', r.ai_match_candidates),
           updated_at = v_now
     where r.batch_id = p_batch_id
       and r.match_tier <> 'CONFIRMED_MANUAL'
       and (
         (v_upd_row_id is not null and r.row_id = v_upd_row_id)
         or (v_upd_row_id is null and v_upd_row_idx is not null and r.row_index = v_upd_row_idx)
       );
  end loop;

  perform public.workday_payroll__internal_recompute_batch_state(p_batch_id);

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id;

  return pg_catalog.jsonb_build_object('batch', public.workday_payroll__internal_batch_json(v_batch));
end;
$function$;

revoke all on function public.workday_payroll_rematch_batch_v1(text, uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_rematch_batch_v1(text, uuid, uuid, jsonb)
  to service_role;

create or replace function public.workday_payroll_confirm_row_match_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_row_id uuid,
  p_worker_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_row public.payroll_import_rows%rowtype;
  v_batch public.payroll_import_batches%rowtype;
  v_wp public.worker_profiles%rowtype;
begin
  select r.*
    into v_row
    from public.payroll_import_rows r
   where r.row_id = p_row_id
   for update;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'WORKDAY_ROW_NOT_FOUND' using errcode = '22023';
  end if;

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = v_row.batch_id
   for update;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_batch.scope_project_id
  );

  if v_batch.scope_project_id is not null and v_row.project_id is distinct from v_batch.scope_project_id then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  if v_batch.status = 'REJECTED' then
    raise exception 'WORKDAY_BATCH_REJECTED' using errcode = '22023';
  end if;

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = p_worker_id;

  if not found then
    raise exception 'WORKDAY_WORKER_NOT_FOUND' using errcode = '22023';
  end if;

  if v_wp.merged_into_worker_id is not null then
    select wp.*
      into v_wp
      from public.worker_profiles wp
     where wp.worker_id = v_wp.merged_into_worker_id;
  end if;

  update public.payroll_import_rows
     set resolved_worker_id = v_wp.worker_id,
         match_tier = 'CONFIRMED_MANUAL',
         match_score = 100.00,
         confirmed_by_app_user_id = p_app_user_id,
         confirmed_at = v_now,
         updated_at = v_now
   where row_id = v_row.row_id
   returning * into v_row;

  perform public.workday_payroll__internal_recompute_batch_state(v_batch.batch_id);

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = v_batch.batch_id;

  return pg_catalog.jsonb_build_object(
    'row', pg_catalog.jsonb_build_object(
      'row_id', v_row.row_id,
      'batch_id', v_row.batch_id,
      'resolved_worker_id', v_row.resolved_worker_id,
      'resolved_worker_code', v_wp.worker_code,
      'resolved_worker_name', v_wp.display_name,
      'match_tier', v_row.match_tier,
      'match_score', v_row.match_score,
      'confirmed_by_app_user_id', v_row.confirmed_by_app_user_id,
      'confirmed_at', public.project_hub__internal_iso_utc(v_row.confirmed_at)
    ),
    'batch', public.workday_payroll__internal_batch_json(v_batch)
  );
end;
$function$;

revoke all on function public.workday_payroll_confirm_row_match_v1(text, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_confirm_row_match_v1(text, uuid, uuid, uuid)
  to service_role;

create or replace function public.workday_payroll_reject_batch_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_batch_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_batch public.payroll_import_batches%rowtype;
begin
  if v_reason is null or pg_catalog.length(v_reason) > 500 then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id
   for update;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'WORKDAY_BATCH_NOT_FOUND' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_batch.scope_project_id
  );

  if v_batch.status = 'PUBLISHED' then
    raise exception 'WORKDAY_BATCH_ALREADY_PUBLISHED' using errcode = '22023';
  end if;

  update public.payroll_import_batches
     set status = 'REJECTED',
         rejected_by_app_user_id = p_app_user_id,
         rejected_at = v_now,
         rejection_reason = v_reason,
         updated_at = v_now
   where batch_id = v_batch.batch_id
   returning * into v_batch;

  return pg_catalog.jsonb_build_object('batch', public.workday_payroll__internal_batch_json(v_batch));
end;
$function$;

revoke all on function public.workday_payroll_reject_batch_v1(text, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_reject_batch_v1(text, uuid, uuid, text)
  to service_role;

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
  v_stale_kpi integer := 0;
  v_window_days integer := 3;
  v_check_deadline timestamptz := null;
  v_cycle public.project_payroll_cycle_instances%rowtype;
  v_cycle_json jsonb := null;
  v_proj_rec record;
begin
  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id
   for update;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'WORKDAY_BATCH_NOT_FOUND' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_batch.scope_project_id
  );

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

  if v_batch.scope_project_id is not null then
    -- Project-scoped stale isolation: NEVER touch other projects
    update public.payroll_import_batches b
       set is_stale = true,
           updated_at = v_now
     where b.period_id = v_batch.period_id
       and b.scope_project_id = v_batch.scope_project_id
       and b.batch_id <> v_batch.batch_id
       and b.status = 'PUBLISHED'
       and b.is_stale = false;
    get diagnostics v_stale_batches = row_count;

    update public.payroll_import_rows r
       set is_stale = true,
           updated_at = v_now
     where r.period_id = v_batch.period_id
       and r.project_id = v_batch.scope_project_id
       and r.batch_id <> v_batch.batch_id
       and r.is_stale = false
       and exists (
         select 1
           from public.payroll_import_batches ob
          where ob.batch_id = r.batch_id
            and ob.status = 'PUBLISHED'
       );

    update public.payroll_import_rows r
       set is_stale = false,
           updated_at = v_now
     where r.batch_id = v_batch.batch_id
       and r.is_stale = true;

    update public.workday_recon_items wi
       set is_stale = true,
           updated_at = v_now
      from public.approval_requests req
     where req.request_id = wi.request_id
       and wi.period_id = v_batch.period_id
       and wi.project_id = v_batch.scope_project_id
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

    update public.recruiter_payroll_kpi_snapshots ks
       set is_stale = true
     where ks.period_id = v_batch.period_id
       and ks.project_id = v_batch.scope_project_id
       and ks.is_stale = false;
    get diagnostics v_stale_kpi = row_count;

    select coalesce(prj.workday_check_window_days, 3)::integer
      into v_window_days
      from public.direct_entry_projects prj
     where prj.project_id = v_batch.scope_project_id;

    v_check_deadline := v_now + pg_catalog.make_interval(days => coalesce(v_window_days, 3));

    update public.payroll_import_batches
       set status = 'PUBLISHED',
           is_stale = false,
           published_by_app_user_id = p_app_user_id,
           published_at = v_now,
           check_opened_at = v_now,
           check_deadline_at = v_check_deadline,
           workday_finalized_at = null,
           workday_finalized_by_app_user_id = null,
           updated_at = v_now
     where batch_id = v_batch.batch_id
     returning * into v_batch;

    v_cycle := public.workday_payroll__internal_upsert_project_cycle(
      v_batch.period_id,
      v_batch.scope_project_id,
      v_batch.batch_id,
      v_now,
      v_check_deadline
    );

    v_cycle_json := pg_catalog.jsonb_build_object(
      'cycle_id', v_cycle.cycle_id,
      'period_id', v_cycle.period_id,
      'project_id', v_cycle.project_id,
      'cycle_status', v_cycle.cycle_status,
      'cutoff_due_date', case when v_cycle.cutoff_due_date is not null then v_cycle.cutoff_due_date::text else null end,
      'check_deadline_at', public.project_hub__internal_iso_utc(v_cycle.check_deadline_at),
      'payslip_due_date', case when v_cycle.payslip_due_date is not null then v_cycle.payslip_due_date::text else null end,
      'payout_due_date', case when v_cycle.payout_due_date is not null then v_cycle.payout_due_date::text else null end,
      'workday_published_at', public.project_hub__internal_iso_utc(v_cycle.workday_published_at),
      'latest_workday_batch_id', v_cycle.latest_workday_batch_id
    );
  else
    -- Company-wide legacy mode (scope_project_id IS NULL)
    update public.payroll_import_batches b
       set is_stale = true,
           updated_at = v_now
     where b.period_id = v_batch.period_id
       and b.scope_project_id is null
       and b.batch_id <> v_batch.batch_id
       and b.status = 'PUBLISHED'
       and b.is_stale = false;
    get diagnostics v_stale_batches = row_count;

    update public.payroll_import_rows r
       set is_stale = true,
           updated_at = v_now
     where r.period_id = v_batch.period_id
       and r.batch_id <> v_batch.batch_id
       and r.is_stale = false
       and exists (
         select 1
           from public.payroll_import_batches ob
          where ob.batch_id = r.batch_id
            and ob.scope_project_id is null
            and ob.status = 'PUBLISHED'
       );

    update public.payroll_import_rows r
       set is_stale = false,
           updated_at = v_now
     where r.batch_id = v_batch.batch_id
       and r.is_stale = true;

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
             join public.payroll_import_batches ob on ob.batch_id = pr.batch_id
            where pr.row_id = wi.payroll_row_id
              and pr.batch_id <> v_batch.batch_id
              and ob.scope_project_id is null
         )
       );
    get diagnostics v_stale_items = row_count;

    update public.recruiter_payroll_kpi_snapshots ks
       set is_stale = true
     where ks.period_id = v_batch.period_id
       and ks.is_stale = false
       and not exists (
         select 1
           from public.payroll_import_batches pb
          where pb.period_id = v_batch.period_id
            and pb.scope_project_id = ks.project_id
            and pb.status = 'PUBLISHED'
            and not pb.is_stale
       );
    get diagnostics v_stale_kpi = row_count;

    v_check_deadline := v_now + pg_catalog.make_interval(days => 3);

    update public.payroll_import_batches
       set status = 'PUBLISHED',
           is_stale = false,
           published_by_app_user_id = p_app_user_id,
           published_at = v_now,
           check_opened_at = v_now,
           check_deadline_at = v_check_deadline,
           workday_finalized_at = null,
           workday_finalized_by_app_user_id = null,
           updated_at = v_now
     where batch_id = v_batch.batch_id
     returning * into v_batch;

    for v_proj_rec in
      select distinct pr.project_id,
             coalesce(prj.workday_check_window_days, 3)::integer as window_days
        from public.payroll_import_rows pr
        join public.direct_entry_projects prj on prj.project_id = pr.project_id
       where pr.batch_id = v_batch.batch_id
         and pr.project_id is not null
         and not exists (
           select 1
             from public.payroll_import_batches pb2
            where pb2.period_id = v_batch.period_id
              and pb2.scope_project_id = pr.project_id
              and pb2.status = 'PUBLISHED'
              and not pb2.is_stale
         )
    loop
      perform public.workday_payroll__internal_upsert_project_cycle(
        v_batch.period_id,
        v_proj_rec.project_id,
        v_batch.batch_id,
        v_now,
        v_now + pg_catalog.make_interval(days => v_proj_rec.window_days)
      );
    end loop;
  end if;

  return pg_catalog.jsonb_build_object(
    'batch', public.workday_payroll__internal_batch_json(v_batch),
    'stale_batch_count', coalesce(v_stale_batches, 0),
    'stale_item_count', coalesce(v_stale_items, 0),
    'stale_kpi_snapshot_count', coalesce(v_stale_kpi, 0),
    'cycle', v_cycle_json
  );
end;
$function$;

revoke all on function public.workday_payroll_publish_batch_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_publish_batch_v1(text, uuid, uuid)
  to service_role;

create or replace function public.workday_payroll_list_rows_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_batch_id uuid,
  p_project_id text default null,
  p_match_tier text default null,
  p_search text default null,
  p_limit integer default 100,
  p_offset integer default 0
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
  v_acct_ids text[] := array[]::text[];
  v_batch public.payroll_import_batches%rowtype;
  v_proj text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_tier text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_match_tier, ''))), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_like text := null;
  v_limit integer := greatest(1, least(coalesce(p_limit, 100), 500));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_total integer := 0;
  v_rows jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);
  v_acct_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')), array[]::text[]);

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id;

  if not found then
    raise exception 'WORKDAY_BATCH_NOT_FOUND' using errcode = '22023';
  end if;

  if not v_can_all then
    if v_batch.scope_project_id is not null then
      if not (v_batch.scope_project_id = any(v_allowed)) then
        raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
      end if;
      if v_batch.status <> 'PUBLISHED' and not (v_batch.scope_project_id = any(v_acct_ids)) then
        raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
      end if;
    elsif v_batch.status <> 'PUBLISHED' then
      raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
    end if;
    if v_proj is not null and not (v_proj = any(v_allowed)) then
      raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
    end if;
  end if;

  if v_tier is not null and v_tier not in ('AUTO_DETERMINISTIC', 'AI_SUGGESTED', 'CONFIRMED_MANUAL', 'AMBIGUOUS', 'UNMATCHED') then
    raise exception 'WORKDAY_INVALID_QUERY' using errcode = '22023';
  end if;

  if v_search is not null then
    v_search_like := '%' || pg_catalog.replace(
      pg_catalog.replace(pg_catalog.replace(pg_catalog.lower(v_search), '\', '\\'), '%', '\%'),
      '_', '\_'
    ) || '%';
  end if;

  with filtered as (
    select r.*,
           p.display_name as project_name,
           wp.worker_code as resolved_worker_code,
           wp.display_name as resolved_worker_name,
           coalesce(rs.display_name, ru.display_name) as resolved_recruiter_name,
           wc.confirmation_state as worker_confirmation_state,
           wc.confirmed_at as worker_confirmed_at,
           wc.dispute_request_id as worker_dispute_request_id
      from public.payroll_import_rows r
      left join public.direct_entry_projects p on p.project_id = r.project_id
      left join public.worker_profiles wp on wp.worker_id = r.resolved_worker_id
      left join public.direct_entry_app_users ru on ru.app_user_id = r.resolved_recruiter_user_id
      left join lateral public.approval__internal_user_summary(ru.app_user_id) rs on true
      left join public.worker_workday_confirmations wc on wc.row_id = r.row_id
     where r.batch_id = p_batch_id
       and (v_can_all or (r.project_id is not null and r.project_id = any(v_allowed)))
       and (v_proj is null or r.project_id = v_proj)
       and (v_tier is null or r.match_tier = v_tier)
       and (
         v_search_like is null
         or pg_catalog.lower(r.worker_name_raw) like v_search_like escape '\'
         or pg_catalog.lower(r.company_raw) like v_search_like escape '\'
         or pg_catalog.lower(r.recruiter_raw) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(wp.worker_code, '')) like v_search_like escape '\'
       )
  ),
  paged as (
    select f.*
      from filtered f
     order by f.sheet_name asc, f.row_index asc
     limit v_limit
    offset v_offset
  )
  select
    (select pg_catalog.count(*)::integer from filtered),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'row_id', pg.row_id,
          'batch_id', pg.batch_id,
          'period_id', pg.period_id,
          'sheet_name', pg.sheet_name,
          'row_index', pg.row_index,
          'company_raw', pg.company_raw,
          'project_id', pg.project_id,
          'project_name', pg.project_name,
          'worker_name_raw', pg.worker_name_raw,
          'worker_name_norm', pg.worker_name_norm,
          'factory_worker_code_raw', pg.factory_worker_code_raw,
          'has_extracted_cccd', (pg.extracted_cccd_hash is not null),
          'join_date', case when pg.join_date is not null then pg.join_date::text else null end,
          'leave_date', case when pg.leave_date is not null then pg.leave_date::text else null end,
          'recruiter_raw', pg.recruiter_raw,
          'resolved_recruiter_user_id', pg.resolved_recruiter_user_id,
          'resolved_recruiter_name', pg.resolved_recruiter_name,
          'recruiter_pool_code', pg.recruiter_pool_code,
          'prev_month_workdays', pg.prev_month_workdays,
          'hc_workdays', pg.hc_workdays,
          'cn_workdays', pg.cn_workdays,
          'holiday_workdays', pg.holiday_workdays,
          'total_workdays', pg.total_workdays,
          'total_hours', pg.total_hours,
          'note_raw', pg.note_raw,
          'resolved_worker_id', pg.resolved_worker_id,
          'resolved_worker_code', pg.resolved_worker_code,
          'resolved_worker_name', pg.resolved_worker_name,
          'match_tier', pg.match_tier,
          'match_score', pg.match_score,
          'match_candidates_json', pg.match_candidates_json,
          'ai_match_candidates', pg.ai_match_candidates,
          'has_duplicate_name_in_project', pg.has_duplicate_name_in_project,
          'parse_issues', pg.parse_issues,
          'is_stale', pg.is_stale,
          'confirmed_by_app_user_id', pg.confirmed_by_app_user_id,
          'confirmed_at', public.project_hub__internal_iso_utc(pg.confirmed_at),
          'confirmation_state', pg.worker_confirmation_state,
          'worker_confirmed_at', public.project_hub__internal_iso_utc(pg.worker_confirmed_at),
          'dispute_request_id', pg.worker_dispute_request_id,
          'metrics', coalesce((
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'metric_code', m.metric_code,
                'business_month', m.business_month,
                'numeric_value', m.numeric_value,
                'unit', m.unit,
                'source_column', m.source_column
              )
              order by m.business_month asc, m.metric_code asc
            )
              from public.payroll_import_row_metrics m
             where m.row_id = pg.row_id
          ), '[]'::jsonb),
          'created_at', public.project_hub__internal_iso_utc(pg.created_at),
          'updated_at', public.project_hub__internal_iso_utc(pg.updated_at)
        )
        order by pg.sheet_name asc, pg.row_index asc
      )
      from paged pg
    ), '[]'::jsonb)
    into v_total, v_rows;

  return pg_catalog.jsonb_build_object(
    'total_count', coalesce(v_total, 0),
    'limit', v_limit,
    'offset', v_offset,
    'has_more', (v_offset + pg_catalog.jsonb_array_length(v_rows)) < coalesce(v_total, 0),
    'read_only', coalesce((v_scope->>'is_project_scoped_readonly')::boolean, false),
    'rows', v_rows
  );
end;
$function$;

revoke all on function public.workday_payroll_list_rows_v1(text, uuid, uuid, text, text, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_list_rows_v1(text, uuid, uuid, text, text, text, integer, integer)
  to service_role;

-- NEW RPC: public.workday_payroll_finalize_workday_v1
create or replace function public.workday_payroll_finalize_workday_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_batch_id uuid,
  p_force_before_deadline boolean default false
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
  v_window_expired boolean := false;
  v_pending_unconfirmed integer := 0;
  v_auto_confirmed_now integer := 0;
  v_total_verified integer := 0;
  v_confirmed_worker integer := 0;
  v_auto_confirmed_total integer := 0;
  v_disputed_total integer := 0;
  v_pending_after integer := 0;
  v_cycle public.project_payroll_cycle_instances%rowtype;
  v_cycle_json jsonb := null;
begin
  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id
   for update;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'WORKDAY_BATCH_NOT_FOUND' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_batch.scope_project_id
  );

  if v_batch.status <> 'PUBLISHED' then
    raise exception 'WORKDAY_BATCH_NOT_PUBLISHED' using errcode = '22023';
  end if;
  if v_batch.is_stale then
    raise exception 'WORKDAY_BATCH_STALE' using errcode = '22023';
  end if;
  if v_batch.workday_finalized_at is not null then
    raise exception 'WORKDAY_BATCH_ALREADY_FINALIZED' using errcode = '22023';
  end if;

  select p.*
    into v_period
    from public.workday_recon_periods p
   where p.period_id = v_batch.period_id
   for update;

  if v_period.status <> 'OPEN' then
    raise exception 'WORKDAY_PERIOD_CLOSED' using errcode = '22023';
  end if;

  v_window_expired := (v_batch.check_deadline_at is not null and v_now >= v_batch.check_deadline_at);

  select pg_catalog.count(*)::integer
    into v_pending_unconfirmed
    from public.payroll_import_rows pr
   where pr.batch_id = v_batch.batch_id
     and not pr.is_stale
     and pr.project_id is not null
     and pr.resolved_worker_id is not null
     and pr.match_tier in ('AUTO_DETERMINISTIC', 'CONFIRMED_MANUAL')
     and not exists (
       select 1
         from public.worker_workday_confirmations wc
        where wc.row_id = pr.row_id
     );

  if not v_window_expired
     and not coalesce(p_force_before_deadline, false)
     and v_pending_unconfirmed > 0 then
    raise exception 'WORKDAY_CHECK_WINDOW_ACTIVE' using errcode = '22023';
  end if;

  -- Strictly auto-confirm ONLY expired rows with NO existing confirmation/dispute
  if v_window_expired then
    insert into public.worker_workday_confirmations (
      row_id,
      period_id,
      project_id,
      worker_id,
      confirmation_state,
      confirmed_at,
      confirmed_by_app_user_id,
      dispute_request_id,
      worker_note,
      created_at,
      updated_at
    )
    select pr.row_id,
           pr.period_id,
           pr.project_id,
           pr.resolved_worker_id,
           'AUTO_CONFIRMED',
           v_now,
           p_app_user_id,
           null,
           null,
           v_now,
           v_now
      from public.payroll_import_rows pr
     where pr.batch_id = v_batch.batch_id
       and not pr.is_stale
       and pr.project_id is not null
       and pr.resolved_worker_id is not null
       and pr.match_tier in ('AUTO_DETERMINISTIC', 'CONFIRMED_MANUAL')
       and not exists (
         select 1
           from public.worker_workday_confirmations wc
          where wc.row_id = pr.row_id
       )
       and not exists (
         select 1
           from public.workday_recon_items wi
           join public.approval_requests req on req.request_id = wi.request_id
          where wi.payroll_row_id = pr.row_id
            and not wi.is_stale
            and req.template_code = 'WORKER_DISPUTE'
            and req.status not in ('WITHDRAWN', 'REJECTED')
       )
    on conflict (row_id) do nothing;
    get diagnostics v_auto_confirmed_now = row_count;
  end if;

  update public.payroll_import_batches
     set workday_finalized_at = v_now,
         workday_finalized_by_app_user_id = p_app_user_id,
         updated_at = v_now
   where batch_id = v_batch.batch_id
   returning * into v_batch;

  if v_batch.scope_project_id is not null then
    perform public.workday_payroll__internal_upsert_project_cycle(
      v_batch.period_id,
      v_batch.scope_project_id,
      v_batch.batch_id,
      coalesce(v_batch.published_at, v_now),
      v_batch.check_deadline_at
    );

    update public.project_payroll_cycle_instances
       set workday_finalized_at = v_now,
           cycle_status = case
             when cycle_status in ('PAYSLIP_PUBLISHED', 'PAID') then cycle_status
             else 'WORKDAY_FINALIZED'
           end,
           latest_workday_batch_id = v_batch.batch_id,
           updated_at = v_now
     where period_id = v_batch.period_id
       and project_id = v_batch.scope_project_id
     returning * into v_cycle;

    v_cycle_json := pg_catalog.jsonb_build_object(
      'cycle_id', v_cycle.cycle_id,
      'period_id', v_cycle.period_id,
      'project_id', v_cycle.project_id,
      'cycle_status', v_cycle.cycle_status,
      'cutoff_due_date', case when v_cycle.cutoff_due_date is not null then v_cycle.cutoff_due_date::text else null end,
      'check_deadline_at', public.project_hub__internal_iso_utc(v_cycle.check_deadline_at),
      'payslip_due_date', case when v_cycle.payslip_due_date is not null then v_cycle.payslip_due_date::text else null end,
      'payout_due_date', case when v_cycle.payout_due_date is not null then v_cycle.payout_due_date::text else null end,
      'workday_published_at', public.project_hub__internal_iso_utc(v_cycle.workday_published_at),
      'workday_finalized_at', public.project_hub__internal_iso_utc(v_cycle.workday_finalized_at),
      'latest_workday_batch_id', v_cycle.latest_workday_batch_id
    );
  else
    update public.project_payroll_cycle_instances
       set workday_finalized_at = v_now,
           cycle_status = case
             when cycle_status in ('PAYSLIP_PUBLISHED', 'PAID') then cycle_status
             else 'WORKDAY_FINALIZED'
           end,
           updated_at = v_now
     where period_id = v_batch.period_id
       and latest_workday_batch_id = v_batch.batch_id;
  end if;

  select
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) filter (where wc.confirmation_state = 'CONFIRMED_BY_WORKER')::integer,
    pg_catalog.count(*) filter (where wc.confirmation_state = 'AUTO_CONFIRMED')::integer,
    pg_catalog.count(*) filter (where wc.confirmation_state = 'DISPUTED')::integer,
    pg_catalog.count(*) filter (where wc.confirmation_id is null)::integer
    into
      v_total_verified,
      v_confirmed_worker,
      v_auto_confirmed_total,
      v_disputed_total,
      v_pending_after
    from public.payroll_import_rows pr
    left join public.worker_workday_confirmations wc on wc.row_id = pr.row_id
   where pr.batch_id = v_batch.batch_id
     and not pr.is_stale
     and pr.project_id is not null
     and pr.resolved_worker_id is not null
     and pr.match_tier in ('AUTO_DETERMINISTIC', 'CONFIRMED_MANUAL');

  return pg_catalog.jsonb_build_object(
    'batch', public.workday_payroll__internal_batch_json(v_batch),
    'auto_confirmed_now_count', coalesce(v_auto_confirmed_now, 0),
    'confirmation_summary', pg_catalog.jsonb_build_object(
      'total_verified_rows', coalesce(v_total_verified, 0),
      'confirmed_by_worker_count', coalesce(v_confirmed_worker, 0),
      'auto_confirmed_count', coalesce(v_auto_confirmed_total, 0),
      'disputed_count', coalesce(v_disputed_total, 0),
      'pending_count', coalesce(v_pending_after, 0)
    ),
    'cycle', v_cycle_json
  );
end;
$function$;

revoke all on function public.workday_payroll_finalize_workday_v1(text, uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_finalize_workday_v1(text, uuid, uuid, boolean)
  to service_role;

-- NEW RPC: public.workday_payroll_list_project_cycles_v1
create or replace function public.workday_payroll_list_project_cycles_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_period_id uuid,
  p_project_id text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := public.direct_entry_authorization_date();
  v_scope jsonb;
  v_can_all boolean := false;
  v_can_manage boolean := false;
  v_allowed text[] := array[]::text[];
  v_acct_ids text[] := array[]::text[];
  v_proj text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_period public.workday_recon_periods%rowtype;
  v_period_month date;
  v_cycles jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_can_manage := coalesce((v_scope->>'can_manage_payroll')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);
  v_acct_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')), array[]::text[]);

  select p.*
    into v_period
    from public.workday_recon_periods p
   where p.period_id = p_period_id;

  if not found then
    raise exception 'WORKDAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  if v_proj is not null and not v_can_all and not (v_proj = any(v_allowed)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  v_period_month := pg_catalog.to_date(pg_catalog.left(v_period.period_code, 7) || '-01', 'YYYY-MM-DD');

  with visible_projects as (
    select p.*
      from public.direct_entry_projects p
     where (v_can_all or p.project_id = any(v_allowed))
       and (v_proj is null or p.project_id = v_proj)
       and (
         p.active = true
         or exists (
           select 1
             from public.project_payroll_cycle_instances c0
            where c0.period_id = v_period.period_id
              and c0.project_id = p.project_id
         )
         or exists (
           select 1
             from public.payroll_import_batches b0
            where b0.period_id = v_period.period_id
              and b0.scope_project_id = p.project_id
         )
       )
  ),
  enriched as (
    select p.project_id,
           p.display_name as project_name,
           p.lifecycle_status,
           p.workday_cutoff_day,
           p.workday_check_window_days,
           p.payroll_publish_day,
           p.payroll_publish_month_offset,
           p.payroll_payout_day,
           p.payroll_payout_month_offset,
           cyc.cycle_id,
           coalesce(cyc.cycle_status, 'NOT_STARTED') as cycle_status,
           coalesce(
             cyc.cutoff_due_date,
             public.workday_payroll__internal_resolve_calendar_date(v_period_month, p.workday_cutoff_day, 0::smallint)
           ) as cutoff_due_date,
           coalesce(cyc.check_deadline_at, lat_batch.check_deadline_at) as check_deadline_at,
           coalesce(
             cyc.payslip_due_date,
             public.workday_payroll__internal_resolve_calendar_date(v_period_month, p.payroll_publish_day, p.payroll_publish_month_offset)
           ) as payslip_due_date,
           coalesce(
             cyc.payout_due_date,
             public.workday_payroll__internal_resolve_calendar_date(v_period_month, p.payroll_payout_day, p.payroll_payout_month_offset)
           ) as payout_due_date,
           coalesce(cyc.assigned_accountant_user_id, active_pa.accountant_user_id) as assigned_accountant_user_id,
           coalesce(cyc.workday_published_at, lat_batch.published_at) as workday_published_at,
           coalesce(cyc.workday_finalized_at, lat_batch.workday_finalized_at) as workday_finalized_at,
           cyc.payslip_published_at,
           cyc.payroll_paid_at,
           coalesce(cyc.latest_workday_batch_id, lat_batch.batch_id) as latest_workday_batch_id,
           lat_batch.revision as latest_workday_batch_revision,
           lat_batch.status as latest_workday_batch_status,
           lat_batch.scope_project_id as latest_workday_batch_scope_project_id,
           cyc.latest_payslip_batch_id,
           coalesce(cs.total_verified_rows, 0) as total_verified_rows,
           coalesce(cs.confirmed_by_worker_count, 0) as confirmed_by_worker_count,
           coalesce(cs.auto_confirmed_count, 0) as auto_confirmed_count,
           coalesce(cs.disputed_count, 0) as disputed_count,
           coalesce(cs.pending_count, 0) as pending_count,
           (v_can_manage or p.project_id = any(v_acct_ids)) as can_manage_project
      from visible_projects p
      left join public.project_payroll_cycle_instances cyc
        on cyc.period_id = v_period.period_id
       and cyc.project_id = p.project_id
      left join lateral (
        select pa.accountant_user_id
          from public.vendor_finance_project_accountants pa
         where pa.project_id = p.project_id
           and pa.valid_from <= v_today_vn
           and (pa.valid_to is null or pa.valid_to > v_today_vn)
           and (pa.valid_to is null or pa.valid_to > pa.valid_from)
         order by pa.valid_from desc, pa.assignment_id desc
         limit 1
      ) active_pa on true
      left join lateral (
        select b.*
          from public.payroll_import_batches b
         where b.period_id = v_period.period_id
           and (
             (cyc.latest_workday_batch_id is not null and b.batch_id = cyc.latest_workday_batch_id)
             or (
               cyc.latest_workday_batch_id is null
               and b.scope_project_id = p.project_id
               and b.status = 'PUBLISHED'
               and not b.is_stale
             )
           )
         order by (b.batch_id = cyc.latest_workday_batch_id) desc, b.revision desc
         limit 1
      ) lat_batch on true
      left join lateral (
        select
          pg_catalog.count(*)::integer as total_verified_rows,
          pg_catalog.count(*) filter (where wc.confirmation_state = 'CONFIRMED_BY_WORKER')::integer as confirmed_by_worker_count,
          pg_catalog.count(*) filter (where wc.confirmation_state = 'AUTO_CONFIRMED')::integer as auto_confirmed_count,
          pg_catalog.count(*) filter (where wc.confirmation_state = 'DISPUTED')::integer as disputed_count,
          pg_catalog.count(*) filter (where wc.confirmation_id is null)::integer as pending_count
          from public.payroll_import_rows pr
          left join public.worker_workday_confirmations wc on wc.row_id = pr.row_id
         where pr.batch_id = coalesce(cyc.latest_workday_batch_id, lat_batch.batch_id)
           and pr.project_id = p.project_id
           and not pr.is_stale
           and pr.resolved_worker_id is not null
           and pr.match_tier in ('AUTO_DETERMINISTIC', 'CONFIRMED_MANUAL')
      ) cs on true
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'cycle_id', e.cycle_id,
        'period_id', v_period.period_id,
        'project_id', e.project_id,
        'project_name', e.project_name,
        'lifecycle_status', e.lifecycle_status,
        'schedule', pg_catalog.jsonb_build_object(
          'workday_cutoff_day', e.workday_cutoff_day,
          'workday_check_window_days', e.workday_check_window_days,
          'payroll_publish_day', e.payroll_publish_day,
          'payroll_publish_month_offset', e.payroll_publish_month_offset,
          'payroll_payout_day', e.payroll_payout_day,
          'payroll_payout_month_offset', e.payroll_payout_month_offset
        ),
        'cutoff_due_date', case when e.cutoff_due_date is not null then e.cutoff_due_date::text else null end,
        'check_deadline_at', public.project_hub__internal_iso_utc(e.check_deadline_at),
        'payslip_due_date', case when e.payslip_due_date is not null then e.payslip_due_date::text else null end,
        'payout_due_date', case when e.payout_due_date is not null then e.payout_due_date::text else null end,
        'assigned_accountant_user_id', e.assigned_accountant_user_id,
        'assigned_accountant_name', case
          when e.assigned_accountant_user_id is not null
            then public.project_hub__internal_resolve_display_name(e.assigned_accountant_user_id, null)
          else null
        end,
        'cycle_status', e.cycle_status,
        'workday_published_at', public.project_hub__internal_iso_utc(e.workday_published_at),
        'workday_finalized_at', public.project_hub__internal_iso_utc(e.workday_finalized_at),
        'payslip_published_at', public.project_hub__internal_iso_utc(e.payslip_published_at),
        'payroll_paid_at', public.project_hub__internal_iso_utc(e.payroll_paid_at),
        'latest_workday_batch_id', e.latest_workday_batch_id,
        'latest_workday_batch_revision', e.latest_workday_batch_revision,
        'latest_workday_batch_status', e.latest_workday_batch_status,
        'latest_payslip_batch_id', e.latest_payslip_batch_id,
        'confirmation_stats', pg_catalog.jsonb_build_object(
          'total_verified_rows', e.total_verified_rows,
          'confirmed_by_worker_count', e.confirmed_by_worker_count,
          'auto_confirmed_count', e.auto_confirmed_count,
          'disputed_count', e.disputed_count,
          'pending_count', e.pending_count
        ),
        'milestone_statuses', pg_catalog.jsonb_build_object(
          'cutoff', case
            when e.workday_published_at is not null then
              case
                when e.cutoff_due_date is null then 'DONE'
                when (e.workday_published_at at time zone 'Asia/Ho_Chi_Minh')::date <= e.cutoff_due_date then 'DONE_ON_TIME'
                else 'DONE_LATE'
              end
            when e.cutoff_due_date is null then 'UNCONFIGURED'
            when v_today_vn > e.cutoff_due_date then 'OVERDUE'
            when (e.cutoff_due_date - v_today_vn) <= 2 then 'DUE_SOON'
            else 'UPCOMING'
          end,
          'check', case
            when e.workday_finalized_at is not null then
              case
                when e.check_deadline_at is null then 'DONE'
                when e.workday_finalized_at <= (e.check_deadline_at + interval '1 day') then 'DONE_ON_TIME'
                else 'DONE_LATE'
              end
            when e.check_deadline_at is null then
              case when e.workday_published_at is null then 'UPCOMING' else 'UNCONFIGURED' end
            when v_now > e.check_deadline_at then 'OVERDUE'
            when (e.check_deadline_at - v_now) <= interval '24 hours' then 'DUE_SOON'
            else 'UPCOMING'
          end,
          'payslip', case
            when e.payslip_published_at is not null then
              case
                when e.payslip_due_date is null then 'DONE'
                when (e.payslip_published_at at time zone 'Asia/Ho_Chi_Minh')::date <= e.payslip_due_date then 'DONE_ON_TIME'
                else 'DONE_LATE'
              end
            when e.payslip_due_date is null then 'UNCONFIGURED'
            when v_today_vn > e.payslip_due_date then 'OVERDUE'
            when (e.payslip_due_date - v_today_vn) <= 2 then 'DUE_SOON'
            else 'UPCOMING'
          end,
          'payout', case
            when e.payroll_paid_at is not null then
              case
                when e.payout_due_date is null then 'DONE'
                when (e.payroll_paid_at at time zone 'Asia/Ho_Chi_Minh')::date <= e.payout_due_date then 'DONE_ON_TIME'
                else 'DONE_LATE'
              end
            when e.payout_due_date is null then 'UNCONFIGURED'
            when v_today_vn > e.payout_due_date then 'OVERDUE'
            when (e.payout_due_date - v_today_vn) <= 2 then 'DUE_SOON'
            else 'UPCOMING'
          end
        ),
        'can_manage_project', e.can_manage_project,
        'can_finalize_workday', (
          e.can_manage_project
          and e.latest_workday_batch_id is not null
          and e.latest_workday_batch_status = 'PUBLISHED'
          and e.workday_finalized_at is null
          and (
            e.latest_workday_batch_scope_project_id is not null
            or v_can_manage
          )
        )
      )
      order by pg_catalog.lower(e.project_name) asc, e.project_id asc
    ),
    '[]'::jsonb
  )
    into v_cycles
    from enriched e;

  return pg_catalog.jsonb_build_object(
    'period', pg_catalog.jsonb_build_object(
      'period_id', v_period.period_id,
      'period_code', v_period.period_code,
      'label', v_period.label,
      'default_start_date', v_period.default_start_date::text,
      'default_end_date', v_period.default_end_date::text,
      'status', v_period.status
    ),
    'cycles', v_cycles
  );
end;
$function$;

revoke all on function public.workday_payroll_list_project_cycles_v1(text, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_list_project_cycles_v1(text, uuid, uuid, text)
  to service_role;

-- =============================================================================
-- SECTION 7: Updated & New Worker Portal RPCs (Zero-PII, service_role ONLY)
-- =============================================================================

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
   order by (pb.scope_project_id is not null) desc, pb.revision desc, pr.row_index asc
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

  if v_payroll_row_id is not null then
    insert into public.worker_workday_confirmations (
      row_id,
      period_id,
      project_id,
      worker_id,
      confirmation_state,
      confirmed_at,
      confirmed_by_app_user_id,
      dispute_request_id,
      worker_note,
      created_at,
      updated_at
    )
    values (
      v_payroll_row_id,
      v_period.period_id,
      v_entry.project_id,
      v_worker_id,
      'DISPUTED',
      v_now,
      v_wa.app_user_id,
      v_req_id,
      pg_catalog.left(coalesce(v_note, v_reason_text), 1000),
      v_now,
      v_now
    )
    on conflict (row_id) do update
       set confirmation_state = 'DISPUTED',
           dispute_request_id = excluded.dispute_request_id,
           worker_note = coalesce(excluded.worker_note, public.worker_workday_confirmations.worker_note),
           updated_at = v_now;
  end if;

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

-- NEW RPC: public.worker_portal_list_workday_checks_v1 (Zero-PII)
create or replace function public.worker_portal_list_workday_checks_v1(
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
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_wa public.worker_accounts%rowtype;
  v_worker_id uuid;
  v_wp public.worker_profiles%rowtype;
  v_periods jsonb := '[]'::jsonb;
  v_items jsonb := '[]'::jsonb;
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

  if v_worker_id is not null then
    with verified_project_entries as (
      select distinct on (e.project_id)
             e.project_id,
             e.entry_id,
             e.employee_code
        from public.worker_account_entry_links l
        join public.direct_entries e
          on e.entry_id = l.entry_id
         and e.deleted_at is null
         and e.voided_at is null
       where l.worker_account_id = v_wa.worker_account_id
         and l.link_state = 'VERIFIED'
       order by e.project_id, e.first_work_date desc, e.entry_id desc
    ),
    matched_rows as (
      select pr.row_id,
             pr.batch_id,
             pr.period_id,
             per.period_code,
             per.label as period_label,
             per.default_start_date,
             pr.project_id,
             prj.display_name as project_name,
             coalesce(prj.workday_check_window_days, 3)::integer as check_window_days,
             vpe.entry_id,
             vpe.employee_code,
             pr.total_workdays,
             pr.hc_workdays,
             pr.cn_workdays,
             pr.holiday_workdays,
             pr.prev_month_workdays,
             pr.total_hours,
             pr.match_tier,
             pb.published_at,
             pb.check_opened_at,
             coalesce(
               pb.check_deadline_at,
               cyc.check_deadline_at,
               case
                 when pb.published_at is not null
                   then pb.published_at + pg_catalog.make_interval(days => coalesce(prj.workday_check_window_days, 3)::integer)
                 else null
               end
             ) as effective_check_deadline_at,
             pb.workday_finalized_at,
             wc.confirmation_state,
             wc.confirmed_at,
             wc.worker_note,
             wc.dispute_request_id,
             dr.request_code as dispute_request_code,
             dr.status as dispute_status,
             pb.revision,
             pr.row_index
        from verified_project_entries vpe
        join public.direct_entry_projects prj on prj.project_id = vpe.project_id
        join public.payroll_import_rows pr
          on pr.project_id = vpe.project_id
         and pr.resolved_worker_id = v_worker_id
         and pr.match_tier in ('AUTO_DETERMINISTIC', 'CONFIRMED_MANUAL')
         and not pr.is_stale
        join public.payroll_import_batches pb
          on pb.batch_id = pr.batch_id
         and pb.status = 'PUBLISHED'
         and not pb.is_stale
        join public.workday_recon_periods per on per.period_id = pb.period_id
        left join public.project_payroll_cycle_instances cyc
          on cyc.period_id = pb.period_id
         and cyc.project_id = pr.project_id
        left join public.worker_workday_confirmations wc on wc.row_id = pr.row_id
        left join public.approval_requests dr on dr.request_id = wc.dispute_request_id
       where p_period_id is null or pb.period_id = p_period_id
    )
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'row_id', mr.row_id,
          'batch_id', mr.batch_id,
          'period_id', mr.period_id,
          'period_code', mr.period_code,
          'period_label', mr.period_label,
          'project_id', mr.project_id,
          'project_name', mr.project_name,
          'entry_id', mr.entry_id,
          'employee_code', mr.employee_code,
          'total_workdays', mr.total_workdays,
          'hc_workdays', mr.hc_workdays,
          'cn_workdays', mr.cn_workdays,
          'holiday_workdays', mr.holiday_workdays,
          'prev_month_workdays', mr.prev_month_workdays,
          'total_hours', mr.total_hours,
          'match_tier', mr.match_tier,
          'published_at', public.project_hub__internal_iso_utc(mr.published_at),
          'check_opened_at', public.project_hub__internal_iso_utc(coalesce(mr.check_opened_at, mr.published_at)),
          'check_deadline_at', public.project_hub__internal_iso_utc(mr.effective_check_deadline_at),
          'workday_finalized_at', public.project_hub__internal_iso_utc(mr.workday_finalized_at),
          'check_window_days', mr.check_window_days,
          'check_window_status', case
            when mr.workday_finalized_at is not null then 'FINALIZED'
            when mr.effective_check_deadline_at is not null and v_now >= mr.effective_check_deadline_at then 'EXPIRED'
            else 'OPEN'
          end,
          'confirmation_state', mr.confirmation_state,
          'confirmed_at', public.project_hub__internal_iso_utc(mr.confirmed_at),
          'worker_note', mr.worker_note,
          'dispute_request_id', mr.dispute_request_id,
          'dispute_request_code', mr.dispute_request_code,
          'dispute_status', mr.dispute_status,
          'can_confirm', (
            mr.workday_finalized_at is null
            and mr.confirmation_state is null
          ),
          'can_dispute', true
        )
        order by mr.default_start_date desc, mr.period_code desc, pg_catalog.lower(mr.project_name) asc, mr.revision desc, mr.row_index asc
      ),
      '[]'::jsonb
    )
      into v_items
      from matched_rows mr;
  end if;

  return pg_catalog.jsonb_build_object(
    'worker', pg_catalog.jsonb_build_object(
      'worker_account_id', v_wa.worker_account_id,
      'worker_id', v_worker_id,
      'worker_code', v_wp.worker_code,
      'display_name', v_wa.display_name
    ),
    'periods', v_periods,
    'items', v_items
  );
end;
$function$;

revoke all on function public.worker_portal_list_workday_checks_v1(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_list_workday_checks_v1(text, uuid)
  to service_role;

-- NEW RPC: public.worker_portal_confirm_workday_v1 (Zero-PII)
create or replace function public.worker_portal_confirm_workday_v1(
  p_auth_subject text,
  p_row_id uuid,
  p_worker_note text default null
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
  v_worker_id uuid;
  v_note text := nullif(pg_catalog.btrim(coalesce(p_worker_note, '')), '');
  v_row public.payroll_import_rows%rowtype;
  v_batch public.payroll_import_batches%rowtype;
  v_existing public.worker_workday_confirmations%rowtype;
  v_conf public.worker_workday_confirmations%rowtype;
begin
  v_wa := public.worker_portal__internal_assert_worker_actor(p_auth_subject);
  v_worker_id := public.worker_portal__internal_resolve_worker_id(v_wa);

  if p_row_id is null then
    raise exception 'WORKDAY_ROW_NOT_FOUND' using errcode = '22023';
  end if;

  if v_note is not null and (
    pg_catalog.length(v_note) > 1000
    or v_note ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
  ) then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select pr.*
    into v_row
    from public.payroll_import_rows pr
   where pr.row_id = p_row_id
   for update;

  if not found then
    raise exception 'WORKDAY_ROW_NOT_FOUND' using errcode = '22023';
  end if;

  select pb.*
    into v_batch
    from public.payroll_import_batches pb
   where pb.batch_id = v_row.batch_id
   for update;

  if not found
     or v_batch.status <> 'PUBLISHED'
     or v_batch.is_stale
     or v_row.is_stale
     or v_row.project_id is null
     or v_worker_id is null
     or v_row.resolved_worker_id is distinct from v_worker_id
     or v_row.match_tier not in ('AUTO_DETERMINISTIC', 'CONFIRMED_MANUAL')
     or not exists (
       select 1
         from public.worker_account_entry_links l
         join public.direct_entries e
           on e.entry_id = l.entry_id
          and e.deleted_at is null
          and e.voided_at is null
        where l.worker_account_id = v_wa.worker_account_id
          and l.link_state = 'VERIFIED'
          and e.project_id = v_row.project_id
     ) then
    raise exception 'WORKER_PORTAL_FORBIDDEN' using errcode = '42501';
  end if;

  select wc.*
    into v_existing
    from public.worker_workday_confirmations wc
   where wc.row_id = v_row.row_id
   for update;

  if found then
    if v_existing.confirmation_state = 'CONFIRMED_BY_WORKER' then
      return pg_catalog.jsonb_build_object(
        'confirmation', pg_catalog.jsonb_build_object(
          'confirmation_id', v_existing.confirmation_id,
          'row_id', v_existing.row_id,
          'period_id', v_existing.period_id,
          'project_id', v_existing.project_id,
          'confirmation_state', v_existing.confirmation_state,
          'confirmed_at', public.project_hub__internal_iso_utc(v_existing.confirmed_at),
          'worker_note', v_existing.worker_note
        ),
        'already_confirmed', true
      );
    end if;
    if v_existing.confirmation_state = 'DISPUTED' then
      raise exception 'WORKDAY_ROW_DISPUTED' using errcode = '22023';
    end if;
    if v_batch.workday_finalized_at is not null then
      raise exception 'WORKDAY_CHECK_FINALIZED' using errcode = '22023';
    end if;
  elsif v_batch.workday_finalized_at is not null then
    raise exception 'WORKDAY_CHECK_FINALIZED' using errcode = '22023';
  end if;

  insert into public.worker_workday_confirmations (
    row_id,
    period_id,
    project_id,
    worker_id,
    confirmation_state,
    confirmed_at,
    confirmed_by_app_user_id,
    dispute_request_id,
    worker_note,
    created_at,
    updated_at
  )
  values (
    v_row.row_id,
    v_row.period_id,
    v_row.project_id,
    v_worker_id,
    'CONFIRMED_BY_WORKER',
    v_now,
    v_wa.app_user_id,
    null,
    v_note,
    v_now,
    v_now
  )
  on conflict (row_id) do update
     set confirmation_state = 'CONFIRMED_BY_WORKER',
         confirmed_at = v_now,
         confirmed_by_app_user_id = v_wa.app_user_id,
         worker_note = coalesce(excluded.worker_note, public.worker_workday_confirmations.worker_note),
         updated_at = v_now
  returning * into v_conf;

  return pg_catalog.jsonb_build_object(
    'confirmation', pg_catalog.jsonb_build_object(
      'confirmation_id', v_conf.confirmation_id,
      'row_id', v_conf.row_id,
      'period_id', v_conf.period_id,
      'project_id', v_conf.project_id,
      'confirmation_state', v_conf.confirmation_state,
      'confirmed_at', public.project_hub__internal_iso_utc(v_conf.confirmed_at),
      'worker_note', v_conf.worker_note
    ),
    'already_confirmed', false
  );
end;
$function$;

revoke all on function public.worker_portal_confirm_workday_v1(text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_confirm_workday_v1(text, uuid, text)
  to service_role;

-- =============================================================================
-- SECTION 8: Owner Alignment & Fail-Closed Postcheck
-- =============================================================================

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
    raise exception 'MIGRATION_411_OWNER_LOOKUP_FAILED';
  end if;

  if not pg_catalog.pg_has_role(current_user, v_owner_oid, 'SET') then
    return;
  end if;

  for v_obj in
    select tbl
      from pg_catalog.unnest(array[
        'project_payroll_cycle_instances',
        'worker_workday_confirmations'
      ]) as tbl
  loop
    if exists (
      select 1
        from pg_catalog.pg_class c
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and c.relname = v_obj.tbl
         and c.relowner is distinct from v_owner_oid
    ) then
      execute pg_catalog.format('alter table public.%I owner to %I', v_obj.tbl, v_owner);
    end if;
  end loop;

  for v_obj in
    select p.oid::regprocedure as sig
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proowner is distinct from v_owner_oid
       and (
         p.proname in (
           'direct_entry_project_snapshot',
           'project_hub__internal_payroll_schedule_authority',
           'project_hub__internal_resolve_permissions',
           'project_hub_list_projects_v1',
           'project_hub_get_project_detail_v1',
           'project_hub_create_project_v1',
           'project_hub_update_profile_v1',
           'project_hub_list_timeline_v1',
           'project_hub_update_payroll_schedule_v1',
           'workday_payroll__internal_resolve_calendar_date',
           'workday_payroll__internal_resolve_actor_scope',
           'workday_payroll__internal_assert_project_manager_or_accountant',
           'workday_payroll__internal_batch_json',
           'workday_payroll__internal_upsert_project_cycle',
           'workday_payroll_list_batches_v1',
           'workday_payroll_get_batch_v1',
           'workday_payroll_create_batch_v1',
           'workday_payroll_rematch_batch_v1',
           'workday_payroll_confirm_row_match_v1',
           'workday_payroll_reject_batch_v1',
           'workday_payroll_publish_batch_v1',
           'workday_payroll_list_rows_v1',
           'workday_payroll_finalize_workday_v1',
           'workday_payroll_list_project_cycles_v1',
           'worker_portal_create_dispute_v1',
           'worker_portal_list_workday_checks_v1',
           'worker_portal_confirm_workday_v1'
         )
       )
  loop
    execute pg_catalog.format('alter function %s owner to %I', v_obj.sig, v_owner);
  end loop;
end;
$owner_align$;

do $postcheck$
declare
  v_tbl text;
  v_rls boolean;
  v_force boolean;
  v_pol_count integer;
  v_fn text;
  v_has_grant boolean;
  v_has_svc_grant boolean;
  v_secdef boolean;
begin
  foreach v_tbl in array array[
    'project_payroll_cycle_instances',
    'worker_workday_confirmations'
  ]
  loop
    select c.relrowsecurity, c.relforcerowsecurity,
           (select pg_catalog.count(*)::integer from pg_catalog.pg_policies pol
             where pol.schemaname = 'public' and pol.tablename = c.relname)
      into v_rls, v_force, v_pol_count
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = v_tbl
       and c.relkind = 'r';

    if not found or not coalesce(v_rls, false) or not coalesce(v_force, false) or coalesce(v_pol_count, 0) <> 0 then
      raise exception 'MIGRATION_411_RLS_POSTCHECK_FAILED: %', v_tbl;
    end if;

    if pg_catalog.has_table_privilege('public', ('public.' || v_tbl)::regclass, 'SELECT')
       or pg_catalog.has_table_privilege('anon', ('public.' || v_tbl)::regclass, 'SELECT')
       or pg_catalog.has_table_privilege('authenticated', ('public.' || v_tbl)::regclass, 'SELECT')
       or pg_catalog.has_table_privilege('service_role', ('public.' || v_tbl)::regclass, 'SELECT') then
      raise exception 'MIGRATION_411_TABLE_ACL_POSTCHECK_FAILED: %', v_tbl;
    end if;
  end loop;

  foreach v_fn in array array[
    'project_hub__internal_payroll_schedule_authority(uuid,text)',
    'workday_payroll__internal_resolve_calendar_date(date,smallint,smallint)',
    'workday_payroll__internal_assert_project_manager_or_accountant(text,uuid,text)',
    'workday_payroll__internal_upsert_project_cycle(uuid,text,uuid,timestamp with time zone,timestamp with time zone)'
  ]
  loop
    select exists (
      select 1
        from pg_catalog.unnest(array['public', 'anon', 'authenticated', 'service_role']) as r
       where pg_catalog.has_function_privilege(r, ('public.' || v_fn)::regprocedure, 'EXECUTE')
    ) into v_has_grant;

    if v_has_grant then
      raise exception 'MIGRATION_411_INTERNAL_GRANT_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;

  foreach v_fn in array array[
    'project_hub_update_payroll_schedule_v1(uuid,uuid,text,integer,smallint,smallint,smallint,smallint,smallint,smallint,text,text)',
    'workday_payroll_finalize_workday_v1(text,uuid,uuid,boolean)',
    'workday_payroll_list_project_cycles_v1(text,uuid,uuid,text)',
    'worker_portal_list_workday_checks_v1(text,uuid)',
    'worker_portal_confirm_workday_v1(text,uuid,text)'
  ]
  loop
    select p.prosecdef
      into v_secdef
      from pg_catalog.pg_proc p
     where p.oid = ('public.' || v_fn)::regprocedure;

    if not coalesce(v_secdef, false) then
      raise exception 'MIGRATION_411_RPC_SECDEF_POSTCHECK_FAILED: %', v_fn;
    end if;

    select exists (
      select 1
        from pg_catalog.unnest(array['public', 'anon', 'authenticated']) as r
       where pg_catalog.has_function_privilege(r, ('public.' || v_fn)::regprocedure, 'EXECUTE')
    ) into v_has_grant;

    v_has_svc_grant := pg_catalog.has_function_privilege('service_role', ('public.' || v_fn)::regprocedure, 'EXECUTE');

    if v_has_grant or not v_has_svc_grant then
      raise exception 'MIGRATION_411_RPC_ACL_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;
end;
$postcheck$;

commit;
