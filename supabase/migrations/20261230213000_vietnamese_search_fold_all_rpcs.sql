-- Migration: Fix Vietnamese case- and diacritic-insensitive search across all active BI search RPCs.
-- Root cause: Production PostgreSQL uses datcollate='C' / datctype='C', where ILIKE and lower()
-- ignore uppercase Vietnamese diacritics ('Tú' ILIKE '%TÚ%' = false, lower('ĐỨC TÚ') = 'ĐỨc tÚ').
-- Uses existing IMMUTABLE helper public.worker_identity_fold_vietnamese(text) (NFD strip + đ/Đ->d + ICU lower).
-- Preserves all exact signatures, defaults, volatility, SECURITY DEFINER, search_path, and S0-T1-C ACLs.

begin;

-- asset_list_active_holdings_v1 (3 args)
CREATE OR REPLACE FUNCTION public.asset_list_active_holdings_v1(p_auth_subject uuid, p_app_user_id uuid, p_filter jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
       v_q is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(a.asset_code), public.worker_identity_fold_vietnamese(v_q)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(a.display_name), public.worker_identity_fold_vietnamese(v_q)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(a.serial_or_imei, '')), public.worker_identity_fold_vietnamese(v_q)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(a.sim_phone_number, '')), public.worker_identity_fold_vietnamese(v_q)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(a.account_identifier, '')), public.worker_identity_fold_vietnamese(v_q)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(a.brand_model, '')), public.worker_identity_fold_vietnamese(v_q)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(op.full_name), public.worker_identity_fold_vietnamese(v_q)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(op.employee_code), public.worker_identity_fold_vietnamese(v_q)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(op.phone, '')), public.worker_identity_fold_vietnamese(v_q)) > 0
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
$function$
;
revoke all on function public.asset_list_active_holdings_v1(p_auth_subject uuid, p_app_user_id uuid, p_filter jsonb) from public, anon, authenticated, service_role;
grant execute on function public.asset_list_active_holdings_v1(p_auth_subject uuid, p_app_user_id uuid, p_filter jsonb) to service_role;

-- asset_list_v1 (3 args)
CREATE OR REPLACE FUNCTION public.asset_list_v1(p_auth_subject uuid, p_app_user_id uuid, p_filter jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
         v_q is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(a.asset_code), public.worker_identity_fold_vietnamese(v_q)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(a.display_name), public.worker_identity_fold_vietnamese(v_q)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(a.serial_or_imei, '')), public.worker_identity_fold_vietnamese(v_q)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(a.sim_phone_number, '')), public.worker_identity_fold_vietnamese(v_q)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(a.account_identifier, '')), public.worker_identity_fold_vietnamese(v_q)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(a.brand_model, '')), public.worker_identity_fold_vietnamese(v_q)) > 0
         or exists (
           select 1
             from public.company_asset_holdings h2
             join public.organization_persons op2
               on op2.person_id = h2.holder_person_id
            where h2.asset_id = a.asset_id
              and h2.returned_at is null
              and (v_scope = 'COMPANY' or h2.holder_person_id = v_my_person_id)
              and (
                pg_catalog.strpos(public.worker_identity_fold_vietnamese(op2.full_name), public.worker_identity_fold_vietnamese(v_q)) > 0
                or pg_catalog.strpos(public.worker_identity_fold_vietnamese(op2.employee_code), public.worker_identity_fold_vietnamese(v_q)) > 0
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
$function$
;
revoke all on function public.asset_list_v1(p_auth_subject uuid, p_app_user_id uuid, p_filter jsonb) from public, anon, authenticated, service_role;
grant execute on function public.asset_list_v1(p_auth_subject uuid, p_app_user_id uuid, p_filter jsonb) to service_role;

-- attendance_admin_report (8 args)
CREATE OR REPLACE FUNCTION public.attendance_admin_report(p_auth_subject uuid, p_app_user_id uuid, p_from_date date, p_to_date date, p_page integer, p_page_size integer, p_search text, p_employee_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_scope_kind text;
  v_scope_team_ids uuid[];
  v_scope_department_ids uuid[];
  v_can_configure_hq boolean;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_to_date date := coalesce(p_to_date, v_today_vn);
  v_from_date date := coalesce(p_from_date, coalesce(p_to_date, v_today_vn) - 6);
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_pattern text;
  v_employee_options jsonb := '[]'::jsonb;
  v_current_hq jsonb;
  v_overview jsonb;
  v_total_rows integer := 0;
  v_total_pages integer := 1;
  v_items jsonb := '[]'::jsonb;
begin
  select s.scope_kind, s.team_ids, s.department_ids, s.can_configure_hq
    into v_scope_kind, v_scope_team_ids, v_scope_department_ids, v_can_configure_hq
    from public.attendance__internal_resolve_report_scope_v2(
      p_auth_subject,
      p_app_user_id
    ) s;

  if v_from_date in ('infinity'::date, '-infinity'::date)
     or v_to_date in ('infinity'::date, '-infinity'::date)
     or v_from_date > v_to_date
     or (v_to_date - v_from_date) > 366 then
    raise exception 'ATTENDANCE_REPORT_RANGE_INVALID' using errcode = '22023';
  end if;

  if v_page < 1 or v_page > 1000 or v_page_size < 1 or v_page_size > 100 then
    raise exception 'ATTENDANCE_REPORT_PAGINATION_INVALID' using errcode = '22023';
  end if;

  if v_search is not null then
    if pg_catalog.length(v_search) > 120 or v_search ~ '[\x00-\x1F\x7F]' then
      raise exception 'ATTENDANCE_REPORT_SEARCH_INVALID' using errcode = '22023';
    end if;
    if p_employee_id is not null then
      raise exception 'ATTENDANCE_REPORT_FILTER_CONFLICT' using errcode = '22023';
    end if;
    v_search_pattern :=
      '%' || pg_catalog.replace(
        pg_catalog.replace(
          pg_catalog.replace(v_search, '\', '\\'),
          '%',
          '\%'
        ),
        '_',
        '\_'
      ) || '%';
  end if;

  if v_scope_kind <> 'all'
     and p_employee_id is not null
     and not public.attendance__internal_has_any_scope_day_in_range(
       v_scope_kind,
       v_scope_team_ids,
       v_scope_department_ids,
       p_employee_id,
       v_from_date,
       v_to_date,
       v_today_vn,
       v_now
     ) then
    raise exception 'ATTENDANCE_REPORT_ACCESS_DENIED' using errcode = '42501';
  end if;

  if v_scope_kind = 'all' then
    select jsonb_build_object(
             'version', h.version,
             'latitude', h.latitude,
             'longitude', h.longitude,
             'effective_from', pg_catalog.to_char(h.effective_from at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
             'effective_from_local', pg_catalog.to_char(h.effective_from at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI:SS'),
             'configured_by_display_name', coalesce(ident.employee_display_name, u.display_name)
           )
      into v_current_hq
      from public.attendance_hq_location_revisions h
      join public.direct_entry_app_users u
        on u.app_user_id = h.configured_by_user_id
      left join lateral public.attendance__internal_resolve_employee_identity(u.app_user_id) ident on true
     order by h.effective_from desc, h.version desc
     limit 1;
  else
    v_current_hq := null;
  end if;

  -- Strictly filter check-ins per business_date BEFORE building employee_options, overview, or pagination.
  -- Real historical check-ins of SHARED/SERVICE/DISABLED accounts stay visible to authorized viewers.
  with scoped_checkins as materialized (
    select
      c.*,
      u.display_name as raw_display_name
    from public.attendance_checkins c
    join public.direct_entry_app_users u
      on u.app_user_id = c.app_user_id
    where c.business_date between v_from_date and v_to_date
      and (
        v_scope_kind = 'all'
        or public.attendance__internal_is_employee_in_scope_on_date(
          v_scope_kind,
          v_scope_team_ids,
          v_scope_department_ids,
          c.app_user_id,
          c.business_date,
          v_today_vn,
          v_now
        )
      )
  ),
  scoped_employee_identities as materialized (
    select
      du.app_user_id,
      du.raw_display_name,
      ident.employee_display_name,
      ident.personnel_code
    from (
      select distinct
        sc.app_user_id,
        sc.raw_display_name
      from scoped_checkins sc
    ) du
    cross join lateral public.attendance__internal_resolve_employee_identity(
      du.app_user_id
    ) ident
  ),
  employee_options_agg as (
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'app_user_id', sei.app_user_id,
          'display_name', sei.employee_display_name,
          'personnel_code', sei.personnel_code
        )
        order by pg_catalog.lower(sei.employee_display_name) asc,
                 sei.employee_display_name asc,
                 coalesce(sei.personnel_code, '') asc,
                 sei.app_user_id asc
      ),
      '[]'::jsonb
    ) as employee_options
    from scoped_employee_identities sei
  ),
  filtered_employees as materialized (
    select
      sei.app_user_id,
      sei.employee_display_name,
      sei.personnel_code
    from scoped_employee_identities sei
    where (p_employee_id is null or sei.app_user_id = p_employee_id)
      and (
        v_search is null
        or pg_catalog.strpos(public.worker_identity_fold_vietnamese(sei.employee_display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
        or pg_catalog.strpos(public.worker_identity_fold_vietnamese(sei.raw_display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
        or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(sei.personnel_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
      )
  ),
  filtered_base as (
    select
      c.checkin_id,
      c.app_user_id,
      fe.employee_display_name,
      fe.personnel_code,
      c.business_date,
      c.sequence_in_day,
      c.captured_at,
      c.received_at,
      c.time_source,
      c.time_verified,
      c.sync_delay_seconds,
      c.latitude,
      c.longitude,
      c.accuracy_meters,
      c.address_hint,
      c.note,
      c.distance_target_kind,
      c.branch_id_used,
      c.branch_code_used,
      c.branch_name_used,
      c.branch_version_used,
      c.hq_version_used as persisted_hq_version_used,
      c.distance_meters as persisted_distance_meters,
      c.distance_status as persisted_distance_status,
      (
        c.latitude is not null
        and c.longitude is not null
        and c.accuracy_meters is not null
        and c.latitude not in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
        and c.longitude not in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
        and c.accuracy_meters not in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
        and c.latitude >= -90.0 and c.latitude <= 90.0
        and c.longitude >= -180.0 and c.longitude <= 180.0
        and c.accuracy_meters >= 0.0 and c.accuracy_meters <= 100000.0
      ) as gps_valid,
      hq.version as hq_version,
      hq.latitude as hq_latitude,
      hq.longitude as hq_longitude
    from scoped_checkins c
    join filtered_employees fe
      on fe.app_user_id = c.app_user_id
    left join lateral (
      select h.version, h.latitude, h.longitude
        from public.attendance_hq_location_revisions h
       where c.distance_status is null
         and h.effective_from <= (
           case when c.time_verified then c.captured_at else c.received_at end
         )
       order by h.effective_from desc, h.version desc
       limit 1
    ) hq on true
  ),
  computed as (
    select
      b.checkin_id,
      b.app_user_id,
      b.employee_display_name,
      b.personnel_code,
      b.business_date,
      b.sequence_in_day,
      b.captured_at,
      b.received_at,
      b.time_source,
      b.time_verified,
      b.sync_delay_seconds,
      case when b.gps_valid then b.latitude else null end as latitude,
      case when b.gps_valid then b.longitude else null end as longitude,
      case when b.gps_valid then b.accuracy_meters else null end as accuracy_meters,
      b.address_hint,
      b.note,
      case
        when b.persisted_distance_status is not null then
          coalesce(b.distance_target_kind, case when b.branch_id_used is not null then 'BRANCH' else 'HQ' end)
        else 'HQ'
      end as distance_target_kind,
      case
        when b.persisted_distance_status is not null then b.persisted_distance_status
        when not b.gps_valid then 'INVALID_GPS'
        when b.hq_version is null then 'HQ_NOT_CONFIGURED'
        else 'COMPUTED'
      end as distance_status,
      case
        when b.persisted_distance_status is not null then b.persisted_hq_version_used
        when b.gps_valid and b.hq_version is not null then b.hq_version
        else null
      end as hq_version_used,
      b.branch_id_used,
      b.branch_code_used,
      b.branch_name_used,
      case
        when b.persisted_distance_status is not null then b.branch_version_used
        else null
      end as branch_version_used,
      case
        when b.persisted_distance_status is not null then b.persisted_distance_meters
        when not b.gps_valid or b.hq_version is null then null
        else pg_catalog.round(
          (
            2.0 * 6371000.0 * pg_catalog.asin(
              least(
                1.0::double precision,
                pg_catalog.sqrt(
                  greatest(
                    0.0::double precision,
                    pg_catalog.power(pg_catalog.sin(pg_catalog.radians(b.latitude - b.hq_latitude) / 2.0), 2.0)
                    + pg_catalog.cos(pg_catalog.radians(b.hq_latitude))
                      * pg_catalog.cos(pg_catalog.radians(b.latitude))
                      * pg_catalog.power(pg_catalog.sin(pg_catalog.radians(b.longitude - b.hq_longitude) / 2.0), 2.0)
                  )
                )
              )
            )
          )::numeric,
          1
        )::double precision
      end as distance_meters
    from filtered_base b
  ),
  agg as (
    select
      count(*)::integer as total_checkins,
      count(distinct c.app_user_id)::integer as unique_employees,
      count(*) filter (where c.time_verified)::integer as verified_time_count,
      count(*) filter (where not c.time_verified)::integer as unverified_time_count,
      count(*) filter (where c.distance_status = 'COMPUTED')::integer as distance_computed_count,
      count(*) filter (where c.distance_status <> 'COMPUTED')::integer as distance_unavailable_count,
      case
        when count(*) filter (where c.distance_status = 'COMPUTED') = 0 then null
        else pg_catalog.round(
          (avg(c.distance_meters) filter (where c.distance_status = 'COMPUTED'))::numeric,
          1
        )::double precision
      end as avg_distance_meters,
      case
        when count(*) filter (where c.distance_status = 'COMPUTED') = 0 then null
        else pg_catalog.round(
          (max(c.distance_meters) filter (where c.distance_status = 'COMPUTED'))::numeric,
          1
        )::double precision
      end as max_distance_meters
    from computed c
  ),
  paged as (
    select
      c.checkin_id,
      c.captured_at as raw_captured_at,
      c.employee_display_name,
      c.personnel_code,
      c.business_date::text as business_date,
      c.sequence_in_day,
      pg_catalog.to_char(c.captured_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as captured_at,
      pg_catalog.to_char(c.captured_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI:SS') as captured_at_local,
      pg_catalog.to_char(c.received_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as received_at,
      c.time_source,
      c.time_verified,
      c.sync_delay_seconds,
      c.latitude,
      c.longitude,
      c.accuracy_meters,
      c.address_hint,
      c.note,
      c.distance_meters,
      c.distance_status,
      c.distance_target_kind,
      c.hq_version_used,
      c.branch_id_used,
      c.branch_code_used,
      c.branch_name_used,
      c.branch_version_used
    from computed c
    order by c.captured_at desc, c.checkin_id desc
    offset ((v_page - 1) * v_page_size)
    limit v_page_size
  )
  select
    eoa.employee_options,
    jsonb_build_object(
      'total_checkins', a.total_checkins,
      'unique_employees', a.unique_employees,
      'verified_time_count', a.verified_time_count,
      'unverified_time_count', a.unverified_time_count,
      'distance_computed_count', a.distance_computed_count,
      'distance_unavailable_count', a.distance_unavailable_count,
      'avg_distance_meters', a.avg_distance_meters,
      'max_distance_meters', a.max_distance_meters
    ),
    a.total_checkins,
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'checkin_id', p.checkin_id,
            'employee_display_name', p.employee_display_name,
            'personnel_code', p.personnel_code,
            'business_date', p.business_date,
            'sequence_in_day', p.sequence_in_day,
            'captured_at', p.captured_at,
            'captured_at_local', p.captured_at_local,
            'received_at', p.received_at,
            'time_source', p.time_source,
            'time_verified', p.time_verified,
            'sync_delay_seconds', p.sync_delay_seconds,
            'latitude', p.latitude,
            'longitude', p.longitude,
            'accuracy_meters', p.accuracy_meters,
            'address_hint', p.address_hint,
            'note', p.note,
            'distance_meters', p.distance_meters,
            'distance_status', p.distance_status,
            'hq_version_used', p.hq_version_used,
            'branch_id_used', p.branch_id_used,
            'branch_code_used', p.branch_code_used,
            'branch_name_used', p.branch_name_used,
            'branch_version_used', p.branch_version_used
          )
          order by p.raw_captured_at desc, p.checkin_id desc
        )
        from paged p
      ),
      '[]'::jsonb
    )
    into v_employee_options, v_overview, v_total_rows, v_items
    from agg a
    cross join employee_options_agg eoa;

  v_total_pages := greatest(
    1,
    pg_catalog.ceil(v_total_rows::numeric / v_page_size::numeric)::integer
  );

  return jsonb_build_object(
    'viewer', jsonb_build_object(
      'can_configure_hq', v_can_configure_hq
    ),
    'filters', jsonb_build_object(
      'from_date', v_from_date::text,
      'to_date', v_to_date::text,
      'search', v_search,
      'employee_id', p_employee_id,
      'timezone', 'Asia/Ho_Chi_Minh'
    ),
    'employee_options', v_employee_options,
    'current_hq', v_current_hq,
    'overview', v_overview,
    'pagination', jsonb_build_object(
      'page', v_page,
      'page_size', v_page_size,
      'total_rows', v_total_rows,
      'total_pages', v_total_pages,
      'has_more', (v_page * v_page_size) < v_total_rows
    ),
    'items', v_items
  );
end;
$function$
;
revoke all on function public.attendance_admin_report(p_auth_subject uuid, p_app_user_id uuid, p_from_date date, p_to_date date, p_page integer, p_page_size integer, p_search text, p_employee_id uuid) from public, anon, authenticated, service_role;
grant execute on function public.attendance_admin_report(p_auth_subject uuid, p_app_user_id uuid, p_from_date date, p_to_date date, p_page integer, p_page_size integer, p_search text, p_employee_id uuid) to service_role;

-- attendance_monthly_matrix_report (8 args)
CREATE OR REPLACE FUNCTION public.attendance_monthly_matrix_report(p_auth_subject uuid, p_app_user_id uuid, p_year_month text DEFAULT NULL::text, p_branch_id uuid DEFAULT NULL::uuid, p_employee_id uuid DEFAULT NULL::uuid, p_search text DEFAULT NULL::text, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_default_profile_id constant uuid := '00000000-0000-4000-8000-000000000001'::uuid;
  v_scope_kind text;
  v_scope_team_ids uuid[];
  v_scope_department_ids uuid[];
  v_can_configure_hq boolean;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_now_vn timestamp without time zone := v_now at time zone 'Asia/Ho_Chi_Minh';
  v_today_vn date := v_now_vn::date;
  v_year_month text := coalesce(nullif(btrim(p_year_month), ''), to_char(v_today_vn, 'YYYY-MM'));
  v_year integer;
  v_month integer;
  v_month_start date;
  v_month_end date;
  v_ref_date date;
  v_days_in_month integer;
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_escaped_search text;
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_offset integer;
  v_current_hq jsonb;
  v_slot_policy jsonb;
  v_calendar_days jsonb;
  v_branch_options jsonb := '[]'::jsonb;
  v_employee_options jsonb := '[]'::jsonb;
  v_overview jsonb;
  v_total_rows integer := 0;
  v_total_pages integer := 0;
  v_snapshot_token text;
  v_items jsonb := '[]'::jsonb;
begin
  select s.scope_kind, s.team_ids, s.department_ids, s.can_configure_hq
    into v_scope_kind, v_scope_team_ids, v_scope_department_ids, v_can_configure_hq
    from public.attendance__internal_resolve_report_scope_v2(
      p_auth_subject,
      p_app_user_id
    ) s;

  if v_year_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    raise exception 'ATTENDANCE_MATRIX_MONTH_INVALID'
      using errcode = '22023';
  end if;

  v_year := split_part(v_year_month, '-', 1)::integer;
  v_month := split_part(v_year_month, '-', 2)::integer;

  if v_year < 2000 or v_year > 2100 then
    raise exception 'ATTENDANCE_MATRIX_MONTH_INVALID'
      using errcode = '22023';
  end if;

  v_month_start := make_date(v_year, v_month, 1);
  v_month_end := (v_month_start + interval '1 month - 1 day')::date;
  v_ref_date := least(v_today_vn, v_month_end);
  v_days_in_month := (v_month_end - v_month_start) + 1;

  if p_employee_id is not null and v_search is not null then
    raise exception 'ATTENDANCE_REPORT_FILTER_CONFLICT'
      using errcode = '22023';
  end if;

  if v_search is not null then
    if length(v_search) > 100 or v_search ~ '[\x00-\x1F\x7F]' then
      raise exception 'ATTENDANCE_REPORT_SEARCH_INVALID'
        using errcode = '22023';
    end if;
    v_escaped_search := replace(
      replace(
        replace(lower(v_search), '\', '\\'),
        '%',
        '\%'
      ),
      '_',
      '\_'
    );
  end if;

  if v_page < 1 or v_page > 1000 or v_page_size < 1 or v_page_size > 100 then
    raise exception 'ATTENDANCE_REPORT_PAGINATION_INVALID'
      using errcode = '22023';
  end if;

  if v_scope_kind <> 'all'
     and p_employee_id is not null
     and not public.attendance__internal_has_any_scope_day_in_range(
       v_scope_kind,
       v_scope_team_ids,
       v_scope_department_ids,
       p_employee_id,
       v_month_start,
       v_month_end,
       v_today_vn,
       v_now
     ) then
    raise exception 'ATTENDANCE_REPORT_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  v_offset := (v_page - 1) * v_page_size;

  if v_scope_kind = 'all' then
    select jsonb_build_object(
      'version', r.version,
      'latitude', r.latitude,
      'longitude', r.longitude,
      'effective_from', to_char(r.effective_from at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'effective_from_local', to_char(r.effective_from at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI:SS'),
      'configured_by_display_name', coalesce(ident.employee_display_name, u.display_name)
    )
      into v_current_hq
    from public.attendance_hq_location_revisions r
    join public.direct_entry_app_users u
      on u.app_user_id = r.configured_by_user_id
    left join lateral public.attendance__internal_resolve_employee_identity(u.app_user_id) ident on true
    order by r.effective_from desc, r.version desc
    limit 1;

    with policy_with_bounds as materialized (
      select
        p as policy_row,
        p.profile_id,
        p.version,
        p.effective_from_date,
        (
          lead(p.effective_from_date) over (
            partition by p.profile_id
            order by p.effective_from_date asc, p.version asc
          ) - 1
        ) as effective_to_date,
        coalesce(ident.employee_display_name, u.display_name) as actor_display_name
      from public.attendance_slot_policy_versions p
      left join public.direct_entry_app_users u
        on u.app_user_id = p.configured_by_user_id
      left join lateral public.attendance__internal_resolve_employee_identity(u.app_user_id) ident on true
    ),
    default_month_active_versions as (
      select distinct on (pb.version)
        pb.*
      from generate_series(v_month_start::timestamp, v_month_end::timestamp, interval '1 day') as cal(d)
      join lateral (
        select p2.*
        from policy_with_bounds p2
        where p2.profile_id = v_default_profile_id
        order by
          (p2.effective_from_date <= cal.d::date) desc,
          case when p2.effective_from_date <= cal.d::date then p2.effective_from_date end desc nulls last,
          case when p2.effective_from_date <= cal.d::date then p2.version end desc nulls last,
          p2.version asc
        limit 1
      ) pb on true
      order by pb.version asc
    )
    select jsonb_build_object(
      'current_policy', (
        select public.attendance__internal_format_slot_policy(
          pb.policy_row,
          pb.effective_to_date,
          pb.actor_display_name
        )
        from policy_with_bounds pb
        where pb.profile_id = v_default_profile_id
        order by
          (pb.effective_from_date <= v_today_vn) desc,
          case when pb.effective_from_date <= v_today_vn then pb.effective_from_date end desc nulls last,
          case when pb.effective_from_date <= v_today_vn then pb.version end desc nulls last,
          pb.version asc
        limit 1
      ),
      'latest_policy', (
        select public.attendance__internal_format_slot_policy(
          pb.policy_row,
          pb.effective_to_date,
          pb.actor_display_name
        )
        from policy_with_bounds pb
        where pb.profile_id = v_default_profile_id
        order by pb.version desc
        limit 1
      ),
      'month_policies', coalesce(
        (
          select jsonb_agg(
            public.attendance__internal_format_slot_policy(
              mv.policy_row,
              mv.effective_to_date,
              mv.actor_display_name
            )
            order by mv.version asc
          )
          from default_month_active_versions mv
        ),
        '[]'::jsonb
      ),
      'profiles', coalesce(
        (
          select jsonb_agg(
            jsonb_build_object(
              'profile_id', pr.profile_id,
              'profile_code', pr.profile_code,
              'display_name', pr.display_name,
              'description', pr.description,
              'is_default', pr.is_default,
              'active', pr.active,
              'version', pr.version,
              'current_policy', (
                select public.attendance__internal_format_slot_policy(
                  pb_c.policy_row,
                  pb_c.effective_to_date,
                  pb_c.actor_display_name
                )
                from policy_with_bounds pb_c
                where pb_c.profile_id = pr.profile_id
                order by
                  (pb_c.effective_from_date <= v_today_vn) desc,
                  case when pb_c.effective_from_date <= v_today_vn then pb_c.effective_from_date end desc nulls last,
                  case when pb_c.effective_from_date <= v_today_vn then pb_c.version end desc nulls last,
                  pb_c.version asc
                limit 1
              ),
              'latest_policy', (
                select public.attendance__internal_format_slot_policy(
                  pb_l.policy_row,
                  pb_l.effective_to_date,
                  pb_l.actor_display_name
                )
                from policy_with_bounds pb_l
                where pb_l.profile_id = pr.profile_id
                order by pb_l.version desc
                limit 1
              ),
              'month_policies', coalesce((
                select jsonb_agg(
                  public.attendance__internal_format_slot_policy(
                    pmv.policy_row,
                    pmv.effective_to_date,
                    pmv.actor_display_name
                  )
                  order by pmv.version asc
                )
                from (
                  select distinct on (pb_m.version)
                    pb_m.*
                  from generate_series(v_month_start::timestamp, v_month_end::timestamp, interval '1 day') as cal_m(d)
                  join lateral (
                    select p3.*
                    from policy_with_bounds p3
                    where p3.profile_id = pr.profile_id
                    order by
                      (p3.effective_from_date <= cal_m.d::date) desc,
                      case when p3.effective_from_date <= cal_m.d::date then p3.effective_from_date end desc nulls last,
                      case when p3.effective_from_date <= cal_m.d::date then p3.version end desc nulls last,
                      p3.version asc
                    limit 1
                  ) pb_m on true
                  order by pb_m.version asc
                ) pmv
              ), '[]'::jsonb)
            )
            order by
              pr.is_default desc,
              pr.active desc,
              lower(pr.display_name) asc,
              lower(pr.profile_code) asc,
              pr.profile_id asc
          )
          from public.attendance_slot_policy_profiles pr
        ),
        '[]'::jsonb
      )
    )
      into v_slot_policy;
  else
    v_current_hq := null;
    v_slot_policy := null;
  end if;

  select jsonb_agg(
    jsonb_build_object(
      'business_date', d::date,
      'day_of_month', extract(day from d)::integer,
      'day_of_week', extract(isodow from d)::integer
    )
    order by d::date asc
  )
    into v_calendar_days
  from generate_series(v_month_start::timestamp, v_month_end::timestamp, interval '1 day') as d;

  with month_calendar_days as materialized (
    select
      cal.d::date as business_date,
      extract(day from cal.d)::integer as day_of_month
    from generate_series(v_month_start::timestamp, v_month_end::timestamp, interval '1 day') as cal(d)
  ),
  profile_day_policies as materialized (
    select
      pr.profile_id,
      pr.profile_code,
      pr.display_name as profile_name,
      pr.is_default,
      cal.business_date,
      cal.day_of_month,
      pol.version as policy_version,
      pol.slots as policy_slots
    from public.attendance_slot_policy_profiles pr
    cross join month_calendar_days cal
    join lateral (
      select p.*
      from public.attendance_slot_policy_versions p
      where p.profile_id = pr.profile_id
      order by
        (p.effective_from_date <= cal.business_date) desc,
        case when p.effective_from_date <= cal.business_date then p.effective_from_date end desc nulls last,
        case when p.effective_from_date <= cal.business_date then p.version end desc nulls last,
        p.version asc
      limit 1
    ) pol on true
  ),
  profile_day_slot_defs as materialized (
    select
      pdp.profile_id,
      pdp.profile_code,
      pdp.profile_name,
      pdp.is_default,
      pdp.business_date,
      pdp.day_of_month,
      pdp.policy_version,
      (slot_elem->>'slot_index')::integer as slot_index,
      slot_elem->>'slot_code' as slot_code,
      coalesce(
        nullif(btrim(coalesce(slot_elem->>'slot_label', '')), ''),
        'Time ' || (slot_elem->>'slot_index')
      ) as slot_label,
      slot_elem->>'session_code' as session_code,
      slot_elem->>'target_time' as target_time,
      (
        split_part(slot_elem->>'target_time', ':', 1)::integer * 60
        + split_part(slot_elem->>'target_time', ':', 2)::integer
      ) as target_minute,
      (slot_elem->>'grace_before_minutes')::integer as grace_before_minutes,
      (slot_elem->>'grace_after_minutes')::integer as grace_after_minutes,
      (
        (
          pdp.business_date
          + (slot_elem->>'target_time')::time
          + make_interval(mins => (slot_elem->>'grace_after_minutes')::integer)
        ) at time zone 'Asia/Ho_Chi_Minh'
      ) as slot_due_at,
      (
        pdp.business_date < v_today_vn
        or (
          pdp.business_date = v_today_vn
          and v_now_vn > pdp.business_date
            + (slot_elem->>'target_time')::time
            + make_interval(mins => (slot_elem->>'grace_after_minutes')::integer)
        )
      ) as is_due
    from profile_day_policies pdp
    cross join lateral jsonb_array_elements(pdp.policy_slots) as slot_elem
  ),
  user_scoped_days as materialized (
    -- For scoped viewers, exact per-day in-scope set derived strictly from verified historical memberships.
    -- For scope_kind = 'all', kept empty and bypassed cleanly below.
    select
      u.app_user_id,
      cal.business_date
    from public.direct_entry_app_users u
    cross join month_calendar_days cal
    where v_scope_kind <> 'all'
      and public.attendance__internal_is_employee_in_scope_on_date(
        v_scope_kind,
        v_scope_team_ids,
        v_scope_department_ids,
        u.app_user_id,
        cal.business_date,
        v_today_vn,
        v_now
      )
  ),
  scoped_users as materialized (
    select
      u.app_user_id,
      u.display_name as raw_display_name,
      u.enabled
    from public.direct_entry_app_users u
    where v_scope_kind = 'all'
       or exists (
         select 1
         from user_scoped_days usd
         where usd.app_user_id = u.app_user_id
       )
  ),
  scoped_month_slot_assignments as materialized (
    select
      a.assignment_id,
      a.app_user_id,
      a.profile_id,
      a.valid_from,
      a.valid_to,
      a.assigned_at
    from public.attendance_slot_policy_assignments a
    join scoped_users su
      on su.app_user_id = a.app_user_id
    where not a.superseded_same_day
      and a.valid_from <= v_month_end
      and (a.valid_to is null or a.valid_to >= v_month_start)
  ),
  user_month_day_obligations as materialized (
    -- A day has attendance obligation iff at least one slot of the employee's effective policy
    -- on that day is obligated (evaluated directly per slot with no monotonicity shortcut).
    select
      su.app_user_id,
      cal.business_date,
      (ob_eval.obligated_slot_count > 0) as is_obligated,
      ob_eval.obligated_slot_count,
      ob_eval.first_obligated_slot_due_at
    from scoped_users su
    cross join month_calendar_days cal
    cross join lateral (
      select coalesce(
        (
          select smsa.profile_id
          from scoped_month_slot_assignments smsa
          where smsa.app_user_id = su.app_user_id
            and smsa.valid_from <= cal.business_date
            and (smsa.valid_to is null or cal.business_date <= smsa.valid_to)
          order by smsa.valid_from desc, smsa.assigned_at desc, smsa.assignment_id desc
          limit 1
        ),
        v_default_profile_id
      ) as profile_id
    ) eff_prof
    cross join lateral (
      select
        count(*)::integer as obligated_slot_count,
        min(s_cnt.slot_due_at) as first_obligated_slot_due_at
      from profile_day_slot_defs s_cnt
      where s_cnt.profile_id = eff_prof.profile_id
        and s_cnt.business_date = cal.business_date
        and public.attendance__internal_is_employee_slot_obligated(
          su.app_user_id,
          cal.business_date,
          s_cnt.slot_due_at,
          v_today_vn,
          v_now
        )
    ) ob_eval
    where v_scope_kind = 'all'
       or exists (
         select 1
         from user_scoped_days usd
         where usd.app_user_id = su.app_user_id
           and usd.business_date = cal.business_date
       )
  ),
  eligible_month_users as materialized (
    -- Include:
    --   (1) Enabled accounts with >=1 obligated in-scope day in this month (linked ACTIVE Person or unlinked NORMAL), OR
    --   (2) Disabled accounts backed by a covering/open Person link with >=1 obligated in-scope day in this month
    --       (R5/D10: disabling account != resignation; old unlinked disabled legacy accounts without activity stay excluded), OR
    --   (3) Any account (including DISABLED, INACTIVE Person, or SHARED/SERVICE) that has real historical check-ins,
    --       approved leave, or attendance explanations on at least one IN-SCOPE day of this month.
    select
      u.app_user_id,
      u.raw_display_name,
      u.enabled
    from scoped_users u
    where (
            u.enabled = true
            and exists (
              select 1
              from user_month_day_obligations udo
              where udo.app_user_id = u.app_user_id
                and udo.is_obligated = true
            )
          )
       or (
            u.enabled = false
            and exists (
              select 1
              from user_month_day_obligations udo
              where udo.app_user_id = u.app_user_id
                and udo.is_obligated = true
                and exists (
                  select 1
                  from public.organization_account_person_links l
                  where l.app_user_id = u.app_user_id
                    and (
                      l.ended_at is null
                      or (
                        l.started_at <= public.attendance__internal_day_as_of(udo.business_date, v_today_vn, v_now)
                        and l.ended_at > l.started_at
                        and public.attendance__internal_day_as_of(udo.business_date, v_today_vn, v_now) < l.ended_at
                      )
                      or (
                        udo.first_obligated_slot_due_at is not null
                        and l.started_at <= least(
                          public.attendance__internal_day_as_of(udo.business_date, v_today_vn, v_now),
                          udo.first_obligated_slot_due_at
                        )
                        and l.ended_at > l.started_at
                        and least(
                          public.attendance__internal_day_as_of(udo.business_date, v_today_vn, v_now),
                          udo.first_obligated_slot_due_at
                        ) < l.ended_at
                      )
                    )
                )
            )
          )
       or exists (
         select 1
         from public.attendance_checkins c
         where c.app_user_id = u.app_user_id
           and c.business_date between v_month_start and v_month_end
           and (
             v_scope_kind = 'all'
             or exists (
               select 1
               from user_scoped_days usd
               where usd.app_user_id = c.app_user_id
                 and usd.business_date = c.business_date
             )
           )
       )
       or exists (
         select 1
         from public.leave_request_days ld
         join public.leave_requests lr
           on lr.request_id = ld.request_id
         where ld.app_user_id = u.app_user_id
           and lr.status = 'APPROVED'
           and ld.is_active = true
           and ld.leave_date between v_month_start and v_month_end
           and (
             v_scope_kind = 'all'
             or exists (
               select 1
               from user_scoped_days usd
               where usd.app_user_id = ld.app_user_id
                 and usd.business_date = ld.leave_date
             )
           )
       )
       or exists (
         select 1
         from public.attendance_explanations ae
         where ae.app_user_id = u.app_user_id
           and ae.business_date between v_month_start and v_month_end
           and (
             v_scope_kind = 'all'
             or exists (
               select 1
               from user_scoped_days usd
               where usd.app_user_id = ae.app_user_id
                 and usd.business_date = ae.business_date
             )
           )
       )
  ),
  month_candidate_users as materialized (
    select
      u.app_user_id,
      u.raw_display_name,
      ident.employee_display_name,
      u.enabled,
      ident.personnel_code,
      br.branch_id,
      br.branch_code,
      br.display_name as branch_display_name,
      br.address as branch_address,
      br.latitude as branch_latitude,
      br.longitude as branch_longitude,
      br.active as branch_active,
      br.version as branch_version,
      br.valid_from as branch_valid_from,
      br.valid_to as branch_valid_to,
      coalesce(sp.profile_id, v_default_profile_id) as slot_profile_id,
      coalesce(sp.profile_code, 'DEFAULT') as slot_profile_code,
      coalesce(sp.display_name, 'Mặc định') as slot_profile_name,
      coalesce(sp.is_default, true) as slot_profile_is_default,
      sp.assignment_id as slot_assignment_id,
      sp.valid_from as slot_assignment_valid_from,
      sp.valid_to as slot_assignment_valid_to
    from eligible_month_users u
    cross join lateral public.attendance__internal_resolve_employee_identity(u.app_user_id) ident
    left join lateral (
      select
        b.branch_id,
        b.branch_code,
        b.display_name,
        b.address,
        b.latitude,
        b.longitude,
        b.active,
        b.version,
        a.valid_from,
        a.valid_to
      from public.attendance_branch_assignments a
      join public.attendance_branches b
        on b.branch_id = a.branch_id
      where a.app_user_id = u.app_user_id
        and a.valid_from <= v_month_end
        and (a.valid_to is null or a.valid_to >= v_month_start)
        and (
          v_scope_kind = 'all'
          or exists (
            select 1
            from user_scoped_days usd
            where usd.app_user_id = u.app_user_id
              and a.valid_from <= usd.business_date
              and (a.valid_to is null or usd.business_date <= a.valid_to)
          )
        )
      order by a.valid_from desc
      limit 1
    ) br on true
    left join lateral (
      select
        pr.profile_id,
        pr.profile_code,
        pr.display_name,
        pr.is_default,
        a.assignment_id,
        a.valid_from,
        a.valid_to
      from public.attendance_slot_policy_assignments a
      join public.attendance_slot_policy_profiles pr
        on pr.profile_id = a.profile_id
      where a.app_user_id = u.app_user_id
        and not a.superseded_same_day
        and a.valid_from <= v_month_end
        and (a.valid_to is null or a.valid_to >= v_month_start)
        and (
          v_scope_kind = 'all'
          or exists (
            select 1
            from user_scoped_days usd
            where usd.app_user_id = u.app_user_id
              and a.valid_from <= usd.business_date
              and (a.valid_to is null or usd.business_date <= a.valid_to)
          )
        )
      order by
        (a.valid_from <= v_ref_date and (a.valid_to is null or v_ref_date <= a.valid_to)) desc,
        a.valid_from desc,
        a.assigned_at desc,
        a.assignment_id desc
      limit 1
    ) sp on true
  ),
  branch_options_agg as (
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'branch_id', b.branch_id,
          'branch_code', b.branch_code,
          'display_name', b.display_name,
          'active', b.active,
          'latitude', b.latitude,
          'longitude', b.longitude,
          'version', b.version
        )
        order by b.branch_code asc, b.branch_id asc
      ),
      '[]'::jsonb
    ) as branch_options
    from public.attendance_branches b
    where v_scope_kind = 'all'
       or exists (
         select 1
         from month_candidate_users m
         where m.branch_id = b.branch_id
       )
       or exists (
         select 1
         from month_candidate_users m
         join public.attendance_checkins c
           on c.app_user_id = m.app_user_id
         where c.business_date between v_month_start and v_month_end
           and c.branch_id_used = b.branch_id
           and exists (
             select 1
             from user_scoped_days usd
             where usd.app_user_id = c.app_user_id
               and usd.business_date = c.business_date
           )
       )
  ),
  employee_options_agg as (
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'app_user_id', m.app_user_id,
          'display_name', m.employee_display_name,
          'personnel_code', m.personnel_code,
          'branch_id', m.branch_id,
          'branch_code', m.branch_code,
          'branch_name', m.branch_display_name,
          'slot_profile_id', m.slot_profile_id,
          'slot_profile_code', m.slot_profile_code,
          'slot_profile_name', m.slot_profile_name
        )
        order by lower(m.employee_display_name) asc, m.app_user_id asc
      ),
      '[]'::jsonb
    ) as employee_options
    from month_candidate_users m
  ),
  candidate_employees as materialized (
    select
      m.app_user_id,
      m.employee_display_name,
      m.enabled,
      m.personnel_code,
      m.branch_id,
      m.branch_code,
      m.branch_display_name,
      m.branch_address,
      m.branch_latitude,
      m.branch_longitude,
      m.branch_active,
      m.branch_version,
      m.branch_valid_from,
      m.branch_valid_to,
      m.slot_profile_id,
      m.slot_profile_code,
      m.slot_profile_name,
      m.slot_profile_is_default,
      m.slot_assignment_id,
      m.slot_assignment_valid_from,
      m.slot_assignment_valid_to
    from month_candidate_users m
    where (p_employee_id is null or m.app_user_id = p_employee_id)
      and (
        p_branch_id is null
        or m.branch_id = p_branch_id
        or exists (
          select 1
          from public.attendance_checkins c
          where c.app_user_id = m.app_user_id
            and c.business_date between v_month_start and v_month_end
            and c.branch_id_used = p_branch_id
            and (
              v_scope_kind = 'all'
              or exists (
                select 1
                from user_scoped_days usd
                where usd.app_user_id = c.app_user_id
                  and usd.business_date = c.business_date
              )
            )
        )
      )
      and (
        v_escaped_search is null
        or pg_catalog.strpos(public.worker_identity_fold_vietnamese(m.employee_display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
        or pg_catalog.strpos(public.worker_identity_fold_vietnamese(m.raw_display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
        or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(m.personnel_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
        or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(m.branch_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
        or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(m.branch_display_name, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
        or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(m.slot_profile_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
        or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(m.slot_profile_name, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
      )
  ),
  employee_day_scope as materialized (
    select
      ce.app_user_id,
      cal.business_date,
      cal.day_of_month,
      coalesce(udo.is_obligated, false) as is_obligated,
      coalesce(udo.obligated_slot_count, 0) as obligated_slot_count,
      (
        v_scope_kind = 'all'
        or exists (
          select 1
          from user_scoped_days usd
          where usd.app_user_id = ce.app_user_id
            and usd.business_date = cal.business_date
        )
      ) as is_in_scope
    from candidate_employees ce
    cross join month_calendar_days cal
    left join user_month_day_obligations udo
      on udo.app_user_id = ce.app_user_id
     and udo.business_date = cal.business_date
  ),
  month_slot_assignments as materialized (
    select
      a.assignment_id,
      a.app_user_id,
      a.profile_id,
      a.valid_from,
      a.valid_to,
      a.assigned_at
    from scoped_month_slot_assignments a
    join candidate_employees ce
      on ce.app_user_id = a.app_user_id
  ),
  employee_day_profile_ids as materialized (
    -- Out-of-scope days strictly use DEFAULT profile so custom profile assignments never leak.
    select
      eds.app_user_id,
      eds.business_date,
      eds.is_in_scope,
      eds.is_obligated,
      eds.obligated_slot_count,
      case
        when eds.is_in_scope then
          coalesce(
            (
              select msa.profile_id
              from month_slot_assignments msa
              where msa.app_user_id = eds.app_user_id
                and msa.valid_from <= eds.business_date
                and (msa.valid_to is null or eds.business_date <= msa.valid_to)
              order by msa.valid_from desc, msa.assigned_at desc, msa.assignment_id desc
              limit 1
            ),
            v_default_profile_id
          )
        else v_default_profile_id
      end as profile_id
    from employee_day_scope eds
  ),
  employee_day_policies as materialized (
    select
      edpi.app_user_id,
      pdp.business_date,
      pdp.day_of_month,
      edpi.is_in_scope,
      edpi.is_obligated,
      edpi.obligated_slot_count,
      pdp.profile_id,
      pdp.profile_code,
      pdp.profile_name,
      pdp.is_default,
      pdp.policy_version,
      pdp.policy_slots
    from employee_day_profile_ids edpi
    join profile_day_policies pdp
      on pdp.profile_id = edpi.profile_id
     and pdp.business_date = edpi.business_date
  ),
  team_policy_with_bounds as materialized (
    select
      p as policy_row,
      p.profile_id,
      pr.is_default,
      pr.display_name as profile_name,
      pr.profile_code,
      p.version,
      p.effective_from_date,
      (
        lead(p.effective_from_date) over (
          partition by p.profile_id
          order by p.effective_from_date asc, p.version asc
        ) - 1
      ) as effective_to_date
    from public.attendance_slot_policy_versions p
    join public.attendance_slot_policy_profiles pr
      on pr.profile_id = p.profile_id
    where v_scope_kind <> 'all'
      and (
        pr.profile_id = v_default_profile_id
        or exists (
          select 1
          from employee_day_policies edp_tp
          where edp_tp.is_in_scope
            and edp_tp.profile_id = pr.profile_id
        )
      )
  ),
  team_default_month_versions as (
    select distinct on (tpb.version)
      tpb.*
    from month_calendar_days cal
    join lateral (
      select p2.*
      from team_policy_with_bounds p2
      where p2.profile_id = v_default_profile_id
      order by
        (p2.effective_from_date <= cal.business_date) desc,
        case when p2.effective_from_date <= cal.business_date then p2.effective_from_date end desc nulls last,
        case when p2.effective_from_date <= cal.business_date then p2.version end desc nulls last,
        p2.version asc
      limit 1
    ) tpb on true
    where v_scope_kind <> 'all'
    order by tpb.version asc
  ),
  team_scoped_month_versions as (
    select
      tpb.*
    from team_policy_with_bounds tpb
    where v_scope_kind <> 'all'
      and exists (
        select 1
        from employee_day_policies edp_tv
        where edp_tv.is_in_scope
          and edp_tv.profile_id = tpb.profile_id
          and edp_tv.policy_version = tpb.version
      )
    union all
    select
      tdmv.*
    from team_default_month_versions tdmv
    where v_scope_kind <> 'all'
      and not exists (
        select 1
        from employee_day_policies edp_any
        where edp_any.is_in_scope
      )
  ),
  team_slot_policy_agg as (
    select
      case
        when v_scope_kind <> 'all' then
          jsonb_build_object(
            'current_policy', (
              select public.attendance__internal_format_slot_policy(
                tmv.policy_row,
                tmv.effective_to_date,
                null
              )
              from team_scoped_month_versions tmv
              order by
                tmv.is_default desc,
                (tmv.effective_from_date <= v_ref_date) desc,
                case when tmv.effective_from_date <= v_ref_date then tmv.effective_from_date end desc nulls last,
                case when tmv.effective_from_date <= v_ref_date then tmv.version end desc nulls last,
                tmv.version asc,
                lower(tmv.profile_name) asc,
                lower(tmv.profile_code) asc,
                tmv.profile_id asc
              limit 1
            ),
            'latest_policy', (
              select public.attendance__internal_format_slot_policy(
                tmv.policy_row,
                tmv.effective_to_date,
                null
              )
              from team_scoped_month_versions tmv
              order by
                tmv.is_default desc,
                tmv.version desc,
                tmv.effective_from_date desc,
                lower(tmv.profile_name) asc,
                lower(tmv.profile_code) asc,
                tmv.profile_id asc
              limit 1
            ),
            'month_policies', coalesce(
              (
                select jsonb_agg(
                  public.attendance__internal_format_slot_policy(
                    tmv.policy_row,
                    tmv.effective_to_date,
                    null
                  )
                  order by
                    tmv.is_default desc,
                    lower(tmv.profile_name) asc,
                    lower(tmv.profile_code) asc,
                    tmv.profile_id asc,
                    tmv.version asc
                )
                from team_scoped_month_versions tmv
              ),
              '[]'::jsonb
            )
          )
        else v_slot_policy
      end as slot_policy
  ),
  -- Strictly restrict check-ins, leaves, and explanations to is_in_scope days only.
  month_checkins_raw as materialized (
    select
      c.checkin_id,
      c.app_user_id,
      c.business_date,
      eds.is_obligated,
      c.sequence_in_day,
      c.captured_at,
      to_char(c.captured_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as captured_at_utc,
      to_char(c.captured_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI:SS') as captured_at_local,
      to_char(c.captured_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI') as time_local,
      (
        extract(hour from (c.captured_at at time zone 'Asia/Ho_Chi_Minh'))::integer * 60
        + extract(minute from (c.captured_at at time zone 'Asia/Ho_Chi_Minh'))::integer
      ) as local_minute_of_day,
      c.time_verified,
      case
        when c.distance_status is not null then coalesce(c.distance_target_kind, case when c.branch_id_used is not null then 'BRANCH' else 'HQ' end)
        else 'HQ'
      end as distance_target_kind,
      c.branch_id_used,
      c.branch_code_used,
      c.branch_name_used,
      case
        when c.distance_status is not null then c.branch_version_used
        else null
      end as branch_version_used,
      case
        when c.distance_status is not null then c.hq_version_used
        when c.accuracy_meters <= 100000.0 then hq.version
        else null
      end as hq_version_used,
      case
        when c.distance_status is not null then c.distance_status
        when c.accuracy_meters > 100000.0 then 'INVALID_GPS'
        when hq.version is null then 'HQ_NOT_CONFIGURED'
        else 'COMPUTED'
      end as distance_status,
      case
        when c.distance_status is not null then c.distance_meters
        when c.accuracy_meters > 100000.0 or hq.version is null then null
        else round(
          (
            2.0 * 6371000.0 * asin(
              least(
                1.0::double precision,
                sqrt(
                  greatest(
                    0.0::double precision,
                    power(sin(radians(c.latitude - hq.latitude) / 2.0), 2)
                    + cos(radians(hq.latitude))
                      * cos(radians(c.latitude))
                      * power(sin(radians(c.longitude - hq.longitude) / 2.0), 2)
                  )
                )
              )
            )
          )::numeric,
          1
        )::double precision
      end as distance_meters
    from public.attendance_checkins c
    join employee_day_scope eds
      on eds.app_user_id = c.app_user_id
     and eds.business_date = c.business_date
     and eds.is_in_scope = true
    left join lateral (
      select
        r.version,
        r.latitude,
        r.longitude
      from public.attendance_hq_location_revisions r
      where c.distance_status is null
        and r.effective_from <= (
          case
            when c.time_verified then c.captured_at
            else c.received_at
          end
        )
      order by r.effective_from desc, r.version desc
      limit 1
    ) hq on true
    where c.business_date between v_month_start and v_month_end
  ),
  month_checkins_enriched as materialized (
    select distinct on (mcr.checkin_id)
      mcr.*,
      edp.profile_id as policy_profile_id,
      edp.profile_code as policy_profile_code,
      edp.profile_name as policy_profile_name,
      s.policy_version,
      s.slot_index as assigned_slot_index,
      s.slot_code as assigned_slot_code,
      s.target_time as assigned_slot_target_time,
      (mcr.local_minute_of_day - s.target_minute)::integer as delta_minutes,
      case
        when (mcr.local_minute_of_day - s.target_minute) < (-s.grace_before_minutes) then
          ((- (mcr.local_minute_of_day - s.target_minute)) - s.grace_before_minutes)::integer
        when (mcr.local_minute_of_day - s.target_minute) > s.grace_after_minutes then
          ((mcr.local_minute_of_day - s.target_minute) - s.grace_after_minutes)::integer
        else 0
      end as over_grace_minutes,
      case
        when (mcr.local_minute_of_day - s.target_minute) < (-s.grace_before_minutes) then 'EARLY'
        when (mcr.local_minute_of_day - s.target_minute) > s.grace_after_minutes then 'LATE'
        else 'ON_TIME'
      end as deviation_status
    from month_checkins_raw mcr
    join employee_day_policies edp
      on edp.app_user_id = mcr.app_user_id
     and edp.business_date = mcr.business_date
    join profile_day_slot_defs s
      on s.profile_id = edp.profile_id
     and s.business_date = mcr.business_date
    order by
      mcr.checkin_id,
      abs(mcr.local_minute_of_day - s.target_minute) asc,
      s.slot_index asc
  ),
  daily_slot_checkins as materialized (
    select
      mc.app_user_id,
      mc.business_date,
      mc.assigned_slot_index as slot_index,
      count(*)::integer as checkin_count,
      count(*) filter (where mc.deviation_status <> 'ON_TIME')::integer as out_of_grace_count,
      jsonb_agg(
        jsonb_build_object(
          'checkin_id', mc.checkin_id,
          'sequence_in_day', mc.sequence_in_day,
          'captured_at', mc.captured_at_utc,
          'captured_at_local', mc.captured_at_local,
          'time_local', mc.time_local,
          'time_verified', mc.time_verified,
          'assigned_slot_code', mc.assigned_slot_code,
          'delta_minutes', mc.delta_minutes,
          'over_grace_minutes', mc.over_grace_minutes,
          'deviation_status', mc.deviation_status,
          'distance_target_kind', mc.distance_target_kind,
          'distance_status', mc.distance_status,
          'distance_meters', mc.distance_meters
        )
        order by mc.captured_at asc, mc.sequence_in_day asc, mc.checkin_id asc
      ) as checkins
    from month_checkins_enriched mc
    group by mc.app_user_id, mc.business_date, mc.assigned_slot_index
  ),
  daily_checkins as materialized (
    select
      mc.app_user_id,
      mc.business_date,
      bool_or(mc.is_obligated) as is_obligated,
      count(*)::integer as checkin_count,
      count(*) filter (where mc.time_verified)::integer as verified_checkin_count,
      count(*) filter (where not mc.time_verified)::integer as unverified_checkin_count,
      count(*) filter (where mc.deviation_status <> 'ON_TIME')::integer as late_or_early_checkin_count,
      count(*) filter (where mc.distance_status = 'COMPUTED')::integer as distance_computed_count,
      count(*) filter (where mc.distance_status <> 'COMPUTED')::integer as distance_unavailable_count,
      (array_agg(mc.checkin_id order by mc.captured_at asc, mc.sequence_in_day asc, mc.checkin_id asc))[1] as first_checkin_id,
      (array_agg(mc.checkin_id order by mc.captured_at desc, mc.sequence_in_day desc, mc.checkin_id desc))[1] as last_checkin_id,
      min(mc.captured_at) as first_captured_at,
      max(mc.captured_at) as last_captured_at,
      (array_agg(mc.distance_target_kind order by mc.captured_at asc, mc.sequence_in_day asc, mc.checkin_id asc))[1] as distance_target_kind,
      (array_agg(mc.branch_id_used order by mc.captured_at asc, mc.sequence_in_day asc, mc.checkin_id asc))[1] as branch_id_used,
      (array_agg(mc.branch_code_used order by mc.captured_at asc, mc.sequence_in_day asc, mc.checkin_id asc))[1] as branch_code_used,
      (array_agg(mc.branch_name_used order by mc.captured_at asc, mc.sequence_in_day asc, mc.checkin_id asc))[1] as branch_name_used,
      (array_agg(mc.branch_version_used order by mc.captured_at asc, mc.sequence_in_day asc, mc.checkin_id asc))[1] as branch_version_used,
      (array_agg(mc.hq_version_used order by mc.captured_at asc, mc.sequence_in_day asc, mc.checkin_id asc))[1] as hq_version_used,
      (array_agg(mc.distance_status order by mc.captured_at asc, mc.sequence_in_day asc, mc.checkin_id asc))[1] as distance_status,
      (array_agg(mc.distance_meters order by mc.captured_at asc, mc.sequence_in_day asc, mc.checkin_id asc))[1] as distance_meters,
      min(mc.distance_meters) as min_distance_meters,
      max(mc.distance_meters) as max_distance_meters
    from month_checkins_enriched mc
    group by mc.app_user_id, mc.business_date
  ),
  daily_leaves as materialized (
    select
      ld.app_user_id,
      ld.leave_date as business_date,
      bool_or(eds.is_obligated) as is_obligated,
      sum(ld.half_day_units)::integer as half_day_units,
      round((sum(ld.half_day_units)::numeric / 2.0), 1)::double precision as leave_units,
      bool_or(ld.session_code in ('FULL', 'AM')) as am_covered,
      bool_or(ld.session_code in ('FULL', 'PM')) as pm_covered,
      jsonb_agg(
        jsonb_build_object(
          'request_id', ld.request_id,
          'leave_date', ld.leave_date,
          'session_code', ld.session_code,
          'leave_type', ld.leave_type,
          'half_day_units', ld.half_day_units
        )
        order by
          case ld.session_code
            when 'FULL' then 1
            when 'AM' then 2
            when 'PM' then 3
            else 4
          end asc,
          ld.leave_type asc,
          ld.request_id asc
      ) as approved_leaves
    from public.leave_request_days ld
    join public.leave_requests lr
      on lr.request_id = ld.request_id
    join employee_day_scope eds
      on eds.app_user_id = ld.app_user_id
     and eds.business_date = ld.leave_date
     and eds.is_in_scope = true
    where lr.status = 'APPROVED'
      and ld.is_active = true
      and ld.leave_date between v_month_start and v_month_end
    group by ld.app_user_id, ld.leave_date
  ),
  daily_slot_explanations as materialized (
    select distinct on (ae.app_user_id, ae.business_date, ae.slot_code)
      ae.explanation_id,
      ae.app_user_id,
      ae.business_date,
      ae.slot_code,
      ae.slot_index,
      ae.original_slot_status,
      ae.reason,
      ae.status,
      ae.submitted_at,
      to_char(ae.submitted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as submitted_at_utc,
      to_char(ae.submitted_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI:SS') as submitted_at_local,
      ae.decided_at,
      case
        when ae.decided_at is not null then
          to_char(ae.decided_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        else null
      end as decided_at_utc,
      case
        when ae.decided_at is not null then
          to_char(ae.decided_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI:SS')
        else null
      end as decided_at_local,
      coalesce(dec_ident.employee_display_name, du.display_name) as decided_by_display_name,
      ae.decision_note,
      ae.row_version
    from public.attendance_explanations ae
    join employee_day_scope eds
      on eds.app_user_id = ae.app_user_id
     and eds.business_date = ae.business_date
     and eds.is_in_scope = true
    left join public.direct_entry_app_users du
      on du.app_user_id = ae.decided_by_app_user_id
    left join lateral public.attendance__internal_resolve_employee_identity(du.app_user_id) dec_ident
      on du.app_user_id is not null
    where ae.business_date between v_month_start and v_month_end
    order by
      ae.app_user_id asc,
      ae.business_date asc,
      ae.slot_code asc,
      case ae.status
        when 'APPROVED' then 1
        when 'PENDING' then 2
        else 3
      end asc,
      ae.submitted_at desc,
      ae.explanation_id desc
  ),
  employee_profile_names_agg as (
    select
      sub_p.app_user_id,
      jsonb_agg(sub_p.profile_name order by sub_p.first_date asc) as profile_names_in_month
    from (
      select
        edp_p.app_user_id,
        edp_p.profile_name,
        min(edp_p.business_date) as first_date
      from employee_day_policies edp_p
      where edp_p.is_in_scope = true
      group by edp_p.app_user_id, edp_p.profile_name
    ) sub_p
    group by sub_p.app_user_id
  ),
  employee_scoped_obligated_days as (
    select
      eds.app_user_id,
      count(*) filter (
        where eds.business_date < v_today_vn
          and eds.is_in_scope = true
          and eds.is_obligated = true
      )::integer as completed_obligated_scoped_days
    from employee_day_scope eds
    group by eds.app_user_id
  ),
  employee_checkins_agg as (
    select
      dc.app_user_id,
      count(*)::integer as checkin_day_count,
      coalesce(sum(dc.checkin_count), 0)::integer as total_checkins,
      coalesce(sum(dc.distance_computed_count), 0)::integer as distance_computed_count,
      coalesce(sum(dc.distance_unavailable_count), 0)::integer as distance_unavailable_count,
      min(dc.min_distance_meters) as min_distance_meters,
      max(dc.max_distance_meters) as max_distance_meters,
      count(*) filter (
        where dc.business_date < v_today_vn
          and dc.is_obligated = true
          and dc.checkin_count > 0
      )::integer as elapsed_checkin_day_count
    from daily_checkins dc
    group by dc.app_user_id
  ),
  employee_leaves_agg as (
    select
      dl.app_user_id,
      count(*)::integer as approved_leave_day_count,
      coalesce(round((sum(dl.half_day_units)::numeric / 2.0), 1)::double precision, 0.0::double precision) as approved_leave_units,
      count(*) filter (
        where dl.business_date < v_today_vn
          and dl.is_obligated = true
          and dl.leave_units > 0
      )::integer as elapsed_leave_day_count
    from daily_leaves dl
    group by dl.app_user_id
  ),
  employee_overlap_agg as (
    select
      dc.app_user_id,
      count(*)::integer as overlap_day_count,
      count(*) filter (
        where dc.business_date < v_today_vn
          and dc.is_obligated = true
          and dc.checkin_count > 0
          and dl.leave_units > 0
      )::integer as elapsed_overlap_day_count
    from daily_checkins dc
    join daily_leaves dl
      on dl.app_user_id = dc.app_user_id
     and dl.business_date = dc.business_date
    group by dc.app_user_id
  ),
  employee_rollup as materialized (
    select
      ce.app_user_id,
      ce.employee_display_name,
      ce.personnel_code,
      ce.enabled,
      ce.branch_id,
      ce.branch_code,
      ce.branch_display_name,
      ce.branch_address,
      ce.branch_latitude,
      ce.branch_longitude,
      ce.branch_active,
      ce.branch_version,
      ce.branch_valid_from,
      ce.branch_valid_to,
      ce.slot_profile_id,
      ce.slot_profile_code,
      ce.slot_profile_name,
      ce.slot_profile_is_default,
      ce.slot_assignment_id,
      ce.slot_assignment_valid_from,
      ce.slot_assignment_valid_to,
      coalesce(prof_names.profile_names_in_month, jsonb_build_array(ce.slot_profile_name)) as profile_names_in_month,
      coalesce(chk.checkin_day_count, 0) as checkin_day_count,
      coalesce(chk.total_checkins, 0) as total_checkins,
      coalesce(chk.distance_computed_count, 0) as distance_computed_count,
      coalesce(chk.distance_unavailable_count, 0) as distance_unavailable_count,
      chk.min_distance_meters,
      chk.max_distance_meters,
      coalesce(lv.approved_leave_day_count, 0) as approved_leave_day_count,
      coalesce(lv.approved_leave_units, 0.0::double precision) as approved_leave_units,
      coalesce(both_days.overlap_day_count, 0) as checkin_and_leave_day_count,
      greatest(
        0,
        coalesce(esod.completed_obligated_scoped_days, 0) - coalesce(chk.elapsed_checkin_day_count, 0)
      )::integer as no_checkin_day_count,
      greatest(
        0,
        coalesce(esod.completed_obligated_scoped_days, 0)
        - coalesce(chk.elapsed_checkin_day_count, 0)
        - (coalesce(lv.elapsed_leave_day_count, 0) - coalesce(both_days.elapsed_overlap_day_count, 0))
      )::integer as no_checkin_without_leave_day_count
    from candidate_employees ce
    left join employee_scoped_obligated_days esod
      on esod.app_user_id = ce.app_user_id
    left join employee_profile_names_agg prof_names
      on prof_names.app_user_id = ce.app_user_id
    left join employee_checkins_agg chk
      on chk.app_user_id = ce.app_user_id
    left join employee_leaves_agg lv
      on lv.app_user_id = ce.app_user_id
    left join employee_overlap_agg both_days
      on both_days.app_user_id = ce.app_user_id
  ),
  agg as (
    select
      count(*)::integer as total_employees,
      count(*) filter (where er.checkin_day_count > 0)::integer as employees_with_checkins,
      count(*) filter (where er.approved_leave_day_count > 0)::integer as employees_with_approved_leave,
      coalesce(sum(er.total_checkins), 0)::integer as total_checkins,
      coalesce(sum(er.checkin_day_count), 0)::integer as total_checkin_days,
      coalesce(sum(er.approved_leave_day_count), 0)::integer as total_approved_leave_days,
      coalesce(round(sum(er.approved_leave_units)::numeric, 1)::double precision, 0.0::double precision) as total_approved_leave_units,
      coalesce(sum(er.no_checkin_day_count), 0)::integer as total_no_checkin_days,
      coalesce(sum(er.no_checkin_without_leave_day_count), 0)::integer as total_no_checkin_without_leave_days,
      pg_catalog.md5(
        case
          when v_scope_kind <> 'all' then
            v_scope_kind
            || ':t=' || coalesce(pg_catalog.array_to_string(v_scope_team_ids, ','), '')
            || ';d=' || coalesce(pg_catalog.array_to_string(v_scope_department_ids, ','), '')
            || '|'
          else ''
        end
        || coalesce(
          (
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'u', er2.app_user_id,
                'n', er2.employee_display_name,
                'p', er2.personnel_code,
                'e', er2.enabled,
                'b', er2.branch_id,
                'bc', er2.branch_code,
                'bn', er2.branch_display_name,
                'ba', er2.branch_address,
                'blat', er2.branch_latitude,
                'blon', er2.branch_longitude,
                'bact', er2.branch_active,
                'bv', er2.branch_version,
                'bf', er2.branch_valid_from,
                'bt', er2.branch_valid_to,
                'sp', er2.slot_profile_id,
                'spc', er2.slot_profile_code,
                'spn', er2.slot_profile_name,
                'cd', er2.checkin_day_count,
                'tc', er2.total_checkins,
                'dc', er2.distance_computed_count,
                'du', er2.distance_unavailable_count,
                'dmin', er2.min_distance_meters,
                'dmax', er2.max_distance_meters,
                'ld', er2.approved_leave_day_count,
                'lu', er2.approved_leave_units,
                'ov', er2.checkin_and_leave_day_count,
                'nc', er2.no_checkin_day_count,
                'ncw', er2.no_checkin_without_leave_day_count
              )
              order by
                lower(er2.employee_display_name) asc,
                coalesce(er2.personnel_code, '') asc,
                er2.app_user_id asc
            )::text
            from employee_rollup er2
          ),
          '[]'
        )
        || '|' ||
        coalesce(
          (
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'id', mc2.checkin_id,
                'u', mc2.app_user_id,
                'd', mc2.business_date,
                'seq', mc2.sequence_in_day,
                't', mc2.captured_at_utc,
                'v', mc2.time_verified,
                'pr', mc2.policy_profile_id,
                's', mc2.assigned_slot_code,
                'dm', mc2.delta_minutes,
                'og', mc2.over_grace_minutes,
                'dv', mc2.deviation_status,
                'k', mc2.distance_target_kind,
                'bi', mc2.branch_id_used,
                'bv', mc2.branch_version_used,
                'hv', mc2.hq_version_used,
                'ds', mc2.distance_status,
                'dist', mc2.distance_meters
              )
              order by mc2.app_user_id asc, mc2.business_date asc, mc2.captured_at asc, mc2.sequence_in_day asc, mc2.checkin_id asc
            )::text
            from month_checkins_enriched mc2
          ),
          '[]'
        )
        || '|' ||
        coalesce(
          (
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'u', dl2.app_user_id,
                'd', dl2.business_date,
                'h', dl2.half_day_units,
                'l', dl2.approved_leaves
              )
              order by dl2.app_user_id asc, dl2.business_date asc
            )::text
            from daily_leaves dl2
          ),
          '[]'
        )
        || '|' ||
        coalesce(
          (
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'u', edp2.app_user_id,
                'd', edp2.business_date,
                'sc', edp2.is_in_scope,
                'ob', edp2.is_obligated,
                'os', edp2.obligated_slot_count,
                'pr', edp2.profile_id,
                'pv', edp2.policy_version,
                'sl', edp2.policy_slots
              )
              order by edp2.app_user_id asc, edp2.business_date asc
            )::text
            from employee_day_policies edp2
          ),
          '[]'
        )
        || '|' ||
        coalesce(
          (
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'id', dse2.explanation_id,
                'u', dse2.app_user_id,
                'd', dse2.business_date,
                'sc', dse2.slot_code,
                'st', dse2.status,
                'rv', dse2.row_version
              )
              order by dse2.app_user_id asc, dse2.business_date asc, dse2.slot_code asc
            )::text
            from daily_slot_explanations dse2
          ),
          '[]'
        )
        || '|' || coalesce(
          (
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'pr', mds2.profile_id,
                'd', mds2.business_date,
                'sc', mds2.slot_code,
                'due', mds2.is_due
              )
              order by mds2.profile_id asc, mds2.business_date asc, mds2.slot_index asc
            )::text
            from profile_day_slot_defs mds2
            where v_scope_kind = 'all'
               or exists (
                 select 1
                 from employee_day_policies edp_s
                 where edp_s.is_in_scope
                   and edp_s.profile_id = mds2.profile_id
               )
          ),
          '[]'
        )
      ) as snapshot_token
    from employee_rollup er
  ),
  paged_employees as materialized (
    select er.*
    from employee_rollup er
    order by
      lower(er.employee_display_name) asc,
      coalesce(er.personnel_code, '') asc,
      er.app_user_id asc
    limit v_page_size
    offset v_offset
  ),
  paged_employee_day_policies as materialized (
    select edp.*
    from employee_day_policies edp
    join paged_employees pe
      on pe.app_user_id = edp.app_user_id
  ),
  paged_day_slots as materialized (
    select
      edp.app_user_id,
      edp.business_date,
      count(*) filter (
        where edp.is_in_scope = true
          and slot_ob.is_slot_obligated = true
          and mds.is_due
          and coalesce(dsc.checkin_count, 0) = 0
          and not (
            case
              when mds.session_code = 'AM' then coalesce(dl.am_covered, false)
              else coalesce(dl.pm_covered, false)
            end
          )
          and coalesce(dse.status, '') <> 'APPROVED'
      )::integer as missing_slot_count,
      coalesce(
        sum(dsc.out_of_grace_count) filter (
          where edp.is_in_scope = true
            and coalesce(dse.status, '') <> 'APPROVED'
        ),
        0
      )::integer as late_or_early_checkin_count,
      coalesce(
        jsonb_agg(
          jsonb_build_object(
            'slot_code', mds.slot_code,
            'slot_index', mds.slot_index,
            'slot_label', mds.slot_label,
            'session_code', mds.session_code,
            'target_time', mds.target_time,
            'grace_before_minutes', mds.grace_before_minutes,
            'grace_after_minutes', mds.grace_after_minutes,
            'is_leave_covered', case
              when not edp.is_in_scope then false
              when mds.session_code = 'AM' then coalesce(dl.am_covered, false)
              else coalesce(dl.pm_covered, false)
            end,
            'slot_status', case
              when not edp.is_in_scope then 'UPCOMING'
              when dse.status = 'APPROVED' and (
                (coalesce(dsc.checkin_count, 0) > 0 and coalesce(dsc.out_of_grace_count, 0) > 0)
                or (
                  coalesce(dsc.checkin_count, 0) = 0
                  and not (
                    case
                      when mds.session_code = 'AM' then coalesce(dl.am_covered, false)
                      else coalesce(dl.pm_covered, false)
                    end
                  )
                )
              ) then 'EXPLAINED_APPROVED'
              when coalesce(dsc.checkin_count, 0) > 0 and coalesce(dsc.out_of_grace_count, 0) > 0 then 'OUT_OF_GRACE'
              when coalesce(dsc.checkin_count, 0) > 0 then 'ON_TIME'
              when (
                case
                  when mds.session_code = 'AM' then coalesce(dl.am_covered, false)
                  else coalesce(dl.pm_covered, false)
                end
              ) then 'LEAVE_COVERED'
              when not slot_ob.is_slot_obligated then 'UPCOMING'
              when not mds.is_due then 'UPCOMING'
              else 'MISSING'
            end,
            'checkins', case
              when edp.is_in_scope then coalesce(dsc.checkins, '[]'::jsonb)
              else '[]'::jsonb
            end,
            'explanation', case
              when edp.is_in_scope and dse.explanation_id is not null then
                jsonb_build_object(
                  'explanation_id', dse.explanation_id,
                  'status', dse.status,
                  'original_slot_status', dse.original_slot_status,
                  'reason', dse.reason,
                  'submitted_at', dse.submitted_at_utc,
                  'submitted_at_local', dse.submitted_at_local,
                  'decided_at', dse.decided_at_utc,
                  'decided_at_local', dse.decided_at_local,
                  'decided_by_display_name', dse.decided_by_display_name,
                  'decision_note', dse.decision_note,
                  'row_version', dse.row_version
                )
              else null
            end
          )
          order by mds.slot_index asc
        ),
        '[]'::jsonb
      ) as slots
    from paged_employee_day_policies edp
    join profile_day_slot_defs mds
      on mds.profile_id = edp.profile_id
     and mds.business_date = edp.business_date
    cross join lateral (
      select public.attendance__internal_is_employee_slot_obligated(
        edp.app_user_id,
        edp.business_date,
        mds.slot_due_at,
        v_today_vn,
        v_now
      ) as is_slot_obligated
    ) slot_ob
    left join daily_leaves dl
      on dl.app_user_id = edp.app_user_id
     and dl.business_date = edp.business_date
    left join daily_slot_checkins dsc
      on dsc.app_user_id = edp.app_user_id
     and dsc.business_date = edp.business_date
     and dsc.slot_index = mds.slot_index
    left join daily_slot_explanations dse
      on dse.app_user_id = edp.app_user_id
     and dse.business_date = edp.business_date
     and dse.slot_code = mds.slot_code
    group by edp.app_user_id, edp.business_date
  ),
  paged_days_agg as materialized (
    select
      edp.app_user_id,
      jsonb_agg(
        jsonb_build_object(
          'business_date', edp.business_date,
          'day_of_month', edp.day_of_month,
          'policy_profile_id_used', edp.profile_id,
          'policy_profile_code_used', edp.profile_code,
          'policy_profile_name_used', edp.profile_name,
          'policy_is_default_used', edp.is_default,
          'policy_version_used', edp.policy_version,
          'has_checkin', (edp.is_in_scope and dc.checkin_count is not null and dc.checkin_count > 0),
          'checkin_count', case when edp.is_in_scope then coalesce(dc.checkin_count, 0) else 0 end,
          'first_checkin_id', case when edp.is_in_scope then dc.first_checkin_id else null end,
          'last_checkin_id', case when edp.is_in_scope then dc.last_checkin_id else null end,
          'first_captured_at', case when edp.is_in_scope then dc.first_captured_at else null end,
          'first_captured_at_local', case
            when edp.is_in_scope and dc.first_captured_at is not null then
              to_char(dc.first_captured_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI:SS')
            else null
          end,
          'first_time_local', case
            when edp.is_in_scope and dc.first_captured_at is not null then
              to_char(dc.first_captured_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI')
            else null
          end,
          'last_captured_at', case when edp.is_in_scope then dc.last_captured_at else null end,
          'last_captured_at_local', case
            when edp.is_in_scope and dc.last_captured_at is not null then
              to_char(dc.last_captured_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI:SS')
            else null
          end,
          'last_time_local', case
            when edp.is_in_scope and dc.last_captured_at is not null then
              to_char(dc.last_captured_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI')
            else null
          end,
          'verified_checkin_count', case when edp.is_in_scope then coalesce(dc.verified_checkin_count, 0) else 0 end,
          'unverified_checkin_count', case when edp.is_in_scope then coalesce(dc.unverified_checkin_count, 0) else 0 end,
          'distance_target_kind', case when edp.is_in_scope then dc.distance_target_kind else null end,
          'branch_id_used', case when edp.is_in_scope then dc.branch_id_used else null end,
          'branch_code_used', case when edp.is_in_scope then dc.branch_code_used else null end,
          'branch_name_used', case when edp.is_in_scope then dc.branch_name_used else null end,
          'branch_version_used', case when edp.is_in_scope then dc.branch_version_used else null end,
          'hq_version_used', case when edp.is_in_scope then dc.hq_version_used else null end,
          'distance_status', case when edp.is_in_scope then dc.distance_status else null end,
          'distance_meters', case when edp.is_in_scope then dc.distance_meters else null end,
          'min_distance_meters', case when edp.is_in_scope then dc.min_distance_meters else null end,
          'max_distance_meters', case when edp.is_in_scope then dc.max_distance_meters else null end,
          'has_approved_leave', (edp.is_in_scope and dl.leave_units is not null and dl.leave_units > 0),
          'approved_leave_units', case when edp.is_in_scope then coalesce(dl.leave_units, 0.0::double precision) else 0.0::double precision end,
          'approved_leaves', case when edp.is_in_scope then coalesce(dl.approved_leaves, '[]'::jsonb) else '[]'::jsonb end,
          'day_status', case
            when not edp.is_in_scope then 'UPCOMING'
            when dc.checkin_count is not null and dc.checkin_count > 0
                 and dl.leave_units is not null and dl.leave_units > 0 then 'CHECKED_IN_AND_LEAVE'
            when dc.checkin_count is not null and dc.checkin_count > 0 then 'CHECKED_IN'
            when dl.leave_units is not null and dl.leave_units > 0 then 'APPROVED_LEAVE'
            when coalesce(day_slots.missing_slot_count, 0) > 0 then 'NO_CHECKIN'
            else 'UPCOMING'
          end,
          'missing_slot_count', case when edp.is_in_scope then coalesce(day_slots.missing_slot_count, 0) else 0 end,
          'late_or_early_checkin_count', case when edp.is_in_scope then coalesce(day_slots.late_or_early_checkin_count, 0) else 0 end,
          'slots', coalesce(day_slots.slots, '[]'::jsonb)
        )
        order by edp.business_date asc
      ) as days
    from paged_employee_day_policies edp
    left join daily_checkins dc
      on dc.app_user_id = edp.app_user_id
     and dc.business_date = edp.business_date
    left join daily_leaves dl
      on dl.app_user_id = edp.app_user_id
     and dl.business_date = edp.business_date
    left join paged_day_slots day_slots
      on day_slots.app_user_id = edp.app_user_id
     and day_slots.business_date = edp.business_date
    group by edp.app_user_id
  ),
  paged_with_days as (
    select
      pe.*,
      coalesce(pda.days, '[]'::jsonb) as days
    from paged_employees pe
    left join paged_days_agg pda
      on pda.app_user_id = pe.app_user_id
  )
  select
    boa.branch_options,
    eoa.employee_options,
    tspa.slot_policy,
    a.total_employees,
    a.snapshot_token,
    jsonb_build_object(
      'total_employees', a.total_employees,
      'employees_with_checkins', a.employees_with_checkins,
      'employees_with_approved_leave', a.employees_with_approved_leave,
      'total_checkins', a.total_checkins,
      'total_checkin_days', a.total_checkin_days,
      'total_approved_leave_days', a.total_approved_leave_days,
      'total_approved_leave_units', a.total_approved_leave_units,
      'total_no_checkin_days', a.total_no_checkin_days,
      'total_no_checkin_without_leave_days', a.total_no_checkin_without_leave_days
    ),
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'app_user_id', pwd.app_user_id,
            'employee_display_name', pwd.employee_display_name,
            'personnel_code', pwd.personnel_code,
            'enabled', pwd.enabled,
            'branch', case
              when pwd.branch_id is not null then
                jsonb_build_object(
                  'branch_id', pwd.branch_id,
                  'branch_code', pwd.branch_code,
                  'display_name', pwd.branch_display_name,
                  'address', pwd.branch_address,
                  'latitude', pwd.branch_latitude,
                  'longitude', pwd.branch_longitude,
                  'active', pwd.branch_active,
                  'version', pwd.branch_version,
                  'valid_from', pwd.branch_valid_from,
                  'valid_to', pwd.branch_valid_to
                )
              else null
            end,
            'slot_policy_profile', jsonb_build_object(
              'profile_id', pwd.slot_profile_id,
              'profile_code', pwd.slot_profile_code,
              'display_name', pwd.slot_profile_name,
              'is_default', pwd.slot_profile_is_default,
              'assignment_id', pwd.slot_assignment_id,
              'valid_from', pwd.slot_assignment_valid_from,
              'valid_to', pwd.slot_assignment_valid_to,
              'profile_names_in_month', pwd.profile_names_in_month
            ),
            'summary', jsonb_build_object(
              'checkin_day_count', pwd.checkin_day_count,
              'total_checkins', pwd.total_checkins,
              'approved_leave_day_count', pwd.approved_leave_day_count,
              'approved_leave_units', pwd.approved_leave_units,
              'checkin_and_leave_day_count', pwd.checkin_and_leave_day_count,
              'no_checkin_day_count', pwd.no_checkin_day_count,
              'no_checkin_without_leave_day_count', pwd.no_checkin_without_leave_day_count,
              'distance_computed_count', pwd.distance_computed_count,
              'distance_unavailable_count', pwd.distance_unavailable_count,
              'min_distance_meters', pwd.min_distance_meters,
              'max_distance_meters', pwd.max_distance_meters
            ),
            'days', pwd.days
          )
          order by
            lower(pwd.employee_display_name) asc,
            coalesce(pwd.personnel_code, '') asc,
            pwd.app_user_id asc
        )
        from paged_with_days pwd
      ),
      '[]'::jsonb
    )
  into v_branch_options, v_employee_options, v_slot_policy, v_total_rows, v_snapshot_token, v_overview, v_items
  from agg a
  cross join branch_options_agg boa
  cross join employee_options_agg eoa
  cross join team_slot_policy_agg tspa;

  v_total_pages := case
    when v_total_rows = 0 then 0
    else ceil(v_total_rows::numeric / v_page_size::numeric)::integer
  end;

  return jsonb_build_object(
    'viewer', jsonb_build_object(
      'can_configure_hq', v_can_configure_hq,
      'can_manage_branches', v_can_configure_hq,
      'can_manage_slot_policy', v_can_configure_hq
    ),
    'filters', jsonb_build_object(
      'year_month', v_year_month,
      'from_date', v_month_start,
      'to_date', v_month_end,
      'branch_id', p_branch_id,
      'employee_id', p_employee_id,
      'search', v_search,
      'timezone', 'Asia/Ho_Chi_Minh'
    ),
    'days_in_month', v_days_in_month,
    'calendar_days', v_calendar_days,
    'current_hq', v_current_hq,
    'slot_policy', v_slot_policy,
    'branch_options', v_branch_options,
    'employee_options', v_employee_options,
    'overview', v_overview,
    'pagination', jsonb_build_object(
      'page', v_page,
      'page_size', v_page_size,
      'total_rows', v_total_rows,
      'total_pages', v_total_pages,
      'has_more', (v_page < v_total_pages),
      'snapshot_token', v_snapshot_token
    ),
    'items', v_items
  );
end;
$function$
;
revoke all on function public.attendance_monthly_matrix_report(p_auth_subject uuid, p_app_user_id uuid, p_year_month text, p_branch_id uuid, p_employee_id uuid, p_search text, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.attendance_monthly_matrix_report(p_auth_subject uuid, p_app_user_id uuid, p_year_month text, p_branch_id uuid, p_employee_id uuid, p_search text, p_page integer, p_page_size integer) to service_role;

-- branch_list_v1 (5 args)
CREATE OR REPLACE FUNCTION public.branch_list_v1(p_auth_subject uuid, p_app_user_id uuid, p_search text DEFAULT NULL::text, p_lifecycle_group text DEFAULT 'ALL'::text, p_branch_kind text DEFAULT 'ALL'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_access jsonb;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date;
  v_is_admin_or_bod boolean;
  v_is_hr_operator boolean;
  v_is_finance_viewer boolean;
  v_can_view_lease boolean;
  v_tier text;
  v_managed_ids uuid[];
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_like text := null;
  v_lifecycle_group text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_lifecycle_group, 'ALL')));
  v_branch_kind text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_branch_kind, 'ALL')));
  v_kpis jsonb;
  v_provinces jsonb := '[]'::jsonb;
  v_employee_options jsonb := '[]'::jsonb;
  v_directory_people jsonb := '[]'::jsonb;
  v_project_options jsonb := '[]'::jsonb;
  v_items jsonb := '[]'::jsonb;
begin
  v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);
  v_today_vn := (v_access->>'today_vn')::date;
  v_is_admin_or_bod := (v_access->>'is_admin_or_bod')::boolean;
  v_is_hr_operator := (v_access->>'is_hr_operator')::boolean;
  v_is_finance_viewer := (v_access->>'is_finance_viewer')::boolean;
  v_can_view_lease := (v_access->>'can_view_lease')::boolean;
  v_tier := v_access->>'tier';
  v_managed_ids := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );

  if v_lifecycle_group not in ('ALL', 'ACTIVE', 'PREPARING', 'PAUSED', 'CLOSED')
     or v_branch_kind not in ('ALL', 'HO', 'BRANCH') then
    raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
  end if;

  if v_search is not null then
    if pg_catalog.length(v_search) > 160 or v_search ~ '[\x00-\x1F\x7F]' then
      raise exception 'BRANCH_INPUT_INVALID' using errcode = '22023';
    end if;
    v_search_like := '%' || pg_catalog.replace(
      pg_catalog.replace(
        pg_catalog.replace(pg_catalog.lower(v_search), '\', '\\'),
        '%', '\%'
      ),
      '_', '\_'
    ) || '%';
  end if;

  select pg_catalog.jsonb_build_object(
           'total_branches', (select pg_catalog.count(*)::integer from public.attendance_branches),
           'active_branches', (select pg_catalog.count(*)::integer from public.attendance_branches b where b.lifecycle_status = 'ACTIVE'),
           'total_assigned_staff', (
             select pg_catalog.count(distinct a.app_user_id)::integer
               from public.attendance_branch_assignments a
               join public.attendance_branches b on b.branch_id = a.branch_id
              where a.valid_from <= v_today_vn
                and (a.valid_to is null or v_today_vn <= a.valid_to)
           ),
           'total_linked_projects', (
             select pg_catalog.count(*)::integer
               from public.direct_entry_projects p
              where p.branch_id is not null
           ),
           'total_warehouses', (
             select pg_catalog.count(*)::integer
               from public.branch_warehouses w
              where w.active = true
           )
         )
    into v_kpis;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'province_id', prov.province_id,
               'code', prov.province_code,
               'name', prov.display_name
             )
             order by pg_catalog.lower(prov.display_name) asc, prov.province_code asc
           ),
           '[]'::jsonb
         )
    into v_provinces
    from public.administrative_provinces prov
   where prov.active = true;

  if v_is_admin_or_bod or v_is_hr_operator or v_is_finance_viewer or pg_catalog.cardinality(v_managed_ids) > 0 then
    select coalesce(
             pg_catalog.jsonb_agg(
               s.summary
               order by pg_catalog.lower(s.summary->>'display_name') asc, s.app_user_id asc
             ),
             '[]'::jsonb
           )
      into v_employee_options
      from (
        select u.app_user_id,
               public.branch__internal_person_summary(u.app_user_id) as summary
          from public.direct_entry_app_users u
         where u.enabled = true
           and not public.partner__internal_is_partner_app_user(u.app_user_id)
           and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
           and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
           and not public.attendance__internal_is_non_employee_account(u.app_user_id, v_now)
           and not public.attendance__internal_is_person_inactive_as_of(u.app_user_id, v_now)
      ) s;
  end if;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'person_id', s.app_user_id,
               'app_user_id', s.app_user_id,
               'display_name', s.summary->>'display_name',
               'personnel_code', s.summary->'personnel_code'
             )
             order by pg_catalog.lower(s.summary->>'display_name') asc, s.app_user_id asc
           ),
           '[]'::jsonb
         )
    into v_directory_people
    from (
      select u.app_user_id,
             public.branch__internal_person_summary(u.app_user_id) as summary
        from public.direct_entry_app_users u
       where u.enabled = true
         and not public.partner__internal_is_partner_app_user(u.app_user_id)
         and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
         and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
         and not public.attendance__internal_is_non_employee_account(u.app_user_id, v_now)
         and not public.attendance__internal_is_person_inactive_as_of(u.app_user_id, v_now)
    ) s;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'project_id', p.project_id,
               'display_name', p.display_name,
               'branch_id', p.branch_id,
               'lifecycle_status', p.lifecycle_status
             )
             order by pg_catalog.lower(p.display_name) asc, p.project_id asc
           ),
           '[]'::jsonb
         )
    into v_project_options
    from public.direct_entry_projects p
   where p.lifecycle_status = 'ACTIVE';

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'branch_id', r.branch_id,
               'branch_code', r.branch_code,
               'display_name', r.display_name,
               'branch_kind', r.branch_kind,
               'lifecycle_status', r.lifecycle_status,
               'active', r.active,
               'address', r.address,
               'province_id', r.province_id,
               'province_name', r.province_name,
               'phone', r.phone,
               'email', r.email,
               'latitude', case when r.can_view_full then r.latitude else null end,
               'longitude', case when r.can_view_full then r.longitude else null end,
               'geofence_radius_meters', r.geofence_radius_meters,
               'opened_on', case when r.opened_on is null then null else r.opened_on::text end,
               'closed_on', case when r.closed_on is null then null else r.closed_on::text end,
               'current_manager', r.current_manager,
               'assigned_staff_count', r.assigned_staff_count,
               'warehouse_count', r.warehouse_count,
               'linked_project_count', r.linked_project_count,
               'lease_summary', case
                 when v_can_view_lease then pg_catalog.jsonb_build_object(
                   'monthly_rent_vnd', r.lease_monthly_rent_vnd,
                   'lease_end_date', case when r.lease_end_date is null then null else r.lease_end_date::text end
                 )
                 else null
               end,
               'version', r.version,
               'updated_at', public.branch__internal_iso_utc(r.updated_at)
             )
             order by
               (r.branch_kind = 'HO') desc,
               (r.lifecycle_status = 'ACTIVE') desc,
               pg_catalog.lower(r.display_name) asc,
               r.branch_code asc
           ),
           '[]'::jsonb
         )
    into v_items
    from (
      select b.*,
             prov.display_name as province_name,
             (
               v_is_admin_or_bod
               or v_is_hr_operator
               or v_is_finance_viewer
               or b.branch_id = any(v_managed_ids)
             ) as can_view_full,
             mgr.summary as current_manager,
             coalesce(st.cnt, 0) as assigned_staff_count,
             coalesce(wh.cnt, 0) as warehouse_count,
             coalesce(pr.cnt, 0) as linked_project_count
        from public.attendance_branches b
        left join public.administrative_provinces prov
          on prov.province_id = b.province_id
        left join lateral (
          select public.branch__internal_person_summary(m.app_user_id) as summary
            from public.branch_manager_assignments m
           where m.branch_id = b.branch_id
             and m.role_kind = 'MANAGER'
             and m.revoked_at is null
             and m.valid_from <= v_today_vn
             and (m.valid_to is null or v_today_vn <= m.valid_to)
           order by m.valid_from desc, m.created_at desc
           limit 1
        ) mgr on true
        left join lateral (
          select pg_catalog.count(*)::integer as cnt
            from public.attendance_branch_assignments a
           where a.branch_id = b.branch_id
             and a.valid_from <= v_today_vn
             and (a.valid_to is null or v_today_vn <= a.valid_to)
        ) st on true
        left join lateral (
          select pg_catalog.count(*)::integer as cnt
            from public.branch_warehouses w
           where w.branch_id = b.branch_id
             and w.active = true
        ) wh on true
        left join lateral (
          select pg_catalog.count(*)::integer as cnt
            from public.direct_entry_projects p
           where p.branch_id = b.branch_id
        ) pr on true
       where (v_lifecycle_group = 'ALL' or b.lifecycle_status = v_lifecycle_group)
         and (v_branch_kind = 'ALL' or b.branch_kind = v_branch_kind)
         and (
           v_search is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(b.branch_code), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(b.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(b.address), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(prov.display_name, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(mgr.summary->>'display_name', '')), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(mgr.summary->>'personnel_code', '')), public.worker_identity_fold_vietnamese(v_search)) > 0
         )
    ) r;

  return pg_catalog.jsonb_build_object(
    'viewer', pg_catalog.jsonb_build_object(
      'tier', v_tier,
      'can_create_branch', (v_is_admin_or_bod or v_is_hr_operator),
      'can_view_lease', v_can_view_lease,
      'managed_branch_ids', v_access->'managed_branch_ids'
    ),
    'kpis', v_kpis,
    'provinces', v_provinces,
    'employee_options', v_employee_options,
    'directory_people', v_directory_people,
    'project_options', v_project_options,
    'items', v_items
  );
end;
$function$
;
revoke all on function public.branch_list_v1(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_lifecycle_group text, p_branch_kind text) from public, anon, authenticated, service_role;
grant execute on function public.branch_list_v1(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_lifecycle_group text, p_branch_kind text) to service_role;

-- direct_entry_export_workers (12 args)
CREATE OR REPLACE FUNCTION public.direct_entry_export_workers(p_auth_subject uuid, p_app_user_id uuid, p_scope text, p_project_id text, p_recruiter_id uuid, p_employment_status text, p_reason text, p_search text, p_first_work_date_from date, p_first_work_date_to date, p_provider_type text, p_labor_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_audience jsonb;
  v_scope text;
  v_recruiter_ids uuid[];
  v_project_ids text[];
  v_scope_kind text;
  v_reason_id uuid;
  v_filter_hash text;
  v_total integer;
  v_rows jsonb;
  v_team_id uuid;
begin
  if p_reason is not null and pg_catalog.length(p_reason) > 4000 then
    raise exception 'reason exceeds maximum length' using errcode = '22023';
  end if;
  p_reason := nullif(pg_catalog.btrim(p_reason), '');

  if p_scope is null or p_scope not in ('recruited', 'managed', 'team', 'all') then
    raise exception 'worker export scope denied' using errcode = '42501';
  end if;

  v_audience := public.direct_entry_worker_directory_audience(
    p_auth_subject, p_app_user_id, p_scope, p_project_id
  );
  v_scope := v_audience->>'scope';
  v_team_id := nullif(v_audience->>'team_id', '')::uuid;
  v_recruiter_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'recruiter_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'recruiter_ids')::uuid)
  end;
  v_project_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'project_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'project_ids'))
  end;

  if p_employment_status is not null
     and p_employment_status not in ('UNCONFIRMED', 'ON', 'OFF') then
    raise exception 'invalid employment status filter' using errcode = '22023';
  end if;

  p_provider_type := nullif(pg_catalog.btrim(p_provider_type), '');
  if p_provider_type is not null
     and p_provider_type not in ('hrp', 'hrp_direct', 'hrp_ctv', 'vendor') then
    raise exception 'invalid provider type filter' using errcode = '22023';
  end if;

  p_labor_type := nullif(pg_catalog.btrim(p_labor_type), '');
  if p_labor_type is not null
     and p_labor_type !~ '^[A-Z][A-Z0-9_]{0,63}$' then
    raise exception 'invalid labor type filter' using errcode = '22023';
  end if;

  if p_first_work_date_from is not null
     and p_first_work_date_to is not null
     and p_first_work_date_from > p_first_work_date_to then
    raise exception 'invalid first work date range' using errcode = '22023';
  end if;

  p_search := nullif(pg_catalog.btrim(p_search), '');
  if p_search is not null and
     (pg_catalog.char_length(p_search) > 100 or p_search ~ '[[:cntrl:]]') then
    raise exception 'invalid worker search' using errcode = '22023';
  end if;

  v_reason_id := public.direct_entry_reason(p_app_user_id, p_reason);

  with candidates as (
    select e.entry_id,
           e.first_work_date,
           wp.worker_code,
           e.employee_code,
           e.worker_details,
           e.provider_type,
           e.collaborator_id,
           coalesce(e.is_ads_lead, false) as is_ads_lead,
           e.ads_source_channel,
           c.display_name as collaborator_display_name,
           e.general_note,
           pr.display_name as project_display,
           rc.display_name as recruiter_display,
           (select lt.display_name from public.direct_entry_labor_types lt
             where lt.labor_type_key = e.labor_type) as labor_type_display,
           st.status as employment_status,
           st.leave_date,
           st.leave_reason_text,
           pay.account_number,
           pay.bank_name,
           pay.account_holder_name
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      join public.recruiters rc
        on rc.recruiter_id = e.recruiter_id
      left join public.worker_profiles wp
        on wp.worker_id = e.worker_id
      left join public.collaborators c
        on c.collaborator_id = e.collaborator_id
      left join lateral (
        select ev.status, ev.leave_date, ev.leave_reason_text
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
           and not exists (
             select 1
               from public.direct_entry_employment_status_events sup
              where sup.supersedes_event_id = ev.event_id
           )
         order by ev.effective_date desc, ev.version desc
         limit 1
      ) st on true
      left join public.direct_entry_payments pay
        on pay.entry_id = e.entry_id
     where e.deleted_at is null and e.voided_at is null
       and e.loan_rejected_at is null
       and s.state = 'SUBMITTED'
       and (
         (v_scope = 'recruited' and e.recruiter_id = any(v_recruiter_ids))
         or (v_scope = 'managed' and e.project_id = any(v_project_ids))
         or (v_scope = 'team' and e.team_id = v_team_id)
         or (v_scope = 'all')
       )
       and (p_project_id is null or e.project_id = p_project_id)
       and (p_recruiter_id is null or e.recruiter_id = p_recruiter_id)
       and (p_employment_status is null or st.status = p_employment_status)
       and (p_first_work_date_from is null or e.first_work_date >= p_first_work_date_from)
       and (p_first_work_date_to is null or e.first_work_date <= p_first_work_date_to)
       and (
         p_provider_type is null
         or (p_provider_type = 'hrp' and e.provider_type = 'hrp')
         or (p_provider_type = 'hrp_direct' and e.provider_type = 'hrp' and e.collaborator_id is null)
         or (p_provider_type = 'hrp_ctv' and e.provider_type = 'hrp' and e.collaborator_id is not null)
         or (p_provider_type = 'vendor' and e.provider_type = 'vendor')
       )
       and (p_labor_type is null or e.labor_type = p_labor_type)
       and (p_search is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(e.worker_details->>'display_name', '')), public.worker_identity_fold_vietnamese(p_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(e.employee_code, '')), public.worker_identity_fold_vietnamese(p_search)) > 0)
  ),
  bounded as (
    select * from candidates
     order by first_work_date desc, entry_id desc
     limit 10001
  )
  select coalesce((select count(*)::int from bounded), 0),
         coalesce((
           select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'worker_code', b.worker_code,
             'employee_code', b.employee_code,
             'display_name', b.worker_details->>'display_name',
             'date_of_birth', case
               when b.worker_details->'date_of_birth'->>'state' = 'provided'
               then b.worker_details->'date_of_birth'->>'value' else null end,
             'national_id', case
               when b.worker_details->'national_id'->>'state' = 'provided'
               then b.worker_details->'national_id'->>'value' else null end,
             'national_id_issued_at', case
               when b.worker_details->'national_id_issued_at'->>'state' = 'provided'
               then b.worker_details->'national_id_issued_at'->>'value' else null end,
             'phone', case
               when b.worker_details->'phone'->>'state' = 'provided'
               then b.worker_details->'phone'->>'value' else null end,
             'address', case
               when b.worker_details->'address'->>'state' = 'provided'
               then b.worker_details->'address'->>'value' else null end,
             'gender', case
               when b.worker_details->'gender'->>'state' = 'provided'
                and (b.worker_details->'gender'->>'value') in ('MALE', 'FEMALE', 'OTHER')
               then b.worker_details->'gender'->>'value' else null end,
             'project_display', b.project_display,
             'first_work_date', pg_catalog.to_char(b.first_work_date, 'YYYY-MM-DD'),
             'labor_type_display', b.labor_type_display,
             'recruiter_display', b.recruiter_display,
             'provider_type', case
               when b.collaborator_id is not null then 'CTV'
               else public.recruitment_provider_type_display(b.provider_type)
             end,
             'collaborator_id', b.collaborator_id,
             'collaborator_display_name', b.collaborator_display_name,
             'worker_login_account_status', case
               when nc.cccd is null then 'Thiếu CCCD'
               when wa.worker_account_id is not null then 'Đã có tài khoản'
               else 'Chưa có tài khoản'
             end,
             'employment_status', b.employment_status,
             'leave_date', case when b.leave_date is null then null
               else pg_catalog.to_char(b.leave_date, 'YYYY-MM-DD') end,
             'leave_reason', b.leave_reason_text,
             'account_number', b.account_number,
             'bank_name', b.bank_name,
             'account_holder_name', b.account_holder_name,
             'payment_note', null,
             'general_note', b.general_note,
             'is_ads_lead', b.is_ads_lead,
             'ads_source_channel', b.ads_source_channel
           ) order by b.first_work_date desc, b.entry_id desc)
           from bounded b
           cross join lateral (
             select case
               when b.worker_details->'national_id'->>'state' = 'provided'
               then public.worker_account__internal_normalize_cccd(b.worker_details->'national_id'->>'value')
             end as cccd
           ) nc
           left join public.worker_accounts wa
             on wa.cccd_normalized = nc.cccd
            and wa.account_state in ('ACTIVE', 'LOCKED')
         ), '[]'::jsonb)
    into v_total, v_rows;

  v_filter_hash := public.direct_entry_payload_hash(
    pg_catalog.jsonb_build_object(
      'scope', p_scope,
      'project_id', p_project_id,
      'recruiter_id', p_recruiter_id,
      'employment_status', p_employment_status
    ) || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'search', p_search,
      'first_work_date_from', p_first_work_date_from,
      'first_work_date_to', p_first_work_date_to,
      'provider_type', p_provider_type,
      'labor_type', p_labor_type
    ))
  );
  v_scope_kind := case
    when p_scope = 'recruited' then 'own'
    when p_scope = 'managed' then 'project'
    when p_scope = 'team' then 'team'
    else 'all'
  end;

  if v_total > 10000 then
    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, capability, resource_ref,
      scope_kind, outcome, denial_code, reason_id, changed_fields
    ) values (
      p_auth_subject, p_app_user_id, 'worker_export', null,
      'worker-export:' || p_scope || ':' || v_total::text || ':' || v_filter_hash,
      v_scope_kind, 'REJECTED', 'EXPORT_ROW_LIMIT_EXCEEDED', v_reason_id,
      array[]::text[]
    );
    return pg_catalog.jsonb_build_object('status', 'too_many_rows', 'limit', 10000);
  end if;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, denial_code, reason_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'worker_export', null,
    'worker-export:' || p_scope || ':' || v_total::text || ':' || v_filter_hash,
    v_scope_kind, 'ALLOW', null, v_reason_id, array[]::text[]
  );

  return pg_catalog.jsonb_build_object('status', 'ok', 'rows', v_rows);
end;
$function$
;
revoke all on function public.direct_entry_export_workers(p_auth_subject uuid, p_app_user_id uuid, p_scope text, p_project_id text, p_recruiter_id uuid, p_employment_status text, p_reason text, p_search text, p_first_work_date_from date, p_first_work_date_to date, p_provider_type text, p_labor_type text) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_export_workers(p_auth_subject uuid, p_app_user_id uuid, p_scope text, p_project_id text, p_recruiter_id uuid, p_employment_status text, p_reason text, p_search text, p_first_work_date_from date, p_first_work_date_to date, p_provider_type text, p_labor_type text) to service_role;

-- direct_entry_list_app_users_admin (6 args)
CREATE OR REPLACE FUNCTION public.direct_entry_list_app_users_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text DEFAULT NULL::text, p_enabled text DEFAULT 'all'::text, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_search text;
  v_total integer;
  v_accounts jsonb;
  v_offset integer;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);

  if (p_search is not null and (btrim(p_search) = '' or length(p_search) > 256))
     or p_enabled is null or p_enabled not in ('all', 'true', 'false')
     or p_page is null or p_page < 1 or p_page > 1000
     or p_page_size is null or p_page_size < 1 or p_page_size > 100 then
    raise exception 'account list query is invalid' using errcode = '22023';
  end if;

  v_search := nullif(btrim(p_search), '');
  v_offset := (p_page - 1) * p_page_size;

  select count(*)::integer
    into v_total
    from public.direct_entry_app_users u
    join auth.users au on au.id = u.auth_subject
    left join lateral (
      select op.full_name
        from public.organization_account_person_links pl
        join public.organization_persons op on op.person_id = pl.person_id
       where pl.app_user_id = u.app_user_id
         and pl.ended_at is null
       order by pl.started_at desc, pl.link_id desc
       limit 1
    ) active_person on true
    left join lateral (
      select r.display_name
        from public.direct_entry_app_user_recruiter_links l
        join public.recruiters r on r.recruiter_id = l.recruiter_id
       where l.app_user_id = u.app_user_id
         and l.verified
         and l.is_current
       order by l.valid_from desc, l.link_id desc
       limit 1
    ) linked on true
   where not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
     and (v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(active_person.full_name, linked.display_name, u.display_name)), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(pg_catalog.split_part(coalesce(pg_catalog.to_jsonb(au)->>'email', ''), pg_catalog.chr(64), 1)), public.worker_identity_fold_vietnamese(v_search)) > 0)
     and (p_enabled = 'all'
       or (p_enabled = 'true' and u.enabled)
       or (p_enabled = 'false' and not u.enabled));

  select coalesce(
           jsonb_agg(
             public.direct_entry_app_user_projection(account_row.app_user)
             order by account_row.resolved_name, account_row.resolved_login, account_row.app_user_id
           ),
           '[]'::jsonb
         )
    into v_accounts
    from (
      select u as app_user,
             u.app_user_id,
             coalesce(active_person.full_name, linked.display_name, u.display_name) as resolved_name,
             pg_catalog.split_part(coalesce(pg_catalog.to_jsonb(au)->>'email', ''), pg_catalog.chr(64), 1) as resolved_login
        from public.direct_entry_app_users u
        join auth.users au on au.id = u.auth_subject
        left join lateral (
          select op.full_name
            from public.organization_account_person_links pl
            join public.organization_persons op on op.person_id = pl.person_id
           where pl.app_user_id = u.app_user_id
             and pl.ended_at is null
           order by pl.started_at desc, pl.link_id desc
           limit 1
        ) active_person on true
        left join lateral (
          select r.display_name
            from public.direct_entry_app_user_recruiter_links l
            join public.recruiters r on r.recruiter_id = l.recruiter_id
           where l.app_user_id = u.app_user_id
             and l.verified
             and l.is_current
           order by l.valid_from desc, l.link_id desc
           limit 1
        ) linked on true
       where not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
         and (v_search is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(active_person.full_name, linked.display_name, u.display_name)), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(pg_catalog.split_part(coalesce(pg_catalog.to_jsonb(au)->>'email', ''), pg_catalog.chr(64), 1)), public.worker_identity_fold_vietnamese(v_search)) > 0)
         and (p_enabled = 'all'
           or (p_enabled = 'true' and u.enabled)
           or (p_enabled = 'false' and not u.enabled))
       order by coalesce(active_person.full_name, linked.display_name, u.display_name),
                pg_catalog.split_part(coalesce(pg_catalog.to_jsonb(au)->>'email', ''), pg_catalog.chr(64), 1),
                u.app_user_id
       limit p_page_size offset v_offset
    ) account_row;

  return jsonb_build_object(
    'search', v_search,
    'enabled', p_enabled,
    'page', p_page,
    'page_size', p_page_size,
    'total', v_total,
    'accounts', v_accounts
  );
end;
$function$
;
revoke all on function public.direct_entry_list_app_users_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_enabled text, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_app_users_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_enabled text, p_page integer, p_page_size integer) to service_role;

-- direct_entry_list_collaborators_admin (6 args)
CREATE OR REPLACE FUNCTION public.direct_entry_list_collaborators_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text DEFAULT NULL::text, p_include_inactive boolean DEFAULT false, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_search text;
  v_include_inactive boolean := coalesce(p_include_inactive, false);
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_total integer;
  v_items jsonb;
begin
  perform public.direct_entry_assert_catalog_operator(p_auth_subject, p_app_user_id);

  if p_search is not null and length(btrim(p_search)) > 256 then
    raise exception 'invalid collaborator search' using errcode = '22023';
  end if;
  v_search := nullif(btrim(coalesce(p_search, '')), '');
  if v_page < 1 or v_page > 1000 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;

  select count(*)::int into v_total
    from public.collaborators c
   where c.collaborator_id <> '__system_vendor__'
     and (v_include_inactive or c.active)
     and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(c.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(c.collaborator_id), public.worker_identity_fold_vietnamese(v_search)) > 0
     );

  select coalesce(jsonb_agg(t.projection order by t.display_name, t.collaborator_id), '[]'::jsonb)
    into v_items
    from (
      select public.direct_entry_collaborator_admin_projection(c) as projection,
             c.display_name,
             c.collaborator_id
        from public.collaborators c
       where c.collaborator_id <> '__system_vendor__'
         and (v_include_inactive or c.active)
         and (
           v_search is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(c.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(c.collaborator_id), public.worker_identity_fold_vietnamese(v_search)) > 0
         )
       order by c.display_name, c.collaborator_id
       limit v_page_size offset (v_page - 1) * v_page_size
    ) t;

  return jsonb_build_object(
    'items', v_items,
    'total', v_total,
    'page', v_page,
    'page_size', v_page_size
  );
end;
$function$
;
revoke all on function public.direct_entry_list_collaborators_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_include_inactive boolean, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_collaborators_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_include_inactive boolean, p_page integer, p_page_size integer) to service_role;

-- direct_entry_list_intake_batches (7 args)
CREATE OR REPLACE FUNCTION public.direct_entry_list_intake_batches(p_auth_subject uuid, p_app_user_id uuid, p_scope text DEFAULT 'own'::text, p_only_pending_confirmation boolean DEFAULT false, p_search text DEFAULT NULL::text, p_page_size integer DEFAULT 25, p_cursor text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_authz_managed boolean := false;
  v_is_full_admin boolean := false;
  v_can_list_own boolean := false;
  v_has_project_assignment boolean := false;
  v_scope text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_scope, 'own')));
  v_only_pending boolean := coalesce(p_only_pending_confirmation, false);
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_clean text := null;
  v_page_size integer := coalesce(p_page_size, 25);
  v_cursor_stamp text := null;
  v_cursor_id uuid := null;
  v_scanned integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_next_cursor text := null;
  v_has_more boolean := false;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  if not coalesce(v_authz_managed, false)
     or public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    raise exception 'submission scope denied' using errcode = '42501';
  end if;

  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  v_can_list_own :=
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'OWN', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'ALL', null);

  v_has_project_assignment := public.direct_entry_actor_has_project_assignment(p_app_user_id);

  if not v_is_full_admin and not v_can_list_own and not v_has_project_assignment then
    raise exception 'submission scope denied' using errcode = '42501';
  end if;

  if v_scope not in ('own', 'all') then
    raise exception 'invalid intake batch scope' using errcode = '22023';
  end if;

  if v_scope = 'all' and not v_is_full_admin then
    raise exception 'intake batch all-scope denied' using errcode = '42501';
  end if;

  if v_page_size < 1 or v_page_size > 50 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;

  if v_search is not null then
    if pg_catalog.char_length(v_search) > 100 or v_search ~ '[[:cntrl:]]' then
      raise exception 'invalid batch search' using errcode = '22023';
    end if;
    v_search_clean := public.worker_identity_fold_vietnamese(pg_catalog.regexp_replace(v_search, '^#+', ''));
  end if;

  if p_cursor is not null then
    if p_cursor !~ '^[0-9]{20}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'invalid cursor' using errcode = '22023';
    end if;
    v_cursor_stamp := pg_catalog.split_part(p_cursor, ':', 1);
    v_cursor_id := pg_catalog.split_part(p_cursor, ':', 2)::uuid;
  end if;

  with assigned_project_candidates as materialized (
    select distinct a.project_id
      from public.direct_entry_project_manager_assignments a
      join public.direct_entry_app_user_recruiter_links l
        on l.recruiter_id = a.manager_recruiter_id
       and l.app_user_id = p_app_user_id
       and l.verified
       and l.is_current
       and not l.suspended_by_account_disable
     where v_scope = 'own'
       and v_has_project_assignment
       and a.is_current
       and a.revoked_at is null
  ),
  effective_projects as materialized (
    select p.project_id
      from assigned_project_candidates p
     where public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, p.project_id)
  ),
  candidates as (
    select s.submission_id,
           s.state,
           s.version,
           s.created_at,
           s.updated_at,
           s.submitted_at,
           s.created_by_user_id,
           coalesce(
             public.crm__internal_resolve_user_display_name(s.created_by_user_id),
             u.display_name,
             'Không rõ'
           ) as creator_display_name,
           case
             when v_scope = 'all' then false
             when (v_can_list_own or v_is_full_admin) and s.created_by_user_id = p_app_user_id then false
             else true
           end as project_scoped
      from public.direct_entry_submissions s
      left join public.direct_entry_app_users u
        on u.app_user_id = s.created_by_user_id
     where s.state <> 'DELETED'
       and (
         (
           v_scope = 'all'
           and s.state = 'SUBMITTED'
           and exists (
             select 1
               from public.direct_entries e
              where e.submission_id = s.submission_id
                and e.deleted_at is null
           )
         )
         or (
           v_scope = 'own'
           and (
             ((v_can_list_own or v_is_full_admin) and s.created_by_user_id = p_app_user_id)
             or (
               s.state = 'SUBMITTED'
               and v_has_project_assignment
               and exists (
                 select 1
                   from public.direct_entries e
                  where e.submission_id = s.submission_id
                    and e.deleted_at is null
                    and exists (
                      select 1 from effective_projects p where p.project_id = e.project_id
                    )
               )
             )
           )
         )
       )
       and (
         not v_only_pending
         or (
           s.state = 'SUBMITTED'
           and exists (
             select 1
               from public.direct_entries e
              where e.submission_id = s.submission_id
                and e.deleted_at is null
                and e.voided_at is null
                and e.intake_confirmation_status = 'PENDING'
                and (
                  v_scope = 'all'
                  or ((v_can_list_own or v_is_full_admin) and s.created_by_user_id = p_app_user_id)
                  or exists (select 1 from effective_projects p where p.project_id = e.project_id)
                )
           )
         )
       )
       and (
         v_search_clean is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(s.submission_id::text), v_search_clean) > 0
         or pg_catalog.strpos(
              public.worker_identity_fold_vietnamese(coalesce(public.crm__internal_resolve_user_display_name(s.created_by_user_id), u.display_name, '')),
              v_search_clean
            ) > 0
         or exists (
           select 1
             from public.direct_entries e
             left join public.direct_entry_projects pr
               on pr.project_id = e.project_id
             left join public.worker_profiles wp
               on wp.worker_id = e.worker_id
            where e.submission_id = s.submission_id
              and e.deleted_at is null
              and (
                v_scope = 'all'
                or ((v_can_list_own or v_is_full_admin) and s.created_by_user_id = p_app_user_id)
                or exists (select 1 from effective_projects p where p.project_id = e.project_id)
              )
              and (
                pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(e.worker_details->>'display_name', '')), v_search_clean) > 0
                or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(e.employee_code, '')), v_search_clean) > 0
                or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(wp.worker_code, '')), v_search_clean) > 0
                or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(pr.display_name, e.project_id, '')), v_search_clean) > 0
              )
         )
       )
       and (
         v_cursor_stamp is null
         or (
              pg_catalog.to_char(s.created_at at time zone 'UTC', 'YYYYMMDDHH24MISSUS'),
              s.submission_id::text
            ) < (v_cursor_stamp, v_cursor_id::text)
       )
  ),
  page as (
    select c.*,
           pg_catalog.to_char(c.created_at at time zone 'UTC', 'YYYYMMDDHH24MISSUS')
             || ':' || c.submission_id::text as cursor
      from candidates c
     order by c.created_at desc, c.submission_id desc
     limit v_page_size + 1
  ),
  trimmed as (
    select * from page order by created_at desc, submission_id desc limit v_page_size
  )
  select
    (select count(*)::integer from page),
    (
      select coalesce(
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'submission_id', t.submission_id,
                   'state', t.state,
                   'version', t.version,
                   'created_at',
                     pg_catalog.to_char(t.created_at at time zone 'UTC', 'YYYY-MM-DD')
                     || 'T' || pg_catalog.to_char(t.created_at at time zone 'UTC', 'HH24:MI:SS.US')
                     || 'Z',
                   'updated_at',
                     pg_catalog.to_char(t.updated_at at time zone 'UTC', 'YYYY-MM-DD')
                     || 'T' || pg_catalog.to_char(t.updated_at at time zone 'UTC', 'HH24:MI:SS.US')
                     || 'Z',
                   'submitted_at', case when t.submitted_at is null then null else
                     pg_catalog.to_char(t.submitted_at at time zone 'UTC', 'YYYY-MM-DD')
                     || 'T' || pg_catalog.to_char(t.submitted_at at time zone 'UTC', 'HH24:MI:SS.US')
                     || 'Z' end,
                   'creator_user_id', t.created_by_user_id,
                   'creator_display_name', t.creator_display_name,
                   'project_scoped', t.project_scoped,
                   'total_entry_count', coalesce(stats.total_entry_count, 0),
                   'active_entry_count', coalesce(stats.active_entry_count, 0),
                   'pending_confirmation_count', coalesce(stats.pending_confirmation_count, 0),
                   'voided_entry_count', coalesce(stats.voided_entry_count, 0),
                   'project_names', coalesce(stats.project_names, '[]'::jsonb),
                   'sample_worker_names', coalesce(stats.sample_worker_names, '[]'::jsonb),
                   'can_cancel_pending', (
                     t.state = 'SUBMITTED'
                     and coalesce(stats.cancellable_pending_count, 0) > 0
                   ),
                   'allowed_transitions', case
                     when t.created_by_user_id = p_app_user_id and t.state = 'DRAFT' then pg_catalog.jsonb_build_array('SUBMITTED')
                     when t.created_by_user_id = p_app_user_id and t.state = 'REVIEW' then pg_catalog.jsonb_build_array('DRAFT', 'SUBMITTED')
                     else pg_catalog.jsonb_build_array()
                   end
                 )
                 order by t.created_at desc, t.submission_id desc
               ),
               '[]'::jsonb
             )
        from trimmed t
        left join lateral (
          with scoped_entries as (
            select e.entry_id,
                   e.employee_code,
                   e.created_at,
                   e.created_by_user_id,
                   e.voided_at,
                   e.intake_confirmation_status,
                   coalesce(pr.display_name, e.project_id) as project_name,
                   coalesce(nullif(pg_catalog.btrim(e.worker_details->>'display_name'), ''), e.employee_code) as worker_name
              from public.direct_entries e
              left join public.direct_entry_projects pr
                on pr.project_id = e.project_id
             where e.submission_id = t.submission_id
               and e.deleted_at is null
               and (
                 not t.project_scoped
                 or exists (select 1 from effective_projects p where p.project_id = e.project_id)
               )
          )
          select count(*)::integer as total_entry_count,
                 count(*) filter (where se.voided_at is null)::integer as active_entry_count,
                 count(*) filter (where se.voided_at is null and se.intake_confirmation_status = 'PENDING')::integer as pending_confirmation_count,
                 count(*) filter (where se.voided_at is not null)::integer as voided_entry_count,
                 count(*) filter (
                   where se.voided_at is null
                     and se.intake_confirmation_status = 'PENDING'
                     and (
                       v_is_full_admin
                       or (
                         v_can_list_own
                         and (
                           t.created_by_user_id = p_app_user_id
                           or se.created_by_user_id = p_app_user_id
                         )
                       )
                     )
                 )::integer as cancellable_pending_count,
                 coalesce(
                   (
                     select pg_catalog.jsonb_agg(pn order by pn asc)
                       from (
                         select distinct se2.project_name as pn
                           from scoped_entries se2
                          where se2.project_name is not null
                          order by se2.project_name asc
                          limit 4
                       ) proj_sub
                   ),
                   '[]'::jsonb
                 ) as project_names,
                 coalesce(
                   (
                     select pg_catalog.jsonb_agg(wn order by ord asc)
                       from (
                         select se3.worker_name as wn,
                                row_number() over (
                                  order by (se3.voided_at is not null) asc, se3.created_at asc, se3.employee_code asc, se3.entry_id asc
                                ) as ord
                           from scoped_entries se3
                          order by (se3.voided_at is not null) asc, se3.created_at asc, se3.employee_code asc, se3.entry_id asc
                          limit 4
                       ) worker_sub
                   ),
                   '[]'::jsonb
                 ) as sample_worker_names
            from scoped_entries se
        ) stats on true
    ),
    (
      select t.cursor from trimmed t
       order by t.created_at asc, t.submission_id asc
       limit 1
    )
  into v_scanned, v_items, v_next_cursor;

  v_has_more := v_scanned > v_page_size;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'scope', v_scope,
    'is_full_admin', v_is_full_admin,
    'page_size', v_page_size,
    'has_more', v_has_more,
    'next_cursor', case when v_has_more then v_next_cursor else null end
  );
end;
$function$
;
revoke all on function public.direct_entry_list_intake_batches(p_auth_subject uuid, p_app_user_id uuid, p_scope text, p_only_pending_confirmation boolean, p_search text, p_page_size integer, p_cursor text) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_intake_batches(p_auth_subject uuid, p_app_user_id uuid, p_scope text, p_only_pending_confirmation boolean, p_search text, p_page_size integer, p_cursor text) to service_role;

-- direct_entry_list_labor_types_admin (6 args)
CREATE OR REPLACE FUNCTION public.direct_entry_list_labor_types_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text DEFAULT NULL::text, p_include_inactive boolean DEFAULT true, p_page integer DEFAULT 1, p_page_size integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_authority text;
  v_search text;
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 100);
  v_total integer;
  v_items jsonb;
begin
  v_authority := public.direct_entry_assert_catalog_operator(p_auth_subject, p_app_user_id);

  if p_search is not null and length(p_search) > 256 then
    raise exception 'invalid labor type search' using errcode = '22023';
  end if;
  v_search := nullif(btrim(coalesce(p_search, '')), '');
  if p_include_inactive is null then
    raise exception 'include inactive flag required' using errcode = '22023';
  end if;
  if v_page < 1 or v_page > 1000 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;

  with filtered as (
    select t as row_data,
           (select count(*)::int
              from public.direct_entry_labor_type_revisions rv
             where rv.labor_type_key = t.labor_type_key) as revision_count
      from public.direct_entry_labor_types t
     where (p_include_inactive or t.active)
       and (v_search is null
            or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.labor_type_key), public.worker_identity_fold_vietnamese(v_search)) > 0
            or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0)
  )
  select
    (select count(*)::int from filtered),
    coalesce((
      select jsonb_agg(
               public.direct_entry_labor_type_admin_projection(f.row_data, f.revision_count)
               order by (f.row_data).sort_order, (f.row_data).labor_type_key
             )
        from (
          select * from filtered
           order by (row_data).sort_order, (row_data).labor_type_key
           offset (v_page - 1) * v_page_size
           limit v_page_size
        ) f
    ), '[]'::jsonb)
    into v_total, v_items;

  return jsonb_build_object(
    'authorization_date', public.direct_entry_authorization_date(),
    'include_inactive', p_include_inactive,
    'search', v_search,
    'page', v_page,
    'page_size', v_page_size,
    'total', v_total,
    'labor_types', v_items
  );
end;
$function$
;
revoke all on function public.direct_entry_list_labor_types_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_include_inactive boolean, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_labor_types_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_include_inactive boolean, p_page integer, p_page_size integer) to service_role;

-- direct_entry_list_missing_document_workers (8 args)
CREATE OR REPLACE FUNCTION public.direct_entry_list_missing_document_workers(p_auth_subject uuid, p_app_user_id uuid, p_missing_type text DEFAULT NULL::text, p_project_id text DEFAULT NULL::text, p_employment_status text DEFAULT NULL::text, p_search text DEFAULT NULL::text, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_missing_type text := coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(p_missing_type)), ''), 'ALL');
  v_employment_status text := coalesce(nullif(pg_catalog.upper(pg_catalog.btrim(p_employment_status)), ''), 'ALL');
  v_project_id text := nullif(pg_catalog.btrim(p_project_id), '');
  v_search text := nullif(pg_catalog.btrim(p_search), '');
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_offset integer;
  v_today date := public.direct_entry_authorization_date();
  v_authz_managed boolean := false;
  v_is_global_viewer boolean := false;
  v_has_doc_upload_all boolean := false;
  v_has_doc_upload_own boolean := false;
  v_managed_project_ids text[] := array[]::text[];
  v_recruiter_link_count integer := 0;
  v_single_recruiter_id uuid;
  v_recruiter_ids uuid[] := array[]::uuid[];
  v_scope_kind text;
  v_can_upload boolean := false;
  v_summary jsonb;
  v_project_options jsonb;
  v_total_count integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_has_more boolean := false;
begin
  if v_missing_type not in ('ALL', 'WORKER_PORTRAIT', 'CCCD_FRONT', 'CCCD_BACK', 'EMPLOYMENT_CONTRACT') then
    raise exception 'MISSING_DOCUMENTS_QUERY_INVALID' using errcode = '22023';
  end if;

  if v_employment_status not in ('ALL', 'ON', 'UNCONFIRMED') then
    raise exception 'MISSING_DOCUMENTS_QUERY_INVALID' using errcode = '22023';
  end if;

  if v_project_id is not null and (
    pg_catalog.char_length(v_project_id) > 128
    or v_project_id ~ '[[:cntrl:]]'
  ) then
    raise exception 'MISSING_DOCUMENTS_QUERY_INVALID' using errcode = '22023';
  end if;

  if v_search is not null and (
    pg_catalog.char_length(v_search) > 100
    or v_search ~ '[[:cntrl:]]'
  ) then
    raise exception 'MISSING_DOCUMENTS_QUERY_INVALID' using errcode = '22023';
  end if;

  if v_page < 1 or v_page > 1000 or v_page_size < 1 or v_page_size > 100 then
    raise exception 'MISSING_DOCUMENTS_QUERY_INVALID' using errcode = '22023';
  end if;
  v_offset := (v_page - 1) * v_page_size;

  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  v_is_global_viewer :=
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'worker_edit_history_view', 'ALL', null);
  v_has_doc_upload_all :=
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_upload', 'ALL', null);
  v_has_doc_upload_own :=
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_upload', 'OWN', null);

  select coalesce(array_agg(distinct pr.project_id order by pr.project_id), array[]::text[])
    into v_managed_project_ids
    from public.direct_entry_projects pr
   where pr.active
     and public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, pr.project_id);

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  if coalesce(v_authz_managed, false) then
    select count(*)::integer
      into v_recruiter_link_count
      from public.direct_entry_app_user_recruiter_links l
     where l.app_user_id = p_app_user_id
       and l.verified
       and l.is_current;

    if v_recruiter_link_count = 1 then
      select l.recruiter_id
        into v_single_recruiter_id
        from public.direct_entry_app_user_recruiter_links l
        join public.recruiters r
          on r.recruiter_id = l.recruiter_id
         and r.active
        join public.direct_entry_app_users u
          on u.app_user_id = l.app_user_id
         and u.enabled
       where l.app_user_id = p_app_user_id
         and l.verified
         and l.is_current
         and not l.suspended_by_account_disable
         and l.valid_from <= v_today
         and (l.valid_to is null or (l.valid_to > l.valid_from and v_today < l.valid_to))
         and not exists (
           select 1
             from public.direct_entry_app_user_recruiter_links other_link
            where other_link.recruiter_id = l.recruiter_id
              and other_link.app_user_id <> p_app_user_id
              and other_link.verified
              and other_link.is_current
              and not other_link.suspended_by_account_disable
              and other_link.valid_from <= v_today
              and (other_link.valid_to is null or (other_link.valid_to > other_link.valid_from and v_today < other_link.valid_to))
         );
    end if;

    v_recruiter_ids := case
      when v_single_recruiter_id is not null then array[v_single_recruiter_id]
      else array[]::uuid[]
    end;
  else
    select coalesce(array_agg(distinct l.recruiter_id order by l.recruiter_id), array[]::uuid[])
      into v_recruiter_ids
      from public.direct_entry_app_user_recruiter_links l
      join public.recruiters r
        on r.recruiter_id = l.recruiter_id
       and r.active
     where l.app_user_id = p_app_user_id
       and l.verified
       and l.is_current
       and not l.suspended_by_account_disable;
  end if;

  if v_is_global_viewer then
    v_scope_kind := 'all';
    v_can_upload := v_has_doc_upload_all;
  elsif pg_catalog.cardinality(v_managed_project_ids) > 0 then
    v_scope_kind := 'project';
    v_can_upload := (v_has_doc_upload_all or v_has_doc_upload_own);
  elsif pg_catalog.cardinality(v_recruiter_ids) > 0 then
    v_scope_kind := 'recruited';
    v_can_upload := false;
  else
    raise exception 'MISSING_DOCUMENTS_ACCESS_DENIED' using errcode = '42501';
  end if;

  with eligible_entries as (
    select e.entry_id,
           e.version as entry_version,
           e.candidate_id,
           e.submission_id,
           e.project_id,
           coalesce(pr.display_name, e.project_id) as project_display,
           e.recruiter_id,
           coalesce(rc.display_name, '') as recruiter_display,
           e.first_work_date,
           e.employee_code,
           e.worker_details,
           e.created_by_user_id,
           coalesce(creator.display_name, '') as created_by_display,
           coalesce(st.status, 'UNCONFIRMED') as employment_status,
           coalesce(
             nullif(pg_catalog.btrim(e.worker_details->>'display_name'), ''),
             '(Chưa có họ tên)'
           ) as display_name,
           case
             when e.worker_details->'national_id'->>'state' = 'provided'
               then e.worker_details->'national_id'->>'value'
             else null
           end as national_id,
           array_remove(array[
             case when not exists (
               select 1
                 from public.direct_entry_current_documents cd
                where cd.candidate_id = e.candidate_id
                  and cd.document_type = 'WORKER_PORTRAIT'
             ) then 'WORKER_PORTRAIT' end,
             case when not exists (
               select 1
                 from public.direct_entry_current_documents cd
                where cd.candidate_id = e.candidate_id
                  and cd.document_type = 'CCCD_FRONT'
             ) then 'CCCD_FRONT' end,
             case when not exists (
               select 1
                 from public.direct_entry_current_documents cd
                where cd.candidate_id = e.candidate_id
                  and cd.document_type = 'CCCD_BACK'
             ) then 'CCCD_BACK' end,
             case when not exists (
               select 1
                 from public.direct_entry_current_documents cd
                where cd.candidate_id = e.candidate_id
                  and cd.document_type = 'EMPLOYMENT_CONTRACT'
             ) then 'EMPLOYMENT_CONTRACT' end
           ], null) as missing_documents
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
       and s.state in ('DRAFT', 'SUBMITTED')
      left join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      left join public.recruiters rc
        on rc.recruiter_id = e.recruiter_id
      left join public.direct_entry_app_users creator
        on creator.app_user_id = e.created_by_user_id
      left join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.version desc
         limit 1
      ) st on true
     where e.deleted_at is null
       and e.voided_at is null
       and coalesce(st.status, 'UNCONFIRMED') in ('ON', 'UNCONFIRMED')
       and (
         (v_scope_kind = 'all')
         or (v_scope_kind = 'project' and e.project_id = any(v_managed_project_ids))
         or (v_scope_kind = 'recruited' and e.recruiter_id = any(v_recruiter_ids))
       )
  ),
  missing_only as (
    select ee.*
      from eligible_entries ee
     where pg_catalog.cardinality(ee.missing_documents) > 0
  ),
  base_filtered as (
    select m.*
      from missing_only m
     where (v_project_id is null or m.project_id = v_project_id)
       and (v_employment_status = 'ALL' or m.employment_status = v_employment_status)
       and (
         v_search is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(m.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(m.national_id, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(m.employee_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
       )
  ),
  type_filtered as (
    select bf.*
      from base_filtered bf
     where v_missing_type = 'ALL' or v_missing_type = any(bf.missing_documents)
  ),
  paged as (
    select tf.*
      from type_filtered tf
     order by tf.first_work_date desc, tf.entry_id asc
     limit v_page_size + 1
    offset v_offset
  ),
  page_rows as (
    select *
      from paged
     order by first_work_date desc, entry_id asc
     limit v_page_size
  )
  select jsonb_build_object(
           'total_workers', count(*)::int,
           'missing_worker_portrait', count(*) filter (where 'WORKER_PORTRAIT' = any(bf.missing_documents))::int,
           'missing_cccd_front', count(*) filter (where 'CCCD_FRONT' = any(bf.missing_documents))::int,
           'missing_cccd_back', count(*) filter (where 'CCCD_BACK' = any(bf.missing_documents))::int,
           'missing_employment_contract', count(*) filter (where 'EMPLOYMENT_CONTRACT' = any(bf.missing_documents))::int
         ),
         coalesce((select count(*)::int from type_filtered), 0),
         coalesce((select count(*) > v_page_size from paged), false),
         coalesce((
           select jsonb_agg(
                    jsonb_build_object(
                      'project_id', po.project_id,
                      'project_display', po.project_display
                    )
                    order by po.project_display asc, po.project_id asc
                  )
             from (
               select distinct m.project_id, m.project_display
                 from missing_only m
             ) po
         ), '[]'::jsonb),
         coalesce((
           select jsonb_agg(item_row.item_json order by item_row.ord)
             from (
               select row_number() over (order by pr.first_work_date desc, pr.entry_id asc) as ord,
                      jsonb_build_object(
                        'entry_id', pr.entry_id,
                        'entry_version', pr.entry_version,
                        'employee_code', pr.employee_code,
                        'display_name', pr.display_name,
                        'national_id', pr.national_id,
                        'project_id', pr.project_id,
                        'project_display', pr.project_display,
                        'recruiter_id', pr.recruiter_id,
                        'recruiter_display', pr.recruiter_display,
                        'first_work_date', pg_catalog.to_char(pr.first_work_date, 'YYYY-MM-DD'),
                        'employment_status', pr.employment_status,
                        'created_by_user_id', pr.created_by_user_id,
                        'created_by_display', pr.created_by_display,
                        'missing_documents', to_jsonb(pr.missing_documents),
                        'can_upload', v_can_upload,
                        'documents', coalesce((
                          select jsonb_agg(
                                   jsonb_build_object(
                                     'document_id', cd.document_id,
                                     'document_type', cd.document_type,
                                     'document_version', cd.version,
                                     'mime_type', cd.mime_type,
                                     'size_bytes', cd.size_bytes,
                                     'updated_at', pg_catalog.to_char(cd.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                                   )
                                   order by
                                     case cd.document_type
                                       when 'WORKER_PORTRAIT' then 0
                                       when 'CCCD_FRONT' then 1
                                       when 'CCCD_BACK' then 2
                                       else 3
                                     end asc
                                 )
                            from public.direct_entry_current_documents cd
                           where cd.candidate_id = pr.candidate_id
                             and cd.document_type in ('WORKER_PORTRAIT', 'CCCD_FRONT', 'CCCD_BACK', 'EMPLOYMENT_CONTRACT')
                        ), '[]'::jsonb)
                      ) as item_json
                 from page_rows pr
             ) item_row
         ), '[]'::jsonb)
    into v_summary, v_total_count, v_has_more, v_project_options, v_items
    from base_filtered bf;

  return jsonb_build_object(
    'scope_kind', v_scope_kind,
    'can_upload', v_can_upload,
    'filter_missing_type', v_missing_type,
    'filter_employment_status', v_employment_status,
    'filter_project_id', v_project_id,
    'filter_search', v_search,
    'page', v_page,
    'page_size', v_page_size,
    'total_count', v_total_count,
    'has_more', v_has_more,
    'summary', coalesce(v_summary, jsonb_build_object(
      'total_workers', 0,
      'missing_worker_portrait', 0,
      'missing_cccd_front', 0,
      'missing_cccd_back', 0,
      'missing_employment_contract', 0
    )),
    'project_options', coalesce(v_project_options, '[]'::jsonb),
    'items', coalesce(v_items, '[]'::jsonb)
  );
end;
$function$
;
revoke all on function public.direct_entry_list_missing_document_workers(p_auth_subject uuid, p_app_user_id uuid, p_missing_type text, p_project_id text, p_employment_status text, p_search text, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_missing_document_workers(p_auth_subject uuid, p_app_user_id uuid, p_missing_type text, p_project_id text, p_employment_status text, p_search text, p_page integer, p_page_size integer) to service_role;

-- direct_entry_list_personnel_filtered_admin (7 args)
CREATE OR REPLACE FUNCTION public.direct_entry_list_personnel_filtered_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_include_inactive boolean, p_page integer, p_page_size integer, p_team_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_search text;
  v_include_inactive boolean := coalesce(p_include_inactive, true);
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_total integer;
  v_personnel jsonb;
begin
  perform public.direct_entry_assert_catalog_operator(p_auth_subject, p_app_user_id);

  if p_search is not null and length(btrim(p_search)) > 256 then
    raise exception 'invalid personnel search' using errcode = '22023';
  end if;
  v_search := nullif(btrim(coalesce(p_search, '')), '');
  if v_page < 1 or v_page > 1000 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;

  if p_team_id is not null then
    if not exists (
      select 1
        from public.teams t
       where t.team_id = p_team_id
         and t.code <> '__system_vendor__'
    ) then
      raise exception 'team not found' using errcode = 'P0002';
    end if;
  end if;

  -- HRP boundary + optional current team filter applied before COUNT and LIMIT/OFFSET.
  select count(*)::int
    into v_total
    from public.recruiters r
   where (v_include_inactive or r.active)
     and exists (
       select 1
         from public.recruiter_provider_memberships m
        where m.recruiter_id = r.recruiter_id
          and m.provider_type = 'hrp'
          and m.vendor_id is null
          and m.is_current
     )
     and (
       p_team_id is null
       or exists (
         select 1
           from public.recruiter_team_memberships tm
          where tm.recruiter_id = r.recruiter_id
            and tm.team_id = p_team_id
            and tm.is_current
       )
     )
     and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(r.personnel_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
     );

  select coalesce(
           jsonb_agg(t.personnel order by t.display_name, t.recruiter_id),
           '[]'::jsonb
         )
    into v_personnel
    from (
      select public.direct_entry_personnel_admin_projection(
               r, hrp.valid_from, rev.revision_count
             ) as personnel,
             r.display_name,
             r.recruiter_id
        from public.recruiters r
        left join lateral (
          select m.valid_from
            from public.recruiter_provider_memberships m
           where m.recruiter_id = r.recruiter_id
             and m.provider_type = 'hrp'
             and m.vendor_id is null
             and m.is_current
           order by m.valid_from desc
           limit 1
        ) hrp on true
        left join lateral (
          select count(*)::int as revision_count
            from public.direct_entry_personnel_revisions v
           where v.recruiter_id = r.recruiter_id
        ) rev on true
       where (v_include_inactive or r.active)
         and exists (
           select 1
             from public.recruiter_provider_memberships m
            where m.recruiter_id = r.recruiter_id
              and m.provider_type = 'hrp'
              and m.vendor_id is null
              and m.is_current
         )
         and (
           p_team_id is null
           or exists (
             select 1
               from public.recruiter_team_memberships tm
              where tm.recruiter_id = r.recruiter_id
                and tm.team_id = p_team_id
                and tm.is_current
           )
         )
         and (
           v_search is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(r.personnel_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
         )
       order by r.display_name, r.recruiter_id
       limit v_page_size offset (v_page - 1) * v_page_size
    ) t;

  return jsonb_build_object(
    'authorization_date', public.direct_entry_authorization_date(),
    'include_inactive', v_include_inactive,
    'search', v_search,
    'page', v_page,
    'page_size', v_page_size,
    'total', v_total,
    'personnel', v_personnel
  );
end;
$function$
;
revoke all on function public.direct_entry_list_personnel_filtered_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_include_inactive boolean, p_page integer, p_page_size integer, p_team_id uuid) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_personnel_filtered_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_include_inactive boolean, p_page integer, p_page_size integer, p_team_id uuid) to service_role;

-- direct_entry_list_project_manager_candidates (3 args)
CREATE OR REPLACE FUNCTION public.direct_entry_list_project_manager_candidates(p_auth_subject uuid, p_app_user_id uuid, p_search text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_authority text;
  v_team_id uuid;
  v_candidates jsonb;
begin
  select a.authority, a.team_id
    into v_authority, v_team_id
    from public.direct_entry_assert_project_operation_authority(
      p_auth_subject, p_app_user_id
    ) a;

  select coalesce(jsonb_agg(t.candidate order by t.display_name, t.recruiter_id), '[]'::jsonb)
    into v_candidates
    from (
      select r.display_name, r.recruiter_id, jsonb_build_object(
        'recruiter_id', r.recruiter_id,
        'display_name', r.display_name,
        'personnel_code', r.personnel_code,
        'personnel_position', r.personnel_position
      ) as candidate
        from public.recruiters r
       where r.active
         and exists (
           select 1
             from public.direct_entry_app_user_recruiter_links l
            where l.recruiter_id = r.recruiter_id
              and l.verified
              and l.is_current
         )
         and (
           v_authority <> 'team_manager_assign'
           or (
             select count(*)::int
               from public.direct_entry_app_user_recruiter_links l
              where l.recruiter_id = r.recruiter_id
                and l.verified
                and l.is_current
           ) = 1
         )
         and (
           v_authority <> 'team_manager_assign'
           or exists (
             select 1
               from public.direct_entry_app_user_recruiter_links l
               join public.direct_entry_app_users au on au.app_user_id = l.app_user_id
              where l.recruiter_id = r.recruiter_id
                and l.verified
                and l.is_current
                and au.enabled
                and au.auth_subject is not null
           )
         )
         and (
           v_authority <> 'team_manager_assign'
           or (
             select count(*)::int
               from public.recruiter_provider_memberships m
              where m.recruiter_id = r.recruiter_id
                and m.is_current
           ) = 1
           and (
             select count(*)::int
               from public.recruiter_provider_memberships m
              where m.recruiter_id = r.recruiter_id
                and m.provider_type = 'hrp'
                and m.vendor_id is null
                and m.is_current
           ) = 1
         )
         and (
           v_authority <> 'team_manager_assign'
           or (
             select count(*)::int
               from public.recruiter_team_memberships m
              where m.recruiter_id = r.recruiter_id
                and m.is_current
           ) = 1
         )
         and (
           v_authority <> 'team_manager_assign'
           or exists (
             select 1
               from public.recruiter_team_memberships m
              where m.recruiter_id = r.recruiter_id
                and m.team_id = v_team_id
                and m.is_current
           )
         )
         and (
           p_search is null or btrim(p_search) = ''
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.display_name), public.worker_identity_fold_vietnamese(p_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(r.personnel_code, '')), public.worker_identity_fold_vietnamese(p_search)) > 0
         )
       order by r.display_name, r.recruiter_id
       limit 100
    ) t;
  return jsonb_build_object('candidates', v_candidates);
end;
$function$
;
revoke all on function public.direct_entry_list_project_manager_candidates(p_auth_subject uuid, p_app_user_id uuid, p_search text) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_project_manager_candidates(p_auth_subject uuid, p_app_user_id uuid, p_search text) to service_role;

-- direct_entry_list_project_team_scopes_admin (8 args)
CREATE OR REPLACE FUNCTION public.direct_entry_list_project_team_scopes_admin(p_auth_subject uuid, p_app_user_id uuid, p_project_id text, p_team_id uuid, p_include_history boolean, p_page integer, p_page_size integer, p_search text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_include_history boolean := coalesce(p_include_history, false);
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_offset integer;
  v_total integer;
  v_mappings jsonb;
  v_has_more boolean;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
  if p_project_id is not null and length(btrim(p_project_id)) = 0 then
    raise exception 'project filter is invalid' using errcode = '22023';
  end if;
  if v_search is not null and length(v_search) > 256 then
    raise exception 'search filter is invalid' using errcode = '22023';
  end if;
  if v_page < 1 or v_page > 1000 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;
  v_offset := (v_page - 1) * v_page_size;

  -- Total is computed over the SAME filtered predicate as the page below.
  select count(*)::int into v_total
    from public.direct_entry_project_team_scopes s
    join public.direct_entry_projects p on p.project_id = s.project_id
    join public.teams t on t.team_id = s.team_id
   where (p_project_id is null or s.project_id = p_project_id)
     and (p_team_id is null or s.team_id = p_team_id)
     and (v_include_history or s.valid_to is null)
     and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(s.project_id), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(p.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(t.code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
     );

  select coalesce(jsonb_agg(page_rows.projection
      order by page_rows.project_id, page_rows.team_id, page_rows.valid_from desc,
               page_rows.mapping_id), '[]'::jsonb)
    into v_mappings
    from (
      select jsonb_build_object(
          'mapping_id', s.mapping_id,
          'project_id', s.project_id,
          'project_display_name', p.display_name,
          'team_id', s.team_id,
          'team_display_name', t.display_name,
          'team_code', t.code,
          'valid_from', to_jsonb(s.valid_from),
          'valid_to', to_jsonb(s.valid_to),
          'effective', s.is_current,
          'state', case
            when s.is_current then 'CURRENT'
            when s.valid_from > public.direct_entry_authorization_date() then 'SCHEDULED'
            else 'HISTORY'
          end,
          'version', s.version,
          'revoked_at', s.revoked_at,
          'created_at', s.created_at
        ) as projection,
        s.project_id, s.team_id, s.valid_from, s.mapping_id
        from public.direct_entry_project_team_scopes s
        join public.direct_entry_projects p on p.project_id = s.project_id
        join public.teams t on t.team_id = s.team_id
       where (p_project_id is null or s.project_id = p_project_id)
         and (p_team_id is null or s.team_id = p_team_id)
         and (v_include_history or s.valid_to is null)
         and (
           v_search is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(s.project_id), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(p.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(t.code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
         )
       order by s.project_id, s.team_id, s.valid_from desc, s.mapping_id
       limit v_page_size + 1 offset v_offset
    ) page_rows;

  v_has_more := jsonb_array_length(v_mappings) > v_page_size;
  if v_has_more then
    select coalesce(jsonb_agg(trimmed.value order by trimmed.ord), '[]'::jsonb) into v_mappings
      from jsonb_array_elements(v_mappings) with ordinality as trimmed(value, ord)
     where trimmed.ord <= v_page_size;
  end if;

  return jsonb_build_object(
    'authorization_date', public.direct_entry_authorization_date(),
    'include_history', v_include_history,
    'page', v_page,
    'page_size', v_page_size,
    'total', v_total,
    'has_more', v_has_more,
    'mappings', v_mappings
  );
end;
$function$
;
revoke all on function public.direct_entry_list_project_team_scopes_admin(p_auth_subject uuid, p_app_user_id uuid, p_project_id text, p_team_id uuid, p_include_history boolean, p_page integer, p_page_size integer, p_search text) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_project_team_scopes_admin(p_auth_subject uuid, p_app_user_id uuid, p_project_id text, p_team_id uuid, p_include_history boolean, p_page integer, p_page_size integer, p_search text) to service_role;

-- direct_entry_list_team_leader_candidates (6 args)
CREATE OR REPLACE FUNCTION public.direct_entry_list_team_leader_candidates(p_auth_subject uuid, p_app_user_id uuid, p_team_id uuid, p_search text DEFAULT NULL::text, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_today date := public.direct_entry_authorization_date();
  v_search text;
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_total integer;
  v_candidates jsonb;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  if not public.direct_entry_authz__internal_has_paired_capability(
    p_app_user_id, 'team_master_manage', 'ALL', null
  ) then
    raise exception 'insufficient privilege for team leader candidates' using errcode = '42501';
  end if;

  if p_team_id is null or not exists (
    select 1 from public.teams t
     where t.team_id = p_team_id
       and t.active
       and t.code <> '__system_vendor__'
  ) then
    raise exception 'team leader candidates unavailable' using errcode = 'P0002';
  end if;
  if p_search is not null and length(btrim(p_search)) > 256 then
    raise exception 'invalid team leader candidate search' using errcode = '22023';
  end if;
  if v_page < 1 or v_page > 1000 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;
  v_search := nullif(btrim(coalesce(p_search, '')), '');

  with eligible as (
    select u.app_user_id, links.recruiter_id, r.display_name, r.personnel_code
      from public.direct_entry_app_users u
      cross join lateral (
        select count(*)::int as link_count,
               count(*) filter (where l.verified)::int as verified_link_count,
               (array_agg(l.recruiter_id order by l.link_id)
                 filter (where l.verified))[1] as recruiter_id
          from public.direct_entry_app_user_recruiter_links l
         where l.app_user_id = u.app_user_id
           and l.is_current
      ) links
      join public.recruiters r on r.recruiter_id = links.recruiter_id
      cross join lateral (
        select count(*)::int as provider_count,
               count(*) filter (
                 where m.provider_type = 'hrp' and m.vendor_id is null
               )::int as hrp_count
          from public.recruiter_provider_memberships m
         where m.recruiter_id = r.recruiter_id
           and public.direct_entry__internal_recruiter_provider_membership_effective(m.membership_id, v_today)
      ) providers
      cross join lateral (
        select count(*)::int as membership_count,
               count(*) filter (where m.team_id = p_team_id)::int as target_count
          from public.recruiter_team_memberships m
         where m.recruiter_id = r.recruiter_id
           and public.direct_entry__internal_recruiter_team_membership_effective(m.membership_id, v_today)
      ) memberships
     where u.enabled
       and coalesce(u.authz_managed, false)
       and r.active
       and links.link_count = 1
       and links.verified_link_count = 1
       and providers.provider_count = 1
       and providers.hrp_count = 1
       and memberships.membership_count = 1
       and memberships.target_count = 1
       and not exists (
         select 1 from public.direct_entry_team_leader_assignments a
          where a.leader_app_user_id = u.app_user_id
            and (
              public.direct_entry__internal_team_leader_assignment_effective(a.assignment_id, v_today)
              or (a.valid_from > v_today and (a.valid_to is null or a.valid_to > a.valid_from))
            )
       )
  ), filtered as (
    select * from eligible
     where v_search is null
        or pg_catalog.strpos(public.worker_identity_fold_vietnamese(display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
        or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(personnel_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
  ), page_rows as (
    select * from filtered
     order by display_name, app_user_id
     limit v_page_size offset (v_page - 1) * v_page_size
  )
  select (select count(*)::int from filtered),
         coalesce((
           select jsonb_agg(jsonb_build_object(
             'app_user_id', app_user_id,
             'display_name', display_name,
             'personnel_code', personnel_code
           ) order by display_name, app_user_id)
             from page_rows
         ), '[]'::jsonb)
    into v_total, v_candidates;

  return jsonb_build_object(
    'authorization_date', v_today,
    'page', v_page,
    'page_size', v_page_size,
    'total', v_total,
    'candidates', v_candidates
  );
end;
$function$
;
revoke all on function public.direct_entry_list_team_leader_candidates(p_auth_subject uuid, p_app_user_id uuid, p_team_id uuid, p_search text, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_team_leader_candidates(p_auth_subject uuid, p_app_user_id uuid, p_team_id uuid, p_search text, p_page integer, p_page_size integer) to service_role;

-- direct_entry_list_team_leader_history (6 args)
CREATE OR REPLACE FUNCTION public.direct_entry_list_team_leader_history(p_auth_subject uuid, p_app_user_id uuid, p_team_id uuid DEFAULT NULL::uuid, p_search text DEFAULT NULL::text, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_effective_team_id uuid := public.direct_entry_assert_team_leader_read_authority(p_auth_subject, p_app_user_id, p_team_id);
  v_search text;
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_total integer;
  v_leaders jsonb;
begin
  if p_search is not null and length(btrim(p_search)) > 256 then
    raise exception 'invalid team leader search' using errcode = '22023';
  end if;
  v_search := nullif(btrim(coalesce(p_search, '')), '');
  if v_page < 1 or v_page > 1000 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;

  select count(*)::int into v_total
    from public.direct_entry_team_leader_assignments a
    join public.teams t on t.team_id = a.team_id
    join public.recruiters r on r.recruiter_id = a.leader_recruiter_id
   where t.code <> '__system_vendor__'
     and (
       a.valid_to = a.valid_from
       or a.valid_to is not null and a.valid_to <= public.direct_entry_authorization_date()
     )
     and (v_effective_team_id is null or a.team_id = v_effective_team_id)
     and (p_team_id is null or a.team_id = p_team_id)
     and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.code), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
     );

  select coalesce(jsonb_agg(entry.projection), '[]'::jsonb) into v_leaders
    from (
      select public.direct_entry_team_leader_projection(a, t.display_name, r.display_name) as projection
        from public.direct_entry_team_leader_assignments a
        join public.teams t on t.team_id = a.team_id
        join public.recruiters r on r.recruiter_id = a.leader_recruiter_id
       where t.code <> '__system_vendor__'
         and (
           a.valid_to = a.valid_from
           or a.valid_to is not null and a.valid_to <= public.direct_entry_authorization_date()
         )
         and (v_effective_team_id is null or a.team_id = v_effective_team_id)
         and (p_team_id is null or a.team_id = p_team_id)
         and (
           v_search is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.code), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
         )
       order by a.valid_from desc, a.assignment_id desc
       limit v_page_size offset (v_page - 1) * v_page_size
    ) entry;

  return jsonb_build_object(
    'authorization_date', public.direct_entry_authorization_date(),
    'page', v_page,
    'page_size', v_page_size,
    'total', v_total,
    'leaders', v_leaders
  );
end;
$function$
;
revoke all on function public.direct_entry_list_team_leader_history(p_auth_subject uuid, p_app_user_id uuid, p_team_id uuid, p_search text, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_team_leader_history(p_auth_subject uuid, p_app_user_id uuid, p_team_id uuid, p_search text, p_page integer, p_page_size integer) to service_role;

-- direct_entry_list_team_leaders_current (6 args)
CREATE OR REPLACE FUNCTION public.direct_entry_list_team_leaders_current(p_auth_subject uuid, p_app_user_id uuid, p_team_id uuid DEFAULT NULL::uuid, p_search text DEFAULT NULL::text, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_today date := public.direct_entry_authorization_date();
  v_effective_team_id uuid := public.direct_entry_assert_team_leader_read_authority(p_auth_subject, p_app_user_id, p_team_id);
  v_search text;
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_total integer;
  v_leaders jsonb;
begin
  if p_search is not null and length(btrim(p_search)) > 256 then
    raise exception 'invalid team leader search' using errcode = '22023';
  end if;
  v_search := nullif(btrim(coalesce(p_search, '')), '');
  if v_page < 1 or v_page > 1000 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;

  select count(*)::int into v_total
    from public.direct_entry_team_leader_assignments a
    join public.teams t on t.team_id = a.team_id
    join public.recruiters r on r.recruiter_id = a.leader_recruiter_id
   where t.code <> '__system_vendor__'
     and public.direct_entry__internal_team_leader_assignment_effective(a.assignment_id, v_today)
     and (v_effective_team_id is null or a.team_id = v_effective_team_id)
     and (p_team_id is null or a.team_id = p_team_id)
     and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.code), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
     );

  select coalesce(jsonb_agg(entry.projection), '[]'::jsonb) into v_leaders
    from (
      select public.direct_entry_team_leader_projection(a, t.display_name, r.display_name) as projection
        from public.direct_entry_team_leader_assignments a
        join public.teams t on t.team_id = a.team_id
        join public.recruiters r on r.recruiter_id = a.leader_recruiter_id
       where t.code <> '__system_vendor__'
         and public.direct_entry__internal_team_leader_assignment_effective(a.assignment_id, v_today)
         and (v_effective_team_id is null or a.team_id = v_effective_team_id)
         and (p_team_id is null or a.team_id = p_team_id)
         and (
           v_search is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.code), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
         )
       order by t.display_name, a.assignment_id
       limit v_page_size offset (v_page - 1) * v_page_size
    ) entry;

  return jsonb_build_object(
    'authorization_date', v_today,
    'page', v_page,
    'page_size', v_page_size,
    'total', v_total,
    'leaders', v_leaders
  );
end;
$function$
;
revoke all on function public.direct_entry_list_team_leaders_current(p_auth_subject uuid, p_app_user_id uuid, p_team_id uuid, p_search text, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_team_leaders_current(p_auth_subject uuid, p_app_user_id uuid, p_team_id uuid, p_search text, p_page integer, p_page_size integer) to service_role;

-- direct_entry_list_team_leaders_scheduled (6 args)
CREATE OR REPLACE FUNCTION public.direct_entry_list_team_leaders_scheduled(p_auth_subject uuid, p_app_user_id uuid, p_team_id uuid DEFAULT NULL::uuid, p_search text DEFAULT NULL::text, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_effective_team_id uuid := public.direct_entry_assert_team_leader_read_authority(p_auth_subject, p_app_user_id, p_team_id);
  v_search text;
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_total integer;
  v_leaders jsonb;
begin
  if p_search is not null and length(btrim(p_search)) > 256 then
    raise exception 'invalid team leader search' using errcode = '22023';
  end if;
  v_search := nullif(btrim(coalesce(p_search, '')), '');
  if v_page < 1 or v_page > 1000 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;

  select count(*)::int into v_total
    from public.direct_entry_team_leader_assignments a
    join public.teams t on t.team_id = a.team_id
    join public.recruiters r on r.recruiter_id = a.leader_recruiter_id
   where t.code <> '__system_vendor__'
     and a.valid_from > public.direct_entry_authorization_date()
     and (a.valid_to is null or a.valid_to > a.valid_from)
     and (v_effective_team_id is null or a.team_id = v_effective_team_id)
     and (p_team_id is null or a.team_id = p_team_id)
     and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.code), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
     );

  select coalesce(jsonb_agg(entry.projection), '[]'::jsonb) into v_leaders
    from (
      select public.direct_entry_team_leader_projection(a, t.display_name, r.display_name) as projection
        from public.direct_entry_team_leader_assignments a
        join public.teams t on t.team_id = a.team_id
        join public.recruiters r on r.recruiter_id = a.leader_recruiter_id
       where t.code <> '__system_vendor__'
         and a.valid_from > public.direct_entry_authorization_date()
         and (a.valid_to is null or a.valid_to > a.valid_from)
         and (v_effective_team_id is null or a.team_id = v_effective_team_id)
         and (p_team_id is null or a.team_id = p_team_id)
         and (
           v_search is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.code), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
         )
       order by a.valid_from, a.assignment_id
       limit v_page_size offset (v_page - 1) * v_page_size
    ) entry;

  return jsonb_build_object(
    'authorization_date', public.direct_entry_authorization_date(),
    'page', v_page,
    'page_size', v_page_size,
    'total', v_total,
    'leaders', v_leaders
  );
end;
$function$
;
revoke all on function public.direct_entry_list_team_leaders_scheduled(p_auth_subject uuid, p_app_user_id uuid, p_team_id uuid, p_search text, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_team_leaders_scheduled(p_auth_subject uuid, p_app_user_id uuid, p_team_id uuid, p_search text, p_page integer, p_page_size integer) to service_role;

-- direct_entry_list_team_leaders_suspended (6 args)
CREATE OR REPLACE FUNCTION public.direct_entry_list_team_leaders_suspended(p_auth_subject uuid, p_app_user_id uuid, p_team_id uuid DEFAULT NULL::uuid, p_search text DEFAULT NULL::text, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_today date := public.direct_entry_authorization_date();
  v_effective_team_id uuid := public.direct_entry_assert_team_leader_read_authority(p_auth_subject, p_app_user_id, p_team_id);
  v_search text;
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_total integer;
  v_leaders jsonb;
begin
  if p_search is not null and length(btrim(p_search)) > 256 then
    raise exception 'invalid team leader search' using errcode = '22023';
  end if;
  v_search := nullif(btrim(coalesce(p_search, '')), '');
  if v_page < 1 or v_page > 1000 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;

  select count(*)::int into v_total
    from public.direct_entry_team_leader_assignments a
    join public.teams t on t.team_id = a.team_id
    join public.recruiters r on r.recruiter_id = a.leader_recruiter_id
   where t.code <> '__system_vendor__'
     and a.suspended_by_account_disable = true
     and not a.is_current
     and a.valid_to is null
     and a.valid_from <= v_today
     and (v_effective_team_id is null or a.team_id = v_effective_team_id)
     and (p_team_id is null or a.team_id = p_team_id)
     and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.code), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
     );

  select coalesce(jsonb_agg(entry.projection), '[]'::jsonb) into v_leaders
    from (
      select (
        public.direct_entry_team_leader_projection(a, t.display_name, r.display_name)
        || jsonb_build_object('state', 'SUSPENDED')
      ) as projection
        from public.direct_entry_team_leader_assignments a
        join public.teams t on t.team_id = a.team_id
        join public.recruiters r on r.recruiter_id = a.leader_recruiter_id
       where t.code <> '__system_vendor__'
         and a.suspended_by_account_disable = true
         and not a.is_current
         and a.valid_to is null
         and a.valid_from <= v_today
         and (v_effective_team_id is null or a.team_id = v_effective_team_id)
         and (p_team_id is null or a.team_id = p_team_id)
         and (
           v_search is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.code), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
         )
       order by t.display_name, a.assignment_id
       limit v_page_size offset (v_page - 1) * v_page_size
    ) entry;

  return jsonb_build_object(
    'authorization_date', v_today,
    'page', v_page,
    'page_size', v_page_size,
    'total', v_total,
    'leaders', v_leaders
  );
end;
$function$
;
revoke all on function public.direct_entry_list_team_leaders_suspended(p_auth_subject uuid, p_app_user_id uuid, p_team_id uuid, p_search text, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_team_leaders_suspended(p_auth_subject uuid, p_app_user_id uuid, p_team_id uuid, p_search text, p_page integer, p_page_size integer) to service_role;

-- direct_entry_list_team_membership_current (7 args)
CREATE OR REPLACE FUNCTION public.direct_entry_list_team_membership_current(p_auth_subject uuid, p_app_user_id uuid, p_recruiter_id uuid DEFAULT NULL::uuid, p_team_id uuid DEFAULT NULL::uuid, p_search text DEFAULT NULL::text, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_search text;
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_total integer;
  v_memberships jsonb;
begin
  perform public.direct_entry_assert_catalog_operator(p_auth_subject, p_app_user_id);

  if p_search is not null and length(btrim(p_search)) > 256 then
    raise exception 'invalid membership search' using errcode = '22023';
  end if;
  v_search := nullif(btrim(coalesce(p_search, '')), '');
  if v_page < 1 or v_page > 1000 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;

  select count(*)::int into v_total
    from public.recruiter_team_memberships m
    join public.teams t on t.team_id = m.team_id
    join public.recruiters r on r.recruiter_id = m.recruiter_id
   where public.direct_entry__internal_recruiter_team_membership_effective(m.membership_id, public.direct_entry_authorization_date())
     and (p_recruiter_id is null or m.recruiter_id = p_recruiter_id)
     and (p_team_id is null or m.team_id = p_team_id)
     and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.code), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
     );

  select coalesce(jsonb_agg(entry.projection), '[]'::jsonb)
    into v_memberships
    from (
      select public.direct_entry_team_membership_projection(m, t.display_name, r.version)
               as projection
        from public.recruiter_team_memberships m
        join public.teams t on t.team_id = m.team_id
        join public.recruiters r on r.recruiter_id = m.recruiter_id
       where public.direct_entry__internal_recruiter_team_membership_effective(m.membership_id, public.direct_entry_authorization_date())
         and (p_recruiter_id is null or m.recruiter_id = p_recruiter_id)
         and (p_team_id is null or m.team_id = p_team_id)
         and (
           v_search is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.code), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
         )
       order by t.display_name, m.membership_id
       limit v_page_size offset (v_page - 1) * v_page_size
    ) entry;

  return jsonb_build_object(
    'authorization_date', public.direct_entry_authorization_date(),
    'page', v_page,
    'page_size', v_page_size,
    'total', v_total,
    'memberships', v_memberships
  );
end;
$function$
;
revoke all on function public.direct_entry_list_team_membership_current(p_auth_subject uuid, p_app_user_id uuid, p_recruiter_id uuid, p_team_id uuid, p_search text, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_team_membership_current(p_auth_subject uuid, p_app_user_id uuid, p_recruiter_id uuid, p_team_id uuid, p_search text, p_page integer, p_page_size integer) to service_role;

-- direct_entry_list_team_membership_history (7 args)
CREATE OR REPLACE FUNCTION public.direct_entry_list_team_membership_history(p_auth_subject uuid, p_app_user_id uuid, p_recruiter_id uuid DEFAULT NULL::uuid, p_team_id uuid DEFAULT NULL::uuid, p_search text DEFAULT NULL::text, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_search text;
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_total integer;
  v_memberships jsonb;
begin
  perform public.direct_entry_assert_catalog_operator(p_auth_subject, p_app_user_id);

  if p_search is not null and length(btrim(p_search)) > 256 then
    raise exception 'invalid membership search' using errcode = '22023';
  end if;
  v_search := nullif(btrim(coalesce(p_search, '')), '');
  if v_page < 1 or v_page > 1000 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;

  select count(*)::int into v_total
    from public.recruiter_team_memberships m
    join public.teams t on t.team_id = m.team_id
    join public.recruiters r on r.recruiter_id = m.recruiter_id
   where ((m.valid_to is not null and m.valid_to <= m.valid_from)
       or (m.valid_to is not null and m.valid_to <= public.direct_entry_authorization_date()))
     and (p_recruiter_id is null or m.recruiter_id = p_recruiter_id)
     and (p_team_id is null or m.team_id = p_team_id)
     and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.code), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
     );

  select coalesce(jsonb_agg(entry.projection), '[]'::jsonb)
    into v_memberships
    from (
      select public.direct_entry_team_membership_projection(m, t.display_name, r.version)
               as projection
        from public.recruiter_team_memberships m
        join public.teams t on t.team_id = m.team_id
        join public.recruiters r on r.recruiter_id = m.recruiter_id
       where ((m.valid_to is not null and m.valid_to <= m.valid_from)
       or (m.valid_to is not null and m.valid_to <= public.direct_entry_authorization_date()))
         and (p_recruiter_id is null or m.recruiter_id = p_recruiter_id)
         and (p_team_id is null or m.team_id = p_team_id)
         and (
           v_search is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.code), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
         )
       order by m.valid_from desc, m.membership_id
       limit v_page_size offset (v_page - 1) * v_page_size
    ) entry;

  return jsonb_build_object(
    'authorization_date', public.direct_entry_authorization_date(),
    'page', v_page,
    'page_size', v_page_size,
    'total', v_total,
    'memberships', v_memberships
  );
end;
$function$
;
revoke all on function public.direct_entry_list_team_membership_history(p_auth_subject uuid, p_app_user_id uuid, p_recruiter_id uuid, p_team_id uuid, p_search text, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_team_membership_history(p_auth_subject uuid, p_app_user_id uuid, p_recruiter_id uuid, p_team_id uuid, p_search text, p_page integer, p_page_size integer) to service_role;

-- direct_entry_list_team_membership_scheduled (7 args)
CREATE OR REPLACE FUNCTION public.direct_entry_list_team_membership_scheduled(p_auth_subject uuid, p_app_user_id uuid, p_recruiter_id uuid DEFAULT NULL::uuid, p_team_id uuid DEFAULT NULL::uuid, p_search text DEFAULT NULL::text, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_search text;
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_total integer;
  v_memberships jsonb;
begin
  perform public.direct_entry_assert_catalog_operator(p_auth_subject, p_app_user_id);

  if p_search is not null and length(btrim(p_search)) > 256 then
    raise exception 'invalid membership search' using errcode = '22023';
  end if;
  v_search := nullif(btrim(coalesce(p_search, '')), '');
  if v_page < 1 or v_page > 1000 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;

  select count(*)::int into v_total
    from public.recruiter_team_memberships m
    join public.teams t on t.team_id = m.team_id
    join public.recruiters r on r.recruiter_id = m.recruiter_id
   where (m.valid_from > public.direct_entry_authorization_date()
       and (m.valid_to is null or m.valid_to > m.valid_from))
     and (p_recruiter_id is null or m.recruiter_id = p_recruiter_id)
     and (p_team_id is null or m.team_id = p_team_id)
     and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.code), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
     );

  select coalesce(jsonb_agg(entry.projection), '[]'::jsonb)
    into v_memberships
    from (
      select public.direct_entry_team_membership_projection(m, t.display_name, r.version)
               as projection
        from public.recruiter_team_memberships m
        join public.teams t on t.team_id = m.team_id
        join public.recruiters r on r.recruiter_id = m.recruiter_id
       where (m.valid_from > public.direct_entry_authorization_date()
       and (m.valid_to is null or m.valid_to > m.valid_from))
         and (p_recruiter_id is null or m.recruiter_id = p_recruiter_id)
         and (p_team_id is null or m.team_id = p_team_id)
         and (
           v_search is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.code), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
         )
       order by m.valid_from, m.membership_id
       limit v_page_size offset (v_page - 1) * v_page_size
    ) entry;

  return jsonb_build_object(
    'authorization_date', public.direct_entry_authorization_date(),
    'page', v_page,
    'page_size', v_page_size,
    'total', v_total,
    'memberships', v_memberships
  );
end;
$function$
;
revoke all on function public.direct_entry_list_team_membership_scheduled(p_auth_subject uuid, p_app_user_id uuid, p_recruiter_id uuid, p_team_id uuid, p_search text, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_team_membership_scheduled(p_auth_subject uuid, p_app_user_id uuid, p_recruiter_id uuid, p_team_id uuid, p_search text, p_page integer, p_page_size integer) to service_role;

-- direct_entry_list_teams_admin (6 args)
CREATE OR REPLACE FUNCTION public.direct_entry_list_teams_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text DEFAULT NULL::text, p_include_inactive boolean DEFAULT true, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_search text;
  v_include_inactive boolean := coalesce(p_include_inactive, true);
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_total integer;
  v_teams jsonb;
begin
  perform public.direct_entry_assert_catalog_operator(p_auth_subject, p_app_user_id);

  if p_search is not null and length(btrim(p_search)) > 256 then
    raise exception 'invalid team search' using errcode = '22023';
  end if;
  v_search := nullif(btrim(coalesce(p_search, '')), '');
  if v_page < 1 or v_page > 1000 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;

  -- Reserved Vendor system team: never counted, never listed. The boundary is the
  -- canonical reserved code, not a hard-coded UUID, and no read path invokes the
  -- lazy system-vendor writer helper.
  select count(*)::int into v_total
    from public.teams t
   where t.code <> '__system_vendor__'
     and (v_include_inactive or t.active)
     and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.code), public.worker_identity_fold_vietnamese(v_search)) > 0
     );

  select coalesce(jsonb_agg(t.projection order by t.display_name, t.team_id), '[]'::jsonb)
    into v_teams
    from (
      select public.direct_entry_team_admin_projection(t, rev.revision_count) as projection,
             t.display_name,
             t.team_id
        from public.teams t
        left join lateral (
          select count(*)::int as revision_count
            from public.direct_entry_team_revisions r
           where r.team_id = t.team_id
        ) rev on true
       where t.code <> '__system_vendor__'
         and (v_include_inactive or t.active)
         and (
           v_search is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.code), public.worker_identity_fold_vietnamese(v_search)) > 0
         )
       order by t.display_name, t.team_id
       limit v_page_size offset (v_page - 1) * v_page_size
    ) t;

  return jsonb_build_object(
    'authorization_date', public.direct_entry_authorization_date(),
    'include_inactive', v_include_inactive,
    'search', v_search,
    'page', v_page,
    'page_size', v_page_size,
    'total', v_total,
    'teams', v_teams
  );
end;
$function$
;
revoke all on function public.direct_entry_list_teams_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_include_inactive boolean, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_teams_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_include_inactive boolean, p_page integer, p_page_size integer) to service_role;

-- direct_entry_list_vendors_admin (6 args)
CREATE OR REPLACE FUNCTION public.direct_entry_list_vendors_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text DEFAULT NULL::text, p_include_inactive boolean DEFAULT true, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_search text;
  v_include_inactive boolean := coalesce(p_include_inactive, true);
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_total integer;
  v_vendors jsonb;
begin
  begin
    perform public.direct_entry_assert_catalog_operator(p_auth_subject, p_app_user_id);
  exception when insufficient_privilege then
    perform public.direct_entry_assert_actor_external_account_provisioner(p_auth_subject, p_app_user_id);
  end;

  if p_search is not null and length(btrim(p_search)) > 256 then
    raise exception 'invalid vendor search' using errcode = '22023';
  end if;
  v_search := nullif(btrim(coalesce(p_search, '')), '');
  if v_page < 1 or v_page > 1000 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;

  select count(*)::int into v_total
    from public.vendors v
   where v.vendor_id <> '__system_vendor__'
     and (v_include_inactive or v.active)
     and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(v.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(v.vendor_id), public.worker_identity_fold_vietnamese(v_search)) > 0
     );

  select coalesce(jsonb_agg(t.projection order by t.display_name, t.vendor_id), '[]'::jsonb)
    into v_vendors
    from (
      select public.direct_entry_vendor_admin_projection(
               v, rev.revision_count,
               public.direct_entry_vendor_representation_recruiter(v.vendor_id)
             ) as projection,
             v.display_name,
             v.vendor_id
        from public.vendors v
        left join lateral (
          select count(*)::int as revision_count
            from public.direct_entry_vendor_revisions r
           where r.vendor_id = v.vendor_id
        ) rev on true
       where v.vendor_id <> '__system_vendor__'
         and (v_include_inactive or v.active)
         and (
           v_search is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(v.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(v.vendor_id), public.worker_identity_fold_vietnamese(v_search)) > 0
         )
       order by v.display_name, v.vendor_id
       limit v_page_size offset (v_page - 1) * v_page_size
    ) t;

  return jsonb_build_object(
    'authorization_date', public.direct_entry_authorization_date(),
    'include_inactive', v_include_inactive,
    'search', v_search,
    'page', v_page,
    'page_size', v_page_size,
    'total', v_total,
    'vendors', v_vendors
  );
end;
$function$
;
revoke all on function public.direct_entry_list_vendors_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_include_inactive boolean, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_list_vendors_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_include_inactive boolean, p_page integer, p_page_size integer) to service_role;

-- hr_bulletin_list_archive (11 args)
CREATE OR REPLACE FUNCTION public.hr_bulletin_list_archive(p_auth_subject uuid, p_app_user_id uuid, p_from_date date DEFAULT NULL::date, p_to_date date DEFAULT NULL::date, p_category text DEFAULT NULL::text, p_status text DEFAULT NULL::text, p_author text DEFAULT NULL::text, p_created_by uuid DEFAULT NULL::uuid, p_search text DEFAULT NULL::text, p_page integer DEFAULT 1, p_page_size integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_cutoff timestamptz;
  v_can_manage boolean;
  v_category text;
  v_status text;
  v_effective_status text;
  v_author text;
  v_author_like text;
  v_search text;
  v_search_like text;
  v_page integer;
  v_page_size integer;
  v_offset integer;
  v_total_count integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_authors jsonb := '[]'::jsonb;
begin
  v_cutoff := public.hr_bulletin__internal_assert_active_actor(p_auth_subject, p_app_user_id);
  v_can_manage := public.hr_bulletin__internal_has_manage_authority(p_app_user_id);

  if p_from_date is not null and p_to_date is not null and p_from_date > p_to_date then
    raise exception 'BULLETIN_DATE_RANGE_INVALID' using errcode = '22023';
  end if;

  v_category := upper(nullif(pg_catalog.btrim(p_category), ''));
  if v_category = 'ALL' then
    v_category := null;
  end if;
  if v_category is not null and v_category not in ('HR_NEWS', 'HOLIDAY_SCHEDULE', 'INTERNAL_POLICY', 'GENERAL') then
    raise exception 'BULLETIN_CATEGORY_INVALID' using errcode = '22023';
  end if;

  v_status := upper(nullif(pg_catalog.btrim(p_status), ''));
  if v_status is not null and v_status not in ('ALL', 'DRAFT', 'PUBLISHED', 'ARCHIVED') then
    raise exception 'BULLETIN_STATUS_INVALID' using errcode = '22023';
  end if;
  if not v_can_manage and v_status in ('DRAFT', 'ARCHIVED', 'ALL') then
    raise exception 'BULLETIN_FORBIDDEN' using errcode = '42501';
  end if;

  v_effective_status := case
    when not v_can_manage then 'PUBLISHED'
    when v_status = 'ALL' then null
    else v_status
  end;

  v_author := nullif(pg_catalog.btrim(p_author), '');
  if v_author is not null then
    v_author_like := '%' || pg_catalog.regexp_replace(v_author, '([%_\\])', '\\\1', 'g') || '%';
  end if;

  v_search := nullif(pg_catalog.btrim(p_search), '');
  if v_search is not null then
    v_search_like := '%' || pg_catalog.regexp_replace(v_search, '([%_\\])', '\\\1', 'g') || '%';
  end if;

  v_page := greatest(1, coalesce(p_page, 1));
  v_page_size := least(100, greatest(1, coalesce(p_page_size, 20)));
  v_offset := (v_page - 1) * v_page_size;

  select count(*)::integer
    into v_total_count
    from public.hr_bulletins b
    left join public.direct_entry_app_users u
      on u.app_user_id = b.created_by
   where (v_effective_status is null or b.status = v_effective_status)
     and (v_category is null or b.category = v_category)
     and (p_created_by is null or b.created_by = p_created_by)
     and (
       p_from_date is null
       or (coalesce(b.published_at, b.created_at) at time zone 'Asia/Ho_Chi_Minh')::date >= p_from_date
     )
     and (
       p_to_date is null
       or (coalesce(b.published_at, b.created_at) at time zone 'Asia/Ho_Chi_Minh')::date <= p_to_date
     )
     and (
       v_author is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(b.author_display), public.worker_identity_fold_vietnamese(v_author)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(u.display_name, '')), public.worker_identity_fold_vietnamese(v_author)) > 0
     )
     and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(b.title), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(b.summary), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(b.author_display), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(b.content_sections::text), public.worker_identity_fold_vietnamese(v_search)) > 0
     );

  select coalesce(
    pg_catalog.jsonb_agg(
      public.hr_bulletin__internal_format_item(paged.bulletin_id, p_app_user_id, v_cutoff, v_can_manage)
      order by paged.ord
    ),
    '[]'::jsonb
  )
    into v_items
    from (
      select b.bulletin_id, row_number() over (
        order by b.is_pinned desc, coalesce(b.published_at, b.created_at) desc, b.updated_at desc, b.bulletin_id desc
      ) as ord
        from public.hr_bulletins b
        left join public.direct_entry_app_users u
          on u.app_user_id = b.created_by
       where (v_effective_status is null or b.status = v_effective_status)
         and (v_category is null or b.category = v_category)
         and (p_created_by is null or b.created_by = p_created_by)
         and (
           p_from_date is null
           or (coalesce(b.published_at, b.created_at) at time zone 'Asia/Ho_Chi_Minh')::date >= p_from_date
         )
         and (
           p_to_date is null
           or (coalesce(b.published_at, b.created_at) at time zone 'Asia/Ho_Chi_Minh')::date <= p_to_date
         )
         and (
           v_author is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(b.author_display), public.worker_identity_fold_vietnamese(v_author)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(u.display_name, '')), public.worker_identity_fold_vietnamese(v_author)) > 0
         )
         and (
           v_search is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(b.title), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(b.summary), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(b.author_display), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(b.content_sections::text), public.worker_identity_fold_vietnamese(v_search)) > 0
         )
       order by b.is_pinned desc, coalesce(b.published_at, b.created_at) desc, b.updated_at desc, b.bulletin_id desc
       limit v_page_size offset v_offset
    ) paged;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'app_user_id', a.app_user_id,
        'display_name', a.display_name
      )
      order by a.display_name asc, a.app_user_id asc
    ),
    '[]'::jsonb
  )
    into v_authors
    from (
      select distinct u.app_user_id, u.display_name
        from public.hr_bulletins b
        join public.direct_entry_app_users u
          on u.app_user_id = b.created_by
       where v_can_manage or b.status = 'PUBLISHED'
    ) a;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'total_count', v_total_count,
    'page', v_page,
    'page_size', v_page_size,
    'unread_count', public.hr_bulletin__internal_count_unread(p_app_user_id, v_cutoff),
    'can_manage', v_can_manage,
    'authors', v_authors
  );
end;
$function$
;
revoke all on function public.hr_bulletin_list_archive(p_auth_subject uuid, p_app_user_id uuid, p_from_date date, p_to_date date, p_category text, p_status text, p_author text, p_created_by uuid, p_search text, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.hr_bulletin_list_archive(p_auth_subject uuid, p_app_user_id uuid, p_from_date date, p_to_date date, p_category text, p_status text, p_author text, p_created_by uuid, p_search text, p_page integer, p_page_size integer) to service_role;

-- leave_management__internal_normalize_search (1 args)
CREATE OR REPLACE FUNCTION public.leave_management__internal_normalize_search(p_text text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  select public.worker_identity_fold_vietnamese(p_text);
$function$;
revoke all on function public.leave_management__internal_normalize_search(p_text text) from public, anon, authenticated, service_role;

-- leave_management_get_admin_overview (6 args)
CREATE OR REPLACE FUNCTION public.leave_management_get_admin_overview(p_actor_auth_subject uuid, p_actor_app_user_id uuid, p_search text, p_limit integer, p_offset integer, p_account_status text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today date := public.leave_management__internal_business_date();
  v_year integer := pg_catalog.date_part('year', v_today)::integer;
  v_auth jsonb;
  v_search text := nullif(public.worker_identity_fold_vietnamese(p_search), '');
  v_account_status text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_account_status, '')));
  v_limit integer := greatest(1, least(coalesce(p_limit, 100), 300));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_policy public.leave_policy_configs%rowtype;
  v_carry_over_expiry date;
  v_dept_approvers jsonb := '[]'::jsonb;
  v_module_grants jsonb := '[]'::jsonb;
  v_employees jsonb := '[]'::jsonb;
  v_total_employees integer := 0;
begin
  v_auth := public.leave_management__internal_resolve_authority(p_actor_auth_subject, p_actor_app_user_id);
  if not coalesce((v_auth->>'can_manage_config')::boolean, false) then
    raise exception 'LEAVE_ADMIN_FORBIDDEN'
      using errcode = '42501';
  end if;

  if v_account_status not in ('ACTIVE', 'INACTIVE', 'ALL') then
    raise exception 'LEAVE_FILTER_INVALID'
      using errcode = '22023';
  end if;

  select c.*
    into v_policy
    from public.leave_policy_configs c
   where c.config_key = 'default';

  v_carry_over_expiry := public.leave_management__internal_resolve_carry_over_expiry_date(
    v_year,
    v_policy.carry_over_expiry_month,
    v_policy.carry_over_expiry_day
  );

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'approver_assignment_id', head_row.head_assignment_id,
               'unit_kind', coalesce(head_row.system_key, 'UNCLASSIFIED'),
               'department_id', head_row.department_id,
               'department_code', head_row.code,
               'department_name', head_row.name,
               'department_system_key', head_row.system_key,
               'approver_app_user_id', head_row.approver_app_user_id,
               'approver', public.leave_management__internal_account_summary(head_row.approver_app_user_id),
               'valid_from', (head_row.started_at at time zone 'Asia/Ho_Chi_Minh')::date,
               'valid_to', null,
               'is_current', true,
               'reason', head_row.reason,
               'row_version', head_row.dept_version
             )
             order by coalesce(head_row.system_key, 'UNCLASSIFIED') asc,
                      pg_catalog.lower(head_row.name) asc,
                      head_row.department_id asc
           ),
           '[]'::jsonb
         )
    into v_dept_approvers
    from (
      select d.department_id,
             d.code,
             d.name,
             d.system_key,
             d.version as dept_version,
             dh.head_assignment_id,
             dh.started_at,
             dh.reason,
             public.leave_management__internal_resolve_department_head_user(d.department_id, v_now) as approver_app_user_id
        from public.organization_departments d
        join lateral (
          select h.head_assignment_id,
                 h.started_at,
                 h.reason
            from public.organization_department_heads h
           where h.department_id = d.department_id
             and h.started_at <= v_now
             and (h.ended_at is null or (h.ended_at > h.started_at and v_now < h.ended_at))
           order by h.started_at desc, h.head_assignment_id desc
           limit 1
        ) dh on true
       where d.is_active = true
         and coalesce(d.system_key, '') not in ('RECRUITMENT', 'MANAGEMENT_BOD')
    ) head_row
   where head_row.approver_app_user_id is not null;

  -- D4 cutover: project active group-managed Leave module roles (read-only in Leave admin overview)
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'grant_id', m.membership_id,
               'app_user_id', m.app_user_id,
               'account', public.leave_management__internal_account_summary(m.app_user_id),
               'role_code', mr.role_code,
               'valid_from', (m.started_at at time zone 'Asia/Ho_Chi_Minh')::date,
               'valid_to', null,
               'is_current', true,
               'reason', 'Qua nhóm quyền: ' || grp.name,
               'row_version', grp.version
             )
             order by mr.role_code asc, m.created_at desc, m.membership_id asc
           ),
           '[]'::jsonb
         )
    into v_module_grants
    from public.authz_user_group_members m
    join public.direct_entry_app_users u
      on u.app_user_id = m.app_user_id
     and u.enabled = true
    join public.authz_user_groups grp
      on grp.group_id = m.group_id
     and grp.active = true
     and grp.team_id is null
     and grp.is_system_admin = false
    join public.organization_departments dept
      on dept.department_id = grp.department_id
     and dept.is_active = true
    join public.authz_user_group_module_roles mr
      on mr.group_id = grp.group_id
     and mr.ended_at is null
     and mr.started_at <= v_now
     and mr.module_code = 'leave'
   where m.ended_at is null
     and m.started_at <= v_now;

  select count(*)::integer
    into v_total_employees
    from public.direct_entry_app_users u
    left join lateral (
      select op.full_name, op.employee_code
        from public.organization_account_person_links ol
        join public.organization_persons op on op.person_id = ol.person_id
       where ol.app_user_id = u.app_user_id
         and ol.started_at <= v_now
         and (ol.ended_at is null or (ol.ended_at > ol.started_at and v_now < ol.ended_at))
       order by ol.started_at desc, ol.link_id desc
       limit 1
    ) org_p on true
    left join lateral (
      select r.display_name, r.personnel_code
        from public.direct_entry_app_user_recruiter_links l
        join public.recruiters r on r.recruiter_id = l.recruiter_id
       where l.app_user_id = u.app_user_id
         and l.verified = true
         and l.is_current = true
       order by l.valid_from desc, l.link_id desc
       limit 1
    ) linked on true
   where (
     v_account_status = 'ALL'
     or (v_account_status = 'ACTIVE' and u.enabled = true)
     or (v_account_status = 'INACTIVE' and u.enabled = false)
   )
     and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(org_p.full_name, linked.display_name, u.display_name, '')), v_search) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(org_p.employee_code, linked.personnel_code, '')), v_search) > 0
     );

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'account', public.leave_management__internal_account_summary(sub.app_user_id),
               'profile', case
                 when sub.profile_found then
                   pg_catalog.jsonb_build_object(
                     'app_user_id', sub.app_user_id,
                     'employment_status', sub.employment_status,
                     'unit_kind', sub.unit_kind,
                     'work_start_date', sub.work_start_date,
                     'official_effective_date', sub.official_effective_date,
                     'next_seniority_effective_date', sub.next_seniority_effective_date,
                     'next_seniority_units', sub.next_seniority_units,
                     'notes', sub.notes,
                     'row_version', sub.row_version
                   )
                 else
                   pg_catalog.jsonb_build_object(
                     'app_user_id', sub.app_user_id,
                     'employment_status', 'UNCONFIGURED',
                     'unit_kind', sub.unit_kind,
                     'work_start_date', null,
                     'official_effective_date', null,
                     'next_seniority_effective_date', null,
                     'next_seniority_units', 0,
                     'notes', null,
                     'row_version', 0
                   )
               end,
               'org_department', sub.org_department,
               'routing', public.leave_management__internal_resolve_routing(sub.app_user_id, v_today),
               'balance', public.leave_management__internal_compute_balance_summary(sub.app_user_id, v_year, v_today)
             )
             order by sub.sort_name asc, sub.app_user_id asc
           ),
           '[]'::jsonb
         )
    into v_employees
    from (
      select u.app_user_id,
             coalesce(org_p.full_name, linked.display_name, u.display_name) as sort_name,
             (p.app_user_id is not null) as profile_found,
             coalesce(p.employment_status, 'UNCONFIGURED') as employment_status,
             case
               when coalesce(org_p.has_active_person_link, false) then coalesce(org_p.department_system_key, 'UNCLASSIFIED')
               else 'UNCLASSIFIED'
             end as unit_kind,
             pg_catalog.jsonb_build_object(
               'has_active_person_link', coalesce(org_p.has_active_person_link, false),
               'person_status', org_p.person_status,
               'department_id', org_p.department_id,
               'department_code', org_p.department_code,
               'department_name', org_p.department_name,
               'department_system_key', org_p.department_system_key
             ) as org_department,
             p.work_start_date,
             p.official_effective_date,
             p.next_seniority_effective_date,
             coalesce(p.next_seniority_units, 0) as next_seniority_units,
             p.notes,
             coalesce(p.row_version, 0) as row_version
        from public.direct_entry_app_users u
        left join public.leave_employee_profiles p
          on p.app_user_id = u.app_user_id
        left join lateral (
          select *
            from public.leave_management__internal_resolve_person_department(u.app_user_id, v_now)
        ) org_p on true
        left join lateral (
          select r.display_name, r.personnel_code
            from public.direct_entry_app_user_recruiter_links l
            join public.recruiters r on r.recruiter_id = l.recruiter_id
           where l.app_user_id = u.app_user_id
             and l.verified = true
             and l.is_current = true
           order by l.valid_from desc, l.link_id desc
           limit 1
        ) linked on true
       where (
         v_account_status = 'ALL'
         or (v_account_status = 'ACTIVE' and u.enabled = true)
         or (v_account_status = 'INACTIVE' and u.enabled = false)
       )
         and (
           v_search is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(org_p.full_name, linked.display_name, u.display_name, '')), v_search) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(org_p.employee_code, linked.personnel_code, '')), v_search) > 0
         )
       order by coalesce(org_p.full_name, linked.display_name, u.display_name) asc, u.app_user_id asc
       limit v_limit
      offset v_offset
    ) sub;

  return pg_catalog.jsonb_build_object(
    'as_of_date', v_today,
    'leave_year', v_year,
    'authority', v_auth,
    'policy', pg_catalog.jsonb_build_object(
      'annual_base_units', v_policy.annual_base_units,
      'monthly_accrual_units', v_policy.monthly_accrual_units,
      'default_seniority_years', v_policy.default_seniority_years,
      'default_seniority_step_units', v_policy.default_seniority_step_units,
      'carry_over_expiry_month', v_policy.carry_over_expiry_month,
      'carry_over_expiry_day', v_policy.carry_over_expiry_day,
      'carry_over_expires_after_date', v_carry_over_expiry,
      'row_version', v_policy.row_version
    ),
    'department_approvers', v_dept_approvers,
    'module_grants', v_module_grants,
    'total_employees', v_total_employees,
    'account_status', v_account_status,
    'limit', v_limit,
    'offset', v_offset,
    'employees', v_employees
  );
end;
$function$
;
revoke all on function public.leave_management_get_admin_overview(p_actor_auth_subject uuid, p_actor_app_user_id uuid, p_search text, p_limit integer, p_offset integer, p_account_status text) from public, anon, authenticated, service_role;
grant execute on function public.leave_management_get_admin_overview(p_actor_auth_subject uuid, p_actor_app_user_id uuid, p_search text, p_limit integer, p_offset integer, p_account_status text) to service_role;

-- leave_management_monthly_report (7 args)
CREATE OR REPLACE FUNCTION public.leave_management_monthly_report(p_actor_auth_subject uuid, p_actor_app_user_id uuid, p_year_month text, p_unit_kind_filter text DEFAULT NULL::text, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 200, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today date := public.leave_management__internal_business_date();
  v_auth jsonb;
  v_ym text := pg_catalog.btrim(coalesce(p_year_month, pg_catalog.to_char(v_today, 'YYYY-MM')));
  v_unit_filter text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_unit_kind_filter, ''))), '');
  v_search text := nullif(public.worker_identity_fold_vietnamese(p_search), '');
  v_limit integer := greatest(1, least(coalesce(p_limit, 200), 500));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_month_start date;
  v_month_end date;
  v_year integer;
  v_month integer;
  v_sync_as_of date;
  v_page_user_ids uuid[] := array[]::uuid[];
  v_emp record;
  v_rows jsonb := '[]'::jsonb;
  v_total integer := 0;
begin
  v_auth := public.leave_management__internal_resolve_authority(p_actor_auth_subject, p_actor_app_user_id);
  if not coalesce((v_auth->>'can_view_monthly_report')::boolean, false) then
    raise exception 'LEAVE_REPORT_FORBIDDEN'
      using errcode = '42501';
  end if;

  if v_ym !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception 'LEAVE_REPORT_YEAR_MONTH_INVALID'
      using errcode = '22023';
  end if;

  if v_unit_filter is not null
     and v_unit_filter not in ('ALL', 'UNCLASSIFIED', 'RECRUITMENT', 'MARKETING', 'IT', 'ACCOUNTING', 'MANAGEMENT_BOD') then
    raise exception 'LEAVE_FILTER_INVALID'
      using errcode = '22023';
  end if;

  v_month_start := (v_ym || '-01')::date;
  v_month_end := (v_month_start + interval '1 month - 1 day')::date;
  v_year := pg_catalog.date_part('year', v_month_start)::integer;
  v_month := pg_catalog.date_part('month', v_month_start)::integer;
  v_sync_as_of := least(v_today, v_month_end);

  select count(*)::integer
    into v_total
    from public.direct_entry_app_users u
    left join lateral (
      select *
        from public.leave_management__internal_resolve_person_department(u.app_user_id, v_now)
    ) org_p on true
    left join lateral (
      select r.display_name, r.personnel_code
        from public.direct_entry_app_user_recruiter_links l
        join public.recruiters r on r.recruiter_id = l.recruiter_id
       where l.app_user_id = u.app_user_id
         and l.verified = true
         and l.is_current = true
       order by l.valid_from desc, l.link_id desc
       limit 1
    ) linked on true
   where (
       v_unit_filter is null
       or v_unit_filter = 'ALL'
       or (
         case
           when coalesce(org_p.has_active_person_link, false) then coalesce(org_p.department_system_key, 'UNCLASSIFIED')
           else 'UNCLASSIFIED'
         end
       ) = v_unit_filter
     )
     and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(org_p.full_name, linked.display_name, u.display_name, '')), v_search) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(org_p.employee_code, linked.personnel_code, '')), v_search) > 0
     );

  select coalesce(pg_catalog.array_agg(paged.app_user_id order by paged.sort_name asc, paged.app_user_id asc), array[]::uuid[])
    into v_page_user_ids
    from (
      select u.app_user_id,
             coalesce(org_p.full_name, linked.display_name, u.display_name) as sort_name
        from public.direct_entry_app_users u
        left join lateral (
          select *
            from public.leave_management__internal_resolve_person_department(u.app_user_id, v_now)
        ) org_p on true
        left join lateral (
          select r.display_name, r.personnel_code
            from public.direct_entry_app_user_recruiter_links l
            join public.recruiters r on r.recruiter_id = l.recruiter_id
           where l.app_user_id = u.app_user_id
             and l.verified = true
             and l.is_current = true
           order by l.valid_from desc, l.link_id desc
           limit 1
        ) linked on true
       where (
           v_unit_filter is null
           or v_unit_filter = 'ALL'
           or (
             case
               when coalesce(org_p.has_active_person_link, false) then coalesce(org_p.department_system_key, 'UNCLASSIFIED')
               else 'UNCLASSIFIED'
             end
           ) = v_unit_filter
         )
         and (
           v_search is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(org_p.full_name, linked.display_name, u.display_name, '')), v_search) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(org_p.employee_code, linked.personnel_code, '')), v_search) > 0
         )
       order by coalesce(org_p.full_name, linked.display_name, u.display_name) asc, u.app_user_id asc
       limit v_limit
      offset v_offset
    ) paged;

  for v_emp in
    select u.app_user_id
      from public.direct_entry_app_users u
      left join public.leave_employee_profiles p on p.app_user_id = u.app_user_id
     where u.app_user_id = any(v_page_user_ids)
       and (
         (
           p.app_user_id is not null
           and p.employment_status = 'OFFICIAL'
           and p.work_start_date is not null
         )
         or exists (
           select 1
             from public.leave_lots l
            where l.app_user_id = u.app_user_id
         )
       )
     order by u.app_user_id asc
  loop
    perform public.leave_management__internal_sync_employee_accruals(v_emp.app_user_id, v_sync_as_of);
  end loop;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'app_user_id', sub.app_user_id,
               'account', sub.account,
               'routing', sub.routing,
               'org_department', sub.org_department,
               'employment_status', sub.employment_status,
               'unit_kind', sub.unit_kind,
               'work_start_date', sub.work_start_date,
               'official_effective_date', sub.official_effective_date,
               'attendance_day_count', sub.attendance_day_count,
               'attendance_dates', sub.attendance_dates,
               'attendance_days', sub.attendance_days,
               'leave_days', sub.leave_days,
               'pending_leave_days', sub.pending_leave_days,
               'month_annual_leave_units', sub.month_annual_leave_units,
               'month_bereavement_leave_units', sub.month_bereavement_leave_units,
               'month_marriage_leave_units', sub.month_marriage_leave_units,
               'month_sick_leave_units', sub.month_sick_leave_units,
               'month_unpaid_leave_units', sub.month_unpaid_leave_units,
               'month_total_approved_leave_units', sub.month_total_approved_leave_units,
               'month_pending_units', sub.month_pending_units,
               'month_approved_request_count', sub.month_approved_request_count,
               'balance', sub.balance
             )
             order by sub.sort_name asc, sub.app_user_id asc
           ),
           '[]'::jsonb
         )
    into v_rows
    from (
      select u.app_user_id,
             coalesce(org_p.full_name, linked.display_name, u.display_name) as sort_name,
             public.leave_management__internal_account_summary(u.app_user_id) as account,
             public.leave_management__internal_resolve_routing(u.app_user_id, v_sync_as_of) as routing,
             pg_catalog.jsonb_build_object(
               'has_active_person_link', coalesce(org_p.has_active_person_link, false),
               'person_status', org_p.person_status,
               'department_id', org_p.department_id,
               'department_code', org_p.department_code,
               'department_name', org_p.department_name,
               'department_system_key', org_p.department_system_key
             ) as org_department,
             coalesce(p.employment_status, 'UNCONFIGURED') as employment_status,
             case
               when coalesce(org_p.has_active_person_link, false) then coalesce(org_p.department_system_key, 'UNCLASSIFIED')
               else 'UNCLASSIFIED'
             end as unit_kind,
             p.work_start_date,
             p.official_effective_date,
             coalesce(att.attendance_day_count, 0)::integer as attendance_day_count,
             coalesce(att.attendance_dates, '[]'::jsonb) as attendance_dates,
             coalesce(att.attendance_days, '[]'::jsonb) as attendance_days,
             coalesce(m.leave_days, '[]'::jsonb) as leave_days,
             coalesce(m.pending_leave_days, '[]'::jsonb) as pending_leave_days,
             coalesce(m.annual_units, 0)::integer as month_annual_leave_units,
             coalesce(m.bereavement_units, 0)::integer as month_bereavement_leave_units,
             coalesce(m.marriage_units, 0)::integer as month_marriage_leave_units,
             coalesce(m.sick_units, 0)::integer as month_sick_leave_units,
             coalesce(m.unpaid_units, 0)::integer as month_unpaid_leave_units,
             coalesce(m.total_approved_units, 0)::integer as month_total_approved_leave_units,
             coalesce(m.pending_units, 0)::integer as month_pending_units,
             coalesce(m.approved_request_count, 0)::integer as month_approved_request_count,
             public.leave_management__internal_compute_balance_summary(u.app_user_id, v_year, v_sync_as_of) as balance
        from public.direct_entry_app_users u
        left join public.leave_employee_profiles p on p.app_user_id = u.app_user_id
        left join lateral (
          select *
            from public.leave_management__internal_resolve_person_department(u.app_user_id, v_now)
        ) org_p on true
        left join lateral (
          select r.display_name, r.personnel_code
            from public.direct_entry_app_user_recruiter_links l
            join public.recruiters r on r.recruiter_id = l.recruiter_id
           where l.app_user_id = u.app_user_id
             and l.verified = true
             and l.is_current = true
           order by l.valid_from desc, l.link_id desc
           limit 1
        ) linked on true
        left join lateral (
          select count(*)::integer as attendance_day_count,
                 coalesce(
                   pg_catalog.jsonb_agg(day_row.business_date order by day_row.business_date asc),
                   '[]'::jsonb
                 ) as attendance_dates,
                 coalesce(
                   pg_catalog.jsonb_agg(
                     pg_catalog.jsonb_build_object(
                       'business_date', day_row.business_date,
                       'checkin_count', day_row.checkin_count,
                       'first_captured_at', day_row.first_captured_at,
                       'last_captured_at', day_row.last_captured_at
                     )
                     order by day_row.business_date asc
                   ),
                   '[]'::jsonb
                 ) as attendance_days
            from (
              select ac.business_date,
                     count(*)::integer as checkin_count,
                     min(ac.captured_at) as first_captured_at,
                     max(ac.captured_at) as last_captured_at
                from public.attendance_checkins ac
               where ac.app_user_id = u.app_user_id
                 and ac.business_date between v_month_start and v_month_end
               group by ac.business_date
            ) day_row
        ) att on true
        left join lateral (
          select coalesce(
                   sum(d.half_day_units)
                     filter (where req.status = 'APPROVED' and d.leave_type = 'ANNUAL'),
                   0
                 ) as annual_units,
                 coalesce(
                   sum(d.half_day_units)
                     filter (where req.status = 'APPROVED' and d.leave_type = 'BEREAVEMENT'),
                   0
                 ) as bereavement_units,
                 coalesce(
                   sum(d.half_day_units)
                     filter (where req.status = 'APPROVED' and d.leave_type = 'MARRIAGE'),
                   0
                 ) as marriage_units,
                 coalesce(
                   sum(d.half_day_units)
                     filter (where req.status = 'APPROVED' and d.leave_type = 'SICK'),
                   0
                 ) as sick_units,
                 coalesce(
                   sum(d.half_day_units)
                     filter (where req.status = 'APPROVED' and d.leave_type = 'UNPAID'),
                   0
                 ) as unpaid_units,
                 coalesce(
                   sum(d.half_day_units)
                     filter (where req.status = 'APPROVED'),
                   0
                 ) as total_approved_units,
                 coalesce(
                   sum(d.half_day_units)
                     filter (where req.status = 'PENDING'),
                   0
                 ) as pending_units,
                 count(distinct req.request_id)
                   filter (where req.status = 'APPROVED') as approved_request_count,
                 coalesce(
                   pg_catalog.jsonb_agg(
                     pg_catalog.jsonb_build_object(
                       'request_id', req.request_id,
                       'request_day_id', d.request_day_id,
                       'leave_date', d.leave_date,
                       'session_code', d.session_code,
                       'leave_type', d.leave_type,
                       'half_day_units', d.half_day_units
                     )
                     order by d.leave_date asc,
                              case d.session_code when 'FULL' then 1 when 'AM' then 2 else 3 end asc,
                              d.request_day_id asc
                   ) filter (where req.status = 'APPROVED'),
                   '[]'::jsonb
                 ) as leave_days,
                 coalesce(
                   pg_catalog.jsonb_agg(
                     pg_catalog.jsonb_build_object(
                       'request_id', req.request_id,
                       'request_day_id', d.request_day_id,
                       'leave_date', d.leave_date,
                       'session_code', d.session_code,
                       'leave_type', d.leave_type,
                       'half_day_units', d.half_day_units
                     )
                     order by d.leave_date asc,
                              case d.session_code when 'FULL' then 1 when 'AM' then 2 else 3 end asc,
                              d.request_day_id asc
                   ) filter (where req.status = 'PENDING'),
                   '[]'::jsonb
                 ) as pending_leave_days
            from public.leave_request_days d
            join public.leave_requests req on req.request_id = d.request_id
           where d.app_user_id = u.app_user_id
             and d.leave_date between v_month_start and v_month_end
        ) m on true
       where u.app_user_id = any(v_page_user_ids)
    ) sub;

  return pg_catalog.jsonb_build_object(
    'year_month', v_ym,
    'leave_year', v_year,
    'month', v_month,
    'as_of_date', v_sync_as_of,
    'unit_kind_filter', coalesce(v_unit_filter, 'ALL'),
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'rows', v_rows
  );
end;
$function$
;
revoke all on function public.leave_management_monthly_report(p_actor_auth_subject uuid, p_actor_app_user_id uuid, p_year_month text, p_unit_kind_filter text, p_search text, p_limit integer, p_offset integer) from public, anon, authenticated, service_role;
grant execute on function public.leave_management_monthly_report(p_actor_auth_subject uuid, p_actor_app_user_id uuid, p_year_month text, p_unit_kind_filter text, p_search text, p_limit integer, p_offset integer) to service_role;

-- org_department_list_accounting_candidates_admin (5 args)
CREATE OR REPLACE FUNCTION public.org_department_list_accounting_candidates_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text DEFAULT NULL::text, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_today date;
  v_dept public.organization_departments%rowtype;
  v_search text;
  v_offset integer;
  v_total integer;
  v_candidates jsonb;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);

  if p_page is null or p_page < 1 or p_page > 1000
     or p_page_size is null or p_page_size < 1 or p_page_size > 100 then
    raise exception 'DEPARTMENT_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if p_search is not null then
    v_search := pg_catalog.btrim(p_search);
    if v_search = ''
       or pg_catalog.length(v_search) > 120
       or v_search ~ '[\x00-\x1F\x7F]' then
      raise exception 'DEPARTMENT_SEARCH_INVALID'
        using errcode = '22023';
    end if;
  else
    v_search := null;
  end if;

  v_today := public.direct_entry_authorization_date();
  v_offset := (p_page - 1) * p_page_size;

  select d.*
    into v_dept
    from public.organization_departments d
   where d.system_key = 'ACCOUNTING';

  if not found then
    raise exception 'DEPARTMENT_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  with candidate_pool as (
    select u.app_user_id as account_ref,
           coalesce(linked.display_name, u.display_name) as display_name,
           pg_catalog.lower(
             nullif(
               pg_catalog.split_part(coalesce(pg_catalog.to_jsonb(au)->>'email', ''), '@', 1),
               ''
             )
           ) as login_id,
           linked.personnel_code as personnel_code,
           u.enabled as account_enabled,
           (open_m.membership_id is not null and open_m.valid_from <= v_today) as has_active_membership,
           open_m.membership_id as open_membership_id,
           coalesce(pv.max_version, 0) as pair_version
      from public.direct_entry_app_users u
      join auth.users au
        on au.id = u.auth_subject
      left join lateral (
        select r.display_name, r.personnel_code
          from public.direct_entry_app_user_recruiter_links l
          join public.recruiters r on r.recruiter_id = l.recruiter_id
         where l.app_user_id = u.app_user_id
           and l.verified = true
           and l.is_current = true
         order by l.valid_from desc, l.link_id desc
         limit 1
      ) linked on true
      left join lateral (
        select m.membership_id, m.valid_from
          from public.organization_department_memberships m
         where m.department_id = v_dept.department_id
           and m.app_user_id = u.app_user_id
           and m.valid_to is null
         limit 1
      ) open_m on true
      left join lateral (
        select max(m2.version)::integer as max_version
          from public.organization_department_memberships m2
         where m2.department_id = v_dept.department_id
           and m2.app_user_id = u.app_user_id
      ) pv on true
     where u.enabled = true
       and (
         v_search is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(linked.display_name, u.display_name)), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(
              pg_catalog.split_part(coalesce(pg_catalog.to_jsonb(au)->>'email', ''), '@', 1),
              ''
      )), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(linked.personnel_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
       )
  )
  select (select count(*)::integer from candidate_pool),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'account_ref', c.account_ref,
                        'display_name', c.display_name,
                        'login_id', c.login_id,
                        'personnel_code', c.personnel_code,
                        'account_enabled', c.account_enabled,
                        'has_active_membership', c.has_active_membership,
                        'open_membership_id', c.open_membership_id,
                        'pair_version', c.pair_version
                      )
                      order by
                        pg_catalog.lower(c.display_name) asc,
                        coalesce(c.login_id, '') asc,
                        c.account_ref asc
                    )
               from (
                 select cp.*
                   from candidate_pool cp
                  order by
                    pg_catalog.lower(cp.display_name) asc,
                    coalesce(cp.login_id, '') asc,
                    cp.account_ref asc
                  limit p_page_size offset v_offset
               ) c
           ),
           '[]'::jsonb
         )
    into v_total, v_candidates;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_today::text,
    'department_id', v_dept.department_id,
    'search', v_search,
    'page', p_page,
    'page_size', p_page_size,
    'total', coalesce(v_total, 0),
    'has_more', (v_offset + p_page_size) < coalesce(v_total, 0),
    'candidates', v_candidates
  );
end;
$function$
;
revoke all on function public.org_department_list_accounting_candidates_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.org_department_list_accounting_candidates_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_page integer, p_page_size integer) to service_role;

-- org_department_list_accounting_memberships_admin (6 args)
CREATE OR REPLACE FUNCTION public.org_department_list_accounting_memberships_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text DEFAULT NULL::text, p_include_history boolean DEFAULT false, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_today date;
  v_dept public.organization_departments%rowtype;
  v_search text;
  v_offset integer;
  v_total integer;
  v_memberships jsonb;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);

  if p_include_history is null
     or p_page is null or p_page < 1 or p_page > 1000
     or p_page_size is null or p_page_size < 1 or p_page_size > 100 then
    raise exception 'DEPARTMENT_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if p_search is not null then
    v_search := pg_catalog.btrim(p_search);
    if v_search = ''
       or pg_catalog.length(v_search) > 120
       or v_search ~ '[\x00-\x1F\x7F]' then
      raise exception 'DEPARTMENT_SEARCH_INVALID'
        using errcode = '22023';
    end if;
  else
    v_search := null;
  end if;

  v_today := public.direct_entry_authorization_date();
  v_offset := (p_page - 1) * p_page_size;

  select d.*
    into v_dept
    from public.organization_departments d
   where d.system_key = 'ACCOUNTING';

  if not found then
    raise exception 'DEPARTMENT_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  with enriched as (
    select m as membership_row,
           m.membership_id,
           m.valid_from,
           m.valid_to,
           coalesce(pv.max_version, m.version) as pair_version,
           coalesce(linked.display_name, u.display_name) as resolved_name,
           pg_catalog.lower(
             nullif(
               pg_catalog.split_part(coalesce(pg_catalog.to_jsonb(au)->>'email', ''), '@', 1),
               ''
             )
           ) as resolved_login,
           linked.personnel_code as resolved_code,
           case
             when m.valid_to is not null and (m.valid_to = m.valid_from or v_today >= m.valid_to) then 3
             when m.valid_from > v_today then 2
             else 1
           end as state_rank
      from public.organization_department_memberships m
      join public.direct_entry_app_users u
        on u.app_user_id = m.app_user_id
      join auth.users au
        on au.id = u.auth_subject
      left join lateral (
        select r.display_name, r.personnel_code
          from public.direct_entry_app_user_recruiter_links l
          join public.recruiters r on r.recruiter_id = l.recruiter_id
         where l.app_user_id = u.app_user_id
           and l.verified = true
           and l.is_current = true
         order by l.valid_from desc, l.link_id desc
         limit 1
      ) linked on true
      left join lateral (
        select max(m2.version)::integer as max_version
          from public.organization_department_memberships m2
         where m2.department_id = m.department_id
           and m2.app_user_id = m.app_user_id
      ) pv on true
     where m.department_id = v_dept.department_id
       and (
         p_include_history
         or (
           (m.valid_to is null or v_today < m.valid_to)
           and (m.valid_to is null or m.valid_to > m.valid_from)
         )
       )
       and (
         v_search is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(linked.display_name, u.display_name)), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(
              pg_catalog.split_part(coalesce(pg_catalog.to_jsonb(au)->>'email', ''), '@', 1),
              ''
      )), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(linked.personnel_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
       )
  )
  select (select count(*)::integer from enriched),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      public.org_department__internal_membership_projection(
                        page_row.membership_row,
                        page_row.pair_version,
                        v_today
                      )
                      order by
                        page_row.state_rank asc,
                        page_row.valid_from desc,
                        pg_catalog.lower(page_row.resolved_name) asc,
                        page_row.membership_id desc
                    )
               from (
                 select e.*
                   from enriched e
                  order by
                    e.state_rank asc,
                    e.valid_from desc,
                    pg_catalog.lower(e.resolved_name) asc,
                    e.membership_id desc
                  limit p_page_size offset v_offset
               ) page_row
           ),
           '[]'::jsonb
         )
    into v_total, v_memberships;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_today::text,
    'department_id', v_dept.department_id,
    'include_history', p_include_history,
    'search', v_search,
    'page', p_page,
    'page_size', p_page_size,
    'total', coalesce(v_total, 0),
    'has_more', (v_offset + p_page_size) < coalesce(v_total, 0),
    'memberships', v_memberships
  );
end;
$function$
;
revoke all on function public.org_department_list_accounting_memberships_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_include_history boolean, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.org_department_list_accounting_memberships_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_include_history boolean, p_page integer, p_page_size integer) to service_role;

-- org_department_list_person_memberships_admin (8 args)
CREATE OR REPLACE FUNCTION public.org_department_list_person_memberships_admin(p_auth_subject uuid, p_app_user_id uuid, p_department_id uuid, p_status text DEFAULT 'active'::text, p_search text DEFAULT NULL::text, p_as_of timestamp with time zone DEFAULT NULL::timestamp with time zone, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_as_of timestamptz := coalesce(p_as_of, pg_catalog.clock_timestamp());
  v_auth_date date := (v_as_of at time zone 'Asia/Ho_Chi_Minh')::date;
  v_search text := null;
  v_dept public.organization_departments%rowtype;
  v_offset integer;
  v_total integer;
  v_memberships jsonb;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);

  if p_department_id is null
     or p_status is null or p_status not in ('active', 'ended', 'all')
     or p_page is null or p_page < 1 or p_page > 1000
     or p_page_size is null or p_page_size < 1 or p_page_size > 100 then
    raise exception 'DEPARTMENT_QUERY_INVALID' using errcode = '22023';
  end if;

  if p_search is not null then
    v_search := pg_catalog.btrim(p_search);
    if v_search = '' or pg_catalog.length(v_search) > 120 or v_search ~ '[\x00-\x1F\x7F]' then
      raise exception 'DEPARTMENT_SEARCH_INVALID' using errcode = '22023';
    end if;
  end if;

  select d.* into v_dept
    from public.organization_departments d
   where d.department_id = p_department_id;

  if not found then
    raise exception 'DEPARTMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_offset := (p_page - 1) * p_page_size;

  with filtered as (
    select m as m_row,
           p.full_name,
           p.employee_code,
           (
             m.started_at <= v_as_of
             and (m.ended_at is null or v_as_of < m.ended_at)
             and (m.ended_at is null or m.ended_at > m.started_at)
           ) as is_active_at
      from public.organization_person_department_memberships m
      join public.organization_persons p on p.person_id = m.person_id
     where m.department_id = p_department_id
       and (
         v_search is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(p.full_name), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(p.employee_code), public.worker_identity_fold_vietnamese(v_search)) > 0
       )
  ),
  status_matched as (
    select *
      from filtered f
     where p_status = 'all'
        or (p_status = 'active' and f.is_active_at)
        or (
          p_status = 'ended'
          and not f.is_active_at
          and (f.m_row).ended_at is not null
          and (f.m_row).ended_at <= v_as_of
        )
  )
  select (select count(*)::integer from status_matched),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      public.org_department__internal_person_membership_projection(s.m_row, v_as_of)
                      order by s.is_active_at desc, pg_catalog.lower(s.full_name) asc, (s.m_row).started_at desc, (s.m_row).membership_id asc
                    )
               from (
                 select sm.*
                   from status_matched sm
                  order by sm.is_active_at desc, pg_catalog.lower(sm.full_name) asc, (sm.m_row).started_at desc, (sm.m_row).membership_id asc
                  limit p_page_size offset v_offset
               ) s
           ),
           '[]'::jsonb
         )
    into v_total, v_memberships;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_auth_date::text,
    'as_of', public.org_department__internal_iso_utc(v_as_of),
    'department_id', v_dept.department_id,
    'status', p_status,
    'search', v_search,
    'page', p_page,
    'page_size', p_page_size,
    'total', coalesce(v_total, 0),
    'has_more', (v_offset + p_page_size) < coalesce(v_total, 0),
    'memberships', coalesce(v_memberships, '[]'::jsonb)
  );
end;
$function$
;
revoke all on function public.org_department_list_person_memberships_admin(p_auth_subject uuid, p_app_user_id uuid, p_department_id uuid, p_status text, p_search text, p_as_of timestamp with time zone, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.org_department_list_person_memberships_admin(p_auth_subject uuid, p_app_user_id uuid, p_department_id uuid, p_status text, p_search text, p_as_of timestamp with time zone, p_page integer, p_page_size integer) to service_role;

-- org_department_list_persons_admin (9 args)
CREATE OR REPLACE FUNCTION public.org_department_list_persons_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text DEFAULT NULL::text, p_status text DEFAULT 'active'::text, p_department_id uuid DEFAULT NULL::uuid, p_link_state text DEFAULT 'all'::text, p_as_of timestamp with time zone DEFAULT NULL::timestamp with time zone, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_as_of timestamptz := coalesce(p_as_of, pg_catalog.clock_timestamp());
  v_auth_date date := (v_as_of at time zone 'Asia/Ho_Chi_Minh')::date;
  v_search text := null;
  v_offset integer;
  v_total integer;
  v_persons jsonb;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);

  if p_status is null or p_status not in ('all', 'active', 'inactive')
     or p_link_state is null or p_link_state not in ('all', 'linked', 'unlinked')
     or p_page is null or p_page < 1 or p_page > 1000
     or p_page_size is null or p_page_size < 1 or p_page_size > 100 then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
  end if;

  if p_search is not null then
    v_search := pg_catalog.btrim(p_search);
    if v_search = '' or pg_catalog.length(v_search) > 100 or v_search ~ '[\x00-\x1F\x7F]' then
      raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
    end if;
  end if;

  v_offset := (p_page - 1) * p_page_size;

  with matched as (
    select p as person_row,
           exists (
             select 1
               from public.organization_account_person_links l
              where l.person_id = p.person_id
                and l.started_at <= v_as_of
                and (l.ended_at is null or v_as_of < l.ended_at)
                and (l.ended_at is null or l.ended_at > l.started_at)
           ) as is_linked,
           (
             select m.department_id
               from public.organization_person_department_memberships m
              where m.person_id = p.person_id
                and m.started_at <= v_as_of
                and (m.ended_at is null or v_as_of < m.ended_at)
                and (m.ended_at is null or m.ended_at > m.started_at)
              order by m.started_at desc, m.membership_id desc
              limit 1
           ) as active_dept_id
      from public.organization_persons p
     where (
         p_status = 'all'
         or (p_status = 'active' and p.status = 'ACTIVE')
         or (p_status = 'inactive' and p.status = 'INACTIVE')
       )
       and (
         v_search is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(p.full_name), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(p.employee_code), public.worker_identity_fold_vietnamese(v_search)) > 0
         or exists (
           select 1
             from public.organization_account_person_links l2
             join public.direct_entry_app_users u2 on u2.app_user_id = l2.app_user_id
             join auth.users au2 on au2.id = u2.auth_subject
            where l2.person_id = p.person_id
              and l2.started_at <= v_as_of
              and (l2.ended_at is null or v_as_of < l2.ended_at)
              and pg_catalog.strpos(public.worker_identity_fold_vietnamese(pg_catalog.split_part(coalesce(pg_catalog.to_jsonb(au2)->>'email', ''), '@', 1)), public.worker_identity_fold_vietnamese(v_search)) > 0
         )
       )
  ),
  filtered as (
    select *
      from matched m
     where (p_department_id is null or m.active_dept_id = p_department_id)
       and (
         p_link_state = 'all'
         or (p_link_state = 'linked' and m.is_linked)
         or (p_link_state = 'unlinked' and not m.is_linked)
       )
  )
  select (select count(*)::integer from filtered),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      public.org_department__internal_person_summary_projection(s.person_row, v_as_of)
                      order by pg_catalog.lower((s.person_row).full_name) asc, (s.person_row).employee_code asc, (s.person_row).person_id asc
                    )
               from (
                 select f.*
                   from filtered f
                  order by pg_catalog.lower((f.person_row).full_name) asc, (f.person_row).employee_code asc, (f.person_row).person_id asc
                  limit p_page_size offset v_offset
               ) s
           ),
           '[]'::jsonb
         )
    into v_total, v_persons;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_auth_date::text,
    'as_of', public.org_department__internal_iso_utc(v_as_of),
    'search', v_search,
    'status', p_status,
    'department_id', p_department_id,
    'link_state', p_link_state,
    'page', p_page,
    'page_size', p_page_size,
    'total', coalesce(v_total, 0),
    'has_more', (v_offset + p_page_size) < coalesce(v_total, 0),
    'persons', coalesce(v_persons, '[]'::jsonb)
  );
end;
$function$
;
revoke all on function public.org_department_list_persons_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_status text, p_department_id uuid, p_link_state text, p_as_of timestamp with time zone, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.org_department_list_persons_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_status text, p_department_id uuid, p_link_state text, p_as_of timestamp with time zone, p_page integer, p_page_size integer) to service_role;

-- org_department_list_recruitment_teams_admin (6 args)
CREATE OR REPLACE FUNCTION public.org_department_list_recruitment_teams_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text DEFAULT NULL::text, p_include_inactive boolean DEFAULT true, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_today date;
  v_dept public.organization_departments%rowtype;
  v_search text;
  v_offset integer;
  v_total integer;
  v_teams jsonb;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);

  if p_include_inactive is null
     or p_page is null or p_page < 1 or p_page > 1000
     or p_page_size is null or p_page_size < 1 or p_page_size > 100 then
    raise exception 'DEPARTMENT_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if p_search is not null then
    v_search := pg_catalog.btrim(p_search);
    if v_search = ''
       or pg_catalog.length(v_search) > 120
       or v_search ~ '[\x00-\x1F\x7F]' then
      raise exception 'DEPARTMENT_SEARCH_INVALID'
        using errcode = '22023';
    end if;
  else
    v_search := null;
  end if;

  v_today := public.direct_entry_authorization_date();
  v_offset := (p_page - 1) * p_page_size;

  select d.*
    into v_dept
    from public.organization_departments d
   where d.system_key = 'RECRUITMENT';

  if not found then
    raise exception 'DEPARTMENT_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  select count(*)::integer
    into v_total
    from public.teams t
   where t.code <> '__system_vendor__'
     and (p_include_inactive or t.active)
     and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.code), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
     );

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'team_id', page_team.team_id,
               'code', page_team.code,
               'display_name', page_team.display_name,
               'active', page_team.active,
               'version', page_team.version
             )
             order by pg_catalog.lower(page_team.code) asc, page_team.team_id asc
           ),
           '[]'::jsonb
         )
    into v_teams
    from (
      select t.team_id, t.code, t.display_name, t.active, t.version
        from public.teams t
       where t.code <> '__system_vendor__'
         and (p_include_inactive or t.active)
         and (
           v_search is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.code), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(t.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
         )
       order by pg_catalog.lower(t.code) asc, t.team_id asc
       limit p_page_size offset v_offset
    ) page_team;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_today::text,
    'department_id', v_dept.department_id,
    'system_key', v_dept.system_key,
    'include_inactive', p_include_inactive,
    'search', v_search,
    'page', p_page,
    'page_size', p_page_size,
    'total', coalesce(v_total, 0),
    'has_more', (v_offset + p_page_size) < coalesce(v_total, 0),
    'teams', v_teams
  );
end;
$function$
;
revoke all on function public.org_department_list_recruitment_teams_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_include_inactive boolean, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.org_department_list_recruitment_teams_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_include_inactive boolean, p_page integer, p_page_size integer) to service_role;

-- org_department_list_user_directory_admin (10 args)
CREATE OR REPLACE FUNCTION public.org_department_list_user_directory_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text DEFAULT NULL::text, p_record_kind text DEFAULT 'all'::text, p_person_status text DEFAULT 'all'::text, p_login_state text DEFAULT 'all'::text, p_department_id uuid DEFAULT NULL::uuid, p_as_of timestamp with time zone DEFAULT NULL::timestamp with time zone, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_as_of timestamptz := coalesce(p_as_of, pg_catalog.clock_timestamp());
  v_auth_date date := (v_as_of at time zone 'Asia/Ho_Chi_Minh')::date;
  v_search text := null;
  v_search_pattern text := null;
  v_offset integer;
  v_total integer := 0;
  v_summary jsonb;
  v_entries jsonb;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);

  if p_record_kind is null or p_record_kind not in ('all', 'person', 'unlinked_account', 'conflict')
     or p_person_status is null or p_person_status not in ('all', 'active', 'inactive', 'none')
     or p_login_state is null or p_login_state not in ('all', 'enabled', 'disabled', 'no_account')
     or p_page is null or p_page < 1 or p_page > 1000
     or p_page_size is null or p_page_size < 1 or p_page_size > 100 then
    raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
  end if;

  if p_search is not null then
    v_search := pg_catalog.btrim(p_search);
    if v_search = '' or pg_catalog.length(v_search) > 100 or v_search ~ '[\x00-\x1F\x7F]' then
      raise exception 'ORG_VALIDATION_ERROR' using errcode = '22023';
    end if;
    v_search_pattern :=
      '%' ||
      pg_catalog.replace(
        pg_catalog.replace(
          pg_catalog.replace(v_search, '\', '\\'),
          '%',
          '\%'
        ),
        '_',
        '\_'
      ) ||
      '%';
  end if;

  v_offset := (p_page - 1) * p_page_size;

  with effective_links as (
    select l.link_id,
           l.app_user_id,
           l.person_id,
           l.started_at,
           l.source_kind,
           l.evidence_date,
           l.version
      from public.organization_account_person_links l
     where l.started_at <= v_as_of
       and (l.ended_at is null or v_as_of < l.ended_at)
       and (l.ended_at is null or l.ended_at > l.started_at)
  ),
  effective_recruiter_links as (
    select rl.app_user_id,
           rl.recruiter_id
      from public.direct_entry_app_user_recruiter_links rl
     where rl.verified = true
       and (
         (p_as_of is null and (rl.is_current = true or rl.suspended_by_account_disable = true))
         or (
           p_as_of is not null
           and rl.valid_from <= v_auth_date
           and (
             (rl.valid_to is not null and rl.valid_to > rl.valid_from and v_auth_date < rl.valid_to)
             or (rl.valid_to is null and (rl.is_current = true or rl.suspended_by_account_disable = true))
           )
         )
       )
  ),
  person_link_stats as (
    select el.person_id,
           count(*)::integer as link_count
      from effective_links el
     group by el.person_id
  ),
  account_link_stats as (
    select el.app_user_id,
           count(*)::integer as link_count
      from effective_links el
     group by el.app_user_id
  ),
  evaluated_links as (
    select el.link_id,
           el.app_user_id,
           el.person_id,
           el.started_at,
           el.source_kind,
           el.evidence_date,
           el.version,
           pls.link_count as person_link_count,
           als.link_count as account_link_count,
           (
             exists (
               select 1
                 from public.organization_persons p_r
                 join effective_recruiter_links rl
                   on rl.app_user_id = el.app_user_id
                where p_r.person_id = el.person_id
                  and p_r.recruiter_id is not null
                  and rl.recruiter_id <> p_r.recruiter_id
             )
             or exists (
               select 1
                 from effective_recruiter_links rl
                 join public.organization_persons p_other
                   on p_other.recruiter_id = rl.recruiter_id
                  and p_other.person_id <> el.person_id
                where rl.app_user_id = el.app_user_id
             )
             or exists (
               select 1
                 from public.organization_persons p_r
                 join effective_recruiter_links rl_other
                   on rl_other.recruiter_id = p_r.recruiter_id
                  and rl_other.app_user_id <> el.app_user_id
                where p_r.person_id = el.person_id
                  and p_r.recruiter_id is not null
             )
             or (
               select count(distinct rl_cnt.recruiter_id)
                 from effective_recruiter_links rl_cnt
                where rl_cnt.app_user_id = el.app_user_id
             ) > 1
           ) as has_recruiter_conflict
      from effective_links el
      join person_link_stats pls on pls.person_id = el.person_id
      join account_link_stats als on als.app_user_id = el.app_user_id
  ),
  classified_links as (
    select ev.*,
           (
             ev.person_link_count = 1
             and ev.account_link_count = 1
             and not ev.has_recruiter_conflict
             and exists (
               select 1
                 from public.organization_persons p_chk
                where p_chk.person_id = ev.person_id
             )
             and exists (
               select 1
                 from public.direct_entry_app_users u_chk
                where u_chk.app_user_id = ev.app_user_id
                  and not public.direct_entry_authz__internal_is_external_account(u_chk.app_user_id)
             )
           ) as is_clean_unique
      from evaluated_links ev
  ),
  clean_links as (
    select *
      from classified_links
     where is_clean_unique
  ),
  conflict_links as (
    select *
      from classified_links
     where not is_clean_unique
  ),
  person_conflicts as (
    select cl.person_id,
           count(*)::integer as conflict_link_count,
           max(cl.person_link_count)::integer as person_link_count,
           bool_or(cl.has_recruiter_conflict) as has_recruiter_conflict,
           pg_catalog.jsonb_agg(cl.link_id order by cl.link_id asc) as link_ids,
           (
             select pg_catalog.jsonb_agg(distinct_pid order by distinct_pid asc)
               from (
                 select distinct cl2.person_id as distinct_pid
                   from conflict_links cl2
                  where cl2.person_id = cl.person_id
               ) pid_rows
           ) as related_person_ids,
           (
             select pg_catalog.jsonb_agg(distinct_uid order by distinct_uid asc)
               from (
                 select distinct cl2.app_user_id as distinct_uid
                   from conflict_links cl2
                  where cl2.person_id = cl.person_id
               ) uid_rows
           ) as related_account_refs
      from conflict_links cl
     group by cl.person_id
  ),
  account_conflicts as (
    select cl.app_user_id,
           count(*)::integer as conflict_link_count,
           max(cl.account_link_count)::integer as account_link_count,
           bool_or(cl.has_recruiter_conflict) as has_recruiter_conflict,
           pg_catalog.jsonb_agg(cl.link_id order by cl.link_id asc) as link_ids,
           (
             select pg_catalog.jsonb_agg(distinct_pid order by distinct_pid asc)
               from (
                 select distinct cl2.person_id as distinct_pid
                   from conflict_links cl2
                  where cl2.app_user_id = cl.app_user_id
               ) pid_rows
           ) as related_person_ids,
           (
             select pg_catalog.jsonb_agg(distinct_uid order by distinct_uid asc)
               from (
                 select distinct cl2.app_user_id as distinct_uid
                   from conflict_links cl2
                  where cl2.app_user_id = cl.app_user_id
               ) uid_rows
           ) as related_account_refs
      from conflict_links cl
     group by cl.app_user_id
  ),
  person_branch as (
    select 'person:' || p.person_id::text as directory_entry_key,
           case
             when pc.conflict_link_count is not null then 'PERSON_LINK_CONFLICT'
             when cl.link_id is not null then 'LINKED_PERSON_ACCOUNT'
             else 'PERSON_ONLY'
           end as record_kind,
           p.full_name as display_name,
           case
             when u.app_user_id is null then 'NO_ACCOUNT'
             when u.enabled then 'ENABLED'
             else 'DISABLED'
           end as login_state,
           p.person_id as person_id,
           u.app_user_id as account_ref,
           cl.link_id as active_link_id,
           (pc.conflict_link_count is not null) as link_conflict,
           (pc.conflict_link_count is not null) as identity_mutation_blocked,
           p.status as person_status,
           dept.department_id as active_department_id,
           p.full_name as sort_name,
           p.employee_code as sort_secondary,
           p.full_name as search_person_name,
           p.employee_code as search_employee_code,
           u.display_name as search_account_name,
           pg_catalog.lower(
             nullif(
               pg_catalog.btrim(
                 pg_catalog.split_part(
                   coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                   pg_catalog.chr(64),
                   1
                 )
               ),
               ''
             )
           ) as search_login_id,
           pg_catalog.jsonb_build_object(
             'directory_entry_key', 'person:' || p.person_id::text,
             'record_kind',
               case
                 when pc.conflict_link_count is not null then 'PERSON_LINK_CONFLICT'
                 when cl.link_id is not null then 'LINKED_PERSON_ACCOUNT'
                 else 'PERSON_ONLY'
               end,
             'display_name', p.full_name,
             'login_state',
               case
                 when u.app_user_id is null then 'NO_ACCOUNT'
                 when u.enabled then 'ENABLED'
                 else 'DISABLED'
               end,
             'person_id', p.person_id,
             'account_ref', u.app_user_id,
             'active_link_id', cl.link_id,
             'link_conflict', (pc.conflict_link_count is not null),
             'identity_mutation_blocked', (pc.conflict_link_count is not null),
             'conflict_details',
               case
                 when pc.conflict_link_count is null then null
                 else pg_catalog.jsonb_build_object(
                   'reason',
                     case
                       when pc.person_link_count > 1 then 'MULTIPLE_ACTIVE_LINKS_FOR_PERSON'
                       when pc.has_recruiter_conflict then 'RECRUITER_IDENTITY_CONFLICT'
                       else 'ENDPOINT_LINK_CONFLICT'
                     end,
                   'link_ids', pc.link_ids,
                   'related_person_ids', pc.related_person_ids,
                   'related_account_refs', pc.related_account_refs
                 )
               end,
             'person', pg_catalog.jsonb_build_object(
               'person_id', p.person_id,
               'employee_code', p.employee_code,
               'full_name', p.full_name,
               'status', p.status,
               'joined_on', case when p.joined_on is null then null else p.joined_on::text end,
               'recruiter_id', p.recruiter_id,
               'version', p.version,
               'active_department', dept.department_json
             ),
             'account',
               case
                 when u.app_user_id is null then null
                 else pg_catalog.jsonb_build_object(
                   'account_ref', u.app_user_id,
                   'login_id', pg_catalog.lower(
                     nullif(
                       pg_catalog.btrim(
                         pg_catalog.split_part(
                           coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                           pg_catalog.chr(64),
                           1
                         )
                       ),
                       ''
                     )
                   ),
                   'display_name', u.display_name,
                   'enabled', u.enabled,
                   'version', u.version,
                   'auth_user_present', (au.id is not null)
                 )
               end,
             'active_link',
               case
                 when cl.link_id is null then null
                 else pg_catalog.jsonb_build_object(
                   'link_id', cl.link_id,
                   'started_at', public.org_department__internal_iso_utc(cl.started_at),
                   'source_kind', cl.source_kind,
                   'evidence_date', case when cl.evidence_date is null then null else cl.evidence_date::text end,
                   'version', cl.version
                 )
               end
           ) as entry_json
      from public.organization_persons p
      left join clean_links cl on cl.person_id = p.person_id
      left join public.direct_entry_app_users u on u.app_user_id = cl.app_user_id
      left join auth.users au on au.id = u.auth_subject
      left join person_conflicts pc on pc.person_id = p.person_id
      left join lateral (
        select d.department_id,
               pg_catalog.jsonb_build_object(
                 'membership_id', m.membership_id,
                 'department_id', d.department_id,
                 'system_key', d.system_key,
                 'code', d.code,
                 'name', d.name,
                 'started_at', public.org_department__internal_iso_utc(m.started_at),
                 'source_kind', m.source_kind,
                 'evidence_date', case when m.evidence_date is null then null else m.evidence_date::text end,
                 'version', m.version
               ) as department_json
          from public.organization_person_department_memberships m
          join public.organization_departments d on d.department_id = m.department_id
         where m.person_id = p.person_id
           and m.started_at <= v_as_of
           and (m.ended_at is null or v_as_of < m.ended_at)
           and (m.ended_at is null or m.ended_at > m.started_at)
         order by m.started_at desc, m.membership_id desc
         limit 1
      ) dept on true
  ),
  account_branch as (
    select 'account:' || u.app_user_id::text as directory_entry_key,
           case
             when ac.conflict_link_count is not null then 'ACCOUNT_LINK_CONFLICT'
             else 'UNLINKED_ACCOUNT'
           end as record_kind,
           coalesce(
             nullif(pg_catalog.btrim(coalesce(u.display_name, '')), ''),
             pg_catalog.lower(
               nullif(
                 pg_catalog.btrim(
                   pg_catalog.split_part(
                     coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                     pg_catalog.chr(64),
                     1
                   )
                 ),
                 ''
               )
             ),
             u.app_user_id::text
           ) as display_name,
           case
             when u.enabled then 'ENABLED'
             else 'DISABLED'
           end as login_state,
           null::uuid as person_id,
           u.app_user_id as account_ref,
           null::uuid as active_link_id,
           (ac.conflict_link_count is not null) as link_conflict,
           (ac.conflict_link_count is not null) as identity_mutation_blocked,
           null::text as person_status,
           null::uuid as active_department_id,
           coalesce(
             nullif(pg_catalog.btrim(coalesce(u.display_name, '')), ''),
             pg_catalog.lower(
               nullif(
                 pg_catalog.btrim(
                   pg_catalog.split_part(
                     coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                     pg_catalog.chr(64),
                     1
                   )
                 ),
                 ''
               )
             ),
             u.app_user_id::text
           ) as sort_name,
           coalesce(
             pg_catalog.lower(
               nullif(
                 pg_catalog.btrim(
                   pg_catalog.split_part(
                     coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                     pg_catalog.chr(64),
                     1
                   )
                 ),
                 ''
               )
             ),
             ''
           ) as sort_secondary,
           null::text as search_person_name,
           null::text as search_employee_code,
           u.display_name as search_account_name,
           pg_catalog.lower(
             nullif(
               pg_catalog.btrim(
                 pg_catalog.split_part(
                   coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                   pg_catalog.chr(64),
                   1
                 )
               ),
               ''
             )
           ) as search_login_id,
           pg_catalog.jsonb_build_object(
             'directory_entry_key', 'account:' || u.app_user_id::text,
             'record_kind',
               case
                 when ac.conflict_link_count is not null then 'ACCOUNT_LINK_CONFLICT'
                 else 'UNLINKED_ACCOUNT'
               end,
             'display_name',
               coalesce(
                 nullif(pg_catalog.btrim(coalesce(u.display_name, '')), ''),
                 pg_catalog.lower(
                   nullif(
                     pg_catalog.btrim(
                       pg_catalog.split_part(
                         coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                         pg_catalog.chr(64),
                         1
                       )
                     ),
                     ''
                   )
                 ),
                 u.app_user_id::text
               ),
             'login_state',
               case
                 when u.enabled then 'ENABLED'
                 else 'DISABLED'
               end,
             'person_id', null,
             'account_ref', u.app_user_id,
             'active_link_id', null,
             'link_conflict', (ac.conflict_link_count is not null),
             'identity_mutation_blocked', (ac.conflict_link_count is not null),
             'conflict_details',
               case
                 when ac.conflict_link_count is null then null
                 else pg_catalog.jsonb_build_object(
                   'reason',
                     case
                       when ac.account_link_count > 1 then 'MULTIPLE_ACTIVE_LINKS_FOR_ACCOUNT'
                       when ac.has_recruiter_conflict then 'RECRUITER_IDENTITY_CONFLICT'
                       else 'ENDPOINT_LINK_CONFLICT'
                     end,
                   'link_ids', ac.link_ids,
                   'related_person_ids', ac.related_person_ids,
                   'related_account_refs', ac.related_account_refs
                 )
               end,
             'person', null,
             'account', pg_catalog.jsonb_build_object(
               'account_ref', u.app_user_id,
               'login_id', pg_catalog.lower(
                 nullif(
                   pg_catalog.btrim(
                     pg_catalog.split_part(
                       coalesce(pg_catalog.to_jsonb(au)->>'email', ''),
                       pg_catalog.chr(64),
                       1
                     )
                   ),
                   ''
                 )
               ),
               'display_name', u.display_name,
               'enabled', u.enabled,
               'version', u.version,
               'auth_user_present', (au.id is not null)
             ),
             'active_link', null
           ) as entry_json
      from public.direct_entry_app_users u
      left join auth.users au on au.id = u.auth_subject
      left join account_conflicts ac on ac.app_user_id = u.app_user_id
     where not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
       and not exists (
         select 1
           from clean_links cl
          where cl.app_user_id = u.app_user_id
       )
  ),
  unified as (
    select * from person_branch
    union all
    select * from account_branch
  ),
  filtered as (
    select *
      from unified r
     where (
         p_record_kind = 'all'
         or (p_record_kind = 'person' and r.record_kind in ('LINKED_PERSON_ACCOUNT', 'PERSON_ONLY'))
         or (p_record_kind = 'unlinked_account' and r.record_kind = 'UNLINKED_ACCOUNT')
         or (p_record_kind = 'conflict' and r.link_conflict)
       )
       and (
         p_person_status = 'all'
         or (p_person_status = 'active' and r.person_status = 'ACTIVE')
         or (p_person_status = 'inactive' and r.person_status = 'INACTIVE')
         or (p_person_status = 'none' and r.person_status is null)
       )
       and (
         p_login_state = 'all'
         or (p_login_state = 'enabled' and r.login_state = 'ENABLED')
         or (p_login_state = 'disabled' and r.login_state = 'DISABLED')
         or (p_login_state = 'no_account' and r.login_state = 'NO_ACCOUNT')
       )
       and (p_department_id is null or r.active_department_id = p_department_id)
       and (
         v_search is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(r.search_person_name, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(r.search_employee_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(r.search_account_name, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(r.search_login_id, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
       )
  )
  select (select count(*)::integer from filtered),
         (
           select pg_catalog.jsonb_build_object(
             'total_all', count(*)::integer,
             'linked_count', count(*) filter (where u0.record_kind = 'LINKED_PERSON_ACCOUNT')::integer,
             'person_only_count', count(*) filter (where u0.record_kind = 'PERSON_ONLY')::integer,
             'unlinked_account_count', count(*) filter (where u0.record_kind = 'UNLINKED_ACCOUNT')::integer,
             'conflict_count', count(*) filter (where u0.link_conflict)::integer
           )
             from unified u0
         ),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      paged.entry_json
                      order by pg_catalog.lower(paged.sort_name) asc,
                               pg_catalog.lower(coalesce(paged.sort_secondary, '')) asc,
                               paged.directory_entry_key asc
                    )
               from (
                 select f.entry_json,
                        f.sort_name,
                        f.sort_secondary,
                        f.directory_entry_key
                   from filtered f
                  order by pg_catalog.lower(f.sort_name) asc,
                           pg_catalog.lower(coalesce(f.sort_secondary, '')) asc,
                           f.directory_entry_key asc
                  limit p_page_size offset v_offset
               ) paged
           ),
           '[]'::jsonb
         )
    into v_total, v_summary, v_entries;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_auth_date::text,
    'as_of', public.org_department__internal_iso_utc(v_as_of),
    'search', v_search,
    'record_kind', p_record_kind,
    'person_status', p_person_status,
    'login_state', p_login_state,
    'department_id', p_department_id,
    'page', p_page,
    'page_size', p_page_size,
    'total', coalesce(v_total, 0),
    'has_more', (v_offset + p_page_size) < coalesce(v_total, 0),
    'summary', coalesce(
      v_summary,
      pg_catalog.jsonb_build_object(
        'total_all', 0,
        'linked_count', 0,
        'person_only_count', 0,
        'unlinked_account_count', 0,
        'conflict_count', 0
      )
    ),
    'entries', coalesce(v_entries, '[]'::jsonb)
  );
end;
$function$
;
revoke all on function public.org_department_list_user_directory_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_record_kind text, p_person_status text, p_login_state text, p_department_id uuid, p_as_of timestamp with time zone, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.org_department_list_user_directory_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_record_kind text, p_person_status text, p_login_state text, p_department_id uuid, p_as_of timestamp with time zone, p_page integer, p_page_size integer) to service_role;

-- partner_vendor_list_workers (8 args)
CREATE OR REPLACE FUNCTION public.partner_vendor_list_workers(p_auth_subject uuid, p_app_user_id uuid, p_search text DEFAULT NULL::text, p_project_id text DEFAULT NULL::text, p_date_from date DEFAULT NULL::date, p_date_to date DEFAULT NULL::date, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_pa public.partner_accounts%rowtype;
  v_vendor_id text;
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_page integer := coalesce(p_page, 1);
  v_page_size integer := coalesce(p_page_size, 25);
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_available_projects jsonb := '[]'::jsonb;
begin
  v_pa := public.partner__internal_assert_partner_session(p_auth_subject, p_app_user_id, true, 'VENDOR');
  v_vendor_id := v_pa.vendor_id;

  if v_search is not null and pg_catalog.length(v_search) > 256 then
    raise exception 'PARTNER_SEARCH_TOO_LONG' using errcode = '22023';
  end if;
  if p_date_from is not null and p_date_to is not null and p_date_from > p_date_to then
    raise exception 'PARTNER_DATE_RANGE_INVALID' using errcode = '22023';
  end if;
  if v_page < 1 or v_page > 1000 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;

  with vendor_scope_all as (
    select
      e.entry_id,
      nullif(pg_catalog.btrim(e.worker_details->>'display_name'), '') as full_name,
      e.employee_code,
      e.project_id,
      coalesce(pr.display_name, e.project_id) as project_name,
      e.first_work_date,
      coalesce(st.status, 'UNCONFIRMED') as employment_status
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
    left join public.direct_entry_projects pr
      on pr.project_id = e.project_id
    left join lateral (
      select ev.status
        from public.direct_entry_employment_status_events ev
       where ev.entry_id = e.entry_id
       order by ev.version desc
       limit 1
    ) st on true
    where e.provider_type = 'vendor'
      and e.vendor_id = v_vendor_id
      and e.vendor_id is not null
      and e.vendor_id <> '__system_vendor__'
      and s.state = 'SUBMITTED'
      and e.deleted_at is null
      and e.voided_at is null
  ),
  filtered_workers as (
    select vs.*
      from vendor_scope_all vs
     where (v_project_id is null or vs.project_id = v_project_id)
       and (p_date_from is null or vs.first_work_date >= p_date_from)
       and (p_date_to is null or vs.first_work_date <= p_date_to)
       and (
         v_search is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(vs.full_name, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(vs.employee_code), public.worker_identity_fold_vietnamese(v_search)) > 0
       )
  )
  select
    (select count(*)::integer from filtered_workers),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'entry_id', pg_row.entry_id,
          'full_name', pg_row.full_name,
          'employee_code', pg_row.employee_code,
          'project_id', pg_row.project_id,
          'project_name', pg_row.project_name,
          'first_work_date', pg_row.first_work_date::text,
          'employment_status', pg_row.employment_status
        )
        order by pg_row.first_work_date desc, pg_row.employee_code asc, pg_row.entry_id asc
      )
      from (
        select fw.*
          from filtered_workers fw
         order by fw.first_work_date desc, fw.employee_code asc, fw.entry_id asc
         limit v_page_size offset (v_page - 1) * v_page_size
      ) pg_row
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'project_id', ap.project_id,
          'project_name', ap.project_name,
          'worker_count', ap.worker_count
        )
        order by ap.project_name asc, ap.project_id asc
      )
      from (
        select
          vs2.project_id,
          vs2.project_name,
          count(*)::integer as worker_count
        from vendor_scope_all vs2
        group by vs2.project_id, vs2.project_name
      ) ap
    ), '[]'::jsonb)
  into v_total, v_items, v_available_projects;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'total', coalesce(v_total, 0),
    'page', v_page,
    'page_size', v_page_size,
    'available_projects', v_available_projects
  );
end;
$function$
;
revoke all on function public.partner_vendor_list_workers(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_project_id text, p_date_from date, p_date_to date, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.partner_vendor_list_workers(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_project_id text, p_date_from date, p_date_to date, p_page integer, p_page_size integer) to service_role;

-- salary_advance_list_disbursement_batches (4 args)
CREATE OR REPLACE FUNCTION public.salary_advance_list_disbursement_batches(p_auth_subject uuid, p_app_user_id uuid, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_auth jsonb;
  v_search text;
  v_limit integer;
  v_batches jsonb := '[]'::jsonb;
begin
  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  if not coalesce((v_auth->>'allowed')::boolean, false) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  v_search := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  if v_search is not null and (pg_catalog.char_length(v_search) > 120 or v_search ~ '[\x00-\x1F\x7F]') then
    raise exception 'SALARY_ADVANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  v_limit := coalesce(p_limit, 50);
  if v_limit not between 1 and 100 then
    raise exception 'SALARY_ADVANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  with visible_batches as (
    select b.*
      from public.salary_advance_disbursement_batches b
     where coalesce(
             (public.salary_advance__internal_disbursement_batch_access(b, v_auth, p_app_user_id)->>'can_view')::boolean,
             false
           ) = true
       and (
         v_search is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(b.batch_code), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(b.recipient_display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(b.note, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
         or exists (
           select 1
             from public.salary_advance_disbursement_batch_items bi
             join public.salary_advance_requests r
               on r.request_id = bi.request_id
             join public.direct_entries e
               on e.entry_id = r.worker_entry_id
             left join public.direct_entry_projects pr
               on pr.project_id = r.project_id
            where bi.batch_id = b.batch_id
              and (
                pg_catalog.strpos(public.worker_identity_fold_vietnamese(e.employee_code), public.worker_identity_fold_vietnamese(v_search)) > 0
                or pg_catalog.strpos(public.worker_identity_fold_vietnamese(public.salary_advance__internal_worker_display_name(e.worker_details)), public.worker_identity_fold_vietnamese(v_search)) > 0
                or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(pr.display_name, r.project_id)), public.worker_identity_fold_vietnamese(v_search)) > 0
                or pg_catalog.strpos(public.worker_identity_fold_vietnamese(public.salary_advance__internal_actor_display_name(r.created_by_user_id)), public.worker_identity_fold_vietnamese(v_search)) > 0
              )
         )
       )
     order by b.disbursed_at desc, b.batch_id desc
     limit v_limit
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             public.salary_advance__internal_project_disbursement_batch(vb, v_auth, p_app_user_id)
             order by vb.disbursed_at desc, vb.batch_id desc
           ),
           '[]'::jsonb
         )
    into v_batches
    from visible_batches vb;

  return pg_catalog.jsonb_build_object(
    'batches', v_batches
  );
end;
$function$
;
revoke all on function public.salary_advance_list_disbursement_batches(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_limit integer) from public, anon, authenticated, service_role;
grant execute on function public.salary_advance_list_disbursement_batches(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_limit integer) to service_role;

-- vendor_finance_list_project_accountants_admin (6 args)
CREATE OR REPLACE FUNCTION public.vendor_finance_list_project_accountants_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text DEFAULT NULL::text, p_include_history boolean DEFAULT true, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_today date;
  v_search text := null;
  v_offset integer;
  v_total integer;
  v_eligible jsonb;
  v_projects jsonb;
begin
  perform public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'admin');
  v_today := public.direct_entry_authorization_date();

  if p_include_history is null
     or p_page is null or p_page < 1 or p_page > 1000
     or p_page_size is null or p_page_size < 1 or p_page_size > 100 then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if p_search is not null then
    v_search := pg_catalog.btrim(p_search);
    if v_search = '' or pg_catalog.length(v_search) > 120 or v_search ~ '[\x00-\x1F\x7F]' then
      raise exception 'VENDOR_FINANCE_SEARCH_INVALID'
        using errcode = '22023';
    end if;
  end if;

  v_offset := (p_page - 1) * p_page_size;

  select coalesce(
           pg_catalog.jsonb_agg(
             public.org_department__internal_account_summary(u.app_user_id)
             order by pg_catalog.lower(coalesce(u.display_name, '')), u.app_user_id
           ),
           '[]'::jsonb
         )
    into v_eligible
    from public.direct_entry_app_users u
   where u.enabled = true
     and public.org_department__internal_has_active_membership(u.app_user_id, 'ACCOUNTING', v_today);

  with filtered_projects as (
    select p.*
      from public.direct_entry_projects p
     where v_search is null
        or pg_catalog.strpos(public.worker_identity_fold_vietnamese(p.project_id), public.worker_identity_fold_vietnamese(v_search)) > 0
        or pg_catalog.strpos(public.worker_identity_fold_vietnamese(p.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
  )
  select (select count(*)::integer from filtered_projects),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'project_id', fp.project_id,
                        'display_name', fp.display_name,
                        'active', fp.active,
                        'next_version', coalesce(ver.max_version, 0) + 1,
                        'transacted_vendor_count', coalesce(lnk.cnt, 0),
                        'current_assignment', cur_asg.item,
                        'assignments', asg_list.items
                      )
                      order by (not fp.active) asc, pg_catalog.lower(fp.display_name) asc, fp.project_id asc
                    )
               from (
                 select f.*
                   from filtered_projects f
                  order by (not f.active) asc, pg_catalog.lower(f.display_name) asc, f.project_id asc
                  limit p_page_size offset v_offset
               ) fp
               left join lateral (
                 select max(pa.version)::integer as max_version
                   from public.vendor_finance_project_accountants pa
                  where pa.project_id = fp.project_id
               ) ver on true
               left join lateral (
                 select count(distinct e.vendor_id)::integer as cnt
                   from public.vendor_finance_entries e
                  where e.project_id = fp.project_id
                    and e.ledger_scope = 'PROJECT_ACCOUNTANT'
               ) lnk on true
               left join lateral (
                 select pg_catalog.jsonb_build_object(
                          'assignment_id', pa.assignment_id,
                          'project_id', pa.project_id,
                          'version', coalesce(ver.max_version, pa.version),
                          'accountant', public.org_department__internal_account_summary(pa.accountant_user_id),
                          'accountant_in_accounting_department', public.org_department__internal_has_active_membership(
                            pa.accountant_user_id, 'ACCOUNTING', v_today
                          ),
                          'valid_from', pa.valid_from::text,
                          'valid_to', case when pa.valid_to is null then null else pa.valid_to::text end,
                          'state', case
                            when pa.valid_to is not null and pa.valid_to = pa.valid_from then 'CANCELLED'
                            when pa.valid_to is not null and pa.valid_to <= v_today then 'ENDED'
                            when pa.valid_from > v_today then 'SCHEDULED'
                            else 'ACTIVE'
                          end,
                          'assign_reason', pa.assign_reason,
                          'end_reason', pa.end_reason,
                          'created_at', pg_catalog.to_jsonb(pa.created_at)
                        ) as item
                   from public.vendor_finance_project_accountants pa
                  where pa.project_id = fp.project_id
                    and pa.valid_to is null
                  limit 1
               ) cur_asg on true
               left join lateral (
                 select coalesce(
                          pg_catalog.jsonb_agg(
                            pg_catalog.jsonb_build_object(
                              'assignment_id', pa.assignment_id,
                              'project_id', pa.project_id,
                              'version', coalesce(ver.max_version, pa.version),
                              'accountant', public.org_department__internal_account_summary(pa.accountant_user_id),
                              'accountant_in_accounting_department', public.org_department__internal_has_active_membership(
                                pa.accountant_user_id, 'ACCOUNTING', v_today
                              ),
                              'valid_from', pa.valid_from::text,
                              'valid_to', case when pa.valid_to is null then null else pa.valid_to::text end,
                              'state', case
                                when pa.valid_to is not null and pa.valid_to = pa.valid_from then 'CANCELLED'
                                when pa.valid_to is not null and pa.valid_to <= v_today then 'ENDED'
                                when pa.valid_from > v_today then 'SCHEDULED'
                                else 'ACTIVE'
                              end,
                              'assign_reason', pa.assign_reason,
                              'end_reason', pa.end_reason,
                              'created_at', pg_catalog.to_jsonb(pa.created_at)
                            )
                            order by pa.version desc
                          ),
                          '[]'::jsonb
                        ) as items
                   from public.vendor_finance_project_accountants pa
                  where pa.project_id = fp.project_id
                    and (p_include_history or pa.valid_to is null)
               ) asg_list on true
           ),
           '[]'::jsonb
         )
    into v_total, v_projects;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_today::text,
    'eligible_accountants', v_eligible,
    'page', p_page,
    'page_size', p_page_size,
    'total', coalesce(v_total, 0),
    'has_more', (v_offset + p_page_size) < coalesce(v_total, 0),
    'projects', v_projects
  );
end;
$function$
;
revoke all on function public.vendor_finance_list_project_accountants_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_include_history boolean, p_page integer, p_page_size integer) from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_list_project_accountants_admin(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_include_history boolean, p_page integer, p_page_size integer) to service_role;

-- vendor_finance_list_vendors (20 args)
CREATE OR REPLACE FUNCTION public.vendor_finance_list_vendors(p_auth_subject uuid, p_app_user_id uuid, p_search text DEFAULT NULL::text, p_active_filter text DEFAULT 'all'::text, p_balance_filter text DEFAULT 'all'::text, p_project_id text DEFAULT NULL::text, p_accountant_user_id uuid DEFAULT NULL::uuid, p_ledger_scope text DEFAULT 'all'::text, p_contract_type text DEFAULT 'all'::text, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25, p_partner_kind text DEFAULT 'ALL'::text, p_tax_type text DEFAULT 'all'::text, p_group_by text DEFAULT 'partner'::text, p_overdue_only boolean DEFAULT false, p_period_mode text DEFAULT NULL::text, p_period_id uuid DEFAULT NULL::uuid, p_month text DEFAULT NULL::text, p_from_date date DEFAULT NULL::date, p_to_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_auth jsonb;
  v_today date;
  v_vis text;
  v_can_view_shared boolean := false;
  v_search text := null;
  v_partner_kind text := public.vendor_finance__internal_normalize_partner_kind(p_partner_kind, true);
  v_tax_type text := nullif(pg_catalog.btrim(coalesce(p_tax_type, 'all')), '');
  v_group_by text := pg_catalog.lower(nullif(pg_catalog.btrim(coalesce(p_group_by, 'partner')), ''));
  v_overdue_only boolean := coalesce(p_overdue_only, false) or p_balance_filter = 'overdue';
  v_raw_period_mode text := pg_catalog.lower(nullif(pg_catalog.btrim(coalesce(p_period_mode, '')), ''));
  v_month text := nullif(pg_catalog.btrim(coalesce(p_month, '')), '');
  v_requested_period_mode text;
  v_resolved_period_mode text;
  v_eff_period_id uuid := null;
  v_start date := null;
  v_end date := null;
  v_tax_cutoff date;
  v_overdue_cutoff date;
  v_raw_window jsonb := null;
  v_period_window jsonb;
  v_auto_period public.finance_accounting_periods%rowtype;
  v_has_auto_period boolean := false;
  v_auto_month text := null;
  v_offset integer;
  v_summary jsonb;
  v_non_project_summary jsonb;
  v_total integer := 0;
  v_vendors jsonb := '[]'::jsonb;
  v_projects jsonb := '[]'::jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'view');
  v_today := (v_auth->>'authorization_date')::date;
  v_vis := v_auth->>'visibility_scope';
  v_can_view_shared := coalesce((v_auth->>'can_view_shared_advance')::boolean, false);

  if p_active_filter is null or p_active_filter not in ('all', 'active', 'inactive')
     or p_balance_filter is null or p_balance_filter not in ('all', 'payable', 'advance', 'nonzero', 'has_entries', 'uninitialized', 'overdue', 'unpaid_tax')
     or p_ledger_scope is null or p_ledger_scope not in ('all', 'PROJECT_ACCOUNTANT', 'LEGACY_UNALLOCATED')
     or p_page is null or p_page < 1 or p_page > 1000
     or p_page_size is null or p_page_size < 1 or p_page_size > 100 then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if v_tax_type is null then
    v_tax_type := 'all';
  elsif pg_catalog.lower(v_tax_type) = 'all' then
    v_tax_type := 'all';
  elsif pg_catalog.upper(v_tax_type) in ('VAT', 'TNCN', 'UNCLASSIFIED') then
    v_tax_type := pg_catalog.upper(v_tax_type);
  else
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if v_group_by is null or v_group_by not in ('partner', 'project') then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if p_contract_type is null or p_contract_type not in ('all', 'SEASONAL', 'OFFICIAL', 'UNCLASSIFIED') then
    raise exception 'VENDOR_FINANCE_CONTRACT_TYPE_INVALID'
      using errcode = '22023';
  end if;

  if p_project_id is not null and p_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'VENDOR_FINANCE_PROJECT_INVALID'
      using errcode = '22023';
  end if;

  if p_search is not null then
    v_search := pg_catalog.btrim(p_search);
    if v_search = '' or pg_catalog.length(v_search) > 120 or v_search ~ '[\x00-\x1F\x7F]' then
      raise exception 'VENDOR_FINANCE_SEARCH_INVALID'
        using errcode = '22023';
    end if;
  end if;

  if v_raw_period_mode is not null
     and v_raw_period_mode not in ('all', 'current', 'period', 'month', 'custom') then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if v_raw_period_mode is null then
    if p_period_id is not null then
      v_requested_period_mode := 'period';
    elsif p_from_date is not null or p_to_date is not null then
      v_requested_period_mode := 'custom';
    elsif v_month is not null then
      v_requested_period_mode := 'month';
    else
      v_requested_period_mode := 'all';
    end if;
  else
    v_requested_period_mode := v_raw_period_mode;
  end if;

  if v_requested_period_mode = 'all' then
    if p_period_id is not null or v_month is not null or p_from_date is not null or p_to_date is not null then
      raise exception 'VENDOR_FINANCE_DATE_INVALID'
        using errcode = '22023';
    end if;
    v_resolved_period_mode := 'all';
    v_overdue_cutoff := v_today;
    v_tax_cutoff := v_today;
    v_period_window := pg_catalog.jsonb_build_object(
      'mode', 'all',
      'period_id', null,
      'period_code', null,
      'label', 'Tất cả các kỳ',
      'start_date', null,
      'end_date', null,
      'status', null,
      'month', null
    );
  elsif v_requested_period_mode = 'current' then
    if p_period_id is not null or v_month is not null or p_from_date is not null or p_to_date is not null then
      raise exception 'VENDOR_FINANCE_DATE_INVALID'
        using errcode = '22023';
    end if;

    select p.*
      into v_auto_period
      from public.finance_accounting_periods p
     where p.status = 'OPEN'
       and v_today between p.start_date and p.end_date
     order by p.start_date desc, p.created_at desc
     limit 1;

    if found then
      v_has_auto_period := true;
    else
      select p.*
        into v_auto_period
        from public.finance_accounting_periods p
       where p.status = 'OPEN'
       order by (p.start_date <= v_today) desc, p.start_date desc, p.created_at desc
       limit 1;
      v_has_auto_period := found;
    end if;

    if v_has_auto_period then
      v_resolved_period_mode := 'period';
      v_eff_period_id := v_auto_period.period_id;
      v_start := v_auto_period.start_date;
      v_end := v_auto_period.end_date;
      v_overdue_cutoff := least(v_end, v_today);
      v_tax_cutoff := v_end;
      v_period_window := pg_catalog.jsonb_build_object(
        'mode', 'period',
        'period_id', v_auto_period.period_id,
        'period_code', v_auto_period.period_code,
        'label', v_auto_period.label,
        'start_date', v_start::text,
        'end_date', v_end::text,
        'status', v_auto_period.status,
        'month', null
      );
    else
      v_resolved_period_mode := 'month';
      v_eff_period_id := null;
      v_auto_month := pg_catalog.to_char(v_today, 'YYYY-MM');
      v_start := pg_catalog.date_trunc('month', v_today)::date;
      v_end := (v_start + interval '1 month' - interval '1 day')::date;
      v_overdue_cutoff := least(v_end, v_today);
      v_tax_cutoff := v_end;
      v_period_window := pg_catalog.jsonb_build_object(
        'mode', 'month',
        'period_id', null,
        'period_code', null,
        'label', 'Tháng ' || pg_catalog.to_char(v_today, 'MM/YYYY'),
        'start_date', v_start::text,
        'end_date', v_end::text,
        'status', null,
        'month', v_auto_month
      );
    end if;
  elsif v_requested_period_mode = 'period' then
    if p_period_id is null or v_month is not null or p_from_date is not null or p_to_date is not null then
      raise exception 'VENDOR_FINANCE_DATE_INVALID'
        using errcode = '22023';
    end if;
    v_raw_window := public.vendor_finance__internal_resolve_period_window(null, p_period_id, null, null, true);
    v_resolved_period_mode := 'period';
    v_eff_period_id := p_period_id;
    v_start := (v_raw_window->>'start_date')::date;
    v_end := (v_raw_window->>'end_date')::date;
    v_overdue_cutoff := least(v_end, v_today);
    v_tax_cutoff := v_end;
    v_period_window := v_raw_window || pg_catalog.jsonb_build_object('mode', 'period');
  elsif v_requested_period_mode = 'month' then
    if v_month is null or p_period_id is not null or p_from_date is not null or p_to_date is not null then
      raise exception 'VENDOR_FINANCE_DATE_INVALID'
        using errcode = '22023';
    end if;
    v_raw_window := public.vendor_finance__internal_resolve_period_window(v_month, null, null, null, true);
    v_resolved_period_mode := 'month';
    v_eff_period_id := null;
    v_start := (v_raw_window->>'start_date')::date;
    v_end := (v_raw_window->>'end_date')::date;
    v_overdue_cutoff := least(v_end, v_today);
    v_tax_cutoff := v_end;
    v_period_window := v_raw_window || pg_catalog.jsonb_build_object(
      'mode', 'month',
      'label', 'Tháng ' || pg_catalog.substr(v_month, 6, 2) || '/' || pg_catalog.substr(v_month, 1, 4)
    );
  else
    if p_from_date is null or p_to_date is null or p_period_id is not null or v_month is not null then
      raise exception 'VENDOR_FINANCE_DATE_INVALID'
        using errcode = '22023';
    end if;
    v_raw_window := public.vendor_finance__internal_resolve_period_window(null, null, p_from_date, p_to_date, true);
    v_resolved_period_mode := 'custom';
    v_eff_period_id := null;
    v_start := (v_raw_window->>'start_date')::date;
    v_end := (v_raw_window->>'end_date')::date;
    v_overdue_cutoff := least(v_end, v_today);
    v_tax_cutoff := v_end;
    v_period_window := v_raw_window || pg_catalog.jsonb_build_object(
      'mode', 'custom',
      'label', pg_catalog.to_char(v_start, 'DD/MM/YYYY') || ' - ' || pg_catalog.to_char(v_end, 'DD/MM/YYYY')
    );
  end if;

  if v_vis = 'PROJECT_SCOPED' then
    if p_ledger_scope = 'LEGACY_UNALLOCATED'
       or (p_accountant_user_id is not null and p_accountant_user_id <> p_app_user_id) then
      raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
        using errcode = '42501';
    end if;

    if p_project_id is not null and not exists (
      select 1
        from public.vendor_finance_project_accountants pa
       where pa.project_id = p_project_id
         and pa.accountant_user_id = p_app_user_id
         and pa.valid_from <= v_today
         and (pa.valid_to is null or pa.valid_to > v_today)
         and (pa.valid_to is null or pa.valid_to > pa.valid_from)
      union all
      select 1
        from public.vendor_finance_entries e
       where e.ledger_scope = 'PROJECT_ACCOUNTANT'
         and e.project_id = p_project_id
         and e.responsible_accountant_user_id = p_app_user_id
      union all
      select 1
        from public.vendor_finance_reconciliations r
       where r.ledger_scope = 'PROJECT_ACCOUNTANT'
         and r.project_id = p_project_id
         and r.responsible_accountant_user_id = p_app_user_id
    ) then
      raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
        using errcode = '42501';
    end if;
  end if;

  v_offset := (p_page - 1) * p_page_size;

  with partner_catalog as (
    select 'VENDOR'::text as partner_kind,
           v.vendor_id as partner_id,
           v.display_name,
           v.active,
           v.tax_type,
           v.default_tax_rate_bps
      from public.vendors v
     where v.vendor_id <> '__system_vendor__'
       and v_partner_kind in ('ALL', 'VENDOR')
    union all
    select 'COLLABORATOR'::text as partner_kind,
           c.collaborator_id as partner_id,
           c.display_name,
           c.active,
           c.tax_type,
           c.default_tax_rate_bps
      from public.collaborators c
     where c.collaborator_id <> '__system_vendor__'
       and v_partner_kind in ('ALL', 'COLLABORATOR')
  ),
  filtered_catalog as (
    select pc.*
      from partner_catalog pc
     where (
       v_tax_type = 'all'
       or (v_tax_type = 'UNCLASSIFIED' and pc.tax_type is null)
       or pc.tax_type = v_tax_type
     )
  ),
  candidate_subledgers as (
    select fc.partner_kind,
           fc.partner_id,
           'PROJECT_ACCOUNTANT'::text as ledger_scope,
           p.project_id,
           pa.accountant_user_id as accountant_ref,
           ct.contract_type
      from filtered_catalog fc
      join public.direct_entry_projects p on p.active = true
      join public.vendor_finance_project_accountants pa on pa.project_id = p.project_id
       and pa.valid_from <= v_today
       and (pa.valid_to is null or pa.valid_to > v_today)
       and (pa.valid_to is null or pa.valid_to > pa.valid_from)
       and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
      cross join (values ('SEASONAL'::text), ('OFFICIAL'::text)) as ct(contract_type)
     where fc.active = true
       and (
         p_project_id is not null
         or p_accountant_user_id is not null
         or p_ledger_scope = 'PROJECT_ACCOUNTANT'
         or p_contract_type in ('SEASONAL', 'OFFICIAL')
       )
       and (p_project_id is null or p.project_id = p_project_id)
       and (p_accountant_user_id is null or pa.accountant_user_id = p_accountant_user_id)
       and (v_vis = 'ALL' or pa.accountant_user_id = p_app_user_id)
    union
    select distinct e.partner_kind,
           coalesce(e.vendor_id, e.collaborator_id) as partner_id,
           e.ledger_scope,
           e.project_id,
           e.responsible_accountant_user_id as accountant_ref,
           e.contract_type
      from public.vendor_finance_entries e
      join filtered_catalog fc
        on fc.partner_kind = e.partner_kind
       and fc.partner_id = coalesce(e.vendor_id, e.collaborator_id)
     where (v_vis = 'ALL' or (e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id))
    union
    select distinct r.partner_kind,
           coalesce(r.vendor_id, r.collaborator_id) as partner_id,
           r.ledger_scope,
           r.project_id,
           r.responsible_accountant_user_id as accountant_ref,
           r.contract_type
      from public.vendor_finance_reconciliations r
      join filtered_catalog fc
        on fc.partner_kind = r.partner_kind
       and fc.partner_id = coalesce(r.vendor_id, r.collaborator_id)
     where (v_vis = 'ALL' or (r.ledger_scope = 'PROJECT_ACCOUNTANT' and r.responsible_accountant_user_id = p_app_user_id))
  ),
  filtered_subledgers as (
    select cs.*
      from candidate_subledgers cs
     where (p_ledger_scope = 'all' or cs.ledger_scope = p_ledger_scope)
       and (p_project_id is null or cs.project_id = p_project_id)
       and (p_accountant_user_id is null or cs.accountant_ref = p_accountant_user_id)
       and (p_contract_type = 'all' or cs.contract_type = p_contract_type)
  ),
  subledger_entries_raw as (
    select e.entry_id,
           e.partner_kind,
           coalesce(e.vendor_id, e.collaborator_id) as partner_id,
           e.ledger_scope,
           e.project_id,
           e.responsible_accountant_user_id as accountant_ref,
           e.contract_type,
           e.vendor_sequence,
           e.entry_type,
           e.amount_minor,
           e.balance_delta_minor,
           e.tax_type_snapshot,
           e.tax_amount_minor,
           e.tax_signed_delta_minor,
           e.effective_date,
           e.due_date,
           e.created_at,
           e.reverses_entry_id,
           coalesce(
             case
               when v_resolved_period_mode = 'all' then false
               when v_eff_period_id is not null then
                 ((e.period_id is not null and ep.end_date < v_start) or (e.period_id is null and e.effective_date < v_start))
               else e.effective_date < v_start
             end,
             false
           ) as is_before_window,
           coalesce(
             case
               when v_resolved_period_mode = 'all' then true
               when v_eff_period_id is not null then
                 ((e.period_id is not null and e.period_id = v_eff_period_id) or (e.period_id is null and e.effective_date >= v_start and e.effective_date <= v_end))
               else (e.effective_date >= v_start and e.effective_date <= v_end)
             end,
             false
           ) as is_in_window
      from public.vendor_finance_entries e
      left join public.finance_accounting_periods ep
        on ep.period_id = e.period_id
     where exists (
       select 1
         from filtered_subledgers fs
        where fs.partner_kind = e.partner_kind
          and fs.partner_id = coalesce(e.vendor_id, e.collaborator_id)
          and fs.ledger_scope = e.ledger_scope
          and fs.project_id is not distinct from e.project_id
          and fs.accountant_ref is not distinct from e.responsible_accountant_user_id
          and fs.contract_type = e.contract_type
     )
  ),
  subledger_entries as (
    select ser.*,
           coalesce(ser.is_before_window or ser.is_in_window, false) as is_up_to_end,
           coalesce(rev.entry_id is not null and rev.is_before_window, false) as is_reversed_before_window,
           coalesce(rev.entry_id is not null and (rev.is_before_window or rev.is_in_window), false) as is_reversed_as_of,
           coalesce(rev.entry_id is not null and rev.effective_date <= v_today, false) as is_reversed_as_of_today,
           case
             when ser.entry_type = 'REVERSAL' then 0
             when ser.is_in_window and not coalesce(rev.entry_id is not null and (rev.is_before_window or rev.is_in_window), false) then 1
             when ser.is_before_window
                  and not coalesce(rev.entry_id is not null and rev.is_before_window, false)
                  and coalesce(rev.entry_id is not null and (rev.is_before_window or rev.is_in_window), false) then -1
             else 0
           end as period_sign,
           coalesce(ts_agg.settled_in_window_num, 0::numeric) as settled_tax_in_window_num,
           coalesce(ts_agg.settled_as_of_num, 0::numeric) as settled_tax_as_of_num
      from subledger_entries_raw ser
      left join subledger_entries_raw rev
        on rev.reverses_entry_id = ser.entry_id
      left join lateral (
        select coalesce(pg_catalog.sum(tsi.signed_settled_tax_minor::numeric) filter (
                 where case
                   when v_resolved_period_mode = 'all' then tsi.paid_date <= v_tax_cutoff
                   else (tsi.paid_date >= v_start and tsi.paid_date <= v_end)
                 end
               ), 0::numeric) as settled_in_window_num,
               coalesce(pg_catalog.sum(tsi.signed_settled_tax_minor::numeric) filter (
                 where tsi.paid_date <= v_tax_cutoff
               ), 0::numeric) as settled_as_of_num
          from public.vendor_finance_tax_settlement_items tsi
         where ser.tax_amount_minor > 0
           and ser.entry_type <> 'REVERSAL'
           and tsi.entry_id = ser.entry_id
      ) ts_agg on true
  ),
  subledger_entry_metrics as (
    select se.partner_kind,
           se.partner_id,
           se.ledger_scope,
           se.project_id,
           se.accountant_ref,
           se.contract_type,
           count(*)::integer as entry_count,
           count(*) filter (where se.is_in_window)::integer as period_entry_count,
           coalesce(bool_or(se.entry_type in ('OPENING_PAYABLE', 'OPENING_ADVANCE')), false) as has_opening_entry,
           max(se.effective_date) as last_effective_date,
           max(se.created_at) as last_entry_at,
           case
             when v_resolved_period_mode = 'all' then 0::numeric
             else coalesce(sum(
               case
                 when se.entry_type = 'REVERSAL' then 0::numeric
                 else (
                   (case when se.is_before_window and not se.is_reversed_before_window then 1 else 0 end)
                   + (case when se.entry_type in ('OPENING_PAYABLE', 'OPENING_ADVANCE') then se.period_sign else 0 end)
                 )::numeric * se.balance_delta_minor::numeric
               end
             ), 0::numeric)
           end as opening_balance_num,
           coalesce(sum(
             case
               when v_resolved_period_mode = 'all'
                    and se.entry_type in ('OPENING_PAYABLE', 'DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE')
                 then se.period_sign::numeric * se.balance_delta_minor::numeric
               when v_resolved_period_mode <> 'all'
                    and se.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE')
                 then se.period_sign::numeric * se.balance_delta_minor::numeric
               else 0::numeric
             end
           ), 0::numeric) as period_payable_num,
           coalesce(sum(
             case
               when v_resolved_period_mode = 'all'
                    and se.effective_date <= v_tax_cutoff
                    and se.entry_type in ('OPENING_PAYABLE', 'DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE')
                 then se.period_sign::numeric * se.tax_signed_delta_minor::numeric
               when v_resolved_period_mode <> 'all'
                    and se.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE')
                 then se.period_sign::numeric * se.tax_signed_delta_minor::numeric
               else 0::numeric
             end
           ), 0::numeric) as period_tax_num,
           coalesce(sum(
             case
               when se.tax_type_snapshot = 'VAT'
                    and (
                      (v_resolved_period_mode = 'all' and se.effective_date <= v_tax_cutoff and se.entry_type in ('OPENING_PAYABLE', 'DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE'))
                      or (v_resolved_period_mode <> 'all' and se.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE'))
                    )
                 then se.period_sign::numeric * se.tax_signed_delta_minor::numeric
               else 0::numeric
             end
           ), 0::numeric) as period_vat_tax_num,
           coalesce(sum(
             case
               when se.tax_type_snapshot = 'TNCN'
                    and (
                      (v_resolved_period_mode = 'all' and se.effective_date <= v_tax_cutoff and se.entry_type in ('OPENING_PAYABLE', 'DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE'))
                      or (v_resolved_period_mode <> 'all' and se.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE'))
                    )
                 then se.period_sign::numeric * se.tax_signed_delta_minor::numeric
               else 0::numeric
             end
           ), 0::numeric) as period_tncn_tax_num,
           coalesce(sum(se.settled_tax_in_window_num) filter (where se.entry_type <> 'REVERSAL'), 0::numeric) as period_tax_paid_num,
           greatest(
             0::numeric,
             coalesce(sum(se.tax_signed_delta_minor::numeric) filter (
               where se.tax_type_snapshot = 'VAT'
                 and se.entry_type <> 'REVERSAL'
                 and (
                   (v_resolved_period_mode = 'all' and se.effective_date <= v_tax_cutoff and not se.is_reversed_as_of_today)
                   or (v_resolved_period_mode <> 'all' and se.is_up_to_end and not se.is_reversed_as_of)
                 )
             ), 0::numeric)
             - coalesce(sum(se.settled_tax_as_of_num) filter (
               where se.tax_type_snapshot = 'VAT'
                 and se.entry_type <> 'REVERSAL'
                 and (
                   (v_resolved_period_mode = 'all' and se.effective_date <= v_tax_cutoff and not se.is_reversed_as_of_today)
                   or (v_resolved_period_mode <> 'all' and se.is_up_to_end and not se.is_reversed_as_of)
                 )
             ), 0::numeric)
           ) as unpaid_vat_tax_num,
           greatest(
             0::numeric,
             coalesce(sum(se.tax_signed_delta_minor::numeric) filter (
               where se.tax_type_snapshot = 'TNCN'
                 and se.entry_type <> 'REVERSAL'
                 and (
                   (v_resolved_period_mode = 'all' and se.effective_date <= v_tax_cutoff and not se.is_reversed_as_of_today)
                   or (v_resolved_period_mode <> 'all' and se.is_up_to_end and not se.is_reversed_as_of)
                 )
             ), 0::numeric)
             - coalesce(sum(se.settled_tax_as_of_num) filter (
               where se.tax_type_snapshot = 'TNCN'
                 and se.entry_type <> 'REVERSAL'
                 and (
                   (v_resolved_period_mode = 'all' and se.effective_date <= v_tax_cutoff and not se.is_reversed_as_of_today)
                   or (v_resolved_period_mode <> 'all' and se.is_up_to_end and not se.is_reversed_as_of)
                 )
             ), 0::numeric)
           ) as unpaid_tncn_tax_num,
           count(*) filter (
             where se.entry_type <> 'REVERSAL'
               and se.tax_signed_delta_minor > 0
               and se.settled_tax_as_of_num <= 0::numeric
               and (
                 (v_resolved_period_mode = 'all' and se.effective_date <= v_tax_cutoff and not se.is_reversed_as_of_today)
                 or (v_resolved_period_mode <> 'all' and se.is_up_to_end and not se.is_reversed_as_of)
               )
           )::integer as unpaid_tax_entry_count,
           coalesce(sum(
             case
               when v_resolved_period_mode = 'all'
                    and se.entry_type in ('OPENING_ADVANCE', 'PAYMENT_RECORDED', 'ADVANCE_OFFSET_RECORDED', 'ADVANCE_RECORDED')
                 then se.period_sign::numeric * (-se.balance_delta_minor::numeric)
               when v_resolved_period_mode <> 'all'
                    and se.entry_type in ('PAYMENT_RECORDED', 'ADVANCE_OFFSET_RECORDED', 'ADVANCE_RECORDED')
                 then se.period_sign::numeric * (-se.balance_delta_minor::numeric)
               else 0::numeric
             end
           ), 0::numeric) as period_paid_num,
           coalesce(sum(
             case
               when se.entry_type = 'PAYMENT_RECORDED'
                 then se.period_sign::numeric * (-se.balance_delta_minor::numeric)
               else 0::numeric
             end
           ), 0::numeric) as period_payment_num,
           coalesce(sum(
             case
               when v_resolved_period_mode = 'all'
                    and se.entry_type in ('OPENING_ADVANCE', 'ADVANCE_OFFSET_RECORDED', 'ADVANCE_RECORDED')
                 then se.period_sign::numeric * (-se.balance_delta_minor::numeric)
               when v_resolved_period_mode <> 'all'
                    and se.entry_type in ('ADVANCE_OFFSET_RECORDED', 'ADVANCE_RECORDED')
                 then se.period_sign::numeric * (-se.balance_delta_minor::numeric)
               else 0::numeric
             end
           ), 0::numeric) as period_advance_offset_num,
           coalesce(sum(se.balance_delta_minor::numeric) filter (
             where se.entry_type <> 'REVERSAL'
               and se.is_up_to_end
               and not se.is_reversed_as_of
           ), 0::numeric) as closing_balance_num
      from subledger_entries se
     group by se.partner_kind, se.partner_id, se.ledger_scope, se.project_id, se.accountant_ref, se.contract_type
  ),
  active_entries as (
    select se.entry_id,
           se.partner_kind,
           se.partner_id,
           se.ledger_scope,
           se.project_id,
           se.accountant_ref,
           se.contract_type,
           se.vendor_sequence,
           se.entry_type,
           se.amount_minor,
           se.balance_delta_minor,
           se.effective_date,
           se.due_date
      from subledger_entries se
     where se.entry_type <> 'REVERSAL'
       and (
         (v_resolved_period_mode = 'all' and se.effective_date <= v_today and not se.is_reversed_as_of_today)
         or (v_resolved_period_mode <> 'all' and se.is_up_to_end and not se.is_reversed_as_of)
       )
  ),
  subledger_reductions as (
    select ae.partner_kind,
           ae.partner_id,
           ae.ledger_scope,
           ae.project_id,
           ae.accountant_ref,
           ae.contract_type,
           coalesce(sum(ae.amount_minor::numeric) filter (where ae.balance_delta_minor < 0), 0::numeric) as total_reduction_num
      from active_entries ae
     group by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
  ),
  charge_fifo as (
    select ae.entry_id,
           ae.partner_kind,
           ae.partner_id,
           ae.ledger_scope,
           ae.project_id,
           ae.accountant_ref,
           ae.contract_type,
           ae.due_date,
           (
             ae.amount_minor::numeric - greatest(
               0::numeric,
               least(
                 ae.amount_minor::numeric,
                 coalesce(sr.total_reduction_num, 0::numeric) - (
                   sum(ae.amount_minor::numeric) over (
                     partition by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
                     order by ae.effective_date asc, ae.vendor_sequence asc
                     rows between unbounded preceding and current row
                   ) - ae.amount_minor::numeric
                 )
               )
             )
           ) as remaining_payable_num
      from active_entries ae
      left join subledger_reductions sr
        on sr.partner_kind = ae.partner_kind
       and sr.partner_id = ae.partner_id
       and sr.ledger_scope = ae.ledger_scope
       and sr.project_id is not distinct from ae.project_id
       and sr.accountant_ref is not distinct from ae.accountant_ref
       and sr.contract_type = ae.contract_type
     where ae.balance_delta_minor > 0
  ),
  subledger_overdue as (
    select cf.partner_kind,
           cf.partner_id,
           cf.ledger_scope,
           cf.project_id,
           cf.accountant_ref,
           cf.contract_type,
           coalesce(sum(cf.remaining_payable_num) filter (
             where cf.remaining_payable_num > 0
               and cf.due_date is not null
               and cf.due_date < v_overdue_cutoff
           ), 0::numeric) as overdue_payable_num,
           count(*) filter (
             where cf.remaining_payable_num > 0
               and cf.due_date is not null
               and cf.due_date < v_overdue_cutoff
           )::integer as overdue_entry_count
      from charge_fifo cf
     group by cf.partner_kind, cf.partner_id, cf.ledger_scope, cf.project_id, cf.accountant_ref, cf.contract_type
  ),
  subledger_rollups as (
    select fs.partner_kind,
           fs.partner_id,
           fc.display_name as partner_display_name,
           fc.active as partner_active,
           fc.tax_type as partner_tax_type,
           fc.default_tax_rate_bps as partner_default_tax_rate_bps,
           fs.ledger_scope,
           fs.project_id,
           p.display_name as project_display_name,
           coalesce(p.active, false) as project_active,
           fs.accountant_ref,
           case
             when fs.accountant_ref is null then null
             else public.vendor_finance__internal_actor_display_name(fs.accountant_ref)
           end as accountant_display_name,
           fs.contract_type,
           coalesce(sem.opening_balance_num, 0::numeric) as opening_balance_num,
           coalesce(sem.period_payable_num, 0::numeric) as period_payable_num,
           coalesce(sem.period_tax_num, 0::numeric) as period_tax_num,
           coalesce(sem.period_vat_tax_num, 0::numeric) as period_vat_tax_num,
           coalesce(sem.period_tncn_tax_num, 0::numeric) as period_tncn_tax_num,
           coalesce(sem.period_tax_paid_num, 0::numeric) as period_tax_paid_num,
           (coalesce(sem.unpaid_vat_tax_num, 0::numeric) + coalesce(sem.unpaid_tncn_tax_num, 0::numeric)) as unpaid_tax_num,
           coalesce(sem.unpaid_vat_tax_num, 0::numeric) as unpaid_vat_tax_num,
           coalesce(sem.unpaid_tncn_tax_num, 0::numeric) as unpaid_tncn_tax_num,
           coalesce(sem.unpaid_tax_entry_count, 0)::integer as unpaid_tax_entry_count,
           coalesce(sem.period_paid_num, 0::numeric) as period_paid_num,
           coalesce(sem.period_payment_num, 0::numeric) as period_payment_num,
           coalesce(sem.period_advance_offset_num, 0::numeric) as period_advance_offset_num,
           coalesce(sem.closing_balance_num, 0::numeric) as current_balance_num,
           coalesce(so.overdue_payable_num, 0::numeric) as overdue_payable_num,
           coalesce(so.overdue_entry_count, 0)::integer as overdue_entry_count,
           coalesce(sem.entry_count, 0)::integer as entry_count,
           coalesce(sem.period_entry_count, 0)::integer as period_entry_count,
           coalesce(sem.has_opening_entry, false) as has_opening_entry,
           sem.last_effective_date,
           sem.last_entry_at,
           rec.last_reconciled_as_of_date
      from filtered_subledgers fs
      join filtered_catalog fc
        on fc.partner_kind = fs.partner_kind
       and fc.partner_id = fs.partner_id
      left join public.direct_entry_projects p on p.project_id = fs.project_id
      left join subledger_entry_metrics sem
        on sem.partner_kind = fs.partner_kind
       and sem.partner_id = fs.partner_id
       and sem.ledger_scope = fs.ledger_scope
       and sem.project_id is not distinct from fs.project_id
       and sem.accountant_ref is not distinct from fs.accountant_ref
       and sem.contract_type = fs.contract_type
      left join subledger_overdue so
        on so.partner_kind = fs.partner_kind
       and so.partner_id = fs.partner_id
       and so.ledger_scope = fs.ledger_scope
       and so.project_id is not distinct from fs.project_id
       and so.accountant_ref is not distinct from fs.accountant_ref
       and so.contract_type = fs.contract_type
      left join lateral (
        select r.as_of_date as last_reconciled_as_of_date
          from public.vendor_finance_reconciliations r
         where r.partner_kind = fs.partner_kind
           and coalesce(r.vendor_id, r.collaborator_id) = fs.partner_id
           and r.ledger_scope = fs.ledger_scope
           and r.project_id is not distinct from fs.project_id
           and r.responsible_accountant_user_id is not distinct from fs.accountant_ref
           and r.contract_type = fs.contract_type
         order by r.as_of_date desc, r.created_at desc, r.reconciliation_id desc
         limit 1
      ) rec on true
  ),
  visible_partners as (
    select fc.partner_kind,
           fc.partner_id,
           fc.display_name,
           fc.active,
           fc.tax_type,
           fc.default_tax_rate_bps
      from filtered_catalog fc
     where exists (
             select 1 from subledger_rollups sr
              where sr.partner_kind = fc.partner_kind and sr.partner_id = fc.partner_id
           )
        or (
          p_project_id is null
          and p_accountant_user_id is null
          and p_ledger_scope = 'all'
          and p_contract_type = 'all'
          and (
            v_vis = 'ALL'
            or (
              fc.active = true
              and exists (
                select 1
                  from public.vendor_finance_project_accountants pa
                  join public.direct_entry_projects p
                    on p.project_id = pa.project_id
                   and p.active = true
                 where pa.accountant_user_id = p_app_user_id
                   and pa.valid_from <= v_today
                   and (pa.valid_to is null or pa.valid_to > v_today)
                   and (pa.valid_to is null or pa.valid_to > pa.valid_from)
                   and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
              )
            )
          )
        )
  ),
  partner_rollups as (
    select vp.partner_kind,
           vp.partner_id,
           vp.display_name,
           vp.active,
           vp.tax_type,
           vp.default_tax_rate_bps,
           coalesce(agg.sub_ledger_count, 0)::integer as sub_ledger_count,
           coalesce(agg.opening_balance_total_num, 0::numeric) as opening_balance_total_num,
           coalesce(agg.period_payable_total_num, 0::numeric) as period_payable_total_num,
           coalesce(agg.period_tax_total_num, 0::numeric) as period_tax_total_num,
           coalesce(agg.period_vat_tax_total_num, 0::numeric) as period_vat_tax_total_num,
           coalesce(agg.period_tncn_tax_total_num, 0::numeric) as period_tncn_tax_total_num,
           coalesce(agg.period_tax_paid_total_num, 0::numeric) as period_tax_paid_total_num,
           coalesce(agg.unpaid_tax_num, 0::numeric) as unpaid_tax_num,
           coalesce(agg.unpaid_vat_tax_num, 0::numeric) as unpaid_vat_tax_num,
           coalesce(agg.unpaid_tncn_tax_num, 0::numeric) as unpaid_tncn_tax_num,
           coalesce(agg.unpaid_tax_entry_count, 0)::integer as unpaid_tax_entry_count,
           coalesce(agg.period_paid_total_num, 0::numeric) as period_paid_total_num,
           coalesce(agg.payable_total_num, 0::numeric) as payable_total_num,
           coalesce(agg.advance_total_num, 0::numeric) as advance_total_num,
           coalesce(agg.overdue_payable_num, 0::numeric) as overdue_payable_num,
           coalesce(agg.overdue_entry_count, 0)::integer as overdue_entry_count,
           case
             when v_can_view_shared then coalesce(sh.balance_as_of_minor, 0)::bigint
             else 0::bigint
           end as shared_advance_balance_minor,
           case
             when v_can_view_shared then coalesce(sh_cnt.movement_count, 0)::integer
             else 0::integer
           end as shared_advance_movement_count,
           coalesce(agg.single_balance_num, 0::numeric) as single_balance_num,
           coalesce(agg.entry_count, 0)::integer as entry_count,
           coalesce(agg.period_entry_count, 0)::integer as period_entry_count,
           coalesce(agg.has_opening_entry, false) as has_opening_entry,
           agg.last_effective_date,
           agg.last_entry_at,
           agg.last_reconciled_as_of_date,
           coalesce(agg.sub_ledgers_json, '[]'::jsonb) as sub_ledgers_json
      from visible_partners vp
      left join lateral (
        select greatest(
                 0::bigint,
                 pg_catalog.trunc(coalesce(sum(m.balance_delta_minor::numeric), 0::numeric), 0)::bigint
               ) as balance_as_of_minor
          from public.vendor_finance_shared_advance_movements m
         where v_can_view_shared
           and m.partner_kind = vp.partner_kind
           and coalesce(m.vendor_id, m.collaborator_id) = vp.partner_id
           and (v_resolved_period_mode = 'all' or m.effective_date <= v_end)
      ) sh on true
      left join lateral (
        select count(*)::integer as movement_count
          from public.vendor_finance_shared_advance_movements m
         where v_can_view_shared
           and m.partner_kind = vp.partner_kind
           and coalesce(m.vendor_id, m.collaborator_id) = vp.partner_id
      ) sh_cnt on true
      left join lateral (
        select count(*)::integer as sub_ledger_count,
               coalesce(sum(sr.opening_balance_num), 0::numeric) as opening_balance_total_num,
               coalesce(sum(sr.period_payable_num), 0::numeric) as period_payable_total_num,
               coalesce(sum(sr.period_tax_num), 0::numeric) as period_tax_total_num,
               coalesce(sum(sr.period_vat_tax_num), 0::numeric) as period_vat_tax_total_num,
               coalesce(sum(sr.period_tncn_tax_num), 0::numeric) as period_tncn_tax_total_num,
               coalesce(sum(sr.period_tax_paid_num), 0::numeric) as period_tax_paid_total_num,
               coalesce(sum(sr.unpaid_tax_num), 0::numeric) as unpaid_tax_num,
               coalesce(sum(sr.unpaid_vat_tax_num), 0::numeric) as unpaid_vat_tax_num,
               coalesce(sum(sr.unpaid_tncn_tax_num), 0::numeric) as unpaid_tncn_tax_num,
               coalesce(sum(sr.unpaid_tax_entry_count), 0)::integer as unpaid_tax_entry_count,
               coalesce(sum(sr.period_paid_num), 0::numeric) as period_paid_total_num,
               coalesce(sum(sr.current_balance_num) filter (where sr.current_balance_num > 0), 0::numeric) as payable_total_num,
               coalesce(sum((-sr.current_balance_num)) filter (where sr.current_balance_num < 0), 0::numeric) as advance_total_num,
               coalesce(sum(sr.overdue_payable_num), 0::numeric) as overdue_payable_num,
               coalesce(sum(sr.overdue_entry_count), 0)::integer as overdue_entry_count,
               case when count(*) = 1 then max(sr.current_balance_num) else 0::numeric end as single_balance_num,
               coalesce(sum(sr.entry_count), 0)::integer as entry_count,
               coalesce(sum(sr.period_entry_count), 0)::integer as period_entry_count,
               coalesce(bool_or(sr.has_opening_entry), false) as has_opening_entry,
               max(sr.last_effective_date) as last_effective_date,
               max(sr.last_entry_at) as last_entry_at,
               max(sr.last_reconciled_as_of_date) as last_reconciled_as_of_date,
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'partner_kind', sr.partner_kind,
                   'partner_id', sr.partner_id,
                   'ledger_scope', sr.ledger_scope,
                   'project_id', sr.project_id,
                   'project_display_name', sr.project_display_name,
                   'accountant_ref', sr.accountant_ref,
                   'responsible_accountant_display_name', sr.accountant_display_name,
                   'contract_type', sr.contract_type,
                   'opening_balance_minor', pg_catalog.trunc(sr.opening_balance_num, 0)::text,
                   'period_payable_minor', pg_catalog.trunc(sr.period_payable_num, 0)::text,
                   'period_tax_minor', pg_catalog.trunc(sr.period_tax_num, 0)::text,
                   'period_vat_tax_minor', pg_catalog.trunc(sr.period_vat_tax_num, 0)::text,
                   'period_tncn_tax_minor', pg_catalog.trunc(sr.period_tncn_tax_num, 0)::text,
                   'period_tax_paid_minor', pg_catalog.trunc(sr.period_tax_paid_num, 0)::text,
                   'unpaid_tax_minor', pg_catalog.trunc(sr.unpaid_tax_num, 0)::text,
                   'unpaid_vat_tax_minor', pg_catalog.trunc(sr.unpaid_vat_tax_num, 0)::text,
                   'unpaid_tncn_tax_minor', pg_catalog.trunc(sr.unpaid_tncn_tax_num, 0)::text,
                   'unpaid_tax_entry_count', sr.unpaid_tax_entry_count,
                   'period_paid_minor', pg_catalog.trunc(sr.period_paid_num, 0)::text,
                   'period_payment_minor', pg_catalog.trunc(sr.period_payment_num, 0)::text,
                   'period_advance_offset_minor', pg_catalog.trunc(sr.period_advance_offset_num, 0)::text,
                   'period_entry_count', sr.period_entry_count,
                   'current_balance_minor', pg_catalog.trunc(sr.current_balance_num, 0)::text,
                   'balance_direction', case
                     when sr.current_balance_num > 0 then 'PAYABLE'
                     when sr.current_balance_num < 0 then 'ADVANCE'
                     else 'BALANCED'
                   end,
                   'overdue_payable_minor', pg_catalog.trunc(sr.overdue_payable_num, 0)::text,
                   'overdue_entry_count', sr.overdue_entry_count,
                   'entry_count', sr.entry_count,
                   'has_opening_entry', sr.has_opening_entry,
                   'eligible_for_opening', false,
                   'last_reconciled_as_of_date', case
                     when sr.last_reconciled_as_of_date is null then null
                     else sr.last_reconciled_as_of_date::text
                   end
                 )
                 order by
                   (sr.ledger_scope <> 'PROJECT_ACCOUNTANT') asc,
                   pg_catalog.lower(coalesce(sr.project_display_name, '')) asc,
                   coalesce(sr.project_id, '') asc,
                   pg_catalog.lower(coalesce(sr.accountant_display_name, '')) asc,
                   case sr.contract_type
                     when 'SEASONAL' then 1
                     when 'OFFICIAL' then 2
                     else 3
                   end asc
               ) as sub_ledgers_json
          from subledger_rollups sr
         where sr.partner_kind = vp.partner_kind
           and sr.partner_id = vp.partner_id
      ) agg on true
  ),
  filtered_partners as (
    select pr.*
      from partner_rollups pr
     where (
       p_active_filter = 'all'
       or (p_active_filter = 'active' and pr.active = true)
       or (p_active_filter = 'inactive' and pr.active = false)
     )
       and (
       p_balance_filter = 'all'
       or (p_balance_filter = 'payable' and pr.payable_total_num > 0)
       or (p_balance_filter = 'advance' and (pr.advance_total_num > 0 or pr.shared_advance_balance_minor > 0))
       or (p_balance_filter = 'nonzero' and (pr.payable_total_num > 0 or pr.advance_total_num > 0 or pr.shared_advance_balance_minor > 0))
       or (p_balance_filter = 'has_entries' and (pr.entry_count > 0 or pr.shared_advance_movement_count > 0))
       or (p_balance_filter = 'uninitialized' and pr.entry_count = 0 and pr.shared_advance_movement_count = 0)
       or (p_balance_filter = 'overdue' and pr.overdue_payable_num > 0)
       or (p_balance_filter = 'unpaid_tax' and pr.unpaid_tax_num > 0)
     )
       and (not v_overdue_only or pr.overdue_payable_num > 0)
       and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(pr.partner_id), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(pr.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
     )
  ),
  eligible_project_subledgers as (
    select sr.*
      from subledger_rollups sr
     where sr.ledger_scope = 'PROJECT_ACCOUNTANT'
       and sr.project_id is not null
       and (
         p_active_filter = 'all'
         or (p_active_filter = 'active' and sr.partner_active = true)
         or (p_active_filter = 'inactive' and sr.partner_active = false)
       )
       and (
         v_search is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(sr.project_id), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(sr.project_display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(sr.partner_id), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(sr.partner_display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
       )
  ),
  project_rollups as (
    select sr.project_id,
           max(sr.project_display_name) as project_display_name,
           bool_or(sr.project_active) as project_active,
           count(distinct (sr.partner_kind || '|' || sr.partner_id))::integer as partner_count,
           count(*)::integer as sub_ledger_count,
           coalesce(sum(sr.opening_balance_num), 0::numeric) as opening_balance_total_num,
           coalesce(sum(sr.period_payable_num), 0::numeric) as period_payable_total_num,
           coalesce(sum(sr.period_tax_num), 0::numeric) as period_tax_total_num,
           coalesce(sum(sr.period_vat_tax_num), 0::numeric) as period_vat_tax_total_num,
           coalesce(sum(sr.period_tncn_tax_num), 0::numeric) as period_tncn_tax_total_num,
           coalesce(sum(sr.period_tax_paid_num), 0::numeric) as period_tax_paid_total_num,
           coalesce(sum(sr.unpaid_tax_num), 0::numeric) as unpaid_tax_num,
           coalesce(sum(sr.unpaid_vat_tax_num), 0::numeric) as unpaid_vat_tax_num,
           coalesce(sum(sr.unpaid_tncn_tax_num), 0::numeric) as unpaid_tncn_tax_num,
           coalesce(sum(sr.unpaid_tax_entry_count), 0)::integer as unpaid_tax_entry_count,
           coalesce(sum(sr.period_paid_num), 0::numeric) as period_paid_total_num,
           coalesce(sum(sr.current_balance_num) filter (where sr.current_balance_num > 0), 0::numeric) as payable_total_num,
           coalesce(sum((-sr.current_balance_num)) filter (where sr.current_balance_num < 0), 0::numeric) as advance_total_num,
           coalesce(sum(sr.overdue_payable_num), 0::numeric) as overdue_payable_num,
           coalesce(sum(sr.overdue_entry_count), 0)::integer as overdue_entry_count,
           coalesce(sum(sr.entry_count), 0)::integer as entry_count,
           coalesce(sum(sr.period_entry_count), 0)::integer as period_entry_count,
           max(sr.last_effective_date) as last_effective_date,
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'partner_kind', sr.partner_kind,
               'partner_id', sr.partner_id,
               'partner_display_name', sr.partner_display_name,
               'partner_active', sr.partner_active,
               'tax_type', sr.partner_tax_type,
               'default_tax_rate_bps', sr.partner_default_tax_rate_bps,
               'ledger_scope', sr.ledger_scope,
               'accountant_ref', sr.accountant_ref,
               'responsible_accountant_display_name', sr.accountant_display_name,
               'contract_type', sr.contract_type,
               'opening_balance_minor', pg_catalog.trunc(sr.opening_balance_num, 0)::text,
               'period_payable_minor', pg_catalog.trunc(sr.period_payable_num, 0)::text,
               'period_tax_minor', pg_catalog.trunc(sr.period_tax_num, 0)::text,
               'period_vat_tax_minor', pg_catalog.trunc(sr.period_vat_tax_num, 0)::text,
               'period_tncn_tax_minor', pg_catalog.trunc(sr.period_tncn_tax_num, 0)::text,
               'period_tax_paid_minor', pg_catalog.trunc(sr.period_tax_paid_num, 0)::text,
               'unpaid_tax_minor', pg_catalog.trunc(sr.unpaid_tax_num, 0)::text,
               'unpaid_vat_tax_minor', pg_catalog.trunc(sr.unpaid_vat_tax_num, 0)::text,
               'unpaid_tncn_tax_minor', pg_catalog.trunc(sr.unpaid_tncn_tax_num, 0)::text,
               'unpaid_tax_entry_count', sr.unpaid_tax_entry_count,
               'period_paid_minor', pg_catalog.trunc(sr.period_paid_num, 0)::text,
               'period_payment_minor', pg_catalog.trunc(sr.period_payment_num, 0)::text,
               'period_advance_offset_minor', pg_catalog.trunc(sr.period_advance_offset_num, 0)::text,
               'period_entry_count', sr.period_entry_count,
               'current_balance_minor', pg_catalog.trunc(sr.current_balance_num, 0)::text,
               'balance_direction', case
                 when sr.current_balance_num > 0 then 'PAYABLE'
                 when sr.current_balance_num < 0 then 'ADVANCE'
                 else 'BALANCED'
               end,
               'overdue_payable_minor', pg_catalog.trunc(sr.overdue_payable_num, 0)::text,
               'overdue_entry_count', sr.overdue_entry_count,
               'entry_count', sr.entry_count,
               'last_reconciled_as_of_date', case
                 when sr.last_reconciled_as_of_date is null then null
                 else sr.last_reconciled_as_of_date::text
               end
             )
             order by
               pg_catalog.abs(sr.current_balance_num) desc,
               sr.partner_kind asc,
               pg_catalog.lower(sr.partner_display_name) asc,
               sr.partner_id asc,
               case sr.contract_type
                 when 'SEASONAL' then 1
                 when 'OFFICIAL' then 2
                 else 3
               end asc
           ) as sub_ledgers_json
      from eligible_project_subledgers sr
     group by sr.project_id
  ),
  filtered_projects as (
    select pj.*
      from project_rollups pj
     where (
       p_balance_filter = 'all'
       or (p_balance_filter = 'payable' and pj.payable_total_num > 0)
       or (p_balance_filter = 'advance' and pj.advance_total_num > 0)
       or (p_balance_filter = 'nonzero' and (pj.payable_total_num > 0 or pj.advance_total_num > 0))
       or (p_balance_filter = 'has_entries' and pj.entry_count > 0)
       or (p_balance_filter = 'uninitialized' and pj.entry_count = 0)
       or (p_balance_filter = 'overdue' and pj.overdue_payable_num > 0)
       or (p_balance_filter = 'unpaid_tax' and pj.unpaid_tax_num > 0)
     )
       and (not v_overdue_only or pj.overdue_payable_num > 0)
  ),
  project_mode_subledgers as (
    select sr.*
      from eligible_project_subledgers sr
     where v_group_by = 'project'
       and sr.project_id in (select fp.project_id from filtered_projects fp)
  ),
  project_mode_legacy_subledgers as (
    select sr.*
      from subledger_rollups sr
     where v_group_by = 'project'
       and sr.ledger_scope = 'LEGACY_UNALLOCATED'
       and p_project_id is null
       and exists (
         select 1
           from filtered_partners fp
          where fp.partner_kind = sr.partner_kind
            and fp.partner_id = sr.partner_id
       )
  ),
  summary_subledgers as (
    select sr.*
      from subledger_rollups sr
     where v_group_by = 'partner'
       and exists (
         select 1
           from filtered_partners fp
          where fp.partner_kind = sr.partner_kind
            and fp.partner_id = sr.partner_id
       )
    union all
    select pms.*
      from project_mode_subledgers pms
    union all
    select pml.*
      from project_mode_legacy_subledgers pml
  ),
  summary_partners as (
    select pr.partner_kind,
           pr.partner_id,
           pr.shared_advance_balance_minor,
           pr.shared_advance_movement_count
      from partner_rollups pr
     where v_group_by = 'project'
       and (
         exists (
           select 1
             from project_mode_subledgers pms
            where pms.partner_kind = pr.partner_kind
              and pms.partner_id = pr.partner_id
         )
         or (
           p_project_id is null
           and exists (
             select 1
               from filtered_partners fp
              where fp.partner_kind = pr.partner_kind
                and fp.partner_id = pr.partner_id
           )
         )
       )
  ),
  summary_partner_stats as (
    select fp.partner_kind,
           fp.partner_id,
           fp.payable_total_num,
           fp.advance_total_num,
           fp.shared_advance_balance_minor,
           fp.shared_advance_movement_count,
           fp.overdue_payable_num,
           fp.unpaid_tax_num,
           fp.entry_count
      from filtered_partners fp
     where v_group_by = 'partner'
    union all
    select sp.partner_kind,
           sp.partner_id,
           coalesce(sum(ss.current_balance_num) filter (where ss.current_balance_num > 0), 0::numeric) as payable_total_num,
           coalesce(sum((-ss.current_balance_num)) filter (where ss.current_balance_num < 0), 0::numeric) as advance_total_num,
           coalesce(max(sp.shared_advance_balance_minor), 0::bigint) as shared_advance_balance_minor,
           coalesce(max(sp.shared_advance_movement_count), 0)::integer as shared_advance_movement_count,
           coalesce(sum(ss.overdue_payable_num), 0::numeric) as overdue_payable_num,
           coalesce(sum(ss.unpaid_tax_num), 0::numeric) as unpaid_tax_num,
           coalesce(sum(ss.entry_count), 0)::integer as entry_count
      from summary_partners sp
      left join summary_subledgers ss
        on ss.partner_kind = sp.partner_kind
       and ss.partner_id = sp.partner_id
     group by sp.partner_kind, sp.partner_id
  ),
  company_summary as (
    select coalesce((
             select sum(sr.opening_balance_num)
               from summary_subledgers sr
           ), 0::numeric) as total_opening_balance_num,
           coalesce((
             select sum(sr.period_payable_num)
               from summary_subledgers sr
           ), 0::numeric) as total_period_payable_num,
           coalesce((
             select sum(sr.period_tax_num)
               from summary_subledgers sr
           ), 0::numeric) as total_period_tax_num,
           coalesce((
             select sum(sr.period_vat_tax_num)
               from summary_subledgers sr
           ), 0::numeric) as total_period_vat_tax_num,
           coalesce((
             select sum(sr.period_tncn_tax_num)
               from summary_subledgers sr
           ), 0::numeric) as total_period_tncn_tax_num,
           coalesce((
             select sum(sr.period_tax_paid_num)
               from summary_subledgers sr
           ), 0::numeric) as total_period_tax_paid_num,
           coalesce((
             select sum(sr.unpaid_tax_num)
               from summary_subledgers sr
           ), 0::numeric) as total_unpaid_tax_num,
           coalesce((
             select sum(sr.unpaid_vat_tax_num)
               from summary_subledgers sr
           ), 0::numeric) as total_unpaid_vat_tax_num,
           coalesce((
             select sum(sr.unpaid_tncn_tax_num)
               from summary_subledgers sr
           ), 0::numeric) as total_unpaid_tncn_tax_num,
           coalesce((
             select sum(sr.unpaid_tax_entry_count)
               from summary_subledgers sr
           ), 0)::integer as total_unpaid_tax_entry_count,
           coalesce((
             select sum(sr.period_paid_num)
               from summary_subledgers sr
           ), 0::numeric) as total_period_paid_num,
           coalesce((
             select sum(sr.current_balance_num)
               from summary_subledgers sr
              where sr.current_balance_num > 0
           ), 0::numeric) as total_payable_num,
           coalesce((
             select sum((-sr.current_balance_num))
               from summary_subledgers sr
              where sr.current_balance_num < 0
           ), 0::numeric) as total_advance_num,
           coalesce(sum(sps.shared_advance_balance_minor::numeric), 0::numeric) as total_shared_advance_num,
           coalesce((
             select sum(sr.current_balance_num)
               from summary_subledgers sr
           ), 0::numeric) as net_balance_num,
           coalesce((
             select sum(sr.overdue_payable_num)
               from summary_subledgers sr
           ), 0::numeric) as total_overdue_payable_num,
           coalesce((
             select sum(sr.overdue_entry_count)
               from summary_subledgers sr
           ), 0)::integer as total_overdue_entry_count,
           count(*) filter (where sps.payable_total_num > 0)::integer as vendors_with_payable_count,
           count(*) filter (where sps.advance_total_num > 0 or sps.shared_advance_balance_minor > 0)::integer as vendors_with_advance_count,
           count(*) filter (where sps.payable_total_num > 0 or sps.advance_total_num > 0 or sps.shared_advance_balance_minor > 0)::integer as vendors_with_nonzero_balance_count,
           count(*) filter (where sps.overdue_payable_num > 0)::integer as partners_with_overdue_count,
           count(*) filter (where sps.unpaid_tax_num > 0)::integer as partners_with_unpaid_tax_count,
           count(*)::integer as total_partner_count,
           count(*) filter (where sps.partner_kind = 'VENDOR')::integer as vendor_count,
           count(*) filter (where sps.partner_kind = 'COLLABORATOR')::integer as collaborator_count,
           count(*) filter (where sps.entry_count = 0 and sps.shared_advance_movement_count = 0)::integer as uninitialized_vendor_count,
           (select count(*)::integer from summary_subledgers) as active_sub_ledger_count
      from summary_partner_stats sps
  ),
  non_project_rollup as (
    select coalesce((select sum(sps.shared_advance_balance_minor::numeric) from summary_partner_stats sps), 0::numeric) as shared_advance_total_num,
           (select count(*)::integer from summary_partner_stats sps where sps.shared_advance_balance_minor > 0) as shared_advance_partner_count,
           coalesce((select sum(sr.current_balance_num) from summary_subledgers sr where sr.ledger_scope = 'LEGACY_UNALLOCATED' and sr.current_balance_num > 0), 0::numeric) as legacy_payable_num,
           coalesce((select sum((-sr.current_balance_num)) from summary_subledgers sr where sr.ledger_scope = 'LEGACY_UNALLOCATED' and sr.current_balance_num < 0), 0::numeric) as legacy_advance_num,
           coalesce((select sum(sr.overdue_payable_num) from summary_subledgers sr where sr.ledger_scope = 'LEGACY_UNALLOCATED'), 0::numeric) as legacy_overdue_payable_num,
           coalesce((select sum(sr.entry_count) from summary_subledgers sr where sr.ledger_scope = 'LEGACY_UNALLOCATED'), 0)::integer as legacy_entry_count
  )
  select pg_catalog.jsonb_build_object(
           'total_opening_balance_minor', pg_catalog.trunc(cs.total_opening_balance_num, 0)::text,
           'total_period_payable_minor', pg_catalog.trunc(cs.total_period_payable_num, 0)::text,
           'total_period_tax_minor', pg_catalog.trunc(cs.total_period_tax_num, 0)::text,
           'total_period_vat_tax_minor', pg_catalog.trunc(cs.total_period_vat_tax_num, 0)::text,
           'total_period_tncn_tax_minor', pg_catalog.trunc(cs.total_period_tncn_tax_num, 0)::text,
           'total_period_tax_paid_minor', pg_catalog.trunc(cs.total_period_tax_paid_num, 0)::text,
           'total_unpaid_tax_minor', pg_catalog.trunc(cs.total_unpaid_tax_num, 0)::text,
           'total_unpaid_vat_tax_minor', pg_catalog.trunc(cs.total_unpaid_vat_tax_num, 0)::text,
           'total_unpaid_tncn_tax_minor', pg_catalog.trunc(cs.total_unpaid_tncn_tax_num, 0)::text,
           'unpaid_tax_entry_count', cs.total_unpaid_tax_entry_count,
           'partners_with_unpaid_tax_count', cs.partners_with_unpaid_tax_count,
           'total_period_paid_minor', pg_catalog.trunc(cs.total_period_paid_num, 0)::text,
           'total_payable_minor', pg_catalog.trunc(cs.total_payable_num, 0)::text,
           'total_advance_minor', pg_catalog.trunc(cs.total_advance_num, 0)::text,
           'total_shared_advance_minor', pg_catalog.trunc(cs.total_shared_advance_num, 0)::text,
           'net_balance_minor', pg_catalog.trunc(cs.net_balance_num, 0)::text,
           'total_overdue_payable_minor', pg_catalog.trunc(cs.total_overdue_payable_num, 0)::text,
           'overdue_entry_count', cs.total_overdue_entry_count,
           'partners_with_overdue_count', cs.partners_with_overdue_count,
           'vendors_with_payable_count', cs.vendors_with_payable_count,
           'vendors_with_advance_count', cs.vendors_with_advance_count,
           'vendors_with_nonzero_balance_count', cs.vendors_with_nonzero_balance_count,
           'total_vendor_count', cs.total_partner_count,
           'total_partner_count', cs.total_partner_count,
           'vendor_count', cs.vendor_count,
           'collaborator_count', cs.collaborator_count,
           'uninitialized_vendor_count', cs.uninitialized_vendor_count,
           'sub_ledger_count', cs.active_sub_ledger_count
         ),
         pg_catalog.jsonb_build_object(
           'shared_advance_total_minor', pg_catalog.trunc(npr.shared_advance_total_num, 0)::text,
           'shared_advance_partner_count', npr.shared_advance_partner_count,
           'legacy_payable_minor', pg_catalog.trunc(npr.legacy_payable_num, 0)::text,
           'legacy_advance_minor', pg_catalog.trunc(npr.legacy_advance_num, 0)::text,
           'legacy_overdue_payable_minor', pg_catalog.trunc(npr.legacy_overdue_payable_num, 0)::text,
           'legacy_entry_count', npr.legacy_entry_count
         ),
         case
           when v_group_by = 'project' then (select count(*)::integer from filtered_projects)
           else (select count(*)::integer from filtered_partners)
         end,
         case
           when v_group_by = 'partner' then coalesce(
             (
               select pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'partner_kind', page_row.partner_kind,
                          'partner_id', page_row.partner_id,
                          'vendor_id', page_row.partner_id,
                          'display_name', page_row.display_name,
                          'active', page_row.active,
                          'tax_type', page_row.tax_type,
                          'default_tax_rate_bps', page_row.default_tax_rate_bps,
                          'sub_ledger_count', page_row.sub_ledger_count,
                          'opening_balance_total_minor', pg_catalog.trunc(page_row.opening_balance_total_num, 0)::text,
                          'period_payable_total_minor', pg_catalog.trunc(page_row.period_payable_total_num, 0)::text,
                          'period_tax_total_minor', pg_catalog.trunc(page_row.period_tax_total_num, 0)::text,
                          'period_vat_tax_total_minor', pg_catalog.trunc(page_row.period_vat_tax_total_num, 0)::text,
                          'period_tncn_tax_total_minor', pg_catalog.trunc(page_row.period_tncn_tax_total_num, 0)::text,
                          'period_tax_paid_total_minor', pg_catalog.trunc(page_row.period_tax_paid_total_num, 0)::text,
                          'unpaid_tax_minor', pg_catalog.trunc(page_row.unpaid_tax_num, 0)::text,
                          'unpaid_vat_tax_minor', pg_catalog.trunc(page_row.unpaid_vat_tax_num, 0)::text,
                          'unpaid_tncn_tax_minor', pg_catalog.trunc(page_row.unpaid_tncn_tax_num, 0)::text,
                          'unpaid_tax_entry_count', page_row.unpaid_tax_entry_count,
                          'period_paid_total_minor', pg_catalog.trunc(page_row.period_paid_total_num, 0)::text,
                          'payable_total_minor', pg_catalog.trunc(page_row.payable_total_num, 0)::text,
                          'advance_total_minor', pg_catalog.trunc(page_row.advance_total_num, 0)::text,
                          'shared_advance_balance_minor', page_row.shared_advance_balance_minor::text,
                          'overdue_payable_minor', pg_catalog.trunc(page_row.overdue_payable_num, 0)::text,
                          'overdue_entry_count', page_row.overdue_entry_count,
                          'current_balance_minor', case
                            when page_row.sub_ledger_count = 1 then pg_catalog.trunc(page_row.single_balance_num, 0)::text
                            when page_row.payable_total_num > 0 and page_row.advance_total_num = 0
                              then pg_catalog.trunc(page_row.payable_total_num, 0)::text
                            when page_row.advance_total_num > 0 and page_row.payable_total_num = 0
                              then ('-' || pg_catalog.trunc(page_row.advance_total_num, 0)::text)
                            else '0'
                          end,
                          'balance_direction', case
                            when page_row.payable_total_num > 0 and page_row.advance_total_num > 0 then 'MULTI_LEDGER'
                            when page_row.payable_total_num > 0 then 'PAYABLE'
                            when page_row.advance_total_num > 0 then 'ADVANCE'
                            else 'BALANCED'
                          end,
                          'entry_count', page_row.entry_count,
                          'period_entry_count', page_row.period_entry_count,
                          'has_opening_entry', page_row.has_opening_entry,
                          'eligible_for_opening', false,
                          'last_effective_date', case
                            when page_row.last_effective_date is null then null
                            else page_row.last_effective_date::text
                          end,
                          'last_entry_at', pg_catalog.to_jsonb(page_row.last_entry_at),
                          'last_reconciled_as_of_date', case
                            when page_row.last_reconciled_as_of_date is null then null
                            else page_row.last_reconciled_as_of_date::text
                          end,
                          'sub_ledgers', page_row.sub_ledgers_json
                        )
                        order by
                          ((page_row.payable_total_num + page_row.advance_total_num + page_row.unpaid_tax_num + page_row.shared_advance_balance_minor::numeric) = 0) asc,
                          (page_row.payable_total_num + page_row.advance_total_num + page_row.unpaid_tax_num + page_row.shared_advance_balance_minor::numeric) desc,
                          pg_catalog.lower(page_row.display_name) asc,
                          page_row.partner_kind asc,
                          page_row.partner_id asc
                      )
                 from (
                   select f.*
                     from filtered_partners f
                    order by
                      ((f.payable_total_num + f.advance_total_num + f.unpaid_tax_num + f.shared_advance_balance_minor::numeric) = 0) asc,
                      (f.payable_total_num + f.advance_total_num + f.unpaid_tax_num + f.shared_advance_balance_minor::numeric) desc,
                      pg_catalog.lower(f.display_name) asc,
                      f.partner_kind asc,
                      f.partner_id asc
                    limit p_page_size offset v_offset
                 ) page_row
             ),
             '[]'::jsonb
           )
           else '[]'::jsonb
         end,
         case
           when v_group_by = 'project' then coalesce(
             (
               select pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'project_id', page_row.project_id,
                          'project_display_name', page_row.project_display_name,
                          'project_active', page_row.project_active,
                          'partner_count', page_row.partner_count,
                          'sub_ledger_count', page_row.sub_ledger_count,
                          'opening_balance_total_minor', pg_catalog.trunc(page_row.opening_balance_total_num, 0)::text,
                          'period_payable_total_minor', pg_catalog.trunc(page_row.period_payable_total_num, 0)::text,
                          'period_tax_total_minor', pg_catalog.trunc(page_row.period_tax_total_num, 0)::text,
                          'period_vat_tax_total_minor', pg_catalog.trunc(page_row.period_vat_tax_total_num, 0)::text,
                          'period_tncn_tax_total_minor', pg_catalog.trunc(page_row.period_tncn_tax_total_num, 0)::text,
                          'period_tax_paid_total_minor', pg_catalog.trunc(page_row.period_tax_paid_total_num, 0)::text,
                          'unpaid_tax_minor', pg_catalog.trunc(page_row.unpaid_tax_num, 0)::text,
                          'unpaid_vat_tax_minor', pg_catalog.trunc(page_row.unpaid_vat_tax_num, 0)::text,
                          'unpaid_tncn_tax_minor', pg_catalog.trunc(page_row.unpaid_tncn_tax_num, 0)::text,
                          'unpaid_tax_entry_count', page_row.unpaid_tax_entry_count,
                          'period_paid_total_minor', pg_catalog.trunc(page_row.period_paid_total_num, 0)::text,
                          'payable_total_minor', pg_catalog.trunc(page_row.payable_total_num, 0)::text,
                          'advance_total_minor', pg_catalog.trunc(page_row.advance_total_num, 0)::text,
                          'overdue_payable_minor', pg_catalog.trunc(page_row.overdue_payable_num, 0)::text,
                          'overdue_entry_count', page_row.overdue_entry_count,
                          'entry_count', page_row.entry_count,
                          'period_entry_count', page_row.period_entry_count,
                          'last_effective_date', case
                            when page_row.last_effective_date is null then null
                            else page_row.last_effective_date::text
                          end,
                          'sub_ledgers', page_row.sub_ledgers_json
                        )
                        order by
                          ((page_row.payable_total_num + page_row.advance_total_num + page_row.unpaid_tax_num) = 0) asc,
                          (page_row.payable_total_num + page_row.advance_total_num + page_row.unpaid_tax_num) desc,
                          pg_catalog.lower(page_row.project_display_name) asc,
                          page_row.project_id asc
                      )
                 from (
                   select f.*
                     from filtered_projects f
                    order by
                      ((f.payable_total_num + f.advance_total_num + f.unpaid_tax_num) = 0) asc,
                      (f.payable_total_num + f.advance_total_num + f.unpaid_tax_num) desc,
                      pg_catalog.lower(f.project_display_name) asc,
                      f.project_id asc
                    limit p_page_size offset v_offset
                 ) page_row
             ),
             '[]'::jsonb
           )
           else '[]'::jsonb
         end
    into v_summary, v_non_project_summary, v_total, v_vendors, v_projects
    from company_summary cs
    cross join non_project_rollup npr;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_auth->>'authorization_date',
    'period_window', v_period_window,
    'allowed_actions', pg_catalog.jsonb_build_object(
      'visibility_scope', v_vis,
      'can_view', true,
      'can_record', coalesce((v_auth->>'can_record')::boolean, false),
      'can_reconcile', coalesce((v_auth->>'can_reconcile')::boolean, false),
      'can_manage_project_assignments', coalesce((v_auth->>'can_manage_project_assignments')::boolean, false),
      'can_manage_periods', coalesce((v_auth->>'can_manage_periods')::boolean, false),
      'can_manage_partner_tax_type', coalesce((v_auth->>'can_manage_partner_tax_type')::boolean, false),
      'can_view_shared_advance', v_can_view_shared,
      'can_fund_vendor_advance', coalesce((v_auth->>'can_fund_vendor_advance')::boolean, false),
      'can_record_vendor_refund', coalesce((v_auth->>'can_record_vendor_refund')::boolean, false),
      'can_apply_vendor_advance', coalesce((v_auth->>'can_apply_vendor_advance')::boolean, false),
      'active_assigned_project_count', coalesce((v_auth->>'active_assigned_project_count')::integer, 0)
    ),
    'summary', v_summary,
    'non_project_summary', v_non_project_summary,
    'filters', pg_catalog.jsonb_build_object(
      'search', v_search,
      'active', p_active_filter,
      'balance_filter', p_balance_filter,
      'project_id', p_project_id,
      'accountant_ref', p_accountant_user_id,
      'ledger_scope', p_ledger_scope,
      'contract_type', p_contract_type,
      'partner_kind', v_partner_kind,
      'tax_type', v_tax_type,
      'group_by', v_group_by,
      'overdue_only', v_overdue_only,
      'period_mode', v_requested_period_mode,
      'period_id', v_eff_period_id,
      'month', coalesce(v_month, v_auto_month),
      'from_date', case when v_start is null then null else v_start::text end,
      'to_date', case when v_end is null then null else v_end::text end
    ),
    'page', p_page,
    'page_size', p_page_size,
    'total', coalesce(v_total, 0),
    'has_more', (v_offset + p_page_size) < coalesce(v_total, 0),
    'vendors', v_vendors,
    'projects', v_projects
  );
end;
$function$
;
revoke all on function public.vendor_finance_list_vendors(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_active_filter text, p_balance_filter text, p_project_id text, p_accountant_user_id uuid, p_ledger_scope text, p_contract_type text, p_page integer, p_page_size integer, p_partner_kind text, p_tax_type text, p_group_by text, p_overdue_only boolean, p_period_mode text, p_period_id uuid, p_month text, p_from_date date, p_to_date date) from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_list_vendors(p_auth_subject uuid, p_app_user_id uuid, p_search text, p_active_filter text, p_balance_filter text, p_project_id text, p_accountant_user_id uuid, p_ledger_scope text, p_contract_type text, p_page integer, p_page_size integer, p_partner_kind text, p_tax_type text, p_group_by text, p_overdue_only boolean, p_period_mode text, p_period_id uuid, p_month text, p_from_date date, p_to_date date) to service_role;

-- workday_payroll_list_rows_v1 (8 args)
CREATE OR REPLACE FUNCTION public.workday_payroll_list_rows_v1(p_auth_subject text, p_app_user_id uuid, p_batch_id uuid, p_project_id text DEFAULT NULL::text, p_match_tier text DEFAULT NULL::text, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 100, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_scope jsonb;
  v_can_all boolean := false;
  v_allowed text[] := array[]::text[];
  v_acct_ids text[] := array[]::text[];
  v_batch public.payroll_import_batches%rowtype;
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
  v_acct_ids := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')), array[]::text[]);

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id;

  if not found then
    raise exception 'WORKDAY_BATCH_NOT_FOUND' using errcode = '22023';
  end if;

  if not v_can_all then
    if v_batch.scope_project_id is not null then
      if not (v_batch.scope_project_id = any(v_allowed)) then
        raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
      end if;
      if v_batch.status <> 'PUBLISHED' and not (v_batch.scope_project_id = any(v_acct_ids)) then
        raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
      end if;
    elsif v_batch.status <> 'PUBLISHED' then
      raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
    end if;
    if v_proj is not null and not (v_proj = any(v_allowed)) then
      raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
    end if;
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
           coalesce(rs.display_name, ru.display_name) as resolved_recruiter_name,
           wc.confirmation_state as worker_confirmation_state,
           wc.confirmed_at as worker_confirmed_at,
           wc.dispute_request_id as worker_dispute_request_id
      from public.payroll_import_rows r
      left join public.direct_entry_projects p on p.project_id = r.project_id
      left join public.worker_profiles wp on wp.worker_id = r.resolved_worker_id
      left join public.direct_entry_app_users ru on ru.app_user_id = r.resolved_recruiter_user_id
      left join lateral public.approval__internal_user_summary(ru.app_user_id) rs on true
      left join public.worker_workday_confirmations wc on wc.row_id = r.row_id
     where r.batch_id = p_batch_id
       and (v_can_all or (r.project_id is not null and r.project_id = any(v_allowed)))
       and (v_proj is null or r.project_id = v_proj)
       and (v_tier is null or r.match_tier = v_tier)
       and (
         v_search is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.worker_name_raw), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.company_raw), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.recruiter_raw), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(wp.worker_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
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
          'confirmation_state', pg.worker_confirmation_state,
          'worker_confirmed_at', public.project_hub__internal_iso_utc(pg.worker_confirmed_at),
          'dispute_request_id', pg.worker_dispute_request_id,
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
$function$
;
revoke all on function public.workday_payroll_list_rows_v1(p_auth_subject text, p_app_user_id uuid, p_batch_id uuid, p_project_id text, p_match_tier text, p_search text, p_limit integer, p_offset integer) from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_list_rows_v1(p_auth_subject text, p_app_user_id uuid, p_batch_id uuid, p_project_id text, p_match_tier text, p_search text, p_limit integer, p_offset integer) to service_role;

-- workday_payroll_search_workers_v1 (5 args)
CREATE OR REPLACE FUNCTION public.workday_payroll_search_workers_v1(p_auth_subject text, p_app_user_id uuid, p_project_id text, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_scope jsonb;
  v_can_all boolean := false;
  v_allowed text[] := array[]::text[];
  v_proj text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_like text := null;
  v_search_digits text := null;
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 50));
  v_workers jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);

  if v_proj is null then
    raise exception 'WORKDAY_INVALID_QUERY' using errcode = '22023';
  end if;
  if not v_can_all and not (v_proj = any(v_allowed)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  if v_search is not null then
    v_search_like := '%' || pg_catalog.replace(
      pg_catalog.replace(pg_catalog.replace(pg_catalog.lower(v_search), '\', '\\'), '%', '\%'),
      '_', '\_'
    ) || '%';
    v_search_digits := nullif(pg_catalog.regexp_replace(v_search, '[^0-9]+', '', 'g'), '');
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'worker_id', x.worker_id,
        'worker_code', x.worker_code,
        'full_name', x.full_name,
        'entry_id', x.entry_id,
        'assignment_kind', x.assignment_kind,
        'join_date', x.first_work_date::text,
        'leave_date', x.leave_date,
        'is_borrowed_id', x.is_borrowed_id,
        'borrowed_holder_full_name', x.borrowed_holder_full_name,
        'borrowed_holder_cccd_masked', public.direct_entry__internal_mask_borrowed_cccd(x.borrowed_holder_cccd_normalized)
      )
      order by x.full_name asc, x.worker_code asc
    ),
    '[]'::jsonb
  )
    into v_workers
    from (
      select distinct on (coalesce(wp.merged_into_worker_id, wp.worker_id))
             coalesce(wp.merged_into_worker_id, wp.worker_id) as worker_id,
             wp.worker_code,
             wp.display_name as full_name,
             e.entry_id,
             e.assignment_kind,
             e.first_work_date,
             case when ls.status = 'OFF' then coalesce(ls.leave_date, ls.effective_date)::text else null end as leave_date,
             e.is_borrowed_id,
             e.borrowed_holder_full_name,
             e.borrowed_holder_cccd_normalized
        from public.direct_entries e
        join public.worker_profiles wp on wp.worker_id = e.worker_id
        left join lateral (
          select se.status, se.effective_date, se.leave_date
            from public.direct_entry_employment_status_events se
           where se.entry_id = e.entry_id
           order by se.effective_date desc, se.applied_at desc, se.event_id desc
           limit 1
        ) ls on true
       where e.project_id = v_proj
         and e.deleted_at is null
         and e.loan_rejected_at is null
         and e.worker_id is not null
         and (
           v_search is null
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(wp.worker_code), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(wp.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
           or pg_catalog.strpos(public.worker_identity_fold_vietnamese(wp.display_name_norm), public.worker_identity_fold_vietnamese(v_search)) > 0
           or (e.is_borrowed_id and e.borrowed_holder_full_name is not null
               and pg_catalog.strpos(public.worker_identity_fold_vietnamese(e.borrowed_holder_full_name), public.worker_identity_fold_vietnamese(v_search)) > 0)
           or (v_search_digits is not null and pg_catalog.length(v_search_digits) >= 4
               and e.is_borrowed_id and e.borrowed_holder_cccd_normalized is not null
               and pg_catalog.strpos(e.borrowed_holder_cccd_normalized, v_search_digits) > 0)
         )
       order by coalesce(wp.merged_into_worker_id, wp.worker_id), e.first_work_date desc
       limit v_limit
    ) x;

  return pg_catalog.jsonb_build_object(
    'project_id', v_proj,
    'workers', v_workers
  );
end;
$function$
;
revoke all on function public.workday_payroll_search_workers_v1(p_auth_subject text, p_app_user_id uuid, p_project_id text, p_search text, p_limit integer) from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_search_workers_v1(p_auth_subject text, p_app_user_id uuid, p_project_id text, p_search text, p_limit integer) to service_role;

-- worker_edit_history_search (12 args)
CREATE OR REPLACE FUNCTION public.worker_edit_history_search(p_auth_subject uuid, p_app_user_id uuid, p_national_id text DEFAULT NULL::text, p_full_name text DEFAULT NULL::text, p_from_date date DEFAULT NULL::date, p_to_date date DEFAULT NULL::date, p_project_query text DEFAULT NULL::text, p_recruiter_query text DEFAULT NULL::text, p_action_group text DEFAULT NULL::text, p_page_size integer DEFAULT 50, p_cursor text DEFAULT NULL::text, p_employee_code text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_project_id text := nullif(pg_catalog.btrim(p_project_query), '');
  v_recruiter_text text := nullif(pg_catalog.btrim(p_recruiter_query), '');
  v_recruiter_id uuid;
  v_employee_code text := nullif(pg_catalog.btrim(p_employee_code), '');
  v_action_group text := nullif(pg_catalog.btrim(p_action_group), '');
  v_from_date date := p_from_date;
  v_to_date date := p_to_date;
  v_page_size integer := coalesce(p_page_size, 50);
  v_cursor_at timestamptz;
  v_cursor_id uuid;
  v_rows jsonb := '[]'::jsonb;
  v_next_cursor text := null;
  v_has_more boolean := false;
begin
  perform public.worker_edit_history_assert_actor(p_auth_subject, p_app_user_id);

  if p_national_id is not null or p_full_name is not null then
    raise exception 'WORKER_EDIT_HISTORY_QUERY_INVALID' using errcode = '22023';
  end if;

  if v_employee_code is not null and (
    pg_catalog.char_length(v_employee_code) > 64
    or v_employee_code ~ E'[\\x00-\\x1F\\x7F\\s]'
  ) then
    raise exception 'WORKER_EDIT_HISTORY_QUERY_INVALID' using errcode = '22023';
  end if;

  if v_project_id is not null and v_project_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' then
    raise exception 'WORKER_EDIT_HISTORY_QUERY_INVALID' using errcode = '22023';
  end if;

  if v_recruiter_text is not null then
    begin
      v_recruiter_id := v_recruiter_text::uuid;
    exception when others then
      raise exception 'WORKER_EDIT_HISTORY_QUERY_INVALID' using errcode = '22023';
    end;
  end if;

  if v_action_group is not null and v_action_group not in (
    'NEW_ENTRY',
    'DUPLICATE_WITHDRAWN',
    'PROFILE_EDIT',
    'STATUS_CHANGE',
    'DOCUMENT_CHANGE'
  ) then
    raise exception 'WORKER_EDIT_HISTORY_QUERY_INVALID' using errcode = '22023';
  end if;

  if v_from_date is null or v_to_date is null
     or v_to_date < v_from_date
     or (v_to_date - v_from_date) > 92 then
    raise exception 'WORKER_EDIT_HISTORY_QUERY_INVALID' using errcode = '22023';
  end if;

  if v_page_size not between 1 and 100 then
    raise exception 'WORKER_EDIT_HISTORY_QUERY_INVALID' using errcode = '22023';
  end if;

  if p_cursor is not null and pg_catalog.btrim(p_cursor) <> '' then
    if pg_catalog.strpos(p_cursor, '|') <= 1 then
      raise exception 'WORKER_EDIT_HISTORY_QUERY_INVALID' using errcode = '22023';
    end if;
    begin
      v_cursor_at := pg_catalog.split_part(p_cursor, '|', 1)::timestamptz;
      v_cursor_id := pg_catalog.split_part(p_cursor, '|', 2)::uuid;
    exception when others then
      raise exception 'WORKER_EDIT_HISTORY_QUERY_INVALID' using errcode = '22023';
    end;
  end if;

  with revision_rows as (
    select r.revision_id,
           r.entry_id,
           r.version,
           r.created_at,
           r.actor_user_id,
           coalesce(au.display_name, r.actor_user_id::text, 'Hệ thống') as actor_display_name,
           rr.reason_text,
           e.employee_code,
           coalesce(
             nullif(pg_catalog.btrim(s.after_snapshot->'worker_details'->>'display_name'), ''),
             nullif(pg_catalog.btrim(e.worker_details->>'display_name'), ''),
             '(Chưa có họ tên)'
           ) as display_name,
           coalesce(
             nullif(s.after_snapshot->'worker_details'->'national_id'->>'value', ''),
             case
               when e.worker_details->'national_id'->>'state' = 'provided'
                 then e.worker_details->'national_id'->>'value'
               else null
             end
           ) as national_id,
           e.project_id,
           coalesce(pr.display_name, e.project_id) as project_name,
           e.recruiter_id,
           coalesce(nullif(pg_catalog.btrim(rc.display_name), ''), 'Không tìm thấy tên người tuyển') as recruiter_name,
           e.first_work_date,
           e.provider_type,
           e.labor_type,
           e.voided_at,
           case when s.revision_id is not null then 'COMPLETE' else 'LEGACY_LIMITED' end as snapshot_state,
           coalesce(audit_meta.actions, array[]::text[]) as audit_actions,
           coalesce(audit_meta.changed_fields, array[]::text[]) as changed_fields,
           case
             when coalesce(audit_meta.actions, array[]::text[]) && array[
               'duplicate_cccd_self_service_withdraw',
               'entry_void_apply',
               'entry_void_request'
             ]::text[]
               or coalesce(audit_meta.changed_fields, array[]::text[]) && array['ENTRY_VOID', 'voided_at']::text[]
               or (
                 s.after_snapshot->>'voided_at' is not null
                 and (s.before_snapshot is null or s.before_snapshot->>'voided_at' is null)
               )
               then 'DUPLICATE_WITHDRAWN'
             when coalesce(audit_meta.actions, array[]::text[]) && array[
               'document_direct_reserve',
               'document_direct_finalize',
               'document_reserve',
               'portrait_stage_attach'
             ]::text[]
               or coalesce(audit_meta.changed_fields, array[]::text[]) && array[
                 'document_metadata',
                 'document_lifecycle',
                 'documents'
               ]::text[]
               then 'DOCUMENT_CHANGE'
             when coalesce(audit_meta.actions, array[]::text[]) && array[
               'employment_status_apply',
               'employment_status_request',
               'employment_status_review'
             ]::text[]
               or (
                 coalesce(audit_meta.changed_fields, array[]::text[]) @> array['employment_status']::text[]
                 and pg_catalog.cardinality(coalesce(audit_meta.changed_fields, array[]::text[])) = 1
               )
               then 'STATUS_CHANGE'
             when r.version = 1 and r.before_snapshot is null
               then 'NEW_ENTRY'
             else 'PROFILE_EDIT'
           end as action_group
      from public.direct_entry_revisions r
      join public.direct_entries e on e.entry_id = r.entry_id
      left join public.direct_entry_worker_revision_snapshots s on s.revision_id = r.revision_id
      left join public.direct_entry_app_users au on au.app_user_id = r.actor_user_id
      left join public.direct_entry_restricted_reasons rr on rr.reason_id = r.reason_id
      left join public.direct_entry_projects pr on pr.project_id = e.project_id
      left join public.recruiters rc on rc.recruiter_id = e.recruiter_id
      left join lateral (
        select array_agg(distinct ae.action order by ae.action) as actions,
               array_agg(distinct cf.field_name order by cf.field_name)
                 filter (where cf.field_name is not null) as changed_fields
          from public.direct_entry_audit_events ae
          left join lateral unnest(ae.changed_fields) as cf(field_name) on true
         where ae.revision_id = r.revision_id
      ) audit_meta on true
     where (
       v_from_date is null
       or (
         r.created_at >= (v_from_date::timestamp at time zone 'Asia/Ho_Chi_Minh')
         and r.created_at < ((v_to_date + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh')
       )
     )
       and (v_project_id is null or e.project_id = v_project_id)
       and (v_recruiter_id is null or e.recruiter_id = v_recruiter_id)
       and (
         v_employee_code is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(e.employee_code), public.worker_identity_fold_vietnamese(v_employee_code)) > 0
       )
       and (
         v_cursor_at is null
         or (r.created_at, r.revision_id) < (v_cursor_at, v_cursor_id)
       )
  ),
  filtered as (
    select *
      from revision_rows
     where v_action_group is null or action_group = v_action_group
     order by created_at desc, revision_id desc
     limit v_page_size + 1
  ),
  page_rows as (
    select *
      from filtered
     order by created_at desc, revision_id desc
     limit v_page_size
  )
  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'revision_id', p.revision_id,
               'entry_id', p.entry_id,
               'version', p.version,
               'created_at', p.created_at,
               'actor_user_id', p.actor_user_id,
               'actor_display_name', p.actor_display_name,
               'reason_text', p.reason_text,
               'employee_code', p.employee_code,
               'display_name', p.display_name,
               'national_id', p.national_id,
               'project_id', p.project_id,
               'project_name', p.project_name,
               'recruiter_id', p.recruiter_id,
               'recruiter_name', p.recruiter_name,
               'first_work_date', p.first_work_date,
               'provider_type', p.provider_type,
               'labor_type', p.labor_type,
               'voided_at', p.voided_at,
               'action_group', p.action_group,
               'snapshot_state', p.snapshot_state,
               'audit_actions', to_jsonb(p.audit_actions),
               'changed_fields', to_jsonb(p.changed_fields)
             )
             order by p.created_at desc, p.revision_id desc
           ),
           '[]'::jsonb
         ),
         (select count(*) > v_page_size from filtered),
         (
           select case
             when (select count(*) > v_page_size from filtered) then
               (
                 select pg_catalog.to_char(
                          last_row.created_at at time zone 'UTC',
                          'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
                        ) || '|' || last_row.revision_id::text
                   from page_rows last_row
                  order by last_row.created_at asc, last_row.revision_id asc
                  limit 1
               )
             else null
           end
         )
    into v_rows, v_has_more, v_next_cursor
    from page_rows p;

  return jsonb_build_object(
    'rows', v_rows,
    'has_more', v_has_more,
    'next_cursor', v_next_cursor,
    'applied_window', case
      when v_from_date is null then null
      else jsonb_build_object('from_date', v_from_date, 'to_date', v_to_date)
    end
  );
end;
$function$
;
revoke all on function public.worker_edit_history_search(p_auth_subject uuid, p_app_user_id uuid, p_national_id text, p_full_name text, p_from_date date, p_to_date date, p_project_query text, p_recruiter_query text, p_action_group text, p_page_size integer, p_cursor text, p_employee_code text) from public, anon, authenticated, service_role;
grant execute on function public.worker_edit_history_search(p_auth_subject uuid, p_app_user_id uuid, p_national_id text, p_full_name text, p_from_date date, p_to_date date, p_project_query text, p_recruiter_query text, p_action_group text, p_page_size integer, p_cursor text, p_employee_code text) to service_role;

-- worker_identity_list_workers_filtered (17 args)
CREATE OR REPLACE FUNCTION public.worker_identity_list_workers_filtered(p_actor_app_user_id uuid, p_scope text, p_worker_id uuid DEFAULT NULL::uuid, p_intake_confirmation_status text DEFAULT NULL::text, p_project_id text DEFAULT NULL::text, p_search text DEFAULT NULL::text, p_page_size integer DEFAULT 25, p_authorization_date date DEFAULT NULL::date, p_recruiter_id uuid DEFAULT NULL::uuid, p_employment_status text DEFAULT NULL::text, p_cursor text DEFAULT NULL::text, p_first_work_date_from date DEFAULT NULL::date, p_first_work_date_to date DEFAULT NULL::date, p_provider_type text DEFAULT NULL::text, p_labor_type text DEFAULT NULL::text, p_include_worker_account_state boolean DEFAULT false, p_borrowed_id_only boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_auth_subject uuid;
  v_audience jsonb;
  v_scope text;
  v_recruiter_ids uuid[];
  v_project_ids text[];
  v_team_id uuid;
  v_is_full_admin boolean := false;
  v_can_own_submission boolean := false;
  v_can_provision boolean := false;
  v_team_leader_team_id uuid := null;
  v_page_size integer := coalesce(p_page_size, 25);
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_intake_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_intake_confirmation_status, ''))), '');
  v_provider_type text := nullif(pg_catalog.btrim(coalesce(p_provider_type, '')), '');
  v_labor_type text := nullif(pg_catalog.btrim(coalesce(p_labor_type, '')), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_digits text := null;
  v_filter_phone text := null;
  v_target_worker_id uuid := null;
  v_cursor_stamp timestamp with time zone := null;
  v_cursor_id uuid := null;
  v_scanned integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_next_cursor text := null;
  v_summary jsonb := pg_catalog.jsonb_build_object('total_workers', 0, 'project_count', 0, 'recruiter_count', 0);
begin
  if p_actor_app_user_id is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  select u.auth_subject
    into v_auth_subject
    from public.direct_entry_app_users u
   where u.app_user_id = p_actor_app_user_id
     and u.enabled;

  if not found or v_auth_subject is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  v_audience := public.direct_entry_worker_directory_audience(
    v_auth_subject, p_actor_app_user_id, p_scope, v_project_id
  );
  v_scope := v_audience->>'scope';
  v_team_id := nullif(v_audience->>'team_id', '')::uuid;
  v_recruiter_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'recruiter_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'recruiter_ids')::uuid)
  end;
  v_project_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'project_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'project_ids'))
  end;

  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;
  if v_intake_status is not null and v_intake_status not in ('PENDING', 'CONFIRMED') then
    raise exception 'invalid intake confirmation status filter' using errcode = '22023';
  end if;
  if p_employment_status is not null and p_employment_status not in ('UNCONFIRMED', 'ON', 'OFF') then
    raise exception 'invalid employment status filter' using errcode = '22023';
  end if;
  if v_provider_type is not null and v_provider_type not in ('hrp', 'hrp_direct', 'hrp_ctv', 'vendor') then
    raise exception 'invalid provider type filter' using errcode = '22023';
  end if;
  if v_labor_type is not null and v_labor_type !~ '^[A-Z][A-Z0-9_]{0,63}$' then
    raise exception 'invalid labor type filter' using errcode = '22023';
  end if;
  if p_first_work_date_from is not null
     and p_first_work_date_to is not null
     and p_first_work_date_from > p_first_work_date_to then
    raise exception 'invalid first work date range' using errcode = '22023';
  end if;
  if p_cursor is not null then
    if p_cursor !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'invalid cursor' using errcode = '22023';
    end if;
    v_cursor_stamp := pg_catalog.split_part(p_cursor, '|', 1)::timestamp with time zone;
    v_cursor_id := pg_catalog.split_part(p_cursor, '|', 2)::uuid;
  end if;
  if v_search is not null then
    if pg_catalog.char_length(v_search) > 100 or v_search ~ '[[:cntrl:]]' then
      raise exception 'invalid worker search' using errcode = '22023';
    end if;
    v_search_digits := nullif(pg_catalog.regexp_replace(v_search, '[^0-9]+', '', 'g'), '');
    if public.worker_identity_normalize_cccd_12(v_search) is null then
      v_filter_phone := public.crm__internal_normalize_phone(v_search);
    end if;
  end if;

  if p_worker_id is not null then
    v_target_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id),
      p_worker_id
    );
  end if;

  begin
    perform public.direct_entry_assert_actor_app_user_admin(v_auth_subject, p_actor_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  v_can_own_submission :=
    public.direct_entry_authz__internal_has_paired_capability(p_actor_app_user_id, 'submission_create', 'OWN', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_actor_app_user_id, 'submission_create', 'ALL', null);

  if coalesce(p_include_worker_account_state, false) then
    begin
      perform public.direct_entry_assert_actor_external_account_provisioner(v_auth_subject, p_actor_app_user_id);
      v_can_provision := true;
    exception when insufficient_privilege then
      v_can_provision := false;
    end;
  end if;

  begin
    v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      v_auth_subject, p_actor_app_user_id, null
    );
  exception when insufficient_privilege then
    v_team_leader_team_id := null;
  end;

  with candidates as (
    select e.entry_id,
           e.submission_id,
           s.created_by_user_id as submission_created_by_user_id,
           e.created_at,
           e.version,
           e.project_id,
           e.team_id,
           e.created_by_user_id,
           e.first_work_date,
           e.employee_code,
           e.worker_details,
           e.recruiter_id,
           e.provider_type,
           e.collaborator_id,
           col.display_name as collaborator_display_name,
           e.labor_type,
           (select lt.display_name from public.direct_entry_labor_types lt
             where lt.labor_type_key = e.labor_type) as labor_type_display,
           s.state,
           pr.display_name as project_display,
           rc.display_name as recruiter_display,
           st.status as employment_status,
           pay.state as payment_state,
           pay.account_number,
           pay.bank_id,
           pay.account_holder_name,
           pay.version as payment_version,
           e.worker_id,
           wp.worker_code,
           wp.version as worker_profile_version,
           wp.national_id_kind as wp_national_id_kind,
           wp.national_id_normalized as wp_national_id_normalized,
           e.intake_confirmation_status,
           e.intake_confirmed_at,
           e.transfer_source_entry_id,
           e.assignment_kind,
           e.loan_home_entry_id,
           loan_hp.display_name as loan_home_project_name,
           e.counts_for_recruitment_kpi,
           e.loan_counts_for_recruitment_kpi,
           e.is_borrowed_id,
           e.borrowed_holder_full_name,
           e.borrowed_holder_cccd_normalized
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      join public.recruiters rc
        on rc.recruiter_id = e.recruiter_id
      left join public.worker_profiles wp
        on wp.worker_id = e.worker_id
      left join public.collaborators col
        on col.collaborator_id = e.collaborator_id
      left join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.version desc
         limit 1
      ) st on true
      left join public.direct_entries loan_he
        on loan_he.entry_id = e.loan_home_entry_id
      left join public.direct_entry_projects loan_hp
        on loan_hp.project_id = loan_he.project_id
      left join public.direct_entry_payments pay
        on pay.entry_id = e.entry_id
     where e.deleted_at is null and e.voided_at is null
       and s.state = 'SUBMITTED'
       and (
         v_scope = 'all'
         or (v_scope = 'recruited' and e.recruiter_id = any(v_recruiter_ids))
         or (v_scope = 'managed' and e.project_id = any(v_project_ids))
         or (v_scope = 'team' and e.team_id = v_team_id)
       )
       and (v_target_worker_id is null or e.worker_id = v_target_worker_id)
       and (v_intake_status is null or e.intake_confirmation_status = v_intake_status)
       and (v_project_id is null or e.project_id = v_project_id)
       and (p_recruiter_id is null or e.recruiter_id = p_recruiter_id)
       and (p_employment_status is null or st.status = p_employment_status)
       and (p_first_work_date_from is null or e.first_work_date >= p_first_work_date_from)
       and (p_first_work_date_to is null or e.first_work_date <= p_first_work_date_to)
       and (
         v_provider_type is null
         or (v_provider_type = 'hrp' and e.provider_type = 'hrp')
         or (v_provider_type = 'hrp_direct' and e.provider_type = 'hrp' and e.collaborator_id is null)
         or (v_provider_type = 'hrp_ctv' and e.provider_type = 'hrp' and e.collaborator_id is not null)
         or (v_provider_type = 'vendor' and e.provider_type = 'vendor')
       )
       and (v_labor_type is null or e.labor_type = v_labor_type)
       and (not coalesce(p_borrowed_id_only, false) or e.is_borrowed_id = true)
       and (
         v_search is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(e.worker_details->>'display_name', '')), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(e.employee_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(wp.worker_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
         or (
           e.is_borrowed_id
           and e.borrowed_holder_full_name is not null
           and pg_catalog.strpos(public.worker_identity_fold_vietnamese(e.borrowed_holder_full_name), public.worker_identity_fold_vietnamese(v_search)) > 0
         )
         or (
           v_search_digits is not null
           and pg_catalog.length(v_search_digits) >= 4
           and e.is_borrowed_id
           and e.borrowed_holder_cccd_normalized is not null
           and pg_catalog.strpos(e.borrowed_holder_cccd_normalized, v_search_digits) > 0
         )
         or (
           e.worker_id is not null
           and exists (
             select 1
               from public.worker_code_aliases wca
              where wca.worker_id = e.worker_id
                and wca.is_active
                and pg_catalog.strpos(public.worker_identity_fold_vietnamese(wca.alias_code), public.worker_identity_fold_vietnamese(v_search)) > 0
           )
         )
         or (
           v_filter_phone is not null
           and (
             public.crm__internal_normalize_phone(
               case
                 when e.worker_details->'phone'->>'state' = 'provided'
                   then e.worker_details->'phone'->>'value'
                 else null
               end
             ) = v_filter_phone
             or (
               e.worker_id is not null
               and public.crm__internal_normalize_phone(wp.phone) = v_filter_phone
             )
           )
         )
       )
  ),
  summary as (
    select count(*)::bigint as total_workers,
           count(distinct project_id)::bigint as project_count,
           count(distinct recruiter_id)::bigint as recruiter_count
      from candidates
  ),
  page as (
    select c.*,
           pg_catalog.to_char(c.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
             || '|' || c.entry_id::text as cursor
      from candidates c
     where v_cursor_stamp is null
        or (c.created_at, c.entry_id) < (v_cursor_stamp, v_cursor_id)
     order by c.created_at desc, c.entry_id desc
     limit v_page_size + 1
  ),
  trimmed as (
    select * from page order by created_at desc, entry_id desc limit v_page_size
  )
  select
    (select count(*)::int from page),
    (
      select coalesce(pg_catalog.jsonb_agg(
               (
                 pg_catalog.jsonb_build_object(
                   'entry_id', t.entry_id,
                   'submission_id', t.submission_id,
                   'entry_version', t.version,
                   'submission_state', t.state,
                   'employee_code', t.employee_code,
                   'display_name', t.worker_details->>'display_name',
                   'project_id', t.project_id,
                   'project_display', t.project_display,
                   'first_work_date', pg_catalog.to_char(t.first_work_date, 'YYYY-MM-DD'),
                   'labor_type', t.labor_type,
                   'labor_type_display', t.labor_type_display,
                   'employment_status', t.employment_status,
                   'recruiter_id', t.recruiter_id,
                   'recruiter_display', t.recruiter_display,
                   'provider_type', t.provider_type,
                   'collaborator_id', t.collaborator_id,
                   'collaborator_display_name', t.collaborator_display_name,
                   'worker_id', t.worker_id,
                   'worker_code', t.worker_code,
                   'intake_confirmation_status', t.intake_confirmation_status,
                   'intake_confirmed_at', case
                     when t.intake_confirmed_at is not null
                       then pg_catalog.to_char(t.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                     else null
                   end,
                   'transfer_source_entry_id', t.transfer_source_entry_id,
                   'assignment_kind', t.assignment_kind,
                   'loan_home_entry_id', t.loan_home_entry_id,
                   'loan_home_project_name', t.loan_home_project_name,
                   'counts_for_recruitment_kpi', t.counts_for_recruitment_kpi,
                   'loan_counts_for_recruitment_kpi', t.loan_counts_for_recruitment_kpi,
                   'active_loan_out_project_name', home_loan.active_loan_out_project_name,
                   'pending_loan_target_entry_id', home_loan.pending_loan_target_entry_id,
                   'pending_loan_target_project_name', home_loan.pending_loan_target_project_name,
                   'is_borrowed_id', t.is_borrowed_id,
                   'borrowed_holder_full_name', t.borrowed_holder_full_name,
                   'borrowed_holder_cccd_masked', public.direct_entry__internal_mask_borrowed_cccd(t.borrowed_holder_cccd_normalized),
                   'can_self_withdraw', false,
                   'can_admin_delete_episode', (v_is_full_admin or public.direct_entry__internal_is_admin_or_bod(p_actor_app_user_id)),
                   'can_cancel_pending_intake', (
                     t.intake_confirmation_status = 'PENDING'
                     and (
                       v_is_full_admin
                       or (
                         v_can_own_submission
                         and (
                           t.created_by_user_id = p_actor_app_user_id
                           or t.submission_created_by_user_id = p_actor_app_user_id
                         )
                       )
                     )
                   ),
                   'sibling_pending_intake_count', case
                     when t.intake_confirmation_status = 'PENDING'
                       and (
                         v_is_full_admin
                         or (
                           v_can_own_submission
                           and (
                             t.created_by_user_id = p_actor_app_user_id
                             or t.submission_created_by_user_id = p_actor_app_user_id
                           )
                         )
                       )
                       then coalesce(sib_pend.sibling_pending_count, 0)
                     else 0
                   end,
                   'payment', case
                     when t.payment_state is not null then pg_catalog.jsonb_build_object(
                       'state', t.payment_state,
                       'account_number', t.account_number,
                       'bank_id', t.bank_id,
                       'account_holder_name', t.account_holder_name,
                       'version', t.payment_version
                     )
                     else null
                   end,
                   'pending_request', case when pr.request_id is null then null else pg_catalog.jsonb_build_object(
                     'request_id', pr.request_id,
                     'state', 'PENDING',
                     'version', pr.version
                   ) end,
                   'last_decision', case when ld.state is null then null else pg_catalog.jsonb_build_object(
                     'state', ld.state,
                     'decided_at', pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'YYYY-MM-DD')
                       || 'T' || pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'HH24:MI:SS.US')
                       || 'Z'
                   ) end,
                   'is_project_manager', sw_ctx.is_pm,
                   'allowed_actions', pg_catalog.jsonb_build_object(
                     'view', true,
                     'view_pii', true,
                     'view_payment', true,
                     'direct_edit', public.direct_entry_resolve_direct_edit_authority(
                       v_auth_subject, p_actor_app_user_id, t.created_by_user_id, t.team_id,
                       t.project_id, v_is_full_admin, v_team_leader_team_id
                     ) is not null,
                     'propose_change', sw_ctx.is_pm,
                     'propose_change_code', case
                       when sw_ctx.is_pm then null
                       else 'NOT_PROJECT_MANAGER'
                     end
                   )
                 ) || case
                   when coalesce(p_include_worker_account_state, false) then pg_catalog.jsonb_build_object(
                     'worker_profile_version', t.worker_profile_version,
                     'worker_account_linked', l.is_linked,
                     'can_reset_worker_password', (v_is_full_admin and l.is_linked),
                     'cccd_locked', l.is_linked
                   ) || case
                     when v_can_provision then pg_catalog.jsonb_build_object(
                       'worker_account_state', case
                         when c.resolved_cccd is null then 'MISSING_CCCD'
                         when wa.account_state in ('ACTIVE', 'LOCKED') then 'EXISTS'
                         else 'AVAILABLE'
                       end
                     )
                     else '{}'::jsonb
                   end
                   else '{}'::jsonb
                 end
               )
               order by t.created_at desc, t.entry_id desc
             ), '[]'::jsonb)
        from trimmed t
        cross join lateral (
          select coalesce(public.direct_entry_actor_is_assigned_project_manager(p_actor_app_user_id, t.project_id), false) as is_pm
        ) sw_ctx
        left join lateral public.worker_identity__internal_home_entry_loan_state(t.entry_id) home_loan on true
        left join lateral (
          select count(*)::integer as sibling_pending_count
            from public.direct_entries sib
           where sib.submission_id = t.submission_id
             and sib.entry_id <> t.entry_id
             and sib.deleted_at is null
             and sib.voided_at is null
             and sib.intake_confirmation_status = 'PENDING'
        ) sib_pend on (t.intake_confirmation_status = 'PENDING')
        cross join lateral (
          select coalesce(
                   case
                     when t.wp_national_id_kind = 'CCCD_12'
                       then public.worker_account__internal_normalize_cccd(t.wp_national_id_normalized)
                     else null
                   end,
                   case
                     when t.worker_details->'national_id'->>'state' = 'provided'
                       then public.worker_account__internal_normalize_cccd(t.worker_details->'national_id'->>'value')
                     else null
                   end
                 ) as resolved_cccd
        ) c
        left join lateral (
          select wa_row.*
            from public.worker_accounts wa_row
           where (t.worker_id is not null and wa_row.worker_id = t.worker_id)
              or (t.worker_id is null and c.resolved_cccd is not null and wa_row.cccd_normalized = c.resolved_cccd)
              or (t.worker_id is not null and wa_row.worker_id is null and c.resolved_cccd is not null and wa_row.cccd_normalized = c.resolved_cccd)
           order by (t.worker_id is not null and wa_row.worker_id = t.worker_id) desc,
                    wa_row.created_at asc
           limit 1
        ) wa on true
        cross join lateral (
          select (
            public.worker_account__internal_entry_cccd_locked(t.entry_id)
            or (
              t.worker_id is not null
              and wa.worker_account_id is not null
              and wa.worker_id = t.worker_id
              and wa.account_state in ('ACTIVE', 'LOCKED')
              and not exists (
                select 1
                  from public.worker_account_entry_links el
                 where el.worker_account_id = wa.worker_account_id
              )
            )
          ) as is_linked
        ) l
        left join lateral (
          select r.request_id, r.version
            from public.direct_entry_change_requests r
            join public.direct_entry_change_request_items i
              on i.request_id = r.request_id
           where i.entry_id = t.entry_id
             and r.state = 'PENDING'
           order by r.created_at desc, r.request_id desc
           limit 1
        ) pr on true
        left join lateral (
          select r.state, r.decided_at
            from public.direct_entry_change_requests r
            join public.direct_entry_change_request_items i
              on i.request_id = r.request_id
           where i.entry_id = t.entry_id
             and r.state in ('APPROVED', 'REJECTED')
           order by r.decided_at desc nulls last, r.request_id desc
           limit 1
        ) ld on true
    ),
    (
      select t.cursor from trimmed t
       order by t.created_at asc, t.entry_id asc
       limit 1
    ),
    (
      select pg_catalog.jsonb_build_object(
        'total_workers', s.total_workers,
        'project_count', s.project_count,
        'recruiter_count', s.recruiter_count
      ) from summary s
    )
  into v_scanned, v_items, v_next_cursor, v_summary;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'scope', v_scope,
    'page_size', v_page_size,
    'has_more', v_scanned > v_page_size,
    'next_cursor', case when v_scanned > v_page_size then v_next_cursor else null end,
    'summary', v_summary,
    'authorization_date', coalesce(p_authorization_date, public.direct_entry_authorization_date())
  );
end;
$function$
;
revoke all on function public.worker_identity_list_workers_filtered(p_actor_app_user_id uuid, p_scope text, p_worker_id uuid, p_intake_confirmation_status text, p_project_id text, p_search text, p_page_size integer, p_authorization_date date, p_recruiter_id uuid, p_employment_status text, p_cursor text, p_first_work_date_from date, p_first_work_date_to date, p_provider_type text, p_labor_type text, p_include_worker_account_state boolean, p_borrowed_id_only boolean) from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_list_workers_filtered(p_actor_app_user_id uuid, p_scope text, p_worker_id uuid, p_intake_confirmation_status text, p_project_id text, p_search text, p_page_size integer, p_authorization_date date, p_recruiter_id uuid, p_employment_status text, p_cursor text, p_first_work_date_from date, p_first_work_date_to date, p_provider_type text, p_labor_type text, p_include_worker_account_state boolean, p_borrowed_id_only boolean) to service_role;

-- worker_portal_bi_list_complaints_v2 (12 args)
CREATE OR REPLACE FUNCTION public.worker_portal_bi_list_complaints_v2(p_auth_subject uuid, p_app_user_id uuid, p_status text DEFAULT NULL::text, p_category text DEFAULT NULL::text, p_project_id text DEFAULT NULL::text, p_routing_tier text DEFAULT NULL::text, p_search text DEFAULT NULL::text, p_assignee text DEFAULT NULL::text, p_appealed_only boolean DEFAULT false, p_quality_verdict text DEFAULT NULL::text, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_access jsonb;
  v_can_view boolean;
  v_can_view_hr_bod_only boolean;
  v_managed_projects text[];
  v_today date := public.direct_entry_authorization_date();
  v_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, ''))), '');
  v_category text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_category, ''))), '');
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_routing_tier text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_routing_tier, ''))), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_assignee_raw text := nullif(pg_catalog.btrim(coalesce(p_assignee, '')), '');
  v_assignee_mode text := null;
  v_assignee_uuid uuid := null;
  v_appealed_only boolean := coalesce(p_appealed_only, false);
  v_quality_verdict text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_quality_verdict, ''))), '');
  v_search_like text := null;
  v_limit integer := coalesce(p_limit, 20);
  v_offset integer := coalesce(p_offset, 0);
  v_counts jsonb;
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_assignable_staff jsonb := '[]'::jsonb;
begin
  v_access := public.worker_portal__internal_resolve_bi_actor_access(p_auth_subject, p_app_user_id);
  v_can_view := coalesce((v_access->>'can_view')::boolean, false);
  v_can_view_hr_bod_only := coalesce((v_access->>'can_view_hr_bod_only')::boolean, false);
  v_managed_projects := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_access->'managed_project_ids')),
    array[]::text[]
  );

  if not v_can_view then
    raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
  end if;

  if v_status is not null and v_status not in ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'REJECTED') then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_category is not null and v_category not in ('ATTENDANCE', 'PAYROLL_ADVANCE', 'PROJECT_MANAGER', 'WORKPLACE_ENVIRONMENT', 'OTHER') then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_routing_tier is not null and v_routing_tier not in ('PROJECT_AND_HR', 'HR_BOD_ONLY') then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_quality_verdict is not null then
    if not v_can_view_hr_bod_only then
      raise exception 'WORKER_COMPLAINT_FORBIDDEN' using errcode = '42501';
    end if;
    if v_quality_verdict not in ('VALID', 'PARTIALLY_VALID', 'UNFOUNDED', 'SPAM_DUPLICATE', 'UNRATED') then
      raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
    end if;
  end if;
  if v_assignee_raw is not null then
    if pg_catalog.lower(v_assignee_raw) = 'unassigned' then
      v_assignee_mode := 'UNASSIGNED';
    elsif pg_catalog.lower(v_assignee_raw) = 'mine' then
      v_assignee_mode := 'MINE';
    else
      begin
        v_assignee_uuid := v_assignee_raw::uuid;
        v_assignee_mode := 'USER';
      exception
        when invalid_text_representation then
          raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
      end;
    end if;
  end if;
  if v_limit < 1 or v_limit > 100 or v_offset < 0 then
    raise exception 'WORKER_COMPLAINT_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_search is not null then
    v_search_like := '%' || pg_catalog.replace(
      pg_catalog.replace(
        pg_catalog.replace(v_search, '\', '\\'),
        '%', '\%'
      ),
      '_', '\_'
    ) || '%';
  end if;

  select pg_catalog.jsonb_build_object(
    'total', count(*)::integer,
    'open', count(*) filter (where c.status = 'OPEN')::integer,
    'in_progress', count(*) filter (where c.status = 'IN_PROGRESS')::integer,
    'resolved', count(*) filter (where c.status = 'RESOLVED')::integer,
    'rejected', count(*) filter (where c.status = 'REJECTED')::integer,
    'appealed', count(*) filter (where c.appeal_count >= 1)::integer,
    'unassigned', count(*) filter (where c.assigned_app_user_id is null and c.status in ('OPEN', 'IN_PROGRESS'))::integer
  )
    into v_counts
    from public.worker_complaints c
   where (
     v_can_view_hr_bod_only
     or (c.routing_tier = 'PROJECT_AND_HR' and c.project_id = any(v_managed_projects))
   );

  select count(*)::integer
    into v_total
    from public.worker_complaints c
    join public.worker_accounts wa
      on wa.worker_account_id = c.worker_account_id
    left join public.worker_profiles wp
      on wp.worker_id = c.worker_id
    left join public.direct_entry_projects prj
      on prj.project_id = c.project_id
   where (
     v_can_view_hr_bod_only
     or (c.routing_tier = 'PROJECT_AND_HR' and c.project_id = any(v_managed_projects))
   )
     and (v_status is null or c.status = v_status)
     and (v_category is null or c.category = v_category)
     and (v_project_id is null or c.project_id = v_project_id)
     and (v_routing_tier is null or c.routing_tier = v_routing_tier)
     and (not v_appealed_only or c.appeal_count >= 1)
     and (
       v_quality_verdict is null
       or (v_quality_verdict = 'UNRATED' and c.quality_verdict is null)
       or (v_quality_verdict <> 'UNRATED' and c.quality_verdict = v_quality_verdict)
     )
     and (
       v_assignee_mode is null
       or (v_assignee_mode = 'UNASSIGNED' and c.assigned_app_user_id is null)
       or (v_assignee_mode = 'MINE' and c.assigned_app_user_id = p_app_user_id)
       or (v_assignee_mode = 'USER' and c.assigned_app_user_id = v_assignee_uuid)
     )
     and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(c.complaint_code), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(c.title), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(wa.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(wp.worker_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(prj.display_name, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
     );

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'complaint_id', t.complaint_id,
        'complaint_code', t.complaint_code,
        'worker_account_id', t.worker_account_id,
        'worker_id', t.worker_id,
        'worker_display_name', t.worker_display_name,
        'worker_code', t.worker_code,
        'cccd_masked', t.cccd_masked,
        'category', t.category,
        'is_confidential_to_pm', t.is_confidential_to_pm,
        'routing_tier', t.routing_tier,
        'title', t.title,
        'status', t.status,
        'entry_id', t.entry_id,
        'project_id', t.project_id,
        'project_name', t.project_name,
        'photo_count', t.photo_count,
        'message_count', t.message_count,
        'internal_message_count', t.internal_message_count,
        'resolution_summary', t.resolution_summary,
        'assigned_app_user_id', t.assigned_app_user_id,
        'assigned_handler_name', t.assigned_handler_name,
        'resolved_by_name', t.resolved_by_name,
        'closed_by_role_kind', t.closed_by_role_kind,
        'project_manager_names', pg_catalog.to_jsonb(t.project_manager_names),
        'appealed_at', public.project_hub__internal_iso_utc(t.appealed_at),
        'appeal_count', t.appeal_count,
        'can_appeal', (t.status in ('RESOLVED', 'REJECTED') and t.appeal_count = 0),
        'quality_verdict', case when v_can_view_hr_bod_only then t.quality_verdict else null end,
        'quality_verdict_note', case when v_can_view_hr_bod_only then t.quality_verdict_note else null end,
        'target_pm_app_user_id', case when v_can_view_hr_bod_only then t.target_pm_app_user_id else null end,
        'target_pm_display_name', case when v_can_view_hr_bod_only then t.target_pm_display_name else null end,
        'version', t.version,
        'created_at', public.project_hub__internal_iso_utc(t.created_at),
        'updated_at', public.project_hub__internal_iso_utc(t.updated_at),
        'resolved_at', public.project_hub__internal_iso_utc(t.resolved_at)
      )
      order by t.created_at desc, t.complaint_id desc
    ),
    '[]'::jsonb
  )
    into v_items
    from (
      select
        c.complaint_id,
        c.complaint_code,
        c.worker_account_id,
        c.worker_id,
        wa.display_name as worker_display_name,
        wp.worker_code,
        '********' || wa.cccd_last4 as cccd_masked,
        c.category,
        c.is_confidential_to_pm,
        c.routing_tier,
        c.title,
        c.status,
        c.entry_id,
        c.project_id,
        prj.display_name as project_name,
        (
          select count(*)::integer
            from public.worker_complaint_photos ph
           where ph.complaint_id = c.complaint_id
        ) as photo_count,
        (
          select count(*)::integer
            from public.worker_complaint_messages m
           where m.complaint_id = c.complaint_id
             and m.visibility = 'PUBLIC'
        ) as message_count,
        (
          select count(*)::integer
            from public.worker_complaint_messages m
           where m.complaint_id = c.complaint_id
             and m.visibility = 'INTERNAL_ONLY'
        ) as internal_message_count,
        c.resolution_summary,
        c.assigned_app_user_id,
        u_assigned.display_name as assigned_handler_name,
        u_resolved.display_name as resolved_by_name,
        c.closed_by_role_kind,
        coalesce(
          array(
            select distinct u_pm.display_name
              from public.direct_entry_project_manager_assignments a
              join public.direct_entry_app_user_recruiter_links l
                on l.recruiter_id = a.manager_recruiter_id
               and l.verified = true
               and l.is_current = true
               and not l.suspended_by_account_disable
              join public.direct_entry_app_users u_pm
                on u_pm.app_user_id = l.app_user_id
               and u_pm.enabled = true
             where c.project_id is not null
               and a.project_id = c.project_id
               and a.is_current = true
               and a.revoked_at is null
               and public.salary_advance__internal_is_effective_project_manager(u_pm.app_user_id, c.project_id, v_today)
             order by u_pm.display_name asc
          ),
          array[]::text[]
        ) as project_manager_names,
        c.appealed_at,
        coalesce(c.appeal_count, 0)::integer as appeal_count,
        c.quality_verdict,
        c.quality_verdict_note,
        c.target_pm_app_user_id,
        u_target_pm.display_name as target_pm_display_name,
        c.version,
        c.created_at,
        c.updated_at,
        c.resolved_at
      from public.worker_complaints c
      join public.worker_accounts wa
        on wa.worker_account_id = c.worker_account_id
      left join public.worker_profiles wp
        on wp.worker_id = c.worker_id
      left join public.direct_entry_projects prj
        on prj.project_id = c.project_id
      left join public.direct_entry_app_users u_assigned
        on u_assigned.app_user_id = c.assigned_app_user_id
      left join public.direct_entry_app_users u_resolved
        on u_resolved.app_user_id = c.resolved_by_app_user_id
      left join public.direct_entry_app_users u_target_pm
        on u_target_pm.app_user_id = c.target_pm_app_user_id
     where (
       v_can_view_hr_bod_only
       or (c.routing_tier = 'PROJECT_AND_HR' and c.project_id = any(v_managed_projects))
     )
       and (v_status is null or c.status = v_status)
       and (v_category is null or c.category = v_category)
       and (v_project_id is null or c.project_id = v_project_id)
       and (v_routing_tier is null or c.routing_tier = v_routing_tier)
       and (not v_appealed_only or c.appeal_count >= 1)
       and (
         v_quality_verdict is null
         or (v_quality_verdict = 'UNRATED' and c.quality_verdict is null)
         or (v_quality_verdict <> 'UNRATED' and c.quality_verdict = v_quality_verdict)
       )
       and (
         v_assignee_mode is null
         or (v_assignee_mode = 'UNASSIGNED' and c.assigned_app_user_id is null)
         or (v_assignee_mode = 'MINE' and c.assigned_app_user_id = p_app_user_id)
         or (v_assignee_mode = 'USER' and c.assigned_app_user_id = v_assignee_uuid)
       )
       and (
         v_search is null
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(c.complaint_code), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(c.title), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(wa.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(wp.worker_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
         or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(prj.display_name, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
       )
     order by c.created_at desc, c.complaint_id desc
     limit v_limit offset v_offset
    ) t;

  if v_can_view_hr_bod_only then
    v_assignable_staff := public.worker_portal__internal_assignable_staff_json();
  end if;

  return pg_catalog.jsonb_build_object(
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'counts', v_counts,
    'items', v_items,
    'assignable_staff', v_assignable_staff,
    'access', pg_catalog.jsonb_build_object(
      'can_view', (v_access->'can_view'),
      'can_manage', (v_access->'can_manage'),
      'can_view_hr_bod_only', (v_access->'can_view_hr_bod_only'),
      'can_escalate_to_hr_bod', (v_access->'can_escalate_to_hr_bod'),
      'can_view_referrals', (v_access->'can_view_referrals'),
      'managed_project_ids', (v_access->'managed_project_ids')
    )
  );
end;
$function$
;
revoke all on function public.worker_portal_bi_list_complaints_v2(p_auth_subject uuid, p_app_user_id uuid, p_status text, p_category text, p_project_id text, p_routing_tier text, p_search text, p_assignee text, p_appealed_only boolean, p_quality_verdict text, p_limit integer, p_offset integer) from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_bi_list_complaints_v2(p_auth_subject uuid, p_app_user_id uuid, p_status text, p_category text, p_project_id text, p_routing_tier text, p_search text, p_assignee text, p_appealed_only boolean, p_quality_verdict text, p_limit integer, p_offset integer) to service_role;

-- worker_portal_bi_list_referrals_v1 (8 args)
CREATE OR REPLACE FUNCTION public.worker_portal_bi_list_referrals_v1(p_auth_subject uuid, p_app_user_id uuid, p_status text DEFAULT NULL::text, p_source_mode text DEFAULT NULL::text, p_project_id text DEFAULT NULL::text, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 30, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_access jsonb;
  v_can_view_referrals boolean;
  v_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_status, ''))), '');
  v_source_mode text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_source_mode, ''))), '');
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_like text := null;
  v_limit integer := coalesce(p_limit, 30);
  v_offset integer := coalesce(p_offset, 0);
  v_counts jsonb;
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  v_access := public.worker_portal__internal_resolve_bi_actor_access(p_auth_subject, p_app_user_id);
  v_can_view_referrals := coalesce((v_access->>'can_view_referrals')::boolean, false);

  if not v_can_view_referrals then
    raise exception 'WORKER_REFERRAL_FORBIDDEN' using errcode = '42501';
  end if;

  if v_status is not null and v_status not in ('SUBMITTED', 'CONTACTING', 'HIRED', 'NOT_ELIGIBLE') then
    raise exception 'WORKER_REFERRAL_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_source_mode is not null and v_source_mode not in ('DIRECT_FORM', 'REFERRAL_LINK') then
    raise exception 'WORKER_REFERRAL_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_limit < 1 or v_limit > 100 or v_offset < 0 then
    raise exception 'WORKER_REFERRAL_INVALID_INPUT' using errcode = '22023';
  end if;
  if v_search is not null then
    v_search_like := '%' || pg_catalog.replace(
      pg_catalog.replace(
        pg_catalog.replace(v_search, '\', '\\'),
        '%', '\%'
      ),
      '_', '\_'
    ) || '%';
  end if;

  with all_refs as (
    select
      r.referral_id,
      r.crm_contact_id,
      r.crm_care_cycle_id,
      r.application_id,
      r.referred_by_worker_account_id,
      r.referred_by_worker_id,
      wa.display_name as referred_by_worker_name,
      wp.worker_code as referred_by_worker_code,
      r.referral_code_used,
      r.candidate_name,
      r.candidate_phone_masked,
      r.source_mode,
      r.brief_id,
      r.project_id,
      prj.display_name as project_name,
      case
        when b.brief_id is null then null
        else b.customer_name || ' — ' || ip.display_name
      end as job_title,
      public.worker_portal__internal_derive_referral_progress(r.crm_care_cycle_id) as progress_status,
      r.note,
      r.created_at,
      r.updated_at
    from public.worker_job_referrals r
    join public.worker_accounts wa
      on wa.worker_account_id = r.referred_by_worker_account_id
    left join public.worker_profiles wp
      on wp.worker_id = r.referred_by_worker_id
    left join public.recruitment_project_briefs b
      on b.brief_id = r.brief_id
    left join public.industrial_parks ip
      on ip.industrial_park_id = b.industrial_park_id
    left join public.direct_entry_projects prj
      on prj.project_id = r.project_id
  )
  select pg_catalog.jsonb_build_object(
    'total', count(*)::integer,
    'submitted', count(*) filter (where progress_status = 'SUBMITTED')::integer,
    'contacting', count(*) filter (where progress_status = 'CONTACTING')::integer,
    'hired', count(*) filter (where progress_status = 'HIRED')::integer,
    'not_eligible', count(*) filter (where progress_status = 'NOT_ELIGIBLE')::integer
  )
    into v_counts
    from all_refs;

  with filtered as (
    select
      r.referral_id,
      r.crm_contact_id,
      r.crm_care_cycle_id,
      r.application_id,
      r.referred_by_worker_account_id,
      r.referred_by_worker_id,
      wa.display_name as referred_by_worker_name,
      wp.worker_code as referred_by_worker_code,
      r.referral_code_used,
      r.candidate_name,
      r.candidate_phone_masked,
      r.source_mode,
      r.brief_id,
      r.project_id,
      prj.display_name as project_name,
      case
        when b.brief_id is null then null
        else b.customer_name || ' — ' || ip.display_name
      end as job_title,
      public.worker_portal__internal_derive_referral_progress(r.crm_care_cycle_id) as progress_status,
      r.note,
      r.created_at,
      r.updated_at
    from public.worker_job_referrals r
    join public.worker_accounts wa
      on wa.worker_account_id = r.referred_by_worker_account_id
    left join public.worker_profiles wp
      on wp.worker_id = r.referred_by_worker_id
    left join public.recruitment_project_briefs b
      on b.brief_id = r.brief_id
    left join public.industrial_parks ip
      on ip.industrial_park_id = b.industrial_park_id
    left join public.direct_entry_projects prj
      on prj.project_id = r.project_id
   where (v_source_mode is null or r.source_mode = v_source_mode)
     and (v_project_id is null or r.project_id = v_project_id)
     and (v_status is null or public.worker_portal__internal_derive_referral_progress(r.crm_care_cycle_id) = v_status)
     and (
       v_search is null
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.candidate_name), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.candidate_phone_masked), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(r.referral_code_used), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(wa.display_name), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(wp.worker_code, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(prj.display_name, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
       or pg_catalog.strpos(public.worker_identity_fold_vietnamese(coalesce(b.customer_name, '')), public.worker_identity_fold_vietnamese(v_search)) > 0
     )
  )
  select
    (select count(*)::integer from filtered),
    coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'referral_id', t.referral_id,
            'crm_contact_id', t.crm_contact_id,
            'crm_care_cycle_id', t.crm_care_cycle_id,
            'application_id', t.application_id,
            'referred_by_worker_account_id', t.referred_by_worker_account_id,
            'referred_by_worker_id', t.referred_by_worker_id,
            'referred_by_worker_name', t.referred_by_worker_name,
            'referred_by_worker_code', t.referred_by_worker_code,
            'referral_code_used', t.referral_code_used,
            'candidate_name', t.candidate_name,
            'candidate_phone_masked', t.candidate_phone_masked,
            'source_mode', t.source_mode,
            'brief_id', t.brief_id,
            'project_id', t.project_id,
            'project_name', t.project_name,
            'job_title', t.job_title,
            'progress_status', t.progress_status,
            'note', t.note,
            'created_at', public.project_hub__internal_iso_utc(t.created_at),
            'updated_at', public.project_hub__internal_iso_utc(t.updated_at)
          )
          order by t.created_at desc, t.referral_id desc
        )
        from (
          select *
            from filtered
           order by created_at desc, referral_id desc
           limit v_limit offset v_offset
        ) t
      ),
      '[]'::jsonb
    )
    into v_total, v_items;

  return pg_catalog.jsonb_build_object(
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'counts', v_counts,
    'items', v_items
  );
end;
$function$
;
revoke all on function public.worker_portal_bi_list_referrals_v1(p_auth_subject uuid, p_app_user_id uuid, p_status text, p_source_mode text, p_project_id text, p_search text, p_limit integer, p_offset integer) from public, anon, authenticated, service_role;
grant execute on function public.worker_portal_bi_list_referrals_v1(p_auth_subject uuid, p_app_user_id uuid, p_status text, p_source_mode text, p_project_id text, p_search text, p_limit integer, p_offset integer) to service_role;

commit;
