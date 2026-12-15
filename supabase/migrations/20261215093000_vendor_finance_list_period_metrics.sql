-- =============================================================================
-- Migration: 20261215093000_vendor_finance_list_period_metrics.sql
-- Purpose:
--   Extend `public.vendor_finance_list_vendors` and `public.vendor_finance_export_vendors`
--   with accounting period window filtering (`all`, `current`, `period`, `month`, `custom`)
--   and per-sub-ledger / per-partner / per-project / summary period flow metrics:
--     - `opening_balance_minor` (signed balance carried into the selected window)
--     - `period_payable_minor` (signed net payable incurred in window, netting
--       `ADJUSTMENT_DECREASE` directly against `DEBT_RECORDED + PAYROLL_RECORDED + ADJUSTMENT_INCREASE`)
--     - `period_paid_minor` (signed actual settlements in window: `PAYMENT_RECORDED`
--       + `ADVANCE_OFFSET_RECORDED` + `ADVANCE_RECORDED`, split into
--       `period_payment_minor` and `period_advance_offset_minor`)
--     - `current_balance_minor` (closing balance as of window end, satisfying
--       `opening_balance_minor + period_payable_minor - period_paid_minor = current_balance_minor`)
--
-- Security & Compatibility Invariants:
--   - Retires 15-arg `vendor_finance_list_vendors` and 13-arg `vendor_finance_export_vendors`
--     so zero PostgREST PGRST203 overload ambiguity exists.
--   - All 5 new trailing period parameters default to `null` (resolving to `'all'`
--     when omitted), preserving 100% backward compatibility with 15-arg / 13-arg callers.
--   - Preserves `SECURITY DEFINER`, `SET search_path = pg_catalog, public`,
--     BYPASSRLS table owner, and `service_role`-only EXECUTE ACL.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Retire prior overloads before replacing with period-aware signatures
-- -----------------------------------------------------------------------------
revoke all on function public.vendor_finance_export_vendors(
  uuid, uuid, text, text, text, text, uuid, text, text, text, text, boolean, text
) from public, anon, authenticated, service_role;

drop function if exists public.vendor_finance_export_vendors(
  uuid, uuid, text, text, text, text, uuid, text, text, text, text, boolean, text
);

revoke all on function public.vendor_finance_list_vendors(
  uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean
) from public, anon, authenticated, service_role;

drop function if exists public.vendor_finance_list_vendors(
  uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean
);

