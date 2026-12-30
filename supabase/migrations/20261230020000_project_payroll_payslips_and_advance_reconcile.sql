-- =============================================================================
-- Migration #412: Project Payroll Payslips, Auto Salary-Advance Reconciliation,
--                 Strict Disbursing Role Separation (#405) & Worker Payslips (PR 2)
--
-- Forward-only additive migration:
--   1. Creates 3 Group B tables (FORCE RLS, 0 client policies, REVOKE ALL):
--      - public.project_payroll_payslip_batches
--      - public.project_payroll_payslip_rows
--      - public.worker_payslip_confirmations
--      and links project_payroll_cycle_instances.latest_payslip_batch_id FK.
--   2. Adds 3 internal helpers (0 EXECUTE grants) for auto-pulling APPROVED
--      salary_advance_requests (#407 rule: coalesce(decided_at, created_at) in
--      Asia/Ho_Chi_Minh), strict Disbursing Accountant separation (#405), and
--      canonical payslip batch JSON projection.
--   3. Updates workday_payroll__internal_resolve_actor_scope,
--      workday_payroll_list_project_cycles_v1, and worker_portal_create_dispute_v1
--      (preserving 100% existing signatures).
--   4. Adds 10 service_role-only RPCs (SECURITY DEFINER, locked search_path):
--      - workday_payroll_get_payslip_frame_v1
--      - workday_payroll_create_payslip_batch_v1
--      - workday_payroll_list_payslip_batches_v1
--      - workday_payroll_get_payslip_batch_v1
--      - workday_payroll_publish_payslip_batch_v1
--      - workday_payroll_reject_payslip_batch_v1
--      - workday_payroll_mark_payslip_batch_paid_v1
--      - workday_payroll_get_payslip_evidence_context_v1
--      - worker_portal_list_payslips_v1
--      - worker_portal_confirm_payslip_v1
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: 3 New Group B Tables (FORCE RLS, 0 Client Policies, REVOKE ALL)
-- =============================================================================

create table if not exists public.project_payroll_payslip_batches (
  payslip_batch_id uuid primary key default gen_random_uuid(),
  period_id uuid not null
    references public.workday_recon_periods(period_id) on delete restrict,
  project_id text not null
    references public.direct_entry_projects(project_id) on delete restrict,
  revision integer not null
    constraint project_payroll_payslip_batches_rev_chk check (revision >= 1),
  source_workday_batch_id uuid null
    references public.payroll_import_batches(batch_id) on delete restrict,
  status text not null default 'DRAFT'
    constraint project_payroll_payslip_batches_status_chk
    check (status in ('DRAFT', 'VALIDATED', 'PUBLISHED', 'PAID', 'REJECTED')),
  is_stale boolean not null default false,
  file_name text not null
    constraint project_payroll_payslip_batches_filename_chk
    check (pg_catalog.btrim(file_name) = file_name and pg_catalog.length(file_name) between 1 and 255),
  file_sha256 text not null
    constraint project_payroll_payslip_batches_sha_chk check (file_sha256 ~ '^[0-9a-f]{64}$'),
  r2_object_key text not null
    constraint project_payroll_payslip_batches_r2_chk
    check (pg_catalog.btrim(r2_object_key) = r2_object_key and pg_catalog.length(r2_object_key) between 3 and 512),
  file_size_bytes bigint not null
    constraint project_payroll_payslip_batches_size_chk check (file_size_bytes > 0 and file_size_bytes <= 52428800),
  summary_json jsonb not null default '{}'::jsonb,
  uploaded_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  published_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  published_at timestamptz null,
  paid_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  paid_at timestamptz null,
  payment_evidence_r2_key text null
    constraint project_payroll_payslip_batches_pay_ev_r2_chk
    check (
      payment_evidence_r2_key is null
      or (pg_catalog.btrim(payment_evidence_r2_key) = payment_evidence_r2_key and pg_catalog.length(payment_evidence_r2_key) between 3 and 512)
    ),
  payment_evidence_file_name text null
    constraint project_payroll_payslip_batches_pay_ev_name_chk
    check (
      payment_evidence_file_name is null
      or (pg_catalog.btrim(payment_evidence_file_name) = payment_evidence_file_name and pg_catalog.length(payment_evidence_file_name) between 1 and 255)
    ),
  payment_evidence_mime_type text null
    constraint project_payroll_payslip_batches_pay_ev_mime_chk
    check (
      payment_evidence_mime_type is null
      or pg_catalog.length(pg_catalog.btrim(payment_evidence_mime_type)) between 3 and 128
    ),
  payment_evidence_byte_size integer null
    constraint project_payroll_payslip_batches_pay_ev_size_chk
    check (payment_evidence_byte_size is null or payment_evidence_byte_size between 1 and 52428800),
  payment_evidence_sha256 text null
    constraint project_payroll_payslip_batches_pay_ev_sha_chk
    check (payment_evidence_sha256 is null or payment_evidence_sha256 ~ '^[0-9a-f]{64}$'),
  payment_note text null
    constraint project_payroll_payslip_batches_pay_note_chk
    check (payment_note is null or pg_catalog.length(payment_note) <= 1000),
  rejected_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  rejected_at timestamptz null,
  rejection_reason text null
    constraint project_payroll_payslip_batches_rej_reason_chk
    check (rejection_reason is null or pg_catalog.length(rejection_reason) <= 500),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint project_payroll_payslip_batches_period_proj_rev_uniq unique (period_id, project_id, revision)
);

create index if not exists project_payroll_payslip_batches_period_proj_status_idx
  on public.project_payroll_payslip_batches (period_id, project_id, status, revision desc);

create index if not exists project_payroll_payslip_batches_status_updated_idx
  on public.project_payroll_payslip_batches (status, updated_at desc);

alter table public.project_payroll_payslip_batches enable row level security;
alter table public.project_payroll_payslip_batches force row level security;
revoke all on table public.project_payroll_payslip_batches from public, anon, authenticated, service_role;

alter table public.project_payroll_cycle_instances
  drop constraint if exists project_payroll_cycle_instances_latest_payslip_batch_fk;
alter table public.project_payroll_cycle_instances
  add constraint project_payroll_cycle_instances_latest_payslip_batch_fk
  foreign key (latest_payslip_batch_id)
  references public.project_payroll_payslip_batches(payslip_batch_id)
  on delete restrict;

create table if not exists public.project_payroll_payslip_rows (
  payslip_row_id uuid primary key default gen_random_uuid(),
  payslip_batch_id uuid not null
    references public.project_payroll_payslip_batches(payslip_batch_id) on delete cascade,
  period_id uuid not null
    references public.workday_recon_periods(period_id) on delete restrict,
  project_id text not null
    references public.direct_entry_projects(project_id) on delete restrict,
  row_index integer not null
    constraint project_payroll_payslip_rows_idx_chk check (row_index >= 1),
  source_workday_row_id uuid null
    references public.payroll_import_rows(row_id) on delete set null,
  resolved_worker_id uuid null
    references public.worker_profiles(worker_id) on delete restrict,
  worker_code_raw text null,
  employee_code_raw text null,
  worker_name_raw text not null,
  total_workdays numeric(10, 2) not null default 0,
  base_salary_vnd numeric(14, 0) not null default 0,
  overtime_salary_vnd numeric(14, 0) not null default 0,
  allowance_bonus_vnd numeric(14, 0) not null default 0,
  gross_income_vnd numeric(14, 0) not null default 0,
  system_advance_deduction_vnd numeric(14, 0) not null default 0,
  system_advance_disbursed_vnd numeric(14, 0) not null default 0,
  system_advance_approved_unpaid_vnd numeric(14, 0) not null default 0,
  imported_advance_deduction_vnd numeric(14, 0) not null default 0,
  advance_reconcile_diff_vnd numeric(14, 0) not null default 0,
  other_deduction_vnd numeric(14, 0) not null default 0,
  net_pay_vnd numeric(14, 0) not null default 0,
  payment_status text not null default 'UNPAID'
    constraint project_payroll_payslip_rows_pay_status_chk
    check (payment_status in ('UNPAID', 'PAID')),
  note_raw text null
    constraint project_payroll_payslip_rows_note_chk
    check (note_raw is null or pg_catalog.length(note_raw) <= 2000),
  is_stale boolean not null default false,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint project_payroll_payslip_rows_batch_idx_uniq unique (payslip_batch_id, row_index)
);

create index if not exists project_payroll_payslip_rows_batch_idx
  on public.project_payroll_payslip_rows (payslip_batch_id, row_index asc);

create index if not exists project_payroll_payslip_rows_worker_period_idx
  on public.project_payroll_payslip_rows (resolved_worker_id, period_id)
  where resolved_worker_id is not null;

alter table public.project_payroll_payslip_rows enable row level security;
alter table public.project_payroll_payslip_rows force row level security;
revoke all on table public.project_payroll_payslip_rows from public, anon, authenticated, service_role;

create table if not exists public.worker_payslip_confirmations (
  confirmation_id uuid primary key default gen_random_uuid(),
  payslip_row_id uuid not null unique
    references public.project_payroll_payslip_rows(payslip_row_id) on delete cascade,
  period_id uuid not null
    references public.workday_recon_periods(period_id) on delete restrict,
  project_id text not null
    references public.direct_entry_projects(project_id) on delete restrict,
  worker_id uuid not null
    references public.worker_profiles(worker_id) on delete restrict,
  confirmation_state text not null
    constraint worker_payslip_confirmations_state_chk
    check (confirmation_state in ('CONFIRMED_BY_WORKER', 'DISPUTED')),
  confirmed_at timestamptz not null default pg_catalog.clock_timestamp(),
  confirmed_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  dispute_request_id uuid null
    references public.approval_requests(request_id) on delete set null,
  worker_note text null
    constraint worker_payslip_confirmations_note_chk
    check (worker_note is null or pg_catalog.length(worker_note) <= 1000),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index if not exists worker_payslip_confirmations_period_proj_state_idx
  on public.worker_payslip_confirmations (period_id, project_id, confirmation_state);

create index if not exists worker_payslip_confirmations_worker_period_idx
  on public.worker_payslip_confirmations (worker_id, period_id);

alter table public.worker_payslip_confirmations enable row level security;
alter table public.worker_payslip_confirmations force row level security;
revoke all on table public.worker_payslip_confirmations from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Internal Helpers (0 EXECUTE Grants)
-- =============================================================================

-- Auto-pull APPROVED salary_advance_requests per root worker for (period, project)
-- Anchored on coalesce(decided_at, created_at) in Asia/Ho_Chi_Minh (#407 rule)
create or replace function public.workday_payroll__internal_project_worker_advances(
  p_period_id uuid,
  p_project_id text
)
returns table(
  worker_id uuid,
  total_approved_vnd numeric(14, 0),
  disbursed_vnd numeric(14, 0),
  approved_unpaid_vnd numeric(14, 0),
  approved_count integer
)
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  with per as (
    select p.default_start_date, p.default_end_date
      from public.workday_recon_periods p
     where p.period_id = p_period_id
  )
  select coalesce(wp.merged_into_worker_id, wp.worker_id) as worker_id,
         coalesce(pg_catalog.sum(r.requested_amount_vnd), 0)::numeric(14, 0) as total_approved_vnd,
         coalesce(
           pg_catalog.sum(r.requested_amount_vnd) filter (
             where r.disbursed_at is not null or r.evidence_review_state = 'REVIEWED'
           ),
           0
         )::numeric(14, 0) as disbursed_vnd,
         coalesce(
           pg_catalog.sum(r.requested_amount_vnd) filter (
             where r.disbursed_at is null and r.evidence_review_state <> 'REVIEWED'
           ),
           0
         )::numeric(14, 0) as approved_unpaid_vnd,
         pg_catalog.count(*)::integer as approved_count
    from public.salary_advance_requests r
    join per on true
    join public.direct_entries e
      on e.entry_id = r.worker_entry_id
     and e.deleted_at is null
     and e.voided_at is null
    join public.worker_profiles wp
      on wp.worker_id = e.worker_id
   where r.project_id = p_project_id
     and r.request_state = 'APPROVED'
     and (coalesce(r.decided_at, r.created_at) at time zone 'Asia/Ho_Chi_Minh')::date
         between per.default_start_date and per.default_end_date
   group by coalesce(wp.merged_into_worker_id, wp.worker_id);
$function$;

revoke all on function public.workday_payroll__internal_project_worker_advances(uuid, text)
  from public, anon, authenticated, service_role;

-- Update workday_payroll__internal_resolve_actor_scope (exact same signature)
-- Adds strict #405 disbursing accountant flags and allows active Disbursing Accountant access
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
  v_is_disbursing boolean := false;
  v_has_active_disbursers boolean := false;
  v_can_disburse_payslip boolean := false;
  v_pm_ids text[] := array[]::text[];
  v_acct_ids text[] := array[]::text[];
  v_recruited_ids text[] := array[]::text[];
  v_allowed_ids text[] := array[]::text[];
  v_manageable_ids text[] := array[]::text[];
  v_disbursable_ids text[] := array[]::text[];
  v_all_project_ids text[] := array[]::text[];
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

  v_is_disbursing := coalesce((v_sa_auth->>'is_disbursing_accountant')::boolean, false);
  select exists (
           select 1
             from public.salary_advance_disbursing_accountants da
            where da.revoked_at is null
         )
    into v_has_active_disbursers;

  v_can_manage := v_is_full_admin or v_is_finance or v_is_bod or v_is_config;
  v_can_read_all := v_can_manage or v_is_auditor or v_is_disbursing;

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

  if v_can_manage or v_is_disbursing then
    select coalesce(pg_catalog.array_agg(p.project_id order by p.project_id asc), array[]::text[])
      into v_all_project_ids
      from public.direct_entry_projects p;
  end if;

  if v_can_manage then
    v_manageable_ids := v_all_project_ids;
  else
    v_manageable_ids := v_acct_ids;
  end if;

  v_can_manage_scoped := v_can_manage or coalesce(pg_catalog.array_length(v_acct_ids, 1), 0) > 0;

  if v_has_active_disbursers then
    v_can_disburse_payslip := v_is_disbursing;
    if v_is_disbursing then
      v_disbursable_ids := v_all_project_ids;
    else
      v_disbursable_ids := array[]::text[];
    end if;
  else
    v_can_disburse_payslip := v_can_manage_scoped;
    v_disbursable_ids := v_manageable_ids;
  end if;

  return pg_catalog.jsonb_build_object(
    'app_user_id', v_user.app_user_id,
    'display_name', v_access->>'display_name',
    'employee_code', v_access->>'employee_code',
    'is_full_admin', v_is_full_admin,
    'can_manage_payroll', v_can_manage,
    'can_manage_scoped_payroll', v_can_manage_scoped,
    'can_read_all_projects', v_can_read_all,
    'is_project_scoped_readonly', (not v_can_read_all and not v_can_manage_scoped),
    'is_disbursing_accountant', v_is_disbursing,
    'has_active_disbursers', v_has_active_disbursers,
    'can_disburse_payslip', v_can_disburse_payslip,
    'managed_project_ids', pg_catalog.to_jsonb(v_pm_ids),
    'accountant_project_ids', pg_catalog.to_jsonb(v_acct_ids),
    'manageable_project_ids', pg_catalog.to_jsonb(v_manageable_ids),
    'disbursable_project_ids', pg_catalog.to_jsonb(v_disbursable_ids),
    'recruited_project_ids', pg_catalog.to_jsonb(v_recruited_ids),
    'allowed_project_ids', pg_catalog.to_jsonb(v_allowed_ids)
  );
end;
$function$;

revoke all on function public.workday_payroll__internal_resolve_actor_scope(text, uuid)
  from public, anon, authenticated, service_role;

-- Strict #405 assertion helper for marking payslip batch PAID & attaching UNC
create or replace function public.workday_payroll__internal_assert_payslip_disburser(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_id text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope jsonb;
  v_has_active_disbursers boolean := false;
  v_is_disbursing boolean := false;
  v_can_manage boolean := false;
  v_acct_ids text[] := array[]::text[];
  v_proj text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_has_active_disbursers := coalesce((v_scope->>'has_active_disbursers')::boolean, false);
  v_is_disbursing := coalesce((v_scope->>'is_disbursing_accountant')::boolean, false);
  v_can_manage := coalesce((v_scope->>'can_manage_payroll')::boolean, false);
  v_acct_ids := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')),
    array[]::text[]
  );

  if v_has_active_disbursers then
    if not v_is_disbursing then
      raise exception 'WORKDAY_DISBURSE_FORBIDDEN' using errcode = '42501';
    end if;
    return v_scope;
  end if;

  -- Fallback ONLY when 0 active Disbursing Accountants are configured
  if v_can_manage or (v_proj is not null and v_proj = any(v_acct_ids)) then
    return v_scope;
  end if;

  raise exception 'WORKDAY_DISBURSE_FORBIDDEN' using errcode = '42501';
end;
$function$;

revoke all on function public.workday_payroll__internal_assert_payslip_disburser(text, uuid, text)
  from public, anon, authenticated, service_role;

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
    'has_payment_evidence', (p_batch.payment_evidence_r2_key is not null),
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
    'created_at', public.project_hub__internal_iso_utc(p_batch.created_at),
    'updated_at', public.project_hub__internal_iso_utc(p_batch.updated_at)
  );
$function$;

revoke all on function public.workday_payroll__internal_payslip_batch_json(
  public.project_payroll_payslip_batches, boolean, boolean, boolean
) from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Payslip Frame, CRUD, Publish, Reject, Mark-Paid & Evidence RPCs
-- =============================================================================

-- 1. public.workday_payroll_get_payslip_frame_v1
create or replace function public.workday_payroll_get_payslip_frame_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_period_id uuid,
  p_project_id text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_proj text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_period public.workday_recon_periods%rowtype;
  v_project public.direct_entry_projects%rowtype;
  v_wd_batch public.payroll_import_batches%rowtype;
  v_has_wd_batch boolean := false;
  v_rows jsonb := '[]'::jsonb;
begin
  if v_proj is null then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_proj
  );

  select p.*
    into v_period
    from public.workday_recon_periods p
   where p.period_id = p_period_id;

  if not found then
    raise exception 'WORKDAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  select prj.*
    into v_project
    from public.direct_entry_projects prj
   where prj.project_id = v_proj;

  if not found then
    raise exception 'WORKDAY_PROJECT_NOT_FOUND' using errcode = '22023';
  end if;

  select b.*
    into v_wd_batch
    from public.payroll_import_batches b
   where b.period_id = v_period.period_id
     and b.status = 'PUBLISHED'
     and not b.is_stale
     and (
       b.scope_project_id = v_proj
       or (
         b.scope_project_id is null
         and exists (
           select 1
             from public.payroll_import_rows r0
            where r0.batch_id = b.batch_id
              and r0.project_id = v_proj
              and not r0.is_stale
         )
       )
     )
   order by (b.scope_project_id = v_proj) desc, (b.workday_finalized_at is not null) desc, b.revision desc
   limit 1;

  v_has_wd_batch := found;

  if v_has_wd_batch then
    with verified_wd as (
      select pr.resolved_worker_id as worker_id,
             (pg_catalog.array_agg(pr.row_id order by pr.row_index asc))[1] as source_workday_row_id,
             pg_catalog.min(pr.row_index) as first_row_index,
             coalesce(pg_catalog.sum(pr.total_workdays), 0)::numeric(10, 2) as total_workdays,
             coalesce(pg_catalog.sum(pr.hc_workdays), 0)::numeric(10, 2) as hc_workdays,
             coalesce(pg_catalog.sum(pr.cn_workdays), 0)::numeric(10, 2) as cn_workdays,
             coalesce(pg_catalog.sum(pr.holiday_workdays), 0)::numeric(10, 2) as holiday_workdays,
             coalesce(pg_catalog.sum(pr.prev_month_workdays), 0)::numeric(10, 2) as prev_month_workdays,
             coalesce(pg_catalog.sum(pr.total_hours), 0)::numeric(10, 2) as total_hours,
             (pg_catalog.array_agg(wc.confirmation_state order by pr.row_index asc))[1] as confirmation_state
        from public.payroll_import_rows pr
        left join public.worker_workday_confirmations wc on wc.row_id = pr.row_id
       where pr.batch_id = v_wd_batch.batch_id
         and pr.project_id = v_proj
         and not pr.is_stale
         and pr.resolved_worker_id is not null
         and pr.match_tier in ('AUTO_DETERMINISTIC', 'CONFIRMED_MANUAL')
       group by pr.resolved_worker_id
    ),
    adv as (
      select *
        from public.workday_payroll__internal_project_worker_advances(v_period.period_id, v_proj)
    ),
    ordered as (
      select pg_catalog.row_number() over (order by vw.first_row_index asc, wp.worker_code asc)::integer as row_index,
             vw.source_workday_row_id,
             vw.worker_id,
             wp.worker_code,
             ent.employee_code,
             wp.display_name as full_name,
             vw.total_workdays,
             vw.hc_workdays,
             vw.cn_workdays,
             vw.holiday_workdays,
             vw.prev_month_workdays,
             vw.total_hours,
             vw.confirmation_state,
             coalesce(adv.total_approved_vnd, 0)::numeric(14, 0) as system_advance_deduction_vnd,
             coalesce(adv.disbursed_vnd, 0)::numeric(14, 0) as system_advance_disbursed_vnd,
             coalesce(adv.approved_unpaid_vnd, 0)::numeric(14, 0) as system_advance_approved_unpaid_vnd,
             coalesce(adv.approved_count, 0)::integer as approved_advance_count
        from verified_wd vw
        join public.worker_profiles wp on wp.worker_id = vw.worker_id
        left join lateral (
          select e.employee_code
            from public.direct_entries e
            join public.worker_profiles wp2 on wp2.worker_id = e.worker_id
           where e.project_id = v_proj
             and e.deleted_at is null
             and e.voided_at is null
             and coalesce(wp2.merged_into_worker_id, wp2.worker_id) = vw.worker_id
           order by e.first_work_date desc, e.entry_id desc
           limit 1
        ) ent on true
        left join adv on adv.worker_id = vw.worker_id
    )
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'row_index', o.row_index,
          'source_workday_row_id', o.source_workday_row_id,
          'worker_id', o.worker_id,
          'worker_code', o.worker_code,
          'employee_code', o.employee_code,
          'full_name', o.full_name,
          'total_workdays', o.total_workdays,
          'hc_workdays', o.hc_workdays,
          'cn_workdays', o.cn_workdays,
          'holiday_workdays', o.holiday_workdays,
          'prev_month_workdays', o.prev_month_workdays,
          'total_hours', o.total_hours,
          'confirmation_state', o.confirmation_state,
          'system_advance_deduction_vnd', o.system_advance_deduction_vnd,
          'system_advance_disbursed_vnd', o.system_advance_disbursed_vnd,
          'system_advance_approved_unpaid_vnd', o.system_advance_approved_unpaid_vnd,
          'approved_advance_count', o.approved_advance_count
        )
        order by o.row_index asc
      ),
      '[]'::jsonb
    )
      into v_rows
      from ordered o;
  end if;

  return pg_catalog.jsonb_build_object(
    'period', pg_catalog.jsonb_build_object(
      'period_id', v_period.period_id,
      'period_code', v_period.period_code,
      'label', v_period.label,
      'default_start_date', v_period.default_start_date::text,
      'default_end_date', v_period.default_end_date::text,
      'status', v_period.status
    ),
    'project', pg_catalog.jsonb_build_object(
      'project_id', v_project.project_id,
      'display_name', v_project.display_name
    ),
    'source_workday_batch_id', case when v_has_wd_batch then v_wd_batch.batch_id else null end,
    'workday_finalized_at', case when v_has_wd_batch then public.project_hub__internal_iso_utc(v_wd_batch.workday_finalized_at) else null end,
    'rows', v_rows
  );
