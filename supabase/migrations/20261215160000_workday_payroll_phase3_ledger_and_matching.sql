-- =============================================================================
-- Workday Payroll & Reconciliation - Phase 3: Ledger, Aliases, Policies & Matching
-- Migration #353
--
-- Additive forward migration introducing:
--   1. 7 Group B tables (FORCE RLS, 0 client policies, REVOKE ALL):
--      - public.workday_recon_periods (independent of finance_accounting_periods)
--      - public.payroll_company_aliases
--      - public.payroll_recruiter_aliases
--      - public.workday_recon_policies (immutable versions + rule CHECK guard)
--      - public.payroll_import_batches
--      - public.payroll_import_rows (never returns extracted_cccd_hash to clients)
--      - public.payroll_import_row_metrics
--   2. Internal RBAC, normalization, and validation helpers (0 EXECUTE grants).
--   3. 20 service_role-only RPCs (workday_payroll_*_v1).
--   4. Owner alignment ($owner_align$) and fail-closed $postcheck$.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Pure Immutable Validation & Key Normalization Helpers (0 grants)
-- -----------------------------------------------------------------------------
create or replace function public.workday_payroll__internal_normalize_key(
  p_raw text
)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  select pg_catalog.btrim(
    pg_catalog.regexp_replace(
      pg_catalog.lower(
        pg_catalog.regexp_replace(
          pg_catalog.translate(
            pg_catalog.normalize(coalesce(p_raw, ''), 'NFD'),
            pg_catalog.chr(273) || pg_catalog.chr(272),
            'dD'
          ),
          '[' || pg_catalog.chr(768) || '-' || pg_catalog.chr(879) || ']',
          '',
          'g'
        )
      ),
      '[^a-z0-9]+',
      ' ',
      'g'
    )
  );
$function$;

revoke all on function public.workday_payroll__internal_normalize_key(text)
  from public, anon, authenticated, service_role;

create or replace function public.workday_payroll__internal_valid_policy_rules(
  p_rules jsonb
)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog
as $function$
declare
  v_elem jsonb;
begin
  if p_rules is null or pg_catalog.jsonb_typeof(p_rules) <> 'array' then
    return false;
  end if;

  for v_elem in select value from pg_catalog.jsonb_array_elements(p_rules)
  loop
    if pg_catalog.jsonb_typeof(v_elem) <> 'object' then
      return false;
    end if;

    if pg_catalog.btrim(coalesce(v_elem->>'rule_code', '')) = ''
       or pg_catalog.btrim(coalesce(v_elem->>'label', '')) = '' then
      return false;
    end if;

    if coalesce(v_elem->>'metric', '') not in (
      'total_workdays',
      'hc_workdays',
      'cn_workdays',
      'holiday_workdays',
      'prev_month_workdays',
      'total_hours'
    ) then
      return false;
    end if;

    if coalesce(v_elem->>'operator', '') not in ('>', '>=', '<', '<=') then
      return false;
    end if;

    if not (v_elem ? 'threshold') or pg_catalog.jsonb_typeof(v_elem->'threshold') <> 'number' then
      return false;
    end if;
  end loop;

  return true;
end;
$function$;

revoke all on function public.workday_payroll__internal_valid_policy_rules(jsonb)
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Group B Tables (7 tables, FORCE RLS, 0 client policies, REVOKE ALL)
-- -----------------------------------------------------------------------------
create table if not exists public.workday_recon_periods (
  period_id uuid primary key default gen_random_uuid(),
  period_code text not null unique
    constraint workday_recon_periods_code_chk check (period_code ~ '^[0-9]{4}-[0-9]{2}(-[A-Z0-9_]+)?$'),
  label text not null
    constraint workday_recon_periods_label_chk
    check (pg_catalog.btrim(label) = label and pg_catalog.length(label) between 2 and 120),
  default_start_date date not null,
  default_end_date date not null,
  status text not null default 'OPEN'
    constraint workday_recon_periods_status_chk check (status in ('OPEN', 'CLOSED')),
  created_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint workday_recon_periods_dates_chk check (default_end_date >= default_start_date)
);

create index if not exists workday_recon_periods_status_start_idx
  on public.workday_recon_periods (status, default_start_date desc, period_code desc);

alter table public.workday_recon_periods enable row level security;
alter table public.workday_recon_periods force row level security;
revoke all on table public.workday_recon_periods from public, anon, authenticated, service_role;

