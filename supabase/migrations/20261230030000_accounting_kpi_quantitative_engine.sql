-- =============================================================================
-- Migration #413: Accounting KPI Quantitative Engine (PR 3)
--
-- Forward-only additive migration:
--   1. Creates Group B table `public.accounting_kpi_snapshots` (ENABLE/FORCE RLS,
--      0 client policies, REVOKE ALL) storing monthly quantitative KPI scores
--      per (period_code, accountant_app_user_id, role_kind IN
--      ('PROJECT_ACCOUNTANT', 'DISBURSING_ACCOUNTANT')), with metric_scores_json,
--      project_breakdown_json, stale fingerprint detection, and lock governance.
--   2. Quantitative 100-point scoring from live BI operational data:
--      - PROJECT_ACCOUNTANT (5 metrics = 100 pts):
--          1. workday_publish_timeliness (25 pts)
--          2. workday_check_and_dispute_sla (20 pts)
--          3. payslip_publish_timeliness (25 pts)
--          4. payroll_and_advance_accuracy (15 pts)
--          5. advance_approval_and_vendor_reconcile (15 pts)
--      - DISBURSING_ACCOUNTANT (3 metrics = 100 pts):
--          1. payroll_payout_timeliness (40 pts)
--          2. salary_advance_disbursement_sla (35 pts)
--             [Owner Decision #5 / PR #156: scores ONLY on timely disbursement
--              (disbursed_at - coalesce(decided_at, created_at) <= 24h SLA);
--              ZERO penalty for optional salary-advance bill uploads.]
--          3. vendor_ap_tax_and_disburse_tasks (25 pts)
--   3. Adds 4 internal helpers (0 EXECUTE grants) and 3 service_role-only RPCs:
--      - public.accounting_kpi_compute_period_v1(uuid, uuid, text, boolean)
--      - public.accounting_kpi_list_snapshots_v1(uuid, uuid, text, text)
--      - public.accounting_kpi_set_lock_v1(uuid, uuid, text, boolean, text)
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Group B Table `public.accounting_kpi_snapshots`
-- =============================================================================

