-- =============================================================================
-- Approval Hub V2 - Phase 2: Dynamic Multi-Stage Workflow Engine & Templates
-- Migration #352
--
-- Additive forward migration introducing:
--   1. Permission domain extension: module_code = 'approvals' with 4 roles
--      (APPROVAL_CONFIG_ADMIN, APPROVAL_FINANCE_REVIEWER,
--       APPROVAL_BOD_APPROVER, APPROVAL_AUDITOR).
--   2. 9 Group A tables (FORCE RLS, 0 client policies, REVOKE ALL):
--      approval_templates, approval_workflow_versions, approval_delegations,
--      approval_requests (+ approval_request_code_seq DX-YYYY-NNNNNN),
--      approval_iterations (append-only), approval_tasks,
--      approval_events (append-only), approval_attachments,
--      approval_notifications.
--   3. Internal workflow engine helpers (0 EXECUTE grants).
--   4. 21 service_role RPCs + upgraded approval_hub_list_inbox_v1 and
--      approval_hub_get_counts_v1 including dynamic approval_requests.
--   5. Seed Version 1 (PUBLISHED) for PROCUREMENT_EXPENSE (6 nodes) and
--      STAFF_SALARY_ADVANCE (4 nodes).
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Extend authz_user_group_module_roles_domain_chk for module_code='approvals'
-- -----------------------------------------------------------------------------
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
    or (
      module_code = 'approvals'
      and role_code in (
        'APPROVAL_CONFIG_ADMIN',
        'APPROVAL_FINANCE_REVIEWER',
        'APPROVAL_BOD_APPROVER',
        'APPROVAL_AUDITOR'
      )
    )
  );

-- -----------------------------------------------------------------------------
-- 2. Group A Tables & Sequences (9 tables, FORCE RLS, 0 client policies)
-- -----------------------------------------------------------------------------
create sequence if not exists public.approval_request_code_seq
  as bigint
  start with 1
  increment by 1
  minvalue 1
  no maxvalue
  cache 1;

revoke all on sequence public.approval_request_code_seq
  from public, anon, authenticated, service_role;

