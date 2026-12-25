-- =============================================================================
-- Migration #386: Assets & Inventory UX Upgrades
--   1. Bidirectional Handover Notifications (`company_asset_notifications`)
--      - Notify employee when assigned an asset (direct assign & approval intake)
--      - Auto-mark pending handover notifications read on acknowledge or return
--      - Notify assigner/storekeeper when employee acknowledges handover
--      - Service-role RPCs: `asset_list_notifications_v1`, `asset_mark_notifications_read_v1`
--   2. Active Assigned Holdings Directory (`asset_list_active_holdings_v1`)
--      - Flat list of every active handover (asset info + current holder info)
--      - Supports branch/warehouse/person/ack_state/category/search filters
--   3. Quick Stocktake Support
--      - Extend `asset_list_v1` with `stocktake_filter` & stocktake progress KPIs
--      - Add idempotent batch verification RPC `asset_bulk_verify_stocktake_v1`
-- =============================================================================

-- =============================================================================
-- SECTION 1: Table `public.company_asset_notifications` (FORCE RLS, 0 grants)
-- =============================================================================

create table if not exists public.company_asset_notifications (
  notification_id uuid primary key default gen_random_uuid(),
  recipient_app_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  asset_id uuid not null
    references public.company_assets(asset_id) on delete cascade,
  holding_id uuid null
    references public.company_asset_holdings(holding_id) on delete cascade,
  notification_type text not null
    constraint company_asset_notifications_type_chk check (
      notification_type in (
        'ASSET_HANDOVER_PENDING',
        'ASSET_HANDOVER_ACKNOWLEDGED',
        'ASSET_RETURNED'
      )
    ),
  title text not null
    constraint company_asset_notifications_title_chk check (
      pg_catalog.length(pg_catalog.btrim(title)) between 1 and 240
    ),
  body text not null
    constraint company_asset_notifications_body_chk check (
      pg_catalog.length(body) <= 1000
    ),
  deep_link_path text not null
    constraint company_asset_notifications_deeplink_chk check (
      deep_link_path like '/%'
      and pg_catalog.length(deep_link_path) between 1 and 240
    ),
  is_read boolean not null default false,
  read_at timestamptz null,
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index if not exists company_asset_notifications_recipient_unread_idx
  on public.company_asset_notifications (recipient_app_user_id, is_read, created_at desc, notification_id desc);

create index if not exists company_asset_notifications_holding_idx
  on public.company_asset_notifications (holding_id)
  where holding_id is not null;

alter table public.company_asset_notifications enable row level security;
alter table public.company_asset_notifications force row level security;
revoke all on table public.company_asset_notifications from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Internal Helpers (0 EXECUTE grants)
-- =============================================================================

create or replace function public.asset__internal_active_user_id_for_person(
  p_person_id uuid
)
returns uuid
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_user_id uuid := null;
begin
  if p_person_id is null then
    return null;
  end if;

  select u.app_user_id
    into v_user_id
    from public.organization_account_person_links apl
    join public.direct_entry_app_users u
      on u.app_user_id = apl.app_user_id
     and u.enabled = true
   where apl.person_id = p_person_id
     and apl.ended_at is null
     and apl.started_at <= v_now
   order by apl.started_at desc, apl.link_id desc
   limit 1;

  return v_user_id;
end;
$function$;

revoke all on function public.asset__internal_active_user_id_for_person(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.asset__internal_notify_handover(
  p_asset_id uuid,
  p_holding_id uuid,
  p_holder_person_id uuid,
  p_assigned_by_user_id uuid,
  p_asset_code text,
  p_display_name text,
  p_assigned_quantity integer,
  p_occurred_at timestamptz
)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_recipient_user_id uuid;
  v_assigner_name text;
  v_title text;
  v_body text;
begin
  v_recipient_user_id := public.asset__internal_active_user_id_for_person(p_holder_person_id);
  if v_recipient_user_id is null then
    return null;
  end if;

  v_assigner_name := coalesce(
    nullif(pg_catalog.btrim((public.branch__internal_person_summary(p_assigned_by_user_id))->>'display_name'), ''),
    'Quản trị kho'
  );
  v_title := pg_catalog.left('Bàn giao tài sản cần xác nhận: ' || coalesce(p_asset_code, ''), 240);
  v_body := pg_catalog.left(
    coalesce(p_display_name, 'Tài sản') ||
    ' (SL: ' || greatest(1, coalesce(p_assigned_quantity, 1))::text || ')' ||
    ' · Người giao: ' || v_assigner_name ||
    '. Vui lòng kiểm tra và bấm Xác nhận đã nhận bàn giao.',
    1000
  );

  insert into public.company_asset_notifications (
    recipient_app_user_id,
    asset_id,
    holding_id,
    notification_type,
    title,
    body,
    deep_link_path,
    is_read,
    created_at
  )
  values (
    v_recipient_user_id,
    p_asset_id,
    p_holding_id,
    'ASSET_HANDOVER_PENDING',
    v_title,
    v_body,
    '/assets?tab=my-holdings',
    false,
    coalesce(p_occurred_at, pg_catalog.clock_timestamp())
  );

  return v_recipient_user_id;
end;
$function$;

revoke all on function public.asset__internal_notify_handover(uuid, uuid, uuid, uuid, text, text, integer, timestamptz)
  from public, anon, authenticated, service_role;

-- Enrich `asset__internal_asset_summary_json` with holder phone & job title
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
        'holder_phone', op.phone,
        'holder_job_title', op.job_title,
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
-- SECTION 3: Updated Handover, Acknowledge & Return RPCs (with notifications)
-- =============================================================================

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
  v_recipient_user_id uuid := null;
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
    v_assign_qty := coalesce((p_payload->>'assigned_quantity')::integer, 1);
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

    v_recipient_user_id := public.asset__internal_notify_handover(
      v_saved.asset_id,
      v_holding.holding_id,
      v_assign_person_id,
      p_app_user_id,
      v_saved.asset_code,
      v_saved.display_name,
      v_assign_qty,
      v_now
    );
  end if;

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'asset', public.asset__internal_asset_summary_json(v_saved.asset_id),
    'holding_id', case when v_assign_person_id is not null then v_holding.holding_id else null end,
    'recipient_app_user_id', v_recipient_user_id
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
  v_recipient_user_id uuid := null;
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

  v_recipient_user_id := public.asset__internal_notify_handover(
    v_asset.asset_id,
    v_holding.holding_id,
    v_person.person_id,
    p_app_user_id,
    v_asset.asset_code,
    v_asset.display_name,
    v_qty,
    v_now
  );

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'holding_id', v_holding.holding_id,
    'recipient_app_user_id', v_recipient_user_id,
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
  v_asset public.company_assets%rowtype;
  v_holder_name text := 'Nhân sự';
  v_assigner_notified_user_id uuid := null;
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

  select a.*
    into v_asset
    from public.company_assets a
   where a.asset_id = v_holding.asset_id;

  select coalesce(nullif(pg_catalog.btrim(op.full_name), ''), 'Nhân sự')
    into v_holder_name
    from public.organization_persons op
   where op.person_id = v_holding.holder_person_id;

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

    -- Auto-mark pending handover notification for this holding as read
    update public.company_asset_notifications
       set is_read = true,
           read_at = v_now
     where holding_id = v_holding.holding_id
       and notification_type = 'ASSET_HANDOVER_PENDING'
       and is_read = false;

    -- Notify assigner/storekeeper (skip if self-assigned or inactive)
    if v_holding.assigned_by_user_id is not null
       and v_holding.assigned_by_user_id <> p_app_user_id
       and exists (
         select 1
           from public.direct_entry_app_users u
          where u.app_user_id = v_holding.assigned_by_user_id
            and u.enabled = true
       ) then
      insert into public.company_asset_notifications (
        recipient_app_user_id,
        asset_id,
        holding_id,
        notification_type,
        title,
        body,
        deep_link_path,
        is_read,
        created_at
      )
      values (
        v_holding.assigned_by_user_id,
        v_holding.asset_id,
        v_holding.holding_id,
        'ASSET_HANDOVER_ACKNOWLEDGED',
        pg_catalog.left('Nhân sự đã ký nhận tài sản: ' || coalesce(v_asset.asset_code, ''), 240),
        pg_catalog.left(
          v_holder_name || ' đã xác nhận nhận bàn giao ' || coalesce(v_asset.display_name, 'tài sản') ||
          ' (SL: ' || v_holding.assigned_quantity::text || ').',
          1000
        ),
        '/assets/' || v_holding.asset_id::text,
        false,
        v_now
      );
      v_assigner_notified_user_id := v_holding.assigned_by_user_id;
    end if;
  end if;

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'holding_id', v_holding.holding_id,
    'acknowledged_at', public.branch__internal_iso_utc(v_holding.acknowledged_at),
    'version', v_holding.version,
    'assigned_by_user_id', v_assigner_notified_user_id,
    'asset_id', v_holding.asset_id,
    'asset_code', v_asset.asset_code,
    'asset_display_name', v_asset.display_name,
    'holder_display_name', v_holder_name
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

  -- Mark any stale pending handover notification read when returned
  update public.company_asset_notifications
     set is_read = true,
         read_at = v_now
   where holding_id = v_holding.holding_id
     and notification_type = 'ASSET_HANDOVER_PENDING'
     and is_read = false;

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

-- =============================================================================
-- SECTION 4: Asset Notifications Read / Mark-Read RPCs (service_role only)
-- =============================================================================

create or replace function public.asset_list_notifications_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_limit integer default 30
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb := public.asset__internal_actor_access(p_auth_subject, p_app_user_id);
  v_limit integer := greatest(1, least(coalesce(p_limit, 30), 100));
  v_unread integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  perform v_access;

  select pg_catalog.count(*)::integer
    into v_unread
    from public.company_asset_notifications n
   where n.recipient_app_user_id = p_app_user_id
     and n.is_read = false;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'notification_id', x.notification_id,
        'asset_id', x.asset_id,
        'holding_id', x.holding_id,
        'notification_type', x.notification_type,
        'title', x.title,
        'body', x.body,
        'deep_link_path', x.deep_link_path,
        'is_read', x.is_read,
        'read_at', public.branch__internal_iso_utc(x.read_at),
        'created_at', public.branch__internal_iso_utc(x.created_at)
      )
      order by x.created_at desc, x.notification_id desc
    ),
    '[]'::jsonb
  )
    into v_items
    from (
      select n.*
        from public.company_asset_notifications n
       where n.recipient_app_user_id = p_app_user_id
       order by n.created_at desc, n.notification_id desc
       limit v_limit
    ) x;

  return pg_catalog.jsonb_build_object(
    'unread_count', coalesce(v_unread, 0),
    'items', v_items
  );
