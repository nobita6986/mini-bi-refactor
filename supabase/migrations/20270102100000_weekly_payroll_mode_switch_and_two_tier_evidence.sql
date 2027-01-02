-- =============================================================================
-- Migration #422: Weekly Payroll Nominations, Mode Switching (Weekly <-> Monthly),
--                 Bidirectional Salary-Advance Blocking, Double-Payment Guard,
--                 and 2-Tier Payment Evidence (Wave 2 / PR 2)
--
-- Forward-only additive migration (STRICT LF, zero special symbols):
--   1. Extends public.direct_entries with payroll_mode ('AUTO', 'MONTHLY_ADVANCE',
--      'WEEKLY_PAYROLL'), payroll_mode_effective_from, payroll_mode_updated_at,
--      and payroll_mode_updated_by.
--   2. Creates 5 Group B tables (FORCE RLS, 0 client policies, REVOKE ALL):
--      - public.worker_payroll_mode_transitions (immutable audit history)
--      - public.project_weekly_payroll_nominations
--      - public.project_weekly_payroll_nomination_rows (partial UNIQUE Rule C)
--      - public.project_payroll_payment_evidences (ironclad PII CHECK constraint)
--      - public.project_payroll_payment_evidence_rows
--   3. Extends public.project_payroll_payslip_batches & rows for WEEKLY batches,
--      canonical snapshots, holdback warnings, PM guarantee, PM proof status,
--      and partial UNIQUE active weekly row guard.
--   4. Updates existing RPCs preserving 100% exact signatures:
--      - salary_advance_list_project_workers (never hides WEEKLY_PAYROLL workers)
--      - salary_advance_create_request (hard-blocks weekly workers; auto-locks AUTO)
--      - workday_payroll_list_payslip_batches_v1 / get / publish / reject / mark_paid
--      - worker_portal_list_payslips_v1 (exposes ONLY WORKER_VISIBLE proofs)
--   5. Adds 12 service_role-only SECURITY DEFINER RPCs (locked search_path):
--      - workday_payroll_list_weekly_candidates_v1
--      - workday_payroll_submit_weekly_nomination_v1
--      - workday_payroll_list_weekly_nominations_v1
--      - workday_payroll_return_weekly_nomination_v1
--      - workday_payroll_create_weekly_payslip_batch_v1
--      - worker_payroll_mode_get_switch_snapshot_v1
--      - worker_payroll_mode_switch_v1
--      - worker_payroll_mode_list_transitions_v1
--      - workday_payroll_add_payment_evidence_v1
--      - workday_payroll_list_payment_evidences_v1
--      - workday_payroll_get_payment_evidence_context_v1
--      - workday_payroll_review_pm_proof_v1
--   6. Ends with owner alignment ($owner_align$) and fail-closed $postcheck$.
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Extend public.direct_entries (Dynamic Payroll Mode)
-- =============================================================================

alter table public.direct_entries
  add column if not exists payroll_mode text not null default 'AUTO',
  add column if not exists payroll_mode_effective_from date null,
  add column if not exists payroll_mode_updated_at timestamptz null,
  add column if not exists payroll_mode_updated_by uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict;

alter table public.direct_entries
  drop constraint if exists direct_entries_payroll_mode_chk;

alter table public.direct_entries
  add constraint direct_entries_payroll_mode_chk
    check (payroll_mode in ('AUTO', 'MONTHLY_ADVANCE', 'WEEKLY_PAYROLL'));

create index if not exists direct_entries_project_payroll_mode_idx
  on public.direct_entries (project_id, payroll_mode)
  where deleted_at is null and voided_at is null;

-- =============================================================================
-- SECTION 2: public.worker_payroll_mode_transitions (Group B, Immutable)
-- =============================================================================

create table if not exists public.worker_payroll_mode_transitions (
  transition_id uuid primary key default gen_random_uuid(),
  worker_entry_id uuid not null
    references public.direct_entries(entry_id) on delete restrict,
  project_id text not null
    references public.direct_entry_projects(project_id) on delete restrict,
  from_mode text not null
    constraint worker_payroll_mode_transitions_from_chk
    check (from_mode in ('AUTO', 'MONTHLY_ADVANCE', 'WEEKLY_PAYROLL')),
  to_mode text not null
    constraint worker_payroll_mode_transitions_to_chk
    check (to_mode in ('MONTHLY_ADVANCE', 'WEEKLY_PAYROLL')),
  effective_from_date date not null,
  reason_note text not null
    constraint worker_payroll_mode_transitions_reason_chk
    check (
      pg_catalog.length(pg_catalog.btrim(reason_note)) between 3 and 500
      and reason_note !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
    ),
  status_snapshot_json jsonb not null
    constraint worker_payroll_mode_transitions_snapshot_chk
    check (pg_catalog.jsonb_typeof(status_snapshot_json) = 'object'),
  changed_by_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint worker_payroll_mode_transitions_diff_chk check (from_mode <> to_mode)
);

create index if not exists worker_payroll_mode_transitions_entry_created_idx
  on public.worker_payroll_mode_transitions (worker_entry_id, created_at desc);

create index if not exists worker_payroll_mode_transitions_project_created_idx
  on public.worker_payroll_mode_transitions (project_id, created_at desc);

alter table public.worker_payroll_mode_transitions enable row level security;
alter table public.worker_payroll_mode_transitions force row level security;
revoke all on table public.worker_payroll_mode_transitions from public, anon, authenticated, service_role;

create or replace function public.workday_payroll__internal_guard_mode_transition_immutable()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  raise exception 'WORKER_PAYROLL_MODE_TRANSITION_IMMUTABLE' using errcode = '55000';
end;
$function$;

revoke all on function public.workday_payroll__internal_guard_mode_transition_immutable()
  from public, anon, authenticated, service_role;

drop trigger if exists worker_payroll_mode_transitions_immutable_trg on public.worker_payroll_mode_transitions;
create trigger worker_payroll_mode_transitions_immutable_trg
  before update or delete on public.worker_payroll_mode_transitions
  for each row
  execute function public.workday_payroll__internal_guard_mode_transition_immutable();

-- =============================================================================
-- SECTION 3: Weekly Payroll Nominations & Rows (Group B, Rule C Guard)
-- =============================================================================

create sequence if not exists public.weekly_payroll_nomination_code_seq
  start with 1
  increment by 1;

revoke all on sequence public.weekly_payroll_nomination_code_seq
  from public, anon, authenticated, service_role;

