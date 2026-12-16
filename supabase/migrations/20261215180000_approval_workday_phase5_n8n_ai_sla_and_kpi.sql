-- =============================================================================
-- Migration #355: Approval Hub & Workday Phase 5 — n8n AI Outbox, SLA Escalation & Recruiter Payroll KPI Snapshots
-- Tables (Group B, FORCE RLS, 0 client policies):
--   - public.approval_ai_outbox
--   - public.recruiter_payroll_kpi_snapshots
-- Altered Tables:
--   - public.approval_tasks (+ due_at, sla_escalated_at, ai_precheck_status, ai_precheck_result_json)
--   - public.approval_events (+ AI_PRECHECK_COMPLETED, SLA_ESCALATED)
--   - public.approval_notifications (+ SLA_OVERDUE)
-- Updated RPCs:
--   - public.workday_payroll_publish_batch_v1 (propagates is_stale=true to open recon items AND recruiter_payroll_kpi_snapshots)
--   - public.approval_get_request_detail_v1 (projects due_at, sla_escalated_at, ai_precheck_status, ai_precheck_result_json on tasks)
-- New Service-Role RPCs:
--   - public.approval_enqueue_ai_outbox_v1
--   - public.approval_list_ai_outbox_v1
--   - public.approval_update_ai_outbox_status_v1
--   - public.approval_record_ai_precheck_result_v1
--   - public.workday_payroll_record_ai_match_suggestion_v1
--   - public.approval_scan_sla_escalations_v1
--   - public.workday_payroll_compute_kpi_snapshots_v1
--   - public.workday_payroll_list_kpi_snapshots_v1
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Schema Alterations & Group B Tables (FORCE RLS, 0 client policies)
-- -----------------------------------------------------------------------------
alter table public.approval_tasks
  add column if not exists due_at timestamptz null,
  add column if not exists sla_escalated_at timestamptz null,
  add column if not exists ai_precheck_status text null,
  add column if not exists ai_precheck_result_json jsonb null;

alter table public.approval_tasks
  drop constraint if exists approval_tasks_ai_precheck_status_chk;
alter table public.approval_tasks
  add constraint approval_tasks_ai_precheck_status_chk
  check (ai_precheck_status is null or ai_precheck_status in ('PASS', 'WARNING', 'HIGH_RISK'));

create index if not exists approval_tasks_sla_overdue_idx
  on public.approval_tasks (due_at asc, task_id asc)
  where status = 'PENDING' and due_at is not null and sla_escalated_at is null;

alter table public.approval_events
  drop constraint if exists approval_events_type_chk;
alter table public.approval_events
  add constraint approval_events_type_chk
  check (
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
      'COMPLETED',
      'AI_PRECHECK_COMPLETED',
      'SLA_ESCALATED'
    )
  );

alter table public.approval_notifications
  drop constraint if exists approval_notifications_type_chk;
alter table public.approval_notifications
  add constraint approval_notifications_type_chk
  check (
    notification_type in (
      'TASK_ASSIGNED',
      'CHANGES_REQUESTED',
      'APPROVED',
      'REJECTED',
      'COMPLETED',
      'DISBURSED',
      'COMMENT_ADDED',
      'SUPPLEMENT_CREATED',
      'SLA_OVERDUE'
    )
  );

create table if not exists public.approval_ai_outbox (
  outbox_id uuid primary key default gen_random_uuid(),
  outbox_kind text not null
    constraint approval_ai_outbox_kind_chk check (outbox_kind in ('AI_PRECHECK', 'AI_MATCH_RESOLVER')),
  request_id uuid null
    references public.approval_requests(request_id) on delete cascade,
  task_id uuid null
    references public.approval_tasks(task_id) on delete cascade,
  row_id uuid null
    references public.payroll_import_rows(row_id) on delete cascade,
  idempotency_key text not null unique
    constraint approval_ai_outbox_idem_chk check (pg_catalog.length(pg_catalog.btrim(idempotency_key)) between 1 and 255),
  status text not null default 'PENDING'
    constraint approval_ai_outbox_status_chk
    check (status in ('PENDING', 'DISPATCHED', 'COMPLETED', 'FAILED', 'TIMED_OUT')),
  payload_json jsonb not null default '{}'::jsonb,
  response_json jsonb null,
  attempt_count integer not null default 0
    constraint approval_ai_outbox_attempts_chk check (attempt_count >= 0),
  last_error text null,
  dispatched_at timestamptz null,
  completed_at timestamptz null,
  created_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint approval_ai_outbox_target_chk check (
    (outbox_kind = 'AI_PRECHECK' and request_id is not null)
    or (outbox_kind = 'AI_MATCH_RESOLVER' and row_id is not null)
  )
);

drop trigger if exists approval_ai_outbox_set_updated_at on public.approval_ai_outbox;
create trigger approval_ai_outbox_set_updated_at
  before update on public.approval_ai_outbox
  for each row execute function public.set_updated_at();

create index if not exists approval_ai_outbox_status_created_idx
  on public.approval_ai_outbox (status, created_at asc, outbox_id asc);

create index if not exists approval_ai_outbox_req_idx
  on public.approval_ai_outbox (request_id, created_at desc)
  where request_id is not null;

create index if not exists approval_ai_outbox_row_idx
  on public.approval_ai_outbox (row_id, created_at desc)
  where row_id is not null;

alter table public.approval_ai_outbox enable row level security;
alter table public.approval_ai_outbox force row level security;
revoke all on table public.approval_ai_outbox from public, anon, authenticated, service_role;

create table if not exists public.recruiter_payroll_kpi_snapshots (
  snapshot_id uuid primary key default gen_random_uuid(),
  period_id uuid not null
    references public.workday_recon_periods(period_id) on delete cascade,
  project_id text not null
    references public.direct_entry_projects(project_id) on delete restrict,
  recruiter_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  recruiter_pool_code text null
    constraint recruiter_payroll_kpi_pool_chk
    check (recruiter_pool_code is null or recruiter_pool_code = 'SYSTEM_POOL'),
  department_id uuid null
    references public.organization_departments(department_id) on delete restrict,
  policy_id uuid null
    references public.workday_recon_policies(policy_id) on delete restrict,
  policy_version integer null,
  total_payroll_rows integer not null default 0,
  eligible_worker_count integer not null default 0,
  ineligible_worker_count integer not null default 0,
  unmatched_row_count integer not null default 0,
  total_workdays_sum numeric(12, 2) not null default 0,
  eligible_workdays_sum numeric(12, 2) not null default 0,
  total_hours_sum numeric(12, 2) not null default 0,
  is_stale boolean not null default false,
  computed_by_app_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  computed_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint recruiter_payroll_kpi_bucket_chk check (
    (recruiter_app_user_id is not null and recruiter_pool_code is null)
    or (recruiter_app_user_id is null and recruiter_pool_code = 'SYSTEM_POOL')
  )
);

