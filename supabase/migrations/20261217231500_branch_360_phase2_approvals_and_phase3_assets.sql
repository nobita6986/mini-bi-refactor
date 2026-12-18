-- =============================================================================
-- Migration #367: Branch 360 Phase 2 (Approval Hub + Branch Scope + Asset
--                 Lifecycle Templates) & Phase 3 (Warehouses, Physical /
--                 Intangible / SIM / Bulk Assets & Individual CCDC Custody)
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Extend company_attachments categories & Approval Hub Branch Scope
-- =============================================================================

alter table public.company_attachments
  drop constraint if exists company_attachments_category_check,
  drop constraint if exists company_attachments_category_chk;

alter table public.company_attachments
  add constraint company_attachments_category_chk
  check (category in (
    'EXTERIOR_PHOTO',
    'INTERIOR_PHOTO',
    'LEASE_CONTRACT',
    'BUSINESS_LICENSE',
    'FIRE_SAFETY',
    'HANDOVER_DOC',
    'INVOICE',
    'ASSET_PHOTO',
    'WARRANTY_CARD',
    'STOCKTAKE_PHOTO',
    'GENERAL'
  ));

alter table public.approval_templates
  add column if not exists supports_branch_scope boolean not null default false,
  add column if not exists requires_branch_scope boolean not null default false;

alter table public.approval_requests
  add column if not exists branch_id uuid null
    references public.attendance_branches(branch_id) on delete restrict;

create index if not exists approval_requests_branch_status_updated_idx
  on public.approval_requests (branch_id, status, updated_at desc)
  where branch_id is not null;

-- =============================================================================
-- SECTION 2: Shared Secret-Blocker Helpers (0 EXECUTE grants)
-- =============================================================================

create or replace function public.asset__internal_contains_secret(
  p_text text
)
returns boolean
language sql
immutable
security definer
set search_path = pg_catalog, public
as $function$
  select case
    when p_text is null or p_text = '' then false
    when p_text ~ '-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----' then true
    when p_text ~ '(^|[^A-Za-z0-9_])gh[pousr]_[A-Za-z0-9]{20,}([^A-Za-z0-9_]|$)' then true
    when p_text ~ '(^|[^A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}([^A-Za-z0-9_-]|$)' then true
    when p_text ~ '(^|[^A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}([^A-Za-z0-9_-]|$)' then true
    else false
  end;
$function$;

revoke all on function public.asset__internal_contains_secret(text)
  from public, anon, authenticated, service_role;

create or replace function public.asset__internal_assert_no_secret(
  p_text text
)
returns void
language plpgsql
immutable
security definer
set search_path = pg_catalog, public
as $function$
begin
  if public.asset__internal_contains_secret(p_text) then
    raise exception 'ASSET_SECRET_FORBIDDEN' using errcode = '22023';
  end if;
end;
$function$;

revoke all on function public.asset__internal_assert_no_secret(text)
  from public, anon, authenticated, service_role;

create or replace function public.asset__internal_fingerprint(
  p_payload jsonb
)
returns text
language sql
immutable
security definer
set search_path = pg_catalog, public
as $function$
  select pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(coalesce(p_payload::text, '{}'), 'UTF8')),
    'hex'
  );
$function$;

revoke all on function public.asset__internal_fingerprint(jsonb)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Phase 3 Asset & Custody Tables (ENABLE + FORCE RLS, ZERO grants)
-- =============================================================================

create table public.company_asset_counters (
  prefix text not null
    check (prefix in ('TS', 'BQ')),
  year_num integer not null
    check (year_num between 2000 and 2999),
  last_seq integer not null default 0
    check (last_seq >= 0),
  primary key (prefix, year_num)
);

alter table public.company_asset_counters enable row level security;
alter table public.company_asset_counters force row level security;
revoke all on table public.company_asset_counters
  from public, anon, authenticated, service_role;

create table public.company_assets (
  asset_id uuid primary key default gen_random_uuid(),
  asset_code text not null unique
    check (asset_code ~ '^(TS|BQ)-[0-9]{4}-[0-9]{4,}$'),
  branch_id uuid not null
    references public.attendance_branches(branch_id) on delete restrict,
  warehouse_id uuid not null
    references public.branch_warehouses(warehouse_id) on delete restrict,
  asset_class text not null
    check (asset_class in ('PHYSICAL', 'INTANGIBLE')),
  tracking_mode text not null default 'SERIALIZED'
    check (tracking_mode in ('SERIALIZED', 'BULK')),
  cost_category_code text not null
    check (cost_category_code in (
      'KITCHEN_APPLIANCE',
      'FURNITURE',
      'COOLING_ELECTRICAL',
      'IT_HARDWARE',
      'OFFICE_EQUIPMENT',
      'TELECOM_SIM',
      'UNIFORM_PPE',
      'SOFTWARE_LICENSE',
      'DOMAIN_HOSTING',
      'DIGITAL_CERT',
      'RENT_FACILITY',
      'UTILITIES',
      'STATIONERY',
      'REPAIR_MAINTENANCE',
      'OTHER'
    )),
  display_name text not null
    check (display_name = pg_catalog.btrim(display_name) and pg_catalog.length(display_name) between 1 and 240),
  description text not null default ''
    check (pg_catalog.length(description) <= 2000),
  status text not null default 'IN_STOCK'
    check (status in ('IN_STOCK', 'IN_USE', 'MAINTENANCE', 'DISPOSED', 'LOST', 'EXPIRED')),
  total_quantity integer not null default 1
    check (total_quantity >= 1 and (tracking_mode = 'BULK' or total_quantity = 1)),
  available_quantity integer not null default 1
    check (available_quantity >= 0 and available_quantity <= total_quantity),
  purchase_cost_vnd bigint not null default 0
    check (purchase_cost_vnd >= 0 and purchase_cost_vnd <= 1000000000000),
  purchase_date date null,
  vendor_name text null
    check (vendor_name is null or pg_catalog.length(vendor_name) <= 240),
  serial_or_imei text null
    check (serial_or_imei is null or pg_catalog.length(serial_or_imei) <= 160),
  brand_model text null
    check (brand_model is null or pg_catalog.length(brand_model) <= 240),
  warranty_expires_on date null,
  sim_phone_number text null
    check (sim_phone_number is null or pg_catalog.length(sim_phone_number) <= 32),
  sim_carrier text null
    check (sim_carrier is null or pg_catalog.length(sim_carrier) <= 80),
  sim_kind text null
    check (sim_kind is null or sim_kind in ('PHYSICAL_SIM', 'ESIM')),
  account_identifier text null
    check (account_identifier is null or pg_catalog.length(account_identifier) <= 240),
  credential_vault_ref text null
    check (credential_vault_ref is null or pg_catalog.length(credential_vault_ref) <= 240),
  billing_cycle text null
    check (billing_cycle is null or billing_cycle in ('ONE_TIME', 'MONTHLY', 'QUARTERLY', 'YEARLY', 'MULTI_YEAR')),
  renewal_cost_vnd bigint null
    check (renewal_cost_vnd is null or (renewal_cost_vnd >= 0 and renewal_cost_vnd <= 1000000000000)),
  expires_on date null,
  auto_renew boolean not null default false,
  source_approval_request_id uuid null
    references public.approval_requests(request_id) on delete restrict,
  source_approval_line_index integer null
    check (source_approval_line_index is null or source_approval_line_index >= 0),
  last_stocktake_at timestamptz null,
  last_stocktake_by_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  version integer not null default 1
    check (version >= 1),
  created_by_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  updated_by_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create unique index company_assets_source_approval_line_uidx
  on public.company_assets (source_approval_request_id, source_approval_line_index)
  where source_approval_request_id is not null and source_approval_line_index is not null;

create index company_assets_branch_class_status_idx
  on public.company_assets (branch_id, asset_class, status, updated_at desc);

create index company_assets_warehouse_status_idx
  on public.company_assets (warehouse_id, status);

create index company_assets_category_branch_idx
  on public.company_assets (cost_category_code, branch_id);

create index company_assets_expires_on_idx
  on public.company_assets (expires_on)
  where expires_on is not null;

create index company_assets_warranty_expires_on_idx
  on public.company_assets (warranty_expires_on)
  where warranty_expires_on is not null;

alter table public.company_assets enable row level security;
alter table public.company_assets force row level security;
revoke all on table public.company_assets
  from public, anon, authenticated, service_role;

create table public.company_asset_holdings (
  holding_id uuid primary key default gen_random_uuid(),
  asset_id uuid not null
    references public.company_assets(asset_id) on delete restrict,
  holder_person_id uuid not null
    references public.organization_persons(person_id) on delete restrict,
  assigned_quantity integer not null default 1
    check (assigned_quantity >= 1),
  seat_or_sub_identifier text null
    check (seat_or_sub_identifier is null or pg_catalog.length(seat_or_sub_identifier) <= 240),
  assigned_by_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  assigned_at timestamptz not null default pg_catalog.clock_timestamp(),
  acknowledged_at timestamptz null,
  acknowledged_by_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  returned_at timestamptz null,
  returned_by_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  return_condition text null
    check (return_condition is null or return_condition in ('GOOD', 'DAMAGED', 'LOST', 'CONSUMED')),
  returned_to_warehouse_id uuid null
    references public.branch_warehouses(warehouse_id) on delete restrict,
  handover_note text not null default ''
    check (pg_catalog.length(handover_note) <= 1000),
  return_note text null
    check (return_note is null or pg_catalog.length(return_note) <= 1000),
  attachment_id uuid null
    references public.company_attachments(attachment_id) on delete restrict,
  version integer not null default 1
    check (version >= 1),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint company_asset_holdings_return_state_chk check (
    (returned_at is null and return_condition is null)
    or (returned_at is not null and return_condition is not null)
  )
);

create index company_asset_holdings_person_idx
  on public.company_asset_holdings (holder_person_id, assigned_at desc);

create index company_asset_holdings_active_person_idx
  on public.company_asset_holdings (holder_person_id)
  where returned_at is null;

create index company_asset_holdings_active_asset_idx
  on public.company_asset_holdings (asset_id, assigned_at desc)
  where returned_at is null;

alter table public.company_asset_holdings enable row level security;
alter table public.company_asset_holdings force row level security;
revoke all on table public.company_asset_holdings
  from public, anon, authenticated, service_role;

create table public.company_asset_events (
  event_id uuid primary key default gen_random_uuid(),
  asset_id uuid not null
    references public.company_assets(asset_id) on delete restrict,
  holding_id uuid null
    references public.company_asset_holdings(holding_id) on delete restrict,
  event_kind text not null
    check (event_kind in (
      'ASSET_CREATED',
      'ASSET_UPDATED',
      'INTAKE_FROM_APPROVAL',
      'ASSIGNED_TO_PERSON',
      'HOLDING_ACKNOWLEDGED',
      'RETURNED_TO_WAREHOUSE',
      'BRANCH_TRANSFERRED',
      'INTANGIBLE_RENEWED',
      'STATUS_CHANGED',
      'STOCKTAKE_VERIFIED',
      'ATTACHMENT_ADDED',
      'ATTACHMENT_DELETED',
      'OFFBOARDING_OVERRIDE_LOGGED',
      'DISPOSAL_APPROVED'
    )),
  summary text not null
    check (pg_catalog.length(summary) between 1 and 1000),
  payload_json jsonb not null default '{}'::jsonb,
  actor_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  occurred_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index company_asset_events_asset_occurred_idx
  on public.company_asset_events (asset_id, occurred_at desc, event_id desc);

create trigger company_asset_events_immutable_guard
  before update or delete on public.company_asset_events
  for each row
  execute function public.attendance__internal_immutable_guard();

alter table public.company_asset_events enable row level security;
alter table public.company_asset_events force row level security;
revoke all on table public.company_asset_events
  from public, anon, authenticated, service_role;

create table public.company_asset_mutation_idempotency (
  idempotency_key uuid primary key,
  operation_kind text not null
    check (pg_catalog.length(operation_kind) between 1 and 64),
  actor_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  request_fingerprint text not null
    check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  response_json jsonb not null,
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);

alter table public.company_asset_mutation_idempotency enable row level security;
alter table public.company_asset_mutation_idempotency force row level security;
revoke all on table public.company_asset_mutation_idempotency
  from public, anon, authenticated, service_role;

-- Secret-blocker trigger across all 3 asset data/audit tables
create or replace function public.asset__internal_guard_secrets_trg()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if tg_table_name = 'company_assets' then
    perform public.asset__internal_assert_no_secret(new.display_name);
    perform public.asset__internal_assert_no_secret(new.description);
    perform public.asset__internal_assert_no_secret(new.vendor_name);
    perform public.asset__internal_assert_no_secret(new.serial_or_imei);
    perform public.asset__internal_assert_no_secret(new.brand_model);
    perform public.asset__internal_assert_no_secret(new.sim_phone_number);
    perform public.asset__internal_assert_no_secret(new.sim_carrier);
    perform public.asset__internal_assert_no_secret(new.account_identifier);
    perform public.asset__internal_assert_no_secret(new.credential_vault_ref);
  elsif tg_table_name = 'company_asset_holdings' then
    perform public.asset__internal_assert_no_secret(new.seat_or_sub_identifier);
    perform public.asset__internal_assert_no_secret(new.handover_note);
    perform public.asset__internal_assert_no_secret(new.return_note);
  elsif tg_table_name = 'company_asset_events' then
    perform public.asset__internal_assert_no_secret(new.summary);
    perform public.asset__internal_assert_no_secret(new.payload_json::text);
  end if;
  return new;
end;
$function$;

revoke all on function public.asset__internal_guard_secrets_trg()
  from public, anon, authenticated, service_role;

create trigger company_assets_secret_guard_trg
  before insert or update on public.company_assets
  for each row
  execute function public.asset__internal_guard_secrets_trg();

create trigger company_asset_holdings_secret_guard_trg
  before insert or update on public.company_asset_holdings
  for each row
  execute function public.asset__internal_guard_secrets_trg();

create trigger company_asset_events_secret_guard_trg
  before insert on public.company_asset_events
  for each row
  execute function public.asset__internal_guard_secrets_trg();

-- =============================================================================
-- SECTION 4: Phase 2 Approval Hub Templates, Blueprints & Engine Upgrades
-- =============================================================================

-- 4.1 Extend workflow node validator to accept BRANCH_MANAGER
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
  v_first_disburse_run_if jsonb := null;
  v_has_bod_before_disburse boolean := false;
  v_pos integer := 0;
  v_resubmit_mode text;
  v_node_run_if jsonb;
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
    v_seen_keys := pg_catalog.array_append(v_seen_keys, v_key);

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
      'BRANCH_MANAGER',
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
      v_first_disburse_run_if := v_node->'run_if_json';
    end if;
  end loop;

  if p_enforce_bod and (v_tpl.requires_bod_approval or v_tpl.category in ('FINANCE_SPENDING', 'STAFF_ADVANCE')) then
    for v_node in select value from pg_catalog.jsonb_array_elements(v_nodes)
    loop
      v_pos := (v_node->>'node_position')::integer;
      v_type := v_node->>'node_type';
      v_spec := v_node->'assignee_spec';
      v_src := pg_catalog.upper(pg_catalog.btrim(coalesce(v_spec->>'source', v_spec->>'type', '')));
      v_node_run_if := v_node->'run_if_json';

      if v_type = 'APPROVAL'
         and coalesce((v_node->>'requires_bod_role')::boolean, false) = true
         and v_pos < v_first_disburse_pos
         and v_src <> 'REQUESTER'
         and (
           v_node_run_if is null
           or pg_catalog.jsonb_typeof(v_node_run_if) = 'null'
           or (
             v_first_disburse_pos < 999999
             and v_first_disburse_run_if is not null
             and pg_catalog.jsonb_typeof(v_first_disburse_run_if) <> 'null'
             and v_node_run_if = v_first_disburse_run_if
           )
         ) then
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

-- 4.2 Extend node assignee resolution for BRANCH_MANAGER
create or replace function public.approval__internal_resolve_node_assignees_v2(
  p_node jsonb,
  p_template_code text,
  p_requester_app_user_id uuid,
  p_project_id text default null,
  p_branch_id uuid default null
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
  v_today date := coalesce(
    nullif(pg_catalog.current_setting('direct_entry.test_authorization_date', true), '')::date,
    public.leave_management__internal_business_date()
  );
  v_node_type text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_node->>'node_type', 'APPROVAL')));
  v_spec jsonb := coalesce(p_node->'assignee_spec', '{}'::jsonb);
  v_src text := pg_catalog.upper(pg_catalog.btrim(coalesce(v_spec->>'source', v_spec->>'type', '')));
  v_allow_self boolean := coalesce((p_node->>'allow_self_approve')::boolean, false)
    or v_src = 'REQUESTER'
    or v_node_type = 'ACTION_SUBMIT_EVIDENCE';
  v_fallback text := pg_catalog.upper(pg_catalog.btrim(
    coalesce(
      v_spec->>'fallback_policy',
      v_spec->>'fallback_kind',
      v_spec->>'fallback_assignee_policy',
      'NONE'
    )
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
  v_fb_steps jsonb;
  v_fb_step text;
  v_fb_role text;
  v_pa_info jsonb;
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
  elsif v_src = 'BRANCH_MANAGER' then
    if p_branch_id is not null then
      select coalesce(array(
        select a.app_user_id
          from public.branch_manager_assignments a
          join public.direct_entry_app_users u
            on u.app_user_id = a.app_user_id
           and u.enabled = true
         where a.branch_id = p_branch_id
           and a.role_kind = 'MANAGER'
           and a.revoked_at is null
           and a.valid_from <= v_today
           and (a.valid_to is null or v_today <= a.valid_to)
           and not public.partner__internal_is_partner_app_user(u.app_user_id)
           and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
           and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
         order by a.valid_from desc, a.app_user_id asc
      ), array[]::uuid[])
        into v_raw_uids;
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
      v_pa_info := public.vendor_finance__internal_resolve_active_project_accountant(p_project_id, v_today);
      if coalesce((v_pa_info->>'has_assignment')::boolean, false)
         and coalesce((v_pa_info->>'accountant_active')::boolean, false)
         and nullif(v_pa_info->>'accountant_user_id', '') is not null then
        v_uid := (v_pa_info->>'accountant_user_id')::uuid;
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
      v_seen_uids := pg_catalog.array_append(v_seen_uids, v_eff_uid);
      v_count := v_count + 1;
      return query select v_eff_uid, case when v_del_id is not null then v_uid else null::uuid end, v_del_id, v_src, false;
    end if;
  end loop;

  if v_count > 0 then
    return;
  end if;

  v_fb_steps := coalesce(v_spec->'fallback_chain', pg_catalog.jsonb_build_array(v_fallback));
  if pg_catalog.jsonb_typeof(v_fb_steps) = 'array' then
    for v_fb_step in select pg_catalog.upper(pg_catalog.btrim(value #>> '{}')) from pg_catalog.jsonb_array_elements(v_fb_steps)
    loop
      exit when v_count > 0;

      if v_fb_step = 'BRANCH_MANAGER' and p_branch_id is not null then
        for v_uid in
          select a.app_user_id
            from public.branch_manager_assignments a
            join public.direct_entry_app_users u
              on u.app_user_id = a.app_user_id
             and u.enabled = true
           where a.branch_id = p_branch_id
             and a.role_kind = 'MANAGER'
             and a.revoked_at is null
             and a.valid_from <= v_today
             and (a.valid_to is null or v_today <= a.valid_to)
             and not public.partner__internal_is_partner_app_user(u.app_user_id)
             and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
             and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
             and (v_allow_self or u.app_user_id <> p_requester_app_user_id)
           order by a.valid_from desc, a.app_user_id asc
        loop
          v_count := v_count + 1;
          return query select v_uid, null::uuid, null::uuid, 'FALLBACK_BRANCH_MANAGER'::text, false;
        end loop;
      elsif v_fb_step = 'PROJECT_ACCOUNTANT' and p_project_id is not null then
        v_pa_info := public.vendor_finance__internal_resolve_active_project_accountant(p_project_id, v_today);
        if coalesce((v_pa_info->>'has_assignment')::boolean, false)
           and coalesce((v_pa_info->>'accountant_active')::boolean, false)
           and nullif(v_pa_info->>'accountant_user_id', '') is not null then
          v_uid := (v_pa_info->>'accountant_user_id')::uuid;
          if v_uid is not null and (v_allow_self or v_uid <> p_requester_app_user_id) then
            v_count := v_count + 1;
            return query select v_uid, null::uuid, null::uuid, 'FALLBACK_PROJECT_ACCOUNTANT'::text, false;
          end if;
        end if;
      elsif v_fb_step = 'DEPARTMENT_HEAD' then
        select coalesce(
          (
            select opdm.department_id
              from public.organization_account_person_links oapl
              join public.organization_person_department_memberships opdm
                on opdm.person_id = oapl.person_id
               and opdm.started_at <= v_now
               and (opdm.ended_at is null or opdm.ended_at > v_now)
             where oapl.app_user_id = p_requester_app_user_id
               and oapl.started_at <= v_now
               and (oapl.ended_at is null or oapl.ended_at > v_now)
             order by opdm.started_at desc
             limit 1
          ),
          null
        ) into v_dept_id;
        if v_dept_id is not null then
          v_uid := public.leave_management__internal_resolve_department_head_user(v_dept_id, v_now);
          if v_uid is not null and (v_allow_self or v_uid <> p_requester_app_user_id) then
            v_count := v_count + 1;
            return query select v_uid, null::uuid, null::uuid, 'FALLBACK_DEPARTMENT_HEAD'::text, false;
          end if;
        end if;
      elsif v_fb_step like 'MODULE_ROLE:%' or v_fb_step = 'MODULE_ROLE' then
        v_fb_role := case
          when v_fb_step like 'MODULE_ROLE:%' then pg_catalog.substr(v_fb_step, 13)
          else pg_catalog.upper(pg_catalog.btrim(coalesce(v_spec->>'fallback_role_code', 'APPROVAL_FINANCE_REVIEWER')))
        end;
        for v_uid in
          select u.app_user_id
            from public.direct_entry_app_users u
           where u.enabled = true
             and not public.partner__internal_is_partner_app_user(u.app_user_id)
             and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
             and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
             and (v_allow_self or u.app_user_id <> p_requester_app_user_id)
             and public.direct_entry_authz__internal_group_has_module_role(u.app_user_id, 'approvals', v_fb_role)
           order by u.app_user_id asc
        loop
          v_count := v_count + 1;
          return query select v_uid, null::uuid, null::uuid, ('FALLBACK_' || v_fb_role)::text, false;
        end loop;
      elsif v_fb_step = 'ADMIN_FALLBACK' then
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
      elsif v_fb_step = 'SPECIFIC_USERS' then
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
    end loop;
  end if;

  if v_count = 0 then
    raise exception 'APPROVAL_NODE_UNRESOLVED' using errcode = '22023';
  end if;
end;
$function$;

revoke all on function public.approval__internal_resolve_node_assignees_v2(jsonb, text, uuid, text, uuid)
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
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select *
    from public.approval__internal_resolve_node_assignees_v2(
      p_node,
      p_template_code,
      p_requester_app_user_id,
      p_project_id,
      null::uuid
    );
$function$;

revoke all on function public.approval__internal_resolve_node_assignees(jsonb, text, uuid, text)
  from public, anon, authenticated, service_role;

-- 4.3 Extend approval__internal_build_request_ctx
create or replace function public.approval__internal_build_request_ctx(
  p_req public.approval_requests
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_branch_code text := null;
  v_branch_kind text := null;
  v_form jsonb := coalesce(p_req.form_data_json, '{}'::jsonb);
  v_has_physical boolean := false;
  v_has_intangible boolean := false;
begin
  if p_req.branch_id is not null then
    select b.branch_code, b.branch_kind
      into v_branch_code, v_branch_kind
      from public.attendance_branches b
     where b.branch_id = p_req.branch_id;
  end if;

  if pg_catalog.jsonb_typeof(v_form->'items') = 'array' then
    select coalesce(pg_catalog.bool_or(pg_catalog.upper(pg_catalog.btrim(coalesce(it->>'item_kind', ''))) = 'PHYSICAL_ASSET'), false),
           coalesce(pg_catalog.bool_or(pg_catalog.upper(pg_catalog.btrim(coalesce(it->>'item_kind', ''))) = 'INTANGIBLE_ASSET'), false)
      into v_has_physical, v_has_intangible
      from pg_catalog.jsonb_array_elements(v_form->'items') as it;
  end if;

  return pg_catalog.jsonb_build_object(
    'request_id', p_req.request_id,
    'template_code', p_req.template_code,
    'project_id', p_req.project_id,
    'department_id', p_req.department_id,
    'branch_id', p_req.branch_id,
    'branch_code', v_branch_code,
    'branch_kind', v_branch_kind,
    'has_physical_asset', v_has_physical,
    'has_intangible_asset', v_has_intangible,
    'amount_vnd', p_req.amount_vnd,
    'compensation_amount_vnd', coalesce(p_req.compensation_amount_vnd, 0),
    'disbursed_amount_vnd', p_req.disbursed_amount_vnd,
    'settled_amount_vnd', p_req.settled_amount_vnd,
    'settlement_mode', p_req.settlement_mode,
    'early_close_on_disburse', p_req.early_close_on_disburse,
    'parent_request_id', p_req.parent_request_id,
    'form_data', v_form,
    'form', v_form
  );
end;
$function$;

revoke all on function public.approval__internal_build_request_ctx(public.approval_requests)
  from public, anon, authenticated, service_role;

-- 4.4 Extend approval__internal_request_json with branch fields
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
  v_branch_code text := null;
  v_branch_name text := null;
  v_branch_kind text := null;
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

  if p_req.branch_id is not null then
    select b.branch_code, b.display_name, b.branch_kind
      into v_branch_code, v_branch_name, v_branch_kind
      from public.attendance_branches b
     where b.branch_id = p_req.branch_id;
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
    'branch_id', p_req.branch_id,
    'branch_code', v_branch_code,
    'branch_name', v_branch_name,
    'branch_kind', v_branch_kind,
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

-- 4.5 Extend approval__internal_can_view_request for Branch Manager & Custodian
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
  v_today date := coalesce(
    nullif(pg_catalog.current_setting('direct_entry.test_authorization_date', true), '')::date,
    public.leave_management__internal_business_date()
  );
  v_access jsonb;
  v_tpl public.approval_templates%rowtype;
  v_pa_info jsonb;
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
     and (
       v_tpl.category in ('FINANCE_SPENDING', 'STAFF_ADVANCE')
       or p_req.template_code in ('ASSET_TRANSFER', 'ASSET_DISPOSAL')
     ) then
    return true;
  end if;

  if p_req.branch_id is not null and exists (
    select 1
      from public.branch_manager_assignments a
     where a.branch_id = p_req.branch_id
       and a.app_user_id = p_actor_app_user_id
       and a.role_kind in ('MANAGER', 'CUSTODIAN')
       and a.revoked_at is null
       and a.valid_from <= v_today
       and (a.valid_to is null or v_today <= a.valid_to)
  ) then
    return true;
  end if;

  if p_req.project_id is not null then
    if public.salary_advance__internal_is_effective_project_manager(p_actor_app_user_id, p_req.project_id, v_today) then
      return true;
    end if;
    v_pa_info := public.vendor_finance__internal_resolve_active_project_accountant(p_req.project_id, v_today);
    if coalesce((v_pa_info->>'has_assignment')::boolean, false)
       and coalesce((v_pa_info->>'accountant_active')::boolean, false)
       and nullif(v_pa_info->>'accountant_user_id', '') is not null
       and (v_pa_info->>'accountant_user_id')::uuid = p_actor_app_user_id then
      return true;
    end if;
  end if;

  return false;
end;
$function$;

revoke all on function public.approval__internal_can_view_request(uuid, public.approval_requests)
  from public, anon, authenticated, service_role;

-- 4.6 Idempotent post-completion hook for ASSET_TRANSFER & ASSET_DISPOSAL
create or replace function public.approval__internal_apply_completed_asset_action(
  p_request_id uuid,
  p_actor_app_user_id uuid
)
returns void
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_req public.approval_requests%rowtype;
  v_form jsonb;
  v_asset public.company_assets%rowtype;
  v_raw_asset_id text;
  v_raw_asset_code text;
  v_to_branch_id uuid;
  v_to_warehouse_id uuid;
  v_wh public.branch_warehouses%rowtype;
  v_disposal_status text;
  v_reason text;
begin
  select r.*
    into v_req
    from public.approval_requests r
   where r.request_id = p_request_id;

  if not found or v_req.status <> 'COMPLETED' or v_req.template_code not in ('ASSET_TRANSFER', 'ASSET_DISPOSAL') then
    return;
  end if;

  if exists (
    select 1
      from public.company_asset_events ev
     where (ev.payload_json->>'approval_request_id') = v_req.request_id::text
       and ev.event_kind in ('BRANCH_TRANSFERRED', 'DISPOSAL_APPROVED')
  ) then
    return;
  end if;

  v_form := coalesce(v_req.form_data_json, '{}'::jsonb);
  v_raw_asset_id := nullif(pg_catalog.btrim(coalesce(v_form->>'asset_id', '')), '');
  v_raw_asset_code := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_form->>'asset_code', ''))), '');

  if v_raw_asset_id is not null and v_raw_asset_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    select a.*
      into v_asset
      from public.company_assets a
     where a.asset_id = v_raw_asset_id::uuid
     for update;
  elsif v_raw_asset_code is not null then
    select a.*
      into v_asset
      from public.company_assets a
     where a.asset_code = v_raw_asset_code
     for update;
  end if;

  if v_asset.asset_id is null then
    raise exception 'ASSET_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_reason := coalesce(nullif(pg_catalog.btrim(coalesce(v_form->>'reason', '')), ''), v_req.title);

  if v_req.template_code = 'ASSET_TRANSFER' then
    if nullif(pg_catalog.btrim(coalesce(v_form->>'to_branch_id', '')), '') is null then
      raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
    end if;
    v_to_branch_id := (pg_catalog.btrim(v_form->>'to_branch_id'))::uuid;

    if nullif(pg_catalog.btrim(coalesce(v_form->>'to_warehouse_id', '')), '') is not null then
      v_to_warehouse_id := (pg_catalog.btrim(v_form->>'to_warehouse_id'))::uuid;
      select w.*
        into v_wh
        from public.branch_warehouses w
       where w.warehouse_id = v_to_warehouse_id
         and w.branch_id = v_to_branch_id
         and w.active = true;
      if not found then
        raise exception 'ASSET_WAREHOUSE_INVALID' using errcode = '22023';
      end if;
    else
      select w.*
        into v_wh
        from public.branch_warehouses w
       where w.branch_id = v_to_branch_id
         and w.active = true
       order by
         (case when v_asset.asset_class = 'INTANGIBLE' and w.warehouse_kind = 'DIGITAL' then 0 else 1 end) asc,
         w.is_default desc,
         w.warehouse_code asc
       limit 1;
      if not found then
        raise exception 'ASSET_WAREHOUSE_INVALID' using errcode = '22023';
      end if;
      v_to_warehouse_id := v_wh.warehouse_id;
    end if;

    update public.company_assets
       set branch_id = v_to_branch_id,
           warehouse_id = v_to_warehouse_id,
           version = v_asset.version + 1,
           updated_by_user_id = coalesce(p_actor_app_user_id, v_req.requester_app_user_id),
           updated_at = v_now
     where asset_id = v_asset.asset_id;

    insert into public.company_asset_events (
      asset_id,
      event_kind,
      summary,
      payload_json,
      actor_user_id,
      occurred_at
    )
    values (
      v_asset.asset_id,
      'BRANCH_TRANSFERRED',
      pg_catalog.left('Luân chuyển tài sản theo phiếu duyệt ' || v_req.request_code || ': ' || v_reason, 1000),
      pg_catalog.jsonb_build_object(
        'approval_request_id', v_req.request_id,
        'request_code', v_req.request_code,
        'from_branch_id', v_asset.branch_id,
        'from_warehouse_id', v_asset.warehouse_id,
        'to_branch_id', v_to_branch_id,
        'to_warehouse_id', v_to_warehouse_id
      ),
      coalesce(p_actor_app_user_id, v_req.requester_app_user_id),
      v_now
    );
  elsif v_req.template_code = 'ASSET_DISPOSAL' then
    v_disposal_status := case
      when pg_catalog.upper(pg_catalog.btrim(coalesce(v_form->>'disposal_kind', v_form->>'target_status', 'DISPOSED'))) in ('LOST', 'LOST_WRITE_OFF')
        then 'LOST'
      else 'DISPOSED'
    end;

    update public.company_asset_holdings
       set returned_at = v_now,
           returned_by_user_id = coalesce(p_actor_app_user_id, v_req.requester_app_user_id),
           return_condition = case when v_disposal_status = 'LOST' then 'LOST' else 'CONSUMED' end,
           return_note = pg_catalog.left('Đóng tự động khi hoàn tất phiếu ' || v_req.request_code, 1000),
           version = version + 1,
           updated_at = v_now
     where asset_id = v_asset.asset_id
       and returned_at is null;

    update public.company_assets
       set status = v_disposal_status,
           available_quantity = 0,
           version = v_asset.version + 1,
           updated_by_user_id = coalesce(p_actor_app_user_id, v_req.requester_app_user_id),
           updated_at = v_now
     where asset_id = v_asset.asset_id;

    insert into public.company_asset_events (
      asset_id,
      event_kind,
      summary,
      payload_json,
      actor_user_id,
      occurred_at
    )
    values (
      v_asset.asset_id,
      'DISPOSAL_APPROVED',
      pg_catalog.left('Xử lý ' || v_disposal_status || ' theo phiếu duyệt ' || v_req.request_code || ': ' || v_reason, 1000),
      pg_catalog.jsonb_build_object(
        'approval_request_id', v_req.request_id,
        'request_code', v_req.request_code,
        'previous_status', v_asset.status,
        'new_status', v_disposal_status
      ),
      coalesce(p_actor_app_user_id, v_req.requester_app_user_id),
      v_now
    );
  end if;
end;
$function$;

revoke all on function public.approval__internal_apply_completed_asset_action(uuid, uuid)
  from public, anon, authenticated, service_role;

-- 4.7 Update approval__internal_advance_request to pass branch_id and trigger asset completion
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
        from public.approval__internal_resolve_node_assignees_v2(
               v_node,
               v_req.template_code,
               v_req.requester_app_user_id,
               v_req.project_id,
               v_req.branch_id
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

    if v_req.template_code in ('ASSET_TRANSFER', 'ASSET_DISPOSAL') then
      perform public.approval__internal_apply_completed_asset_action(v_req.request_id, p_actor_app_user_id);
    end if;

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

-- 4.8 Upgrade approval__internal_dynamic_inbox_rows preserving 20261217205500 MATERIALIZED/LATERAL perf
create or replace function public.approval__internal_dynamic_inbox_rows_v2(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_source_kind text default null,
  p_project_id text default null,
  p_search text default null,
  p_branch_id uuid default null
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
  v_today date := coalesce(
    nullif(pg_catalog.current_setting('direct_entry.test_authorization_date', true), '')::date,
    public.leave_management__internal_business_date()
  );
  v_access jsonb := public.approval__internal_actor_access(p_app_user_id);
  v_can_view_all boolean := coalesce((v_access->>'can_view_all_monitoring')::boolean, false);
  v_is_finance boolean := coalesce((v_access->>'is_finance_reviewer')::boolean, false);
  v_sa_auth jsonb := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  v_sa_acct_ids text[] := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_sa_auth->'accountant_project_ids')), array[]::text[]);
  v_sa_pm_ids text[] := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_sa_auth->'managed_project_ids')), array[]::text[]);
  v_managed_branch_ids uuid[] := array[]::uuid[];
  v_search_like text := null;