end;
$function$;

revoke all on function public.asset_list_notifications_v1(uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_list_notifications_v1(uuid, uuid, integer)
  to service_role;

create or replace function public.asset_mark_notifications_read_v1(
  p_auth_subject uuid,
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
  v_access jsonb := public.asset__internal_actor_access(p_auth_subject, p_app_user_id);
  v_marked integer := 0;
  v_unread integer := 0;
begin
  perform v_access;

  if coalesce(p_mark_all, false) then
    update public.company_asset_notifications n
       set is_read = true,
           read_at = v_now
     where n.recipient_app_user_id = p_app_user_id
       and n.is_read = false;
    get diagnostics v_marked = row_count;
  elsif p_notification_id is not null then
    update public.company_asset_notifications n
       set is_read = true,
           read_at = v_now
     where n.notification_id = p_notification_id
       and n.recipient_app_user_id = p_app_user_id
       and n.is_read = false;
    get diagnostics v_marked = row_count;
  end if;

  select pg_catalog.count(*)::integer
    into v_unread
    from public.company_asset_notifications n
   where n.recipient_app_user_id = p_app_user_id
     and n.is_read = false;

  return pg_catalog.jsonb_build_object(
    'unread_count', coalesce(v_unread, 0),
    'marked_count', coalesce(v_marked, 0)
  );
end;
$function$;

revoke all on function public.asset_mark_notifications_read_v1(uuid, uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_mark_notifications_read_v1(uuid, uuid, uuid, boolean)
  to service_role;

-- =============================================================================
-- SECTION 5: Extend `asset_list_v1` with `stocktake_filter` & Progress KPIs
-- =============================================================================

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
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_month_start_utc timestamptz := (
    pg_catalog.date_trunc('month', v_now at time zone 'Asia/Ho_Chi_Minh')
    at time zone 'Asia/Ho_Chi_Minh'
  );
  v_cutoff_30d timestamptz := v_now - interval '30 days';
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
  v_stocktake_filter text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_filter->>'stocktake_filter', ''))), '');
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
  v_active_holdings_cnt integer := 0;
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

  if v_stocktake_filter is not null and v_stocktake_filter not in ('ALL', 'NEVER', 'OVERDUE_30D', 'PENDING_30D', 'VERIFIED_30D', 'VERIFIED_THIS_MONTH') then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;
  if v_stocktake_filter = 'ALL' then
    v_stocktake_filter := null;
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

    select pg_catalog.count(*)::integer
      into v_active_holdings_cnt
      from public.company_asset_holdings h
      join public.company_assets a on a.asset_id = h.asset_id
     where h.returned_at is null
       and (v_is_global or a.branch_id = any(v_managed_ids))
       and (v_branch_id is null or a.branch_id = v_branch_id)
       and (v_warehouse_id is null or a.warehouse_id = v_warehouse_id);
  end if;

  with base_scoped as (
    select a.asset_id,
           a.asset_class,
           a.status,
           a.last_stocktake_at,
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
  scoped_assets as (
    select bs.*
      from base_scoped bs
     where (
       v_stocktake_filter is null
       or (v_stocktake_filter = 'NEVER' and bs.last_stocktake_at is null)
       or (v_stocktake_filter = 'OVERDUE_30D' and bs.last_stocktake_at is not null and bs.last_stocktake_at < v_cutoff_30d)
       or (v_stocktake_filter = 'PENDING_30D' and (bs.last_stocktake_at is null or bs.last_stocktake_at < v_cutoff_30d))
       or (v_stocktake_filter = 'VERIFIED_30D' and bs.last_stocktake_at is not null and bs.last_stocktake_at >= v_cutoff_30d)
       or (v_stocktake_filter = 'VERIFIED_THIS_MONTH' and bs.last_stocktake_at is not null and bs.last_stocktake_at >= v_month_start_utc)
     )
  ),
  paged as (
    select sa.asset_id
      from scoped_assets sa
     order by
       case when v_stocktake_filter is not null then (sa.last_stocktake_at is not null)::integer else 0 end asc,
       sa.updated_at desc,
       sa.asset_code desc
     limit v_limit
    offset v_offset
  )
  select
    (select pg_catalog.count(*)::integer from scoped_assets),
    pg_catalog.jsonb_build_object(
      'total_assets', (select pg_catalog.count(*)::integer from base_scoped),
      'physical_count', (select pg_catalog.count(*) filter (where asset_class = 'PHYSICAL')::integer from base_scoped),
      'intangible_count', (select pg_catalog.count(*) filter (where asset_class = 'INTANGIBLE')::integer from base_scoped),
      'in_stock_count', (select pg_catalog.count(*) filter (where status = 'IN_STOCK')::integer from base_scoped),
      'in_use_count', (select pg_catalog.count(*) filter (where status = 'IN_USE')::integer from base_scoped),
      'maintenance_count', (select pg_catalog.count(*) filter (where status = 'MAINTENANCE')::integer from base_scoped),
      'my_active_holdings_count', coalesce(v_my_active_cnt, 0),
      'my_unacknowledged_count', coalesce(v_my_unack_cnt, 0),
      'pending_intakes_count', coalesce(v_pending_intakes_cnt, 0),
      'active_holdings_count', coalesce(v_active_holdings_cnt, 0),
      'stocktake_verified_30d_count', (
        select pg_catalog.count(*) filter (
          where status not in ('DISPOSED', 'LOST')
            and last_stocktake_at is not null
            and last_stocktake_at >= v_cutoff_30d
        )::integer from base_scoped
      ),
      'stocktake_pending_30d_count', (
        select pg_catalog.count(*) filter (
          where status not in ('DISPOSED', 'LOST')
            and (last_stocktake_at is null or last_stocktake_at < v_cutoff_30d)
        )::integer from base_scoped
      ),
      'stocktake_verified_this_month_count', (
        select pg_catalog.count(*) filter (
          where status not in ('DISPOSED', 'LOST')
            and last_stocktake_at is not null
            and last_stocktake_at >= v_month_start_utc
        )::integer from base_scoped
      )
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

-- =============================================================================
-- SECTION 6: Bulk Quick Stocktake Verification RPC (service_role only)
-- =============================================================================

create or replace function public.asset_bulk_verify_stocktake_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_asset_ids uuid[],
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
  v_unique_ids uuid[];
  v_fp text;
  v_idem public.company_asset_mutation_idempotency%rowtype;
  v_found_cnt integer := 0;
  v_forbidden_cnt integer := 0;
  v_aid uuid;
  v_resp jsonb;
begin
  if p_idempotency_key is null or p_asset_ids is null or pg_catalog.length(v_note) > 1000 then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  select array_agg(distinct x order by x)
    into v_unique_ids
    from unnest(p_asset_ids) as x
   where x is not null;

  if v_unique_ids is null or pg_catalog.cardinality(v_unique_ids) < 1 or pg_catalog.cardinality(v_unique_ids) > 100 then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  if not coalesce((v_access->>'can_verify_stocktake')::boolean, false) then
    raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
  end if;

  perform public.asset__internal_assert_no_secret(v_note);
  v_fp := public.asset__internal_fingerprint(
    pg_catalog.jsonb_build_object('asset_ids', v_unique_ids, 'note', v_note)
  );

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('company_asset_bulk_stocktake'),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select *
    into v_idem
    from public.company_asset_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> v_fp or v_idem.operation_kind <> 'ASSET_BULK_VERIFY_STOCKTAKE' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  select pg_catalog.count(*)::integer,
         pg_catalog.count(*) filter (where not (v_is_global or a.branch_id = any(v_managed_ids)))::integer
    into v_found_cnt, v_forbidden_cnt
    from public.company_assets a
   where a.asset_id = any(v_unique_ids);

  if v_found_cnt <> pg_catalog.cardinality(v_unique_ids) then
    raise exception 'ASSET_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_forbidden_cnt > 0 then
    raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
  end if;

  update public.company_assets a
     set last_stocktake_at = v_now,
         last_stocktake_by_user_id = p_app_user_id,
         updated_by_user_id = p_app_user_id,
         updated_at = v_now
   where a.asset_id = any(v_unique_ids);

  foreach v_aid in array v_unique_ids loop
    insert into public.company_asset_events (
      asset_id, event_kind, summary, payload_json, actor_user_id, occurred_at
    )
    values (
      v_aid,
      'STOCKTAKE_VERIFIED',
      pg_catalog.left(
        'Xác nhận kiểm kê nhanh' || case when v_note <> '' then ': ' || v_note else '' end,
        1000
      ),
      pg_catalog.jsonb_build_object('note', v_note, 'bulk', true),
      p_app_user_id,
      v_now
    );
  end loop;

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'verified_count', pg_catalog.cardinality(v_unique_ids),
    'verified_asset_ids', pg_catalog.to_jsonb(v_unique_ids),
    'verified_at', public.branch__internal_iso_utc(v_now)
  );

  insert into public.company_asset_mutation_idempotency (
    idempotency_key, operation_kind, actor_user_id, request_fingerprint, response_json, created_at
  )
  values (
    p_idempotency_key, 'ASSET_BULK_VERIFY_STOCKTAKE', p_app_user_id, v_fp, v_resp, v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.asset_bulk_verify_stocktake_v1(uuid, uuid, uuid[], text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_bulk_verify_stocktake_v1(uuid, uuid, uuid[], text, uuid)
  to service_role;

-- =============================================================================
-- SECTION 7: Active Assigned Holdings Directory RPC (service_role only)
-- =============================================================================

create or replace function public.asset_list_active_holdings_v1(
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
  v_branch_id uuid := null;
  v_warehouse_id uuid := null;
  v_holder_person_id uuid := null;
  v_asset_id uuid := null;
  v_asset_class text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_filter->>'asset_class', ''))), '');
  v_cat text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_filter->>'cost_category_code', ''))), '');
  v_ack_state text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_filter->>'ack_state', ''))), '');
  v_q text := nullif(pg_catalog.btrim(coalesce(v_filter->>'q', '')), '');
  v_q_like text := null;
  v_limit integer := coalesce((v_filter->>'limit')::integer, 50);
  v_offset integer := coalesce((v_filter->>'offset')::integer, 0);
  v_total_count integer := 0;
  v_summary jsonb;
  v_items jsonb := '[]'::jsonb;