end;
$function$;

revoke all on function public.workday_payroll_get_payslip_frame_v1(text, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_get_payslip_frame_v1(text, uuid, uuid, text)
  to service_role;

-- 2. public.workday_payroll_create_payslip_batch_v1
create or replace function public.workday_payroll_create_payslip_batch_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_period_id uuid,
  p_project_id text,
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
  v_proj text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_scope jsonb;
  v_can_disburse boolean := false;
  v_period public.workday_recon_periods%rowtype;
  v_wd_batch public.payroll_import_batches%rowtype;
  v_next_rev integer := 1;
  v_batch public.project_payroll_payslip_batches%rowtype;
  v_rows jsonb := coalesce(p_rows, '[]'::jsonb);
  v_row jsonb;
  v_idx integer := 0;
  v_row_idx integer;
  v_src_row_id uuid;
  v_worker_id uuid;
  v_worker_code_raw text;
  v_emp_code_raw text;
  v_worker_name_raw text;
  v_total_wd numeric(10, 2);
  v_base numeric(14, 0);
  v_ot numeric(14, 0);
  v_allow numeric(14, 0);
  v_gross numeric(14, 0);
  v_sys_adv numeric(14, 0);
  v_sys_disb numeric(14, 0);
  v_sys_unpaid numeric(14, 0);
  v_imp_adv numeric(14, 0);
  v_diff numeric(14, 0);
  v_other_ded numeric(14, 0);
  v_net numeric(14, 0);
  v_note text;
  v_total_rows integer := 0;
  v_matched_count integer := 0;
  v_unmatched_count integer := 0;
  v_mismatch_count integer := 0;
  v_unpaid_warn_count integer := 0;
  v_sum_gross numeric(16, 0) := 0;
  v_sum_sys_adv numeric(16, 0) := 0;
  v_sum_imp_adv numeric(16, 0) := 0;
  v_sum_other_ded numeric(16, 0) := 0;
  v_sum_net numeric(16, 0) := 0;
  v_next_status text;
  v_rows_out jsonb := '[]'::jsonb;
begin
  if v_proj is null then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  v_scope := public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_proj
  );
  v_can_disburse := v_proj = any(
    coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'disbursable_project_ids')), array[]::text[])
  );

  if pg_catalog.jsonb_typeof(v_rows) <> 'array'
     or pg_catalog.jsonb_array_length(v_rows) < 1
     or pg_catalog.btrim(coalesce(p_file_name, '')) = ''
     or pg_catalog.length(pg_catalog.btrim(coalesce(p_file_name, ''))) > 255
     or pg_catalog.btrim(coalesce(p_r2_object_key, '')) = ''
     or pg_catalog.length(pg_catalog.btrim(coalesce(p_r2_object_key, ''))) not between 3 and 512
     or coalesce(p_file_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_file_size_bytes, 0) not between 1 and 52428800 then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  if not exists (select 1 from public.direct_entry_projects prj where prj.project_id = v_proj) then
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

  if p_source_workday_batch_id is not null then
    select b.*
      into v_wd_batch
      from public.payroll_import_batches b
     where b.batch_id = p_source_workday_batch_id;
    if not found
       or v_wd_batch.period_id <> v_period.period_id
       or (v_wd_batch.scope_project_id is not null and v_wd_batch.scope_project_id <> v_proj) then
      raise exception 'WORKDAY_BATCH_NOT_FOUND' using errcode = '22023';
    end if;
  end if;

  select coalesce(pg_catalog.max(pb.revision), 0) + 1
    into v_next_rev
    from public.project_payroll_payslip_batches pb
   where pb.period_id = v_period.period_id
     and pb.project_id = v_proj;

  insert into public.project_payroll_payslip_batches (
    period_id,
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
    v_period.period_id,
    v_proj,
    v_next_rev,
    p_source_workday_batch_id,
    'DRAFT',
    false,
    pg_catalog.btrim(p_file_name),
    p_file_sha256,
    pg_catalog.btrim(p_r2_object_key),
    p_file_size_bytes,
    '{}'::jsonb,
    p_app_user_id,
    v_now,
    v_now
  )
  returning * into v_batch;

  for v_row in select value from pg_catalog.jsonb_array_elements(v_rows)
  loop
    v_idx := v_idx + 1;
    v_row_idx := coalesce((v_row->>'row_index')::integer, v_idx);
    v_src_row_id := nullif(pg_catalog.btrim(coalesce(v_row->>'source_workday_row_id', '')), '')::uuid;
    v_worker_id := nullif(pg_catalog.btrim(coalesce(v_row->>'resolved_worker_id', coalesce(v_row->>'worker_id', ''))), '')::uuid;
    v_worker_code_raw := nullif(pg_catalog.btrim(coalesce(v_row->>'worker_code_raw', coalesce(v_row->>'worker_code', ''))), '');
    v_emp_code_raw := nullif(pg_catalog.btrim(coalesce(v_row->>'employee_code_raw', coalesce(v_row->>'employee_code', ''))), '');
    v_worker_name_raw := pg_catalog.btrim(coalesce(v_row->>'worker_name_raw', coalesce(v_row->>'full_name', '')));
    if v_worker_name_raw = '' then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;

    -- Resolve worker_id from source_workday_row_id, worker_code, or employee_code on this project
    if v_worker_id is null and v_src_row_id is not null then
      select pr.resolved_worker_id
        into v_worker_id
        from public.payroll_import_rows pr
       where pr.row_id = v_src_row_id
         and pr.project_id = v_proj
         and pr.match_tier in ('AUTO_DETERMINISTIC', 'CONFIRMED_MANUAL');
    end if;

    if v_worker_id is null and v_worker_code_raw is not null then
      select coalesce(wp.merged_into_worker_id, wp.worker_id)
        into v_worker_id
        from public.worker_profiles wp
       where pg_catalog.upper(wp.worker_code) = pg_catalog.upper(v_worker_code_raw)
       limit 1;
    end if;

    if v_worker_id is null and v_emp_code_raw is not null then
      select coalesce(wp.merged_into_worker_id, wp.worker_id)
        into v_worker_id
        from public.direct_entries e
        join public.worker_profiles wp on wp.worker_id = e.worker_id
       where e.project_id = v_proj
         and e.deleted_at is null
         and e.voided_at is null
         and pg_catalog.lower(e.employee_code) = pg_catalog.lower(v_emp_code_raw)
       order by e.first_work_date desc, e.entry_id desc
       limit 1;
    end if;

    -- Canonicalize merged worker profile and validate existence
    if v_worker_id is not null then
      select coalesce(wp.merged_into_worker_id, wp.worker_id)
        into v_worker_id
        from public.worker_profiles wp
       where wp.worker_id = v_worker_id;
    end if;

    v_total_wd := coalesce((v_row->>'total_workdays')::numeric(10, 2), 0);
    v_base := pg_catalog.round(coalesce((v_row->>'base_salary_vnd')::numeric, 0), 0)::numeric(14, 0);
    v_ot := pg_catalog.round(coalesce((v_row->>'overtime_salary_vnd')::numeric, 0), 0)::numeric(14, 0);
    v_allow := pg_catalog.round(coalesce((v_row->>'allowance_bonus_vnd')::numeric, 0), 0)::numeric(14, 0);
    v_gross := case
      when nullif(pg_catalog.btrim(coalesce(v_row->>'gross_income_vnd', '')), '') is not null
        then pg_catalog.round((v_row->>'gross_income_vnd')::numeric, 0)::numeric(14, 0)
      else (v_base + v_ot + v_allow)
    end;
    v_imp_adv := pg_catalog.round(coalesce((v_row->>'imported_advance_deduction_vnd')::numeric, 0), 0)::numeric(14, 0);
    v_other_ded := pg_catalog.round(coalesce((v_row->>'other_deduction_vnd')::numeric, 0), 0)::numeric(14, 0);
    v_net := case
      when nullif(pg_catalog.btrim(coalesce(v_row->>'net_pay_vnd', '')), '') is not null
        then pg_catalog.round((v_row->>'net_pay_vnd')::numeric, 0)::numeric(14, 0)
      else (v_gross - v_imp_adv - v_other_ded)
    end;
    v_note := nullif(pg_catalog.btrim(coalesce(v_row->>'note_raw', '')), '');
    if v_note is not null and pg_catalog.length(v_note) > 2000 then
      v_note := pg_catalog.left(v_note, 2000);
    end if;

    -- Pull system salary advances from salary_advance_requests (APPROVED in period)
    v_sys_adv := 0;
    v_sys_disb := 0;
    v_sys_unpaid := 0;
    if v_worker_id is not null then
      select a.total_approved_vnd, a.disbursed_vnd, a.approved_unpaid_vnd
        into v_sys_adv, v_sys_disb, v_sys_unpaid
        from public.workday_payroll__internal_project_worker_advances(v_period.period_id, v_proj) a
       where a.worker_id = v_worker_id;
      v_sys_adv := coalesce(v_sys_adv, 0);
      v_sys_disb := coalesce(v_sys_disb, 0);
      v_sys_unpaid := coalesce(v_sys_unpaid, 0);
    end if;

    v_diff := v_imp_adv - v_sys_adv;

    insert into public.project_payroll_payslip_rows (
      payslip_batch_id,
      period_id,
      project_id,
      row_index,
      source_workday_row_id,
      resolved_worker_id,
      worker_code_raw,
      employee_code_raw,
      worker_name_raw,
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
      note_raw,
      is_stale,
      created_at,
      updated_at
    )
    values (
      v_batch.payslip_batch_id,
      v_period.period_id,
      v_proj,
      v_row_idx,
      v_src_row_id,
      v_worker_id,
      v_worker_code_raw,
      v_emp_code_raw,
      v_worker_name_raw,
      v_total_wd,
      v_base,
      v_ot,
      v_allow,
      v_gross,
      v_sys_adv,
      v_sys_disb,
      v_sys_unpaid,
      v_imp_adv,
      v_diff,
      v_other_ded,
      v_net,
      'UNPAID',
      v_note,
      false,
      v_now,
      v_now
    );

    v_total_rows := v_total_rows + 1;
    if v_worker_id is not null then
      v_matched_count := v_matched_count + 1;
    else
      v_unmatched_count := v_unmatched_count + 1;
    end if;
    if v_diff <> 0 then
      v_mismatch_count := v_mismatch_count + 1;
    end if;
    if v_sys_unpaid > 0 then
      v_unpaid_warn_count := v_unpaid_warn_count + 1;
    end if;
    v_sum_gross := v_sum_gross + v_gross;
    v_sum_sys_adv := v_sum_sys_adv + v_sys_adv;
    v_sum_imp_adv := v_sum_imp_adv + v_imp_adv;
    v_sum_other_ded := v_sum_other_ded + v_other_ded;
    v_sum_net := v_sum_net + v_net;
  end loop;

  v_next_status := case
    when v_unmatched_count = 0 and v_mismatch_count = 0 then 'VALIDATED'
    else 'DRAFT'
  end;

  update public.project_payroll_payslip_batches
     set status = v_next_status,
         summary_json = pg_catalog.jsonb_build_object(
           'total_rows', v_total_rows,
           'matched_worker_count', v_matched_count,
           'unmatched_worker_count', v_unmatched_count,
           'advance_mismatch_count', v_mismatch_count,
           'unpaid_advance_warning_count', v_unpaid_warn_count,
           'total_gross_vnd', v_sum_gross::text,
           'total_system_advance_vnd', v_sum_sys_adv::text,
           'total_imported_advance_vnd', v_sum_imp_adv::text,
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
        'period_id', r.period_id,
        'project_id', r.project_id,
        'row_index', r.row_index,
        'source_workday_row_id', r.source_workday_row_id,
        'resolved_worker_id', r.resolved_worker_id,
        'resolved_worker_code', wp.worker_code,
        'resolved_worker_name', wp.display_name,
        'worker_code_raw', r.worker_code_raw,
        'employee_code_raw', r.employee_code_raw,
        'worker_name_raw', r.worker_name_raw,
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
        'note_raw', r.note_raw,
        'is_stale', r.is_stale,
        'confirmation_state', null,
        'worker_confirmed_at', null,
        'dispute_request_id', null
      )
      order by r.row_index asc
    ),
    '[]'::jsonb
  )
    into v_rows_out
    from public.project_payroll_payslip_rows r
    left join public.worker_profiles wp on wp.worker_id = r.resolved_worker_id
   where r.payslip_batch_id = v_batch.payslip_batch_id;

  return pg_catalog.jsonb_build_object(
    'batch', public.workday_payroll__internal_payslip_batch_json(v_batch, true, v_can_disburse, false),
    'rows', v_rows_out
  );