create table if not exists public.payroll_company_aliases (
  alias_id uuid primary key default gen_random_uuid(),
  raw_alias text not null
    constraint payroll_company_aliases_raw_chk
    check (pg_catalog.btrim(raw_alias) = raw_alias and pg_catalog.length(raw_alias) between 1 and 200),
  normalized_alias text not null unique
    constraint payroll_company_aliases_norm_chk
    check (pg_catalog.btrim(normalized_alias) = normalized_alias and pg_catalog.length(normalized_alias) between 1 and 200),
  project_id text not null
    references public.direct_entry_projects(project_id) on delete restrict,
  active boolean not null default true,
  created_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index if not exists payroll_company_aliases_project_idx
  on public.payroll_company_aliases (project_id, active);

alter table public.payroll_company_aliases enable row level security;
alter table public.payroll_company_aliases force row level security;
revoke all on table public.payroll_company_aliases from public, anon, authenticated, service_role;

create table if not exists public.payroll_recruiter_aliases (
  alias_id uuid primary key default gen_random_uuid(),
  raw_alias text not null
    constraint payroll_recruiter_aliases_raw_chk
    check (pg_catalog.btrim(raw_alias) = raw_alias and pg_catalog.length(raw_alias) between 1 and 200),
  normalized_alias text not null unique
    constraint payroll_recruiter_aliases_norm_chk
    check (pg_catalog.btrim(normalized_alias) = normalized_alias and pg_catalog.length(normalized_alias) between 1 and 200),
  app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  recruiter_id text null,
  pool_code text null
    constraint payroll_recruiter_aliases_pool_chk check (pool_code is null or pool_code = 'SYSTEM_POOL'),
  active boolean not null default true,
  created_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint payroll_recruiter_aliases_target_chk check (app_user_id is not null or pool_code = 'SYSTEM_POOL')
);

create index if not exists payroll_recruiter_aliases_user_idx
  on public.payroll_recruiter_aliases (app_user_id)
  where app_user_id is not null;

alter table public.payroll_recruiter_aliases enable row level security;
alter table public.payroll_recruiter_aliases force row level security;
revoke all on table public.payroll_recruiter_aliases from public, anon, authenticated, service_role;

create table if not exists public.workday_recon_policies (
  policy_id uuid primary key default gen_random_uuid(),
  project_id text not null
    references public.direct_entry_projects(project_id) on delete restrict,
  labor_type text not null
    constraint workday_recon_policies_labor_chk check (labor_type in ('TEMPORARY', 'PERMANENT', 'ALL')),
  version integer not null
    constraint workday_recon_policies_version_chk check (version >= 1),
  effective_from date not null,
  effective_to date null
    constraint workday_recon_policies_dates_chk check (effective_to is null or effective_to >= effective_from),
  cutoff_start_day integer not null default 1
    constraint workday_recon_policies_cutoff_chk check (cutoff_start_day between 1 and 28),
  carryover_prev_month_days integer not null default 0
    constraint workday_recon_policies_carryover_chk check (carryover_prev_month_days between 0 and 15),
  daily_standard_rate_vnd numeric(14, 2) null
    constraint workday_recon_policies_rate_chk check (daily_standard_rate_vnd is null or daily_standard_rate_vnd >= 0),
  rules jsonb not null default '[]'::jsonb
    constraint workday_recon_policies_rules_chk check (public.workday_payroll__internal_valid_policy_rules(rules)),
  is_active boolean not null default true,
  created_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint workday_recon_policies_proj_labor_ver_uniq unique (project_id, labor_type, version)
);

create unique index if not exists workday_recon_policies_active_uidx
  on public.workday_recon_policies (project_id, labor_type)
  where is_active = true;

alter table public.workday_recon_policies enable row level security;
alter table public.workday_recon_policies force row level security;
revoke all on table public.workday_recon_policies from public, anon, authenticated, service_role;

create or replace function public.workday_payroll__internal_guard_policy_immutability()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if tg_op = 'DELETE' then
    raise exception 'WORKDAY_POLICY_IMMUTABLE' using errcode = '55000';
  end if;

  if new.policy_id is distinct from old.policy_id
     or new.project_id is distinct from old.project_id
     or new.labor_type is distinct from old.labor_type
     or new.version is distinct from old.version
     or new.effective_from is distinct from old.effective_from
     or new.cutoff_start_day is distinct from old.cutoff_start_day
     or new.carryover_prev_month_days is distinct from old.carryover_prev_month_days
     or new.daily_standard_rate_vnd is distinct from old.daily_standard_rate_vnd
     or new.rules is distinct from old.rules
     or new.created_by_app_user_id is distinct from old.created_by_app_user_id
     or new.created_at is distinct from old.created_at
     or (old.is_active = false and new.is_active = true) then
    raise exception 'WORKDAY_POLICY_IMMUTABLE' using errcode = '55000';
  end if;

  return new;
end;
$function$;

revoke all on function public.workday_payroll__internal_guard_policy_immutability()
  from public, anon, authenticated, service_role;

drop trigger if exists workday_recon_policies_immutable_trg on public.workday_recon_policies;
create trigger workday_recon_policies_immutable_trg
  before update or delete on public.workday_recon_policies
  for each row
  execute function public.workday_payroll__internal_guard_policy_immutability();

create table if not exists public.payroll_import_batches (
  batch_id uuid primary key default gen_random_uuid(),
  period_id uuid not null
    references public.workday_recon_periods(period_id) on delete restrict,
  revision integer not null
    constraint payroll_import_batches_rev_chk check (revision >= 1),
  file_name text not null
    constraint payroll_import_batches_filename_chk
    check (pg_catalog.btrim(file_name) = file_name and pg_catalog.length(file_name) between 1 and 255),
  file_sha256 text not null
    constraint payroll_import_batches_sha_chk check (file_sha256 ~ '^[0-9a-f]{64}$'),
  r2_object_key text not null
    constraint payroll_import_batches_r2_chk
    check (pg_catalog.btrim(r2_object_key) = r2_object_key and pg_catalog.length(r2_object_key) between 3 and 512),
  file_size_bytes bigint not null
    constraint payroll_import_batches_size_chk check (file_size_bytes > 0 and file_size_bytes <= 52428800),
  schema_version text not null default 'schema_v1'
    constraint payroll_import_batches_schema_chk check (schema_version = 'schema_v1'),
  status text not null default 'RECEIVED'
    constraint payroll_import_batches_status_chk
    check (status in ('RECEIVED', 'VALIDATED', 'NEEDS_REVIEW', 'PUBLISHED', 'REJECTED')),
  is_stale boolean not null default false,
  summary_json jsonb not null default '{}'::jsonb,
  uploaded_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  published_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  published_at timestamptz,
  rejected_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  rejected_at timestamptz,
  rejection_reason text,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint payroll_import_batches_period_rev_uniq unique (period_id, revision)
);

create index if not exists payroll_import_batches_period_status_idx
  on public.payroll_import_batches (period_id, status, revision desc);

alter table public.payroll_import_batches enable row level security;
alter table public.payroll_import_batches force row level security;
revoke all on table public.payroll_import_batches from public, anon, authenticated, service_role;

create table if not exists public.payroll_import_rows (
  row_id uuid primary key default gen_random_uuid(),
  batch_id uuid not null
    references public.payroll_import_batches(batch_id) on delete restrict,
  period_id uuid not null
    references public.workday_recon_periods(period_id) on delete restrict,
  sheet_name text not null,
  row_index integer not null
    constraint payroll_import_rows_idx_chk check (row_index >= 1),
  company_raw text not null,
  project_id text null
    references public.direct_entry_projects(project_id) on delete restrict,
  worker_name_raw text not null,
  worker_name_norm text not null,
  factory_worker_code_raw text null,
  extracted_cccd_hash text null
    constraint payroll_import_rows_cccd_hash_chk
    check (extracted_cccd_hash is null or extracted_cccd_hash ~ '^[0-9a-f]{64}$'),
  join_date date null,
  leave_date date null,
  recruiter_raw text not null default '',
  resolved_recruiter_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  recruiter_pool_code text null
    constraint payroll_import_rows_pool_chk check (recruiter_pool_code is null or recruiter_pool_code = 'SYSTEM_POOL'),
  prev_month_workdays numeric(10, 2),
  hc_workdays numeric(10, 2),
  cn_workdays numeric(10, 2),
  holiday_workdays numeric(10, 2),
  total_workdays numeric(10, 2),
  total_hours numeric(10, 2),
  note_raw text null,
  resolved_worker_id uuid null
    references public.worker_profiles(worker_id) on delete restrict,
  match_tier text not null default 'UNMATCHED'
    constraint payroll_import_rows_tier_chk
    check (match_tier in ('AUTO_DETERMINISTIC', 'AI_SUGGESTED', 'CONFIRMED_MANUAL', 'AMBIGUOUS', 'UNMATCHED')),
  match_score numeric(5, 2),
  match_candidates_json jsonb not null default '[]'::jsonb,
  ai_match_candidates jsonb not null default '[]'::jsonb,
  has_duplicate_name_in_project boolean not null default false,
  parse_issues jsonb not null default '[]'::jsonb,
  raw_row jsonb not null default '{}'::jsonb,
  is_stale boolean not null default false,
  confirmed_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  confirmed_at timestamptz null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint payroll_import_rows_batch_sheet_row_uniq unique (batch_id, sheet_name, row_index)
);

create index if not exists payroll_import_rows_batch_proj_tier_idx
  on public.payroll_import_rows (batch_id, project_id, match_tier, row_index);

create index if not exists payroll_import_rows_worker_idx
  on public.payroll_import_rows (resolved_worker_id)
  where resolved_worker_id is not null;

alter table public.payroll_import_rows enable row level security;
alter table public.payroll_import_rows force row level security;
revoke all on table public.payroll_import_rows from public, anon, authenticated, service_role;

create table if not exists public.payroll_import_row_metrics (
  metric_id uuid primary key default gen_random_uuid(),
  row_id uuid not null
    references public.payroll_import_rows(row_id) on delete restrict,
  metric_code text not null,
  business_month text not null
    constraint payroll_import_row_metrics_month_chk check (business_month ~ '^[0-9]{4}-[0-9]{2}$'),
  numeric_value numeric(12, 4),
  unit text not null,
  source_column text not null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint payroll_import_row_metrics_uniq unique (row_id, metric_code, business_month)
);

alter table public.payroll_import_row_metrics enable row level security;
alter table public.payroll_import_row_metrics force row level security;
revoke all on table public.payroll_import_row_metrics from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Internal RBAC, Summary & Matching Helpers (0 EXECUTE grants)
-- -----------------------------------------------------------------------------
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

  return pg_catalog.jsonb_build_object(
    'app_user_id', v_user.app_user_id,
    'display_name', v_access->>'display_name',
    'employee_code', v_access->>'employee_code',
    'is_full_admin', v_is_full_admin,
    'can_manage_payroll', v_can_manage,
    'can_read_all_projects', v_can_read_all,
    'is_project_scoped_readonly', (not v_can_read_all),
    'managed_project_ids', pg_catalog.to_jsonb(v_pm_ids),
    'accountant_project_ids', pg_catalog.to_jsonb(v_acct_ids),
    'recruited_project_ids', pg_catalog.to_jsonb(v_recruited_ids),
    'allowed_project_ids', pg_catalog.to_jsonb(v_allowed_ids)
  );
end;
$function$;

revoke all on function public.workday_payroll__internal_resolve_actor_scope(text, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.workday_payroll__internal_assert_manager(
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
  v_scope jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  if not coalesce((v_scope->>'can_manage_payroll')::boolean, false) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;
  return v_scope;
end;
$function$;

revoke all on function public.workday_payroll__internal_assert_manager(text, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.workday_payroll__internal_recompute_batch_state(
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
  v_total integer := 0;
  v_auto integer := 0;
  v_manual integer := 0;
  v_ai integer := 0;
  v_ambig integer := 0;
  v_unmatched integer := 0;
  v_unmapped_company integer := 0;
  v_unmapped_recruiter integer := 0;
  v_issue_errors integer := 0;
  v_next_status text;
  v_summary jsonb;
begin
  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id
   for update;

  update public.payroll_import_rows r
     set has_duplicate_name_in_project = (
           r.project_id is not null
           and exists (
             select 1
               from public.payroll_import_rows r2
              where r2.batch_id = r.batch_id
                and r2.project_id = r.project_id
                and r2.worker_name_norm = r.worker_name_norm
                and r2.row_id <> r.row_id
           )
         ),
         updated_at = v_now
   where r.batch_id = p_batch_id;

  select
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) filter (where r.match_tier = 'AUTO_DETERMINISTIC')::integer,
    pg_catalog.count(*) filter (where r.match_tier = 'CONFIRMED_MANUAL')::integer,
    pg_catalog.count(*) filter (where r.match_tier = 'AI_SUGGESTED')::integer,
    pg_catalog.count(*) filter (where r.match_tier = 'AMBIGUOUS')::integer,
    pg_catalog.count(*) filter (where r.match_tier = 'UNMATCHED')::integer,
    pg_catalog.count(*) filter (where r.project_id is null)::integer,
    pg_catalog.count(*) filter (
      where pg_catalog.btrim(r.recruiter_raw) <> ''
        and r.resolved_recruiter_user_id is null
        and r.recruiter_pool_code is null
    )::integer,
    pg_catalog.count(*) filter (
      where exists (
        select 1
          from pg_catalog.jsonb_array_elements(coalesce(r.parse_issues, '[]'::jsonb)) iss
         where iss->>'severity' = 'ERROR'
      )
    )::integer
    into
      v_total,
      v_auto,
      v_manual,
      v_ai,
      v_ambig,
      v_unmatched,
      v_unmapped_company,
      v_unmapped_recruiter,
      v_issue_errors
    from public.payroll_import_rows r
   where r.batch_id = p_batch_id;

  v_summary := pg_catalog.jsonb_build_object(
    'total_rows', coalesce(v_total, 0),
    'auto_deterministic_count', coalesce(v_auto, 0),
    'confirmed_manual_count', coalesce(v_manual, 0),
    'ai_suggested_count', coalesce(v_ai, 0),
    'ambiguous_count', coalesce(v_ambig, 0),
    'unmatched_count', coalesce(v_unmatched, 0),
    'unmapped_company_count', coalesce(v_unmapped_company, 0),
    'unmapped_recruiter_count', coalesce(v_unmapped_recruiter, 0),
    'error_issue_count', coalesce(v_issue_errors, 0)
  );

  if v_batch.status in ('PUBLISHED', 'REJECTED') then
    v_next_status := v_batch.status;
  elsif v_unmapped_company > 0 or v_ambig > 0 or v_unmatched > 0 or v_ai > 0 or v_issue_errors > 0 then
    v_next_status := 'NEEDS_REVIEW';
  else
    v_next_status := 'VALIDATED';
  end if;

  update public.payroll_import_batches
     set status = v_next_status,
         summary_json = coalesce(summary_json, '{}'::jsonb) || v_summary,
         updated_at = v_now
   where batch_id = p_batch_id;

  return v_summary;
end;
$function$;

revoke all on function public.workday_payroll__internal_recompute_batch_state(uuid)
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
    'rejected_by_app_user_id', p_batch.rejected_by_app_user_id,
    'rejected_at', public.project_hub__internal_iso_utc(p_batch.rejected_at),
    'rejection_reason', p_batch.rejection_reason,
    'created_at', public.project_hub__internal_iso_utc(p_batch.created_at),
    'updated_at', public.project_hub__internal_iso_utc(p_batch.updated_at)
  );
$function$;

revoke all on function public.workday_payroll__internal_batch_json(public.payroll_import_batches)
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. Service Role RPCs (20 workday_payroll_*_v1 RPCs)
-- -----------------------------------------------------------------------------
create or replace function public.workday_payroll_get_actor_access_v1(
  p_auth_subject text,
  p_app_user_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
begin
  return public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
end;
$function$;

revoke all on function public.workday_payroll_get_actor_access_v1(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_get_actor_access_v1(text, uuid)
  to service_role;

create or replace function public.workday_payroll_list_periods_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_status text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, ''))), '');
  v_rows jsonb := '[]'::jsonb;
begin
  perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);

  if v_status is not null and v_status not in ('OPEN', 'CLOSED') then
    raise exception 'WORKDAY_INVALID_QUERY' using errcode = '22023';
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'period_id', p.period_id,
        'period_code', p.period_code,
        'label', p.label,
        'default_start_date', p.default_start_date::text,
        'default_end_date', p.default_end_date::text,
        'status', p.status,
        'created_at', public.project_hub__internal_iso_utc(p.created_at),
        'updated_at', public.project_hub__internal_iso_utc(p.updated_at)
      )
      order by p.default_start_date desc, p.period_code desc
    ),
    '[]'::jsonb
  )
    into v_rows
    from public.workday_recon_periods p
   where v_status is null or p.status = v_status;

  return pg_catalog.jsonb_build_object('periods', v_rows);