create unique index if not exists recruiter_payroll_kpi_bucket_uidx
  on public.recruiter_payroll_kpi_snapshots (
    period_id,
    project_id,
    coalesce(recruiter_app_user_id, '00000000-0000-0000-0000-000000000000'::uuid),
    coalesce(recruiter_pool_code, '')
  );

create index if not exists recruiter_payroll_kpi_period_proj_idx
  on public.recruiter_payroll_kpi_snapshots (period_id, project_id, computed_at desc);

alter table public.recruiter_payroll_kpi_snapshots enable row level security;
alter table public.recruiter_payroll_kpi_snapshots force row level security;
revoke all on table public.recruiter_payroll_kpi_snapshots from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Internal Helpers (0 EXECUTE grants)
-- -----------------------------------------------------------------------------
create or replace function public.approval__internal_ai_outbox_json(
  p_row public.approval_ai_outbox
)
returns jsonb
language sql
immutable
set search_path = pg_catalog, public
as $function$
  select pg_catalog.jsonb_build_object(
    'outbox_id', p_row.outbox_id,
    'outbox_kind', p_row.outbox_kind,
    'request_id', p_row.request_id,
    'task_id', p_row.task_id,
    'row_id', p_row.row_id,
    'idempotency_key', p_row.idempotency_key,
    'status', p_row.status,
    'payload_json', p_row.payload_json,
    'response_json', p_row.response_json,
    'attempt_count', p_row.attempt_count,
    'last_error', p_row.last_error,
    'dispatched_at', public.project_hub__internal_iso_utc(p_row.dispatched_at),
    'completed_at', public.project_hub__internal_iso_utc(p_row.completed_at),
    'created_by_app_user_id', p_row.created_by_app_user_id,
    'created_at', public.project_hub__internal_iso_utc(p_row.created_at),
    'updated_at', public.project_hub__internal_iso_utc(p_row.updated_at)
  );
$function$;

revoke all on function public.approval__internal_ai_outbox_json(public.approval_ai_outbox)
  from public, anon, authenticated, service_role;

create or replace function public.workday_payroll__internal_eval_kpi_rules(
  p_rules jsonb,
  p_total_workdays numeric,
  p_hc_workdays numeric,
  p_cn_workdays numeric,
  p_holiday_workdays numeric,
  p_prev_month_workdays numeric,
  p_total_hours numeric
)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog, public
as $function$
declare
  v_rule jsonb;
  v_metric text;
  v_op text;
  v_threshold numeric;
  v_val numeric;
  v_ok boolean;
begin
  if p_rules is null or pg_catalog.jsonb_typeof(p_rules) <> 'array' or pg_catalog.jsonb_array_length(p_rules) = 0 then
    return coalesce(p_total_workdays, 0) > 0;
  end if;

  for v_rule in select value from pg_catalog.jsonb_array_elements(p_rules)
  loop
    v_metric := coalesce(v_rule->>'metric', '');
    v_op := coalesce(v_rule->>'operator', '');
    v_threshold := coalesce((v_rule->>'threshold')::numeric, 0);

    v_val := case v_metric
      when 'total_workdays' then coalesce(p_total_workdays, 0)
      when 'hc_workdays' then coalesce(p_hc_workdays, 0)
      when 'cn_workdays' then coalesce(p_cn_workdays, 0)
      when 'holiday_workdays' then coalesce(p_holiday_workdays, 0)
      when 'prev_month_workdays' then coalesce(p_prev_month_workdays, 0)
      when 'total_hours' then coalesce(p_total_hours, 0)
      else 0
    end;

    v_ok := case v_op
      when '>' then v_val > v_threshold
      when '>=' then v_val >= v_threshold
      when '<' then v_val < v_threshold
      when '<=' then v_val <= v_threshold
      else false
    end;

    if not coalesce(v_ok, false) then
      return false;
    end if;
  end loop;

  return true;
end;
$function$;

revoke all on function public.workday_payroll__internal_eval_kpi_rules(jsonb, numeric, numeric, numeric, numeric, numeric, numeric)
  from public, anon, authenticated, service_role;

create or replace function public.workday_payroll__internal_kpi_snapshot_json(
  p_row public.recruiter_payroll_kpi_snapshots,
  p_project_name text,
  p_recruiter_name text,
  p_department_name text
)
returns jsonb
language sql
immutable
set search_path = pg_catalog, public
as $function$
  select pg_catalog.jsonb_build_object(
    'snapshot_id', p_row.snapshot_id,
    'period_id', p_row.period_id,
    'project_id', p_row.project_id,
    'project_name', p_project_name,
    'recruiter_app_user_id', p_row.recruiter_app_user_id,
    'recruiter_name', coalesce(p_recruiter_name, case when p_row.recruiter_pool_code = 'SYSTEM_POOL' then 'SYSTEM_POOL' else null end),
    'recruiter_pool_code', p_row.recruiter_pool_code,
    'department_id', p_row.department_id,
    'department_name', p_department_name,
    'policy_id', p_row.policy_id,
    'policy_version', p_row.policy_version,
    'total_payroll_rows', p_row.total_payroll_rows,
    'eligible_worker_count', p_row.eligible_worker_count,
    'ineligible_worker_count', p_row.ineligible_worker_count,
    'unmatched_row_count', p_row.unmatched_row_count,
    'total_workdays_sum', p_row.total_workdays_sum,
    'eligible_workdays_sum', p_row.eligible_workdays_sum,
    'total_hours_sum', p_row.total_hours_sum,
    'is_stale', p_row.is_stale,
    'computed_by_app_user_id', p_row.computed_by_app_user_id,
    'computed_at', public.project_hub__internal_iso_utc(p_row.computed_at)
  );
$function$;

revoke all on function public.workday_payroll__internal_kpi_snapshot_json(public.recruiter_payroll_kpi_snapshots, text, text, text)
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Batch Publish Stale Propagation (KPI-04) + Request Detail Task AI/SLA Fields
-- -----------------------------------------------------------------------------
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

  update public.recruiter_payroll_kpi_snapshots ks
     set is_stale = true
   where ks.period_id = v_batch.period_id
     and ks.is_stale = false;
  get diagnostics v_stale_kpi = row_count;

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
    'stale_item_count', coalesce(v_stale_items, 0),
    'stale_kpi_snapshot_count', coalesce(v_stale_kpi, 0)
  );
end;
$function$;