end;
$function$;

revoke all on function public.workday_payroll_create_payslip_batch_v1(
  text, uuid, uuid, text, uuid, text, text, text, bigint, jsonb
) from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_create_payslip_batch_v1(
  text, uuid, uuid, text, uuid, text, text, text, bigint, jsonb
) to service_role;

-- 3. public.workday_payroll_list_payslip_batches_v1
create or replace function public.workday_payroll_list_payslip_batches_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_period_id uuid default null,
  p_project_id text default null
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
  v_proj text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_batches jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_can_manage := coalesce((v_scope->>'can_manage_payroll')::boolean, false);
  v_is_disbursing := coalesce((v_scope->>'is_disbursing_accountant')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);
  v_acct_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')), array[]::text[]);
  v_disb_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'disbursable_project_ids')), array[]::text[]);

  if v_proj is not null and not v_can_all and not (v_proj = any(v_allowed)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      public.workday_payroll__internal_payslip_batch_json(
        b,
        (v_can_manage or b.project_id = any(v_acct_ids)),
        (b.project_id = any(v_disb_ids)),
        false
      )
      order by b.created_at desc, b.revision desc
    ),
    '[]'::jsonb
  )
    into v_batches
    from public.project_payroll_payslip_batches b
   where (p_period_id is null or b.period_id = p_period_id)
     and (v_proj is null or b.project_id = v_proj)
     and (
       v_can_manage
       or (v_can_all and not v_is_disbursing)
       or (b.project_id = any(v_acct_ids))
       or (v_is_disbursing and b.status in ('PUBLISHED', 'PAID'))
       or (b.project_id = any(v_allowed) and b.status in ('PUBLISHED', 'PAID'))
     );

  return pg_catalog.jsonb_build_object('batches', v_batches);
