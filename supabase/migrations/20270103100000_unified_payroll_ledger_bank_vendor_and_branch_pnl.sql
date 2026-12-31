-- =============================================================================
-- Migration #423: Unified Payroll Ledger, Flexible Advance Deduction Period,
--                 HRP vs Vendor Deduction Routing, Negative Carryover Tracking,
--                 Bank Payout List, Vendor Settlement, Branch P&L AUTO_SYNC,
--                 and Worker Portal Breakdown & Ironclad Evidence Guard (Wave 3)
--
-- Forward-only additive migration (STRICT LF, zero special symbols):
--   1. Extends public.salary_advance_requests with deduct_in_period_month,
--      recovery_disposition, and adjustment audit metadata.
--   2. Extends public.project_payroll_payslip_rows with Wave 3 ledger columns
--      (carryover prev hours/pay, weekly_paid_w1..w5, system_weekly_paid_total,
--      uniform_gear_deduction, late_penalty_deduction, prev_negative_carryover,
--      weekly_vs_bcc_diff_hours, overpaid_weekly_warning, net_disposition,
--      provider_type_snapshot, vendor_id_snapshot text FK, vendor_name_snapshot).
--   3. Creates 2 Group B tables (FORCE RLS, 0 client policies, REVOKE ALL):
--      - public.project_payroll_negative_carryovers
--      - public.project_payroll_deduction_items (auto-routed HRP vs Vendor)
--   4. Adds 3 internal helpers (0 EXECUTE grants):
--      - workday_payroll__internal_resolve_entry_provider(uuid)
--      - workday_payroll__internal_period_worker_advances_v2(uuid)
--      - workday_payroll__internal_period_weekly_payouts(uuid)
--   5. Updates 5 existing RPCs preserving 100% exact signatures:
--      - workday_payroll_get_payslip_batch_v1 (surfaces Wave 3 row columns)
--      - workday_payroll_publish_payslip_batch_v1 (isolates labor_track pay periods)
--      - workday_payroll_reject_payslip_batch_v1 (reverts settled carryovers)
--      - worker_portal_list_payslips_v1 (Wave 3 breakdown + WORKER_VISIBLE only)
--      - worker_portal_list_workday_checks_v1 (surfaces daily_breakdown_json & shift_hours_json)
--   6. Adds 12 service_role-only SECURITY DEFINER RPCs (locked search_path):
--      - workday_payroll_get_unified_ledger_frame_v2
--      - workday_payroll_list_deduction_items_v1
--      - workday_payroll_upsert_deduction_items_v1
--      - workday_payroll_delete_deduction_item_v1
--      - workday_payroll_set_advance_deduct_period_v1
--      - workday_payroll_save_negative_carryover_disposition_v1
--      - workday_payroll_import_unified_payslip_batch_v2
--      - workday_payroll_get_vendor_settlement_summary_v1
--      - workday_payroll_get_bank_payout_list_v1
--      - branch_finance_get_payroll_cashout_summary_v1
--      - branch_finance_sync_payroll_period_v1
--      - worker_portal_get_payslip_evidence_context_v1
--   7. Ends with owner alignment ($owner_align$) and fail-closed $postcheck$.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Extend public.salary_advance_requests (Deduct Period & Recovery)
-- =============================================================================

alter table public.salary_advance_requests
  add column if not exists deduct_in_period_month text null,
  add column if not exists recovery_disposition text not null default 'NORMAL_DEDUCT',
  add column if not exists deduct_period_updated_at timestamptz null,
  add column if not exists deduct_period_updated_by uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  add column if not exists deduct_period_note text null;

alter table public.salary_advance_requests
  drop constraint if exists salary_advance_requests_deduct_period_month_chk,
  drop constraint if exists salary_advance_requests_recovery_disposition_chk,
  drop constraint if exists salary_advance_requests_deduct_period_note_chk;

alter table public.salary_advance_requests
  add constraint salary_advance_requests_deduct_period_month_chk
    check (
      deduct_in_period_month is null
      or deduct_in_period_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
    ),
  add constraint salary_advance_requests_recovery_disposition_chk
    check (
      recovery_disposition in ('NORMAL_DEDUCT', 'CARRYOVER_NEXT_PERIOD', 'PM_RECOVERY')
    ),
  add constraint salary_advance_requests_deduct_period_note_chk
    check (
      deduct_period_note is null
      or pg_catalog.length(deduct_period_note) <= 500
    );

create index if not exists salary_advance_requests_proj_deduct_month_idx
  on public.salary_advance_requests (project_id, deduct_in_period_month)
  where request_state = 'APPROVED';

-- =============================================================================
-- SECTION 2: Extend public.project_payroll_payslip_rows (Wave 3 Ledger Columns)
-- =============================================================================

alter table public.project_payroll_payslip_rows
  add column if not exists carryover_prev_hours numeric(10, 2) not null default 0,
  add column if not exists carryover_prev_pay_vnd numeric(14, 0) not null default 0,
  add column if not exists weekly_paid_w1_vnd numeric(14, 0) not null default 0,
  add column if not exists weekly_paid_w2_vnd numeric(14, 0) not null default 0,
  add column if not exists weekly_paid_w3_vnd numeric(14, 0) not null default 0,
  add column if not exists weekly_paid_w4_vnd numeric(14, 0) not null default 0,
  add column if not exists weekly_paid_w5_vnd numeric(14, 0) not null default 0,
  add column if not exists system_weekly_paid_total_vnd numeric(14, 0) not null default 0,
  add column if not exists uniform_gear_deduction_vnd numeric(14, 0) not null default 0,
  add column if not exists late_penalty_deduction_vnd numeric(14, 0) not null default 0,
  add column if not exists prev_negative_carryover_vnd numeric(14, 0) not null default 0,
  add column if not exists weekly_vs_bcc_diff_hours numeric(10, 2) null,
  add column if not exists overpaid_weekly_warning boolean not null default false,
  add column if not exists net_disposition text not null default 'PAYABLE',
  add column if not exists provider_type_snapshot text not null default 'hrp',
  add column if not exists vendor_id_snapshot text null
    references public.vendors(vendor_id) on delete restrict,
  add column if not exists vendor_name_snapshot text null;

alter table public.project_payroll_payslip_rows
  drop constraint if exists project_payroll_payslip_rows_net_disp_chk,
  drop constraint if exists project_payroll_payslip_rows_provider_type_chk,
  drop constraint if exists project_payroll_payslip_rows_vendor_name_chk;

alter table public.project_payroll_payslip_rows
  add constraint project_payroll_payslip_rows_net_disp_chk
    check (net_disposition in ('PAYABLE', 'ZERO_SETTLED', 'NEGATIVE_CARRYOVER_NEXT', 'PM_RECOVERY')),
  add constraint project_payroll_payslip_rows_provider_type_chk
    check (provider_type_snapshot in ('hrp', 'vendor')),
  add constraint project_payroll_payslip_rows_vendor_name_chk
    check (vendor_name_snapshot is null or pg_catalog.length(vendor_name_snapshot) <= 256);

create index if not exists project_payroll_payslip_rows_batch_provider_idx
  on public.project_payroll_payslip_rows (payslip_batch_id, provider_type_snapshot, vendor_id_snapshot);

create index if not exists project_payroll_payslip_rows_batch_disp_idx
  on public.project_payroll_payslip_rows (payslip_batch_id, net_disposition)
  where not is_stale;

-- =============================================================================
-- SECTION 3: 2 New Group B Tables (FORCE RLS, 0 Client Policies, REVOKE ALL)
-- =============================================================================

-- 3.1. Negative Carryovers across periods
create table if not exists public.project_payroll_negative_carryovers (
  carryover_id uuid primary key default gen_random_uuid(),
  source_payslip_row_id uuid not null unique
    references public.project_payroll_payslip_rows(payslip_row_id) on delete cascade,
  source_payslip_batch_id uuid not null
    references public.project_payroll_payslip_batches(payslip_batch_id) on delete cascade,
  project_id text not null
    references public.direct_entry_projects(project_id) on delete restrict,
  worker_entry_id uuid null
    references public.direct_entries(entry_id) on delete restrict,
  resolved_worker_id uuid not null
    references public.worker_profiles(worker_id) on delete restrict,
  source_period_month text not null
    constraint project_payroll_negative_carryovers_month_chk
    check (source_period_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  amount_vnd numeric(14, 0) not null
    constraint project_payroll_negative_carryovers_amt_chk
    check (amount_vnd > 0),
  disposition text not null default 'CARRYOVER_NEXT_PERIOD'
    constraint project_payroll_negative_carryovers_disp_chk
    check (disposition in ('CARRYOVER_NEXT_PERIOD', 'PM_RECOVERY', 'SETTLED')),
  target_payslip_row_id uuid null
    references public.project_payroll_payslip_rows(payslip_row_id) on delete set null,
  settled_at timestamptz null,
  note text null
    constraint project_payroll_negative_carryovers_note_chk
    check (note is null or pg_catalog.length(note) <= 1000),
  updated_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index if not exists project_payroll_negative_carryovers_lookup_idx
  on public.project_payroll_negative_carryovers (project_id, resolved_worker_id, disposition, source_period_month desc);

create index if not exists project_payroll_negative_carryovers_target_idx
  on public.project_payroll_negative_carryovers (target_payslip_row_id)
  where target_payslip_row_id is not null;

alter table public.project_payroll_negative_carryovers enable row level security;
alter table public.project_payroll_negative_carryovers force row level security;
revoke all on table public.project_payroll_negative_carryovers
  from public, anon, authenticated, service_role;

-- 3.2. Deduction Items (auto-routed by worker provider_type: HRP vs Vendor)
create table if not exists public.project_payroll_deduction_items (
  deduction_item_id uuid primary key default gen_random_uuid(),
  project_pay_period_id uuid not null
    references public.project_pay_periods(project_pay_period_id) on delete restrict,
  project_id text not null
    references public.direct_entry_projects(project_id) on delete restrict,
  worker_entry_id uuid not null
    references public.direct_entries(entry_id) on delete restrict,
  resolved_worker_id uuid null
    references public.worker_profiles(worker_id) on delete restrict,
  item_type text not null
    constraint project_payroll_deduction_items_type_chk
    check (item_type in ('UNIFORM', 'IC_CARD', 'LOCKER_KEY', 'UNDER_3_DAYS_PENALTY', 'LATE_EARLY', 'OTHER')),
  amount_vnd numeric(14, 0) not null
    constraint project_payroll_deduction_items_amt_chk
    check (amount_vnd > 0),
  routing_target text not null
    constraint project_payroll_deduction_items_routing_chk
    check (routing_target in ('WORKER_PAYSLIP_HRP', 'VENDOR_SETTLEMENT_DEDUCTION')),
  provider_type_snapshot text not null
    constraint project_payroll_deduction_items_provider_chk
    check (provider_type_snapshot in ('hrp', 'vendor')),
  vendor_id_snapshot text null
    references public.vendors(vendor_id) on delete restrict,
  vendor_name_snapshot text null
    constraint project_payroll_deduction_items_vname_chk
    check (vendor_name_snapshot is null or pg_catalog.length(vendor_name_snapshot) <= 256),
  note text null
    constraint project_payroll_deduction_items_note_chk
    check (note is null or pg_catalog.length(note) <= 1000),
  created_by_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  updated_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  deleted_at timestamptz null,
  constraint project_payroll_deduction_items_routing_consistency_chk
    check (
      (provider_type_snapshot = 'hrp' and routing_target = 'WORKER_PAYSLIP_HRP')
      or (provider_type_snapshot = 'vendor' and routing_target = 'VENDOR_SETTLEMENT_DEDUCTION')
    )
);

create index if not exists project_payroll_deduction_items_period_route_idx
  on public.project_payroll_deduction_items (project_pay_period_id, project_id, routing_target)
  where deleted_at is null;

create index if not exists project_payroll_deduction_items_period_entry_idx
  on public.project_payroll_deduction_items (project_pay_period_id, worker_entry_id)
  where deleted_at is null;

create index if not exists project_payroll_deduction_items_period_vendor_idx
  on public.project_payroll_deduction_items (project_pay_period_id, vendor_id_snapshot)
  where deleted_at is null and vendor_id_snapshot is not null;

alter table public.project_payroll_deduction_items enable row level security;
alter table public.project_payroll_deduction_items force row level security;
revoke all on table public.project_payroll_deduction_items
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 4: Internal Helpers (0 EXECUTE Grants)
-- =============================================================================

-- 4.1. Resolve canonical provider_type ('hrp' | 'vendor'), vendor_id (text), vendor_name
create or replace function public.workday_payroll__internal_resolve_entry_provider(
  p_entry_id uuid
)
returns table(
  provider_type text,
  vendor_id text,
  vendor_name text
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_prov text := 'hrp';
  v_vid text := null;
  v_vname text := null;
begin
  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_entry_id;

  if not found then
    return query select 'hrp'::text, null::text, null::text;
    return;
  end if;

  if coalesce(v_entry.provider_type, 'hrp') = 'vendor' or v_entry.vendor_id is not null then
    v_prov := 'vendor';
    v_vid := v_entry.vendor_id;
  end if;

  if v_vid is null then
    select m.provider_type, m.vendor_id
      into v_prov, v_vid
      from public.recruiter_provider_memberships m
     where m.recruiter_id = v_entry.recruiter_id
       and m.is_current = true
     order by m.valid_from desc
     limit 1;
    v_prov := coalesce(v_prov, coalesce(v_entry.provider_type, 'hrp'));
  end if;

  if v_vid is not null then
    v_prov := 'vendor';
    select v.display_name
      into v_vname
      from public.vendors v
     where v.vendor_id = v_vid;
  elsif v_prov = 'vendor' then
    select rec.display_name
      into v_vname
      from public.recruiters rec
     where rec.recruiter_id = v_entry.recruiter_id;
  end if;

  return query select v_prov, v_vid, v_vname;
end;
$function$;

revoke all on function public.workday_payroll__internal_resolve_entry_provider(uuid)
  from public, anon, authenticated, service_role;

-- 4.2. Pull approved salary advances for a project_pay_period honoring deduct_in_period_month & recovery_disposition
create or replace function public.workday_payroll__internal_period_worker_advances_v2(
  p_project_pay_period_id uuid
)
returns table(
  worker_id uuid,
  total_approved_vnd numeric(14, 0),
  disbursed_vnd numeric(14, 0),
  approved_unpaid_vnd numeric(14, 0),
  approved_count integer,
  advances_json jsonb
)
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  with pp as (
    select p.project_pay_period_id,
           p.project_id,
           p.period_month,
           p.cycle_start_date,
           p.cycle_end_date
      from public.project_pay_periods p
     where p.project_pay_period_id = p_project_pay_period_id
  ),
  matched as (
    select coalesce(wp.merged_into_worker_id, wp.worker_id) as root_worker_id,
           r.request_id,
           r.worker_entry_id,
           r.requested_amount_vnd,
           r.deduct_in_period_month,
           r.recovery_disposition,
           r.deduct_period_note,
           r.disbursed_at,
           r.evidence_review_state,
           r.decided_at,
           r.created_at
      from public.salary_advance_requests r
      join pp on pp.project_id = r.project_id
      join public.direct_entries e
        on e.entry_id = r.worker_entry_id
       and e.deleted_at is null
       and e.voided_at is null
      join public.worker_profiles wp
        on wp.worker_id = e.worker_id
     where r.request_state = 'APPROVED'
       and r.recovery_disposition = 'NORMAL_DEDUCT'
       and (
         r.deduct_in_period_month = pp.period_month
         or (
           r.deduct_in_period_month is null
           and (coalesce(r.decided_at, r.created_at) at time zone 'Asia/Ho_Chi_Minh')::date
               between pp.cycle_start_date and pp.cycle_end_date
         )
       )
  )
  select m.root_worker_id as worker_id,
         coalesce(pg_catalog.sum(m.requested_amount_vnd), 0)::numeric(14, 0) as total_approved_vnd,
         coalesce(
           pg_catalog.sum(m.requested_amount_vnd) filter (
             where m.disbursed_at is not null or m.evidence_review_state = 'REVIEWED'
           ),
           0
         )::numeric(14, 0) as disbursed_vnd,
         coalesce(
           pg_catalog.sum(m.requested_amount_vnd) filter (
             where m.disbursed_at is null and m.evidence_review_state <> 'REVIEWED'
           ),
           0
         )::numeric(14, 0) as approved_unpaid_vnd,
         pg_catalog.count(*)::integer as approved_count,
         coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'request_id', m.request_id,
               'worker_entry_id', m.worker_entry_id,
               'requested_amount_vnd', m.requested_amount_vnd::text,
               'deduct_in_period_month', m.deduct_in_period_month,
               'recovery_disposition', m.recovery_disposition,
               'deduct_period_note', m.deduct_period_note,
               'is_disbursed', (m.disbursed_at is not null or m.evidence_review_state = 'REVIEWED'),
               'disbursed_at', public.project_hub__internal_iso_utc(m.disbursed_at),
               'decided_at', public.project_hub__internal_iso_utc(m.decided_at)
             )
             order by coalesce(m.decided_at, m.created_at) asc, m.request_id asc
           ),
           '[]'::jsonb
         ) as advances_json
    from matched m
   group by m.root_worker_id;
$function$;

revoke all on function public.workday_payroll__internal_period_worker_advances_v2(uuid)
  from public, anon, authenticated, service_role;

-- 4.3. Pull PAID weekly payroll payouts W1..W5 & hours for a project_pay_period
create or replace function public.workday_payroll__internal_period_weekly_payouts(
  p_project_pay_period_id uuid
)
returns table(
  worker_id uuid,
  weekly_paid_w1_vnd numeric(14, 0),
  weekly_paid_w2_vnd numeric(14, 0),
  weekly_paid_w3_vnd numeric(14, 0),
  weekly_paid_w4_vnd numeric(14, 0),
  weekly_paid_w5_vnd numeric(14, 0),
  system_weekly_paid_total_vnd numeric(14, 0),
  weekly_published_unpaid_vnd numeric(14, 0),
  weekly_paid_hours numeric(10, 2)
)
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  with raw_weekly as (
    select coalesce(wp.merged_into_worker_id, pr.resolved_worker_id) as root_worker_id,
           sp.week_index,
           pb.status as batch_status,
           greatest(0, coalesce(pr.net_pay_vnd, 0))::numeric(14, 0) as pay_vnd,
           coalesce(pr.total_work_hours, 0)::numeric(10, 2) as work_hours
      from public.project_payroll_payslip_batches pb
      join public.project_payroll_payslip_rows pr
        on pr.payslip_batch_id = pb.payslip_batch_id
       and not pr.is_stale
      join public.project_pay_subperiods sp
        on sp.subperiod_id = pb.subperiod_id
      left join public.worker_profiles wp
        on wp.worker_id = pr.resolved_worker_id
     where pb.project_pay_period_id = p_project_pay_period_id
       and pb.batch_kind = 'WEEKLY'
       and not pb.is_stale
       and pb.status in ('PUBLISHED', 'PAID')
       and pr.resolved_worker_id is not null
  )
  select rw.root_worker_id as worker_id,
         coalesce(pg_catalog.sum(rw.pay_vnd) filter (where rw.batch_status = 'PAID' and rw.week_index = 1), 0)::numeric(14, 0) as weekly_paid_w1_vnd,
         coalesce(pg_catalog.sum(rw.pay_vnd) filter (where rw.batch_status = 'PAID' and rw.week_index = 2), 0)::numeric(14, 0) as weekly_paid_w2_vnd,
         coalesce(pg_catalog.sum(rw.pay_vnd) filter (where rw.batch_status = 'PAID' and rw.week_index = 3), 0)::numeric(14, 0) as weekly_paid_w3_vnd,
         coalesce(pg_catalog.sum(rw.pay_vnd) filter (where rw.batch_status = 'PAID' and rw.week_index = 4), 0)::numeric(14, 0) as weekly_paid_w4_vnd,
         coalesce(pg_catalog.sum(rw.pay_vnd) filter (where rw.batch_status = 'PAID' and rw.week_index >= 5), 0)::numeric(14, 0) as weekly_paid_w5_vnd,
         coalesce(pg_catalog.sum(rw.pay_vnd) filter (where rw.batch_status = 'PAID'), 0)::numeric(14, 0) as system_weekly_paid_total_vnd,
         coalesce(pg_catalog.sum(rw.pay_vnd) filter (where rw.batch_status = 'PUBLISHED'), 0)::numeric(14, 0) as weekly_published_unpaid_vnd,
         coalesce(pg_catalog.sum(rw.work_hours) filter (where rw.batch_status = 'PAID'), 0)::numeric(10, 2) as weekly_paid_hours
    from raw_weekly rw
   group by rw.root_worker_id;
$function$;

revoke all on function public.workday_payroll__internal_period_weekly_payouts(uuid)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 5: Update 5 Existing RPCs (Exact Signatures Preserved)
-- =============================================================================