create table if not exists public.project_weekly_payroll_nominations (
  nomination_id uuid primary key default gen_random_uuid(),
  subperiod_id uuid not null
    references public.project_pay_subperiods(subperiod_id) on delete restrict,
  project_pay_period_id uuid not null
    references public.project_pay_periods(project_pay_period_id) on delete restrict,
  project_id text not null
    references public.direct_entry_projects(project_id) on delete restrict,
  nomination_code text not null unique
    constraint project_weekly_payroll_nominations_code_chk
    check (pg_catalog.btrim(nomination_code) = nomination_code and pg_catalog.length(nomination_code) between 3 and 64),
  status text not null default 'SUBMITTED_TO_ACCOUNTANT'
    constraint project_weekly_payroll_nominations_status_chk
    check (status in ('SUBMITTED_TO_ACCOUNTANT', 'RETURNED_TO_PM', 'CONVERTED_TO_PAYSLIP', 'CANCELLED')),
  pm_accuracy_confirmed boolean not null default false,
  timesheet_attachments_json jsonb not null default '[]'::jsonb
    constraint project_weekly_payroll_nominations_att_chk
    check (pg_catalog.jsonb_typeof(timesheet_attachments_json) = 'array'),
  pm_note text null
    constraint project_weekly_payroll_nominations_pm_note_chk
    check (pm_note is null or pg_catalog.length(pm_note) <= 1000),
  submitted_by_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  submitted_at timestamptz not null default pg_catalog.clock_timestamp(),
  reviewed_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  reviewed_at timestamptz null,
  return_reason text null
    constraint project_weekly_payroll_nominations_return_chk
    check (return_reason is null or pg_catalog.length(return_reason) <= 1000),
  payslip_batch_id uuid null
    references public.project_payroll_payslip_batches(payslip_batch_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index if not exists project_weekly_payroll_nominations_proj_sub_idx
  on public.project_weekly_payroll_nominations (project_id, subperiod_id, status, created_at desc);

create index if not exists project_weekly_payroll_nominations_pay_period_idx
  on public.project_weekly_payroll_nominations (project_pay_period_id, status, created_at desc);

alter table public.project_weekly_payroll_nominations enable row level security;
alter table public.project_weekly_payroll_nominations force row level security;
revoke all on table public.project_weekly_payroll_nominations from public, anon, authenticated, service_role;

create table if not exists public.project_weekly_payroll_nomination_rows (
  nomination_row_id uuid primary key default gen_random_uuid(),
  nomination_id uuid not null
    references public.project_weekly_payroll_nominations(nomination_id) on delete cascade,
  subperiod_id uuid not null
    references public.project_pay_subperiods(subperiod_id) on delete restrict,
  project_id text not null
    references public.direct_entry_projects(project_id) on delete restrict,
  worker_entry_id uuid not null
    references public.direct_entries(entry_id) on delete restrict,
  worker_id uuid null
    references public.worker_profiles(worker_id) on delete restrict,
  submitted_work_hours numeric(10, 2) not null default 0
    constraint project_weekly_payroll_nomination_rows_hours_chk check (submitted_work_hours >= 0),
  submitted_workdays numeric(8, 2) not null default 0
    constraint project_weekly_payroll_nomination_rows_days_chk check (submitted_workdays >= 0),
  holdback_warning_codes text[] not null default '{}'::text[],
  pm_guaranteed boolean not null default false,
  pm_guarantee_note text null
    constraint project_weekly_payroll_nomination_rows_note_chk
    check (pm_guarantee_note is null or pg_catalog.length(pm_guarantee_note) <= 500),
  is_active boolean not null default true,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint project_weekly_payroll_nomination_rows_nom_entry_uniq unique (nomination_id, worker_entry_id)
);

-- Hard Block Double-Payment Guard (Rule C): at most one active nomination row per (subperiod, project, entry)
create unique index if not exists project_weekly_payroll_nomination_rows_active_uidx
  on public.project_weekly_payroll_nomination_rows (subperiod_id, project_id, worker_entry_id)
  where is_active = true;

create index if not exists project_weekly_payroll_nomination_rows_entry_active_idx
  on public.project_weekly_payroll_nomination_rows (worker_entry_id, is_active)
  where is_active = true;

alter table public.project_weekly_payroll_nomination_rows enable row level security;
alter table public.project_weekly_payroll_nomination_rows force row level security;
revoke all on table public.project_weekly_payroll_nomination_rows from public, anon, authenticated, service_role;

-- Keep nomination_rows.is_active synchronized with parent nomination status
create or replace function public.workday_payroll__internal_sync_nomination_row_active()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_active boolean;
begin
  if new.status is distinct from old.status then
    v_active := new.status in ('SUBMITTED_TO_ACCOUNTANT', 'CONVERTED_TO_PAYSLIP');
    update public.project_weekly_payroll_nomination_rows
       set is_active = v_active,
           updated_at = pg_catalog.clock_timestamp()
     where nomination_id = new.nomination_id
       and is_active is distinct from v_active;
  end if;
  return new;
end;
$function$;

revoke all on function public.workday_payroll__internal_sync_nomination_row_active()
  from public, anon, authenticated, service_role;

drop trigger if exists project_weekly_payroll_nominations_sync_active_trg on public.project_weekly_payroll_nominations;
create trigger project_weekly_payroll_nominations_sync_active_trg
  after update of status on public.project_weekly_payroll_nominations
  for each row
  execute function public.workday_payroll__internal_sync_nomination_row_active();

-- =============================================================================
-- SECTION 4: Extend project_payroll_payslip_batches & project_payroll_payslip_rows
-- =============================================================================

alter table public.project_payroll_payslip_batches
  add column if not exists batch_kind text not null default 'MONTHLY',
  add column if not exists project_pay_period_id uuid null
    references public.project_pay_periods(project_pay_period_id) on delete restrict,
  add column if not exists subperiod_id uuid null
    references public.project_pay_subperiods(subperiod_id) on delete restrict,
  add column if not exists nomination_id uuid null
    references public.project_weekly_payroll_nominations(nomination_id) on delete restrict,
  add column if not exists payout_scope text not null default 'PM_HANDOVER';

alter table public.project_payroll_payslip_batches
  drop constraint if exists project_payroll_payslip_batches_kind_chk,
  drop constraint if exists project_payroll_payslip_batches_payout_scope_chk,
  drop constraint if exists project_payroll_payslip_batches_weekly_sub_chk;

alter table public.project_payroll_payslip_batches
  add constraint project_payroll_payslip_batches_kind_chk
    check (batch_kind in ('MONTHLY', 'WEEKLY')),
  add constraint project_payroll_payslip_batches_payout_scope_chk
    check (payout_scope in ('PM_HANDOVER', 'COMPANY_DIRECT_TRANSFER', 'MIXED')),
  add constraint project_payroll_payslip_batches_weekly_sub_chk
    check (batch_kind = 'MONTHLY' or (subperiod_id is not null and project_pay_period_id is not null));

create index if not exists project_payroll_payslip_batches_kind_proj_idx
  on public.project_payroll_payslip_batches (batch_kind, project_id, period_id, revision desc);

create index if not exists project_payroll_payslip_batches_subperiod_idx
  on public.project_payroll_payslip_batches (subperiod_id, project_id, status)
  where subperiod_id is not null;

alter table public.project_payroll_payslip_rows
  add column if not exists subperiod_id uuid null
    references public.project_pay_subperiods(subperiod_id) on delete restrict,
  add column if not exists worker_entry_id uuid null
    references public.direct_entries(entry_id) on delete restrict,
  add column if not exists total_work_hours numeric(10, 2) null,
  add column if not exists recruiter_name_snapshot text null,
  add column if not exists hire_date_snapshot date null,
  add column if not exists payout_channel text not null default 'PM_HANDOVER',
  add column if not exists holdback_warning_codes text[] not null default '{}'::text[],
  add column if not exists pm_guaranteed boolean not null default false,
  add column if not exists pm_guarantee_note text null,
  add column if not exists mode_transition_note text null,
  add column if not exists pm_proof_status text not null default 'PENDING_PROOF',
  add column if not exists pm_proof_reviewed_at timestamptz null,
  add column if not exists pm_proof_reviewed_by uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  add column if not exists pm_proof_review_note text null;

alter table public.project_payroll_payslip_rows
  drop constraint if exists project_payroll_payslip_rows_payout_channel_chk,
  drop constraint if exists project_payroll_payslip_rows_pm_guarantee_note_chk,
  drop constraint if exists project_payroll_payslip_rows_mode_trans_note_chk,
  drop constraint if exists project_payroll_payslip_rows_pm_proof_status_chk,
  drop constraint if exists project_payroll_payslip_rows_pm_proof_review_note_chk;

alter table public.project_payroll_payslip_rows
  add constraint project_payroll_payslip_rows_payout_channel_chk
    check (payout_channel in ('PM_HANDOVER', 'COMPANY_DIRECT_TRANSFER')),
  add constraint project_payroll_payslip_rows_pm_guarantee_note_chk
    check (pm_guarantee_note is null or pg_catalog.length(pm_guarantee_note) <= 500),
  add constraint project_payroll_payslip_rows_mode_trans_note_chk
    check (mode_transition_note is null or pg_catalog.length(mode_transition_note) <= 500),
  add constraint project_payroll_payslip_rows_pm_proof_status_chk
    check (pm_proof_status in ('NOT_REQUIRED', 'PENDING_PROOF', 'PENDING_REVIEW', 'REVIEWED', 'NEEDS_REUPLOAD')),
  add constraint project_payroll_payslip_rows_pm_proof_review_note_chk
    check (pm_proof_review_note is null or pg_catalog.length(pm_proof_review_note) <= 500);

-- Hard Block Double-Payment Guard (Rule C) on active weekly payslip rows
create unique index if not exists project_payroll_payslip_rows_weekly_active_uidx
  on public.project_payroll_payslip_rows (subperiod_id, project_id, worker_entry_id)
  where subperiod_id is not null and worker_entry_id is not null and not is_stale;

create index if not exists project_payroll_payslip_rows_entry_subperiod_idx
  on public.project_payroll_payslip_rows (worker_entry_id, subperiod_id)
  where worker_entry_id is not null and not is_stale;

-- =============================================================================
-- SECTION 5: 2-Tier Payment Evidence Tables (Group B + Ironclad PII Constraint)
-- =============================================================================

create table if not exists public.project_payroll_payment_evidences (
  evidence_id uuid primary key default gen_random_uuid(),
  payslip_batch_id uuid not null
    references public.project_payroll_payslip_batches(payslip_batch_id) on delete cascade,
  project_id text not null
    references public.direct_entry_projects(project_id) on delete restrict,
  evidence_role text not null
    constraint project_payroll_payment_evidences_role_chk
    check (evidence_role in ('DISBURSEMENT_BILL', 'PM_GROUP_SHEET', 'PM_INDIVIDUAL_PROOF')),
  visibility text not null
    constraint project_payroll_payment_evidences_visibility_chk
    check (visibility in ('INTERNAL_ONLY', 'WORKER_VISIBLE')),
  r2_object_key text not null
    constraint project_payroll_payment_evidences_r2_chk
    check (pg_catalog.btrim(r2_object_key) = r2_object_key and pg_catalog.length(r2_object_key) between 3 and 512),
  file_name text not null
    constraint project_payroll_payment_evidences_name_chk
    check (pg_catalog.btrim(file_name) = file_name and pg_catalog.length(file_name) between 1 and 255),
  mime_type text not null
    constraint project_payroll_payment_evidences_mime_chk
    check (pg_catalog.length(pg_catalog.btrim(mime_type)) between 3 and 128),
  byte_size integer not null
    constraint project_payroll_payment_evidences_size_chk
    check (byte_size between 1 and 52428800),
  sha256 text null
    constraint project_payroll_payment_evidences_sha_chk
    check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  note text null
    constraint project_payroll_payment_evidences_note_chk
    check (note is null or pg_catalog.length(note) <= 1000),
  uploaded_by_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  deleted_at timestamptz null,
  -- IRONCLAD PII CONSTRAINT: group sheets & disbursement bills can NEVER be WORKER_VISIBLE
  constraint project_payroll_payment_evidences_pii_guard_chk
    check (visibility = 'INTERNAL_ONLY' or evidence_role = 'PM_INDIVIDUAL_PROOF')
);

create index if not exists project_payroll_payment_evidences_batch_role_idx
  on public.project_payroll_payment_evidences (payslip_batch_id, evidence_role, created_at desc)
  where deleted_at is null;

alter table public.project_payroll_payment_evidences enable row level security;
alter table public.project_payroll_payment_evidences force row level security;
revoke all on table public.project_payroll_payment_evidences from public, anon, authenticated, service_role;

create table if not exists public.project_payroll_payment_evidence_rows (
  evidence_id uuid not null
    references public.project_payroll_payment_evidences(evidence_id) on delete cascade,
  payslip_row_id uuid not null
    references public.project_payroll_payslip_rows(payslip_row_id) on delete cascade,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  primary key (evidence_id, payslip_row_id)
);

create index if not exists project_payroll_payment_evidence_rows_row_idx
  on public.project_payroll_payment_evidence_rows (payslip_row_id, evidence_id);

alter table public.project_payroll_payment_evidence_rows enable row level security;
alter table public.project_payroll_payment_evidence_rows force row level security;
revoke all on table public.project_payroll_payment_evidence_rows from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 6: Internal Helpers (0 EXECUTE Grants)
-- =============================================================================

-- Helper 1: Inspect weekly payroll activity & blocking state for a direct_entry
create or replace function public.workday_payroll__internal_entry_weekly_activity(
  p_worker_entry_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_cutoff date;
  v_active_nom_count integer := 0;
  v_active_payslip_count integer := 0;
  v_latest_label text := null;
  v_latest_end_date date := null;
  v_latest_paid_at timestamptz := null;
  v_blocked boolean := false;
  v_detail text := null;
begin
  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_worker_entry_id;

  if not found then
    return pg_catalog.jsonb_build_object(
      'payroll_mode', 'AUTO',
      'payroll_mode_effective_from', null,
      'has_active_weekly_from_effective', false,
      'salary_advance_blocked', false,
      'latest_weekly_label', null,
      'latest_weekly_end_date', null,
      'latest_weekly_paid_at', null,
      'ineligible_detail', null
    );
  end if;

  v_cutoff := coalesce(v_entry.payroll_mode_effective_from, date '1900-01-01');

  select pg_catalog.count(*)::integer
    into v_active_nom_count
    from public.project_weekly_payroll_nomination_rows nr
    join public.project_weekly_payroll_nominations n
      on n.nomination_id = nr.nomination_id
    join public.project_pay_subperiods sp
      on sp.subperiod_id = nr.subperiod_id
   where nr.worker_entry_id = v_entry.entry_id
     and nr.is_active = true
     and n.status in ('SUBMITTED_TO_ACCOUNTANT', 'CONVERTED_TO_PAYSLIP')
     and sp.end_date >= v_cutoff;

  select pg_catalog.count(*)::integer
    into v_active_payslip_count
    from public.project_payroll_payslip_rows pr
    join public.project_payroll_payslip_batches pb
      on pb.payslip_batch_id = pr.payslip_batch_id
    join public.project_pay_subperiods sp
      on sp.subperiod_id = pr.subperiod_id
   where pr.worker_entry_id = v_entry.entry_id
     and not pr.is_stale
     and pb.batch_kind = 'WEEKLY'
     and not pb.is_stale
     and pb.status <> 'REJECTED'
     and sp.end_date >= v_cutoff;

  -- Latest weekly period label/end_date across nominations and payslips (any date)
  select q.label, q.end_date, q.paid_at
    into v_latest_label, v_latest_end_date, v_latest_paid_at
    from (
      select sp.label, sp.end_date, pb.paid_at, 1 as prio
        from public.project_payroll_payslip_rows pr
        join public.project_payroll_payslip_batches pb
          on pb.payslip_batch_id = pr.payslip_batch_id
        join public.project_pay_subperiods sp
          on sp.subperiod_id = pr.subperiod_id
       where pr.worker_entry_id = v_entry.entry_id
         and not pr.is_stale
         and pb.batch_kind = 'WEEKLY'
         and not pb.is_stale
         and pb.status <> 'REJECTED'
      union all
      select sp.label, sp.end_date, null::timestamptz as paid_at, 2 as prio
        from public.project_weekly_payroll_nomination_rows nr
        join public.project_weekly_payroll_nominations n
          on n.nomination_id = nr.nomination_id
        join public.project_pay_subperiods sp
          on sp.subperiod_id = nr.subperiod_id
       where nr.worker_entry_id = v_entry.entry_id
         and nr.is_active = true
         and n.status in ('SUBMITTED_TO_ACCOUNTANT', 'CONVERTED_TO_PAYSLIP')
    ) q
   order by q.end_date desc, q.prio asc
   limit 1;

  v_blocked := (
    v_entry.payroll_mode = 'WEEKLY_PAYROLL'
    or (v_entry.payroll_mode = 'AUTO' and (v_active_nom_count > 0 or v_active_payslip_count > 0))
    or (
      v_entry.payroll_mode = 'MONTHLY_ADVANCE'
      and v_entry.payroll_mode_effective_from is not null
      and (v_active_nom_count > 0 or v_active_payslip_count > 0)
    )
  );

  if v_blocked then
    v_detail := 'NLĐ đang thuộc chế độ Lương tuần';
    if v_latest_label is not null then
      v_detail := v_detail || ' (kỳ gần nhất: ' || v_latest_label || ')';
    end if;
    if v_entry.payroll_mode_effective_from is not null then
      v_detail := v_detail || ', hiệu lực từ ' || pg_catalog.to_char(v_entry.payroll_mode_effective_from, 'DD/MM/YYYY');
    end if;
    v_detail := v_detail || '. Không thể tạo đơn Ứng lương. Vui lòng liên hệ Kế toán dự án để chuyển sang chế độ Lương tháng nếu cần.';
  end if;

  return pg_catalog.jsonb_build_object(
    'payroll_mode', v_entry.payroll_mode,
    'payroll_mode_effective_from', case when v_entry.payroll_mode_effective_from is not null then v_entry.payroll_mode_effective_from::text else null end,
    'has_active_weekly_from_effective', (v_active_nom_count > 0 or v_active_payslip_count > 0),
    'salary_advance_blocked', v_blocked,
    'latest_weekly_label', v_latest_label,
    'latest_weekly_end_date', case when v_latest_end_date is not null then v_latest_end_date::text else null end,
    'latest_weekly_paid_at', public.project_hub__internal_iso_utc(v_latest_paid_at),
    'ineligible_detail', v_detail
  );
end;
$function$;

revoke all on function public.workday_payroll__internal_entry_weekly_activity(uuid)
  from public, anon, authenticated, service_role;

-- Helper 2: Evaluate one worker entry for a weekly subperiod (Rule A/B/C + Holdback)
create or replace function public.workday_payroll__internal_eval_weekly_candidate(
  p_worker_entry_id uuid,
  p_subperiod_id uuid,
  p_today date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today date := coalesce(p_today, public.direct_entry_authorization_date());
  v_entry public.direct_entries%rowtype;
  v_sp public.project_pay_subperiods%rowtype;
  v_pp public.project_pay_periods%rowtype;
  v_proj public.direct_entry_projects%rowtype;
  v_holdback integer := 3;
  v_is_vendor boolean := false;
  v_emp_status text := 'UNCONFIRMED';
  v_has_advance_conflict boolean := false;
  v_dup_subperiod boolean := false;
  v_overlap_label text := null;
  v_block_codes text[] := array[]::text[];
  v_block_msgs text[] := array[]::text[];
  v_warn_codes text[] := array[]::text[];
  v_warn_msgs text[] := array[]::text[];
  v_bcc_daily jsonb := null;
  v_bcc_sub_hours numeric(10, 2) := null;
  v_bcc_sub_days integer := null;
  v_bcc_post_days integer := null;
  v_unpaid_adv_vnd bigint := 0;
  v_group text := 'ELIGIBLE';
  v_adv_cutoff date;
begin
  select e.* into v_entry from public.direct_entries e where e.entry_id = p_worker_entry_id;
  select sp.* into v_sp from public.project_pay_subperiods sp where sp.subperiod_id = p_subperiod_id;
  select pp.* into v_pp from public.project_pay_periods pp where pp.project_pay_period_id = v_sp.project_pay_period_id;
  select prj.* into v_proj from public.direct_entry_projects prj where prj.project_id = v_pp.project_id;

  v_holdback := coalesce(v_proj.weekly_holdback_workdays, 3);

  -- Latest employment status
  select st.status
    into v_emp_status
    from public.direct_entry_employment_status_events st
   where st.entry_id = v_entry.entry_id
   order by st.version desc
   limit 1;
  v_emp_status := coalesce(v_emp_status, 'UNCONFIRMED');

  -- 1. Check Vendor worker
  v_is_vendor := (
    coalesce(v_entry.provider_type, 'hrp') = 'vendor'
    or v_entry.vendor_id is not null
    or exists (
      select 1
        from public.recruiter_provider_memberships m
       where m.recruiter_id = v_entry.recruiter_id
         and m.is_current = true
         and (m.provider_type = 'vendor' or m.vendor_id is not null)
    )
  );
  if v_is_vendor then
    v_block_codes := array_append(v_block_codes, 'VENDOR_WORKER');
    v_block_msgs := array_append(v_block_msgs, 'NLĐ thuộc nguồn Vendor — không áp dụng Lương tuần nội bộ.');
  end if;

  -- 2. Check Monthly Advance worker (Rule B)
  -- Active/approved salary advance effective on/after mode effective date (or inside parent cycle)
  v_adv_cutoff := coalesce(v_entry.payroll_mode_effective_from, v_pp.cycle_start_date);

  select coalesce(pg_catalog.sum(r.requested_amount_vnd), 0)::bigint
    into v_unpaid_adv_vnd
    from public.salary_advance_requests r
   where r.worker_entry_id = v_entry.entry_id
     and r.request_state in ('OPEN', 'NEEDS_INFO', 'APPROVED')
     and (coalesce(r.decided_at, r.created_at) at time zone 'Asia/Ho_Chi_Minh')::date >= v_pp.cycle_start_date;

  if v_entry.payroll_mode = 'MONTHLY_ADVANCE' then
    v_has_advance_conflict := true;
  elsif v_entry.payroll_mode = 'AUTO' then
    select exists (
      select 1
        from public.salary_advance_requests r
       where r.worker_entry_id = v_entry.entry_id
         and r.request_state in ('OPEN', 'NEEDS_INFO', 'APPROVED')
         and (coalesce(r.decided_at, r.created_at) at time zone 'Asia/Ho_Chi_Minh')::date >= v_adv_cutoff
    ) into v_has_advance_conflict;
  elsif v_entry.payroll_mode = 'WEEKLY_PAYROLL' and v_entry.payroll_mode_effective_from is not null then
    -- Only block if an active advance was created on/after weekly effective date
    select exists (
      select 1
        from public.salary_advance_requests r
       where r.worker_entry_id = v_entry.entry_id
         and r.request_state in ('OPEN', 'NEEDS_INFO')
    ) into v_has_advance_conflict;
  end if;

  if v_has_advance_conflict then
    v_block_codes := array_append(v_block_codes, 'MONTHLY_ADVANCE_WORKER');
    v_block_msgs := array_append(
      v_block_msgs,
      'NLĐ đang thuộc chế độ Lương tháng / có đơn ứng lương trong kỳ. Liên hệ Kế toán dự án để chuyển chế độ sang Lương tuần nếu cần.'
    );
  end if;

  -- 3. Check Duplicate Same Subperiod (Rule C)
  v_dup_subperiod := (
    exists (
      select 1
        from public.project_weekly_payroll_nomination_rows nr
        join public.project_weekly_payroll_nominations n on n.nomination_id = nr.nomination_id
       where nr.subperiod_id = v_sp.subperiod_id
         and nr.project_id = v_pp.project_id
         and nr.worker_entry_id = v_entry.entry_id
         and nr.is_active = true
         and n.status in ('SUBMITTED_TO_ACCOUNTANT', 'CONVERTED_TO_PAYSLIP')
    )
    or exists (
      select 1
        from public.project_payroll_payslip_rows pr
        join public.project_payroll_payslip_batches pb on pb.payslip_batch_id = pr.payslip_batch_id
       where pr.subperiod_id = v_sp.subperiod_id
         and pr.project_id = v_pp.project_id
         and pr.worker_entry_id = v_entry.entry_id
         and not pr.is_stale
         and pb.batch_kind = 'WEEKLY'
         and not pb.is_stale
         and pb.status <> 'REJECTED'
    )
  );
  if v_dup_subperiod then
    v_block_codes := array_append(v_block_codes, 'DUPLICATE_SUBPERIOD');
    v_block_msgs := array_append(v_block_msgs, 'NLĐ đã có trong danh sách/bảng lương tuần này (chặn trùng kỳ).');
  end if;

  -- 4. Check Overlapping Different Subperiod (Rule C)
  select q.label
    into v_overlap_label
    from (
      select sp2.label
        from public.project_weekly_payroll_nomination_rows nr
        join public.project_weekly_payroll_nominations n on n.nomination_id = nr.nomination_id
        join public.project_pay_subperiods sp2 on sp2.subperiod_id = nr.subperiod_id
       where nr.project_id = v_pp.project_id
         and nr.worker_entry_id = v_entry.entry_id
         and nr.subperiod_id <> v_sp.subperiod_id
         and nr.is_active = true
         and n.status in ('SUBMITTED_TO_ACCOUNTANT', 'CONVERTED_TO_PAYSLIP')
         and sp2.start_date <= v_sp.end_date
         and sp2.end_date >= v_sp.start_date
      union all
      select sp2.label
        from public.project_payroll_payslip_rows pr
        join public.project_payroll_payslip_batches pb on pb.payslip_batch_id = pr.payslip_batch_id
        join public.project_pay_subperiods sp2 on sp2.subperiod_id = pr.subperiod_id
       where pr.project_id = v_pp.project_id
         and pr.worker_entry_id = v_entry.entry_id
         and pr.subperiod_id <> v_sp.subperiod_id
         and not pr.is_stale
         and pb.batch_kind = 'WEEKLY'
         and not pb.is_stale
         and pb.status <> 'REJECTED'
         and sp2.start_date <= v_sp.end_date
         and sp2.end_date >= v_sp.start_date
    ) q
   limit 1;

  if v_overlap_label is not null then
    v_block_codes := array_append(v_block_codes, 'OVERLAPPING_SUBPERIOD');
    v_block_msgs := array_append(
      v_block_msgs,
      'NLĐ đã có lương tuần ở kỳ trùng ngày (' || v_overlap_label || ').'
    );
  end if;

  -- 5. Inspect latest BCC daily_breakdown_json for this pay period / worker (if available)
  select pr.daily_breakdown_json
    into v_bcc_daily
    from public.payroll_import_batches b
    join public.payroll_import_rows pr on pr.batch_id = b.batch_id
   where b.status <> 'REJECTED'
     and not b.is_stale
     and not pr.is_stale
     and (
       b.project_pay_period_id = v_pp.project_pay_period_id
       or (b.period_id = v_pp.period_id and coalesce(b.scope_project_id, pr.project_id) = v_pp.project_id)
     )
     and pr.project_id = v_pp.project_id
     and (
       pr.resolved_entry_id = v_entry.entry_id
       or (
         v_entry.worker_id is not null
         and pr.resolved_worker_id = (
           select coalesce(wp.merged_into_worker_id, wp.worker_id)
             from public.worker_profiles wp
            where wp.worker_id = v_entry.worker_id
         )
       )
     )
     and pr.daily_breakdown_json is not null
     and pg_catalog.jsonb_typeof(pr.daily_breakdown_json) = 'object'
   order by (b.project_pay_period_id = v_pp.project_pay_period_id) desc, b.revision desc, pr.row_index asc
   limit 1;

  if v_bcc_daily is not null then
    with day_hours as (
      select (kv.key)::date as work_date,
             case
               when pg_catalog.jsonb_typeof(kv.value) = 'number' then (kv.value)::text::numeric
               when pg_catalog.jsonb_typeof(kv.value) = 'object' then (
                 select coalesce(pg_catalog.sum(
                   case
                     when pg_catalog.jsonb_typeof(fv.value) = 'number'
                          and fv.key not in ('late_minutes', 'early_leave_minutes', 'meal_count', 'unpaid_leave_h', 'absent_h')
                       then (fv.value)::text::numeric
                     else 0
                   end
                 ), 0)
                   from pg_catalog.jsonb_each(kv.value) fv
               )
               else 0
             end as worked_h
        from pg_catalog.jsonb_each(v_bcc_daily) kv
       where kv.key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    )
    select coalesce(pg_catalog.sum(dh.worked_h) filter (where dh.work_date between v_sp.start_date and v_sp.end_date), 0)::numeric(10, 2),
           pg_catalog.count(distinct dh.work_date) filter (where dh.work_date between v_sp.start_date and v_sp.end_date and dh.worked_h > 0)::integer,
           pg_catalog.count(distinct dh.work_date) filter (where dh.work_date > v_sp.end_date and dh.worked_h > 0)::integer
      into v_bcc_sub_hours, v_bcc_sub_days, v_bcc_post_days
      from day_hours dh;
  end if;

  -- 6. Holdback Soft Warnings (only matter when not blocked, still computed for full visibility)
  if v_emp_status = 'OFF' then
    v_warn_codes := array_append(v_warn_codes, 'EMPLOYMENT_STATUS_OFF');
    v_warn_msgs := array_append(
      v_warn_msgs,
      'NLĐ đã báo nghỉ việc (OFF) — cần QLDA kiểm tra công thực tế và bảo lãnh nếu vẫn chi tuần.'
    );
  end if;

  if v_holdback > 0 then
    if v_entry.first_work_date > (v_sp.end_date - v_holdback)
       or (v_today - v_entry.first_work_date) < v_holdback then
      v_warn_codes := array_append(v_warn_codes, 'INSUFFICIENT_HOLDBACK_TENURE');
      v_warn_msgs := array_append(
        v_warn_msgs,
        'NLĐ mới vào làm (' || pg_catalog.to_char(v_entry.first_work_date, 'DD/MM/YYYY')
          || '), chưa đủ mốc gối ' || v_holdback::text || ' công.'
      );
    end if;

    if v_today < (v_sp.end_date + v_holdback) then
      v_warn_codes := array_append(v_warn_codes, 'HOLDBACK_WINDOW_NOT_MET');
      v_warn_msgs := array_append(
        v_warn_msgs,
        'Chưa qua đủ ' || v_holdback::text || ' ngày gối công sau ngày kết thúc tuần (mốc '
          || pg_catalog.to_char(v_sp.end_date + v_holdback, 'DD/MM/YYYY') || ').'
      );
    end if;

    if v_bcc_daily is not null and coalesce(v_bcc_post_days, 0) < v_holdback then
      v_warn_codes := array_append(v_warn_codes, 'BCC_HOLDBACK_UNVERIFIED_AFTER_SUBPERIOD');
      v_warn_msgs := array_append(
        v_warn_msgs,
        'Theo BCC nhà máy hiện có, NLĐ mới ghi nhận ' || coalesce(v_bcc_post_days, 0)::text
          || '/' || v_holdback::text || ' công gối sau ngày kết thúc tuần.'
      );
    end if;
  end if;

  if coalesce(pg_catalog.array_length(v_block_codes, 1), 0) > 0 then
    v_group := 'BLOCKED';
  elsif coalesce(pg_catalog.array_length(v_warn_codes, 1), 0) > 0 then
    v_group := 'WARNING_HOLDBACK';
  else
    v_group := 'ELIGIBLE';
  end if;

  return pg_catalog.jsonb_build_object(
    'eligibility_group', v_group,
    'employment_status', v_emp_status,
    'is_vendor', v_is_vendor,
    'block_reason_codes', pg_catalog.to_jsonb(v_block_codes),
    'block_reason_messages', pg_catalog.to_jsonb(v_block_msgs),
    'holdback_warning_codes', pg_catalog.to_jsonb(v_warn_codes),
    'holdback_warning_messages', pg_catalog.to_jsonb(v_warn_msgs),
    'bcc_subperiod_hours', v_bcc_sub_hours,
    'bcc_subperiod_workdays', v_bcc_sub_days,
    'bcc_post_subperiod_workdays', v_bcc_post_days,
    'unpaid_advance_vnd', v_unpaid_adv_vnd::text
  );
end;
$function$;

revoke all on function public.workday_payroll__internal_eval_weekly_candidate(uuid, uuid, date)
  from public, anon, authenticated, service_role;

-- Helper 3: Build immutable Pre-Switch Snapshot JSON for worker_entry_id
create or replace function public.workday_payroll__internal_build_mode_switch_snapshot(
  p_worker_entry_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today date := public.direct_entry_authorization_date();
  v_entry public.direct_entries%rowtype;
  v_proj_name text;
  v_worker_code text;
  v_display_name text;
  v_emp_status text := 'UNCONFIRMED';
  v_open_advances jsonb := '[]'::jsonb;
  v_open_advances_cnt integer := 0;
  v_unpaid_adv_cnt integer := 0;
  v_unpaid_adv_vnd bigint := 0;
  v_total_approved_adv_vnd bigint := 0;
  v_open_noms jsonb := '[]'::jsonb;
  v_open_noms_cnt integer := 0;
  v_open_weekly_payslips_cnt integer := 0;
  v_latest_paid_label text := null;
  v_latest_paid_end_date date := null;
  v_latest_paid_at timestamptz := null;
  v_weekly_paid_total_vnd numeric(16, 0) := 0;
  v_blockers jsonb := '[]'::jsonb;
  v_suggested_mode text;
  v_suggested_effective date;
begin
  select e.* into v_entry from public.direct_entries e where e.entry_id = p_worker_entry_id;
  if not found then
    raise exception 'WORKER_ENTRY_NOT_FOUND' using errcode = '22023';
  end if;

  select prj.display_name into v_proj_name from public.direct_entry_projects prj where prj.project_id = v_entry.project_id;
  select wp.worker_code into v_worker_code from public.worker_profiles wp where wp.worker_id = v_entry.worker_id;
  v_display_name := public.salary_advance__internal_worker_display_name(v_entry.worker_details);

  select st.status
    into v_emp_status
    from public.direct_entry_employment_status_events st
   where st.entry_id = v_entry.entry_id
   order by st.version desc
   limit 1;
  v_emp_status := coalesce(v_emp_status, 'UNCONFIRMED');

  -- Open / Needs Info salary advances (HARD BLOCKER for switch)
  select pg_catalog.count(*)::integer,
         coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'request_id', r.request_id,
               'request_state', r.request_state,
               'requested_amount_vnd', r.requested_amount_vnd::text,
               'created_at', public.project_hub__internal_iso_utc(r.created_at)
             )
             order by r.created_at desc
           ),
           '[]'::jsonb
         )
    into v_open_advances_cnt, v_open_advances
    from public.salary_advance_requests r
   where r.worker_entry_id = v_entry.entry_id
     and r.request_state in ('OPEN', 'NEEDS_INFO');

  -- Approved advances: unpaid (not yet disbursed) and total approved in last 45 days
  select pg_catalog.count(*) filter (where r.disbursed_at is null and r.evidence_review_state <> 'REVIEWED')::integer,
         coalesce(pg_catalog.sum(r.requested_amount_vnd) filter (where r.disbursed_at is null and r.evidence_review_state <> 'REVIEWED'), 0)::bigint,
         coalesce(pg_catalog.sum(r.requested_amount_vnd), 0)::bigint
    into v_unpaid_adv_cnt, v_unpaid_adv_vnd, v_total_approved_adv_vnd
    from public.salary_advance_requests r
   where r.worker_entry_id = v_entry.entry_id
     and r.request_state = 'APPROVED'
     and (coalesce(r.decided_at, r.created_at) at time zone 'Asia/Ho_Chi_Minh')::date >= (v_today - 45);

  -- Open weekly nominations (HARD BLOCKER for switch)
  select pg_catalog.count(*)::integer,
         coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'nomination_id', n.nomination_id,
               'nomination_code', n.nomination_code,
               'subperiod_id', n.subperiod_id,
               'subperiod_label', sp.label,
               'status', n.status,
               'submitted_at', public.project_hub__internal_iso_utc(n.submitted_at)
             )
             order by n.submitted_at desc
           ),
           '[]'::jsonb
         )
    into v_open_noms_cnt, v_open_noms
    from public.project_weekly_payroll_nomination_rows nr
    join public.project_weekly_payroll_nominations n on n.nomination_id = nr.nomination_id
    join public.project_pay_subperiods sp on sp.subperiod_id = nr.subperiod_id
   where nr.worker_entry_id = v_entry.entry_id
     and nr.is_active = true
     and n.status = 'SUBMITTED_TO_ACCOUNTANT';

  -- Non-paid active weekly payslips (informational)
  select pg_catalog.count(*)::integer
    into v_open_weekly_payslips_cnt
    from public.project_payroll_payslip_rows pr
    join public.project_payroll_payslip_batches pb on pb.payslip_batch_id = pr.payslip_batch_id
   where pr.worker_entry_id = v_entry.entry_id
     and not pr.is_stale
     and pb.batch_kind = 'WEEKLY'
     and not pb.is_stale
     and pb.status in ('DRAFT', 'VALIDATED', 'PUBLISHED');

  -- Latest weekly paid period & total paid
  select sp.label, sp.end_date, pb.paid_at
    into v_latest_paid_label, v_latest_paid_end_date, v_latest_paid_at
    from public.project_payroll_payslip_rows pr
    join public.project_payroll_payslip_batches pb on pb.payslip_batch_id = pr.payslip_batch_id
    join public.project_pay_subperiods sp on sp.subperiod_id = pr.subperiod_id
   where pr.worker_entry_id = v_entry.entry_id
     and not pr.is_stale
     and pb.batch_kind = 'WEEKLY'
     and not pb.is_stale
     and pb.status = 'PAID'
   order by sp.end_date desc, pb.paid_at desc
   limit 1;

  select coalesce(pg_catalog.sum(pr.net_pay_vnd), 0)::numeric(16, 0)
    into v_weekly_paid_total_vnd
    from public.project_payroll_payslip_rows pr
    join public.project_payroll_payslip_batches pb on pb.payslip_batch_id = pr.payslip_batch_id
   where pr.worker_entry_id = v_entry.entry_id
     and not pr.is_stale
     and pb.batch_kind = 'WEEKLY'
     and not pb.is_stale
     and pb.status = 'PAID';

  if v_open_advances_cnt > 0 then
    v_blockers := v_blockers || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'code', 'OPEN_SALARY_ADVANCE_EXISTS',
        'message', 'Đang có ' || v_open_advances_cnt::text || ' đơn Ứng lương ở trạng thái Chờ duyệt / Cần bổ sung. Vui lòng xử lý dứt điểm trước khi chuyển chế độ.'
      )
    );
  end if;

  if v_open_noms_cnt > 0 then
    v_blockers := v_blockers || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'code', 'OPEN_WEEKLY_NOMINATION_EXISTS',
        'message', 'Đang có ' || v_open_noms_cnt::text || ' danh sách đề xuất Lương tuần chờ Kế toán xử lý. Vui lòng trả lại hoặc chốt bảng lương trước khi chuyển chế độ.'
      )
    );
  end if;

  v_suggested_mode := case
    when v_entry.payroll_mode = 'WEEKLY_PAYROLL' then 'MONTHLY_ADVANCE'
    else 'WEEKLY_PAYROLL'
  end;

  v_suggested_effective := case
    when v_entry.payroll_mode = 'WEEKLY_PAYROLL' and v_latest_paid_end_date is not null
      then (v_latest_paid_end_date + 1)
    else v_today
  end;

  return pg_catalog.jsonb_build_object(
    'worker_entry_id', v_entry.entry_id,
    'worker_id', v_entry.worker_id,
    'worker_code', v_worker_code,
    'employee_code', v_entry.employee_code,
    'display_name', v_display_name,
    'project_id', v_entry.project_id,
    'project_name', v_proj_name,
    'first_work_date', v_entry.first_work_date::text,
    'employment_status', v_emp_status,
    'current_mode', v_entry.payroll_mode,
    'payroll_mode_effective_from', case when v_entry.payroll_mode_effective_from is not null then v_entry.payroll_mode_effective_from::text else null end,
    'payroll_mode_updated_at', public.project_hub__internal_iso_utc(v_entry.payroll_mode_updated_at),
    'open_salary_advances_count', v_open_advances_cnt,
    'open_salary_advances', v_open_advances,
    'approved_unpaid_advances_count', v_unpaid_adv_cnt,
    'approved_unpaid_advances_vnd', v_unpaid_adv_vnd::text,
    'approved_advances_recent_45d_vnd', v_total_approved_adv_vnd::text,
    'open_weekly_nominations_count', v_open_noms_cnt,
    'open_weekly_nominations', v_open_noms,
    'open_weekly_payslips_count', v_open_weekly_payslips_cnt,
    'latest_weekly_paid_period_label', v_latest_paid_label,
    'latest_weekly_paid_subperiod_end_date', case when v_latest_paid_end_date is not null then v_latest_paid_end_date::text else null end,
    'latest_weekly_paid_at', public.project_hub__internal_iso_utc(v_latest_paid_at),
    'weekly_paid_total_vnd', v_weekly_paid_total_vnd::text,
    'can_switch', (v_open_advances_cnt = 0 and v_open_noms_cnt = 0),
    'blockers', v_blockers,
    'suggested_target_mode', v_suggested_mode,
    'suggested_effective_from_date', v_suggested_effective::text,
    'captured_at', public.project_hub__internal_iso_utc(pg_catalog.clock_timestamp())
  );