end;
$function$;

revoke all on function public.workday_payroll_list_payslip_batches_v1(text, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_list_payslip_batches_v1(text, uuid, uuid, text)
  to service_role;

-- 4. public.workday_payroll_get_payslip_batch_v1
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
        'project_id', r.project_id,
        'row_index', r.row_index,
        'source_workday_row_id', r.source_workday_row_id,
        'resolved_worker_id', r.resolved_worker_id,
        'resolved_worker_code', wp.worker_code,
        'resolved_worker_name', wp.display_name,
        'worker_code_raw', r.worker_code_raw,
        'employee_code_raw', r.employee_code_raw,
        'worker_name_raw', r.worker_name_raw,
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

-- 5. public.workday_payroll_publish_payslip_batch_v1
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
       and ob.payslip_batch_id <> v_batch.payslip_batch_id
       and ob.status = 'PAID'
       and not ob.is_stale
  ) then
    raise exception 'WORKDAY_PAYSLIP_ALREADY_PAID' using errcode = '22023';
  end if;

  -- Mark only previous PUBLISHED batches/rows for the same (period, project) stale
  update public.project_payroll_payslip_batches ob
     set is_stale = true,
         updated_at = v_now
   where ob.period_id = v_batch.period_id
     and ob.project_id = v_batch.project_id
     and ob.payslip_batch_id <> v_batch.payslip_batch_id
     and ob.status = 'PUBLISHED'
     and ob.is_stale = false;
  get diagnostics v_stale_batches = row_count;

  update public.project_payroll_payslip_rows r
     set is_stale = true,
         updated_at = v_now
   where r.period_id = v_batch.period_id
     and r.project_id = v_batch.project_id
     and r.payslip_batch_id <> v_batch.payslip_batch_id
     and r.is_stale = false
     and exists (
       select 1
         from public.project_payroll_payslip_batches ob
        where ob.payslip_batch_id = r.payslip_batch_id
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

  -- Upsert cycle instance -> PAYSLIP_PUBLISHED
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

  return pg_catalog.jsonb_build_object(
    'batch', public.workday_payroll__internal_payslip_batch_json(v_batch, true, v_can_disburse, false),
    'stale_batch_count', coalesce(v_stale_batches, 0),
    'cycle', pg_catalog.jsonb_build_object(
      'cycle_id', v_cycle.cycle_id,
      'period_id', v_cycle.period_id,
      'project_id', v_cycle.project_id,
      'cycle_status', v_cycle.cycle_status,
      'payslip_published_at', public.project_hub__internal_iso_utc(v_cycle.payslip_published_at),
      'payroll_paid_at', public.project_hub__internal_iso_utc(v_cycle.payroll_paid_at),
      'latest_payslip_batch_id', v_cycle.latest_payslip_batch_id
    )
  );
end;
$function$;

revoke all on function public.workday_payroll_publish_payslip_batch_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_publish_payslip_batch_v1(text, uuid, uuid)
  to service_role;

-- 6. public.workday_payroll_reject_payslip_batch_v1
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
         rejected_by_app_user_id = p_app_user_id,
         rejected_at = v_now,
         rejection_reason = v_reason,
         updated_at = v_now
   where payslip_batch_id = v_batch.payslip_batch_id
   returning * into v_batch;

  return pg_catalog.jsonb_build_object(
    'batch', public.workday_payroll__internal_payslip_batch_json(v_batch, true, false, false)
  );
end;
$function$;

revoke all on function public.workday_payroll_reject_payslip_batch_v1(text, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_reject_payslip_batch_v1(text, uuid, uuid, text)
  to service_role;

-- 7. public.workday_payroll_mark_payslip_batch_paid_v1 (STRICT #405 Disbursing Separation)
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

  update public.project_payroll_payslip_rows
     set payment_status = 'PAID',
         updated_at = v_now
   where payslip_batch_id = v_batch.payslip_batch_id
     and not is_stale;
  get diagnostics v_paid_rows = row_count;

  update public.project_payroll_cycle_instances
     set payroll_paid_at = v_now,
         cycle_status = 'PAID',
         latest_payslip_batch_id = v_batch.payslip_batch_id,
         updated_at = v_now
   where period_id = v_batch.period_id
     and project_id = v_batch.project_id
   returning * into v_cycle;

  return pg_catalog.jsonb_build_object(
    'batch', public.workday_payroll__internal_payslip_batch_json(v_batch, false, false, false),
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

-- 8. public.workday_payroll_get_payslip_evidence_context_v1 (Internal Finance/Disburser/PA ONLY)
create or replace function public.workday_payroll_get_payslip_evidence_context_v1(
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
  v_acct_ids text[] := array[]::text[];
  v_batch public.project_payroll_payslip_batches%rowtype;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_acct_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')), array[]::text[]);

  select b.*
    into v_batch
    from public.project_payroll_payslip_batches b
   where b.payslip_batch_id = p_payslip_batch_id;

  if not found then
    raise exception 'WORKDAY_PAYSLIP_BATCH_NOT_FOUND' using errcode = '22023';
  end if;

  -- Strictly internal global finance/admin/auditor/disburser or assigned project accountant ONLY
  if not v_can_all and not (v_batch.project_id = any(v_acct_ids)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  if v_batch.payment_evidence_r2_key is null then
    raise exception 'WORKDAY_EVIDENCE_NOT_FOUND' using errcode = '22023';
  end if;

  return pg_catalog.jsonb_build_object(
    'payslip_batch_id', v_batch.payslip_batch_id,
    'storage_key', v_batch.payment_evidence_r2_key,
    'file_name', v_batch.payment_evidence_file_name,
    'mime_type', v_batch.payment_evidence_mime_type,
    'byte_size', v_batch.payment_evidence_byte_size,
    'sha256', v_batch.payment_evidence_sha256
  );
end;
$function$;

revoke all on function public.workday_payroll_get_payslip_evidence_context_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_get_payslip_evidence_context_v1(text, uuid, uuid)
  to service_role;

-- Update workday_payroll_list_project_cycles_v1 (exact same 4-arg signature)
-- Exposes latest_payslip_batch_status, latest_payslip_batch_revision, can_mark_payslip_paid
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
  v_disb_ids text[] := array[]::text[];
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
  v_disb_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'disbursable_project_ids')), array[]::text[]);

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
         or exists (
           select 1
             from public.project_payroll_payslip_batches pb0
            where pb0.period_id = v_period.period_id
              and pb0.project_id = p.project_id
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
           coalesce(cyc.payslip_published_at, lat_ps.published_at) as payslip_published_at,
           coalesce(cyc.payroll_paid_at, lat_ps.paid_at) as payroll_paid_at,
           coalesce(cyc.latest_workday_batch_id, lat_batch.batch_id) as latest_workday_batch_id,
           lat_batch.revision as latest_workday_batch_revision,
           lat_batch.status as latest_workday_batch_status,
           lat_batch.scope_project_id as latest_workday_batch_scope_project_id,
           coalesce(cyc.latest_payslip_batch_id, lat_ps.payslip_batch_id) as latest_payslip_batch_id,
           lat_ps.revision as latest_payslip_batch_revision,
           lat_ps.status as latest_payslip_batch_status,
           coalesce(cs.total_verified_rows, 0) as total_verified_rows,
           coalesce(cs.confirmed_by_worker_count, 0) as confirmed_by_worker_count,
           coalesce(cs.auto_confirmed_count, 0) as auto_confirmed_count,
           coalesce(cs.disputed_count, 0) as disputed_count,
           coalesce(cs.pending_count, 0) as pending_count,
           (v_can_manage or p.project_id = any(v_acct_ids)) as can_manage_project,
           (p.project_id = any(v_disb_ids)) as can_disburse_project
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
        select ps.*
          from public.project_payroll_payslip_batches ps
         where ps.period_id = v_period.period_id
           and ps.project_id = p.project_id
           and (
             (cyc.latest_payslip_batch_id is not null and ps.payslip_batch_id = cyc.latest_payslip_batch_id)
             or (
               cyc.latest_payslip_batch_id is null
               and ps.status in ('PUBLISHED', 'PAID')
               and not ps.is_stale
             )
           )
         order by (ps.payslip_batch_id = cyc.latest_payslip_batch_id) desc, ps.revision desc
         limit 1
      ) lat_ps on true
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
        'latest_payslip_batch_revision', e.latest_payslip_batch_revision,
        'latest_payslip_batch_status', e.latest_payslip_batch_status,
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
        ),
        'can_mark_payslip_paid', (
          e.can_disburse_project
          and e.latest_payslip_batch_id is not null
          and e.latest_payslip_batch_status = 'PUBLISHED'
          and e.payroll_paid_at is null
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
-- SECTION 4: Worker Portal Payslip RPCs (Zero-PII, service_role ONLY)
-- =============================================================================

-- Update worker_portal_create_dispute_v1 (exact same 8-arg signature)
-- Also syncs worker_payslip_confirmations when reason_code = 'PAYROLL_AMOUNT_MISMATCH'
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
  v_payslip_row_id uuid;
  v_item_id uuid;
  v_adv jsonb;
  v_title_prefix text;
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

  v_title_prefix := case
    when v_reason_code = 'PAYROLL_AMOUNT_MISMATCH' then 'Khieu nai luong '
    else 'Khieu nai cong '
  end;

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
    v_title_prefix || v_period.period_code || ' - ' || coalesce(v_proj_name, v_entry.project_id),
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

  if v_reason_code = 'PAYROLL_AMOUNT_MISMATCH' then
    select psr.payslip_row_id
      into v_payslip_row_id
      from public.project_payroll_payslip_batches psb
      join public.project_payroll_payslip_rows psr on psr.payslip_batch_id = psb.payslip_batch_id
     where psb.period_id = v_period.period_id
       and psb.project_id = v_entry.project_id
       and psb.status in ('PUBLISHED', 'PAID')
       and not psb.is_stale
       and not psr.is_stale
       and psr.resolved_worker_id = v_worker_id
     order by psb.revision desc, psr.row_index asc
     limit 1;

    if v_payslip_row_id is not null then
      insert into public.worker_payslip_confirmations (
        payslip_row_id,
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
        v_payslip_row_id,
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
      on conflict (payslip_row_id) do update
         set confirmation_state = 'DISPUTED',
             dispute_request_id = excluded.dispute_request_id,
             worker_note = coalesce(excluded.worker_note, public.worker_payslip_confirmations.worker_note),
             updated_at = v_now;
    end if;
  elsif v_payroll_row_id is not null then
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

-- 9. public.worker_portal_list_payslips_v1 (Zero-PII, VERIFIED links only, zero batch UNC / internal notes)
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
             per.period_code,
             per.label as period_label,
             per.default_start_date,
             pr.project_id,
             prj.display_name as project_name,
             vpe.entry_id,
             vpe.employee_code,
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
        left join public.worker_payslip_confirmations wc on wc.payslip_row_id = pr.payslip_row_id
        left join public.approval_requests dr on dr.request_id = wc.dispute_request_id
       where p_period_id is null or pb.period_id = p_period_id
    )
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'payslip_row_id', mp.payslip_row_id,
          'payslip_batch_id', mp.payslip_batch_id,
          'period_id', mp.period_id,
          'period_code', mp.period_code,
          'period_label', mp.period_label,
          'project_id', mp.project_id,
          'project_name', mp.project_name,
          'entry_id', mp.entry_id,
          'employee_code', mp.employee_code,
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
          'can_dispute', true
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

-- 10. public.worker_portal_confirm_payslip_v1 (CONFIRM or DISPUTE with PAYROLL_AMOUNT_MISMATCH)
create or replace function public.worker_portal_confirm_payslip_v1(
  p_auth_subject text,
  p_payslip_row_id uuid,
  p_action text default 'CONFIRM',
  p_worker_note text default null,
  p_reason_text text default null,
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
  v_worker_id uuid;
  v_action text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_action, 'CONFIRM')));
  v_note text := nullif(pg_catalog.btrim(coalesce(p_worker_note, '')), '');
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason_text, '')), '');
  v_row public.project_payroll_payslip_rows%rowtype;
  v_batch public.project_payroll_payslip_batches%rowtype;
  v_entry_id uuid;
  v_existing public.worker_payslip_confirmations%rowtype;
  v_conf public.worker_payslip_confirmations%rowtype;
  v_dispute_res jsonb := null;