-- 5.1. workday_payroll_get_payslip_batch_v1 (now projects all Wave 3 row columns)
create or replace function public.workday_payroll_get_payslip_batch_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_payslip_batch_id uuid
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
  v_can_manage boolean := false;
  v_is_disbursing boolean := false;
  v_allowed text[] := array[]::text[];
  v_acct_ids text[] := array[]::text[];
  v_disb_ids text[] := array[]::text[];
  v_batch public.project_payroll_payslip_batches%rowtype;
  v_period public.workday_recon_periods%rowtype;
  v_rows jsonb := '[]'::jsonb;
  v_can_manage_proj boolean := false;
  v_can_disburse_proj boolean := false;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_can_manage := coalesce((v_scope->>'can_manage_payroll')::boolean, false);
  v_is_disbursing := coalesce((v_scope->>'is_disbursing_accountant')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);
  v_acct_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')), array[]::text[]);
  v_disb_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'disbursable_project_ids')), array[]::text[]);

  select b.*
    into v_batch
    from public.project_payroll_payslip_batches b
   where b.payslip_batch_id = p_payslip_batch_id;

  if not found then
    raise exception 'WORKDAY_PAYSLIP_BATCH_NOT_FOUND' using errcode = '22023';
  end if;

  if not (
    v_can_manage
    or (v_can_all and not v_is_disbursing)
    or (v_batch.project_id = any(v_acct_ids))
    or (v_is_disbursing and v_batch.status in ('PUBLISHED', 'PAID'))
    or (v_batch.project_id = any(v_allowed) and v_batch.status in ('PUBLISHED', 'PAID'))
  ) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  select p.*
    into v_period
    from public.workday_recon_periods p
   where p.period_id = v_batch.period_id;

  v_can_manage_proj := v_can_manage or (v_batch.project_id = any(v_acct_ids));
  v_can_disburse_proj := v_batch.project_id = any(v_disb_ids);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'payslip_row_id', r.payslip_row_id,
        'payslip_batch_id', r.payslip_batch_id,
        'period_id', r.period_id,
        'subperiod_id', r.subperiod_id,
        'project_id', r.project_id,
        'row_index', r.row_index,
        'source_workday_row_id', r.source_workday_row_id,
        'worker_entry_id', r.worker_entry_id,
        'resolved_worker_id', r.resolved_worker_id,
        'resolved_worker_code', wp.worker_code,
        'resolved_worker_name', wp.display_name,
        'worker_code_raw', r.worker_code_raw,
        'employee_code_raw', r.employee_code_raw,
        'worker_name_raw', r.worker_name_raw,
        'recruiter_name_snapshot', r.recruiter_name_snapshot,
        'hire_date_snapshot', case when r.hire_date_snapshot is not null then r.hire_date_snapshot::text else null end,
        'provider_type_snapshot', r.provider_type_snapshot,
        'vendor_id_snapshot', r.vendor_id_snapshot,
        'vendor_name_snapshot', r.vendor_name_snapshot,
        'total_work_hours', r.total_work_hours,
        'total_workdays', r.total_workdays,
        'carryover_prev_hours', r.carryover_prev_hours,
        'carryover_prev_pay_vnd', r.carryover_prev_pay_vnd::text,
        'base_salary_vnd', r.base_salary_vnd::text,
        'overtime_salary_vnd', r.overtime_salary_vnd::text,
        'allowance_bonus_vnd', r.allowance_bonus_vnd::text,
        'gross_income_vnd', r.gross_income_vnd::text,
        'system_advance_deduction_vnd', r.system_advance_deduction_vnd::text,
        'system_advance_disbursed_vnd', r.system_advance_disbursed_vnd::text,
        'system_advance_approved_unpaid_vnd', r.system_advance_approved_unpaid_vnd::text,
        'imported_advance_deduction_vnd', r.imported_advance_deduction_vnd::text,
        'advance_reconcile_diff_vnd', r.advance_reconcile_diff_vnd::text
      ) || pg_catalog.jsonb_build_object(
        'weekly_paid_w1_vnd', r.weekly_paid_w1_vnd::text,
        'weekly_paid_w2_vnd', r.weekly_paid_w2_vnd::text,
        'weekly_paid_w3_vnd', r.weekly_paid_w3_vnd::text,
        'weekly_paid_w4_vnd', r.weekly_paid_w4_vnd::text,
        'weekly_paid_w5_vnd', r.weekly_paid_w5_vnd::text,
        'system_weekly_paid_total_vnd', r.system_weekly_paid_total_vnd::text,
        'uniform_gear_deduction_vnd', r.uniform_gear_deduction_vnd::text,
        'late_penalty_deduction_vnd', r.late_penalty_deduction_vnd::text,
        'prev_negative_carryover_vnd', r.prev_negative_carryover_vnd::text,
        'other_deduction_vnd', r.other_deduction_vnd::text,
        'net_pay_vnd', r.net_pay_vnd::text,
        'weekly_vs_bcc_diff_hours', r.weekly_vs_bcc_diff_hours,
        'overpaid_weekly_warning', r.overpaid_weekly_warning,
        'net_disposition', r.net_disposition,
        'negative_carryover_id', nc.carryover_id,
        'negative_carryover_disposition', nc.disposition,
        'negative_carryover_note', nc.note,
        'payment_status', r.payment_status,
        'payout_channel', r.payout_channel,
        'holdback_warning_codes', pg_catalog.to_jsonb(r.holdback_warning_codes),
        'pm_guaranteed', r.pm_guaranteed,
        'pm_guarantee_note', r.pm_guarantee_note,
        'mode_transition_note', r.mode_transition_note,
        'pm_proof_status', r.pm_proof_status,
        'pm_proof_reviewed_at', public.project_hub__internal_iso_utc(r.pm_proof_reviewed_at),
        'pm_proof_reviewed_by', r.pm_proof_reviewed_by,
        'pm_proof_review_note', r.pm_proof_review_note,
        'evidence_count', (
          select pg_catalog.count(*)::integer
            from public.project_payroll_payment_evidence_rows er
            join public.project_payroll_payment_evidences ev
              on ev.evidence_id = er.evidence_id
             and ev.deleted_at is null
           where er.payslip_row_id = r.payslip_row_id
        ),
        'note_raw', r.note_raw,
        'is_stale', r.is_stale,
        'confirmation_state', wc.confirmation_state,
        'worker_confirmed_at', public.project_hub__internal_iso_utc(wc.confirmed_at),
        'dispute_request_id', wc.dispute_request_id
      )
      order by r.row_index asc
    ),
    '[]'::jsonb
  )
    into v_rows
    from public.project_payroll_payslip_rows r
    left join public.worker_profiles wp on wp.worker_id = r.resolved_worker_id
    left join public.worker_payslip_confirmations wc on wc.payslip_row_id = r.payslip_row_id
    left join public.project_payroll_negative_carryovers nc on nc.source_payslip_row_id = r.payslip_row_id
   where r.payslip_batch_id = v_batch.payslip_batch_id;

  return pg_catalog.jsonb_build_object(
    'batch', public.workday_payroll__internal_payslip_batch_json(v_batch, v_can_manage_proj, v_can_disburse_proj, false),
    'period', pg_catalog.jsonb_build_object(
      'period_id', v_period.period_id,
      'period_code', v_period.period_code,
      'label', v_period.label,
      'default_start_date', v_period.default_start_date::text,
      'default_end_date', v_period.default_end_date::text,
      'status', v_period.status
    ),
    'rows', v_rows
  );
end;
$function$;

revoke all on function public.workday_payroll_get_payslip_batch_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_get_payslip_batch_v1(text, uuid, uuid)
  to service_role;

-- 5.2. workday_payroll_publish_payslip_batch_v1 (isolates project_pay_period_id so TEMPORARY & PERMANENT don't clobber)
create or replace function public.workday_payroll_publish_payslip_batch_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_payslip_batch_id uuid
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
  v_can_disburse boolean := false;
  v_batch public.project_payroll_payslip_batches%rowtype;
  v_period public.workday_recon_periods%rowtype;
  v_project public.direct_entry_projects%rowtype;
  v_period_month date;
  v_stale_batches integer := 0;
  v_acct_info jsonb;
  v_acct_uid uuid := null;
  v_cycle public.project_payroll_cycle_instances%rowtype;
begin
  select b.*
    into v_batch
    from public.project_payroll_payslip_batches b
   where b.payslip_batch_id = p_payslip_batch_id
   for update;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'WORKDAY_PAYSLIP_BATCH_NOT_FOUND' using errcode = '22023';
  end if;

  v_scope := public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_batch.project_id
  );
  v_can_disburse := v_batch.project_id = any(
    coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'disbursable_project_ids')), array[]::text[])
  );

  if v_batch.status = 'REJECTED' then
    raise exception 'WORKDAY_BATCH_REJECTED' using errcode = '22023';
  end if;
  if v_batch.status = 'PUBLISHED' then
    raise exception 'WORKDAY_BATCH_ALREADY_PUBLISHED' using errcode = '22023';
  end if;
  if v_batch.status = 'PAID' then
    raise exception 'WORKDAY_PAYSLIP_ALREADY_PAID' using errcode = '22023';
  end if;

  select p.*
    into v_period
    from public.workday_recon_periods p
   where p.period_id = v_batch.period_id
   for update;

  if v_period.status <> 'OPEN' then
    raise exception 'WORKDAY_PERIOD_CLOSED' using errcode = '22023';
  end if;

  if exists (
    select 1
      from public.project_payroll_payslip_batches ob
     where ob.period_id = v_batch.period_id
       and ob.project_id = v_batch.project_id
       and ob.batch_kind = v_batch.batch_kind
       and ob.subperiod_id is not distinct from v_batch.subperiod_id
       and (
         v_batch.project_pay_period_id is null
         or ob.project_pay_period_id is null
         or ob.project_pay_period_id = v_batch.project_pay_period_id
       )
       and ob.payslip_batch_id <> v_batch.payslip_batch_id
       and ob.status = 'PAID'
       and not ob.is_stale
  ) then
    raise exception 'WORKDAY_PAYSLIP_ALREADY_PAID' using errcode = '22023';
  end if;

  update public.project_payroll_payslip_batches ob
     set is_stale = true,
         updated_at = v_now
   where ob.period_id = v_batch.period_id
     and ob.project_id = v_batch.project_id
     and ob.batch_kind = v_batch.batch_kind
     and ob.subperiod_id is not distinct from v_batch.subperiod_id
     and (
       v_batch.project_pay_period_id is null
       or ob.project_pay_period_id is null
       or ob.project_pay_period_id = v_batch.project_pay_period_id
     )
     and ob.payslip_batch_id <> v_batch.payslip_batch_id
     and ob.status = 'PUBLISHED'
     and ob.is_stale = false;
  get diagnostics v_stale_batches = row_count;

  update public.project_payroll_payslip_rows r
     set is_stale = true,
         updated_at = v_now
   where r.period_id = v_batch.period_id
     and r.project_id = v_batch.project_id
     and r.subperiod_id is not distinct from v_batch.subperiod_id
     and r.payslip_batch_id <> v_batch.payslip_batch_id
     and r.is_stale = false
     and exists (
       select 1
         from public.project_payroll_payslip_batches ob
        where ob.payslip_batch_id = r.payslip_batch_id
          and ob.batch_kind = v_batch.batch_kind
          and (
            v_batch.project_pay_period_id is null
            or ob.project_pay_period_id is null
            or ob.project_pay_period_id = v_batch.project_pay_period_id
          )
          and ob.status = 'PUBLISHED'
          and ob.is_stale = true
     );

  update public.project_payroll_payslip_rows r
     set is_stale = false,
         updated_at = v_now
   where r.payslip_batch_id = v_batch.payslip_batch_id
     and r.is_stale = true;

  update public.project_payroll_payslip_batches
     set status = 'PUBLISHED',
         is_stale = false,
         published_by_app_user_id = p_app_user_id,
         published_at = v_now,
         updated_at = v_now
   where payslip_batch_id = v_batch.payslip_batch_id
   returning * into v_batch;

  if v_batch.batch_kind = 'MONTHLY' then
    select prj.* into v_project from public.direct_entry_projects prj where prj.project_id = v_batch.project_id;
    v_period_month := pg_catalog.to_date(pg_catalog.left(v_period.period_code, 7) || '-01', 'YYYY-MM-DD');
    v_acct_info := public.vendor_finance__internal_resolve_active_project_accountant(v_batch.project_id, v_today_vn);
    if coalesce((v_acct_info->>'has_assignment')::boolean, false)
       and nullif(v_acct_info->>'accountant_user_id', '') is not null then
      v_acct_uid := (v_acct_info->>'accountant_user_id')::uuid;
    end if;

    insert into public.project_payroll_cycle_instances (
      period_id,
      project_id,
      cutoff_due_date,
      payslip_due_date,
      payout_due_date,
      assigned_accountant_user_id,
      cycle_status,
      payslip_published_at,
      latest_workday_batch_id,
      latest_payslip_batch_id,
      created_at,
      updated_at
    )
    values (
      v_batch.period_id,
      v_batch.project_id,
      public.workday_payroll__internal_resolve_calendar_date(v_period_month, v_project.workday_cutoff_day, 0::smallint),
      public.workday_payroll__internal_resolve_calendar_date(v_period_month, v_project.payroll_publish_day, v_project.payroll_publish_month_offset),
      public.workday_payroll__internal_resolve_calendar_date(v_period_month, v_project.payroll_payout_day, v_project.payroll_payout_month_offset),
      v_acct_uid,
      'PAYSLIP_PUBLISHED',
      v_now,
      v_batch.source_workday_batch_id,
      v_batch.payslip_batch_id,
      v_now,
      v_now
    )
    on conflict (period_id, project_id) do update
       set payslip_due_date = coalesce(public.project_payroll_cycle_instances.payslip_due_date, excluded.payslip_due_date),
           payout_due_date = coalesce(public.project_payroll_cycle_instances.payout_due_date, excluded.payout_due_date),
           assigned_accountant_user_id = coalesce(public.project_payroll_cycle_instances.assigned_accountant_user_id, excluded.assigned_accountant_user_id),
           cycle_status = case
             when public.project_payroll_cycle_instances.cycle_status = 'PAID' then 'PAID'
             else 'PAYSLIP_PUBLISHED'
           end,
           payslip_published_at = v_now,
           latest_payslip_batch_id = v_batch.payslip_batch_id,
           updated_at = v_now
    returning * into v_cycle;
  end if;

  return pg_catalog.jsonb_build_object(
    'batch', public.workday_payroll__internal_payslip_batch_json(v_batch, true, v_can_disburse, false),
    'stale_batch_count', coalesce(v_stale_batches, 0),
    'cycle', case
      when v_cycle.cycle_id is not null then pg_catalog.jsonb_build_object(
        'cycle_id', v_cycle.cycle_id,
        'period_id', v_cycle.period_id,
        'project_id', v_cycle.project_id,
        'cycle_status', v_cycle.cycle_status,
        'payslip_published_at', public.project_hub__internal_iso_utc(v_cycle.payslip_published_at),
        'payroll_paid_at', public.project_hub__internal_iso_utc(v_cycle.payroll_paid_at),
        'latest_payslip_batch_id', v_cycle.latest_payslip_batch_id
      )
      else null
    end
  );
end;
$function$;

revoke all on function public.workday_payroll_publish_payslip_batch_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_publish_payslip_batch_v1(text, uuid, uuid)
  to service_role;

-- 5.3. workday_payroll_reject_payslip_batch_v1 (also reverts settled negative carryovers cleanly)
create or replace function public.workday_payroll_reject_payslip_batch_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_payslip_batch_id uuid,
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
  v_batch public.project_payroll_payslip_batches%rowtype;
begin
  if v_reason is null or pg_catalog.length(v_reason) > 500 then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select b.*
    into v_batch
    from public.project_payroll_payslip_batches b
   where b.payslip_batch_id = p_payslip_batch_id
   for update;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'WORKDAY_PAYSLIP_BATCH_NOT_FOUND' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_batch.project_id
  );

  if v_batch.status in ('PUBLISHED', 'PAID') then
    raise exception 'WORKDAY_BATCH_ALREADY_PUBLISHED' using errcode = '22023';
  end if;
  if v_batch.status = 'REJECTED' then
    raise exception 'WORKDAY_BATCH_ALREADY_REJECTED' using errcode = '22023';
  end if;

  update public.project_payroll_payslip_batches
     set status = 'REJECTED',
         is_stale = true,
         rejected_by_app_user_id = p_app_user_id,
         rejected_at = v_now,
         rejection_reason = v_reason,
         updated_at = v_now
   where payslip_batch_id = v_batch.payslip_batch_id
   returning * into v_batch;

  update public.project_payroll_payslip_rows
     set is_stale = true,
         updated_at = v_now
   where payslip_batch_id = v_batch.payslip_batch_id
     and not is_stale;

  -- Revert prior negative carryovers that were consumed by this rejected batch
  update public.project_payroll_negative_carryovers nc
     set disposition = 'CARRYOVER_NEXT_PERIOD',
         target_payslip_row_id = null,
         settled_at = null,
         updated_by_app_user_id = p_app_user_id,
         updated_at = v_now
   where nc.target_payslip_row_id in (
     select r.payslip_row_id
       from public.project_payroll_payslip_rows r
      where r.payslip_batch_id = v_batch.payslip_batch_id
   );

  -- Clean up negative carryovers sourced from this rejected batch
  delete from public.project_payroll_negative_carryovers nc
   where nc.source_payslip_batch_id = v_batch.payslip_batch_id;

  return pg_catalog.jsonb_build_object(
    'batch', public.workday_payroll__internal_payslip_batch_json(v_batch, true, false, false)
  );
end;
$function$;

revoke all on function public.workday_payroll_reject_payslip_batch_v1(text, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_reject_payslip_batch_v1(text, uuid, uuid, text)
  to service_role;

-- 5.4. worker_portal_list_payslips_v1 (Wave 3 breakdown + STRICT WORKER_VISIBLE PM_INDIVIDUAL_PROOF only)
create or replace function public.worker_portal_list_payslips_v1(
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
    matched_payslips as (
      select pr.payslip_row_id,
             pr.payslip_batch_id,
             pr.period_id,
             pb.batch_kind,
             pb.project_pay_period_id,
             pb.subperiod_id,
             sp.label as subperiod_label,
             per.period_code,
             per.label as period_label,
             coalesce(pp.period_month, pg_catalog.left(per.period_code, 7)) as period_month,
             per.default_start_date,
             pr.project_id,
             prj.display_name as project_name,
             vpe.entry_id,
             vpe.employee_code,
             pr.total_work_hours,
             pr.total_workdays,
             pr.carryover_prev_hours,
             pr.carryover_prev_pay_vnd,
             pr.base_salary_vnd,
             pr.overtime_salary_vnd,
             pr.allowance_bonus_vnd,
             pr.gross_income_vnd,
             pr.imported_advance_deduction_vnd,
             pr.system_advance_deduction_vnd,
             pr.weekly_paid_w1_vnd,
             pr.weekly_paid_w2_vnd,
             pr.weekly_paid_w3_vnd,
             pr.weekly_paid_w4_vnd,
             pr.weekly_paid_w5_vnd,
             pr.system_weekly_paid_total_vnd,
             pr.uniform_gear_deduction_vnd,
             pr.late_penalty_deduction_vnd,
             pr.prev_negative_carryover_vnd,
             pr.other_deduction_vnd,
             pr.net_pay_vnd,
             pr.net_disposition,
             pr.payment_status,
             pb.published_at,
             pb.paid_at,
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
        join public.project_payroll_payslip_rows pr
          on pr.project_id = vpe.project_id
         and pr.resolved_worker_id = v_worker_id
         and not pr.is_stale
        join public.project_payroll_payslip_batches pb
          on pb.payslip_batch_id = pr.payslip_batch_id
         and pb.status in ('PUBLISHED', 'PAID')
         and not pb.is_stale
        join public.workday_recon_periods per on per.period_id = pb.period_id
        left join public.project_pay_periods pp on pp.project_pay_period_id = pb.project_pay_period_id
        left join public.project_pay_subperiods sp on sp.subperiod_id = pb.subperiod_id
        left join public.worker_payslip_confirmations wc on wc.payslip_row_id = pr.payslip_row_id
        left join public.approval_requests dr on dr.request_id = wc.dispute_request_id
       where p_period_id is null or pb.period_id = p_period_id
    )
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'payslip_row_id', mp.payslip_row_id,
          'payslip_batch_id', mp.payslip_batch_id,
          'batch_kind', mp.batch_kind,
          'project_pay_period_id', mp.project_pay_period_id,
          'subperiod_id', mp.subperiod_id,
          'subperiod_label', mp.subperiod_label,
          'period_id', mp.period_id,
          'period_code', mp.period_code,
          'period_label', mp.period_label,
          'period_month', mp.period_month,
          'project_id', mp.project_id,
          'project_name', mp.project_name,
          'entry_id', mp.entry_id,
          'employee_code', mp.employee_code,
          'total_work_hours', mp.total_work_hours,
          'total_workdays', mp.total_workdays,
          'carryover_prev_hours', mp.carryover_prev_hours,
          'carryover_prev_pay_vnd', mp.carryover_prev_pay_vnd::text,
          'base_salary_vnd', mp.base_salary_vnd::text,
          'overtime_salary_vnd', mp.overtime_salary_vnd::text,
          'allowance_bonus_vnd', mp.allowance_bonus_vnd::text,
          'gross_income_vnd', mp.gross_income_vnd::text,
          'advance_deduction_vnd', mp.imported_advance_deduction_vnd::text,
          'system_advance_deduction_vnd', mp.system_advance_deduction_vnd::text
        ) || pg_catalog.jsonb_build_object(
          'weekly_paid_w1_vnd', mp.weekly_paid_w1_vnd::text,
          'weekly_paid_w2_vnd', mp.weekly_paid_w2_vnd::text,
          'weekly_paid_w3_vnd', mp.weekly_paid_w3_vnd::text,
          'weekly_paid_w4_vnd', mp.weekly_paid_w4_vnd::text,
          'weekly_paid_w5_vnd', mp.weekly_paid_w5_vnd::text,
          'system_weekly_paid_total_vnd', mp.system_weekly_paid_total_vnd::text,
          'uniform_gear_deduction_vnd', mp.uniform_gear_deduction_vnd::text,
          'late_penalty_deduction_vnd', mp.late_penalty_deduction_vnd::text,
          'prev_negative_carryover_vnd', mp.prev_negative_carryover_vnd::text,
          'other_deduction_vnd', mp.other_deduction_vnd::text,
          'net_pay_vnd', mp.net_pay_vnd::text,
          'net_disposition', mp.net_disposition,
          'payment_status', mp.payment_status,
          'published_at', public.project_hub__internal_iso_utc(mp.published_at),
          'paid_at', public.project_hub__internal_iso_utc(mp.paid_at),
          'confirmation_state', mp.confirmation_state,
          'confirmed_at', public.project_hub__internal_iso_utc(mp.confirmed_at),
          'worker_note', mp.worker_note,
          'dispute_request_id', mp.dispute_request_id,
          'dispute_request_code', mp.dispute_request_code,
          'dispute_status', mp.dispute_status,
          'can_confirm', (mp.confirmation_state is null),
          'can_dispute', true,
          'worker_visible_evidences', coalesce((
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'evidence_id', ev.evidence_id,
                'file_name', ev.file_name,
                'mime_type', ev.mime_type,
                'byte_size', ev.byte_size,
                'created_at', public.project_hub__internal_iso_utc(ev.created_at)
              )
              order by ev.created_at desc
            )
              from public.project_payroll_payment_evidence_rows er
              join public.project_payroll_payment_evidences ev
                on ev.evidence_id = er.evidence_id
             where er.payslip_row_id = mp.payslip_row_id
               and ev.deleted_at is null
               and ev.visibility = 'WORKER_VISIBLE'
               and ev.evidence_role = 'PM_INDIVIDUAL_PROOF'
          ), '[]'::jsonb)
        )
        order by mp.default_start_date desc, mp.period_code desc, pg_catalog.lower(mp.project_name) asc, mp.revision desc, mp.row_index asc
      ),
      '[]'::jsonb
    )
      into v_items
      from matched_payslips mp;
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