begin
  if pg_catalog.jsonb_typeof(v_filter) <> 'object' then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  if not v_can_view_company then
    raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
  end if;

  if nullif(pg_catalog.btrim(coalesce(v_filter->>'branch_id', '')), '') is not null then
    v_branch_id := (pg_catalog.btrim(v_filter->>'branch_id'))::uuid;
    if not v_is_global and not (v_branch_id = any(v_managed_ids)) then
      raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
    end if;
  end if;

  if nullif(pg_catalog.btrim(coalesce(v_filter->>'warehouse_id', '')), '') is not null then
    v_warehouse_id := (pg_catalog.btrim(v_filter->>'warehouse_id'))::uuid;
  end if;

  if nullif(pg_catalog.btrim(coalesce(v_filter->>'holder_person_id', '')), '') is not null then
    v_holder_person_id := (pg_catalog.btrim(v_filter->>'holder_person_id'))::uuid;
  end if;

  if nullif(pg_catalog.btrim(coalesce(v_filter->>'asset_id', '')), '') is not null then
    v_asset_id := (pg_catalog.btrim(v_filter->>'asset_id'))::uuid;
  end if;

  if v_asset_class is not null and v_asset_class not in ('PHYSICAL', 'INTANGIBLE') then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;

  if v_ack_state is not null and v_ack_state not in ('ALL', 'PENDING', 'ACKNOWLEDGED') then
    raise exception 'ASSET_INPUT_INVALID' using errcode = '22023';
  end if;
  if v_ack_state = 'ALL' then
    v_ack_state := null;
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

  with scoped_holdings as (
    select
      h.holding_id,
      h.asset_id,
      h.holder_person_id,
      h.assigned_quantity,
      h.seat_or_sub_identifier,
      h.assigned_by_user_id,
      h.assigned_at,
      h.acknowledged_at,
      h.handover_note,
      h.version,
      a.asset_code,
      a.display_name,
      a.asset_class,
      a.tracking_mode,
      a.cost_category_code,
      a.status as asset_status,
      a.serial_or_imei,
      a.brand_model,
      a.sim_phone_number,
      a.sim_carrier,
      a.sim_kind,
      a.account_identifier,
      a.expires_on,
      a.purchase_cost_vnd,
      a.total_quantity,
      a.available_quantity,
      a.branch_id,
      b.branch_code,
      b.display_name as branch_name,
      a.warehouse_id,
      w.warehouse_code,
      w.display_name as warehouse_name,
      op.full_name as holder_display_name,
      op.employee_code as holder_employee_code,
      op.phone as holder_phone,
      op.job_title as holder_job_title,
      op.status as holder_status,
      pg_catalog.round(
        (coalesce(a.purchase_cost_vnd, 0)::numeric * h.assigned_quantity::numeric)
        / greatest(1, a.total_quantity)::numeric,
        0
      )::bigint as estimated_value_vnd
    from public.company_asset_holdings h
    join public.company_assets a on a.asset_id = h.asset_id
    join public.attendance_branches b on b.branch_id = a.branch_id
    join public.branch_warehouses w on w.warehouse_id = a.warehouse_id
    join public.organization_persons op on op.person_id = h.holder_person_id
   where h.returned_at is null
     and (v_is_global or a.branch_id = any(v_managed_ids))
     and (v_branch_id is null or a.branch_id = v_branch_id)
     and (v_warehouse_id is null or a.warehouse_id = v_warehouse_id)
     and (v_holder_person_id is null or h.holder_person_id = v_holder_person_id)
     and (v_asset_id is null or h.asset_id = v_asset_id)
     and (v_asset_class is null or a.asset_class = v_asset_class)
     and (v_cat is null or a.cost_category_code = v_cat)
     and (
       v_ack_state is null
       or (v_ack_state = 'PENDING' and h.acknowledged_at is null)
       or (v_ack_state = 'ACKNOWLEDGED' and h.acknowledged_at is not null)
     )
     and (
       v_q_like is null
       or pg_catalog.lower(a.asset_code) like v_q_like escape '\'
       or pg_catalog.lower(a.display_name) like v_q_like escape '\'
       or pg_catalog.lower(coalesce(a.serial_or_imei, '')) like v_q_like escape '\'
       or pg_catalog.lower(coalesce(a.sim_phone_number, '')) like v_q_like escape '\'
       or pg_catalog.lower(coalesce(a.account_identifier, '')) like v_q_like escape '\'
       or pg_catalog.lower(coalesce(a.brand_model, '')) like v_q_like escape '\'
       or pg_catalog.lower(op.full_name) like v_q_like escape '\'
       or pg_catalog.lower(op.employee_code) like v_q_like escape '\'
       or pg_catalog.lower(coalesce(op.phone, '')) like v_q_like escape '\'
     )
  ),
  paged as (
    select sh.*
      from scoped_holdings sh
     order by (sh.acknowledged_at is null) desc, sh.assigned_at desc, sh.holding_id desc
     limit v_limit
    offset v_offset
  )
  select
    (select pg_catalog.count(*)::integer from scoped_holdings),
    pg_catalog.jsonb_build_object(
      'active_holdings_count', (select pg_catalog.count(*)::integer from scoped_holdings),
      'unacknowledged_count', (select pg_catalog.count(*) filter (where acknowledged_at is null)::integer from scoped_holdings),
      'acknowledged_count', (select pg_catalog.count(*) filter (where acknowledged_at is not null)::integer from scoped_holdings),
      'distinct_holders_count', (select pg_catalog.count(distinct holder_person_id)::integer from scoped_holdings),
      'total_estimated_value_vnd', coalesce((select pg_catalog.sum(estimated_value_vnd)::bigint from scoped_holdings), 0)
    ),
    coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'holding_id', p.holding_id,
            'asset_id', p.asset_id,
            'asset_code', p.asset_code,
            'display_name', p.display_name,
            'asset_class', p.asset_class,
            'tracking_mode', p.tracking_mode,
            'cost_category_code', p.cost_category_code,
            'status', p.asset_status,
            'serial_or_imei', p.serial_or_imei,
            'brand_model', p.brand_model,
            'sim_phone_number', p.sim_phone_number,
            'sim_carrier', p.sim_carrier,
            'sim_kind', p.sim_kind,
            'account_identifier', p.account_identifier,
            'expires_on', p.expires_on::text,
            'purchase_cost_vnd', p.purchase_cost_vnd,
            'estimated_value_vnd', p.estimated_value_vnd,
            'total_quantity', p.total_quantity,
            'available_quantity', p.available_quantity,
            'branch_id', p.branch_id,
            'branch_code', p.branch_code,
            'branch_name', p.branch_name,
            'warehouse_id', p.warehouse_id,
            'warehouse_code', p.warehouse_code,
            'warehouse_name', p.warehouse_name,
            'holder_person_id', p.holder_person_id,
            'holder_display_name', p.holder_display_name,
            'holder_employee_code', p.holder_employee_code,
            'holder_phone', p.holder_phone,
            'holder_job_title', p.holder_job_title,
            'holder_status', p.holder_status,
            'assigned_quantity', p.assigned_quantity,
            'seat_or_sub_identifier', p.seat_or_sub_identifier,
            'handover_note', p.handover_note,
            'assigned_by_user_id', p.assigned_by_user_id,
            'assigned_by_display_name', (public.branch__internal_person_summary(p.assigned_by_user_id))->>'display_name',
            'assigned_at', public.branch__internal_iso_utc(p.assigned_at),
            'acknowledged_at', public.branch__internal_iso_utc(p.acknowledged_at),
            'version', p.version
          )
          order by (p.acknowledged_at is null) desc, p.assigned_at desc, p.holding_id desc
        )
        from paged p
      ),
      '[]'::jsonb
    )
    into v_total_count, v_summary, v_items;

  v_total_count := coalesce(v_total_count, 0);

  return pg_catalog.jsonb_build_object(
    'viewer', v_access,
    'access', v_access,
    'summary', v_summary,
    'total', v_total_count,
    'total_count', v_total_count,
    'limit', v_limit,
    'offset', v_offset,
    'has_more', (v_offset + pg_catalog.jsonb_array_length(v_items)) < v_total_count,
    'items', v_items,
    'branches', coalesce((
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
    ), '[]'::jsonb),
    'warehouses', coalesce((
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
    ), '[]'::jsonb),
    'person_options', coalesce((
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
  );
end;
$function$;

revoke all on function public.asset_list_active_holdings_v1(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_list_active_holdings_v1(uuid, uuid, jsonb)
  to service_role;


-- =============================================================================
-- SECTION 8: Approval Engine — Auto-Skip Intermediate Self-Approver Steps
--   Fixes: When a Team Leader / Department Head / Ops Head creates a
--   PROCUREMENT_EXPENSE request, intermediate review steps where the requester
--   themselves is the sole approver now auto-skip cleanly
--   (`skip_reason = 'SELF_REQUESTER_IS_APPROVER'`) instead of falling back to
--   unrelated ADMIN_FALLBACK reviewers or failing with APPROVAL_NODE_UNRESOLVED.
--   Safety: NEVER skips BoD (`requires_bod_role = true`) or disburse/evidence nodes.
-- =============================================================================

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
  v_node_type text;
  v_skip_self boolean;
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

    v_node_type := pg_catalog.upper(pg_catalog.btrim(coalesce(v_node->>'node_type', 'APPROVAL')));

    v_req_bod := coalesce(
      (v_node->>'requires_bod_role')::boolean,
      (
        pg_catalog.upper(pg_catalog.btrim(coalesce(v_spec->>'source', v_spec->>'type', ''))) = 'MODULE_ROLE'
        and pg_catalog.upper(pg_catalog.btrim(coalesce(v_spec->>'role_code', ''))) = 'APPROVAL_BOD_APPROVER'
      ),
      false
    );

    v_skip_self := coalesce((v_node->>'skip_if_requester_is_approver')::boolean, false)
      and not v_req_bod
      and v_node_type in ('APPROVAL', 'REVIEW');

    v_norm_nodes := v_norm_nodes || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'node_position', v_idx,
        'node_key', pg_catalog.lower(pg_catalog.btrim(coalesce(v_node->>'node_key', ''))),
        'title', pg_catalog.btrim(coalesce(v_node->>'title', '')),
        'node_type', v_node_type,
        'consensus_mode', pg_catalog.upper(pg_catalog.btrim(coalesce(v_node->>'consensus_mode', 'PARALLEL_ANY'))),
        'requires_bod_role', v_req_bod,
        'allow_self_approve', coalesce((v_node->>'allow_self_approve')::boolean, false),
        'skip_if_requester_is_approver', v_skip_self,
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

create or replace function public.approval__internal_should_auto_skip_self_node(
  p_node jsonb,
  p_requester_app_user_id uuid,
  p_project_id text default null,
  p_branch_id uuid default null
)
returns boolean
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
  v_req_bod boolean := coalesce((p_node->>'requires_bod_role')::boolean, false);
  v_allow_self boolean := coalesce((p_node->>'allow_self_approve')::boolean, false);
  v_skip_flag boolean := coalesce((p_node->>'skip_if_requester_is_approver')::boolean, false);
  v_spec jsonb := coalesce(p_node->'assignee_spec', '{}'::jsonb);
  v_src text := pg_catalog.upper(pg_catalog.btrim(coalesce(v_spec->>'source', v_spec->>'type', '')));
  v_dept_id uuid := null;
  v_dept_head uuid := null;
  v_target_dept_id_text text;
  v_target_dept_code text;
  v_other_tl_cnt integer := 0;
  v_self_is_tl boolean := false;
  v_other_bm_cnt integer := 0;
  v_self_is_bm boolean := false;
  v_other_pm_cnt integer := 0;
  v_self_is_pm boolean := false;
begin
  if not v_skip_flag or v_req_bod or v_allow_self or v_node_type not in ('APPROVAL', 'REVIEW') then
    return false;
  end if;

  if v_src in ('REQUESTER', 'AI_AGENT') then
    return false;
  end if;

  if v_src = 'DIRECT_TEAM_LEADER' then
    select
      pg_catalog.count(*) filter (where tla.leader_app_user_id <> p_requester_app_user_id)::integer,
      pg_catalog.bool_or(tla.leader_app_user_id = p_requester_app_user_id)
      into v_other_tl_cnt, v_self_is_tl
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
       and u.enabled = true;

    -- Another active team leader exists -> let them review
    if coalesce(v_other_tl_cnt, 0) > 0 then
      return false;
    end if;

    -- Resolve requester's own department head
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
      v_dept_head := public.leave_management__internal_resolve_department_head_user(v_dept_id, v_now);
    end if;

    -- If requester is Team Leader but has a DIFFERENT Department Head -> escalate to Department Head (do NOT skip)
    if v_dept_head is not null and v_dept_head <> p_requester_app_user_id then
      return false;
    end if;

    -- If requester IS their Department Head -> auto-skip Step 1 cleanly!
    if v_dept_head is not null and v_dept_head = p_requester_app_user_id then
      return true;
    end if;

    -- If requester IS a Team Leader and has no Department Head above them -> check Branch Manager; if none/self, auto-skip
    if coalesce(v_self_is_tl, false) then
      if p_branch_id is not null then
        select pg_catalog.count(*) filter (where a.app_user_id <> p_requester_app_user_id)::integer
          into v_other_bm_cnt
          from public.branch_manager_assignments a
          join public.direct_entry_app_users u
            on u.app_user_id = a.app_user_id
           and u.enabled = true
         where a.branch_id = p_branch_id
           and a.role_kind = 'MANAGER'
           and a.revoked_at is null
           and a.valid_from <= v_today
           and (a.valid_to is null or v_today <= a.valid_to);
        if coalesce(v_other_bm_cnt, 0) > 0 then
          return false;
        end if;
      end if;
      return true;
    end if;

    -- If requester is Branch Manager of p_branch_id (and has no team leader / dept head) -> auto-skip Step 1
    if p_branch_id is not null then
      select
        pg_catalog.count(*) filter (where a.app_user_id <> p_requester_app_user_id)::integer,
        pg_catalog.bool_or(a.app_user_id = p_requester_app_user_id)
        into v_other_bm_cnt, v_self_is_bm
        from public.branch_manager_assignments a
        join public.direct_entry_app_users u
          on u.app_user_id = a.app_user_id
         and u.enabled = true
       where a.branch_id = p_branch_id
         and a.role_kind = 'MANAGER'
         and a.revoked_at is null
         and a.valid_from <= v_today
         and (a.valid_to is null or v_today <= a.valid_to);
      if coalesce(v_self_is_bm, false) and coalesce(v_other_bm_cnt, 0) = 0 then
        return true;
      end if;
    end if;

    return false;
  elsif v_src = 'DEPARTMENT_HEAD' then
    v_target_dept_id_text := nullif(pg_catalog.btrim(coalesce(v_spec->>'department_id', '')), '');
    v_target_dept_code := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_spec->>'department_code', ''))), '');

    if v_target_dept_id_text is not null
       and v_target_dept_id_text ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      select d.department_id
        into v_dept_id
        from public.organization_departments d
       where d.department_id = v_target_dept_id_text::uuid
         and d.is_active = true
       limit 1;
    elsif v_target_dept_code is not null then
      select d.department_id
        into v_dept_id
        from public.organization_departments d
       where d.is_active = true
         and (
           pg_catalog.upper(coalesce(d.code, '')) = v_target_dept_code
           or pg_catalog.upper(coalesce(d.system_key, '')) = v_target_dept_code
         )
       order by (pg_catalog.upper(coalesce(d.code, '')) = v_target_dept_code) desc, d.department_id asc
       limit 1;
    else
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
    end if;

    if v_dept_id is not null then
      v_dept_head := public.leave_management__internal_resolve_department_head_user(v_dept_id, v_now);
      if v_dept_head is not null and v_dept_head = p_requester_app_user_id then
        return true;
      end if;
    end if;
    return false;
  elsif v_src = 'BRANCH_MANAGER' and p_branch_id is not null then
    select
      pg_catalog.count(*) filter (where a.app_user_id <> p_requester_app_user_id)::integer,
      pg_catalog.bool_or(a.app_user_id = p_requester_app_user_id)
      into v_other_bm_cnt, v_self_is_bm
      from public.branch_manager_assignments a
      join public.direct_entry_app_users u
        on u.app_user_id = a.app_user_id
       and u.enabled = true
     where a.branch_id = p_branch_id
       and a.role_kind = 'MANAGER'
       and a.revoked_at is null
       and a.valid_from <= v_today
       and (a.valid_to is null or v_today <= a.valid_to);
    return coalesce(v_self_is_bm, false) and coalesce(v_other_bm_cnt, 0) = 0;
  elsif v_src = 'PROJECT_MANAGER' and p_project_id is not null then
    select
      pg_catalog.count(*) filter (where u.app_user_id <> p_requester_app_user_id)::integer,
      pg_catalog.bool_or(u.app_user_id = p_requester_app_user_id)
      into v_other_pm_cnt, v_self_is_pm
      from public.direct_entry_app_users u
     where u.enabled = true
       and not public.partner__internal_is_partner_app_user(u.app_user_id)
       and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
       and public.salary_advance__internal_is_effective_project_manager(u.app_user_id, p_project_id, v_today);
    return coalesce(v_self_is_pm, false) and coalesce(v_other_pm_cnt, 0) = 0;
  end if;

  return false;
