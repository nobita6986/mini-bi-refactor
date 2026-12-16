-- =============================================================================
-- Migration #359: Automated Telesale KPI Engine (Phase 1 — Master Plan §3.2)
-- =============================================================================
-- Implements end-to-end automated KPI evaluation for CRM Telesale operators
-- (crm_agent_dispatch_weights.is_telesale = true) aligned with:
--   - HRPartner Digital Transformation Master Plan §3.2 (4-Step Rollout)
--   - KPI Sale 2026 Policy (6 work criteria / 100pt + daily hire bonus +
--     labor KPI commission tiers + monthly/quarterly/annual work KPI bonus +
--     3-month LCB level progression + 13th-month salary LCB*K*N + serious
--     violation forfeiture clauses a/b/c/d).
--
-- Tables (ALL Group B: ENABLE + FORCE RLS, 0 client policies, 0 table grants):
--   1. public.kpi_telesale_policy_versions
--   2. public.kpi_employee_compensation_profiles
--   3. public.crm_post_hire_care_tasks
--   4. public.crm_daily_interview_confirmations
--   5. public.kpi_telesale_adjustments
--   6. public.kpi_telesale_daily_snapshots
--   7. public.kpi_telesale_monthly_snapshots
--
-- Strict LF, append-only forward migration, zero PGRST203 overloads,
-- zero breaking changes to mobile satellite routes.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Extend crm_notifications.kind for post-hire at-risk QLDA alert & KPI reminder
-- -----------------------------------------------------------------------------
alter table public.crm_notifications
  drop constraint if exists crm_notifications_kind_chk;

alter table public.crm_notifications
  add constraint crm_notifications_kind_chk check (
    kind in (
      'PROJECT_APPOINTMENT',
      'ATTRIBUTION_DISPUTE_OPENED',
      'ATTRIBUTION_DISPUTE_RESOLVED',
      'PROJECT_HANDOFF',
      'PROJECT_HANDOFF_REJECTED',
      'INTAKE_MISMATCH_ALERT',
      'POST_HIRE_AT_RISK_ALERT',
      'KPI_REMINDER'
    )
  );

-- -----------------------------------------------------------------------------
-- 2. Group B Tables (FORCE RLS, 0 client policies)
-- -----------------------------------------------------------------------------

-- 2.1 Versioned Telesale KPI Policy (Rule-Driven, configurable without code changes)
create table if not exists public.kpi_telesale_policy_versions (
  policy_version_id uuid primary key default gen_random_uuid(),
  version integer not null unique
    constraint kpi_telesale_policy_version_chk check (version >= 1),
  is_active boolean not null default true,
  rollout_stage text not null default 'SHADOW_TRIAL'
    constraint kpi_telesale_policy_rollout_stage_chk check (
      rollout_stage in ('SHADOW_TRIAL', 'PARALLEL_PAYROLL', 'SEMI_AUTO_LOCK', 'FULL_AUTO_PAYROLL')
    ),
  lead_handling_mode text not null default 'PROPORTIONAL'
    constraint kpi_telesale_policy_lead_mode_chk check (
      lead_handling_mode in ('PROPORTIONAL', 'ALL_OR_NOTHING')
    ),
  labor_tier_calc_mode text not null default 'FLAT_ALL'
    constraint kpi_telesale_policy_labor_mode_chk check (
      labor_tier_calc_mode in ('FLAT_ALL', 'PROGRESSIVE')
    ),
  interview_confirm_deadline_vn time not null default '21:00:00',
  attendance_checkin_deadline_vn time not null default '07:45:00',
  attendance_checkout_min_vn time not null default '16:45:00',
  default_min_workdays_for_kpi integer not null default 10
    constraint kpi_telesale_policy_min_workdays_chk check (default_min_workdays_for_kpi between 1 and 31),
  standard_monthly_workdays integer not null default 26
    constraint kpi_telesale_policy_std_workdays_chk check (standard_monthly_workdays between 20 and 31),
  discipline_penalty_per_incident numeric(6, 2) not null default 5.00
    constraint kpi_telesale_policy_penalty_chk check (discipline_penalty_per_incident >= 0 and discipline_penalty_per_incident <= 100),
  weights_json jsonb not null
    constraint kpi_telesale_policy_weights_chk check (pg_catalog.jsonb_typeof(weights_json) = 'object'),
  conversion_rate_tiers_json jsonb not null
    constraint kpi_telesale_policy_conv_tiers_chk check (pg_catalog.jsonb_typeof(conversion_rate_tiers_json) = 'array'),
  daily_hire_bonus_tiers_json jsonb not null
    constraint kpi_telesale_policy_daily_tiers_chk check (pg_catalog.jsonb_typeof(daily_hire_bonus_tiers_json) = 'array'),
  labor_commission_tiers_json jsonb not null
    constraint kpi_telesale_policy_labor_tiers_chk check (pg_catalog.jsonb_typeof(labor_commission_tiers_json) = 'array'),
  work_kpi_grade_tiers_json jsonb not null
    constraint kpi_telesale_policy_grade_tiers_chk check (pg_catalog.jsonb_typeof(work_kpi_grade_tiers_json) = 'array'),
  base_salary_tiers_json jsonb not null
    constraint kpi_telesale_policy_lcb_tiers_chk check (pg_catalog.jsonb_typeof(base_salary_tiers_json) = 'array'),
  thirteenth_month_tiers_json jsonb not null
    constraint kpi_telesale_policy_t13_tiers_chk check (pg_catalog.jsonb_typeof(thirteenth_month_tiers_json) = 'array'),
  allowance_defaults_json jsonb not null
    constraint kpi_telesale_policy_allowances_chk check (pg_catalog.jsonb_typeof(allowance_defaults_json) = 'object'),
  change_note text null
    constraint kpi_telesale_policy_note_chk check (change_note is null or pg_catalog.char_length(change_note) <= 1000),
  created_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);

create unique index if not exists kpi_telesale_policy_versions_one_active_uidx
  on public.kpi_telesale_policy_versions (is_active)
  where is_active = true;

alter table public.kpi_telesale_policy_versions enable row level security;
alter table public.kpi_telesale_policy_versions force row level security;
revoke all on table public.kpi_telesale_policy_versions
  from public, anon, authenticated, service_role;

-- Seed default Version 1 matching Excel KPI Sale 2026 + confirmed rules
insert into public.kpi_telesale_policy_versions (
  version,
  is_active,
  rollout_stage,
  lead_handling_mode,
  labor_tier_calc_mode,
  interview_confirm_deadline_vn,
  attendance_checkin_deadline_vn,
  attendance_checkout_min_vn,
  default_min_workdays_for_kpi,
  standard_monthly_workdays,
  discipline_penalty_per_incident,
  weights_json,
  conversion_rate_tiers_json,
  daily_hire_bonus_tiers_json,
  labor_commission_tiers_json,
  work_kpi_grade_tiers_json,
  base_salary_tiers_json,
  thirteenth_month_tiers_json,
  allowance_defaults_json,
  change_note
)
select
  1,
  true,
  'SHADOW_TRIAL',
  'PROPORTIONAL',
  'FLAT_ALL',
  '21:00:00'::time,
  '07:45:00'::time,
  '16:45:00'::time,
  10,
  26,
  5.00,
  '{
    "lead_handling": 30,
    "conversion_rate": 30,
    "interview_confirm": 5,
    "post_hire_d1": 10,
    "post_hire_10d": 15,
    "discipline": 10
  }'::jsonb,
  '[
    {"min_rate": 0.10, "points": 30},
    {"min_rate": 0.08, "points": 25},
    {"min_rate": 0.07, "points": 20}
  ]'::jsonb,
  '[
    {"min_hires_exclusive": 30, "bonus_vnd": 1000000, "bonus_points": 20},
    {"min_hires_exclusive": 20, "bonus_vnd": 500000, "bonus_points": 10},
    {"min_hires_exclusive": 10, "bonus_vnd": 300000, "bonus_points": 5}
  ]'::jsonb,
  '[
    {"tier": 1, "min_workers": 10, "max_workers": 20, "rate_vnd": 150000},
    {"tier": 2, "min_workers": 21, "max_workers": 50, "rate_vnd": 200000},
    {"tier": 3, "min_workers": 51, "max_workers": 80, "rate_vnd": 250000},
    {"tier": 4, "min_workers": 81, "max_workers": 120, "rate_vnd": 300000},
    {"tier": 5, "min_workers": 121, "max_workers": null, "rate_vnd": 350000}
  ]'::jsonb,
  '[
    {"min_score": 95, "grade": "EXCELLENT", "label": "Xuất sắc", "can_raise": true, "monthly_bonus_vnd": 1000000, "quarterly_bonus_vnd": 2000000, "annual_bonus_vnd": 5000000},
    {"min_score": 90, "grade": "GOOD", "label": "Tốt", "can_raise": true, "monthly_bonus_vnd": 800000, "quarterly_bonus_vnd": 1600000, "annual_bonus_vnd": 3000000},
    {"min_score": 85, "grade": "FAIR", "label": "Khá", "can_raise": true, "monthly_bonus_vnd": 500000, "quarterly_bonus_vnd": 1000000, "annual_bonus_vnd": 2000000},
    {"min_score": 80, "grade": "PASS", "label": "Đạt", "can_raise": false, "monthly_bonus_vnd": 0, "quarterly_bonus_vnd": 0, "annual_bonus_vnd": 0},
    {"min_score": 0, "grade": "FAIL", "label": "Không đạt", "can_raise": false, "monthly_bonus_vnd": 0, "quarterly_bonus_vnd": 0, "annual_bonus_vnd": 0}
  ]'::jsonb,
  '[
    {"level": 1, "min_workers": 10, "max_workers": 19, "min_kpi_score": 85, "base_salary_vnd": 6000000},
    {"level": 2, "min_workers": 20, "max_workers": 49, "min_kpi_score": 85, "base_salary_vnd": 7000000},
    {"level": 3, "min_workers": 50, "max_workers": 79, "min_kpi_score": 85, "base_salary_vnd": 8000000},
    {"level": 4, "min_workers": 80, "max_workers": 99, "min_kpi_score": 85, "base_salary_vnd": 9000000},
    {"level": 5, "min_workers": 100, "max_workers": 119, "min_kpi_score": 85, "base_salary_vnd": 10000000},
    {"level": 6, "min_workers": 120, "max_workers": 149, "min_kpi_score": 85, "base_salary_vnd": 12000000},
    {"level": 7, "min_workers": 150, "max_workers": 179, "min_kpi_score": 85, "base_salary_vnd": 13000000},
    {"level": 8, "min_workers": 180, "max_workers": null, "min_kpi_score": 85, "base_salary_vnd": 15000000}
  ]'::jsonb,
  '[
    {"level": 0, "min_workers": 0, "max_workers": 9, "min_kpi_score": 85, "label": "Yếu/kém", "multiplier": 0.80},
    {"level": 1, "min_workers": 10, "max_workers": 19, "min_kpi_score": 85, "label": "Đạt", "multiplier": 1.00},
    {"level": 2, "min_workers": 20, "max_workers": 49, "min_kpi_score": 85, "label": "Khá", "multiplier": 1.50},
    {"level": 3, "min_workers": 50, "max_workers": 79, "min_kpi_score": 85, "label": "Tốt", "multiplier": 2.00},
    {"level": 4, "min_workers": 80, "max_workers": 99, "min_kpi_score": 85, "label": "Xuất sắc", "multiplier": 2.50},
    {"level": 5, "min_workers": 100, "max_workers": null, "min_kpi_score": 85, "label": "Perfect", "multiplier": 3.00}
  ]'::jsonb,
  '{
    "base_salary_vnd": 6000000,
    "attendance_bonus_vnd": 400000,
    "transport_allowance_vnd": 500000,
    "housing_allowance_vnd": 300000,
    "meal_per_day_vnd": 35000,
    "seniority_per_year_vnd": 250000
  }'::jsonb,
  'Khởi tạo quy chế KPI Sale 2026 mặc định (Bước 1 SHADOW_TRIAL)'
where not exists (select 1 from public.kpi_telesale_policy_versions);

-- 2.2 Employee Compensation Profiles (Base Salary Level & Allowances History)
create table if not exists public.kpi_employee_compensation_profiles (
  profile_id uuid primary key default gen_random_uuid(),
  app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  salary_level integer not null default 1
    constraint kpi_emp_comp_level_chk check (salary_level between 1 and 8),
  base_salary_vnd bigint not null default 6000000
    constraint kpi_emp_comp_base_chk check (base_salary_vnd >= 0),
  attendance_bonus_vnd bigint not null default 400000
    constraint kpi_emp_comp_att_chk check (attendance_bonus_vnd >= 0),
  transport_allowance_vnd bigint not null default 500000
    constraint kpi_emp_comp_transport_chk check (transport_allowance_vnd >= 0),
  housing_allowance_vnd bigint not null default 300000
    constraint kpi_emp_comp_housing_chk check (housing_allowance_vnd >= 0),
  meal_per_day_vnd bigint not null default 35000
    constraint kpi_emp_comp_meal_chk check (meal_per_day_vnd >= 0),
  seniority_per_year_vnd bigint not null default 250000
    constraint kpi_emp_comp_seniority_chk check (seniority_per_year_vnd >= 0),
  effective_from date not null,
  effective_to date null,
  is_current boolean not null default true,
  note text null
    constraint kpi_emp_comp_note_chk check (note is null or pg_catalog.char_length(note) <= 1000),
  updated_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint kpi_emp_comp_dates_chk check (effective_to is null or effective_to >= effective_from)
);

create unique index if not exists kpi_emp_comp_one_current_uidx
  on public.kpi_employee_compensation_profiles (app_user_id)
  where is_current = true;

create index if not exists kpi_emp_comp_user_effective_idx
  on public.kpi_employee_compensation_profiles (app_user_id, effective_from desc);

drop trigger if exists kpi_emp_comp_set_updated_at on public.kpi_employee_compensation_profiles;
create trigger kpi_emp_comp_set_updated_at
  before update on public.kpi_employee_compensation_profiles
  for each row execute function public.set_updated_at();

alter table public.kpi_employee_compensation_profiles enable row level security;
alter table public.kpi_employee_compensation_profiles force row level security;
revoke all on table public.kpi_employee_compensation_profiles
  from public, anon, authenticated, service_role;

-- 2.3 Post-Hire Care Tasks (D+1 Onboard Review + D+3 / D+7 / D+10 Retention Check-ins)
create table if not exists public.crm_post_hire_care_tasks (
  task_id uuid primary key default gen_random_uuid(),
  entry_id uuid not null
    references public.direct_entries(entry_id) on delete restrict,
  worker_id uuid null
    references public.worker_profiles(worker_id) on delete restrict,
  project_id text not null
    references public.direct_entry_projects(project_id) on delete restrict,
  assignee_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  milestone_code text not null
    constraint crm_post_hire_tasks_milestone_chk check (
      milestone_code in ('D1_ONBOARD_REVIEW', 'D3_CHECKIN', 'D7_CHECKIN', 'D10_CHECKIN')
    ),
  first_work_date date not null,
  due_date date not null,
  status text not null default 'PENDING'
    constraint crm_post_hire_tasks_status_chk check (
      status in ('PENDING', 'COMPLETED', 'OVERDUE_COMPLETED', 'AUTO_CANCELLED')
    ),
  worker_health text null
    constraint crm_post_hire_tasks_health_chk check (
      worker_health is null or worker_health in ('STABLE', 'AT_RISK', 'ISSUE', 'LEFT_JOB')
    ),
  review_rating smallint null
    constraint crm_post_hire_tasks_rating_chk check (review_rating is null or review_rating between 1 and 5),
  checkin_note text null
    constraint crm_post_hire_tasks_note_chk check (checkin_note is null or pg_catalog.char_length(checkin_note) <= 1000),
  completed_at timestamptz null,
  completed_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  cancelled_reason text null
    constraint crm_post_hire_tasks_cancel_chk check (cancelled_reason is null or pg_catalog.char_length(cancelled_reason) <= 200),
  version integer not null default 1
    constraint crm_post_hire_tasks_version_chk check (version >= 1),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  unique (entry_id, assignee_app_user_id, milestone_code)
);

create index if not exists crm_post_hire_tasks_assignee_due_idx
  on public.crm_post_hire_care_tasks (assignee_app_user_id, status, due_date asc, task_id asc);

create index if not exists crm_post_hire_tasks_entry_idx
  on public.crm_post_hire_care_tasks (entry_id, milestone_code);

drop trigger if exists crm_post_hire_tasks_set_updated_at on public.crm_post_hire_care_tasks;
create trigger crm_post_hire_tasks_set_updated_at
  before update on public.crm_post_hire_care_tasks
  for each row execute function public.set_updated_at();

alter table public.crm_post_hire_care_tasks enable row level security;
alter table public.crm_post_hire_care_tasks force row level security;
revoke all on table public.crm_post_hire_care_tasks
  from public, anon, authenticated, service_role;

-- 2.4 Daily 21:00 Interview Confirmations (Criterion 3 — 5pt)
create table if not exists public.crm_daily_interview_confirmations (
  confirmation_id uuid primary key default gen_random_uuid(),
  app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  business_date date not null,
  target_interview_date date not null,
  expected_appointment_count integer not null default 0
    constraint crm_daily_interview_expected_chk check (expected_appointment_count >= 0),
  confirmed_appointment_count integer not null default 0
    constraint crm_daily_interview_confirmed_chk check (confirmed_appointment_count >= 0),
  confirmed_appointment_ids uuid[] not null default array[]::uuid[],
  confirmed_at timestamptz not null default pg_catalog.clock_timestamp(),
  on_time boolean not null default false,
  note text null
    constraint crm_daily_interview_note_chk check (note is null or pg_catalog.char_length(note) <= 1000),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  unique (app_user_id, business_date)
);

create index if not exists crm_daily_interview_user_date_idx
  on public.crm_daily_interview_confirmations (app_user_id, business_date desc);

drop trigger if exists crm_daily_interview_set_updated_at on public.crm_daily_interview_confirmations;
create trigger crm_daily_interview_set_updated_at
  before update on public.crm_daily_interview_confirmations
  for each row execute function public.set_updated_at();

alter table public.crm_daily_interview_confirmations enable row level security;
alter table public.crm_daily_interview_confirmations force row level security;
revoke all on table public.crm_daily_interview_confirmations
  from public, anon, authenticated, service_role;