begin
  select coalesce(pg_catalog.array_agg(distinct a.branch_id), array[]::uuid[])
    into v_managed_branch_ids
    from public.branch_manager_assignments a
   where a.app_user_id = p_app_user_id
     and a.role_kind in ('MANAGER', 'CUSTODIAN')
     and a.revoked_at is null
     and a.valid_from <= v_today
     and (a.valid_to is null or v_today <= a.valid_to);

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
           u.display_name as user_display_name,
           p.display_name as proj_name,
           br.branch_code as br_code,
           br.display_name as br_name,
           mt.my_task_id,
           mt.my_task_type,
           (r.status = 'IN_PROGRESS' and mt.my_task_id is not null) as flag_action_req,
           (r.requester_app_user_id = p_app_user_id) as flag_my_sub,
           (
             v_can_view_all
             or (v_is_finance and (t.category in ('FINANCE_SPENDING', 'STAFF_ADVANCE') or r.template_code in ('ASSET_TRANSFER', 'ASSET_DISPOSAL')))
             or r.requester_app_user_id = p_app_user_id
             or mt.my_task_id is not null
             or (r.branch_id is not null and r.branch_id = any(v_managed_branch_ids))
             or (r.project_id is not null and (r.project_id = any(v_sa_pm_ids) or r.project_id = any(v_sa_acct_ids)))
             or exists (
               select 1
                 from public.approval_tasks tk2
                where tk2.request_id = r.request_id
                  and (
                    tk2.assignee_app_user_id = p_app_user_id
                    or tk2.original_assignee_app_user_id = p_app_user_id
                  )
             )
           ) as flag_monitoring
      from public.approval_requests r
      join public.approval_templates t
        on t.template_id = r.template_id
      join public.direct_entry_app_users u
        on u.app_user_id = r.requester_app_user_id
      left join public.direct_entry_projects p
        on p.project_id = r.project_id
      left join public.attendance_branches br
        on br.branch_id = r.branch_id
      left join lateral (
        select tk.task_id as my_task_id,
               tk.node_type as my_task_type
          from public.approval_tasks tk
         where tk.request_id = r.request_id
           and tk.iteration_number = r.current_iteration
           and tk.status = 'PENDING'
           and tk.assignee_app_user_id = p_app_user_id
         order by tk.created_at asc, tk.task_id asc
         limit 1
      ) mt on true
     where (p_source_kind is null or r.template_code = p_source_kind)
       and (p_project_id is null or r.project_id = p_project_id)
       and (p_branch_id is null or r.branch_id = p_branch_id)
  ),
  visible as materialized (
    select rb.*
      from req_base rb
     where rb.flag_action_req or rb.flag_my_sub or rb.flag_monitoring
  ),
  user_map as materialized (
    select du.app_user_id,
           us.display_name,
           us.employee_code
      from (
        select distinct v.requester_app_user_id as app_user_id
          from visible v
         where v.requester_app_user_id is not null
      ) du
      left join lateral public.approval__internal_user_summary(du.app_user_id) us
        on true
  )
  select
    (s.template_code || ':' || s.request_id::text)::text as item_uid,
    s.template_code::text as source_kind,
    s.request_id::text as source_id,
    ('[' || s.request_code || '] ' || s.title)::text as title,
    coalesce(nullif(s.current_node_title, ''), s.template_name)::text as subtitle,
    coalesce(us.display_name, s.user_display_name)::text as requester_name,
    us.employee_code::text as requester_code,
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
      'early_close_on_disburse', s.early_close_on_disburse,
      'branch_id', s.branch_id,
      'branch_code', s.br_code,
      'branch_name', s.br_name
    ) as meta
    from visible s
    left join user_map us
      on us.app_user_id = s.requester_app_user_id
   where (
     v_search_like is null
     or pg_catalog.lower(s.request_code) like v_search_like escape '\'
     or pg_catalog.lower(s.title) like v_search_like escape '\'
     or pg_catalog.lower(coalesce(s.summary, '')) like v_search_like escape '\'
     or pg_catalog.lower(coalesce(us.display_name, s.user_display_name)) like v_search_like escape '\'
     or pg_catalog.lower(coalesce(us.employee_code, '')) like v_search_like escape '\'
     or pg_catalog.lower(coalesce(s.proj_name, '')) like v_search_like escape '\'
     or pg_catalog.lower(coalesce(s.br_name, '')) like v_search_like escape '\'
     or pg_catalog.lower(coalesce(s.br_code, '')) like v_search_like escape '\'
   );
end;
$function$;

revoke all on function public.approval__internal_dynamic_inbox_rows_v2(uuid, uuid, text, text, text, uuid)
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
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select *
    from public.approval__internal_dynamic_inbox_rows_v2(
      p_auth_subject,
      p_app_user_id,
      p_source_kind,
      p_project_id,
      p_search,
      null::uuid
    );
$function$;

revoke all on function public.approval__internal_dynamic_inbox_rows(uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;

-- 4.9 Upgrade public Approval RPCs (service_role-only, zero ambiguous overloads)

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
        'is_spending_flow', (t.category in ('FINANCE_SPENDING', 'STAFF_ADVANCE')),
        'requires_bod_approval', t.requires_bod_approval,
        'supports_settlement', t.supports_settlement,
        'supports_project_scope', t.supports_project_scope,
        'supports_branch_scope', t.supports_branch_scope,
        'requires_branch_scope', t.requires_branch_scope,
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
      'is_spending_flow', (v_tpl.category in ('FINANCE_SPENDING', 'STAFF_ADVANCE')),
      'requires_bod_approval', v_tpl.requires_bod_approval,
      'supports_settlement', v_tpl.supports_settlement,
      'supports_project_scope', v_tpl.supports_project_scope,
      'supports_branch_scope', v_tpl.supports_branch_scope,
      'requires_branch_scope', v_tpl.requires_branch_scope,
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
  v_branch_id uuid := null;
  v_branch_code text := null;
  v_branch_kind text := null;
  v_form jsonb;
  v_has_phys boolean := false;
  v_has_intang boolean := false;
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
  if nullif(pg_catalog.btrim(coalesce(v_ctx->>'branch_id', '')), '') is not null then
    v_branch_id := (pg_catalog.btrim(v_ctx->>'branch_id'))::uuid;
    select b.branch_code, b.branch_kind
      into v_branch_code, v_branch_kind
      from public.attendance_branches b
     where b.branch_id = v_branch_id;
  end if;

  v_form := coalesce(v_ctx->'form_data', v_ctx->'form_data_json', '{}'::jsonb);
  if pg_catalog.jsonb_typeof(v_form->'items') = 'array' then
    select coalesce(pg_catalog.bool_or(pg_catalog.upper(pg_catalog.btrim(coalesce(it->>'item_kind', ''))) = 'PHYSICAL_ASSET'), false),
           coalesce(pg_catalog.bool_or(pg_catalog.upper(pg_catalog.btrim(coalesce(it->>'item_kind', ''))) = 'INTANGIBLE_ASSET'), false)
      into v_has_phys, v_has_intang
      from pg_catalog.jsonb_array_elements(v_form->'items') as it;
  end if;

  v_eval_ctx := pg_catalog.jsonb_build_object(
    'template_code', v_tpl.code,
    'project_id', v_proj_id,
    'branch_id', v_branch_id,
    'branch_code', v_branch_code,
    'branch_kind', v_branch_kind,
    'has_physical_asset', v_has_phys,
    'has_intangible_asset', v_has_intang,
    'amount_vnd', coalesce((v_ctx->>'amount_vnd')::numeric, 0),
    'early_close_on_disburse', coalesce((v_ctx->>'early_close_on_disburse')::boolean, false),
    'settlement_mode', coalesce(v_ctx->>'settlement_mode', 'NONE'),
    'form_data', v_form,
    'form', v_form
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
              'display_name', coalesce(us.display_name, u.display_name, case when r.is_ai then 'AI Agent' else null end),
              'employee_code', us.employee_code,
              'delegated_from_app_user_id', r.original_app_user_id,
              'resolved_source_kind', r.resolved_source_kind
            )
          ),
          '[]'::jsonb
        )
          into v_assignees
          from public.approval__internal_resolve_node_assignees_v2(v_node, v_tpl.code, v_req_uid, v_proj_id, v_branch_id) r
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