end;
$function$;

revoke all on function public.approval__internal_should_auto_skip_self_node(jsonb, uuid, text, uuid)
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
  v_auto_skip_self boolean;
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
    v_auto_skip_self := false;
    if v_will_run then
      v_auto_skip_self := public.approval__internal_should_auto_skip_self_node(
        v_node,
        v_req.requester_app_user_id,
        v_req.project_id,
        v_req.branch_id
      );
    end if;

    if not v_will_run or v_auto_skip_self then
      v_skip_reason := case
        when v_auto_skip_self then 'SELF_REQUESTER_IS_APPROVER'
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
          'Yêu cầu duyệt mới: ' || v_req.request_code,
          v_req.title || ' — Bước: ' || (v_node->>'title'),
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
      'Hoàn tất phê duyệt: ' || v_req.request_code,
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

-- Enable `skip_if_requester_is_approver = true` on intermediate management review
-- nodes (`team_or_dept_review`, `ops_department_review`) of currently published
-- PROCUREMENT_EXPENSE workflows (idempotent, never touches BoD or Finance nodes).
update public.approval_workflow_versions v
   set blueprint_json = pg_catalog.jsonb_set(
         v.blueprint_json,
         '{nodes}',
         coalesce(
           (
             select pg_catalog.jsonb_agg(
               case
                 when (n->>'node_key') in ('team_or_dept_review', 'ops_department_review')
                      and coalesce((n->>'requires_bod_role')::boolean, false) = false
                      and coalesce(n->>'node_type', 'APPROVAL') in ('APPROVAL', 'REVIEW')
                   then n || pg_catalog.jsonb_build_object('skip_if_requester_is_approver', true)
                 else n
               end
               order by ord asc
             )
               from pg_catalog.jsonb_array_elements(coalesce(v.blueprint_json->'nodes', '[]'::jsonb)) with ordinality as elem(n, ord)
           ),
           coalesce(v.blueprint_json->'nodes', '[]'::jsonb)
         ),
         true
       ),
       updated_at = pg_catalog.clock_timestamp()
  from public.approval_templates t
 where t.template_id = v.template_id
   and t.code = 'PROCUREMENT_EXPENSE'
   and v.status = 'PUBLISHED';

