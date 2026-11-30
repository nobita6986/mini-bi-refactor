-- =============================================================================
-- Partner Vendor Finance Portal Read-Only RPCs
--
-- Scope (100% forward migration; zero historical migration edits):
--   1. public.partner_vendor_finance_overview
--   2. public.partner_vendor_finance_list_transactions
--   3. public.partner_vendor_finance_monthly_report
--
-- Security invariants:
--   - Authenticated exclusively via partner__internal_assert_partner_session(..., 'VENDOR').
--   - Vendor scope derived exclusively from v_pa.vendor_id (never accepts p_vendor_id).
--   - Zero staff PII exposed (deterministic md5 book_key replaces accountant_ref).
--   - Never nets payable (> 0) against advance (< 0) across separate books.
--   - SECURITY DEFINER, search_path = pg_catalog, public, service_role EXECUTE only.
-- =============================================================================

begin;

-- 1. Vendor portal finance overview (sub-ledger cards, summary, shared advance, projects)
create or replace function public.partner_vendor_finance_overview(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text default null,
  p_contract_type text default 'all'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_pa public.partner_accounts%rowtype;
  v_vendor_id text;
  v_vendor public.vendors%rowtype;
  v_today date := (pg_catalog.timezone('Asia/Ho_Chi_Minh', pg_catalog.now()))::date;
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_shared_balance numeric := 0::numeric;
  v_shared_count integer := 0;
  v_has_any_ledger boolean := false;
  v_summary jsonb;
  v_sub_ledgers jsonb := '[]'::jsonb;
  v_available_projects jsonb := '[]'::jsonb;
begin
  v_pa := public.partner__internal_assert_partner_session(p_auth_subject, p_app_user_id, false, 'VENDOR');
  v_vendor_id := v_pa.vendor_id;

  if v_project_id is not null and v_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  if p_contract_type is null or p_contract_type not in ('all', 'SEASONAL', 'OFFICIAL', 'UNCLASSIFIED') then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  select v.*
    into v_vendor
    from public.vendors v
   where v.vendor_id = v_vendor_id
     and v.vendor_id <> '__system_vendor__';

  if not found then
    raise exception 'PARTNER_VENDOR_NOT_FOUND' using errcode = 'P0002';
  end if;

  select (
    exists (select 1 from public.vendor_finance_entries e where e.vendor_id = v_vendor_id)
    or exists (select 1 from public.vendor_finance_reconciliations r where r.vendor_id = v_vendor_id)
    or exists (select 1 from public.vendor_finance_shared_advance_movements m where m.vendor_id = v_vendor_id)
  )
    into v_has_any_ledger;

  select coalesce(lat.balance_after_minor, 0)::numeric,
         coalesce(cnt.cnt, 0)::integer
    into v_shared_balance, v_shared_count
    from (select 1) d
    left join lateral (
      select m.balance_after_minor
        from public.vendor_finance_shared_advance_movements m
       where m.vendor_id = v_vendor_id
       order by m.vendor_advance_sequence desc
       limit 1
    ) lat on true
    left join lateral (
      select count(*)::integer as cnt
        from public.vendor_finance_shared_advance_movements m
       where m.vendor_id = v_vendor_id
    ) cnt on true;

  with project_ids as (
    select distinct e.project_id
      from public.vendor_finance_entries e
     where e.vendor_id = v_vendor_id
       and e.ledger_scope = 'PROJECT_ACCOUNTANT'
       and e.project_id is not null
    union
    select distinct r.project_id
      from public.vendor_finance_reconciliations r
     where r.vendor_id = v_vendor_id
       and r.ledger_scope = 'PROJECT_ACCOUNTANT'
       and r.project_id is not null
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'project_id', p.project_id,
               'display_name', p.display_name,
               'active', coalesce(p.active, false)
             )
             order by pg_catalog.lower(coalesce(p.display_name, p.project_id)) asc, p.project_id asc
           ),
           '[]'::jsonb
         )
    into v_available_projects
    from project_ids pi
    join public.direct_entry_projects p
      on p.project_id = pi.project_id;

  with candidate_books as (
    select src.ledger_scope,
           src.project_id,
           src.accountant_ref,
           src.contract_type
      from (
        select distinct
               e.ledger_scope,
               e.project_id,
               e.responsible_accountant_user_id as accountant_ref,
               e.contract_type
          from public.vendor_finance_entries e
         where e.vendor_id = v_vendor_id
        union
        select distinct
               r.ledger_scope,
               r.project_id,
               r.responsible_accountant_user_id as accountant_ref,
               r.contract_type
          from public.vendor_finance_reconciliations r
         where r.vendor_id = v_vendor_id
      ) src
     where (v_project_id is null or (src.ledger_scope = 'PROJECT_ACCOUNTANT' and src.project_id = v_project_id))
       and (p_contract_type = 'all' or src.contract_type = p_contract_type)
  ),
  enriched as (
    select pg_catalog.md5(
             cb.ledger_scope
             || '|'
             || coalesce(cb.project_id, '')
             || '|'
             || coalesce(cb.accountant_ref::text, '')
             || '|'
             || cb.contract_type
           ) as book_key,
           cb.ledger_scope,
           cb.project_id,
           p.display_name as project_display_name,
           coalesce(p.active, false) as project_active,
           cb.contract_type,
           coalesce(lat.balance_after_minor, 0)::numeric as current_balance_num,
           coalesce(cnt.entry_count, 0)::integer as entry_count,
           coalesce(cnt.has_opening_entry, false) as has_opening_entry,
           cnt.latest_effective_date::text as latest_effective_date
      from candidate_books cb
      left join public.direct_entry_projects p
        on p.project_id = cb.project_id
      left join lateral (
        select e.balance_after_minor
          from public.vendor_finance_entries e
         where e.vendor_id = v_vendor_id
           and e.ledger_scope = cb.ledger_scope
           and e.project_id is not distinct from cb.project_id
           and e.responsible_accountant_user_id is not distinct from cb.accountant_ref
           and e.contract_type = cb.contract_type
         order by e.vendor_sequence desc
         limit 1
      ) lat on true
      left join lateral (
        select count(*)::integer as entry_count,
               coalesce(bool_or(e.entry_type in ('OPENING_PAYABLE', 'OPENING_ADVANCE')), false) as has_opening_entry,
               max(e.effective_date) as latest_effective_date
          from public.vendor_finance_entries e
         where e.vendor_id = v_vendor_id
           and e.ledger_scope = cb.ledger_scope
           and e.project_id is not distinct from cb.project_id
           and e.responsible_accountant_user_id is not distinct from cb.accountant_ref
           and e.contract_type = cb.contract_type
      ) cnt on true
  )
  select pg_catalog.jsonb_build_object(
           'payable_minor', pg_catalog.trunc(coalesce(sum(greatest(en.current_balance_num, 0::numeric)), 0::numeric), 0)::text,
           'sub_ledger_advance_minor', pg_catalog.trunc(coalesce(sum(greatest(-en.current_balance_num, 0::numeric)), 0::numeric), 0)::text,
           'shared_advance_balance_minor', pg_catalog.trunc(v_shared_balance, 0)::text,
           'shared_advance_movement_count', v_shared_count,
           'sub_ledger_count', count(*)::integer,
           'has_any_ledger', v_has_any_ledger
         ),
         coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'book_key', en.book_key,
               'ledger_scope', en.ledger_scope,
               'project_id', en.project_id,
               'project_display_name', en.project_display_name,
               'project_active', en.project_active,
               'contract_type', en.contract_type,
               'current_balance_minor', pg_catalog.trunc(en.current_balance_num, 0)::text,
               'balance_direction', case
                 when en.current_balance_num > 0 then 'PAYABLE'
                 when en.current_balance_num < 0 then 'ADVANCE'
                 else 'BALANCED'
               end,
               'payable_minor', pg_catalog.trunc(greatest(en.current_balance_num, 0::numeric), 0)::text,
               'advance_minor', pg_catalog.trunc(greatest(-en.current_balance_num, 0::numeric), 0)::text,
               'entry_count', en.entry_count,
               'has_opening_entry', en.has_opening_entry,
               'latest_effective_date', en.latest_effective_date
             )
             order by
               (en.ledger_scope <> 'PROJECT_ACCOUNTANT') asc,
               pg_catalog.lower(coalesce(en.project_display_name, '')) asc,
               coalesce(en.project_id, '') asc,
               case en.contract_type
                 when 'SEASONAL' then 1
                 when 'OFFICIAL' then 2
                 else 3
               end asc,
               en.book_key asc
           ),
           '[]'::jsonb
         )
    into v_summary, v_sub_ledgers
    from enriched en;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_today::text,
    'vendor', pg_catalog.jsonb_build_object(
      'vendor_id', v_vendor.vendor_id,
      'display_name', v_vendor.display_name
    ),
    'filters', pg_catalog.jsonb_build_object(
      'project_id', v_project_id,
      'contract_type', p_contract_type
    ),
    'summary', v_summary,
    'sub_ledgers', v_sub_ledgers,
    'available_projects', v_available_projects
  );