end;
$function$;

revoke all on function public.workday_payroll__internal_build_mode_switch_snapshot(uuid)
  from public, anon, authenticated, service_role;

-- Helper 4: Compute batch PM proof reconciliation progress
create or replace function public.workday_payroll__internal_batch_proof_progress(
  p_payslip_batch_id uuid
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select pg_catalog.jsonb_build_object(
    'total_rows', pg_catalog.count(*)::integer,
    'total_pm_handover_rows', pg_catalog.count(*) filter (where r.payout_channel = 'PM_HANDOVER')::integer,
    'not_required_count', pg_catalog.count(*) filter (where r.pm_proof_status = 'NOT_REQUIRED')::integer,
    'pending_proof_count', pg_catalog.count(*) filter (where r.pm_proof_status = 'PENDING_PROOF')::integer,
    'pending_review_count', pg_catalog.count(*) filter (where r.pm_proof_status = 'PENDING_REVIEW')::integer,
    'reviewed_count', pg_catalog.count(*) filter (where r.pm_proof_status = 'REVIEWED')::integer,
    'needs_reupload_count', pg_catalog.count(*) filter (where r.pm_proof_status = 'NEEDS_REUPLOAD')::integer,
    'uploaded_count', pg_catalog.count(*) filter (
      where r.payout_channel = 'PM_HANDOVER'
        and r.pm_proof_status in ('PENDING_REVIEW', 'REVIEWED')
    )::integer,
    'disbursement_bill_count', (
      select pg_catalog.count(*)::integer
        from public.project_payroll_payment_evidences ev
       where ev.payslip_batch_id = p_payslip_batch_id
         and ev.evidence_role = 'DISBURSEMENT_BILL'
         and ev.deleted_at is null
    )
  )
    from public.project_payroll_payslip_rows r
   where r.payslip_batch_id = p_payslip_batch_id
     and not r.is_stale;
$function$;

revoke all on function public.workday_payroll__internal_batch_proof_progress(uuid)
  from public, anon, authenticated, service_role;

-- Update workday_payroll__internal_payslip_batch_json (exact same 4-arg signature)
create or replace function public.workday_payroll__internal_payslip_batch_json(
  p_batch public.project_payroll_payslip_batches,
  p_can_manage_project boolean default false,
  p_can_disburse_project boolean default false,
  p_include_evidence_key boolean default false
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select pg_catalog.jsonb_build_object(
    'payslip_batch_id', p_batch.payslip_batch_id,
    'period_id', p_batch.period_id,
    'project_pay_period_id', p_batch.project_pay_period_id,
    'subperiod_id', p_batch.subperiod_id,
    'subperiod_label', (
      select sp.label from public.project_pay_subperiods sp where sp.subperiod_id = p_batch.subperiod_id
    ),
    'subperiod_start_date', (
      select sp.start_date::text from public.project_pay_subperiods sp where sp.subperiod_id = p_batch.subperiod_id
    ),
    'subperiod_end_date', (
      select sp.end_date::text from public.project_pay_subperiods sp where sp.subperiod_id = p_batch.subperiod_id
    ),
    'nomination_id', p_batch.nomination_id,
    'nomination_code', (
      select n.nomination_code from public.project_weekly_payroll_nominations n where n.nomination_id = p_batch.nomination_id
    ),
    'submitted_by_name', (
      select public.project_hub__internal_resolve_display_name(n.submitted_by_app_user_id, null)
        from public.project_weekly_payroll_nominations n
       where n.nomination_id = p_batch.nomination_id
    ),
    'batch_kind', p_batch.batch_kind,
    'payout_scope', p_batch.payout_scope,
    'project_id', p_batch.project_id,
    'project_name', (
      select prj.display_name
        from public.direct_entry_projects prj
       where prj.project_id = p_batch.project_id
    ),
    'revision', p_batch.revision,
    'source_workday_batch_id', p_batch.source_workday_batch_id,
    'status', p_batch.status,
    'is_stale', p_batch.is_stale,
    'file_name', p_batch.file_name,
    'file_sha256', p_batch.file_sha256,
    'file_size_bytes', p_batch.file_size_bytes,
    'summary_json', p_batch.summary_json,
    'uploaded_by_app_user_id', p_batch.uploaded_by_app_user_id,
    'uploaded_by_name', case
      when p_batch.uploaded_by_app_user_id is not null
        then public.project_hub__internal_resolve_display_name(p_batch.uploaded_by_app_user_id, null)
      else null
    end,
    'published_by_app_user_id', p_batch.published_by_app_user_id,
    'published_by_name', case
      when p_batch.published_by_app_user_id is not null
        then public.project_hub__internal_resolve_display_name(p_batch.published_by_app_user_id, null)
      else null
    end,
    'published_at', public.project_hub__internal_iso_utc(p_batch.published_at),
    'paid_by_app_user_id', p_batch.paid_by_app_user_id,
    'paid_by_name', case
      when p_batch.paid_by_app_user_id is not null
        then public.project_hub__internal_resolve_display_name(p_batch.paid_by_app_user_id, null)
      else null
    end,
    'paid_at', public.project_hub__internal_iso_utc(p_batch.paid_at),
    'has_payment_evidence', (
      p_batch.payment_evidence_r2_key is not null
      or exists (
        select 1
          from public.project_payroll_payment_evidences ev
         where ev.payslip_batch_id = p_batch.payslip_batch_id
           and ev.evidence_role = 'DISBURSEMENT_BILL'
           and ev.deleted_at is null
      )
    ),
    'payment_evidence_file_name', p_batch.payment_evidence_file_name,
    'payment_evidence_mime_type', p_batch.payment_evidence_mime_type,
    'payment_evidence_byte_size', p_batch.payment_evidence_byte_size,
    'payment_evidence_r2_key', case when p_include_evidence_key then p_batch.payment_evidence_r2_key else null end,
    'payment_note', p_batch.payment_note,
    'rejected_by_app_user_id', p_batch.rejected_by_app_user_id,
    'rejected_at', public.project_hub__internal_iso_utc(p_batch.rejected_at),
    'rejection_reason', p_batch.rejection_reason,
    'can_publish', (p_can_manage_project and p_batch.status in ('DRAFT', 'VALIDATED') and not p_batch.is_stale),
    'can_reject', (p_can_manage_project and p_batch.status in ('DRAFT', 'VALIDATED')),
    'can_mark_paid', (p_can_disburse_project and p_batch.status = 'PUBLISHED' and not p_batch.is_stale),
    'can_add_disbursement_bill', (p_can_disburse_project and p_batch.status in ('PUBLISHED', 'PAID') and not p_batch.is_stale),
    'proof_progress', public.workday_payroll__internal_batch_proof_progress(p_batch.payslip_batch_id),
    'created_at', public.project_hub__internal_iso_utc(p_batch.created_at),
    'updated_at', public.project_hub__internal_iso_utc(p_batch.updated_at)
  );
$function$;

revoke all on function public.workday_payroll__internal_payslip_batch_json(
  public.project_payroll_payslip_batches, boolean, boolean, boolean
) from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 7: Update Existing Salary Advance & Payslip Lifecycle RPCs
--            (100% Exact Signatures Preserved — Zero Overloads)
-- =============================================================================

-- 7.1. Update salary_advance_list_project_workers (exact 6-arg signature)
-- Preserves #397 (recent OFF), #399 (is_qr_only), #401 (vendor search surface)
-- Adds Rule B: NEVER hides WEEKLY_PAYROLL workers; exposes eligible,
-- ineligible_reason_code='WEEKLY_PAYROLL_WORKER', and Vietnamese ineligible_detail.
create or replace function public.salary_advance_list_project_workers(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_search text default null,
  p_cursor text default null,
  p_page_size integer default 25
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_managed_project_ids text[] := array[]::text[];
  v_today date;
  v_page_size integer;
  v_search text;
  v_cursor_code text := null;
  v_cursor_id uuid := null;
  v_items jsonb := '[]'::jsonb;
  v_total_fetched integer := 0;
  v_next_cursor text := null;
begin
  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);

  if p_project_id is null or p_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'SALARY_ADVANCE_PROJECT_INVALID'
      using errcode = '22023';
  end if;

  v_today := coalesce(
    (v_auth->>'authorization_date')::date,
    public.direct_entry_authorization_date()
  );

  if not public.salary_advance__internal_is_effective_project_manager(p_app_user_id, p_project_id, v_today) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  v_managed_project_ids := array(
    select pg_catalog.jsonb_array_elements_text(coalesce(v_auth->'managed_project_ids', '[]'::jsonb))
  );

  v_page_size := coalesce(p_page_size, 25);
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'SALARY_ADVANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  v_search := public.salary_advance__internal_validate_text(
    p_search,
    1,
    120,
    true,
    'SALARY_ADVANCE_QUERY_INVALID'
  );

  if p_cursor is not null and pg_catalog.btrim(p_cursor) <> '' then
    if p_cursor !~ '^[^|]+\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'SALARY_ADVANCE_QUERY_INVALID'
        using errcode = '22023';
    end if;
    v_cursor_code := pg_catalog.split_part(p_cursor, '|', 1);
    v_cursor_id := pg_catalog.split_part(p_cursor, '|', 2)::uuid;
  end if;

  with eligible as (
    select e.entry_id as worker_entry_id,
           e.worker_id,
           wp.worker_code,
           wp.phone as worker_profile_phone,
           e.employee_code,
           e.worker_details,
           public.salary_advance__internal_worker_display_name(e.worker_details) as display_name,
           pg_catalog.to_char(e.first_work_date, 'YYYY-MM-DD') as first_work_date,
           (public.salary_advance__internal_resolve_worker_portrait(e.candidate_id) is not null) as has_portrait,
           e.is_borrowed_id,
           e.borrowed_holder_full_name,
           e.borrowed_holder_cccd_normalized,
           e.payroll_mode,
           e.payroll_mode_effective_from
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      left join public.worker_profiles wp
        on wp.worker_id = e.worker_id
     where e.project_id = p_project_id
       and e.deleted_at is null
       and e.voided_at is null
       and s.state = 'SUBMITTED'
       and (
         v_search is not null
         or (
           coalesce(e.provider_type, '') <> 'vendor'
           and not exists (
             select 1
               from public.recruiter_provider_memberships m
              where m.recruiter_id = e.recruiter_id
                and m.is_current = true
                and (m.provider_type = 'vendor' or m.vendor_id is not null)
           )
         )
       )
  ),
  filtered as (
    select w.*
      from eligible w
     where (
       v_search is null
       or public.salary_advance__internal_matches_worker_search(
         v_search,
         w.employee_code,
         w.worker_code,
         w.display_name,
         w.worker_id,
         w.worker_details,
         w.worker_profile_phone,
         w.is_borrowed_id,
         w.borrowed_holder_full_name,
         w.borrowed_holder_cccd_normalized
       )
     )
       and (
         v_cursor_code is null
         or (w.employee_code, w.worker_entry_id::text) > (v_cursor_code, v_cursor_id::text)
       )
     order by w.employee_code asc, w.worker_entry_id asc
     limit v_page_size + 1
  ),
  trimmed as (
    select t.*,
           public.salary_advance__internal_evaluate_worker(t.worker_entry_id) as eval,
           public.workday_payroll__internal_entry_weekly_activity(t.worker_entry_id) as weekly_info,
           public.salary_advance__internal_compute_worker_30d_summary(
             t.worker_entry_id,
             false,
             v_managed_project_ids,
             v_today
           ) as advance_30d_summary
      from (
        select *
          from filtered
         order by employee_code asc, worker_entry_id asc
         limit v_page_size
      ) t
  )
  select (select count(*)::integer from filtered),
         coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'worker_entry_id', t.worker_entry_id,
               'employee_code', t.employee_code,
               'worker_code', t.worker_code,
               'display_name', t.display_name,
               'first_work_date', t.first_work_date,
               'provider_type', coalesce(t.eval->>'provider_type', 'hrp'),
               'recruiter_display_name', t.eval->>'recruiter_display_name',
               'recruiter_code', t.eval->'recruiter_code',
               'has_portrait', t.has_portrait,
               'employment_status', t.eval->>'employment_status',
               'off_leave_date', t.eval->>'off_leave_date',
               'off_days_since_leave', case
                 when t.eval->>'off_days_since_leave' is not null then (t.eval->>'off_days_since_leave')::integer
                 else null
               end,
               'is_recent_off_eligible', coalesce((t.eval->>'is_recent_off_eligible')::boolean, false),
               'active_on_project_count', (t.eval->>'active_on_project_count')::integer,
               'has_duplicate_cccd', (t.eval->>'has_duplicate_cccd')::boolean,
               'payroll_mode', t.payroll_mode,
               'payroll_mode_effective_from', case
                 when t.payroll_mode_effective_from is not null then t.payroll_mode_effective_from::text
                 else null
               end,
               'latest_weekly_period_label', t.weekly_info->>'latest_weekly_label',
               'eligible', (
                 coalesce((t.eval->>'is_eligible')::boolean, false)
                 and not coalesce((t.weekly_info->>'salary_advance_blocked')::boolean, false)
               ),
               'is_eligible', (
                 coalesce((t.eval->>'is_eligible')::boolean, false)
                 and not coalesce((t.weekly_info->>'salary_advance_blocked')::boolean, false)
               ),
               'ineligible_reasons', case
                 when coalesce((t.weekly_info->>'salary_advance_blocked')::boolean, false)
                   then coalesce(t.eval->'ineligible_reasons', '[]'::jsonb) || pg_catalog.jsonb_build_array('WEEKLY_PAYROLL_WORKER')
                 else coalesce(t.eval->'ineligible_reasons', '[]'::jsonb)
               end,
               'ineligible_reason_code', case
                 when coalesce((t.weekly_info->>'salary_advance_blocked')::boolean, false)
                   then 'WEEKLY_PAYROLL_WORKER'
                 when not coalesce((t.eval->>'is_eligible')::boolean, false)
                   then t.eval->'ineligible_reasons'->>0
                 else null
               end,
               'ineligible_detail', case
                 when coalesce((t.weekly_info->>'salary_advance_blocked')::boolean, false)
                   then t.weekly_info->>'ineligible_detail'
                 else null
               end,
               'bank_transfer_eligible', (t.eval->>'bank_transfer_eligible')::boolean,
               'bank_ineligible_reason', t.eval->'bank_ineligible_reason',
               'is_borrowed_id', t.is_borrowed_id,
               'borrowed_holder_full_name', t.borrowed_holder_full_name,
               'borrowed_holder_cccd_masked', public.direct_entry__internal_mask_borrowed_cccd(t.borrowed_holder_cccd_normalized),
               'bank_account', case
                 when t.eval->'bank_account' is not null
                      and pg_catalog.jsonb_typeof(t.eval->'bank_account') = 'object' then
                   pg_catalog.jsonb_build_object(
                     'bank_id', t.eval->'bank_account'->'bank_id',
                     'institution_name', t.eval->'bank_account'->'institution_name',
                     'account_number', t.eval->'bank_account'->'account_number',
                     'account_number_masked', t.eval->'bank_account'->'account_number_masked',
                     'account_holder_name', t.eval->'bank_account'->'account_holder_name',
                     'has_bank_account', t.eval->'bank_account'->'has_bank_account',
                     'is_self_owned', t.eval->'bank_account'->'is_self_owned',
                     'is_qr_only', coalesce((t.eval->'bank_account'->>'is_qr_only')::boolean, false)
                   )
                 else null
               end,
               'advance_30d_summary', t.advance_30d_summary
             )
             order by t.employee_code asc, t.worker_entry_id asc
           ),
           '[]'::jsonb
         ),
         (
           select t2.employee_code || '|' || t2.worker_entry_id::text
             from trimmed t2
            order by t2.employee_code desc, t2.worker_entry_id desc
            limit 1
         )
    into v_total_fetched, v_items, v_next_cursor
    from trimmed t;

  return pg_catalog.jsonb_build_object(
    'project_id', p_project_id,
    'workers', v_items,
    'has_more', (v_total_fetched > v_page_size),
    'next_cursor', case when v_total_fetched > v_page_size then v_next_cursor else null end
  );