-- =============================================================================
-- 9. Worker Payment Bank Account Number — Allow Alphanumeric Virtual/Alias Accounts
--    (e.g. BVBank/ZaloPay `99ZP26286M80196086`, MoMo, Bank Nickname Accounts)
--    Patches `public.direct_entry_privileged_edit` in-place while preserving
--    proowner, proacl, prosecdef, and proconfig.
-- =============================================================================
do $patch_privileged_edit_alphanumeric_bank_account$
declare
  v_signature regprocedure :=
    'public.direct_entry_privileged_edit(uuid,uuid,uuid,integer,jsonb,text,text)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old text := $old$v_payment_account_number !~ '^[0-9]{1,64}$'$old$;
  v_new text := $new$v_payment_account_number !~ '^[A-Za-z0-9]{1,64}$'$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_signature;

  v_next := replace(v_source, E'\r\n', E'\n');

  if position(v_new in v_next) = 0 then
    if position(v_old in v_next) = 0 then
      raise exception 'alphanumeric bank account patch drift in direct_entry_privileged_edit'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old, v_new);
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_proc p
     where p.oid = v_signature
       and p.proowner = v_before_owner
       and p.proacl is not distinct from v_before_acl
       and p.prosecdef is not distinct from v_before_secdef
       and p.proconfig is not distinct from v_before_config
  ) then
    raise exception 'alphanumeric bank account patch changed security metadata on direct_entry_privileged_edit'
      using errcode = '55000';
  end if;