create table if not exists public.approval_templates (
  template_id uuid primary key default gen_random_uuid(),
  code text not null unique
    constraint approval_templates_code_chk check (code ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  name text not null
    constraint approval_templates_name_chk
    check (pg_catalog.btrim(name) = name and pg_catalog.length(name) between 2 and 160),
  description text not null default ''
    constraint approval_templates_description_chk check (pg_catalog.length(description) <= 1000),
  category text not null
    constraint approval_templates_category_chk
    check (category in ('FINANCE_SPENDING', 'STAFF_ADVANCE', 'HR_POLICY', 'OPERATIONS', 'GENERAL')),
  requires_bod_approval boolean not null default false,
  supports_settlement boolean not null default false,
  supports_project_scope boolean not null default false,
  active boolean not null default true,
  created_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  updated_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index if not exists approval_templates_active_code_idx
  on public.approval_templates (active, code);

alter table public.approval_templates enable row level security;
alter table public.approval_templates force row level security;
revoke all on table public.approval_templates from public, anon, authenticated, service_role;

create table if not exists public.approval_workflow_versions (
  version_id uuid primary key default gen_random_uuid(),
  template_id uuid not null
    references public.approval_templates(template_id) on delete restrict,
  version_number integer not null
    constraint approval_workflow_versions_num_chk check (version_number >= 1),
  status text not null
    constraint approval_workflow_versions_status_chk check (status in ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
  title text not null default ''
    constraint approval_workflow_versions_title_chk check (pg_catalog.length(title) <= 200),
  blueprint_json jsonb not null,
  published_at timestamptz,
  published_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  updated_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint approval_workflow_versions_template_num_uniq unique (template_id, version_number)
);

create unique index if not exists approval_workflow_versions_one_published_uidx
  on public.approval_workflow_versions (template_id)
  where status = 'PUBLISHED';

create index if not exists approval_workflow_versions_template_status_idx
  on public.approval_workflow_versions (template_id, status, version_number desc);

alter table public.approval_workflow_versions enable row level security;
alter table public.approval_workflow_versions force row level security;
revoke all on table public.approval_workflow_versions from public, anon, authenticated, service_role;

create table if not exists public.approval_delegations (
  delegation_id uuid primary key default gen_random_uuid(),
  delegator_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  delegate_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  template_code text
    constraint approval_delegations_template_code_chk
    check (template_code is null or template_code ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  valid_from date not null,
  valid_to date not null,
  status text not null default 'ACTIVE'
    constraint approval_delegations_status_chk check (status in ('ACTIVE', 'REVOKED')),
  reason text not null default ''
    constraint approval_delegations_reason_chk check (pg_catalog.length(reason) <= 500),
  created_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  revoked_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  revoked_at timestamptz,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint approval_delegations_distinct_users_chk check (delegator_app_user_id <> delegate_app_user_id),
  constraint approval_delegations_dates_chk check (valid_to >= valid_from)
);

create index if not exists approval_delegations_delegator_active_idx
  on public.approval_delegations (delegator_app_user_id, status, valid_from, valid_to);

create index if not exists approval_delegations_delegate_active_idx
  on public.approval_delegations (delegate_app_user_id, status, valid_from, valid_to);

alter table public.approval_delegations enable row level security;
alter table public.approval_delegations force row level security;
revoke all on table public.approval_delegations from public, anon, authenticated, service_role;

create table if not exists public.approval_requests (
  request_id uuid primary key default gen_random_uuid(),
  request_code text not null unique
    constraint approval_requests_code_chk check (request_code ~ '^DX-[0-9]{4}-[0-9]{6,}$'),
  template_id uuid not null
    references public.approval_templates(template_id) on delete restrict,
  template_code text not null
    constraint approval_requests_template_code_chk check (template_code ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  workflow_version_id uuid not null
    references public.approval_workflow_versions(version_id) on delete restrict,
  blueprint_snapshot jsonb not null,
  requester_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  department_id uuid
    references public.organization_departments(department_id) on delete restrict,
  project_id text
    references public.direct_entry_projects(project_id) on delete restrict,
  status text not null
    constraint approval_requests_status_chk
    check (status in ('DRAFT', 'IN_PROGRESS', 'CHANGES_REQUESTED', 'COMPLETED', 'REJECTED', 'WITHDRAWN')),
  title text not null
    constraint approval_requests_title_chk
    check (pg_catalog.btrim(title) = title and pg_catalog.length(title) between 2 and 240),
  summary text not null default ''
    constraint approval_requests_summary_chk check (pg_catalog.length(summary) <= 2000),
  amount_vnd numeric(14, 0) not null default 0
    constraint approval_requests_amount_chk check (amount_vnd >= 0),
  currency text not null default 'VND'
    constraint approval_requests_currency_chk check (currency = 'VND'),
  form_data_json jsonb not null default '{}'::jsonb,
  parent_request_id uuid
    references public.approval_requests(request_id) on delete restrict,
  batch_submission_id uuid,
  period_id uuid,
  compensation_amount_vnd numeric(14, 0)
    constraint approval_requests_comp_amount_chk check (compensation_amount_vnd is null or compensation_amount_vnd >= 0),
  disbursed_amount_vnd numeric(14, 0) not null default 0
    constraint approval_requests_disbursed_chk check (disbursed_amount_vnd >= 0),
  settled_amount_vnd numeric(14, 0)
    constraint approval_requests_settled_chk check (settled_amount_vnd is null or settled_amount_vnd >= 0),
  settlement_mode text not null default 'NONE'
    constraint approval_requests_settlement_mode_chk
    check (settlement_mode in ('NONE', 'RECEIPT_SETTLEMENT', 'DIRECT_FINAL', 'ADVANCE_THEN_SETTLE')),
  early_close_on_disburse boolean not null default false,
  current_iteration integer not null default 0
    constraint approval_requests_iteration_chk check (current_iteration >= 0),
  current_node_key text,
  current_node_title text,
  current_node_type text,
  changes_requested_at_node_key text,
  version integer not null default 1
    constraint approval_requests_version_chk check (version >= 1),
  idempotency_key text,
  submitted_at timestamptz,
  completed_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create unique index if not exists approval_requests_create_idem_uidx
  on public.approval_requests (requester_app_user_id, idempotency_key)
  where idempotency_key is not null;

create index if not exists approval_requests_status_updated_idx
  on public.approval_requests (status, updated_at desc, request_id desc);

create index if not exists approval_requests_requester_idx
  on public.approval_requests (requester_app_user_id, status, updated_at desc);

create index if not exists approval_requests_parent_idx
  on public.approval_requests (parent_request_id)
  where parent_request_id is not null;

create index if not exists approval_requests_project_idx
  on public.approval_requests (project_id, status)
  where project_id is not null;

alter table public.approval_requests enable row level security;
alter table public.approval_requests force row level security;
revoke all on table public.approval_requests from public, anon, authenticated, service_role;

create table if not exists public.approval_iterations (
  iteration_id uuid primary key default gen_random_uuid(),
  request_id uuid not null
    references public.approval_requests(request_id) on delete restrict,
  iteration_number integer not null
    constraint approval_iterations_number_chk check (iteration_number >= 1),
  trigger_kind text not null
    constraint approval_iterations_trigger_chk
    check (trigger_kind in ('INITIAL_SUBMIT', 'RESUBMIT_RESUME', 'RESUBMIT_RESTART', 'AUTO_SUPPLEMENT')),
  entry_node_key text,
  started_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  snapshot_form_data_json jsonb not null default '{}'::jsonb,
  snapshot_amount_vnd numeric(14, 0) not null default 0
    constraint approval_iterations_amount_chk check (snapshot_amount_vnd >= 0),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint approval_iterations_req_num_uniq unique (request_id, iteration_number)
);

alter table public.approval_iterations enable row level security;
alter table public.approval_iterations force row level security;
revoke all on table public.approval_iterations from public, anon, authenticated, service_role;

create table if not exists public.approval_tasks (
  task_id uuid primary key default gen_random_uuid(),
  request_id uuid not null
    references public.approval_requests(request_id) on delete restrict,
  iteration_number integer not null
    constraint approval_tasks_iteration_chk check (iteration_number >= 1),
  node_key text not null
    constraint approval_tasks_node_key_chk check (node_key ~ '^[a-z][a-z0-9_]{1,63}$'),
  node_position integer not null
    constraint approval_tasks_node_pos_chk check (node_position >= 1),
  node_title text not null,
  node_type text not null
    constraint approval_tasks_node_type_chk
    check (node_type in ('APPROVAL', 'REVIEW', 'ACTION_DISBURSE', 'ACTION_SUBMIT_EVIDENCE', 'AI_PRECHECK')),
  requires_bod_role boolean not null default false,
  consensus_mode text not null
    constraint approval_tasks_consensus_chk
    check (consensus_mode in ('PARALLEL_ANY', 'PARALLEL_ALL', 'MAJORITY', 'SEQUENTIAL')),
  task_sequence integer not null default 1
    constraint approval_tasks_seq_chk check (task_sequence >= 1),
  assignee_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  original_assignee_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  delegation_id uuid
    references public.approval_delegations(delegation_id) on delete restrict,
  resolved_source_kind text not null,
  status text not null
    constraint approval_tasks_status_chk
    check (status in ('QUEUED', 'PENDING', 'APPROVED', 'REJECTED', 'CHANGES_REQUESTED', 'DISBURSED', 'EVIDENCE_SUBMITTED', 'SKIPPED')),
  decision_comment text,
  decision_payload_json jsonb not null default '{}'::jsonb,
  decided_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  decided_at timestamptz,
  skip_reason text,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint approval_tasks_assignee_kind_chk check (
    assignee_app_user_id is not null
    or resolved_source_kind = 'AI_AGENT'
    or status = 'SKIPPED'
  )
);

create index if not exists approval_tasks_assignee_pending_idx
  on public.approval_tasks (assignee_app_user_id, status, created_at desc)
  where assignee_app_user_id is not null;

create index if not exists approval_tasks_req_iter_node_idx
  on public.approval_tasks (request_id, iteration_number, node_position, task_sequence);

alter table public.approval_tasks enable row level security;
alter table public.approval_tasks force row level security;
revoke all on table public.approval_tasks from public, anon, authenticated, service_role;

create table if not exists public.approval_events (
  event_id uuid primary key default gen_random_uuid(),
  request_id uuid not null
    references public.approval_requests(request_id) on delete restrict,
  iteration_number integer not null default 0
    constraint approval_events_iter_chk check (iteration_number >= 0),
  task_id uuid
    references public.approval_tasks(task_id) on delete restrict,
  event_type text not null
    constraint approval_events_type_chk check (
      event_type in (
        'CREATED',
        'DRAFT_UPDATED',
        'SUBMITTED',
        'RESUBMITTED',
        'WITHDRAWN',
        'TASK_CREATED',
        'TASK_APPROVED',
        'TASK_REJECTED',
        'TASK_CHANGES_REQUESTED',
        'TASK_DISBURSED',
        'TASK_EVIDENCE_SUBMITTED',
        'TASK_SKIPPED',
        'COMMENT_ADDED',
        'ATTACHMENT_ADDED',
        'ATTACHMENT_DELETED',
        'SUPPLEMENT_CREATED',
        'COMPLETED'
      )
    ),
  actor_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  node_key text,
  comment_text text,
  payload_json jsonb not null default '{}'::jsonb,
  idempotency_key text,
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);

create unique index if not exists approval_events_idem_uidx
  on public.approval_events (request_id, actor_app_user_id, event_type, idempotency_key)
  where idempotency_key is not null;

create index if not exists approval_events_req_created_idx
  on public.approval_events (request_id, created_at asc, event_id asc);

alter table public.approval_events enable row level security;
alter table public.approval_events force row level security;
revoke all on table public.approval_events from public, anon, authenticated, service_role;

create table if not exists public.approval_attachments (
  attachment_id uuid primary key default gen_random_uuid(),
  request_id uuid not null
    references public.approval_requests(request_id) on delete restrict,
  task_id uuid
    references public.approval_tasks(task_id) on delete restrict,
  iteration_number integer not null default 0,
  uploaded_by_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  attachment_kind text not null
    constraint approval_attachments_kind_chk
    check (attachment_kind in ('REQUEST_DOC', 'DISBURSEMENT_PROOF', 'SETTLEMENT_INVOICE', 'OTHER')),
  file_name text not null
    constraint approval_attachments_filename_chk
    check (pg_catalog.btrim(file_name) = file_name and pg_catalog.length(file_name) between 1 and 255),
  mime_type text not null
    constraint approval_attachments_mime_chk
    check (pg_catalog.btrim(mime_type) = mime_type and pg_catalog.length(mime_type) between 3 and 128),
  storage_key text not null
    constraint approval_attachments_storage_chk
    check (pg_catalog.btrim(storage_key) = storage_key and pg_catalog.length(storage_key) between 3 and 512),
  byte_size integer not null
    constraint approval_attachments_size_chk check (byte_size > 0 and byte_size <= 52428800),
  sha256 text
    constraint approval_attachments_sha_chk
    check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  deleted_at timestamptz,
  deleted_by_app_user_id uuid
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index if not exists approval_attachments_req_active_idx
  on public.approval_attachments (request_id, created_at asc)
  where deleted_at is null;

alter table public.approval_attachments enable row level security;
alter table public.approval_attachments force row level security;
revoke all on table public.approval_attachments from public, anon, authenticated, service_role;

create table if not exists public.approval_notifications (
  notification_id uuid primary key default gen_random_uuid(),
  recipient_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  request_id uuid not null
    references public.approval_requests(request_id) on delete restrict,
  task_id uuid
    references public.approval_tasks(task_id) on delete restrict,
  notification_type text not null
    constraint approval_notifications_type_chk check (
      notification_type in (
        'TASK_ASSIGNED',
        'CHANGES_REQUESTED',
        'APPROVED',
        'REJECTED',
        'COMPLETED',
        'DISBURSED',
        'COMMENT_ADDED',
        'SUPPLEMENT_CREATED'
      )
    ),
  title text not null,
  body text not null,
  deep_link_path text not null,
  is_read boolean not null default false,
  read_at timestamptz,
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index if not exists approval_notifications_recipient_unread_idx
  on public.approval_notifications (recipient_app_user_id, is_read, created_at desc, notification_id desc);

alter table public.approval_notifications enable row level security;
alter table public.approval_notifications force row level security;
revoke all on table public.approval_notifications from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Append-Only & Delegation Cycle Guard Triggers
-- -----------------------------------------------------------------------------
create or replace function public.approval__internal_append_only_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  raise exception 'APPROVAL_APPEND_ONLY_TABLE' using errcode = '55000';
end;
$function$;

revoke all on function public.approval__internal_append_only_guard()
  from public, anon, authenticated, service_role;

drop trigger if exists approval_iterations_append_only_trg on public.approval_iterations;
create trigger approval_iterations_append_only_trg
  before update or delete on public.approval_iterations
  for each row
  execute function public.approval__internal_append_only_guard();

drop trigger if exists approval_events_append_only_trg on public.approval_events;
create trigger approval_events_append_only_trg
  before update or delete on public.approval_events
  for each row
  execute function public.approval__internal_append_only_guard();

create or replace function public.approval__internal_guard_delegation_cycle()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_has_cycle boolean := false;
begin
  if new.status <> 'ACTIVE' then
    return new;
  end if;

  if new.delegator_app_user_id = new.delegate_app_user_id then
    raise exception 'APPROVAL_DELEGATION_CYCLE' using errcode = '22023';
  end if;

  with recursive chain as (
    select d.delegator_app_user_id as from_uid,
           d.delegate_app_user_id as to_uid,
           greatest(new.valid_from, d.valid_from) as win_from,
           least(new.valid_to, d.valid_to) as win_to,
           1 as depth,
           array[new.delegator_app_user_id, new.delegate_app_user_id, d.delegate_app_user_id] as path
      from public.approval_delegations d
     where d.status = 'ACTIVE'
       and d.delegation_id <> coalesce(new.delegation_id, '00000000-0000-0000-0000-000000000000'::uuid)
       and d.delegator_app_user_id = new.delegate_app_user_id
       and (
         new.template_code is null
         or d.template_code is null
         or d.template_code = new.template_code
       )
       and greatest(new.valid_from, d.valid_from) <= least(new.valid_to, d.valid_to)
    union all
    select d2.delegator_app_user_id,
           d2.delegate_app_user_id,
           greatest(c.win_from, d2.valid_from),
           least(c.win_to, d2.valid_to),
           c.depth + 1,
           c.path || d2.delegate_app_user_id
      from chain c
      join public.approval_delegations d2
        on d2.status = 'ACTIVE'
       and d2.delegation_id <> coalesce(new.delegation_id, '00000000-0000-0000-0000-000000000000'::uuid)
       and d2.delegator_app_user_id = c.to_uid
       and (
         new.template_code is null
         or d2.template_code is null
         or d2.template_code = new.template_code
       )
       and greatest(c.win_from, d2.valid_from) <= least(c.win_to, d2.valid_to)
     where c.depth < 32
       and not (d2.delegate_app_user_id = any(c.path[2:array_length(c.path, 1)]))
  )
  select exists (
           select 1
             from chain c
            where c.to_uid = new.delegator_app_user_id
         )
    into v_has_cycle;

  if v_has_cycle then
    raise exception 'APPROVAL_DELEGATION_CYCLE' using errcode = '22023';
  end if;

  return new;
end;
$function$;

revoke all on function public.approval__internal_guard_delegation_cycle()
  from public, anon, authenticated, service_role;

drop trigger if exists approval_delegations_cycle_guard_trg on public.approval_delegations;
create trigger approval_delegations_cycle_guard_trg
  before insert or update on public.approval_delegations
  for each row
  execute function public.approval__internal_guard_delegation_cycle();

-- -----------------------------------------------------------------------------
-- 4. Internal Helpers (0 EXECUTE grants)
-- -----------------------------------------------------------------------------
create or replace function public.approval__internal_actor_access(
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
  v_sum_name text;
  v_sum_code text;
  v_is_full_admin boolean := false;
  v_is_config_admin boolean := false;
  v_is_finance_reviewer boolean := false;
  v_is_bod_approver boolean := false;
  v_is_auditor boolean := false;
  v_roles text[] := array[]::text[];
begin
  select u.*
    into v_user
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  if not found or not v_user.enabled then
    raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
  end if;

  v_is_full_admin := public.crm__internal_is_full_admin(p_app_user_id);
  v_is_config_admin := v_is_full_admin
    or public.direct_entry_authz__internal_group_has_module_role(p_app_user_id, 'approvals', 'APPROVAL_CONFIG_ADMIN');
  v_is_finance_reviewer := public.direct_entry_authz__internal_group_has_module_role(
    p_app_user_id, 'approvals', 'APPROVAL_FINANCE_REVIEWER'
  );
  v_is_bod_approver := public.direct_entry_authz__internal_group_has_module_role(
    p_app_user_id, 'approvals', 'APPROVAL_BOD_APPROVER'
  );
  v_is_auditor := v_is_full_admin
    or public.direct_entry_authz__internal_group_has_module_role(p_app_user_id, 'approvals', 'APPROVAL_AUDITOR');

  if v_is_config_admin then
    v_roles := pg_catalog.array_append(v_roles, 'APPROVAL_CONFIG_ADMIN');
  end if;
  if v_is_finance_reviewer then
    v_roles := pg_catalog.array_append(v_roles, 'APPROVAL_FINANCE_REVIEWER');
  end if;
  if v_is_bod_approver then
    v_roles := pg_catalog.array_append(v_roles, 'APPROVAL_BOD_APPROVER');
  end if;
  if v_is_auditor then
    v_roles := pg_catalog.array_append(v_roles, 'APPROVAL_AUDITOR');
  end if;

  select s.display_name, s.employee_code
    into v_sum_name, v_sum_code
    from public.approval__internal_user_summary(v_user.app_user_id) s;

  return pg_catalog.jsonb_build_object(
    'app_user_id', v_user.app_user_id,
    'display_name', coalesce(v_sum_name, v_user.display_name),
    'employee_code', v_sum_code,
    'is_full_admin', v_is_full_admin,
    'is_config_admin', v_is_config_admin,
    'is_finance_reviewer', v_is_finance_reviewer,
    'is_bod_approver', v_is_bod_approver,
    'is_auditor', v_is_auditor,
    'can_config_workflows', v_is_config_admin,
    'can_view_all_monitoring', (v_is_full_admin or v_is_auditor or v_is_bod_approver),
    'roles', pg_catalog.to_jsonb(v_roles)
  );
end;
$function$;

revoke all on function public.approval__internal_actor_access(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.approval__internal_assert_config_admin(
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
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);
  v_access := public.approval__internal_actor_access(v_user.app_user_id);

  if not coalesce((v_access->>'is_config_admin')::boolean, false) then
    raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
  end if;

  return v_access;
end;
$function$;

revoke all on function public.approval__internal_assert_config_admin(text, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.approval__internal_normalize_blueprint(
  p_input jsonb
)
returns jsonb
language plpgsql
immutable
set search_path = pg_catalog, public
as $function$
declare
  v_raw_nodes jsonb;
  v_settings jsonb;
  v_form_schema jsonb;
  v_norm_nodes jsonb := '[]'::jsonb;
  v_node jsonb;
  v_idx integer := 0;
  v_spec jsonb;
  v_req_bod boolean;
begin
  if p_input is null then
    raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
  end if;

  if pg_catalog.jsonb_typeof(p_input) = 'array' then
    v_raw_nodes := p_input;
    v_settings := pg_catalog.jsonb_build_object(
      'resubmit_mode', 'RESUME_AT_NODE',
      'allow_early_close_on_disburse', true,
      'over_budget_policy', 'SPAWN_SUPPLEMENT_TO_BOD'
    );
    v_form_schema := '[]'::jsonb;
  elsif pg_catalog.jsonb_typeof(p_input) = 'object' then
    v_raw_nodes := p_input->'nodes';
    v_settings := coalesce(p_input->'settings', '{}'::jsonb);
    if pg_catalog.jsonb_typeof(v_settings) <> 'object' then
      raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
    end if;
    v_settings := pg_catalog.jsonb_build_object(
      'resubmit_mode', coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(v_settings->>'resubmit_mode')), ''), 'RESUME_AT_NODE'),
      'allow_early_close_on_disburse', coalesce((v_settings->>'allow_early_close_on_disburse')::boolean, true),
      'over_budget_policy', coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(v_settings->>'over_budget_policy')), ''), 'SPAWN_SUPPLEMENT_TO_BOD')
    );
    v_form_schema := coalesce(p_input->'form_schema', '[]'::jsonb);
    if pg_catalog.jsonb_typeof(v_form_schema) <> 'array' then
      raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
    end if;
  else
    raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
  end if;

  if v_raw_nodes is null or pg_catalog.jsonb_typeof(v_raw_nodes) <> 'array' then
    raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
  end if;

  for v_node in select value from pg_catalog.jsonb_array_elements(v_raw_nodes)
  loop
    v_idx := v_idx + 1;
    if pg_catalog.jsonb_typeof(v_node) <> 'object' then
      raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
    end if;

    v_spec := coalesce(v_node->'assignee_spec', '{}'::jsonb);
    if pg_catalog.jsonb_typeof(v_spec) <> 'object' then
      raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
    end if;

    v_req_bod := coalesce(
      (v_node->>'requires_bod_role')::boolean,
      (
        pg_catalog.upper(pg_catalog.btrim(coalesce(v_spec->>'source', v_spec->>'type', ''))) = 'MODULE_ROLE'
        and pg_catalog.upper(pg_catalog.btrim(coalesce(v_spec->>'role_code', ''))) = 'APPROVAL_BOD_APPROVER'
      ),
      false
    );

    v_norm_nodes := v_norm_nodes || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'node_position', v_idx,
        'node_key', pg_catalog.lower(pg_catalog.btrim(coalesce(v_node->>'node_key', ''))),
        'title', pg_catalog.btrim(coalesce(v_node->>'title', '')),
        'node_type', pg_catalog.upper(pg_catalog.btrim(coalesce(v_node->>'node_type', 'APPROVAL'))),
        'consensus_mode', pg_catalog.upper(pg_catalog.btrim(coalesce(v_node->>'consensus_mode', 'PARALLEL_ANY'))),
        'requires_bod_role', v_req_bod,
        'allow_self_approve', coalesce((v_node->>'allow_self_approve')::boolean, false),
        'run_if_json', coalesce(v_node->'run_if_json', 'null'::jsonb),
        'assignee_spec', v_spec
      )
    );
  end loop;

  return pg_catalog.jsonb_build_object(
    'form_schema', v_form_schema,
    'settings', v_settings,
    'nodes', v_norm_nodes
  );
end;
$function$;

revoke all on function public.approval__internal_normalize_blueprint(jsonb)
  from public, anon, authenticated, service_role;

create or replace function public.approval__internal_validate_json_logic(
  p_rule jsonb,
  p_depth integer default 0
)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog, public
as $function$
declare
  v_op text;
  v_val jsonb;
  v_elem jsonb;
  v_key_count integer := 0;
begin
  if p_depth > 8 then
    raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
  end if;

  if p_rule is null or pg_catalog.jsonb_typeof(p_rule) in ('null', 'boolean', 'string', 'number') then
    return true;
  end if;

  if pg_catalog.jsonb_typeof(p_rule) = 'array' then
    for v_elem in select value from pg_catalog.jsonb_array_elements(p_rule)
    loop
      perform public.approval__internal_validate_json_logic(v_elem, p_depth + 1);
    end loop;
    return true;
  end if;

  if pg_catalog.jsonb_typeof(p_rule) <> 'object' then
    raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
  end if;

  select pg_catalog.count(*)::integer
    into v_key_count
    from pg_catalog.jsonb_object_keys(p_rule);

  if v_key_count <> 1 then
    raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
  end if;

  select k, v
    into v_op, v_val
    from pg_catalog.jsonb_each(p_rule) as x(k, v)
   limit 1;

  if v_op not in ('and', 'or', 'not', '!', '==', '!=', '<', '<=', '>', '>=', 'in', 'var') then
    raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
  end if;

  if v_op = 'var' then
    if pg_catalog.jsonb_typeof(v_val) <> 'string'
       or pg_catalog.btrim(v_val #>> '{}') = ''
       or (v_val #>> '{}') !~ '^[a-zA-Z0-9_.]{1,120}$' then
      raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
    end if;
    return true;
  end if;

  if v_op in ('not', '!') then
    if pg_catalog.jsonb_typeof(v_val) = 'array' then
      if pg_catalog.jsonb_array_length(v_val) <> 1 then
        raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
      end if;
      perform public.approval__internal_validate_json_logic(v_val->0, p_depth + 1);
    else
      perform public.approval__internal_validate_json_logic(v_val, p_depth + 1);
    end if;
    return true;
  end if;

  if pg_catalog.jsonb_typeof(v_val) <> 'array' then
    raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
  end if;

  if v_op in ('==', '!=', '<', '<=', '>', '>=', 'in') and pg_catalog.jsonb_array_length(v_val) <> 2 then
    raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
  end if;

  if v_op in ('and', 'or') and pg_catalog.jsonb_array_length(v_val) < 1 then
    raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
  end if;

  for v_elem in select value from pg_catalog.jsonb_array_elements(v_val)
  loop
    perform public.approval__internal_validate_json_logic(v_elem, p_depth + 1);
  end loop;

  return true;
end;
$function$;

revoke all on function public.approval__internal_validate_json_logic(jsonb, integer)
  from public, anon, authenticated, service_role;

create or replace function public.approval__internal_eval_json_logic_value(
  p_expr jsonb,
  p_ctx jsonb,
  p_depth integer default 0
)
returns jsonb
language plpgsql
immutable
set search_path = pg_catalog, public
as $function$
declare
  v_op text;
  v_val jsonb;
  v_cur jsonb;
  v_parts text[];
  v_part text;
  v_lhs jsonb;
  v_rhs jsonb;
  v_elem jsonb;
  v_bool boolean;
begin
  if p_depth > 8 then
    raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
  end if;

  if p_expr is null or pg_catalog.jsonb_typeof(p_expr) in ('null', 'boolean', 'string', 'number') then
    return coalesce(p_expr, 'null'::jsonb);
  end if;

  if pg_catalog.jsonb_typeof(p_expr) = 'array' then
    return p_expr;
  end if;

  select k, v
    into v_op, v_val
    from pg_catalog.jsonb_each(p_expr) as x(k, v)
   limit 1;

  if v_op = 'var' then
    v_parts := pg_catalog.string_to_array(v_val #>> '{}', '.');
    v_cur := coalesce(p_ctx, '{}'::jsonb);
    foreach v_part in array v_parts
    loop
      if pg_catalog.jsonb_typeof(v_cur) = 'object' and v_cur ? v_part then
        v_cur := v_cur->v_part;
      else
        return 'null'::jsonb;
      end if;
    end loop;
    return coalesce(v_cur, 'null'::jsonb);
  end if;

  if v_op in ('not', '!') then
    if pg_catalog.jsonb_typeof(v_val) = 'array' then
      v_lhs := public.approval__internal_eval_json_logic_value(v_val->0, p_ctx, p_depth + 1);
    else
      v_lhs := public.approval__internal_eval_json_logic_value(v_val, p_ctx, p_depth + 1);
    end if;
    v_bool := not (
      case pg_catalog.jsonb_typeof(v_lhs)
        when 'null' then false
        when 'boolean' then (v_lhs #>> '{}')::boolean
        when 'number' then ((v_lhs #>> '{}')::numeric <> 0)
        when 'string' then (pg_catalog.length(v_lhs #>> '{}') > 0)
        when 'array' then (pg_catalog.jsonb_array_length(v_lhs) > 0)
        else true
      end
    );
    return pg_catalog.to_jsonb(v_bool);
  end if;

  if v_op = 'and' then
    for v_elem in select value from pg_catalog.jsonb_array_elements(v_val)
    loop
      v_lhs := public.approval__internal_eval_json_logic_value(v_elem, p_ctx, p_depth + 1);
      v_bool := (
        case pg_catalog.jsonb_typeof(v_lhs)
          when 'null' then false
          when 'boolean' then (v_lhs #>> '{}')::boolean
          when 'number' then ((v_lhs #>> '{}')::numeric <> 0)
          when 'string' then (pg_catalog.length(v_lhs #>> '{}') > 0)
          when 'array' then (pg_catalog.jsonb_array_length(v_lhs) > 0)
          else true
        end
      );
      if not v_bool then
        return 'false'::jsonb;
      end if;
    end loop;
    return 'true'::jsonb;
  end if;

  if v_op = 'or' then
    for v_elem in select value from pg_catalog.jsonb_array_elements(v_val)
    loop
      v_lhs := public.approval__internal_eval_json_logic_value(v_elem, p_ctx, p_depth + 1);
      v_bool := (
        case pg_catalog.jsonb_typeof(v_lhs)
          when 'null' then false
          when 'boolean' then (v_lhs #>> '{}')::boolean
          when 'number' then ((v_lhs #>> '{}')::numeric <> 0)
          when 'string' then (pg_catalog.length(v_lhs #>> '{}') > 0)
          when 'array' then (pg_catalog.jsonb_array_length(v_lhs) > 0)
          else true
        end
      );
      if v_bool then
        return 'true'::jsonb;
      end if;
    end loop;
    return 'false'::jsonb;
  end if;

  v_lhs := public.approval__internal_eval_json_logic_value(v_val->0, p_ctx, p_depth + 1);
  v_rhs := public.approval__internal_eval_json_logic_value(v_val->1, p_ctx, p_depth + 1);

  if v_op = '==' then
    if pg_catalog.jsonb_typeof(v_lhs) = 'number' and pg_catalog.jsonb_typeof(v_rhs) = 'number' then
      return pg_catalog.to_jsonb((v_lhs #>> '{}')::numeric = (v_rhs #>> '{}')::numeric);
    end if;
    return pg_catalog.to_jsonb(v_lhs = v_rhs);
  end if;

  if v_op = '!=' then
    if pg_catalog.jsonb_typeof(v_lhs) = 'number' and pg_catalog.jsonb_typeof(v_rhs) = 'number' then
      return pg_catalog.to_jsonb((v_lhs #>> '{}')::numeric <> (v_rhs #>> '{}')::numeric);
    end if;
    return pg_catalog.to_jsonb(v_lhs is distinct from v_rhs);
  end if;

  if v_op in ('<', '<=', '>', '>=') then
    if pg_catalog.jsonb_typeof(v_lhs) = 'number' and pg_catalog.jsonb_typeof(v_rhs) = 'number' then
      return pg_catalog.to_jsonb(
        case v_op
          when '<' then (v_lhs #>> '{}')::numeric < (v_rhs #>> '{}')::numeric
          when '<=' then (v_lhs #>> '{}')::numeric <= (v_rhs #>> '{}')::numeric
          when '>' then (v_lhs #>> '{}')::numeric > (v_rhs #>> '{}')::numeric
          else (v_lhs #>> '{}')::numeric >= (v_rhs #>> '{}')::numeric
        end
      );
    elsif pg_catalog.jsonb_typeof(v_lhs) = 'string' and pg_catalog.jsonb_typeof(v_rhs) = 'string' then
      return pg_catalog.to_jsonb(
        case v_op
          when '<' then (v_lhs #>> '{}') < (v_rhs #>> '{}')
          when '<=' then (v_lhs #>> '{}') <= (v_rhs #>> '{}')
          when '>' then (v_lhs #>> '{}') > (v_rhs #>> '{}')
          else (v_lhs #>> '{}') >= (v_rhs #>> '{}')
        end
      );
    end if;
    return 'false'::jsonb;
  end if;

  if v_op = 'in' then
    if pg_catalog.jsonb_typeof(v_rhs) = 'array' then
      return pg_catalog.to_jsonb(
        exists (
          select 1
            from pg_catalog.jsonb_array_elements(v_rhs) as arr(el)
           where arr.el = v_lhs
        )
      );
    elsif pg_catalog.jsonb_typeof(v_rhs) = 'string' and pg_catalog.jsonb_typeof(v_lhs) = 'string' then
      return pg_catalog.to_jsonb(pg_catalog.position((v_lhs #>> '{}') in (v_rhs #>> '{}')) > 0);
    end if;
    return 'false'::jsonb;
  end if;

  return 'false'::jsonb;
end;
$function$;

revoke all on function public.approval__internal_eval_json_logic_value(jsonb, jsonb, integer)
  from public, anon, authenticated, service_role;

create or replace function public.approval__internal_eval_run_if(
  p_rule jsonb,
  p_ctx jsonb
)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog, public
as $function$
declare
  v_res jsonb;
begin
  if p_rule is null or pg_catalog.jsonb_typeof(p_rule) = 'null' then
    return true;
  end if;

  v_res := public.approval__internal_eval_json_logic_value(p_rule, p_ctx, 0);
  return (
    case pg_catalog.jsonb_typeof(v_res)
      when 'null' then false
      when 'boolean' then (v_res #>> '{}')::boolean
      when 'number' then ((v_res #>> '{}')::numeric <> 0)
      when 'string' then (pg_catalog.length(v_res #>> '{}') > 0)
      when 'array' then (pg_catalog.jsonb_array_length(v_res) > 0)
      else true
    end
  );
end;
$function$;

revoke all on function public.approval__internal_eval_run_if(jsonb, jsonb)
  from public, anon, authenticated, service_role;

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
  v_has_bod_before_disburse boolean := false;
  v_pos integer := 0;
  v_resubmit_mode text;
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
    v_seen_keys := v_seen_keys || v_key;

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
    end if;
  end loop;

  if p_enforce_bod and (v_tpl.requires_bod_approval or v_tpl.category in ('FINANCE_SPENDING', 'STAFF_ADVANCE')) then
    for v_node in select value from pg_catalog.jsonb_array_elements(v_nodes)
    loop
      v_pos := (v_node->>'node_position')::integer;
      v_type := v_node->>'node_type';
      v_spec := v_node->'assignee_spec';
      v_src := pg_catalog.upper(pg_catalog.btrim(coalesce(v_spec->>'source', v_spec->>'type', '')));

      if v_type = 'APPROVAL'
         and coalesce((v_node->>'requires_bod_role')::boolean, false) = true
         and v_pos < v_first_disburse_pos
         and (v_node->'run_if_json' is null or pg_catalog.jsonb_typeof(v_node->'run_if_json') = 'null')
         and v_src <> 'REQUESTER' then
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
      v_uid := public.vendor_finance__internal_resolve_active_project_accountant(p_project_id, v_now);
      if v_uid is not null then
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
      v_seen_uids := v_seen_uids || v_eff_uid;
      v_count := v_count + 1;
      return query select v_eff_uid, case when v_del_id is not null then v_uid else null::uuid end, v_del_id, v_src, false;
    end if;
  end loop;

  if v_count > 0 then
    return;
  end if;

  if v_fallback = 'ADMIN_FALLBACK' then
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
  elsif v_fallback = 'SPECIFIC_USERS' then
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

  if v_count = 0 then
    raise exception 'APPROVAL_NODE_UNRESOLVED' using errcode = '22023';
  end if;
end;
$function$;

revoke all on function public.approval__internal_resolve_node_assignees(jsonb, text, uuid, text)
  from public, anon, authenticated, service_role;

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

create or replace function public.approval__internal_request_json(
  p_req public.approval_requests
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_req_name text;
  v_req_code text;
  v_proj_name text;
  v_dept_name text;
  v_tpl_name text;
begin
  select s.display_name, s.employee_code
    into v_req_name, v_req_code
    from public.approval__internal_user_summary(p_req.requester_app_user_id) s;

  if p_req.project_id is not null then
    select p.display_name
      into v_proj_name
      from public.direct_entry_projects p
     where p.project_id = p_req.project_id;
  end if;

  if p_req.department_id is not null then
    select d.name
      into v_dept_name
      from public.organization_departments d
     where d.department_id = p_req.department_id;
  end if;

  select t.name
    into v_tpl_name
    from public.approval_templates t
   where t.template_id = p_req.template_id;

  return pg_catalog.jsonb_build_object(
    'request_id', p_req.request_id,
    'request_code', p_req.request_code,
    'template_id', p_req.template_id,
    'template_code', p_req.template_code,
    'template_name', v_tpl_name,
    'workflow_version_id', p_req.workflow_version_id,
    'blueprint_snapshot', p_req.blueprint_snapshot,
    'requester_app_user_id', p_req.requester_app_user_id,
    'requester_name', v_req_name,
    'requester_code', v_req_code,
    'department_id', p_req.department_id,
    'department_name', v_dept_name,
    'project_id', p_req.project_id,
    'project_name', v_proj_name,
    'status', p_req.status,
    'title', p_req.title,
    'summary', p_req.summary,
    'amount_vnd', p_req.amount_vnd::text,
    'currency', p_req.currency,
    'form_data_json', p_req.form_data_json,
    'parent_request_id', p_req.parent_request_id,
    'batch_submission_id', p_req.batch_submission_id,
    'period_id', p_req.period_id,
    'compensation_amount_vnd', case when p_req.compensation_amount_vnd is not null then p_req.compensation_amount_vnd::text else null end,
    'disbursed_amount_vnd', p_req.disbursed_amount_vnd::text,
    'settled_amount_vnd', case when p_req.settled_amount_vnd is not null then p_req.settled_amount_vnd::text else null end,
    'settlement_mode', p_req.settlement_mode,
    'early_close_on_disburse', p_req.early_close_on_disburse,
    'current_iteration', p_req.current_iteration,
    'current_node_key', p_req.current_node_key,
    'current_node_title', p_req.current_node_title,
    'current_node_type', p_req.current_node_type,
    'changes_requested_at_node_key', p_req.changes_requested_at_node_key,
    'version', p_req.version,
    'submitted_at', public.project_hub__internal_iso_utc(p_req.submitted_at),
    'completed_at', public.project_hub__internal_iso_utc(p_req.completed_at),
    'closed_at', public.project_hub__internal_iso_utc(p_req.closed_at),
    'created_at', public.project_hub__internal_iso_utc(p_req.created_at),
    'updated_at', public.project_hub__internal_iso_utc(p_req.updated_at)
  );
end;
$function$;

revoke all on function public.approval__internal_request_json(public.approval_requests)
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
    if public.vendor_finance__internal_resolve_active_project_accountant(p_req.project_id, pg_catalog.clock_timestamp()) = p_actor_app_user_id then
      return true;
    end if;
  end if;

  return false;
end;
$function$;

revoke all on function public.approval__internal_can_view_request(uuid, public.approval_requests)
  from public, anon, authenticated, service_role;

create or replace function public.approval__internal_notify_users(
  p_request_id uuid,
  p_task_id uuid,
  p_recipient_ids uuid[],
  p_type text,
  p_title text,
  p_body text,
  p_exclude_actor_id uuid default null
)
returns void
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_uid uuid;
  v_seen uuid[] := array[]::uuid[];
  v_path text := '/approvals/' || p_request_id::text;
begin
  if p_recipient_ids is null then
    return;
  end if;

  foreach v_uid in array p_recipient_ids
  loop
    if v_uid is null or (p_exclude_actor_id is not null and v_uid = p_exclude_actor_id) then
      continue;
    end if;
    if v_uid = any(v_seen) then
      continue;
    end if;
    v_seen := v_seen || v_uid;

    insert into public.approval_notifications (
      recipient_app_user_id,
      request_id,
      task_id,
      notification_type,
      title,
      body,
      deep_link_path
    )
    values (
      v_uid,
      p_request_id,
      p_task_id,
      p_type,
      p_title,
      p_body,
      v_path
    );
  end loop;
end;
$function$;

revoke all on function public.approval__internal_notify_users(uuid, uuid, uuid[], text, text, text, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.approval__internal_advance_request(
  p_request_id uuid,
  p_iteration integer,
  p_start_pos integer,
  p_actor_app_user_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_req public.approval_requests%rowtype;
  v_ctx jsonb;
  v_nodes jsonb;
  v_node jsonb;
  v_pos integer;
  v_will_run boolean;
  v_skip_reason text;
  v_assignee record;
  v_seq integer;
  v_task_id uuid;
  v_task_status text;
  v_new_assignees uuid[] := array[]::uuid[];
  v_opened_blocking boolean := false;
  v_active_node_key text := null;
  v_active_node_title text := null;
  v_active_node_type text := null;
begin
  select r.*
    into v_req
    from public.approval_requests r
   where r.request_id = p_request_id
   for update;

  v_ctx := public.approval__internal_build_request_ctx(v_req);
  v_nodes := coalesce(v_req.blueprint_snapshot->'nodes', '[]'::jsonb);

  for v_node in select value from pg_catalog.jsonb_array_elements(v_nodes)
  loop
    v_pos := (v_node->>'node_position')::integer;
    if v_pos < p_start_pos then
      continue;
    end if;

    v_will_run := public.approval__internal_eval_run_if(v_node->'run_if_json', v_ctx);
    if not v_will_run then
      v_skip_reason := case
        when v_req.early_close_on_disburse then 'EARLY_CLOSE_ON_DISBURSE'
        else 'RUN_IF_FALSE'
      end;

      insert into public.approval_tasks (
        request_id,
        iteration_number,
        node_key,
        node_position,
        node_title,
        node_type,
        requires_bod_role,
        consensus_mode,
        task_sequence,
        assignee_app_user_id,
        resolved_source_kind,
        status,
        skip_reason,
        decided_at
      )
      values (
        v_req.request_id,
        p_iteration,
        v_node->>'node_key',
        v_pos,
        v_node->>'title',
        v_node->>'node_type',
        coalesce((v_node->>'requires_bod_role')::boolean, false),
        v_node->>'consensus_mode',
        1,
        null,
        coalesce(pg_catalog.upper(v_node->'assignee_spec'->>'source'), 'SYSTEM'),
        'SKIPPED',
        v_skip_reason,
        v_now
      )
      returning task_id into v_task_id;

      insert into public.approval_events (
        request_id,
        iteration_number,
        task_id,
        event_type,
        actor_app_user_id,
        node_key,
        payload_json
      )
      values (
        v_req.request_id,
        p_iteration,
        v_task_id,
        'TASK_SKIPPED',
        p_actor_app_user_id,
        v_node->>'node_key',
        pg_catalog.jsonb_build_object('skip_reason', v_skip_reason)
      );
      continue;
    end if;

    v_seq := 0;
    for v_assignee in
      select a.*
        from public.approval__internal_resolve_node_assignees(
               v_node,
               v_req.template_code,
               v_req.requester_app_user_id,
               v_req.project_id
             ) a
    loop
      v_seq := v_seq + 1;
      if (v_node->>'consensus_mode') = 'SEQUENTIAL' and v_seq > 1 and not v_assignee.is_ai then
        v_task_status := 'QUEUED';
      else
        v_task_status := 'PENDING';
      end if;

      insert into public.approval_tasks (
        request_id,
        iteration_number,
        node_key,
        node_position,
        node_title,
        node_type,
        requires_bod_role,
        consensus_mode,
        task_sequence,
        assignee_app_user_id,
        original_assignee_app_user_id,
        delegation_id,
        resolved_source_kind,
        status
      )
      values (
        v_req.request_id,
        p_iteration,
        v_node->>'node_key',
        v_pos,
        v_node->>'title',
        v_node->>'node_type',
        coalesce((v_node->>'requires_bod_role')::boolean, false),
        v_node->>'consensus_mode',
        v_seq,
        v_assignee.app_user_id,
        v_assignee.original_app_user_id,
        v_assignee.delegation_id,
        v_assignee.resolved_source_kind,
        v_task_status
      )
      returning task_id into v_task_id;

      insert into public.approval_events (
        request_id,
        iteration_number,
        task_id,
        event_type,
        actor_app_user_id,
        node_key,
        payload_json
      )
      values (
        v_req.request_id,
        p_iteration,
        v_task_id,
        'TASK_CREATED',
        p_actor_app_user_id,
        v_node->>'node_key',
        pg_catalog.jsonb_build_object(
          'assignee_app_user_id', v_assignee.app_user_id,
          'original_assignee_app_user_id', v_assignee.original_app_user_id,
          'delegation_id', v_assignee.delegation_id,
          'resolved_source_kind', v_assignee.resolved_source_kind,
          'status', v_task_status
        )
      );

      if v_task_status = 'PENDING' and v_assignee.app_user_id is not null then
        v_new_assignees := v_new_assignees || v_assignee.app_user_id;
        perform public.approval__internal_notify_users(
          v_req.request_id,
          v_task_id,
          array[v_assignee.app_user_id],
          'TASK_ASSIGNED',
          'Yeu cau duyet moi: ' || v_req.request_code,
          v_req.title || ' - Buoc: ' || (v_node->>'title'),
          null
        );
      end if;
    end loop;

    if (v_node->>'node_type') <> 'AI_PRECHECK' then
      v_opened_blocking := true;
      v_active_node_key := v_node->>'node_key';
      v_active_node_title := v_node->>'title';
      v_active_node_type := v_node->>'node_type';
      exit;
    end if;
  end loop;

  if v_opened_blocking then
    update public.approval_requests
       set status = 'IN_PROGRESS',
           current_iteration = p_iteration,
           current_node_key = v_active_node_key,
           current_node_title = v_active_node_title,
           current_node_type = v_active_node_type,
           updated_at = v_now
     where request_id = v_req.request_id;
  else
    update public.approval_requests
       set status = 'COMPLETED',
           current_iteration = p_iteration,
           current_node_key = null,
           current_node_title = null,
           current_node_type = null,
           completed_at = v_now,
           closed_at = v_now,
           updated_at = v_now
     where request_id = v_req.request_id;

    insert into public.approval_events (
      request_id,
      iteration_number,
      event_type,
      actor_app_user_id
    )
    values (
      v_req.request_id,
      p_iteration,
      'COMPLETED',
      p_actor_app_user_id
    );

    perform public.approval__internal_notify_users(
      v_req.request_id,
      null,
      array[v_req.requester_app_user_id],
      'COMPLETED',
      'Hoan tat phe duyet: ' || v_req.request_code,
      v_req.title,
      p_actor_app_user_id
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'completed', (not v_opened_blocking),
    'new_task_assignee_ids', coalesce(
      (
        select pg_catalog.jsonb_agg(distinct x)
          from pg_catalog.unnest(v_new_assignees) as x
      ),
      '[]'::jsonb
    )
  );
end;
$function$;

revoke all on function public.approval__internal_advance_request(uuid, integer, integer, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.approval__internal_dynamic_inbox_rows(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_source_kind text default null,
  p_project_id text default null,
  p_search text default null
)
returns table(
  item_uid text,
  source_kind text,
  source_id text,
  title text,
  subtitle text,
  requester_name text,
  requester_code text,
  project_id text,
  project_name text,
  status_code text,
  status_label text,
  amount_vnd text,
  action_required boolean,
  in_action_required boolean,
  in_my_submitted boolean,
  in_monitoring boolean,
  is_open_submitted boolean,
  deep_link_path text,
  quick_actions jsonb,
  version integer,
  created_at_ts timestamptz,
  updated_at_ts timestamptz,
  meta jsonb
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today date := public.leave_management__internal_business_date();
  v_access jsonb := public.approval__internal_actor_access(p_app_user_id);
  v_can_view_all boolean := coalesce((v_access->>'can_view_all_monitoring')::boolean, false);
  v_is_finance boolean := coalesce((v_access->>'is_finance_reviewer')::boolean, false);
  v_sa_auth jsonb := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  v_sa_acct_ids text[] := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_sa_auth->'accountant_project_ids')), array[]::text[]);
  v_sa_pm_ids text[] := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_sa_auth->'managed_project_ids')), array[]::text[]);
  v_search_like text := null;
begin
  if p_search is not null then
    v_search_like := '%' || pg_catalog.replace(
      pg_catalog.replace(pg_catalog.replace(pg_catalog.lower(p_search), '\', '\\'), '%', '\%'),
      '_', '\_'
    ) || '%';
  end if;

  return query
  with req_base as (
    select r.*,
           t.name as template_name,
           t.category as template_category,
           coalesce(us.display_name, u.display_name) as req_name,
           us.employee_code as req_code,
           p.display_name as proj_name,
           (
             select tk.task_id
               from public.approval_tasks tk
              where tk.request_id = r.request_id
                and tk.iteration_number = r.current_iteration
                and tk.status = 'PENDING'
                and tk.assignee_app_user_id = p_app_user_id
              order by tk.created_at asc, tk.task_id asc
              limit 1
           ) as my_task_id,
           (
             select tk.node_type
               from public.approval_tasks tk
              where tk.request_id = r.request_id
                and tk.iteration_number = r.current_iteration
                and tk.status = 'PENDING'
                and tk.assignee_app_user_id = p_app_user_id
              order by tk.created_at asc, tk.task_id asc
              limit 1
           ) as my_task_type,
           exists (
             select 1
               from public.approval_tasks tk2
              where tk2.request_id = r.request_id
                and (
                  tk2.assignee_app_user_id = p_app_user_id
                  or tk2.original_assignee_app_user_id = p_app_user_id
                )
           ) as is_task_participant
      from public.approval_requests r
      join public.approval_templates t
        on t.template_id = r.template_id
      join public.direct_entry_app_users u
        on u.app_user_id = r.requester_app_user_id
      left join lateral public.approval__internal_user_summary(u.app_user_id) us on true
      left join public.direct_entry_projects p
        on p.project_id = r.project_id
     where (p_source_kind is null or r.template_code = p_source_kind)
       and (p_project_id is null or r.project_id = p_project_id)
       and (
         v_search_like is null
         or pg_catalog.lower(r.request_code) like v_search_like escape '\'
         or pg_catalog.lower(r.title) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(r.summary, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(us.display_name, u.display_name)) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(us.employee_code, '')) like v_search_like escape '\'
         or pg_catalog.lower(coalesce(p.display_name, '')) like v_search_like escape '\'
       )
  ),
  scoped as (
    select rb.*,
           (rb.status = 'IN_PROGRESS' and rb.my_task_id is not null) as flag_action_req,
           (rb.requester_app_user_id = p_app_user_id) as flag_my_sub,
           (
             v_can_view_all
             or (v_is_finance and rb.template_category in ('FINANCE_SPENDING', 'STAFF_ADVANCE'))
             or rb.requester_app_user_id = p_app_user_id
             or rb.is_task_participant
             or (rb.project_id is not null and (rb.project_id = any(v_sa_pm_ids) or rb.project_id = any(v_sa_acct_ids)))
           ) as flag_monitoring
      from req_base rb
  )
  select
    (s.template_code || ':' || s.request_id::text)::text as item_uid,
    s.template_code::text as source_kind,
    s.request_id::text as source_id,
    ('[' || s.request_code || '] ' || s.title)::text as title,
    coalesce(nullif(s.current_node_title, ''), s.template_name)::text as subtitle,
    s.req_name::text as requester_name,
    s.req_code::text as requester_code,
    s.project_id::text as project_id,
    s.proj_name::text as project_name,
    s.status::text as status_code,
    (
      case s.status
        when 'DRAFT' then 'Nhap'
        when 'IN_PROGRESS' then 'Dang xu ly'
        when 'CHANGES_REQUESTED' then 'Yeu cau bo sung'
        when 'COMPLETED' then 'Hoan tat'
        when 'REJECTED' then 'Tu choi'
        else 'Da rut'
      end
    )::text as status_label,
    s.amount_vnd::text as amount_vnd,
    s.flag_action_req as action_required,
    s.flag_action_req as in_action_required,
    s.flag_my_sub as in_my_submitted,
    s.flag_monitoring as in_monitoring,
    (s.flag_my_sub and s.status in ('DRAFT', 'IN_PROGRESS', 'CHANGES_REQUESTED')) as is_open_submitted,
    ('/approvals/' || s.request_id::text)::text as deep_link_path,
    (
      case
        when not s.flag_action_req then '[]'::jsonb
        when s.my_task_type in ('APPROVAL', 'REVIEW') then '["APPROVE","REQUEST_CHANGES","REJECT"]'::jsonb
        when s.my_task_type = 'ACTION_DISBURSE' then '["DISBURSE","REQUEST_CHANGES","REJECT"]'::jsonb
        when s.my_task_type = 'ACTION_SUBMIT_EVIDENCE' then '["SUBMIT_EVIDENCE"]'::jsonb
        else '[]'::jsonb
      end
    ) as quick_actions,
    s.version as version,
    s.created_at as created_at_ts,
    s.updated_at as updated_at_ts,
    pg_catalog.jsonb_build_object(
      'request_code', s.request_code,
      'template_name', s.template_name,
      'current_iteration', s.current_iteration,
      'current_node_key', s.current_node_key,
      'current_node_title', s.current_node_title,
      'current_node_type', s.current_node_type,
      'pending_task_id', s.my_task_id,
      'parent_request_id', s.parent_request_id,
      'settlement_mode', s.settlement_mode,
      'early_close_on_disburse', s.early_close_on_disburse
    ) as meta
    from scoped s
   where s.flag_action_req or s.flag_my_sub or s.flag_monitoring;
end;
$function$;

revoke all on function public.approval__internal_dynamic_inbox_rows(uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. Service Role RPCs (21 new + 2 upgraded Phase 1 RPCs)
-- -----------------------------------------------------------------------------
create or replace function public.approval_get_actor_access_v1(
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
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);
  return public.approval__internal_actor_access(v_user.app_user_id);
end;
$function$;

revoke all on function public.approval_get_actor_access_v1(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_get_actor_access_v1(text, uuid)
  to service_role;

create or replace function public.approval_list_templates_v1(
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
  v_user public.direct_entry_app_users%rowtype;
  v_templates jsonb := '[]'::jsonb;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'template_id', t.template_id,
        'code', t.code,
        'name', t.name,
        'description', t.description,
        'category', t.category,
        'requires_bod_approval', t.requires_bod_approval,
        'supports_settlement', t.supports_settlement,
        'supports_project_scope', t.supports_project_scope,
        'active', t.active,
        'published_version', (
          select pg_catalog.jsonb_build_object(
            'version_id', pv.version_id,
            'version_number', pv.version_number,
            'status', pv.status,
            'title', pv.title,
            'nodes_json', pv.blueprint_json->'nodes',
            'blueprint_json', pv.blueprint_json,
            'published_at', public.project_hub__internal_iso_utc(pv.published_at)
          )
            from public.approval_workflow_versions pv
           where pv.template_id = t.template_id
             and pv.status = 'PUBLISHED'
           limit 1
        ),
        'draft_version_count', (
          select pg_catalog.count(*)::integer
            from public.approval_workflow_versions dv
           where dv.template_id = t.template_id
             and dv.status = 'DRAFT'
        ),
        'updated_at', public.project_hub__internal_iso_utc(t.updated_at)
      )
      order by t.created_at asc, t.code asc
    ),
    '[]'::jsonb
  )
    into v_templates
    from public.approval_templates t
   where coalesce(p_include_inactive, false) or t.active = true;

  return pg_catalog.jsonb_build_object('templates', v_templates);
end;
$function$;

revoke all on function public.approval_list_templates_v1(text, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_list_templates_v1(text, uuid, boolean)
  to service_role;

create or replace function public.approval_admin_list_versions_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_template_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_tpl public.approval_templates%rowtype;
  v_versions jsonb := '[]'::jsonb;
begin
  perform public.approval__internal_assert_config_admin(p_auth_subject, p_app_user_id);

  select t.*
    into v_tpl
    from public.approval_templates t
   where t.template_id = p_template_id;

  if not found then
    raise exception 'APPROVAL_TEMPLATE_NOT_FOUND' using errcode = '22023';
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'version_id', v.version_id,
        'template_id', v.template_id,
        'version_number', v.version_number,
        'status', v.status,
        'title', v.title,
        'nodes_json', v.blueprint_json->'nodes',
        'blueprint_json', v.blueprint_json,
        'published_at', public.project_hub__internal_iso_utc(v.published_at),
        'published_by_app_user_id', v.published_by_app_user_id,
        'created_at', public.project_hub__internal_iso_utc(v.created_at),
        'updated_at', public.project_hub__internal_iso_utc(v.updated_at)
      )
      order by v.version_number desc
    ),
    '[]'::jsonb
  )
    into v_versions
    from public.approval_workflow_versions v
   where v.template_id = p_template_id;

  return pg_catalog.jsonb_build_object(
    'template', pg_catalog.jsonb_build_object(
      'template_id', v_tpl.template_id,
      'code', v_tpl.code,
      'name', v_tpl.name,
      'description', v_tpl.description,
      'category', v_tpl.category,
      'requires_bod_approval', v_tpl.requires_bod_approval,
      'supports_settlement', v_tpl.supports_settlement,
      'supports_project_scope', v_tpl.supports_project_scope,
      'active', v_tpl.active
    ),
    'versions', v_versions
  );
end;
$function$;

revoke all on function public.approval_admin_list_versions_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_admin_list_versions_v1(text, uuid, uuid)
  to service_role;

create or replace function public.approval_admin_upsert_draft_version_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_template_id uuid,
  p_version_id uuid default null,
  p_title text default null,
  p_nodes_json jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_norm jsonb;
  v_ver public.approval_workflow_versions%rowtype;
  v_next_num integer;
  v_title text := coalesce(pg_catalog.btrim(p_title), '');
begin
  perform public.approval__internal_assert_config_admin(p_auth_subject, p_app_user_id);

  if pg_catalog.length(v_title) > 200 then
    raise exception 'APPROVAL_INVALID_WORKFLOW' using errcode = '22023';
  end if;

  v_norm := public.approval__internal_validate_workflow_nodes(p_template_id, p_nodes_json, false);

  if p_version_id is not null then
    select v.*
      into v_ver
      from public.approval_workflow_versions v
     where v.version_id = p_version_id
       and v.template_id = p_template_id
     for update;

    if not found then
      raise exception 'APPROVAL_VERSION_NOT_FOUND' using errcode = '22023';
    end if;
    if v_ver.status <> 'DRAFT' then
      raise exception 'APPROVAL_VERSION_NOT_DRAFT' using errcode = '22023';
    end if;

    update public.approval_workflow_versions
       set title = case when p_title is not null then v_title else title end,
           blueprint_json = v_norm,
           updated_by_app_user_id = p_app_user_id,
           updated_at = v_now
     where version_id = v_ver.version_id
     returning * into v_ver;
  else
    perform 1
      from public.approval_templates t
     where t.template_id = p_template_id
     for update;

    select coalesce(pg_catalog.max(v.version_number), 0) + 1
      into v_next_num
      from public.approval_workflow_versions v
     where v.template_id = p_template_id;

    insert into public.approval_workflow_versions (
      template_id,
      version_number,
      status,
      title,
      blueprint_json,
      created_by_app_user_id,
      updated_by_app_user_id
    )
    values (
      p_template_id,
      v_next_num,
      'DRAFT',
      case when v_title <> '' then v_title else 'Phien ban nhap v' || v_next_num::text end,
      v_norm,
      p_app_user_id,
      p_app_user_id
    )
    returning * into v_ver;
  end if;

  return pg_catalog.jsonb_build_object(
    'version', pg_catalog.jsonb_build_object(
      'version_id', v_ver.version_id,
      'template_id', v_ver.template_id,
      'version_number', v_ver.version_number,
      'status', v_ver.status,
      'title', v_ver.title,
      'nodes_json', v_ver.blueprint_json->'nodes',
      'blueprint_json', v_ver.blueprint_json,
      'published_at', public.project_hub__internal_iso_utc(v_ver.published_at),
      'created_at', public.project_hub__internal_iso_utc(v_ver.created_at),
      'updated_at', public.project_hub__internal_iso_utc(v_ver.updated_at)
    )
  );
end;
$function$;

revoke all on function public.approval_admin_upsert_draft_version_v1(text, uuid, uuid, uuid, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_admin_upsert_draft_version_v1(text, uuid, uuid, uuid, text, jsonb)
  to service_role;

create or replace function public.approval_admin_publish_version_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_version_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_ver public.approval_workflow_versions%rowtype;
  v_norm jsonb;
begin
  perform public.approval__internal_assert_config_admin(p_auth_subject, p_app_user_id);

  select v.*
    into v_ver
    from public.approval_workflow_versions v
   where v.version_id = p_version_id
   for update;

  if not found then
    raise exception 'APPROVAL_VERSION_NOT_FOUND' using errcode = '22023';
  end if;
  if v_ver.status <> 'DRAFT' then
    raise exception 'APPROVAL_VERSION_NOT_DRAFT' using errcode = '22023';
  end if;

  perform 1
    from public.approval_templates t
   where t.template_id = v_ver.template_id
   for update;

  v_norm := public.approval__internal_validate_workflow_nodes(v_ver.template_id, v_ver.blueprint_json, true);

  update public.approval_workflow_versions
     set status = 'ARCHIVED',
         updated_by_app_user_id = p_app_user_id,
         updated_at = v_now
   where template_id = v_ver.template_id
     and status = 'PUBLISHED'
     and version_id <> v_ver.version_id;

  update public.approval_workflow_versions
     set status = 'PUBLISHED',
         blueprint_json = v_norm,
         published_at = v_now,
         published_by_app_user_id = p_app_user_id,
         updated_by_app_user_id = p_app_user_id,
         updated_at = v_now
   where version_id = v_ver.version_id
   returning * into v_ver;

  return pg_catalog.jsonb_build_object(
    'version', pg_catalog.jsonb_build_object(
      'version_id', v_ver.version_id,
      'template_id', v_ver.template_id,
      'version_number', v_ver.version_number,
      'status', v_ver.status,
      'title', v_ver.title,
      'nodes_json', v_ver.blueprint_json->'nodes',
      'blueprint_json', v_ver.blueprint_json,
      'published_at', public.project_hub__internal_iso_utc(v_ver.published_at),
      'published_by_app_user_id', v_ver.published_by_app_user_id,
      'created_at', public.project_hub__internal_iso_utc(v_ver.created_at),
      'updated_at', public.project_hub__internal_iso_utc(v_ver.updated_at)
    )
  );
end;
$function$;

revoke all on function public.approval_admin_publish_version_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_admin_publish_version_v1(text, uuid, uuid)
  to service_role;

create or replace function public.approval_admin_dry_run_version_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_version_id uuid,
  p_context jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_ver public.approval_workflow_versions%rowtype;
  v_tpl public.approval_templates%rowtype;
  v_ctx jsonb := coalesce(p_context, '{}'::jsonb);
  v_req_uid uuid;
  v_proj_id text;
  v_eval_ctx jsonb;
  v_steps jsonb := '[]'::jsonb;
  v_node jsonb;
  v_will_run boolean;
  v_skip_reason text;
  v_assignees jsonb;
  v_err text;
begin
  perform public.approval__internal_assert_config_admin(p_auth_subject, p_app_user_id);

  select v.*
    into v_ver
    from public.approval_workflow_versions v
   where v.version_id = p_version_id;

  if not found then
    raise exception 'APPROVAL_VERSION_NOT_FOUND' using errcode = '22023';
  end if;

  select t.*
    into v_tpl
    from public.approval_templates t
   where t.template_id = v_ver.template_id;

  v_req_uid := coalesce(
    nullif(pg_catalog.btrim(coalesce(v_ctx->>'requester_app_user_id', '')), '')::uuid,
    p_app_user_id
  );
  v_proj_id := nullif(pg_catalog.btrim(coalesce(v_ctx->>'project_id', '')), '');

  v_eval_ctx := pg_catalog.jsonb_build_object(
    'template_code', v_tpl.code,
    'project_id', v_proj_id,
    'amount_vnd', coalesce((v_ctx->>'amount_vnd')::numeric, 0),
    'early_close_on_disburse', coalesce((v_ctx->>'early_close_on_disburse')::boolean, false),
    'settlement_mode', coalesce(v_ctx->>'settlement_mode', 'NONE'),
    'form_data', coalesce(v_ctx->'form_data', v_ctx->'form_data_json', '{}'::jsonb),
    'form', coalesce(v_ctx->'form_data', v_ctx->'form_data_json', '{}'::jsonb)
  );

  for v_node in select value from pg_catalog.jsonb_array_elements(v_ver.blueprint_json->'nodes')
  loop
    v_will_run := public.approval__internal_eval_run_if(v_node->'run_if_json', v_eval_ctx);
    v_skip_reason := null;
    v_assignees := '[]'::jsonb;
    v_err := null;

    if not v_will_run then
      v_skip_reason := case
        when coalesce((v_eval_ctx->>'early_close_on_disburse')::boolean, false) then 'EARLY_CLOSE_ON_DISBURSE'
        else 'RUN_IF_FALSE'
      end;
    else
      begin
        select coalesce(
          pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'app_user_id', r.app_user_id,
              'display_name', coalesce(us.display_name, u.display_name, case when r.is_ai then 'HRP AI Agent' else null end),
              'employee_code', us.employee_code,
              'delegated_from_app_user_id', r.original_app_user_id,
              'resolved_source_kind', r.resolved_source_kind
            )
          ),
          '[]'::jsonb
        )
          into v_assignees
          from public.approval__internal_resolve_node_assignees(v_node, v_tpl.code, v_req_uid, v_proj_id) r
          left join public.direct_entry_app_users u
            on u.app_user_id = r.app_user_id
          left join lateral public.approval__internal_user_summary(u.app_user_id) us on true;
      exception
        when others then
          v_err := sqlerrm;
          v_assignees := '[]'::jsonb;
      end;
    end if;

    v_steps := v_steps || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'node_key', v_node->>'node_key',
        'node_position', (v_node->>'node_position')::integer,
        'title', v_node->>'title',
        'node_type', v_node->>'node_type',
        'requires_bod_role', coalesce((v_node->>'requires_bod_role')::boolean, false),
        'consensus_mode', v_node->>'consensus_mode',
        'will_run', v_will_run,
        'skip_reason', v_skip_reason,
        'assignees', v_assignees,
        'resolution_error', v_err
      )
    );
  end loop;

  return pg_catalog.jsonb_build_object(
    'version_id', v_ver.version_id,
    'template_code', v_tpl.code,
    'steps', v_steps
  );
end;
$function$;

revoke all on function public.approval_admin_dry_run_version_v1(text, uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_admin_dry_run_version_v1(text, uuid, uuid, jsonb)
  to service_role;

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

  v_roles := pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object('module_code', 'approvals', 'role_code', 'APPROVAL_CONFIG_ADMIN', 'label', 'Quan tri quy trinh duyet'),
    pg_catalog.jsonb_build_object('module_code', 'approvals', 'role_code', 'APPROVAL_FINANCE_REVIEWER', 'label', 'Ke toan / Chi ngan'),
    pg_catalog.jsonb_build_object('module_code', 'approvals', 'role_code', 'APPROVAL_BOD_APPROVER', 'label', 'Ban giam doc phe duyet'),
    pg_catalog.jsonb_build_object('module_code', 'approvals', 'role_code', 'APPROVAL_AUDITOR', 'label', 'Giam sat / Kiem toan')
  );

  return pg_catalog.jsonb_build_object(
    'users', v_users,
    'groups', v_groups,
    'module_roles', v_roles
  );
end;
$function$;

revoke all on function public.approval_admin_list_assignee_directory_v1(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_admin_list_assignee_directory_v1(text, uuid)
  to service_role;

create or replace function public.approval_create_or_update_request_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_request_id uuid default null,
  p_expected_version integer default null,
  p_template_code text default null,
  p_title text default null,
  p_summary text default null,
  p_department_id uuid default null,
  p_amount_vnd numeric default 0,
  p_project_id text default null,
  p_form_data jsonb default '{}'::jsonb,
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
  v_user public.direct_entry_app_users%rowtype;
  v_tpl public.approval_templates%rowtype;
  v_ver public.approval_workflow_versions%rowtype;
  v_req public.approval_requests%rowtype;
  v_tpl_code text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_template_code, ''))), '');
  v_title text := nullif(pg_catalog.btrim(coalesce(p_title, '')), '');
  v_summary text := pg_catalog.btrim(coalesce(p_summary, ''));
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_amount numeric(14, 0) := pg_catalog.round(coalesce(p_amount_vnd, 0), 0);
  v_form jsonb := coalesce(p_form_data, '{}'::jsonb);
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_settlement_mode text;
  v_code text;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if pg_catalog.jsonb_typeof(v_form) <> 'object' or v_amount < 0 or pg_catalog.length(v_summary) > 2000 then
    raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
  end if;

  if p_request_id is null then
    if v_idem is not null then
      select r.*
        into v_req
        from public.approval_requests r
       where r.requester_app_user_id = v_user.app_user_id
         and r.idempotency_key = v_idem;
      if found then
        return pg_catalog.jsonb_build_object('request', public.approval__internal_request_json(v_req));
      end if;
    end if;

    if v_tpl_code is null or v_title is null or pg_catalog.length(v_title) < 2 or pg_catalog.length(v_title) > 240 then
      raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
    end if;

    select t.*
      into v_tpl
      from public.approval_templates t
     where t.code = v_tpl_code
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

    v_settlement_mode := coalesce(
      nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_form->>'settlement_mode', ''))), ''),
      case when v_tpl.code = 'PROCUREMENT_EXPENSE' then 'RECEIPT_SETTLEMENT' else 'NONE' end
    );
    if v_settlement_mode not in ('NONE', 'RECEIPT_SETTLEMENT', 'DIRECT_FINAL', 'ADVANCE_THEN_SETTLE') then
      raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
    end if;

    v_code := 'DX-' || pg_catalog.to_char(v_now at time zone 'Asia/Ho_Chi_Minh', 'YYYY')
      || '-' || pg_catalog.lpad(pg_catalog.nextval('public.approval_request_code_seq')::text, 6, '0');

    insert into public.approval_requests (
      request_code,
      template_id,
      template_code,
      workflow_version_id,
      blueprint_snapshot,
      requester_app_user_id,
      department_id,
      project_id,
      status,
      title,
      summary,
      amount_vnd,
      form_data_json,
      settlement_mode,
      idempotency_key
    )
    values (
      v_code,
      v_tpl.template_id,
      v_tpl.code,
      v_ver.version_id,
      v_ver.blueprint_json,
      v_user.app_user_id,
      p_department_id,
      v_project_id,
      'DRAFT',
      v_title,
      v_summary,
      v_amount,
      v_form,
      v_settlement_mode,
      v_idem
    )
    returning * into v_req;

    insert into public.approval_events (
      request_id,
      iteration_number,
      event_type,
      actor_app_user_id
    )
    values (
      v_req.request_id,
      0,
      'CREATED',
      v_user.app_user_id
    );
  else
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('approval-req:' || p_request_id::text, 0));

    select r.*
      into v_req
      from public.approval_requests r
     where r.request_id = p_request_id
     for update;

    if not found then
      raise exception 'APPROVAL_REQUEST_NOT_FOUND' using errcode = '22023';
    end if;
    if v_req.requester_app_user_id <> v_user.app_user_id then
      raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
    end if;
    if v_req.status not in ('DRAFT', 'CHANGES_REQUESTED') then
      raise exception 'APPROVAL_INVALID_STATUS' using errcode = '22023';
    end if;
    if p_expected_version is null or v_req.version <> p_expected_version then
      raise exception 'VERSION_CONFLICT' using errcode = '40001';
    end if;

    v_settlement_mode := coalesce(
      nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_form->>'settlement_mode', ''))), ''),
      v_req.settlement_mode
    );
    if v_settlement_mode not in ('NONE', 'RECEIPT_SETTLEMENT', 'DIRECT_FINAL', 'ADVANCE_THEN_SETTLE') then
      raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
    end if;

    if p_title is not null and (v_title is null or pg_catalog.length(v_title) < 2 or pg_catalog.length(v_title) > 240) then
      raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
    end if;

    update public.approval_requests
       set title = coalesce(v_title, title),
           summary = case when p_summary is not null then v_summary else summary end,
           department_id = coalesce(p_department_id, department_id),
           project_id = case when p_project_id is not null then v_project_id else project_id end,
           amount_vnd = case when p_amount_vnd is not null then v_amount else amount_vnd end,
           form_data_json = case when p_form_data is not null then v_form else form_data_json end,
           settlement_mode = v_settlement_mode,
           version = v_req.version + 1,
           updated_at = v_now
     where request_id = v_req.request_id
     returning * into v_req;

    insert into public.approval_events (
      request_id,
      iteration_number,
      event_type,
      actor_app_user_id
    )
    values (
      v_req.request_id,
      v_req.current_iteration,
      'DRAFT_UPDATED',
      v_user.app_user_id
    );
  end if;

  return pg_catalog.jsonb_build_object('request', public.approval__internal_request_json(v_req));
end;
$function$;

revoke all on function public.approval_create_or_update_request_v1(text, uuid, uuid, integer, text, text, text, uuid, numeric, text, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_create_or_update_request_v1(text, uuid, uuid, integer, text, text, text, uuid, numeric, text, jsonb, text)
  to service_role;

create or replace function public.approval_submit_request_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_request_id uuid,
  p_expected_version integer,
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
  v_user public.direct_entry_app_users%rowtype;
  v_req public.approval_requests%rowtype;
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_next_iter integer;
  v_trigger text;
  v_resubmit_mode text;
  v_start_pos integer := 1;
  v_entry_key text;
  v_adv jsonb;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('approval-req:' || p_request_id::text, 0));

  select r.*
    into v_req
    from public.approval_requests r
   where r.request_id = p_request_id
   for update;

  if not found then
    raise exception 'APPROVAL_REQUEST_NOT_FOUND' using errcode = '22023';
  end if;
  if v_req.requester_app_user_id <> v_user.app_user_id then
    raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
  end if;

  if v_idem is not null and exists (
    select 1
      from public.approval_events e
     where e.request_id = p_request_id
       and e.actor_app_user_id = v_user.app_user_id
       and e.event_type in ('SUBMITTED', 'RESUBMITTED')
       and e.idempotency_key = v_idem
  ) then
    return pg_catalog.jsonb_build_object(
      'request', public.approval__internal_request_json(v_req),
      'new_task_assignee_ids', '[]'::jsonb
    );
  end if;

  if p_expected_version is null or v_req.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;
  if v_req.status not in ('DRAFT', 'CHANGES_REQUESTED') then
    raise exception 'APPROVAL_INVALID_STATUS' using errcode = '22023';
  end if;

  if v_req.status = 'DRAFT' then
    v_next_iter := 1;
    v_trigger := 'INITIAL_SUBMIT';
    v_start_pos := 1;
  else
    v_next_iter := v_req.current_iteration + 1;
    v_resubmit_mode := coalesce(
      nullif(pg_catalog.upper(pg_catalog.btrim(v_req.blueprint_snapshot->'settings'->>'resubmit_mode')), ''),
      'RESUME_AT_NODE'
    );
    if v_resubmit_mode = 'RESUME_AT_NODE' and v_req.changes_requested_at_node_key is not null then
      select coalesce(
        (
          select (n->>'node_position')::integer
            from pg_catalog.jsonb_array_elements(v_req.blueprint_snapshot->'nodes') as n
           where n->>'node_key' = v_req.changes_requested_at_node_key
           limit 1
        ),
        1
      ) into v_start_pos;
      v_trigger := 'RESUBMIT_RESUME';
    else
      v_start_pos := 1;
      v_trigger := 'RESUBMIT_RESTART';
    end if;
  end if;

  select n->>'node_key'
    into v_entry_key
    from pg_catalog.jsonb_array_elements(v_req.blueprint_snapshot->'nodes') as n
   where (n->>'node_position')::integer = v_start_pos
   limit 1;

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
    v_req.request_id,
    v_next_iter,
    v_trigger,
    v_entry_key,
    v_user.app_user_id,
    v_req.form_data_json,
    v_req.amount_vnd
  );

  update public.approval_requests
     set changes_requested_at_node_key = null,
         submitted_at = coalesce(submitted_at, v_now),
         version = v_req.version + 1,
         updated_at = v_now
   where request_id = v_req.request_id
   returning * into v_req;

  insert into public.approval_events (
    request_id,
    iteration_number,
    event_type,
    actor_app_user_id,
    node_key,
    idempotency_key,
    payload_json
  )
  values (
    v_req.request_id,
    v_next_iter,
    case when v_next_iter = 1 then 'SUBMITTED' else 'RESUBMITTED' end,
    v_user.app_user_id,
    v_entry_key,
    v_idem,
    pg_catalog.jsonb_build_object('trigger_kind', v_trigger, 'start_position', v_start_pos)
  );

  v_adv := public.approval__internal_advance_request(v_req.request_id, v_next_iter, v_start_pos, v_user.app_user_id);

  select r.*
    into v_req
    from public.approval_requests r
   where r.request_id = v_req.request_id;

  return pg_catalog.jsonb_build_object(
    'request', public.approval__internal_request_json(v_req),
    'new_task_assignee_ids', coalesce(v_adv->'new_task_assignee_ids', '[]'::jsonb)
  );
end;
$function$;

revoke all on function public.approval_submit_request_v1(text, uuid, uuid, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_submit_request_v1(text, uuid, uuid, integer, text)
  to service_role;

create or replace function public.approval_withdraw_request_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_request_id uuid,
  p_expected_version integer,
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
  v_user public.direct_entry_app_users%rowtype;
  v_req public.approval_requests%rowtype;
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('approval-req:' || p_request_id::text, 0));

  select r.*
    into v_req
    from public.approval_requests r
   where r.request_id = p_request_id
   for update;

  if not found then
    raise exception 'APPROVAL_REQUEST_NOT_FOUND' using errcode = '22023';
  end if;
  if v_req.requester_app_user_id <> v_user.app_user_id then
    raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
  end if;
  if p_expected_version is null or v_req.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;
  if v_req.status not in ('DRAFT', 'IN_PROGRESS', 'CHANGES_REQUESTED') then
    raise exception 'APPROVAL_INVALID_STATUS' using errcode = '22023';
  end if;

  update public.approval_tasks
     set status = 'SKIPPED',
         skip_reason = 'WITHDRAWN',
         decided_at = v_now,
         updated_at = v_now
   where request_id = v_req.request_id
     and status in ('PENDING', 'QUEUED');

  update public.approval_requests
     set status = 'WITHDRAWN',
         current_node_key = null,
         current_node_title = null,
         current_node_type = null,
         closed_at = v_now,
         version = v_req.version + 1,
         updated_at = v_now
   where request_id = v_req.request_id
   returning * into v_req;

  insert into public.approval_events (
    request_id,
    iteration_number,
    event_type,
    actor_app_user_id,
    comment_text
  )
  values (
    v_req.request_id,
    v_req.current_iteration,
    'WITHDRAWN',
    v_user.app_user_id,
    v_note
  );

  return pg_catalog.jsonb_build_object('request', public.approval__internal_request_json(v_req));
end;
$function$;

revoke all on function public.approval_withdraw_request_v1(text, uuid, uuid, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_withdraw_request_v1(text, uuid, uuid, integer, text)
  to service_role;

create or replace function public.approval_get_request_detail_v1(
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
  v_iterations jsonb := '[]'::jsonb;
  v_tasks jsonb := '[]'::jsonb;
  v_events jsonb := '[]'::jsonb;
  v_attachments jsonb := '[]'::jsonb;
  v_children jsonb := '[]'::jsonb;
  v_my_task jsonb := null;
  v_allowed_actions text[] := array[]::text[];
  v_my_task_type text;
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

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'iteration_id', it.iteration_id,
        'iteration_number', it.iteration_number,
        'trigger_kind', it.trigger_kind,
        'entry_node_key', it.entry_node_key,
        'started_by_app_user_id', it.started_by_app_user_id,
        'snapshot_amount_vnd', it.snapshot_amount_vnd::text,
        'created_at', public.project_hub__internal_iso_utc(it.created_at)
      )
      order by it.iteration_number desc
    ),
    '[]'::jsonb
  )
    into v_iterations
    from public.approval_iterations it
   where it.request_id = v_req.request_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'task_id', tk.task_id,
        'iteration_number', tk.iteration_number,
        'node_key', tk.node_key,
        'node_position', tk.node_position,
        'node_title', tk.node_title,
        'node_type', tk.node_type,
        'requires_bod_role', tk.requires_bod_role,
        'consensus_mode', tk.consensus_mode,
        'task_sequence', tk.task_sequence,
        'assignee_app_user_id', tk.assignee_app_user_id,
        'assignee_name', coalesce(aus.display_name, au.display_name),
        'assignee_code', aus.employee_code,
        'original_assignee_app_user_id', tk.original_assignee_app_user_id,
        'original_assignee_name', coalesce(ous.display_name, ou.display_name),
        'delegation_id', tk.delegation_id,
        'resolved_source_kind', tk.resolved_source_kind,
        'status', tk.status,
        'decision_comment', tk.decision_comment,
        'decision_payload_json', tk.decision_payload_json,
        'decided_by_app_user_id', tk.decided_by_app_user_id,
        'decided_at', public.project_hub__internal_iso_utc(tk.decided_at),
        'skip_reason', tk.skip_reason,
        'created_at', public.project_hub__internal_iso_utc(tk.created_at)
      )
      order by tk.iteration_number desc, tk.node_position asc, tk.task_sequence asc
    ),
    '[]'::jsonb
  )
    into v_tasks
    from public.approval_tasks tk
    left join public.direct_entry_app_users au on au.app_user_id = tk.assignee_app_user_id
    left join lateral public.approval__internal_user_summary(au.app_user_id) aus on true
    left join public.direct_entry_app_users ou on ou.app_user_id = tk.original_assignee_app_user_id
    left join lateral public.approval__internal_user_summary(ou.app_user_id) ous on true
   where tk.request_id = v_req.request_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'event_id', ev.event_id,
        'iteration_number', ev.iteration_number,
        'task_id', ev.task_id,
        'event_type', ev.event_type,
        'actor_app_user_id', ev.actor_app_user_id,
        'actor_name', acu.display_name,
        'node_key', ev.node_key,
        'comment_text', ev.comment_text,
        'payload_json', ev.payload_json,
        'created_at', public.project_hub__internal_iso_utc(ev.created_at)
      )
      order by ev.created_at asc, ev.event_id asc
    ),
    '[]'::jsonb
  )
    into v_events
    from public.approval_events ev
    left join public.direct_entry_app_users acu on acu.app_user_id = ev.actor_app_user_id
   where ev.request_id = v_req.request_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'attachment_id', atc.attachment_id,
        'task_id', atc.task_id,
        'iteration_number', atc.iteration_number,
        'uploaded_by_app_user_id', atc.uploaded_by_app_user_id,
        'uploaded_by_name', uu.display_name,
        'attachment_kind', atc.attachment_kind,
        'file_name', atc.file_name,
        'mime_type', atc.mime_type,
        'storage_key', atc.storage_key,
        'byte_size', atc.byte_size,
        'sha256', atc.sha256,
        'created_at', public.project_hub__internal_iso_utc(atc.created_at)
      )
      order by atc.created_at asc, atc.attachment_id asc
    ),
    '[]'::jsonb
  )
    into v_attachments
    from public.approval_attachments atc
    left join public.direct_entry_app_users uu on uu.app_user_id = atc.uploaded_by_app_user_id
   where atc.request_id = v_req.request_id
     and atc.deleted_at is null;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'request_id', cr.request_id,
        'request_code', cr.request_code,
        'title', cr.title,
        'status', cr.status,
        'amount_vnd', cr.amount_vnd::text,
        'created_at', public.project_hub__internal_iso_utc(cr.created_at)
      )
      order by cr.created_at asc
    ),
    '[]'::jsonb
  )
    into v_children
    from public.approval_requests cr
   where cr.parent_request_id = v_req.request_id;

  if v_req.status = 'IN_PROGRESS' then
    select pg_catalog.jsonb_build_object(
             'task_id', tk.task_id,
             'node_key', tk.node_key,
             'node_title', tk.node_title,
             'node_type', tk.node_type,
             'consensus_mode', tk.consensus_mode,
             'status', tk.status
           ),
           tk.node_type
      into v_my_task, v_my_task_type
      from public.approval_tasks tk
     where tk.request_id = v_req.request_id
       and tk.iteration_number = v_req.current_iteration
       and tk.status = 'PENDING'
       and tk.assignee_app_user_id = v_user.app_user_id
     order by tk.created_at asc, tk.task_id asc
     limit 1;
  end if;

  if v_req.requester_app_user_id = v_user.app_user_id then
    if v_req.status in ('DRAFT', 'CHANGES_REQUESTED') then
      v_allowed_actions := v_allowed_actions || array['EDIT', 'SUBMIT'];
    end if;
    if v_req.status in ('DRAFT', 'IN_PROGRESS', 'CHANGES_REQUESTED') then
      v_allowed_actions := v_allowed_actions || array['WITHDRAW'];
    end if;
  end if;

  if v_my_task is not null then
    if v_my_task_type in ('APPROVAL', 'REVIEW') then
      v_allowed_actions := v_allowed_actions || array['APPROVE', 'REQUEST_CHANGES', 'REJECT'];
    elsif v_my_task_type = 'ACTION_DISBURSE' then
      v_allowed_actions := v_allowed_actions || array['DISBURSE', 'REQUEST_CHANGES', 'REJECT'];
    elsif v_my_task_type = 'ACTION_SUBMIT_EVIDENCE' then
      v_allowed_actions := v_allowed_actions || array['SUBMIT_EVIDENCE'];
    end if;
  end if;
  v_allowed_actions := v_allowed_actions || array['COMMENT'];

  return pg_catalog.jsonb_build_object(
    'request', public.approval__internal_request_json(v_req),
    'iterations', v_iterations,
    'tasks', v_tasks,
    'events', v_events,
    'attachments', v_attachments,
    'child_requests', v_children,
    'my_pending_task', v_my_task,
    'allowed_actions', pg_catalog.to_jsonb(v_allowed_actions)
  );
end;
$function$;

revoke all on function public.approval_get_request_detail_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_get_request_detail_v1(text, uuid, uuid)
  to service_role;

create or replace function public.approval_decide_task_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_request_id uuid,
  p_task_id uuid,
  p_expected_version integer,
  p_action text,
  p_note text default null,
  p_idempotency_key text default null,
  p_payload jsonb default '{}'::jsonb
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
  v_req public.approval_requests%rowtype;
  v_task public.approval_tasks%rowtype;
  v_action text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_action, '')));
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_allow_self boolean := false;
  v_node_json jsonb;
  v_total_tasks integer := 0;
  v_done_tasks integer := 0;
  v_next_task public.approval_tasks%rowtype;
  v_node_complete boolean := false;
  v_new_assignees uuid[] := array[]::uuid[];
  v_adv jsonb;
  v_disb_amt numeric(14, 0);
  v_early_close boolean := false;
  v_settled_amt numeric(14, 0);
  v_diff numeric(14, 0);
  v_child_id uuid := null;
  v_child_code text;
  v_child_blueprint jsonb;
  v_child_adv jsonb;
  v_uid uuid;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_action not in ('APPROVE', 'REQUEST_CHANGES', 'REJECT', 'DISBURSE', 'SUBMIT_EVIDENCE')
     or pg_catalog.jsonb_typeof(v_payload) <> 'object' then
    raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('approval-req:' || p_request_id::text, 0));

  select r.*
    into v_req
    from public.approval_requests r
   where r.request_id = p_request_id
   for update;

  if not found then
    raise exception 'APPROVAL_REQUEST_NOT_FOUND' using errcode = '22023';
  end if;

  select tk.*
    into v_task
    from public.approval_tasks tk
   where tk.task_id = p_task_id
     and tk.request_id = p_request_id
   for update;

  if not found then
    raise exception 'APPROVAL_TASK_NOT_FOUND' using errcode = '22023';
  end if;

  if v_idem is not null and exists (
    select 1
      from public.approval_events e
     where e.request_id = p_request_id
       and e.task_id = p_task_id
       and e.actor_app_user_id = v_user.app_user_id
       and e.idempotency_key = v_idem
  ) then
    return pg_catalog.jsonb_build_object(
      'request', public.approval__internal_request_json(v_req),
      'task', pg_catalog.jsonb_build_object(
        'task_id', v_task.task_id,
        'status', v_task.status,
        'decided_at', public.project_hub__internal_iso_utc(v_task.decided_at)
      ),
      'child_supplement_request_id', null,
      'new_task_assignee_ids', '[]'::jsonb
    );
  end if;

  if v_task.assignee_app_user_id is distinct from v_user.app_user_id then
    raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
  end if;

  select n
    into v_node_json
    from pg_catalog.jsonb_array_elements(v_req.blueprint_snapshot->'nodes') n
   where n->>'node_key' = v_task.node_key
   limit 1;

  v_allow_self := coalesce((v_node_json->>'allow_self_approve')::boolean, false)
    or v_task.node_type = 'ACTION_SUBMIT_EVIDENCE';

  if not v_allow_self and v_req.requester_app_user_id = v_user.app_user_id then
    raise exception 'APPROVAL_SELF_APPROVAL_FORBIDDEN' using errcode = '42501';
  end if;

  if p_expected_version is null or v_req.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;

  if v_req.status <> 'IN_PROGRESS' or v_task.status <> 'PENDING' then
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;

  if v_task.node_type = 'AI_PRECHECK' then
    raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
  elsif v_task.node_type in ('APPROVAL', 'REVIEW') and v_action not in ('APPROVE', 'REQUEST_CHANGES', 'REJECT') then
    raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
  elsif v_task.node_type = 'ACTION_DISBURSE' and v_action not in ('DISBURSE', 'REQUEST_CHANGES', 'REJECT') then
    raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
  elsif v_task.node_type = 'ACTION_SUBMIT_EVIDENCE' and v_action <> 'SUBMIT_EVIDENCE' then
    raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_action in ('REJECT', 'REQUEST_CHANGES') and v_note is null then
    raise exception 'APPROVAL_COMMENT_REQUIRED' using errcode = '22023';
  end if;

  if v_action = 'REJECT' then
    update public.approval_tasks
       set status = 'REJECTED',
           decision_comment = v_note,
           decision_payload_json = v_payload,
           decided_by_app_user_id = v_user.app_user_id,
           decided_at = v_now,
           updated_at = v_now
     where task_id = v_task.task_id
     returning * into v_task;

    update public.approval_tasks
       set status = 'SKIPPED',
           skip_reason = 'NODE_REJECTED',
           decided_at = v_now,
           updated_at = v_now
     where request_id = v_req.request_id
       and iteration_number = v_task.iteration_number
       and task_id <> v_task.task_id
       and status in ('PENDING', 'QUEUED');

    update public.approval_requests
       set status = 'REJECTED',
           current_node_key = null,
           current_node_title = null,
           current_node_type = null,
           closed_at = v_now,
           version = v_req.version + 1,
           updated_at = v_now
     where request_id = v_req.request_id
     returning * into v_req;

    insert into public.approval_events (
      request_id, iteration_number, task_id, event_type, actor_app_user_id, node_key, comment_text, payload_json, idempotency_key
    )
    values (
      v_req.request_id, v_task.iteration_number, v_task.task_id, 'TASK_REJECTED', v_user.app_user_id, v_task.node_key, v_note, v_payload, v_idem
    );

    perform public.approval__internal_notify_users(
      v_req.request_id,
      v_task.task_id,
      array[v_req.requester_app_user_id],
      'REJECTED',
      'Tu choi de xuat: ' || v_req.request_code,
      v_note,
      v_user.app_user_id
    );
  elsif v_action = 'REQUEST_CHANGES' then
    update public.approval_tasks
       set status = 'CHANGES_REQUESTED',
           decision_comment = v_note,
           decision_payload_json = v_payload,
           decided_by_app_user_id = v_user.app_user_id,
           decided_at = v_now,
           updated_at = v_now
     where task_id = v_task.task_id
     returning * into v_task;

    update public.approval_tasks
       set status = 'SKIPPED',
           skip_reason = 'CHANGES_REQUESTED',
           decided_at = v_now,
           updated_at = v_now
     where request_id = v_req.request_id
       and iteration_number = v_task.iteration_number
       and task_id <> v_task.task_id
       and status in ('PENDING', 'QUEUED');

    update public.approval_requests
       set status = 'CHANGES_REQUESTED',
           changes_requested_at_node_key = v_task.node_key,
           version = v_req.version + 1,
           updated_at = v_now
     where request_id = v_req.request_id
     returning * into v_req;

    insert into public.approval_events (
      request_id, iteration_number, task_id, event_type, actor_app_user_id, node_key, comment_text, payload_json, idempotency_key
    )
    values (
      v_req.request_id, v_task.iteration_number, v_task.task_id, 'TASK_CHANGES_REQUESTED', v_user.app_user_id, v_task.node_key, v_note, v_payload, v_idem
    );

    perform public.approval__internal_notify_users(
      v_req.request_id,
      v_task.task_id,
      array[v_req.requester_app_user_id],
      'CHANGES_REQUESTED',
      'Yeu cau bo sung: ' || v_req.request_code,
      v_note,
      v_user.app_user_id
    );
  else
    update public.approval_tasks
       set status = case
             when v_action = 'DISBURSE' then 'DISBURSED'
             when v_action = 'SUBMIT_EVIDENCE' then 'EVIDENCE_SUBMITTED'
             else 'APPROVED'
           end,
           decision_comment = v_note,
           decision_payload_json = v_payload,
           decided_by_app_user_id = v_user.app_user_id,
           decided_at = v_now,
           updated_at = v_now
     where task_id = v_task.task_id
     returning * into v_task;

    insert into public.approval_events (
      request_id, iteration_number, task_id, event_type, actor_app_user_id, node_key, comment_text, payload_json, idempotency_key
    )
    values (
      v_req.request_id,
      v_task.iteration_number,
      v_task.task_id,
      case
        when v_action = 'DISBURSE' then 'TASK_DISBURSED'
        when v_action = 'SUBMIT_EVIDENCE' then 'TASK_EVIDENCE_SUBMITTED'
        else 'TASK_APPROVED'
      end,
      v_user.app_user_id,
      v_task.node_key,
      v_note,
      v_payload,
      v_idem
    );

    if v_action = 'DISBURSE' then
      v_disb_amt := pg_catalog.round(coalesce((v_payload->>'disbursed_amount_vnd')::numeric, v_req.amount_vnd), 0);
      v_early_close := coalesce((v_payload->>'early_close_on_disburse')::boolean, false);
      if v_disb_amt < 0 then
        raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
      end if;

      update public.approval_requests
         set disbursed_amount_vnd = v_disb_amt,
             early_close_on_disburse = v_early_close,
             settlement_mode = case when v_early_close then 'DIRECT_FINAL' else settlement_mode end,
             settled_amount_vnd = case when v_early_close then v_disb_amt else settled_amount_vnd end,
             updated_at = v_now
       where request_id = v_req.request_id
       returning * into v_req;

      perform public.approval__internal_notify_users(
        v_req.request_id,
        v_task.task_id,
        array[v_req.requester_app_user_id],
        'DISBURSED',
        'Da giai ngan: ' || v_req.request_code,
        'So tien: ' || v_disb_amt::text || ' VND',
        v_user.app_user_id
      );
    elsif v_action = 'SUBMIT_EVIDENCE' then
      v_settled_amt := pg_catalog.round(
        coalesce((v_payload->>'settled_amount_vnd')::numeric, v_req.disbursed_amount_vnd, v_req.amount_vnd),
        0
      );
      if v_settled_amt < 0 then
        raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
      end if;

      update public.approval_requests
         set settled_amount_vnd = v_settled_amt,
             updated_at = v_now
       where request_id = v_req.request_id
       returning * into v_req;

      if v_settled_amt > v_req.amount_vnd
         and v_req.parent_request_id is null
         and coalesce(v_req.blueprint_snapshot->'settings'->>'over_budget_policy', 'SPAWN_SUPPLEMENT_TO_BOD') = 'SPAWN_SUPPLEMENT_TO_BOD' then
        v_diff := v_settled_amt - v_req.amount_vnd;
        v_child_code := 'DX-' || pg_catalog.to_char(v_now at time zone 'Asia/Ho_Chi_Minh', 'YYYY')
          || '-' || pg_catalog.lpad(pg_catalog.nextval('public.approval_request_code_seq')::text, 6, '0');
        v_child_blueprint := pg_catalog.jsonb_build_object(
          'form_schema', '[]'::jsonb,
          'settings', pg_catalog.jsonb_build_object(
            'resubmit_mode', 'RESUME_AT_NODE',
            'allow_early_close_on_disburse', false,
            'over_budget_policy', 'NONE'
          ),
          'nodes', pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'node_position', 1,
              'node_key', 'bod_supplement_approval',
              'title', 'BoD phe duyet chi phi bo sung vuot du toan',
              'node_type', 'APPROVAL',
              'consensus_mode', 'PARALLEL_ANY',
              'requires_bod_role', true,
              'allow_self_approve', false,
              'run_if_json', null,
              'assignee_spec', pg_catalog.jsonb_build_object(
                'source', 'MODULE_ROLE',
                'module_code', 'approvals',
                'role_code', 'APPROVAL_BOD_APPROVER',
                'fallback_policy', 'ADMIN_FALLBACK'
              )
            )
          )
        );

        insert into public.approval_requests (
          request_code,
          template_id,
          template_code,
          workflow_version_id,
          blueprint_snapshot,
          requester_app_user_id,
          department_id,
          project_id,
          status,
          title,
          summary,
          amount_vnd,
          form_data_json,
          parent_request_id,
          settlement_mode,
          current_iteration,
          submitted_at
        )
        values (
          v_child_code,
          v_req.template_id,
          v_req.template_code,
          v_req.workflow_version_id,
          v_child_blueprint,
          v_req.requester_app_user_id,
          v_req.department_id,
          v_req.project_id,
          'IN_PROGRESS',
          'Bo sung vuot du toan (' || v_req.request_code || ')',
          'Chi phi quyet toan thuc te (' || v_settled_amt::text || ' VND) vuot du toan (' || v_req.amount_vnd::text || ' VND).',
          v_diff,
          pg_catalog.jsonb_build_object(
            'parent_request_id', v_req.request_id,
            'parent_request_code', v_req.request_code,
            'settled_amount_vnd', v_settled_amt,
            'original_amount_vnd', v_req.amount_vnd,
            'supplement_amount_vnd', v_diff
          ),
          v_req.request_id,
          'DIRECT_FINAL',
          1,
          v_now
        )
        returning request_id into v_child_id;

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
          v_child_id,
          1,
          'AUTO_SUPPLEMENT',
          'bod_supplement_approval',
          v_user.app_user_id,
          '{}'::jsonb,
          v_diff
        );

        insert into public.approval_events (
          request_id, iteration_number, event_type, actor_app_user_id, payload_json
        )
        values (
          v_req.request_id,
          v_task.iteration_number,
          'SUPPLEMENT_CREATED',
          v_user.app_user_id,
          pg_catalog.jsonb_build_object(
            'child_supplement_request_id', v_child_id,
            'child_request_code', v_child_code,
            'supplement_amount_vnd', v_diff
          )
        );

        v_child_adv := public.approval__internal_advance_request(v_child_id, 1, 1, v_user.app_user_id);
        for v_uid in
          select (x #>> '{}')::uuid
            from pg_catalog.jsonb_array_elements(coalesce(v_child_adv->'new_task_assignee_ids', '[]'::jsonb)) as x
        loop
          v_new_assignees := v_new_assignees || v_uid;
        end loop;
      end if;
    end if;

    select pg_catalog.count(*)::integer,
           pg_catalog.count(*) filter (where tk.status in ('APPROVED', 'DISBURSED', 'EVIDENCE_SUBMITTED'))::integer
      into v_total_tasks, v_done_tasks
      from public.approval_tasks tk
     where tk.request_id = v_req.request_id
       and tk.iteration_number = v_task.iteration_number
       and tk.node_key = v_task.node_key;

    if v_task.consensus_mode = 'PARALLEL_ANY' then
      v_node_complete := true;
      update public.approval_tasks
         set status = 'SKIPPED',
             skip_reason = 'SIBLING_PARALLEL_ANY',
             decided_at = v_now,
             updated_at = v_now
       where request_id = v_req.request_id
         and iteration_number = v_task.iteration_number
         and node_key = v_task.node_key
         and task_id <> v_task.task_id
         and status in ('PENDING', 'QUEUED');
    elsif v_task.consensus_mode = 'MAJORITY' then
      if (v_done_tasks * 2) > v_total_tasks then
        v_node_complete := true;
        update public.approval_tasks
           set status = 'SKIPPED',
               skip_reason = 'MAJORITY_REACHED',
               decided_at = v_now,
               updated_at = v_now
         where request_id = v_req.request_id
           and iteration_number = v_task.iteration_number
           and node_key = v_task.node_key
           and task_id <> v_task.task_id
           and status in ('PENDING', 'QUEUED');
      end if;
    elsif v_task.consensus_mode = 'SEQUENTIAL' then
      select tk.*
        into v_next_task
        from public.approval_tasks tk
       where tk.request_id = v_req.request_id
         and tk.iteration_number = v_task.iteration_number
         and tk.node_key = v_task.node_key
         and tk.status = 'QUEUED'
       order by tk.task_sequence asc
       limit 1
       for update;

      if found then
        update public.approval_tasks
           set status = 'PENDING',
               updated_at = v_now
         where task_id = v_next_task.task_id;

        if v_next_task.assignee_app_user_id is not null then
          v_new_assignees := v_new_assignees || v_next_task.assignee_app_user_id;
          perform public.approval__internal_notify_users(
            v_req.request_id,
            v_next_task.task_id,
            array[v_next_task.assignee_app_user_id],
            'TASK_ASSIGNED',
            'Den luot duyet cua ban: ' || v_req.request_code,
            v_req.title || ' - Buoc: ' || v_task.node_title,
            v_user.app_user_id
          );
        end if;
      elsif v_done_tasks = v_total_tasks then
        v_node_complete := true;
      end if;
    else
      if v_done_tasks = v_total_tasks then
        v_node_complete := true;
      end if;
    end if;

    if v_node_complete then
      v_adv := public.approval__internal_advance_request(
        v_req.request_id,
        v_task.iteration_number,
        v_task.node_position + 1,
        v_user.app_user_id
      );
      for v_uid in
        select (x #>> '{}')::uuid
          from pg_catalog.jsonb_array_elements(coalesce(v_adv->'new_task_assignee_ids', '[]'::jsonb)) as x
      loop
        v_new_assignees := v_new_assignees || v_uid;
      end loop;
    end if;

    update public.approval_requests
       set version = v_req.version + 1,
           updated_at = v_now
     where request_id = v_req.request_id
     returning * into v_req;
  end if;

  return pg_catalog.jsonb_build_object(
    'request', public.approval__internal_request_json(v_req),
    'task', pg_catalog.jsonb_build_object(
      'task_id', v_task.task_id,
      'status', v_task.status,
      'decision_comment', v_task.decision_comment,
      'decided_by_app_user_id', v_task.decided_by_app_user_id,
      'decided_at', public.project_hub__internal_iso_utc(v_task.decided_at)
    ),
    'child_supplement_request_id', v_child_id,
    'new_task_assignee_ids', coalesce(
      (select pg_catalog.jsonb_agg(distinct x) from pg_catalog.unnest(v_new_assignees) as x),
      '[]'::jsonb
    )
  );
end;
$function$;

revoke all on function public.approval_decide_task_v1(text, uuid, uuid, uuid, integer, text, text, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_decide_task_v1(text, uuid, uuid, uuid, integer, text, text, text, jsonb)
  to service_role;

create or replace function public.approval_add_comment_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_request_id uuid,
  p_note text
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
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_event public.approval_events%rowtype;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_note is null or pg_catalog.length(v_note) > 2000 then
    raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
  end if;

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

  insert into public.approval_events (
    request_id,
    iteration_number,
    event_type,
    actor_app_user_id,
    comment_text
  )
  values (
    v_req.request_id,
    v_req.current_iteration,
    'COMMENT_ADDED',
    v_user.app_user_id,
    v_note
  )
  returning * into v_event;

  perform public.approval__internal_notify_users(
    v_req.request_id,
    null,
    array[v_req.requester_app_user_id],
    'COMMENT_ADDED',
    'Binh luan moi tren ' || v_req.request_code,
    v_note,
    v_user.app_user_id
  );

  return pg_catalog.jsonb_build_object(
    'event', pg_catalog.jsonb_build_object(
      'event_id', v_event.event_id,
      'request_id', v_event.request_id,
      'event_type', v_event.event_type,
      'actor_app_user_id', v_event.actor_app_user_id,
      'actor_name', v_user.display_name,
      'comment_text', v_event.comment_text,
      'created_at', public.project_hub__internal_iso_utc(v_event.created_at)
    )
  );
end;
$function$;

revoke all on function public.approval_add_comment_v1(text, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_add_comment_v1(text, uuid, uuid, text)
  to service_role;

create or replace function public.approval_register_attachment_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_request_id uuid,
  p_task_id uuid,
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
  v_user public.direct_entry_app_users%rowtype;
  v_req public.approval_requests%rowtype;
  v_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_attachment_kind, 'REQUEST_DOC')));
  v_name text := pg_catalog.btrim(coalesce(p_file_name, ''));
  v_mime text := pg_catalog.btrim(coalesce(p_mime_type, ''));
  v_key text := pg_catalog.btrim(coalesce(p_storage_key, ''));
  v_sha text := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_sha256, ''))), '');
  v_att public.approval_attachments%rowtype;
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

  if not (
    v_req.requester_app_user_id = v_user.app_user_id
    or public.crm__internal_is_full_admin(v_user.app_user_id)
    or exists (
      select 1
        from public.approval_tasks tk
       where tk.request_id = v_req.request_id
         and tk.assignee_app_user_id = v_user.app_user_id
         and tk.status = 'PENDING'
    )
  ) then
    raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
  end if;

  if v_kind not in ('REQUEST_DOC', 'DISBURSEMENT_PROOF', 'SETTLEMENT_INVOICE', 'OTHER')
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
    p_task_id,
    v_req.current_iteration,
    v_user.app_user_id,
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
    p_task_id,
    'ATTACHMENT_ADDED',
    v_user.app_user_id,
    pg_catalog.jsonb_build_object('attachment_id', v_att.attachment_id, 'file_name', v_att.file_name, 'attachment_kind', v_att.attachment_kind)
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