revoke all on function public.worker_portal_list_payslips_v1(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_list_payslips_v1(text, uuid)
  to service_role;

-- 5.5. worker_portal_list_workday_checks_v1 (surfaces daily_breakdown_json & shift_hours_json from Wave 1 BCC rows)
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
             pr.daily_breakdown_json,
             pg_catalog.jsonb_build_object(
               'regular_day_100_h', pr.regular_day_100_h,
               'regular_night_130_h', pr.regular_night_130_h,
               'ot_day_150_h', pr.ot_day_150_h,
               'ot_night_150_h', pr.ot_night_150_h,
               'ot_night_200_h', pr.ot_night_200_h,
               'sunday_day_200_h', pr.sunday_day_200_h,
               'sunday_night_270_h', pr.sunday_night_270_h,
               'holiday_day_300_h', pr.holiday_day_300_h,
               'holiday_night_390_h', pr.holiday_night_390_h,
               'night_allowance_30_h', pr.night_allowance_30_h,
               'paid_leave_h', pr.paid_leave_h,
               'unpaid_leave_h', pr.unpaid_leave_h,
               'absent_h', pr.absent_h,
               'late_minutes', pr.late_minutes,
               'early_leave_minutes', pr.early_leave_minutes,
               'meal_count', pr.meal_count
             ) as shift_hours_json,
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
          'daily_breakdown_json', mr.daily_breakdown_json,
          'shift_hours_json', mr.shift_hours_json,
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

-- =============================================================================
-- SECTION 6: 12 New service_role-Only RPCs (SECURITY DEFINER, Locked search_path)
-- =============================================================================

-- 6.1. public.workday_payroll_get_unified_ledger_frame_v2
create or replace function public.workday_payroll_get_unified_ledger_frame_v2(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_pay_period_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_pp public.project_pay_periods%rowtype;
  v_period public.workday_recon_periods%rowtype;
  v_project public.direct_entry_projects%rowtype;
  v_wd_batch public.payroll_import_batches%rowtype;
  v_has_wd_batch boolean := false;
  v_latest_monthly_id uuid := null;
  v_latest_monthly_status text := null;
  v_subperiods jsonb := '[]'::jsonb;
  v_rows jsonb := '[]'::jsonb;
  v_vendor_ded_summary jsonb := '[]'::jsonb;
  v_totals jsonb := '{}'::jsonb;
begin
  if p_project_pay_period_id is null then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select pp.*
    into v_pp
    from public.project_pay_periods pp
   where pp.project_pay_period_id = p_project_pay_period_id;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'PROJECT_PAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_pp.project_id
  );

  select p.* into v_period from public.workday_recon_periods p where p.period_id = v_pp.period_id;
  select prj.* into v_project from public.direct_entry_projects prj where prj.project_id = v_pp.project_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'subperiod_id', sp.subperiod_id,
        'week_index', sp.week_index,
        'label', sp.label,
        'start_date', sp.start_date::text,
        'end_date', sp.end_date::text,
        'status', sp.status
      )
      order by sp.week_index asc
    ),
    '[]'::jsonb
  )
    into v_subperiods
    from public.project_pay_subperiods sp
   where sp.project_pay_period_id = v_pp.project_pay_period_id;

  select b.*
    into v_wd_batch
    from public.payroll_import_batches b
   where not b.is_stale
     and b.status <> 'REJECTED'
     and (
       b.project_pay_period_id = v_pp.project_pay_period_id
       or (
         b.period_id = v_pp.period_id
         and (
           b.scope_project_id = v_pp.project_id
           or (
             b.scope_project_id is null
             and exists (
               select 1
                 from public.payroll_import_rows r0
                where r0.batch_id = b.batch_id
                  and r0.project_id = v_pp.project_id
                  and not r0.is_stale
             )
           )
         )
       )
     )
   order by
     (b.project_pay_period_id = v_pp.project_pay_period_id) desc,
     (b.status = 'PUBLISHED') desc,
     (b.workday_finalized_at is not null) desc,
     b.revision desc
   limit 1;

  v_has_wd_batch := found;

  select pb.payslip_batch_id, pb.status
    into v_latest_monthly_id, v_latest_monthly_status
    from public.project_payroll_payslip_batches pb
   where pb.project_id = v_pp.project_id
     and pb.batch_kind = 'MONTHLY'
     and not pb.is_stale
     and pb.status <> 'REJECTED'
     and (
       pb.project_pay_period_id = v_pp.project_pay_period_id
       or (pb.project_pay_period_id is null and pb.period_id = v_pp.period_id)
     )
   order by (pb.project_pay_period_id = v_pp.project_pay_period_id) desc, pb.revision desc
   limit 1;

  with bcc_rows as (
    select coalesce(wp.merged_into_worker_id, pr.resolved_worker_id) as worker_id,
           (pg_catalog.array_agg(pr.row_id order by pr.row_index asc))[1] as source_workday_row_id,
           (pg_catalog.array_agg(pr.resolved_entry_id order by pr.row_index asc) filter (where pr.resolved_entry_id is not null))[1] as bcc_entry_id,
           pg_catalog.min(pr.row_index) as first_row_index,
           coalesce(pg_catalog.sum(pr.total_workdays), 0)::numeric(10, 2) as total_workdays,
           coalesce(pg_catalog.sum(pr.hc_workdays), 0)::numeric(10, 2) as hc_workdays,
           coalesce(pg_catalog.sum(pr.cn_workdays), 0)::numeric(10, 2) as cn_workdays,
           coalesce(pg_catalog.sum(pr.holiday_workdays), 0)::numeric(10, 2) as holiday_workdays,
           coalesce(pg_catalog.sum(pr.prev_month_workdays), 0)::numeric(10, 2) as prev_month_workdays,
           coalesce(pg_catalog.sum(pr.total_hours), 0)::numeric(10, 2) as total_hours,
           pg_catalog.jsonb_build_object(
             'regular_day_100_h', coalesce(pg_catalog.sum(pr.regular_day_100_h), 0)::numeric(10, 2),
             'regular_night_130_h', coalesce(pg_catalog.sum(pr.regular_night_130_h), 0)::numeric(10, 2),
             'ot_day_150_h', coalesce(pg_catalog.sum(pr.ot_day_150_h), 0)::numeric(10, 2),
             'ot_night_150_h', coalesce(pg_catalog.sum(pr.ot_night_150_h), 0)::numeric(10, 2),
             'ot_night_200_h', coalesce(pg_catalog.sum(pr.ot_night_200_h), 0)::numeric(10, 2),
             'sunday_day_200_h', coalesce(pg_catalog.sum(pr.sunday_day_200_h), 0)::numeric(10, 2),
             'sunday_night_270_h', coalesce(pg_catalog.sum(pr.sunday_night_270_h), 0)::numeric(10, 2),
             'holiday_day_300_h', coalesce(pg_catalog.sum(pr.holiday_day_300_h), 0)::numeric(10, 2),
             'holiday_night_390_h', coalesce(pg_catalog.sum(pr.holiday_night_390_h), 0)::numeric(10, 2),
             'night_allowance_30_h', coalesce(pg_catalog.sum(pr.night_allowance_30_h), 0)::numeric(10, 2),
             'paid_leave_h', coalesce(pg_catalog.sum(pr.paid_leave_h), 0)::numeric(10, 2),
             'unpaid_leave_h', coalesce(pg_catalog.sum(pr.unpaid_leave_h), 0)::numeric(10, 2),
             'absent_h', coalesce(pg_catalog.sum(pr.absent_h), 0)::numeric(10, 2),
             'late_minutes', coalesce(pg_catalog.sum(pr.late_minutes), 0)::integer,
             'early_leave_minutes', coalesce(pg_catalog.sum(pr.early_leave_minutes), 0)::integer,
             'meal_count', coalesce(pg_catalog.sum(pr.meal_count), 0)::numeric(8, 2)
           ) as bcc_shift_hours,
           (pg_catalog.array_agg(wc.confirmation_state order by pr.row_index asc))[1] as confirmation_state
      from public.payroll_import_rows pr
      left join public.worker_profiles wp on wp.worker_id = pr.resolved_worker_id
      left join public.worker_workday_confirmations wc on wc.row_id = pr.row_id
     where v_has_wd_batch
       and pr.batch_id = v_wd_batch.batch_id
       and pr.project_id = v_pp.project_id
       and not pr.is_stale
       and pr.resolved_worker_id is not null
       and pr.match_tier in ('AUTO_DETERMINISTIC', 'CONFIRMED_MANUAL')
     group by coalesce(wp.merged_into_worker_id, pr.resolved_worker_id)
  ),
  adv as (
    select * from public.workday_payroll__internal_period_worker_advances_v2(v_pp.project_pay_period_id)
  ),
  wk as (
    select * from public.workday_payroll__internal_period_weekly_payouts(v_pp.project_pay_period_id)
  ),
  prev_neg as (
    select coalesce(wp.merged_into_worker_id, nc.resolved_worker_id) as worker_id,
           coalesce(pg_catalog.sum(nc.amount_vnd), 0)::numeric(14, 0) as prev_negative_carryover_vnd,
           coalesce(pg_catalog.jsonb_agg(nc.carryover_id order by nc.source_period_month asc, nc.carryover_id asc), '[]'::jsonb) as carryover_ids
      from public.project_payroll_negative_carryovers nc
      join public.project_payroll_payslip_rows sr on sr.payslip_row_id = nc.source_payslip_row_id
      join public.project_payroll_payslip_batches sb on sb.payslip_batch_id = nc.source_payslip_batch_id
      left join public.worker_profiles wp on wp.worker_id = nc.resolved_worker_id
     where nc.project_id = v_pp.project_id
       and nc.disposition = 'CARRYOVER_NEXT_PERIOD'
       and nc.source_period_month < v_pp.period_month
       and not sr.is_stale
       and not sb.is_stale
       and sb.status <> 'REJECTED'
     group by coalesce(wp.merged_into_worker_id, nc.resolved_worker_id)
  ),
  ded as (
    select coalesce(wp.merged_into_worker_id, d.resolved_worker_id, e.worker_id) as worker_id,
           coalesce(
             pg_catalog.sum(d.amount_vnd) filter (
               where d.routing_target = 'WORKER_PAYSLIP_HRP'
                 and d.item_type in ('UNIFORM', 'IC_CARD', 'LOCKER_KEY', 'OTHER')
             ),
             0
           )::numeric(14, 0) as uniform_gear_deduction_vnd,
           coalesce(
             pg_catalog.sum(d.amount_vnd) filter (
               where d.routing_target = 'WORKER_PAYSLIP_HRP'
                 and d.item_type in ('UNDER_3_DAYS_PENALTY', 'LATE_EARLY')
             ),
             0
           )::numeric(14, 0) as late_penalty_deduction_vnd,
           coalesce(
             pg_catalog.sum(d.amount_vnd) filter (
               where d.routing_target = 'VENDOR_SETTLEMENT_DEDUCTION'
             ),
             0
           )::numeric(14, 0) as vendor_routed_deduction_vnd
      from public.project_payroll_deduction_items d
      join public.direct_entries e on e.entry_id = d.worker_entry_id
      left join public.worker_profiles wp on wp.worker_id = coalesce(d.resolved_worker_id, e.worker_id)
     where d.project_pay_period_id = v_pp.project_pay_period_id
       and d.deleted_at is null
     group by coalesce(wp.merged_into_worker_id, d.resolved_worker_id, e.worker_id)
  ),
  active_entries as (
    select distinct on (coalesce(wp.merged_into_worker_id, e.worker_id))
           coalesce(wp.merged_into_worker_id, e.worker_id) as worker_id,
           e.entry_id,
           e.employee_code,
           e.recruiter_id,
           e.first_work_date,
           e.worker_details,
           st.status as emp_status,
           st.leave_date
      from public.direct_entries e
      join public.direct_entry_submissions s on s.submission_id = e.submission_id and s.state = 'SUBMITTED'
      join public.worker_profiles wp on wp.worker_id = e.worker_id
      left join lateral (
        select ev.status, ev.leave_date
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.version desc
         limit 1
      ) st on true
     where e.project_id = v_pp.project_id
       and e.deleted_at is null
       and e.voided_at is null
       and e.worker_id is not null
       and e.first_work_date <= v_pp.cycle_end_date
       and (
         e.labor_type = v_pp.labor_track
         or coalesce(wp.merged_into_worker_id, e.worker_id) in (
           select worker_id from bcc_rows
           union select worker_id from adv
           union select worker_id from wk
           union select worker_id from prev_neg
           union select worker_id from ded
         )
       )
       and (
         coalesce(st.status, 'ON') <> 'OFF'
         or (st.leave_date is not null and st.leave_date >= v_pp.cycle_start_date)
         or coalesce(wp.merged_into_worker_id, e.worker_id) in (
           select worker_id from bcc_rows
           union select worker_id from adv
           union select worker_id from wk
           union select worker_id from prev_neg
           union select worker_id from ded
         )
       )
     order by coalesce(wp.merged_into_worker_id, e.worker_id),
              (e.labor_type = v_pp.labor_track) desc,
              e.first_work_date desc,
              e.entry_id desc
  ),
  worker_universe as (
    select worker_id from bcc_rows
    union select worker_id from adv
    union select worker_id from wk
    union select worker_id from prev_neg
    union select worker_id from ded
    union select worker_id from active_entries
  ),
  assembled as (
    select pg_catalog.row_number() over (
             order by coalesce(b.first_row_index, 999999) asc,
                      coalesce(prov.provider_type, 'hrp') asc,
                      wp.worker_code asc
           )::integer as row_index,
           wu.worker_id,
           ent.entry_id as worker_entry_id,
           b.source_workday_row_id,
           wp.worker_code,
           ent.employee_code,
           coalesce(wp.display_name, public.salary_advance__internal_worker_display_name(ent.worker_details)) as full_name,
           ent.recruiter_id,
           coalesce(rec.display_name, 'Chưa cập nhật') as recruiter_name,
           coalesce(prov.provider_type, 'hrp') as provider_type,
           prov.vendor_id,
           prov.vendor_name,
           ent.first_work_date as hire_date,
           ent.leave_date,
           coalesce(ent.emp_status, 'ON') as employment_status,
           pay_info.account_number as bank_account_number,
           pay_info.bank_name,
           pay_info.account_holder_name as bank_account_holder_name,
           (pay_info.account_number is not null and pay_info.bank_name is not null) as has_valid_bank,
           b.total_workdays as bcc_total_workdays,
           b.total_hours as bcc_total_hours,
           b.hc_workdays as bcc_hc_workdays,
           b.cn_workdays as bcc_cn_workdays,
           b.holiday_workdays as bcc_holiday_workdays,
           b.prev_month_workdays as bcc_prev_month_workdays,
           b.bcc_shift_hours,
           b.confirmation_state as bcc_confirmation_state,
           coalesce(adv.total_approved_vnd, 0)::numeric(14, 0) as system_advance_deduction_vnd,
           coalesce(adv.disbursed_vnd, 0)::numeric(14, 0) as system_advance_disbursed_vnd,
           coalesce(adv.approved_unpaid_vnd, 0)::numeric(14, 0) as system_advance_approved_unpaid_vnd,
           coalesce(adv.approved_count, 0)::integer as approved_advance_count,
           coalesce(adv.advances_json, '[]'::jsonb) as advances,
           coalesce(wk.weekly_paid_w1_vnd, 0)::numeric(14, 0) as weekly_paid_w1_vnd,
           coalesce(wk.weekly_paid_w2_vnd, 0)::numeric(14, 0) as weekly_paid_w2_vnd,
           coalesce(wk.weekly_paid_w3_vnd, 0)::numeric(14, 0) as weekly_paid_w3_vnd,
           coalesce(wk.weekly_paid_w4_vnd, 0)::numeric(14, 0) as weekly_paid_w4_vnd,
           coalesce(wk.weekly_paid_w5_vnd, 0)::numeric(14, 0) as weekly_paid_w5_vnd,
           coalesce(wk.system_weekly_paid_total_vnd, 0)::numeric(14, 0) as system_weekly_paid_total_vnd,
           coalesce(wk.weekly_published_unpaid_vnd, 0)::numeric(14, 0) as weekly_published_unpaid_vnd,
           coalesce(wk.weekly_paid_hours, 0)::numeric(10, 2) as weekly_paid_hours,
           case
             when coalesce(wk.weekly_paid_hours, 0) > 0 and b.total_hours is not null
               then pg_catalog.round(wk.weekly_paid_hours - b.total_hours, 2)::numeric(10, 2)
             else null
           end as weekly_vs_bcc_diff_hours,
           (
             coalesce(wk.weekly_paid_hours, 0) > 0
             and b.total_hours is not null
             and wk.weekly_paid_hours > b.total_hours
           ) as overpaid_weekly_warning,
           coalesce(pn.prev_negative_carryover_vnd, 0)::numeric(14, 0) as prev_negative_carryover_vnd,
           coalesce(pn.carryover_ids, '[]'::jsonb) as prev_negative_carryover_ids,
           case
             when coalesce(prov.provider_type, 'hrp') = 'hrp'
               then coalesce(d.uniform_gear_deduction_vnd, 0)::numeric(14, 0)
             else 0::numeric(14, 0)
           end as uniform_gear_deduction_vnd,
           case
             when coalesce(prov.provider_type, 'hrp') = 'hrp'
               then coalesce(d.late_penalty_deduction_vnd, 0)::numeric(14, 0)
             else 0::numeric(14, 0)
           end as late_penalty_deduction_vnd,
           coalesce(d.vendor_routed_deduction_vnd, 0)::numeric(14, 0) as vendor_routed_deduction_vnd
      from worker_universe wu
      join public.worker_profiles wp on wp.worker_id = wu.worker_id
      left join bcc_rows b on b.worker_id = wu.worker_id
      left join adv on adv.worker_id = wu.worker_id
      left join wk on wk.worker_id = wu.worker_id
      left join prev_neg pn on pn.worker_id = wu.worker_id
      left join ded d on d.worker_id = wu.worker_id
      left join lateral (
        select e.entry_id,
               e.employee_code,
               e.recruiter_id,
               e.first_work_date,
               e.worker_details,
               st.status as emp_status,
               st.leave_date
          from public.direct_entries e
          join public.worker_profiles wp2 on wp2.worker_id = e.worker_id
          left join lateral (
            select ev.status, ev.leave_date
              from public.direct_entry_employment_status_events ev
             where ev.entry_id = e.entry_id
             order by ev.version desc
             limit 1
          ) st on true
         where e.project_id = v_pp.project_id
           and e.deleted_at is null
           and e.voided_at is null
           and coalesce(wp2.merged_into_worker_id, wp2.worker_id) = wu.worker_id
         order by (e.entry_id is not distinct from b.bcc_entry_id) desc,
                  (e.labor_type = v_pp.labor_track) desc,
                  e.first_work_date desc,
                  e.entry_id desc
         limit 1
      ) ent on true
      left join public.recruiters rec on rec.recruiter_id = ent.recruiter_id
      left join lateral public.workday_payroll__internal_resolve_entry_provider(ent.entry_id) prov on true
      left join lateral (
        select nullif(pg_catalog.btrim(pay.account_number), '') as account_number,
               nullif(
                 pg_catalog.btrim(
                   coalesce(
                     nullif(pg_catalog.btrim(pay.bank_name), ''),
                     bnk.display_name,
                     public.direct_entry_vietqr_bank_display_name(pay.bank_id),
                     pay.bank_id
                   )
                 ),
                 ''
               ) as bank_name,
               nullif(pg_catalog.btrim(pay.account_holder_name), '') as account_holder_name
          from public.direct_entry_payments pay
          left join public.direct_entry_banks bnk on bnk.bank_id = pay.bank_id
         where pay.entry_id = ent.entry_id
           and pay.state = 'provided'
         limit 1
      ) pay_info on true
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'row_index', a.row_index,
               'worker_id', a.worker_id,
               'worker_entry_id', a.worker_entry_id,
               'source_workday_row_id', a.source_workday_row_id,
               'worker_code', a.worker_code,
               'employee_code', a.employee_code,
               'full_name', a.full_name,
               'recruiter_id', a.recruiter_id,
               'recruiter_name', a.recruiter_name,
               'provider_type', a.provider_type,
               'vendor_id', a.vendor_id,
               'vendor_name', a.vendor_name,
               'hire_date', case when a.hire_date is not null then a.hire_date::text else null end,
               'leave_date', case when a.leave_date is not null then a.leave_date::text else null end,
               'employment_status', a.employment_status,
               'bank_account_number', a.bank_account_number,
               'bank_name', a.bank_name,
               'bank_account_holder_name', a.bank_account_holder_name,
               'has_valid_bank', a.has_valid_bank,
               'bcc_total_workdays', a.bcc_total_workdays,
               'bcc_total_hours', a.bcc_total_hours,
               'bcc_hc_workdays', a.bcc_hc_workdays,
               'bcc_cn_workdays', a.bcc_cn_workdays,
               'bcc_holiday_workdays', a.bcc_holiday_workdays,
               'bcc_prev_month_workdays', a.bcc_prev_month_workdays,
               'bcc_shift_hours', a.bcc_shift_hours,
               'bcc_confirmation_state', a.bcc_confirmation_state,
               'system_advance_deduction_vnd', a.system_advance_deduction_vnd::text,
               'system_advance_disbursed_vnd', a.system_advance_disbursed_vnd::text,
               'system_advance_approved_unpaid_vnd', a.system_advance_approved_unpaid_vnd::text,
               'approved_advance_count', a.approved_advance_count,
               'advances', a.advances
             ) || pg_catalog.jsonb_build_object(
               'weekly_paid_w1_vnd', a.weekly_paid_w1_vnd::text,
               'weekly_paid_w2_vnd', a.weekly_paid_w2_vnd::text,
               'weekly_paid_w3_vnd', a.weekly_paid_w3_vnd::text,
               'weekly_paid_w4_vnd', a.weekly_paid_w4_vnd::text,
               'weekly_paid_w5_vnd', a.weekly_paid_w5_vnd::text,
               'system_weekly_paid_total_vnd', a.system_weekly_paid_total_vnd::text,
               'weekly_published_unpaid_vnd', a.weekly_published_unpaid_vnd::text,
               'weekly_paid_hours', a.weekly_paid_hours,
               'weekly_vs_bcc_diff_hours', a.weekly_vs_bcc_diff_hours,
               'overpaid_weekly_warning', a.overpaid_weekly_warning,
               'prev_negative_carryover_vnd', a.prev_negative_carryover_vnd::text,
               'prev_negative_carryover_ids', a.prev_negative_carryover_ids,
               'uniform_gear_deduction_vnd', a.uniform_gear_deduction_vnd::text,
               'late_penalty_deduction_vnd', a.late_penalty_deduction_vnd::text,
               'vendor_routed_deduction_vnd', a.vendor_routed_deduction_vnd::text
             )
             order by a.row_index asc
           ),
           '[]'::jsonb
         ),
         pg_catalog.jsonb_build_object(
           'total_rows', pg_catalog.count(*)::integer,
           'hrp_count', pg_catalog.count(*) filter (where a.provider_type = 'hrp')::integer,
           'vendor_count', pg_catalog.count(*) filter (where a.provider_type = 'vendor')::integer,
           'overpaid_weekly_count', pg_catalog.count(*) filter (where a.overpaid_weekly_warning)::integer,
           'missing_bank_count', pg_catalog.count(*) filter (where a.provider_type = 'hrp' and not a.has_valid_bank)::integer,
           'sum_advance_vnd', coalesce(pg_catalog.sum(a.system_advance_deduction_vnd), 0)::text,
           'sum_weekly_paid_vnd', coalesce(pg_catalog.sum(a.system_weekly_paid_total_vnd), 0)::text,
           'sum_prev_negative_carryover_vnd', coalesce(pg_catalog.sum(a.prev_negative_carryover_vnd), 0)::text,
           'sum_hrp_uniform_gear_vnd', coalesce(pg_catalog.sum(a.uniform_gear_deduction_vnd), 0)::text,
           'sum_hrp_late_penalty_vnd', coalesce(pg_catalog.sum(a.late_penalty_deduction_vnd), 0)::text,
           'sum_vendor_routed_deduction_vnd', coalesce(pg_catalog.sum(a.vendor_routed_deduction_vnd), 0)::text
         )
    into v_rows, v_totals
    from assembled a;

  -- Vendor-routed deduction summary for this period
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'vendor_id', vd.vendor_id,
        'vendor_name', vd.vendor_name,
        'item_count', vd.item_count,
        'total_amount_vnd', vd.total_amount_vnd::text
      )
      order by vd.total_amount_vnd desc, vd.vendor_name asc
    ),
    '[]'::jsonb
  )
    into v_vendor_ded_summary
    from (
      select coalesce(d.vendor_id_snapshot, '') as vendor_id,
             coalesce(d.vendor_name_snapshot, v.display_name, 'Vendor') as vendor_name,
             pg_catalog.count(*)::integer as item_count,
             coalesce(pg_catalog.sum(d.amount_vnd), 0)::numeric(14, 0) as total_amount_vnd
        from public.project_payroll_deduction_items d
        left join public.vendors v on v.vendor_id = d.vendor_id_snapshot
       where d.project_pay_period_id = v_pp.project_pay_period_id
         and d.deleted_at is null
         and d.routing_target = 'VENDOR_SETTLEMENT_DEDUCTION'
       group by coalesce(d.vendor_id_snapshot, ''), coalesce(d.vendor_name_snapshot, v.display_name, 'Vendor')
    ) vd;

  return pg_catalog.jsonb_build_object(
    'project_pay_period', pg_catalog.jsonb_build_object(
      'project_pay_period_id', v_pp.project_pay_period_id,
      'period_id', v_pp.period_id,
      'project_id', v_pp.project_id,
      'project_name', v_project.display_name,
      'labor_track', v_pp.labor_track,
      'period_month', v_pp.period_month,
      'cycle_start_date', v_pp.cycle_start_date::text,
      'cycle_end_date', v_pp.cycle_end_date::text,
      'status', v_pp.status
    ),
    'period', pg_catalog.jsonb_build_object(
      'period_id', v_period.period_id,
      'period_code', v_period.period_code,
      'label', v_period.label,
      'default_start_date', v_period.default_start_date::text,
      'default_end_date', v_period.default_end_date::text,
      'status', v_period.status
    ),
    'subperiods', v_subperiods,
    'source_workday_batch_id', case when v_has_wd_batch then v_wd_batch.batch_id else null end,
    'latest_monthly_payslip_batch_id', v_latest_monthly_id,
    'latest_monthly_payslip_status', v_latest_monthly_status,
    'rows', v_rows,
    'vendor_deductions_summary', v_vendor_ded_summary,
    'totals', v_totals
  );