begin
  v_wa := public.worker_portal__internal_assert_worker_actor(p_auth_subject);
  v_worker_id := public.worker_portal__internal_resolve_worker_id(v_wa);

  if v_action not in ('CONFIRM', 'DISPUTE') then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  if p_payslip_row_id is null then
    raise exception 'WORKDAY_PAYSLIP_ROW_NOT_FOUND' using errcode = '22023';
  end if;

  if v_note is not null and (
    pg_catalog.length(v_note) > 1000
    or v_note ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
  ) then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select pr.*
    into v_row
    from public.project_payroll_payslip_rows pr
   where pr.payslip_row_id = p_payslip_row_id
   for update;

  if not found then
    raise exception 'WORKDAY_PAYSLIP_ROW_NOT_FOUND' using errcode = '22023';
  end if;

  select pb.*
    into v_batch
    from public.project_payroll_payslip_batches pb
   where pb.payslip_batch_id = v_row.payslip_batch_id
   for update;

  select e.entry_id
    into v_entry_id
    from public.worker_account_entry_links l
    join public.direct_entries e
      on e.entry_id = l.entry_id
     and e.deleted_at is null
     and e.voided_at is null
   where l.worker_account_id = v_wa.worker_account_id
     and l.link_state = 'VERIFIED'
     and e.project_id = v_row.project_id
   order by e.first_work_date desc, e.entry_id desc
   limit 1;

  if not found
     or v_batch.status not in ('PUBLISHED', 'PAID')
     or v_batch.is_stale
     or v_row.is_stale
     or v_worker_id is null
     or v_row.resolved_worker_id is distinct from v_worker_id
     or v_entry_id is null then
    raise exception 'WORKER_PORTAL_FORBIDDEN' using errcode = '42501';
  end if;

  if v_action = 'DISPUTE' then
    v_reason := coalesce(v_reason, v_note);
    if v_reason is null or pg_catalog.length(v_reason) not between 2 and 1000 then
      raise exception 'WORKER_DISPUTE_INVALID_INPUT' using errcode = '22023';
    end if;

    v_dispute_res := public.worker_portal_create_dispute_v1(
      p_auth_subject,
      v_entry_id,
      v_row.period_id,
      'PAYROLL_AMOUNT_MISMATCH',
      v_reason,
      null,
      v_note,
      p_idempotency_key
    );

    select wc.*
      into v_conf
      from public.worker_payslip_confirmations wc
     where wc.payslip_row_id = v_row.payslip_row_id;

    return pg_catalog.jsonb_build_object(
      'confirmation', pg_catalog.jsonb_build_object(
        'confirmation_id', v_conf.confirmation_id,
        'payslip_row_id', v_conf.payslip_row_id,
        'period_id', v_conf.period_id,
        'project_id', v_conf.project_id,
        'confirmation_state', v_conf.confirmation_state,
        'confirmed_at', public.project_hub__internal_iso_utc(v_conf.confirmed_at),
        'dispute_request_id', v_conf.dispute_request_id,
        'worker_note', v_conf.worker_note
      ),
      'already_confirmed', false,
      'dispute', v_dispute_res->'dispute'
    );
  end if;

  select wc.*
    into v_existing
    from public.worker_payslip_confirmations wc
   where wc.payslip_row_id = v_row.payslip_row_id
   for update;

  if found then
    if v_existing.confirmation_state = 'CONFIRMED_BY_WORKER' then
      return pg_catalog.jsonb_build_object(
        'confirmation', pg_catalog.jsonb_build_object(
          'confirmation_id', v_existing.confirmation_id,
          'payslip_row_id', v_existing.payslip_row_id,
          'period_id', v_existing.period_id,
          'project_id', v_existing.project_id,
          'confirmation_state', v_existing.confirmation_state,
          'confirmed_at', public.project_hub__internal_iso_utc(v_existing.confirmed_at),
          'dispute_request_id', v_existing.dispute_request_id,
          'worker_note', v_existing.worker_note
        ),
        'already_confirmed', true,
        'dispute', null
      );
    end if;
    if v_existing.confirmation_state = 'DISPUTED' then
      raise exception 'WORKDAY_PAYSLIP_ROW_DISPUTED' using errcode = '22023';
    end if;
  end if;

  insert into public.worker_payslip_confirmations (
    payslip_row_id,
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
    v_row.payslip_row_id,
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
  returning * into v_conf;

  return pg_catalog.jsonb_build_object(
    'confirmation', pg_catalog.jsonb_build_object(
      'confirmation_id', v_conf.confirmation_id,
      'payslip_row_id', v_conf.payslip_row_id,
      'period_id', v_conf.period_id,
      'project_id', v_conf.project_id,
      'confirmation_state', v_conf.confirmation_state,
      'confirmed_at', public.project_hub__internal_iso_utc(v_conf.confirmed_at),
      'dispute_request_id', v_conf.dispute_request_id,
      'worker_note', v_conf.worker_note
    ),
    'already_confirmed', false,
    'dispute', null
  );
end;
$function$;

revoke all on function public.worker_portal_confirm_payslip_v1(text, uuid, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_confirm_payslip_v1(text, uuid, text, text, text, text)
  to service_role;

-- =============================================================================
-- SECTION 5: Owner Alignment & Fail-Closed Postcheck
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
    raise exception 'MIGRATION_412_OWNER_LOOKUP_FAILED';
  end if;

  if not pg_catalog.pg_has_role(current_user, v_owner_oid, 'SET') then
    return;
  end if;

  for v_obj in
    select tbl
      from pg_catalog.unnest(array[
        'project_payroll_payslip_batches',
        'project_payroll_payslip_rows',
        'worker_payslip_confirmations'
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
         'workday_payroll__internal_project_worker_advances',
         'workday_payroll__internal_resolve_actor_scope',
         'workday_payroll__internal_assert_payslip_disburser',
         'workday_payroll__internal_payslip_batch_json',
         'workday_payroll_get_payslip_frame_v1',
         'workday_payroll_create_payslip_batch_v1',
         'workday_payroll_list_payslip_batches_v1',
         'workday_payroll_get_payslip_batch_v1',
         'workday_payroll_publish_payslip_batch_v1',
         'workday_payroll_reject_payslip_batch_v1',
         'workday_payroll_mark_payslip_batch_paid_v1',
         'workday_payroll_get_payslip_evidence_context_v1',
         'workday_payroll_list_project_cycles_v1',
         'worker_portal_create_dispute_v1',
         'worker_portal_list_payslips_v1',
         'worker_portal_confirm_payslip_v1'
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
    'project_payroll_payslip_batches',
    'project_payroll_payslip_rows',
    'worker_payslip_confirmations'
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
      raise exception 'MIGRATION_412_RLS_POSTCHECK_FAILED: %', v_tbl;
    end if;

    if pg_catalog.has_table_privilege('public', ('public.' || v_tbl)::regclass, 'SELECT')
       or pg_catalog.has_table_privilege('anon', ('public.' || v_tbl)::regclass, 'SELECT')
       or pg_catalog.has_table_privilege('authenticated', ('public.' || v_tbl)::regclass, 'SELECT')
       or pg_catalog.has_table_privilege('service_role', ('public.' || v_tbl)::regclass, 'SELECT') then
      raise exception 'MIGRATION_412_TABLE_ACL_POSTCHECK_FAILED: %', v_tbl;
    end if;
  end loop;

  foreach v_fn in array array[
    'workday_payroll__internal_project_worker_advances(uuid,text)',
    'workday_payroll__internal_assert_payslip_disburser(text,uuid,text)',
    'workday_payroll__internal_payslip_batch_json(project_payroll_payslip_batches,boolean,boolean,boolean)'
  ]
  loop
    select exists (
      select 1
        from pg_catalog.unnest(array['public', 'anon', 'authenticated', 'service_role']) as r
       where pg_catalog.has_function_privilege(r, ('public.' || v_fn)::regprocedure, 'EXECUTE')
    ) into v_has_grant;

    if v_has_grant then
      raise exception 'MIGRATION_412_INTERNAL_GRANT_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;

  foreach v_fn in array array[
    'workday_payroll_get_payslip_frame_v1(text,uuid,uuid,text)',
    'workday_payroll_create_payslip_batch_v1(text,uuid,uuid,text,uuid,text,text,text,bigint,jsonb)',
    'workday_payroll_list_payslip_batches_v1(text,uuid,uuid,text)',
    'workday_payroll_get_payslip_batch_v1(text,uuid,uuid)',
    'workday_payroll_publish_payslip_batch_v1(text,uuid,uuid)',
    'workday_payroll_reject_payslip_batch_v1(text,uuid,uuid,text)',
    'workday_payroll_mark_payslip_batch_paid_v1(text,uuid,uuid,text,text,text,integer,text,text)',
    'workday_payroll_get_payslip_evidence_context_v1(text,uuid,uuid)',
    'worker_portal_list_payslips_v1(text,uuid)',
    'worker_portal_confirm_payslip_v1(text,uuid,text,text,text,text)'
  ]
  loop
    select p.prosecdef
      into v_secdef
      from pg_catalog.pg_proc p
     where p.oid = ('public.' || v_fn)::regprocedure;

    if not coalesce(v_secdef, false) then
      raise exception 'MIGRATION_412_RPC_SECDEF_POSTCHECK_FAILED: %', v_fn;
    end if;

    select exists (
      select 1
        from pg_catalog.unnest(array['public', 'anon', 'authenticated']) as r
       where pg_catalog.has_function_privilege(r, ('public.' || v_fn)::regprocedure, 'EXECUTE')
    ) into v_has_grant;

    v_has_svc_grant := pg_catalog.has_function_privilege('service_role', ('public.' || v_fn)::regprocedure, 'EXECUTE');

    if v_has_grant or not v_has_svc_grant then
      raise exception 'MIGRATION_412_RPC_ACL_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;
end;
$postcheck$;

commit;