end;
$function$;

revoke all on function public.salary_advance_list_project_workers(uuid, uuid, text, text, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.salary_advance_list_project_workers(uuid, uuid, text, text, text, integer)
  to service_role;

-- 7.2. Update salary_advance_create_request (exact 9-arg signature)
-- Preserves #397 (recent OFF), #399 (QR-only), #404 (optional content)
-- Adds Rule B: hard-blocks WEEKLY_PAYROLL workers with SALARY_ADVANCE_BLOCKED_WEEKLY_WORKER;
-- auto-locks AUTO -> MONTHLY_ADVANCE on first advance request.
create or replace function public.salary_advance_create_request(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_worker_entry_id uuid,
  p_requested_amount_vnd text,
  p_initial_content text,
  p_idempotency_key text,
  p_request_fingerprint text,
  p_payment_method text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_today date;
  v_idem_key text;
  v_fingerprint text;
  v_existing_idem public.salary_advance_idempotency%rowtype;
  v_payment_method text;
  v_project public.direct_entry_projects%rowtype;
  v_pa_candidate_id uuid := null;
  v_acct_info jsonb;
  v_entry public.direct_entries%rowtype;
  v_worker_eval jsonb;
  v_weekly_info jsonb;
  v_destination_snapshot jsonb := null;
  v_amount bigint;
  v_content text;
  v_now timestamptz := now();
  v_req public.salary_advance_requests%rowtype;
  v_detail jsonb;
begin
  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  v_today := (v_auth->>'authorization_date')::date;

  v_idem_key := public.salary_advance__internal_validate_text(
    p_idempotency_key,
    8,
    128,
    false,
    'SALARY_ADVANCE_IDEMPOTENCY_INVALID'
  );
  v_fingerprint := public.salary_advance__internal_validate_text(
    p_request_fingerprint,
    16,
    512,
    false,
    'SALARY_ADVANCE_IDEMPOTENCY_INVALID'
  );

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sal_adv_idem:' || p_app_user_id::text || ':' || v_idem_key, 0)
  );

  select i.*
    into v_existing_idem
    from public.salary_advance_idempotency i
   where i.actor_user_id = p_app_user_id
     and i.idempotency_key = v_idem_key;

  if found then
    if v_existing_idem.action <> 'CREATE_REQUEST'
       or v_existing_idem.request_fingerprint <> v_fingerprint then
      raise exception 'SALARY_ADVANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;
    return v_existing_idem.result_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  v_payment_method := pg_catalog.upper(pg_catalog.btrim(coalesce(p_payment_method, '')));
  if v_payment_method not in ('CASH', 'BANK_TRANSFER') then
    raise exception 'SALARY_ADVANCE_PAYMENT_METHOD_INVALID'
      using errcode = '22023';
  end if;

  if p_project_id is null or p_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'SALARY_ADVANCE_PROJECT_INVALID'
      using errcode = '22023';
  end if;

  -- Canonical DAG [2]: lock direct_entry_projects FOR SHARE FIRST
  select p.*
    into v_project
    from public.direct_entry_projects p
   where p.project_id = p_project_id
   for share;

  if not found then
    if not public.salary_advance__internal_is_effective_project_manager(p_app_user_id, p_project_id, v_today) then
      raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
        using errcode = '42501';
    end if;
    raise exception 'SALARY_ADVANCE_PROJECT_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  -- Canonical DAG [3]: shared lock vfin_project:<project_id>
  perform pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('vfin_project:' || v_project.project_id, 0)
  );

  select pa.accountant_user_id
    into v_pa_candidate_id
    from public.vendor_finance_project_accountants pa
   where pa.project_id = v_project.project_id
     and pa.valid_from <= v_today
     and (pa.valid_to is null or pa.valid_to > v_today)
     and (pa.valid_to is null or pa.valid_to > pa.valid_from)
   order by pa.valid_from desc, pa.version desc
   limit 1;

  -- Canonical DAG [5]: lock actor & active PA candidate in ascending app_user_id order FOR SHARE
  perform u.app_user_id
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id
      or (v_pa_candidate_id is not null and u.app_user_id = v_pa_candidate_id)
   order by u.app_user_id asc
   for share;

  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  v_today := (v_auth->>'authorization_date')::date;

  if not public.salary_advance__internal_is_effective_project_manager(p_app_user_id, p_project_id, v_today) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  if not v_project.active then
    raise exception 'SALARY_ADVANCE_PROJECT_INACTIVE'
      using errcode = 'PT409';
  end if;

  v_acct_info := public.vendor_finance__internal_resolve_active_project_accountant(
    p_project_id,
    v_today
  );

  if not coalesce((v_acct_info->>'has_assignment')::boolean, false)
     or not coalesce((v_acct_info->>'accountant_active')::boolean, false) then
    raise exception 'SALARY_ADVANCE_PROJECT_ACCOUNTANT_UNASSIGNED'
      using errcode = 'PT409';
  end if;

  if p_worker_entry_id is null then
    raise exception 'SALARY_ADVANCE_WORKER_INVALID'
      using errcode = '22023';
  end if;

  select e.*
    into v_entry
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
   where e.entry_id = p_worker_entry_id
     and e.deleted_at is null
     and e.voided_at is null
     and s.state = 'SUBMITTED'
   for update of e;

  if not found then
    raise exception 'SALARY_ADVANCE_WORKER_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  if v_entry.project_id <> p_project_id then
    raise exception 'SALARY_ADVANCE_WORKER_PROJECT_MISMATCH'
      using errcode = '22023';
  end if;

  v_worker_eval := public.salary_advance__internal_evaluate_worker(p_worker_entry_id);

  if coalesce((v_worker_eval->>'is_vendor_recruited')::boolean, false) then
    raise exception 'SALARY_ADVANCE_WORKER_VENDOR_RECRUITED'
      using errcode = 'PT409';
  end if;

  -- Rule B: Hard-block WEEKLY_PAYROLL workers or active weekly activity from payroll_mode_effective_from
  v_weekly_info := public.workday_payroll__internal_entry_weekly_activity(v_entry.entry_id);
  if coalesce((v_weekly_info->>'salary_advance_blocked')::boolean, false) then
    raise exception 'SALARY_ADVANCE_BLOCKED_WEEKLY_WORKER'
      using errcode = 'PT409';
  end if;

  if coalesce(v_worker_eval->>'employment_status', 'UNCONFIRMED') <> 'ON'
     and not coalesce((v_worker_eval->>'is_recent_off_eligible')::boolean, false) then
    raise exception 'SALARY_ADVANCE_WORKER_INELIGIBLE_STATUS'
      using errcode = 'PT409';
  end if;

  if coalesce((v_worker_eval->>'active_on_project_count')::integer, 0) >= 2 then
    raise exception 'SALARY_ADVANCE_WORKER_MULTI_PROJECT_ON'
      using errcode = 'PT409';
  end if;

  if coalesce((v_worker_eval->>'has_duplicate_cccd')::boolean, false) then
    raise exception 'SALARY_ADVANCE_WORKER_DUPLICATE_CCCD'
      using errcode = 'PT409';
  end if;

  if v_payment_method = 'BANK_TRANSFER' then
    if coalesce(v_worker_eval->>'bank_ineligible_reason', '') = 'BANK_ACCOUNT_MISSING' then
      raise exception 'SALARY_ADVANCE_BANK_ACCOUNT_MISSING'
        using errcode = 'PT409';
    end if;

    if not coalesce((v_worker_eval->>'bank_transfer_eligible')::boolean, false) then
      raise exception 'SALARY_ADVANCE_BANK_ACCOUNT_NOT_SELF_OWNED'
        using errcode = 'PT409';
    end if;

    v_destination_snapshot := pg_catalog.jsonb_build_object(
      'bank_id', v_worker_eval->'bank_account'->'bank_id',
      'institution_name', coalesce(
        nullif(pg_catalog.btrim(coalesce(v_worker_eval->'bank_account'->>'institution_name', '')), ''),
        public.direct_entry_vietqr_bank_display_name(v_worker_eval->'bank_account'->>'bank_id'),
        nullif(pg_catalog.btrim(coalesce(v_worker_eval->'bank_account'->>'bank_id', '')), ''),
        'Ngân hàng (đã cung cấp STK)'
      ),
      'account_number', v_worker_eval->'bank_account'->>'account_number',
      'account_number_masked', v_worker_eval->'bank_account'->>'account_number_masked',
      'account_holder_name', v_worker_eval->'bank_account'->>'account_holder_name',
      'normalized_holder_name', v_worker_eval->'bank_account'->>'normalized_holder_name',
      'payment_version', coalesce((v_worker_eval->'bank_account'->>'payment_version')::integer, 1),
      'captured_at', pg_catalog.to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    );
  end if;

  v_amount := public.salary_advance__internal_parse_positive_amount(p_requested_amount_vnd);
  v_content := coalesce(
    public.salary_advance__internal_validate_text(
      p_initial_content,
      1,
      2000,
      true,
      'SALARY_ADVANCE_CONTENT_INVALID'
    ),
    ''
  );

  -- Auto-lock AUTO -> MONTHLY_ADVANCE on first salary advance request (version + 1 for direct_entry_version_guard)
  if v_entry.payroll_mode = 'AUTO' then
    update public.direct_entries
       set payroll_mode = 'MONTHLY_ADVANCE',
           payroll_mode_effective_from = coalesce(payroll_mode_effective_from, v_today),
           payroll_mode_updated_at = v_now,
           payroll_mode_updated_by = p_app_user_id,
           version = version + 1
     where entry_id = v_entry.entry_id;
  end if;

  perform pg_catalog.set_config('salary_advance.write_marker', 'on', true);

  insert into public.salary_advance_requests (
    project_id,
    worker_entry_id,
    requested_amount_vnd,
    initial_content,
    payment_method,
    payment_destination_snapshot,
    request_state,
    evidence_review_state,
    version,
    created_by_user_id,
    last_activity_at,
    last_actor_user_id,
    created_at,
    updated_at
  ) values (
    p_project_id,
    p_worker_entry_id,
    v_amount,
    v_content,
    v_payment_method,
    v_destination_snapshot,
    'OPEN',
    'NOT_UPLOADED',
    1,
    p_app_user_id,
    v_now,
    p_app_user_id,
    v_now,
    v_now
  )
  returning * into v_req;

  insert into public.salary_advance_events (
    request_id,
    event_seq,
    event_type,
    actor_user_id,
    actor_role,
    from_request_state,
    to_request_state,
    from_evidence_review_state,
    to_evidence_review_state,
    message_text,
    created_at
  ) values (
    v_req.request_id,
    1,
    'REQUEST_CREATED',
    p_app_user_id,
    'PROJECT_MANAGER',
    null,
    'OPEN',
    null,
    'NOT_UPLOADED',
    nullif(v_content, ''),
    v_now
  );

  v_detail := public.salary_advance__internal_build_request_detail(v_req, v_auth, p_app_user_id);

  insert into public.salary_advance_idempotency (
    actor_user_id,
    idempotency_key,
    action,
    request_fingerprint,
    result_payload,
    created_at
  ) values (
    p_app_user_id,
    v_idem_key,
    'CREATE_REQUEST',
    v_fingerprint,
    v_detail,
    v_now
  );

  return v_detail || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;

revoke all on function public.salary_advance_create_request(uuid, uuid, text, uuid, text, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.salary_advance_create_request(uuid, uuid, text, uuid, text, text, text, text, text)
  to service_role;

-- 7.3. Update workday_payroll_get_payslip_batch_v1 (exact 3-arg signature)
-- Exposes Wave 2 row columns (weekly fields, recruiter snapshot, holdback, PM proof status)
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
        'total_work_hours', r.total_work_hours,
        'total_workdays', r.total_workdays,
        'base_salary_vnd', r.base_salary_vnd::text,
        'overtime_salary_vnd', r.overtime_salary_vnd::text,
        'allowance_bonus_vnd', r.allowance_bonus_vnd::text,
        'gross_income_vnd', r.gross_income_vnd::text,
        'system_advance_deduction_vnd', r.system_advance_deduction_vnd::text,
        'system_advance_disbursed_vnd', r.system_advance_disbursed_vnd::text,
        'system_advance_approved_unpaid_vnd', r.system_advance_approved_unpaid_vnd::text,
        'imported_advance_deduction_vnd', r.imported_advance_deduction_vnd::text,
        'advance_reconcile_diff_vnd', r.advance_reconcile_diff_vnd::text,
        'other_deduction_vnd', r.other_deduction_vnd::text,
        'net_pay_vnd', r.net_pay_vnd::text,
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

-- 7.4. Update workday_payroll_publish_payslip_batch_v1 (exact 3-arg signature)
-- Scopes staleness & PAID checks by (period_id, project_id, batch_kind, subperiod_id)
-- so WEEKLY subperiods never collide with MONTHLY or with other weeks!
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
       and ob.payslip_batch_id <> v_batch.payslip_batch_id
       and ob.status = 'PAID'
       and not ob.is_stale
  ) then
    raise exception 'WORKDAY_PAYSLIP_ALREADY_PAID' using errcode = '22023';
  end if;

  -- Mark only previous PUBLISHED batches/rows for the same (period, project, batch_kind, subperiod) stale
  update public.project_payroll_payslip_batches ob
     set is_stale = true,
         updated_at = v_now
   where ob.period_id = v_batch.period_id
     and ob.project_id = v_batch.project_id
     and ob.batch_kind = v_batch.batch_kind
     and ob.subperiod_id is not distinct from v_batch.subperiod_id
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
          and ob.status = 'PUBLISHED'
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

  -- Upsert monthly cycle instance ONLY for MONTHLY batches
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

-- 7.5. Update workday_payroll_reject_payslip_batch_v1 (exact 4-arg signature)
-- Marks rejected batch & its rows stale so weekly subperiod unique guard releases cleanly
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

  return pg_catalog.jsonb_build_object(
    'batch', public.workday_payroll__internal_payslip_batch_json(v_batch, true, false, false)
  );
end;
$function$;