end;
$function$;

revoke all on function public.workday_payroll_get_unified_ledger_frame_v2(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_get_unified_ledger_frame_v2(text, uuid, uuid)
  to service_role;

-- 6.2. public.workday_payroll_list_deduction_items_v1
create or replace function public.workday_payroll_list_deduction_items_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_pay_period_id uuid,
  p_routing_target text default null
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
  v_pp public.project_pay_periods%rowtype;
  v_route text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_routing_target, ''))), '');
  v_items jsonb := '[]'::jsonb;
  v_by_vendor jsonb := '[]'::jsonb;
  v_hrp_total numeric(14, 0) := 0;
  v_hrp_count integer := 0;
  v_vendor_total numeric(14, 0) := 0;
  v_vendor_count integer := 0;
begin
  if p_project_pay_period_id is null then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_route is not null and v_route not in ('WORKER_PAYSLIP_HRP', 'VENDOR_SETTLEMENT_DEDUCTION') then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);

  select pp.* into v_pp from public.project_pay_periods pp where pp.project_pay_period_id = p_project_pay_period_id;
  if not found then
    raise exception 'PROJECT_PAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  if not v_can_all and not (v_pp.project_id = any(v_allowed)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'deduction_item_id', d.deduction_item_id,
        'project_pay_period_id', d.project_pay_period_id,
        'project_id', d.project_id,
        'worker_entry_id', d.worker_entry_id,
        'resolved_worker_id', d.resolved_worker_id,
        'worker_code', wp.worker_code,
        'employee_code', e.employee_code,
        'worker_name', coalesce(wp.display_name, public.salary_advance__internal_worker_display_name(e.worker_details)),
        'item_type', d.item_type,
        'amount_vnd', d.amount_vnd::text,
        'routing_target', d.routing_target,
        'provider_type_snapshot', d.provider_type_snapshot,
        'vendor_id_snapshot', d.vendor_id_snapshot,
        'vendor_name_snapshot', d.vendor_name_snapshot,
        'note', d.note,
        'created_by_app_user_id', d.created_by_app_user_id,
        'created_by_name', public.project_hub__internal_resolve_display_name(d.created_by_app_user_id, null),
        'created_at', public.project_hub__internal_iso_utc(d.created_at),
        'updated_at', public.project_hub__internal_iso_utc(d.updated_at)
      )
      order by d.routing_target asc, d.created_at desc, d.deduction_item_id asc
    ),
    '[]'::jsonb
  )
    into v_items
    from public.project_payroll_deduction_items d
    join public.direct_entries e on e.entry_id = d.worker_entry_id
    left join public.worker_profiles wp on wp.worker_id = coalesce(d.resolved_worker_id, e.worker_id)
   where d.project_pay_period_id = v_pp.project_pay_period_id
     and d.deleted_at is null
     and (v_route is null or d.routing_target = v_route);

  select coalesce(pg_catalog.sum(d.amount_vnd) filter (where d.routing_target = 'WORKER_PAYSLIP_HRP'), 0)::numeric(14, 0),
         pg_catalog.count(*) filter (where d.routing_target = 'WORKER_PAYSLIP_HRP')::integer,
         coalesce(pg_catalog.sum(d.amount_vnd) filter (where d.routing_target = 'VENDOR_SETTLEMENT_DEDUCTION'), 0)::numeric(14, 0),
         pg_catalog.count(*) filter (where d.routing_target = 'VENDOR_SETTLEMENT_DEDUCTION')::integer
    into v_hrp_total, v_hrp_count, v_vendor_total, v_vendor_count
    from public.project_payroll_deduction_items d
   where d.project_pay_period_id = v_pp.project_pay_period_id
     and d.deleted_at is null;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'vendor_id', g.vendor_id,
        'vendor_name', g.vendor_name,
        'item_count', g.item_count,
        'total_amount_vnd', g.total_amount_vnd::text
      )
      order by g.total_amount_vnd desc, g.vendor_name asc
    ),
    '[]'::jsonb
  )
    into v_by_vendor
    from (
      select coalesce(d.vendor_id_snapshot, '') as vendor_id,
             coalesce(d.vendor_name_snapshot, 'Vendor') as vendor_name,
             pg_catalog.count(*)::integer as item_count,
             coalesce(pg_catalog.sum(d.amount_vnd), 0)::numeric(14, 0) as total_amount_vnd
        from public.project_payroll_deduction_items d
       where d.project_pay_period_id = v_pp.project_pay_period_id
         and d.deleted_at is null
         and d.routing_target = 'VENDOR_SETTLEMENT_DEDUCTION'
       group by coalesce(d.vendor_id_snapshot, ''), coalesce(d.vendor_name_snapshot, 'Vendor')
    ) g;

  return pg_catalog.jsonb_build_object(
    'project_pay_period_id', v_pp.project_pay_period_id,
    'project_id', v_pp.project_id,
    'items', v_items,
    'summary', pg_catalog.jsonb_build_object(
      'hrp_total_vnd', v_hrp_total::text,
      'hrp_count', v_hrp_count,
      'vendor_total_vnd', v_vendor_total::text,
      'vendor_count', v_vendor_count,
      'by_vendor', v_by_vendor
    )
  );
end;
$function$;

revoke all on function public.workday_payroll_list_deduction_items_v1(text, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_list_deduction_items_v1(text, uuid, uuid, text)
  to service_role;

-- 6.3. public.workday_payroll_upsert_deduction_items_v1 (auto-routes HRP vs Vendor)
create or replace function public.workday_payroll_upsert_deduction_items_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_pay_period_id uuid,
  p_items jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_pp public.project_pay_periods%rowtype;
  v_item jsonb;
  v_item_id uuid;
  v_entry_id uuid;
  v_item_type text;
  v_amount numeric(14, 0);
  v_note text;
  v_entry public.direct_entries%rowtype;
  v_root_worker_id uuid;
  v_prov text;
  v_vid text;
  v_vname text;
  v_route text;
  v_upserted_count integer := 0;
  v_list_res jsonb;
begin
  if p_project_pay_period_id is null
     or p_items is null
     or pg_catalog.jsonb_typeof(p_items) <> 'array'
     or pg_catalog.jsonb_array_length(p_items) < 1 then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select pp.*
    into v_pp
    from public.project_pay_periods pp
   where pp.project_pay_period_id = p_project_pay_period_id
   for share;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'PROJECT_PAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_pp.project_id
  );

  if v_pp.status = 'CLOSED' then
    raise exception 'WORKDAY_PERIOD_CLOSED' using errcode = '22023';
  end if;

  for v_item in select * from pg_catalog.jsonb_array_elements(p_items)
  loop
    if pg_catalog.jsonb_typeof(v_item) <> 'object' then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;

    v_item_id := nullif(pg_catalog.btrim(coalesce(v_item->>'deduction_item_id', '')), '')::uuid;
    v_entry_id := nullif(pg_catalog.btrim(coalesce(v_item->>'worker_entry_id', '')), '')::uuid;
    v_item_type := pg_catalog.upper(pg_catalog.btrim(coalesce(v_item->>'item_type', '')));
    v_amount := pg_catalog.round(coalesce(nullif(pg_catalog.btrim(coalesce(v_item->>'amount_vnd', '')), '')::numeric, 0), 0)::numeric(14, 0);
    v_note := nullif(pg_catalog.btrim(coalesce(v_item->>'note', '')), '');

    if v_entry_id is null
       or v_item_type not in ('UNIFORM', 'IC_CARD', 'LOCKER_KEY', 'UNDER_3_DAYS_PENALTY', 'LATE_EARLY', 'OTHER')
       or v_amount <= 0
       or (v_note is not null and pg_catalog.length(v_note) > 1000) then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;

    select e.*
      into v_entry
      from public.direct_entries e
     where e.entry_id = v_entry_id
       and e.project_id = v_pp.project_id
       and e.deleted_at is null
       and e.voided_at is null;

    if not found then
      raise exception 'WORKDAY_WORKER_ENTRY_NOT_FOUND' using errcode = '22023';
    end if;

    select coalesce(wp.merged_into_worker_id, wp.worker_id)
      into v_root_worker_id
      from public.worker_profiles wp
     where wp.worker_id = v_entry.worker_id;

    select p.provider_type, p.vendor_id, p.vendor_name
      into v_prov, v_vid, v_vname
      from public.workday_payroll__internal_resolve_entry_provider(v_entry.entry_id) p;

    v_prov := coalesce(v_prov, 'hrp');
    v_route := case
      when v_prov = 'vendor' then 'VENDOR_SETTLEMENT_DEDUCTION'
      else 'WORKER_PAYSLIP_HRP'
    end;

    if v_item_id is not null then
      update public.project_payroll_deduction_items d
         set worker_entry_id = v_entry.entry_id,
             resolved_worker_id = v_root_worker_id,
             item_type = v_item_type,
             amount_vnd = v_amount,
             routing_target = v_route,
             provider_type_snapshot = v_prov,
             vendor_id_snapshot = v_vid,
             vendor_name_snapshot = v_vname,
             note = v_note,
             updated_by_app_user_id = p_app_user_id,
             updated_at = v_now
       where d.deduction_item_id = v_item_id
         and d.project_pay_period_id = v_pp.project_pay_period_id
         and d.deleted_at is null;

      if not found then
        raise exception 'WORKDAY_DEDUCTION_ITEM_NOT_FOUND' using errcode = '22023';
      end if;
    else
      insert into public.project_payroll_deduction_items (
        project_pay_period_id,
        project_id,
        worker_entry_id,
        resolved_worker_id,
        item_type,
        amount_vnd,
        routing_target,
        provider_type_snapshot,
        vendor_id_snapshot,
        vendor_name_snapshot,
        note,
        created_by_app_user_id,
        updated_by_app_user_id,
        created_at,
        updated_at
      )
      values (
        v_pp.project_pay_period_id,
        v_pp.project_id,
        v_entry.entry_id,
        v_root_worker_id,
        v_item_type,
        v_amount,
        v_route,
        v_prov,
        v_vid,
        v_vname,
        v_note,
        p_app_user_id,
        p_app_user_id,
        v_now,
        v_now
      );
    end if;

    v_upserted_count := v_upserted_count + 1;
  end loop;

  v_list_res := public.workday_payroll_list_deduction_items_v1(
    p_auth_subject, p_app_user_id, v_pp.project_pay_period_id, null
  );

  return pg_catalog.jsonb_build_object(
    'upserted_count', v_upserted_count,
    'project_pay_period_id', v_pp.project_pay_period_id,
    'items', v_list_res->'items',
    'summary', v_list_res->'summary'
  );
end;
$function$;

revoke all on function public.workday_payroll_upsert_deduction_items_v1(text, uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_upsert_deduction_items_v1(text, uuid, uuid, jsonb)
  to service_role;

-- 6.4. public.workday_payroll_delete_deduction_item_v1
create or replace function public.workday_payroll_delete_deduction_item_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_deduction_item_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_item public.project_payroll_deduction_items%rowtype;
begin
  if p_deduction_item_id is null then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select d.*
    into v_item
    from public.project_payroll_deduction_items d
   where d.deduction_item_id = p_deduction_item_id
     and d.deleted_at is null
   for update;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'WORKDAY_DEDUCTION_ITEM_NOT_FOUND' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_item.project_id
  );

  update public.project_payroll_deduction_items
     set deleted_at = v_now,
         updated_by_app_user_id = p_app_user_id,
         updated_at = v_now
   where deduction_item_id = v_item.deduction_item_id;

  return pg_catalog.jsonb_build_object(
    'deleted', true,
    'deduction_item_id', v_item.deduction_item_id,
    'project_pay_period_id', v_item.project_pay_period_id
  );
end;
$function$;

revoke all on function public.workday_payroll_delete_deduction_item_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_delete_deduction_item_v1(text, uuid, uuid)
  to service_role;