revoke all on function public.workday_payroll_publish_batch_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_publish_batch_v1(text, uuid, uuid)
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
        'due_at', public.project_hub__internal_iso_utc(tk.due_at),
        'sla_escalated_at', public.project_hub__internal_iso_utc(tk.sla_escalated_at),
        'ai_precheck_status', tk.ai_precheck_status,
        'ai_precheck_result_json', tk.ai_precheck_result_json,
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
      v_allowed_actions := pg_catalog.array_cat(v_allowed_actions, array['EDIT', 'SUBMIT']);
    end if;
    if v_req.status in ('DRAFT', 'IN_PROGRESS', 'CHANGES_REQUESTED') then
      v_allowed_actions := pg_catalog.array_append(v_allowed_actions, 'WITHDRAW');
    end if;
  end if;

  if v_my_task is not null then
    if v_my_task_type in ('APPROVAL', 'REVIEW') then
      v_allowed_actions := pg_catalog.array_cat(v_allowed_actions, array['APPROVE', 'REQUEST_CHANGES', 'REJECT']);
    elsif v_my_task_type = 'ACTION_DISBURSE' then
      v_allowed_actions := pg_catalog.array_cat(v_allowed_actions, array['DISBURSE', 'REQUEST_CHANGES', 'REJECT']);
    elsif v_my_task_type = 'ACTION_SUBMIT_EVIDENCE' then
      v_allowed_actions := pg_catalog.array_append(v_allowed_actions, 'SUBMIT_EVIDENCE');
    end if;
  end if;
  v_allowed_actions := pg_catalog.array_append(v_allowed_actions, 'COMMENT');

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

-- -----------------------------------------------------------------------------
-- 4. Phase 5 Service-Role RPCs (SECURITY DEFINER, REVOKE ALL, GRANT TO service_role)
-- -----------------------------------------------------------------------------
create or replace function public.approval_enqueue_ai_outbox_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_outbox_kind text,
  p_request_id uuid default null,
  p_task_id uuid default null,
  p_row_id uuid default null,
  p_payload_json jsonb default '{}'::jsonb,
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
  v_access jsonb;
  v_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_outbox_kind, '')));
  v_req public.approval_requests%rowtype;
  v_task public.approval_tasks%rowtype;
  v_row public.payroll_import_rows%rowtype;
  v_req_id uuid := p_request_id;
  v_task_id uuid := p_task_id;
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_existing public.approval_ai_outbox%rowtype;
  v_ai_ctx jsonb := '{}'::jsonb;
  v_recon_summary jsonb := '[]'::jsonb;
  v_candidates jsonb := '[]'::jsonb;
  v_out public.approval_ai_outbox%rowtype;
  v_scope jsonb;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);
  v_access := public.approval__internal_actor_access(v_user.app_user_id);

  if v_kind not in ('AI_PRECHECK', 'AI_MATCH_RESOLVER') then
    raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
  end if;

  if p_payload_json is not null and pg_catalog.jsonb_typeof(p_payload_json) <> 'object' then
    raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_idem is not null then
    select o.*
      into v_existing
      from public.approval_ai_outbox o
     where o.idempotency_key = v_idem;

    if found then
      if v_existing.outbox_kind <> v_kind then
        raise exception 'APPROVAL_IDEMPOTENCY_CONFLICT' using errcode = '22023';
      end if;
      if v_existing.request_id is not null then
        select r.* into v_req from public.approval_requests r where r.request_id = v_existing.request_id;
        if found and not public.approval__internal_can_view_request(v_user.app_user_id, v_req) then
          raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
        end if;
      end if;
      return pg_catalog.jsonb_build_object(
        'outbox', public.approval__internal_ai_outbox_json(v_existing),
        'replayed', true
      );
    end if;
  end if;

  if v_kind = 'AI_PRECHECK' then
    if v_task_id is not null then
      select tk.*
        into v_task
        from public.approval_tasks tk
       where tk.task_id = v_task_id;
      if not found then
        raise exception 'APPROVAL_TASK_NOT_FOUND' using errcode = '22023';
      end if;
      if v_req_id is null then
        v_req_id := v_task.request_id;
      elsif v_req_id <> v_task.request_id then
        raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
      end if;
    end if;

    if v_req_id is null then
      raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
    end if;

    select r.*
      into v_req
      from public.approval_requests r
     where r.request_id = v_req_id;
    if not found then
      raise exception 'APPROVAL_REQUEST_NOT_FOUND' using errcode = '22023';
    end if;

    if not public.approval__internal_can_view_request(v_user.app_user_id, v_req) then
      raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
    end if;

    if v_task_id is null then
      select tk.*
        into v_task
        from public.approval_tasks tk
       where tk.request_id = v_req.request_id
         and tk.node_type = 'AI_PRECHECK'
       order by tk.iteration_number desc, tk.node_position asc, tk.created_at desc
       limit 1;
      v_task_id := v_task.task_id;
    elsif v_task.node_type <> 'AI_PRECHECK' then
      raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
    end if;

    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'item_id', wi.item_id,
          'worker_id', wi.worker_id,
          'reason_code', wi.reason_code,
          'reason_text', wi.reason_text,
          'decision_code', wi.decision_code,
          'compensation_amount_vnd', wi.compensation_amount_vnd,
          'is_stale', wi.is_stale
        )
        order by wi.created_at asc
      ),
      '[]'::jsonb
    )
      into v_recon_summary
      from public.workday_recon_items wi
     where wi.request_id = v_req.request_id;

    v_ai_ctx := pg_catalog.jsonb_build_object(
      'request_id', v_req.request_id,
      'request_code', v_req.request_code,
      'template_code', v_req.template_code,
      'title', v_req.title,
      'summary', v_req.summary,
      'description', v_req.summary,
      'project_id', v_req.project_id,
      'amount_vnd', v_req.amount_vnd,
      'compensation_amount_vnd', coalesce(v_req.compensation_amount_vnd, 0),
      'form_data', coalesce(v_req.form_data_json, '{}'::jsonb),
      'recon_items_summary', v_recon_summary,
      'task_id', v_task_id
    );
  else
    if p_row_id is null then
      raise exception 'WORKDAY_ROW_NOT_FOUND' using errcode = '22023';
    end if;

    select r.*
      into v_row
      from public.payroll_import_rows r
     where r.row_id = p_row_id;
    if not found then
      raise exception 'WORKDAY_ROW_NOT_FOUND' using errcode = '22023';
    end if;

    v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    if not coalesce((v_scope->>'can_manage_payroll')::boolean, false) then
      raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
    end if;

    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'worker_id', wp.worker_id,
          'worker_code', wp.worker_code,
          'display_name', wp.display_name,
          'identity_status', wp.identity_status
        )
        order by wp.display_name asc, wp.worker_code asc
      ),
      '[]'::jsonb
    )
      into v_candidates
      from public.worker_profiles wp
     where wp.merged_into_worker_id is null
       and exists (
         select 1
           from public.direct_entries e
          where e.worker_id = wp.worker_id
            and e.deleted_at is null
            and e.loan_rejected_at is null
            and (v_row.project_id is null or e.project_id = v_row.project_id)
       );

    v_ai_ctx := pg_catalog.jsonb_build_object(
      'row_id', v_row.row_id,
      'batch_id', v_row.batch_id,
      'period_id', v_row.period_id,
      'project_id', v_row.project_id,
      'worker_name_raw', v_row.worker_name_raw,
      'factory_worker_code_raw', v_row.factory_worker_code_raw,
      'join_date', v_row.join_date::text,
      'leave_date', v_row.leave_date::text,
      'total_workdays', v_row.total_workdays,
      'match_tier', v_row.match_tier,
      'candidate_profiles', v_candidates
    );
  end if;

  if v_idem is null then
    v_idem := v_kind || ':' || coalesce(v_task_id::text, p_row_id::text, v_req_id::text) || ':' || gen_random_uuid()::text;
  end if;

  insert into public.approval_ai_outbox (
    outbox_kind,
    request_id,
    task_id,
    row_id,
    idempotency_key,
    status,
    payload_json,
    created_by_app_user_id
  )
  values (
    v_kind,
    v_req_id,
    v_task_id,
    p_row_id,
    v_idem,
    'PENDING',
    v_ai_ctx || coalesce(p_payload_json, '{}'::jsonb),
    v_user.app_user_id
  )
  returning * into v_out;

  return pg_catalog.jsonb_build_object(
    'outbox', public.approval__internal_ai_outbox_json(v_out),
    'replayed', false
  );