revoke all on function public.approval_register_attachment_v1(text, uuid, uuid, uuid, text, text, text, text, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_register_attachment_v1(text, uuid, uuid, uuid, text, text, text, text, integer, text)
  to service_role;

create or replace function public.approval_get_attachment_meta_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_attachment_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_att public.approval_attachments%rowtype;
  v_req public.approval_requests%rowtype;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  select a.*
    into v_att
    from public.approval_attachments a
   where a.attachment_id = p_attachment_id
     and a.deleted_at is null;

  if not found then
    raise exception 'APPROVAL_ATTACHMENT_NOT_FOUND' using errcode = '22023';
  end if;

  select r.*
    into v_req
    from public.approval_requests r
   where r.request_id = v_att.request_id;

  if not public.approval__internal_can_view_request(v_user.app_user_id, v_req) then
    raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
  end if;

  return pg_catalog.jsonb_build_object(
    'attachment', pg_catalog.jsonb_build_object(
      'attachment_id', v_att.attachment_id,
      'request_id', v_att.request_id,
      'task_id', v_att.task_id,
      'uploaded_by_app_user_id', v_att.uploaded_by_app_user_id,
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

revoke all on function public.approval_get_attachment_meta_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_get_attachment_meta_v1(text, uuid, uuid)
  to service_role;

create or replace function public.approval_delete_attachment_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_attachment_id uuid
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
  v_att public.approval_attachments%rowtype;
  v_req public.approval_requests%rowtype;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  select a.*
    into v_att
    from public.approval_attachments a
   where a.attachment_id = p_attachment_id
     and a.deleted_at is null
   for update;

  if not found then
    raise exception 'APPROVAL_ATTACHMENT_NOT_FOUND' using errcode = '22023';
  end if;

  select r.*
    into v_req
    from public.approval_requests r
   where r.request_id = v_att.request_id;

  if not (
    v_att.uploaded_by_app_user_id = v_user.app_user_id
    or public.crm__internal_is_full_admin(v_user.app_user_id)
    or (v_req.requester_app_user_id = v_user.app_user_id and v_req.status in ('DRAFT', 'CHANGES_REQUESTED'))
  ) then
    raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
  end if;

  update public.approval_attachments
     set deleted_at = v_now,
         deleted_by_app_user_id = v_user.app_user_id
   where attachment_id = v_att.attachment_id;

  insert into public.approval_events (
    request_id, iteration_number, event_type, actor_app_user_id, payload_json
  )
  values (
    v_att.request_id,
    v_req.current_iteration,
    'ATTACHMENT_DELETED',
    v_user.app_user_id,
    pg_catalog.jsonb_build_object('attachment_id', v_att.attachment_id, 'file_name', v_att.file_name)
  );

  return pg_catalog.jsonb_build_object(
    'deleted', true,
    'attachment_id', v_att.attachment_id,
    'storage_key', v_att.storage_key
  );
end;
$function$;

revoke all on function public.approval_delete_attachment_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_delete_attachment_v1(text, uuid, uuid)
  to service_role;

create or replace function public.approval_list_delegations_v1(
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
  v_today date := public.leave_management__internal_business_date();
  v_user public.direct_entry_app_users%rowtype;
  v_access jsonb;
  v_can_all boolean := false;
  v_rows jsonb := '[]'::jsonb;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);
  v_access := public.approval__internal_actor_access(v_user.app_user_id);
  v_can_all := coalesce((v_access->>'can_view_all_monitoring')::boolean, false)
    or coalesce((v_access->>'is_config_admin')::boolean, false);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'delegation_id', d.delegation_id,
        'delegator_app_user_id', d.delegator_app_user_id,
        'delegator_name', coalesce(us1.display_name, u1.display_name),
        'delegator_code', us1.employee_code,
        'delegate_app_user_id', d.delegate_app_user_id,
        'delegate_name', coalesce(us2.display_name, u2.display_name),
        'delegate_code', us2.employee_code,
        'template_code', d.template_code,
        'valid_from', d.valid_from::text,
        'valid_to', d.valid_to::text,
        'status', d.status,
        'is_effective_today', (d.status = 'ACTIVE' and v_today between d.valid_from and d.valid_to),
        'reason', d.reason,
        'created_at', public.project_hub__internal_iso_utc(d.created_at)
      )
      order by d.created_at desc, d.delegation_id desc
    ),
    '[]'::jsonb
  )
    into v_rows
    from public.approval_delegations d
    join public.direct_entry_app_users u1 on u1.app_user_id = d.delegator_app_user_id
    left join lateral public.approval__internal_user_summary(u1.app_user_id) us1 on true
    join public.direct_entry_app_users u2 on u2.app_user_id = d.delegate_app_user_id
    left join lateral public.approval__internal_user_summary(u2.app_user_id) us2 on true
   where (
     v_can_all
     or d.delegator_app_user_id = v_user.app_user_id
     or d.delegate_app_user_id = v_user.app_user_id
   )
     and (
       coalesce(p_include_inactive, false)
       or (d.status = 'ACTIVE' and d.valid_to >= v_today)
     );

  return pg_catalog.jsonb_build_object('delegations', v_rows);