-- 6.5. public.workday_payroll_set_advance_deduct_period_v1
create or replace function public.workday_payroll_set_advance_deduct_period_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_request_id uuid,
  p_deduct_in_period_month text default null,
  p_recovery_disposition text default 'NORMAL_DEDUCT',
  p_note text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_month text := nullif(pg_catalog.btrim(coalesce(p_deduct_in_period_month, '')), '');
  v_disp text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_recovery_disposition, 'NORMAL_DEDUCT')));
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_req public.salary_advance_requests%rowtype;
begin
  if p_request_id is null
     or (v_month is not null and v_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
     or v_disp not in ('NORMAL_DEDUCT', 'CARRYOVER_NEXT_PERIOD', 'PM_RECOVERY')
     or (v_note is not null and pg_catalog.length(v_note) > 500) then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select r.*
    into v_req
    from public.salary_advance_requests r
   where r.request_id = p_request_id
   for update;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'SALARY_ADVANCE_NOT_FOUND' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_req.project_id
  );

  if v_req.request_state <> 'APPROVED' then
    raise exception 'SALARY_ADVANCE_NOT_APPROVED' using errcode = 'PT409';
  end if;

  perform pg_catalog.set_config('salary_advance.write_marker', 'on', true);
  update public.salary_advance_requests
     set deduct_in_period_month = v_month,
         recovery_disposition = v_disp,
         deduct_period_updated_at = v_now,
         deduct_period_updated_by = p_app_user_id,
         deduct_period_note = v_note
   where request_id = v_req.request_id
   returning * into v_req;
  perform pg_catalog.set_config('salary_advance.write_marker', 'off', true);

  return pg_catalog.jsonb_build_object(
    'request_id', v_req.request_id,
    'project_id', v_req.project_id,
    'worker_entry_id', v_req.worker_entry_id,
    'requested_amount_vnd', v_req.requested_amount_vnd::text,
    'deduct_in_period_month', v_req.deduct_in_period_month,
    'recovery_disposition', v_req.recovery_disposition,
    'deduct_period_note', v_req.deduct_period_note,
    'deduct_period_updated_at', public.project_hub__internal_iso_utc(v_req.deduct_period_updated_at)
  );
end;
$function$;

revoke all on function public.workday_payroll_set_advance_deduct_period_v1(text, uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_set_advance_deduct_period_v1(text, uuid, uuid, text, text, text)
  to service_role;

-- 6.6. public.workday_payroll_save_negative_carryover_disposition_v1
create or replace function public.workday_payroll_save_negative_carryover_disposition_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_payslip_row_id uuid,
  p_disposition text,
  p_note text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_disp text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_disposition, '')));
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_row public.project_payroll_payslip_rows%rowtype;
  v_batch public.project_payroll_payslip_batches%rowtype;
  v_period_month text;
  v_net_disp text;
  v_nc public.project_payroll_negative_carryovers%rowtype;
begin
  if p_payslip_row_id is null
     or v_disp not in ('CARRYOVER_NEXT_PERIOD', 'PM_RECOVERY', 'SETTLED')
     or (v_note is not null and pg_catalog.length(v_note) > 1000) then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select r.*
    into v_row
    from public.project_payroll_payslip_rows r
   where r.payslip_row_id = p_payslip_row_id
   for update;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'WORKDAY_PAYSLIP_ROW_NOT_FOUND' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_row.project_id
  );

  if v_row.net_pay_vnd >= 0
     and not exists (
       select 1 from public.project_payroll_negative_carryovers c
        where c.source_payslip_row_id = v_row.payslip_row_id
     ) then
    raise exception 'WORKDAY_ROW_NOT_NEGATIVE' using errcode = '22023';
  end if;

  if v_row.resolved_worker_id is null then
    raise exception 'WORKDAY_ROW_UNMATCHED_WORKER' using errcode = '22023';
  end if;

  select b.* into v_batch from public.project_payroll_payslip_batches b where b.payslip_batch_id = v_row.payslip_batch_id;

  select coalesce(pp.period_month, pg_catalog.left(per.period_code, 7))
    into v_period_month
    from public.workday_recon_periods per
    left join public.project_pay_periods pp on pp.project_pay_period_id = v_batch.project_pay_period_id
   where per.period_id = v_batch.period_id;

  v_net_disp := case
    when v_disp = 'CARRYOVER_NEXT_PERIOD' then 'NEGATIVE_CARRYOVER_NEXT'
    when v_disp = 'PM_RECOVERY' then 'PM_RECOVERY'
    else 'ZERO_SETTLED'
  end;

  insert into public.project_payroll_negative_carryovers (
    source_payslip_row_id,
    source_payslip_batch_id,
    project_id,
    worker_entry_id,
    resolved_worker_id,
    source_period_month,
    amount_vnd,
    disposition,
    settled_at,
    note,
    updated_by_app_user_id,
    created_at,
    updated_at
  )
  values (
    v_row.payslip_row_id,
    v_row.payslip_batch_id,
    v_row.project_id,
    v_row.worker_entry_id,
    v_row.resolved_worker_id,
    v_period_month,
    greatest(1, pg_catalog.abs(v_row.net_pay_vnd))::numeric(14, 0),
    v_disp,
    case when v_disp = 'SETTLED' then v_now else null end,
    v_note,
    p_app_user_id,
    v_now,
    v_now
  )
  on conflict (source_payslip_row_id) do update
     set disposition = excluded.disposition,
         settled_at = case
           when excluded.disposition = 'SETTLED' then coalesce(public.project_payroll_negative_carryovers.settled_at, v_now)
           else null
         end,
         note = coalesce(excluded.note, public.project_payroll_negative_carryovers.note),
         updated_by_app_user_id = p_app_user_id,
         updated_at = v_now
  returning * into v_nc;

  update public.project_payroll_payslip_rows
     set net_disposition = v_net_disp,
         updated_at = v_now
   where payslip_row_id = v_row.payslip_row_id;

  return pg_catalog.jsonb_build_object(
    'carryover_id', v_nc.carryover_id,
    'payslip_row_id', v_nc.source_payslip_row_id,
    'payslip_batch_id', v_nc.source_payslip_batch_id,
    'project_id', v_nc.project_id,
    'source_period_month', v_nc.source_period_month,
    'amount_vnd', v_nc.amount_vnd::text,
    'disposition', v_nc.disposition,
    'net_disposition', v_net_disp,
    'settled_at', public.project_hub__internal_iso_utc(v_nc.settled_at),
    'note', v_nc.note
  );
end;
$function$;

revoke all on function public.workday_payroll_save_negative_carryover_disposition_v1(text, uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_save_negative_carryover_disposition_v1(text, uuid, uuid, text, text)
  to service_role;

-- 6.7. public.workday_payroll_import_unified_payslip_batch_v2
create or replace function public.workday_payroll_import_unified_payslip_batch_v2(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_pay_period_id uuid,
  p_source_workday_batch_id uuid default null,
  p_file_name text default null,
  p_file_sha256 text default null,
  p_r2_object_key text default null,
  p_file_size_bytes bigint default null,
  p_rows jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_pp public.project_pay_periods%rowtype;
  v_period public.workday_recon_periods%rowtype;
  v_scope jsonb;
  v_can_disburse boolean := false;
  v_rows jsonb := coalesce(p_rows, '[]'::jsonb);
  v_file_name text;
  v_file_sha text;
  v_r2_key text;
  v_file_size bigint;
  v_next_rev integer := 1;
  v_batch public.project_payroll_payslip_batches%rowtype;
  v_row jsonb;
  v_idx integer := 0;
  v_row_idx integer;
  v_src_row_id uuid;
  v_entry_id uuid;
  v_worker_id uuid;
  v_worker_code_raw text;
  v_emp_code_raw text;
  v_worker_name_raw text;
  v_recruiter_name text;
  v_hire_date date;
  v_prov text;
  v_vid text;
  v_vname text;
  v_has_valid_bank boolean := false;
  v_total_hours numeric(10, 2);
  v_total_wd numeric(10, 2);
  v_co_hours numeric(10, 2);
  v_co_pay numeric(14, 0);
  v_base numeric(14, 0);
  v_ot numeric(14, 0);
  v_allow numeric(14, 0);
  v_gross numeric(14, 0);
  v_sys_adv numeric(14, 0);
  v_sys_disb numeric(14, 0);
  v_sys_unpaid numeric(14, 0);
  v_imp_adv numeric(14, 0);
  v_adv_diff numeric(14, 0);
  v_w1 numeric(14, 0);
  v_w2 numeric(14, 0);
  v_w3 numeric(14, 0);
  v_w4 numeric(14, 0);
  v_w5 numeric(14, 0);
  v_sys_wk_total numeric(14, 0);
  v_wk_paid_hours numeric(10, 2);
  v_bcc_hours numeric(10, 2);
  v_wk_diff_hours numeric(10, 2);
  v_overpaid_warn boolean;
  v_uniform_ded numeric(14, 0);
  v_late_ded numeric(14, 0);
  v_prev_neg numeric(14, 0);
  v_other_ded numeric(14, 0);
  v_net numeric(14, 0);
  v_req_disp text;
  v_net_disp text;
  v_payout_channel text;
  v_pm_proof_status text;
  v_note text;
  v_inserted_row public.project_payroll_payslip_rows%rowtype;
  v_total_rows integer := 0;
  v_matched_count integer := 0;
  v_unmatched_count integer := 0;
  v_mismatch_count integer := 0;
  v_unpaid_warn_count integer := 0;
  v_hrp_count integer := 0;
  v_vendor_count integer := 0;
  v_neg_count integer := 0;
  v_overpaid_count integer := 0;
  v_sum_gross numeric(16, 0) := 0;
  v_sum_hrp_gross numeric(16, 0) := 0;
  v_sum_vendor_gross numeric(16, 0) := 0;
  v_sum_sys_adv numeric(16, 0) := 0;
  v_sum_imp_adv numeric(16, 0) := 0;
  v_sum_wk_paid numeric(16, 0) := 0;
  v_sum_uniform numeric(16, 0) := 0;
  v_sum_late numeric(16, 0) := 0;
  v_sum_prev_neg numeric(16, 0) := 0;
  v_sum_other_ded numeric(16, 0) := 0;
  v_sum_net numeric(16, 0) := 0;
  v_sum_hrp_net numeric(16, 0) := 0;
  v_sum_vendor_net numeric(16, 0) := 0;
  v_next_status text;
begin
  if p_project_pay_period_id is null
     or pg_catalog.jsonb_typeof(v_rows) <> 'array'
     or pg_catalog.jsonb_array_length(v_rows) < 1 then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select pp.*
    into v_pp
    from public.project_pay_periods pp
   where pp.project_pay_period_id = p_project_pay_period_id
   for share;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'PROJECT_PAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  v_scope := public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_pp.project_id
  );
  v_can_disburse := v_pp.project_id = any(
    coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'disbursable_project_ids')), array[]::text[])
  );

  select p.* into v_period from public.workday_recon_periods p where p.period_id = v_pp.period_id for update;
  if not found then
    raise exception 'WORKDAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;
  if v_period.status <> 'OPEN' or v_pp.status = 'CLOSED' then
    raise exception 'WORKDAY_PERIOD_CLOSED' using errcode = '22023';
  end if;

  if exists (
    select 1
      from public.project_payroll_payslip_batches ob
     where ob.project_id = v_pp.project_id
       and ob.batch_kind = 'MONTHLY'
       and not ob.is_stale
       and ob.status = 'PAID'
       and (
         ob.project_pay_period_id = v_pp.project_pay_period_id
         or (ob.project_pay_period_id is null and ob.period_id = v_pp.period_id)
       )
  ) then
    raise exception 'WORKDAY_PAYSLIP_ALREADY_PAID' using errcode = '22023';
  end if;

  v_file_name := coalesce(
    nullif(pg_catalog.btrim(coalesce(p_file_name, '')), ''),
    'unified-payroll-' || v_pp.project_id || '-' || v_pp.period_month || '.json'
  );
  v_r2_key := coalesce(
    nullif(pg_catalog.btrim(coalesce(p_r2_object_key, '')), ''),
    'inline/unified-payroll/' || v_pp.project_id || '/' || v_pp.project_pay_period_id::text
  );
  v_file_sha := coalesce(
    nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_file_sha256, ''))), ''),
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_rows::text, 'UTF8')), 'hex')
  );
  v_file_size := coalesce(p_file_size_bytes, greatest(pg_catalog.octet_length(v_rows::text)::bigint, 1));

  if pg_catalog.length(v_file_name) not between 1 and 255
     or pg_catalog.length(v_r2_key) not between 3 and 512
     or v_file_sha !~ '^[0-9a-f]{64}$'
     or v_file_size not between 1 and 52428800 then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select coalesce(pg_catalog.max(pb.revision), 0) + 1
    into v_next_rev
    from public.project_payroll_payslip_batches pb
   where pb.period_id = v_pp.period_id
     and pb.project_id = v_pp.project_id;

  insert into public.project_payroll_payslip_batches (
    period_id,
    project_pay_period_id,
    batch_kind,
    payout_scope,
    project_id,
    revision,
    source_workday_batch_id,
    status,
    is_stale,
    file_name,
    file_sha256,
    r2_object_key,
    file_size_bytes,
    summary_json,
    uploaded_by_app_user_id,
    created_at,
    updated_at
  )
  values (
    v_pp.period_id,
    v_pp.project_pay_period_id,
    'MONTHLY',
    'MIXED',
    v_pp.project_id,
    v_next_rev,
    p_source_workday_batch_id,
    'DRAFT',
    false,
    v_file_name,
    v_file_sha,
    v_r2_key,
    v_file_size,
    '{}'::jsonb,
    p_app_user_id,
    v_now,
    v_now
  )
  returning * into v_batch;

  for v_row in select * from pg_catalog.jsonb_array_elements(v_rows)
  loop
    v_idx := v_idx + 1;
    if pg_catalog.jsonb_typeof(v_row) <> 'object' then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;

    v_row_idx := coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'row_index', '')), '')::integer, v_idx);
    v_src_row_id := nullif(pg_catalog.btrim(coalesce(v_row->>'source_workday_row_id', '')), '')::uuid;
    v_entry_id := nullif(pg_catalog.btrim(coalesce(v_row->>'worker_entry_id', '')), '')::uuid;
    v_worker_id := nullif(pg_catalog.btrim(coalesce(v_row->>'worker_id', v_row->>'resolved_worker_id', '')), '')::uuid;
    v_worker_code_raw := nullif(pg_catalog.btrim(coalesce(v_row->>'worker_code', v_row->>'worker_code_raw', '')), '');
    v_emp_code_raw := nullif(pg_catalog.btrim(coalesce(v_row->>'employee_code', v_row->>'employee_code_raw', '')), '');
    v_worker_name_raw := nullif(pg_catalog.btrim(coalesce(v_row->>'full_name', v_row->>'worker_name_raw', '')), '');

    -- Resolve canonical direct_entry & root worker_id
    if v_entry_id is not null then
      select e.entry_id, coalesce(wp.merged_into_worker_id, wp.worker_id), e.employee_code, e.first_work_date,
             coalesce(rec.display_name, 'Chưa cập nhật'),
             coalesce(v_worker_name_raw, wp.display_name, public.salary_advance__internal_worker_display_name(e.worker_details))
        into v_entry_id, v_worker_id, v_emp_code_raw, v_hire_date, v_recruiter_name, v_worker_name_raw
        from public.direct_entries e
        left join public.worker_profiles wp on wp.worker_id = e.worker_id
        left join public.recruiters rec on rec.recruiter_id = e.recruiter_id
       where e.entry_id = v_entry_id
         and e.project_id = v_pp.project_id
         and e.deleted_at is null
         and e.voided_at is null;
    else
      if v_worker_id is null and v_worker_code_raw is not null then
        select coalesce(wp.merged_into_worker_id, wp.worker_id)
          into v_worker_id
          from public.worker_profiles wp
         where pg_catalog.lower(wp.worker_code) = pg_catalog.lower(v_worker_code_raw)
         limit 1;
      elsif v_worker_id is not null then
        select coalesce(wp.merged_into_worker_id, wp.worker_id)
          into v_worker_id
          from public.worker_profiles wp
         where wp.worker_id = v_worker_id;
      end if;

      if v_worker_id is null and v_emp_code_raw is not null then
        select e.entry_id, coalesce(wp.merged_into_worker_id, wp.worker_id)
          into v_entry_id, v_worker_id
          from public.direct_entries e
          left join public.worker_profiles wp on wp.worker_id = e.worker_id
         where e.project_id = v_pp.project_id
           and e.deleted_at is null
           and e.voided_at is null
           and pg_catalog.lower(e.employee_code) = pg_catalog.lower(v_emp_code_raw)
         order by e.first_work_date desc
         limit 1;
      end if;

      if v_entry_id is null and v_worker_id is not null then
        select e.entry_id, e.employee_code, e.first_work_date,
               coalesce(rec.display_name, 'Chưa cập nhật'),
               coalesce(v_worker_name_raw, wp.display_name)
          into v_entry_id, v_emp_code_raw, v_hire_date, v_recruiter_name, v_worker_name_raw
          from public.direct_entries e
          join public.worker_profiles wp on wp.worker_id = e.worker_id
          left join public.recruiters rec on rec.recruiter_id = e.recruiter_id
         where e.project_id = v_pp.project_id
           and e.deleted_at is null
           and e.voided_at is null
           and coalesce(wp.merged_into_worker_id, wp.worker_id) = v_worker_id
         order by (e.labor_type = v_pp.labor_track) desc, e.first_work_date desc, e.entry_id desc
         limit 1;
      end if;
    end if;

    v_worker_name_raw := coalesce(v_worker_name_raw, 'NLĐ #' || v_row_idx::text);

    -- Server-authoritative provider_type / vendor_id snapshot
    v_prov := 'hrp';
    v_vid := null;
    v_vname := null;
    v_has_valid_bank := false;
    if v_entry_id is not null then
      select p.provider_type, p.vendor_id, p.vendor_name
        into v_prov, v_vid, v_vname
        from public.workday_payroll__internal_resolve_entry_provider(v_entry_id) p;
      v_prov := coalesce(v_prov, 'hrp');

      select exists (
        select 1
          from public.direct_entry_payments pay
         where pay.entry_id = v_entry_id
           and pay.state = 'provided'
           and nullif(pg_catalog.btrim(pay.account_number), '') is not null
           and (
             nullif(pg_catalog.btrim(pay.bank_name), '') is not null
             or nullif(pg_catalog.btrim(pay.bank_id), '') is not null
           )
      ) into v_has_valid_bank;
    end if;

    -- Pull system advances, system weekly paid, and BCC hours for reconciliation
    v_sys_adv := 0; v_sys_disb := 0; v_sys_unpaid := 0;
    v_w1 := 0; v_w2 := 0; v_w3 := 0; v_w4 := 0; v_w5 := 0; v_sys_wk_total := 0; v_wk_paid_hours := 0;
    v_bcc_hours := null;

    if v_worker_id is not null then
      select coalesce(a.total_approved_vnd, 0),
             coalesce(a.disbursed_vnd, 0),
             coalesce(a.approved_unpaid_vnd, 0)
        into v_sys_adv, v_sys_disb, v_sys_unpaid
        from public.workday_payroll__internal_period_worker_advances_v2(v_pp.project_pay_period_id) a
       where a.worker_id = v_worker_id;
      v_sys_adv := coalesce(v_sys_adv, 0);
      v_sys_disb := coalesce(v_sys_disb, 0);
      v_sys_unpaid := coalesce(v_sys_unpaid, 0);

      select coalesce(w.weekly_paid_w1_vnd, 0),
             coalesce(w.weekly_paid_w2_vnd, 0),
             coalesce(w.weekly_paid_w3_vnd, 0),
             coalesce(w.weekly_paid_w4_vnd, 0),
             coalesce(w.weekly_paid_w5_vnd, 0),
             coalesce(w.system_weekly_paid_total_vnd, 0),
             coalesce(w.weekly_paid_hours, 0)
        into v_w1, v_w2, v_w3, v_w4, v_w5, v_sys_wk_total, v_wk_paid_hours
        from public.workday_payroll__internal_period_weekly_payouts(v_pp.project_pay_period_id) w
       where w.worker_id = v_worker_id;
      v_w1 := coalesce(v_w1, 0); v_w2 := coalesce(v_w2, 0); v_w3 := coalesce(v_w3, 0);
      v_w4 := coalesce(v_w4, 0); v_w5 := coalesce(v_w5, 0);
      v_sys_wk_total := coalesce(v_sys_wk_total, 0);
      v_wk_paid_hours := coalesce(v_wk_paid_hours, 0);

      if p_source_workday_batch_id is not null then
        select coalesce(pg_catalog.sum(pr.total_hours), 0)::numeric(10, 2)
          into v_bcc_hours
          from public.payroll_import_rows pr
          left join public.worker_profiles wp on wp.worker_id = pr.resolved_worker_id
         where pr.batch_id = p_source_workday_batch_id
           and pr.project_id = v_pp.project_id
           and not pr.is_stale
           and coalesce(wp.merged_into_worker_id, pr.resolved_worker_id) = v_worker_id;
      end if;
    end if;

    v_total_hours := nullif(pg_catalog.btrim(coalesce(v_row->>'total_work_hours', '')), '')::numeric(10, 2);
    v_total_wd := coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'total_workdays', '')), '')::numeric(10, 2), 0);
    v_co_hours := coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'carryover_prev_hours', '')), '')::numeric(10, 2), 0);
    v_co_pay := pg_catalog.round(coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'carryover_prev_pay_vnd', '')), '')::numeric, 0), 0)::numeric(14, 0);
    v_base := pg_catalog.round(coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'base_salary_vnd', '')), '')::numeric, 0), 0)::numeric(14, 0);
    v_ot := pg_catalog.round(coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'overtime_salary_vnd', '')), '')::numeric, 0), 0)::numeric(14, 0);
    v_allow := pg_catalog.round(coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'allowance_bonus_vnd', '')), '')::numeric, 0), 0)::numeric(14, 0);
    v_gross := pg_catalog.round(coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'gross_income_vnd', '')), '')::numeric, v_base + v_ot + v_allow + v_co_pay), 0)::numeric(14, 0);
    v_imp_adv := pg_catalog.round(coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'imported_advance_deduction_vnd', v_row->>'advance_deduction_vnd', '')), '')::numeric, v_sys_adv), 0)::numeric(14, 0);
    v_adv_diff := v_imp_adv - v_sys_adv;

    -- Allow explicit W1..W5 if provided, otherwise default to system weekly paid
    if v_row ? 'weekly_paid_w1_vnd' then v_w1 := pg_catalog.round(coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'weekly_paid_w1_vnd', '')), '')::numeric, 0), 0)::numeric(14, 0); end if;
    if v_row ? 'weekly_paid_w2_vnd' then v_w2 := pg_catalog.round(coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'weekly_paid_w2_vnd', '')), '')::numeric, 0), 0)::numeric(14, 0); end if;
    if v_row ? 'weekly_paid_w3_vnd' then v_w3 := pg_catalog.round(coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'weekly_paid_w3_vnd', '')), '')::numeric, 0), 0)::numeric(14, 0); end if;
    if v_row ? 'weekly_paid_w4_vnd' then v_w4 := pg_catalog.round(coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'weekly_paid_w4_vnd', '')), '')::numeric, 0), 0)::numeric(14, 0); end if;
    if v_row ? 'weekly_paid_w5_vnd' then v_w5 := pg_catalog.round(coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'weekly_paid_w5_vnd', '')), '')::numeric, 0), 0)::numeric(14, 0); end if;
    if v_row ? 'system_weekly_paid_total_vnd' then
      v_sys_wk_total := pg_catalog.round(coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'system_weekly_paid_total_vnd', '')), '')::numeric, v_w1 + v_w2 + v_w3 + v_w4 + v_w5), 0)::numeric(14, 0);
    elsif v_sys_wk_total = 0 and (v_w1 + v_w2 + v_w3 + v_w4 + v_w5) > 0 then
      v_sys_wk_total := v_w1 + v_w2 + v_w3 + v_w4 + v_w5;
    end if;

    v_uniform_ded := pg_catalog.round(coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'uniform_gear_deduction_vnd', '')), '')::numeric, 0), 0)::numeric(14, 0);
    v_late_ded := pg_catalog.round(coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'late_penalty_deduction_vnd', '')), '')::numeric, 0), 0)::numeric(14, 0);
    v_prev_neg := pg_catalog.round(coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'prev_negative_carryover_vnd', '')), '')::numeric, 0), 0)::numeric(14, 0);
    v_other_ded := pg_catalog.round(coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'other_deduction_vnd', '')), '')::numeric, 0), 0)::numeric(14, 0);

    -- Enforce HRP vs Vendor deduction routing: vendor rows never carry HRP uniform/gear deduction on worker LCN
    if v_prov = 'vendor' then
      v_uniform_ded := 0;
    end if;

    v_net := pg_catalog.round(
      coalesce(
        nullif(pg_catalog.btrim(coalesce(v_row->>'net_pay_vnd', '')), '')::numeric,
        v_gross - v_imp_adv - v_sys_wk_total - v_uniform_ded - v_late_ded - v_prev_neg - v_other_ded
      ),
      0
    )::numeric(14, 0);

    -- Weekly vs BCC hours diff & overpaid warning
    v_bcc_hours := coalesce(v_bcc_hours, v_total_hours);
    if v_wk_paid_hours > 0 and v_bcc_hours is not null then
      v_wk_diff_hours := pg_catalog.round(v_wk_paid_hours - v_bcc_hours, 2)::numeric(10, 2);
    elsif v_row ? 'weekly_vs_bcc_diff_hours' and nullif(pg_catalog.btrim(coalesce(v_row->>'weekly_vs_bcc_diff_hours', '')), '') is not null then
      v_wk_diff_hours := (v_row->>'weekly_vs_bcc_diff_hours')::numeric(10, 2);
    else
      v_wk_diff_hours := null;
    end if;

    v_overpaid_warn := coalesce((v_row->>'overpaid_weekly_warning')::boolean, false)
      or (v_wk_diff_hours is not null and v_wk_diff_hours > 0)
      or (v_sys_wk_total > 0 and v_gross >= 0 and v_sys_wk_total > v_gross);

    -- Auto-derive net_disposition
    v_req_disp := pg_catalog.upper(pg_catalog.btrim(coalesce(v_row->>'net_disposition', '')));
    if v_net > 0 then
      v_net_disp := 'PAYABLE';
    elsif v_net = 0 then
      v_net_disp := 'ZERO_SETTLED';
    else
      if v_req_disp = 'PM_RECOVERY' then
        v_net_disp := 'PM_RECOVERY';
      else
        v_net_disp := 'NEGATIVE_CARRYOVER_NEXT';
      end if;
    end if;

    v_payout_channel := pg_catalog.upper(pg_catalog.btrim(coalesce(v_row->>'payout_channel', '')));
    if v_payout_channel not in ('PM_HANDOVER', 'COMPANY_DIRECT_TRANSFER') then
      v_payout_channel := case when v_net > 0 and v_has_valid_bank then 'COMPANY_DIRECT_TRANSFER' else 'PM_HANDOVER' end;
    end if;
    v_pm_proof_status := case
      when v_payout_channel = 'COMPANY_DIRECT_TRANSFER' or v_net <= 0 then 'NOT_REQUIRED'
      else 'PENDING_PROOF'
    end;

    v_note := nullif(pg_catalog.btrim(coalesce(v_row->>'note', v_row->>'note_raw', '')), '');
    if v_note is not null and pg_catalog.length(v_note) > 2000 then
      v_note := pg_catalog.left(v_note, 2000);
    end if;

    insert into public.project_payroll_payslip_rows (
      payslip_batch_id,
      period_id,
      project_id,
      row_index,
      source_workday_row_id,
      worker_entry_id,
      resolved_worker_id,
      worker_code_raw,
      employee_code_raw,
      worker_name_raw,
      recruiter_name_snapshot,
      hire_date_snapshot,
      provider_type_snapshot,
      vendor_id_snapshot,
      vendor_name_snapshot,
      total_work_hours,
      total_workdays,
      carryover_prev_hours,
      carryover_prev_pay_vnd,
      base_salary_vnd,
      overtime_salary_vnd,
      allowance_bonus_vnd,
      gross_income_vnd,
      system_advance_deduction_vnd,
      system_advance_disbursed_vnd,
      system_advance_approved_unpaid_vnd,
      imported_advance_deduction_vnd,
      advance_reconcile_diff_vnd,
      weekly_paid_w1_vnd,
      weekly_paid_w2_vnd,
      weekly_paid_w3_vnd,
      weekly_paid_w4_vnd,
      weekly_paid_w5_vnd,
      system_weekly_paid_total_vnd,
      uniform_gear_deduction_vnd,
      late_penalty_deduction_vnd,
      prev_negative_carryover_vnd,
      other_deduction_vnd,
      net_pay_vnd,
      weekly_vs_bcc_diff_hours,
      overpaid_weekly_warning,
      net_disposition,
      payment_status,
      payout_channel,
      pm_proof_status,
      note_raw,
      is_stale,
      created_at,
      updated_at
    )
    values (
      v_batch.payslip_batch_id,
      v_pp.period_id,
      v_pp.project_id,
      v_row_idx,
      v_src_row_id,
      v_entry_id,
      v_worker_id,
      v_worker_code_raw,
      v_emp_code_raw,
      v_worker_name_raw,
      v_recruiter_name,
      v_hire_date,
      v_prov,
      v_vid,
      v_vname,
      v_total_hours,
      v_total_wd,
      v_co_hours,
      v_co_pay,
      v_base,
      v_ot,
      v_allow,
      v_gross,
      v_sys_adv,
      v_sys_disb,
      v_sys_unpaid,
      v_imp_adv,
      v_adv_diff,
      v_w1,
      v_w2,
      v_w3,
      v_w4,
      v_w5,
      v_sys_wk_total,
      v_uniform_ded,
      v_late_ded,
      v_prev_neg,
      v_other_ded,
      v_net,
      v_wk_diff_hours,
      v_overpaid_warn,
      v_net_disp,
      'UNPAID',
      v_payout_channel,
      v_pm_proof_status,
      v_note,
      false,
      v_now,
      v_now
    )
    returning * into v_inserted_row;

    -- Create negative carryover tracking row for net_pay_vnd < 0
    if v_net < 0 and v_worker_id is not null then
      insert into public.project_payroll_negative_carryovers (
        source_payslip_row_id,
        source_payslip_batch_id,
        project_id,
        worker_entry_id,
        resolved_worker_id,
        source_period_month,
        amount_vnd,
        disposition,
        note,
        updated_by_app_user_id,
        created_at,
        updated_at
      )
      values (
        v_inserted_row.payslip_row_id,
        v_batch.payslip_batch_id,
        v_pp.project_id,
        v_entry_id,
        v_worker_id,
        v_pp.period_month,
        pg_catalog.abs(v_net)::numeric(14, 0),
        case when v_net_disp = 'PM_RECOVERY' then 'PM_RECOVERY' else 'CARRYOVER_NEXT_PERIOD' end,
        v_note,
        p_app_user_id,
        v_now,
        v_now
      );
    end if;

    -- Settle consumed prior carryovers when prev_negative_carryover_vnd > 0
    if v_prev_neg > 0 and v_worker_id is not null then
      update public.project_payroll_negative_carryovers nc
         set disposition = 'SETTLED',
             target_payslip_row_id = v_inserted_row.payslip_row_id,
             settled_at = v_now,
             updated_by_app_user_id = p_app_user_id,
             updated_at = v_now
       where nc.project_id = v_pp.project_id
         and nc.resolved_worker_id = v_worker_id
         and nc.disposition = 'CARRYOVER_NEXT_PERIOD'
         and nc.source_period_month < v_pp.period_month;
    end if;

    v_total_rows := v_total_rows + 1;
    if v_worker_id is not null then v_matched_count := v_matched_count + 1; else v_unmatched_count := v_unmatched_count + 1; end if;
    if v_adv_diff <> 0 then v_mismatch_count := v_mismatch_count + 1; end if;
    if v_sys_unpaid > 0 then v_unpaid_warn_count := v_unpaid_warn_count + 1; end if;
    if v_prov = 'vendor' then
      v_vendor_count := v_vendor_count + 1;
      v_sum_vendor_gross := v_sum_vendor_gross + v_gross;
      v_sum_vendor_net := v_sum_vendor_net + v_net;
    else
      v_hrp_count := v_hrp_count + 1;
      v_sum_hrp_gross := v_sum_hrp_gross + v_gross;
      v_sum_hrp_net := v_sum_hrp_net + v_net;
    end if;
    if v_net < 0 then v_neg_count := v_neg_count + 1; end if;
    if v_overpaid_warn then v_overpaid_count := v_overpaid_count + 1; end if;

    v_sum_gross := v_sum_gross + v_gross;
    v_sum_sys_adv := v_sum_sys_adv + v_sys_adv;
    v_sum_imp_adv := v_sum_imp_adv + v_imp_adv;
    v_sum_wk_paid := v_sum_wk_paid + v_sys_wk_total;
    v_sum_uniform := v_sum_uniform + v_uniform_ded;
    v_sum_late := v_sum_late + v_late_ded;
    v_sum_prev_neg := v_sum_prev_neg + v_prev_neg;
    v_sum_other_ded := v_sum_other_ded + v_other_ded;
    v_sum_net := v_sum_net + v_net;
  end loop;

  v_next_status := case when v_unmatched_count = 0 then 'VALIDATED' else 'DRAFT' end;

  update public.project_payroll_payslip_batches
     set status = v_next_status,
         summary_json = pg_catalog.jsonb_build_object(
           'total_rows', v_total_rows,
           'matched_worker_count', v_matched_count,
           'unmatched_worker_count', v_unmatched_count,
           'matched_count', v_matched_count,
           'unmatched_count', v_unmatched_count,
           'advance_mismatch_count', v_mismatch_count,
           'unpaid_advance_warning_count', v_unpaid_warn_count,
           'hrp_row_count', v_hrp_count,
           'vendor_row_count', v_vendor_count,
           'negative_row_count', v_neg_count,
           'overpaid_weekly_count', v_overpaid_count,
           'total_gross_vnd', v_sum_gross::text,
           'total_system_advance_vnd', v_sum_sys_adv::text,
           'total_imported_advance_vnd', v_sum_imp_adv::text,
           'total_other_deduction_vnd', (v_sum_uniform + v_sum_late + v_sum_prev_neg + v_sum_other_ded)::text,
           'total_net_pay_vnd', v_sum_net::text
         ) || pg_catalog.jsonb_build_object(
           'sum_gross_vnd', v_sum_gross::text,
           'sum_hrp_gross_vnd', v_sum_hrp_gross::text,
           'sum_vendor_gross_vnd', v_sum_vendor_gross::text,
           'sum_system_advance_vnd', v_sum_sys_adv::text,
           'sum_imported_advance_vnd', v_sum_imp_adv::text,
           'sum_weekly_paid_vnd', v_sum_wk_paid::text,
           'sum_uniform_gear_vnd', v_sum_uniform::text,
           'sum_late_penalty_vnd', v_sum_late::text,
           'sum_prev_negative_carryover_vnd', v_sum_prev_neg::text,
           'sum_other_deduction_vnd', v_sum_other_ded::text,
           'sum_net_pay_vnd', v_sum_net::text,
           'sum_hrp_net_pay_vnd', v_sum_hrp_net::text,
           'sum_vendor_net_pay_vnd', v_sum_vendor_net::text
         ),
         updated_at = v_now
   where payslip_batch_id = v_batch.payslip_batch_id
   returning * into v_batch;

  return public.workday_payroll_get_payslip_batch_v1(p_auth_subject, p_app_user_id, v_batch.payslip_batch_id);
