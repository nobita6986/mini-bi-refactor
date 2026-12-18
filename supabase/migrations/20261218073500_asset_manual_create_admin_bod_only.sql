-- =============================================================================
-- Migration #370:
--   Restrict manual asset creation (opening balance / pre-existing assets) and
--   BULK total_quantity increases in asset_upsert_v1 strictly to Admin / BoD
--   (is_admin_or_bod = true). Branch managers, custodians, and HR operators
--   continue to intake assets via approved PROCUREMENT_EXPENSE requests and
--   manage custody/stocktake/metadata updates normally.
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
    'can_create_manual_asset', v_is_admin_or_bod,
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
  v_is_admin_or_bod boolean := coalesce((v_access->>'is_admin_or_bod')::boolean, false);
  v_is_global_manage boolean := (
    v_is_admin_or_bod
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
    if not v_is_admin_or_bod then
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
    if v_total_qty > v_existing.total_quantity and not v_is_admin_or_bod then
      raise exception 'ASSET_FORBIDDEN' using errcode = '42501';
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