end;
$function$;

revoke all on function public.approval_enqueue_ai_outbox_v1(text, uuid, text, uuid, uuid, uuid, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_enqueue_ai_outbox_v1(text, uuid, text, uuid, uuid, uuid, jsonb, text)
  to service_role;

create or replace function public.approval_list_ai_outbox_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_request_id uuid default null,
  p_row_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_access jsonb;
  v_req public.approval_requests%rowtype;
  v_row public.payroll_import_rows%rowtype;
  v_scope jsonb;
  v_can_all boolean := false;
  v_allowed text[] := array[]::text[];
  v_items jsonb := '[]'::jsonb;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);
  v_access := public.approval__internal_actor_access(v_user.app_user_id);

  if p_request_id is not null then
    select r.* into v_req from public.approval_requests r where r.request_id = p_request_id;
    if not found then
      raise exception 'APPROVAL_REQUEST_NOT_FOUND' using errcode = '22023';
    end if;
    if not public.approval__internal_can_view_request(v_user.app_user_id, v_req) then
      raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
    end if;
  elsif p_row_id is not null then
    select r.* into v_row from public.payroll_import_rows r where r.row_id = p_row_id;
    if not found then
      raise exception 'WORKDAY_ROW_NOT_FOUND' using errcode = '22023';
    end if;
    v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
    v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);
    if not v_can_all and (v_row.project_id is null or not (v_row.project_id = any(v_allowed))) then
      raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
    end if;
  else
    if not (
      coalesce((v_access->>'is_full_admin')::boolean, false)
      or coalesce((v_access->>'is_config_admin')::boolean, false)
      or coalesce((v_access->>'is_finance_reviewer')::boolean, false)
      or coalesce((v_access->>'is_auditor')::boolean, false)
    ) then
      raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
    end if;
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(public.approval__internal_ai_outbox_json(x) order by x.created_at desc, x.outbox_id desc),
    '[]'::jsonb
  )
    into v_items
    from (
      select o.*
        from public.approval_ai_outbox o
       where (p_request_id is null or o.request_id = p_request_id)
         and (p_row_id is null or o.row_id = p_row_id)
       order by o.created_at desc, o.outbox_id desc
       limit 50
    ) x;

  return pg_catalog.jsonb_build_object('items', v_items);
end;
$function$;

revoke all on function public.approval_list_ai_outbox_v1(text, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_list_ai_outbox_v1(text, uuid, uuid, uuid)
  to service_role;

create or replace function public.approval_update_ai_outbox_status_v1(
  p_outbox_id uuid,
  p_status text,
  p_response_json jsonb default null,
  p_last_error text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, '')));
  v_out public.approval_ai_outbox%rowtype;
begin
  if p_outbox_id is null or v_status not in ('PENDING', 'DISPATCHED', 'COMPLETED', 'FAILED', 'TIMED_OUT') then
    raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
  end if;

  select o.*
    into v_out
    from public.approval_ai_outbox o
   where o.outbox_id = p_outbox_id
   for update;

  if not found then
    raise exception 'APPROVAL_OUTBOX_NOT_FOUND' using errcode = '22023';
  end if;

  update public.approval_ai_outbox
     set status = v_status,
         attempt_count = case
           when v_status = 'DISPATCHED' then attempt_count + 1
           when v_status in ('FAILED', 'TIMED_OUT') and attempt_count = 0 then 1
           else attempt_count
         end,
         dispatched_at = case when v_status = 'DISPATCHED' then v_now else dispatched_at end,
         completed_at = case when v_status in ('COMPLETED', 'FAILED', 'TIMED_OUT') then v_now else completed_at end,
         response_json = coalesce(p_response_json, response_json),
         last_error = case
           when v_status = 'COMPLETED' then null
           when p_last_error is not null then pg_catalog.left(pg_catalog.btrim(p_last_error), 2000)
           else last_error
         end,
         updated_at = v_now
   where outbox_id = v_out.outbox_id
   returning * into v_out;

  return pg_catalog.jsonb_build_object(
    'outbox', public.approval__internal_ai_outbox_json(v_out)
  );
end;
$function$;

revoke all on function public.approval_update_ai_outbox_status_v1(uuid, text, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_update_ai_outbox_status_v1(uuid, text, jsonb, text)
  to service_role;

create or replace function public.approval_record_ai_precheck_result_v1(
  p_task_id uuid,
  p_verdict text,
  p_summary text,
  p_findings_json jsonb default '[]'::jsonb,
  p_partner_message_draft text default null,
  p_raw_metadata jsonb default '{}'::jsonb,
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
  v_verdict text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_verdict, '')));
  v_summary text := pg_catalog.btrim(coalesce(p_summary, ''));
  v_draft text := nullif(pg_catalog.btrim(coalesce(p_partner_message_draft, '')), '');
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_task public.approval_tasks%rowtype;
  v_ev public.approval_events%rowtype;
  v_result jsonb;
  v_outbox_count integer := 0;