-- -----------------------------------------------------------------------------
-- 2. Period-aware `public.vendor_finance_list_vendors` (20 args)
-- -----------------------------------------------------------------------------
create or replace function public.vendor_finance_list_vendors(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_search text default null,
  p_active_filter text default 'all',
  p_balance_filter text default 'all',
  p_project_id text default null,
  p_accountant_user_id uuid default null,
  p_ledger_scope text default 'all',
  p_contract_type text default 'all',
  p_page integer default 1,
  p_page_size integer default 25,
  p_partner_kind text default 'ALL',
  p_tax_type text default 'all',
  p_group_by text default 'partner',
  p_overdue_only boolean default false,
  p_period_mode text default null,
  p_period_id uuid default null,
  p_month text default null,
  p_from_date date default null,
  p_to_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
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
     or p_balance_filter is null or p_balance_filter not in ('all', 'payable', 'advance', 'nonzero', 'has_entries', 'uninitialized', 'overdue')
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
    v_period_window := v_raw_window || pg_catalog.jsonb_build_object(
      'mode', 'month',
      'label', 'Tháng ' || pg_catalog.substr(v_month, 6, 2) || '/' || pg_catalog.substr(v_month, 1, 4)
    );
  else
    -- 'custom'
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
           v.tax_type
      from public.vendors v
     where v.vendor_id <> '__system_vendor__'
       and v_partner_kind in ('ALL', 'VENDOR')
    union all
    select 'COLLABORATOR'::text as partner_kind,
           c.collaborator_id as partner_id,
           c.display_name,
           c.active,
           c.tax_type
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
           end as period_sign
      from subledger_entries_raw ser
      left join subledger_entries_raw rev
        on rev.reverses_entry_id = ser.entry_id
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
           fc.tax_type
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
           coalesce(agg.sub_ledger_count, 0)::integer as sub_ledger_count,
           coalesce(agg.opening_balance_total_num, 0::numeric) as opening_balance_total_num,
           coalesce(agg.period_payable_total_num, 0::numeric) as period_payable_total_num,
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
  company_summary as (
    select coalesce((
             select sum(sr.opening_balance_num)
               from subledger_rollups sr
           ), 0::numeric) as total_opening_balance_num,
           coalesce((
             select sum(sr.period_payable_num)
               from subledger_rollups sr
           ), 0::numeric) as total_period_payable_num,
           coalesce((
             select sum(sr.period_paid_num)
               from subledger_rollups sr
           ), 0::numeric) as total_period_paid_num,
           coalesce((
             select sum(sr.current_balance_num)
               from subledger_rollups sr
              where sr.current_balance_num > 0
           ), 0::numeric) as total_payable_num,
           coalesce((
             select sum((-sr.current_balance_num))
               from subledger_rollups sr
              where sr.current_balance_num < 0
           ), 0::numeric) as total_advance_num,
           coalesce(sum(pr.shared_advance_balance_minor::numeric), 0::numeric) as total_shared_advance_num,
           coalesce((
             select sum(sr.current_balance_num)
               from subledger_rollups sr
           ), 0::numeric) as net_balance_num,
           coalesce((
             select sum(sr.overdue_payable_num)
               from subledger_rollups sr
           ), 0::numeric) as total_overdue_payable_num,
           coalesce((
             select sum(sr.overdue_entry_count)
               from subledger_rollups sr
           ), 0)::integer as total_overdue_entry_count,
           count(*) filter (where pr.payable_total_num > 0)::integer as vendors_with_payable_count,
           count(*) filter (where pr.advance_total_num > 0 or pr.shared_advance_balance_minor > 0)::integer as vendors_with_advance_count,
           count(*) filter (where pr.payable_total_num > 0 or pr.advance_total_num > 0 or pr.shared_advance_balance_minor > 0)::integer as vendors_with_nonzero_balance_count,
           count(*) filter (where pr.overdue_payable_num > 0)::integer as partners_with_overdue_count,
           count(*)::integer as total_partner_count,
           count(*) filter (where pr.partner_kind = 'VENDOR')::integer as vendor_count,
           count(*) filter (where pr.partner_kind = 'COLLABORATOR')::integer as collaborator_count,
           count(*) filter (where pr.entry_count = 0 and pr.shared_advance_movement_count = 0)::integer as uninitialized_vendor_count,
           (select count(*)::integer from subledger_rollups) as active_sub_ledger_count
      from partner_rollups pr
  ),
  non_project_rollup as (
    select coalesce((select sum(pr.shared_advance_balance_minor::numeric) from partner_rollups pr), 0::numeric) as shared_advance_total_num,
           (select count(*)::integer from partner_rollups pr where pr.shared_advance_balance_minor > 0) as shared_advance_partner_count,
           coalesce((select sum(sr.current_balance_num) from subledger_rollups sr where sr.ledger_scope = 'LEGACY_UNALLOCATED' and sr.current_balance_num > 0), 0::numeric) as legacy_payable_num,
           coalesce((select sum((-sr.current_balance_num)) from subledger_rollups sr where sr.ledger_scope = 'LEGACY_UNALLOCATED' and sr.current_balance_num < 0), 0::numeric) as legacy_advance_num,
           coalesce((select sum(sr.overdue_payable_num) from subledger_rollups sr where sr.ledger_scope = 'LEGACY_UNALLOCATED'), 0::numeric) as legacy_overdue_payable_num,
           coalesce((select sum(sr.entry_count) from subledger_rollups sr where sr.ledger_scope = 'LEGACY_UNALLOCATED'), 0)::integer as legacy_entry_count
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
     )
       and (not v_overdue_only or pr.overdue_payable_num > 0)
       and (
       v_search is null
       or pr.partner_id ilike '%' || v_search || '%'
       or pr.display_name ilike '%' || v_search || '%'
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
               'ledger_scope', sr.ledger_scope,
               'accountant_ref', sr.accountant_ref,
               'responsible_accountant_display_name', sr.accountant_display_name,
               'contract_type', sr.contract_type,
               'opening_balance_minor', pg_catalog.trunc(sr.opening_balance_num, 0)::text,
               'period_payable_minor', pg_catalog.trunc(sr.period_payable_num, 0)::text,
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
         or sr.project_id ilike '%' || v_search || '%'
         or sr.project_display_name ilike '%' || v_search || '%'
         or sr.partner_id ilike '%' || v_search || '%'
         or sr.partner_display_name ilike '%' || v_search || '%'
       )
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
     )
       and (not v_overdue_only or pj.overdue_payable_num > 0)
  )
  select pg_catalog.jsonb_build_object(
           'total_opening_balance_minor', pg_catalog.trunc(cs.total_opening_balance_num, 0)::text,
           'total_period_payable_minor', pg_catalog.trunc(cs.total_period_payable_num, 0)::text,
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
                          'sub_ledger_count', page_row.sub_ledger_count,
                          'opening_balance_total_minor', pg_catalog.trunc(page_row.opening_balance_total_num, 0)::text,
                          'period_payable_total_minor', pg_catalog.trunc(page_row.period_payable_total_num, 0)::text,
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
                          ((page_row.payable_total_num + page_row.advance_total_num + page_row.shared_advance_balance_minor::numeric) = 0) asc,
                          (page_row.payable_total_num + page_row.advance_total_num + page_row.shared_advance_balance_minor::numeric) desc,
                          pg_catalog.lower(page_row.display_name) asc,
                          page_row.partner_kind asc,
                          page_row.partner_id asc
                      )
                 from (
                   select f.*
                     from filtered_partners f
                    order by
                      ((f.payable_total_num + f.advance_total_num + f.shared_advance_balance_minor::numeric) = 0) asc,
                      (f.payable_total_num + f.advance_total_num + f.shared_advance_balance_minor::numeric) desc,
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
                          ((page_row.payable_total_num + page_row.advance_total_num) = 0) asc,
                          (page_row.payable_total_num + page_row.advance_total_num) desc,
                          pg_catalog.lower(page_row.project_display_name) asc,
                          page_row.project_id asc
                      )
                 from (
                   select f.*
                     from filtered_projects f
                    order by
                      ((f.payable_total_num + f.advance_total_num) = 0) asc,
                      (f.payable_total_num + f.advance_total_num) desc,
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
$function$;

revoke all on function public.vendor_finance_list_vendors(
  uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean, text, uuid, text, date, date
) from public, anon, authenticated, service_role;

grant execute on function public.vendor_finance_list_vendors(
  uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean, text, uuid, text, date, date
) to service_role;

-- -----------------------------------------------------------------------------
-- 3. Period-aware `public.vendor_finance_export_vendors` (18 args)
-- -----------------------------------------------------------------------------
create or replace function public.vendor_finance_export_vendors(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_search text default null,
  p_active_filter text default 'all',
  p_balance_filter text default 'all',
  p_project_id text default null,
  p_accountant_user_id uuid default null,
  p_ledger_scope text default 'all',
  p_contract_type text default 'all',
  p_partner_kind text default 'ALL',
  p_tax_type text default 'all',
  p_overdue_only boolean default false,
  p_group_by text default 'partner',
  p_period_mode text default null,
  p_period_id uuid default null,
  p_month text default null,
  p_from_date date default null,
  p_to_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_group_by text := pg_catalog.lower(nullif(pg_catalog.btrim(coalesce(p_group_by, 'partner')), ''));
  v_res jsonb;
  v_cap constant integer := 10000;
  v_total integer;
  v_vendors jsonb := '[]'::jsonb;
  v_projects jsonb := '[]'::jsonb;
begin
  if v_group_by is null or v_group_by not in ('partner', 'project') then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  v_res := public.vendor_finance_list_vendors(
    p_auth_subject,
    p_app_user_id,
    p_search,
    p_active_filter,
    p_balance_filter,
    p_project_id,
    p_accountant_user_id,
    p_ledger_scope,
    p_contract_type,
    1,
    100,
    p_partner_kind,
    p_tax_type,
    v_group_by,
    p_overdue_only,
    p_period_mode,
    p_period_id,
    p_month,
    p_from_date,
    p_to_date
  );
  v_total := coalesce((v_res->>'total')::integer, 0);
  if v_total > v_cap then
    raise exception 'VENDOR_FINANCE_EXPORT_ROW_CAP_EXCEEDED'
      using errcode = 'P0001';
  end if;

  if v_group_by = 'partner' then
    with page_nums as (
      select page_num
        from pg_catalog.generate_series(1, greatest(1, ((v_total + 99) / 100))) as page_num
    ),
    page_payloads as (
      select pn.page_num,
             case
               when pn.page_num = 1 then v_res
               else public.vendor_finance_list_vendors(
                 p_auth_subject,
                 p_app_user_id,
                 p_search,
                 p_active_filter,
                 p_balance_filter,
                 p_project_id,
                 p_accountant_user_id,
                 p_ledger_scope,
                 p_contract_type,
                 pn.page_num,
                 100,
                 p_partner_kind,
                 p_tax_type,
                 v_group_by,
                 p_overdue_only,
                 p_period_mode,
                 p_period_id,
                 p_month,
                 p_from_date,
                 p_to_date
               )
             end as page_json
        from page_nums pn
    ),
    collected as (
      select pp.page_num,
             t.ord,
             t.item
        from page_payloads pp,
             lateral pg_catalog.jsonb_array_elements(pp.page_json->'vendors') with ordinality as t(item, ord)
    )
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'partner_kind', c.item->>'partner_kind',
                 'partner_id', c.item->>'partner_id',
                 'vendor_id', c.item->>'vendor_id',
                 'display_name', c.item->>'display_name',
                 'tax_type', c.item->'tax_type',
                 'active', (c.item->>'active')::boolean,
                 'sub_ledger_count', (c.item->>'sub_ledger_count')::integer,
                 'opening_balance_total_minor', c.item->>'opening_balance_total_minor',
                 'period_payable_total_minor', c.item->>'period_payable_total_minor',
                 'period_paid_total_minor', c.item->>'period_paid_total_minor',
                 'payable_total_minor', c.item->>'payable_total_minor',
                 'advance_total_minor', c.item->>'advance_total_minor',
                 'shared_advance_balance_minor', c.item->>'shared_advance_balance_minor',
                 'overdue_payable_minor', c.item->>'overdue_payable_minor',
                 'overdue_entry_count', (c.item->>'overdue_entry_count')::integer,
                 'period_entry_count', (c.item->>'period_entry_count')::integer,
                 'last_effective_date', c.item->'last_effective_date'
               )
               order by c.page_num asc, c.ord asc
             ),
             '[]'::jsonb
           )
      into v_vendors
      from collected c;
  else
    with page_nums as (
      select page_num
        from pg_catalog.generate_series(1, greatest(1, ((v_total + 99) / 100))) as page_num
    ),
    page_payloads as (
      select pn.page_num,
             case
               when pn.page_num = 1 then v_res
               else public.vendor_finance_list_vendors(
                 p_auth_subject,
                 p_app_user_id,
                 p_search,
                 p_active_filter,
                 p_balance_filter,
                 p_project_id,
                 p_accountant_user_id,
                 p_ledger_scope,
                 p_contract_type,
                 pn.page_num,
                 100,
                 p_partner_kind,
                 p_tax_type,
                 v_group_by,
                 p_overdue_only,
                 p_period_mode,
                 p_period_id,
                 p_month,
                 p_from_date,
                 p_to_date
               )
             end as page_json
        from page_nums pn
    ),
    collected as (
      select pp.page_num,
             t.ord,
             t.item
        from page_payloads pp,
             lateral pg_catalog.jsonb_array_elements(pp.page_json->'projects') with ordinality as t(item, ord)
    )
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'project_id', c.item->>'project_id',
                 'project_display_name', c.item->>'project_display_name',
                 'project_active', (c.item->>'project_active')::boolean,
                 'partner_count', (c.item->>'partner_count')::integer,
                 'sub_ledger_count', (c.item->>'sub_ledger_count')::integer,
                 'opening_balance_total_minor', c.item->>'opening_balance_total_minor',
                 'period_payable_total_minor', c.item->>'period_payable_total_minor',
                 'period_paid_total_minor', c.item->>'period_paid_total_minor',
                 'payable_total_minor', c.item->>'payable_total_minor',
                 'advance_total_minor', c.item->>'advance_total_minor',
                 'overdue_payable_minor', c.item->>'overdue_payable_minor',
                 'overdue_entry_count', (c.item->>'overdue_entry_count')::integer,
                 'entry_count', (c.item->>'entry_count')::integer,
                 'period_entry_count', (c.item->>'period_entry_count')::integer,
                 'last_effective_date', c.item->'last_effective_date'
               )
               order by c.page_num asc, c.ord asc
             ),
             '[]'::jsonb
           )
      into v_projects
      from collected c;
  end if;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_res->>'authorization_date',
    'period_window', v_res->'period_window',
    'filters', v_res->'filters',
    'group_by', v_group_by,
    'row_cap', v_cap,
    'total', v_total,
    'vendors', v_vendors,
    'projects', v_projects
  );