-- Drop old 12-arg overload of approval_create_or_update_request_v1 so PostgREST has zero ambiguity
drop function if exists public.approval_create_or_update_request_v1(
  text, uuid, uuid, integer, text, text, text, uuid, numeric, text, jsonb, text
);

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
  p_idempotency_key text default null,
  p_branch_id uuid default null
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
  v_branch_id uuid := p_branch_id;
  v_raw_form_branch text;
  v_item jsonb;
  v_item_kind text;
  v_item_cat text;
  v_settlement_mode text;
  v_code text;
begin
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if pg_catalog.jsonb_typeof(v_form) <> 'object' or v_amount < 0 or pg_catalog.length(v_summary) > 2000 then
    raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
  end if;

  perform public.asset__internal_assert_no_secret(v_title);
  perform public.asset__internal_assert_no_secret(v_summary);
  perform public.asset__internal_assert_no_secret(v_form::text);

  if pg_catalog.jsonb_typeof(v_form->'items') = 'array' then
    for v_item in select value from pg_catalog.jsonb_array_elements(v_form->'items')
    loop
      if pg_catalog.jsonb_typeof(v_item) <> 'object' then
        raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
      end if;
      v_item_kind := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_item->>'item_kind', ''))), '');
      if v_item_kind is not null and v_item_kind not in ('PHYSICAL_ASSET', 'INTANGIBLE_ASSET', 'CONSUMABLE_OR_SERVICE') then
        raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
      end if;
      v_item_cat := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_item->>'cost_category_code', ''))), '');
      if v_item_cat is not null and v_item_cat not in (
        'KITCHEN_APPLIANCE', 'FURNITURE', 'COOLING_ELECTRICAL', 'IT_HARDWARE', 'OFFICE_EQUIPMENT',
        'TELECOM_SIM', 'UNIFORM_PPE', 'SOFTWARE_LICENSE', 'DOMAIN_HOSTING', 'DIGITAL_CERT',
        'RENT_FACILITY', 'UTILITIES', 'STATIONERY', 'REPAIR_MAINTENANCE', 'OTHER'
      ) then
        raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
      end if;
    end loop;
  end if;

  if v_branch_id is null then
    v_raw_form_branch := nullif(pg_catalog.btrim(coalesce(v_form->>'branch_id', v_form->>'from_branch_id', '')), '');
    if v_raw_form_branch is not null then
      if v_raw_form_branch !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
        raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
      end if;
      v_branch_id := v_raw_form_branch::uuid;
    end if;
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

    if v_tpl.supports_branch_scope then
      if v_branch_id is null and v_project_id is not null then
        select p.branch_id
          into v_branch_id
          from public.direct_entry_projects p
         where p.project_id = v_project_id;
      end if;
      if v_branch_id is not null and not exists (
        select 1 from public.attendance_branches b where b.branch_id = v_branch_id
      ) then
        raise exception 'APPROVAL_BRANCH_NOT_FOUND' using errcode = '22023';
      end if;
    else
      v_branch_id := null;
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
      branch_id,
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
      v_branch_id,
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

    select t.*
      into v_tpl
      from public.approval_templates t
     where t.template_id = v_req.template_id;

    if v_tpl.supports_branch_scope then
      if v_branch_id is null then
        v_branch_id := v_req.branch_id;
      end if;
      if v_branch_id is null and coalesce(v_project_id, v_req.project_id) is not null then
        select p.branch_id
          into v_branch_id
          from public.direct_entry_projects p
         where p.project_id = coalesce(v_project_id, v_req.project_id);
      end if;
      if v_branch_id is not null and not exists (
        select 1 from public.attendance_branches b where b.branch_id = v_branch_id
      ) then
        raise exception 'APPROVAL_BRANCH_NOT_FOUND' using errcode = '22023';
      end if;
    else
      v_branch_id := null;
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
           branch_id = v_branch_id,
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

revoke all on function public.approval_create_or_update_request_v1(
  text, uuid, uuid, integer, text, text, text, uuid, numeric, text, jsonb, text, uuid
) from public, anon, authenticated, service_role;
grant execute on function public.approval_create_or_update_request_v1(
  text, uuid, uuid, integer, text, text, text, uuid, numeric, text, jsonb, text, uuid
) to service_role;

-- Enforce requires_branch_scope & ASSET_TRANSFER / ASSET_DISPOSAL preflight on submit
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
  v_tpl public.approval_templates%rowtype;
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_next_iter integer;
  v_trigger text;
  v_resubmit_mode text;
  v_start_pos integer := 1;
  v_entry_key text;
  v_adv jsonb;
  v_raw_asset_id text;
  v_raw_asset_code text;
  v_to_branch_raw text;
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

  select t.*
    into v_tpl
    from public.approval_templates t
   where t.template_id = v_req.template_id;

  if v_tpl.requires_branch_scope and v_req.branch_id is null then
    raise exception 'APPROVAL_BRANCH_REQUIRED' using errcode = '22023';
  end if;

  if v_req.template_code in ('ASSET_TRANSFER', 'ASSET_DISPOSAL') then
    v_raw_asset_id := nullif(pg_catalog.btrim(coalesce(v_req.form_data_json->>'asset_id', '')), '');
    v_raw_asset_code := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_req.form_data_json->>'asset_code', ''))), '');
    if v_raw_asset_id is null and v_raw_asset_code is null then
      raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
    end if;
    if public.asset__internal_resolve_asset_id(coalesce(v_raw_asset_id, v_raw_asset_code)) is null
       and public.asset__internal_resolve_asset_id(v_raw_asset_code) is null then
      raise exception 'ASSET_NOT_FOUND' using errcode = 'P0002';
    end if;

    if v_req.template_code = 'ASSET_TRANSFER' then
      v_to_branch_raw := nullif(pg_catalog.btrim(coalesce(v_req.form_data_json->>'to_branch_id', '')), '');
      if v_to_branch_raw is null
         or v_to_branch_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
         or not exists (select 1 from public.attendance_branches b where b.branch_id = v_to_branch_raw::uuid) then
        raise exception 'APPROVAL_INVALID_INPUT' using errcode = '22023';
      end if;
    end if;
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

-- Propagate branch_id to child supplement request in approval_decide_task_v1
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
          branch_id,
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
          v_req.branch_id,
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

-- Drop old 8-arg overload of approval_hub_list_inbox_v1 and expose 9-arg with p_branch_id
drop function if exists public.approval_hub_list_inbox_v1(
  text, uuid, text, text, text, text, integer, integer
);

create or replace function public.approval_hub_list_inbox_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_tab text default 'ACTION_REQUIRED',
  p_source_kind text default null,
  p_project_id text default null,
  p_search text default null,
  p_limit integer default 50,
  p_offset integer default 0,
  p_branch_id uuid default null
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
    'STAFF_SALARY_ADVANCE',
    'WORKDAY_RECONCILIATION',
    'WORKER_DISPUTE',
    'ASSET_TRANSFER',
    'ASSET_DISPOSAL'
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
     where p_branch_id is null
    union all
    select *
      from public.approval__internal_dynamic_inbox_rows_v2(
             v_user.auth_subject,
             v_user.app_user_id,
             v_source_kind,
             v_project_id,
             v_search,
             p_branch_id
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

revoke all on function public.approval_hub_list_inbox_v1(
  text, uuid, text, text, text, text, integer, integer, uuid
) from public, anon, authenticated, service_role;
grant execute on function public.approval_hub_list_inbox_v1(
  text, uuid, text, text, text, text, integer, integer, uuid
) to service_role;

-- 4.10 Seed / Update Templates & Publish PROCUREMENT_EXPENSE v2 + ASSET_TRANSFER + ASSET_DISPOSAL
do $seed_phase2_templates$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_pe_id uuid;
  v_pe_next_ver integer;
  v_pe_blueprint jsonb;
  v_at_id uuid;
  v_ad_id uuid;
  v_asset_blueprint jsonb;
begin
  update public.approval_templates
     set supports_branch_scope = true,
         requires_branch_scope = true,
         updated_at = v_now
   where code = 'PROCUREMENT_EXPENSE'
   returning template_id into v_pe_id;

  update public.approval_templates
     set supports_branch_scope = true,
         requires_branch_scope = false,
         updated_at = v_now
   where code in ('PROJECT_SMALL_EXPENSE', 'PROJECT_LAUNCH_ONBOARDING');

  if v_pe_id is not null then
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
          'node_key', 'branch_manager_review',
          'title', 'Truong chi nhanh xac nhan',
          'node_type', 'APPROVAL',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', false,
          'run_if_json', null,
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'BRANCH_MANAGER',
            'fallback_kind', 'ADMIN_FALLBACK',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 2,
          'node_key', 'bod_approval',
          'title', 'Ban Giam Doc phe duyet chi phi',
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
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 3,
          'node_key', 'finance_disburse',
          'title', 'Ke toan giai ngan chi phi',
          'node_type', 'ACTION_DISBURSE',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', false,
          'run_if_json', null,
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'MODULE_ROLE',
            'module_code', 'approvals',
            'role_code', 'APPROVAL_FINANCE_REVIEWER',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 4,
          'node_key', 'submit_settlement_evidence',
          'title', 'Nguoi de xuat nop hoa don quyet toan',
          'node_type', 'ACTION_SUBMIT_EVIDENCE',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', true,
          'run_if_json', pg_catalog.jsonb_build_object(
            '!=', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('var', 'early_close_on_disburse'), true)
          ),
          'assignee_spec', pg_catalog.jsonb_build_object('source', 'REQUESTER')
        ),
        pg_catalog.jsonb_build_object(
          'node_position', 5,
          'node_key', 'finance_settlement_review',
          'title', 'Ke toan doi soat quyet toan',
          'node_type', 'REVIEW',
          'consensus_mode', 'PARALLEL_ANY',
          'requires_bod_role', false,
          'allow_self_approve', false,
          'run_if_json', pg_catalog.jsonb_build_object(
            '!=', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('var', 'early_close_on_disburse'), true)
          ),
          'assignee_spec', pg_catalog.jsonb_build_object(
            'source', 'MODULE_ROLE',
            'module_code', 'approvals',
            'role_code', 'APPROVAL_FINANCE_REVIEWER',
            'fallback_policy', 'ADMIN_FALLBACK'
          )
        )
      )
    );

    update public.approval_workflow_versions
       set status = 'ARCHIVED',
           updated_at = v_now
     where template_id = v_pe_id
       and status = 'PUBLISHED';

    select coalesce(pg_catalog.max(version_number), 0) + 1
      into v_pe_next_ver
      from public.approval_workflow_versions
     where template_id = v_pe_id;

    insert into public.approval_workflow_versions (
      template_id,
      version_number,
      status,
      title,
      blueprint_json,
      published_at
    )
    values (
      v_pe_id,
      v_pe_next_ver,
      'PUBLISHED',
      'Quy trinh mua sam theo Chi nhanh v2 (5 buoc, khong AI Precheck)',
      v_pe_blueprint,
      v_now
    );
  end if;

  v_asset_blueprint := pg_catalog.jsonb_build_object(
    'form_schema', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('key', 'asset_code', 'label', 'Ma tai san', 'type', 'text', 'required', true),
      pg_catalog.jsonb_build_object('key', 'reason', 'label', 'Ly do de xuat', 'type', 'textarea', 'required', true)
    ),
    'settings', pg_catalog.jsonb_build_object(
      'resubmit_mode', 'RESUME_AT_NODE',
      'allow_early_close_on_disburse', false,
      'over_budget_policy', 'NONE'
    ),
    'nodes', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'node_position', 1,
        'node_key', 'branch_manager_review',
        'title', 'Truong chi nhanh xac nhan',
        'node_type', 'APPROVAL',
        'consensus_mode', 'PARALLEL_ANY',
        'requires_bod_role', false,
        'allow_self_approve', false,
        'run_if_json', null,
        'assignee_spec', pg_catalog.jsonb_build_object(
          'source', 'BRANCH_MANAGER',
          'fallback_kind', 'ADMIN_FALLBACK',
          'fallback_policy', 'ADMIN_FALLBACK'
        )
      ),
      pg_catalog.jsonb_build_object(
        'node_position', 2,
        'node_key', 'bod_approval',
        'title', 'Ban Giam Doc phe duyet',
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

  insert into public.approval_templates (
    code,
    name,
    description,
    category,
    requires_bod_approval,
    supports_settlement,
    supports_project_scope,
    supports_branch_scope,
    requires_branch_scope,
    active
  )
  values (
    'ASSET_TRANSFER',
    'Luan chuyen tai san giua chi nhanh',
    'De xuat dieu chuyen tai san, CCDC hoac SIM giua cac chi nhanh va HO (khong chi tien).',
    'OPERATIONS',
    false,
    false,
    false,
    true,
    true,
    true
  )
  on conflict (code) do update
     set supports_branch_scope = true,
         requires_branch_scope = true,
         active = true,
         updated_at = v_now
  returning template_id into v_at_id;

  insert into public.approval_workflow_versions (
    template_id,
    version_number,
    status,
    title,
    blueprint_json,
    published_at
  )
  values (
    v_at_id,
    1,
    'PUBLISHED',
    'Quy trinh luan chuyen tai san v1 (2 buoc)',
    v_asset_blueprint,
    v_now
  )
  on conflict (template_id, version_number) do nothing;

  insert into public.approval_templates (
    code,
    name,
    description,
    category,
    requires_bod_approval,
    supports_settlement,
    supports_project_scope,
    supports_branch_scope,
    requires_branch_scope,
    active
  )
  values (
    'ASSET_DISPOSAL',
    'Thanh ly / Bao hong / Bao mat tai san',
    'De xuat thanh ly, huy hoac bao mat tai san va CCDC cua chi nhanh.',
    'OPERATIONS',
    false,
    false,
    false,
    true,
    true,
    true
  )
  on conflict (code) do update
     set supports_branch_scope = true,
         requires_branch_scope = true,
         active = true,
         updated_at = v_now
  returning template_id into v_ad_id;

  insert into public.approval_workflow_versions (
    template_id,
    version_number,
    status,
    title,
    blueprint_json,
    published_at
  )
  values (
    v_ad_id,
    1,
    'PUBLISHED',
    'Quy trinh thanh ly / bao mat tai san v1 (2 buoc)',
    v_asset_blueprint,
    v_now
  )
  on conflict (template_id, version_number) do nothing;
end
$seed_phase2_templates$;

-- =============================================================================
-- SECTION 5: Phase 3 Asset Internal Helpers (0 EXECUTE grants)
-- =============================================================================

create or replace function public.asset__internal_actor_access(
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
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_branch_access jsonb;
  v_person_id uuid := null;
  v_is_admin_or_bod boolean;
  v_is_hr_operator boolean;
  v_is_finance_viewer boolean;
  v_managed_ids jsonb;
begin
  begin
    v_branch_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);
  exception
    when sqlstate '42501' then
      raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
  end;

  select apl.person_id
    into v_person_id
    from public.organization_account_person_links apl
    join public.organization_persons op
      on op.person_id = apl.person_id
     and op.status = 'ACTIVE'
   where apl.app_user_id = p_app_user_id
     and apl.ended_at is null
     and apl.started_at <= v_now
   order by apl.started_at desc, apl.link_id desc
   limit 1;

  v_is_admin_or_bod := coalesce((v_branch_access->>'is_admin_or_bod')::boolean, false);
  v_is_hr_operator := coalesce((v_branch_access->>'is_hr_operator')::boolean, false);
  v_is_finance_viewer := coalesce((v_branch_access->>'is_finance_viewer')::boolean, false);
  v_managed_ids := coalesce(v_branch_access->'managed_branch_ids', '[]'::jsonb);

  return pg_catalog.jsonb_build_object(
    'tier', v_branch_access->>'tier',
    'my_person_id', v_person_id,
    'self_person_id', v_person_id,
    'is_admin_or_bod', v_is_admin_or_bod,
    'is_hr_operator', v_is_hr_operator,
    'is_finance_viewer', v_is_finance_viewer,
    'can_view_company_assets', (
      v_is_admin_or_bod
      or v_is_hr_operator
      or v_is_finance_viewer
      or pg_catalog.jsonb_array_length(v_managed_ids) > 0
    ),
    'can_manage_company_assets', (
      v_is_admin_or_bod
      or v_is_hr_operator
      or pg_catalog.jsonb_array_length(v_managed_ids) > 0
    ),
    'can_manage_assets', (
      v_is_admin_or_bod
      or v_is_hr_operator
      or pg_catalog.jsonb_array_length(v_managed_ids) > 0
    ),
    'can_assign_assets', (
      v_is_admin_or_bod
      or v_is_hr_operator
      or pg_catalog.jsonb_array_length(v_managed_ids) > 0
    ),
    'can_intake_assets', (
      v_is_admin_or_bod
      or v_is_hr_operator
      or pg_catalog.jsonb_array_length(v_managed_ids) > 0
    ),
    'can_verify_stocktake', (
      v_is_admin_or_bod
      or v_is_hr_operator
      or v_is_finance_viewer
      or pg_catalog.jsonb_array_length(v_managed_ids) > 0
    ),
    'managed_branch_ids', v_managed_ids,
    'today_vn', v_branch_access->>'today_vn'
  );
end;
$function$;

revoke all on function public.asset__internal_actor_access(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.asset__internal_next_code(
  p_asset_class text,
  p_now timestamptz
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_prefix text := case when p_asset_class = 'INTANGIBLE' then 'BQ' else 'TS' end;
  v_year integer := extract(year from (coalesce(p_now, pg_catalog.clock_timestamp()) at time zone 'Asia/Ho_Chi_Minh'))::integer;
  v_seq integer;
begin
  insert into public.company_asset_counters (prefix, year_num, last_seq)
  values (v_prefix, v_year, 1)
  on conflict (prefix, year_num) do update
     set last_seq = public.company_asset_counters.last_seq + 1
  returning last_seq into v_seq;

  return v_prefix || '-' || v_year::text || '-' || pg_catalog.lpad(v_seq::text, greatest(4, pg_catalog.length(v_seq::text)), '0');
end;
$function$;

revoke all on function public.asset__internal_next_code(text, timestamp with time zone)
  from public, anon, authenticated, service_role;

create or replace function public.asset__internal_resolve_asset_id(
  p_asset_ref text
)
returns uuid
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_ref text := nullif(pg_catalog.btrim(coalesce(p_asset_ref, '')), '');
  v_id uuid := null;
begin
  if v_ref is null then
    return null;
  end if;

  if v_ref ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    select a.asset_id
      into v_id
      from public.company_assets a
     where a.asset_id = v_ref::uuid;
  else
    select a.asset_id
      into v_id
      from public.company_assets a
     where a.asset_code = pg_catalog.upper(v_ref);
  end if;

  return v_id;
end;
$function$;

revoke all on function public.asset__internal_resolve_asset_id(text)
  from public, anon, authenticated, service_role;

create or replace function public.asset__internal_asset_summary_json(
  p_asset_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_a public.company_assets%rowtype;
  v_b public.attendance_branches%rowtype;
  v_w public.branch_warehouses%rowtype;
  v_stocktake_name text := null;
  v_active_holders jsonb := '[]'::jsonb;
begin
  select a.*
    into v_a
    from public.company_assets a
   where a.asset_id = p_asset_id;

  if not found then
    return null;
  end if;

  select b.* into v_b from public.attendance_branches b where b.branch_id = v_a.branch_id;
  select w.* into v_w from public.branch_warehouses w where w.warehouse_id = v_a.warehouse_id;

  if v_a.last_stocktake_by_user_id is not null then
    v_stocktake_name := (public.branch__internal_person_summary(v_a.last_stocktake_by_user_id))->>'display_name';
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'holding_id', h.holding_id,
        'holder_person_id', h.holder_person_id,
        'holder_name', op.full_name,
        'holder_employee_code', op.employee_code,
        'assigned_quantity', h.assigned_quantity,
        'seat_or_sub_identifier', h.seat_or_sub_identifier,
        'assigned_at', public.branch__internal_iso_utc(h.assigned_at),
        'acknowledged_at', public.branch__internal_iso_utc(h.acknowledged_at),
        'handover_note', h.handover_note,
        'version', h.version
      )
      order by h.assigned_at desc, h.holding_id desc
    ),
    '[]'::jsonb
  )
    into v_active_holders
    from public.company_asset_holdings h
    join public.organization_persons op
      on op.person_id = h.holder_person_id
   where h.asset_id = v_a.asset_id
     and h.returned_at is null;

  return pg_catalog.jsonb_build_object(
    'asset_id', v_a.asset_id,
    'asset_code', v_a.asset_code,
    'branch_id', v_a.branch_id,
    'branch_code', v_b.branch_code,
    'branch_name', v_b.display_name,
    'branch_kind', v_b.branch_kind,
    'warehouse_id', v_a.warehouse_id,
    'warehouse_code', v_w.warehouse_code,
    'warehouse_name', v_w.display_name,
    'warehouse_kind', v_w.warehouse_kind,
    'asset_class', v_a.asset_class,
    'tracking_mode', v_a.tracking_mode,
    'cost_category_code', v_a.cost_category_code,
    'display_name', v_a.display_name,
    'description', v_a.description,
    'status', v_a.status,
    'total_quantity', v_a.total_quantity,
    'available_quantity', v_a.available_quantity,
    'assigned_quantity', greatest(0, v_a.total_quantity - v_a.available_quantity),
    'purchase_cost_vnd', v_a.purchase_cost_vnd,
    'purchase_date', v_a.purchase_date::text,
    'vendor_name', v_a.vendor_name,
    'serial_or_imei', v_a.serial_or_imei,
    'brand_model', v_a.brand_model,
    'warranty_expires_on', v_a.warranty_expires_on::text,
    'sim_phone_number', v_a.sim_phone_number,
    'sim_carrier', v_a.sim_carrier,
    'sim_kind', v_a.sim_kind,
    'account_identifier', v_a.account_identifier,
    'credential_vault_ref', v_a.credential_vault_ref,
    'billing_cycle', v_a.billing_cycle,
    'renewal_cost_vnd', v_a.renewal_cost_vnd,
    'expires_on', v_a.expires_on::text,
    'auto_renew', v_a.auto_renew,
    'source_approval_request_id', v_a.source_approval_request_id,
    'source_approval_line_index', v_a.source_approval_line_index,
    'last_stocktake_at', public.branch__internal_iso_utc(v_a.last_stocktake_at),
    'last_stocktake_by_user_id', v_a.last_stocktake_by_user_id,
    'last_stocktake_by_name', v_stocktake_name,
    'active_holders', v_active_holders,
    'version', v_a.version,
    'created_at', public.branch__internal_iso_utc(v_a.created_at),
    'updated_at', public.branch__internal_iso_utc(v_a.updated_at)
  );
end;
$function$;

revoke all on function public.asset__internal_asset_summary_json(uuid)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 6: Phase 3 Self-Authorizing service_role-Only Asset RPCs
-- =============================================================================

-- 6.1 public.asset_get_access_v1
create or replace function public.asset_get_access_v1(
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
  return public.asset__internal_actor_access(p_auth_subject, p_app_user_id);
end;
$function$;

revoke all on function public.asset_get_access_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_get_access_v1(uuid, uuid)
  to service_role;

-- 6.2 public.asset_list_v1
create or replace function public.asset_list_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_filter jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb := public.asset__internal_actor_access(p_auth_subject, p_app_user_id);
  v_filter jsonb := coalesce(p_filter, '{}'::jsonb);
  v_can_view_company boolean := coalesce((v_access->>'can_view_company_assets')::boolean, false);
  v_is_global boolean := (
    coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_hr_operator')::boolean, false)
    or coalesce((v_access->>'is_finance_viewer')::boolean, false)
  );
  v_managed_ids uuid[] := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );
  v_my_person_id uuid := nullif(v_access->>'my_person_id', '')::uuid;
  v_scope text;
  v_branch_id uuid := null;
  v_warehouse_id uuid := null;
  v_asset_class text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_filter->>'asset_class', ''))), '');
  v_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_filter->>'status', ''))), '');
  v_cat text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_filter->>'cost_category_code', ''))), '');
  v_q text := nullif(pg_catalog.btrim(coalesce(v_filter->>'q', '')), '');
  v_q_like text := null;
  v_limit integer := coalesce((v_filter->>'limit')::integer, 50);
  v_offset integer := coalesce((v_filter->>'offset')::integer, 0);
  v_total_count integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_kpis jsonb;
  v_my_active_cnt integer := 0;
  v_my_unack_cnt integer := 0;
  v_pending_intakes_cnt integer := 0;