end;
$function$;

revoke all on function public.workday_payroll_list_periods_v1(text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_list_periods_v1(text, uuid, text)
  to service_role;

create or replace function public.workday_payroll_upsert_period_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_period_id uuid default null,
  p_period_code text default null,
  p_label text default null,
  p_default_start_date date default null,
  p_default_end_date date default null,
  p_status text default 'OPEN'
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_code text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_period_code, ''))), '');
  v_label text := nullif(pg_catalog.btrim(coalesce(p_label, '')), '');
  v_status text := coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, ''))), ''), 'OPEN');
  v_row public.workday_recon_periods%rowtype;
begin
  perform public.workday_payroll__internal_assert_manager(p_auth_subject, p_app_user_id);

  if v_status not in ('OPEN', 'CLOSED') then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  if p_period_id is null then
    if v_code is null or v_code !~ '^[0-9]{4}-[0-9]{2}(-[A-Z0-9_]+)?$'
       or v_label is null or pg_catalog.length(v_label) not between 2 and 120
       or p_default_start_date is null or p_default_end_date is null
       or p_default_end_date < p_default_start_date then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;

    insert into public.workday_recon_periods (
      period_code,
      label,
      default_start_date,
      default_end_date,
      status,
      created_by_app_user_id
    )
    values (
      v_code,
      v_label,
      p_default_start_date,
      p_default_end_date,
      v_status,
      p_app_user_id
    )
    returning * into v_row;
  else
    select p.*
      into v_row
      from public.workday_recon_periods p
     where p.period_id = p_period_id
     for update;

    if not found then
      raise exception 'WORKDAY_PERIOD_NOT_FOUND' using errcode = '22023';
    end if;

    if p_label is not null and (v_label is null or pg_catalog.length(v_label) not between 2 and 120) then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;

    update public.workday_recon_periods
       set label = coalesce(v_label, label),
           default_start_date = coalesce(p_default_start_date, default_start_date),
           default_end_date = coalesce(p_default_end_date, default_end_date),
           status = v_status,
           updated_at = v_now
     where period_id = v_row.period_id
     returning * into v_row;

    if v_row.default_end_date < v_row.default_start_date then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'period', pg_catalog.jsonb_build_object(
      'period_id', v_row.period_id,
      'period_code', v_row.period_code,
      'label', v_row.label,
      'default_start_date', v_row.default_start_date::text,
      'default_end_date', v_row.default_end_date::text,
      'status', v_row.status,
      'created_at', public.project_hub__internal_iso_utc(v_row.created_at),
      'updated_at', public.project_hub__internal_iso_utc(v_row.updated_at)
    )
  );