revoke all on function public.workday_payroll_reject_payslip_batch_v1(text, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_reject_payslip_batch_v1(text, uuid, uuid, text)
  to service_role;

-- 7.6. Update workday_payroll_mark_payslip_batch_paid_v1 (exact 9-arg signature)
-- Also records DISBURSEMENT_BILL in 2-tier evidence table when payment_evidence_r2_key is supplied,
-- and only marks project_payroll_cycle_instances PAID for MONTHLY batches.
create or replace function public.workday_payroll_mark_payslip_batch_paid_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_payslip_batch_id uuid,
  p_payment_evidence_r2_key text default null,
  p_payment_evidence_file_name text default null,
  p_payment_evidence_mime_type text default null,
  p_payment_evidence_byte_size integer default null,
  p_payment_evidence_sha256 text default null,
  p_payment_note text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_batch public.project_payroll_payslip_batches%rowtype;
  v_ev_key text := nullif(pg_catalog.btrim(coalesce(p_payment_evidence_r2_key, '')), '');
  v_ev_name text := nullif(pg_catalog.btrim(coalesce(p_payment_evidence_file_name, '')), '');
  v_ev_mime text := nullif(pg_catalog.btrim(coalesce(p_payment_evidence_mime_type, '')), '');
  v_ev_sha text := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_payment_evidence_sha256, ''))), '');
  v_note text := nullif(pg_catalog.btrim(coalesce(p_payment_note, '')), '');
  v_paid_rows integer := 0;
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

  perform public.workday_payroll__internal_assert_payslip_disburser(
    p_auth_subject, p_app_user_id, v_batch.project_id
  );

  if v_batch.status = 'PAID' then
    raise exception 'WORKDAY_PAYSLIP_ALREADY_PAID' using errcode = '22023';
  end if;
  if v_batch.status <> 'PUBLISHED' then
    raise exception 'WORKDAY_PAYSLIP_NOT_PUBLISHED' using errcode = '22023';
  end if;
  if v_batch.is_stale then
    raise exception 'WORKDAY_PAYSLIP_STALE' using errcode = '22023';
  end if;

  if v_ev_key is not null then
    if pg_catalog.length(v_ev_key) not between 3 and 512
       or v_ev_name is null or pg_catalog.length(v_ev_name) not between 1 and 255
       or v_ev_mime is null or pg_catalog.length(v_ev_mime) not between 3 and 128
       or coalesce(p_payment_evidence_byte_size, 0) not between 1 and 52428800
       or (v_ev_sha is not null and v_ev_sha !~ '^[0-9a-f]{64}$') then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;
  end if;

  if v_note is not null and (
    pg_catalog.length(v_note) > 1000
    or v_note ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
  ) then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  update public.project_payroll_payslip_batches
     set status = 'PAID',
         paid_by_app_user_id = p_app_user_id,
         paid_at = v_now,
         payment_evidence_r2_key = coalesce(v_ev_key, payment_evidence_r2_key),
         payment_evidence_file_name = coalesce(v_ev_name, payment_evidence_file_name),
         payment_evidence_mime_type = coalesce(v_ev_mime, payment_evidence_mime_type),
         payment_evidence_byte_size = coalesce(p_payment_evidence_byte_size, payment_evidence_byte_size),
         payment_evidence_sha256 = coalesce(v_ev_sha, payment_evidence_sha256),
         payment_note = coalesce(v_note, payment_note),
         updated_at = v_now
   where payslip_batch_id = v_batch.payslip_batch_id
   returning * into v_batch;

  if v_ev_key is not null then
    insert into public.project_payroll_payment_evidences (
      payslip_batch_id,
      project_id,
      evidence_role,
      visibility,
      r2_object_key,
      file_name,
      mime_type,
      byte_size,
      sha256,
      note,
      uploaded_by_app_user_id,
      created_at
    )
    values (
      v_batch.payslip_batch_id,
      v_batch.project_id,
      'DISBURSEMENT_BILL',
      'INTERNAL_ONLY',
      v_ev_key,
      v_ev_name,
      v_ev_mime,
      p_payment_evidence_byte_size,
      v_ev_sha,
      v_note,
      p_app_user_id,
      v_now
    );
  end if;

  update public.project_payroll_payslip_rows
     set payment_status = 'PAID',
         updated_at = v_now
   where payslip_batch_id = v_batch.payslip_batch_id
     and not is_stale;
  get diagnostics v_paid_rows = row_count;

  if v_batch.batch_kind = 'MONTHLY' then
    update public.project_payroll_cycle_instances
       set payroll_paid_at = v_now,
           cycle_status = 'PAID',
           latest_payslip_batch_id = v_batch.payslip_batch_id,
           updated_at = v_now
     where period_id = v_batch.period_id
       and project_id = v_batch.project_id
     returning * into v_cycle;
  end if;

  return pg_catalog.jsonb_build_object(
    'batch', public.workday_payroll__internal_payslip_batch_json(v_batch, false, true, false),
    'paid_row_count', coalesce(v_paid_rows, 0),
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

revoke all on function public.workday_payroll_mark_payslip_batch_paid_v1(
  text, uuid, uuid, text, text, text, integer, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_mark_payslip_batch_paid_v1(
  text, uuid, uuid, text, text, text, integer, text, text
) to service_role;

-- 7.7. Update worker_portal_list_payslips_v1 (exact 2-arg signature)
-- Exposes batch_kind, subperiod_id, subperiod_label, total_work_hours, and ONLY
-- WORKER_VISIBLE PM_INDIVIDUAL_PROOF evidences (never DISBURSEMENT_BILL / PM_GROUP_SHEET).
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
             pb.subperiod_id,
             sp.label as subperiod_label,
             per.period_code,
             per.label as period_label,
             per.default_start_date,
             pr.project_id,
             prj.display_name as project_name,
             vpe.entry_id,
             vpe.employee_code,
             pr.total_work_hours,
             pr.total_workdays,
             pr.base_salary_vnd,
             pr.overtime_salary_vnd,
             pr.allowance_bonus_vnd,
             pr.gross_income_vnd,
             pr.imported_advance_deduction_vnd,
             pr.system_advance_deduction_vnd,
             pr.other_deduction_vnd,
             pr.net_pay_vnd,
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
          'subperiod_id', mp.subperiod_id,
          'subperiod_label', mp.subperiod_label,
          'period_id', mp.period_id,
          'period_code', mp.period_code,
          'period_label', mp.period_label,
          'project_id', mp.project_id,
          'project_name', mp.project_name,
          'entry_id', mp.entry_id,
          'employee_code', mp.employee_code,
          'total_work_hours', mp.total_work_hours,
          'total_workdays', mp.total_workdays,
          'base_salary_vnd', mp.base_salary_vnd::text,
          'overtime_salary_vnd', mp.overtime_salary_vnd::text,
          'allowance_bonus_vnd', mp.allowance_bonus_vnd::text,
          'gross_income_vnd', mp.gross_income_vnd::text,
          'advance_deduction_vnd', mp.imported_advance_deduction_vnd::text,
          'system_advance_deduction_vnd', mp.system_advance_deduction_vnd::text,
          'other_deduction_vnd', mp.other_deduction_vnd::text,
          'net_pay_vnd', mp.net_pay_vnd::text,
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

-- =============================================================================
-- SECTION 8: 12 New service_role-Only RPCs (SECURITY DEFINER, Locked search_path)
-- =============================================================================

-- 1. public.workday_payroll_list_weekly_candidates_v1
create or replace function public.workday_payroll_list_weekly_candidates_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_id text,
  p_subperiod_id uuid,
  p_search text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today date := public.direct_entry_authorization_date();
  v_scope jsonb;
  v_can_all boolean := false;
  v_allowed text[] := array[]::text[];
  v_pm_ids text[] := array[]::text[];
  v_proj_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_sp public.project_pay_subperiods%rowtype;
  v_pp public.project_pay_periods%rowtype;
  v_proj public.direct_entry_projects%rowtype;
  v_today_isodow smallint := pg_catalog.date_part('isodow', v_today)::smallint;
  v_weekday_warning boolean := false;
  v_weekday_warning_msg text := null;
  v_candidates jsonb := '[]'::jsonb;
  v_eligible_cnt integer := 0;
  v_warn_cnt integer := 0;
  v_blocked_cnt integer := 0;
begin
  if v_proj_id is null or p_subperiod_id is null then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);
  v_pm_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'managed_project_ids')), array[]::text[]);

  if not v_can_all and not (v_proj_id = any(v_allowed)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  select sp.* into v_sp from public.project_pay_subperiods sp where sp.subperiod_id = p_subperiod_id;
  if not found then
    raise exception 'WORKDAY_SUBPERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  select pp.* into v_pp from public.project_pay_periods pp where pp.project_pay_period_id = v_sp.project_pay_period_id;
  if not found or v_pp.project_id <> v_proj_id then
    raise exception 'WORKDAY_SUBPERIOD_PROJECT_MISMATCH' using errcode = '22023';
  end if;

  select prj.* into v_proj from public.direct_entry_projects prj where prj.project_id = v_proj_id;
  if not found then
    raise exception 'WORKDAY_PROJECT_NOT_FOUND' using errcode = '22023';
  end if;

  if v_proj.weekly_payroll_allowed_weekdays is not null
     and not (v_today_isodow = any(v_proj.weekly_payroll_allowed_weekdays)) then
    v_weekday_warning := true;
    v_weekday_warning_msg := 'Hôm nay không nằm trong lịch ngày lập Lương tuần quy định của dự án (cảnh báo mềm, vẫn có thể gửi khi cần).';
  end if;

  with base_entries as (
    select e.entry_id as worker_entry_id,
           e.worker_id,
           wp.worker_code,
           e.employee_code,
           public.salary_advance__internal_worker_display_name(e.worker_details) as display_name,
           e.first_work_date,
           e.provider_type,
           e.vendor_id,
           e.payroll_mode,
           e.payroll_mode_effective_from,
           rec.display_name as recruiter_display_name,
           public.workday_payroll__internal_eval_weekly_candidate(e.entry_id, v_sp.subperiod_id, v_today) as eval
      from public.direct_entries e
      join public.direct_entry_submissions s on s.submission_id = e.submission_id
      left join public.worker_profiles wp on wp.worker_id = e.worker_id
      left join public.recruiters rec on rec.recruiter_id = e.recruiter_id
     where e.project_id = v_proj_id
       and e.deleted_at is null
       and e.voided_at is null
       and s.state = 'SUBMITTED'
       and (
         v_search is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(public.salary_advance__internal_worker_display_name(e.worker_details)), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(e.employee_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(wp.worker_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
       )
  )
  select pg_catalog.count(*) filter (where be.eval->>'eligibility_group' = 'ELIGIBLE')::integer,
         pg_catalog.count(*) filter (where be.eval->>'eligibility_group' = 'WARNING_HOLDBACK')::integer,
         pg_catalog.count(*) filter (where be.eval->>'eligibility_group' = 'BLOCKED')::integer,
         coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'worker_entry_id', be.worker_entry_id,
               'worker_id', be.worker_id,
               'worker_code', be.worker_code,
               'employee_code', be.employee_code,
               'display_name', be.display_name,
               'first_work_date', be.first_work_date::text,
               'recruiter_display_name', coalesce(be.recruiter_display_name, 'Chưa cập nhật'),
               'provider_type', coalesce(be.provider_type, 'hrp'),
               'employment_status', be.eval->>'employment_status',
               'payroll_mode', be.payroll_mode,
               'payroll_mode_effective_from', case when be.payroll_mode_effective_from is not null then be.payroll_mode_effective_from::text else null end,
               'eligibility_group', be.eval->>'eligibility_group',
               'block_reason_codes', be.eval->'block_reason_codes',
               'block_reason_messages', be.eval->'block_reason_messages',
               'holdback_warning_codes', be.eval->'holdback_warning_codes',
               'holdback_warning_messages', be.eval->'holdback_warning_messages',
               'bcc_subperiod_hours', be.eval->'bcc_subperiod_hours',
               'bcc_subperiod_workdays', be.eval->'bcc_subperiod_workdays',
               'bcc_post_subperiod_workdays', be.eval->'bcc_post_subperiod_workdays',
               'unpaid_advance_vnd', be.eval->>'unpaid_advance_vnd'
             )
             order by
               case be.eval->>'eligibility_group'
                 when 'ELIGIBLE' then 1
                 when 'WARNING_HOLDBACK' then 2
                 else 3
               end asc,
               be.employee_code asc,
               be.worker_entry_id asc
           ),
           '[]'::jsonb
         )
    into v_eligible_cnt, v_warn_cnt, v_blocked_cnt, v_candidates
    from base_entries be;

  return pg_catalog.jsonb_build_object(
    'project', pg_catalog.jsonb_build_object(
      'project_id', v_proj.project_id,
      'display_name', v_proj.display_name,
      'weekly_payroll_enabled', v_proj.weekly_payroll_enabled,
      'weekly_holdback_workdays', v_proj.weekly_holdback_workdays,
      'weekly_payroll_allowed_weekdays', v_proj.weekly_payroll_allowed_weekdays
    ),
    'pay_period', pg_catalog.jsonb_build_object(
      'project_pay_period_id', v_pp.project_pay_period_id,
      'period_id', v_pp.period_id,
      'labor_track', v_pp.labor_track,
      'period_month', v_pp.period_month,
      'cycle_start_date', v_pp.cycle_start_date::text,
      'cycle_end_date', v_pp.cycle_end_date::text,
      'status', v_pp.status
    ),
    'subperiod', pg_catalog.jsonb_build_object(
      'subperiod_id', v_sp.subperiod_id,
      'week_index', v_sp.week_index,
      'label', v_sp.label,
      'start_date', v_sp.start_date::text,
      'end_date', v_sp.end_date::text,
      'status', v_sp.status
    ),
    'can_submit_nomination', (v_proj_id = any(v_pm_ids) and v_proj.weekly_payroll_enabled and v_sp.status = 'OPEN' and v_pp.status = 'OPEN'),
    'weekday_warning', v_weekday_warning,
    'weekday_warning_message', v_weekday_warning_msg,
    'counts', pg_catalog.jsonb_build_object(
      'eligible_count', coalesce(v_eligible_cnt, 0),
      'warning_holdback_count', coalesce(v_warn_cnt, 0),
      'blocked_count', coalesce(v_blocked_cnt, 0),
      'total_count', coalesce(v_eligible_cnt, 0) + coalesce(v_warn_cnt, 0) + coalesce(v_blocked_cnt, 0)
    ),
    'candidates', v_candidates
  );
end;
$function$;

revoke all on function public.workday_payroll_list_weekly_candidates_v1(text, uuid, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_list_weekly_candidates_v1(text, uuid, text, uuid, text)
  to service_role;

-- 2. public.workday_payroll_submit_weekly_nomination_v1 (PM ONLY for managed project)
create or replace function public.workday_payroll_submit_weekly_nomination_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_id text,
  p_subperiod_id uuid,
  p_pm_accuracy_confirmed boolean,
  p_rows jsonb,
  p_timesheet_attachments jsonb default '[]'::jsonb,
  p_pm_note text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today date := public.direct_entry_authorization_date();
  v_scope jsonb;
  v_pm_ids text[] := array[]::text[];
  v_proj_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_pm_note text := nullif(pg_catalog.btrim(coalesce(p_pm_note, '')), '');
  v_attachments jsonb := coalesce(p_timesheet_attachments, '[]'::jsonb);
  v_sp public.project_pay_subperiods%rowtype;
  v_pp public.project_pay_periods%rowtype;
  v_proj public.direct_entry_projects%rowtype;
  v_nom public.project_weekly_payroll_nominations%rowtype;
  v_nom_code text;
  v_row jsonb;
  v_entry_id uuid;
  v_entry public.direct_entries%rowtype;
  v_eval jsonb;
  v_block_codes text[];
  v_warn_codes text[];
  v_hours numeric(10, 2);
  v_days numeric(8, 2);
  v_pm_guaranteed boolean;
  v_pm_g_note text;
  v_seen_entries uuid[] := array[]::uuid[];
  v_rows_out jsonb := '[]'::jsonb;
begin
  if v_proj_id is null or p_subperiod_id is null then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_pm_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'managed_project_ids')), array[]::text[]);

  if not (v_proj_id = any(v_pm_ids)) then
    raise exception 'WEEKLY_NOMINATION_PM_ONLY' using errcode = '42501';
  end if;

  if not coalesce(p_pm_accuracy_confirmed, false) then
    raise exception 'WEEKLY_NOMINATION_ACCURACY_CONFIRM_REQUIRED' using errcode = '22023';
  end if;

  if p_rows is null
     or pg_catalog.jsonb_typeof(p_rows) <> 'array'
     or pg_catalog.jsonb_array_length(p_rows) not between 1 and 500
     or pg_catalog.jsonb_typeof(v_attachments) <> 'array' then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_pm_note is not null and pg_catalog.length(v_pm_note) > 1000 then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select sp.* into v_sp from public.project_pay_subperiods sp where sp.subperiod_id = p_subperiod_id for share;
  if not found then
    raise exception 'WORKDAY_SUBPERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  select pp.* into v_pp from public.project_pay_periods pp where pp.project_pay_period_id = v_sp.project_pay_period_id for share;
  if not found or v_pp.project_id <> v_proj_id then
    raise exception 'WORKDAY_SUBPERIOD_PROJECT_MISMATCH' using errcode = '22023';
  end if;

  select prj.* into v_proj from public.direct_entry_projects prj where prj.project_id = v_proj_id for share;
  if not found then
    raise exception 'WORKDAY_PROJECT_NOT_FOUND' using errcode = '22023';
  end if;

  if not v_proj.weekly_payroll_enabled then
    raise exception 'WEEKLY_PAYROLL_DISABLED' using errcode = 'PT409';
  end if;
  if v_sp.status <> 'OPEN' or v_pp.status <> 'OPEN' then
    raise exception 'WEEKLY_SUBPERIOD_CLOSED' using errcode = 'PT409';
  end if;

  -- Lock all target direct_entries rows in deterministic order to avoid deadlocks
  perform e.entry_id
    from public.direct_entries e
   where e.entry_id in (
     select (r->>'worker_entry_id')::uuid
       from pg_catalog.jsonb_array_elements(p_rows) r
      where nullif(pg_catalog.btrim(coalesce(r->>'worker_entry_id', '')), '') is not null
   )
   order by e.entry_id asc
   for update;

  v_nom_code := 'LT-' || pg_catalog.replace(v_pp.period_month, '-', '')
    || '-W' || v_sp.week_index::text
    || '-' || pg_catalog.lpad(pg_catalog.nextval('public.weekly_payroll_nomination_code_seq')::text, 4, '0');

  insert into public.project_weekly_payroll_nominations (
    subperiod_id,
    project_pay_period_id,
    project_id,
    nomination_code,
    status,
    pm_accuracy_confirmed,
    timesheet_attachments_json,
    pm_note,
    submitted_by_app_user_id,
    submitted_at,
    created_at,
    updated_at
  )
  values (
    v_sp.subperiod_id,
    v_pp.project_pay_period_id,
    v_proj_id,
    v_nom_code,
    'SUBMITTED_TO_ACCOUNTANT',
    true,
    v_attachments,
    v_pm_note,
    p_app_user_id,
    v_now,
    v_now,
    v_now
  )
  returning * into v_nom;

  for v_row in select value from pg_catalog.jsonb_array_elements(p_rows)
  loop
    v_entry_id := nullif(pg_catalog.btrim(coalesce(v_row->>'worker_entry_id', '')), '')::uuid;
    if v_entry_id is null then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;
    if v_entry_id = any(v_seen_entries) then
      raise exception 'WEEKLY_NOMINATION_DUPLICATE_SUBPERIOD' using errcode = '23505';
    end if;
    v_seen_entries := array_append(v_seen_entries, v_entry_id);

    select e.*
      into v_entry
      from public.direct_entries e
      join public.direct_entry_submissions s on s.submission_id = e.submission_id
     where e.entry_id = v_entry_id
       and e.project_id = v_proj_id
       and e.deleted_at is null
       and e.voided_at is null
       and s.state = 'SUBMITTED';

    if not found then
      raise exception 'WORKER_ENTRY_NOT_FOUND' using errcode = '22023';
    end if;

    v_eval := public.workday_payroll__internal_eval_weekly_candidate(v_entry.entry_id, v_sp.subperiod_id, v_today);
    v_block_codes := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_eval->'block_reason_codes')), array[]::text[]);
    v_warn_codes := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_eval->'holdback_warning_codes')), array[]::text[]);

    if 'VENDOR_WORKER' = any(v_block_codes) then
      raise exception 'WEEKLY_NOMINATION_VENDOR_BLOCKED' using errcode = 'PT409';
    end if;
    if 'MONTHLY_ADVANCE_WORKER' = any(v_block_codes) then
      raise exception 'WEEKLY_NOMINATION_MONTHLY_WORKER_BLOCKED' using errcode = 'PT409';
    end if;
    if 'DUPLICATE_SUBPERIOD' = any(v_block_codes) then
      raise exception 'WEEKLY_NOMINATION_DUPLICATE_SUBPERIOD' using errcode = '23505';
    end if;
    if 'OVERLAPPING_SUBPERIOD' = any(v_block_codes) then
      raise exception 'WEEKLY_NOMINATION_OVERLAPPING_SUBPERIOD' using errcode = '23505';
    end if;

    v_hours := coalesce((v_row->>'submitted_work_hours')::numeric(10, 2), 0);
    v_days := coalesce((v_row->>'submitted_workdays')::numeric(8, 2), 0);
    if v_hours < 0 or v_days < 0 or (v_hours = 0 and v_days = 0) then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;

    v_pm_guaranteed := coalesce((v_row->>'pm_guaranteed')::boolean, false);
    v_pm_g_note := nullif(pg_catalog.btrim(coalesce(v_row->>'pm_guarantee_note', '')), '');
    if v_pm_g_note is not null and pg_catalog.length(v_pm_g_note) > 500 then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;

    if coalesce(pg_catalog.array_length(v_warn_codes, 1), 0) > 0 and not v_pm_guaranteed then
      raise exception 'WEEKLY_NOMINATION_PM_GUARANTEE_REQUIRED' using errcode = '22023';
    end if;

    insert into public.project_weekly_payroll_nomination_rows (
      nomination_id,
      subperiod_id,
      project_id,
      worker_entry_id,
      worker_id,
      submitted_work_hours,
      submitted_workdays,
      holdback_warning_codes,
      pm_guaranteed,
      pm_guarantee_note,
      is_active,
      created_at,
      updated_at
    )
    values (
      v_nom.nomination_id,
      v_sp.subperiod_id,
      v_proj_id,
      v_entry.entry_id,
      v_entry.worker_id,
      v_hours,
      v_days,
      v_warn_codes,
      v_pm_guaranteed,
      v_pm_g_note,
      true,
      v_now,
      v_now
    );

    -- Auto-lock AUTO -> WEEKLY_PAYROLL (version + 1 for direct_entry_version_guard)
    if v_entry.payroll_mode = 'AUTO' then
      update public.direct_entries
         set payroll_mode = 'WEEKLY_PAYROLL',
             payroll_mode_effective_from = coalesce(payroll_mode_effective_from, v_sp.start_date),
             payroll_mode_updated_at = v_now,
             payroll_mode_updated_by = p_app_user_id,
             version = version + 1
       where entry_id = v_entry.entry_id;
    end if;
  end loop;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'nomination_row_id', nr.nomination_row_id,
        'nomination_id', nr.nomination_id,
        'subperiod_id', nr.subperiod_id,
        'worker_entry_id', nr.worker_entry_id,
        'worker_id', nr.worker_id,
        'worker_code', wp.worker_code,
        'employee_code', e.employee_code,
        'display_name', public.salary_advance__internal_worker_display_name(e.worker_details),
        'recruiter_display_name', coalesce(rec.display_name, 'Chưa cập nhật'),
        'first_work_date', e.first_work_date::text,
        'submitted_work_hours', nr.submitted_work_hours,
        'submitted_workdays', nr.submitted_workdays,
        'holdback_warning_codes', pg_catalog.to_jsonb(nr.holdback_warning_codes),
        'pm_guaranteed', nr.pm_guaranteed,
        'pm_guarantee_note', nr.pm_guarantee_note
      )
      order by e.employee_code asc, nr.nomination_row_id asc
    ),
    '[]'::jsonb
  )
    into v_rows_out
    from public.project_weekly_payroll_nomination_rows nr
    join public.direct_entries e on e.entry_id = nr.worker_entry_id
    left join public.worker_profiles wp on wp.worker_id = nr.worker_id
    left join public.recruiters rec on rec.recruiter_id = e.recruiter_id
   where nr.nomination_id = v_nom.nomination_id;

  return pg_catalog.jsonb_build_object(
    'nomination', pg_catalog.jsonb_build_object(
      'nomination_id', v_nom.nomination_id,
      'nomination_code', v_nom.nomination_code,
      'subperiod_id', v_nom.subperiod_id,
      'subperiod_label', v_sp.label,
      'project_pay_period_id', v_nom.project_pay_period_id,
      'project_id', v_nom.project_id,
      'project_name', v_proj.display_name,
      'status', v_nom.status,
      'pm_accuracy_confirmed', v_nom.pm_accuracy_confirmed,
      'timesheet_attachments_json', v_nom.timesheet_attachments_json,
      'pm_note', v_nom.pm_note,
      'submitted_by_app_user_id', v_nom.submitted_by_app_user_id,
      'submitted_by_name', public.project_hub__internal_resolve_display_name(v_nom.submitted_by_app_user_id, null),
      'submitted_at', public.project_hub__internal_iso_utc(v_nom.submitted_at),
      'row_count', pg_catalog.jsonb_array_length(v_rows_out)
    ),
    'rows', v_rows_out
  );
end;
$function$;

