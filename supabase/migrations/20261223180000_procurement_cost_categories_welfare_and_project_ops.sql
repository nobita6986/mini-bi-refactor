-- Migration #382: Procurement Scope & 2-Layer Soft Standardization
-- 1. Expand cost_category_code CHECK constraints on company_assets and branch_finance_entries
--    to include WELFARE_EVENT (Phuc loi, sinh nhat, su kien & tiep khach)
--    and PROJECT_WORKER_SUPPORT (Vat tu ho tro NLD & tuyen dung du an).
-- 2. Update approval_create_or_update_request_v1 cost_category_code allowlist.
-- 3. Enrich branch_list_v1 with non-PII project_options (active projects + branch_id)
--    and directory_people (person_id, display_name, personnel_code) so every internal
--    employee can pick an active project or beneficiary employee in ApprovalCreateDialog
--    without relaxing employee_options privacy for STAFF_DIRECTORY.

do $$
declare
  v_con record;
begin
  for v_con in
    select conname
      from pg_catalog.pg_constraint
     where conrelid = 'public.company_assets'::regclass
       and contype = 'c'
       and pg_catalog.pg_get_constraintdef(oid) ilike '%cost_category_code%'
  loop
    execute pg_catalog.format(
      'alter table public.company_assets drop constraint %I',
      v_con.conname
    );
  end loop;

  alter table public.company_assets
    add constraint company_assets_cost_category_code_chk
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
      'WELFARE_EVENT',
      'PROJECT_WORKER_SUPPORT',
      'OTHER'
    ));

  for v_con in
    select conname
      from pg_catalog.pg_constraint
     where conrelid = 'public.branch_finance_entries'::regclass
       and contype = 'c'
       and pg_catalog.pg_get_constraintdef(oid) ilike '%cost_category_code%'
  loop
    execute pg_catalog.format(
      'alter table public.branch_finance_entries drop constraint %I',
      v_con.conname
    );
  end loop;

  alter table public.branch_finance_entries
    add constraint branch_finance_entries_cost_category_code_chk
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
      'WELFARE_EVENT',
      'PROJECT_WORKER_SUPPORT',
      'OTHER'
    ));
end
$$;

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
        'RENT_FACILITY', 'UTILITIES', 'STATIONERY', 'REPAIR_MAINTENANCE',
        'WELFARE_EVENT', 'PROJECT_WORKER_SUPPORT', 'OTHER'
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

create or replace function public.branch_list_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_search text default null,
  p_lifecycle_group text default 'ALL',
  p_branch_kind text default 'ALL'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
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
           v_search_like is null
           or pg_catalog.lower(b.branch_code) like v_search_like escape '\'
           or pg_catalog.lower(b.display_name) like v_search_like escape '\'
           or pg_catalog.lower(b.address) like v_search_like escape '\'
           or pg_catalog.lower(coalesce(prov.display_name, '')) like v_search_like escape '\'
           or pg_catalog.lower(coalesce(mgr.summary->>'display_name', '')) like v_search_like escape '\'
           or pg_catalog.lower(coalesce(mgr.summary->>'personnel_code', '')) like v_search_like escape '\'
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
$function$;

revoke all on function public.branch_list_v1(uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.branch_list_v1(uuid, uuid, text, text, text)
  to service_role;