begin
  if pg_catalog.jsonb_typeof(v_filter) <> 'object' then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  v_scope := coalesce(
    nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_filter->>'scope', ''))), ''),
    case when v_can_view_company then 'COMPANY' else 'MY_HOLDINGS' end
  );

  if v_scope not in ('MY_HOLDINGS', 'COMPANY') then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  if v_scope = 'COMPANY' and not v_can_view_company then
    raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
  end if;

  if nullif(pg_catalog.btrim(coalesce(v_filter->>'branch_id', '')), '') is not null then
    v_branch_id := (pg_catalog.btrim(v_filter->>'branch_id'))::uuid;
    if v_scope = 'COMPANY' and not v_is_global and not (v_branch_id = any(v_managed_ids)) then
      raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
    end if;
  end if;

  if nullif(pg_catalog.btrim(coalesce(v_filter->>'warehouse_id', '')), '') is not null then
    v_warehouse_id := (pg_catalog.btrim(v_filter->>'warehouse_id'))::uuid;
  end if;

  if v_asset_class is not null and v_asset_class not in ('PHYSICAL', 'INTANGIBLE') then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  if v_status is not null and v_status not in ('IN_STOCK', 'IN_USE', 'MAINTENANCE', 'DISPOSED', 'LOST', 'EXPIRED') then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  if v_limit < 1 or v_limit > 100 or v_offset < 0 or v_offset > 100000 then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  if v_q is not null then
    v_q_like := '%' || pg_catalog.replace(
      pg_catalog.replace(pg_catalog.replace(pg_catalog.lower(v_q), '\', '\\'), '%', '\%'),
      '_', '\_'
    ) || '%';
  end if;

  if v_my_person_id is not null then
    select pg_catalog.count(*)::integer,
           pg_catalog.count(*) filter (where h.acknowledged_at is null)::integer
      into v_my_active_cnt, v_my_unack_cnt
      from public.company_asset_holdings h
     where h.holder_person_id = v_my_person_id
       and h.returned_at is null;
  end if;

  if v_can_view_company then
    select pg_catalog.count(*)::integer
      into v_pending_intakes_cnt
      from public.approval_requests r
      cross join lateral pg_catalog.jsonb_array_elements(
        case when pg_catalog.jsonb_typeof(r.form_data_json->'items') = 'array' then r.form_data_json->'items' else '[]'::jsonb end
      ) with ordinality as elem(item_json, ord)
     where r.template_code = 'PROCUREMENT_EXPENSE'
       and (r.status = 'COMPLETED' or r.disbursed_amount_vnd > 0)
       and r.branch_id is not null
       and (v_is_global or r.branch_id = any(v_managed_ids))
       and (v_branch_id is null or r.branch_id = v_branch_id)
       and pg_catalog.upper(pg_catalog.btrim(coalesce(elem.item_json->>'item_kind', ''))) in ('PHYSICAL_ASSET', 'INTANGIBLE_ASSET')
       and not exists (
         select 1
           from public.company_assets ca
          where ca.source_approval_request_id = r.request_id
            and ca.source_approval_line_index = (elem.ord - 1)::integer
       );
  end if;

  with scoped_assets as (
    select a.asset_id,
           a.asset_class,
           a.status,
           a.updated_at,
           a.asset_code
      from public.company_assets a
     where (
       case
         when v_scope = 'MY_HOLDINGS' then
           v_my_person_id is not null
           and exists (
             select 1
               from public.company_asset_holdings h
              where h.asset_id = a.asset_id
                and h.holder_person_id = v_my_person_id
                and h.returned_at is null
           )
         else
           (v_is_global or a.branch_id = any(v_managed_ids))
       end
     )
       and (v_branch_id is null or a.branch_id = v_branch_id)
       and (v_warehouse_id is null or a.warehouse_id = v_warehouse_id)
       and (v_asset_class is null or a.asset_class = v_asset_class)
       and (v_status is null or a.status = v_status)
       and (v_cat is null or a.cost_category_code = v_cat)
       and (
         v_q_like is null
         or pg_catalog.lower(a.asset_code) like v_q_like escape '\'
         or pg_catalog.lower(a.display_name) like v_q_like escape '\'
         or pg_catalog.lower(coalesce(a.serial_or_imei, '')) like v_q_like escape '\'
         or pg_catalog.lower(coalesce(a.sim_phone_number, '')) like v_q_like escape '\'
         or pg_catalog.lower(coalesce(a.account_identifier, '')) like v_q_like escape '\'
         or pg_catalog.lower(coalesce(a.brand_model, '')) like v_q_like escape '\'
         or exists (
           select 1
             from public.company_asset_holdings h2
             join public.organization_persons op2
               on op2.person_id = h2.holder_person_id
            where h2.asset_id = a.asset_id
              and h2.returned_at is null
              and (v_scope = 'COMPANY' or h2.holder_person_id = v_my_person_id)
              and (
                pg_catalog.lower(op2.full_name) like v_q_like escape '\'
                or pg_catalog.lower(op2.employee_code) like v_q_like escape '\'
              )
         )
       )
  ),
  paged as (
    select sa.asset_id
      from scoped_assets sa
     order by sa.updated_at desc, sa.asset_code desc
     limit v_limit
    offset v_offset
  )
  select
    (select pg_catalog.count(*)::integer from scoped_assets),
    pg_catalog.jsonb_build_object(
      'total_assets', (select pg_catalog.count(*)::integer from scoped_assets),
      'physical_count', (select pg_catalog.count(*) filter (where asset_class = 'PHYSICAL')::integer from scoped_assets),
      'intangible_count', (select pg_catalog.count(*) filter (where asset_class = 'INTANGIBLE')::integer from scoped_assets),
      'in_stock_count', (select pg_catalog.count(*) filter (where status = 'IN_STOCK')::integer from scoped_assets),
      'in_use_count', (select pg_catalog.count(*) filter (where status = 'IN_USE')::integer from scoped_assets),
      'maintenance_count', (select pg_catalog.count(*) filter (where status = 'MAINTENANCE')::integer from scoped_assets),
      'my_active_holdings_count', coalesce(v_my_active_cnt, 0),
      'my_unacknowledged_count', coalesce(v_my_unack_cnt, 0),
      'pending_intakes_count', coalesce(v_pending_intakes_cnt, 0)
    ),
    coalesce(
      (
        select pg_catalog.jsonb_agg(
          case
            when v_scope = 'MY_HOLDINGS' then
              pg_catalog.jsonb_set(
                s.summary_json,
                '{active_holders}',
                coalesce(
                  (
                    select pg_catalog.jsonb_agg(elem)
                      from pg_catalog.jsonb_array_elements(
                        coalesce(s.summary_json->'active_holders', '[]'::jsonb)
                      ) as elem
                     where v_my_person_id is not null
                       and (elem->>'holder_person_id')::uuid = v_my_person_id
                  ),
                  '[]'::jsonb
                ),
                true
              )
            else
              s.summary_json
          end
        )
          from paged p
          cross join lateral (
            select public.asset__internal_asset_summary_json(p.asset_id) as summary_json
          ) s
      ),
      '[]'::jsonb
    )
    into v_total_count, v_kpis, v_items;

  v_total_count := coalesce(v_total_count, 0);

  return pg_catalog.jsonb_build_object(
    'access', v_access,
    'viewer', v_access,
    'scope', v_scope,
    'kpis', v_kpis,
    'total', v_total_count,
    'total_count', v_total_count,
    'limit', v_limit,
    'offset', v_offset,
    'has_more', (v_offset + pg_catalog.jsonb_array_length(v_items)) < v_total_count,
    'items', v_items,
    'branches', case
      when v_can_view_company then coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'branch_id', b.branch_id,
            'branch_code', b.branch_code,
            'display_name', b.display_name,
            'branch_kind', b.branch_kind
          )
          order by (case when b.branch_kind = 'HO' then 0 else 1 end) asc, b.display_name asc
        )
        from public.attendance_branches b
        where b.lifecycle_status <> 'ARCHIVED'
          and (v_is_global or b.branch_id = any(v_managed_ids))
      ), '[]'::jsonb)
      else '[]'::jsonb
    end,
    'warehouses', case
      when v_can_view_company then coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'warehouse_id', w.warehouse_id,
            'branch_id', w.branch_id,
            'warehouse_code', w.warehouse_code,
            'display_name', w.display_name,
            'warehouse_kind', w.warehouse_kind,
            'active', w.active
          )
          order by w.is_default desc, w.warehouse_code asc
        )
        from public.branch_warehouses w
        join public.attendance_branches b on b.branch_id = w.branch_id
        where w.active = true
          and b.lifecycle_status <> 'ARCHIVED'
          and (v_is_global or w.branch_id = any(v_managed_ids))
      ), '[]'::jsonb)
      else '[]'::jsonb
    end,
    'person_options', case
      when v_can_view_company then coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'person_id', op.person_id,
            'display_name', op.full_name,
            'employee_code', op.employee_code
          )
          order by op.full_name asc, op.employee_code asc
        )
        from public.organization_persons op
        where op.status = 'ACTIVE'
      ), '[]'::jsonb)
      else '[]'::jsonb
    end
  );
end;
$function$;

revoke all on function public.asset_list_v1(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_list_v1(uuid, uuid, jsonb)
  to service_role;

-- 6.3 public.asset_get_detail_v1 (accepts UUID asset_id OR asset_code for QR scan!)
create or replace function public.asset_get_detail_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_asset_ref text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb := public.asset__internal_actor_access(p_auth_subject, p_app_user_id);
  v_asset_id uuid := public.asset__internal_resolve_asset_id(p_asset_ref);
  v_a public.company_assets%rowtype;
  v_is_global_view boolean := (
    coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_hr_operator')::boolean, false)
    or coalesce((v_access->>'is_finance_viewer')::boolean, false)
  );
  v_is_global_manage boolean := (
    coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_hr_operator')::boolean, false)
  );
  v_managed_ids uuid[] := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );
  v_my_person_id uuid := nullif(v_access->>'my_person_id', '')::uuid;
  v_is_branch_mgr boolean := false;
  v_is_holder boolean := false;
  v_asset_json jsonb;
  v_active_holdings jsonb := '[]'::jsonb;
  v_historical_holdings jsonb := '[]'::jsonb;
  v_attachments jsonb := '[]'::jsonb;
  v_events jsonb := '[]'::jsonb;
begin
  if v_asset_id is null then
    raise exception 'ASSET_NOT_FOUND' using errcode = 'P0002';
  end if;

  select a.*
    into v_a
    from public.company_assets a
   where a.asset_id = v_asset_id;

  v_is_branch_mgr := (v_a.branch_id = any(v_managed_ids));
  if v_my_person_id is not null then
    v_is_holder := exists (
      select 1
        from public.company_asset_holdings h
       where h.asset_id = v_a.asset_id
         and h.holder_person_id = v_my_person_id
         and h.returned_at is null
    );
  end if;

  if not (v_is_global_view or v_is_branch_mgr or v_is_holder) then
    raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'holding_id', h.holding_id,
        'asset_id', h.asset_id,
        'holder_person_id', h.holder_person_id,
        'holder_name', op.full_name,
        'holder_employee_code', op.employee_code,
        'assigned_quantity', h.assigned_quantity,
        'seat_or_sub_identifier', h.seat_or_sub_identifier,
        'assigned_by_user_id', h.assigned_by_user_id,
        'assigned_by_name', (public.branch__internal_person_summary(h.assigned_by_user_id))->>'display_name',
        'assigned_at', public.branch__internal_iso_utc(h.assigned_at),
        'acknowledged_at', public.branch__internal_iso_utc(h.acknowledged_at),
        'handover_note', h.handover_note,
        'attachment_id', h.attachment_id,
        'is_my_holding', (v_my_person_id is not null and h.holder_person_id = v_my_person_id),
        'version', h.version
      )
      order by h.assigned_at desc, h.holding_id desc
    ),
    '[]'::jsonb
  )
    into v_active_holdings
    from public.company_asset_holdings h
    join public.organization_persons op
      on op.person_id = h.holder_person_id
   where h.asset_id = v_a.asset_id
     and h.returned_at is null
     and (v_is_global_view or v_is_branch_mgr or h.holder_person_id = v_my_person_id);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'holding_id', h.holding_id,
        'asset_id', h.asset_id,
        'holder_person_id', h.holder_person_id,
        'holder_name', op.full_name,
        'holder_employee_code', op.employee_code,
        'assigned_quantity', h.assigned_quantity,
        'seat_or_sub_identifier', h.seat_or_sub_identifier,
        'assigned_at', public.branch__internal_iso_utc(h.assigned_at),
        'acknowledged_at', public.branch__internal_iso_utc(h.acknowledged_at),
        'returned_at', public.branch__internal_iso_utc(h.returned_at),
        'return_condition', h.return_condition,
        'returned_to_warehouse_id', h.returned_to_warehouse_id,
        'returned_to_warehouse_name', rw.display_name,
        'handover_note', h.handover_note,
        'return_note', h.return_note,
        'version', h.version
      )
      order by h.returned_at desc, h.assigned_at desc
    ),
    '[]'::jsonb
  )
    into v_historical_holdings
    from public.company_asset_holdings h
    join public.organization_persons op
      on op.person_id = h.holder_person_id
    left join public.branch_warehouses rw
      on rw.warehouse_id = h.returned_to_warehouse_id
   where h.asset_id = v_a.asset_id
     and h.returned_at is not null
     and (v_is_global_view or v_is_branch_mgr or h.holder_person_id = v_my_person_id);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'attachment_id', att.attachment_id,
        'category', att.category,
        'title', att.title,
        'file_name', att.file_name,
        'mime_type', att.mime_type,
        'byte_size', att.byte_size,
        'uploaded_by_display_name', (public.branch__internal_person_summary(att.uploaded_by_user_id))->>'display_name',
        'created_at', public.branch__internal_iso_utc(att.created_at)
      )
      order by att.created_at desc
    ),
    '[]'::jsonb
  )
    into v_attachments
    from public.company_attachments att
   where att.owner_kind = 'ASSET'
     and att.owner_id = v_a.asset_id
     and att.deleted_at is null
     and (
       v_is_global_view
       or v_is_branch_mgr
       or att.category in ('ASSET_PHOTO', 'WARRANTY_CARD', 'GENERAL')
       or (
         v_my_person_id is not null
         and exists (
           select 1
             from public.company_asset_holdings h
            where h.asset_id = v_a.asset_id
              and h.holder_person_id = v_my_person_id
              and h.returned_at is null
              and h.attachment_id = att.attachment_id
         )
       )
     );

  if v_is_global_view or v_is_branch_mgr then
    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'event_id', ev.event_id,
          'event_kind', ev.event_kind,
          'holding_id', ev.holding_id,
          'summary', ev.summary,
          'payload_json', ev.payload_json,
          'actor_user_id', ev.actor_user_id,
          'actor_display_name', (public.branch__internal_person_summary(ev.actor_user_id))->>'display_name',
          'occurred_at', public.branch__internal_iso_utc(ev.occurred_at)
        )
        order by ev.occurred_at desc, ev.event_id desc
      ),
      '[]'::jsonb
    )
      into v_events
      from (
        select e.*
          from public.company_asset_events e
         where e.asset_id = v_a.asset_id
         order by e.occurred_at desc, e.event_id desc
         limit 100
      ) ev;
  end if;

  v_asset_json := public.asset__internal_asset_summary_json(v_a.asset_id);
  if not (v_is_global_view or v_is_branch_mgr) then
    v_asset_json := pg_catalog.jsonb_set(
      v_asset_json,
      '{active_holders}',
      coalesce(
        (
          select pg_catalog.jsonb_agg(elem)
            from pg_catalog.jsonb_array_elements(
              coalesce(v_asset_json->'active_holders', '[]'::jsonb)
            ) as elem
           where v_my_person_id is not null
             and (elem->>'holder_person_id')::uuid = v_my_person_id
        ),
        '[]'::jsonb
      ),
      true
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'access', v_access,
    'viewer', v_access || pg_catalog.jsonb_build_object(
      'can_manage_assets', (v_is_global_manage or v_is_branch_mgr),
      'can_assign_assets', (v_is_global_manage or v_is_branch_mgr),
      'can_intake_assets', (v_is_global_manage or v_is_branch_mgr),
      'can_verify_stocktake', (v_is_global_view or v_is_branch_mgr)
    ),
    'can_manage', (v_is_global_manage or v_is_branch_mgr),
    'can_verify_stocktake', (v_is_global_view or v_is_branch_mgr),
    'asset', v_asset_json,
    'active_holdings', v_active_holdings,
    'historical_holdings', v_historical_holdings,
    'attachments', v_attachments,
    'events', v_events,
    'branches', case
      when (v_is_global_view or v_is_branch_mgr) then coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'branch_id', b.branch_id,
            'branch_code', b.branch_code,
            'display_name', b.display_name,
            'branch_kind', b.branch_kind
          )
          order by (case when b.branch_kind = 'HO' then 0 else 1 end) asc, b.display_name asc
        )
        from public.attendance_branches b
        where b.lifecycle_status <> 'ARCHIVED'
      ), '[]'::jsonb)
      else '[]'::jsonb
    end,
    'warehouses', case
      when (v_is_global_view or v_is_branch_mgr) then coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'warehouse_id', w.warehouse_id,
            'branch_id', w.branch_id,
            'warehouse_code', w.warehouse_code,
            'display_name', w.display_name,
            'warehouse_kind', w.warehouse_kind,
            'active', w.active
          )
          order by w.is_default desc, w.warehouse_code asc
        )
        from public.branch_warehouses w
        join public.attendance_branches b on b.branch_id = w.branch_id
        where w.active = true
          and b.lifecycle_status <> 'ARCHIVED'
      ), '[]'::jsonb)
      else '[]'::jsonb
    end,
    'person_options', case
      when (v_is_global_manage or v_is_branch_mgr) then coalesce((
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'person_id', op.person_id,
            'display_name', op.full_name,
            'employee_code', op.employee_code
          )
          order by op.full_name asc, op.employee_code asc
        )
        from public.organization_persons op
        where op.status = 'ACTIVE'
      ), '[]'::jsonb)
      else '[]'::jsonb
    end
  );