end;
$function$;

revoke all on function public.workday_payroll_import_unified_payslip_batch_v2(
  text, uuid, uuid, uuid, text, text, text, bigint, jsonb
) from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_import_unified_payslip_batch_v2(
  text, uuid, uuid, uuid, text, text, text, bigint, jsonb
) to service_role;

-- 6.8. public.workday_payroll_get_vendor_settlement_summary_v1
create or replace function public.workday_payroll_get_vendor_settlement_summary_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_pay_period_id uuid,
  p_payslip_batch_id uuid default null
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
  v_pp public.project_pay_periods%rowtype;
  v_project public.direct_entry_projects%rowtype;
  v_batch public.project_payroll_payslip_batches%rowtype;
  v_has_batch boolean := false;
  v_vendors jsonb := '[]'::jsonb;
  v_totals jsonb := '{}'::jsonb;
begin
  if p_project_pay_period_id is null then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);

  select pp.* into v_pp from public.project_pay_periods pp where pp.project_pay_period_id = p_project_pay_period_id;
  if not found then
    raise exception 'PROJECT_PAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  if not v_can_all and not (v_pp.project_id = any(v_allowed)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  select prj.* into v_project from public.direct_entry_projects prj where prj.project_id = v_pp.project_id;

  if p_payslip_batch_id is not null then
    select b.*
      into v_batch
      from public.project_payroll_payslip_batches b
     where b.payslip_batch_id = p_payslip_batch_id
       and b.project_id = v_pp.project_id;
    if not found then
      raise exception 'WORKDAY_PAYSLIP_BATCH_NOT_FOUND' using errcode = '22023';
    end if;
    v_has_batch := true;
  else
    select b.*
      into v_batch
      from public.project_payroll_payslip_batches b
     where b.project_id = v_pp.project_id
       and b.batch_kind = 'MONTHLY'
       and not b.is_stale
       and b.status <> 'REJECTED'
       and (
         b.project_pay_period_id = v_pp.project_pay_period_id
         or (b.project_pay_period_id is null and b.period_id = v_pp.period_id)
       )
     order by (b.project_pay_period_id = v_pp.project_pay_period_id) desc, b.revision desc
     limit 1;
    v_has_batch := found;
  end if;

  with vendor_rows as (
    select coalesce(r.vendor_id_snapshot, '') as vendor_key,
           r.vendor_id_snapshot as vendor_id,
           coalesce(r.vendor_name_snapshot, v.display_name, 'Vendor') as vendor_name,
           r.payslip_row_id,
           r.worker_entry_id,
           r.resolved_worker_id,
           r.worker_code_raw,
           r.employee_code_raw,
           r.worker_name_raw,
           coalesce(r.total_work_hours, 0)::numeric(10, 2) as total_work_hours,
           coalesce(r.total_workdays, 0)::numeric(10, 2) as total_workdays,
           r.gross_income_vnd,
           r.imported_advance_deduction_vnd,
           r.system_weekly_paid_total_vnd,
           r.other_deduction_vnd,
           r.net_pay_vnd,
           r.net_disposition,
           r.row_index
      from public.project_payroll_payslip_rows r
      left join public.vendors v on v.vendor_id = r.vendor_id_snapshot
     where v_has_batch
       and r.payslip_batch_id = v_batch.payslip_batch_id
       and not r.is_stale
       and r.provider_type_snapshot = 'vendor'
  ),
  vendor_deds as (
    select coalesce(d.vendor_id_snapshot, '') as vendor_key,
           d.vendor_id_snapshot as vendor_id,
           coalesce(d.vendor_name_snapshot, v.display_name, 'Vendor') as vendor_name,
           d.deduction_item_id,
           d.worker_entry_id,
           e.employee_code,
           coalesce(wp.display_name, public.salary_advance__internal_worker_display_name(e.worker_details)) as worker_name,
           d.item_type,
           d.amount_vnd,
           d.note
      from public.project_payroll_deduction_items d
      join public.direct_entries e on e.entry_id = d.worker_entry_id
      left join public.worker_profiles wp on wp.worker_id = coalesce(d.resolved_worker_id, e.worker_id)
      left join public.vendors v on v.vendor_id = d.vendor_id_snapshot
     where d.project_pay_period_id = v_pp.project_pay_period_id
       and d.deleted_at is null
       and d.routing_target = 'VENDOR_SETTLEMENT_DEDUCTION'
  ),
  vendor_keys as (
    select vendor_key, vendor_id, pg_catalog.min(vendor_name) as vendor_name
      from (
        select vendor_key, vendor_id, vendor_name from vendor_rows
        union all
        select vendor_key, vendor_id, vendor_name from vendor_deds
      ) u
     group by vendor_key, vendor_id
  ),
  per_vendor as (
    select vk.vendor_id,
           vk.vendor_name,
           coalesce(vr_agg.worker_count, 0)::integer as worker_count,
           coalesce(vr_agg.total_work_hours, 0)::numeric(12, 2) as total_work_hours,
           coalesce(vr_agg.total_workdays, 0)::numeric(12, 2) as total_workdays,
           coalesce(vr_agg.gross_lcn_vnd, 0)::numeric(16, 0) as gross_lcn_vnd,
           coalesce(vr_agg.advances_and_weekly_vnd, 0)::numeric(16, 0) as advances_and_weekly_vnd,
           coalesce(vr_agg.row_other_deduction_vnd, 0)::numeric(16, 0) as row_other_deduction_vnd,
           coalesce(vd_agg.vendor_deduction_items_vnd, 0)::numeric(16, 0) as vendor_deduction_items_vnd,
           coalesce(vd_agg.vendor_deduction_item_count, 0)::integer as vendor_deduction_item_count,
           (
             coalesce(vr_agg.gross_lcn_vnd, 0)
             - coalesce(vd_agg.vendor_deduction_items_vnd, 0)
             - coalesce(vr_agg.advances_and_weekly_vnd, 0)
             - coalesce(vr_agg.row_other_deduction_vnd, 0)
           )::numeric(16, 0) as net_payable_vnd,
           coalesce(vr_agg.rows_json, '[]'::jsonb) as rows_json,
           coalesce(vd_agg.deds_json, '[]'::jsonb) as deds_json
      from vendor_keys vk
      left join lateral (
        select pg_catalog.count(*)::integer as worker_count,
               coalesce(pg_catalog.sum(vr.total_work_hours), 0)::numeric(12, 2) as total_work_hours,
               coalesce(pg_catalog.sum(vr.total_workdays), 0)::numeric(12, 2) as total_workdays,
               coalesce(pg_catalog.sum(vr.gross_income_vnd), 0)::numeric(16, 0) as gross_lcn_vnd,
               coalesce(pg_catalog.sum(vr.imported_advance_deduction_vnd + vr.system_weekly_paid_total_vnd), 0)::numeric(16, 0) as advances_and_weekly_vnd,
               coalesce(pg_catalog.sum(vr.other_deduction_vnd), 0)::numeric(16, 0) as row_other_deduction_vnd,
               coalesce(
                 pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object(
                     'payslip_row_id', vr.payslip_row_id,
                     'worker_entry_id', vr.worker_entry_id,
                     'resolved_worker_id', vr.resolved_worker_id,
                     'worker_code_raw', vr.worker_code_raw,
                     'employee_code_raw', vr.employee_code_raw,
                     'worker_name_raw', vr.worker_name_raw,
                     'total_work_hours', vr.total_work_hours,
                     'total_workdays', vr.total_workdays,
                     'gross_income_vnd', vr.gross_income_vnd::text,
                     'imported_advance_deduction_vnd', vr.imported_advance_deduction_vnd::text,
                     'system_weekly_paid_total_vnd', vr.system_weekly_paid_total_vnd::text,
                     'other_deduction_vnd', vr.other_deduction_vnd::text,
                     'net_pay_vnd', vr.net_pay_vnd::text,
                     'net_disposition', vr.net_disposition
                   )
                   order by vr.row_index asc
                 ),
                 '[]'::jsonb
               ) as rows_json
          from vendor_rows vr
         where vr.vendor_key = vk.vendor_key
      ) vr_agg on true
      left join lateral (
        select pg_catalog.count(*)::integer as vendor_deduction_item_count,
               coalesce(pg_catalog.sum(vd.amount_vnd), 0)::numeric(16, 0) as vendor_deduction_items_vnd,
               coalesce(
                 pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object(
                     'deduction_item_id', vd.deduction_item_id,
                     'worker_entry_id', vd.worker_entry_id,
                     'employee_code', vd.employee_code,
                     'worker_name', vd.worker_name,
                     'item_type', vd.item_type,
                     'amount_vnd', vd.amount_vnd::text,
                     'note', vd.note
                   )
                   order by vd.deduction_item_id asc
                 ),
                 '[]'::jsonb
               ) as deds_json
          from vendor_deds vd
         where vd.vendor_key = vk.vendor_key
      ) vd_agg on true
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'vendor_id', pv.vendor_id,
               'vendor_name', pv.vendor_name,
               'worker_count', pv.worker_count,
               'total_work_hours', pv.total_work_hours,
               'total_workdays', pv.total_workdays,
               'gross_lcn_vnd', pv.gross_lcn_vnd::text,
               'vendor_deduction_items_vnd', pv.vendor_deduction_items_vnd::text,
               'vendor_deduction_item_count', pv.vendor_deduction_item_count,
               'advances_and_weekly_vnd', pv.advances_and_weekly_vnd::text,
               'row_other_deduction_vnd', pv.row_other_deduction_vnd::text,
               'net_payable_vnd', pv.net_payable_vnd::text,
               'deduction_items', pv.deds_json,
               'rows', pv.rows_json
             )
             order by pv.gross_lcn_vnd desc, pv.vendor_name asc
           ),
           '[]'::jsonb
         ),
         pg_catalog.jsonb_build_object(
           'vendor_count', pg_catalog.count(*)::integer,
           'worker_count', coalesce(pg_catalog.sum(pv.worker_count), 0)::integer,
           'total_work_hours', coalesce(pg_catalog.sum(pv.total_work_hours), 0)::numeric(12, 2),
           'gross_lcn_vnd', coalesce(pg_catalog.sum(pv.gross_lcn_vnd), 0)::text,
           'vendor_deduction_items_vnd', coalesce(pg_catalog.sum(pv.vendor_deduction_items_vnd), 0)::text,
           'advances_and_weekly_vnd', coalesce(pg_catalog.sum(pv.advances_and_weekly_vnd), 0)::text,
           'row_other_deduction_vnd', coalesce(pg_catalog.sum(pv.row_other_deduction_vnd), 0)::text,
           'net_payable_vnd', coalesce(pg_catalog.sum(pv.net_payable_vnd), 0)::text
         )
    into v_vendors, v_totals
    from per_vendor pv;

  return pg_catalog.jsonb_build_object(
    'project_pay_period', pg_catalog.jsonb_build_object(
      'project_pay_period_id', v_pp.project_pay_period_id,
      'period_id', v_pp.period_id,
      'project_id', v_pp.project_id,
      'project_name', v_project.display_name,
      'labor_track', v_pp.labor_track,
      'period_month', v_pp.period_month
    ),
    'payslip_batch', case
      when v_has_batch then pg_catalog.jsonb_build_object(
        'payslip_batch_id', v_batch.payslip_batch_id,
        'revision', v_batch.revision,
        'status', v_batch.status
      )
      else null
    end,
    'vendors', v_vendors,
    'totals', v_totals
  );