revoke all on function public.workday_payroll_submit_weekly_nomination_v1(text, uuid, text, uuid, boolean, jsonb, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_submit_weekly_nomination_v1(text, uuid, text, uuid, boolean, jsonb, jsonb, text)
  to service_role;

-- 3. public.workday_payroll_list_weekly_nominations_v1
create or replace function public.workday_payroll_list_weekly_nominations_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_id text default null,
  p_project_pay_period_id uuid default null,
  p_subperiod_id uuid default null,
  p_status text default null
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
  v_allowed text[] := array[]::text[];
  v_acct_ids text[] := array[]::text[];
  v_proj text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, ''))), '');
  v_nominations jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_can_manage := coalesce((v_scope->>'can_manage_payroll')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);
  v_acct_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')), array[]::text[]);

  if v_proj is not null and not v_can_all and not (v_proj = any(v_allowed)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  if v_status is not null and v_status not in ('SUBMITTED_TO_ACCOUNTANT', 'RETURNED_TO_PM', 'CONVERTED_TO_PAYSLIP', 'CANCELLED') then
    raise exception 'WORKDAY_INVALID_QUERY' using errcode = '22023';
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'nomination_id', n.nomination_id,
        'nomination_code', n.nomination_code,
        'subperiod_id', n.subperiod_id,
        'subperiod_label', sp.label,
        'subperiod_start_date', sp.start_date::text,
        'subperiod_end_date', sp.end_date::text,
        'week_index', sp.week_index,
        'project_pay_period_id', n.project_pay_period_id,
        'period_id', pp.period_id,
        'period_month', pp.period_month,
        'project_id', n.project_id,
        'project_name', prj.display_name,
        'status', n.status,
        'pm_accuracy_confirmed', n.pm_accuracy_confirmed,
        'timesheet_attachments_json', n.timesheet_attachments_json,
        'pm_note', n.pm_note,
        'submitted_by_app_user_id', n.submitted_by_app_user_id,
        'submitted_by_name', public.project_hub__internal_resolve_display_name(n.submitted_by_app_user_id, null),
        'submitted_at', public.project_hub__internal_iso_utc(n.submitted_at),
        'reviewed_by_app_user_id', n.reviewed_by_app_user_id,
        'reviewed_by_name', case
          when n.reviewed_by_app_user_id is not null
            then public.project_hub__internal_resolve_display_name(n.reviewed_by_app_user_id, null)
          else null
        end,
        'reviewed_at', public.project_hub__internal_iso_utc(n.reviewed_at),
        'return_reason', n.return_reason,
        'payslip_batch_id', n.payslip_batch_id,
        'can_review', (
          (v_can_manage or n.project_id = any(v_acct_ids))
          and n.status = 'SUBMITTED_TO_ACCOUNTANT'
        ),
        'row_count', coalesce(rs.row_count, 0),
        'guaranteed_row_count', coalesce(rs.guaranteed_row_count, 0),
        'total_work_hours', coalesce(rs.total_work_hours, 0),
        'total_workdays', coalesce(rs.total_workdays, 0),
        'rows', coalesce(rs.rows_json, '[]'::jsonb),
        'created_at', public.project_hub__internal_iso_utc(n.created_at),
        'updated_at', public.project_hub__internal_iso_utc(n.updated_at)
      )
      order by n.submitted_at desc, n.nomination_id desc
    ),
    '[]'::jsonb
  )
    into v_nominations
    from public.project_weekly_payroll_nominations n
    join public.project_pay_subperiods sp on sp.subperiod_id = n.subperiod_id
    join public.project_pay_periods pp on pp.project_pay_period_id = n.project_pay_period_id
    join public.direct_entry_projects prj on prj.project_id = n.project_id
    left join lateral (
      select pg_catalog.count(*)::integer as row_count,
             pg_catalog.count(*) filter (where nr.pm_guaranteed)::integer as guaranteed_row_count,
             coalesce(pg_catalog.sum(nr.submitted_work_hours), 0)::numeric(12, 2) as total_work_hours,
             coalesce(pg_catalog.sum(nr.submitted_workdays), 0)::numeric(10, 2) as total_workdays,
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'nomination_row_id', nr.nomination_row_id,
                 'worker_entry_id', nr.worker_entry_id,
                 'worker_id', nr.worker_id,
                 'worker_code', wp.worker_code,
                 'employee_code', e.employee_code,
                 'display_name', public.salary_advance__internal_worker_display_name(e.worker_details),
                 'recruiter_display_name', coalesce(rec.display_name, 'Chưa cập nhật'),
                 'first_work_date', e.first_work_date::text,
                 'submitted_work_hours', nr.submitted_work_hours,
                 'submitted_workdays', nr.submitted_workdays,
                 'holdback_warning_codes', pg_catalog.to_jsonb(nr.holdback_warning_codes),
                 'pm_guaranteed', nr.pm_guaranteed,
                 'pm_guarantee_note', nr.pm_guarantee_note
               )
               order by e.employee_code asc, nr.nomination_row_id asc
             ) as rows_json
        from public.project_weekly_payroll_nomination_rows nr
        join public.direct_entries e on e.entry_id = nr.worker_entry_id
        left join public.worker_profiles wp on wp.worker_id = nr.worker_id
        left join public.recruiters rec on rec.recruiter_id = e.recruiter_id
       where nr.nomination_id = n.nomination_id
    ) rs on true
   where (v_can_all or n.project_id = any(v_allowed))
     and (v_proj is null or n.project_id = v_proj)
     and (p_project_pay_period_id is null or n.project_pay_period_id = p_project_pay_period_id)
     and (p_subperiod_id is null or n.subperiod_id = p_subperiod_id)
     and (v_status is null or n.status = v_status);

  return pg_catalog.jsonb_build_object('nominations', v_nominations);
end;
$function$;

revoke all on function public.workday_payroll_list_weekly_nominations_v1(text, uuid, text, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_list_weekly_nominations_v1(text, uuid, text, uuid, uuid, text)
  to service_role;

-- 4. public.workday_payroll_return_weekly_nomination_v1 (Accountant/Finance/Admin ONLY)
create or replace function public.workday_payroll_return_weekly_nomination_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_nomination_id uuid,
  p_return_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_return_reason, '')), '');
  v_nom public.project_weekly_payroll_nominations%rowtype;
begin
  if p_nomination_id is null
     or v_reason is null
     or pg_catalog.length(v_reason) not between 3 and 1000 then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select n.*
    into v_nom
    from public.project_weekly_payroll_nominations n
   where n.nomination_id = p_nomination_id
   for update;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'WEEKLY_NOMINATION_NOT_FOUND' using errcode = '22023';
  end if;

  -- Accountant/Finance/BoD/Admin ONLY — PM forbidden
  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_nom.project_id
  );

  if v_nom.status <> 'SUBMITTED_TO_ACCOUNTANT' then
    raise exception 'WEEKLY_NOMINATION_NOT_SUBMITTED' using errcode = 'PT409';
  end if;

  update public.project_weekly_payroll_nominations
     set status = 'RETURNED_TO_PM',
         reviewed_by_app_user_id = p_app_user_id,
         reviewed_at = v_now,
         return_reason = v_reason,
         updated_at = v_now
   where nomination_id = v_nom.nomination_id
   returning * into v_nom;

  return pg_catalog.jsonb_build_object(
    'nomination', pg_catalog.jsonb_build_object(
      'nomination_id', v_nom.nomination_id,
      'nomination_code', v_nom.nomination_code,
      'subperiod_id', v_nom.subperiod_id,
      'project_id', v_nom.project_id,
      'status', v_nom.status,
      'reviewed_by_app_user_id', v_nom.reviewed_by_app_user_id,
      'reviewed_at', public.project_hub__internal_iso_utc(v_nom.reviewed_at),
      'return_reason', v_nom.return_reason
    )
  );
end;
$function$;

revoke all on function public.workday_payroll_return_weekly_nomination_v1(text, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_return_weekly_nomination_v1(text, uuid, uuid, text)
  to service_role;

-- 5. public.workday_payroll_create_weekly_payslip_batch_v1 (Accountant/Finance/Admin ONLY — PM forbidden!)
create or replace function public.workday_payroll_create_weekly_payslip_batch_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_id text,
  p_subperiod_id uuid,
  p_nomination_id uuid default null,
  p_payout_scope text default 'PM_HANDOVER',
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
  v_today date := public.direct_entry_authorization_date();
  v_proj_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_payout_scope text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_payout_scope, 'PM_HANDOVER')));
  v_scope jsonb;
  v_can_disburse boolean := false;
  v_sp public.project_pay_subperiods%rowtype;
  v_pp public.project_pay_periods%rowtype;
  v_nom public.project_weekly_payroll_nominations%rowtype;
  v_has_nom boolean := false;
  v_next_rev integer := 1;
  v_file_name text;
  v_file_sha text;
  v_r2_key text;
  v_file_size bigint;
  v_batch public.project_payroll_payslip_batches%rowtype;
  v_rows jsonb := coalesce(p_rows, '[]'::jsonb);
  v_row jsonb;
  v_idx integer := 0;
  v_entry_id uuid;
  v_entry public.direct_entries%rowtype;
  v_worker_id uuid;
  v_worker_code text;
  v_worker_name text;
  v_recruiter_name text;
  v_nom_row public.project_weekly_payroll_nomination_rows%rowtype;
  v_has_nom_row boolean := false;
  v_eval jsonb;
  v_block_codes text[];
  v_warn_codes text[];
  v_pm_guaranteed boolean;
  v_pm_g_note text;
  v_trans_note text;
  v_hours numeric(10, 2);
  v_days numeric(10, 2);
  v_base numeric(14, 0);
  v_ot numeric(14, 0);
  v_allow numeric(14, 0);
  v_gross numeric(14, 0);
  v_other_ded numeric(14, 0);
  v_net numeric(14, 0);
  v_channel text;
  v_proof_status text;
  v_note text;
  v_seen_entries uuid[] := array[]::uuid[];
  v_total_rows integer := 0;
  v_guaranteed_cnt integer := 0;
  v_warn_cnt integer := 0;
  v_pm_handover_cnt integer := 0;
  v_direct_cnt integer := 0;
  v_sum_gross numeric(16, 0) := 0;
  v_sum_other_ded numeric(16, 0) := 0;
  v_sum_net numeric(16, 0) := 0;
  v_rows_out jsonb := '[]'::jsonb;
begin
  if v_proj_id is null or p_subperiod_id is null then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  -- Strictly Project Accountant in scope / Finance / BoD / Admin ONLY — PM FORBIDDEN
  v_scope := public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_proj_id
  );
  v_can_disburse := v_proj_id = any(
    coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'disbursable_project_ids')), array[]::text[])
  );

  if v_payout_scope not in ('PM_HANDOVER', 'COMPANY_DIRECT_TRANSFER', 'MIXED') then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  if pg_catalog.jsonb_typeof(v_rows) <> 'array' or pg_catalog.jsonb_array_length(v_rows) not between 1 and 500 then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select sp.* into v_sp from public.project_pay_subperiods sp where sp.subperiod_id = p_subperiod_id for share;
  if not found then
    raise exception 'WORKDAY_SUBPERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  select pp.* into v_pp from public.project_pay_periods pp where pp.project_pay_period_id = v_sp.project_pay_period_id for share;
  if not found or v_pp.project_id <> v_proj_id then
    raise exception 'WORKDAY_SUBPERIOD_PROJECT_MISMATCH' using errcode = '22023';
  end if;

  if v_sp.status <> 'OPEN' or v_pp.status <> 'OPEN' then
    raise exception 'WEEKLY_SUBPERIOD_CLOSED' using errcode = 'PT409';
  end if;

  if p_nomination_id is not null then
    select n.*
      into v_nom
      from public.project_weekly_payroll_nominations n
     where n.nomination_id = p_nomination_id
     for update;
    if not found or v_nom.project_id <> v_proj_id or v_nom.subperiod_id <> v_sp.subperiod_id then
      raise exception 'WEEKLY_NOMINATION_NOT_FOUND' using errcode = '22023';
    end if;
    if v_nom.status <> 'SUBMITTED_TO_ACCOUNTANT' then
      raise exception 'WEEKLY_NOMINATION_NOT_SUBMITTED' using errcode = 'PT409';
    end if;
    v_has_nom := true;
  end if;

  -- Lock target direct_entries in ascending order
  perform e.entry_id
    from public.direct_entries e
   where e.entry_id in (
     select (r->>'worker_entry_id')::uuid
       from pg_catalog.jsonb_array_elements(v_rows) r
      where nullif(pg_catalog.btrim(coalesce(r->>'worker_entry_id', '')), '') is not null
   )
   order by e.entry_id asc
   for update;

  v_file_name := coalesce(
    nullif(pg_catalog.btrim(coalesce(p_file_name, '')), ''),
    'weekly-payroll-w' || v_sp.week_index::text || '-' || v_pp.period_month || '.json'
  );
  v_r2_key := coalesce(
    nullif(pg_catalog.btrim(coalesce(p_r2_object_key, '')), ''),
    'inline/weekly-payroll/' || v_proj_id || '/' || v_sp.subperiod_id::text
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
     and pb.project_id = v_proj_id;

  insert into public.project_payroll_payslip_batches (
    period_id,
    project_pay_period_id,
    subperiod_id,
    nomination_id,
    batch_kind,
    payout_scope,
    project_id,
    revision,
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
    v_sp.subperiod_id,
    case when v_has_nom then v_nom.nomination_id else null end,
    'WEEKLY',
    v_payout_scope,
    v_proj_id,
    v_next_rev,
    'VALIDATED',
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

  for v_row in select value from pg_catalog.jsonb_array_elements(v_rows)
  loop
    v_idx := v_idx + 1;
    v_entry_id := nullif(pg_catalog.btrim(coalesce(v_row->>'worker_entry_id', '')), '')::uuid;
    if v_entry_id is null then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;
    if v_entry_id = any(v_seen_entries) then
      raise exception 'WEEKLY_PAYSLIP_DUPLICATE_SUBPERIOD' using errcode = '23505';
    end if;
    v_seen_entries := array_append(v_seen_entries, v_entry_id);

    select e.*
      into v_entry
      from public.direct_entries e
      join public.direct_entry_submissions s on s.submission_id = e.submission_id
     where e.entry_id = v_entry_id
       and e.project_id = v_proj_id
       and e.deleted_at is null
       and e.voided_at is null
       and s.state = 'SUBMITTED';

    if not found then
      raise exception 'WORKER_ENTRY_NOT_FOUND' using errcode = '22023';
    end if;

    -- Check nomination row if converting from nomination
    v_has_nom_row := false;
    if v_has_nom then
      select nr.*
        into v_nom_row
        from public.project_weekly_payroll_nomination_rows nr
       where nr.nomination_id = v_nom.nomination_id
         and nr.worker_entry_id = v_entry.entry_id;
      v_has_nom_row := found;
    end if;

    -- Hard-block Vendor, Monthly Advance, and Duplicate/Overlap weekly payslip rows
    if coalesce(v_entry.provider_type, 'hrp') = 'vendor'
       or v_entry.vendor_id is not null
       or exists (
         select 1
           from public.recruiter_provider_memberships m
          where m.recruiter_id = v_entry.recruiter_id
            and m.is_current = true
            and (m.provider_type = 'vendor' or m.vendor_id is not null)
       ) then
      raise exception 'WEEKLY_NOMINATION_VENDOR_BLOCKED' using errcode = 'PT409';
    end if;

    if v_entry.payroll_mode = 'MONTHLY_ADVANCE' then
      raise exception 'WEEKLY_NOMINATION_MONTHLY_WORKER_BLOCKED' using errcode = 'PT409';
    end if;

    if exists (
      select 1
        from public.project_payroll_payslip_rows pr
        join public.project_payroll_payslip_batches pb on pb.payslip_batch_id = pr.payslip_batch_id
       where pr.subperiod_id = v_sp.subperiod_id
         and pr.project_id = v_proj_id
         and pr.worker_entry_id = v_entry.entry_id
         and not pr.is_stale
         and pb.batch_kind = 'WEEKLY'
         and not pb.is_stale
         and pb.status <> 'REJECTED'
    ) then
      raise exception 'WEEKLY_PAYSLIP_DUPLICATE_SUBPERIOD' using errcode = '23505';
    end if;

    if exists (
      select 1
        from public.project_payroll_payslip_rows pr
        join public.project_payroll_payslip_batches pb on pb.payslip_batch_id = pr.payslip_batch_id
        join public.project_pay_subperiods sp2 on sp2.subperiod_id = pr.subperiod_id
       where pr.project_id = v_proj_id
         and pr.worker_entry_id = v_entry.entry_id
         and pr.subperiod_id <> v_sp.subperiod_id
         and not pr.is_stale
         and pb.batch_kind = 'WEEKLY'
         and not pb.is_stale
         and pb.status <> 'REJECTED'
         and sp2.start_date <= v_sp.end_date
         and sp2.end_date >= v_sp.start_date
    ) then
      raise exception 'WEEKLY_PAYSLIP_OVERLAPPING_SUBPERIOD' using errcode = '23505';
    end if;

    -- Resolve canonical worker_id, worker_code, worker_name, and BI recruiter_name_snapshot
    v_worker_id := null;
    v_worker_code := null;
    if v_entry.worker_id is not null then
      select coalesce(wp.merged_into_worker_id, wp.worker_id), wp.worker_code
        into v_worker_id, v_worker_code
        from public.worker_profiles wp
       where wp.worker_id = v_entry.worker_id;
    end if;
    v_worker_name := public.salary_advance__internal_worker_display_name(v_entry.worker_details);
    select coalesce(rec.display_name, 'Chưa cập nhật')
      into v_recruiter_name
      from public.recruiters rec
     where rec.recruiter_id = v_entry.recruiter_id;

    -- Holdback warnings & PM guarantee (preserve from nomination row or evaluate fresh)
    if v_has_nom_row then
      v_warn_codes := v_nom_row.holdback_warning_codes;
      v_pm_guaranteed := v_nom_row.pm_guaranteed;
      v_pm_g_note := v_nom_row.pm_guarantee_note;
    else
      v_eval := public.workday_payroll__internal_eval_weekly_candidate(v_entry.entry_id, v_sp.subperiod_id, v_today);
      v_warn_codes := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_eval->'holdback_warning_codes')), array[]::text[]);
      v_pm_guaranteed := coalesce((v_row->>'pm_guaranteed')::boolean, false);
      v_pm_g_note := nullif(pg_catalog.btrim(coalesce(v_row->>'pm_guarantee_note', '')), '');
    end if;

    -- Capture latest mode transition note if worker switched modes
    select 'Chuyển từ ' || t.from_mode || ' sang ' || t.to_mode
           || ' từ ' || pg_catalog.to_char(t.effective_from_date, 'DD/MM/YYYY')
           || ' (' || pg_catalog.left(t.reason_note, 120) || ')'
      into v_trans_note
      from public.worker_payroll_mode_transitions t
     where t.worker_entry_id = v_entry.entry_id
     order by t.created_at desc
     limit 1;

    v_hours := coalesce(
      (v_row->>'total_work_hours')::numeric(10, 2),
      case when v_has_nom_row then v_nom_row.submitted_work_hours else null end
    );
    v_days := coalesce(
      (v_row->>'total_workdays')::numeric(10, 2),
      case when v_has_nom_row then v_nom_row.submitted_workdays else 0 end
    );
    v_base := pg_catalog.round(coalesce((v_row->>'base_salary_vnd')::numeric, 0), 0)::numeric(14, 0);
    v_ot := pg_catalog.round(coalesce((v_row->>'overtime_salary_vnd')::numeric, 0), 0)::numeric(14, 0);
    v_allow := pg_catalog.round(coalesce((v_row->>'allowance_bonus_vnd')::numeric, 0), 0)::numeric(14, 0);
    v_gross := case
      when nullif(pg_catalog.btrim(coalesce(v_row->>'gross_income_vnd', '')), '') is not null
        then pg_catalog.round((v_row->>'gross_income_vnd')::numeric, 0)::numeric(14, 0)
      else (v_base + v_ot + v_allow)
    end;
    v_other_ded := pg_catalog.round(coalesce((v_row->>'other_deduction_vnd')::numeric, 0), 0)::numeric(14, 0);
    v_net := case
      when nullif(pg_catalog.btrim(coalesce(v_row->>'net_pay_vnd', '')), '') is not null
        then pg_catalog.round((v_row->>'net_pay_vnd')::numeric, 0)::numeric(14, 0)
      else (v_gross - v_other_ded)
    end;

    v_channel := coalesce(
      nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_row->>'payout_channel', ''))), ''),
      case when v_payout_scope = 'COMPANY_DIRECT_TRANSFER' then 'COMPANY_DIRECT_TRANSFER' else 'PM_HANDOVER' end
    );
    if v_channel not in ('PM_HANDOVER', 'COMPANY_DIRECT_TRANSFER') then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;

    v_proof_status := case
      when v_channel = 'COMPANY_DIRECT_TRANSFER' then 'NOT_REQUIRED'
      else 'PENDING_PROOF'
    end;

    v_note := nullif(pg_catalog.btrim(coalesce(v_row->>'note_raw', '')), '');
    if v_note is not null and pg_catalog.length(v_note) > 2000 then
      v_note := pg_catalog.left(v_note, 2000);
    end if;

    insert into public.project_payroll_payslip_rows (
      payslip_batch_id,
      period_id,
      subperiod_id,
      project_id,
      row_index,
      worker_entry_id,
      resolved_worker_id,
      worker_code_raw,
      employee_code_raw,
      worker_name_raw,
      recruiter_name_snapshot,
      hire_date_snapshot,
      total_work_hours,
      total_workdays,
      base_salary_vnd,
      overtime_salary_vnd,
      allowance_bonus_vnd,
      gross_income_vnd,
      system_advance_deduction_vnd,
      system_advance_disbursed_vnd,
      system_advance_approved_unpaid_vnd,
      imported_advance_deduction_vnd,
      advance_reconcile_diff_vnd,
      other_deduction_vnd,
      net_pay_vnd,
      payment_status,
      payout_channel,
      holdback_warning_codes,
      pm_guaranteed,
      pm_guarantee_note,
      mode_transition_note,
      pm_proof_status,
      note_raw,
      is_stale,
      created_at,
      updated_at
    )
    values (
      v_batch.payslip_batch_id,
      v_pp.period_id,
      v_sp.subperiod_id,
      v_proj_id,
      v_idx,
      v_entry.entry_id,
      v_worker_id,
      v_worker_code,
      v_entry.employee_code,
      v_worker_name,
      coalesce(v_recruiter_name, 'Chưa cập nhật'),
      v_entry.first_work_date,
      v_hours,
      v_days,
      v_base,
      v_ot,
      v_allow,
      v_gross,
      0,
      0,
      0,
      0,
      0,
      v_other_ded,
      v_net,
      'UNPAID',
      v_channel,
      coalesce(v_warn_codes, '{}'::text[]),
      v_pm_guaranteed,
      v_pm_g_note,
      v_trans_note,
      v_proof_status,
      v_note,
      false,
      v_now,
      v_now
    );

    -- Auto-lock AUTO -> WEEKLY_PAYROLL if created directly without nomination
    if v_entry.payroll_mode = 'AUTO' then
      update public.direct_entries
         set payroll_mode = 'WEEKLY_PAYROLL',
             payroll_mode_effective_from = coalesce(payroll_mode_effective_from, v_sp.start_date),
             payroll_mode_updated_at = v_now,
             payroll_mode_updated_by = p_app_user_id,
             version = version + 1
       where entry_id = v_entry.entry_id;
    end if;

    v_total_rows := v_total_rows + 1;
    if v_pm_guaranteed then v_guaranteed_cnt := v_guaranteed_cnt + 1; end if;
    if coalesce(pg_catalog.array_length(v_warn_codes, 1), 0) > 0 then v_warn_cnt := v_warn_cnt + 1; end if;
    if v_channel = 'PM_HANDOVER' then v_pm_handover_cnt := v_pm_handover_cnt + 1; else v_direct_cnt := v_direct_cnt + 1; end if;
    v_sum_gross := v_sum_gross + v_gross;
    v_sum_other_ded := v_sum_other_ded + v_other_ded;
    v_sum_net := v_sum_net + v_net;
  end loop;

  if v_has_nom then
    update public.project_weekly_payroll_nominations
       set status = 'CONVERTED_TO_PAYSLIP',
           payslip_batch_id = v_batch.payslip_batch_id,
           reviewed_by_app_user_id = p_app_user_id,
           reviewed_at = v_now,
           updated_at = v_now
     where nomination_id = v_nom.nomination_id;
  end if;

  update public.project_payroll_payslip_batches
     set summary_json = pg_catalog.jsonb_build_object(
           'batch_kind', 'WEEKLY',
           'subperiod_id', v_sp.subperiod_id,
           'subperiod_label', v_sp.label,
           'total_rows', v_total_rows,
           'matched_worker_count', v_total_rows,
           'unmatched_worker_count', 0,
           'holdback_warning_row_count', v_warn_cnt,
           'guaranteed_row_count', v_guaranteed_cnt,
           'pm_handover_count', v_pm_handover_cnt,
           'company_direct_count', v_direct_cnt,
           'total_gross_vnd', v_sum_gross::text,
           'total_other_deduction_vnd', v_sum_other_ded::text,
           'total_net_pay_vnd', v_sum_net::text
         ),
         updated_at = v_now
   where payslip_batch_id = v_batch.payslip_batch_id
   returning * into v_batch;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'payslip_row_id', r.payslip_row_id,
        'payslip_batch_id', r.payslip_batch_id,
        'subperiod_id', r.subperiod_id,
        'row_index', r.row_index,
        'worker_entry_id', r.worker_entry_id,
        'resolved_worker_id', r.resolved_worker_id,
        'worker_code_raw', r.worker_code_raw,
        'employee_code_raw', r.employee_code_raw,
        'worker_name_raw', r.worker_name_raw,
        'recruiter_name_snapshot', r.recruiter_name_snapshot,
        'hire_date_snapshot', case when r.hire_date_snapshot is not null then r.hire_date_snapshot::text else null end,
        'total_work_hours', r.total_work_hours,
        'total_workdays', r.total_workdays,
        'base_salary_vnd', r.base_salary_vnd::text,
        'overtime_salary_vnd', r.overtime_salary_vnd::text,
        'allowance_bonus_vnd', r.allowance_bonus_vnd::text,
        'gross_income_vnd', r.gross_income_vnd::text,
        'other_deduction_vnd', r.other_deduction_vnd::text,
        'net_pay_vnd', r.net_pay_vnd::text,
        'payment_status', r.payment_status,
        'payout_channel', r.payout_channel,
        'holdback_warning_codes', pg_catalog.to_jsonb(r.holdback_warning_codes),
        'pm_guaranteed', r.pm_guaranteed,
        'pm_guarantee_note', r.pm_guarantee_note,
        'mode_transition_note', r.mode_transition_note,
        'pm_proof_status', r.pm_proof_status,
        'note_raw', r.note_raw
      )
      order by r.row_index asc
    ),
    '[]'::jsonb
  )
    into v_rows_out
    from public.project_payroll_payslip_rows r
   where r.payslip_batch_id = v_batch.payslip_batch_id;

  return pg_catalog.jsonb_build_object(
    'batch', public.workday_payroll__internal_payslip_batch_json(v_batch, true, v_can_disburse, false),
    'rows', v_rows_out
  );