end;
$function$;

revoke all on function public.approval_list_delegations_v1(text, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_list_delegations_v1(text, uuid, boolean)
  to service_role;

create or replace function public.approval_upsert_delegation_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_delegate_app_user_id uuid,
  p_template_code text,
  p_valid_from date,
  p_valid_to date,
  p_reason text default null,
  p_action text default 'UPSERT'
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
  v_action text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_action, 'UPSERT')));
  v_tpl_code text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_template_code, ''))), '');
  v_reason text := pg_catalog.btrim(coalesce(p_reason, ''));
  v_del public.approval_delegations%rowtype;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_action not in ('UPSERT', 'REVOKE') or p_delegate_app_user_id is null then
    raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_action = 'REVOKE' then
    update public.approval_delegations d
       set status = 'REVOKED',
           revoked_by_app_user_id = v_user.app_user_id,
           revoked_at = v_now,
           updated_at = v_now
     where d.delegator_app_user_id = v_user.app_user_id
       and d.delegate_app_user_id = p_delegate_app_user_id
       and coalesce(d.template_code, '') = coalesce(v_tpl_code, '')
       and d.status = 'ACTIVE'
     returning * into v_del;

    if not found then
      raise exception 'APPROVAL_DELEGATION_NOT_FOUND' using errcode = '22023';
    end if;
  else
    if p_valid_from is null or p_valid_to is null or p_valid_to < p_valid_from then
      raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
    end if;

    if not exists (
      select 1
        from public.direct_entry_app_users du
       where du.app_user_id = p_delegate_app_user_id
         and du.enabled = true
         and not public.partner__internal_is_partner_app_user(du.app_user_id)
         and not public.worker_account__internal_is_worker_app_user(du.app_user_id)
         and not public.direct_entry_authz__internal_is_external_account(du.app_user_id)
    ) then
      raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
    end if;

    update public.approval_delegations d
       set status = 'REVOKED',
           revoked_by_app_user_id = v_user.app_user_id,
           revoked_at = v_now,
           updated_at = v_now
     where d.delegator_app_user_id = v_user.app_user_id
       and d.delegate_app_user_id = p_delegate_app_user_id
       and coalesce(d.template_code, '') = coalesce(v_tpl_code, '')
       and d.status = 'ACTIVE';

    insert into public.approval_delegations (
      delegator_app_user_id,
      delegate_app_user_id,
      template_code,
      valid_from,
      valid_to,
      status,
      reason,
      created_by_app_user_id
    )
    values (
      v_user.app_user_id,
      p_delegate_app_user_id,
      v_tpl_code,
      p_valid_from,
      p_valid_to,
      'ACTIVE',
      v_reason,
      v_user.app_user_id
    )
    returning * into v_del;
  end if;

  return pg_catalog.jsonb_build_object(
    'delegation', pg_catalog.jsonb_build_object(
      'delegation_id', v_del.delegation_id,
      'delegator_app_user_id', v_del.delegator_app_user_id,
      'delegate_app_user_id', v_del.delegate_app_user_id,
      'template_code', v_del.template_code,
      'valid_from', v_del.valid_from::text,
      'valid_to', v_del.valid_to::text,
      'status', v_del.status,
      'reason', v_del.reason,
      'created_at', public.project_hub__internal_iso_utc(v_del.created_at)
    )
  );