end;
$function$;
revoke all on function public.partner_vendor_finance_overview(uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.partner_vendor_finance_overview(uuid, uuid, text, text)
  to service_role;

-- 2. Vendor portal unified transaction history (sub-ledger entries + shared advance movements)
create or replace function public.partner_vendor_finance_list_transactions(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text default null,
  p_contract_type text default 'all',
  p_month text default null,
  p_transaction_category text default 'all',
  p_page integer default 1,
  p_page_size integer default 25
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_pa public.partner_accounts%rowtype;
  v_vendor_id text;
  v_vendor public.vendors%rowtype;
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_month text := nullif(pg_catalog.btrim(coalesce(p_month, '')), '');
  v_month_start date := null;
  v_month_end date := null;
  v_total integer := 0;
  v_total_pages integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  v_pa := public.partner__internal_assert_partner_session(p_auth_subject, p_app_user_id, false, 'VENDOR');
  v_vendor_id := v_pa.vendor_id;

  if v_project_id is not null and v_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  if p_contract_type is null or p_contract_type not in ('all', 'SEASONAL', 'OFFICIAL', 'UNCLASSIFIED') then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  if v_month is not null then
    if v_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
      raise exception 'PARTNER_INVALID' using errcode = '22023';
    end if;
    v_month_start := pg_catalog.to_date(v_month || '-01', 'YYYY-MM-DD');
    if pg_catalog.date_part('year', v_month_start)::integer not between 1970 and 2999 then
      raise exception 'PARTNER_INVALID' using errcode = '22023';
    end if;
    v_month_end := (v_month_start + interval '1 month')::date;
  end if;

  if p_transaction_category is null or p_transaction_category not in (
    'all',
    'OPENING',
    'OBLIGATION',
    'PAYMENT',
    'ADVANCE',
    'OFFSET',
    'REFUND',
    'ADJUSTMENT',
    'REVERSAL'
  ) then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  if p_page is null or p_page < 1 or p_page > 1000 then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  if p_page_size is null or p_page_size < 1 or p_page_size > 100 then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  select v.*
    into v_vendor
    from public.vendors v
   where v.vendor_id = v_vendor_id
     and v.vendor_id <> '__system_vendor__';

  if not found then
    raise exception 'PARTNER_VENDOR_NOT_FOUND' using errcode = 'P0002';
  end if;

  with combined as (
    select e.entry_id as transaction_id,
           'SUB_LEDGER'::text as source_kind,
           e.ledger_scope,
           e.effective_date,
           e.document_no,
           e.project_id,
           coalesce(p.display_name, e.project_display_name_snapshot) as project_display_name,
           e.contract_type,
           e.entry_type as transaction_type,
           case e.entry_type
             when 'OPENING_PAYABLE' then 'OPENING'
             when 'OPENING_ADVANCE' then 'OPENING'
             when 'DEBT_RECORDED' then 'OBLIGATION'
             when 'PAYROLL_RECORDED' then 'OBLIGATION'
             when 'PAYMENT_RECORDED' then 'PAYMENT'
             when 'ADVANCE_RECORDED' then 'ADVANCE'
             when 'ADVANCE_OFFSET_RECORDED' then 'OFFSET'
             when 'ADJUSTMENT_INCREASE' then 'ADJUSTMENT'
             when 'ADJUSTMENT_DECREASE' then 'ADJUSTMENT'
             when 'REVERSAL' then 'REVERSAL'
           end as transaction_category,
           e.amount_minor::text as amount_minor,
           e.balance_delta_minor::text as balance_delta_minor,
           e.balance_after_minor::text as balance_after_minor,
           exists (
             select 1
               from public.vendor_finance_entries rev
              where rev.reverses_entry_id = e.entry_id
           ) as is_reversed,
           orig.document_no as reversed_document_no,
           e.created_at as created_at_ts
      from public.vendor_finance_entries e
      left join public.direct_entry_projects p
        on p.project_id = e.project_id
      left join public.vendor_finance_entries orig
        on orig.entry_id = e.reverses_entry_id
     where e.vendor_id = v_vendor_id

    union all

    select m.movement_id as transaction_id,
           'SHARED_ADVANCE'::text as source_kind,
           'SHARED_ADVANCE'::text as ledger_scope,
           m.effective_date,
           m.document_no,
           null::text as project_id,
           null::text as project_display_name,
           null::text as contract_type,
           m.movement_type as transaction_type,
           case m.movement_type
             when 'ADVANCE_FUNDED' then 'ADVANCE'
             when 'VENDOR_REFUND_RECORDED' then 'REFUND'
             when 'REVERSAL' then 'REVERSAL'
           end as transaction_category,
           m.amount_minor::text as amount_minor,
           m.balance_delta_minor::text as balance_delta_minor,
           m.balance_after_minor::text as balance_after_minor,
           exists (
             select 1
               from public.vendor_finance_shared_advance_movements rev
              where rev.reverses_movement_id = m.movement_id
           ) as is_reversed,
           orig.document_no as reversed_document_no,
           m.created_at as created_at_ts
      from public.vendor_finance_shared_advance_movements m
      left join public.vendor_finance_shared_advance_movements orig
        on orig.movement_id = m.reverses_movement_id
     where m.vendor_id = v_vendor_id
       and m.movement_type <> 'PROJECT_OFFSET_APPLIED'
       and not (m.movement_type = 'REVERSAL' and orig.movement_type = 'PROJECT_OFFSET_APPLIED')
  ),
  filtered as (
    select c.*
      from combined c
     where (v_project_id is null or c.project_id = v_project_id)
       and (p_contract_type = 'all' or c.contract_type = p_contract_type)
       and (v_month_start is null or (c.effective_date >= v_month_start and c.effective_date < v_month_end))
       and (p_transaction_category = 'all' or c.transaction_category = p_transaction_category)
  )
  select
    (select count(*)::integer from filtered),
    coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'transaction_id', pg_row.transaction_id,
            'source_kind', pg_row.source_kind,
            'ledger_scope', pg_row.ledger_scope,
            'effective_date', pg_row.effective_date::text,
            'document_no', pg_row.document_no,
            'project_id', pg_row.project_id,
            'project_display_name', pg_row.project_display_name,
            'contract_type', pg_row.contract_type,
            'transaction_type', pg_row.transaction_type,
            'transaction_category', pg_row.transaction_category,
            'amount_minor', pg_row.amount_minor,
            'balance_delta_minor', pg_row.balance_delta_minor,
            'balance_after_minor', pg_row.balance_after_minor,
            'is_reversed', pg_row.is_reversed,
            'reversed_document_no', pg_row.reversed_document_no,
            'created_at', pg_catalog.to_char(pg_row.created_at_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
          )
          order by pg_row.effective_date desc, pg_row.created_at_ts desc, pg_row.document_no desc
        )
        from (
          select f.*
            from filtered f
           order by f.effective_date desc, f.created_at_ts desc, f.document_no desc
           limit p_page_size offset (p_page - 1) * p_page_size
        ) pg_row
      ),
      '[]'::jsonb
    )
    into v_total, v_items;

  v_total := coalesce(v_total, 0);
  v_total_pages := case when v_total = 0 then 0 else ((v_total + p_page_size - 1) / p_page_size) end;

  return pg_catalog.jsonb_build_object(
    'filters', pg_catalog.jsonb_build_object(
      'project_id', v_project_id,
      'contract_type', p_contract_type,
      'month', v_month,
      'category', p_transaction_category
    ),
    'pagination', pg_catalog.jsonb_build_object(
      'page', p_page,
      'page_size', p_page_size,
      'total_count', v_total,
      'total_pages', v_total_pages
    ),
    'items', v_items
  );