end;
$function$;

revoke all on function public.workday_payroll_upsert_period_v1(text, uuid, uuid, text, text, date, date, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_upsert_period_v1(text, uuid, uuid, text, text, date, date, text)
  to service_role;

create or replace function public.workday_payroll_list_company_aliases_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_include_inactive boolean default false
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
  v_rows jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'alias_id', a.alias_id,
        'raw_alias', a.raw_alias,
        'normalized_alias', a.normalized_alias,
        'project_id', a.project_id,
        'project_name', p.display_name,
        'active', a.active,
        'created_at', public.project_hub__internal_iso_utc(a.created_at),
        'updated_at', public.project_hub__internal_iso_utc(a.updated_at)
      )
      order by a.normalized_alias asc, a.alias_id asc
    ),
    '[]'::jsonb
  )
    into v_rows
    from public.payroll_company_aliases a
    left join public.direct_entry_projects p on p.project_id = a.project_id
   where (coalesce(p_include_inactive, false) or a.active = true)
     and (v_can_all or a.project_id = any(v_allowed));

  return pg_catalog.jsonb_build_object('aliases', v_rows);
end;
$function$;

revoke all on function public.workday_payroll_list_company_aliases_v1(text, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_list_company_aliases_v1(text, uuid, boolean)
  to service_role;

create or replace function public.workday_payroll_upsert_company_alias_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_alias_id uuid default null,
  p_raw_alias text default null,
  p_normalized_alias text default null,
  p_project_id text default null,
  p_active boolean default true
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_raw text := nullif(pg_catalog.btrim(coalesce(p_raw_alias, '')), '');
  v_norm text := nullif(
    public.workday_payroll__internal_normalize_key(coalesce(nullif(pg_catalog.btrim(coalesce(p_normalized_alias, '')), ''), v_raw)),
    ''
  );
  v_proj_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_proj_name text;
  v_row public.payroll_company_aliases%rowtype;
begin
  perform public.workday_payroll__internal_assert_manager(p_auth_subject, p_app_user_id);

  if v_raw is null or v_norm is null or v_proj_id is null then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select p.display_name
    into v_proj_name
    from public.direct_entry_projects p
   where p.project_id = v_proj_id;

  if not found then
    raise exception 'WORKDAY_PROJECT_NOT_FOUND' using errcode = '22023';
  end if;

  if p_alias_id is not null then
    update public.payroll_company_aliases
       set raw_alias = v_raw,
           normalized_alias = v_norm,
           project_id = v_proj_id,
           active = coalesce(p_active, true),
           updated_at = v_now
     where alias_id = p_alias_id
     returning * into v_row;

    if not found then
      raise exception 'WORKDAY_ALIAS_NOT_FOUND' using errcode = '22023';
    end if;
  else
    insert into public.payroll_company_aliases (
      raw_alias,
      normalized_alias,
      project_id,
      active,
      created_by_app_user_id
    )
    values (
      v_raw,
      v_norm,
      v_proj_id,
      coalesce(p_active, true),
      p_app_user_id
    )
    on conflict (normalized_alias) do update
       set raw_alias = excluded.raw_alias,
           project_id = excluded.project_id,
           active = excluded.active,
           updated_at = v_now
    returning * into v_row;
  end if;

  return pg_catalog.jsonb_build_object(
    'alias', pg_catalog.jsonb_build_object(
      'alias_id', v_row.alias_id,
      'raw_alias', v_row.raw_alias,
      'normalized_alias', v_row.normalized_alias,
      'project_id', v_row.project_id,
      'project_name', v_proj_name,
      'active', v_row.active,
      'created_at', public.project_hub__internal_iso_utc(v_row.created_at),
      'updated_at', public.project_hub__internal_iso_utc(v_row.updated_at)
    )
  );
end;
$function$;

revoke all on function public.workday_payroll_upsert_company_alias_v1(text, uuid, uuid, text, text, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_upsert_company_alias_v1(text, uuid, uuid, text, text, text, boolean)
  to service_role;

create or replace function public.workday_payroll_delete_company_alias_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_alias_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.workday_payroll__internal_assert_manager(p_auth_subject, p_app_user_id);

  delete from public.payroll_company_aliases
   where alias_id = p_alias_id;

  if not found then
    raise exception 'WORKDAY_ALIAS_NOT_FOUND' using errcode = '22023';
  end if;

  return pg_catalog.jsonb_build_object('deleted', true, 'alias_id', p_alias_id);
end;
$function$;

revoke all on function public.workday_payroll_delete_company_alias_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_delete_company_alias_v1(text, uuid, uuid)
  to service_role;

create or replace function public.workday_payroll_list_recruiter_aliases_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_include_inactive boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_rows jsonb := '[]'::jsonb;
begin
  perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'alias_id', a.alias_id,
        'raw_alias', a.raw_alias,
        'normalized_alias', a.normalized_alias,
        'app_user_id', a.app_user_id,
        'recruiter_id', a.recruiter_id,
        'pool_code', a.pool_code,
        'display_name', coalesce(us.display_name, u.display_name, case when a.pool_code = 'SYSTEM_POOL' then 'He thong (SYSTEM_POOL)' else null end),
        'active', a.active,
        'created_at', public.project_hub__internal_iso_utc(a.created_at),
        'updated_at', public.project_hub__internal_iso_utc(a.updated_at)
      )
      order by a.normalized_alias asc, a.alias_id asc
    ),
    '[]'::jsonb
  )
    into v_rows
    from public.payroll_recruiter_aliases a
    left join public.direct_entry_app_users u on u.app_user_id = a.app_user_id
    left join lateral public.approval__internal_user_summary(u.app_user_id) us on true
   where coalesce(p_include_inactive, false) or a.active = true;

  return pg_catalog.jsonb_build_object('aliases', v_rows);