create table if not exists public.accounting_kpi_snapshots (
  snapshot_id uuid primary key default gen_random_uuid(),
  period_code text not null
    constraint accounting_kpi_snapshots_period_code_chk
    check (period_code ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  period_id uuid null
    references public.workday_recon_periods(period_id) on delete set null,
  accountant_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  role_kind text not null
    constraint accounting_kpi_snapshots_role_kind_chk
    check (role_kind in ('PROJECT_ACCOUNTANT', 'DISBURSING_ACCOUNTANT')),
  total_score numeric(5, 2) not null default 0
    constraint accounting_kpi_snapshots_total_score_chk
    check (total_score between 0 and 100),
  metric_scores_json jsonb not null default '{}'::jsonb,
  project_breakdown_json jsonb not null default '[]'::jsonb,
  is_stale boolean not null default false,
  is_locked boolean not null default false,
  locked_at timestamptz null,
  locked_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  lock_reason text null
    constraint accounting_kpi_snapshots_lock_reason_chk
    check (
      lock_reason is null
      or (
        pg_catalog.length(pg_catalog.btrim(lock_reason)) between 1 and 500
        and lock_reason !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      )
    ),
  computed_at timestamptz not null default pg_catalog.clock_timestamp(),
  computed_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  source_fingerprint text not null
    constraint accounting_kpi_snapshots_fingerprint_chk
    check (source_fingerprint ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint accounting_kpi_snapshots_period_acct_role_uniq
    unique (period_code, accountant_app_user_id, role_kind)
);

create index if not exists accounting_kpi_snapshots_period_role_score_idx
  on public.accounting_kpi_snapshots (period_code, role_kind, total_score desc, accountant_app_user_id asc);

create index if not exists accounting_kpi_snapshots_accountant_period_idx
  on public.accounting_kpi_snapshots (accountant_app_user_id, period_code desc);

alter table public.accounting_kpi_snapshots enable row level security;
alter table public.accounting_kpi_snapshots force row level security;
revoke all on table public.accounting_kpi_snapshots from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Internal Helpers (0 EXECUTE Grants)
-- =============================================================================

-- 1. Actor access resolution for Accounting KPI
create or replace function public.accounting_kpi__internal_resolve_actor_access(
  p_auth_subject uuid,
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
  v_today date := public.direct_entry_authorization_date();
  v_is_full_admin boolean := false;
  v_is_bod boolean := false;
  v_is_finance boolean := false;
  v_is_auditor boolean := false;
  v_can_manage boolean := false;
  v_can_view_all boolean := false;
  v_is_accounting_member boolean := false;
  v_is_project_accountant boolean := false;
  v_is_disbursing_accountant boolean := false;
  v_view_scope text;
begin
  if p_auth_subject is null or p_app_user_id is null then
    raise exception 'ACCOUNTING_KPI_FORBIDDEN' using errcode = '42501';
  end if;

  v_user := public.approval__internal_assert_internal_actor(p_auth_subject::text, p_app_user_id);
  v_access := public.approval__internal_actor_access(v_user.app_user_id);
  v_sa_auth := public.salary_advance__internal_resolve_authority(v_user.auth_subject, v_user.app_user_id);

  v_is_full_admin := coalesce((v_access->>'is_full_admin')::boolean, false);
  v_is_bod := coalesce((v_access->>'is_bod_approver')::boolean, false);
  v_is_finance := coalesce((v_access->>'is_finance_reviewer')::boolean, false);
  v_is_auditor := coalesce((v_access->>'is_auditor')::boolean, false)
    or public.direct_entry_authz__internal_group_has_module_role(v_user.app_user_id, 'vendor_finance', 'GLOBAL_VIEWER')
    or public.direct_entry_authz__internal_group_has_module_role(v_user.app_user_id, 'vendor_finance', 'GLOBAL_RECONCILER');

  v_can_manage := v_is_full_admin or v_is_bod or v_is_finance;
  v_can_view_all := v_can_manage or v_is_auditor;

  v_is_project_accountant := coalesce((v_sa_auth->>'is_project_accountant')::boolean, false);
  v_is_disbursing_accountant := coalesce((v_sa_auth->>'is_disbursing_accountant')::boolean, false);
  v_is_accounting_member :=
    v_is_project_accountant
    or v_is_disbursing_accountant
    or public.org_department__internal_has_active_membership(v_user.app_user_id, 'ACCOUNTING', v_today)
    or exists (
      select 1
        from public.accounting_kpi_snapshots s
       where s.accountant_app_user_id = v_user.app_user_id
    );

  if v_can_view_all then
    v_view_scope := 'ALL';
  elsif v_is_accounting_member then
    v_view_scope := 'SELF';
  else
    raise exception 'ACCOUNTING_KPI_FORBIDDEN' using errcode = '42501';
  end if;

  return pg_catalog.jsonb_build_object(
    'app_user_id', v_user.app_user_id,
    'display_name', v_user.display_name,
    'can_compute', v_can_manage,
    'can_lock', v_can_manage,
    'can_view_all', v_can_view_all,
    'view_scope', v_view_scope,
    'is_project_accountant', v_is_project_accountant,
    'is_disbursing_accountant', v_is_disbursing_accountant
  );
end;
$function$;

revoke all on function public.accounting_kpi__internal_resolve_actor_access(uuid, uuid)
  from public, anon, authenticated, service_role;

-- 2. Compute quantitative 100-point KPI for PROJECT_ACCOUNTANT (5 metrics)
create or replace function public.accounting_kpi__internal_compute_project_accountant(
  p_period_code text,
  p_period_id uuid,
  p_start_date date,
  p_end_date date,
  p_accountant_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_period_month date := pg_catalog.to_date(p_period_code || '-01', 'YYYY-MM-DD');
  v_today_vn date := public.direct_entry_authorization_date();
  v_project_ids text[] := array[]::text[];
  v_total_projects integer := 0;

  -- Metric 1: Workday publish timeliness (25 pts)
  v_wd_on_time integer := 0;
  v_wd_late integer := 0;
  v_wd_missing integer := 0;
  v_m1_score numeric(5, 2) := 0;

  -- Metric 2: Workday check completion & dispute SLA (20 pts)
  v_check_on_time integer := 0;
  v_check_late integer := 0;
  v_check_missing integer := 0;
  v_dispute_total integer := 0;
  v_dispute_on_time integer := 0;
  v_m2_denom integer := 0;
  v_m2_num integer := 0;
  v_m2_score numeric(5, 2) := 20;

  -- Metric 3: Payslip publish timeliness (25 pts)
  v_ps_on_time integer := 0;
  v_ps_late integer := 0;
  v_ps_missing integer := 0;
  v_m3_score numeric(5, 2) := 0;

  -- Metric 4: Payroll & advance reconciliation accuracy (15 pts)
  v_total_ps_rows integer := 0;
  v_adv_mismatch_rows integer := 0;
  v_unmatched_ps_rows integer := 0;
  v_disputed_ps_rows integer := 0;
  v_comp_recon_rows integer := 0;
  v_error_rows integer := 0;
  v_m4_score numeric(5, 2) := 15;

  -- Metric 5: Salary advance approval SLA (24h) & Vendor finance reconciliation (15 pts)
  v_adv_total integer := 0;
  v_adv_on_time integer := 0;
  v_vfin_total integer := 0;
  v_vfin_on_time integer := 0;
  v_m5_score numeric(5, 2) := 15;

  v_total_score numeric(5, 2) := 0;
  v_metrics jsonb;
  v_breakdown jsonb := '[]'::jsonb;
  v_fp_source text;
  v_fingerprint text;
begin
  -- Discover all projects owned by this Project Accountant during the period
  select coalesce(array(
    select distinct prj_id
      from (
        select pa.project_id as prj_id
          from public.vendor_finance_project_accountants pa
         where pa.accountant_user_id = p_accountant_user_id
           and pa.valid_from <= p_end_date
           and (pa.valid_to is null or pa.valid_to > p_start_date)
           and (pa.valid_to is null or pa.valid_to > pa.valid_from)
        union
        select cyc.project_id as prj_id
          from public.project_payroll_cycle_instances cyc
         where p_period_id is not null
           and cyc.period_id = p_period_id
           and cyc.assigned_accountant_user_id = p_accountant_user_id
      ) s
     order by prj_id asc
  ), array[]::text[])
    into v_project_ids;

  v_total_projects := coalesce(pg_catalog.array_length(v_project_ids, 1), 0);

  -- Build per-project milestone breakdown & aggregate metrics 1..3
  with proj_rows as (
    select p.project_id,
           p.display_name as project_name,
           coalesce(
             cyc.cutoff_due_date,
             public.workday_payroll__internal_resolve_calendar_date(v_period_month, p.workday_cutoff_day, 0::smallint)
           ) as cutoff_due_date,
           coalesce(cyc.workday_published_at, lat_wb.published_at) as workday_published_at,
           coalesce(cyc.check_deadline_at, lat_wb.check_deadline_at) as check_deadline_at,
           coalesce(cyc.workday_finalized_at, lat_wb.workday_finalized_at) as workday_finalized_at,
           coalesce(
             cyc.payslip_due_date,
             public.workday_payroll__internal_resolve_calendar_date(v_period_month, p.payroll_publish_day, p.payroll_publish_month_offset)
           ) as payslip_due_date,
           coalesce(cyc.payslip_published_at, lat_ps.published_at) as payslip_published_at,
           coalesce(
             cyc.payout_due_date,
             public.workday_payroll__internal_resolve_calendar_date(v_period_month, p.payroll_payout_day, p.payroll_payout_month_offset)
           ) as payout_due_date,
           coalesce(cyc.payroll_paid_at, lat_ps.paid_at) as payroll_paid_at,
           coalesce(cyc.cycle_status, 'NOT_STARTED') as cycle_status,
           coalesce(ps_agg.total_rows, 0)::integer as ps_total_rows,
           coalesce(ps_agg.adv_mismatch_rows, 0)::integer as ps_adv_mismatch_rows,
           coalesce(ps_agg.unmatched_rows, 0)::integer as ps_unmatched_rows,
           coalesce(ps_agg.disputed_rows, 0)::integer as ps_disputed_rows,
           coalesce(ps_agg.error_rows, 0)::integer as ps_error_rows,
           coalesce(disp_agg.total_count, 0)::integer as dispute_total_count,
           coalesce(disp_agg.on_time_count, 0)::integer as dispute_on_time_count,
           coalesce(adv_agg.total_count, 0)::integer as advance_total_count,
           coalesce(adv_agg.on_time_count, 0)::integer as advance_on_time_count,
           coalesce(vf_agg.total_pairs, 0)::integer as vendor_reconcile_total,
           coalesce(vf_agg.reconciled_pairs, 0)::integer as vendor_reconcile_done
      from public.direct_entry_projects p
      left join public.project_payroll_cycle_instances cyc
        on p_period_id is not null
       and cyc.period_id = p_period_id
       and cyc.project_id = p.project_id
      left join lateral (
        select b.*
          from public.payroll_import_batches b
         where p_period_id is not null
           and b.period_id = p_period_id
           and b.scope_project_id = p.project_id
           and b.status = 'PUBLISHED'
           and not b.is_stale
         order by b.revision desc
         limit 1
      ) lat_wb on true
      left join lateral (
        select pb.*
          from public.project_payroll_payslip_batches pb
         where p_period_id is not null
           and pb.period_id = p_period_id
           and pb.project_id = p.project_id
           and pb.status in ('PUBLISHED', 'PAID')
           and not pb.is_stale
         order by pb.revision desc
         limit 1
      ) lat_ps on true
      left join lateral (
        select pg_catalog.count(*)::integer as total_rows,
               pg_catalog.count(*) filter (where pr.advance_reconcile_diff_vnd <> 0)::integer as adv_mismatch_rows,
               pg_catalog.count(*) filter (where pr.resolved_worker_id is null)::integer as unmatched_rows,
               pg_catalog.count(*) filter (where wc.confirmation_state = 'DISPUTED')::integer as disputed_rows,
               pg_catalog.count(*) filter (
                 where pr.advance_reconcile_diff_vnd <> 0
                    or pr.resolved_worker_id is null
                    or wc.confirmation_state = 'DISPUTED'
               )::integer as error_rows
          from public.project_payroll_payslip_rows pr
          join public.project_payroll_payslip_batches pb on pb.payslip_batch_id = pr.payslip_batch_id
          left join public.worker_payslip_confirmations wc on wc.payslip_row_id = pr.payslip_row_id
         where p_period_id is not null
           and pb.period_id = p_period_id
           and pb.project_id = p.project_id
           and pb.status in ('PUBLISHED', 'PAID')
           and not pb.is_stale
           and not pr.is_stale
      ) ps_agg on true
      left join lateral (
        select pg_catalog.count(*)::integer as total_count,
               pg_catalog.count(*) filter (
                 where ar.status = 'COMPLETED'
                   and not exists (
                     select 1
                       from public.approval_tasks tk
                      where tk.request_id = ar.request_id
                        and tk.sla_escalated_at is not null
                   )
               )::integer as on_time_count
          from public.approval_requests ar
         where ar.project_id = p.project_id
           and ar.template_code in ('WORKER_DISPUTE', 'WORKDAY_RECONCILIATION')
           and ar.status not in ('DRAFT', 'WITHDRAWN')
           and (
             (p_period_id is not null and ar.period_id = p_period_id)
             or (
               ar.period_id is null
               and (ar.created_at at time zone 'Asia/Ho_Chi_Minh')::date between p_start_date and p_end_date
             )
           )
      ) disp_agg on true
      left join lateral (
        select pg_catalog.count(*)::integer as total_count,
               pg_catalog.count(*) filter (
                 where sa.decided_at is not null
                   and (sa.decided_at - sa.created_at) <= interval '24 hours'
               )::integer as on_time_count
          from public.salary_advance_requests sa
         where sa.project_id = p.project_id
           and sa.request_state <> 'WITHDRAWN'
           and (sa.created_at at time zone 'Asia/Ho_Chi_Minh')::date between p_start_date and p_end_date
      ) adv_agg on true
      left join lateral (
        with active_vendors as (
          select distinct vfe.vendor_id
            from public.vendor_finance_entries vfe
           where vfe.ledger_scope = 'PROJECT_ACCOUNTANT'
             and vfe.project_id = p.project_id
             and vfe.responsible_accountant_user_id = p_accountant_user_id
             and vfe.effective_date between p_start_date and p_end_date
        )
        select pg_catalog.count(*)::integer as total_pairs,
               pg_catalog.count(*) filter (
                 where exists (
                   select 1
                     from public.vendor_finance_reconciliations vfr
                    where vfr.ledger_scope = 'PROJECT_ACCOUNTANT'
                      and vfr.project_id = p.project_id
                      and vfr.responsible_accountant_user_id = p_accountant_user_id
                      and vfr.vendor_id = av.vendor_id
                      and vfr.as_of_date between p_start_date and p_end_date
                      and vfr.difference_minor = 0
                 )
               )::integer as reconciled_pairs
          from active_vendors av
      ) vf_agg on true
     where p.project_id = any(v_project_ids)
  ),
  evaluated as (
    select pr.*,
           case
             when pr.workday_published_at is null then 'MISSING'
             when pr.cutoff_due_date is null or (pr.workday_published_at at time zone 'Asia/Ho_Chi_Minh')::date <= pr.cutoff_due_date then 'ON_TIME'
             else 'LATE'
           end as workday_status,
           case
             when pr.workday_finalized_at is null then 'MISSING'
             when pr.check_deadline_at is null or pr.workday_finalized_at <= (pr.check_deadline_at + interval '1 day') then 'ON_TIME'
             else 'LATE'
           end as check_status,
           case
             when pr.payslip_published_at is null then 'MISSING'
             when pr.payslip_due_date is null or (pr.payslip_published_at at time zone 'Asia/Ho_Chi_Minh')::date <= pr.payslip_due_date then 'ON_TIME'
             else 'LATE'
           end as payslip_status
      from proj_rows pr
  )
  select pg_catalog.count(*) filter (where e.workday_status = 'ON_TIME')::integer,
         pg_catalog.count(*) filter (where e.workday_status = 'LATE')::integer,
         pg_catalog.count(*) filter (where e.workday_status = 'MISSING')::integer,
         pg_catalog.count(*) filter (where e.check_status = 'ON_TIME')::integer,
         pg_catalog.count(*) filter (where e.check_status = 'LATE')::integer,
         pg_catalog.count(*) filter (where e.check_status = 'MISSING')::integer,
         coalesce(pg_catalog.sum(e.dispute_total_count), 0)::integer,
         coalesce(pg_catalog.sum(e.dispute_on_time_count), 0)::integer,
         pg_catalog.count(*) filter (where e.payslip_status = 'ON_TIME')::integer,
         pg_catalog.count(*) filter (where e.payslip_status = 'LATE')::integer,
         pg_catalog.count(*) filter (where e.payslip_status = 'MISSING')::integer,
         coalesce(pg_catalog.sum(e.ps_total_rows), 0)::integer,
         coalesce(pg_catalog.sum(e.ps_adv_mismatch_rows), 0)::integer,
         coalesce(pg_catalog.sum(e.ps_unmatched_rows), 0)::integer,
         coalesce(pg_catalog.sum(e.ps_disputed_rows), 0)::integer,
         coalesce(pg_catalog.sum(e.ps_error_rows), 0)::integer,
         coalesce(pg_catalog.sum(e.advance_total_count), 0)::integer,
         coalesce(pg_catalog.sum(e.advance_on_time_count), 0)::integer,
         coalesce(pg_catalog.sum(e.vendor_reconcile_total), 0)::integer,
         coalesce(pg_catalog.sum(e.vendor_reconcile_done), 0)::integer,
         coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'project_id', e.project_id,
               'project_name', e.project_name,
               'cycle_status', e.cycle_status,
               'cutoff_due_date', case when e.cutoff_due_date is not null then e.cutoff_due_date::text else null end,
               'workday_published_at', public.project_hub__internal_iso_utc(e.workday_published_at),
               'workday_status', e.workday_status,
               'check_deadline_at', public.project_hub__internal_iso_utc(e.check_deadline_at),
               'workday_finalized_at', public.project_hub__internal_iso_utc(e.workday_finalized_at),
               'check_status', e.check_status,
               'payslip_due_date', case when e.payslip_due_date is not null then e.payslip_due_date::text else null end,
               'payslip_published_at', public.project_hub__internal_iso_utc(e.payslip_published_at),
               'payslip_status', e.payslip_status,
               'payslip_total_rows', e.ps_total_rows,
               'payslip_error_rows', e.ps_error_rows,
               'advance_mismatch_rows', e.ps_adv_mismatch_rows,
               'dispute_total_count', e.dispute_total_count,
               'dispute_on_time_count', e.dispute_on_time_count,
               'advance_total_count', e.advance_total_count,
               'advance_on_time_count', e.advance_on_time_count,
               'vendor_reconcile_total', e.vendor_reconcile_total,
               'vendor_reconcile_done', e.vendor_reconcile_done
             )
             order by pg_catalog.lower(e.project_name) asc, e.project_id asc
           ),
           '[]'::jsonb
         )
    into v_wd_on_time,
         v_wd_late,
         v_wd_missing,
         v_check_on_time,
         v_check_late,
         v_check_missing,
         v_dispute_total,
         v_dispute_on_time,
         v_ps_on_time,
         v_ps_late,
         v_ps_missing,
         v_total_ps_rows,
         v_adv_mismatch_rows,
         v_unmatched_ps_rows,
         v_disputed_ps_rows,
         v_error_rows,
         v_adv_total,
         v_adv_on_time,
         v_vfin_total,
         v_vfin_on_time,
         v_breakdown
    from evaluated e;

  -- Add compensated workday recon items (error indicator on workday accuracy)
  if p_period_id is not null and v_total_projects > 0 then
    select pg_catalog.count(*)::integer
      into v_comp_recon_rows
      from public.workday_recon_items wri
     where wri.period_id = p_period_id
       and wri.project_id = any(v_project_ids)
       and not wri.is_stale
       and wri.decision_code = 'COMPENSATE';
  end if;

  -- Metric 1: 25 pts
  if v_total_projects = 0 then
    v_m1_score := 25.00;
  else
    v_m1_score := pg_catalog.round((25.0 * v_wd_on_time::numeric) / v_total_projects::numeric, 2);
  end if;

  -- Metric 2: 20 pts
  v_m2_denom := v_total_projects + v_dispute_total;
  v_m2_num := v_check_on_time + v_dispute_on_time;
  if v_m2_denom = 0 then
    v_m2_score := 20.00;
  else
    v_m2_score := pg_catalog.round((20.0 * v_m2_num::numeric) / v_m2_denom::numeric, 2);
  end if;

  -- Metric 3: 25 pts
  if v_total_projects = 0 then
    v_m3_score := 25.00;
  else
    v_m3_score := pg_catalog.round((25.0 * v_ps_on_time::numeric) / v_total_projects::numeric, 2);
  end if;

  -- Metric 4: 15 pts
  if v_total_ps_rows = 0 then
    if v_comp_recon_rows = 0 then
      v_m4_score := 15.00;
    else
      v_m4_score := 0.00;
    end if;
  else
    v_m4_score := pg_catalog.round(
      15.0 * greatest(0.0, 1.0 - ((v_error_rows + v_comp_recon_rows)::numeric / v_total_ps_rows::numeric)),
      2
    );
  end if;

  -- Metric 5: 15 pts (salary advance approval SLA 24h + vendor finance reconciliation)
  if v_adv_total > 0 and v_vfin_total > 0 then
    v_m5_score := pg_catalog.round(
      (7.5 * v_adv_on_time::numeric / v_adv_total::numeric)
      + (7.5 * v_vfin_on_time::numeric / v_vfin_total::numeric),
      2
    );
  elsif v_adv_total > 0 then
    v_m5_score := pg_catalog.round((15.0 * v_adv_on_time::numeric) / v_adv_total::numeric, 2);
  elsif v_vfin_total > 0 then
    v_m5_score := pg_catalog.round((15.0 * v_vfin_on_time::numeric) / v_vfin_total::numeric, 2);
  else
    v_m5_score := 15.00;
  end if;

  v_total_score := least(100.00, greatest(0.00, v_m1_score + v_m2_score + v_m3_score + v_m4_score + v_m5_score));

  v_metrics := pg_catalog.jsonb_build_object(
    'workday_publish_timeliness', pg_catalog.jsonb_build_object(
      'label', 'Dung han chot cong va mo check cong',
      'weight', 25,
      'score', v_m1_score,
      'on_time_count', v_wd_on_time,
      'late_count', v_wd_late,
      'missing_count', v_wd_missing,
      'total_count', v_total_projects,
      'no_data', (v_total_projects = 0)
    ),
    'workday_check_and_dispute_sla', pg_catalog.jsonb_build_object(
      'label', 'Hoan tat check cong va xu ly khieu nai dung han',
      'weight', 20,
      'score', v_m2_score,
      'check_on_time_count', v_check_on_time,
      'check_late_count', v_check_late,
      'check_missing_count', v_check_missing,
      'dispute_on_time_count', v_dispute_on_time,
      'dispute_total_count', v_dispute_total,
      'on_time_count', v_m2_num,
      'total_count', v_m2_denom,
      'no_data', (v_m2_denom = 0)
    ),
    'payslip_publish_timeliness', pg_catalog.jsonb_build_object(
      'label', 'Dung han phat hanh bang luong',
      'weight', 25,
      'score', v_m3_score,
      'on_time_count', v_ps_on_time,
      'late_count', v_ps_late,
      'missing_count', v_ps_missing,
      'total_count', v_total_projects,
      'no_data', (v_total_projects = 0)
    ),
    'payroll_and_advance_accuracy', pg_catalog.jsonb_build_object(
      'label', 'Do chinh xac bang luong va doi khop ung luong',
      'weight', 15,
      'score', v_m4_score,
      'total_rows', v_total_ps_rows,
      'error_rows', (v_error_rows + v_comp_recon_rows),
      'advance_mismatch_rows', v_adv_mismatch_rows,
      'unmatched_rows', v_unmatched_ps_rows,
      'disputed_payslip_rows', v_disputed_ps_rows,
      'compensated_recon_rows', v_comp_recon_rows,
      'no_data', (v_total_ps_rows = 0 and v_comp_recon_rows = 0)
    ),
    'advance_approval_and_vendor_reconcile', pg_catalog.jsonb_build_object(
      'label', 'Dung han duyet ung luong va doi soat cong no Vendor',
      'weight', 15,
      'score', v_m5_score,
      'sla_hours', 24,
      'advance_on_time_count', v_adv_on_time,
      'advance_total_count', v_adv_total,
      'vendor_reconcile_done_count', v_vfin_on_time,
      'vendor_reconcile_total_count', v_vfin_total,
      'no_data', (v_adv_total = 0 and v_vfin_total = 0)
    )
  );

  v_fp_source := pg_catalog.concat_ws(
    '|',
    'PA_V1',
    p_period_code,
    p_accountant_user_id::text,
    v_total_score::text,
    v_metrics::text,
    v_breakdown::text
  );
  v_fingerprint := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_fp_source, 'UTF8')), 'hex');

  return pg_catalog.jsonb_build_object(
    'total_score', v_total_score,
    'metric_scores_json', v_metrics,
    'project_breakdown_json', v_breakdown,
    'source_fingerprint', v_fingerprint,
    'as_of_date', v_today_vn::text
  );