end;
$patch_privileged_edit_alphanumeric_bank_account$;

-- =============================================================================
-- 10. Salary Advance Anti-Fraud Multi-Advance Photo History
--     Patches `public.salary_advance__internal_query_worker_history` in-place
--     to expose `current_evidence_version` and `evidence_kind` on each completed
--     advance history item so Accountants / BoD / PMs can view and compare
--     private handover/receipt photos across past advances for the same worker.
-- =============================================================================
do $patch_worker_history_evidence_fields$
declare
  v_signature regprocedure :=
    'public.salary_advance__internal_query_worker_history(uuid,uuid,boolean,text[],date,text,text,text,text,text,integer)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_secdef boolean;
  v_before_config text[];
  v_source text;
  v_definition text;
  v_next text;
  v_old_select text := $old$           r.request_state,
           r.evidence_review_state,$old$;
  v_new_select text := $new$           r.request_state,
           r.evidence_review_state,
           r.current_evidence_version,$new$;
  v_old_json text := $old$               'request_state', t.request_state,
               'evidence_review_state', t.evidence_review_state,$old$;
  v_new_json text := $new$               'request_state', t.request_state,
               'evidence_review_state', t.evidence_review_state,
               'current_evidence_version', case
                 when coalesce(t.current_evidence_version, 0) >= 1
                   then t.current_evidence_version
                 else null
               end,
               'evidence_kind', case
                 when coalesce(t.current_evidence_version, 0) >= 1 then
                   case
                     when t.payment_method = 'BANK_TRANSFER' then 'BANK_TRANSFER_RECEIPT'
                     else 'CASH_HANDOVER_PHOTO'
                   end
                 else null
               end,$new$;