begin
  if p_task_id is null
     or v_verdict not in ('PASS', 'WARNING', 'HIGH_RISK')
     or pg_catalog.length(v_summary) not between 1 and 4000
     or (p_findings_json is not null and pg_catalog.jsonb_typeof(p_findings_json) <> 'array')
     or (p_raw_metadata is not null and pg_catalog.jsonb_typeof(p_raw_metadata) <> 'object') then
    raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
  end if;

  select tk.*
    into v_task
    from public.approval_tasks tk
   where tk.task_id = p_task_id
   for update;

  if not found then
    raise exception 'APPROVAL_TASK_NOT_FOUND' using errcode = '22023';
  end if;
  if v_task.node_type <> 'AI_PRECHECK' then
    raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_idem is not null then
    select ev.*
      into v_ev
      from public.approval_events ev
     where ev.request_id = v_task.request_id
       and ev.task_id = v_task.task_id
       and ev.event_type = 'AI_PRECHECK_COMPLETED'
       and ev.idempotency_key = v_idem
     order by ev.created_at desc
     limit 1;

    if found then
      return pg_catalog.jsonb_build_object(
        'task', pg_catalog.jsonb_build_object(
          'task_id', v_task.task_id,
          'request_id', v_task.request_id,
          'status', v_task.status,
          'ai_precheck_status', v_task.ai_precheck_status,
          'ai_precheck_result_json', v_task.ai_precheck_result_json,
          'decided_at', public.project_hub__internal_iso_utc(v_task.decided_at)
        ),
        'event_id', v_ev.event_id,
        'outbox_updated_count', 0,
        'replayed', true
      );
    end if;
  end if;

  v_result := pg_catalog.jsonb_build_object(
    'verdict', v_verdict,
    'summary', v_summary,
    'findings', coalesce(p_findings_json, '[]'::jsonb),
    'partner_message_draft', v_draft,
    'raw_metadata', coalesce(p_raw_metadata, '{}'::jsonb),
    'recorded_at', public.project_hub__internal_iso_utc(v_now)
  );

  update public.approval_tasks
     set status = 'APPROVED',
         ai_precheck_status = v_verdict,
         ai_precheck_result_json = v_result,
         decision_comment = v_summary,
         decision_payload_json = v_result,
         decided_at = v_now,
         updated_at = v_now
   where task_id = v_task.task_id
   returning * into v_task;

  insert into public.approval_events (
    request_id,
    iteration_number,
    task_id,
    event_type,
    actor_app_user_id,
    node_key,
    comment_text,
    payload_json,
    idempotency_key
  )
  values (
    v_task.request_id,
    v_task.iteration_number,
    v_task.task_id,
    'AI_PRECHECK_COMPLETED',
    null,
    v_task.node_key,
    v_summary,
    v_result,
    v_idem
  )
  returning * into v_ev;

  update public.approval_ai_outbox o
     set status = 'COMPLETED',
         response_json = v_result,
         completed_at = v_now,
         last_error = null,
         updated_at = v_now
   where o.task_id = v_task.task_id
     and o.outbox_kind = 'AI_PRECHECK'
     and o.status in ('PENDING', 'DISPATCHED');
  get diagnostics v_outbox_count = row_count;

  return pg_catalog.jsonb_build_object(
    'task', pg_catalog.jsonb_build_object(
      'task_id', v_task.task_id,
      'request_id', v_task.request_id,
      'status', v_task.status,
      'ai_precheck_status', v_task.ai_precheck_status,
      'ai_precheck_result_json', v_task.ai_precheck_result_json,
      'decided_at', public.project_hub__internal_iso_utc(v_task.decided_at)
    ),
    'event_id', v_ev.event_id,
    'outbox_updated_count', coalesce(v_outbox_count, 0),
    'replayed', false
  );
end;
$function$;