end;
$function$;
revoke all on function public.partner_vendor_finance_list_transactions(uuid, uuid, text, text, text, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.partner_vendor_finance_list_transactions(uuid, uuid, text, text, text, text, integer, integer)
  to service_role;

-- 3. Vendor portal monthly report (non-netted sub-ledger breakdown + legacy rows)
create or replace function public.partner_vendor_finance_monthly_report(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_month text,
  p_project_id text default null,
  p_contract_type text default 'all'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_pa public.partner_accounts%rowtype;
  v_vendor_id text;
  v_vendor public.vendors%rowtype;
  v_today date := (pg_catalog.timezone('Asia/Ho_Chi_Minh', pg_catalog.now()))::date;
  v_month text := nullif(pg_catalog.btrim(coalesce(p_month, '')), '');
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_month_start date;
  v_month_end date;
  v_totals jsonb;
  v_rows jsonb := '[]'::jsonb;
  v_legacy_rows jsonb := '[]'::jsonb;
begin
  v_pa := public.partner__internal_assert_partner_session(p_auth_subject, p_app_user_id, false, 'VENDOR');
  v_vendor_id := v_pa.vendor_id;

  if v_month is null or v_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  v_month_start := pg_catalog.to_date(v_month || '-01', 'YYYY-MM-DD');
  if pg_catalog.date_part('year', v_month_start)::integer not between 1970 and 2999 then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;
  v_month_end := (v_month_start + interval '1 month')::date;

  if v_project_id is not null and v_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  if p_contract_type is null or p_contract_type not in ('all', 'SEASONAL', 'OFFICIAL', 'UNCLASSIFIED') then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  select v.*
    into v_vendor
    from public.vendors v
   where v.vendor_id = v_vendor_id
     and v.vendor_id <> '__system_vendor__';

  if not found then
    raise exception 'PARTNER_VENDOR_NOT_FOUND' using errcode = 'P0002';
  end if;

  with candidate_books as (
    select distinct
           src.project_id,
           src.accountant_user_id,
           src.contract_type
      from (
        select e.project_id,
               e.responsible_accountant_user_id as accountant_user_id,
               e.contract_type
          from public.vendor_finance_entries e
         where e.vendor_id = v_vendor_id
           and e.ledger_scope = 'PROJECT_ACCOUNTANT'
        union
        select r.project_id,
               r.responsible_accountant_user_id as accountant_user_id,
               r.contract_type
          from public.vendor_finance_reconciliations r
         where r.vendor_id = v_vendor_id
           and r.ledger_scope = 'PROJECT_ACCOUNTANT'
      ) src
     where (v_project_id is null or src.project_id = v_project_id)
       and (p_contract_type = 'all' or src.contract_type = p_contract_type)
  ),
  entry_flags as (
    select e.*,
           exists (
             select 1
               from public.vendor_finance_entries rev
              where rev.reverses_entry_id = e.entry_id
           ) as is_reversed
      from public.vendor_finance_entries e
     where e.vendor_id = v_vendor_id
       and e.ledger_scope = 'PROJECT_ACCOUNTANT'
       and (v_project_id is null or e.project_id = v_project_id)
       and (p_contract_type = 'all' or e.contract_type = p_contract_type)
  ),
  book_metrics as (
    select pg_catalog.md5(
             'PROJECT_ACCOUNTANT|'
             || coalesce(cb.project_id, '')
             || '|'
             || coalesce(cb.accountant_user_id::text, '')
             || '|'
             || cb.contract_type
           ) as book_key,
           cb.project_id,
           p.display_name as project_display_name,
           coalesce(p.active, false) as project_active,
           cb.contract_type,
           coalesce(sum(ef.balance_delta_minor::numeric) filter (where ef.effective_date < v_month_start), 0::numeric) as before_month_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.effective_date >= v_month_start
               and ef.effective_date < v_month_end
               and ef.entry_type = 'OPENING_PAYABLE'
               and not ef.is_reversed
           ), 0::numeric) as opening_payable_in_month_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.effective_date >= v_month_start
               and ef.effective_date < v_month_end
               and ef.entry_type = 'OPENING_ADVANCE'
               and not ef.is_reversed
           ), 0::numeric) as opening_advance_in_month_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.effective_date >= v_month_start
               and ef.effective_date < v_month_end
               and ef.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE')
               and not ef.is_reversed
           ), 0::numeric) as obligations_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.effective_date >= v_month_start
               and ef.effective_date < v_month_end
               and ef.entry_type in ('PAYMENT_RECORDED', 'ADJUSTMENT_DECREASE')
               and not ef.is_reversed
           ), 0::numeric) as paid_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.effective_date >= v_month_start
               and ef.effective_date < v_month_end
               and ef.entry_type = 'ADVANCE_RECORDED'
               and not ef.is_reversed
           ), 0::numeric) as advanced_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.effective_date >= v_month_start
               and ef.effective_date < v_month_end
               and ef.entry_type = 'ADVANCE_OFFSET_RECORDED'
               and not ef.is_reversed
           ), 0::numeric) as advance_offset_num,
           coalesce(sum(ef.balance_delta_minor::numeric) filter (
             where ef.effective_date >= v_month_start
               and ef.effective_date < v_month_end
           ), 0::numeric) as net_change_num,
           coalesce(sum(ef.balance_delta_minor::numeric) filter (
             where ef.effective_date < v_month_end
           ), 0::numeric) as closing_num,
           coalesce(sum(ef.balance_delta_minor::numeric), 0::numeric) as current_num,
           count(ef.entry_id) filter (
             where ef.effective_date >= v_month_start
               and ef.effective_date < v_month_end
           )::integer as in_month_entry_count,
           count(ef.entry_id)::integer as total_entry_count
      from candidate_books cb
      join public.direct_entry_projects p
        on p.project_id = cb.project_id
      left join entry_flags ef
        on ef.project_id = cb.project_id
       and ef.responsible_accountant_user_id = cb.accountant_user_id
       and ef.contract_type = cb.contract_type
     group by cb.project_id, p.display_name, p.active,
              cb.accountant_user_id, cb.contract_type
  ),
  book_metrics_enriched as (
    select bm.*,
           greatest(bm.before_month_num, 0::numeric) as before_month_payable_num,
           greatest(-bm.before_month_num, 0::numeric) as before_month_advance_num,
           greatest(
             bm.before_month_num + bm.opening_payable_in_month_num - bm.opening_advance_in_month_num,
             0::numeric
           ) as opening_payable_num,
           greatest(
             -(bm.before_month_num + bm.opening_payable_in_month_num - bm.opening_advance_in_month_num),
             0::numeric
           ) as opening_advance_num,
           (bm.paid_num + bm.advanced_num) as paid_and_advanced_num,
           greatest(bm.closing_num, 0::numeric) as closing_payable_num,
           greatest(-bm.closing_num, 0::numeric) as closing_advance_num
      from book_metrics bm
  )
  select pg_catalog.jsonb_build_object(
           'sub_ledger_count', count(*)::integer,
           'balance_before_month_payable_minor', pg_catalog.trunc(coalesce(sum(before_month_payable_num), 0::numeric), 0)::text,
           'balance_before_month_advance_minor', pg_catalog.trunc(coalesce(sum(before_month_advance_num), 0::numeric), 0)::text,
           'opening_payable_in_month_minor', pg_catalog.trunc(coalesce(sum(opening_payable_in_month_num), 0::numeric), 0)::text,
           'opening_advance_in_month_minor', pg_catalog.trunc(coalesce(sum(opening_advance_in_month_num), 0::numeric), 0)::text,
           'opening_payable_minor', pg_catalog.trunc(coalesce(sum(opening_payable_num), 0::numeric), 0)::text,
           'opening_advance_minor', pg_catalog.trunc(coalesce(sum(opening_advance_num), 0::numeric), 0)::text,
           'obligations_in_month_minor', pg_catalog.trunc(coalesce(sum(obligations_num), 0::numeric), 0)::text,
           'paid_in_month_minor', pg_catalog.trunc(coalesce(sum(paid_num), 0::numeric), 0)::text,
           'advanced_in_month_minor', pg_catalog.trunc(coalesce(sum(advanced_num), 0::numeric), 0)::text,
           'advance_offset_in_month_minor', pg_catalog.trunc(coalesce(sum(advance_offset_num), 0::numeric), 0)::text,
           'paid_and_advanced_in_month_minor', pg_catalog.trunc(coalesce(sum(paid_and_advanced_num), 0::numeric), 0)::text,
           'closing_payable_minor', pg_catalog.trunc(coalesce(sum(closing_payable_num), 0::numeric), 0)::text,
           'closing_advance_minor', pg_catalog.trunc(coalesce(sum(closing_advance_num), 0::numeric), 0)::text
         ),
         coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'book_key', r.book_key,
               'project_id', r.project_id,
               'project_display_name', r.project_display_name,
               'project_active', r.project_active,
               'contract_type', r.contract_type,
               'balance_before_month_minor', pg_catalog.trunc(r.before_month_num, 0)::text,
               'opening_payable_in_month_minor', pg_catalog.trunc(r.opening_payable_in_month_num, 0)::text,
               'opening_advance_in_month_minor', pg_catalog.trunc(r.opening_advance_in_month_num, 0)::text,
               'opening_payable_minor', pg_catalog.trunc(r.opening_payable_num, 0)::text,
               'opening_advance_minor', pg_catalog.trunc(r.opening_advance_num, 0)::text,
               'obligations_in_month_minor', pg_catalog.trunc(r.obligations_num, 0)::text,
               'paid_in_month_minor', pg_catalog.trunc(r.paid_num, 0)::text,
               'advanced_in_month_minor', pg_catalog.trunc(r.advanced_num, 0)::text,
               'advance_offset_in_month_minor', pg_catalog.trunc(r.advance_offset_num, 0)::text,
               'paid_and_advanced_in_month_minor', pg_catalog.trunc(r.paid_and_advanced_num, 0)::text,
               'net_change_in_month_minor', pg_catalog.trunc(r.net_change_num, 0)::text,
               'closing_balance_minor', pg_catalog.trunc(r.closing_num, 0)::text,
               'closing_direction', case
                 when r.closing_num > 0 then 'PAYABLE'
                 when r.closing_num < 0 then 'ADVANCE'
                 else 'BALANCED'
               end,
               'closing_payable_minor', pg_catalog.trunc(r.closing_payable_num, 0)::text,
               'closing_advance_minor', pg_catalog.trunc(r.closing_advance_num, 0)::text,
               'current_balance_minor', pg_catalog.trunc(r.current_num, 0)::text,
               'in_month_entry_count', r.in_month_entry_count,
               'total_entry_count', r.total_entry_count
             )
             order by
               pg_catalog.lower(r.project_display_name) asc,
               r.project_id asc,
               case r.contract_type
                 when 'SEASONAL' then 1
                 when 'OFFICIAL' then 2
                 else 3
               end asc,
               pg_catalog.abs(r.closing_num) desc,
               r.book_key asc
           ),
           '[]'::jsonb
         )
    into v_totals, v_rows
    from book_metrics_enriched r;

  if v_project_id is null and p_contract_type in ('all', 'UNCLASSIFIED') then
    with legacy_flags as (
      select e.*,
             exists (
               select 1
                 from public.vendor_finance_entries rev
                where rev.reverses_entry_id = e.entry_id
             ) as is_reversed
        from public.vendor_finance_entries e
       where e.vendor_id = v_vendor_id
         and e.ledger_scope = 'LEGACY_UNALLOCATED'
    ),
    legacy_books as (
      select lf.vendor_id,
             coalesce(sum(lf.balance_delta_minor::numeric) filter (where lf.effective_date < v_month_start), 0::numeric) as before_month_num,
             coalesce(sum(lf.amount_minor::numeric) filter (
               where lf.effective_date >= v_month_start
                 and lf.effective_date < v_month_end
                 and lf.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE')
                 and not lf.is_reversed
             ), 0::numeric) as obligations_num,
             coalesce(sum(lf.amount_minor::numeric) filter (
               where lf.effective_date >= v_month_start
                 and lf.effective_date < v_month_end
                 and lf.entry_type in ('PAYMENT_RECORDED', 'ADVANCE_RECORDED', 'ADJUSTMENT_DECREASE')
                 and not lf.is_reversed
             ), 0::numeric) as paid_and_advanced_num,
             coalesce(sum(lf.balance_delta_minor::numeric) filter (where lf.effective_date < v_month_end), 0::numeric) as closing_num,
             count(*) filter (where lf.effective_date >= v_month_start and lf.effective_date < v_month_end)::integer as in_month_entry_count
        from legacy_flags lf
       group by lf.vendor_id
    )
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'balance_before_month_minor', pg_catalog.trunc(lb.before_month_num, 0)::text,
                 'obligations_in_month_minor', pg_catalog.trunc(lb.obligations_num, 0)::text,
                 'paid_and_advanced_in_month_minor', pg_catalog.trunc(lb.paid_and_advanced_num, 0)::text,
                 'closing_balance_minor', pg_catalog.trunc(lb.closing_num, 0)::text,
                 'closing_direction', case
                   when lb.closing_num > 0 then 'PAYABLE'
                   when lb.closing_num < 0 then 'ADVANCE'
                   else 'BALANCED'
                 end,
                 'in_month_entry_count', lb.in_month_entry_count
               )
               order by pg_catalog.abs(lb.closing_num) desc
             ),
             '[]'::jsonb
           )
      into v_legacy_rows
      from legacy_books lb;
  end if;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_today::text,
    'vendor', pg_catalog.jsonb_build_object(
      'vendor_id', v_vendor.vendor_id,
      'display_name', v_vendor.display_name
    ),
    'filters', pg_catalog.jsonb_build_object(
      'month', v_month,
      'project_id', v_project_id,
      'contract_type', p_contract_type
    ),
    'totals', v_totals,
    'rows', v_rows,
    'legacy_rows', v_legacy_rows
  );