end;
$function$;

revoke all on function public.accounting_kpi__internal_compute_project_accountant(text, uuid, date, date, uuid)
  from public, anon, authenticated, service_role;

-- 3. Compute quantitative 100-point KPI for DISBURSING_ACCOUNTANT (3 metrics)
--    STRICT OWNER DECISION #5 (PR #156): Salary advance KPI scores ONLY on timely
--    disbursement (disbursed_at - coalesce(decided_at, created_at) <= 24h SLA),
--    with ZERO penalty for optional advance bill uploads!
create or replace function public.accounting_kpi__internal_compute_disbursing_accountant(
  p_period_code text,
  p_period_id uuid,
  p_start_date date,
  p_end_date date,
  p_accountant_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_period_month date := pg_catalog.to_date(p_period_code || '-01', 'YYYY-MM-DD');
  v_today_vn date := public.direct_entry_authorization_date();

  -- Metric 1: On-time project payroll payout (40 pts)
  v_payout_total integer := 0;
  v_payout_on_time integer := 0;
  v_payout_late integer := 0;
  v_payout_unpaid integer := 0;
  v_payout_evidence_count integer := 0;
  v_m1_score numeric(5, 2) := 40;

  -- Metric 2: On-time salary advance disbursement SLA (35 pts, ZERO bill penalty!)
  v_sa_total integer := 0;
  v_sa_on_time integer := 0;
  v_sa_late integer := 0;
  v_sa_unpaid integer := 0;
  v_sa_bill_uploaded_count integer := 0;
  v_m2_score numeric(5, 2) := 35;

  -- Metric 3: Vendor AP overdue=0, Tax settlements & ACTION_DISBURSE tasks (25 pts)
  v_ap_total integer := 0;
  v_ap_on_time integer := 0;
  v_tax_total integer := 0;
  v_tax_settled integer := 0;
  v_task_total integer := 0;
  v_task_on_time integer := 0;
  v_sub_count integer := 0;
  v_rate_sum numeric := 0;
  v_m3_score numeric(5, 2) := 25;

  v_total_score numeric(5, 2) := 0;
  v_metrics jsonb;
  v_breakdown jsonb := '[]'::jsonb;
  v_fp_source text;
  v_fingerprint text;
begin
  -- Metric 1: Project payroll payouts attributed to this Disbursing Accountant
  -- Includes batches paid by this disburser + published/unpaid cycles due in period
  with payout_scope as (
    select p.project_id,
           p.display_name as project_name,
           coalesce(
             cyc.payout_due_date,
             public.workday_payroll__internal_resolve_calendar_date(v_period_month, p.payroll_payout_day, p.payroll_payout_month_offset)
           ) as payout_due_date,
           coalesce(cyc.payslip_published_at, lat_ps.published_at) as payslip_published_at,
           coalesce(cyc.payroll_paid_at, lat_ps.paid_at) as payroll_paid_at,
           lat_ps.paid_by_app_user_id,
           (lat_ps.payment_evidence_r2_key is not null) as has_payment_evidence,
           coalesce(cyc.cycle_status, 'NOT_STARTED') as cycle_status
      from public.direct_entry_projects p
      left join public.project_payroll_cycle_instances cyc
        on p_period_id is not null
       and cyc.period_id = p_period_id
       and cyc.project_id = p.project_id
      left join lateral (
        select pb.*
          from public.project_payroll_payslip_batches pb
         where p_period_id is not null
           and pb.period_id = p_period_id
           and pb.project_id = p.project_id
           and pb.status in ('PUBLISHED', 'PAID')
           and not pb.is_stale
         order by pb.revision desc
         limit 1
      ) lat_ps on true
     where p_period_id is not null
       and (
         lat_ps.paid_by_app_user_id = p_accountant_user_id
         or (
           coalesce(cyc.payroll_paid_at, lat_ps.paid_at) is null
           and coalesce(cyc.payslip_published_at, lat_ps.published_at) is not null
         )
       )
  ),
  payout_eval as (
    select ps.*,
           case
             when ps.payroll_paid_at is null then 'UNPAID'
             when ps.payout_due_date is null or (ps.payroll_paid_at at time zone 'Asia/Ho_Chi_Minh')::date <= ps.payout_due_date then 'ON_TIME'
             else 'LATE'
           end as payout_status
      from payout_scope ps
  )
  select pg_catalog.count(*)::integer,
         pg_catalog.count(*) filter (where pe.payout_status = 'ON_TIME')::integer,
         pg_catalog.count(*) filter (where pe.payout_status = 'LATE')::integer,
         pg_catalog.count(*) filter (where pe.payout_status = 'UNPAID')::integer,
         pg_catalog.count(*) filter (where pe.has_payment_evidence)::integer,
         coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'project_id', pe.project_id,
               'project_name', pe.project_name,
               'cycle_status', pe.cycle_status,
               'payslip_published_at', public.project_hub__internal_iso_utc(pe.payslip_published_at),
               'payout_due_date', case when pe.payout_due_date is not null then pe.payout_due_date::text else null end,
               'payroll_paid_at', public.project_hub__internal_iso_utc(pe.payroll_paid_at),
               'payout_status', pe.payout_status,
               'has_payment_evidence', pe.has_payment_evidence
             )
             order by pg_catalog.lower(pe.project_name) asc, pe.project_id asc
           ),
           '[]'::jsonb
         )
    into v_payout_total,
         v_payout_on_time,
         v_payout_late,
         v_payout_unpaid,
         v_payout_evidence_count,
         v_breakdown
    from payout_eval pe;

  if v_payout_total = 0 then
    v_m1_score := 40.00;
  else
    v_m1_score := pg_catalog.round((40.0 * v_payout_on_time::numeric) / v_payout_total::numeric, 2);
  end if;

  -- Metric 2: Salary advance disbursement timeliness ONLY (35 pts)
  -- Strictly ignores current_evidence_version / evidence_review_state for scoring (Owner Decision #5 / PR #156)!
  select pg_catalog.count(*)::integer,
         pg_catalog.count(*) filter (
           where r.disbursed_at is not null
             and (r.disbursed_at - coalesce(r.decided_at, r.created_at)) <= interval '24 hours'
         )::integer,
         pg_catalog.count(*) filter (
           where r.disbursed_at is not null
             and (r.disbursed_at - coalesce(r.decided_at, r.created_at)) > interval '24 hours'
         )::integer,
         pg_catalog.count(*) filter (where r.disbursed_at is null)::integer,
         pg_catalog.count(*) filter (where r.current_evidence_version >= 1)::integer
    into v_sa_total,
         v_sa_on_time,
         v_sa_late,
         v_sa_unpaid,
         v_sa_bill_uploaded_count
    from public.salary_advance_requests r
   where r.request_state = 'APPROVED'
     and (coalesce(r.decided_at, r.created_at) at time zone 'Asia/Ho_Chi_Minh')::date
         between p_start_date and p_end_date
     and (
       r.disbursed_by_user_id = p_accountant_user_id
       or r.disbursed_at is null
     );

  if v_sa_total = 0 then
    v_m2_score := 35.00;
  else
    v_m2_score := pg_catalog.round((35.0 * v_sa_on_time::numeric) / v_sa_total::numeric, 2);
  end if;

  -- Metric 3A: Vendor AP obligations with due_date in period (overdue = 0 check)
  -- An obligation is on-time if a matching PAYMENT_RECORDED/ADVANCE_OFFSET_RECORDED
  -- brought the sub-ledger balance <= 0 on or before due_date (or no positive balance remains)
  with ap_obligations as (
    select e.entry_id,
           e.vendor_id,
           e.ledger_scope,
           e.project_id,
           e.responsible_accountant_user_id,
           e.due_date,
           (
             exists (
               select 1
                 from public.vendor_finance_entries pay
                where pay.vendor_id = e.vendor_id
                  and pay.ledger_scope = e.ledger_scope
                  and pay.project_id is not distinct from e.project_id
                  and pay.responsible_accountant_user_id is not distinct from e.responsible_accountant_user_id
                  and pay.entry_type in ('PAYMENT_RECORDED', 'ADVANCE_OFFSET_RECORDED')
                  and pay.effective_date <= e.due_date
                  and pay.vendor_sequence > e.vendor_sequence
                  and pay.balance_after_minor <= 0
             )
             or e.balance_after_minor <= 0
           ) as is_settled_on_time
      from public.vendor_finance_entries e
     where e.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'OPENING_PAYABLE')
       and e.due_date is not null
       and e.due_date between p_start_date and p_end_date
       and not exists (
         select 1
           from public.vendor_finance_entries rev
          where rev.reverses_entry_id = e.entry_id
       )
  )
  select pg_catalog.count(*)::integer,
         pg_catalog.count(*) filter (where is_settled_on_time)::integer
    into v_ap_total, v_ap_on_time
    from ap_obligations;

  -- Metric 3B: Vendor Finance tax obligations (VAT/TNCN) in period settled via vendor_finance_tax_settlement_items
  with tax_obligations as (
    select e.entry_id,
           e.tax_amount_minor,
           coalesce((
             select pg_catalog.sum(si.signed_settled_tax_minor)
               from public.vendor_finance_tax_settlement_items si
              where si.entry_id = e.entry_id
           ), 0) as net_settled_minor
      from public.vendor_finance_entries e
     where e.tax_amount_minor > 0
       and e.entry_type in ('OPENING_PAYABLE', 'DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE')
       and e.effective_date between p_start_date and p_end_date
       and not exists (
         select 1
           from public.vendor_finance_entries rev
          where rev.reverses_entry_id = e.entry_id
       )
  )
  select pg_catalog.count(*)::integer,
         pg_catalog.count(*) filter (where net_settled_minor >= tax_amount_minor)::integer
    into v_tax_total, v_tax_settled
    from tax_obligations;

  -- Metric 3C: ACTION_DISBURSE approval_tasks assigned/decided by this disburser (sla_escalated_at IS NULL)
  select pg_catalog.count(*)::integer,
         pg_catalog.count(*) filter (
           where tk.status = 'DISBURSED'
             and tk.sla_escalated_at is null
         )::integer
    into v_task_total, v_task_on_time
    from public.approval_tasks tk
   where tk.node_type = 'ACTION_DISBURSE'
     and tk.status <> 'SKIPPED'
     and (tk.assignee_app_user_id = p_accountant_user_id or tk.decided_by_app_user_id = p_accountant_user_id)
     and (tk.created_at at time zone 'Asia/Ho_Chi_Minh')::date between p_start_date and p_end_date;

  if v_ap_total > 0 then
    v_sub_count := v_sub_count + 1;
    v_rate_sum := v_rate_sum + (v_ap_on_time::numeric / v_ap_total::numeric);
  end if;
  if v_tax_total > 0 then
    v_sub_count := v_sub_count + 1;
    v_rate_sum := v_rate_sum + (v_tax_settled::numeric / v_tax_total::numeric);
  end if;
  if v_task_total > 0 then
    v_sub_count := v_sub_count + 1;
    v_rate_sum := v_rate_sum + (v_task_on_time::numeric / v_task_total::numeric);
  end if;

  if v_sub_count = 0 then
    v_m3_score := 25.00;
  else
    v_m3_score := pg_catalog.round((25.0 * v_rate_sum) / v_sub_count::numeric, 2);
  end if;

  v_total_score := least(100.00, greatest(0.00, v_m1_score + v_m2_score + v_m3_score));

  v_metrics := pg_catalog.jsonb_build_object(
    'payroll_payout_timeliness', pg_catalog.jsonb_build_object(
      'label', 'Dung han chi thanh toan luong du an',
      'weight', 40,
      'score', v_m1_score,
      'on_time_count', v_payout_on_time,
      'late_count', v_payout_late,
      'unpaid_count', v_payout_unpaid,
      'total_count', v_payout_total,
      'payment_evidence_count', v_payout_evidence_count,
      'no_data', (v_payout_total = 0)
    ),
    'salary_advance_disbursement_sla', pg_catalog.jsonb_build_object(
      'label', 'Dung han giai ngan ung luong NLD (chi tinh tien do, khong phat bill tuy chon)',
      'weight', 35,
      'score', v_m2_score,
      'sla_hours', 24,
      'on_time_count', v_sa_on_time,
      'late_count', v_sa_late,
      'unpaid_count', v_sa_unpaid,
      'total_count', v_sa_total,
      'bill_uploaded_count', v_sa_bill_uploaded_count,
      'optional_bill_penalty_applied', false,
      'no_data', (v_sa_total = 0)
    ),
    'vendor_ap_tax_and_disburse_tasks', pg_catalog.jsonb_build_object(
      'label', 'Dung han cong no Vendor, quyet toan Thue va phieu chi phe duyet',
      'weight', 25,
      'score', v_m3_score,
      'vendor_ap_on_time_count', v_ap_on_time,
      'vendor_ap_total_count', v_ap_total,
      'tax_settled_count', v_tax_settled,
      'tax_total_count', v_tax_total,
      'disburse_task_on_time_count', v_task_on_time,
      'disburse_task_total_count', v_task_total,
      'no_data', (v_sub_count = 0)
    )
  );

  v_fp_source := pg_catalog.concat_ws(
    '|',
    'DA_V1',
    p_period_code,
    p_accountant_user_id::text,
    v_total_score::text,
    v_metrics::text,
    v_breakdown::text
  );
  v_fingerprint := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_fp_source, 'UTF8')), 'hex');

  return pg_catalog.jsonb_build_object(
    'total_score', v_total_score,
    'metric_scores_json', v_metrics,
    'project_breakdown_json', v_breakdown,
    'source_fingerprint', v_fingerprint,
    'as_of_date', v_today_vn::text
  );