end;
$function$;

revoke all on function public.approval_upsert_delegation_v1(text, uuid, uuid, text, date, date, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_upsert_delegation_v1(text, uuid, uuid, text, date, date, text, text)
  to service_role;

create or replace function public.approval_list_notifications_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_limit integer default 30
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_limit integer := greatest(1, least(coalesce(p_limit, 30), 100));
  v_unread integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  select pg_catalog.count(*)::integer
    into v_unread
    from public.approval_notifications n
   where n.recipient_app_user_id = v_user.app_user_id
     and n.is_read = false;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'notification_id', x.notification_id,
        'request_id', x.request_id,
        'task_id', x.task_id,
        'notification_type', x.notification_type,
        'title', x.title,
        'body', x.body,
        'deep_link_path', x.deep_link_path,
        'is_read', x.is_read,
        'read_at', public.project_hub__internal_iso_utc(x.read_at),
        'created_at', public.project_hub__internal_iso_utc(x.created_at)
      )
      order by x.created_at desc, x.notification_id desc
    ),
    '[]'::jsonb
  )
    into v_items
    from (
      select n.*
        from public.approval_notifications n
       where n.recipient_app_user_id = v_user.app_user_id
       order by n.created_at desc, n.notification_id desc
       limit v_limit
    ) x;

  return pg_catalog.jsonb_build_object(
    'unread_count', coalesce(v_unread, 0),
    'items', v_items
  );