end;
$function$;

revoke all on function public.asset_get_detail_v1(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_get_detail_v1(uuid, uuid, text)
  to service_role;

-- 6.4 public.asset_upsert_v1
create or replace function public.asset_upsert_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_payload jsonb,
  p_idempotency_key uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_access jsonb := public.asset__internal_actor_access(p_auth_subject, p_app_user_id);
  v_is_global_manage boolean := (
    coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_hr_operator')::boolean, false)
  );
  v_managed_ids uuid[] := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );
  v_fp text;
  v_idem public.company_asset_mutation_idempotency%rowtype;
  v_asset_id uuid := null;
  v_existing public.company_assets%rowtype;
  v_branch_id uuid;
  v_warehouse_id uuid := null;
  v_wh public.branch_warehouses%rowtype;
  v_asset_class text;
  v_tracking_mode text;
  v_cat text;
  v_name text;
  v_desc text;
  v_total_qty integer;
  v_assigned_qty integer := 0;
  v_cost bigint;
  v_purchase_date date := null;
  v_vendor_name text;
  v_serial text;
  v_brand text;
  v_warranty date := null;
  v_sim_phone text;
  v_sim_carrier text;
  v_sim_kind text;
  v_acct_ident text;
  v_vault_ref text;
  v_billing_cycle text;
  v_renewal_cost bigint := null;
  v_expires_on date := null;
  v_auto_renew boolean;
  v_expected_ver integer;
  v_code text;
  v_saved public.company_assets%rowtype;
  v_resp jsonb;