end;
$function$;

revoke all on function public.workday_payroll_create_weekly_payslip_batch_v1(
  text, uuid, text, uuid, uuid, text, text, text, text, bigint, jsonb
) from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_create_weekly_payslip_batch_v1(
  text, uuid, text, uuid, uuid, text, text, text, text, bigint, jsonb
) to service_role;

-- 6. public.worker_payroll_mode_get_switch_snapshot_v1 (Accountant/Finance/BoD/Admin ONLY — PM FORBIDDEN!)
create or replace function public.worker_payroll_mode_get_switch_snapshot_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_worker_entry_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_scope jsonb;
  v_can_manage boolean := false;
  v_acct_ids text[] := array[]::text[];
  v_snapshot jsonb;
  v_history jsonb := '[]'::jsonb;
begin
  if p_worker_entry_id is null then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select e.* into v_entry from public.direct_entries e where e.entry_id = p_worker_entry_id;
  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'WORKER_ENTRY_NOT_FOUND' using errcode = '22023';
  end if;

  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_manage := coalesce((v_scope->>'can_manage_payroll')::boolean, false);
  v_acct_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')), array[]::text[]);

  if not v_can_manage and not (v_entry.project_id = any(v_acct_ids)) then
    raise exception 'PAYROLL_MODE_SWITCH_FORBIDDEN' using errcode = '42501';
  end if;

  v_snapshot := public.workday_payroll__internal_build_mode_switch_snapshot(v_entry.entry_id);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'transition_id', t.transition_id,
        'from_mode', t.from_mode,
        'to_mode', t.to_mode,
        'effective_from_date', t.effective_from_date::text,
        'reason_note', t.reason_note,
        'status_snapshot_json', t.status_snapshot_json,
        'changed_by_app_user_id', t.changed_by_app_user_id,
        'changed_by_name', public.project_hub__internal_resolve_display_name(t.changed_by_app_user_id, null),
        'created_at', public.project_hub__internal_iso_utc(t.created_at)
      )
      order by t.created_at desc
    ),
    '[]'::jsonb
  )
    into v_history
    from (
      select *
        from public.worker_payroll_mode_transitions
       where worker_entry_id = v_entry.entry_id
       order by created_at desc
       limit 10
    ) t;

  return pg_catalog.jsonb_build_object(
    'snapshot', v_snapshot,
    'recent_transitions', v_history
  );
end;
$function$;

revoke all on function public.worker_payroll_mode_get_switch_snapshot_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_payroll_mode_get_switch_snapshot_v1(text, uuid, uuid)
  to service_role;

-- 7. public.worker_payroll_mode_switch_v1 (Accountant/Finance/BoD/Admin ONLY — PM FORBIDDEN!)
create or replace function public.worker_payroll_mode_switch_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_worker_entry_id uuid,
  p_to_mode text,
  p_effective_from_date date,
  p_reason_note text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_to_mode text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_to_mode, '')));
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason_note, '')), '');
  v_entry public.direct_entries%rowtype;
  v_scope jsonb;
  v_can_manage boolean := false;
  v_acct_ids text[] := array[]::text[];
  v_snapshot jsonb;
  v_trans public.worker_payroll_mode_transitions%rowtype;
begin
  if p_worker_entry_id is null
     or v_to_mode not in ('MONTHLY_ADVANCE', 'WEEKLY_PAYROLL')
     or p_effective_from_date is null
     or v_reason is null
     or pg_catalog.length(v_reason) not between 3 and 500
     or v_reason ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_worker_entry_id
     and e.deleted_at is null
     and e.voided_at is null
   for update;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'WORKER_ENTRY_NOT_FOUND' using errcode = '22023';
  end if;

  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_manage := coalesce((v_scope->>'can_manage_payroll')::boolean, false);
  v_acct_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')), array[]::text[]);

  if not v_can_manage and not (v_entry.project_id = any(v_acct_ids)) then
    raise exception 'PAYROLL_MODE_SWITCH_FORBIDDEN' using errcode = '42501';
  end if;

  if v_entry.payroll_mode = v_to_mode then
    raise exception 'PAYROLL_MODE_ALREADY_TARGET' using errcode = '22023';
  end if;

  v_snapshot := public.workday_payroll__internal_build_mode_switch_snapshot(v_entry.entry_id);

  if coalesce((v_snapshot->>'open_salary_advances_count')::integer, 0) > 0 then
    raise exception 'PAYROLL_MODE_SWITCH_BLOCKED_OPEN_ADVANCE' using errcode = 'PT409';
  end if;

  if coalesce((v_snapshot->>'open_weekly_nominations_count')::integer, 0) > 0 then
    raise exception 'PAYROLL_MODE_SWITCH_BLOCKED_OPEN_WEEKLY_NOMINATION' using errcode = 'PT409';
  end if;

  insert into public.worker_payroll_mode_transitions (
    worker_entry_id,
    project_id,
    from_mode,
    to_mode,
    effective_from_date,
    reason_note,
    status_snapshot_json,
    changed_by_app_user_id,
    created_at
  )
  values (
    v_entry.entry_id,
    v_entry.project_id,
    v_entry.payroll_mode,
    v_to_mode,
    p_effective_from_date,
    v_reason,
    v_snapshot,
    p_app_user_id,
    v_now
  )
  returning * into v_trans;

  update public.direct_entries
     set payroll_mode = v_to_mode,
         payroll_mode_effective_from = p_effective_from_date,
         payroll_mode_updated_at = v_now,
         payroll_mode_updated_by = p_app_user_id,
         version = version + 1
   where entry_id = v_entry.entry_id
   returning * into v_entry;

  return pg_catalog.jsonb_build_object(
    'transition', pg_catalog.jsonb_build_object(
      'transition_id', v_trans.transition_id,
      'worker_entry_id', v_trans.worker_entry_id,
      'project_id', v_trans.project_id,
      'from_mode', v_trans.from_mode,
      'to_mode', v_trans.to_mode,
      'effective_from_date', v_trans.effective_from_date::text,
      'reason_note', v_trans.reason_note,
      'status_snapshot_json', v_trans.status_snapshot_json,
      'changed_by_app_user_id', v_trans.changed_by_app_user_id,
      'changed_by_name', public.project_hub__internal_resolve_display_name(v_trans.changed_by_app_user_id, null),
      'created_at', public.project_hub__internal_iso_utc(v_trans.created_at)
    ),
    'worker_entry', pg_catalog.jsonb_build_object(
      'worker_entry_id', v_entry.entry_id,
      'project_id', v_entry.project_id,
      'payroll_mode', v_entry.payroll_mode,
      'payroll_mode_effective_from', v_entry.payroll_mode_effective_from::text,
      'payroll_mode_updated_at', public.project_hub__internal_iso_utc(v_entry.payroll_mode_updated_at),
      'payroll_mode_updated_by', v_entry.payroll_mode_updated_by
    )
  );
end;
$function$;

revoke all on function public.worker_payroll_mode_switch_v1(text, uuid, uuid, text, date, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_payroll_mode_switch_v1(text, uuid, uuid, text, date, text)
  to service_role;

-- 8. public.worker_payroll_mode_list_transitions_v1
create or replace function public.worker_payroll_mode_list_transitions_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_id text default null,
  p_worker_entry_id uuid default null,
  p_limit integer default 50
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
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
  v_items jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);

  if v_proj is not null and not v_can_all and not (v_proj = any(v_allowed)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'transition_id', q.transition_id,
        'worker_entry_id', q.worker_entry_id,
        'employee_code', q.employee_code,
        'worker_code', q.worker_code,
        'display_name', q.display_name,
        'project_id', q.project_id,
        'project_name', q.project_name,
        'from_mode', q.from_mode,
        'to_mode', q.to_mode,
        'effective_from_date', q.effective_from_date::text,
        'reason_note', q.reason_note,
        'status_snapshot_json', q.status_snapshot_json,
        'changed_by_app_user_id', q.changed_by_app_user_id,
        'changed_by_name', q.changed_by_name,
        'created_at', public.project_hub__internal_iso_utc(q.created_at)
      )
      order by q.created_at desc, q.transition_id desc
    ),
    '[]'::jsonb
  )
    into v_items
    from (
      select t.transition_id,
             t.worker_entry_id,
             e.employee_code,
             wp.worker_code,
             public.salary_advance__internal_worker_display_name(e.worker_details) as display_name,
             t.project_id,
             prj.display_name as project_name,
             t.from_mode,
             t.to_mode,
             t.effective_from_date,
             t.reason_note,
             t.status_snapshot_json,
             t.changed_by_app_user_id,
             public.project_hub__internal_resolve_display_name(t.changed_by_app_user_id, null) as changed_by_name,
             t.created_at
        from public.worker_payroll_mode_transitions t
        join public.direct_entries e on e.entry_id = t.worker_entry_id
        join public.direct_entry_projects prj on prj.project_id = t.project_id
        left join public.worker_profiles wp on wp.worker_id = e.worker_id
       where (v_can_all or t.project_id = any(v_allowed))
         and (v_proj is null or t.project_id = v_proj)
         and (p_worker_entry_id is null or t.worker_entry_id = p_worker_entry_id)
       order by t.created_at desc, t.transition_id desc
       limit v_limit
    ) q;

  return pg_catalog.jsonb_build_object('transitions', v_items);
end;
$function$;

revoke all on function public.worker_payroll_mode_list_transitions_v1(text, uuid, text, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_payroll_mode_list_transitions_v1(text, uuid, text, uuid, integer)
  to service_role;

-- 9. public.workday_payroll_add_payment_evidence_v1
-- Supports:
--   - DISBURSEMENT_BILL (multi-image UNC, allowed even AFTER PAID, INTERNAL_ONLY)
--   - PM_GROUP_SHEET (1-N shared signature sheet, INTERNAL_ONLY)
--   - PM_INDIVIDUAL_PROOF (1-1 individual proof, WORKER_VISIBLE)
create or replace function public.workday_payroll_add_payment_evidence_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_payslip_batch_id uuid,
  p_evidence_role text,
  p_r2_object_key text,
  p_file_name text,
  p_mime_type text,
  p_byte_size integer,
  p_sha256 text default null,
  p_note text default null,
  p_payslip_row_ids uuid[] default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_role text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_evidence_role, '')));
  v_r2 text := nullif(pg_catalog.btrim(coalesce(p_r2_object_key, '')), '');
  v_name text := nullif(pg_catalog.btrim(coalesce(p_file_name, '')), '');
  v_mime text := nullif(pg_catalog.btrim(coalesce(p_mime_type, '')), '');
  v_sha text := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_sha256, ''))), '');
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_batch public.project_payroll_payslip_batches%rowtype;
  v_scope jsonb;
  v_can_manage boolean := false;
  v_acct_ids text[] := array[]::text[];
  v_pm_ids text[] := array[]::text[];
  v_visibility text;
  v_distinct_rows uuid[] := array[]::uuid[];
  v_valid_row_cnt integer := 0;
  v_ev public.project_payroll_payment_evidences%rowtype;
begin
  if p_payslip_batch_id is null
     or v_role not in ('DISBURSEMENT_BILL', 'PM_GROUP_SHEET', 'PM_INDIVIDUAL_PROOF')
     or v_r2 is null or pg_catalog.length(v_r2) not between 3 and 512
     or v_name is null or pg_catalog.length(v_name) not between 1 and 255
     or v_mime is null or pg_catalog.length(v_mime) not between 3 and 128
     or coalesce(p_byte_size, 0) not between 1 and 52428800
     or (v_sha is not null and v_sha !~ '^[0-9a-f]{64}$')
     or (v_note is not null and pg_catalog.length(v_note) > 1000) then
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

  if v_batch.is_stale or v_batch.status not in ('PUBLISHED', 'PAID') then
    raise exception 'WORKDAY_PAYSLIP_NOT_PUBLISHED' using errcode = 'PT409';
  end if;

  if v_role = 'DISBURSEMENT_BILL' then
    perform public.workday_payroll__internal_assert_payslip_disburser(
      p_auth_subject, p_app_user_id, v_batch.project_id
    );
    v_visibility := 'INTERNAL_ONLY';
  else
    v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    v_can_manage := coalesce((v_scope->>'can_manage_payroll')::boolean, false);
    v_acct_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')), array[]::text[]);
    v_pm_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'managed_project_ids')), array[]::text[]);

    if not v_can_manage
       and not (v_batch.project_id = any(v_acct_ids))
       and not (v_batch.project_id = any(v_pm_ids)) then
      raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
    end if;

    select coalesce(pg_catalog.array_agg(distinct x order by x), array[]::uuid[])
      into v_distinct_rows
      from pg_catalog.unnest(coalesce(p_payslip_row_ids, array[]::uuid[])) as x
     where x is not null;

    if v_role = 'PM_INDIVIDUAL_PROOF' then
      if coalesce(pg_catalog.array_length(v_distinct_rows, 1), 0) <> 1 then
        raise exception 'WORKDAY_INDIVIDUAL_PROOF_SINGLE_ROW_ONLY' using errcode = '22023';
      end if;
      v_visibility := 'WORKER_VISIBLE';
    else
      -- PM_GROUP_SHEET: 1..N rows, ALWAYS INTERNAL_ONLY
      if coalesce(pg_catalog.array_length(v_distinct_rows, 1), 0) < 1 then
        raise exception 'WORKDAY_EVIDENCE_ROWS_REQUIRED' using errcode = '22023';
      end if;
      v_visibility := 'INTERNAL_ONLY';
    end if;

    select pg_catalog.count(*)::integer
      into v_valid_row_cnt
      from public.project_payroll_payslip_rows r
     where r.payslip_batch_id = v_batch.payslip_batch_id
       and r.payslip_row_id = any(v_distinct_rows)
       and not r.is_stale
       and r.payout_channel = 'PM_HANDOVER';

    if v_valid_row_cnt <> pg_catalog.array_length(v_distinct_rows, 1) then
      raise exception 'WORKDAY_EVIDENCE_ROW_INVALID' using errcode = '22023';
    end if;
  end if;

  insert into public.project_payroll_payment_evidences (
    payslip_batch_id,
    project_id,
    evidence_role,
    visibility,
    r2_object_key,
    file_name,
    mime_type,
    byte_size,
    sha256,
    note,
    uploaded_by_app_user_id,
    created_at
  )
  values (
    v_batch.payslip_batch_id,
    v_batch.project_id,
    v_role,
    v_visibility,
    v_r2,
    v_name,
    v_mime,
    p_byte_size,
    v_sha,
    v_note,
    p_app_user_id,
    v_now
  )
  returning * into v_ev;

  if v_role in ('PM_GROUP_SHEET', 'PM_INDIVIDUAL_PROOF') then
    insert into public.project_payroll_payment_evidence_rows (evidence_id, payslip_row_id, created_at)
    select v_ev.evidence_id, x, v_now
      from pg_catalog.unnest(v_distinct_rows) as x;

    update public.project_payroll_payslip_rows
       set pm_proof_status = 'PENDING_REVIEW',
           updated_at = v_now
     where payslip_batch_id = v_batch.payslip_batch_id
       and payslip_row_id = any(v_distinct_rows)
       and pm_proof_status in ('PENDING_PROOF', 'NEEDS_REUPLOAD');
  elsif v_role = 'DISBURSEMENT_BILL' and v_batch.payment_evidence_r2_key is null then
    -- Mirror first supplemental bill into legacy single-evidence batch columns for backward compat
    update public.project_payroll_payslip_batches
       set payment_evidence_r2_key = v_r2,
           payment_evidence_file_name = v_name,
           payment_evidence_mime_type = v_mime,
           payment_evidence_byte_size = p_byte_size,
           payment_evidence_sha256 = v_sha,
           updated_at = v_now
     where payslip_batch_id = v_batch.payslip_batch_id;
  end if;

  return pg_catalog.jsonb_build_object(
    'evidence', pg_catalog.jsonb_build_object(
      'evidence_id', v_ev.evidence_id,
      'payslip_batch_id', v_ev.payslip_batch_id,
      'project_id', v_ev.project_id,
      'evidence_role', v_ev.evidence_role,
      'visibility', v_ev.visibility,
      'file_name', v_ev.file_name,
      'mime_type', v_ev.mime_type,
      'byte_size', v_ev.byte_size,
      'sha256', v_ev.sha256,
      'note', v_ev.note,
      'uploaded_by_app_user_id', v_ev.uploaded_by_app_user_id,
      'uploaded_by_name', public.project_hub__internal_resolve_display_name(v_ev.uploaded_by_app_user_id, null),
      'created_at', public.project_hub__internal_iso_utc(v_ev.created_at)
    ),
    'linked_row_ids', pg_catalog.to_jsonb(v_distinct_rows),
    'batch_proof_progress', public.workday_payroll__internal_batch_proof_progress(v_batch.payslip_batch_id)
  );