end;
$function$;

revoke all on function public.approval_list_notifications_v1(text, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_list_notifications_v1(text, uuid, integer)
  to service_role;

create or replace function public.approval_mark_notifications_read_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_notification_id uuid default null,
  p_mark_all boolean default false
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
  v_marked integer := 0;
  v_unread integer := 0;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if coalesce(p_mark_all, false) then
    update public.approval_notifications n
       set is_read = true,
           read_at = v_now
     where n.recipient_app_user_id = v_user.app_user_id
       and n.is_read = false;
    get diagnostics v_marked = row_count;
  elsif p_notification_id is not null then
    update public.approval_notifications n
       set is_read = true,
           read_at = v_now
     where n.notification_id = p_notification_id
       and n.recipient_app_user_id = v_user.app_user_id
       and n.is_read = false;
    get diagnostics v_marked = row_count;
  end if;

  select pg_catalog.count(*)::integer
    into v_unread
    from public.approval_notifications n
   where n.recipient_app_user_id = v_user.app_user_id
     and n.is_read = false;

  return pg_catalog.jsonb_build_object(
    'unread_count', coalesce(v_unread, 0),
    'marked_count', coalesce(v_marked, 0)
  );
end;
$function$;

revoke all on function public.approval_mark_notifications_read_v1(text, uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_mark_notifications_read_v1(text, uuid, uuid, boolean)
  to service_role;

create or replace function public.approval_resolve_push_targets_internal_v1(
  p_app_user_ids uuid[]
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_targets jsonb := '[]'::jsonb;
begin
  if p_app_user_ids is null or coalesce(pg_catalog.array_length(p_app_user_ids, 1), 0) = 0 then
    return pg_catalog.jsonb_build_object('targets', '[]'::jsonb);
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'app_user_id', d.app_user_id,
        'platform', d.platform,
        'device_id', d.device_id,
        'push_token', d.push_token,
        'apns_environment', d.apns_environment,
        'app_bundle_id', d.app_bundle_id
      )
      order by d.updated_at desc, d.device_registration_id desc
    ),
    '[]'::jsonb
  )
    into v_targets
    from public.user_push_devices d
    join public.direct_entry_app_users u
      on u.app_user_id = d.app_user_id
     and u.enabled = true
   where d.app_user_id = any(p_app_user_ids)
     and d.active = true
     and not public.partner__internal_is_partner_app_user(d.app_user_id)
     and not public.worker_account__internal_is_worker_app_user(d.app_user_id)
     and not public.direct_entry_authz__internal_is_external_account(d.app_user_id);

  return pg_catalog.jsonb_build_object('targets', v_targets);