begin
  if p_idempotency_key is null or p_payload is null or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  perform public.asset__internal_assert_no_secret(p_payload::text);
  v_fp := public.asset__internal_fingerprint(p_payload);

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('company_asset_upsert'),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select *
    into v_idem
    from public.company_asset_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> v_fp or v_idem.operation_kind <> 'ASSET_UPSERT' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if nullif(pg_catalog.btrim(coalesce(p_payload->>'asset_id', '')), '') is not null then
    v_asset_id := public.asset__internal_resolve_asset_id(p_payload->>'asset_id');
    if v_asset_id is null then
      raise exception 'ASSET_NOT_FOUND' using errcode = 'P0002';
    end if;
  end if;

  if v_asset_id is null then
    v_branch_id := (nullif(pg_catalog.btrim(coalesce(p_payload->>'branch_id', '')), ''))::uuid;
    if v_branch_id is null then
      raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
    end if;
    if not (v_is_global_manage or v_branch_id = any(v_managed_ids)) then
      raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
    end if;

    v_asset_class := pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'asset_class', 'PHYSICAL')));
    v_tracking_mode := pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'tracking_mode', 'SERIALIZED')));
    v_cat := pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'cost_category_code', 'OTHER')));
    v_name := pg_catalog.btrim(coalesce(p_payload->>'display_name', ''));
    v_desc := pg_catalog.btrim(coalesce(p_payload->>'description', ''));
    v_total_qty := coalesce((p_payload->>'total_quantity')::integer, 1);
    v_cost := coalesce((p_payload->>'purchase_cost_vnd')::bigint, 0);

    if v_asset_class not in ('PHYSICAL', 'INTANGIBLE')
       or v_tracking_mode not in ('SERIALIZED', 'BULK')
       or v_name = '' or pg_catalog.length(v_name) > 240
       or v_total_qty < 1
       or (v_tracking_mode = 'SERIALIZED' and v_total_qty <> 1)
       or v_cost < 0 then
      raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
    end if;

    if nullif(pg_catalog.btrim(coalesce(p_payload->>'warehouse_id', '')), '') is not null then
      v_warehouse_id := (pg_catalog.btrim(p_payload->>'warehouse_id'))::uuid;
      select w.*
        into v_wh
        from public.branch_warehouses w
       where w.warehouse_id = v_warehouse_id
         and w.branch_id = v_branch_id
         and w.active = true;
      if not found then
        raise exception 'ASSET_WAREHOUSE_INVALID' using errcode = '22023';
      end if;
    else
      select w.*
        into v_wh
        from public.branch_warehouses w
       where w.branch_id = v_branch_id
         and w.active = true
       order by
         (case when v_asset_class = 'INTANGIBLE' and w.warehouse_kind = 'DIGITAL' then 0 else 1 end) asc,
         w.is_default desc,
         w.warehouse_code asc
       limit 1;
      if not found then
        raise exception 'ASSET_WAREHOUSE_INVALID' using errcode = '22023';
      end if;
      v_warehouse_id := v_wh.warehouse_id;
    end if;

    v_purchase_date := nullif(pg_catalog.btrim(coalesce(p_payload->>'purchase_date', '')), '')::date;
    v_vendor_name := nullif(pg_catalog.btrim(coalesce(p_payload->>'vendor_name', '')), '');
    v_serial := nullif(pg_catalog.btrim(coalesce(p_payload->>'serial_or_imei', '')), '');
    v_brand := nullif(pg_catalog.btrim(coalesce(p_payload->>'brand_model', '')), '');
    v_warranty := nullif(pg_catalog.btrim(coalesce(p_payload->>'warranty_expires_on', '')), '')::date;
    v_sim_phone := nullif(pg_catalog.btrim(coalesce(p_payload->>'sim_phone_number', '')), '');
    v_sim_carrier := nullif(pg_catalog.btrim(coalesce(p_payload->>'sim_carrier', '')), '');
    v_sim_kind := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'sim_kind', ''))), '');
    v_acct_ident := nullif(pg_catalog.btrim(coalesce(p_payload->>'account_identifier', '')), '');
    v_vault_ref := nullif(pg_catalog.btrim(coalesce(p_payload->>'credential_vault_ref', '')), '');
    v_billing_cycle := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'billing_cycle', ''))), '');
    if nullif(pg_catalog.btrim(coalesce(p_payload->>'renewal_cost_vnd', '')), '') is not null then
      v_renewal_cost := (p_payload->>'renewal_cost_vnd')::bigint;
    end if;
    v_expires_on := nullif(pg_catalog.btrim(coalesce(p_payload->>'expires_on', '')), '')::date;
    v_auto_renew := coalesce((p_payload->>'auto_renew')::boolean, false);

    v_code := public.asset__internal_next_code(v_asset_class, v_now);

    insert into public.company_assets (
      asset_code,
      branch_id,
      warehouse_id,
      asset_class,
      tracking_mode,
      cost_category_code,
      display_name,
      description,
      status,
      total_quantity,
      available_quantity,
      purchase_cost_vnd,
      purchase_date,
      vendor_name,
      serial_or_imei,
      brand_model,
      warranty_expires_on,
      sim_phone_number,
      sim_carrier,
      sim_kind,
      account_identifier,
      credential_vault_ref,
      billing_cycle,
      renewal_cost_vnd,
      expires_on,
      auto_renew,
      version,
      created_by_user_id,
      updated_by_user_id,
      created_at,
      updated_at
    )
    values (
      v_code,
      v_branch_id,
      v_warehouse_id,
      v_asset_class,
      v_tracking_mode,
      v_cat,
      v_name,
      v_desc,
      'IN_STOCK',
      v_total_qty,
      v_total_qty,
      v_cost,
      v_purchase_date,
      v_vendor_name,
      v_serial,
      v_brand,
      v_warranty,
      v_sim_phone,
      v_sim_carrier,
      v_sim_kind,
      v_acct_ident,
      v_vault_ref,
      v_billing_cycle,
      v_renewal_cost,
      v_expires_on,
      v_auto_renew,
      1,
      p_app_user_id,
      p_app_user_id,
      v_now,
      v_now
    )
    returning * into v_saved;

    insert into public.company_asset_events (
      asset_id, event_kind, summary, payload_json, actor_user_id, occurred_at
    )
    values (
      v_saved.asset_id,
      'ASSET_CREATED',
      'Khởi tạo tài sản ' || v_saved.asset_code || ' (' || v_saved.display_name || ')',
      pg_catalog.jsonb_build_object(
        'asset_code', v_saved.asset_code,
        'branch_id', v_saved.branch_id,
        'warehouse_id', v_saved.warehouse_id,
        'total_quantity', v_saved.total_quantity
      ),
      p_app_user_id,
      v_now
    );
  else
    select a.*
      into v_existing
      from public.company_assets a
     where a.asset_id = v_asset_id
     for update;

    if not (v_is_global_manage or v_existing.branch_id = any(v_managed_ids)) then
      raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
    end if;

    v_expected_ver := (p_payload->>'expected_version')::integer;
    if v_expected_ver is null or v_existing.version <> v_expected_ver then
      raise exception 'VERSION_CONFLICT' using errcode = '40001';
    end if;

    v_assigned_qty := greatest(0, v_existing.total_quantity - v_existing.available_quantity);
    v_total_qty := coalesce((p_payload->>'total_quantity')::integer, v_existing.total_quantity);
    if v_existing.tracking_mode = 'SERIALIZED' and v_total_qty <> 1 then
      raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
    end if;
    if v_total_qty < greatest(1, v_assigned_qty) then
      raise exception 'ASSET_INSUFFICIENT_QUANTITY' using errcode = 'PT409';
    end if;

    v_warehouse_id := coalesce(
      nullif(pg_catalog.btrim(coalesce(p_payload->>'warehouse_id', '')), '')::uuid,
      v_existing.warehouse_id
    );
    if v_warehouse_id <> v_existing.warehouse_id then
      select w.*
        into v_wh
        from public.branch_warehouses w
       where w.warehouse_id = v_warehouse_id
         and w.branch_id = v_existing.branch_id
         and w.active = true;
      if not found then
        raise exception 'ASSET_WAREHOUSE_INVALID' using errcode = '22023';
      end if;
    end if;

    v_cat := coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'cost_category_code', ''))), ''), v_existing.cost_category_code);
    v_name := coalesce(nullif(pg_catalog.btrim(coalesce(p_payload->>'display_name', '')), ''), v_existing.display_name);
    v_desc := case when p_payload ? 'description' then pg_catalog.btrim(coalesce(p_payload->>'description', '')) else v_existing.description end;
    v_cost := coalesce((p_payload->>'purchase_cost_vnd')::bigint, v_existing.purchase_cost_vnd);

    update public.company_assets
       set warehouse_id = v_warehouse_id,
           cost_category_code = v_cat,
           display_name = v_name,
           description = v_desc,
           total_quantity = v_total_qty,
           available_quantity = case
             when v_existing.status in ('DISPOSED', 'LOST') then 0
             else v_total_qty - v_assigned_qty
           end,
           purchase_cost_vnd = v_cost,
           purchase_date = case when p_payload ? 'purchase_date' then nullif(pg_catalog.btrim(coalesce(p_payload->>'purchase_date', '')), '')::date else purchase_date end,
           vendor_name = case when p_payload ? 'vendor_name' then nullif(pg_catalog.btrim(coalesce(p_payload->>'vendor_name', '')), '') else vendor_name end,
           serial_or_imei = case when p_payload ? 'serial_or_imei' then nullif(pg_catalog.btrim(coalesce(p_payload->>'serial_or_imei', '')), '') else serial_or_imei end,
           brand_model = case when p_payload ? 'brand_model' then nullif(pg_catalog.btrim(coalesce(p_payload->>'brand_model', '')), '') else brand_model end,
           warranty_expires_on = case when p_payload ? 'warranty_expires_on' then nullif(pg_catalog.btrim(coalesce(p_payload->>'warranty_expires_on', '')), '')::date else warranty_expires_on end,
           sim_phone_number = case when p_payload ? 'sim_phone_number' then nullif(pg_catalog.btrim(coalesce(p_payload->>'sim_phone_number', '')), '') else sim_phone_number end,
           sim_carrier = case when p_payload ? 'sim_carrier' then nullif(pg_catalog.btrim(coalesce(p_payload->>'sim_carrier', '')), '') else sim_carrier end,
           sim_kind = case when p_payload ? 'sim_kind' then nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'sim_kind', ''))), '') else sim_kind end,
           account_identifier = case when p_payload ? 'account_identifier' then nullif(pg_catalog.btrim(coalesce(p_payload->>'account_identifier', '')), '') else account_identifier end,
           credential_vault_ref = case when p_payload ? 'credential_vault_ref' then nullif(pg_catalog.btrim(coalesce(p_payload->>'credential_vault_ref', '')), '') else credential_vault_ref end,
           billing_cycle = case when p_payload ? 'billing_cycle' then nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'billing_cycle', ''))), '') else billing_cycle end,
           renewal_cost_vnd = case when p_payload ? 'renewal_cost_vnd' then nullif(pg_catalog.btrim(coalesce(p_payload->>'renewal_cost_vnd', '')), '')::bigint else renewal_cost_vnd end,
           expires_on = case when p_payload ? 'expires_on' then nullif(pg_catalog.btrim(coalesce(p_payload->>'expires_on', '')), '')::date else expires_on end,
           auto_renew = case when p_payload ? 'auto_renew' then coalesce((p_payload->>'auto_renew')::boolean, false) else auto_renew end,
           version = v_existing.version + 1,
           updated_by_user_id = p_app_user_id,
           updated_at = v_now
     where asset_id = v_existing.asset_id
     returning * into v_saved;

    insert into public.company_asset_events (
      asset_id, event_kind, summary, payload_json, actor_user_id, occurred_at
    )
    values (
      v_saved.asset_id,
      'ASSET_UPDATED',
      'Cập nhật thông tin tài sản ' || v_saved.asset_code,
      pg_catalog.jsonb_build_object('version', v_saved.version),
      p_app_user_id,
      v_now
    );
  end if;

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'created', (v_asset_id is null),
    'asset', public.asset__internal_asset_summary_json(v_saved.asset_id)
  );

  insert into public.company_asset_mutation_idempotency (
    idempotency_key, operation_kind, actor_user_id, request_fingerprint, response_json, created_at
  )
  values (
    p_idempotency_key, 'ASSET_UPSERT', p_app_user_id, v_fp, v_resp, v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.asset_upsert_v1(uuid, uuid, jsonb, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_upsert_v1(uuid, uuid, jsonb, uuid)
  to service_role;

-- 6.5 public.asset_list_pending_intakes_v1
create or replace function public.asset_list_pending_intakes_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_branch_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb := public.asset__internal_actor_access(p_auth_subject, p_app_user_id);
  v_can_view boolean := coalesce((v_access->>'can_view_company_assets')::boolean, false);
  v_is_global boolean := (
    coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_hr_operator')::boolean, false)
    or coalesce((v_access->>'is_finance_viewer')::boolean, false)
  );
  v_managed_ids uuid[] := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );
  v_items jsonb := '[]'::jsonb;
begin
  if not v_can_view then
    raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
  end if;

  if p_branch_id is not null and not v_is_global and not (p_branch_id = any(v_managed_ids)) then
    raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'request_id', r.request_id,
        'request_code', r.request_code,
        'request_title', r.title,
        'request_status', r.status,
        'line_index', (elem.ord - 1)::integer,
        'item_name', coalesce(nullif(pg_catalog.btrim(elem.item_json->>'name'), ''), nullif(pg_catalog.btrim(elem.item_json->>'item_name'), ''), r.title),
        'item_kind', pg_catalog.upper(pg_catalog.btrim(elem.item_json->>'item_kind')),
        'cost_category_code', coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(elem.item_json->>'cost_category_code')), ''), 'OTHER'),
        'quantity', greatest(1, coalesce((elem.item_json->>'quantity')::integer, 1)),
        'unit_price_vnd', coalesce((elem.item_json->>'unit_price_vnd')::bigint, r.amount_vnd::bigint, 0),
        'vendor_name', nullif(pg_catalog.btrim(coalesce(r.form_data_json->>'vendor_or_payee', '')), ''),
        'branch_id', r.branch_id,
        'branch_code', br.branch_code,
        'branch_name', br.display_name,
        'warehouse_id', coalesce(pw.warehouse_id, dw.warehouse_id),
        'warehouse_name', coalesce(pw.display_name, dw.display_name),
        'intended_recipient_person_id', op.person_id,
        'intended_recipient_name', op.full_name,
        'intended_recipient_employee_code', op.employee_code,
        'approved_at', public.branch__internal_iso_utc(coalesce(r.completed_at, r.updated_at))
      )
      order by coalesce(r.completed_at, r.updated_at) desc, r.request_code desc, elem.ord asc
    ),
    '[]'::jsonb
  )
    into v_items
    from public.approval_requests r
    join public.attendance_branches br
      on br.branch_id = r.branch_id
    cross join lateral pg_catalog.jsonb_array_elements(
      case when pg_catalog.jsonb_typeof(r.form_data_json->'items') = 'array' then r.form_data_json->'items' else '[]'::jsonb end
    ) with ordinality as elem(item_json, ord)
    left join public.branch_warehouses pw
      on nullif(pg_catalog.btrim(coalesce(elem.item_json->>'warehouse_id', '')), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     and pw.warehouse_id = (pg_catalog.btrim(elem.item_json->>'warehouse_id'))::uuid
     and pw.branch_id = r.branch_id
     and pw.active = true
    left join lateral (
      select w.warehouse_id, w.display_name
        from public.branch_warehouses w
       where w.branch_id = r.branch_id
         and w.active = true
       order by
         (case when pg_catalog.upper(pg_catalog.btrim(elem.item_json->>'item_kind')) = 'INTANGIBLE_ASSET' and w.warehouse_kind = 'DIGITAL' then 0 else 1 end) asc,
         w.is_default desc,
         w.warehouse_code asc
       limit 1
    ) dw on true
    left join public.organization_persons op
      on nullif(pg_catalog.btrim(coalesce(elem.item_json->>'intended_recipient_person_id', '')), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     and op.person_id = (pg_catalog.btrim(elem.item_json->>'intended_recipient_person_id'))::uuid
   where r.template_code = 'PROCUREMENT_EXPENSE'
     and (r.status = 'COMPLETED' or r.disbursed_amount_vnd > 0)
     and r.branch_id is not null
     and (v_is_global or r.branch_id = any(v_managed_ids))
     and (p_branch_id is null or r.branch_id = p_branch_id)
     and pg_catalog.upper(pg_catalog.btrim(coalesce(elem.item_json->>'item_kind', ''))) in ('PHYSICAL_ASSET', 'INTANGIBLE_ASSET')
     and not exists (
       select 1
         from public.company_assets ca
        where ca.source_approval_request_id = r.request_id
          and ca.source_approval_line_index = (elem.ord - 1)::integer
     );

  return pg_catalog.jsonb_build_object('items', v_items);
end;
$function$;

revoke all on function public.asset_list_pending_intakes_v1(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_list_pending_intakes_v1(uuid, uuid, uuid)
  to service_role;

-- 6.6 public.asset_intake_from_approval_v1 (1-step Branch Warehouse Intake + optional immediate person handover)
create or replace function public.asset_intake_from_approval_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_payload jsonb,
  p_idempotency_key uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_access jsonb := public.asset__internal_actor_access(p_auth_subject, p_app_user_id);
  v_is_global_manage boolean := (
    coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_hr_operator')::boolean, false)
  );
  v_managed_ids uuid[] := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );
  v_fp text;
  v_idem public.company_asset_mutation_idempotency%rowtype;
  v_req_id uuid;
  v_line_idx integer;
  v_req public.approval_requests%rowtype;
  v_items jsonb;
  v_line jsonb;
  v_item_kind text;
  v_asset_class text;
  v_tracking_mode text;
  v_qty integer;
  v_cat text;
  v_name text;
  v_unit_price bigint;
  v_purchase_cost bigint;
  v_wh_id uuid;
  v_wh public.branch_warehouses%rowtype;
  v_code text;
  v_assign_person_id uuid := null;
  v_assign_qty integer := 0;
  v_person public.organization_persons%rowtype;
  v_avail_qty integer;
  v_status text;
  v_saved public.company_assets%rowtype;
  v_holding public.company_asset_holdings%rowtype;
  v_resp jsonb;
begin
  if p_idempotency_key is null or p_payload is null or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  perform public.asset__internal_assert_no_secret(p_payload::text);
  v_fp := public.asset__internal_fingerprint(p_payload);

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('company_asset_intake'),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select *
    into v_idem
    from public.company_asset_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> v_fp or v_idem.operation_kind <> 'ASSET_INTAKE_FROM_APPROVAL' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  v_req_id := (nullif(pg_catalog.btrim(coalesce(p_payload->>'request_id', '')), ''))::uuid;
  v_line_idx := (p_payload->>'line_index')::integer;
  if v_req_id is null or v_line_idx is null or v_line_idx < 0 then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  select r.*
    into v_req
    from public.approval_requests r
   where r.request_id = v_req_id
   for share;

  if not found then
    raise exception 'APPROVAL_REQUEST_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_req.template_code <> 'PROCUREMENT_EXPENSE'
     or not (v_req.status = 'COMPLETED' or v_req.disbursed_amount_vnd > 0)
     or v_req.branch_id is null then
    raise exception 'ASSET_INTAKE_NOT_ELIGIBLE' using errcode = '22023';
  end if;

  if not (v_is_global_manage or v_req.branch_id = any(v_managed_ids)) then
    raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
  end if;

  v_items := v_req.form_data_json->'items';
  if v_items is null or pg_catalog.jsonb_typeof(v_items) <> 'array' or v_line_idx >= pg_catalog.jsonb_array_length(v_items) then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  v_line := v_items->v_line_idx;
  v_item_kind := pg_catalog.upper(pg_catalog.btrim(coalesce(v_line->>'item_kind', '')));
  if v_item_kind not in ('PHYSICAL_ASSET', 'INTANGIBLE_ASSET') then
    raise exception 'ASSET_INTAKE_NOT_ELIGIBLE' using errcode = '22023';
  end if;

  if exists (
    select 1
      from public.company_assets ca
     where ca.source_approval_request_id = v_req.request_id
       and ca.source_approval_line_index = v_line_idx
  ) then
    raise exception 'ASSET_INTAKE_ALREADY_RECORDED' using errcode = 'PT409';
  end if;

  v_asset_class := case when v_item_kind = 'INTANGIBLE_ASSET' then 'INTANGIBLE' else 'PHYSICAL' end;
  v_tracking_mode := pg_catalog.upper(pg_catalog.btrim(coalesce(
    p_payload->>'tracking_mode',
    case when coalesce((v_line->>'quantity')::integer, 1) > 1 then 'BULK' else 'SERIALIZED' end
  )));
  v_qty := coalesce((p_payload->>'quantity')::integer, (v_line->>'quantity')::integer, 1);
  if v_tracking_mode = 'SERIALIZED' then
    v_qty := 1;
  end if;
  if v_tracking_mode not in ('SERIALIZED', 'BULK') or v_qty < 1 then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  v_cat := coalesce(
    nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'cost_category_code', ''))), ''),
    nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_line->>'cost_category_code', ''))), ''),
    case when v_asset_class = 'INTANGIBLE' then 'SOFTWARE_LICENSE' else 'OTHER' end
  );
  v_name := coalesce(
    nullif(pg_catalog.btrim(coalesce(p_payload->>'display_name', '')), ''),
    nullif(pg_catalog.btrim(coalesce(v_line->>'name', v_line->>'item_name', '')), ''),
    v_req.title
  );
  v_unit_price := coalesce((v_line->>'unit_price_vnd')::bigint, v_req.amount_vnd::bigint, 0);
  v_purchase_cost := coalesce((p_payload->>'purchase_cost_vnd')::bigint, greatest(0, v_unit_price * v_qty));

  if nullif(pg_catalog.btrim(coalesce(p_payload->>'warehouse_id', v_line->>'warehouse_id', '')), '') is not null then
    v_wh_id := (pg_catalog.btrim(coalesce(nullif(pg_catalog.btrim(p_payload->>'warehouse_id'), ''), v_line->>'warehouse_id')))::uuid;
    select w.*
      into v_wh
      from public.branch_warehouses w
     where w.warehouse_id = v_wh_id
       and w.branch_id = v_req.branch_id
       and w.active = true;
    if not found then
      raise exception 'ASSET_WAREHOUSE_INVALID' using errcode = '22023';
    end if;
  else
    select w.*
      into v_wh
      from public.branch_warehouses w
     where w.branch_id = v_req.branch_id
       and w.active = true
     order by
       (case when v_asset_class = 'INTANGIBLE' and w.warehouse_kind = 'DIGITAL' then 0 else 1 end) asc,
       w.is_default desc,
       w.warehouse_code asc
     limit 1;
    if not found then
      raise exception 'ASSET_WAREHOUSE_INVALID' using errcode = '22023';
    end if;
    v_wh_id := v_wh.warehouse_id;
  end if;

  if nullif(pg_catalog.btrim(coalesce(p_payload->>'assign_to_person_id', '')), '') is not null then
    v_assign_person_id := (pg_catalog.btrim(p_payload->>'assign_to_person_id'))::uuid;
    select op.*
      into v_person
      from public.organization_persons op
     where op.person_id = v_assign_person_id;
    if not found then
      raise exception 'PERSON_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_person.status <> 'ACTIVE' then
      raise exception 'PERSON_INACTIVE' using errcode = 'PT409';
    end if;
    v_assign_qty := coalesce((p_payload->>'assigned_quantity')::integer, case when v_tracking_mode = 'SERIALIZED' then 1 else 1 end);
    if v_assign_qty < 1 or v_assign_qty > v_qty then
      raise exception 'ASSET_INSUFFICIENT_QUANTITY' using errcode = 'PT409';
    end if;
  end if;

  v_avail_qty := v_qty - v_assign_qty;
  v_status := case
    when v_assign_person_id is not null and (v_avail_qty = 0 or v_tracking_mode = 'SERIALIZED') then 'IN_USE'
    else 'IN_STOCK'
  end;
  v_code := public.asset__internal_next_code(v_asset_class, v_now);

  insert into public.company_assets (
    asset_code,
    branch_id,
    warehouse_id,
    asset_class,
    tracking_mode,
    cost_category_code,
    display_name,
    description,
    status,
    total_quantity,
    available_quantity,
    purchase_cost_vnd,
    purchase_date,
    vendor_name,
    serial_or_imei,
    brand_model,
    warranty_expires_on,
    sim_phone_number,
    sim_carrier,
    sim_kind,
    account_identifier,
    credential_vault_ref,
    billing_cycle,
    renewal_cost_vnd,
    expires_on,
    auto_renew,
    source_approval_request_id,
    source_approval_line_index,
    version,
    created_by_user_id,
    updated_by_user_id,
    created_at,
    updated_at
  )
  values (
    v_code,
    v_req.branch_id,
    v_wh_id,
    v_asset_class,
    v_tracking_mode,
    v_cat,
    v_name,
    pg_catalog.btrim(coalesce(p_payload->>'description', 'Nhập kho từ phiếu ' || v_req.request_code)),
    v_status,
    v_qty,
    v_avail_qty,
    v_purchase_cost,
    coalesce(
      nullif(pg_catalog.btrim(coalesce(p_payload->>'purchase_date', '')), '')::date,
      (v_now at time zone 'Asia/Ho_Chi_Minh')::date
    ),
    coalesce(
      nullif(pg_catalog.btrim(coalesce(p_payload->>'vendor_name', '')), ''),
      nullif(pg_catalog.btrim(coalesce(v_req.form_data_json->>'vendor_or_payee', '')), '')
    ),
    nullif(pg_catalog.btrim(coalesce(p_payload->>'serial_or_imei', '')), ''),
    nullif(pg_catalog.btrim(coalesce(p_payload->>'brand_model', '')), ''),
    nullif(pg_catalog.btrim(coalesce(p_payload->>'warranty_expires_on', '')), '')::date,
    nullif(pg_catalog.btrim(coalesce(p_payload->>'sim_phone_number', '')), ''),
    nullif(pg_catalog.btrim(coalesce(p_payload->>'sim_carrier', '')), ''),
    nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'sim_kind', ''))), ''),
    nullif(pg_catalog.btrim(coalesce(p_payload->>'account_identifier', '')), ''),
    nullif(pg_catalog.btrim(coalesce(p_payload->>'credential_vault_ref', '')), ''),
    nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'billing_cycle', ''))), ''),
    nullif(pg_catalog.btrim(coalesce(p_payload->>'renewal_cost_vnd', '')), '')::bigint,
    nullif(pg_catalog.btrim(coalesce(p_payload->>'expires_on', '')), '')::date,
    coalesce((p_payload->>'auto_renew')::boolean, false),
    v_req.request_id,
    v_line_idx,
    1,
    p_app_user_id,
    p_app_user_id,
    v_now,
    v_now
  )
  returning * into v_saved;

  insert into public.company_asset_events (
    asset_id, event_kind, summary, payload_json, actor_user_id, occurred_at
  )
  values (
    v_saved.asset_id,
    'INTAKE_FROM_APPROVAL',
    'Nhập kho tài sản ' || v_saved.asset_code || ' từ phiếu duyệt ' || v_req.request_code,
    pg_catalog.jsonb_build_object(
      'request_id', v_req.request_id,
      'request_code', v_req.request_code,
      'line_index', v_line_idx,
      'quantity', v_qty,
      'warehouse_id', v_wh_id
    ),
    p_app_user_id,
    v_now
  );

  if v_assign_person_id is not null then
    insert into public.company_asset_holdings (
      asset_id,
      holder_person_id,
      assigned_quantity,
      seat_or_sub_identifier,
      assigned_by_user_id,
      assigned_at,
      handover_note,
      version,
      created_at,
      updated_at
    )
    values (
      v_saved.asset_id,
      v_assign_person_id,
      v_assign_qty,
      nullif(pg_catalog.btrim(coalesce(p_payload->>'seat_or_sub_identifier', '')), ''),
      p_app_user_id,
      v_now,
      pg_catalog.btrim(coalesce(p_payload->>'handover_note', '')),
      1,
      v_now,
      v_now
    )
    returning * into v_holding;

    insert into public.company_asset_events (
      asset_id, holding_id, event_kind, summary, payload_json, actor_user_id, occurred_at
    )
    values (
      v_saved.asset_id,
      v_holding.holding_id,
      'ASSIGNED_TO_PERSON',
      'Bàn giao ngay khi nhập kho cho ' || v_person.full_name || ' (' || v_person.employee_code || ')',
      pg_catalog.jsonb_build_object(
        'holder_person_id', v_person.person_id,
        'holder_employee_code', v_person.employee_code,
        'assigned_quantity', v_assign_qty
      ),
      p_app_user_id,
      v_now
    );
  end if;

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'asset', public.asset__internal_asset_summary_json(v_saved.asset_id),
    'holding_id', case when v_assign_person_id is not null then v_holding.holding_id else null end
  );

  insert into public.company_asset_mutation_idempotency (
    idempotency_key, operation_kind, actor_user_id, request_fingerprint, response_json, created_at
  )
  values (
    p_idempotency_key, 'ASSET_INTAKE_FROM_APPROVAL', p_app_user_id, v_fp, v_resp, v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.asset_intake_from_approval_v1(uuid, uuid, jsonb, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_intake_from_approval_v1(uuid, uuid, jsonb, uuid)
  to service_role;

-- 6.7 public.asset_assign_to_person_v1
create or replace function public.asset_assign_to_person_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_payload jsonb,
  p_idempotency_key uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_access jsonb := public.asset__internal_actor_access(p_auth_subject, p_app_user_id);
  v_is_global_manage boolean := (
    coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_hr_operator')::boolean, false)
  );
  v_managed_ids uuid[] := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );
  v_fp text;
  v_idem public.company_asset_mutation_idempotency%rowtype;
  v_asset_id uuid;
  v_asset public.company_assets%rowtype;
  v_expected_ver integer := null;
  v_person_id uuid;
  v_person public.organization_persons%rowtype;
  v_qty integer;
  v_next_avail integer;
  v_next_status text;
  v_holding public.company_asset_holdings%rowtype;
  v_resp jsonb;
begin
  if p_idempotency_key is null or p_payload is null or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  perform public.asset__internal_assert_no_secret(p_payload::text);
  v_fp := public.asset__internal_fingerprint(p_payload);

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('company_asset_assign'),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select *
    into v_idem
    from public.company_asset_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> v_fp or v_idem.operation_kind <> 'ASSET_ASSIGN_TO_PERSON' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  v_asset_id := public.asset__internal_resolve_asset_id(p_payload->>'asset_id');
  if v_asset_id is null then
    raise exception 'ASSET_NOT_FOUND' using errcode = 'P0002';
  end if;

  select a.*
    into v_asset
    from public.company_assets a
   where a.asset_id = v_asset_id
   for update;

  if not (v_is_global_manage or v_asset.branch_id = any(v_managed_ids)) then
    raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
  end if;

  if p_payload ? 'expected_version' and pg_catalog.jsonb_typeof(p_payload->'expected_version') <> 'null' then
    if pg_catalog.jsonb_typeof(p_payload->'expected_version') <> 'number'
       or (p_payload->>'expected_version') !~ '^[0-9]+$'
       or (p_payload->>'expected_version')::integer < 1 then
      raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
    end if;
    v_expected_ver := (p_payload->>'expected_version')::integer;
    if v_asset.version <> v_expected_ver then
      raise exception 'VERSION_CONFLICT' using errcode = '40001';
    end if;
  end if;

  if v_asset.status in ('MAINTENANCE', 'DISPOSED', 'LOST', 'EXPIRED') then
    raise exception 'ASSET_NOT_AVAILABLE' using errcode = 'PT409';
  end if;

  v_person_id := (nullif(pg_catalog.btrim(coalesce(p_payload->>'holder_person_id', '')), ''))::uuid;
  if v_person_id is null then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  select op.*
    into v_person
    from public.organization_persons op
   where op.person_id = v_person_id;

  if not found then
    raise exception 'PERSON_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_person.status <> 'ACTIVE' then
    raise exception 'PERSON_INACTIVE' using errcode = 'PT409';
  end if;

  v_qty := coalesce((p_payload->>'assigned_quantity')::integer, 1);
  if v_qty < 1 or (v_asset.tracking_mode = 'SERIALIZED' and v_qty <> 1) then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;
  if v_asset.available_quantity < v_qty then
    raise exception 'ASSET_INSUFFICIENT_QUANTITY' using errcode = 'PT409';
  end if;

  v_next_avail := v_asset.available_quantity - v_qty;
  v_next_status := case
    when v_next_avail = 0 or v_asset.tracking_mode = 'SERIALIZED' then 'IN_USE'
    else 'IN_STOCK'
  end;

  update public.company_assets
     set available_quantity = v_next_avail,
         status = v_next_status,
         version = v_asset.version + 1,
         updated_by_user_id = p_app_user_id,
         updated_at = v_now
   where asset_id = v_asset.asset_id;

  insert into public.company_asset_holdings (
    asset_id,
    holder_person_id,
    assigned_quantity,
    seat_or_sub_identifier,
    assigned_by_user_id,
    assigned_at,
    handover_note,
    attachment_id,
    version,
    created_at,
    updated_at
  )
  values (
    v_asset.asset_id,
    v_person.person_id,
    v_qty,
    nullif(pg_catalog.btrim(coalesce(p_payload->>'seat_or_sub_identifier', '')), ''),
    p_app_user_id,
    v_now,
    pg_catalog.btrim(coalesce(p_payload->>'handover_note', '')),
    nullif(pg_catalog.btrim(coalesce(p_payload->>'attachment_id', '')), '')::uuid,
    1,
    v_now,
    v_now
  )
  returning * into v_holding;

  insert into public.company_asset_events (
    asset_id, holding_id, event_kind, summary, payload_json, actor_user_id, occurred_at
  )
  values (
    v_asset.asset_id,
    v_holding.holding_id,
    'ASSIGNED_TO_PERSON',
    'Cấp phát tài sản (' || v_qty::text || ') cho ' || v_person.full_name || ' (' || v_person.employee_code || ')',
    pg_catalog.jsonb_build_object(
      'holder_person_id', v_person.person_id,
      'holder_employee_code', v_person.employee_code,
      'assigned_quantity', v_qty
    ),
    p_app_user_id,
    v_now
  );

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'holding_id', v_holding.holding_id,
    'asset', public.asset__internal_asset_summary_json(v_asset.asset_id)
  );

  insert into public.company_asset_mutation_idempotency (
    idempotency_key, operation_kind, actor_user_id, request_fingerprint, response_json, created_at
  )
  values (
    p_idempotency_key, 'ASSET_ASSIGN_TO_PERSON', p_app_user_id, v_fp, v_resp, v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.asset_assign_to_person_v1(uuid, uuid, jsonb, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_assign_to_person_v1(uuid, uuid, jsonb, uuid)
  to service_role;

-- 6.8 public.asset_acknowledge_holding_v1
create or replace function public.asset_acknowledge_holding_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_holding_id uuid,
  p_expected_version integer,
  p_idempotency_key uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_access jsonb := public.asset__internal_actor_access(p_auth_subject, p_app_user_id);
  v_my_person_id uuid := nullif(v_access->>'my_person_id', '')::uuid;
  v_fp text;
  v_idem public.company_asset_mutation_idempotency%rowtype;
  v_holding public.company_asset_holdings%rowtype;
  v_resp jsonb;
begin
  if p_holding_id is null or p_expected_version is null or p_idempotency_key is null then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  v_fp := public.asset__internal_fingerprint(
    pg_catalog.jsonb_build_object('holding_id', p_holding_id, 'expected_version', p_expected_version)
  );

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('company_asset_ack'),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select *
    into v_idem
    from public.company_asset_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> v_fp or v_idem.operation_kind <> 'ASSET_ACKNOWLEDGE_HOLDING' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  select h.*
    into v_holding
    from public.company_asset_holdings h
   where h.holding_id = p_holding_id
   for update;

  if not found then
    raise exception 'ASSET_HOLDING_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_my_person_id is null or v_holding.holder_person_id <> v_my_person_id then
    raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
  end if;

  if v_holding.returned_at is not null then
    raise exception 'ASSET_HOLDING_ALREADY_RETURNED' using errcode = 'PT409';
  end if;

  if v_holding.version <> p_expected_version then
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;

  if v_holding.acknowledged_at is null then
    update public.company_asset_holdings
       set acknowledged_at = v_now,
           acknowledged_by_user_id = p_app_user_id,
           version = v_holding.version + 1,
           updated_at = v_now
     where holding_id = v_holding.holding_id
     returning * into v_holding;

    insert into public.company_asset_events (
      asset_id, holding_id, event_kind, summary, payload_json, actor_user_id, occurred_at
    )
    values (
      v_holding.asset_id,
      v_holding.holding_id,
      'HOLDING_ACKNOWLEDGED',
      'Nhân sự xác nhận đã nhận bàn giao tài sản / CCDC',
      pg_catalog.jsonb_build_object('holding_id', v_holding.holding_id),
      p_app_user_id,
      v_now
    );
  end if;

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'holding_id', v_holding.holding_id,
    'acknowledged_at', public.branch__internal_iso_utc(v_holding.acknowledged_at),
    'version', v_holding.version
  );

  insert into public.company_asset_mutation_idempotency (
    idempotency_key, operation_kind, actor_user_id, request_fingerprint, response_json, created_at
  )
  values (
    p_idempotency_key, 'ASSET_ACKNOWLEDGE_HOLDING', p_app_user_id, v_fp, v_resp, v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.asset_acknowledge_holding_v1(uuid, uuid, uuid, integer, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_acknowledge_holding_v1(uuid, uuid, uuid, integer, uuid)
  to service_role;

-- 6.9 public.asset_return_holding_v1
create or replace function public.asset_return_holding_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_payload jsonb,
  p_idempotency_key uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_access jsonb := public.asset__internal_actor_access(p_auth_subject, p_app_user_id);
  v_is_global_manage boolean := (
    coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_hr_operator')::boolean, false)
  );
  v_managed_ids uuid[] := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );
  v_fp text;
  v_idem public.company_asset_mutation_idempotency%rowtype;
  v_holding_id uuid;
  v_expected_ver integer;
  v_cond text;
  v_holding public.company_asset_holdings%rowtype;
  v_asset public.company_assets%rowtype;
  v_target_wh_id uuid;
  v_wh public.branch_warehouses%rowtype;
  v_next_total integer;
  v_next_avail integer;
  v_next_status text;
  v_next_branch_id uuid;
  v_next_wh_id uuid;
  v_resp jsonb;
begin
  if p_idempotency_key is null or p_payload is null or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  perform public.asset__internal_assert_no_secret(p_payload::text);
  v_fp := public.asset__internal_fingerprint(p_payload);

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('company_asset_return'),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select *
    into v_idem
    from public.company_asset_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> v_fp or v_idem.operation_kind <> 'ASSET_RETURN_HOLDING' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  v_holding_id := (nullif(pg_catalog.btrim(coalesce(p_payload->>'holding_id', '')), ''))::uuid;
  v_expected_ver := (p_payload->>'expected_version')::integer;
  v_cond := pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'return_condition', 'GOOD')));

  if v_holding_id is null or v_expected_ver is null or v_cond not in ('GOOD', 'DAMAGED', 'LOST', 'CONSUMED') then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  select h.*
    into v_holding
    from public.company_asset_holdings h
   where h.holding_id = v_holding_id
   for update;

  if not found then
    raise exception 'ASSET_HOLDING_NOT_FOUND' using errcode = 'P0002';
  end if;

  if nullif(pg_catalog.btrim(coalesce(p_payload->>'asset_id', '')), '') is not null then
    if public.asset__internal_resolve_asset_id(p_payload->>'asset_id') is distinct from v_holding.asset_id then
      raise exception 'ASSET_HOLDING_NOT_FOUND' using errcode = 'P0002';
    end if;
  end if;

  select a.*
    into v_asset
    from public.company_assets a
   where a.asset_id = v_holding.asset_id
   for update;

  if not (v_is_global_manage or v_asset.branch_id = any(v_managed_ids)) then
    raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
  end if;

  if v_holding.returned_at is not null then
    raise exception 'ASSET_HOLDING_ALREADY_RETURNED' using errcode = 'PT409';
  end if;

  if v_holding.version <> v_expected_ver then
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;

  v_target_wh_id := coalesce(
    nullif(pg_catalog.btrim(coalesce(p_payload->>'returned_to_warehouse_id', '')), '')::uuid,
    v_asset.warehouse_id
  );
  select w.*
    into v_wh
    from public.branch_warehouses w
   where w.warehouse_id = v_target_wh_id
     and w.active = true;
  if not found then
    raise exception 'ASSET_WAREHOUSE_INVALID' using errcode = '22023';
  end if;
  if not v_is_global_manage and not (v_wh.branch_id = any(v_managed_ids)) then
    raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
  end if;

  update public.company_asset_holdings
     set returned_at = v_now,
         returned_by_user_id = p_app_user_id,
         return_condition = v_cond,
         returned_to_warehouse_id = v_target_wh_id,
         return_note = nullif(pg_catalog.btrim(coalesce(p_payload->>'return_note', '')), ''),
         version = v_holding.version + 1,
         updated_at = v_now
   where holding_id = v_holding.holding_id
   returning * into v_holding;

  v_next_total := v_asset.total_quantity;
  v_next_avail := v_asset.available_quantity;
  v_next_status := v_asset.status;
  v_next_branch_id := v_asset.branch_id;
  v_next_wh_id := v_asset.warehouse_id;

  if v_cond in ('GOOD', 'DAMAGED') then
    v_next_avail := least(v_asset.total_quantity, v_asset.available_quantity + v_holding.assigned_quantity);
    if v_asset.tracking_mode = 'SERIALIZED' then
      v_next_branch_id := v_wh.branch_id;
      v_next_wh_id := v_wh.warehouse_id;
      v_next_status := case when v_cond = 'DAMAGED' then 'MAINTENANCE' else 'IN_STOCK' end;
    else
      v_next_status := case when v_next_avail > 0 then 'IN_STOCK' else 'IN_USE' end;
    end if;
  else
    -- LOST or CONSUMED
    if v_asset.tracking_mode = 'SERIALIZED' then
      v_next_avail := 0;
      v_next_status := case when v_cond = 'LOST' then 'LOST' else 'DISPOSED' end;
    else
      if v_asset.total_quantity > v_holding.assigned_quantity then
        v_next_total := v_asset.total_quantity - v_holding.assigned_quantity;
        v_next_avail := least(v_next_total, v_asset.available_quantity);
        v_next_status := case when v_next_avail > 0 then 'IN_STOCK' else 'IN_USE' end;
      else
        v_next_total := 1;
        v_next_avail := 0;
        v_next_status := case when v_cond = 'LOST' then 'LOST' else 'DISPOSED' end;
      end if;
    end if;
  end if;

  update public.company_assets
     set branch_id = v_next_branch_id,
         warehouse_id = v_next_wh_id,
         total_quantity = v_next_total,
         available_quantity = v_next_avail,
         status = v_next_status,
         version = v_asset.version + 1,
         updated_by_user_id = p_app_user_id,
         updated_at = v_now
   where asset_id = v_asset.asset_id;

  insert into public.company_asset_events (
    asset_id, holding_id, event_kind, summary, payload_json, actor_user_id, occurred_at
  )
  values (
    v_asset.asset_id,
    v_holding.holding_id,
    'RETURNED_TO_WAREHOUSE',
    'Thu hồi tài sản về kho (' || v_cond || ', SL: ' || v_holding.assigned_quantity::text || ')',
    pg_catalog.jsonb_build_object(
      'return_condition', v_cond,
      'returned_quantity', v_holding.assigned_quantity,
      'returned_to_warehouse_id', v_target_wh_id
    ),
    p_app_user_id,
    v_now
  );

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'holding_id', v_holding.holding_id,
    'asset', public.asset__internal_asset_summary_json(v_asset.asset_id)
  );

  insert into public.company_asset_mutation_idempotency (
    idempotency_key, operation_kind, actor_user_id, request_fingerprint, response_json, created_at
  )
  values (
    p_idempotency_key, 'ASSET_RETURN_HOLDING', p_app_user_id, v_fp, v_resp, v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.asset_return_holding_v1(uuid, uuid, jsonb, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_return_holding_v1(uuid, uuid, jsonb, uuid)
  to service_role;

-- 6.10 public.asset_mutate_lifecycle_v1 (TRANSFER_BRANCH | RENEW_INTANGIBLE | CHANGE_STATUS)
create or replace function public.asset_mutate_lifecycle_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_payload jsonb,
  p_idempotency_key uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_access jsonb := public.asset__internal_actor_access(p_auth_subject, p_app_user_id);
  v_is_global_manage boolean := (
    coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_hr_operator')::boolean, false)
  );
  v_managed_ids uuid[] := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );
  v_fp text;
  v_idem public.company_asset_mutation_idempotency%rowtype;
  v_asset_id uuid;
  v_asset public.company_assets%rowtype;
  v_action text;
  v_expected_ver integer;
  v_to_branch_id uuid;
  v_to_wh_id uuid;
  v_wh public.branch_warehouses%rowtype;
  v_new_expires date;
  v_new_status text;
  v_note text;
  v_resp jsonb;
begin
  if p_idempotency_key is null or p_payload is null or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  perform public.asset__internal_assert_no_secret(p_payload::text);
  v_fp := public.asset__internal_fingerprint(p_payload);

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('company_asset_lifecycle'),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select *
    into v_idem
    from public.company_asset_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> v_fp or v_idem.operation_kind <> 'ASSET_MUTATE_LIFECYCLE' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  v_asset_id := public.asset__internal_resolve_asset_id(p_payload->>'asset_id');
  if v_asset_id is null then
    raise exception 'ASSET_NOT_FOUND' using errcode = 'P0002';
  end if;

  select a.*
    into v_asset
    from public.company_assets a
   where a.asset_id = v_asset_id
   for update;

  if not (v_is_global_manage or v_asset.branch_id = any(v_managed_ids)) then
    raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
  end if;

  v_expected_ver := (p_payload->>'expected_version')::integer;
  if v_expected_ver is null or v_asset.version <> v_expected_ver then
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;

  v_action := pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'action', '')));
  v_note := pg_catalog.btrim(coalesce(p_payload->>'note', p_payload->>'reason', ''));

  if v_action = 'TRANSFER_BRANCH' then
    v_to_branch_id := (nullif(pg_catalog.btrim(coalesce(p_payload->>'to_branch_id', '')), ''))::uuid;
    if v_to_branch_id is null then
      raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
    end if;

    if nullif(pg_catalog.btrim(coalesce(p_payload->>'to_warehouse_id', '')), '') is not null then
      v_to_wh_id := (pg_catalog.btrim(p_payload->>'to_warehouse_id'))::uuid;
      select w.*
        into v_wh
        from public.branch_warehouses w
       where w.warehouse_id = v_to_wh_id
         and w.branch_id = v_to_branch_id
         and w.active = true;
      if not found then
        raise exception 'ASSET_WAREHOUSE_INVALID' using errcode = '22023';
      end if;
    else
      select w.*
        into v_wh
        from public.branch_warehouses w
       where w.branch_id = v_to_branch_id
         and w.active = true
       order by
         (case when v_asset.asset_class = 'INTANGIBLE' and w.warehouse_kind = 'DIGITAL' then 0 else 1 end) asc,
         w.is_default desc,
         w.warehouse_code asc
       limit 1;
      if not found then
        raise exception 'ASSET_WAREHOUSE_INVALID' using errcode = '22023';
      end if;
      v_to_wh_id := v_wh.warehouse_id;
    end if;

    update public.company_assets
       set branch_id = v_to_branch_id,
           warehouse_id = v_to_wh_id,
           version = v_asset.version + 1,
           updated_by_user_id = p_app_user_id,
           updated_at = v_now
     where asset_id = v_asset.asset_id;

    insert into public.company_asset_events (
      asset_id, event_kind, summary, payload_json, actor_user_id, occurred_at
    )
    values (
      v_asset.asset_id,
      'BRANCH_TRANSFERRED',
      pg_catalog.left('Điều chuyển chi nhánh / kho' || case when v_note <> '' then ': ' || v_note else '' end, 1000),
      pg_catalog.jsonb_build_object(
        'from_branch_id', v_asset.branch_id,
        'from_warehouse_id', v_asset.warehouse_id,
        'to_branch_id', v_to_branch_id,
        'to_warehouse_id', v_to_wh_id
      ),
      p_app_user_id,
      v_now
    );
  elsif v_action = 'RENEW_INTANGIBLE' then
    if v_asset.asset_class <> 'INTANGIBLE' then
      raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
    end if;
    v_new_expires := (nullif(pg_catalog.btrim(coalesce(p_payload->>'expires_on', '')), ''))::date;
    if v_new_expires is null then
      raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
    end if;

    update public.company_assets
       set expires_on = v_new_expires,
           renewal_cost_vnd = coalesce(nullif(pg_catalog.btrim(coalesce(p_payload->>'renewal_cost_vnd', '')), '')::bigint, renewal_cost_vnd),
           billing_cycle = coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'billing_cycle', ''))), ''), billing_cycle),
           auto_renew = case when p_payload ? 'auto_renew' then coalesce((p_payload->>'auto_renew')::boolean, false) else auto_renew end,
           status = case
             when status = 'EXPIRED' then case when available_quantity = 0 then 'IN_USE' else 'IN_STOCK' end
             else status
           end,
           version = v_asset.version + 1,
           updated_by_user_id = p_app_user_id,
           updated_at = v_now
     where asset_id = v_asset.asset_id;

    insert into public.company_asset_events (
      asset_id, event_kind, summary, payload_json, actor_user_id, occurred_at
    )
    values (
      v_asset.asset_id,
      'INTANGIBLE_RENEWED',
      pg_catalog.left('Gia hạn bản quyền / tài sản số đến ' || v_new_expires::text || case when v_note <> '' then ': ' || v_note else '' end, 1000),
      pg_catalog.jsonb_build_object(
        'previous_expires_on', v_asset.expires_on,
        'new_expires_on', v_new_expires
      ),
      p_app_user_id,
      v_now
    );
  elsif v_action = 'CHANGE_STATUS' then
    v_new_status := pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'status', '')));
    if v_new_status not in ('IN_STOCK', 'IN_USE', 'MAINTENANCE', 'DISPOSED', 'LOST', 'EXPIRED') then
      raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
    end if;

    if v_new_status in ('DISPOSED', 'LOST') and exists (
      select 1
        from public.company_asset_holdings h
       where h.asset_id = v_asset.asset_id
         and h.returned_at is null
    ) then
      raise exception 'ASSET_HAS_ACTIVE_HOLDINGS' using errcode = 'PT409';
    end if;

    update public.company_assets
       set status = v_new_status,
           available_quantity = case when v_new_status in ('DISPOSED', 'LOST') then 0 else available_quantity end,
           version = v_asset.version + 1,
           updated_by_user_id = p_app_user_id,
           updated_at = v_now
     where asset_id = v_asset.asset_id;

    insert into public.company_asset_events (
      asset_id, event_kind, summary, payload_json, actor_user_id, occurred_at
    )
    values (
      v_asset.asset_id,
      'STATUS_CHANGED',
      pg_catalog.left('Đổi trạng thái ' || v_asset.status || ' -> ' || v_new_status || case when v_note <> '' then ': ' || v_note else '' end, 1000),
      pg_catalog.jsonb_build_object(
        'previous_status', v_asset.status,
        'new_status', v_new_status
      ),
      p_app_user_id,
      v_now
    );
  else
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'asset', public.asset__internal_asset_summary_json(v_asset.asset_id)
  );

  insert into public.company_asset_mutation_idempotency (
    idempotency_key, operation_kind, actor_user_id, request_fingerprint, response_json, created_at
  )
  values (
    p_idempotency_key, 'ASSET_MUTATE_LIFECYCLE', p_app_user_id, v_fp, v_resp, v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.asset_mutate_lifecycle_v1(uuid, uuid, jsonb, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_mutate_lifecycle_v1(uuid, uuid, jsonb, uuid)
  to service_role;

-- 6.11 public.asset_verify_stocktake_v1 (Phase 5 QR Stocktake)
create or replace function public.asset_verify_stocktake_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_asset_id uuid,
  p_note text,
  p_idempotency_key uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_access jsonb := public.asset__internal_actor_access(p_auth_subject, p_app_user_id);
  v_is_global boolean := (
    coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_hr_operator')::boolean, false)
    or coalesce((v_access->>'is_finance_viewer')::boolean, false)
  );
  v_managed_ids uuid[] := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );
  v_note text := pg_catalog.btrim(coalesce(p_note, ''));
  v_fp text;
  v_idem public.company_asset_mutation_idempotency%rowtype;
  v_asset public.company_assets%rowtype;
  v_resp jsonb;
begin
  if p_asset_id is null or p_idempotency_key is null or pg_catalog.length(v_note) > 1000 then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  perform public.asset__internal_assert_no_secret(v_note);
  v_fp := public.asset__internal_fingerprint(
    pg_catalog.jsonb_build_object('asset_id', p_asset_id, 'note', v_note)
  );

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('company_asset_stocktake'),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select *
    into v_idem
    from public.company_asset_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> v_fp or v_idem.operation_kind <> 'ASSET_VERIFY_STOCKTAKE' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  select a.*
    into v_asset
    from public.company_assets a
   where a.asset_id = p_asset_id
   for update;

  if not found then
    raise exception 'ASSET_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not (v_is_global or v_asset.branch_id = any(v_managed_ids)) then
    raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
  end if;

  update public.company_assets
     set last_stocktake_at = v_now,
         last_stocktake_by_user_id = p_app_user_id,
         updated_by_user_id = p_app_user_id,
         updated_at = v_now
   where asset_id = v_asset.asset_id;

  insert into public.company_asset_events (
    asset_id, event_kind, summary, payload_json, actor_user_id, occurred_at
  )
  values (
    v_asset.asset_id,
    'STOCKTAKE_VERIFIED',
    pg_catalog.left('Xác nhận kiểm kê thực tế' || case when v_note <> '' then ': ' || v_note else '' end, 1000),
    pg_catalog.jsonb_build_object('note', v_note),
    p_app_user_id,
    v_now
  );

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'asset', public.asset__internal_asset_summary_json(v_asset.asset_id)
  );

  insert into public.company_asset_mutation_idempotency (
    idempotency_key, operation_kind, actor_user_id, request_fingerprint, response_json, created_at
  )
  values (
    p_idempotency_key, 'ASSET_VERIFY_STOCKTAKE', p_app_user_id, v_fp, v_resp, v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.asset_verify_stocktake_v1(uuid, uuid, uuid, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_verify_stocktake_v1(uuid, uuid, uuid, text, uuid)
  to service_role;

-- 6.12 public.asset_list_person_holdings_v1
create or replace function public.asset_list_person_holdings_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_person_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb := public.asset__internal_actor_access(p_auth_subject, p_app_user_id);
  v_my_person_id uuid := nullif(v_access->>'my_person_id', '')::uuid;
  v_is_global boolean := (
    coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_hr_operator')::boolean, false)
    or coalesce((v_access->>'is_finance_viewer')::boolean, false)
  );
  v_managed_ids uuid[] := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );
  v_target_person_id uuid := coalesce(p_person_id, v_my_person_id);
  v_active jsonb := '[]'::jsonb;
  v_hist jsonb := '[]'::jsonb;
  v_active_cnt integer := 0;
  v_unack_cnt integer := 0;
  v_total_val bigint := 0;
begin
  if v_target_person_id is null then
    return pg_catalog.jsonb_build_object(
      'person_id', null,
      'active_holdings', '[]'::jsonb,
      'historical_holdings', '[]'::jsonb,
      'summary', pg_catalog.jsonb_build_object(
        'active_count', 0,
        'unacknowledged_count', 0,
        'total_estimated_value_vnd', 0
      )
    );
  end if;

  if p_person_id is not null and (v_my_person_id is null or p_person_id <> v_my_person_id) then
    if not v_is_global then
      if pg_catalog.cardinality(v_managed_ids) = 0 then
        raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
      end if;
      if not exists (
        select 1
          from public.organization_account_person_links apl
          join public.attendance_branch_assignments aba
            on aba.app_user_id = apl.app_user_id
           and aba.valid_from <= (pg_catalog.clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date
           and (aba.valid_to is null or (pg_catalog.clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date <= aba.valid_to)
         where apl.person_id = p_person_id
           and apl.ended_at is null
           and aba.branch_id = any(v_managed_ids)
      ) and not exists (
        select 1
          from public.company_asset_holdings h
          join public.company_assets a
            on a.asset_id = h.asset_id
         where h.holder_person_id = p_person_id
           and a.branch_id = any(v_managed_ids)
      ) then
        raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
      end if;
    end if;
  end if;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'holding_id', h.holding_id,
               'asset_id', a.asset_id,
               'asset_code', a.asset_code,
               'display_name', a.display_name,
               'asset_class', a.asset_class,
               'tracking_mode', a.tracking_mode,
               'cost_category_code', a.cost_category_code,
               'status', a.status,
               'serial_or_imei', a.serial_or_imei,
               'brand_model', a.brand_model,
               'sim_phone_number', a.sim_phone_number,
               'sim_carrier', a.sim_carrier,
               'sim_kind', a.sim_kind,
               'account_identifier', a.account_identifier,
               'expires_on', a.expires_on::text,
               'branch_id', a.branch_id,
               'branch_code', b.branch_code,
               'branch_name', b.display_name,
               'warehouse_id', a.warehouse_id,
               'warehouse_code', w.warehouse_code,
               'warehouse_name', w.display_name,
               'assigned_quantity', h.assigned_quantity,
               'estimated_value_vnd', pg_catalog.round((a.purchase_cost_vnd::numeric * h.assigned_quantity::numeric) / greatest(1, a.total_quantity)::numeric, 0)::bigint,
               'seat_or_sub_identifier', h.seat_or_sub_identifier,
               'assigned_at', public.branch__internal_iso_utc(h.assigned_at),
               'acknowledged_at', public.branch__internal_iso_utc(h.acknowledged_at),
               'handover_note', h.handover_note,
               'version', h.version
             )
             order by (h.acknowledged_at is null) desc, h.assigned_at desc
           ),
           '[]'::jsonb
         ),
         pg_catalog.count(*)::integer,
         pg_catalog.count(*) filter (where h.acknowledged_at is null)::integer,
         coalesce(
           pg_catalog.sum(
             pg_catalog.round((a.purchase_cost_vnd::numeric * h.assigned_quantity::numeric) / greatest(1, a.total_quantity)::numeric, 0)::bigint
           )::bigint,
           0
         )
    into v_active, v_active_cnt, v_unack_cnt, v_total_val
    from public.company_asset_holdings h
    join public.company_assets a
      on a.asset_id = h.asset_id
    join public.attendance_branches b
      on b.branch_id = a.branch_id
    join public.branch_warehouses w
      on w.warehouse_id = a.warehouse_id
   where h.holder_person_id = v_target_person_id
     and h.returned_at is null;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'holding_id', h.holding_id,
        'asset_id', a.asset_id,
        'asset_code', a.asset_code,
        'display_name', a.display_name,
        'asset_class', a.asset_class,
        'tracking_mode', a.tracking_mode,
        'cost_category_code', a.cost_category_code,
        'serial_or_imei', a.serial_or_imei,
        'sim_phone_number', a.sim_phone_number,
        'branch_id', a.branch_id,
        'branch_name', b.display_name,
        'assigned_quantity', h.assigned_quantity,
        'seat_or_sub_identifier', h.seat_or_sub_identifier,
        'assigned_at', public.branch__internal_iso_utc(h.assigned_at),
        'acknowledged_at', public.branch__internal_iso_utc(h.acknowledged_at),
        'returned_at', public.branch__internal_iso_utc(h.returned_at),
        'return_condition', h.return_condition,
        'returned_to_warehouse_name', rw.display_name,
        'return_note', h.return_note,
        'version', h.version
      )
      order by h.returned_at desc, h.assigned_at desc
    ),
    '[]'::jsonb
  )
    into v_hist
    from public.company_asset_holdings h
    join public.company_assets a
      on a.asset_id = h.asset_id
    join public.attendance_branches b
      on b.branch_id = a.branch_id
    left join public.branch_warehouses rw
      on rw.warehouse_id = h.returned_to_warehouse_id
   where h.holder_person_id = v_target_person_id
     and h.returned_at is not null;

  return pg_catalog.jsonb_build_object(
    'person_id', v_target_person_id,
    'active_holdings', v_active,
    'historical_holdings', v_hist,
    'summary', pg_catalog.jsonb_build_object(
      'active_count', coalesce(v_active_cnt, 0),
      'unacknowledged_count', coalesce(v_unack_cnt, 0),
      'total_estimated_value_vnd', coalesce(v_total_val, 0)
    )
  );