-- 2.5 Transparent Score Adjustments & Violation Forfeiture Ledger (Append-Only)
create table if not exists public.kpi_telesale_adjustments (
  adjustment_id uuid primary key default gen_random_uuid(),
  app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  period_month date not null
    constraint kpi_telesale_adj_month_chk check (extract(day from period_month) = 1),
  business_date date null,
  adjustment_kind text not null
    constraint kpi_telesale_adj_kind_chk check (
      adjustment_kind in (
        'DISCIPLINE_PENALTY',
        'MANUAL_SCORE_DELTA',
        'BONUS_FORFEITED_VIOLATION',
        'BONUS_FORFEIT_REVERSAL'
      )
    ),
  points_delta numeric(6, 2) not null default 0
    constraint kpi_telesale_adj_points_chk check (points_delta between -100 and 100),
  violation_clause text null
    constraint kpi_telesale_adj_clause_chk check (
      violation_clause is null
      or violation_clause in (
        'CLAUSE_A_ETHICS_HARM',
        'CLAUSE_B_CONFLICT_INTEREST',
        'CLAUSE_C_NDA_NONCOMPETE',
        'CLAUSE_D_ABUSE_AUTHORITY'
      )
    ),
  reason text not null
    constraint kpi_telesale_adj_reason_chk check (
      pg_catalog.char_length(pg_catalog.btrim(reason)) between 3 and 1000
    ),
  reference_code text null
    constraint kpi_telesale_adj_ref_chk check (
      reference_code is null or pg_catalog.char_length(pg_catalog.btrim(reference_code)) <= 120
    ),
  created_by_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint kpi_telesale_adj_clause_req_chk check (
    adjustment_kind <> 'BONUS_FORFEITED_VIOLATION' or violation_clause is not null
  ),
  constraint kpi_telesale_adj_bdate_month_chk check (
    business_date is null or pg_catalog.date_trunc('month', business_date)::date = period_month
  )
);

create index if not exists kpi_telesale_adj_user_month_idx
  on public.kpi_telesale_adjustments (app_user_id, period_month desc, created_at desc);

drop trigger if exists kpi_telesale_adj_immutable on public.kpi_telesale_adjustments;
create trigger kpi_telesale_adj_immutable
  before update or delete on public.kpi_telesale_adjustments
  for each row execute function public.direct_entry_reject_immutable_change();

alter table public.kpi_telesale_adjustments enable row level security;
alter table public.kpi_telesale_adjustments force row level security;
revoke all on table public.kpi_telesale_adjustments
  from public, anon, authenticated, service_role;

-- 2.6 Daily KPI Snapshots
create table if not exists public.kpi_telesale_daily_snapshots (
  snapshot_id uuid primary key default gen_random_uuid(),
  app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  business_date date not null,
  period_month date not null
    constraint kpi_telesale_daily_month_chk check (extract(day from period_month) = 1),
  policy_version integer not null,
  is_working_day boolean not null default true,
  assigned_leads_count integer not null default 0,
  handled_leads_count integer not null default 0,
  score_lead_handling numeric(6, 2) not null default 0,
  mtd_leads_count integer not null default 0,
  mtd_hired_count integer not null default 0,
  mtd_conversion_rate numeric(8, 4) not null default 0,
  score_conversion_rate numeric(6, 2) not null default 0,
  interview_confirmed_on_time boolean not null default false,
  score_interview_confirm numeric(6, 2) not null default 0,
  d1_tasks_due integer not null default 0,
  d1_tasks_completed_on_time integer not null default 0,
  score_post_hire_d1 numeric(6, 2) not null default 0,
  d10_tasks_due integer not null default 0,
  d10_tasks_completed_on_time integer not null default 0,
  score_post_hire_10d numeric(6, 2) not null default 0,
  late_arrival_flag boolean not null default false,
  early_leave_flag boolean not null default false,
  report_missed_or_late_flag boolean not null default false,
  manual_discipline_penalty numeric(6, 2) not null default 0,
  score_discipline numeric(6, 2) not null default 0,
  daily_hires_count integer not null default 0,
  daily_bonus_points numeric(6, 2) not null default 0,
  daily_bonus_vnd bigint not null default 0,
  manual_score_delta numeric(6, 2) not null default 0,
  total_score numeric(6, 2) not null default 0,
  breakdown_json jsonb not null default '{}'::jsonb,
  computed_at timestamptz not null default pg_catalog.clock_timestamp(),
  unique (app_user_id, business_date)
);

create index if not exists kpi_telesale_daily_month_user_idx
  on public.kpi_telesale_daily_snapshots (period_month, app_user_id, business_date desc);

alter table public.kpi_telesale_daily_snapshots enable row level security;
alter table public.kpi_telesale_daily_snapshots force row level security;
revoke all on table public.kpi_telesale_daily_snapshots
  from public, anon, authenticated, service_role;

-- 2.7 Monthly KPI & Compensation Snapshots (Lockable & Approval-Ready)
create table if not exists public.kpi_telesale_monthly_snapshots (
  snapshot_id uuid primary key default gen_random_uuid(),
  app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  period_month date not null
    constraint kpi_telesale_monthly_month_chk check (extract(day from period_month) = 1),
  policy_version integer not null,
  rollout_stage text not null,
  status text not null default 'OPEN'
    constraint kpi_telesale_monthly_status_chk check (status in ('OPEN', 'LOCKED', 'APPROVED')),
  labor_kpi_source text not null default 'ESTIMATED_ON_DAYS'
    constraint kpi_telesale_monthly_source_chk check (
      labor_kpi_source in ('ESTIMATED_ON_DAYS', 'PAYROLL_VERIFIED', 'MIXED')
    ),
  working_days_elapsed integer not null default 0,
  month_assigned_leads integer not null default 0,
  month_handled_leads integer not null default 0,
  month_hired_count integer not null default 0,
  month_conversion_rate numeric(8, 4) not null default 0,
  score_lead_handling numeric(6, 2) not null default 0,
  score_conversion_rate numeric(6, 2) not null default 0,
  score_interview_confirm numeric(6, 2) not null default 0,
  score_post_hire_d1 numeric(6, 2) not null default 0,
  score_post_hire_10d numeric(6, 2) not null default 0,
  score_discipline numeric(6, 2) not null default 0,
  daily_bonus_points_sum numeric(6, 2) not null default 0,
  daily_bonus_vnd_sum bigint not null default 0,
  manual_score_delta_sum numeric(6, 2) not null default 0,
  final_work_kpi_score numeric(6, 2) not null default 0,
  work_kpi_grade text not null default 'FAIL',
  work_kpi_grade_label text not null default 'Không đạt',
  can_raise_salary boolean not null default false,
  work_kpi_monthly_bonus_vnd bigint not null default 0,
  estimated_eligible_workers integer not null default 0,
  payroll_eligible_workers integer null,
  effective_eligible_workers integer not null default 0,
  labor_commission_tier integer not null default 0,
  labor_commission_rate_vnd bigint not null default 0,
  labor_commission_bonus_vnd bigint not null default 0,
  actual_workdays integer not null default 0,
  paid_leave_days numeric(5, 1) not null default 0,
  full_attendance_eligible boolean not null default false,
  salary_level integer not null default 1,
  base_salary_full_vnd bigint not null default 6000000,
  base_salary_prorated_vnd bigint not null default 0,
  attendance_bonus_vnd bigint not null default 0,
  transport_allowance_vnd bigint not null default 0,
  housing_allowance_vnd bigint not null default 0,
  meal_allowance_vnd bigint not null default 0,
  seniority_years integer not null default 0,
  seniority_allowance_vnd bigint not null default 0,
  bonus_forfeited boolean not null default false,
  total_bonus_vnd bigint not null default 0,
  total_estimated_income_vnd bigint not null default 0,
  next_tier_workers_needed integer null,
  next_tier_rate_vnd bigint null,
  breakdown_json jsonb not null default '{}'::jsonb,
  locked_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  locked_at timestamptz null,
  approved_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  approved_at timestamptz null,
  approval_request_id uuid null
    references public.approval_requests(request_id) on delete set null,
  computed_at timestamptz not null default pg_catalog.clock_timestamp(),
  unique (app_user_id, period_month)
);

create index if not exists kpi_telesale_monthly_period_idx
  on public.kpi_telesale_monthly_snapshots (period_month desc, final_work_kpi_score desc, app_user_id asc);

alter table public.kpi_telesale_monthly_snapshots enable row level security;
alter table public.kpi_telesale_monthly_snapshots force row level security;
revoke all on table public.kpi_telesale_monthly_snapshots
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Internal Helpers (0 EXECUTE grants)
-- -----------------------------------------------------------------------------

-- 3.1 Add N non-Sunday working days to a date
create or replace function public.kpi_telesale__internal_add_working_days(
  p_start date,
  p_days integer
)
returns date
language plpgsql
immutable
set search_path = pg_catalog, public
as $function$
declare
  v_cur date := p_start;
  v_added integer := 0;
begin
  if p_start is null or coalesce(p_days, 0) <= 0 then
    return p_start;
  end if;
  while v_added < p_days loop
    v_cur := v_cur + 1;
    if extract(dow from v_cur) <> 0 then
      v_added := v_added + 1;
    end if;
  end loop;
  return v_cur;
end;
$function$;

revoke all on function public.kpi_telesale__internal_add_working_days(date, integer)
  from public, anon, authenticated, service_role;

-- 3.2 Count inclusive non-Sunday working days between two dates
create or replace function public.kpi_telesale__internal_count_working_days(
  p_start date,
  p_end date
)
returns integer
language sql
immutable
set search_path = pg_catalog, public
as $function$
  select case
    when p_start is null or p_end is null or p_end < p_start then 0
    else (
      select pg_catalog.count(*)::integer
        from pg_catalog.generate_series(p_start, p_end, interval '1 day') as g(d)
       where extract(dow from g.d::date) <> 0
    )
  end;
$function$;

revoke all on function public.kpi_telesale__internal_count_working_days(date, date)
  from public, anon, authenticated, service_role;