end;
$function$;

revoke all on function public.accounting_kpi__internal_compute_disbursing_accountant(text, uuid, date, date, uuid)
  from public, anon, authenticated, service_role;

-- 4. Canonical JSON projection for accounting_kpi_snapshots
create or replace function public.accounting_kpi__internal_snapshot_json(
  p_row public.accounting_kpi_snapshots,
  p_live_stale boolean default false
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select pg_catalog.jsonb_build_object(
    'snapshot_id', p_row.snapshot_id,
    'period_code', p_row.period_code,
    'period_id', p_row.period_id,
    'accountant_app_user_id', p_row.accountant_app_user_id,
    'accountant_name', public.project_hub__internal_resolve_display_name(p_row.accountant_app_user_id, null),
    'employee_code', (
      select op.employee_code
        from public.organization_account_person_links opl
        join public.organization_persons op on op.person_id = opl.person_id
       where opl.app_user_id = p_row.accountant_app_user_id
         and opl.ended_at is null
       order by opl.started_at desc, opl.link_id desc
       limit 1
    ),
    'role_kind', p_row.role_kind,
    'total_score', p_row.total_score,
    'metric_scores_json', p_row.metric_scores_json,
    'project_breakdown_json', p_row.project_breakdown_json,
    'is_stale', (p_row.is_stale or coalesce(p_live_stale, false)),
    'is_locked', p_row.is_locked,
    'locked_at', public.project_hub__internal_iso_utc(p_row.locked_at),
    'locked_by_app_user_id', p_row.locked_by_app_user_id,
    'locked_by_name', case
      when p_row.locked_by_app_user_id is not null
        then public.project_hub__internal_resolve_display_name(p_row.locked_by_app_user_id, null)
      else null
    end,
    'lock_reason', p_row.lock_reason,
    'computed_at', public.project_hub__internal_iso_utc(p_row.computed_at),
    'computed_by_app_user_id', p_row.computed_by_app_user_id,
    'computed_by_name', case
      when p_row.computed_by_app_user_id is not null
        then public.project_hub__internal_resolve_display_name(p_row.computed_by_app_user_id, null)
      else null
    end,
    'source_fingerprint', p_row.source_fingerprint
  );
$function$;

revoke all on function public.accounting_kpi__internal_snapshot_json(public.accounting_kpi_snapshots, boolean)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: 3 Service-Role-Only RPCs
-- =============================================================================

-- 1. public.accounting_kpi_compute_period_v1
create or replace function public.accounting_kpi_compute_period_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_period_code text,
  p_force_recompute boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_access jsonb;
  v_actor_uid uuid;
  v_period_code text := pg_catalog.btrim(coalesce(p_period_code, ''));
  v_period_id uuid := null;
  v_start_date date;
  v_end_date date;
  v_start_ts timestamptz;
  v_end_ts timestamptz;
  v_locked_count integer := 0;
  v_rec record;
  v_calc jsonb;
  v_upserted_count integer := 0;
  v_snapshots jsonb := '[]'::jsonb;
begin
  v_access := public.accounting_kpi__internal_resolve_actor_access(p_auth_subject, p_app_user_id);
  if not coalesce((v_access->>'can_compute')::boolean, false) then
    raise exception 'ACCOUNTING_KPI_FORBIDDEN' using errcode = '42501';
  end if;
  v_actor_uid := (v_access->>'app_user_id')::uuid;

  if v_period_code !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    raise exception 'ACCOUNTING_KPI_INVALID_PERIOD' using errcode = '22023';
  end if;

  v_start_date := pg_catalog.to_date(v_period_code || '-01', 'YYYY-MM-DD');
  v_end_date := (v_start_date + interval '1 month' - interval '1 day')::date;

  select p.period_id, p.default_start_date, p.default_end_date
    into v_period_id, v_start_date, v_end_date
    from public.workday_recon_periods p
   where p.period_code = v_period_code
   order by p.created_at desc
   limit 1;

  if not found then
    v_period_id := null;
    v_start_date := pg_catalog.to_date(v_period_code || '-01', 'YYYY-MM-DD');
    v_end_date := (v_start_date + interval '1 month' - interval '1 day')::date;
  end if;

  v_start_ts := (v_start_date::timestamp at time zone 'Asia/Ho_Chi_Minh');
  v_end_ts := (((v_end_date + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh') - interval '1 millisecond');

  -- Serialize compute per period_code and guard against overwriting locked snapshots
  perform 1
    from public.accounting_kpi_snapshots s
   where s.period_code = v_period_code
   for update;

  select pg_catalog.count(*)::integer
    into v_locked_count
    from public.accounting_kpi_snapshots s
   where s.period_code = v_period_code
     and s.is_locked = true;

  if v_locked_count > 0 then
    raise exception 'ACCOUNTING_KPI_PERIOD_LOCKED' using errcode = 'PT409';
  end if;

  -- Discover and score every active PROJECT_ACCOUNTANT & DISBURSING_ACCOUNTANT for this period
  for v_rec in
    with targets as (
      select distinct pa.accountant_user_id as app_user_id, 'PROJECT_ACCOUNTANT'::text as role_kind
        from public.vendor_finance_project_accountants pa
       where pa.valid_from <= v_end_date
         and (pa.valid_to is null or pa.valid_to > v_start_date)
         and (pa.valid_to is null or pa.valid_to > pa.valid_from)
      union
      select distinct cyc.assigned_accountant_user_id as app_user_id, 'PROJECT_ACCOUNTANT'::text as role_kind
        from public.project_payroll_cycle_instances cyc
       where v_period_id is not null
         and cyc.period_id = v_period_id
         and cyc.assigned_accountant_user_id is not null
      union
      select distinct da.accountant_user_id as app_user_id, 'DISBURSING_ACCOUNTANT'::text as role_kind
        from public.salary_advance_disbursing_accountants da
       where da.created_at <= v_end_ts
         and (da.revoked_at is null or da.revoked_at >= v_start_ts)
      union
      select distinct da.accountant_user_id as app_user_id, 'DISBURSING_ACCOUNTANT'::text as role_kind
        from public.salary_advance_disbursing_accountants da
       where da.revoked_at is null
    )
    select t.app_user_id, t.role_kind
      from targets t
      join public.direct_entry_app_users u on u.app_user_id = t.app_user_id
     order by t.role_kind asc, t.app_user_id asc
  loop
    if v_rec.role_kind = 'PROJECT_ACCOUNTANT' then
      v_calc := public.accounting_kpi__internal_compute_project_accountant(
        v_period_code, v_period_id, v_start_date, v_end_date, v_rec.app_user_id
      );
    else
      v_calc := public.accounting_kpi__internal_compute_disbursing_accountant(
        v_period_code, v_period_id, v_start_date, v_end_date, v_rec.app_user_id
      );
    end if;

    insert into public.accounting_kpi_snapshots (
      period_code,
      period_id,
      accountant_app_user_id,
      role_kind,
      total_score,
      metric_scores_json,
      project_breakdown_json,
      is_stale,
      is_locked,
      computed_at,
      computed_by_app_user_id,
      source_fingerprint,
      created_at,
      updated_at
    )
    values (
      v_period_code,
      v_period_id,
      v_rec.app_user_id,
      v_rec.role_kind,
      (v_calc->>'total_score')::numeric(5, 2),
      v_calc->'metric_scores_json',
      v_calc->'project_breakdown_json',
      false,
      false,
      v_now,
      v_actor_uid,
      v_calc->>'source_fingerprint',
      v_now,
      v_now
    )
    on conflict (period_code, accountant_app_user_id, role_kind) do update
      set period_id = excluded.period_id,
          total_score = excluded.total_score,
          metric_scores_json = excluded.metric_scores_json,
          project_breakdown_json = excluded.project_breakdown_json,
          is_stale = false,
          computed_at = case
            when coalesce(p_force_recompute, false)
              or accounting_kpi_snapshots.source_fingerprint <> excluded.source_fingerprint
              or accounting_kpi_snapshots.is_stale = true
            then excluded.computed_at
            else accounting_kpi_snapshots.computed_at
          end,
          computed_by_app_user_id = excluded.computed_by_app_user_id,
          source_fingerprint = excluded.source_fingerprint,
          updated_at = v_now;

    v_upserted_count := v_upserted_count + 1;
  end loop;

  select coalesce(
    pg_catalog.jsonb_agg(
      public.accounting_kpi__internal_snapshot_json(s, false)
      order by s.role_kind asc, s.total_score desc, s.accountant_app_user_id asc
    ),
    '[]'::jsonb
  )
    into v_snapshots
    from public.accounting_kpi_snapshots s
   where s.period_code = v_period_code;

  return pg_catalog.jsonb_build_object(
    'period_code', v_period_code,
    'period_id', v_period_id,
    'start_date', v_start_date::text,
    'end_date', v_end_date::text,
    'snapshot_count', v_upserted_count,
    'is_locked', false,
    'computed_at', public.project_hub__internal_iso_utc(v_now),
    'snapshots', v_snapshots
  );
end;
$function$;

revoke all on function public.accounting_kpi_compute_period_v1(uuid, uuid, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.accounting_kpi_compute_period_v1(uuid, uuid, text, boolean)
  to service_role;

-- 2. public.accounting_kpi_list_snapshots_v1
create or replace function public.accounting_kpi_list_snapshots_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_period_code text,
  p_role_kind text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_actor_uid uuid;
  v_can_view_all boolean := false;
  v_period_code text := pg_catalog.btrim(coalesce(p_period_code, ''));
  v_role_filter text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_role_kind, ''))), '');
  v_period_id uuid := null;
  v_start_date date;
  v_end_date date;
  v_row public.accounting_kpi_snapshots%rowtype;
  v_live_calc jsonb;
  v_live_stale boolean;
  v_any_locked boolean := false;
  v_any_stale boolean := false;
  v_snapshots jsonb := '[]'::jsonb;
begin
  v_access := public.accounting_kpi__internal_resolve_actor_access(p_auth_subject, p_app_user_id);
  v_actor_uid := (v_access->>'app_user_id')::uuid;
  v_can_view_all := coalesce((v_access->>'can_view_all')::boolean, false);

  if v_period_code !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    raise exception 'ACCOUNTING_KPI_INVALID_PERIOD' using errcode = '22023';
  end if;

  if v_role_filter is not null and v_role_filter not in ('PROJECT_ACCOUNTANT', 'DISBURSING_ACCOUNTANT') then
    raise exception 'ACCOUNTING_KPI_INVALID_ROLE_KIND' using errcode = '22023';
  end if;

  select p.period_id, p.default_start_date, p.default_end_date
    into v_period_id, v_start_date, v_end_date
    from public.workday_recon_periods p
   where p.period_code = v_period_code
   order by p.created_at desc
   limit 1;

  if not found then
    v_period_id := null;
    v_start_date := pg_catalog.to_date(v_period_code || '-01', 'YYYY-MM-DD');
    v_end_date := (v_start_date + interval '1 month' - interval '1 day')::date;
  end if;

  for v_row in
    select s.*
      from public.accounting_kpi_snapshots s
     where s.period_code = v_period_code
       and (v_role_filter is null or s.role_kind = v_role_filter)
       and (v_can_view_all or s.accountant_app_user_id = v_actor_uid)
     order by s.role_kind asc, s.total_score desc, s.accountant_app_user_id asc
  loop
    v_live_stale := false;
    if not v_row.is_locked then
      if v_row.role_kind = 'PROJECT_ACCOUNTANT' then
        v_live_calc := public.accounting_kpi__internal_compute_project_accountant(
          v_period_code, v_period_id, v_start_date, v_end_date, v_row.accountant_app_user_id
        );
      else
        v_live_calc := public.accounting_kpi__internal_compute_disbursing_accountant(
          v_period_code, v_period_id, v_start_date, v_end_date, v_row.accountant_app_user_id
        );
      end if;
      v_live_stale := ((v_live_calc->>'source_fingerprint') is distinct from v_row.source_fingerprint);
    end if;

    if v_row.is_locked then
      v_any_locked := true;
    end if;
    if v_row.is_stale or v_live_stale then
      v_any_stale := true;
    end if;

    v_snapshots := v_snapshots || pg_catalog.jsonb_build_array(
      public.accounting_kpi__internal_snapshot_json(v_row, v_live_stale)
    );
  end loop;

  return pg_catalog.jsonb_build_object(
    'period_code', v_period_code,
    'period_id', v_period_id,
    'start_date', v_start_date::text,
    'end_date', v_end_date::text,
    'access', v_access,
    'is_locked', v_any_locked,
    'has_stale_snapshots', v_any_stale,
    'snapshots', v_snapshots
  );
end;
$function$;

revoke all on function public.accounting_kpi_list_snapshots_v1(uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.accounting_kpi_list_snapshots_v1(uuid, uuid, text, text)
  to service_role;

-- 3. public.accounting_kpi_set_lock_v1
create or replace function public.accounting_kpi_set_lock_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_period_code text,
  p_locked boolean,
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
  v_access jsonb;
  v_actor_uid uuid;
  v_period_code text := pg_catalog.btrim(coalesce(p_period_code, ''));
  v_reason text := pg_catalog.btrim(coalesce(p_reason, ''));
  v_updated_count integer := 0;
  v_snapshots jsonb := '[]'::jsonb;
begin
  v_access := public.accounting_kpi__internal_resolve_actor_access(p_auth_subject, p_app_user_id);
  if not coalesce((v_access->>'can_lock')::boolean, false) then
    raise exception 'ACCOUNTING_KPI_FORBIDDEN' using errcode = '42501';
  end if;
  v_actor_uid := (v_access->>'app_user_id')::uuid;

  if v_period_code !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    raise exception 'ACCOUNTING_KPI_INVALID_PERIOD' using errcode = '22023';
  end if;

  if p_locked is null then
    raise exception 'ACCOUNTING_KPI_INVALID_INPUT' using errcode = '22023';
  end if;

  if pg_catalog.length(v_reason) not between 2 and 500
     or v_reason ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'ACCOUNTING_KPI_REASON_REQUIRED' using errcode = '22023';
  end if;

  update public.accounting_kpi_snapshots
     set is_locked = p_locked,
         locked_at = case when p_locked then v_now else null end,
         locked_by_app_user_id = case when p_locked then v_actor_uid else null end,
         lock_reason = v_reason,
         updated_at = v_now
   where period_code = v_period_code;
  get diagnostics v_updated_count = row_count;

  if v_updated_count = 0 then
    raise exception 'ACCOUNTING_KPI_NOT_FOUND' using errcode = '22023';
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      public.accounting_kpi__internal_snapshot_json(s, false)
      order by s.role_kind asc, s.total_score desc, s.accountant_app_user_id asc
    ),
    '[]'::jsonb
  )
    into v_snapshots
    from public.accounting_kpi_snapshots s
   where s.period_code = v_period_code;

  return pg_catalog.jsonb_build_object(
    'period_code', v_period_code,
    'is_locked', p_locked,
    'updated_count', v_updated_count,
    'lock_reason', v_reason,
    'locked_at', case when p_locked then public.project_hub__internal_iso_utc(v_now) else null end,
    'snapshots', v_snapshots
  );