end;
$function$;

revoke all on function public.workday_payroll_get_vendor_settlement_summary_v1(text, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_get_vendor_settlement_summary_v1(text, uuid, uuid, uuid)
  to service_role;

-- 6.9. public.workday_payroll_get_bank_payout_list_v1
create or replace function public.workday_payroll_get_bank_payout_list_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_payslip_batch_id uuid,
  p_include_vendor boolean default false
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
  v_can_manage boolean := false;
  v_is_disbursing boolean := false;
  v_allowed text[] := array[]::text[];
  v_acct_ids text[] := array[]::text[];
  v_batch public.project_payroll_payslip_batches%rowtype;
  v_period public.workday_recon_periods%rowtype;
  v_project public.direct_entry_projects%rowtype;
  v_payable_with_bank jsonb := '[]'::jsonb;
  v_missing_bank jsonb := '[]'::jsonb;
  v_payable_count integer := 0;
  v_payable_total numeric(16, 0) := 0;
  v_missing_count integer := 0;
  v_missing_total numeric(16, 0) := 0;
  v_excluded_non_payable integer := 0;
  v_excluded_vendor integer := 0;
begin
  if p_payslip_batch_id is null then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_can_manage := coalesce((v_scope->>'can_manage_payroll')::boolean, false);
  v_is_disbursing := coalesce((v_scope->>'is_disbursing_accountant')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);
  v_acct_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')), array[]::text[]);

  select b.* into v_batch from public.project_payroll_payslip_batches b where b.payslip_batch_id = p_payslip_batch_id;
  if not found then
    raise exception 'WORKDAY_PAYSLIP_BATCH_NOT_FOUND' using errcode = '22023';
  end if;

  if not (
    v_can_manage
    or (v_can_all and not v_is_disbursing)
    or (v_batch.project_id = any(v_acct_ids))
    or (v_is_disbursing and v_batch.status in ('PUBLISHED', 'PAID'))
    or (v_batch.project_id = any(v_allowed) and v_batch.status in ('PUBLISHED', 'PAID'))
  ) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  select p.* into v_period from public.workday_recon_periods p where p.period_id = v_batch.period_id;
  select prj.* into v_project from public.direct_entry_projects prj where prj.project_id = v_batch.project_id;

  select pg_catalog.count(*) filter (where r.net_disposition <> 'PAYABLE' or r.net_pay_vnd <= 0)::integer,
         pg_catalog.count(*) filter (
           where r.net_disposition = 'PAYABLE'
             and r.net_pay_vnd > 0
             and not coalesce(p_include_vendor, false)
             and r.provider_type_snapshot = 'vendor'
         )::integer
    into v_excluded_non_payable, v_excluded_vendor
    from public.project_payroll_payslip_rows r
   where r.payslip_batch_id = v_batch.payslip_batch_id
     and not r.is_stale;

  with eligible as (
    select r.payslip_row_id,
           r.row_index,
           r.resolved_worker_id as worker_id,
           coalesce(r.worker_entry_id, fallback_ent.entry_id) as worker_entry_id,
           coalesce(wp.worker_code, r.worker_code_raw) as worker_code,
           coalesce(r.employee_code_raw, fallback_ent.employee_code) as employee_code,
           r.worker_name_raw as full_name,
           r.recruiter_name_snapshot as recruiter_name,
           r.net_pay_vnd as amount_vnd,
           r.provider_type_snapshot,
           pay_info.account_number,
           pay_info.bank_name,
           coalesce(pay_info.account_holder_name, r.worker_name_raw) as account_holder_name
      from public.project_payroll_payslip_rows r
      left join public.worker_profiles wp on wp.worker_id = r.resolved_worker_id
      left join lateral (
        select e.entry_id, e.employee_code
          from public.direct_entries e
          join public.worker_profiles wp2 on wp2.worker_id = e.worker_id
         where r.worker_entry_id is null
           and r.resolved_worker_id is not null
           and e.project_id = r.project_id
           and e.deleted_at is null
           and e.voided_at is null
           and coalesce(wp2.merged_into_worker_id, wp2.worker_id) = r.resolved_worker_id
         order by e.first_work_date desc, e.entry_id desc
         limit 1
      ) fallback_ent on true
      left join lateral (
        select nullif(pg_catalog.btrim(pay.account_number), '') as account_number,
               nullif(
                 pg_catalog.btrim(
                   coalesce(
                     nullif(pg_catalog.btrim(pay.bank_name), ''),
                     bnk.display_name,
                     public.direct_entry_vietqr_bank_display_name(pay.bank_id),
                     pay.bank_id
                   )
                 ),
                 ''
               ) as bank_name,
               nullif(pg_catalog.btrim(pay.account_holder_name), '') as account_holder_name
          from public.direct_entry_payments pay
          left join public.direct_entry_banks bnk on bnk.bank_id = pay.bank_id
         where pay.entry_id = coalesce(r.worker_entry_id, fallback_ent.entry_id)
           and pay.state = 'provided'
         limit 1
      ) pay_info on true
     where r.payslip_batch_id = v_batch.payslip_batch_id
       and not r.is_stale
       and r.net_disposition = 'PAYABLE'
       and r.net_pay_vnd > 0
       and (coalesce(p_include_vendor, false) or r.provider_type_snapshot = 'hrp')
  ),
  with_bank as (
    select pg_catalog.row_number() over (order by e.row_index asc)::integer as stt,
           e.*
      from eligible e
     where e.account_number is not null
       and e.bank_name is not null
  ),
  missing_bank as (
    select e.*
      from eligible e
     where e.account_number is null
        or e.bank_name is null
  )
  select coalesce((
           select pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'stt', wb.stt,
               'payslip_row_id', wb.payslip_row_id,
               'worker_id', wb.worker_id,
               'worker_entry_id', wb.worker_entry_id,
               'worker_code', wb.worker_code,
               'employee_code', wb.employee_code,
               'full_name', wb.full_name,
               'account_holder_name', wb.account_holder_name,
               'account_number', wb.account_number,
               'bank_name', wb.bank_name,
               'amount_vnd', wb.amount_vnd::text,
               'transfer_content', pg_catalog.btrim(
                 'TT luong ' || v_period.period_code || ' ' || coalesce(wb.employee_code, wb.worker_code, '') || ' ' || wb.full_name
               ),
               'provider_type_snapshot', wb.provider_type_snapshot
             )
             order by wb.stt asc
           )
             from with_bank wb
         ), '[]'::jsonb),
         (select pg_catalog.count(*)::integer from with_bank),
         coalesce((select pg_catalog.sum(wb.amount_vnd)::numeric(16, 0) from with_bank wb), 0),
         coalesce((
           select pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'payslip_row_id', mb.payslip_row_id,
               'worker_id', mb.worker_id,
               'worker_entry_id', mb.worker_entry_id,
               'worker_code', mb.worker_code,
               'employee_code', mb.employee_code,
               'full_name', mb.full_name,
               'recruiter_name', mb.recruiter_name,
               'amount_vnd', mb.amount_vnd::text,
               'account_number', mb.account_number,
               'bank_name', mb.bank_name,
               'missing_fields', pg_catalog.to_jsonb(
                 array_remove(
                   array[
                     case when mb.account_number is null then 'account_number' else null end,
                     case when mb.bank_name is null then 'bank_name' else null end
                   ],
                   null
                 )
               ),
               'provider_type_snapshot', mb.provider_type_snapshot
             )
             order by mb.row_index asc
           )
             from missing_bank mb
         ), '[]'::jsonb),
         (select pg_catalog.count(*)::integer from missing_bank),
         coalesce((select pg_catalog.sum(mb.amount_vnd)::numeric(16, 0) from missing_bank mb), 0)
    into v_payable_with_bank,
         v_payable_count,
         v_payable_total,
         v_missing_bank,
         v_missing_count,
         v_missing_total;

  return pg_catalog.jsonb_build_object(
    'payslip_batch_id', v_batch.payslip_batch_id,
    'project_id', v_batch.project_id,
    'project_name', v_project.display_name,
    'period_id', v_period.period_id,
    'period_code', v_period.period_code,
    'period_label', v_period.label,
    'batch_status', v_batch.status,
    'revision', v_batch.revision,
    'payable_with_bank', v_payable_with_bank,
    'missing_bank_warnings', v_missing_bank,
    'excluded_non_payable_count', v_excluded_non_payable,
    'excluded_vendor_count', v_excluded_vendor,
    'totals', pg_catalog.jsonb_build_object(
      'payable_with_bank_count', v_payable_count,
      'payable_with_bank_total_vnd', v_payable_total::text,
      'missing_bank_count', v_missing_count,
      'missing_bank_total_vnd', v_missing_total::text
    )
  );
end;
$function$;

revoke all on function public.workday_payroll_get_bank_payout_list_v1(text, uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_get_bank_payout_list_v1(text, uuid, uuid, boolean)
  to service_role;

-- 6.10. public.branch_finance_get_payroll_cashout_summary_v1
-- Strictly informational Cash Out (disbursed advances + paid weekly batches) + P&L AUTO_SYNC status.
-- NEVER written into branch_finance_entries and NEVER added to P&L!
create or replace function public.branch_finance_get_payroll_cashout_summary_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_branch_id uuid default null,
  p_period_month text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_full boolean := false;
  v_today date;
  v_period text;
  v_by_branch jsonb := '[]'::jsonb;
  v_by_project jsonb := '[]'::jsonb;
  v_syncable_periods jsonb := '[]'::jsonb;
  v_totals jsonb := '{}'::jsonb;
begin
  begin
    v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);
  exception
    when sqlstate '42501' then
      raise exception 'BRANCH_FINANCE_FORBIDDEN' using errcode = '42501';
  end;

  v_can_full := coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_finance_viewer')::boolean, false);
  if not v_can_full then
    raise exception 'BRANCH_FINANCE_FORBIDDEN' using errcode = '42501';
  end if;

  v_today := (v_access->>'today_vn')::date;
  v_period := coalesce(
    nullif(pg_catalog.btrim(coalesce(p_period_month, '')), ''),
    pg_catalog.to_char(v_today, 'YYYY-MM')
  );
  if v_period !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    raise exception 'BRANCH_FINANCE_INPUT_INVALID' using errcode = '22023';
  end if;

  with scoped_projects as (
    select prj.project_id,
           prj.display_name as project_name,
           prj.branch_id,
           b.branch_code,
           b.display_name as branch_name
      from public.direct_entry_projects prj
      join public.attendance_branches b on b.branch_id = prj.branch_id
     where prj.branch_id is not null
       and (p_branch_id is null or prj.branch_id = p_branch_id)
  ),
  adv_cash as (
    select r.project_id,
           coalesce(pg_catalog.sum(r.requested_amount_vnd), 0)::bigint as advances_disbursed_vnd,
           pg_catalog.count(*)::integer as advances_disbursed_count
      from public.salary_advance_requests r
      join scoped_projects sp on sp.project_id = r.project_id
     where r.request_state = 'APPROVED'
       and (r.disbursed_at is not null or r.evidence_review_state = 'REVIEWED')
       and coalesce(
             r.deduct_in_period_month,
             pg_catalog.to_char(coalesce(r.disbursed_at, r.decided_at, r.created_at) at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM')
           ) = v_period
     group by r.project_id
  ),
  wk_cash as (
    select pb.project_id,
           coalesce(pg_catalog.sum(greatest(0, pr.net_pay_vnd)), 0)::bigint as weekly_payroll_paid_vnd,
           pg_catalog.count(distinct pb.payslip_batch_id)::integer as weekly_paid_batch_count
      from public.project_payroll_payslip_batches pb
      join scoped_projects sp on sp.project_id = pb.project_id
      join public.project_payroll_payslip_rows pr
        on pr.payslip_batch_id = pb.payslip_batch_id
       and not pr.is_stale
      left join public.project_pay_periods pp on pp.project_pay_period_id = pb.project_pay_period_id
      left join public.workday_recon_periods wp on wp.period_id = pb.period_id
     where pb.batch_kind = 'WEEKLY'
       and pb.status = 'PAID'
       and not pb.is_stale
       and coalesce(pp.period_month, pg_catalog.left(wp.period_code, 7)) = v_period
     group by pb.project_id
  ),
  synced_pnl as (
    select e.project_id,
           coalesce(pg_catalog.sum(e.amount_vnd), 0)::bigint as pnl_synced_hrp_vnd,
           pg_catalog.count(*)::integer as synced_entry_count
      from public.branch_finance_entries e
      join scoped_projects sp on sp.project_id = e.project_id
     where e.period_month = v_period
       and e.line_kind = 'WORKER_PAYROLL_HRP'
       and e.source_kind = 'AUTO_SYNC'
       and e.voided_at is null
     group by e.project_id
  ),
  proj_agg as (
    select sp.branch_id,
           sp.branch_code,
           sp.branch_name,
           sp.project_id,
           sp.project_name,
           coalesce(ac.advances_disbursed_vnd, 0)::bigint as advances_disbursed_vnd,
           coalesce(ac.advances_disbursed_count, 0)::integer as advances_disbursed_count,
           coalesce(wc.weekly_payroll_paid_vnd, 0)::bigint as weekly_payroll_paid_vnd,
           coalesce(wc.weekly_paid_batch_count, 0)::integer as weekly_paid_batch_count,
           (coalesce(ac.advances_disbursed_vnd, 0) + coalesce(wc.weekly_payroll_paid_vnd, 0))::bigint as total_cashout_vnd,
           coalesce(sn.pnl_synced_hrp_vnd, 0)::bigint as pnl_synced_hrp_vnd,
           coalesce(sn.synced_entry_count, 0)::integer as synced_entry_count
      from scoped_projects sp
      left join adv_cash ac on ac.project_id = sp.project_id
      left join wk_cash wc on wc.project_id = sp.project_id
      left join synced_pnl sn on sn.project_id = sp.project_id
     where coalesce(ac.advances_disbursed_vnd, 0) > 0
        or coalesce(wc.weekly_payroll_paid_vnd, 0) > 0
        or coalesce(sn.pnl_synced_hrp_vnd, 0) > 0
  ),
  period_sync_rows as (
    select pp.project_pay_period_id,
           pp.project_id,
           sp.project_name,
           sp.branch_id,
           sp.branch_code,
           sp.branch_name,
           pp.labor_track,
           pp.period_month,
           lb.payslip_batch_id,
           lb.revision as payslip_revision,
           lb.status as payslip_status,
           coalesce(lb.hrp_accrued_vnd, 0)::bigint as latest_hrp_accrued_vnd,
           coalesce(lb.hrp_row_count, 0)::integer as hrp_row_count,
           coalesce(lb.vendor_excluded_count, 0)::integer as vendor_excluded_count,
           se.entry_id as synced_entry_id,
           se.amount_vnd as synced_amount_vnd,
           se.created_at as synced_at
      from public.project_pay_periods pp
      join scoped_projects sp on sp.project_id = pp.project_id
      left join lateral (
        select pb.payslip_batch_id,
               pb.revision,
               pb.status,
               coalesce(pg_catalog.sum(greatest(0, r.gross_income_vnd)) filter (where r.provider_type_snapshot = 'hrp'), 0)::bigint as hrp_accrued_vnd,
               pg_catalog.count(*) filter (where r.provider_type_snapshot = 'hrp')::integer as hrp_row_count,
               pg_catalog.count(*) filter (where r.provider_type_snapshot = 'vendor')::integer as vendor_excluded_count
          from public.project_payroll_payslip_batches pb
          left join public.project_payroll_payslip_rows r
            on r.payslip_batch_id = pb.payslip_batch_id
           and not r.is_stale
         where pb.project_id = pp.project_id
           and pb.batch_kind = 'MONTHLY'
           and not pb.is_stale
           and pb.status in ('PUBLISHED', 'PAID')
           and (
             pb.project_pay_period_id = pp.project_pay_period_id
             or (pb.project_pay_period_id is null and pb.period_id = pp.period_id)
           )
         group by pb.payslip_batch_id, pb.revision, pb.status, pb.project_pay_period_id
         order by (pb.project_pay_period_id = pp.project_pay_period_id) desc, pb.revision desc
         limit 1
      ) lb on true
      left join public.branch_finance_entries se
        on se.source_kind = 'AUTO_SYNC'
       and se.source_ref = ('payroll_period:' || pp.project_pay_period_id::text)
       and se.voided_at is null
     where pp.period_month = v_period
  )
  select coalesce((
           select pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'branch_id', ba.branch_id,
               'branch_code', ba.branch_code,
               'branch_name', ba.branch_name,
               'advances_disbursed_vnd', ba.advances_disbursed_vnd,
               'weekly_payroll_paid_vnd', ba.weekly_payroll_paid_vnd,
               'total_cashout_vnd', ba.total_cashout_vnd,
               'pnl_synced_hrp_vnd', ba.pnl_synced_hrp_vnd
             )
             order by ba.total_cashout_vnd desc, ba.branch_name asc
           )
             from (
               select branch_id, branch_code, branch_name,
                      coalesce(pg_catalog.sum(advances_disbursed_vnd), 0)::bigint as advances_disbursed_vnd,
                      coalesce(pg_catalog.sum(weekly_payroll_paid_vnd), 0)::bigint as weekly_payroll_paid_vnd,
                      coalesce(pg_catalog.sum(total_cashout_vnd), 0)::bigint as total_cashout_vnd,
                      coalesce(pg_catalog.sum(pnl_synced_hrp_vnd), 0)::bigint as pnl_synced_hrp_vnd
                 from proj_agg
                group by branch_id, branch_code, branch_name
             ) ba
         ), '[]'::jsonb),
         coalesce((
           select pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'branch_id', pa.branch_id,
               'branch_code', pa.branch_code,
               'branch_name', pa.branch_name,
               'project_id', pa.project_id,
               'project_name', pa.project_name,
               'advances_disbursed_vnd', pa.advances_disbursed_vnd,
               'advances_disbursed_count', pa.advances_disbursed_count,
               'weekly_payroll_paid_vnd', pa.weekly_payroll_paid_vnd,
               'weekly_paid_batch_count', pa.weekly_paid_batch_count,
               'total_cashout_vnd', pa.total_cashout_vnd,
               'pnl_synced_hrp_vnd', pa.pnl_synced_hrp_vnd,
               'synced_entry_count', pa.synced_entry_count
             )
             order by pa.total_cashout_vnd desc, pa.project_name asc
           )
             from proj_agg pa
         ), '[]'::jsonb),
         coalesce((
           select pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'project_pay_period_id', ps.project_pay_period_id,
               'project_id', ps.project_id,
               'project_name', ps.project_name,
               'branch_id', ps.branch_id,
               'branch_code', ps.branch_code,
               'branch_name', ps.branch_name,
               'labor_track', ps.labor_track,
               'period_month', ps.period_month,
               'payslip_batch_id', ps.payslip_batch_id,
               'payslip_revision', ps.payslip_revision,
               'payslip_status', ps.payslip_status,
               'latest_hrp_accrued_vnd', ps.latest_hrp_accrued_vnd,
               'hrp_row_count', ps.hrp_row_count,
               'vendor_excluded_count', ps.vendor_excluded_count,
               'synced_entry_id', ps.synced_entry_id,
               'synced_amount_vnd', ps.synced_amount_vnd,
               'synced_at', public.branch__internal_iso_utc(ps.synced_at),
               'sync_status', case
                 when ps.payslip_batch_id is null then 'NO_FINALIZED_PAYSLIP'
                 when ps.synced_entry_id is null then 'NOT_SYNCED'
                 when ps.synced_amount_vnd = ps.latest_hrp_accrued_vnd then 'SYNCED'
                 else 'OUT_OF_DATE'
               end
             )
             order by ps.branch_name asc, ps.project_name asc, ps.labor_track asc
           )
             from period_sync_rows ps
         ), '[]'::jsonb),
         pg_catalog.jsonb_build_object(
           'advances_disbursed_vnd', coalesce((select pg_catalog.sum(advances_disbursed_vnd)::bigint from proj_agg), 0),
           'weekly_payroll_paid_vnd', coalesce((select pg_catalog.sum(weekly_payroll_paid_vnd)::bigint from proj_agg), 0),
           'total_cashout_vnd', coalesce((select pg_catalog.sum(total_cashout_vnd)::bigint from proj_agg), 0),
           'pnl_synced_hrp_vnd', coalesce((select pg_catalog.sum(pnl_synced_hrp_vnd)::bigint from proj_agg), 0),
           'syncable_hrp_accrued_vnd', coalesce((select pg_catalog.sum(latest_hrp_accrued_vnd)::bigint from period_sync_rows where payslip_batch_id is not null), 0)
         )
    into v_by_branch, v_by_project, v_syncable_periods, v_totals;

  return pg_catalog.jsonb_build_object(
    'period_month', v_period,
    'branch_id', p_branch_id,
    'is_pnl_included', false,
    'totals', v_totals,
    'by_branch', v_by_branch,
    'by_project', v_by_project,
    'syncable_periods', v_syncable_periods
  );