end;
$function$;

revoke all on function public.approval_resolve_push_targets_internal_v1(uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.approval_resolve_push_targets_internal_v1(uuid[])
  to service_role;

-- -----------------------------------------------------------------------------
-- 6. Upgrade Phase 1 Unified Inbox & Counts RPCs to include dynamic requests
-- -----------------------------------------------------------------------------
create or replace function public.approval_hub_list_inbox_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_tab text default 'ACTION_REQUIRED',
  p_source_kind text default null,
  p_project_id text default null,
  p_search text default null,
  p_limit integer default 50,
  p_offset integer default 0
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_tab text := pg_catalog.upper(coalesce(nullif(pg_catalog.btrim(p_tab), ''), 'ACTION_REQUIRED'));
  v_source_kind text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_source_kind, ''))), '');
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_limit integer := coalesce(p_limit, 50);
  v_offset integer := coalesce(p_offset, 0);
  v_total_count integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if v_tab not in ('ACTION_REQUIRED', 'MY_SUBMITTED', 'MONITORING') then
    raise exception 'APPROVAL_INVALID_QUERY' using errcode = '22023';
  end if;

  if v_source_kind is not null and v_source_kind not in (
    'SALARY_ADVANCE',
    'LEAVE_REQUEST',
    'ATTENDANCE_EXPLANATION',
    'CRM_DISPUTE',
    'CHANGE_REQUEST',
    'WORK_REPORT',
    'PROCUREMENT_EXPENSE',
    'STAFF_SALARY_ADVANCE'
  ) and not (
    v_source_kind ~ '^[A-Z][A-Z0-9_]{1,63}$'
    and exists (
      select 1
        from public.approval_templates t
       where t.code = v_source_kind
    )
  ) then
    raise exception 'APPROVAL_INVALID_QUERY' using errcode = '22023';
  end if;

  if v_project_id is not null and v_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'APPROVAL_INVALID_QUERY' using errcode = '22023';
  end if;

  if v_search is not null and (
    pg_catalog.char_length(v_search) > 200
    or v_search ~ '[\x00-\x1F\x7F]'
  ) then
    raise exception 'APPROVAL_INVALID_QUERY' using errcode = '22023';
  end if;

  if v_limit < 1 or v_limit > 100 or v_offset < 0 or v_offset > 100000 then
    raise exception 'APPROVAL_INVALID_QUERY' using errcode = '22023';
  end if;

  with combined as (
    select *
      from public.approval__internal_inbox_rows(
             v_user.auth_subject,
             v_user.app_user_id,
             v_source_kind,
             v_project_id,
             v_search
           )
    union all
    select *
      from public.approval__internal_dynamic_inbox_rows(
             v_user.auth_subject,
             v_user.app_user_id,
             v_source_kind,
             v_project_id,
             v_search
           )
  ),
  tab_rows as (
    select r.*
      from combined r
     where (
       (v_tab = 'ACTION_REQUIRED' and r.in_action_required)
       or (v_tab = 'MY_SUBMITTED' and r.in_my_submitted)
       or (v_tab = 'MONITORING' and r.in_monitoring)
     )
  ),
  paged as (
    select t.*
      from tab_rows t
     order by t.action_required desc,
              t.updated_at_ts desc,
              t.created_at_ts desc,
              t.item_uid desc
     limit v_limit
    offset v_offset
  )
  select
    (select pg_catalog.count(*)::integer from tab_rows),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'item_uid', p.item_uid,
          'source_kind', p.source_kind,
          'source_id', p.source_id,
          'title', p.title,
          'subtitle', p.subtitle,
          'requester_name', p.requester_name,
          'requester_code', p.requester_code,
          'project_id', p.project_id,
          'project_name', p.project_name,
          'status_code', p.status_code,
          'status_label', p.status_label,
          'amount_vnd', p.amount_vnd,
          'action_required', p.action_required,
          'deep_link_path', p.deep_link_path,
          'quick_actions', p.quick_actions,
          'version', p.version,
          'created_at', public.project_hub__internal_iso_utc(p.created_at_ts),
          'updated_at', public.project_hub__internal_iso_utc(p.updated_at_ts),
          'meta', p.meta
        )
        order by p.action_required desc,
                 p.updated_at_ts desc,
                 p.created_at_ts desc,
                 p.item_uid desc
      )
      from paged p
    ), '[]'::jsonb)
  into v_total_count, v_items;

  v_total_count := coalesce(v_total_count, 0);

  return pg_catalog.jsonb_build_object(
    'total_count', v_total_count,
    'limit', v_limit,
    'offset', v_offset,
    'has_more', (v_offset + pg_catalog.jsonb_array_length(v_items)) < v_total_count,
    'items', v_items
  );