end;
$function$;

revoke all on function public.workday_payroll_list_recruiter_aliases_v1(text, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_list_recruiter_aliases_v1(text, uuid, boolean)
  to service_role;

create or replace function public.workday_payroll_upsert_recruiter_alias_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_alias_id uuid default null,
  p_raw_alias text default null,
  p_normalized_alias text default null,
  p_target_app_user_id uuid default null,
  p_recruiter_id text default null,
  p_pool_code text default null,
  p_active boolean default true
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_raw text := nullif(pg_catalog.btrim(coalesce(p_raw_alias, '')), '');
  v_norm text := nullif(
    public.workday_payroll__internal_normalize_key(coalesce(nullif(pg_catalog.btrim(coalesce(p_normalized_alias, '')), ''), v_raw)),
    ''
  );
  v_rec_id text := nullif(pg_catalog.btrim(coalesce(p_recruiter_id, '')), '');
  v_pool text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_pool_code, ''))), '');
  v_display text := null;
  v_row public.payroll_recruiter_aliases%rowtype;
begin
  perform public.workday_payroll__internal_assert_manager(p_auth_subject, p_app_user_id);

  if v_raw is null or v_norm is null
     or (v_pool is not null and v_pool <> 'SYSTEM_POOL')
     or (p_target_app_user_id is null and v_pool is distinct from 'SYSTEM_POOL') then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  if p_target_app_user_id is not null then
    select coalesce(s.display_name, u.display_name)
      into v_display
      from public.direct_entry_app_users u
      left join lateral public.approval__internal_user_summary(u.app_user_id) s on true
     where u.app_user_id = p_target_app_user_id;

    if not found then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;
  elsif v_pool = 'SYSTEM_POOL' then
    v_display := 'He thong (SYSTEM_POOL)';
  end if;

  if p_alias_id is not null then
    update public.payroll_recruiter_aliases
       set raw_alias = v_raw,
           normalized_alias = v_norm,
           app_user_id = p_target_app_user_id,
           recruiter_id = v_rec_id,
           pool_code = v_pool,
           active = coalesce(p_active, true),
           updated_at = v_now
     where alias_id = p_alias_id
     returning * into v_row;

    if not found then
      raise exception 'WORKDAY_ALIAS_NOT_FOUND' using errcode = '22023';
    end if;
  else
    insert into public.payroll_recruiter_aliases (
      raw_alias,
      normalized_alias,
      app_user_id,
      recruiter_id,
      pool_code,
      active,
      created_by_app_user_id
    )
    values (
      v_raw,
      v_norm,
      p_target_app_user_id,
      v_rec_id,
      v_pool,
      coalesce(p_active, true),
      p_app_user_id
    )
    on conflict (normalized_alias) do update
       set raw_alias = excluded.raw_alias,
           app_user_id = excluded.app_user_id,
           recruiter_id = excluded.recruiter_id,
           pool_code = excluded.pool_code,
           active = excluded.active,
           updated_at = v_now
    returning * into v_row;
  end if;

  return pg_catalog.jsonb_build_object(
    'alias', pg_catalog.jsonb_build_object(
      'alias_id', v_row.alias_id,
      'raw_alias', v_row.raw_alias,
      'normalized_alias', v_row.normalized_alias,
      'app_user_id', v_row.app_user_id,
      'recruiter_id', v_row.recruiter_id,
      'pool_code', v_row.pool_code,
      'display_name', v_display,
      'active', v_row.active,
      'created_at', public.project_hub__internal_iso_utc(v_row.created_at),
      'updated_at', public.project_hub__internal_iso_utc(v_row.updated_at)
    )
  );
end;
$function$;

revoke all on function public.workday_payroll_upsert_recruiter_alias_v1(text, uuid, uuid, text, text, uuid, text, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_upsert_recruiter_alias_v1(text, uuid, uuid, text, text, uuid, text, text, boolean)
  to service_role;

create or replace function public.workday_payroll_delete_recruiter_alias_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_alias_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.workday_payroll__internal_assert_manager(p_auth_subject, p_app_user_id);

  delete from public.payroll_recruiter_aliases
   where alias_id = p_alias_id;

  if not found then
    raise exception 'WORKDAY_ALIAS_NOT_FOUND' using errcode = '22023';
  end if;

  return pg_catalog.jsonb_build_object('deleted', true, 'alias_id', p_alias_id);
end;
$function$;

revoke all on function public.workday_payroll_delete_recruiter_alias_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_delete_recruiter_alias_v1(text, uuid, uuid)
  to service_role;

create or replace function public.workday_payroll_list_policies_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_id text default null,
  p_active_only boolean default true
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
  v_rows jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);

  if not v_can_all and v_proj is not null and not (v_proj = any(v_allowed)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'policy_id', pol.policy_id,
        'project_id', pol.project_id,
        'project_name', p.display_name,
        'labor_type', pol.labor_type,
        'version', pol.version,
        'effective_from', pol.effective_from::text,
        'effective_to', case when pol.effective_to is not null then pol.effective_to::text else null end,
        'cutoff_start_day', pol.cutoff_start_day,
        'carryover_prev_month_days', pol.carryover_prev_month_days,
        'daily_standard_rate_vnd', pol.daily_standard_rate_vnd,
        'rules', pol.rules,
        'is_active', pol.is_active,
        'created_at', public.project_hub__internal_iso_utc(pol.created_at)
      )
      order by pol.project_id asc, pol.labor_type asc, pol.version desc
    ),
    '[]'::jsonb
  )
    into v_rows
    from public.workday_recon_policies pol
    left join public.direct_entry_projects p on p.project_id = pol.project_id
   where (v_proj is null or pol.project_id = v_proj)
     and (v_can_all or pol.project_id = any(v_allowed))
     and (not coalesce(p_active_only, true) or pol.is_active = true);

  return pg_catalog.jsonb_build_object('policies', v_rows);