revoke all on function public.approval_record_ai_precheck_result_v1(uuid, text, text, jsonb, text, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_record_ai_precheck_result_v1(uuid, text, text, jsonb, text, jsonb, text)
  to service_role;

create or replace function public.workday_payroll_record_ai_match_suggestion_v1(
  p_row_id uuid,
  p_candidates_json jsonb,
  p_summary text default null,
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
  v_row public.payroll_import_rows%rowtype;
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_summary text := nullif(pg_catalog.btrim(coalesce(p_summary, '')), '');
  v_outbox_count integer := 0;
  v_resp jsonb;
begin
  if p_row_id is null
     or p_candidates_json is null
     or pg_catalog.jsonb_typeof(p_candidates_json) <> 'array' then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select r.*
    into v_row
    from public.payroll_import_rows r
   where r.row_id = p_row_id
   for update;

  if not found then
    raise exception 'WORKDAY_ROW_NOT_FOUND' using errcode = '22023';
  end if;

  if v_idem is not null and exists (
    select 1
      from public.approval_ai_outbox o
     where o.row_id = v_row.row_id
       and o.outbox_kind = 'AI_MATCH_RESOLVER'
       and o.idempotency_key = v_idem
       and o.status = 'COMPLETED'
  ) then
    return pg_catalog.jsonb_build_object(
      'row', pg_catalog.jsonb_build_object(
        'row_id', v_row.row_id,
        'match_tier', v_row.match_tier,
        'resolved_worker_id', v_row.resolved_worker_id,
        'ai_match_candidates', v_row.ai_match_candidates,
        'updated_at', public.project_hub__internal_iso_utc(v_row.updated_at)
      ),
      'applied', false,
      'skipped_reason', null,
      'outbox_updated_count', 0,
      'replayed', true
    );
  end if;

  v_resp := pg_catalog.jsonb_build_object(
    'summary', v_summary,
    'candidate_count', pg_catalog.jsonb_array_length(p_candidates_json),
    'recorded_at', public.project_hub__internal_iso_utc(v_now)
  );

  if v_row.match_tier in ('CONFIRMED_MANUAL', 'AUTO_DETERMINISTIC') then
    update public.approval_ai_outbox o
       set status = 'COMPLETED',
           response_json = v_resp || pg_catalog.jsonb_build_object('skipped_reason', 'ALREADY_MATCHED'),
           completed_at = v_now,
           last_error = null,
           updated_at = v_now
     where o.row_id = v_row.row_id
       and o.outbox_kind = 'AI_MATCH_RESOLVER'
       and o.status in ('PENDING', 'DISPATCHED');
    get diagnostics v_outbox_count = row_count;

    return pg_catalog.jsonb_build_object(
      'row', pg_catalog.jsonb_build_object(
        'row_id', v_row.row_id,
        'match_tier', v_row.match_tier,
        'resolved_worker_id', v_row.resolved_worker_id,
        'ai_match_candidates', v_row.ai_match_candidates,
        'updated_at', public.project_hub__internal_iso_utc(v_row.updated_at)
      ),
      'applied', false,
      'skipped_reason', 'ALREADY_MATCHED',
      'outbox_updated_count', coalesce(v_outbox_count, 0),
      'replayed', false
    );
  end if;

  update public.payroll_import_rows
     set match_tier = 'AI_SUGGESTED',
         ai_match_candidates = p_candidates_json,
         updated_at = v_now
   where row_id = v_row.row_id
   returning * into v_row;

  perform public.workday_payroll__internal_recompute_batch_state(v_row.batch_id);

  update public.approval_ai_outbox o
     set status = 'COMPLETED',
         response_json = v_resp,
         completed_at = v_now,
         last_error = null,
         updated_at = v_now
   where o.row_id = v_row.row_id
     and o.outbox_kind = 'AI_MATCH_RESOLVER'
     and o.status in ('PENDING', 'DISPATCHED');
  get diagnostics v_outbox_count = row_count;

  return pg_catalog.jsonb_build_object(
    'row', pg_catalog.jsonb_build_object(
      'row_id', v_row.row_id,
      'match_tier', v_row.match_tier,
      'resolved_worker_id', v_row.resolved_worker_id,
      'ai_match_candidates', v_row.ai_match_candidates,
      'updated_at', public.project_hub__internal_iso_utc(v_row.updated_at)
    ),
    'applied', true,
    'skipped_reason', null,
    'outbox_updated_count', coalesce(v_outbox_count, 0),
    'replayed', false
  );
end;
$function$;

revoke all on function public.workday_payroll_record_ai_match_suggestion_v1(uuid, jsonb, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_record_ai_match_suggestion_v1(uuid, jsonb, text, text)
  to service_role;

create or replace function public.approval_scan_sla_escalations_v1(
  p_limit integer default 100
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_limit integer := greatest(1, least(coalesce(p_limit, 100), 500));
  v_rec record;
  v_scanned integer := 0;
  v_escalated integer := 0;
  v_tasks jsonb := '[]'::jsonb;
  v_assignees uuid[];
begin
  for v_rec in
    select tk.task_id,
           tk.request_id,
           tk.iteration_number,
           tk.node_key,
           tk.node_title,
           tk.due_at,
           tk.assignee_app_user_id,
           req.request_code,
           req.title as request_title,
           tpl.code as source_module
      from public.approval_tasks tk
      join public.approval_requests req
        on req.request_id = tk.request_id
      join public.approval_templates tpl
        on tpl.template_id = req.template_id
     where tk.status = 'PENDING'
       and tk.due_at is not null
       and tk.due_at < v_now
       and tk.sla_escalated_at is null
       and req.status = 'IN_PROGRESS'
     order by tk.due_at asc, tk.task_id asc
     limit v_limit
     for update of tk skip locked
  loop
    v_scanned := v_scanned + 1;

    update public.approval_tasks
       set sla_escalated_at = v_now,
           updated_at = v_now
     where task_id = v_rec.task_id;

    insert into public.approval_events (
      request_id,
      iteration_number,
      task_id,
      event_type,
      actor_app_user_id,
      node_key,
      comment_text,
      payload_json
    )
    values (
      v_rec.request_id,
      v_rec.iteration_number,
      v_rec.task_id,
      'SLA_ESCALATED',
      null,
      v_rec.node_key,
      'Qua han SLA xu ly buoc ' || v_rec.node_title,
      pg_catalog.jsonb_build_object(
        'due_at', public.project_hub__internal_iso_utc(v_rec.due_at),
        'escalated_at', public.project_hub__internal_iso_utc(v_now),
        'assignee_app_user_id', v_rec.assignee_app_user_id
      )
    );

    if v_rec.assignee_app_user_id is not null then
      v_assignees := array[v_rec.assignee_app_user_id];
      perform public.approval__internal_notify_users(
        v_rec.request_id,
        v_rec.task_id,
        v_assignees,
        'SLA_OVERDUE',
        'Qua han xu ly SLA: ' || v_rec.request_code,
        v_rec.request_title || ' - Buoc: ' || v_rec.node_title,
        null
      );
    else
      v_assignees := array[]::uuid[];
    end if;

    v_escalated := v_escalated + 1;
    v_tasks := v_tasks || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'task_id', v_rec.task_id,
        'request_id', v_rec.request_id,
        'request_code', v_rec.request_code,
        'title', v_rec.request_title,
        'source_module', v_rec.source_module,
        'due_at', public.project_hub__internal_iso_utc(v_rec.due_at),
        'assignee_app_user_ids', pg_catalog.to_jsonb(v_assignees)
      )
    );
  end loop;

  return pg_catalog.jsonb_build_object(
    'scanned_count', v_scanned,
    'escalated_count', v_escalated,
    'tasks', v_tasks
  );
end;
$function$;

revoke all on function public.approval_scan_sla_escalations_v1(integer)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_scan_sla_escalations_v1(integer)
  to service_role;

create or replace function public.workday_payroll_compute_kpi_snapshots_v1(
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
  v_scope jsonb;
  v_actor_uid uuid;
  v_period public.workday_recon_periods%rowtype;
  v_proj text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_as_of timestamptz;
  v_stale_cleared integer := 0;
  v_snap_count integer := 0;
  v_snapshots jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_assert_manager(p_auth_subject, p_app_user_id);
  v_actor_uid := (v_scope->>'app_user_id')::uuid;

  select p.*
    into v_period
    from public.workday_recon_periods p
   where p.period_id = p_period_id
   for update;

  if not found then
    raise exception 'WORKDAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  if v_proj is not null and not exists (
    select 1 from public.direct_entry_projects prj where prj.project_id = v_proj
  ) then
    raise exception 'WORKDAY_PROJECT_NOT_FOUND' using errcode = '22023';
  end if;

  v_as_of := (((v_period.default_end_date + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh') - interval '1 millisecond');

  delete from public.recruiter_payroll_kpi_snapshots ks
   where ks.period_id = v_period.period_id
     and (v_proj is null or ks.project_id = v_proj);
  get diagnostics v_stale_cleared = row_count;

  with active_rows as (
    select pr.row_id,
           pr.project_id,
           pr.resolved_worker_id,
           pr.resolved_recruiter_user_id,
           case
             when pr.resolved_recruiter_user_id is not null then null
             else 'SYSTEM_POOL'::text
           end as effective_pool_code,
           coalesce(pr.total_workdays, 0) as total_workdays,
           coalesce(pr.hc_workdays, 0) as hc_workdays,
           coalesce(pr.cn_workdays, 0) as cn_workdays,
           coalesce(pr.holiday_workdays, 0) as holiday_workdays,
           coalesce(pr.prev_month_workdays, 0) as prev_month_workdays,
           coalesce(pr.total_hours, 0) as total_hours,
           pr.row_index
      from public.payroll_import_batches pb
      join public.payroll_import_rows pr
        on pr.batch_id = pb.batch_id
     where pb.period_id = v_period.period_id
       and pb.status = 'PUBLISHED'
       and not pb.is_stale
       and not pr.is_stale
       and pr.project_id is not null
       and (v_proj is null or pr.project_id = v_proj)
  ),
  project_policies as (
    select distinct on (ar.project_id)
           ar.project_id,
           pol.policy_id,
           pol.version as policy_version,
           coalesce(pol.rules, '[]'::jsonb) as rules
      from (select distinct project_id from active_rows) ar
      left join public.workday_recon_policies pol
        on pol.project_id = ar.project_id
       and pol.effective_from <= v_period.default_end_date
       and (pol.effective_to is null or pol.effective_to >= v_period.default_start_date)
     order by ar.project_id, pol.is_active desc, (pol.labor_type = 'ALL') desc, pol.version desc
  ),
  matched_workers as (
    select ar.project_id,
           ar.resolved_worker_id,
           (pg_catalog.array_agg(ar.resolved_recruiter_user_id order by (ar.resolved_recruiter_user_id is null) asc, ar.row_index asc))[1] as recruiter_app_user_id,
           case
             when (pg_catalog.array_agg(ar.resolved_recruiter_user_id order by (ar.resolved_recruiter_user_id is null) asc, ar.row_index asc))[1] is not null then null
             else 'SYSTEM_POOL'::text
           end as recruiter_pool_code,
           pg_catalog.count(*)::integer as row_count,
           pg_catalog.sum(ar.total_workdays) as sum_total_workdays,
           pg_catalog.sum(ar.hc_workdays) as sum_hc_workdays,
           pg_catalog.sum(ar.cn_workdays) as sum_cn_workdays,
           pg_catalog.sum(ar.holiday_workdays) as sum_holiday_workdays,
           pg_catalog.sum(ar.prev_month_workdays) as sum_prev_month_workdays,
           pg_catalog.sum(ar.total_hours) as sum_total_hours
      from active_rows ar
     where ar.resolved_worker_id is not null
     group by ar.project_id, ar.resolved_worker_id
  ),
  matched_evaluated as (
    select mw.*,
           pp.policy_id,
           pp.policy_version,
           public.workday_payroll__internal_eval_kpi_rules(
             pp.rules,
             mw.sum_total_workdays,
             mw.sum_hc_workdays,
             mw.sum_cn_workdays,
             mw.sum_holiday_workdays,
             mw.sum_prev_month_workdays,
             mw.sum_total_hours
           ) as is_eligible
      from matched_workers mw
      left join project_policies pp
        on pp.project_id = mw.project_id
  ),
  matched_buckets as (
    select me.project_id,
           me.recruiter_app_user_id,
           me.recruiter_pool_code,
           max(me.policy_id::text)::uuid as policy_id,
           max(me.policy_version) as policy_version,
           pg_catalog.sum(me.row_count)::integer as matched_rows,
           pg_catalog.count(*) filter (where me.is_eligible)::integer as eligible_worker_count,
           pg_catalog.count(*) filter (where not me.is_eligible)::integer as ineligible_worker_count,
           pg_catalog.sum(me.sum_total_workdays) as matched_workdays_sum,
           pg_catalog.sum(case when me.is_eligible then me.sum_total_workdays else 0 end) as eligible_workdays_sum,
           pg_catalog.sum(me.sum_total_hours) as matched_hours_sum
      from matched_evaluated me
     group by me.project_id, me.recruiter_app_user_id, me.recruiter_pool_code
  ),
  unmatched_buckets as (
    select ar.project_id,
           ar.resolved_recruiter_user_id as recruiter_app_user_id,
           ar.effective_pool_code as recruiter_pool_code,
           pg_catalog.count(*)::integer as unmatched_rows,
           pg_catalog.sum(ar.total_workdays) as unmatched_workdays_sum,
           pg_catalog.sum(ar.total_hours) as unmatched_hours_sum
      from active_rows ar
     where ar.resolved_worker_id is null
     group by ar.project_id, ar.resolved_recruiter_user_id, ar.effective_pool_code
  ),
  all_keys as (
    select project_id, recruiter_app_user_id, recruiter_pool_code from matched_buckets
    union
    select project_id, recruiter_app_user_id, recruiter_pool_code from unmatched_buckets
  ),
  merged_buckets as (
    select ak.project_id,
           ak.recruiter_app_user_id,
           ak.recruiter_pool_code,
           coalesce(mb.policy_id, pp.policy_id) as policy_id,
           coalesce(mb.policy_version, pp.policy_version) as policy_version,
           (coalesce(mb.matched_rows, 0) + coalesce(ub.unmatched_rows, 0))::integer as total_payroll_rows,
           coalesce(mb.eligible_worker_count, 0)::integer as eligible_worker_count,
           coalesce(mb.ineligible_worker_count, 0)::integer as ineligible_worker_count,
           coalesce(ub.unmatched_rows, 0)::integer as unmatched_row_count,
           (coalesce(mb.matched_workdays_sum, 0) + coalesce(ub.unmatched_workdays_sum, 0))::numeric(12, 2) as total_workdays_sum,
           coalesce(mb.eligible_workdays_sum, 0)::numeric(12, 2) as eligible_workdays_sum,
           (coalesce(mb.matched_hours_sum, 0) + coalesce(ub.unmatched_hours_sum, 0))::numeric(12, 2) as total_hours_sum,
           (
             select m.department_id
               from public.organization_account_person_links l
               join public.organization_person_department_memberships m
                 on m.person_id = l.person_id
                and m.started_at <= v_as_of
                and (m.ended_at is null or (m.ended_at > m.started_at and v_as_of < m.ended_at))
              where ak.recruiter_app_user_id is not null
                and l.app_user_id = ak.recruiter_app_user_id
                and l.started_at <= v_as_of
                and (l.ended_at is null or (l.ended_at > l.started_at and v_as_of < l.ended_at))
              order by m.started_at desc, m.membership_id desc
              limit 1
           ) as department_id
      from all_keys ak
      left join matched_buckets mb
        on mb.project_id = ak.project_id
       and mb.recruiter_app_user_id is not distinct from ak.recruiter_app_user_id
       and mb.recruiter_pool_code is not distinct from ak.recruiter_pool_code
      left join unmatched_buckets ub
        on ub.project_id = ak.project_id
       and ub.recruiter_app_user_id is not distinct from ak.recruiter_app_user_id
       and ub.recruiter_pool_code is not distinct from ak.recruiter_pool_code
      left join project_policies pp
        on pp.project_id = ak.project_id
  )
  insert into public.recruiter_payroll_kpi_snapshots (
    period_id,
    project_id,
    recruiter_app_user_id,
    recruiter_pool_code,
    department_id,
    policy_id,
    policy_version,
    total_payroll_rows,
    eligible_worker_count,
    ineligible_worker_count,
    unmatched_row_count,
    total_workdays_sum,
    eligible_workdays_sum,
    total_hours_sum,
    is_stale,
    computed_by_app_user_id,
    computed_at
  )
  select v_period.period_id,
         mg.project_id,
         mg.recruiter_app_user_id,
         mg.recruiter_pool_code,
         mg.department_id,
         mg.policy_id,
         mg.policy_version,
         mg.total_payroll_rows,
         mg.eligible_worker_count,
         mg.ineligible_worker_count,
         mg.unmatched_row_count,
         mg.total_workdays_sum,
         mg.eligible_workdays_sum,
         mg.total_hours_sum,
         false,
         v_actor_uid,
         v_now
    from merged_buckets mg;
  get diagnostics v_snap_count = row_count;

  select coalesce(
    pg_catalog.jsonb_agg(
      public.workday_payroll__internal_kpi_snapshot_json(
        ks,
        prj.display_name,
        ru.display_name,
        od.name
      )
      order by ks.project_id asc, ks.eligible_worker_count desc, ks.total_payroll_rows desc, ks.snapshot_id asc
    ),
    '[]'::jsonb
  )
    into v_snapshots
    from public.recruiter_payroll_kpi_snapshots ks
    join public.direct_entry_projects prj on prj.project_id = ks.project_id
    left join public.direct_entry_app_users ru on ru.app_user_id = ks.recruiter_app_user_id
    left join public.organization_departments od on od.department_id = ks.department_id
   where ks.period_id = v_period.period_id
     and (v_proj is null or ks.project_id = v_proj);

  return pg_catalog.jsonb_build_object(
    'period_id', v_period.period_id,
    'snapshot_count', coalesce(v_snap_count, 0),
    'stale_cleared', coalesce(v_stale_cleared, 0),
    'snapshots', v_snapshots
  );
end;
$function$;

revoke all on function public.workday_payroll_compute_kpi_snapshots_v1(text, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_compute_kpi_snapshots_v1(text, uuid, uuid, text)
  to service_role;

create or replace function public.workday_payroll_list_kpi_snapshots_v1(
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
  v_scope jsonb;
  v_can_all boolean := false;
  v_allowed text[] := array[]::text[];
  v_pm_ids text[] := array[]::text[];
  v_acct_ids text[] := array[]::text[];
  v_proj text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_actor_uid uuid;
  v_snapshots jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_actor_uid := (v_scope->>'app_user_id')::uuid;
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);
  v_pm_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'managed_project_ids')), array[]::text[]);
  v_acct_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')), array[]::text[]);

  if not exists (select 1 from public.workday_recon_periods p where p.period_id = p_period_id) then
    raise exception 'WORKDAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  if v_proj is not null and not v_can_all and not (v_proj = any(v_allowed)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      public.workday_payroll__internal_kpi_snapshot_json(
        ks,
        prj.display_name,
        ru.display_name,
        od.name
      )
      order by ks.project_id asc, ks.eligible_worker_count desc, ks.total_payroll_rows desc, ks.snapshot_id asc
    ),
    '[]'::jsonb
  )
    into v_snapshots
    from public.recruiter_payroll_kpi_snapshots ks
    join public.direct_entry_projects prj on prj.project_id = ks.project_id
    left join public.direct_entry_app_users ru on ru.app_user_id = ks.recruiter_app_user_id
    left join public.organization_departments od on od.department_id = ks.department_id
   where ks.period_id = p_period_id
     and (v_proj is null or ks.project_id = v_proj)
     and (
       v_can_all
       or (
         ks.project_id = any(v_allowed)
         and (
           ks.project_id = any(v_pm_ids)
           or ks.project_id = any(v_acct_ids)
           or ks.recruiter_app_user_id = v_actor_uid
         )
       )
     );

  return pg_catalog.jsonb_build_object(
    'period_id', p_period_id,
    'snapshots', v_snapshots
  );