end;
$function$;

revoke all on function public.accounting_kpi_set_lock_v1(uuid, uuid, text, boolean, text)
  from public, anon, authenticated, service_role;
grant execute on function public.accounting_kpi_set_lock_v1(uuid, uuid, text, boolean, text)
  to service_role;

-- =============================================================================
-- SECTION 4: Owner Alignment & Fail-Closed Postcheck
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
    raise exception 'MIGRATION_413_OWNER_LOOKUP_FAILED';
  end if;

  if not pg_catalog.pg_has_role(current_user, v_owner_oid, 'SET') then
    return;
  end if;

  if exists (
    select 1
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = 'accounting_kpi_snapshots'
       and c.relowner is distinct from v_owner_oid
  ) then
    execute pg_catalog.format('alter table public.accounting_kpi_snapshots owner to %I', v_owner);
  end if;

  for v_obj in
    select p.oid::regprocedure as sig
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proowner is distinct from v_owner_oid
       and p.proname in (
         'accounting_kpi__internal_resolve_actor_access',
         'accounting_kpi__internal_compute_project_accountant',
         'accounting_kpi__internal_compute_disbursing_accountant',
         'accounting_kpi__internal_snapshot_json',
         'accounting_kpi_compute_period_v1',
         'accounting_kpi_list_snapshots_v1',
         'accounting_kpi_set_lock_v1'
       )
  loop
    execute pg_catalog.format('alter function %s owner to %I', v_obj.sig, v_owner);
  end loop;