end;
$function$;

revoke all on function public.workday_payroll_list_policies_v1(text, uuid, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_list_policies_v1(text, uuid, text, boolean)
  to service_role;

create or replace function public.workday_payroll_create_policy_version_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_id text,
  p_labor_type text,
  p_effective_from date,
  p_effective_to date default null,
  p_cutoff_start_day integer default 1,
  p_carryover_prev_month_days integer default 0,
  p_daily_standard_rate_vnd numeric default null,
  p_rules jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_proj_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_labor text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_labor_type, '')));
  v_rules jsonb := coalesce(p_rules, '[]'::jsonb);
  v_next_ver integer := 1;
  v_row public.workday_recon_policies%rowtype;
begin
  perform public.workday_payroll__internal_assert_manager(p_auth_subject, p_app_user_id);

  if v_proj_id is null
     or v_labor not in ('TEMPORARY', 'PERMANENT', 'ALL')
     or p_effective_from is null
     or (p_effective_to is not null and p_effective_to < p_effective_from)
     or coalesce(p_cutoff_start_day, 1) not between 1 and 28
     or coalesce(p_carryover_prev_month_days, 0) not between 0 and 15
     or (p_daily_standard_rate_vnd is not null and p_daily_standard_rate_vnd < 0) then
    raise exception 'WORKDAY_INVALID_POLICY' using errcode = '22023';
  end if;

  if not public.workday_payroll__internal_valid_policy_rules(v_rules) then
    raise exception 'WORKDAY_INVALID_POLICY' using errcode = '22023';
  end if;

  perform 1
    from public.direct_entry_projects p
   where p.project_id = v_proj_id
   for share;

  if not found then
    raise exception 'WORKDAY_PROJECT_NOT_FOUND' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('workday-policy:' || v_proj_id || ':' || v_labor, 0));

  select coalesce(pg_catalog.max(pol.version), 0) + 1
    into v_next_ver
    from public.workday_recon_policies pol
   where pol.project_id = v_proj_id
     and pol.labor_type = v_labor;

  update public.workday_recon_policies pol
     set is_active = false,
         effective_to = case
           when pol.effective_to is not null then pol.effective_to
           when p_effective_from > pol.effective_from then (p_effective_from - 1)
           else pol.effective_from
         end
   where pol.project_id = v_proj_id
     and pol.labor_type = v_labor
     and pol.is_active = true;

  insert into public.workday_recon_policies (
    project_id,
    labor_type,
    version,
    effective_from,
    effective_to,
    cutoff_start_day,
    carryover_prev_month_days,
    daily_standard_rate_vnd,
    rules,
    is_active,
    created_by_app_user_id
  )
  values (
    v_proj_id,
    v_labor,
    v_next_ver,
    p_effective_from,
    p_effective_to,
    coalesce(p_cutoff_start_day, 1),
    coalesce(p_carryover_prev_month_days, 0),
    p_daily_standard_rate_vnd,
    v_rules,
    true,
    p_app_user_id
  )
  returning * into v_row;

  return pg_catalog.jsonb_build_object(
    'policy', pg_catalog.jsonb_build_object(
      'policy_id', v_row.policy_id,
      'project_id', v_row.project_id,
      'labor_type', v_row.labor_type,
      'version', v_row.version,
      'effective_from', v_row.effective_from::text,
      'effective_to', case when v_row.effective_to is not null then v_row.effective_to::text else null end,
      'cutoff_start_day', v_row.cutoff_start_day,
      'carryover_prev_month_days', v_row.carryover_prev_month_days,
      'daily_standard_rate_vnd', v_row.daily_standard_rate_vnd,
      'rules', v_row.rules,
      'is_active', v_row.is_active,
      'created_at', public.project_hub__internal_iso_utc(v_row.created_at)
    )
  );
end;
$function$;

revoke all on function public.workday_payroll_create_policy_version_v1(text, uuid, text, text, date, date, integer, integer, numeric, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_create_policy_version_v1(text, uuid, text, text, date, date, integer, integer, numeric, jsonb)
  to service_role;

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
  v_batches jsonb := '[]'::jsonb;
begin
  perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);

  select coalesce(
    pg_catalog.jsonb_agg(
      public.workday_payroll__internal_batch_json(b)
      order by b.created_at desc, b.revision desc
    ),
    '[]'::jsonb
  )
    into v_batches
    from public.payroll_import_batches b
   where p_period_id is null or b.period_id = p_period_id;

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
  v_batch public.payroll_import_batches%rowtype;
  v_period public.workday_recon_periods%rowtype;