end;
$function$;

revoke all on function public.workday_payroll_list_kpi_snapshots_v1(text, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_list_kpi_snapshots_v1(text, uuid, uuid, text)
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
    raise exception 'PHASE5_OWNER_LOOKUP_FAILED';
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
       and c.relname in ('approval_ai_outbox', 'recruiter_payroll_kpi_snapshots')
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
         p.proname like 'approval\_%' escape '\'
         or p.proname like 'approval\_\_internal\_%' escape '\'
         or p.proname like 'workday\_payroll\_%' escape '\'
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
  v_rls boolean;
  v_force boolean;
  v_fn text;
  v_has_grant boolean;
  v_has_svc_grant boolean;
  v_secdef boolean;
begin
  foreach v_tbl in array array['approval_ai_outbox', 'recruiter_payroll_kpi_snapshots']
  loop
    select c.relrowsecurity, c.relforcerowsecurity
      into v_rls, v_force
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = v_tbl
       and c.relkind = 'r';

    if not found or not coalesce(v_rls, false) or not coalesce(v_force, false) then
      raise exception 'PHASE5_RLS_POSTCHECK_FAILED: %', v_tbl;
    end if;
  end loop;

  foreach v_fn in array array[
    'approval__internal_ai_outbox_json(approval_ai_outbox)',
    'workday_payroll__internal_eval_kpi_rules(jsonb,numeric,numeric,numeric,numeric,numeric,numeric)',
    'workday_payroll__internal_kpi_snapshot_json(recruiter_payroll_kpi_snapshots,text,text,text)'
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
    ) into v_has_grant;

    if v_has_grant then
      raise exception 'PHASE5_INTERNAL_GRANT_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;

  foreach v_fn in array array[
    'approval_enqueue_ai_outbox_v1(text,uuid,text,uuid,uuid,uuid,jsonb,text)',
    'approval_list_ai_outbox_v1(text,uuid,uuid,uuid)',
    'approval_update_ai_outbox_status_v1(uuid,text,jsonb,text)',
    'approval_record_ai_precheck_result_v1(uuid,text,text,jsonb,text,jsonb,text)',
    'workday_payroll_record_ai_match_suggestion_v1(uuid,jsonb,text,text)',
    'approval_scan_sla_escalations_v1(integer)',
    'workday_payroll_compute_kpi_snapshots_v1(text,uuid,uuid,text)',
    'workday_payroll_list_kpi_snapshots_v1(text,uuid,uuid,text)'
  ]
  loop
    select p.prosecdef
      into v_secdef
      from pg_catalog.pg_proc p
     where p.oid = ('public.' || v_fn)::regprocedure;

    if not coalesce(v_secdef, false) then
      raise exception 'PHASE5_RPC_SECDEF_POSTCHECK_FAILED: %', v_fn;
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
    ) into v_has_grant;

    v_has_svc_grant := pg_catalog.has_function_privilege('service_role', ('public.' || v_fn)::regprocedure, 'EXECUTE');

    if v_has_grant or not v_has_svc_grant then
      raise exception 'PHASE5_RPC_ACL_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;
end;
$postcheck$;

commit;