begin
  select p.proowner, p.proacl, p.prosecdef, p.proconfig, p.prosrc, pg_catalog.pg_get_functiondef(p.oid)
    into v_before_owner, v_before_acl, v_before_secdef, v_before_config, v_source, v_definition
    from pg_catalog.pg_proc p
   where p.oid = v_signature;

  v_next := replace(v_source, E'\r\n', E'\n');

  if position('''current_evidence_version''' in v_next) = 0 then
    if position(v_old_select in v_next) = 0 or position(v_old_json in v_next) = 0 then
      raise exception 'worker history evidence fields patch drift in salary_advance__internal_query_worker_history'
        using errcode = '55000';
    end if;
    v_next := replace(v_next, v_old_select, v_new_select);
    v_next := replace(v_next, v_old_json, v_new_json);
    execute replace(replace(v_definition, E'\r\n', E'\n'), replace(v_source, E'\r\n', E'\n'), v_next);
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_proc p
     where p.oid = v_signature
       and p.proowner = v_before_owner
       and p.proacl is not distinct from v_before_acl
       and p.prosecdef is not distinct from v_before_secdef
       and p.proconfig is not distinct from v_before_config
  ) then
    raise exception 'worker history evidence fields patch changed security metadata'
      using errcode = '55000';
  end if;
end;
$patch_worker_history_evidence_fields$;