end;
$owner_align$;

do $postcheck$
declare
  v_rls boolean;
  v_force boolean;
  v_pol_count integer;
  v_fn text;
  v_has_grant boolean;
  v_has_svc_grant boolean;
  v_secdef boolean;
begin
  select c.relrowsecurity, c.relforcerowsecurity,
         (select pg_catalog.count(*)::integer from pg_catalog.pg_policies pol
           where pol.schemaname = 'public' and pol.tablename = c.relname)
    into v_rls, v_force, v_pol_count
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relname = 'accounting_kpi_snapshots'
     and c.relkind = 'r';

  if not found or not coalesce(v_rls, false) or not coalesce(v_force, false) or coalesce(v_pol_count, 0) <> 0 then
    raise exception 'MIGRATION_413_RLS_POSTCHECK_FAILED';
  end if;

  if pg_catalog.has_table_privilege('public', 'public.accounting_kpi_snapshots'::regclass, 'SELECT')
     or pg_catalog.has_table_privilege('anon', 'public.accounting_kpi_snapshots'::regclass, 'SELECT')
     or pg_catalog.has_table_privilege('authenticated', 'public.accounting_kpi_snapshots'::regclass, 'SELECT')
     or pg_catalog.has_table_privilege('service_role', 'public.accounting_kpi_snapshots'::regclass, 'SELECT') then
    raise exception 'MIGRATION_413_TABLE_ACL_POSTCHECK_FAILED';
  end if;

  foreach v_fn in array array[
    'accounting_kpi__internal_resolve_actor_access(uuid,uuid)',
    'accounting_kpi__internal_compute_project_accountant(text,uuid,date,date,uuid)',
    'accounting_kpi__internal_compute_disbursing_accountant(text,uuid,date,date,uuid)',
    'accounting_kpi__internal_snapshot_json(accounting_kpi_snapshots,boolean)'
  ]
  loop
    select exists (
      select 1
        from pg_catalog.unnest(array['public', 'anon', 'authenticated', 'service_role']) as r
       where pg_catalog.has_function_privilege(r, ('public.' || v_fn)::regprocedure, 'EXECUTE')
    ) into v_has_grant;

    if v_has_grant then
      raise exception 'MIGRATION_413_INTERNAL_GRANT_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;

  foreach v_fn in array array[
    'accounting_kpi_compute_period_v1(uuid,uuid,text,boolean)',
    'accounting_kpi_list_snapshots_v1(uuid,uuid,text,text)',
    'accounting_kpi_set_lock_v1(uuid,uuid,text,boolean,text)'
  ]
  loop
    select p.prosecdef
      into v_secdef
      from pg_catalog.pg_proc p
     where p.oid = ('public.' || v_fn)::regprocedure;

    if not coalesce(v_secdef, false) then
      raise exception 'MIGRATION_413_RPC_SECDEF_POSTCHECK_FAILED: %', v_fn;
    end if;

    select exists (
      select 1
        from pg_catalog.unnest(array['public', 'anon', 'authenticated']) as r
       where pg_catalog.has_function_privilege(r, ('public.' || v_fn)::regprocedure, 'EXECUTE')
    ) into v_has_grant;

    v_has_svc_grant := pg_catalog.has_function_privilege('service_role', ('public.' || v_fn)::regprocedure, 'EXECUTE');

    if v_has_grant or not v_has_svc_grant then
      raise exception 'MIGRATION_413_RPC_ACL_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;
end;
$postcheck$;

commit;