end;
$function$;

revoke all on function public.asset_list_person_holdings_v1(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_list_person_holdings_v1(uuid, uuid, uuid)
  to service_role;

-- 6.13..6.16 Asset Attachment RPCs (reuse company_attachments owner_kind = 'ASSET')
create or replace function public.asset_list_attachments_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_asset_ref text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_detail jsonb;
begin
  v_detail := public.asset_get_detail_v1(p_auth_subject, p_app_user_id, p_asset_ref);
  return pg_catalog.jsonb_build_object(
    'asset_id', v_detail->'asset'->>'asset_id',
    'attachments', coalesce(v_detail->'attachments', '[]'::jsonb)
  );
end;
$function$;

revoke all on function public.asset_list_attachments_v1(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_list_attachments_v1(uuid, uuid, text)
  to service_role;

create or replace function public.asset_create_attachment_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_asset_id uuid,
  p_attachment_id uuid,
  p_category text,
  p_title text,
  p_file_name text,
  p_storage_key text,
  p_mime_type text,
  p_byte_size integer,
  p_sha256 text,
  p_idempotency_key uuid,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_access jsonb := public.asset__internal_actor_access(p_auth_subject, p_app_user_id);
  v_is_global_manage boolean := (
    coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_hr_operator')::boolean, false)
  );
  v_managed_ids uuid[] := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );
  v_idem public.company_asset_mutation_idempotency%rowtype;
  v_asset public.company_assets%rowtype;
  v_category text := coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_category, ''))), ''), 'GENERAL');
  v_title text := pg_catalog.btrim(coalesce(p_title, ''));
  v_file_name text := pg_catalog.btrim(coalesce(p_file_name, ''));
  v_storage_key text := pg_catalog.btrim(coalesce(p_storage_key, ''));
  v_mime_type text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_mime_type, '')));
  v_sha256 text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_sha256, '')));
  v_inserted public.company_attachments%rowtype;
  v_uploader_name text;
  v_resp jsonb;