-- 3.3 Resolve actor access for Telesale KPI module
create or replace function public.kpi_telesale__internal_actor_access(
  p_app_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_enabled boolean := false;
  v_is_full_admin boolean := false;
  v_is_telesale boolean := false;
  v_can_manage boolean := false;
  v_can_view_all boolean := false;
  v_can_admin_policy boolean := false;
  v_has_crm_admin boolean := false;
  v_has_crm_manager boolean := false;
  v_has_crm_bod boolean := false;
  v_has_hr_approver boolean := false;
  v_has_hr_viewer boolean := false;
begin
  if p_app_user_id is null then
    return pg_catalog.jsonb_build_object(
      'can_access', false,
      'can_view_self', false,
      'can_view_all', false,
      'can_manage_kpi', false,
      'can_admin_policy', false,
      'is_telesale', false,
      'is_full_admin', false
    );
  end if;

  select u.enabled
    into v_enabled
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  if not coalesce(v_enabled, false)
     or public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    return pg_catalog.jsonb_build_object(
      'can_access', false,
      'can_view_self', false,
      'can_view_all', false,
      'can_manage_kpi', false,
      'can_admin_policy', false,
      'is_telesale', false,
      'is_full_admin', false
    );
  end if;

  v_is_full_admin := public.crm__internal_is_full_admin(p_app_user_id);

  select exists (
    select 1
      from public.crm_agent_dispatch_weights w
     where w.app_user_id = p_app_user_id
       and w.is_telesale = true
  ) into v_is_telesale;

  select
    bool_or(mr.module_code = 'crm' and mr.role_code = 'CRM_ADMIN'),
    bool_or(mr.module_code = 'crm' and mr.role_code = 'CRM_MANAGER'),
    bool_or(mr.module_code = 'crm' and mr.role_code = 'CRM_BOD_VIEWER'),
    bool_or(mr.module_code = 'leave' and mr.role_code = 'LEAVE_ADMIN_BOD_APPROVER'),
    bool_or(mr.module_code = 'leave' and mr.role_code = 'HR_REPORT_VIEWER')
    into v_has_crm_admin, v_has_crm_manager, v_has_crm_bod, v_has_hr_approver, v_has_hr_viewer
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
     and mr.ended_at is null
     and mr.started_at <= pg_catalog.clock_timestamp()
   where m.app_user_id = p_app_user_id
     and m.ended_at is null
     and m.started_at <= pg_catalog.clock_timestamp();

  v_can_admin_policy := v_is_full_admin or coalesce(v_has_crm_admin, false) or coalesce(v_has_hr_approver, false);
  v_can_manage := v_can_admin_policy or coalesce(v_has_crm_manager, false);
  v_can_view_all := v_can_manage or coalesce(v_has_crm_bod, false) or coalesce(v_has_hr_viewer, false);

  return pg_catalog.jsonb_build_object(
    'can_access', (v_is_telesale or v_can_view_all),
    'can_view_self', (v_is_telesale or v_can_view_all),
    'can_view_all', v_can_view_all,
    'can_manage_kpi', v_can_manage,
    'can_admin_policy', v_can_admin_policy,
    'is_telesale', v_is_telesale,
    'is_full_admin', v_is_full_admin
  );
end;
$function$;

revoke all on function public.kpi_telesale__internal_actor_access(uuid)
  from public, anon, authenticated, service_role;

-- 3.4 Evaluate Labor Commission Tier (FLAT_ALL or PROGRESSIVE)
create or replace function public.kpi_telesale__internal_eval_labor_commission(
  p_tiers jsonb,
  p_calc_mode text,
  p_eligible_workers integer
)
returns table (
  tier_no integer,
  rate_vnd bigint,
  bonus_vnd bigint,
  next_tier_workers_needed integer,
  next_tier_rate_vnd bigint
)
language plpgsql
immutable
set search_path = pg_catalog, public
as $function$
declare
  v_n integer := greatest(0, coalesce(p_eligible_workers, 0));
  v_tier record;
  v_matched_tier integer := 0;
  v_matched_rate bigint := 0;
  v_bonus bigint := 0;
  v_next_needed integer := null;
  v_next_rate bigint := null;
  v_slice_count integer;
begin
  if p_tiers is null or pg_catalog.jsonb_typeof(p_tiers) <> 'array' then
    return query select 0, 0::bigint, 0::bigint, null::integer, null::bigint;
    return;
  end if;

  for v_tier in
    select (elem->>'tier')::integer as t_no,
           (elem->>'min_workers')::integer as min_w,
           case when elem->>'max_workers' is null then null else (elem->>'max_workers')::integer end as max_w,
           (elem->>'rate_vnd')::bigint as r_vnd
      from pg_catalog.jsonb_array_elements(p_tiers) as elem
     order by (elem->>'min_workers')::integer asc
  loop
    if v_n >= v_tier.min_w and (v_tier.max_w is null or v_n <= v_tier.max_w) then
      v_matched_tier := v_tier.t_no;
      v_matched_rate := v_tier.r_vnd;
    end if;

    if v_next_needed is null and v_n < v_tier.min_w then
      v_next_needed := v_tier.min_w - v_n;
      v_next_rate := v_tier.r_vnd;
    end if;

    if coalesce(p_calc_mode, 'FLAT_ALL') = 'PROGRESSIVE' and v_n >= v_tier.min_w then
      v_slice_count := least(v_n, coalesce(v_tier.max_w, v_n)) - v_tier.min_w + 1;
      if v_slice_count > 0 then
        v_bonus := v_bonus + (v_slice_count::bigint * v_tier.r_vnd);
      end if;
    end if;
  end loop;

  if coalesce(p_calc_mode, 'FLAT_ALL') <> 'PROGRESSIVE' then
    v_bonus := case when v_matched_tier > 0 then v_n::bigint * v_matched_rate else 0::bigint end;
  end if;

  return query select v_matched_tier, v_matched_rate, v_bonus, v_next_needed, v_next_rate;
end;
$function$;

revoke all on function public.kpi_telesale__internal_eval_labor_commission(jsonb, text, integer)
  from public, anon, authenticated, service_role;

-- 3.5 Unified Telesale Hired Entries (Deduplicated across crm_conversions + direct_entries)
create or replace function public.kpi_telesale__internal_user_hired_entries(
  p_app_user_id uuid,
  p_from_date date,
  p_to_date date,
  p_as_of_date date
)
returns table (
  entry_id uuid,
  worker_id uuid,
  project_id text,
  first_work_date date,
  latest_status text,
  off_date date,
  estimated_workdays integer
)
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  with owned_entries as (
    select distinct
           e.entry_id,
           e.worker_id,
           e.project_id,
           e.first_work_date
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
       and s.state = 'SUBMITTED'
     where e.voided_at is null
       and e.deleted_at is null
       and e.intake_confirmation_status = 'CONFIRMED'
       and e.counts_for_recruitment_kpi = true
       and e.first_work_date between p_from_date and p_to_date
       and (
         exists (
           select 1
             from public.crm_conversions cv
            where cv.entry_id = e.entry_id
              and cv.status = 'CONFIRMED'
              and cv.marketing_owner_app_user_id = p_app_user_id
         )
         or exists (
           select 1
             from public.direct_entry_app_user_recruiter_links rl
            where rl.app_user_id = p_app_user_id
              and rl.recruiter_id = e.recruiter_id
         )
       )
  ),
  enriched as (
    select oe.entry_id,
           oe.worker_id,
           oe.project_id,
           oe.first_work_date,
           public.crm__internal_entry_latest_status(oe.entry_id) as latest_status,
           (
             select max(ev.effective_date)
               from public.direct_entry_employment_status_events ev
              where ev.entry_id = oe.entry_id
                and ev.status = 'OFF'
           ) as off_date
      from owned_entries oe
  )
  select en.entry_id,
         en.worker_id,
         en.project_id,
         en.first_work_date,
         en.latest_status,
         case when en.latest_status = 'OFF' then en.off_date else null end as off_date,
         public.kpi_telesale__internal_count_working_days(
           en.first_work_date,
           case
             when en.latest_status = 'OFF' and en.off_date is not null then (en.off_date - 1)
             else least(p_as_of_date, (en.first_work_date + 40))
           end
         ) as estimated_workdays
    from enriched en;
$function$;

revoke all on function public.kpi_telesale__internal_user_hired_entries(uuid, date, date, date)
  from public, anon, authenticated, service_role;

-- 3.6 Sync Post-Hire Care Tasks (D+1 / D+3 / D+7 / D+10) for a direct_entry
create or replace function public.crm__internal_sync_post_hire_care_tasks_for_entry(
  p_entry_id uuid
)
returns void
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry record;
  v_has_pending_tasks boolean := false;
  v_telesale_owners uuid[] := array[]::uuid[];
  v_latest_status text;
  v_owner_uid uuid;
  v_milestones text[] := array['D1_ONBOARD_REVIEW', 'D3_CHECKIN', 'D7_CHECKIN', 'D10_CHECKIN'];
  v_offsets integer[] := array[1, 3, 7, 10];
  v_i integer;
  v_due date;
begin
  if p_entry_id is null then
    return;
  end if;

  select exists (
    select 1
      from public.crm_post_hire_care_tasks t
     where t.entry_id = p_entry_id
       and t.status = 'PENDING'
  ) into v_has_pending_tasks;

  select e.entry_id,
         e.worker_id,
         e.project_id,
         e.recruiter_id,
         e.first_work_date,
         e.intake_confirmation_status,
         e.counts_for_recruitment_kpi,
         e.voided_at,
         e.deleted_at,
         s.state as submission_state
    into v_entry
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
   where e.entry_id = p_entry_id;

  if not found then
    return;
  end if;

  -- Fast-path exit for non-Telesale entries with no existing tasks (zero status-lookup overhead)
  if v_entry.voided_at is null
     and v_entry.deleted_at is null
     and v_entry.submission_state = 'SUBMITTED'
     and v_entry.intake_confirmation_status = 'CONFIRMED'
     and coalesce(v_entry.counts_for_recruitment_kpi, true) then
    select coalesce(pg_catalog.array_agg(distinct u.app_user_id), array[]::uuid[])
      into v_telesale_owners
      from public.crm_agent_dispatch_weights w
      join public.direct_entry_app_users u
        on u.app_user_id = w.app_user_id
       and u.enabled = true
     where w.is_telesale = true
       and (
         exists (
           select 1
             from public.crm_conversions cv
            where cv.entry_id = p_entry_id
              and cv.status = 'CONFIRMED'
              and cv.marketing_owner_app_user_id = u.app_user_id
         )
         or exists (
           select 1
             from public.direct_entry_app_user_recruiter_links rl
            where rl.app_user_id = u.app_user_id
              and rl.recruiter_id = v_entry.recruiter_id
         )
       );
  end if;

  if not v_has_pending_tasks and coalesce(pg_catalog.array_length(v_telesale_owners, 1), 0) = 0 then
    return;
  end if;

  v_latest_status := public.crm__internal_entry_latest_status(p_entry_id);

  if v_entry.voided_at is not null
     or v_entry.deleted_at is not null
     or v_entry.submission_state <> 'SUBMITTED'
     or v_entry.intake_confirmation_status <> 'CONFIRMED'
     or not coalesce(v_entry.counts_for_recruitment_kpi, true)
     or v_latest_status is not distinct from 'OFF' then
    if v_has_pending_tasks then
      update public.crm_post_hire_care_tasks t
         set status = 'AUTO_CANCELLED',
             cancelled_reason = case
               when v_entry.voided_at is not null or v_entry.deleted_at is not null then 'ENTRY_VOIDED_OR_DELETED'
               when v_latest_status is not distinct from 'OFF' then 'WORKER_OFFBOARDED'
               else 'ENTRY_NOT_ELIGIBLE'
             end,
             version = t.version + 1
       where t.entry_id = p_entry_id
         and t.status = 'PENDING';
    end if;
    return;
  end if;

  -- Create tasks for every active Telesale user credited on this entry
  foreach v_owner_uid in array v_telesale_owners loop
    for v_i in 1..4 loop
      v_due := public.kpi_telesale__internal_add_working_days(v_entry.first_work_date, v_offsets[v_i]);
      insert into public.crm_post_hire_care_tasks (
        entry_id,
        worker_id,
        project_id,
        assignee_app_user_id,
        milestone_code,
        first_work_date,
        due_date,
        status
      )
      values (
        v_entry.entry_id,
        v_entry.worker_id,
        v_entry.project_id,
        v_owner_uid,
        v_milestones[v_i],
        v_entry.first_work_date,
        v_due,
        'PENDING'
      )
      on conflict (entry_id, assignee_app_user_id, milestone_code) do nothing;
    end loop;
  end loop;
end;
$function$;

revoke all on function public.crm__internal_sync_post_hire_care_tasks_for_entry(uuid)
  from public, anon, authenticated, service_role;

-- Trigger wrappers for post-hire care task sync
create or replace function public.crm__internal_trg_post_hire_from_entry()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.crm__internal_sync_post_hire_care_tasks_for_entry(new.entry_id);
  return new;
end;
$function$;

revoke all on function public.crm__internal_trg_post_hire_from_entry()
  from public, anon, authenticated, service_role;

create or replace function public.crm__internal_trg_post_hire_from_submission()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry_id uuid;
begin
  if new.state = 'SUBMITTED' and (tg_op = 'INSERT' or old.state is distinct from new.state) then
    for v_entry_id in
      select e.entry_id
        from public.direct_entries e
       where e.submission_id = new.submission_id
    loop
      perform public.crm__internal_sync_post_hire_care_tasks_for_entry(v_entry_id);
    end loop;
  end if;
  return new;
end;
$function$;

revoke all on function public.crm__internal_trg_post_hire_from_submission()
  from public, anon, authenticated, service_role;

create or replace function public.crm__internal_trg_post_hire_from_status()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if new.entry_id is not null and new.status = 'OFF' then
    perform public.crm__internal_sync_post_hire_care_tasks_for_entry(new.entry_id);
  end if;
  return new;
end;
$function$;

revoke all on function public.crm__internal_trg_post_hire_from_status()
  from public, anon, authenticated, service_role;

create or replace function public.crm__internal_trg_post_hire_from_conversion()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if new.status = 'CONFIRMED' and new.entry_id is not null then
    perform public.crm__internal_sync_post_hire_care_tasks_for_entry(new.entry_id);
  end if;
  return new;
end;
$function$;

revoke all on function public.crm__internal_trg_post_hire_from_conversion()
  from public, anon, authenticated, service_role;

drop trigger if exists crm_direct_entries_post_hire_care_trg on public.direct_entries;
create trigger crm_direct_entries_post_hire_care_trg
  after insert or update of intake_confirmation_status, voided_at, deleted_at, recruiter_id, counts_for_recruitment_kpi
  on public.direct_entries
  for each row execute function public.crm__internal_trg_post_hire_from_entry();

drop trigger if exists crm_direct_entry_submissions_post_hire_care_trg on public.direct_entry_submissions;
create trigger crm_direct_entry_submissions_post_hire_care_trg
  after update of state
  on public.direct_entry_submissions
  for each row execute function public.crm__internal_trg_post_hire_from_submission();

drop trigger if exists crm_employment_status_post_hire_care_trg on public.direct_entry_employment_status_events;
create trigger crm_employment_status_post_hire_care_trg
  after insert
  on public.direct_entry_employment_status_events
  for each row execute function public.crm__internal_trg_post_hire_from_status();

drop trigger if exists crm_conversions_post_hire_care_trg on public.crm_conversions;
create trigger crm_conversions_post_hire_care_trg
  after insert or update of status, entry_id
  on public.crm_conversions
  for each row execute function public.crm__internal_trg_post_hire_from_conversion();

-- 3.7 Core Daily Snapshot Computation (Single User, Single Date)
create or replace function public.kpi_telesale__internal_compute_daily(
  p_target_app_user_id uuid,
  p_business_date date,
  p_policy public.kpi_telesale_policy_versions
)
returns public.kpi_telesale_daily_snapshots
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_time_vn time := (v_now at time zone 'Asia/Ho_Chi_Minh')::time;
  v_period_month date := pg_catalog.date_trunc('month', p_business_date)::date;
  v_day_start timestamptz := (p_business_date::timestamp at time zone 'Asia/Ho_Chi_Minh');
  v_day_end timestamptz := (((p_business_date + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh') - interval '1 millisecond');
  v_month_start timestamptz := (v_period_month::timestamp at time zone 'Asia/Ho_Chi_Minh');

  v_w_lead numeric := coalesce((p_policy.weights_json->>'lead_handling')::numeric, 30);
  v_w_conv numeric := coalesce((p_policy.weights_json->>'conversion_rate')::numeric, 30);
  v_w_intv numeric := coalesce((p_policy.weights_json->>'interview_confirm')::numeric, 5);
  v_w_d1 numeric := coalesce((p_policy.weights_json->>'post_hire_d1')::numeric, 10);
  v_w_d10 numeric := coalesce((p_policy.weights_json->>'post_hire_10d')::numeric, 15);
  v_w_disc numeric := coalesce((p_policy.weights_json->>'discipline')::numeric, 10);

  v_is_sunday boolean := (extract(dow from p_business_date) = 0);
  v_has_full_leave boolean := false;
  v_has_am_excuse boolean := false;
  v_has_pm_excuse boolean := false;
  v_first_punch time := null;
  v_last_punch time := null;
  v_punch_count integer := 0;
  v_is_working_day boolean := true;

  v_assigned_leads integer := 0;
  v_handled_leads integer := 0;
  v_unhandled_cycle_ids uuid[] := array[]::uuid[];
  v_score_lead numeric(6, 2) := 0;

  v_mtd_leads integer := 0;
  v_mtd_hired integer := 0;
  v_mtd_rate numeric(8, 4) := 0;
  v_score_conv numeric(6, 2) := 0;

  v_intv_on_time boolean := false;
  v_score_intv numeric(6, 2) := 0;

  v_d1_due integer := 0;
  v_d1_done integer := 0;
  v_score_d1 numeric(6, 2) := 0;

  v_d10_due integer := 0;
  v_d10_done integer := 0;
  v_score_d10 numeric(6, 2) := 0;

  v_late_flag boolean := false;
  v_early_flag boolean := false;
  v_report_flag boolean := false;
  v_manual_disc_pen numeric(6, 2) := 0;
  v_score_disc numeric(6, 2) := 0;

  v_daily_hires integer := 0;
  v_daily_bonus_pts numeric(6, 2) := 0;
  v_daily_bonus_vnd bigint := 0;
  v_manual_delta numeric(6, 2) := 0;
  v_total_score numeric(6, 2) := 0;
  v_row public.kpi_telesale_daily_snapshots%rowtype;
begin
  -- Attendance punches & approved leave/explanation checks
  select pg_catalog.count(*)::integer,
         min((ac.captured_at at time zone 'Asia/Ho_Chi_Minh')::time),
         max((ac.captured_at at time zone 'Asia/Ho_Chi_Minh')::time)
    into v_punch_count, v_first_punch, v_last_punch
    from public.attendance_checkins ac
   where ac.app_user_id = p_target_app_user_id
     and ac.business_date = p_business_date;

  select
    coalesce(bool_or(lrd.session_code = 'FULL'), false),
    coalesce(bool_or(lrd.session_code in ('FULL', 'AM')), false),
    coalesce(bool_or(lrd.session_code in ('FULL', 'PM')), false)
    into v_has_full_leave, v_has_am_excuse, v_has_pm_excuse
    from public.leave_request_days lrd
    join public.leave_requests lr
      on lr.request_id = lrd.request_id
     and lr.status = 'APPROVED'
   where lrd.app_user_id = p_target_app_user_id
     and lrd.leave_date = p_business_date
     and lrd.is_active = true;

  if not v_has_am_excuse then
    select exists (
      select 1
        from public.attendance_explanations ae
       where ae.app_user_id = p_target_app_user_id
         and ae.business_date = p_business_date
         and ae.session_code = 'AM'
         and ae.status = 'APPROVED'
    ) into v_has_am_excuse;
  end if;

  if not v_has_pm_excuse then
    select exists (
      select 1
        from public.attendance_explanations ae
       where ae.app_user_id = p_target_app_user_id
         and ae.business_date = p_business_date
         and ae.session_code = 'PM'
         and ae.status = 'APPROVED'
    ) into v_has_pm_excuse;
  end if;

  v_is_working_day := (not v_is_sunday and not v_has_full_leave) or (v_punch_count > 0);

  -- Criterion 1: Lead handling (assigned on p_business_date)
  with assigned_day as (
    select distinct cycle_id
      from (
        select ae.care_cycle_id as cycle_id
          from public.crm_assignment_events ae
         where ae.to_app_user_id = p_target_app_user_id
           and ae.created_at between v_day_start and v_day_end
        union
        select c.care_cycle_id as cycle_id
          from public.crm_care_cycles c
         where c.assigned_app_user_id = p_target_app_user_id
           and c.assigned_at between v_day_start and v_day_end
      ) s
  ),
  evaluated as (
    select ad.cycle_id,
           (
             exists (
               select 1
                 from public.crm_contact_attempts atp
                where atp.care_cycle_id = ad.cycle_id
                  and atp.actor_app_user_id = p_target_app_user_id
                  and atp.created_at <= v_day_end
             )
             or exists (
               select 1
                 from public.crm_conversations cv
                 join public.crm_conversation_messages msg
                   on msg.conversation_id = cv.conversation_id
                where cv.care_cycle_id = ad.cycle_id
                  and msg.sender_kind = 'OUTBOUND_AGENT'
                  and msg.sender_app_user_id = p_target_app_user_id
                  and msg.created_at <= v_day_end
             )
             or exists (
               select 1
                 from public.crm_appointments ap
                where ap.care_cycle_id = ad.cycle_id
                  and ap.created_by_app_user_id = p_target_app_user_id
                  and ap.created_at <= v_day_end
             )
             or exists (
               select 1
                 from public.crm_care_cycles c
                where c.care_cycle_id = ad.cycle_id
                  and (
                    (c.first_attempt_at is not null and c.first_attempt_at <= v_day_end)
                    or (c.queue_state = 'CLOSED' and c.closed_at is not null and c.closed_at <= v_day_end)
                  )
             )
           ) as is_handled
      from assigned_day ad
  )
  select pg_catalog.count(*)::integer,
         pg_catalog.count(*) filter (where is_handled)::integer,
         coalesce(pg_catalog.array_agg(cycle_id order by cycle_id) filter (where not is_handled), array[]::uuid[])
    into v_assigned_leads, v_handled_leads, v_unhandled_cycle_ids
    from evaluated;

  if v_assigned_leads = 0 then
    v_score_lead := v_w_lead;
  elsif p_policy.lead_handling_mode = 'ALL_OR_NOTHING' then
    v_score_lead := case when v_handled_leads >= v_assigned_leads then v_w_lead else 0 end;
  else
    v_score_lead := pg_catalog.round((v_w_lead * v_handled_leads::numeric) / v_assigned_leads::numeric, 2);
  end if;

  -- Criterion 2: MTD Conversion Rate (hired / assigned leads from month start through p_business_date)
  with assigned_mtd as (
    select distinct cycle_id
      from (
        select ae.care_cycle_id as cycle_id
          from public.crm_assignment_events ae
         where ae.to_app_user_id = p_target_app_user_id
           and ae.created_at between v_month_start and v_day_end
        union
        select c.care_cycle_id as cycle_id
          from public.crm_care_cycles c
         where c.assigned_app_user_id = p_target_app_user_id
           and c.assigned_at between v_month_start and v_day_end
      ) s
  )
  select pg_catalog.count(*)::integer into v_mtd_leads from assigned_mtd;

  select pg_catalog.count(*)::integer
    into v_mtd_hired
    from public.kpi_telesale__internal_user_hired_entries(
      p_target_app_user_id,
      v_period_month,
      p_business_date,
      p_business_date
    );

  if v_mtd_leads > 0 then
    v_mtd_rate := pg_catalog.round(v_mtd_hired::numeric / v_mtd_leads::numeric, 4);
  elsif v_mtd_hired > 0 then
    v_mtd_rate := 1.0000;
  else
    v_mtd_rate := 0.0000;
  end if;

  select coalesce(
    (
      select least(v_w_conv, (elem->>'points')::numeric)
        from pg_catalog.jsonb_array_elements(p_policy.conversion_rate_tiers_json) as elem
       where v_mtd_rate >= (elem->>'min_rate')::numeric
       order by (elem->>'min_rate')::numeric desc
       limit 1
    ),
    0
  ) into v_score_conv;

  -- Criterion 3: 21:00 Interview Confirmation
  select coalesce(bool_or(ic.on_time), false)
    into v_intv_on_time
    from public.crm_daily_interview_confirmations ic
   where ic.app_user_id = p_target_app_user_id
     and ic.business_date = p_business_date;

  v_score_intv := case
    when not v_is_working_day then v_w_intv
    when v_intv_on_time then v_w_intv
    else 0
  end;

  -- Criterion 4: Post-hire D+1 Onboard Review tasks due on p_business_date
  select pg_catalog.count(*)::integer,
         pg_catalog.count(*) filter (where t.status = 'COMPLETED')::integer
    into v_d1_due, v_d1_done
    from public.crm_post_hire_care_tasks t
   where t.assignee_app_user_id = p_target_app_user_id
     and t.milestone_code = 'D1_ONBOARD_REVIEW'
     and t.due_date = p_business_date
     and t.status <> 'AUTO_CANCELLED';

  v_score_d1 := case
    when v_d1_due = 0 then v_w_d1
    else pg_catalog.round((v_w_d1 * v_d1_done::numeric) / v_d1_due::numeric, 2)
  end;

  -- Criterion 5: Post-hire D+3 / D+7 / D+10 Retention Check-in tasks due on p_business_date
  select pg_catalog.count(*)::integer,
         pg_catalog.count(*) filter (where t.status = 'COMPLETED')::integer
    into v_d10_due, v_d10_done
    from public.crm_post_hire_care_tasks t
   where t.assignee_app_user_id = p_target_app_user_id
     and t.milestone_code in ('D3_CHECKIN', 'D7_CHECKIN', 'D10_CHECKIN')
     and t.due_date = p_business_date
     and t.status <> 'AUTO_CANCELLED';

  v_score_d10 := case
    when v_d10_due = 0 then v_w_d10
    else pg_catalog.round((v_w_d10 * v_d10_done::numeric) / v_d10_due::numeric, 2)
  end;

  -- Criterion 6: Discipline & Punctuality
  if v_is_working_day then
    if (p_business_date < v_today_vn or v_time_vn > p_policy.attendance_checkin_deadline_vn)
       and not v_has_am_excuse
       and (v_first_punch is null or v_first_punch > p_policy.attendance_checkin_deadline_vn) then
      v_late_flag := true;
    end if;

    if (p_business_date < v_today_vn or v_time_vn > p_policy.attendance_checkout_min_vn)
       and not v_has_pm_excuse
       and (v_last_punch is null or v_last_punch < p_policy.attendance_checkout_min_vn) then
      v_early_flag := true;
    end if;

    select exists (
      select 1
        from public.work_report_obligations ob
        left join public.work_report_submissions sub
          on sub.obligation_id = ob.obligation_id
       where ob.assignee_app_user_id = p_target_app_user_id
         and ob.period_type = 'DAILY'
         and ob.period_start_date = p_business_date
         and ob.obligation_status = 'ACTIVE'
         and ob.is_mandatory = true
         and ob.due_at <= v_now
         and (
           sub.submission_id is null
           or sub.state not in ('COMPLETED', 'PENDING_REVIEW', 'APPROVED')
           or sub.is_late = true
         )
    ) into v_report_flag;
  end if;

  select coalesce(pg_catalog.sum(pg_catalog.abs(a.points_delta)), 0)::numeric(6, 2)
    into v_manual_disc_pen
    from public.kpi_telesale_adjustments a
   where a.app_user_id = p_target_app_user_id
     and a.business_date = p_business_date
     and a.adjustment_kind = 'DISCIPLINE_PENALTY';

  v_score_disc := greatest(
    0,
    v_w_disc
    - (case when v_late_flag then p_policy.discipline_penalty_per_incident else 0 end)
    - (case when v_early_flag then p_policy.discipline_penalty_per_incident else 0 end)
    - (case when v_report_flag then p_policy.discipline_penalty_per_incident else 0 end)
    - v_manual_disc_pen
  );

  -- Daily Hire Bonus (Excel rows 30-34: >10 / >20 / >30 hires on business_date)
  select pg_catalog.count(*)::integer
    into v_daily_hires
    from public.kpi_telesale__internal_user_hired_entries(
      p_target_app_user_id,
      p_business_date,
      p_business_date,
      p_business_date
    );

  select coalesce((elem->>'bonus_points')::numeric(6, 2), 0),
         coalesce((elem->>'bonus_vnd')::bigint, 0)
    into v_daily_bonus_pts, v_daily_bonus_vnd
    from pg_catalog.jsonb_array_elements(p_policy.daily_hire_bonus_tiers_json) as elem
   where v_daily_hires > (elem->>'min_hires_exclusive')::integer
   order by (elem->>'min_hires_exclusive')::integer desc
   limit 1;

  v_daily_bonus_pts := coalesce(v_daily_bonus_pts, 0);
  v_daily_bonus_vnd := coalesce(v_daily_bonus_vnd, 0);

  select coalesce(pg_catalog.sum(a.points_delta), 0)::numeric(6, 2)
    into v_manual_delta
    from public.kpi_telesale_adjustments a
   where a.app_user_id = p_target_app_user_id
     and a.business_date = p_business_date
     and a.adjustment_kind = 'MANUAL_SCORE_DELTA';

  v_total_score := greatest(
    0,
    pg_catalog.round(
      v_score_lead + v_score_conv + v_score_intv + v_score_d1 + v_score_d10 + v_score_disc
      + v_daily_bonus_pts + v_manual_delta,
      2
    )
  );

  insert into public.kpi_telesale_daily_snapshots (
    app_user_id,
    business_date,
    period_month,
    policy_version,
    is_working_day,
    assigned_leads_count,
    handled_leads_count,
    score_lead_handling,
    mtd_leads_count,
    mtd_hired_count,
    mtd_conversion_rate,
    score_conversion_rate,
    interview_confirmed_on_time,
    score_interview_confirm,
    d1_tasks_due,
    d1_tasks_completed_on_time,
    score_post_hire_d1,
    d10_tasks_due,
    d10_tasks_completed_on_time,
    score_post_hire_10d,
    late_arrival_flag,
    early_leave_flag,
    report_missed_or_late_flag,
    manual_discipline_penalty,
    score_discipline,
    daily_hires_count,
    daily_bonus_points,
    daily_bonus_vnd,
    manual_score_delta,
    total_score,
    breakdown_json,
    computed_at
  )
  values (
    p_target_app_user_id,
    p_business_date,
    v_period_month,
    p_policy.version,
    v_is_working_day,
    v_assigned_leads,
    v_handled_leads,
    v_score_lead,
    v_mtd_leads,
    v_mtd_hired,
    v_mtd_rate,
    v_score_conv,
    v_intv_on_time,
    v_score_intv,
    v_d1_due,
    v_d1_done,
    v_score_d1,
    v_d10_due,
    v_d10_done,
    v_score_d10,
    v_late_flag,
    v_early_flag,
    v_report_flag,
    v_manual_disc_pen,
    v_score_disc,
    v_daily_hires,
    v_daily_bonus_pts,
    v_daily_bonus_vnd,
    v_manual_delta,
    v_total_score,
    pg_catalog.jsonb_build_object(
      'first_punch_vn', case when v_first_punch is null then null else to_char(v_first_punch, 'HH24:MI') end,
      'last_punch_vn', case when v_last_punch is null then null else to_char(v_last_punch, 'HH24:MI') end,
      'punch_count', v_punch_count,
      'has_full_leave', v_has_full_leave,
      'has_am_excuse', v_has_am_excuse,
      'has_pm_excuse', v_has_pm_excuse,
      'unhandled_cycle_ids', pg_catalog.to_jsonb(v_unhandled_cycle_ids)
    ),
    v_now
  )
  on conflict (app_user_id, business_date) do update
    set policy_version = excluded.policy_version,
        is_working_day = excluded.is_working_day,
        assigned_leads_count = excluded.assigned_leads_count,
        handled_leads_count = excluded.handled_leads_count,
        score_lead_handling = excluded.score_lead_handling,
        mtd_leads_count = excluded.mtd_leads_count,
        mtd_hired_count = excluded.mtd_hired_count,
        mtd_conversion_rate = excluded.mtd_conversion_rate,
        score_conversion_rate = excluded.score_conversion_rate,
        interview_confirmed_on_time = excluded.interview_confirmed_on_time,
        score_interview_confirm = excluded.score_interview_confirm,
        d1_tasks_due = excluded.d1_tasks_due,
        d1_tasks_completed_on_time = excluded.d1_tasks_completed_on_time,
        score_post_hire_d1 = excluded.score_post_hire_d1,
        d10_tasks_due = excluded.d10_tasks_due,
        d10_tasks_completed_on_time = excluded.d10_tasks_completed_on_time,
        score_post_hire_10d = excluded.score_post_hire_10d,
        late_arrival_flag = excluded.late_arrival_flag,
        early_leave_flag = excluded.early_leave_flag,
        report_missed_or_late_flag = excluded.report_missed_or_late_flag,
        manual_discipline_penalty = excluded.manual_discipline_penalty,
        score_discipline = excluded.score_discipline,
        daily_hires_count = excluded.daily_hires_count,
        daily_bonus_points = excluded.daily_bonus_points,
        daily_bonus_vnd = excluded.daily_bonus_vnd,
        manual_score_delta = excluded.manual_score_delta,
        total_score = excluded.total_score,
        breakdown_json = excluded.breakdown_json,
        computed_at = excluded.computed_at
  returning * into v_row;

  return v_row;
end;
$function$;

revoke all on function public.kpi_telesale__internal_compute_daily(uuid, date, public.kpi_telesale_policy_versions)
  from public, anon, authenticated, service_role;

-- 3.8 Core Monthly Snapshot Computation (Single User, Single Month — respects LOCKED/APPROVED immutability)
create or replace function public.kpi_telesale__internal_compute_monthly(
  p_target_app_user_id uuid,
  p_period_month date,
  p_as_of_date date,
  p_policy public.kpi_telesale_policy_versions
)
returns public.kpi_telesale_monthly_snapshots
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_month_start date := pg_catalog.date_trunc('month', p_period_month)::date;
  v_month_end date := ((pg_catalog.date_trunc('month', p_period_month) + interval '1 month - 1 day')::date);
  v_effective_end date := least(v_month_end, coalesce(p_as_of_date, v_month_end));
  v_month_start_ts timestamptz := (v_month_start::timestamp at time zone 'Asia/Ho_Chi_Minh');
  v_effective_end_ts timestamptz := (((v_effective_end + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh') - interval '1 millisecond');

  v_existing public.kpi_telesale_monthly_snapshots%rowtype;
  v_day date;

  v_w_lead numeric := coalesce((p_policy.weights_json->>'lead_handling')::numeric, 30);
  v_w_conv numeric := coalesce((p_policy.weights_json->>'conversion_rate')::numeric, 30);
  v_w_intv numeric := coalesce((p_policy.weights_json->>'interview_confirm')::numeric, 5);
  v_w_d1 numeric := coalesce((p_policy.weights_json->>'post_hire_d1')::numeric, 10);
  v_w_d10 numeric := coalesce((p_policy.weights_json->>'post_hire_10d')::numeric, 15);
  v_w_disc numeric := coalesce((p_policy.weights_json->>'discipline')::numeric, 10);

  v_working_days_elapsed integer := 0;
  v_month_assigned_leads integer := 0;
  v_month_handled_leads integer := 0;
  v_month_hired_count integer := 0;
  v_month_conv_rate numeric(8, 4) := 0;

  v_score_lead numeric(6, 2) := 0;
  v_score_conv numeric(6, 2) := 0;
  v_score_intv numeric(6, 2) := 0;
  v_score_d1 numeric(6, 2) := 0;
  v_score_d10 numeric(6, 2) := 0;
  v_score_disc numeric(6, 2) := 0;
  v_month_disc_pen numeric(6, 2) := 0;

  v_intv_ok_days integer := 0;
  v_d1_due integer := 0;
  v_d1_done integer := 0;
  v_d10_due integer := 0;
  v_d10_done integer := 0;

  v_daily_bonus_pts_sum numeric(6, 2) := 0;
  v_daily_bonus_vnd_sum bigint := 0;
  v_manual_delta_sum numeric(6, 2) := 0;
  v_final_score numeric(6, 2) := 0;

  v_grade text := 'FAIL';
  v_grade_label text := 'Không đạt';
  v_can_raise boolean := false;
  v_work_kpi_bonus bigint := 0;

  v_est_eligible integer := 0;
  v_payroll_eligible integer := null;
  v_effective_eligible integer := 0;
  v_labor_source text := 'ESTIMATED_ON_DAYS';
  v_comm record;

  v_actual_workdays integer := 0;
  v_paid_leave_days numeric(5, 1) := 0;
  v_full_att_eligible boolean := false;

  v_comp record;
  v_salary_level integer := 1;
  v_base_full bigint := coalesce((p_policy.allowance_defaults_json->>'base_salary_vnd')::bigint, 6000000);
  v_att_bonus_cfg bigint := coalesce((p_policy.allowance_defaults_json->>'attendance_bonus_vnd')::bigint, 400000);
  v_trans_cfg bigint := coalesce((p_policy.allowance_defaults_json->>'transport_allowance_vnd')::bigint, 500000);
  v_house_cfg bigint := coalesce((p_policy.allowance_defaults_json->>'housing_allowance_vnd')::bigint, 300000);
  v_meal_cfg bigint := coalesce((p_policy.allowance_defaults_json->>'meal_per_day_vnd')::bigint, 35000);
  v_sen_cfg bigint := coalesce((p_policy.allowance_defaults_json->>'seniority_per_year_vnd')::bigint, 250000);

  v_joined_on date := null;
  v_sen_years integer := 0;
  v_std_days integer := greatest(1, p_policy.standard_monthly_workdays);
  v_payable_days numeric(6, 2) := 0;
  v_base_prorated bigint := 0;
  v_att_bonus bigint := 0;
  v_trans_allw bigint := 0;
  v_house_allw bigint := 0;
  v_meal_allw bigint := 0;
  v_sen_allw bigint := 0;

  v_bonus_forfeited boolean := false;
  v_last_forfeit_kind text := null;
  v_total_bonus bigint := 0;
  v_total_income bigint := 0;
  v_row public.kpi_telesale_monthly_snapshots%rowtype;
begin
  select s.*
    into v_existing
    from public.kpi_telesale_monthly_snapshots s
   where s.app_user_id = p_target_app_user_id
     and s.period_month = v_month_start;

  if found and v_existing.status in ('LOCKED', 'APPROVED') then
    return v_existing;
  end if;

  -- Compute daily snapshots for every elapsed day in the month
  if v_effective_end >= v_month_start then
    v_day := v_month_start;
    while v_day <= v_effective_end loop
      perform public.kpi_telesale__internal_compute_daily(p_target_app_user_id, v_day, p_policy);
      v_day := v_day + 1;
    end loop;
  end if;

  -- Monthly Lead Handling (deduplicated across the month)
  with assigned_month as (
    select distinct cycle_id
      from (
        select ae.care_cycle_id as cycle_id
          from public.crm_assignment_events ae
         where ae.to_app_user_id = p_target_app_user_id
           and ae.created_at between v_month_start_ts and v_effective_end_ts
        union
        select c.care_cycle_id as cycle_id
          from public.crm_care_cycles c
         where c.assigned_app_user_id = p_target_app_user_id
           and c.assigned_at between v_month_start_ts and v_effective_end_ts
      ) s
  ),
  evaluated as (
    select am.cycle_id,
           (
             exists (
               select 1
                 from public.crm_contact_attempts atp
                where atp.care_cycle_id = am.cycle_id
                  and atp.actor_app_user_id = p_target_app_user_id
                  and atp.created_at <= v_effective_end_ts
             )
             or exists (
               select 1
                 from public.crm_conversations cv
                 join public.crm_conversation_messages msg
                   on msg.conversation_id = cv.conversation_id
                where cv.care_cycle_id = am.cycle_id
                  and msg.sender_kind = 'OUTBOUND_AGENT'
                  and msg.sender_app_user_id = p_target_app_user_id
                  and msg.created_at <= v_effective_end_ts
             )
             or exists (
               select 1
                 from public.crm_appointments ap
                where ap.care_cycle_id = am.cycle_id
                  and ap.created_by_app_user_id = p_target_app_user_id
                  and ap.created_at <= v_effective_end_ts
             )
             or exists (
               select 1
                 from public.crm_care_cycles c
                where c.care_cycle_id = am.cycle_id
                  and (
                    (c.first_attempt_at is not null and c.first_attempt_at <= v_effective_end_ts)
                    or (c.queue_state = 'CLOSED' and c.closed_at is not null and c.closed_at <= v_effective_end_ts)
                  )
             )
           ) as is_handled
      from assigned_month am
  )
  select pg_catalog.count(*)::integer,
         pg_catalog.count(*) filter (where is_handled)::integer
    into v_month_assigned_leads, v_month_handled_leads
    from evaluated;

  if v_month_assigned_leads = 0 then
    v_score_lead := v_w_lead;
  elsif p_policy.lead_handling_mode = 'ALL_OR_NOTHING' then
    v_score_lead := case when v_month_handled_leads >= v_month_assigned_leads then v_w_lead else 0 end;
  else
    v_score_lead := pg_catalog.round((v_w_lead * v_month_handled_leads::numeric) / v_month_assigned_leads::numeric, 2);
  end if;

  -- Monthly Hires & Estimated Eligible Workers (>= min_workdays_for_kpi)
  select pg_catalog.count(*)::integer,
         pg_catalog.count(*) filter (where h.estimated_workdays >= p_policy.default_min_workdays_for_kpi)::integer
    into v_month_hired_count, v_est_eligible
    from public.kpi_telesale__internal_user_hired_entries(
      p_target_app_user_id,
      v_month_start,
      v_effective_end,
      v_effective_end
    ) h;

  if v_month_assigned_leads > 0 then
    v_month_conv_rate := pg_catalog.round(v_month_hired_count::numeric / v_month_assigned_leads::numeric, 4);
  elsif v_month_hired_count > 0 then
    v_month_conv_rate := 1.0000;
  else
    v_month_conv_rate := 0.0000;
  end if;

  select coalesce(
    (
      select least(v_w_conv, (elem->>'points')::numeric)
        from pg_catalog.jsonb_array_elements(p_policy.conversion_rate_tiers_json) as elem
       where v_month_conv_rate >= (elem->>'min_rate')::numeric
       order by (elem->>'min_rate')::numeric desc
       limit 1
    ),
    0
  ) into v_score_conv;

  -- Aggregate Daily Snapshots across month
  select pg_catalog.count(*) filter (where ds.is_working_day)::integer,
         pg_catalog.count(*) filter (where ds.is_working_day and ds.interview_confirmed_on_time)::integer,
         coalesce(pg_catalog.sum(ds.d1_tasks_due), 0)::integer,
         coalesce(pg_catalog.sum(ds.d1_tasks_completed_on_time), 0)::integer,
         coalesce(pg_catalog.sum(ds.d10_tasks_due), 0)::integer,
         coalesce(pg_catalog.sum(ds.d10_tasks_completed_on_time), 0)::integer,
         coalesce(pg_catalog.avg(ds.score_discipline) filter (where ds.is_working_day), v_w_disc)::numeric(6, 2),
         coalesce(pg_catalog.sum(ds.daily_bonus_points), 0)::numeric(6, 2),
         coalesce(pg_catalog.sum(ds.daily_bonus_vnd), 0)::bigint
    into v_working_days_elapsed,
         v_intv_ok_days,
         v_d1_due,
         v_d1_done,
         v_d10_due,
         v_d10_done,
         v_score_disc,
         v_daily_bonus_pts_sum,
         v_daily_bonus_vnd_sum
    from public.kpi_telesale_daily_snapshots ds
   where ds.app_user_id = p_target_app_user_id
     and ds.period_month = v_month_start
     and ds.business_date <= v_effective_end;

  v_score_intv := case
    when v_working_days_elapsed = 0 then v_w_intv
    else pg_catalog.round((v_w_intv * v_intv_ok_days::numeric) / v_working_days_elapsed::numeric, 2)
  end;

  v_score_d1 := case
    when v_d1_due = 0 then v_w_d1
    else pg_catalog.round((v_w_d1 * v_d1_done::numeric) / v_d1_due::numeric, 2)
  end;

  v_score_d10 := case
    when v_d10_due = 0 then v_w_d10
    else pg_catalog.round((v_w_d10 * v_d10_done::numeric) / v_d10_due::numeric, 2)
  end;

  -- Month-level discipline penalties (business_date is null) & all manual score deltas
  select coalesce(pg_catalog.sum(pg_catalog.abs(a.points_delta)), 0)::numeric(6, 2)
    into v_month_disc_pen
    from public.kpi_telesale_adjustments a
   where a.app_user_id = p_target_app_user_id
     and a.period_month = v_month_start
     and a.business_date is null
     and a.adjustment_kind = 'DISCIPLINE_PENALTY';

  v_score_disc := greatest(0, pg_catalog.round(v_score_disc - v_month_disc_pen, 2));

  select coalesce(pg_catalog.sum(a.points_delta), 0)::numeric(6, 2)
    into v_manual_delta_sum
    from public.kpi_telesale_adjustments a
   where a.app_user_id = p_target_app_user_id
     and a.period_month = v_month_start
     and a.adjustment_kind = 'MANUAL_SCORE_DELTA';

  v_final_score := greatest(
    0,
    pg_catalog.round(
      v_score_lead + v_score_conv + v_score_intv + v_score_d1 + v_score_d10 + v_score_disc
      + v_daily_bonus_pts_sum + v_manual_delta_sum,
      2
    )
  );

  -- Grade & Monthly Work KPI Bonus
  select elem->>'grade',
         elem->>'label',
         coalesce((elem->>'can_raise')::boolean, false),
         coalesce((elem->>'monthly_bonus_vnd')::bigint, 0)
    into v_grade, v_grade_label, v_can_raise, v_work_kpi_bonus
    from pg_catalog.jsonb_array_elements(p_policy.work_kpi_grade_tiers_json) as elem
   where v_final_score >= (elem->>'min_score')::numeric
   order by (elem->>'min_score')::numeric desc
   limit 1;

  v_grade := coalesce(v_grade, 'FAIL');
  v_grade_label := coalesce(v_grade_label, 'Không đạt');
  v_can_raise := coalesce(v_can_raise, false);
  v_work_kpi_bonus := coalesce(v_work_kpi_bonus, 0);

  -- Check Verified Factory Payroll KPI Snapshots (Steps 2-4 integration!)
  select pg_catalog.sum(ks.eligible_worker_count)::integer
    into v_payroll_eligible
    from public.recruiter_payroll_kpi_snapshots ks
    join public.workday_recon_periods wp
      on wp.period_id = ks.period_id
   where ks.recruiter_app_user_id = p_target_app_user_id
     and ks.is_stale = false
     and wp.default_start_date <= v_month_end
     and wp.default_end_date >= v_month_start;

  if p_policy.rollout_stage = 'SHADOW_TRIAL' then
    v_labor_source := 'ESTIMATED_ON_DAYS';
    v_effective_eligible := v_est_eligible;
  elsif v_payroll_eligible is not null then
    v_labor_source := 'PAYROLL_VERIFIED';
    v_effective_eligible := v_payroll_eligible;
  else
    v_labor_source := 'ESTIMATED_ON_DAYS';
    v_effective_eligible := v_est_eligible;
  end if;

  select *
    into v_comm
    from public.kpi_telesale__internal_eval_labor_commission(
      p_policy.labor_commission_tiers_json,
      p_policy.labor_tier_calc_mode,
      v_effective_eligible
    );

  -- Attendance days, paid leave, base salary & allowances
  select pg_catalog.count(distinct ac.business_date)::integer
    into v_actual_workdays
    from public.attendance_checkins ac
   where ac.app_user_id = p_target_app_user_id
     and ac.business_date between v_month_start and v_effective_end;

  select coalesce(pg_catalog.sum(lrd.half_day_units) / 2.0, 0)::numeric(5, 1)
    into v_paid_leave_days
    from public.leave_request_days lrd
    join public.leave_requests lr
      on lr.request_id = lrd.request_id
     and lr.status = 'APPROVED'
     and lr.pay_treatment = 'PAID_LEAVE'
   where lrd.app_user_id = p_target_app_user_id
     and lrd.leave_date between v_month_start and v_effective_end
     and lrd.is_active = true;

  -- Compensation profile as of month end
  select cp.*
    into v_comp
    from public.kpi_employee_compensation_profiles cp
   where cp.app_user_id = p_target_app_user_id
     and cp.effective_from <= v_month_end
     and (cp.effective_to is null or cp.effective_to >= v_month_start)
   order by cp.effective_from desc, cp.created_at desc
   limit 1;

  if found then
    v_salary_level := v_comp.salary_level;
    v_base_full := v_comp.base_salary_vnd;
    v_att_bonus_cfg := v_comp.attendance_bonus_vnd;
    v_trans_cfg := v_comp.transport_allowance_vnd;
    v_house_cfg := v_comp.housing_allowance_vnd;
    v_meal_cfg := v_comp.meal_per_day_vnd;
    v_sen_cfg := v_comp.seniority_per_year_vnd;
  end if;

  -- Seniority years from organization_persons.joined_on (strictly > 1 full year per Excel)
  select p.joined_on
    into v_joined_on
    from public.organization_account_person_links l
    join public.organization_persons p
      on p.person_id = l.person_id
   where l.app_user_id = p_target_app_user_id
     and l.ended_at is null
   order by l.started_at desc
   limit 1;

  if v_joined_on is not null and v_joined_on < v_month_end then
    v_sen_years := greatest(0, extract(year from pg_catalog.age(v_month_end, v_joined_on))::integer);
  end if;

  v_payable_days := least(v_std_days::numeric, v_actual_workdays::numeric + v_paid_leave_days);
  v_full_att_eligible := (v_working_days_elapsed > 0 and (v_actual_workdays::numeric + v_paid_leave_days) >= least(v_std_days, v_working_days_elapsed));

  v_base_prorated := pg_catalog.round((v_base_full::numeric * v_payable_days) / v_std_days::numeric)::bigint;
  v_att_bonus := case when v_full_att_eligible then v_att_bonus_cfg else 0::bigint end;
  v_trans_allw := pg_catalog.round((v_trans_cfg::numeric * least(v_std_days, v_actual_workdays)::numeric) / v_std_days::numeric)::bigint;
  v_house_allw := pg_catalog.round((v_house_cfg::numeric * least(v_std_days, v_actual_workdays)::numeric) / v_std_days::numeric)::bigint;
  v_meal_allw := (v_actual_workdays::bigint * v_meal_cfg);
  v_sen_allw := case when v_sen_years >= 1 then (v_sen_years::bigint * v_sen_cfg) else 0::bigint end;

  -- Serious violation forfeiture check (Clauses a/b/c/d)
  select a.adjustment_kind
    into v_last_forfeit_kind
    from public.kpi_telesale_adjustments a
   where a.app_user_id = p_target_app_user_id
     and a.period_month = v_month_start
     and a.adjustment_kind in ('BONUS_FORFEITED_VIOLATION', 'BONUS_FORFEIT_REVERSAL')
   order by a.created_at desc, a.adjustment_id desc
   limit 1;

  v_bonus_forfeited := coalesce(v_last_forfeit_kind = 'BONUS_FORFEITED_VIOLATION', false);

  if v_bonus_forfeited then
    v_work_kpi_bonus := 0;
    v_comm.bonus_vnd := 0;
    v_total_bonus := 0;
  else
    v_total_bonus := v_work_kpi_bonus + coalesce(v_comm.bonus_vnd, 0) + v_daily_bonus_vnd_sum;
  end if;

  v_total_income := v_base_prorated + v_att_bonus + v_trans_allw + v_house_allw + v_meal_allw + v_sen_allw + v_total_bonus;

  insert into public.kpi_telesale_monthly_snapshots (
    app_user_id,
    period_month,
    policy_version,
    rollout_stage,
    status,
    labor_kpi_source,
    working_days_elapsed,
    month_assigned_leads,
    month_handled_leads,
    month_hired_count,
    month_conversion_rate,
    score_lead_handling,
    score_conversion_rate,
    score_interview_confirm,
    score_post_hire_d1,
    score_post_hire_10d,
    score_discipline,
    daily_bonus_points_sum,
    daily_bonus_vnd_sum,
    manual_score_delta_sum,
    final_work_kpi_score,
    work_kpi_grade,
    work_kpi_grade_label,
    can_raise_salary,
    work_kpi_monthly_bonus_vnd,
    estimated_eligible_workers,
    payroll_eligible_workers,
    effective_eligible_workers,
    labor_commission_tier,
    labor_commission_rate_vnd,
    labor_commission_bonus_vnd,
    actual_workdays,
    paid_leave_days,
    full_attendance_eligible,
    salary_level,
    base_salary_full_vnd,
    base_salary_prorated_vnd,
    attendance_bonus_vnd,
    transport_allowance_vnd,
    housing_allowance_vnd,
    meal_allowance_vnd,
    seniority_years,
    seniority_allowance_vnd,
    bonus_forfeited,
    total_bonus_vnd,
    total_estimated_income_vnd,
    next_tier_workers_needed,
    next_tier_rate_vnd,
    breakdown_json,
    computed_at
  )
  values (
    p_target_app_user_id,
    v_month_start,
    p_policy.version,
    p_policy.rollout_stage,
    'OPEN',
    v_labor_source,
    v_working_days_elapsed,
    v_month_assigned_leads,
    v_month_handled_leads,
    v_month_hired_count,
    v_month_conv_rate,
    v_score_lead,
    v_score_conv,
    v_score_intv,
    v_score_d1,
    v_score_d10,
    v_score_disc,
    v_daily_bonus_pts_sum,
    v_daily_bonus_vnd_sum,
    v_manual_delta_sum,
    v_final_score,
    v_grade,
    v_grade_label,
    v_can_raise,
    v_work_kpi_bonus,
    v_est_eligible,
    v_payroll_eligible,
    v_effective_eligible,
    coalesce(v_comm.tier_no, 0),
    coalesce(v_comm.rate_vnd, 0),
    coalesce(v_comm.bonus_vnd, 0),
    v_actual_workdays,
    v_paid_leave_days,
    v_full_att_eligible,
    v_salary_level,
    v_base_full,
    v_base_prorated,
    v_att_bonus,
    v_trans_allw,
    v_house_allw,
    v_meal_allw,
    v_sen_years,
    v_sen_allw,
    v_bonus_forfeited,
    v_total_bonus,
    v_total_income,
    v_comm.next_tier_workers_needed,
    v_comm.next_tier_rate_vnd,
    pg_catalog.jsonb_build_object(
      'as_of_date', v_effective_end::text,
      'joined_on', case when v_joined_on is null then null else v_joined_on::text end,
      'interview_confirmed_days', v_intv_ok_days,
      'd1_tasks_due', v_d1_due,
      'd1_tasks_completed_on_time', v_d1_done,
      'd10_tasks_due', v_d10_due,
      'd10_tasks_completed_on_time', v_d10_done,
      'month_discipline_penalty', v_month_disc_pen
    ),
    v_now
  )
  on conflict (app_user_id, period_month) do update
    set policy_version = excluded.policy_version,
        rollout_stage = excluded.rollout_stage,
        labor_kpi_source = excluded.labor_kpi_source,
        working_days_elapsed = excluded.working_days_elapsed,
        month_assigned_leads = excluded.month_assigned_leads,
        month_handled_leads = excluded.month_handled_leads,
        month_hired_count = excluded.month_hired_count,
        month_conversion_rate = excluded.month_conversion_rate,
        score_lead_handling = excluded.score_lead_handling,
        score_conversion_rate = excluded.score_conversion_rate,
        score_interview_confirm = excluded.score_interview_confirm,
        score_post_hire_d1 = excluded.score_post_hire_d1,
        score_post_hire_10d = excluded.score_post_hire_10d,
        score_discipline = excluded.score_discipline,
        daily_bonus_points_sum = excluded.daily_bonus_points_sum,
        daily_bonus_vnd_sum = excluded.daily_bonus_vnd_sum,
        manual_score_delta_sum = excluded.manual_score_delta_sum,
        final_work_kpi_score = excluded.final_work_kpi_score,
        work_kpi_grade = excluded.work_kpi_grade,
        work_kpi_grade_label = excluded.work_kpi_grade_label,
        can_raise_salary = excluded.can_raise_salary,
        work_kpi_monthly_bonus_vnd = excluded.work_kpi_monthly_bonus_vnd,
        estimated_eligible_workers = excluded.estimated_eligible_workers,
        payroll_eligible_workers = excluded.payroll_eligible_workers,
        effective_eligible_workers = excluded.effective_eligible_workers,
        labor_commission_tier = excluded.labor_commission_tier,
        labor_commission_rate_vnd = excluded.labor_commission_rate_vnd,
        labor_commission_bonus_vnd = excluded.labor_commission_bonus_vnd,
        actual_workdays = excluded.actual_workdays,
        paid_leave_days = excluded.paid_leave_days,
        full_attendance_eligible = excluded.full_attendance_eligible,
        salary_level = excluded.salary_level,
        base_salary_full_vnd = excluded.base_salary_full_vnd,
        base_salary_prorated_vnd = excluded.base_salary_prorated_vnd,
        attendance_bonus_vnd = excluded.attendance_bonus_vnd,
        transport_allowance_vnd = excluded.transport_allowance_vnd,
        housing_allowance_vnd = excluded.housing_allowance_vnd,
        meal_allowance_vnd = excluded.meal_allowance_vnd,
        seniority_years = excluded.seniority_years,
        seniority_allowance_vnd = excluded.seniority_allowance_vnd,
        bonus_forfeited = excluded.bonus_forfeited,
        total_bonus_vnd = excluded.total_bonus_vnd,
        total_estimated_income_vnd = excluded.total_estimated_income_vnd,
        next_tier_workers_needed = excluded.next_tier_workers_needed,
        next_tier_rate_vnd = excluded.next_tier_rate_vnd,
        breakdown_json = excluded.breakdown_json,
        computed_at = excluded.computed_at
  returning * into v_row;

  return v_row;
end;
$function$;

revoke all on function public.kpi_telesale__internal_compute_monthly(uuid, date, date, public.kpi_telesale_policy_versions)
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. Service-Role RPCs (Explicitly allowlisted for service_role ONLY)
-- -----------------------------------------------------------------------------

-- 4.1 Resolve actor access
create or replace function public.kpi_telesale_resolve_actor_access_v1(
  p_auth_subject uuid,
  p_app_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  return public.kpi_telesale__internal_actor_access(p_app_user_id);
end;
$function$;

revoke all on function public.kpi_telesale_resolve_actor_access_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.kpi_telesale_resolve_actor_access_v1(uuid, uuid)
  to service_role;

-- 4.2 Get active KPI policy
create or replace function public.kpi_telesale_get_policy_v1(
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
  v_pol public.kpi_telesale_policy_versions%rowtype;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  v_access := public.kpi_telesale__internal_actor_access(p_app_user_id);
  if not coalesce((v_access->>'can_access')::boolean, false) then
    raise exception 'KPI_FORBIDDEN' using errcode = '42501';
  end if;

  select p.* into v_pol
    from public.kpi_telesale_policy_versions p
   where p.is_active = true
   order by p.version desc
   limit 1;

  return pg_catalog.jsonb_build_object(
    'policy', pg_catalog.to_jsonb(v_pol),
    'access', v_access
  );
end;
$function$;

revoke all on function public.kpi_telesale_get_policy_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.kpi_telesale_get_policy_v1(uuid, uuid)
  to service_role;

-- 4.3 Create new active KPI policy version
create or replace function public.kpi_telesale_create_policy_version_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_policy jsonb,
  p_change_note text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_cur public.kpi_telesale_policy_versions%rowtype;
  v_next public.kpi_telesale_policy_versions%rowtype;
  v_next_ver integer;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  v_access := public.kpi_telesale__internal_actor_access(p_app_user_id);
  if not coalesce((v_access->>'can_admin_policy')::boolean, false) then
    raise exception 'KPI_POLICY_FORBIDDEN' using errcode = '42501';
  end if;

  if p_policy is null or pg_catalog.jsonb_typeof(p_policy) <> 'object' then
    raise exception 'KPI_VALIDATION_ERROR: policy payload must be JSON object' using errcode = 'PT400';
  end if;

  select p.* into v_cur
    from public.kpi_telesale_policy_versions p
   where p.is_active = true
   for update;

  select coalesce(max(version), 0) + 1 into v_next_ver from public.kpi_telesale_policy_versions;

  update public.kpi_telesale_policy_versions
     set is_active = false
   where is_active = true;

  insert into public.kpi_telesale_policy_versions (
    version,
    is_active,
    rollout_stage,
    lead_handling_mode,
    labor_tier_calc_mode,
    interview_confirm_deadline_vn,
    attendance_checkin_deadline_vn,
    attendance_checkout_min_vn,
    default_min_workdays_for_kpi,
    standard_monthly_workdays,
    discipline_penalty_per_incident,
    weights_json,
    conversion_rate_tiers_json,
    daily_hire_bonus_tiers_json,
    labor_commission_tiers_json,
    work_kpi_grade_tiers_json,
    base_salary_tiers_json,
    thirteenth_month_tiers_json,
    allowance_defaults_json,
    change_note,
    created_by_app_user_id
  )
  values (
    v_next_ver,
    true,
    coalesce(nullif(pg_catalog.btrim(p_policy->>'rollout_stage'), ''), v_cur.rollout_stage),
    coalesce(nullif(pg_catalog.btrim(p_policy->>'lead_handling_mode'), ''), v_cur.lead_handling_mode),
    coalesce(nullif(pg_catalog.btrim(p_policy->>'labor_tier_calc_mode'), ''), v_cur.labor_tier_calc_mode),
    coalesce(nullif(pg_catalog.btrim(p_policy->>'interview_confirm_deadline_vn'), '')::time, v_cur.interview_confirm_deadline_vn),
    coalesce(nullif(pg_catalog.btrim(p_policy->>'attendance_checkin_deadline_vn'), '')::time, v_cur.attendance_checkin_deadline_vn),
    coalesce(nullif(pg_catalog.btrim(p_policy->>'attendance_checkout_min_vn'), '')::time, v_cur.attendance_checkout_min_vn),
    coalesce((p_policy->>'default_min_workdays_for_kpi')::integer, v_cur.default_min_workdays_for_kpi),
    coalesce((p_policy->>'standard_monthly_workdays')::integer, v_cur.standard_monthly_workdays),
    coalesce((p_policy->>'discipline_penalty_per_incident')::numeric(6, 2), v_cur.discipline_penalty_per_incident),
    coalesce(p_policy->'weights_json', v_cur.weights_json),
    coalesce(p_policy->'conversion_rate_tiers_json', v_cur.conversion_rate_tiers_json),
    coalesce(p_policy->'daily_hire_bonus_tiers_json', v_cur.daily_hire_bonus_tiers_json),
    coalesce(p_policy->'labor_commission_tiers_json', v_cur.labor_commission_tiers_json),
    coalesce(p_policy->'work_kpi_grade_tiers_json', v_cur.work_kpi_grade_tiers_json),
    coalesce(p_policy->'base_salary_tiers_json', v_cur.base_salary_tiers_json),
    coalesce(p_policy->'thirteenth_month_tiers_json', v_cur.thirteenth_month_tiers_json),
    coalesce(p_policy->'allowance_defaults_json', v_cur.allowance_defaults_json),
    nullif(pg_catalog.btrim(coalesce(p_change_note, '')), ''),
    p_app_user_id
  )
  returning * into v_next;

  return pg_catalog.jsonb_build_object('policy', pg_catalog.to_jsonb(v_next));
end;
$function$;

revoke all on function public.kpi_telesale_create_policy_version_v1(uuid, uuid, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.kpi_telesale_create_policy_version_v1(uuid, uuid, jsonb, text)
  to service_role;

-- 4.4 Upsert Employee Compensation Profile (Base Salary Level & Allowances)
create or replace function public.kpi_telesale_upsert_compensation_profile_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_target_app_user_id uuid,
  p_salary_level integer,
  p_base_salary_vnd bigint,
  p_effective_from date,
  p_allowances jsonb default '{}'::jsonb,
  p_note text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_pol public.kpi_telesale_policy_versions%rowtype;
  v_prof public.kpi_employee_compensation_profiles%rowtype;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  v_access := public.kpi_telesale__internal_actor_access(p_app_user_id);
  if not coalesce((v_access->>'can_admin_policy')::boolean, false) then
    raise exception 'KPI_POLICY_FORBIDDEN' using errcode = '42501';
  end if;

  if p_target_app_user_id is null or not exists (
    select 1 from public.direct_entry_app_users u where u.app_user_id = p_target_app_user_id
  ) then
    raise exception 'KPI_TARGET_USER_NOT_FOUND' using errcode = 'PT404';
  end if;

  select p.* into v_pol from public.kpi_telesale_policy_versions p where p.is_active = true limit 1;

  update public.kpi_employee_compensation_profiles
     set is_current = false,
         effective_to = case
           when effective_from < p_effective_from then p_effective_from - 1
           else effective_from
         end
   where app_user_id = p_target_app_user_id
     and is_current = true;

  insert into public.kpi_employee_compensation_profiles (
    app_user_id,
    salary_level,
    base_salary_vnd,
    attendance_bonus_vnd,
    transport_allowance_vnd,
    housing_allowance_vnd,
    meal_per_day_vnd,
    seniority_per_year_vnd,
    effective_from,
    is_current,
    note,
    updated_by_app_user_id
  )
  values (
    p_target_app_user_id,
    coalesce(p_salary_level, 1),
    coalesce(p_base_salary_vnd, (v_pol.allowance_defaults_json->>'base_salary_vnd')::bigint, 6000000),
    coalesce((p_allowances->>'attendance_bonus_vnd')::bigint, (v_pol.allowance_defaults_json->>'attendance_bonus_vnd')::bigint, 400000),
    coalesce((p_allowances->>'transport_allowance_vnd')::bigint, (v_pol.allowance_defaults_json->>'transport_allowance_vnd')::bigint, 500000),
    coalesce((p_allowances->>'housing_allowance_vnd')::bigint, (v_pol.allowance_defaults_json->>'housing_allowance_vnd')::bigint, 300000),
    coalesce((p_allowances->>'meal_per_day_vnd')::bigint, (v_pol.allowance_defaults_json->>'meal_per_day_vnd')::bigint, 35000),
    coalesce((p_allowances->>'seniority_per_year_vnd')::bigint, (v_pol.allowance_defaults_json->>'seniority_per_year_vnd')::bigint, 250000),
    coalesce(p_effective_from, (pg_catalog.clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date),
    true,
    nullif(pg_catalog.btrim(coalesce(p_note, '')), ''),
    p_app_user_id
  )
  returning * into v_prof;

  return pg_catalog.jsonb_build_object('profile', pg_catalog.to_jsonb(v_prof));
end;
$function$;

revoke all on function public.kpi_telesale_upsert_compensation_profile_v1(uuid, uuid, uuid, integer, bigint, date, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.kpi_telesale_upsert_compensation_profile_v1(uuid, uuid, uuid, integer, bigint, date, jsonb, text)
  to service_role;

-- 4.5 List Post-Hire Care Tasks (D+1 / D+3 / D+7 / D+10)
create or replace function public.crm_post_hire_list_tasks_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_assignee_app_user_id uuid default null,
  p_status text default 'ALL',
  p_due_from date default null,
  p_due_to date default null,
  p_limit integer default 100
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_view_all boolean;
  v_effective_assignee uuid;
  v_status text := upper(coalesce(nullif(pg_catalog.btrim(p_status), ''), 'ALL'));
  v_limit integer := greatest(1, least(coalesce(p_limit, 100), 200));
  v_items jsonb := '[]'::jsonb;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  v_access := public.kpi_telesale__internal_actor_access(p_app_user_id);
  if not coalesce((v_access->>'can_access')::boolean, false) then
    raise exception 'KPI_FORBIDDEN' using errcode = '42501';
  end if;

  v_can_view_all := coalesce((v_access->>'can_view_all')::boolean, false);
  if not v_can_view_all then
    if p_assignee_app_user_id is not null and p_assignee_app_user_id <> p_app_user_id then
      raise exception 'KPI_FORBIDDEN' using errcode = '42501';
    end if;
    v_effective_assignee := p_app_user_id;
  else
    v_effective_assignee := p_assignee_app_user_id;
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'task_id', r.task_id,
        'entry_id', r.entry_id,
        'worker_id', r.worker_id,
        'worker_code', r.worker_code,
        'worker_name', r.worker_name,
        'worker_phone', r.worker_phone,
        'project_id', r.project_id,
        'project_name', r.project_name,
        'assignee_app_user_id', r.assignee_app_user_id,
        'assignee_name', r.assignee_name,
        'milestone_code', r.milestone_code,
        'first_work_date', r.first_work_date::text,
        'due_date', r.due_date::text,
        'status', r.status,
        'worker_health', r.worker_health,
        'review_rating', r.review_rating,
        'checkin_note', r.checkin_note,
        'completed_at', public.crm__internal_iso_utc(r.completed_at),
        'cancelled_reason', r.cancelled_reason,
        'version', r.version
      )
      order by r.due_date asc, r.milestone_code asc, r.task_id asc
    ),
    '[]'::jsonb
  )
    into v_items
    from (
      select t.*,
             wp.worker_code,
             coalesce(wp.display_name, e.worker_details->>'display_name', e.employee_code) as worker_name,
             coalesce(wp.phone, case when e.worker_details->'phone'->>'state' = 'provided' then e.worker_details->'phone'->>'value' else null end) as worker_phone,
             prj.display_name as project_name,
             public.crm__internal_resolve_user_display_name(t.assignee_app_user_id) as assignee_name
        from public.crm_post_hire_care_tasks t
        join public.direct_entries e on e.entry_id = t.entry_id
        join public.direct_entry_projects prj on prj.project_id = t.project_id
        left join public.worker_profiles wp on wp.worker_id = t.worker_id
       where (v_effective_assignee is null or t.assignee_app_user_id = v_effective_assignee)
         and (v_status = 'ALL' or t.status = v_status)
         and (p_due_from is null or t.due_date >= p_due_from)
         and (p_due_to is null or t.due_date <= p_due_to)
       order by t.due_date asc, t.milestone_code asc, t.task_id asc
       limit v_limit
    ) r;

  return pg_catalog.jsonb_build_object('items', v_items);
end;
$function$;

revoke all on function public.crm_post_hire_list_tasks_v1(uuid, uuid, uuid, text, date, date, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_post_hire_list_tasks_v1(uuid, uuid, uuid, text, date, date, integer)
  to service_role;

-- 4.6 Complete Post-Hire Care Task (with automatic QLDA early-warning alert when AT_RISK/ISSUE)
create or replace function public.crm_post_hire_complete_task_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_task_id uuid,
  p_worker_health text,
  p_review_rating integer default null,
  p_checkin_note text default null,
  p_expected_version integer default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_access jsonb;
  v_task public.crm_post_hire_care_tasks%rowtype;
  v_health text := upper(coalesce(nullif(pg_catalog.btrim(p_worker_health), ''), ''));
  v_note text := nullif(pg_catalog.btrim(coalesce(p_checkin_note, '')), '');
  v_next_status text;
  v_pm_uid uuid;
  v_worker_name text;
  v_project_name text;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  v_access := public.kpi_telesale__internal_actor_access(p_app_user_id);
  if not coalesce((v_access->>'can_access')::boolean, false) then
    raise exception 'KPI_FORBIDDEN' using errcode = '42501';
  end if;

  if v_health not in ('STABLE', 'AT_RISK', 'ISSUE', 'LEFT_JOB') then
    raise exception 'KPI_VALIDATION_ERROR: invalid worker_health' using errcode = 'PT400';
  end if;
  if p_review_rating is not null and (p_review_rating < 1 or p_review_rating > 5) then
    raise exception 'KPI_VALIDATION_ERROR: review_rating must be 1..5' using errcode = 'PT400';
  end if;

  select t.* into v_task
    from public.crm_post_hire_care_tasks t
   where t.task_id = p_task_id
   for update;

  if not found then
    raise exception 'POST_HIRE_TASK_NOT_FOUND' using errcode = 'PT404';
  end if;

  if v_task.assignee_app_user_id <> p_app_user_id
     and not coalesce((v_access->>'can_manage_kpi')::boolean, false) then
    raise exception 'KPI_FORBIDDEN' using errcode = '42501';
  end if;

  if p_expected_version is not null and v_task.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT' using errcode = 'PT409';
  end if;

  if v_task.status <> 'PENDING' then
    raise exception 'POST_HIRE_TASK_NOT_PENDING' using errcode = 'PT409';
  end if;

  v_next_status := case when v_today_vn <= v_task.due_date then 'COMPLETED' else 'OVERDUE_COMPLETED' end;

  update public.crm_post_hire_care_tasks t
     set status = v_next_status,
         worker_health = v_health,
         review_rating = p_review_rating,
         checkin_note = v_note,
         completed_at = v_now,
         completed_by_app_user_id = p_app_user_id,
         version = t.version + 1
   where t.task_id = v_task.task_id
   returning * into v_task;

  -- Early retention warning to Project Managers when worker is AT_RISK or ISSUE
  if v_health in ('AT_RISK', 'ISSUE') then
    select coalesce(wp.display_name, e.worker_details->>'display_name', e.employee_code),
           prj.display_name
      into v_worker_name, v_project_name
      from public.direct_entries e
      join public.direct_entry_projects prj on prj.project_id = e.project_id
      left join public.worker_profiles wp on wp.worker_id = e.worker_id
     where e.entry_id = v_task.entry_id;

    for v_pm_uid in
      select distinct u.app_user_id
        from public.direct_entry_project_manager_assignments a
        join public.direct_entry_app_user_recruiter_links rl
          on rl.recruiter_id = a.manager_recruiter_id
         and rl.is_current = true
         and rl.verified = true
         and not rl.suspended_by_account_disable
        join public.direct_entry_app_users u
          on u.app_user_id = rl.app_user_id
         and u.enabled = true
       where a.project_id = v_task.project_id
         and a.is_current = true
    loop
      insert into public.crm_notifications (
        recipient_app_user_id,
        kind,
        event_key,
        project_id,
        title,
        body,
        deep_link_path
      )
      values (
        v_pm_uid,
        'POST_HIRE_AT_RISK_ALERT',
        'post_hire_risk:' || v_task.task_id::text,
        v_task.project_id,
        pg_catalog.left('Cảnh báo sớm NLĐ ' || coalesce(v_worker_name, 'NLĐ') || ' (' || v_task.milestone_code || ')', 300),
        pg_catalog.left(
          'Telesale hỏi thăm mốc ' || v_task.milestone_code || ' tại dự án ' || coalesce(v_project_name, v_task.project_id)
          || ' ghi nhận tình trạng ' || v_health
          || case when v_note is not null then ': ' || v_note else '.' end,
          2000
        ),
        '/projects/' || v_task.project_id
      )
      on conflict (recipient_app_user_id, event_key) do nothing;
    end loop;
  end if;

  return pg_catalog.jsonb_build_object('task', pg_catalog.to_jsonb(v_task));
end;
$function$;

revoke all on function public.crm_post_hire_complete_task_v1(uuid, uuid, uuid, text, integer, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_post_hire_complete_task_v1(uuid, uuid, uuid, text, integer, text, integer)
  to service_role;

-- 4.7 Get Daily 21:00 Interview Confirmation Context (Tomorrow's Interviews + Current Status)
create or replace function public.crm_daily_interview_get_confirmation_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_business_date date default null,
  p_target_app_user_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_today_vn date := (pg_catalog.clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date;
  v_bdate date := coalesce(p_business_date, v_today_vn);
  v_tomorrow date := v_bdate + 1;
  v_target_uid uuid;
  v_pol public.kpi_telesale_policy_versions%rowtype;
  v_conf public.crm_daily_interview_confirmations%rowtype;
  v_appts jsonb := '[]'::jsonb;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  v_access := public.kpi_telesale__internal_actor_access(p_app_user_id);
  if not coalesce((v_access->>'can_access')::boolean, false) then
    raise exception 'KPI_FORBIDDEN' using errcode = '42501';
  end if;

  v_target_uid := coalesce(p_target_app_user_id, p_app_user_id);
  if v_target_uid <> p_app_user_id and not coalesce((v_access->>'can_view_all')::boolean, false) then
    raise exception 'KPI_FORBIDDEN' using errcode = '42501';
  end if;

  select p.* into v_pol from public.kpi_telesale_policy_versions p where p.is_active = true limit 1;

  select c.* into v_conf
    from public.crm_daily_interview_confirmations c
   where c.app_user_id = v_target_uid
     and c.business_date = v_bdate;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'appointment_id', ap.appointment_id,
        'care_cycle_id', ap.care_cycle_id,
        'contact_name', ct.full_name,
        'target_project_id', ap.target_project_id,
        'project_name', prj.display_name,
        'scheduled_at', public.crm__internal_iso_utc(ap.scheduled_at),
        'scheduled_date_vn', ap.scheduled_date_vn::text,
        'status', ap.status
      )
      order by ap.scheduled_at asc, ap.appointment_id asc
    ),
    '[]'::jsonb
  )
    into v_appts
    from public.crm_appointments ap
    join public.crm_care_cycles cy on cy.care_cycle_id = ap.care_cycle_id
    join public.crm_contacts ct on ct.contact_id = ap.contact_id
    left join public.direct_entry_projects prj on prj.project_id = ap.target_project_id
   where ap.appointment_kind = 'INTERVIEW'
     and ap.status in ('SCHEDULED', 'COMPLETED')
     and ap.scheduled_date_vn = v_tomorrow
     and (ap.created_by_app_user_id = v_target_uid or cy.assigned_app_user_id = v_target_uid);

  return pg_catalog.jsonb_build_object(
    'app_user_id', v_target_uid,
    'business_date', v_bdate::text,
    'target_interview_date', v_tomorrow::text,
    'deadline_vn', to_char(v_pol.interview_confirm_deadline_vn, 'HH24:MI'),
    'confirmation', case when v_conf.confirmation_id is null then null else pg_catalog.to_jsonb(v_conf) end,
    'tomorrow_appointments', v_appts
  );
end;
$function$;

revoke all on function public.crm_daily_interview_get_confirmation_v1(uuid, uuid, date, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_daily_interview_get_confirmation_v1(uuid, uuid, date, uuid)
  to service_role;

-- 4.8 Submit Daily 21:00 Interview Confirmation
create or replace function public.crm_daily_interview_submit_confirmation_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_business_date date default null,
  p_confirmed_appointment_ids uuid[] default array[]::uuid[],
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
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_time_vn time := (v_now at time zone 'Asia/Ho_Chi_Minh')::time;
  v_bdate date := coalesce(p_business_date, v_today_vn);
  v_tomorrow date := v_bdate + 1;
  v_access jsonb;
  v_pol public.kpi_telesale_policy_versions%rowtype;
  v_expected_count integer := 0;
  v_valid_ids uuid[] := array[]::uuid[];
  v_on_time boolean := false;
  v_conf public.crm_daily_interview_confirmations%rowtype;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  v_access := public.kpi_telesale__internal_actor_access(p_app_user_id);
  if not coalesce((v_access->>'can_access')::boolean, false) then
    raise exception 'KPI_FORBIDDEN' using errcode = '42501';
  end if;

  if v_bdate > v_today_vn then
    raise exception 'KPI_VALIDATION_ERROR: cannot confirm future business_date' using errcode = 'PT400';
  end if;

  select p.* into v_pol from public.kpi_telesale_policy_versions p where p.is_active = true limit 1;

  select pg_catalog.count(*)::integer
    into v_expected_count
    from public.crm_appointments ap
    join public.crm_care_cycles cy on cy.care_cycle_id = ap.care_cycle_id
   where ap.appointment_kind = 'INTERVIEW'
     and ap.status in ('SCHEDULED', 'COMPLETED')
     and ap.scheduled_date_vn = v_tomorrow
     and (ap.created_by_app_user_id = p_app_user_id or cy.assigned_app_user_id = p_app_user_id);

  if coalesce(pg_catalog.array_length(p_confirmed_appointment_ids, 1), 0) > 0 then
    select coalesce(pg_catalog.array_agg(distinct ap.appointment_id), array[]::uuid[])
      into v_valid_ids
      from public.crm_appointments ap
      join public.crm_care_cycles cy on cy.care_cycle_id = ap.care_cycle_id
     where ap.appointment_id = any(p_confirmed_appointment_ids)
       and ap.appointment_kind = 'INTERVIEW'
       and ap.scheduled_date_vn = v_tomorrow
       and (ap.created_by_app_user_id = p_app_user_id or cy.assigned_app_user_id = p_app_user_id);
  end if;

  v_on_time := (v_today_vn = v_bdate and v_time_vn <= v_pol.interview_confirm_deadline_vn);

  insert into public.crm_daily_interview_confirmations (
    app_user_id,
    business_date,
    target_interview_date,
    expected_appointment_count,
    confirmed_appointment_count,
    confirmed_appointment_ids,
    confirmed_at,
    on_time,
    note
  )
  values (
    p_app_user_id,
    v_bdate,
    v_tomorrow,
    v_expected_count,
    coalesce(pg_catalog.array_length(v_valid_ids, 1), 0),
    v_valid_ids,
    v_now,
    v_on_time,
    nullif(pg_catalog.btrim(coalesce(p_note, '')), '')
  )
  on conflict (app_user_id, business_date) do update
    set expected_appointment_count = excluded.expected_appointment_count,
        confirmed_appointment_count = excluded.confirmed_appointment_count,
        confirmed_appointment_ids = excluded.confirmed_appointment_ids,
        confirmed_at = excluded.confirmed_at,
        on_time = (crm_daily_interview_confirmations.on_time or excluded.on_time),
        note = excluded.note
  returning * into v_conf;

  return pg_catalog.jsonb_build_object('confirmation', pg_catalog.to_jsonb(v_conf));
end;
$function$;

revoke all on function public.crm_daily_interview_submit_confirmation_v1(uuid, uuid, date, uuid[], text)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_daily_interview_submit_confirmation_v1(uuid, uuid, date, uuid[], text)
  to service_role;

-- 4.9 Recompute KPI Period (Manager/Admin triggered)
create or replace function public.kpi_telesale_recompute_period_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_period_month date default null,
  p_as_of_date date default null,
  p_target_app_user_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_today_vn date := (pg_catalog.clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date;
  v_month_start date := pg_catalog.date_trunc('month', coalesce(p_period_month, v_today_vn))::date;
  v_month_end date := ((v_month_start + interval '1 month - 1 day')::date);
  v_as_of date := least(v_month_end, coalesce(p_as_of_date, v_today_vn));
  v_pol public.kpi_telesale_policy_versions%rowtype;
  v_uid uuid;
  v_snap public.kpi_telesale_monthly_snapshots%rowtype;
  v_results jsonb := '[]'::jsonb;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  v_access := public.kpi_telesale__internal_actor_access(p_app_user_id);
  if not coalesce((v_access->>'can_manage_kpi')::boolean, false) then
    raise exception 'KPI_FORBIDDEN' using errcode = '42501';
  end if;

  select p.* into v_pol from public.kpi_telesale_policy_versions p where p.is_active = true limit 1;

  for v_uid in
    select u.app_user_id
      from public.crm_agent_dispatch_weights w
      join public.direct_entry_app_users u
        on u.app_user_id = w.app_user_id
       and u.enabled = true
     where w.is_telesale = true
       and (p_target_app_user_id is null or u.app_user_id = p_target_app_user_id)
     order by u.display_name asc
  loop
    v_snap := public.kpi_telesale__internal_compute_monthly(v_uid, v_month_start, v_as_of, v_pol);
    v_results := v_results || pg_catalog.jsonb_build_array(pg_catalog.to_jsonb(v_snap));
  end loop;

  return pg_catalog.jsonb_build_object(
    'period_month', v_month_start::text,
    'as_of_date', v_as_of::text,
    'policy_version', v_pol.version,
    'computed_count', pg_catalog.jsonb_array_length(v_results),
    'snapshots', v_results
  );
end;
$function$;

revoke all on function public.kpi_telesale_recompute_period_v1(uuid, uuid, date, date, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.kpi_telesale_recompute_period_v1(uuid, uuid, date, date, uuid)
  to service_role;

-- 4.10 Automated Cron Recompute (23:55 VN daily cron — service_role internal)
create or replace function public.kpi_telesale_recompute_cron_internal_v1(
  p_business_date date default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := (pg_catalog.clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date;
  v_bdate date := coalesce(p_business_date, v_today_vn);
  v_month_start date := pg_catalog.date_trunc('month', v_bdate)::date;
  v_pol public.kpi_telesale_policy_versions%rowtype;
  v_uid uuid;
  v_count integer := 0;
begin
  select p.* into v_pol from public.kpi_telesale_policy_versions p where p.is_active = true limit 1;

  for v_uid in
    select u.app_user_id
      from public.crm_agent_dispatch_weights w
      join public.direct_entry_app_users u
        on u.app_user_id = w.app_user_id
       and u.enabled = true
     where w.is_telesale = true
     order by u.app_user_id asc
  loop
    perform public.kpi_telesale__internal_compute_monthly(v_uid, v_month_start, v_bdate, v_pol);
    v_count := v_count + 1;
  end loop;

  return pg_catalog.jsonb_build_object(
    'business_date', v_bdate::text,
    'period_month', v_month_start::text,
    'policy_version', v_pol.version,
    'processed_telesale_count', v_count
  );
end;
$function$;

revoke all on function public.kpi_telesale_recompute_cron_internal_v1(date)
  from public, anon, authenticated, service_role;
grant execute on function public.kpi_telesale_recompute_cron_internal_v1(date)
  to service_role;

-- 4.11 Monthly Dashboard Read (Self-scoped for Telesale; All Telesales for Manager/BoD/HR)
create or replace function public.kpi_telesale_get_monthly_dashboard_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_period_month date default null,
  p_target_app_user_id uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_view_all boolean;
  v_today_vn date := (pg_catalog.clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date;
  v_month_start date := pg_catalog.date_trunc('month', coalesce(p_period_month, v_today_vn))::date;
  v_month_end date := ((v_month_start + interval '1 month - 1 day')::date);
  v_as_of date := least(v_month_end, v_today_vn);
  v_pol public.kpi_telesale_policy_versions%rowtype;
  v_uid uuid;
  v_effective_target uuid;
  v_snapshots jsonb := '[]'::jsonb;
  v_daily jsonb := '[]'::jsonb;
  v_adjustments jsonb := '[]'::jsonb;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  v_access := public.kpi_telesale__internal_actor_access(p_app_user_id);
  if not coalesce((v_access->>'can_access')::boolean, false) then
    raise exception 'KPI_FORBIDDEN' using errcode = '42501';
  end if;

  v_can_view_all := coalesce((v_access->>'can_view_all')::boolean, false);
  if not v_can_view_all then
    if p_target_app_user_id is not null and p_target_app_user_id <> p_app_user_id then
      raise exception 'KPI_FORBIDDEN' using errcode = '42501';
    end if;
    v_effective_target := p_app_user_id;
  else
    v_effective_target := p_target_app_user_id;
  end if;

  select p.* into v_pol from public.kpi_telesale_policy_versions p where p.is_active = true limit 1;

  -- Refresh OPEN snapshots in real time so self/manager views are always current
  for v_uid in
    select u.app_user_id
      from public.crm_agent_dispatch_weights w
      join public.direct_entry_app_users u
        on u.app_user_id = w.app_user_id
       and u.enabled = true
     where w.is_telesale = true
       and (v_effective_target is null or u.app_user_id = v_effective_target)
     order by u.display_name asc
  loop
    perform public.kpi_telesale__internal_compute_monthly(v_uid, v_month_start, v_as_of, v_pol);
  end loop;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.to_jsonb(ms) || pg_catalog.jsonb_build_object(
        'display_name', public.crm__internal_resolve_user_display_name(ms.app_user_id),
        'employee_code', op.employee_code
      )
      order by ms.final_work_kpi_score desc, ms.effective_eligible_workers desc, ms.app_user_id asc
    ),
    '[]'::jsonb
  )
    into v_snapshots
    from public.kpi_telesale_monthly_snapshots ms
    left join public.organization_account_person_links l
      on l.app_user_id = ms.app_user_id and l.ended_at is null
    left join public.organization_persons op
      on op.person_id = l.person_id
   where ms.period_month = v_month_start
     and (v_effective_target is null or ms.app_user_id = v_effective_target);

  select coalesce(
    pg_catalog.jsonb_agg(pg_catalog.to_jsonb(ds) order by ds.business_date desc, ds.app_user_id asc),
    '[]'::jsonb
  )
    into v_daily
    from public.kpi_telesale_daily_snapshots ds
   where ds.period_month = v_month_start
     and (v_effective_target is null or ds.app_user_id = v_effective_target);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.to_jsonb(adj) || pg_catalog.jsonb_build_object(
        'created_by_name', public.crm__internal_resolve_user_display_name(adj.created_by_app_user_id),
        'target_name', public.crm__internal_resolve_user_display_name(adj.app_user_id)
      )
      order by adj.created_at desc
    ),
    '[]'::jsonb
  )
    into v_adjustments
    from public.kpi_telesale_adjustments adj
   where adj.period_month = v_month_start
     and (v_effective_target is null or adj.app_user_id = v_effective_target);

  return pg_catalog.jsonb_build_object(
    'period_month', v_month_start::text,
    'as_of_date', v_as_of::text,
    'access', v_access,
    'policy', pg_catalog.to_jsonb(v_pol),
    'monthly_snapshots', v_snapshots,
    'daily_snapshots', v_daily,
    'adjustments', v_adjustments
  );
end;
$function$;

revoke all on function public.kpi_telesale_get_monthly_dashboard_v1(uuid, uuid, date, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.kpi_telesale_get_monthly_dashboard_v1(uuid, uuid, date, uuid)
  to service_role;

-- 4.12 Daily Detail Drill-down Read
create or replace function public.kpi_telesale_get_daily_detail_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_business_date date,
  p_target_app_user_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_target_uid uuid;
  v_snap public.kpi_telesale_daily_snapshots%rowtype;
  v_tasks jsonb := '[]'::jsonb;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  v_access := public.kpi_telesale__internal_actor_access(p_app_user_id);
  if not coalesce((v_access->>'can_access')::boolean, false) then
    raise exception 'KPI_FORBIDDEN' using errcode = '42501';
  end if;

  v_target_uid := coalesce(p_target_app_user_id, p_app_user_id);
  if v_target_uid <> p_app_user_id and not coalesce((v_access->>'can_view_all')::boolean, false) then
    raise exception 'KPI_FORBIDDEN' using errcode = '42501';
  end if;

  select ds.* into v_snap
    from public.kpi_telesale_daily_snapshots ds
   where ds.app_user_id = v_target_uid
     and ds.business_date = p_business_date;

  select coalesce(
    pg_catalog.jsonb_agg(pg_catalog.to_jsonb(t) order by t.milestone_code asc),
    '[]'::jsonb
  )
    into v_tasks
    from public.crm_post_hire_care_tasks t
   where t.assignee_app_user_id = v_target_uid
     and t.due_date = p_business_date;

  return pg_catalog.jsonb_build_object(
    'app_user_id', v_target_uid,
    'business_date', p_business_date::text,
    'snapshot', case when v_snap.snapshot_id is null then null else pg_catalog.to_jsonb(v_snap) end,
    'post_hire_tasks_due', v_tasks
  );
end;
$function$;

revoke all on function public.kpi_telesale_get_daily_detail_v1(uuid, uuid, date, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.kpi_telesale_get_daily_detail_v1(uuid, uuid, date, uuid)
  to service_role;

-- 4.13 Record Transparent Adjustment / Discipline Penalty / Violation Forfeiture
create or replace function public.kpi_telesale_record_adjustment_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_target_app_user_id uuid,
  p_period_month date,
  p_business_date date default null,
  p_adjustment_kind text default 'DISCIPLINE_PENALTY',
  p_points_delta numeric default -5,
  p_violation_clause text default null,
  p_reason text default null,
  p_reference_code text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_month_start date := pg_catalog.date_trunc('month', p_period_month)::date;
  v_kind text := upper(coalesce(nullif(pg_catalog.btrim(p_adjustment_kind), ''), ''));
  v_clause text := nullif(upper(pg_catalog.btrim(coalesce(p_violation_clause, ''))), '');
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_existing_status text;
  v_adj public.kpi_telesale_adjustments%rowtype;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  v_access := public.kpi_telesale__internal_actor_access(p_app_user_id);
  if not coalesce((v_access->>'can_manage_kpi')::boolean, false) then
    raise exception 'KPI_FORBIDDEN' using errcode = '42501';
  end if;

  if v_kind in ('BONUS_FORFEITED_VIOLATION', 'BONUS_FORFEIT_REVERSAL')
     and not coalesce((v_access->>'can_admin_policy')::boolean, false) then
    raise exception 'KPI_POLICY_FORBIDDEN' using errcode = '42501';
  end if;

  if v_reason is null or pg_catalog.char_length(v_reason) < 3 then
    raise exception 'KPI_VALIDATION_ERROR: reason is required (>= 3 chars)' using errcode = 'PT400';
  end if;

  select ms.status into v_existing_status
    from public.kpi_telesale_monthly_snapshots ms
   where ms.app_user_id = p_target_app_user_id
     and ms.period_month = v_month_start;

  if v_existing_status in ('LOCKED', 'APPROVED') then
    raise exception 'KPI_PERIOD_LOCKED' using errcode = 'PT409';
  end if;

  insert into public.kpi_telesale_adjustments (
    app_user_id,
    period_month,
    business_date,
    adjustment_kind,
    points_delta,
    violation_clause,
    reason,
    reference_code,
    created_by_app_user_id
  )
  values (
    p_target_app_user_id,
    v_month_start,
    p_business_date,
    v_kind,
    case
      when v_kind in ('BONUS_FORFEITED_VIOLATION', 'BONUS_FORFEIT_REVERSAL') then 0
      when v_kind = 'DISCIPLINE_PENALTY' then -pg_catalog.abs(coalesce(p_points_delta, 5))
      else coalesce(p_points_delta, 0)
    end,
    v_clause,
    v_reason,
    nullif(pg_catalog.btrim(coalesce(p_reference_code, '')), ''),
    p_app_user_id
  )
  returning * into v_adj;

  return pg_catalog.jsonb_build_object('adjustment', pg_catalog.to_jsonb(v_adj));
end;
$function$;

revoke all on function public.kpi_telesale_record_adjustment_v1(uuid, uuid, uuid, date, date, text, numeric, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.kpi_telesale_record_adjustment_v1(uuid, uuid, uuid, date, date, text, numeric, text, text, text)
  to service_role;

-- 4.14 Lock / Unlock / Approve Monthly Snapshot (Steps 3-4)
create or replace function public.kpi_telesale_transition_month_status_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_target_app_user_id uuid,
  p_period_month date,
  p_next_status text,
  p_approval_request_id uuid default null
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
  v_month_start date := pg_catalog.date_trunc('month', p_period_month)::date;
  v_next text := upper(coalesce(nullif(pg_catalog.btrim(p_next_status), ''), ''));
  v_snap public.kpi_telesale_monthly_snapshots%rowtype;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  v_access := public.kpi_telesale__internal_actor_access(p_app_user_id);
  if not coalesce((v_access->>'can_manage_kpi')::boolean, false) then
    raise exception 'KPI_FORBIDDEN' using errcode = '42501';
  end if;

  if v_next not in ('OPEN', 'LOCKED', 'APPROVED') then
    raise exception 'KPI_VALIDATION_ERROR: invalid status' using errcode = 'PT400';
  end if;

  if v_next in ('APPROVED', 'OPEN') and not coalesce((v_access->>'can_admin_policy')::boolean, false) then
    raise exception 'KPI_POLICY_FORBIDDEN' using errcode = '42501';
  end if;

  select ms.* into v_snap
    from public.kpi_telesale_monthly_snapshots ms
   where ms.app_user_id = p_target_app_user_id
     and ms.period_month = v_month_start
   for update;

  if not found then
    raise exception 'KPI_SNAPSHOT_NOT_FOUND' using errcode = 'PT404';
  end if;

  if v_snap.status = 'APPROVED' and v_next <> 'APPROVED' then
    raise exception 'KPI_SNAPSHOT_ALREADY_APPROVED' using errcode = 'PT409';
  end if;

  if v_next = 'APPROVED' and v_snap.status <> 'LOCKED' then
    raise exception 'KPI_MUST_LOCK_BEFORE_APPROVE' using errcode = 'PT409';
  end if;

  update public.kpi_telesale_monthly_snapshots ms
     set status = v_next,
         locked_by_app_user_id = case
           when v_next = 'LOCKED' then p_app_user_id
           when v_next = 'OPEN' then null
           else ms.locked_by_app_user_id
         end,
         locked_at = case
           when v_next = 'LOCKED' then v_now
           when v_next = 'OPEN' then null
           else ms.locked_at
         end,
         approved_by_app_user_id = case when v_next = 'APPROVED' then p_app_user_id else ms.approved_by_app_user_id end,
         approved_at = case when v_next = 'APPROVED' then v_now else ms.approved_at end,
         approval_request_id = coalesce(p_approval_request_id, ms.approval_request_id)
   where ms.snapshot_id = v_snap.snapshot_id
   returning * into v_snap;

  return pg_catalog.jsonb_build_object('snapshot', pg_catalog.to_jsonb(v_snap));
end;
$function$;

revoke all on function public.kpi_telesale_transition_month_status_v1(uuid, uuid, uuid, date, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.kpi_telesale_transition_month_status_v1(uuid, uuid, uuid, date, text, uuid)
  to service_role;

-- 4.15 Quarterly Bonus, 3-Month LCB Progression & Annual / 13th-Month Salary Calculator
create or replace function public.kpi_telesale_get_quarterly_and_annual_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_year integer default null,
  p_quarter integer default null,
  p_target_app_user_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_view_all boolean;
  v_today_vn date := (pg_catalog.clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date;
  v_year integer := coalesce(p_year, extract(year from v_today_vn)::integer);
  v_quarter integer := coalesce(p_quarter, extract(quarter from v_today_vn)::integer);
  v_q_start date;
  v_q_end date;
  v_y_start date;
  v_y_end date;
  v_effective_target uuid;
  v_pol public.kpi_telesale_policy_versions%rowtype;
  v_items jsonb := '[]'::jsonb;
  v_u record;

  v_q_months integer;
  v_q_avg_score numeric(6, 2);
  v_q_avg_workers numeric(8, 2);
  v_q_forfeited boolean;
  v_q_grade text;
  v_q_grade_label text;
  v_q_bonus bigint;

  v_lcb_raw_level integer;
  v_lcb_rec_level integer;
  v_lcb_rec_salary bigint;
  v_lcb_stepped_down boolean;

  v_y_months_with_snap integer;
  v_y_avg_score numeric(6, 2);
  v_y_avg_workers numeric(8, 2);
  v_y_forfeited boolean;
  v_y_grade text;
  v_y_grade_label text;
  v_y_annual_bonus bigint;

  v_joined_on date;
  v_months_worked integer;
  v_n_factor numeric(8, 4);
  v_t13_raw_level integer;
  v_t13_eff_level integer;
  v_t13_label text;
  v_t13_k numeric(6, 4);
  v_t13_stepped_down boolean;
  v_lcb_dec bigint;
  v_current_level integer;
  v_t13_bonus bigint;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  v_access := public.kpi_telesale__internal_actor_access(p_app_user_id);
  if not coalesce((v_access->>'can_access')::boolean, false) then
    raise exception 'KPI_FORBIDDEN' using errcode = '42501';
  end if;

  if v_quarter < 1 or v_quarter > 4 then
    raise exception 'KPI_VALIDATION_ERROR: quarter must be 1..4' using errcode = 'PT400';
  end if;

  v_can_view_all := coalesce((v_access->>'can_view_all')::boolean, false);
  if not v_can_view_all then
    if p_target_app_user_id is not null and p_target_app_user_id <> p_app_user_id then
      raise exception 'KPI_FORBIDDEN' using errcode = '42501';
    end if;
    v_effective_target := p_app_user_id;
  else
    v_effective_target := p_target_app_user_id;
  end if;

  v_q_start := pg_catalog.make_date(v_year, ((v_quarter - 1) * 3) + 1, 1);
  v_q_end := ((v_q_start + interval '3 months - 1 day')::date);
  v_y_start := pg_catalog.make_date(v_year, 1, 1);
  v_y_end := pg_catalog.make_date(v_year, 12, 31);

  select p.* into v_pol from public.kpi_telesale_policy_versions p where p.is_active = true limit 1;

  for v_u in
    select u.app_user_id,
           public.crm__internal_resolve_user_display_name(u.app_user_id) as display_name,
           op.employee_code,
           op.joined_on
      from public.crm_agent_dispatch_weights w
      join public.direct_entry_app_users u
        on u.app_user_id = w.app_user_id
       and u.enabled = true
      left join public.organization_account_person_links l
        on l.app_user_id = u.app_user_id and l.ended_at is null
      left join public.organization_persons op
        on op.person_id = l.person_id
     where w.is_telesale = true
       and (v_effective_target is null or u.app_user_id = v_effective_target)
     order by u.display_name asc
  loop
    -- Current LCB as of year end
    select cp.salary_level, cp.base_salary_vnd
      into v_current_level, v_lcb_dec
      from public.kpi_employee_compensation_profiles cp
     where cp.app_user_id = v_u.app_user_id
       and cp.effective_from <= v_y_end
     order by cp.effective_from desc, cp.created_at desc
     limit 1;

    v_current_level := coalesce(v_current_level, 1);
    v_lcb_dec := coalesce(v_lcb_dec, (v_pol.allowance_defaults_json->>'base_salary_vnd')::bigint, 6000000);

    -- Quarterly aggregation
    select pg_catalog.count(*)::integer,
           coalesce(pg_catalog.round(pg_catalog.avg(ms.final_work_kpi_score), 2), 0),
           coalesce(pg_catalog.round(pg_catalog.avg(ms.effective_eligible_workers), 2), 0),
           coalesce(bool_or(ms.bonus_forfeited), false)
      into v_q_months, v_q_avg_score, v_q_avg_workers, v_q_forfeited
      from public.kpi_telesale_monthly_snapshots ms
     where ms.app_user_id = v_u.app_user_id
       and ms.period_month between v_q_start and v_q_end;

    select elem->>'grade',
           elem->>'label',
           coalesce((elem->>'quarterly_bonus_vnd')::bigint, 0)
      into v_q_grade, v_q_grade_label, v_q_bonus
      from pg_catalog.jsonb_array_elements(v_pol.work_kpi_grade_tiers_json) as elem
     where v_q_avg_score >= (elem->>'min_score')::numeric
     order by (elem->>'min_score')::numeric desc
     limit 1;

    if v_q_months = 0 or v_q_forfeited then
      v_q_bonus := 0;
    end if;

    -- 3-Month LCB progression (Excel rows 44-55: contiguous [10,20), [20,50), ..., [180,∞))
    select (elem->>'level')::integer
      into v_lcb_raw_level
      from pg_catalog.jsonb_array_elements(v_pol.base_salary_tiers_json) as elem
     where v_q_avg_workers >= (elem->>'min_workers')::numeric
     order by (elem->>'min_workers')::numeric desc
     limit 1;

    v_lcb_stepped_down := false;
    if v_lcb_raw_level is null then
      v_lcb_rec_level := v_current_level;
    elsif v_q_avg_score < 85 then
      v_lcb_rec_level := greatest(1, v_lcb_raw_level - 1);
      v_lcb_stepped_down := (v_lcb_rec_level < v_lcb_raw_level);
    else
      v_lcb_rec_level := v_lcb_raw_level;
    end if;

    select (elem->>'base_salary_vnd')::bigint
      into v_lcb_rec_salary
      from pg_catalog.jsonb_array_elements(v_pol.base_salary_tiers_json) as elem
     where (elem->>'level')::integer = v_lcb_rec_level
     limit 1;

    -- Annual & 13th-month Salary (Excel rows 57-85)
    select pg_catalog.count(*)::integer,
           coalesce(pg_catalog.round(pg_catalog.avg(ms.final_work_kpi_score), 2), 0),
           coalesce(pg_catalog.round(pg_catalog.avg(ms.effective_eligible_workers), 2), 0),
           coalesce(bool_or(ms.bonus_forfeited), false)
      into v_y_months_with_snap, v_y_avg_score, v_y_avg_workers, v_y_forfeited
      from public.kpi_telesale_monthly_snapshots ms
     where ms.app_user_id = v_u.app_user_id
       and ms.period_month between v_y_start and v_y_end;

    select elem->>'grade',
           elem->>'label',
           coalesce((elem->>'annual_bonus_vnd')::bigint, 0)
      into v_y_grade, v_y_grade_label, v_y_annual_bonus
      from pg_catalog.jsonb_array_elements(v_pol.work_kpi_grade_tiers_json) as elem
     where v_y_avg_score >= (elem->>'min_score')::numeric
     order by (elem->>'min_score')::numeric desc
     limit 1;

    if v_y_months_with_snap = 0 or v_y_forfeited then
      v_y_annual_bonus := 0;
    end if;

    -- Working months in p_year (N = months_worked / 12)
    v_joined_on := v_u.joined_on;
    if v_joined_on is null or v_joined_on <= v_y_start then
      v_months_worked := 12;
    elsif v_joined_on > v_y_end then
      v_months_worked := 0;
    else
      v_months_worked := greatest(
        0,
        least(
          12,
          (12 - extract(month from v_joined_on)::integer)
          + (case when extract(day from v_joined_on)::integer <= 15 then 1 else 0 end)
        )
      );
    end if;
    v_n_factor := pg_catalog.round(v_months_worked::numeric / 12.0, 4);

    select (elem->>'level')::integer
      into v_t13_raw_level
      from pg_catalog.jsonb_array_elements(v_pol.thirteenth_month_tiers_json) as elem
     where v_y_avg_workers >= (elem->>'min_workers')::numeric
     order by (elem->>'min_workers')::numeric desc
     limit 1;

    v_t13_raw_level := coalesce(v_t13_raw_level, 0);
    v_t13_stepped_down := false;
    if v_y_avg_score < 85 and v_t13_raw_level > 0 then
      v_t13_eff_level := v_t13_raw_level - 1;
      v_t13_stepped_down := true;
    else
      v_t13_eff_level := v_t13_raw_level;
    end if;

    select elem->>'label', (elem->>'multiplier')::numeric(6, 4)
      into v_t13_label, v_t13_k
      from pg_catalog.jsonb_array_elements(v_pol.thirteenth_month_tiers_json) as elem
     where (elem->>'level')::integer = v_t13_eff_level
     limit 1;

    v_t13_k := coalesce(v_t13_k, 0.80);
    v_t13_bonus := case
      when v_y_forfeited or v_months_worked = 0 then 0::bigint
      else pg_catalog.round(v_lcb_dec::numeric * v_t13_k * v_n_factor)::bigint
    end;

    v_items := v_items || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'app_user_id', v_u.app_user_id,
        'display_name', v_u.display_name,
        'employee_code', v_u.employee_code,
        'joined_on', case when v_joined_on is null then null else v_joined_on::text end,
        'current_salary_level', v_current_level,
        'current_base_salary_vnd', v_lcb_dec,
        'quarterly', pg_catalog.jsonb_build_object(
          'year', v_year,
          'quarter', v_quarter,
          'months_evaluated', v_q_months,
          'avg_work_kpi_score', v_q_avg_score,
          'avg_eligible_workers', v_q_avg_workers,
          'grade', coalesce(v_q_grade, 'FAIL'),
          'grade_label', coalesce(v_q_grade_label, 'Không đạt'),
          'bonus_forfeited', v_q_forfeited,
          'quarterly_work_kpi_bonus_vnd', coalesce(v_q_bonus, 0),
          'lcb_raw_level', v_lcb_raw_level,
          'lcb_recommended_level', v_lcb_rec_level,
          'lcb_recommended_salary_vnd', coalesce(v_lcb_rec_salary, v_lcb_dec),
          'lcb_stepped_down_due_to_low_kpi', v_lcb_stepped_down
        ),
        'annual', pg_catalog.jsonb_build_object(
          'year', v_year,
          'months_evaluated', v_y_months_with_snap,
          'avg_work_kpi_score', v_y_avg_score,
          'avg_eligible_workers', v_y_avg_workers,
          'grade', coalesce(v_y_grade, 'FAIL'),
          'grade_label', coalesce(v_y_grade_label, 'Không đạt'),
          'bonus_forfeited', v_y_forfeited,
          'annual_work_kpi_bonus_vnd', coalesce(v_y_annual_bonus, 0),
          'months_worked_in_year', v_months_worked,
          'n_factor', v_n_factor,
          't13_raw_level', v_t13_raw_level,
          't13_effective_level', v_t13_eff_level,
          't13_level_label', coalesce(v_t13_label, 'Yếu/kém'),
          't13_k_multiplier', v_t13_k,
          't13_stepped_down_due_to_low_kpi', v_t13_stepped_down,
          'thirteenth_month_bonus_vnd', v_t13_bonus
        )
      )
    );
  end loop;

  return pg_catalog.jsonb_build_object(
    'year', v_year,
    'quarter', v_quarter,
    'policy_version', v_pol.version,
    'items', v_items
  );
end;
$function$;

revoke all on function public.kpi_telesale_get_quarterly_and_annual_v1(uuid, uuid, integer, integer, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.kpi_telesale_get_quarterly_and_annual_v1(uuid, uuid, integer, integer, uuid)
  to service_role;

-- -----------------------------------------------------------------------------
-- 5. Bounded Backfill of Post-Hire Care Tasks for Active Telesale Entries (Last 14 Days)
-- -----------------------------------------------------------------------------
do $backfill_post_hire$
declare
  v_entry_id uuid;
begin
  for v_entry_id in
    select distinct e.entry_id
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
       and s.state = 'SUBMITTED'
     where e.voided_at is null
       and e.deleted_at is null
       and e.intake_confirmation_status = 'CONFIRMED'
       and e.counts_for_recruitment_kpi = true
       and e.first_work_date >= ((pg_catalog.clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date - 14)
       and (
         exists (
           select 1
             from public.crm_agent_dispatch_weights w
             join public.direct_entry_app_user_recruiter_links rl
               on rl.app_user_id = w.app_user_id
            where w.is_telesale = true
              and rl.recruiter_id = e.recruiter_id
         )
         or exists (
           select 1
             from public.crm_conversions cv
             join public.crm_agent_dispatch_weights w
               on w.app_user_id = cv.marketing_owner_app_user_id
            where cv.entry_id = e.entry_id
              and cv.status = 'CONFIRMED'
              and w.is_telesale = true
         )
       )
  loop
    perform public.crm__internal_sync_post_hire_care_tasks_for_entry(v_entry_id);
  end loop;
end;
$backfill_post_hire$;

-- -----------------------------------------------------------------------------
-- 6. Owner Alignment (to owner of public.direct_entries, guarded by SET role check)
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
    raise exception 'TELESALE_KPI_OWNER_LOOKUP_FAILED' using errcode = '55000';
  end if;

  if not pg_catalog.pg_has_role(current_user, v_owner_oid, 'SET') then
    return;
  end if;

  for v_obj in
    select pg_catalog.quote_ident(n.nspname) || '.' || pg_catalog.quote_ident(c.relname) as tbl
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind = 'r'
       and c.relname in (
         'kpi_telesale_policy_versions',
         'kpi_employee_compensation_profiles',
         'crm_post_hire_care_tasks',
         'crm_daily_interview_confirmations',
         'kpi_telesale_adjustments',
         'kpi_telesale_daily_snapshots',
         'kpi_telesale_monthly_snapshots'
       )
       and c.relowner is distinct from v_owner_oid
  loop
    execute pg_catalog.format('alter table %s owner to %I', v_obj.tbl, v_owner);
  end loop;

  for v_obj in
    select p.oid::regprocedure as sig
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proowner is distinct from v_owner_oid
       and (
         p.proname like 'kpi\_telesale\_%' escape '\'
         or p.proname like 'crm\_post\_hire\_%' escape '\'
         or p.proname like 'crm\_daily\_interview\_%' escape '\'
         or p.proname in (
           'crm__internal_sync_post_hire_care_tasks_for_entry',
           'crm__internal_trg_post_hire_from_entry',
           'crm__internal_trg_post_hire_from_submission',
           'crm__internal_trg_post_hire_from_status',
           'crm__internal_trg_post_hire_from_conversion'
         )
       )
  loop
    execute pg_catalog.format('alter function %s owner to %I', v_obj.sig, v_owner);
  end loop;
end;
$owner_align$;

-- -----------------------------------------------------------------------------
-- 7. Fail-Closed Postcheck (RLS + ACL + Default Policy Verification)
-- -----------------------------------------------------------------------------
do $postcheck$
declare
  v_tbl text;
  v_rls boolean;
  v_force boolean;
  v_sig text;
  v_oid oid;
  v_internal_sigs text[] := array[
    'public.kpi_telesale__internal_add_working_days(date,integer)',
    'public.kpi_telesale__internal_count_working_days(date,date)',
    'public.kpi_telesale__internal_actor_access(uuid)',
    'public.kpi_telesale__internal_eval_labor_commission(jsonb,text,integer)',
    'public.kpi_telesale__internal_user_hired_entries(uuid,date,date,date)',
    'public.kpi_telesale__internal_compute_daily(uuid,date,kpi_telesale_policy_versions)',
    'public.kpi_telesale__internal_compute_monthly(uuid,date,date,kpi_telesale_policy_versions)',
    'public.crm__internal_sync_post_hire_care_tasks_for_entry(uuid)',
    'public.crm__internal_trg_post_hire_from_entry()',
    'public.crm__internal_trg_post_hire_from_submission()',
    'public.crm__internal_trg_post_hire_from_status()',
    'public.crm__internal_trg_post_hire_from_conversion()'
  ];
  v_service_sigs text[] := array[
    'public.kpi_telesale_resolve_actor_access_v1(uuid,uuid)',
    'public.kpi_telesale_get_policy_v1(uuid,uuid)',
    'public.kpi_telesale_create_policy_version_v1(uuid,uuid,jsonb,text)',
    'public.kpi_telesale_upsert_compensation_profile_v1(uuid,uuid,uuid,integer,bigint,date,jsonb,text)',
    'public.crm_post_hire_list_tasks_v1(uuid,uuid,uuid,text,date,date,integer)',
    'public.crm_post_hire_complete_task_v1(uuid,uuid,uuid,text,integer,text,integer)',
    'public.crm_daily_interview_get_confirmation_v1(uuid,uuid,date,uuid)',
    'public.crm_daily_interview_submit_confirmation_v1(uuid,uuid,date,uuid[],text)',
    'public.kpi_telesale_recompute_period_v1(uuid,uuid,date,date,uuid)',
    'public.kpi_telesale_recompute_cron_internal_v1(date)',
    'public.kpi_telesale_get_monthly_dashboard_v1(uuid,uuid,date,uuid)',
    'public.kpi_telesale_get_daily_detail_v1(uuid,uuid,date,uuid)',
    'public.kpi_telesale_record_adjustment_v1(uuid,uuid,uuid,date,date,text,numeric,text,text,text)',
    'public.kpi_telesale_transition_month_status_v1(uuid,uuid,uuid,date,text,uuid)',
    'public.kpi_telesale_get_quarterly_and_annual_v1(uuid,uuid,integer,integer,uuid)'
  ];
begin
  foreach v_tbl in array array[
    'kpi_telesale_policy_versions',
    'kpi_employee_compensation_profiles',
    'crm_post_hire_care_tasks',
    'crm_daily_interview_confirmations',
    'kpi_telesale_adjustments',
    'kpi_telesale_daily_snapshots',
    'kpi_telesale_monthly_snapshots'
  ]
  loop
    select c.relrowsecurity, c.relforcerowsecurity
      into v_rls, v_force
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = v_tbl
       and c.relkind = 'r';

    if not found or not coalesce(v_rls, false) or not coalesce(v_force, false) then
      raise exception 'TELESALE_KPI_RLS_POSTCHECK_FAILED: %', v_tbl using errcode = '55000';
    end if;
  end loop;

  if not exists (select 1 from public.kpi_telesale_policy_versions where is_active = true) then
    raise exception 'TELESALE_KPI_ACTIVE_POLICY_MISSING' using errcode = '55000';
  end if;

  foreach v_sig in array v_internal_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'TELESALE_KPI_INTERNAL_FN_MISSING: %', v_sig using errcode = '55000';
    end if;
    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'TELESALE_KPI_INTERNAL_GRANT_LEAK: %', v_sig using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'TELESALE_KPI_SERVICE_RPC_MISSING: %', v_sig using errcode = '55000';
    end if;
    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'TELESALE_KPI_SERVICE_GRANT_INVALID: %', v_sig using errcode = '55000';
    end if;
  end loop;
end;
$postcheck$;

commit;