begin
  perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id;

  if not found then
    raise exception 'WORKDAY_BATCH_NOT_FOUND' using errcode = '22023';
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
  v_period public.workday_recon_periods%rowtype;
  v_next_rev integer := 1;
  v_batch public.payroll_import_batches%rowtype;
  v_rows jsonb := coalesce(p_rows, '[]'::jsonb);
  v_row jsonb;
  v_row_id uuid;
  v_comp_norm text;
  v_rec_norm text;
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
  perform public.workday_payroll__internal_assert_manager(p_auth_subject, p_app_user_id);

  if pg_catalog.jsonb_typeof(v_rows) <> 'array'
     or coalesce(p_schema_version, 'schema_v1') <> 'schema_v1'
     or coalesce(p_file_size_bytes, 0) not between 1 and 52428800
     or pg_catalog.btrim(coalesce(p_file_name, '')) = ''
     or pg_catalog.btrim(coalesce(p_r2_object_key, '')) = ''
     or coalesce(p_file_sha256, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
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

  select coalesce(pg_catalog.max(b.revision), 0) + 1
    into v_next_rev
    from public.payroll_import_batches b
   where b.period_id = p_period_id;

  insert into public.payroll_import_batches (
    period_id,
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

    v_proj_id := nullif(pg_catalog.btrim(coalesce(v_row->>'project_id', '')), '');
    if v_proj_id is null and v_comp_norm <> '' then
      select a.project_id
        into v_proj_id
        from public.payroll_company_aliases a
       where a.normalized_alias = v_comp_norm
         and a.active = true
       limit 1;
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
  perform public.workday_payroll__internal_assert_manager(p_auth_subject, p_app_user_id);

  if pg_catalog.jsonb_typeof(v_updates) <> 'array' then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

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

  -- Re-apply company aliases onto unmapped rows
  update public.payroll_import_rows r
     set project_id = a.project_id,
         updated_at = v_now
    from public.payroll_company_aliases a
   where r.batch_id = p_batch_id
     and r.match_tier <> 'CONFIRMED_MANUAL'
     and a.active = true
     and a.normalized_alias = public.workday_payroll__internal_normalize_key(r.company_raw);

  -- Re-apply recruiter aliases onto rows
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

  if pg_catalog.to_regclass('public.workday_recon_items') is not null then
    execute 'update public.workday_recon_items set is_stale = true, updated_at = $1 where period_id = $2 and batch_id <> $3 and is_stale = false'
      using v_now, v_batch.period_id, v_batch.batch_id;
  end if;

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
    'stale_batch_count', coalesce(v_stale_batches, 0)
  );
end;
$function$;

revoke all on function public.workday_payroll_publish_batch_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_publish_batch_v1(text, uuid, uuid)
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
  perform public.workday_payroll__internal_assert_manager(p_auth_subject, p_app_user_id);

  if v_reason is null or pg_catalog.length(v_reason) > 500 then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id
   for update;

  if not found then
    raise exception 'WORKDAY_BATCH_NOT_FOUND' using errcode = '22023';
  end if;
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

create or replace function public.workday_payroll_get_matching_context_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_period_id uuid,
  p_project_ids text[] default null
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
  v_req_projs text[] := p_project_ids;
  v_filter_projs text[] := null;
  v_period public.workday_recon_periods%rowtype;
  v_win_start date;
  v_win_end date;
  v_candidates jsonb := '[]'::jsonb;
  v_comp_aliases jsonb := '[]'::jsonb;
  v_rec_aliases jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);

  select p.*
    into v_period
    from public.workday_recon_periods p
   where p.period_id = p_period_id;

  if not found then
    raise exception 'WORKDAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  if v_req_projs is not null and coalesce(pg_catalog.array_length(v_req_projs, 1), 0) > 0 then
    if not v_can_all and exists (
      select 1
        from pg_catalog.unnest(v_req_projs) as rp
       where not (rp = any(v_allowed))
    ) then
      raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
    end if;
    v_filter_projs := v_req_projs;
  elsif not v_can_all then
    v_filter_projs := v_allowed;
  else
    select coalesce(pg_catalog.array_agg(p.project_id order by p.project_id), array[]::text[])
      into v_filter_projs
      from public.direct_entry_projects p
     where p.active = true;
  end if;

  v_win_start := (v_period.default_start_date - interval '15 days')::date;
  v_win_end := v_period.default_end_date;

  with target_entries as (
    select e.entry_id,
           coalesce(wp.merged_into_worker_id, wp.worker_id) as root_worker_id,
           e.project_id,
           e.assignment_kind,
           home_e.project_id as home_project_id,
           e.first_work_date,
           e.recruiter_id,
           coalesce(l.app_user_id, e.created_by_user_id) as recruiter_user_id,
           ls.status as emp_status,
           case when ls.status = 'OFF' then coalesce(ls.leave_date, ls.effective_date) else null end as leave_date
      from public.direct_entries e
      join public.worker_profiles wp
        on wp.worker_id = e.worker_id
      left join public.direct_entries home_e
        on home_e.entry_id = e.loan_home_entry_id
      left join public.direct_entry_app_user_recruiter_links l
        on l.recruiter_id = e.recruiter_id
       and l.verified = true
       and l.is_current = true
      left join lateral (
        select se.status, se.effective_date, se.leave_date
          from public.direct_entry_employment_status_events se
         where se.entry_id = e.entry_id
         order by se.effective_date desc, se.applied_at desc, se.event_id desc
         limit 1
      ) ls on true
     where e.deleted_at is null
       and e.worker_id is not null
       and e.loan_rejected_at is null
       and (
         e.project_id = any(v_filter_projs)
         or (home_e.project_id is not null and home_e.project_id = any(v_filter_projs))
       )
  ),
  att_by_worker_proj as (
    select te.root_worker_id,
           ae.project_id,
           pg_catalog.array_agg(distinct ae.shift_business_date::text order by ae.shift_business_date::text) as dates
      from target_entries te
      join public.worker_attendance_events ae
        on ae.entry_id = te.entry_id
       and ae.punch_type = 'CHECK_IN'
       and ae.shift_business_date between v_win_start and v_win_end
     group by te.root_worker_id, ae.project_id
  ),
  att_all_by_worker as (
    select abp.root_worker_id,
           pg_catalog.jsonb_object_agg(abp.project_id, pg_catalog.to_jsonb(abp.dates)) as by_project,
           (
             select coalesce(pg_catalog.jsonb_agg(distinct d order by d), '[]'::jsonb)
               from pg_catalog.unnest(
                 (select pg_catalog.array_agg(dt)
                    from att_by_worker_proj abp2, pg_catalog.unnest(abp2.dates) as dt
                   where abp2.root_worker_id = abp.root_worker_id)
               ) as d
           ) as all_dates
      from att_by_worker_proj abp
     group by abp.root_worker_id
  ),
  workers as (
    select distinct te.root_worker_id
      from target_entries te
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'worker_id', wp.worker_id,
        'worker_code', wp.worker_code,
        'full_name', wp.display_name,
        'national_id_hash', case
          when wp.national_id_normalized is not null
          then pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(wp.national_id_normalized, 'UTF8')), 'hex')
          else null
        end,
        'masked_cccd', case
          when wp.national_id_normalized is not null
          then '***' || pg_catalog.right(wp.national_id_normalized, 4)
          else null
        end,
        'episodes', coalesce((
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'episode_id', te.entry_id,
              'project_id', te.project_id,
              'episode_type', case when te.assignment_kind = 'TEMPORARY_LOAN' then 'TEMPORARY_LOAN' else 'PRIMARY' end,
              'home_project_id', te.home_project_id,
              'loan_to_project_id', case when te.assignment_kind = 'TEMPORARY_LOAN' then te.project_id else null end,
              'join_date', te.first_work_date::text,
              'leave_date', case when te.leave_date is not null then te.leave_date::text else null end,
              'recruiter_user_id', te.recruiter_user_id,
              'recruiter_id', te.recruiter_id::text,
              'status', coalesce(te.emp_status, 'ON')
            )
            order by te.first_work_date desc, te.entry_id asc
          )
            from target_entries te
           where te.root_worker_id = wp.worker_id
        ), '[]'::jsonb),
        'attendance_dates', coalesce(aw.all_dates, '[]'::jsonb),
        'checkin_dates_by_project', coalesce(aw.by_project, '{}'::jsonb)
      )
      order by wp.worker_code asc
    ),
    '[]'::jsonb
  )
    into v_candidates
    from workers w
    join public.worker_profiles wp on wp.worker_id = w.root_worker_id
    left join att_all_by_worker aw on aw.root_worker_id = w.root_worker_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'alias_id', a.alias_id,
        'normalized_alias', a.normalized_alias,
        'raw_alias', a.raw_alias,
        'project_id', a.project_id
      )
      order by a.normalized_alias asc
    ),
    '[]'::jsonb
  )
    into v_comp_aliases
    from public.payroll_company_aliases a
   where a.active = true
     and (v_can_all or a.project_id = any(v_allowed));

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'alias_id', ra.alias_id,
        'normalized_alias', ra.normalized_alias,
        'raw_alias', ra.raw_alias,
        'app_user_id', ra.app_user_id,
        'recruiter_id', ra.recruiter_id,
        'pool_code', ra.pool_code
      )
      order by ra.normalized_alias asc
    ),
    '[]'::jsonb
  )
    into v_rec_aliases
    from public.payroll_recruiter_aliases ra
   where ra.active = true;

  return pg_catalog.jsonb_build_object(
    'period', pg_catalog.jsonb_build_object(
      'period_id', v_period.period_id,
      'period_code', v_period.period_code,
      'label', v_period.label,
      'default_start_date', v_period.default_start_date::text,
      'default_end_date', v_period.default_end_date::text,
      'status', v_period.status
    ),
    'project_ids', pg_catalog.to_jsonb(v_filter_projs),
    'candidates', v_candidates,
    'company_aliases', v_comp_aliases,
    'recruiter_aliases', v_rec_aliases
  );