end;
$function$;

revoke all on function public.vendor_finance_export_vendors(
  uuid, uuid, text, text, text, text, uuid, text, text, text, text, boolean, text, text, uuid, text, date, date
) from public, anon, authenticated, service_role;

grant execute on function public.vendor_finance_export_vendors(
  uuid, uuid, text, text, text, text, uuid, text, text, text, text, boolean, text, text, uuid, text, date, date
) to service_role;

-- -----------------------------------------------------------------------------
-- 4. Security, BYPASSRLS Owner, Zero-Overload & ACL Postcheck
-- -----------------------------------------------------------------------------
do $postcheck$
declare
  v_service_rpcs constant text[] := array[
    'public.vendor_finance_list_vendors(uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean, text, uuid, text, date, date)',
    'public.vendor_finance_export_vendors(uuid, uuid, text, text, text, text, uuid, text, text, text, text, boolean, text, text, uuid, text, date, date)'
  ];
  v_unique_fn_names constant text[] := array[
    'vendor_finance_list_vendors',
    'vendor_finance_export_vendors'
  ];
  v_fn_name text;
  v_overload_count integer;
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_base_owner_oid oid;
  v_base_owner name;
  v_base_owner_bypassrls boolean := false;
  v_can_set_owner boolean := false;
  v_rec record;
  v_bad_internal_count integer := 0;
  v_def text;
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Migration 20261215093000 postcheck failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  foreach v_fn_name in array v_unique_fn_names loop
    select count(*)::integer
      into v_overload_count
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = v_fn_name;

    if v_overload_count <> 1 then
      raise exception 'Migration 20261215093000 postcheck failed: expected exactly 1 overload for %, got %', v_fn_name, v_overload_count
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261215093000 postcheck failed: missing service RPC %', v_sig
        using errcode = '55000';
    end if;

    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);
    execute pg_catalog.format('grant execute on function %s to service_role', v_sig);

    select p.prosecdef, p.proconfig, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_rec
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[])))
       or not coalesce(v_rec.owner_bypassrls, false) then
      raise exception 'Migration 20261215093000 postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Migration 20261215093000 postcheck failed: RPC ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  select count(*)::integer
    into v_bad_internal_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and pg_catalog.strpos(p.proname, '__internal_') > 0
     and (
       pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
     );

  if v_bad_internal_count <> 0 then
    raise exception 'Migration 20261215093000 postcheck failed: % *__internal_* function(s) have unexpected EXECUTE grants', v_bad_internal_count
      using errcode = '55000';
  end if;

  v_def := pg_catalog.pg_get_functiondef(
    'public.vendor_finance_list_vendors(uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean, text, uuid, text, date, date)'::pg_catalog.regprocedure
  );
  if pg_catalog.strpos(v_def, '''period_payable_minor''') = 0
     or pg_catalog.strpos(v_def, '''period_paid_minor''') = 0
     or pg_catalog.strpos(v_def, '''period_window''') = 0 then
    raise exception 'Migration 20261215093000 postcheck failed: period metrics keys missing in vendor_finance_list_vendors'
      using errcode = '55000';
  end if;
end
$postcheck$;

commit;