end;
$function$;

revoke all on function public.approval_hub_list_inbox_v1(text, uuid, text, text, text, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_hub_list_inbox_v1(text, uuid, text, text, text, text, integer, integer)
  to service_role;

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
    pg_catalog.count(*) filter (where r.in_action_required and r.source_kind = 'STAFF_SALARY_ADVANCE')::integer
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
    v_ssa_count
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
      'STAFF_SALARY_ADVANCE', coalesce(v_ssa_count, 0)
    )
  );
end;
$function$;

revoke all on function public.approval_hub_get_counts_v1(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_hub_get_counts_v1(text, uuid)
  to service_role;

-- -----------------------------------------------------------------------------
-- 7. Seed Phase 2 Templates & Version 1 (PUBLISHED) Blueprints
-- -----------------------------------------------------------------------------
do $seed$
declare
  v_pe_id uuid;
  v_ssa_id uuid;
  v_pe_blueprint jsonb;
  v_ssa_blueprint jsonb;
begin
  v_pe_blueprint := pg_catalog.jsonb_build_object(
    'form_schema', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('key', 'vendor_or_payee', 'label', 'Nha cung cap / Nguoi nhan', 'type', 'text', 'required', true),
      pg_catalog.jsonb_build_object('key', 'expense_category', 'label', 'Hang muc chi', 'type', 'text', 'required', false),
      pg_catalog.jsonb_build_object('key', 'bank_info', 'label', 'Thong tin thanh toan', 'type', 'textarea', 'required', false)
    ),
    'settings', pg_catalog.jsonb_build_object(
      'resubmit_mode', 'RESUME_AT_NODE',
      'allow_early_close_on_disburse', true,
      'over_budget_policy', 'SPAWN_SUPPLEMENT_TO_BOD'
    ),
    'nodes', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'node_position', 1,
        'node_key', 'ai_precheck',
        'title', 'AI Kiem tra chung tu so bo',
        'node_type', 'AI_PRECHECK',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', false,
        'run_if_json', null,
        'assignee_spec', pg_catalog.jsonb_build_object('source', 'AI_AGENT', 'agent_key', 'APPROVAL_PRECHECK')
      ),
      pg_catalog.jsonb_build_object(
        'node_position', 2,
        'node_key', 'tl_review',
        'title', 'Quan ly truc tiep xac nhan',
        'node_type', 'APPROVAL',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', false,
        'run_if_json', null,
        'assignee_spec', pg_catalog.jsonb_build_object('source', 'DIRECT_TEAM_LEADER', 'fallback_policy', 'ADMIN_FALLBACK')
      ),
      pg_catalog.jsonb_build_object(
        'node_position', 3,
        'node_key', 'bod_approval',
        'title', 'Ban Giam Doc phe duyet chi phi',
        'node_type', 'APPROVAL',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', true,
        'allow_self_approve', false,
        'run_if_json', null,
        'assignee_spec', pg_catalog.jsonb_build_object('source', 'MODULE_ROLE', 'module_code', 'approvals', 'role_code', 'APPROVAL_BOD_APPROVER', 'fallback_policy', 'ADMIN_FALLBACK')
      ),
      pg_catalog.jsonb_build_object(
        'node_position', 4,
        'node_key', 'finance_disburse',
        'title', 'Ke toan giai ngan chi phi',
        'node_type', 'ACTION_DISBURSE',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', false,
        'run_if_json', null,
        'assignee_spec', pg_catalog.jsonb_build_object('source', 'MODULE_ROLE', 'module_code', 'approvals', 'role_code', 'APPROVAL_FINANCE_REVIEWER', 'fallback_policy', 'ADMIN_FALLBACK')
      ),
      pg_catalog.jsonb_build_object(
        'node_position', 5,
        'node_key', 'submit_settlement_evidence',
        'title', 'Nguoi de xuat nop hoa don quyet toan',
        'node_type', 'ACTION_SUBMIT_EVIDENCE',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', true,
        'run_if_json', pg_catalog.jsonb_build_object('!=', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('var', 'early_close_on_disburse'), true)),
        'assignee_spec', pg_catalog.jsonb_build_object('source', 'REQUESTER')
      ),
      pg_catalog.jsonb_build_object(
        'node_position', 6,
        'node_key', 'finance_settlement_review',
        'title', 'Ke toan doi soat quyet toan',
        'node_type', 'REVIEW',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', false,
        'run_if_json', pg_catalog.jsonb_build_object('!=', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('var', 'early_close_on_disburse'), true)),
        'assignee_spec', pg_catalog.jsonb_build_object('source', 'MODULE_ROLE', 'module_code', 'approvals', 'role_code', 'APPROVAL_FINANCE_REVIEWER', 'fallback_policy', 'ADMIN_FALLBACK')
      )
    )
  );

  v_ssa_blueprint := pg_catalog.jsonb_build_object(
    'form_schema', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('key', 'repayment_month', 'label', 'Ky khau tru luong', 'type', 'text', 'required', true),
      pg_catalog.jsonb_build_object('key', 'reason_detail', 'label', 'Ly do tam ung', 'type', 'textarea', 'required', true)
    ),
    'settings', pg_catalog.jsonb_build_object(
      'resubmit_mode', 'RESUME_AT_NODE',
      'allow_early_close_on_disburse', false,
      'over_budget_policy', 'NONE'
    ),
    'nodes', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'node_position', 1,
        'node_key', 'tl_approval',
        'title', 'Quan ly truc tiep xac nhan',
        'node_type', 'APPROVAL',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', false,
        'run_if_json', null,
        'assignee_spec', pg_catalog.jsonb_build_object('source', 'DIRECT_TEAM_LEADER', 'fallback_policy', 'ADMIN_FALLBACK')
      ),
      pg_catalog.jsonb_build_object(
        'node_position', 2,
        'node_key', 'finance_check',
        'title', 'Ke toan kiem tra han muc ung luong',
        'node_type', 'REVIEW',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', false,
        'run_if_json', null,
        'assignee_spec', pg_catalog.jsonb_build_object('source', 'MODULE_ROLE', 'module_code', 'approvals', 'role_code', 'APPROVAL_FINANCE_REVIEWER', 'fallback_policy', 'ADMIN_FALLBACK')
      ),
      pg_catalog.jsonb_build_object(
        'node_position', 3,
        'node_key', 'bod_approval',
        'title', 'Ban Giam Doc phe duyet ung luong',
        'node_type', 'APPROVAL',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', true,
        'allow_self_approve', false,
        'run_if_json', null,
        'assignee_spec', pg_catalog.jsonb_build_object('source', 'MODULE_ROLE', 'module_code', 'approvals', 'role_code', 'APPROVAL_BOD_APPROVER', 'fallback_policy', 'ADMIN_FALLBACK')
      ),
      pg_catalog.jsonb_build_object(
        'node_position', 4,
        'node_key', 'finance_disburse',
        'title', 'Ke toan chi tam ung',
        'node_type', 'ACTION_DISBURSE',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', false,
        'run_if_json', null,
        'assignee_spec', pg_catalog.jsonb_build_object('source', 'MODULE_ROLE', 'module_code', 'approvals', 'role_code', 'APPROVAL_FINANCE_REVIEWER', 'fallback_policy', 'ADMIN_FALLBACK')
      )
    )
  );

  insert into public.approval_templates (
    code, name, description, category, requires_bod_approval, supports_settlement, supports_project_scope, active
  )
  values (
    'PROCUREMENT_EXPENSE',
    'De xuat mua sam / chi phi',
    'Quy trinh mua sam, chi phi hoat dong va du an (co quyet toan hoa don / chi bo sung).',
    'FINANCE_SPENDING',
    true,
    true,
    true,
    true
  )
  on conflict (code) do update
     set name = excluded.name
  returning template_id into v_pe_id;

  insert into public.approval_workflow_versions (
    template_id, version_number, status, title, blueprint_json, published_at
  )
  values (
    v_pe_id,
    1,
    'PUBLISHED',
    'Quy trinh chuan v1 (6 buoc)',
    v_pe_blueprint,
    pg_catalog.clock_timestamp()
  )
  on conflict (template_id, version_number) do nothing;

  insert into public.approval_templates (
    code, name, description, category, requires_bod_approval, supports_settlement, supports_project_scope, active
  )
  values (
    'STAFF_SALARY_ADVANCE',
    'Tam ung luong nhan vien noi bo',
    'Quy trinh tam ung luong danh cho nhan vien noi bo HRP.',
    'STAFF_ADVANCE',
    true,
    false,
    true,
    true
  )
  on conflict (code) do update
     set name = excluded.name
  returning template_id into v_ssa_id;

  insert into public.approval_workflow_versions (
    template_id, version_number, status, title, blueprint_json, published_at
  )
  values (
    v_ssa_id,
    1,
    'PUBLISHED',
    'Quy trinh ung luong v1 (4 buoc)',
    v_ssa_blueprint,
    pg_catalog.clock_timestamp()
  )
  on conflict (template_id, version_number) do nothing;
end;
$seed$;

-- -----------------------------------------------------------------------------
-- 8. Owner Alignment (to owner of public.direct_entries)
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
    raise exception 'APPROVAL_PHASE2_OWNER_LOOKUP_FAILED';
  end if;

  if not pg_catalog.pg_has_role(current_user, v_owner_oid, 'SET') then
    return;
  end if;

  for v_obj in
    select tbl
      from pg_catalog.unnest(array[
        'approval_templates',
        'approval_workflow_versions',
        'approval_delegations',
        'approval_requests',
        'approval_iterations',
        'approval_tasks',
        'approval_events',
        'approval_attachments',
        'approval_notifications'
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
       and c.relname = 'approval_request_code_seq'
       and c.relowner is distinct from v_owner_oid
  ) then
    execute pg_catalog.format('alter sequence public.approval_request_code_seq owner to %I', v_owner);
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
       )
  loop
    execute pg_catalog.format('alter function %s owner to %I', v_obj.sig, v_owner);
  end loop;
end;
$owner_align$;

-- -----------------------------------------------------------------------------
-- 9. Postcheck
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
    'approval_templates',
    'approval_workflow_versions',
    'approval_delegations',
    'approval_requests',
    'approval_iterations',
    'approval_tasks',
    'approval_events',
    'approval_attachments',
    'approval_notifications'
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
      raise exception 'APPROVAL_PHASE2_RLS_POSTCHECK_FAILED: %', v_tbl;
    end if;
  end loop;

  foreach v_fn in array array[
    'approval__internal_append_only_guard()',
    'approval__internal_guard_delegation_cycle()',
    'approval__internal_actor_access(uuid)',
    'approval__internal_assert_config_admin(text,uuid)',
    'approval__internal_normalize_blueprint(jsonb)',
    'approval__internal_validate_json_logic(jsonb,integer)',
    'approval__internal_eval_json_logic_value(jsonb,jsonb,integer)',
    'approval__internal_eval_run_if(jsonb,jsonb)',
    'approval__internal_validate_workflow_nodes(uuid,jsonb,boolean)',
    'approval__internal_resolve_node_assignees(jsonb,text,uuid,text)',
    'approval__internal_build_request_ctx(approval_requests)',
    'approval__internal_request_json(approval_requests)',
    'approval__internal_can_view_request(uuid,approval_requests)',
    'approval__internal_notify_users(uuid,uuid,uuid[],text,text,text,uuid)',
    'approval__internal_advance_request(uuid,integer,integer,uuid)',
    'approval__internal_dynamic_inbox_rows(uuid,uuid,text,text,text)'
  ]
  loop
    select p.prosecdef
      into v_secdef
      from pg_catalog.pg_proc p
     where p.oid = ('public.' || v_fn)::regprocedure;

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
      raise exception 'APPROVAL_PHASE2_INTERNAL_GRANT_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;

  foreach v_fn in array array[
    'approval_get_actor_access_v1(text,uuid)',
    'approval_list_templates_v1(text,uuid,boolean)',
    'approval_admin_list_versions_v1(text,uuid,uuid)',
    'approval_admin_upsert_draft_version_v1(text,uuid,uuid,uuid,text,jsonb)',
    'approval_admin_publish_version_v1(text,uuid,uuid)',
    'approval_admin_dry_run_version_v1(text,uuid,uuid,jsonb)',
    'approval_admin_list_assignee_directory_v1(text,uuid)',
    'approval_create_or_update_request_v1(text,uuid,uuid,integer,text,text,text,uuid,numeric,text,jsonb,text)',
    'approval_submit_request_v1(text,uuid,uuid,integer,text)',
    'approval_withdraw_request_v1(text,uuid,uuid,integer,text)',
    'approval_get_request_detail_v1(text,uuid,uuid)',
    'approval_decide_task_v1(text,uuid,uuid,uuid,integer,text,text,text,jsonb)',
    'approval_add_comment_v1(text,uuid,uuid,text)',
    'approval_register_attachment_v1(text,uuid,uuid,uuid,text,text,text,text,integer,text)',
    'approval_get_attachment_meta_v1(text,uuid,uuid)',
    'approval_delete_attachment_v1(text,uuid,uuid)',
    'approval_list_delegations_v1(text,uuid,boolean)',
    'approval_upsert_delegation_v1(text,uuid,uuid,text,date,date,text,text)',
    'approval_list_notifications_v1(text,uuid,integer)',
    'approval_mark_notifications_read_v1(text,uuid,uuid,boolean)',
    'approval_resolve_push_targets_internal_v1(uuid[])',
    'approval_hub_list_inbox_v1(text,uuid,text,text,text,text,integer,integer)',
    'approval_hub_get_counts_v1(text,uuid)'
  ]
  loop
    select p.prosecdef
      into v_secdef
      from pg_catalog.pg_proc p
     where p.oid = ('public.' || v_fn)::regprocedure;

    if not coalesce(v_secdef, false) then
      raise exception 'APPROVAL_PHASE2_RPC_SECDEF_POSTCHECK_FAILED: %', v_fn;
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
      raise exception 'APPROVAL_PHASE2_RPC_ACL_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;

  if (
    select pg_catalog.count(*)::integer
      from public.approval_templates t
      join public.approval_workflow_versions v
        on v.template_id = t.template_id
       and v.status = 'PUBLISHED'
     where t.code in ('PROCUREMENT_EXPENSE', 'STAFF_SALARY_ADVANCE')
  ) <> 2 then
    raise exception 'APPROVAL_PHASE2_SEED_POSTCHECK_FAILED';
  end if;
end;
$postcheck$;

commit;