end;
$function$;

revoke all on function public.workday_payroll_get_matching_context_v1(text, uuid, uuid, text[])
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_get_matching_context_v1(text, uuid, uuid, text[])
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

  if not exists (select 1 from public.payroll_import_batches b where b.batch_id = p_batch_id) then
    raise exception 'WORKDAY_BATCH_NOT_FOUND' using errcode = '22023';
  end if;

  if not v_can_all and v_proj is not null and not (v_proj = any(v_allowed)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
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
           coalesce(rs.display_name, ru.display_name) as resolved_recruiter_name
      from public.payroll_import_rows r
      left join public.direct_entry_projects p on p.project_id = r.project_id
      left join public.worker_profiles wp on wp.worker_id = r.resolved_worker_id
      left join public.direct_entry_app_users ru on ru.app_user_id = r.resolved_recruiter_user_id
      left join lateral public.approval__internal_user_summary(ru.app_user_id) rs on true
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
  perform public.workday_payroll__internal_assert_manager(p_auth_subject, p_app_user_id);

  select r.*
    into v_row
    from public.payroll_import_rows r
   where r.row_id = p_row_id
   for update;

  if not found then
    raise exception 'WORKDAY_ROW_NOT_FOUND' using errcode = '22023';
  end if;

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = v_row.batch_id
   for update;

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
    raise exception 'WORKDAY_PHASE3_OWNER_LOOKUP_FAILED';
  end if;

  if not pg_catalog.pg_has_role(current_user, v_owner_oid, 'SET') then
    return;
  end if;

  for v_obj in
    select tbl
      from pg_catalog.unnest(array[
        'workday_recon_periods',
        'payroll_company_aliases',
        'payroll_recruiter_aliases',
        'workday_recon_policies',
        'payroll_import_batches',
        'payroll_import_rows',
        'payroll_import_row_metrics'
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
         p.proname like 'workday\_payroll\_%' escape '\'
         or p.proname like 'workday\_payroll\_\_internal\_%' escape '\'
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
  v_tbl text;
  v_fn text;
  v_rls boolean;
  v_force boolean;
  v_has_client_grant boolean;
  v_has_svc_grant boolean;
  v_secdef boolean;
begin
  foreach v_tbl in array array[
    'workday_recon_periods',
    'payroll_company_aliases',
    'payroll_recruiter_aliases',
    'workday_recon_policies',
    'payroll_import_batches',
    'payroll_import_rows',
    'payroll_import_row_metrics'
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
      raise exception 'WORKDAY_PHASE3_RLS_POSTCHECK_FAILED: %', v_tbl;
    end if;
  end loop;

  foreach v_fn in array array[
    'workday_payroll__internal_normalize_key(text)',
    'workday_payroll__internal_valid_policy_rules(jsonb)',
    'workday_payroll__internal_guard_policy_immutability()',
    'workday_payroll__internal_resolve_actor_scope(text,uuid)',
    'workday_payroll__internal_assert_manager(text,uuid)',
    'workday_payroll__internal_recompute_batch_state(uuid)',
    'workday_payroll__internal_batch_json(payroll_import_batches)'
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
      raise exception 'WORKDAY_PHASE3_INTERNAL_GRANT_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;

  foreach v_fn in array array[
    'workday_payroll_get_actor_access_v1(text,uuid)',
    'workday_payroll_list_periods_v1(text,uuid,text)',
    'workday_payroll_upsert_period_v1(text,uuid,uuid,text,text,date,date,text)',
    'workday_payroll_list_company_aliases_v1(text,uuid,boolean)',
    'workday_payroll_upsert_company_alias_v1(text,uuid,uuid,text,text,text,boolean)',
    'workday_payroll_delete_company_alias_v1(text,uuid,uuid)',
    'workday_payroll_list_recruiter_aliases_v1(text,uuid,boolean)',
    'workday_payroll_upsert_recruiter_alias_v1(text,uuid,uuid,text,text,uuid,text,text,boolean)',
    'workday_payroll_delete_recruiter_alias_v1(text,uuid,uuid)',
    'workday_payroll_list_policies_v1(text,uuid,text,boolean)',
    'workday_payroll_create_policy_version_v1(text,uuid,text,text,date,date,integer,integer,numeric,jsonb)',
    'workday_payroll_list_batches_v1(text,uuid,uuid)',
    'workday_payroll_get_batch_v1(text,uuid,uuid)',
    'workday_payroll_create_batch_v1(text,uuid,uuid,text,text,text,bigint,text,jsonb,jsonb)',
    'workday_payroll_rematch_batch_v1(text,uuid,uuid,jsonb)',
    'workday_payroll_publish_batch_v1(text,uuid,uuid)',
    'workday_payroll_reject_batch_v1(text,uuid,uuid,text)',
    'workday_payroll_get_matching_context_v1(text,uuid,uuid,text[])',
    'workday_payroll_list_rows_v1(text,uuid,uuid,text,text,text,integer,integer)',
    'workday_payroll_confirm_row_match_v1(text,uuid,uuid,uuid)'
  ]
  loop
    select p.prosecdef
      into v_secdef
      from pg_catalog.pg_proc p
     where p.oid = ('public.' || v_fn)::regprocedure;

    if not coalesce(v_secdef, false) then
      raise exception 'WORKDAY_PHASE3_RPC_SECDEF_POSTCHECK_FAILED: %', v_fn;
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
      raise exception 'WORKDAY_PHASE3_RPC_ACL_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;
end;
$postcheck$;

commit;