end;
$function$;
revoke all on function public.partner_vendor_finance_monthly_report(uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.partner_vendor_finance_monthly_report(uuid, uuid, text, text, text)
  to service_role;

-- =============================================================================
-- Owner alignment & fail-closed postcheck
-- =============================================================================
do $postcheck$
declare
  v_service_rpcs text[] := array[
    'public.partner_vendor_finance_overview(uuid, uuid, text, text)',
    'public.partner_vendor_finance_list_transactions(uuid, uuid, text, text, text, text, integer, integer)',
    'public.partner_vendor_finance_monthly_report(uuid, uuid, text, text, text)'
  ];
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_base_owner_oid oid;
  v_base_owner name;
  v_can_set_owner boolean := false;
  v_rec record;
begin
  select c.relowner, r.rolname
    into v_base_owner_oid, v_base_owner
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null then
    raise exception 'Partner vendor finance postcheck failed: base owner missing' using errcode = '55000';
  end if;

  v_can_set_owner := pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET');

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Partner vendor finance postcheck failed: missing RPC %', v_sig using errcode = '55000';
    end if;

    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_can_set_owner and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;

    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_sig);
    execute pg_catalog.format('grant execute on function %s to service_role', v_sig);

    select p.prosecdef, p.proconfig
      into v_rec
      from pg_catalog.pg_proc p
     where p.oid = v_oid;

    if not coalesce(v_rec.prosecdef, false)
       or not ('search_path=pg_catalog, public' = any(coalesce(v_rec.proconfig, array[]::text[]))) then
      raise exception 'Partner vendor finance postcheck failed: definer/search_path invalid on %', v_sig using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Partner vendor finance postcheck failed: ACL invalid on %', v_sig using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;