begin
  if p_asset_id is null or p_attachment_id is null then
    raise exception 'ASSET_NOT_FOUND' using errcode = 'P0002';
  end if;

  if p_idempotency_key is null or p_request_fingerprint is null or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  perform public.asset__internal_assert_no_secret(v_title);
  perform public.asset__internal_assert_no_secret(v_file_name);

  if v_category not in ('HANDOVER_DOC', 'INVOICE', 'ASSET_PHOTO', 'WARRANTY_CARD', 'STOCKTAKE_PHOTO', 'GENERAL')
     or pg_catalog.length(v_title) > 256
     or pg_catalog.length(v_file_name) not between 1 and 256
     or pg_catalog.length(v_storage_key) not between 1 and 512
     or v_mime_type not in ('image/webp', 'application/pdf')
     or p_byte_size is null or p_byte_size <= 0 or p_byte_size > 15728640
     or v_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'ASSET_ATTACHMENT_INVALID' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('company_attachments_asset'),
    pg_catalog.hashtext(p_asset_id::text)
  );

  select *
    into v_idem
    from public.company_asset_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> p_request_fingerprint or v_idem.operation_kind <> 'ASSET_CREATE_ATTACHMENT' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  select a.*
    into v_asset
    from public.company_assets a
   where a.asset_id = p_asset_id
   for share;

  if not found then
    raise exception 'ASSET_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not (v_is_global_manage or v_asset.branch_id = any(v_managed_ids)) then
    raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
  end if;

  insert into public.company_attachments (
    attachment_id,
    owner_kind,
    owner_id,
    category,
    title,
    file_name,
    storage_key,
    mime_type,
    byte_size,
    sha256,
    uploaded_by_user_id,
    idempotency_key,
    created_at
  )
  values (
    p_attachment_id,
    'ASSET',
    v_asset.asset_id,
    v_category,
    v_title,
    v_file_name,
    v_storage_key,
    v_mime_type,
    p_byte_size,
    v_sha256,
    p_app_user_id,
    p_idempotency_key,
    v_now
  )
  returning * into v_inserted;

  v_uploader_name := (public.branch__internal_person_summary(p_app_user_id))->>'display_name';

  insert into public.company_asset_events (
    asset_id, event_kind, summary, payload_json, actor_user_id, occurred_at
  )
  values (
    v_asset.asset_id,
    'ATTACHMENT_ADDED',
    pg_catalog.left('Đính kèm chứng từ / hình ảnh: ' || coalesce(nullif(v_title, ''), v_file_name), 1000),
    pg_catalog.jsonb_build_object('attachment_id', v_inserted.attachment_id, 'category', v_inserted.category),
    p_app_user_id,
    v_now
  );

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'attachment', pg_catalog.jsonb_build_object(
      'attachment_id', v_inserted.attachment_id,
      'category', v_inserted.category,
      'title', v_inserted.title,
      'file_name', v_inserted.file_name,
      'mime_type', v_inserted.mime_type,
      'byte_size', v_inserted.byte_size,
      'uploaded_by_display_name', v_uploader_name,
      'created_at', public.branch__internal_iso_utc(v_inserted.created_at)
    )
  );

  insert into public.company_asset_mutation_idempotency (
    idempotency_key, operation_kind, actor_user_id, request_fingerprint, response_json, created_at
  )
  values (
    p_idempotency_key, 'ASSET_CREATE_ATTACHMENT', p_app_user_id, p_request_fingerprint, v_resp, v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.asset_create_attachment_v1(
  uuid, uuid, uuid, uuid, text, text, text, text, text, integer, text, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.asset_create_attachment_v1(
  uuid, uuid, uuid, uuid, text, text, text, text, text, integer, text, uuid, text
) to service_role;

create or replace function public.asset_get_attachment_access_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_asset_ref text,
  p_attachment_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb := public.asset__internal_actor_access(p_auth_subject, p_app_user_id);
  v_asset_id uuid := public.asset__internal_resolve_asset_id(p_asset_ref);
  v_a public.company_assets%rowtype;
  v_att public.company_attachments%rowtype;
  v_is_global_view boolean := (
    coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_hr_operator')::boolean, false)
    or coalesce((v_access->>'is_finance_viewer')::boolean, false)
  );
  v_managed_ids uuid[] := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );
  v_my_person_id uuid := nullif(v_access->>'my_person_id', '')::uuid;
  v_is_holder boolean := false;
begin
  if v_asset_id is null or p_attachment_id is null then
    raise exception 'ASSET_ATTACHMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  select a.* into v_a from public.company_assets a where a.asset_id = v_asset_id;
  if v_my_person_id is not null then
    v_is_holder := exists (
      select 1
        from public.company_asset_holdings h
       where h.asset_id = v_a.asset_id
         and h.holder_person_id = v_my_person_id
         and h.returned_at is null
    );
  end if;

  if not (v_is_global_view or v_a.branch_id = any(v_managed_ids) or v_is_holder) then
    raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
  end if;

  select att.*
    into v_att
    from public.company_attachments att
   where att.attachment_id = p_attachment_id
     and att.owner_kind = 'ASSET'
     and att.owner_id = v_a.asset_id
     and att.deleted_at is null;

  if not found then
    raise exception 'ASSET_ATTACHMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not (v_is_global_view or v_a.branch_id = any(v_managed_ids)) then
    if not (
      v_att.category in ('ASSET_PHOTO', 'WARRANTY_CARD', 'GENERAL')
      or (
        v_my_person_id is not null
        and exists (
          select 1
            from public.company_asset_holdings h
           where h.asset_id = v_a.asset_id
             and h.holder_person_id = v_my_person_id
             and h.returned_at is null
             and h.attachment_id = v_att.attachment_id
        )
      )
    ) then
      raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'attachment_id', v_att.attachment_id,
    'asset_id', v_a.asset_id,
    'category', v_att.category,
    'file_name', v_att.file_name,
    'storage_key', v_att.storage_key,
    'mime_type', v_att.mime_type,
    'byte_size', v_att.byte_size,
    'sha256', v_att.sha256
  );
end;
$function$;

revoke all on function public.asset_get_attachment_access_v1(uuid, uuid, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_get_attachment_access_v1(uuid, uuid, text, uuid)
  to service_role;

create or replace function public.asset_delete_attachment_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_asset_ref text,
  p_attachment_id uuid,
  p_idempotency_key uuid,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_access jsonb := public.asset__internal_actor_access(p_auth_subject, p_app_user_id);
  v_asset_id uuid := public.asset__internal_resolve_asset_id(p_asset_ref);
  v_is_global_manage boolean := (
    coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_hr_operator')::boolean, false)
  );
  v_managed_ids uuid[] := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );
  v_idem public.company_asset_mutation_idempotency%rowtype;
  v_a public.company_assets%rowtype;
  v_att public.company_attachments%rowtype;
  v_resp jsonb;
begin
  if v_asset_id is null or p_attachment_id is null then
    raise exception 'ASSET_ATTACHMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if p_idempotency_key is null or p_request_fingerprint is null or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  select a.* into v_a from public.company_assets a where a.asset_id = v_asset_id;
  if not (v_is_global_manage or v_a.branch_id = any(v_managed_ids)) then
    raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('company_attachments_asset'),
    pg_catalog.hashtext(v_a.asset_id::text)
  );

  select *
    into v_idem
    from public.company_asset_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> p_request_fingerprint or v_idem.operation_kind <> 'ASSET_DELETE_ATTACHMENT' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  select att.*
    into v_att
    from public.company_attachments att
   where att.attachment_id = p_attachment_id
     and att.owner_kind = 'ASSET'
     and att.owner_id = v_a.asset_id
     and att.deleted_at is null
   for update;

  if not found then
    raise exception 'ASSET_ATTACHMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  update public.company_attachments
     set deleted_at = v_now,
         deleted_by_user_id = p_app_user_id
   where attachment_id = v_att.attachment_id;

  insert into public.company_asset_events (
    asset_id, event_kind, summary, payload_json, actor_user_id, occurred_at
  )
  values (
    v_a.asset_id,
    'ATTACHMENT_DELETED',
    pg_catalog.left('Xóa đính kèm tài sản: ' || coalesce(nullif(v_att.title, ''), v_att.file_name), 1000),
    pg_catalog.jsonb_build_object('attachment_id', v_att.attachment_id, 'category', v_att.category),
    p_app_user_id,
    v_now
  );

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'storage_key', v_att.storage_key
  );

  insert into public.company_asset_mutation_idempotency (
    idempotency_key, operation_kind, actor_user_id, request_fingerprint, response_json, created_at
  )
  values (
    p_idempotency_key, 'ASSET_DELETE_ATTACHMENT', p_app_user_id, p_request_fingerprint, v_resp, v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.asset_delete_attachment_v1(uuid, uuid, text, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_delete_attachment_v1(uuid, uuid, text, uuid, uuid, text)
  to service_role;

-- =============================================================================
-- SECTION 7: Owner Alignment & Fail-Closed Security Postcheck
-- =============================================================================

do $owner_align$
declare
  v_base_owner_oid oid;
  v_base_owner name;
  v_base_owner_bypassrls boolean := false;
  v_tbl text;
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_all_sigs text[] := array[
    'public.asset__internal_contains_secret(text)',
    'public.asset__internal_assert_no_secret(text)',
    'public.asset__internal_fingerprint(jsonb)',
    'public.asset__internal_guard_secrets_trg()',
    'public.asset__internal_actor_access(uuid, uuid)',
    'public.asset__internal_next_code(text, timestamp with time zone)',
    'public.asset__internal_resolve_asset_id(text)',
    'public.asset__internal_asset_summary_json(uuid)',
    'public.approval__internal_validate_workflow_nodes(uuid, jsonb, boolean)',
    'public.approval__internal_resolve_node_assignees_v2(jsonb, text, uuid, text, uuid)',
    'public.approval__internal_resolve_node_assignees(jsonb, text, uuid, text)',
    'public.approval__internal_build_request_ctx(public.approval_requests)',
    'public.approval__internal_request_json(public.approval_requests)',
    'public.approval__internal_can_view_request(uuid, public.approval_requests)',
    'public.approval__internal_apply_completed_asset_action(uuid, uuid)',
    'public.approval__internal_advance_request(uuid, integer, integer, uuid)',
    'public.approval__internal_dynamic_inbox_rows_v2(uuid, uuid, text, text, text, uuid)',
    'public.approval__internal_dynamic_inbox_rows(uuid, uuid, text, text, text)',
    'public.approval_list_templates_v1(text, uuid, boolean)',
    'public.approval_admin_list_versions_v1(text, uuid, uuid)',
    'public.approval_admin_dry_run_version_v1(text, uuid, uuid, jsonb)',
    'public.approval_create_or_update_request_v1(text, uuid, uuid, integer, text, text, text, uuid, numeric, text, jsonb, text, uuid)',
    'public.approval_submit_request_v1(text, uuid, uuid, integer, text)',
    'public.approval_decide_task_v1(text, uuid, uuid, uuid, integer, text, text, text, jsonb)',
    'public.approval_hub_list_inbox_v1(text, uuid, text, text, text, text, integer, integer, uuid)',
    'public.asset_get_access_v1(uuid, uuid)',
    'public.asset_list_v1(uuid, uuid, jsonb)',
    'public.asset_get_detail_v1(uuid, uuid, text)',
    'public.asset_upsert_v1(uuid, uuid, jsonb, uuid)',
    'public.asset_list_pending_intakes_v1(uuid, uuid, uuid)',
    'public.asset_intake_from_approval_v1(uuid, uuid, jsonb, uuid)',
    'public.asset_assign_to_person_v1(uuid, uuid, jsonb, uuid)',
    'public.asset_acknowledge_holding_v1(uuid, uuid, uuid, integer, uuid)',
    'public.asset_return_holding_v1(uuid, uuid, jsonb, uuid)',
    'public.asset_mutate_lifecycle_v1(uuid, uuid, jsonb, uuid)',
    'public.asset_verify_stocktake_v1(uuid, uuid, uuid, text, uuid)',
    'public.asset_list_person_holdings_v1(uuid, uuid, uuid)',
    'public.asset_list_attachments_v1(uuid, uuid, text)',
    'public.asset_create_attachment_v1(uuid, uuid, uuid, uuid, text, text, text, text, text, integer, text, uuid, text)',
    'public.asset_get_attachment_access_v1(uuid, uuid, text, uuid)',
    'public.asset_delete_attachment_v1(uuid, uuid, text, uuid, uuid, text)'
  ];
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entry_app_users'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Migration 20261217231500 owner_align failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  if not pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET') then
    return;
  end if;

  foreach v_tbl in array array[
    'company_asset_counters',
    'company_assets',
    'company_asset_holdings',
    'company_asset_events',
    'company_asset_mutation_idempotency'
  ] loop
    if exists (
      select 1
        from pg_catalog.pg_class c
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and c.relname = v_tbl
         and c.relowner is distinct from v_base_owner_oid
    ) then
      execute pg_catalog.format('alter table public.%I owner to %I', v_tbl, v_base_owner);
    end if;
  end loop;

  foreach v_sig in array v_all_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261217231500 owner_align failed: missing function %', v_sig
        using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
  end loop;
end
$owner_align$;

do $postcheck$
declare
  v_new_tables text[] := array[
    'company_asset_counters',
    'company_assets',
    'company_asset_holdings',
    'company_asset_events',
    'company_asset_mutation_idempotency'
  ];
  v_service_rpcs text[] := array[
    'public.approval_list_templates_v1(text, uuid, boolean)',
    'public.approval_admin_list_versions_v1(text, uuid, uuid)',
    'public.approval_admin_dry_run_version_v1(text, uuid, uuid, jsonb)',
    'public.approval_create_or_update_request_v1(text, uuid, uuid, integer, text, text, text, uuid, numeric, text, jsonb, text, uuid)',
    'public.approval_submit_request_v1(text, uuid, uuid, integer, text)',
    'public.approval_decide_task_v1(text, uuid, uuid, uuid, integer, text, text, text, jsonb)',
    'public.approval_hub_list_inbox_v1(text, uuid, text, text, text, text, integer, integer, uuid)',
    'public.asset_get_access_v1(uuid, uuid)',
    'public.asset_list_v1(uuid, uuid, jsonb)',
    'public.asset_get_detail_v1(uuid, uuid, text)',
    'public.asset_upsert_v1(uuid, uuid, jsonb, uuid)',
    'public.asset_list_pending_intakes_v1(uuid, uuid, uuid)',
    'public.asset_intake_from_approval_v1(uuid, uuid, jsonb, uuid)',
    'public.asset_assign_to_person_v1(uuid, uuid, jsonb, uuid)',
    'public.asset_acknowledge_holding_v1(uuid, uuid, uuid, integer, uuid)',
    'public.asset_return_holding_v1(uuid, uuid, jsonb, uuid)',
    'public.asset_mutate_lifecycle_v1(uuid, uuid, jsonb, uuid)',
    'public.asset_verify_stocktake_v1(uuid, uuid, uuid, text, uuid)',
    'public.asset_list_person_holdings_v1(uuid, uuid, uuid)',
    'public.asset_list_attachments_v1(uuid, uuid, text)',
    'public.asset_create_attachment_v1(uuid, uuid, uuid, uuid, text, text, text, text, text, integer, text, uuid, text)',
    'public.asset_get_attachment_access_v1(uuid, uuid, text, uuid)',
    'public.asset_delete_attachment_v1(uuid, uuid, text, uuid, uuid, text)'
  ];
  v_internal_fns text[] := array[
    'public.asset__internal_contains_secret(text)',
    'public.asset__internal_assert_no_secret(text)',
    'public.asset__internal_fingerprint(jsonb)',
    'public.asset__internal_guard_secrets_trg()',
    'public.asset__internal_actor_access(uuid, uuid)',
    'public.asset__internal_next_code(text, timestamp with time zone)',
    'public.asset__internal_resolve_asset_id(text)',
    'public.asset__internal_asset_summary_json(uuid)',
    'public.approval__internal_validate_workflow_nodes(uuid, jsonb, boolean)',
    'public.approval__internal_resolve_node_assignees_v2(jsonb, text, uuid, text, uuid)',
    'public.approval__internal_resolve_node_assignees(jsonb, text, uuid, text)',
    'public.approval__internal_build_request_ctx(public.approval_requests)',
    'public.approval__internal_request_json(public.approval_requests)',
    'public.approval__internal_can_view_request(uuid, public.approval_requests)',
    'public.approval__internal_apply_completed_asset_action(uuid, uuid)',
    'public.approval__internal_advance_request(uuid, integer, integer, uuid)',
    'public.approval__internal_dynamic_inbox_rows_v2(uuid, uuid, text, text, text, uuid)',
    'public.approval__internal_dynamic_inbox_rows(uuid, uuid, text, text, text)'
  ];
  v_tbl text;
  v_sig text;
  v_oid oid;
  v_rec record;
  v_bad_grants integer := 0;
begin
  if pg_catalog.to_regprocedure('public.approval_hub_list_inbox_v1(text, uuid, text, text, text, text, integer, integer)') is not null
     or pg_catalog.to_regprocedure('public.approval_create_or_update_request_v1(text, uuid, uuid, integer, text, text, text, uuid, numeric, text, jsonb, text)') is not null then
    raise exception 'Migration 20261217231500 postcheck failed: retired approval RPC overload still exists'
      using errcode = '55000';
  end if;

  foreach v_tbl in array v_new_tables loop
    select c.relrowsecurity, c.relforcerowsecurity, c.oid
      into v_rec
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = v_tbl;

    if not found or not coalesce(v_rec.relrowsecurity, false) or not coalesce(v_rec.relforcerowsecurity, false) then
      raise exception 'Migration 20261217231500 postcheck failed: table public.% missing ENABLE + FORCE RLS', v_tbl
        using errcode = '55000';
    end if;

    select pg_catalog.count(*)::integer
      into v_bad_grants
      from information_schema.role_table_grants g
     where g.table_schema = 'public'
       and g.table_name = v_tbl
       and g.grantee in ('PUBLIC', 'anon', 'authenticated', 'service_role', 'bot_reporting_owner', 'n8n_bi_reader');

    if v_bad_grants <> 0 then
      raise exception 'Migration 20261217231500 postcheck failed: table public.% has % unexpected grant(s)', v_tbl, v_bad_grants
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261217231500 postcheck failed: missing service RPC %', v_sig
        using errcode = '55000';
    end if;

    select p.prosecdef, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'Migration 20261217231500 postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Migration 20261217231500 postcheck failed: RPC ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261217231500 postcheck failed: missing internal helper %', v_sig
        using errcode = '55000';
    end if;

    select p.prosecdef, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'Migration 20261217231500 postcheck failed: internal definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Migration 20261217231500 postcheck failed: internal helper % has unexpected EXECUTE grant', v_sig
        using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;