end;
$function$;

revoke all on function public.branch_finance_get_payroll_cashout_summary_v1(uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.branch_finance_get_payroll_cashout_summary_v1(uuid, uuid, uuid, text)
  to service_role;

-- 6.11. public.branch_finance_sync_payroll_period_v1
-- Idempotent AUTO_SYNC into branch_finance_entries (WORKER_PAYROLL_HRP ONLY — zero vendor rows,
-- zero double-counting of advances/weekly; no-op if unchanged, atomic void-old + insert-new if revised).
create or replace function public.branch_finance_sync_payroll_period_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_pay_period_id uuid,
  p_note text default null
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
  v_can_full boolean := false;
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_pp public.project_pay_periods%rowtype;
  v_project public.direct_entry_projects%rowtype;
  v_batch public.project_payroll_payslip_batches%rowtype;
  v_hrp_accrued_vnd bigint := 0;
  v_hrp_row_count integer := 0;
  v_vendor_excluded_count integer := 0;
  v_source_ref text;
  v_existing public.branch_finance_entries%rowtype;
  v_has_existing boolean := false;
  v_voided_entry_id uuid := null;
  v_inserted public.branch_finance_entries%rowtype;
  v_desc text;
  v_action text;
begin
  if p_project_pay_period_id is null
     or (v_note is not null and pg_catalog.length(v_note) > 500) then
    raise exception 'BRANCH_FINANCE_INPUT_INVALID' using errcode = '22023';
  end if;

  select pp.*
    into v_pp
    from public.project_pay_periods pp
   where pp.project_pay_period_id = p_project_pay_period_id
   for share;

  if not found then
    raise exception 'PROJECT_PAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  begin
    v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);
    v_can_full := coalesce((v_access->>'is_admin_or_bod')::boolean, false)
      or coalesce((v_access->>'is_finance_viewer')::boolean, false);
  exception
    when sqlstate '42501' then
      v_can_full := false;
  end;

  if not v_can_full then
    begin
      perform public.workday_payroll__internal_assert_project_manager_or_accountant(
        p_auth_subject::text, p_app_user_id, v_pp.project_id
      );
    exception
      when sqlstate '42501' then
        raise exception 'BRANCH_FINANCE_FORBIDDEN' using errcode = '42501';
    end;
  end if;

  select prj.*
    into v_project
    from public.direct_entry_projects prj
   where prj.project_id = v_pp.project_id;

  if v_project.branch_id is null then
    raise exception 'BRANCH_FINANCE_PROJECT_NO_BRANCH' using errcode = '22023';
  end if;

  if exists (
    select 1
      from public.branch_period_plans pl
     where pl.branch_id = v_project.branch_id
       and pl.period_month = v_pp.period_month
       and pl.status = 'LOCKED'
  ) then
    raise exception 'BRANCH_PERIOD_LOCKED' using errcode = 'PT409';
  end if;

  -- Serialize concurrent syncs for the same project_pay_period_id
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('branch_finance_sync_payroll_period'),
    pg_catalog.hashtext(v_pp.project_pay_period_id::text)
  );

  select pb.*
    into v_batch
    from public.project_payroll_payslip_batches pb
   where pb.project_id = v_pp.project_id
     and pb.batch_kind = 'MONTHLY'
     and not pb.is_stale
     and pb.status in ('PUBLISHED', 'PAID')
     and (
       pb.project_pay_period_id = v_pp.project_pay_period_id
       or (pb.project_pay_period_id is null and pb.period_id = v_pp.period_id)
     )
   order by (pb.project_pay_period_id = v_pp.project_pay_period_id) desc, pb.revision desc
   limit 1;

  if not found then
    raise exception 'BRANCH_FINANCE_NO_FINALIZED_PAYSLIP' using errcode = '22023';
  end if;

  -- HRP accrued payroll ONLY (gross_income_vnd for provider_type_snapshot = 'hrp'):
  -- zero vendor rows, zero double-counting of advances or weekly payroll prepayments!
  select coalesce(pg_catalog.sum(greatest(0, r.gross_income_vnd)) filter (where r.provider_type_snapshot = 'hrp'), 0)::bigint,
         pg_catalog.count(*) filter (where r.provider_type_snapshot = 'hrp')::integer,
         pg_catalog.count(*) filter (where r.provider_type_snapshot = 'vendor')::integer
    into v_hrp_accrued_vnd, v_hrp_row_count, v_vendor_excluded_count
    from public.project_payroll_payslip_rows r
   where r.payslip_batch_id = v_batch.payslip_batch_id
     and not r.is_stale;

  v_source_ref := 'payroll_period:' || v_pp.project_pay_period_id::text;

  select e.*
    into v_existing
    from public.branch_finance_entries e
   where e.source_kind = 'AUTO_SYNC'
     and e.source_ref = v_source_ref
     and e.voided_at is null
   for update;

  v_has_existing := found;

  if v_has_existing
     and v_existing.amount_vnd = v_hrp_accrued_vnd
     and v_existing.branch_id = v_project.branch_id
     and v_existing.period_month = v_pp.period_month
     and v_existing.line_kind = 'WORKER_PAYROLL_HRP' then
    return pg_catalog.jsonb_build_object(
      'action', 'NOOP_UNCHANGED',
      'entry_id', v_existing.entry_id,
      'voided_entry_id', null,
      'branch_id', v_existing.branch_id,
      'period_month', v_existing.period_month,
      'project_id', v_existing.project_id,
      'project_pay_period_id', v_pp.project_pay_period_id,
      'payslip_batch_id', v_batch.payslip_batch_id,
      'payslip_revision', v_batch.revision,
      'source_kind', v_existing.source_kind,
      'source_ref', v_existing.source_ref,
      'line_kind', v_existing.line_kind,
      'hrp_accrued_vnd', v_hrp_accrued_vnd,
      'hrp_row_count', v_hrp_row_count,
      'vendor_excluded_count', v_vendor_excluded_count
    );
  end if;

  if v_has_existing then
    update public.branch_finance_entries
       set voided_at = v_now,
           voided_by_user_id = p_app_user_id,
           void_reason = pg_catalog.left(
             'AUTO_SYNC superseded by payslip batch rev ' || v_batch.revision::text
               || coalesce(' (' || v_note || ')', ''),
             1000
           )
     where entry_id = v_existing.entry_id;
    v_voided_entry_id := v_existing.entry_id;
    v_action := 'REPLACED';
  else
    v_action := 'CREATED';
  end if;

  v_desc := pg_catalog.left(
    'Đồng bộ quỹ lương NLĐ nội bộ kỳ ' || v_pp.period_month || ' (' || v_pp.labor_track
      || ', rev ' || v_batch.revision::text || ', ' || v_hrp_row_count::text || ' NLĐ)'
      || coalesce(' - ' || v_note, ''),
    1000
  );

  insert into public.branch_finance_entries (
    branch_id,
    period_month,
    project_id,
    line_kind,
    cost_category_code,
    amount_vnd,
    description,
    occurred_on,
    source_kind,
    source_ref,
    created_by_user_id,
    created_at
  )
  values (
    v_project.branch_id,
    v_pp.period_month,
    v_pp.project_id,
    'WORKER_PAYROLL_HRP',
    'OTHER',
    v_hrp_accrued_vnd,
    v_desc,
    v_pp.cycle_end_date,
    'AUTO_SYNC',
    v_source_ref,
    p_app_user_id,
    v_now
  )
  returning * into v_inserted;

  return pg_catalog.jsonb_build_object(
    'action', v_action,
    'entry_id', v_inserted.entry_id,
    'voided_entry_id', v_voided_entry_id,
    'branch_id', v_inserted.branch_id,
    'period_month', v_inserted.period_month,
    'project_id', v_inserted.project_id,
    'project_pay_period_id', v_pp.project_pay_period_id,
    'payslip_batch_id', v_batch.payslip_batch_id,
    'payslip_revision', v_batch.revision,
    'source_kind', v_inserted.source_kind,
    'source_ref', v_inserted.source_ref,
    'line_kind', v_inserted.line_kind,
    'hrp_accrued_vnd', v_hrp_accrued_vnd,
    'hrp_row_count', v_hrp_row_count,
    'vendor_excluded_count', v_vendor_excluded_count
  );
end;
$function$;

revoke all on function public.branch_finance_sync_payroll_period_v1(uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.branch_finance_sync_payroll_period_v1(uuid, uuid, uuid, text)
  to service_role;

-- 6.12. public.worker_portal_get_payslip_evidence_context_v1
-- IRONCLAD WORKER EVIDENCE PII GUARD:
-- Strictly enforces worker ownership + visibility = 'WORKER_VISIBLE' + evidence_role = 'PM_INDIVIDUAL_PROOF'.
-- NEVER returns PM_GROUP_SHEET or DISBURSEMENT_BILL!
create or replace function public.worker_portal_get_payslip_evidence_context_v1(
  p_auth_subject text,
  p_payslip_row_id uuid,
  p_evidence_id uuid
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
  v_ev public.project_payroll_payment_evidences%rowtype;
begin
  if p_payslip_row_id is null or p_evidence_id is null then
    raise exception 'WORKER_PORTAL_INVALID_INPUT' using errcode = '22023';
  end if;

  v_wa := public.worker_portal__internal_assert_worker_actor(p_auth_subject);
  v_worker_id := public.worker_portal__internal_resolve_worker_id(v_wa);

  if v_worker_id is null then
    raise exception 'WORKER_PORTAL_FORBIDDEN' using errcode = '42501';
  end if;

  select ev.*
    into v_ev
    from public.project_payroll_payment_evidences ev
    join public.project_payroll_payment_evidence_rows er
      on er.evidence_id = ev.evidence_id
     and er.payslip_row_id = p_payslip_row_id
    join public.project_payroll_payslip_rows r
      on r.payslip_row_id = er.payslip_row_id
    join public.project_payroll_payslip_batches b
      on b.payslip_batch_id = r.payslip_batch_id
   where ev.evidence_id = p_evidence_id
     and ev.deleted_at is null
     and ev.visibility = 'WORKER_VISIBLE'
     and ev.evidence_role = 'PM_INDIVIDUAL_PROOF'
     and r.resolved_worker_id = v_worker_id
     and not r.is_stale
     and not b.is_stale
     and b.status in ('PUBLISHED', 'PAID')
     and exists (
       select 1
         from public.worker_account_entry_links l
         join public.direct_entries e
           on e.entry_id = l.entry_id
          and e.deleted_at is null
          and e.voided_at is null
        where l.worker_account_id = v_wa.worker_account_id
          and l.link_state = 'VERIFIED'
          and e.project_id = r.project_id
     );

  if not found then
    raise exception 'WORKER_PORTAL_FORBIDDEN' using errcode = '42501';
  end if;

  return pg_catalog.jsonb_build_object(
    'evidence_id', v_ev.evidence_id,
    'payslip_row_id', p_payslip_row_id,
    'payslip_batch_id', v_ev.payslip_batch_id,
    'project_id', v_ev.project_id,
    'evidence_role', v_ev.evidence_role,
    'visibility', v_ev.visibility,
    'storage_key', v_ev.r2_object_key,
    'file_name', v_ev.file_name,
    'mime_type', v_ev.mime_type,
    'byte_size', v_ev.byte_size,
    'sha256', v_ev.sha256
  );
end;
$function$;

revoke all on function public.worker_portal_get_payslip_evidence_context_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_get_payslip_evidence_context_v1(text, uuid, uuid)
  to service_role;

-- =============================================================================
-- SECTION 7: Owner Alignment ($owner_align$) & Fail-Closed $postcheck$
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
    raise exception 'MIGRATION_423_OWNER_LOOKUP_FAILED';
  end if;

  if not pg_catalog.pg_has_role(current_user, v_owner_oid, 'SET') then
    return;
  end if;

  for v_obj in
    select tbl
      from pg_catalog.unnest(array[
        'project_payroll_negative_carryovers',
        'project_payroll_deduction_items'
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
       and p.proname in (
         'workday_payroll__internal_resolve_entry_provider',
         'workday_payroll__internal_period_worker_advances_v2',
         'workday_payroll__internal_period_weekly_payouts',
         'workday_payroll_get_payslip_batch_v1',
         'workday_payroll_publish_payslip_batch_v1',
         'workday_payroll_reject_payslip_batch_v1',
         'worker_portal_list_payslips_v1',
         'worker_portal_list_workday_checks_v1',
         'workday_payroll_get_unified_ledger_frame_v2',
         'workday_payroll_list_deduction_items_v1',
         'workday_payroll_upsert_deduction_items_v1',
         'workday_payroll_delete_deduction_item_v1',
         'workday_payroll_set_advance_deduct_period_v1',
         'workday_payroll_save_negative_carryover_disposition_v1',
         'workday_payroll_import_unified_payslip_batch_v2',
         'workday_payroll_get_vendor_settlement_summary_v1',
         'workday_payroll_get_bank_payout_list_v1',
         'branch_finance_get_payroll_cashout_summary_v1',
         'branch_finance_sync_payroll_period_v1',
         'worker_portal_get_payslip_evidence_context_v1'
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
  v_sp_ok boolean;
begin
  foreach v_tbl in array array[
    'project_payroll_negative_carryovers',
    'project_payroll_deduction_items'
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
      raise exception 'MIGRATION_423_RLS_POSTCHECK_FAILED: %', v_tbl;
    end if;

    if pg_catalog.has_table_privilege('public', ('public.' || v_tbl)::regclass, 'SELECT')
       or pg_catalog.has_table_privilege('anon', ('public.' || v_tbl)::regclass, 'SELECT')
       or pg_catalog.has_table_privilege('authenticated', ('public.' || v_tbl)::regclass, 'SELECT')
       or pg_catalog.has_table_privilege('service_role', ('public.' || v_tbl)::regclass, 'SELECT') then
      raise exception 'MIGRATION_423_TABLE_ACL_POSTCHECK_FAILED: %', v_tbl;
    end if;
  end loop;

  if not exists (
    select 1
      from pg_catalog.pg_constraint con
     where con.conrelid = 'public.project_payroll_deduction_items'::pg_catalog.regclass
       and con.conname = 'project_payroll_deduction_items_routing_consistency_chk'
       and con.contype = 'c'
  ) then
    raise exception 'MIGRATION_423_DEDUCTION_ROUTING_CONSTRAINT_FAILED';
  end if;

  foreach v_fn in array array[
    'workday_payroll__internal_resolve_entry_provider(uuid)',
    'workday_payroll__internal_period_worker_advances_v2(uuid)',
    'workday_payroll__internal_period_weekly_payouts(uuid)'
  ]
  loop
    select exists (
      select 1
        from pg_catalog.unnest(array['public', 'anon', 'authenticated', 'service_role']) as r
       where pg_catalog.has_function_privilege(r, ('public.' || v_fn)::regprocedure, 'EXECUTE')
    ) into v_has_grant;

    if v_has_grant then
      raise exception 'MIGRATION_423_INTERNAL_GRANT_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;

  foreach v_fn in array array[
    'workday_payroll_get_unified_ledger_frame_v2(text,uuid,uuid)',
    'workday_payroll_list_deduction_items_v1(text,uuid,uuid,text)',
    'workday_payroll_upsert_deduction_items_v1(text,uuid,uuid,jsonb)',
    'workday_payroll_delete_deduction_item_v1(text,uuid,uuid)',
    'workday_payroll_set_advance_deduct_period_v1(text,uuid,uuid,text,text,text)',
    'workday_payroll_save_negative_carryover_disposition_v1(text,uuid,uuid,text,text)',
    'workday_payroll_import_unified_payslip_batch_v2(text,uuid,uuid,uuid,text,text,text,bigint,jsonb)',
    'workday_payroll_get_vendor_settlement_summary_v1(text,uuid,uuid,uuid)',
    'workday_payroll_get_bank_payout_list_v1(text,uuid,uuid,boolean)',
    'branch_finance_get_payroll_cashout_summary_v1(uuid,uuid,uuid,text)',
    'branch_finance_sync_payroll_period_v1(uuid,uuid,uuid,text)',
    'worker_portal_get_payslip_evidence_context_v1(text,uuid,uuid)'
  ]
  loop
    select p.prosecdef,
           ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[])))
      into v_secdef, v_sp_ok
      from pg_catalog.pg_proc p
     where p.oid = ('public.' || v_fn)::regprocedure;

    if not coalesce(v_secdef, false) or not coalesce(v_sp_ok, false) then
      raise exception 'MIGRATION_423_RPC_SECDEF_POSTCHECK_FAILED: %', v_fn;
    end if;

    select exists (
      select 1
        from pg_catalog.unnest(array['public', 'anon', 'authenticated']) as r
       where pg_catalog.has_function_privilege(r, ('public.' || v_fn)::regprocedure, 'EXECUTE')
    ) into v_has_grant;

    v_has_svc_grant := pg_catalog.has_function_privilege('service_role', ('public.' || v_fn)::regprocedure, 'EXECUTE');

    if v_has_grant or not v_has_svc_grant then
      raise exception 'MIGRATION_423_RPC_ACL_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;
end;
$postcheck$;

commit;