end;
$function$;

revoke all on function public.workday_payroll_add_payment_evidence_v1(
  text, uuid, uuid, text, text, text, text, integer, text, text, uuid[]
) from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_add_payment_evidence_v1(
  text, uuid, uuid, text, text, text, text, integer, text, text, uuid[]
) to service_role;

-- 10. public.workday_payroll_list_payment_evidences_v1
create or replace function public.workday_payroll_list_payment_evidences_v1(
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
  v_allowed text[] := array[]::text[];
  v_acct_ids text[] := array[]::text[];
  v_batch public.project_payroll_payslip_batches%rowtype;
  v_can_see_bills boolean := false;
  v_evidences jsonb := '[]'::jsonb;
begin
  if p_payslip_batch_id is null then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_can_manage := coalesce((v_scope->>'can_manage_payroll')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);
  v_acct_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')), array[]::text[]);

  select b.* into v_batch from public.project_payroll_payslip_batches b where b.payslip_batch_id = p_payslip_batch_id;
  if not found then
    raise exception 'WORKDAY_PAYSLIP_BATCH_NOT_FOUND' using errcode = '22023';
  end if;

  if not v_can_all and not (v_batch.project_id = any(v_allowed)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  v_can_see_bills := v_can_all or v_can_manage or (v_batch.project_id = any(v_acct_ids));

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'evidence_id', ev.evidence_id,
        'payslip_batch_id', ev.payslip_batch_id,
        'project_id', ev.project_id,
        'evidence_role', ev.evidence_role,
        'visibility', ev.visibility,
        'file_name', ev.file_name,
        'mime_type', ev.mime_type,
        'byte_size', ev.byte_size,
        'sha256', ev.sha256,
        'note', ev.note,
        'uploaded_by_app_user_id', ev.uploaded_by_app_user_id,
        'uploaded_by_name', public.project_hub__internal_resolve_display_name(ev.uploaded_by_app_user_id, null),
        'created_at', public.project_hub__internal_iso_utc(ev.created_at),
        'linked_rows', coalesce((
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'payslip_row_id', r.payslip_row_id,
              'worker_name_raw', r.worker_name_raw,
              'employee_code_raw', r.employee_code_raw,
              'net_pay_vnd', r.net_pay_vnd::text,
              'pm_proof_status', r.pm_proof_status,
              'pm_proof_review_note', r.pm_proof_review_note
            )
            order by r.row_index asc
          )
            from public.project_payroll_payment_evidence_rows er
            join public.project_payroll_payslip_rows r on r.payslip_row_id = er.payslip_row_id
           where er.evidence_id = ev.evidence_id
        ), '[]'::jsonb)
      )
      order by
        case ev.evidence_role
          when 'DISBURSEMENT_BILL' then 1
          when 'PM_GROUP_SHEET' then 2
          else 3
        end asc,
        ev.created_at desc
    ),
    '[]'::jsonb
  )
    into v_evidences
    from public.project_payroll_payment_evidences ev
   where ev.payslip_batch_id = v_batch.payslip_batch_id
     and ev.deleted_at is null
     and (v_can_see_bills or ev.evidence_role <> 'DISBURSEMENT_BILL');

  return pg_catalog.jsonb_build_object(
    'payslip_batch_id', v_batch.payslip_batch_id,
    'project_id', v_batch.project_id,
    'batch_proof_progress', public.workday_payroll__internal_batch_proof_progress(v_batch.payslip_batch_id),
    'evidences', v_evidences
  );
end;
$function$;

revoke all on function public.workday_payroll_list_payment_evidences_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_list_payment_evidences_v1(text, uuid, uuid)
  to service_role;

-- 11. public.workday_payroll_get_payment_evidence_context_v1
-- Resolves R2 storage_key for authorized internal actors OR worker actor (ONLY WORKER_VISIBLE PM_INDIVIDUAL_PROOF!)
create or replace function public.workday_payroll_get_payment_evidence_context_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_evidence_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_ev public.project_payroll_payment_evidences%rowtype;
  v_scope jsonb;
  v_can_all boolean := false;
  v_can_manage boolean := false;
  v_acct_ids text[] := array[]::text[];
  v_pm_ids text[] := array[]::text[];
  v_wa public.worker_accounts%rowtype;
  v_worker_id uuid;
begin
  if p_evidence_id is null then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select ev.*
    into v_ev
    from public.project_payroll_payment_evidences ev
   where ev.evidence_id = p_evidence_id
     and ev.deleted_at is null;

  if p_app_user_id is not null then
    v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    if not found then
      raise exception 'WORKDAY_EVIDENCE_NOT_FOUND' using errcode = '22023';
    end if;
    v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
    v_can_manage := coalesce((v_scope->>'can_manage_payroll')::boolean, false);
    v_acct_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')), array[]::text[]);
    v_pm_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'managed_project_ids')), array[]::text[]);

    if v_ev.evidence_role = 'DISBURSEMENT_BILL' then
      if not v_can_all and not v_can_manage and not (v_ev.project_id = any(v_acct_ids)) then
        raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
      end if;
    else
      if not v_can_all and not v_can_manage
         and not (v_ev.project_id = any(v_acct_ids))
         and not (v_ev.project_id = any(v_pm_ids)) then
        raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
      end if;
    end if;
  else
    -- Worker portal download path: STRICTLY PM_INDIVIDUAL_PROOF + WORKER_VISIBLE + own row!
    v_wa := public.worker_portal__internal_assert_worker_actor(p_auth_subject);
    v_worker_id := public.worker_portal__internal_resolve_worker_id(v_wa);

    if not found
       or v_worker_id is null
       or v_ev.visibility <> 'WORKER_VISIBLE'
       or v_ev.evidence_role <> 'PM_INDIVIDUAL_PROOF' then
      raise exception 'WORKER_PORTAL_FORBIDDEN' using errcode = '42501';
    end if;

    if not exists (
      select 1
        from public.project_payroll_payment_evidence_rows er
        join public.project_payroll_payslip_rows r on r.payslip_row_id = er.payslip_row_id
        join public.project_payroll_payslip_batches b on b.payslip_batch_id = r.payslip_batch_id
        join public.worker_account_entry_links l on l.worker_account_id = v_wa.worker_account_id
        join public.direct_entries e on e.entry_id = l.entry_id and e.deleted_at is null and e.voided_at is null
       where er.evidence_id = v_ev.evidence_id
         and l.link_state = 'VERIFIED'
         and e.project_id = r.project_id
         and r.resolved_worker_id = v_worker_id
         and not r.is_stale
         and not b.is_stale
         and b.status in ('PUBLISHED', 'PAID')
    ) then
      raise exception 'WORKER_PORTAL_FORBIDDEN' using errcode = '42501';
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'evidence_id', v_ev.evidence_id,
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

revoke all on function public.workday_payroll_get_payment_evidence_context_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_get_payment_evidence_context_v1(text, uuid, uuid)
  to service_role;

-- 12. public.workday_payroll_review_pm_proof_v1 (Accountant/Finance/BoD/Admin ONLY — PM FORBIDDEN!)
-- Supports approving 1 row, multiple rows, or all rows on a group sheet (p_evidence_id) in 1 click,
-- or rejecting with NEEDS_REUPLOAD + mandatory reason note.
create or replace function public.workday_payroll_review_pm_proof_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_payslip_batch_id uuid,
  p_decision text,
  p_payslip_row_ids uuid[] default null,
  p_evidence_id uuid default null,
  p_review_note text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_decision text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_decision, '')));
  v_note text := nullif(pg_catalog.btrim(coalesce(p_review_note, '')), '');
  v_batch public.project_payroll_payslip_batches%rowtype;
  v_ev public.project_payroll_payment_evidences%rowtype;
  v_target_rows uuid[] := array[]::uuid[];
  v_valid_cnt integer := 0;
  v_missing_proof_cnt integer := 0;
  v_new_status text;
  v_updated_cnt integer := 0;
begin
  if p_payslip_batch_id is null or v_decision not in ('APPROVE', 'NEEDS_REUPLOAD') then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_decision = 'NEEDS_REUPLOAD' and (v_note is null or pg_catalog.length(v_note) not between 3 and 500) then
    raise exception 'WORKDAY_REVIEW_NOTE_REQUIRED' using errcode = '22023';
  end if;
  if v_note is not null and pg_catalog.length(v_note) > 500 then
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

  -- Strictly Project Accountant in scope / Finance / BoD / Admin ONLY — PM FORBIDDEN
  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_batch.project_id
  );

  if p_evidence_id is not null then
    select ev.*
      into v_ev
      from public.project_payroll_payment_evidences ev
     where ev.evidence_id = p_evidence_id
       and ev.payslip_batch_id = v_batch.payslip_batch_id
       and ev.deleted_at is null
       and ev.evidence_role in ('PM_GROUP_SHEET', 'PM_INDIVIDUAL_PROOF');

    if not found then
      raise exception 'WORKDAY_EVIDENCE_NOT_FOUND' using errcode = '22023';
    end if;

    select coalesce(pg_catalog.array_agg(distinct er.payslip_row_id order by er.payslip_row_id), array[]::uuid[])
      into v_target_rows
      from public.project_payroll_payment_evidence_rows er
     where er.evidence_id = v_ev.evidence_id
       and (
         p_payslip_row_ids is null
         or coalesce(pg_catalog.array_length(p_payslip_row_ids, 1), 0) = 0
         or er.payslip_row_id = any(p_payslip_row_ids)
       );
  else
    select coalesce(pg_catalog.array_agg(distinct x order by x), array[]::uuid[])
      into v_target_rows
      from pg_catalog.unnest(coalesce(p_payslip_row_ids, array[]::uuid[])) as x
     where x is not null;
  end if;

  if coalesce(pg_catalog.array_length(v_target_rows, 1), 0) < 1 then
    raise exception 'WORKDAY_EVIDENCE_ROWS_REQUIRED' using errcode = '22023';
  end if;

  select pg_catalog.count(*)::integer
    into v_valid_cnt
    from public.project_payroll_payslip_rows r
   where r.payslip_batch_id = v_batch.payslip_batch_id
     and r.payslip_row_id = any(v_target_rows)
     and not r.is_stale
     and r.payout_channel = 'PM_HANDOVER';

  if v_valid_cnt <> pg_catalog.array_length(v_target_rows, 1) then
    raise exception 'WORKDAY_EVIDENCE_ROW_INVALID' using errcode = '22023';
  end if;

  if v_decision = 'APPROVE' then
    select pg_catalog.count(*)::integer
      into v_missing_proof_cnt
      from public.project_payroll_payslip_rows r
     where r.payslip_batch_id = v_batch.payslip_batch_id
       and r.payslip_row_id = any(v_target_rows)
       and not exists (
         select 1
           from public.project_payroll_payment_evidence_rows er
           join public.project_payroll_payment_evidences ev
             on ev.evidence_id = er.evidence_id
            and ev.deleted_at is null
            and ev.evidence_role in ('PM_GROUP_SHEET', 'PM_INDIVIDUAL_PROOF')
          where er.payslip_row_id = r.payslip_row_id
       );

    if v_missing_proof_cnt > 0 then
      raise exception 'WORKDAY_PM_PROOF_NOT_UPLOADED' using errcode = 'PT409';
    end if;
    v_new_status := 'REVIEWED';
  else
    v_new_status := 'NEEDS_REUPLOAD';
  end if;

  update public.project_payroll_payslip_rows
     set pm_proof_status = v_new_status,
         pm_proof_reviewed_at = v_now,
         pm_proof_reviewed_by = p_app_user_id,
         pm_proof_review_note = v_note,
         updated_at = v_now
   where payslip_batch_id = v_batch.payslip_batch_id
     and payslip_row_id = any(v_target_rows);
  get diagnostics v_updated_cnt = row_count;

  return pg_catalog.jsonb_build_object(
    'payslip_batch_id', v_batch.payslip_batch_id,
    'decision', v_decision,
    'pm_proof_status', v_new_status,
    'updated_row_ids', pg_catalog.to_jsonb(v_target_rows),
    'updated_count', coalesce(v_updated_cnt, 0),
    'batch_proof_progress', public.workday_payroll__internal_batch_proof_progress(v_batch.payslip_batch_id)
  );
end;
$function$;

revoke all on function public.workday_payroll_review_pm_proof_v1(
  text, uuid, uuid, text, uuid[], uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_review_pm_proof_v1(
  text, uuid, uuid, text, uuid[], uuid, text
) to service_role;

-- =============================================================================
-- SECTION 9: Owner Alignment ($owner_align$) & Fail-Closed $postcheck$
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
    raise exception 'MIGRATION_422_OWNER_LOOKUP_FAILED';
  end if;

  if not pg_catalog.pg_has_role(current_user, v_owner_oid, 'SET') then
    return;
  end if;

  for v_obj in
    select tbl
      from pg_catalog.unnest(array[
        'worker_payroll_mode_transitions',
        'project_weekly_payroll_nominations',
        'project_weekly_payroll_nomination_rows',
        'project_payroll_payment_evidences',
        'project_payroll_payment_evidence_rows'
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

  if exists (
    select 1
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = 'weekly_payroll_nomination_code_seq'
       and c.relowner is distinct from v_owner_oid
  ) then
    execute pg_catalog.format('alter sequence public.weekly_payroll_nomination_code_seq owner to %I', v_owner);
  end if;

  for v_obj in
    select p.oid::regprocedure as sig
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proowner is distinct from v_owner_oid
       and p.proname in (
         'workday_payroll__internal_guard_mode_transition_immutable',
         'workday_payroll__internal_sync_nomination_row_active',
         'workday_payroll__internal_entry_weekly_activity',
         'workday_payroll__internal_eval_weekly_candidate',
         'workday_payroll__internal_build_mode_switch_snapshot',
         'workday_payroll__internal_batch_proof_progress',
         'workday_payroll__internal_payslip_batch_json',
         'salary_advance_list_project_workers',
         'salary_advance_create_request',
         'workday_payroll_get_payslip_batch_v1',
         'workday_payroll_publish_payslip_batch_v1',
         'workday_payroll_reject_payslip_batch_v1',
         'workday_payroll_mark_payslip_batch_paid_v1',
         'worker_portal_list_payslips_v1',
         'workday_payroll_list_weekly_candidates_v1',
         'workday_payroll_submit_weekly_nomination_v1',
         'workday_payroll_list_weekly_nominations_v1',
         'workday_payroll_return_weekly_nomination_v1',
         'workday_payroll_create_weekly_payslip_batch_v1',
         'worker_payroll_mode_get_switch_snapshot_v1',
         'worker_payroll_mode_switch_v1',
         'worker_payroll_mode_list_transitions_v1',
         'workday_payroll_add_payment_evidence_v1',
         'workday_payroll_list_payment_evidences_v1',
         'workday_payroll_get_payment_evidence_context_v1',
         'workday_payroll_review_pm_proof_v1'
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
    'worker_payroll_mode_transitions',
    'project_weekly_payroll_nominations',
    'project_weekly_payroll_nomination_rows',
    'project_payroll_payment_evidences',
    'project_payroll_payment_evidence_rows'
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
      raise exception 'MIGRATION_422_RLS_POSTCHECK_FAILED: %', v_tbl;
    end if;

    if pg_catalog.has_table_privilege('public', ('public.' || v_tbl)::regclass, 'SELECT')
       or pg_catalog.has_table_privilege('anon', ('public.' || v_tbl)::regclass, 'SELECT')
       or pg_catalog.has_table_privilege('authenticated', ('public.' || v_tbl)::regclass, 'SELECT')
       or pg_catalog.has_table_privilege('service_role', ('public.' || v_tbl)::regclass, 'SELECT') then
      raise exception 'MIGRATION_422_TABLE_ACL_POSTCHECK_FAILED: %', v_tbl;
    end if;
  end loop;

  if not exists (
    select 1
      from pg_catalog.pg_constraint con
     where con.conrelid = 'public.project_payroll_payment_evidences'::pg_catalog.regclass
       and con.conname = 'project_payroll_payment_evidences_pii_guard_chk'
       and con.contype = 'c'
  ) then
    raise exception 'MIGRATION_422_PII_CONSTRAINT_POSTCHECK_FAILED';
  end if;

  foreach v_fn in array array[
    'workday_payroll__internal_guard_mode_transition_immutable()',
    'workday_payroll__internal_sync_nomination_row_active()',
    'workday_payroll__internal_entry_weekly_activity(uuid)',
    'workday_payroll__internal_eval_weekly_candidate(uuid,uuid,date)',
    'workday_payroll__internal_build_mode_switch_snapshot(uuid)',
    'workday_payroll__internal_batch_proof_progress(uuid)'
  ]
  loop
    select exists (
      select 1
        from pg_catalog.unnest(array['public', 'anon', 'authenticated', 'service_role']) as r
       where pg_catalog.has_function_privilege(r, ('public.' || v_fn)::regprocedure, 'EXECUTE')
    ) into v_has_grant;

    if v_has_grant then
      raise exception 'MIGRATION_422_INTERNAL_GRANT_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;

  foreach v_fn in array array[
    'workday_payroll_list_weekly_candidates_v1(text,uuid,text,uuid,text)',
    'workday_payroll_submit_weekly_nomination_v1(text,uuid,text,uuid,boolean,jsonb,jsonb,text)',
    'workday_payroll_list_weekly_nominations_v1(text,uuid,text,uuid,uuid,text)',
    'workday_payroll_return_weekly_nomination_v1(text,uuid,uuid,text)',
    'workday_payroll_create_weekly_payslip_batch_v1(text,uuid,text,uuid,uuid,text,text,text,text,bigint,jsonb)',
    'worker_payroll_mode_get_switch_snapshot_v1(text,uuid,uuid)',
    'worker_payroll_mode_switch_v1(text,uuid,uuid,text,date,text)',
    'worker_payroll_mode_list_transitions_v1(text,uuid,text,uuid,integer)',
    'workday_payroll_add_payment_evidence_v1(text,uuid,uuid,text,text,text,text,integer,text,text,uuid[])',
    'workday_payroll_list_payment_evidences_v1(text,uuid,uuid)',
    'workday_payroll_get_payment_evidence_context_v1(text,uuid,uuid)',
    'workday_payroll_review_pm_proof_v1(text,uuid,uuid,text,uuid[],uuid,text)'
  ]
  loop
    select p.prosecdef
      into v_secdef
      from pg_catalog.pg_proc p
     where p.oid = ('public.' || v_fn)::regprocedure;

    if not coalesce(v_secdef, false) then
      raise exception 'MIGRATION_422_RPC_SECDEF_POSTCHECK_FAILED: %', v_fn;
    end if;

    select exists (
      select 1
        from pg_catalog.unnest(array['public', 'anon', 'authenticated']) as r
       where pg_catalog.has_function_privilege(r, ('public.' || v_fn)::regprocedure, 'EXECUTE')
    ) into v_has_grant;

    v_has_svc_grant := pg_catalog.has_function_privilege('service_role', ('public.' || v_fn)::regprocedure, 'EXECUTE');

    if v_has_grant or not v_has_svc_grant then
      raise exception 'MIGRATION_422_RPC_ACL_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;
end;
$postcheck$;

commit;
