-- =============================================================================
-- Migration #368: Branch 360 Phase 4 (Branch Finance P&L, 3-Tier Spend Context
--                 & SQL Vietnamese-Folded Duplicate Detector) + Phase 5
--                 (Offboarding Asset Guard & n8n Expiration Scanner)
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Phase 4 Branch Finance Tables (ENABLE + FORCE RLS, ZERO grants)
-- =============================================================================

create table public.branch_period_plans (
  branch_id uuid not null
    references public.attendance_branches(branch_id) on delete restrict,
  period_month text not null
    check (period_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  revenue_expected_vnd bigint not null default 0
    check (revenue_expected_vnd >= 0 and revenue_expected_vnd <= 10000000000000),
  opex_budget_vnd bigint not null default 0
    check (opex_budget_vnd >= 0 and opex_budget_vnd <= 10000000000000),
  status text not null default 'OPEN'
    check (status in ('OPEN', 'LOCKED')),
  notes text not null default ''
    check (pg_catalog.length(notes) <= 2000),
  version integer not null default 1
    check (version >= 1),
  updated_by_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  primary key (branch_id, period_month)
);

create index branch_period_plans_period_idx
  on public.branch_period_plans (period_month, branch_id);

alter table public.branch_period_plans enable row level security;
alter table public.branch_period_plans force row level security;
revoke all on table public.branch_period_plans
  from public, anon, authenticated, service_role;

create table public.branch_finance_entries (
  entry_id uuid primary key default gen_random_uuid(),
  branch_id uuid not null
    references public.attendance_branches(branch_id) on delete restrict,
  period_month text not null
    check (period_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  project_id text null
    references public.direct_entry_projects(project_id) on delete restrict,
  line_kind text not null
    check (line_kind in (
      'REVENUE_ACTUAL',
      'STAFF_PAYROLL',
      'WORKER_PAYROLL_HRP',
      'WORKER_PAYROLL_VENDOR_ADJ',
      'OPEX_RECURRING',
      'OPEX_ADHOC',
      'CAPEX_MANUAL'
    )),
  cost_category_code text not null default 'OTHER'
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
  amount_vnd bigint not null
    check (
      (line_kind = 'WORKER_PAYROLL_VENDOR_ADJ' and amount_vnd between -10000000000000 and 10000000000000)
      or (line_kind <> 'WORKER_PAYROLL_VENDOR_ADJ' and amount_vnd between 0 and 10000000000000)
    ),
  description text not null default ''
    check (pg_catalog.length(description) <= 1000),
  occurred_on date not null,
  attachment_id uuid null
    references public.company_attachments(attachment_id) on delete restrict,
  source_kind text not null default 'MANUAL'
    check (source_kind in ('MANUAL', 'IMPORT', 'AUTO_SYNC')),
  source_ref text null
    check (source_ref is null or pg_catalog.length(source_ref) between 1 and 256),
  voided_at timestamptz null,
  voided_by_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  void_reason text null
    check (void_reason is null or pg_catalog.length(void_reason) <= 1000),
  idempotency_key uuid null unique,
  request_fingerprint text null
    check (request_fingerprint is null or request_fingerprint ~ '^[0-9a-f]{64}$'),
  created_by_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);

create unique index branch_finance_entries_source_ref_uidx
  on public.branch_finance_entries (source_kind, source_ref)
  where source_ref is not null and voided_at is null;

create index branch_finance_entries_branch_period_idx
  on public.branch_finance_entries (branch_id, period_month, line_kind)
  where voided_at is null;

alter table public.branch_finance_entries enable row level security;
alter table public.branch_finance_entries force row level security;
revoke all on table public.branch_finance_entries
  from public, anon, authenticated, service_role;

create table public.branch_finance_mutation_idempotency (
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

alter table public.branch_finance_mutation_idempotency enable row level security;
alter table public.branch_finance_mutation_idempotency force row level security;
revoke all on table public.branch_finance_mutation_idempotency
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 2: Internal Helpers (Vietnamese Folding, Duplicate Overlap, P&L Math)
-- =============================================================================

create or replace function public.branch_finance__internal_vn_fold_tokens(
  p_text text
)
returns text[]
language plpgsql
immutable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_text text;
  v_from constant text :=
    'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ'
    || 'ÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ';
  v_to constant text :=
    'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd'
    || 'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd';
  v_tokens text[];
begin
  if p_text is null then
    return array[]::text[];
  end if;

  v_text := pg_catalog.btrim(p_text);
  if v_text = '' then
    return array[]::text[];
  end if;

  begin
    v_text := pg_catalog.normalize(v_text, NFC);
  exception when others then
    null;
  end;

  v_text := pg_catalog.translate(v_text, v_from, v_to);
  v_text := pg_catalog.lower(v_text);
  v_text := pg_catalog.regexp_replace(v_text, '[\u0300-\u036f]+', '', 'g');
  v_text := pg_catalog.translate(v_text, v_from, v_to);
  v_text := pg_catalog.btrim(pg_catalog.regexp_replace(v_text, '[^a-z0-9]+', ' ', 'g'));

  if v_text = '' then
    return array[]::text[];
  end if;

  select coalesce(pg_catalog.array_agg(distinct tok order by tok), array[]::text[])
    into v_tokens
    from pg_catalog.regexp_split_to_table(v_text, '\s+') as tok
   where tok <> ''
     and (pg_catalog.length(tok) >= 2 or tok ~ '^[0-9]+$');

  return v_tokens;
end;
$function$;

revoke all on function public.branch_finance__internal_vn_fold_tokens(text)
  from public, anon, authenticated, service_role;

create or replace function public.branch_finance__internal_word_overlap_ratio(
  p_a text,
  p_b text
)
returns numeric
language plpgsql
immutable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_ta text[] := public.branch_finance__internal_vn_fold_tokens(p_a);
  v_tb text[] := public.branch_finance__internal_vn_fold_tokens(p_b);
  v_len_a integer := coalesce(pg_catalog.cardinality(v_ta), 0);
  v_len_b integer := coalesce(pg_catalog.cardinality(v_tb), 0);
  v_inter integer := 0;
begin
  if v_len_a = 0 or v_len_b = 0 then
    return 0;
  end if;

  select pg_catalog.count(*)::integer
    into v_inter
    from pg_catalog.unnest(v_ta) as a(tok)
    join pg_catalog.unnest(v_tb) as b(tok)
      on b.tok = a.tok;

  if v_inter = 0 then
    return 0;
  end if;

  -- Dice-Sorensen token overlap: 2 * |A intersect B| / (|A| + |B|)
  return pg_catalog.round((2.0 * v_inter::numeric) / (v_len_a + v_len_b)::numeric, 4);
end;
$function$;

revoke all on function public.branch_finance__internal_word_overlap_ratio(text, text)
  from public, anon, authenticated, service_role;

create or replace function public.branch_finance__internal_request_period_month(
  p_req public.approval_requests
)
returns text
language sql
immutable
security definer
set search_path = pg_catalog, public
as $function$
  select case
    when nullif(pg_catalog.btrim(coalesce(p_req.form_data_json->>'accounting_month', '')), '') ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
      then pg_catalog.btrim(p_req.form_data_json->>'accounting_month')
    else pg_catalog.to_char(
      coalesce(p_req.completed_at, p_req.submitted_at, p_req.created_at) at time zone 'Asia/Ho_Chi_Minh',
      'YYYY-MM'
    )
  end;
$function$;

revoke all on function public.branch_finance__internal_request_period_month(public.approval_requests)
  from public, anon, authenticated, service_role;

create or replace function public.branch_finance__internal_split_approval_opex_capex(
  p_form_data jsonb,
  p_effective_amount_vnd bigint
)
returns table(
  opex_vnd bigint,
  capex_vnd bigint
)
language plpgsql
immutable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_amt bigint := greatest(0, coalesce(p_effective_amount_vnd, 0));
  v_items jsonb := case when pg_catalog.jsonb_typeof(p_form_data) = 'object' then p_form_data->'items' else null end;
  v_total_lines numeric := 0;
  v_capex_lines numeric := 0;
  v_total_cnt integer := 0;
  v_capex_cnt integer := 0;
  v_capex bigint := 0;
begin
  if v_amt = 0 or v_items is null or pg_catalog.jsonb_typeof(v_items) <> 'array' or pg_catalog.jsonb_array_length(v_items) = 0 then
    return query select v_amt, 0::bigint;
    return;
  end if;

  select pg_catalog.count(*)::integer,
         pg_catalog.count(*) filter (
           where pg_catalog.upper(pg_catalog.btrim(coalesce(it->>'item_kind', ''))) in ('PHYSICAL_ASSET', 'INTANGIBLE_ASSET')
         )::integer,
         coalesce(pg_catalog.sum(
           greatest(0::numeric, coalesce((it->>'quantity')::numeric, 1) * coalesce((it->>'unit_price_vnd')::numeric, 0))
         ), 0::numeric),
         coalesce(pg_catalog.sum(
           case
             when pg_catalog.upper(pg_catalog.btrim(coalesce(it->>'item_kind', ''))) in ('PHYSICAL_ASSET', 'INTANGIBLE_ASSET')
               then greatest(0::numeric, coalesce((it->>'quantity')::numeric, 1) * coalesce((it->>'unit_price_vnd')::numeric, 0))
             else 0::numeric
           end
         ), 0::numeric)
    into v_total_cnt, v_capex_cnt, v_total_lines, v_capex_lines
    from pg_catalog.jsonb_array_elements(v_items) as it
   where pg_catalog.jsonb_typeof(it) = 'object';

  if v_capex_cnt = 0 then
    return query select v_amt, 0::bigint;
  elsif v_total_lines > 0 then
    v_capex := least(v_amt, greatest(0::bigint, pg_catalog.round((v_amt::numeric * v_capex_lines) / v_total_lines, 0)::bigint));
    return query select (v_amt - v_capex), v_capex;
  elsif v_capex_cnt = v_total_cnt then
    return query select 0::bigint, v_amt;
  else
    v_capex := pg_catalog.round((v_amt::numeric * v_capex_cnt::numeric) / greatest(1, v_total_cnt)::numeric, 0)::bigint;
    return query select (v_amt - v_capex), v_capex;
  end if;
end;
$function$;

revoke all on function public.branch_finance__internal_split_approval_opex_capex(jsonb, bigint)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Phase 4 Branch Finance & Spend Context RPCs (service_role-only)
-- =============================================================================

-- 3.1 public.branch_finance_list_overview_v1
create or replace function public.branch_finance_list_overview_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_period_month text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_full boolean;
  v_today date;
  v_period text;
  v_period_id uuid := null;
  v_rows jsonb := '[]'::jsonb;
  v_totals jsonb;
  v_company_rev bigint := 0;
begin
  begin
    v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);
  exception
    when sqlstate '42501' then
      raise exception 'BRANCH_FINANCE_FORBIDDEN' using errcode = '42501';
  end;

  v_can_full := coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_finance_viewer')::boolean, false);

  if not v_can_full then
    raise exception 'BRANCH_FINANCE_FORBIDDEN' using errcode = '42501';
  end if;

  v_today := (v_access->>'today_vn')::date;
  v_period := coalesce(nullif(pg_catalog.btrim(coalesce(p_period_month, '')), ''), pg_catalog.to_char(v_today, 'YYYY-MM'));

  if v_period !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    raise exception 'BRANCH_FINANCE_INPUT_INVALID' using errcode = '22023';
  end if;

  select fp.period_id
    into v_period_id
    from public.finance_accounting_periods fp
   where fp.period_code = v_period
   limit 1;

  select coalesce(pg_catalog.sum(e.amount_vnd)::bigint, 0)
    into v_company_rev
    from public.branch_finance_entries e
   where e.period_month = v_period
     and e.voided_at is null
     and e.line_kind = 'REVENUE_ACTUAL';

  with manual_agg as (
    select e.branch_id,
           coalesce(pg_catalog.sum(e.amount_vnd) filter (where e.line_kind = 'REVENUE_ACTUAL')::bigint, 0) as rev_actual,
           coalesce(pg_catalog.sum(e.amount_vnd) filter (where e.line_kind = 'WORKER_PAYROLL_HRP')::bigint, 0) as wp_hrp,
           coalesce(pg_catalog.sum(e.amount_vnd) filter (where e.line_kind = 'WORKER_PAYROLL_VENDOR_ADJ')::bigint, 0) as wp_vendor_adj,
           coalesce(pg_catalog.sum(e.amount_vnd) filter (where e.line_kind = 'STAFF_PAYROLL')::bigint, 0) as staff_pay,
           coalesce(pg_catalog.sum(e.amount_vnd) filter (where e.line_kind in ('OPEX_RECURRING', 'OPEX_ADHOC'))::bigint, 0) as opex_manual,
           coalesce(pg_catalog.sum(e.amount_vnd) filter (where e.line_kind = 'CAPEX_MANUAL')::bigint, 0) as capex_manual
      from public.branch_finance_entries e
     where e.period_month = v_period
       and e.voided_at is null
     group by e.branch_id
  ),
  appr_agg as (
    select r.branch_id,
           coalesce(pg_catalog.sum(sp.opex_vnd) filter (where r.status = 'COMPLETED' or r.disbursed_amount_vnd > 0)::bigint, 0) as opex_appr,
           coalesce(pg_catalog.sum(sp.capex_vnd) filter (where r.status = 'COMPLETED' or r.disbursed_amount_vnd > 0)::bigint, 0) as capex_appr,
           coalesce(pg_catalog.sum(r.amount_vnd::bigint) filter (where r.status in ('IN_PROGRESS', 'CHANGES_REQUESTED') and r.disbursed_amount_vnd = 0)::bigint, 0) as pending_appr
      from public.approval_requests r
      join public.approval_templates t
        on t.template_id = r.template_id
      cross join lateral public.branch_finance__internal_split_approval_opex_capex(
        r.form_data_json,
        coalesce(r.settled_amount_vnd, nullif(r.disbursed_amount_vnd, 0), r.amount_vnd)::bigint
      ) sp
     where r.branch_id is not null
       and r.parent_request_id is null
       and t.category = 'FINANCE_SPENDING'
       and r.status in ('COMPLETED', 'IN_PROGRESS', 'CHANGES_REQUESTED')
       and public.branch_finance__internal_request_period_month(r) = v_period
     group by r.branch_id
  ),
  vfin_agg as (
    select prj.branch_id as branch_id,
           coalesce(pg_catalog.sum(e.balance_delta_minor)::bigint, 0) as vendor_cost_vnd
      from public.vendor_finance_entries e
      left join public.direct_entry_projects prj
        on prj.project_id = e.project_id
      left join public.vendor_finance_entries orig
        on orig.entry_id = e.reverses_entry_id
     where (
       (v_period_id is not null and (
         e.period_id = v_period_id
         or (e.period_id is null and pg_catalog.to_char(e.effective_date, 'YYYY-MM') = v_period)
       ))
       or (v_period_id is null and pg_catalog.to_char(e.effective_date, 'YYYY-MM') = v_period)
     )
       and (
         e.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE')
         or (e.entry_type = 'REVERSAL' and orig.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE'))
       )
     group by prj.branch_id
  ),
  proj_eff as (
    select p.branch_id as branch_id,
           pg_catalog.count(*)::integer as project_count,
           coalesce(pg_catalog.sum(wc.on_cnt)::integer, 0) as active_workers_on,
           coalesce(pg_catalog.sum(wc.new_hires_cnt)::integer, 0) as period_new_hires
      from public.direct_entry_projects p
      left join lateral (
        select pg_catalog.count(*) filter (where st.status = 'ON')::integer as on_cnt,
               pg_catalog.count(*) filter (where pg_catalog.to_char(de.first_work_date, 'YYYY-MM') = v_period)::integer as new_hires_cnt
          from public.direct_entries de
          join public.direct_entry_submissions sub
            on sub.submission_id = de.submission_id
           and sub.state = 'SUBMITTED'
          left join lateral (
            select ev.status
              from public.direct_entry_employment_status_events ev
             where ev.entry_id = de.entry_id
               and not exists (
                 select 1
                   from public.direct_entry_employment_status_events r2
                  where r2.supersedes_event_id = ev.event_id
               )
             order by ev.effective_date desc, ev.version desc, ev.applied_at desc, ev.event_id desc
             limit 1
          ) st on true
         where de.project_id = p.project_id
           and de.deleted_at is null
           and de.voided_at is null
      ) wc on true
     group by p.branch_id
  ),
  branch_rows as (
    select 0 as sort_group,
           case when b.branch_kind = 'HO' then 0 else 1 end as kind_ord,
           b.branch_id,
           b.branch_code,
           b.display_name,
           b.branch_kind::text as branch_kind,
           coalesce(pl.revenue_expected_vnd, 0)::bigint as revenue_expected_vnd,
           coalesce(ma.rev_actual, 0)::bigint as revenue_actual_vnd,
           coalesce(pl.opex_budget_vnd, 0)::bigint as opex_budget_vnd,
           coalesce(ma.wp_hrp, 0)::bigint as worker_payroll_hrp_vnd,
           (coalesce(vf.vendor_cost_vnd, 0) + coalesce(ma.wp_vendor_adj, 0))::bigint as worker_payroll_vendor_vnd,
           coalesce(ma.staff_pay, 0)::bigint as staff_payroll_vnd,
           (coalesce(ma.opex_manual, 0) + coalesce(ap.opex_appr, 0))::bigint as opex_total_vnd,
           (coalesce(ma.capex_manual, 0) + coalesce(ap.capex_appr, 0))::bigint as capex_total_vnd,
           coalesce(ap.pending_appr, 0)::bigint as pending_approvals_vnd,
           coalesce(pe.project_count, 0) as project_count,
           coalesce(pe.active_workers_on, 0) as active_workers_on,
           coalesce(pe.period_new_hires, 0) as period_new_hires
      from public.attendance_branches b
      left join public.branch_period_plans pl
        on pl.branch_id = b.branch_id
       and pl.period_month = v_period
      left join manual_agg ma on ma.branch_id = b.branch_id
      left join appr_agg ap on ap.branch_id = b.branch_id
      left join vfin_agg vf on vf.branch_id = b.branch_id
      left join proj_eff pe on pe.branch_id = b.branch_id
    union all
    select 1 as sort_group,
           2 as kind_ord,
           null::uuid as branch_id,
           'UNASSIGNED_PROJECTS'::text as branch_code,
           '(Dự án chưa gán chi nhánh)'::text as display_name,
           'UNASSIGNED_PROJECTS'::text as branch_kind,
           0::bigint as revenue_expected_vnd,
           0::bigint as revenue_actual_vnd,
           0::bigint as opex_budget_vnd,
           0::bigint as worker_payroll_hrp_vnd,
           coalesce(uv.vendor_cost_vnd, 0)::bigint as worker_payroll_vendor_vnd,
           0::bigint as staff_payroll_vnd,
           0::bigint as opex_total_vnd,
           0::bigint as capex_total_vnd,
           0::bigint as pending_approvals_vnd,
           coalesce(up.project_count, 0) as project_count,
           coalesce(up.active_workers_on, 0) as active_workers_on,
           coalesce(up.period_new_hires, 0) as period_new_hires
      from (select 1) dummy
      left join vfin_agg uv on uv.branch_id is null
      left join proj_eff up on up.branch_id is null
     where coalesce(uv.vendor_cost_vnd, 0) <> 0
        or coalesce(up.project_count, 0) > 0
  ),
  computed as (
    select br.*,
           (br.revenue_actual_vnd - (br.worker_payroll_hrp_vnd + br.worker_payroll_vendor_vnd))::bigint as gross_margin_vnd,
           (br.revenue_actual_vnd - (br.worker_payroll_hrp_vnd + br.worker_payroll_vendor_vnd) - br.staff_payroll_vnd - br.opex_total_vnd)::bigint as net_operating_vnd,
           (br.revenue_actual_vnd - (br.worker_payroll_hrp_vnd + br.worker_payroll_vendor_vnd + br.staff_payroll_vnd + br.opex_total_vnd + br.capex_total_vnd))::bigint as net_after_capex_vnd,
           (br.worker_payroll_hrp_vnd + br.worker_payroll_vendor_vnd + br.staff_payroll_vnd + br.opex_total_vnd + br.capex_total_vnd)::bigint as total_cost_vnd
      from branch_rows br
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'branch_id', c.branch_id,
               'branch_code', c.branch_code,
               'display_name', c.display_name,
               'branch_kind', c.branch_kind,
               'revenue_expected_vnd', c.revenue_expected_vnd,
               'revenue_actual_vnd', c.revenue_actual_vnd,
               'opex_budget_vnd', c.opex_budget_vnd,
               'worker_payroll_hrp_vnd', c.worker_payroll_hrp_vnd,
               'worker_payroll_vendor_vnd', c.worker_payroll_vendor_vnd,
               'staff_payroll_vnd', c.staff_payroll_vnd,
               'opex_total_vnd', c.opex_total_vnd,
               'capex_total_vnd', c.capex_total_vnd,
               'pending_approvals_vnd', c.pending_approvals_vnd,
               'total_cost_vnd', c.total_cost_vnd,
               'gross_margin_vnd', c.gross_margin_vnd,
               'net_operating_vnd', c.net_operating_vnd,
               'net_after_capex_vnd', c.net_after_capex_vnd,
               'opex_budget_usage_pct', case
                 when c.opex_budget_vnd > 0 then pg_catalog.round(((c.opex_total_vnd + c.capex_total_vnd)::numeric * 100.0) / c.opex_budget_vnd::numeric, 2)
                 else null
               end,
               'ho_cost_share_of_company_revenue_pct', case
                 when c.branch_kind = 'HO' and v_company_rev > 0 then pg_catalog.round((c.total_cost_vnd::numeric * 100.0) / v_company_rev::numeric, 2)
                 else null
               end,
               'project_count', c.project_count,
               'active_workers_on', c.active_workers_on,
               'period_new_hires', c.period_new_hires
             )
             order by c.sort_group asc, c.kind_ord asc, c.branch_code asc
           ),
           '[]'::jsonb
         ),
         pg_catalog.jsonb_build_object(
           'revenue_expected_vnd', coalesce(pg_catalog.sum(c.revenue_expected_vnd)::bigint, 0),
           'revenue_actual_vnd', coalesce(pg_catalog.sum(c.revenue_actual_vnd)::bigint, 0),
           'opex_budget_vnd', coalesce(pg_catalog.sum(c.opex_budget_vnd)::bigint, 0),
           'worker_payroll_hrp_vnd', coalesce(pg_catalog.sum(c.worker_payroll_hrp_vnd)::bigint, 0),
           'worker_payroll_vendor_vnd', coalesce(pg_catalog.sum(c.worker_payroll_vendor_vnd)::bigint, 0),
           'staff_payroll_vnd', coalesce(pg_catalog.sum(c.staff_payroll_vnd)::bigint, 0),
           'opex_total_vnd', coalesce(pg_catalog.sum(c.opex_total_vnd)::bigint, 0),
           'capex_total_vnd', coalesce(pg_catalog.sum(c.capex_total_vnd)::bigint, 0),
           'pending_approvals_vnd', coalesce(pg_catalog.sum(c.pending_approvals_vnd)::bigint, 0),
           'total_cost_vnd', coalesce(pg_catalog.sum(c.total_cost_vnd)::bigint, 0),
           'gross_margin_vnd', coalesce(pg_catalog.sum(c.gross_margin_vnd)::bigint, 0),
           'net_operating_vnd', coalesce(pg_catalog.sum(c.net_operating_vnd)::bigint, 0),
           'net_after_capex_vnd', coalesce(pg_catalog.sum(c.net_after_capex_vnd)::bigint, 0),
           'ho_total_cost_vnd', coalesce(pg_catalog.sum(c.total_cost_vnd) filter (where c.branch_kind = 'HO')::bigint, 0),
           'ho_opex_budget_vnd', coalesce(pg_catalog.sum(c.opex_budget_vnd) filter (where c.branch_kind = 'HO')::bigint, 0),
           'ho_cost_share_of_company_revenue_pct', case
             when v_company_rev > 0 then pg_catalog.round((coalesce(pg_catalog.sum(c.total_cost_vnd) filter (where c.branch_kind = 'HO'), 0)::numeric * 100.0) / v_company_rev::numeric, 2)
             else null
           end,
           'project_count', coalesce(pg_catalog.sum(c.project_count)::integer, 0),
           'active_workers_on', coalesce(pg_catalog.sum(c.active_workers_on)::integer, 0),
           'period_new_hires', coalesce(pg_catalog.sum(c.period_new_hires)::integer, 0)
         )
    into v_rows, v_totals
    from computed c;

  return pg_catalog.jsonb_build_object(
    'period_month', v_period,
    'company_totals', v_totals,
    'rows', v_rows
  );
end;
$function$;

revoke all on function public.branch_finance_list_overview_v1(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.branch_finance_list_overview_v1(uuid, uuid, text)
  to service_role;

-- 3.2 public.branch_finance_get_period_pnl_v1 (3-tier SQL column slicing: FULL_FINANCE vs BRANCH_OPS)
create or replace function public.branch_finance_get_period_pnl_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_branch_id uuid,
  p_period_month text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_full boolean;
  v_managed_ids uuid[];
  v_tier text;
  v_today date;
  v_period text;
  v_period_start date;
  v_period_id uuid := null;
  v_branch public.attendance_branches%rowtype;
  v_plan public.branch_period_plans%rowtype;
  v_has_plan boolean := false;
  v_rev_actual bigint := 0;
  v_wp_hrp bigint := 0;
  v_wp_vendor_adj bigint := 0;
  v_wp_vendor_live bigint := 0;
  v_wp_vendor_paid bigint := 0;
  v_staff_pay bigint := 0;
  v_opex_rec bigint := 0;
  v_opex_adhoc bigint := 0;
  v_capex_man bigint := 0;
  v_opex_appr bigint := 0;
  v_capex_appr bigint := 0;
  v_pending_appr bigint := 0;
  v_company_rev bigint := 0;
  v_opex_total bigint := 0;
  v_capex_total bigint := 0;
  v_total_cost bigint := 0;
  v_gross_margin bigint := 0;
  v_net_op bigint := 0;
  v_net_after bigint := 0;
  v_trend jsonb := '[]'::jsonb;
  v_manual_entries jsonb := '[]'::jsonb;
  v_approval_items jsonb := '[]'::jsonb;
  v_vendor_costs jsonb := '[]'::jsonb;
begin
  begin
    v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);
  exception
    when sqlstate '42501' then
      raise exception 'BRANCH_FINANCE_FORBIDDEN' using errcode = '42501';
  end;

  v_can_full := coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_finance_viewer')::boolean, false);
  v_managed_ids := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );

  if p_branch_id is null then
    raise exception 'BRANCH_FINANCE_INPUT_INVALID' using errcode = '22023';
  end if;

  if v_can_full then
    v_tier := 'FULL_FINANCE';
  elsif p_branch_id = any(v_managed_ids) then
    v_tier := 'BRANCH_OPS';
  else
    raise exception 'BRANCH_FINANCE_FORBIDDEN' using errcode = '42501';
  end if;

  select b.*
    into v_branch
    from public.attendance_branches b
   where b.branch_id = p_branch_id;

  if not found then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_today := (v_access->>'today_vn')::date;
  v_period := coalesce(nullif(pg_catalog.btrim(coalesce(p_period_month, '')), ''), pg_catalog.to_char(v_today, 'YYYY-MM'));
  if v_period !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    raise exception 'BRANCH_FINANCE_INPUT_INVALID' using errcode = '22023';
  end if;
  v_period_start := pg_catalog.to_date(v_period || '-01', 'YYYY-MM-DD');

  select pl.*
    into v_plan
    from public.branch_period_plans pl
   where pl.branch_id = p_branch_id
     and pl.period_month = v_period;
  v_has_plan := found;

  select fp.period_id
    into v_period_id
    from public.finance_accounting_periods fp
   where fp.period_code = v_period
   limit 1;

  -- Manual entries aggregation (respecting BRANCH_OPS stripping of Revenue, Payroll, and Lease Rent!)
  select coalesce(pg_catalog.sum(e.amount_vnd) filter (where e.line_kind = 'REVENUE_ACTUAL')::bigint, 0),
         coalesce(pg_catalog.sum(e.amount_vnd) filter (where e.line_kind = 'WORKER_PAYROLL_HRP')::bigint, 0),
         coalesce(pg_catalog.sum(e.amount_vnd) filter (where e.line_kind = 'WORKER_PAYROLL_VENDOR_ADJ')::bigint, 0),
         coalesce(pg_catalog.sum(e.amount_vnd) filter (where e.line_kind = 'STAFF_PAYROLL')::bigint, 0),
         coalesce(pg_catalog.sum(e.amount_vnd) filter (
           where e.line_kind = 'OPEX_RECURRING'
             and (v_tier = 'FULL_FINANCE' or e.cost_category_code <> 'RENT_FACILITY')
         )::bigint, 0),
         coalesce(pg_catalog.sum(e.amount_vnd) filter (
           where e.line_kind = 'OPEX_ADHOC'
             and (v_tier = 'FULL_FINANCE' or e.cost_category_code <> 'RENT_FACILITY')
         )::bigint, 0),
         coalesce(pg_catalog.sum(e.amount_vnd) filter (where e.line_kind = 'CAPEX_MANUAL')::bigint, 0)
    into v_rev_actual, v_wp_hrp, v_wp_vendor_adj, v_staff_pay, v_opex_rec, v_opex_adhoc, v_capex_man
    from public.branch_finance_entries e
   where e.branch_id = p_branch_id
     and e.period_month = v_period
     and e.voided_at is null;

  -- Live approval_requests OPEX/CAPEX
  select coalesce(pg_catalog.sum(sp.opex_vnd) filter (where r.status = 'COMPLETED' or r.disbursed_amount_vnd > 0)::bigint, 0),
         coalesce(pg_catalog.sum(sp.capex_vnd) filter (where r.status = 'COMPLETED' or r.disbursed_amount_vnd > 0)::bigint, 0),
         coalesce(pg_catalog.sum(r.amount_vnd::bigint) filter (where r.status in ('IN_PROGRESS', 'CHANGES_REQUESTED') and r.disbursed_amount_vnd = 0)::bigint, 0)
    into v_opex_appr, v_capex_appr, v_pending_appr
    from public.approval_requests r
    join public.approval_templates t
      on t.template_id = r.template_id
    cross join lateral public.branch_finance__internal_split_approval_opex_capex(
      r.form_data_json,
      coalesce(r.settled_amount_vnd, nullif(r.disbursed_amount_vnd, 0), r.amount_vnd)::bigint
    ) sp
   where r.branch_id = p_branch_id
     and r.parent_request_id is null
     and t.category = 'FINANCE_SPENDING'
     and r.status in ('COMPLETED', 'IN_PROGRESS', 'CHANGES_REQUESTED')
     and public.branch_finance__internal_request_period_month(r) = v_period;

  if v_tier = 'FULL_FINANCE' then
    select coalesce(pg_catalog.sum(e.balance_delta_minor) filter (
             where e.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE')
                or (e.entry_type = 'REVERSAL' and orig.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE'))
           )::bigint, 0),
           coalesce(pg_catalog.sum(-e.balance_delta_minor) filter (
             where e.entry_type in ('PAYMENT_RECORDED', 'ADVANCE_RECORDED')
                or (e.entry_type = 'REVERSAL' and orig.entry_type in ('PAYMENT_RECORDED', 'ADVANCE_RECORDED'))
           )::bigint, 0)
      into v_wp_vendor_live, v_wp_vendor_paid
      from public.vendor_finance_entries e
      join public.direct_entry_projects prj
        on prj.project_id = e.project_id
       and prj.branch_id = p_branch_id
      left join public.vendor_finance_entries orig
        on orig.entry_id = e.reverses_entry_id
     where (
       (v_period_id is not null and (
         e.period_id = v_period_id
         or (e.period_id is null and pg_catalog.to_char(e.effective_date, 'YYYY-MM') = v_period)
       ))
       or (v_period_id is null and pg_catalog.to_char(e.effective_date, 'YYYY-MM') = v_period)
     );

    select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'project_id', pc.project_id,
          'project_name', pc.project_name,
          'payable_vnd', pc.payable_vnd,
          'paid_reference_vnd', pc.paid_vnd
        )
        order by pc.payable_vnd desc, pc.project_id asc
      ),
      '[]'::jsonb
    )
      into v_vendor_costs
      from (
        select prj.project_id,
               prj.display_name as project_name,
               coalesce(pg_catalog.sum(e.balance_delta_minor) filter (
                 where e.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE')
                    or (e.entry_type = 'REVERSAL' and orig.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE'))
               )::bigint, 0) as payable_vnd,
               coalesce(pg_catalog.sum(-e.balance_delta_minor) filter (
                 where e.entry_type in ('PAYMENT_RECORDED', 'ADVANCE_RECORDED')
                    or (e.entry_type = 'REVERSAL' and orig.entry_type in ('PAYMENT_RECORDED', 'ADVANCE_RECORDED'))
               )::bigint, 0) as paid_vnd
          from public.direct_entry_projects prj
          left join public.vendor_finance_entries e
            on e.project_id = prj.project_id
           and (
             (v_period_id is not null and (
               e.period_id = v_period_id
               or (e.period_id is null and pg_catalog.to_char(e.effective_date, 'YYYY-MM') = v_period)
             ))
             or (v_period_id is null and pg_catalog.to_char(e.effective_date, 'YYYY-MM') = v_period)
           )
          left join public.vendor_finance_entries orig
            on orig.entry_id = e.reverses_entry_id
         where prj.branch_id = p_branch_id
         group by prj.project_id, prj.display_name
        having coalesce(pg_catalog.sum(pg_catalog.abs(e.balance_delta_minor)), 0) > 0
      ) pc;

    if v_branch.branch_kind = 'HO' then
      select coalesce(pg_catalog.sum(e.amount_vnd)::bigint, 0)
        into v_company_rev
        from public.branch_finance_entries e
       where e.period_month = v_period
         and e.voided_at is null
         and e.line_kind = 'REVENUE_ACTUAL';
    end if;
  end if;

  v_opex_total := v_opex_rec + v_opex_adhoc + v_opex_appr;
  v_capex_total := v_capex_man + v_capex_appr;

  if v_tier = 'FULL_FINANCE' then
    v_total_cost := v_wp_hrp + (v_wp_vendor_live + v_wp_vendor_adj) + v_staff_pay + v_opex_total + v_capex_total;
    v_gross_margin := v_rev_actual - (v_wp_hrp + v_wp_vendor_live + v_wp_vendor_adj);
    v_net_op := v_gross_margin - v_staff_pay - v_opex_total;
    v_net_after := v_net_op - v_capex_total;
  else
    v_total_cost := v_opex_total + v_capex_total;
  end if;

  -- Manual entries list (sliced for BRANCH_OPS)
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'entry_id', e.entry_id,
        'period_month', e.period_month,
        'project_id', e.project_id,
        'project_name', prj.display_name,
        'line_kind', e.line_kind,
        'cost_category_code', e.cost_category_code,
        'amount_vnd', e.amount_vnd,
        'description', e.description,
        'occurred_on', e.occurred_on::text,
        'source_kind', e.source_kind,
        'source_ref', e.source_ref,
        'voided_at', public.branch__internal_iso_utc(e.voided_at),
        'void_reason', e.void_reason,
        'created_by_name', (public.branch__internal_person_summary(e.created_by_user_id))->>'display_name',
        'created_at', public.branch__internal_iso_utc(e.created_at)
      )
      order by (e.voided_at is not null) asc, e.occurred_on desc, e.created_at desc
    ),
    '[]'::jsonb
  )
    into v_manual_entries
    from public.branch_finance_entries e
    left join public.direct_entry_projects prj
      on prj.project_id = e.project_id
   where e.branch_id = p_branch_id
     and e.period_month = v_period
     and (
       v_tier = 'FULL_FINANCE'
       or (e.line_kind in ('OPEX_RECURRING', 'OPEX_ADHOC', 'CAPEX_MANUAL') and e.cost_category_code <> 'RENT_FACILITY')
     );

  -- Live approval items in period
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'request_id', r.request_id,
        'request_code', r.request_code,
        'template_code', r.template_code,
        'title', r.title,
        'status', r.status,
        'amount_vnd', r.amount_vnd::bigint,
        'effective_spend_vnd', coalesce(r.settled_amount_vnd, nullif(r.disbursed_amount_vnd, 0), r.amount_vnd)::bigint,
        'effective_amount_vnd', coalesce(r.settled_amount_vnd, nullif(r.disbursed_amount_vnd, 0), r.amount_vnd)::bigint,
        'opex_vnd', sp.opex_vnd,
        'capex_vnd', sp.capex_vnd,
        'is_spent', (r.status = 'COMPLETED' or r.disbursed_amount_vnd > 0),
        'submitted_at', public.branch__internal_iso_utc(coalesce(r.submitted_at, r.created_at))
      )
      order by coalesce(r.completed_at, r.submitted_at, r.created_at) desc
    ),
    '[]'::jsonb
  )
    into v_approval_items
    from public.approval_requests r
    join public.approval_templates t
      on t.template_id = r.template_id
    cross join lateral public.branch_finance__internal_split_approval_opex_capex(
      r.form_data_json,
      coalesce(r.settled_amount_vnd, nullif(r.disbursed_amount_vnd, 0), r.amount_vnd)::bigint
    ) sp
   where r.branch_id = p_branch_id
     and r.parent_request_id is null
     and t.category = 'FINANCE_SPENDING'
     and r.status in ('COMPLETED', 'IN_PROGRESS', 'CHANGES_REQUESTED')
     and public.branch_finance__internal_request_period_month(r) = v_period;

  -- 6-month mini bar trend (strictly sliced for BRANCH_OPS)
  with months as (
    select pg_catalog.to_char((v_period_start - (idx || ' months')::interval)::date, 'YYYY-MM') as pm,
           idx
      from pg_catalog.generate_series(5, 0, -1) as idx
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'period_month', m.pm,
        'revenue_vnd', case when v_tier = 'FULL_FINANCE' then coalesce(me.rev, 0) else null end,
        'opex_vnd', (coalesce(me.opex_m, 0) + coalesce(ae.opex_a, 0)),
        'capex_vnd', (coalesce(me.capex_m, 0) + coalesce(ae.capex_a, 0)),
        'total_cost_vnd', case
          when v_tier = 'FULL_FINANCE' then (coalesce(me.all_manual_cost, 0) + coalesce(ae.opex_a, 0) + coalesce(ae.capex_a, 0) + coalesce(ve.vcost, 0))
          else (coalesce(me.opex_m, 0) + coalesce(ae.opex_a, 0) + coalesce(me.capex_m, 0) + coalesce(ae.capex_a, 0))
        end
      )
      order by m.pm asc
    ),
    '[]'::jsonb
  )
    into v_trend
    from months m
    left join lateral (
      select coalesce(pg_catalog.sum(e.amount_vnd) filter (where e.line_kind = 'REVENUE_ACTUAL')::bigint, 0) as rev,
             coalesce(pg_catalog.sum(e.amount_vnd) filter (
               where e.line_kind in ('OPEX_RECURRING', 'OPEX_ADHOC')
                 and (v_tier = 'FULL_FINANCE' or e.cost_category_code <> 'RENT_FACILITY')
             )::bigint, 0) as opex_m,
             coalesce(pg_catalog.sum(e.amount_vnd) filter (where e.line_kind = 'CAPEX_MANUAL')::bigint, 0) as capex_m,
             coalesce(pg_catalog.sum(e.amount_vnd) filter (where e.line_kind <> 'REVENUE_ACTUAL')::bigint, 0) as all_manual_cost
        from public.branch_finance_entries e
       where e.branch_id = p_branch_id
         and e.period_month = m.pm
         and e.voided_at is null
    ) me on true
    left join lateral (
      select coalesce(pg_catalog.sum(sp.opex_vnd)::bigint, 0) as opex_a,
             coalesce(pg_catalog.sum(sp.capex_vnd)::bigint, 0) as capex_a
        from public.approval_requests r
        join public.approval_templates t on t.template_id = r.template_id
        cross join lateral public.branch_finance__internal_split_approval_opex_capex(
          r.form_data_json,
          coalesce(r.settled_amount_vnd, nullif(r.disbursed_amount_vnd, 0), r.amount_vnd)::bigint
        ) sp
       where r.branch_id = p_branch_id
         and r.parent_request_id is null
         and t.category = 'FINANCE_SPENDING'
         and (r.status = 'COMPLETED' or r.disbursed_amount_vnd > 0)
         and public.branch_finance__internal_request_period_month(r) = m.pm
    ) ae on true
    left join lateral (
      select case
               when v_tier <> 'FULL_FINANCE' then 0::bigint
               else coalesce((
                 select pg_catalog.sum(e.balance_delta_minor)::bigint
                   from public.vendor_finance_entries e
                   join public.direct_entry_projects prj
                     on prj.project_id = e.project_id
                    and prj.branch_id = p_branch_id
                   left join public.finance_accounting_periods fp2
                     on fp2.period_id = e.period_id
                   left join public.vendor_finance_entries orig
                     on orig.entry_id = e.reverses_entry_id
                  where (
                    (e.period_id is not null and fp2.period_code = m.pm)
                    or (e.period_id is null and pg_catalog.to_char(e.effective_date, 'YYYY-MM') = m.pm)
                  )
                    and (
                      e.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE')
                      or (e.entry_type = 'REVERSAL' and orig.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE'))
                    )
               ), 0::bigint)
             end as vcost
    ) ve on true;

  return pg_catalog.jsonb_build_object(
    'access_tier', v_tier,
    'can_manage_finance', v_can_full,
    'branch', pg_catalog.jsonb_build_object(
      'branch_id', v_branch.branch_id,
      'branch_code', v_branch.branch_code,
      'display_name', v_branch.display_name,
      'branch_kind', v_branch.branch_kind,
      'lease_monthly_rent_vnd', case when v_tier = 'FULL_FINANCE' then v_branch.lease_monthly_rent_vnd else null end
    ),
    'period_month', v_period,
    'plan', pg_catalog.jsonb_build_object(
      'revenue_expected_vnd', case when v_tier = 'FULL_FINANCE' then coalesce(v_plan.revenue_expected_vnd, 0) else null end,
      'opex_budget_vnd', coalesce(v_plan.opex_budget_vnd, 0),
      'status', coalesce(v_plan.status, 'OPEN'),
      'notes', case when v_tier = 'FULL_FINANCE' then coalesce(v_plan.notes, '') else '' end,
      'version', case when v_has_plan then v_plan.version else 0 end,
      'updated_at', case when v_has_plan then public.branch__internal_iso_utc(v_plan.updated_at) else null end
    ),
    'summary', pg_catalog.jsonb_build_object(
      'revenue_expected_vnd', case when v_tier = 'FULL_FINANCE' then coalesce(v_plan.revenue_expected_vnd, 0) else null end,
      'revenue_actual_vnd', case when v_tier = 'FULL_FINANCE' then v_rev_actual else null end,
      'opex_budget_vnd', coalesce(v_plan.opex_budget_vnd, 0),
      'worker_payroll_hrp_vnd', case when v_tier = 'FULL_FINANCE' then v_wp_hrp else null end,
      'worker_payroll_vendor_vnd', case when v_tier = 'FULL_FINANCE' then (v_wp_vendor_live + v_wp_vendor_adj) else null end,
      'vendor_paid_reference_vnd', case when v_tier = 'FULL_FINANCE' then v_wp_vendor_paid else null end,
      'staff_payroll_vnd', case when v_tier = 'FULL_FINANCE' then v_staff_pay else null end,
      'lease_monthly_rent_vnd', case when v_tier = 'FULL_FINANCE' then v_branch.lease_monthly_rent_vnd else null end,
      'opex_recurring_vnd', v_opex_rec,
      'opex_adhoc_vnd', v_opex_adhoc,
      'opex_from_approvals_vnd', v_opex_appr,
      'opex_total_vnd', v_opex_total,
      'capex_manual_vnd', v_capex_man,
      'capex_from_approvals_vnd', v_capex_appr,
      'capex_total_vnd', v_capex_total,
      'pending_approvals_vnd', v_pending_appr,
      'total_cost_vnd', v_total_cost,
      'gross_margin_vnd', case when v_tier = 'FULL_FINANCE' then v_gross_margin else null end,
      'net_operating_vnd', case when v_tier = 'FULL_FINANCE' then v_net_op else null end,
      'net_after_capex_vnd', case when v_tier = 'FULL_FINANCE' then v_net_after else null end,
      'ho_cost_share_of_company_revenue_pct', case
        when v_tier = 'FULL_FINANCE' and v_branch.branch_kind = 'HO' and v_company_rev > 0
          then pg_catalog.round((v_total_cost::numeric * 100.0) / v_company_rev::numeric, 2)
        else null
      end
    ),
    'six_month_trend', v_trend,
    'manual_entries', v_manual_entries,
    'approval_items', v_approval_items,
    'vendor_project_costs', v_vendor_costs
  );
end;
$function$;

revoke all on function public.branch_finance_get_period_pnl_v1(uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.branch_finance_get_period_pnl_v1(uuid, uuid, uuid, text)
  to service_role;

-- 3.3 public.branch_finance_save_period_plan_v1
create or replace function public.branch_finance_save_period_plan_v1(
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
  v_access jsonb;
  v_can_full boolean;
  v_fp text;
  v_idem public.branch_finance_mutation_idempotency%rowtype;
  v_branch_id uuid;
  v_period text;
  v_rev_exp bigint;
  v_opex_bgt bigint;
  v_status text;
  v_notes text;
  v_expected_ver integer := null;
  v_existing public.branch_period_plans%rowtype;
  v_saved public.branch_period_plans%rowtype;
  v_resp jsonb;
begin
  begin
    v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);
  exception
    when sqlstate '42501' then
      raise exception 'BRANCH_FINANCE_FORBIDDEN' using errcode = '42501';
  end;

  v_can_full := coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_finance_viewer')::boolean, false);
  if not v_can_full then
    raise exception 'BRANCH_FINANCE_FORBIDDEN' using errcode = '42501';
  end if;

  if p_idempotency_key is null or p_payload is null or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise exception 'BRANCH_FINANCE_INPUT_INVALID' using errcode = '22023';
  end if;

  perform public.asset__internal_assert_no_secret(p_payload::text);
  v_fp := public.asset__internal_fingerprint(p_payload);

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('branch_period_plan_save'),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select *
    into v_idem
    from public.branch_finance_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> v_fp or v_idem.operation_kind <> 'SAVE_PERIOD_PLAN' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  v_branch_id := (nullif(pg_catalog.btrim(coalesce(p_payload->>'branch_id', '')), ''))::uuid;
  v_period := pg_catalog.btrim(coalesce(p_payload->>'period_month', ''));
  v_rev_exp := coalesce((p_payload->>'revenue_expected_vnd')::bigint, 0);
  v_opex_bgt := coalesce((p_payload->>'opex_budget_vnd')::bigint, 0);
  v_status := pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'status', 'OPEN')));
  v_notes := pg_catalog.btrim(coalesce(p_payload->>'notes', ''));
  if nullif(pg_catalog.btrim(coalesce(p_payload->>'expected_version', '')), '') is not null then
    v_expected_ver := (p_payload->>'expected_version')::integer;
  end if;

  if v_branch_id is null
     or v_period !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
     or v_rev_exp < 0
     or v_opex_bgt < 0
     or v_status not in ('OPEN', 'LOCKED')
     or pg_catalog.length(v_notes) > 2000 then
    raise exception 'BRANCH_FINANCE_INPUT_INVALID' using errcode = '22023';
  end if;

  if not exists (select 1 from public.attendance_branches b where b.branch_id = v_branch_id) then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  select pl.*
    into v_existing
    from public.branch_period_plans pl
   where pl.branch_id = v_branch_id
     and pl.period_month = v_period
   for update;

  if found then
    if v_expected_ver is not null and v_expected_ver > 0 and v_existing.version <> v_expected_ver then
      raise exception 'VERSION_CONFLICT' using errcode = '40001';
    end if;

    update public.branch_period_plans
       set revenue_expected_vnd = v_rev_exp,
           opex_budget_vnd = v_opex_bgt,
           status = v_status,
           notes = v_notes,
           version = v_existing.version + 1,
           updated_by_user_id = p_app_user_id,
           updated_at = v_now
     where branch_id = v_branch_id
       and period_month = v_period
     returning * into v_saved;
  else
    insert into public.branch_period_plans (
      branch_id,
      period_month,
      revenue_expected_vnd,
      opex_budget_vnd,
      status,
      notes,
      version,
      updated_by_user_id,
      created_at,
      updated_at
    )
    values (
      v_branch_id,
      v_period,
      v_rev_exp,
      v_opex_bgt,
      v_status,
      v_notes,
      1,
      p_app_user_id,
      v_now,
      v_now
    )
    returning * into v_saved;
  end if;

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'plan', pg_catalog.jsonb_build_object(
      'branch_id', v_saved.branch_id,
      'period_month', v_saved.period_month,
      'revenue_expected_vnd', v_saved.revenue_expected_vnd,
      'opex_budget_vnd', v_saved.opex_budget_vnd,
      'status', v_saved.status,
      'notes', v_saved.notes,
      'version', v_saved.version,
      'updated_at', public.branch__internal_iso_utc(v_saved.updated_at)
    )
  );

  insert into public.branch_finance_mutation_idempotency (
    idempotency_key, operation_kind, actor_user_id, request_fingerprint, response_json, created_at
  )
  values (
    p_idempotency_key, 'SAVE_PERIOD_PLAN', p_app_user_id, v_fp, v_resp, v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.branch_finance_save_period_plan_v1(uuid, uuid, jsonb, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.branch_finance_save_period_plan_v1(uuid, uuid, jsonb, uuid)
  to service_role;

-- 3.4 public.branch_finance_create_entry_v1
create or replace function public.branch_finance_create_entry_v1(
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
  v_access jsonb;
  v_can_full boolean;
  v_fp text;
  v_idem public.branch_finance_mutation_idempotency%rowtype;
  v_branch_id uuid;
  v_period text;
  v_proj_id text;
  v_line_kind text;
  v_cat text;
  v_amount bigint;
  v_desc text;
  v_occurred_on date;
  v_source_kind text;
  v_source_ref text;
  v_inserted public.branch_finance_entries%rowtype;
  v_resp jsonb;
begin
  begin
    v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);
  exception
    when sqlstate '42501' then
      raise exception 'BRANCH_FINANCE_FORBIDDEN' using errcode = '42501';
  end;

  v_can_full := coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_finance_viewer')::boolean, false);
  if not v_can_full then
    raise exception 'BRANCH_FINANCE_FORBIDDEN' using errcode = '42501';
  end if;

  if p_idempotency_key is null or p_payload is null or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise exception 'BRANCH_FINANCE_INPUT_INVALID' using errcode = '22023';
  end if;

  perform public.asset__internal_assert_no_secret(p_payload::text);
  v_fp := public.asset__internal_fingerprint(p_payload);

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('branch_finance_create_entry'),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select *
    into v_idem
    from public.branch_finance_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> v_fp or v_idem.operation_kind <> 'CREATE_FINANCE_ENTRY' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  v_branch_id := (nullif(pg_catalog.btrim(coalesce(p_payload->>'branch_id', '')), ''))::uuid;
  v_period := pg_catalog.btrim(coalesce(p_payload->>'period_month', ''));
  v_proj_id := nullif(pg_catalog.btrim(coalesce(p_payload->>'project_id', '')), '');
  v_line_kind := pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'line_kind', '')));
  v_cat := pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'cost_category_code', 'OTHER')));
  v_amount := (p_payload->>'amount_vnd')::bigint;
  v_desc := pg_catalog.btrim(coalesce(p_payload->>'description', ''));
  v_occurred_on := coalesce(
    nullif(pg_catalog.btrim(coalesce(p_payload->>'occurred_on', '')), '')::date,
    pg_catalog.to_date(v_period || '-01', 'YYYY-MM-DD')
  );
  v_source_kind := pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload->>'source_kind', 'MANUAL')));
  v_source_ref := nullif(pg_catalog.btrim(coalesce(p_payload->>'source_ref', '')), '');

  if v_branch_id is null
     or v_period !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
     or v_line_kind not in (
       'REVENUE_ACTUAL', 'STAFF_PAYROLL', 'WORKER_PAYROLL_HRP',
       'WORKER_PAYROLL_VENDOR_ADJ', 'OPEX_RECURRING', 'OPEX_ADHOC', 'CAPEX_MANUAL'
     )
     or v_amount is null
     or (v_line_kind <> 'WORKER_PAYROLL_VENDOR_ADJ' and v_amount < 0)
     or v_source_kind not in ('MANUAL', 'IMPORT', 'AUTO_SYNC')
     or pg_catalog.length(v_desc) > 1000 then
    raise exception 'BRANCH_FINANCE_INPUT_INVALID' using errcode = '22023';
  end if;

  if not exists (select 1 from public.attendance_branches b where b.branch_id = v_branch_id) then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  if exists (
    select 1
      from public.branch_period_plans pl
     where pl.branch_id = v_branch_id
       and pl.period_month = v_period
       and pl.status = 'LOCKED'
  ) then
    raise exception 'BRANCH_PERIOD_LOCKED' using errcode = 'PT409';
  end if;

  insert into public.branch_finance_entries (
    branch_id,
    period_month,
    project_id,
    line_kind,
    cost_category_code,
    amount_vnd,
    description,
    occurred_on,
    attachment_id,
    source_kind,
    source_ref,
    idempotency_key,
    request_fingerprint,
    created_by_user_id,
    created_at
  )
  values (
    v_branch_id,
    v_period,
    v_proj_id,
    v_line_kind,
    v_cat,
    v_amount,
    v_desc,
    v_occurred_on,
    nullif(pg_catalog.btrim(coalesce(p_payload->>'attachment_id', '')), '')::uuid,
    v_source_kind,
    v_source_ref,
    p_idempotency_key,
    v_fp,
    p_app_user_id,
    v_now
  )
  returning * into v_inserted;

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'entry', pg_catalog.jsonb_build_object(
      'entry_id', v_inserted.entry_id,
      'branch_id', v_inserted.branch_id,
      'period_month', v_inserted.period_month,
      'project_id', v_inserted.project_id,
      'line_kind', v_inserted.line_kind,
      'cost_category_code', v_inserted.cost_category_code,
      'amount_vnd', v_inserted.amount_vnd,
      'description', v_inserted.description,
      'occurred_on', v_inserted.occurred_on::text,
      'source_kind', v_inserted.source_kind,
      'source_ref', v_inserted.source_ref,
      'created_at', public.branch__internal_iso_utc(v_inserted.created_at)
    )
  );

  insert into public.branch_finance_mutation_idempotency (
    idempotency_key, operation_kind, actor_user_id, request_fingerprint, response_json, created_at
  )
  values (
    p_idempotency_key, 'CREATE_FINANCE_ENTRY', p_app_user_id, v_fp, v_resp, v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.branch_finance_create_entry_v1(uuid, uuid, jsonb, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.branch_finance_create_entry_v1(uuid, uuid, jsonb, uuid)
  to service_role;

-- 3.5 public.branch_finance_void_entry_v1
create or replace function public.branch_finance_void_entry_v1(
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
  v_access jsonb;
  v_can_full boolean;
  v_fp text;
  v_idem public.branch_finance_mutation_idempotency%rowtype;
  v_entry_id uuid;
  v_reason text;
  v_entry public.branch_finance_entries%rowtype;
  v_resp jsonb;
begin
  begin
    v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);
  exception
    when sqlstate '42501' then
      raise exception 'BRANCH_FINANCE_FORBIDDEN' using errcode = '42501';
  end;

  v_can_full := coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_finance_viewer')::boolean, false);
  if not v_can_full then
    raise exception 'BRANCH_FINANCE_FORBIDDEN' using errcode = '42501';
  end if;

  if p_idempotency_key is null or p_payload is null or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise exception 'BRANCH_FINANCE_INPUT_INVALID' using errcode = '22023';
  end if;

  perform public.asset__internal_assert_no_secret(p_payload::text);
  v_fp := public.asset__internal_fingerprint(p_payload);

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('branch_finance_void_entry'),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select *
    into v_idem
    from public.branch_finance_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> v_fp or v_idem.operation_kind <> 'VOID_FINANCE_ENTRY' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  v_entry_id := (nullif(pg_catalog.btrim(coalesce(p_payload->>'entry_id', '')), ''))::uuid;
  v_reason := pg_catalog.btrim(coalesce(p_payload->>'void_reason', ''));
  if v_entry_id is null or pg_catalog.length(v_reason) < 2 or pg_catalog.length(v_reason) > 1000 then
    raise exception 'BRANCH_FINANCE_INPUT_INVALID' using errcode = '22023';
  end if;

  select e.*
    into v_entry
    from public.branch_finance_entries e
   where e.entry_id = v_entry_id
   for update;

  if not found then
    raise exception 'BRANCH_FINANCE_ENTRY_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_entry.voided_at is not null then
    raise exception 'BRANCH_ENTRY_ALREADY_VOIDED' using errcode = 'PT409';
  end if;

  if exists (
    select 1
      from public.branch_period_plans pl
     where pl.branch_id = v_entry.branch_id
       and pl.period_month = v_entry.period_month
       and pl.status = 'LOCKED'
  ) then
    raise exception 'BRANCH_PERIOD_LOCKED' using errcode = 'PT409';
  end if;

  update public.branch_finance_entries
     set voided_at = v_now,
         voided_by_user_id = p_app_user_id,
         void_reason = v_reason
   where entry_id = v_entry.entry_id
   returning * into v_entry;

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'entry_id', v_entry.entry_id,
    'voided_at', public.branch__internal_iso_utc(v_entry.voided_at)
  );

  insert into public.branch_finance_mutation_idempotency (
    idempotency_key, operation_kind, actor_user_id, request_fingerprint, response_json, created_at
  )
  values (
    p_idempotency_key, 'VOID_FINANCE_ENTRY', p_app_user_id, v_fp, v_resp, v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.branch_finance_void_entry_v1(uuid, uuid, jsonb, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.branch_finance_void_entry_v1(uuid, uuid, jsonb, uuid)
  to service_role;

-- 3.6 public.branch_finance_copy_recurring_from_prev_v1
create or replace function public.branch_finance_copy_recurring_from_prev_v1(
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
  v_access jsonb;
  v_can_full boolean;
  v_fp text;
  v_idem public.branch_finance_mutation_idempotency%rowtype;
  v_branch_id uuid;
  v_period text;
  v_period_start date;
  v_prev_period text;
  v_include_lease boolean;
  v_branch public.attendance_branches%rowtype;
  v_copied integer := 0;
  v_lease_added integer := 0;
  v_resp jsonb;
begin
  begin
    v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);
  exception
    when sqlstate '42501' then
      raise exception 'BRANCH_FINANCE_FORBIDDEN' using errcode = '42501';
  end;

  v_can_full := coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_finance_viewer')::boolean, false);
  if not v_can_full then
    raise exception 'BRANCH_FINANCE_FORBIDDEN' using errcode = '42501';
  end if;

  if p_idempotency_key is null or p_payload is null or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise exception 'BRANCH_FINANCE_INPUT_INVALID' using errcode = '22023';
  end if;

  v_fp := public.asset__internal_fingerprint(p_payload);

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('branch_finance_copy_recurring'),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select *
    into v_idem
    from public.branch_finance_mutation_idempotency i
   where i.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.request_fingerprint <> v_fp or v_idem.operation_kind <> 'COPY_RECURRING_FROM_PREV' then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = '23505';
    end if;
    return v_idem.response_json || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  v_branch_id := (nullif(pg_catalog.btrim(coalesce(p_payload->>'branch_id', '')), ''))::uuid;
  v_period := pg_catalog.btrim(coalesce(p_payload->>'period_month', ''));
  v_include_lease := coalesce((p_payload->>'include_lease_rent')::boolean, true);

  if v_branch_id is null or v_period !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    raise exception 'BRANCH_FINANCE_INPUT_INVALID' using errcode = '22023';
  end if;

  select b.*
    into v_branch
    from public.attendance_branches b
   where b.branch_id = v_branch_id;

  if not found then
    raise exception 'BRANCH_NOT_FOUND' using errcode = 'P0002';
  end if;

  if exists (
    select 1
      from public.branch_period_plans pl
     where pl.branch_id = v_branch_id
       and pl.period_month = v_period
       and pl.status = 'LOCKED'
  ) then
    raise exception 'BRANCH_PERIOD_LOCKED' using errcode = 'PT409';
  end if;

  v_period_start := pg_catalog.to_date(v_period || '-01', 'YYYY-MM-DD');
  v_prev_period := pg_catalog.to_char((v_period_start - interval '1 month')::date, 'YYYY-MM');

  insert into public.branch_finance_entries (
    branch_id,
    period_month,
    project_id,
    line_kind,
    cost_category_code,
    amount_vnd,
    description,
    occurred_on,
    source_kind,
    source_ref,
    created_by_user_id,
    created_at
  )
  select e.branch_id,
         v_period,
         e.project_id,
         'OPEX_RECURRING',
         e.cost_category_code,
         e.amount_vnd,
         e.description,
         v_period_start,
         'MANUAL',
         'COPY_PREV:' || e.entry_id::text || ':' || v_period,
         p_app_user_id,
         v_now
    from public.branch_finance_entries e
   where e.branch_id = v_branch_id
     and e.period_month = v_prev_period
     and e.line_kind = 'OPEX_RECURRING'
     and e.voided_at is null
  on conflict (source_kind, source_ref) where source_ref is not null and voided_at is null
  do nothing;

  get diagnostics v_copied = row_count;

  if v_include_lease
     and coalesce(v_branch.lease_monthly_rent_vnd, 0) > 0
     and not exists (
       select 1
         from public.branch_finance_entries e2
        where e2.branch_id = v_branch_id
          and e2.period_month = v_period
          and e2.line_kind = 'OPEX_RECURRING'
          and e2.cost_category_code = 'RENT_FACILITY'
          and e2.voided_at is null
     ) then
    insert into public.branch_finance_entries (
      branch_id,
      period_month,
      line_kind,
      cost_category_code,
      amount_vnd,
      description,
      occurred_on,
      source_kind,
      source_ref,
      created_by_user_id,
      created_at
    )
    values (
      v_branch_id,
      v_period,
      'OPEX_RECURRING',
      'RENT_FACILITY',
      v_branch.lease_monthly_rent_vnd,
      'Chi phí thuê mặt bằng định kỳ tháng ' || v_period,
      v_period_start,
      'MANUAL',
      'LEASE_RENT:' || v_branch_id::text || ':' || v_period,
      p_app_user_id,
      v_now
    )
    on conflict (source_kind, source_ref) where source_ref is not null and voided_at is null
    do nothing;
    get diagnostics v_lease_added = row_count;
  end if;

  v_resp := pg_catalog.jsonb_build_object(
    'replayed', false,
    'previous_period_month', v_prev_period,
    'copied_count', (v_copied + v_lease_added)
  );

  insert into public.branch_finance_mutation_idempotency (
    idempotency_key, operation_kind, actor_user_id, request_fingerprint, response_json, created_at
  )
  values (
    p_idempotency_key, 'COPY_RECURRING_FROM_PREV', p_app_user_id, v_fp, v_resp, v_now
  );

  return v_resp;
end;
$function$;

revoke all on function public.branch_finance_copy_recurring_from_prev_v1(uuid, uuid, jsonb, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.branch_finance_copy_recurring_from_prev_v1(uuid, uuid, jsonb, uuid)
  to service_role;

-- 3.7 public.approval_get_branch_spend_context_v1
--     3-Tier SQL Spend Context + Warehouse Stock Match + 12-Month VN Duplicate Detector
create or replace function public.approval_get_branch_spend_context_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_request_id uuid,
  p_period_month text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_access jsonb;
  v_can_full boolean;
  v_managed_ids uuid[];
  v_tier text;
  v_req public.approval_requests%rowtype;
  v_branch public.attendance_branches%rowtype;
  v_ho_branch_id uuid := null;
  v_period text;
  v_period_start date;
  v_period_id uuid := null;
  v_plan public.branch_period_plans%rowtype;
  v_rev_actual bigint := 0;
  v_manual_spent bigint := 0;
  v_vendor_spent bigint := 0;
  v_appr_spent bigint := 0;
  v_other_pending bigint := 0;
  v_curr_req_vnd bigint := 0;
  v_spent_total bigint := 0;
  v_projected bigint := 0;
  v_ceiling bigint := null;
  v_ceiling_label text := null;
  v_ratio numeric := null;
  v_band text := 'GREEN';
  v_period_requests jsonb := '[]'::jsonb;
  v_six_month_spend jsonb := '[]'::jsonb;
  v_stock_matches jsonb := '[]'::jsonb;
  v_duplicate_alerts jsonb := '[]'::jsonb;
begin
  begin
    v_access := public.branch__internal_actor_access(p_auth_subject, p_app_user_id);
  exception
    when sqlstate '42501' then
      raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
  end;

  if p_request_id is null then
    raise exception 'APPROVAL_REQUEST_NOT_FOUND' using errcode = 'P0002';
  end if;

  select r.*
    into v_req
    from public.approval_requests r
   where r.request_id = p_request_id;

  if not found then
    raise exception 'APPROVAL_REQUEST_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_req.branch_id is null then
    raise exception 'APPROVAL_INPUT_INVALID' using errcode = '22023';
  end if;

  v_can_full := coalesce((v_access->>'is_admin_or_bod')::boolean, false)
    or coalesce((v_access->>'is_finance_viewer')::boolean, false);
  v_managed_ids := coalesce(
    array(select (pg_catalog.jsonb_array_elements_text(v_access->'managed_branch_ids'))::uuid),
    array[]::uuid[]
  );

  if v_can_full then
    v_tier := 'FULL_FINANCE';
  elsif v_req.branch_id = any(v_managed_ids) then
    v_tier := 'BRANCH_OPS';
  else
    raise exception 'APPROVAL_FORBIDDEN' using errcode = '42501';
  end if;

  select b.*
    into v_branch
    from public.attendance_branches b
   where b.branch_id = v_req.branch_id;

  select b.branch_id
    into v_ho_branch_id
    from public.attendance_branches b
   where b.branch_kind = 'HO'
   limit 1;

  v_period := coalesce(
    nullif(pg_catalog.btrim(coalesce(p_period_month, '')), ''),
    public.branch_finance__internal_request_period_month(v_req)
  );
  if v_period !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    raise exception 'APPROVAL_INVALID_QUERY' using errcode = '22023';
  end if;
  v_period_start := pg_catalog.to_date(v_period || '-01', 'YYYY-MM-DD');

  select pl.*
    into v_plan
    from public.branch_period_plans pl
   where pl.branch_id = v_branch.branch_id
     and pl.period_month = v_period;

  -- Manual spend in period (sliced for BRANCH_OPS: OPEX/CAPEX excluding RENT_FACILITY)
  select coalesce(pg_catalog.sum(e.amount_vnd) filter (where e.line_kind = 'REVENUE_ACTUAL')::bigint, 0),
         coalesce(pg_catalog.sum(e.amount_vnd) filter (
           where (
             v_tier = 'FULL_FINANCE' and e.line_kind <> 'REVENUE_ACTUAL'
           ) or (
             v_tier = 'BRANCH_OPS'
             and e.line_kind in ('OPEX_RECURRING', 'OPEX_ADHOC', 'CAPEX_MANUAL')
             and e.cost_category_code <> 'RENT_FACILITY'
           )
         )::bigint, 0)
    into v_rev_actual, v_manual_spent
    from public.branch_finance_entries e
   where e.branch_id = v_branch.branch_id
     and e.period_month = v_period
     and e.voided_at is null;

  if v_tier = 'FULL_FINANCE' then
    select fp.period_id into v_period_id from public.finance_accounting_periods fp where fp.period_code = v_period limit 1;
    select coalesce(pg_catalog.sum(e.balance_delta_minor)::bigint, 0)
      into v_vendor_spent
      from public.vendor_finance_entries e
      join public.direct_entry_projects prj
        on prj.project_id = e.project_id
       and prj.branch_id = v_branch.branch_id
      left join public.vendor_finance_entries orig
        on orig.entry_id = e.reverses_entry_id
     where (
       (v_period_id is not null and (
         e.period_id = v_period_id
         or (e.period_id is null and pg_catalog.to_char(e.effective_date, 'YYYY-MM') = v_period)
       ))
       or (v_period_id is null and pg_catalog.to_char(e.effective_date, 'YYYY-MM') = v_period)
     )
       and (
         e.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE')
         or (e.entry_type = 'REVERSAL' and orig.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE'))
       );
  end if;

  -- Other requests in period (excluding current request so What-If never double counts!)
  select coalesce(pg_catalog.sum(coalesce(r.settled_amount_vnd, nullif(r.disbursed_amount_vnd, 0), r.amount_vnd)::bigint) filter (
           where r.status = 'COMPLETED' or r.disbursed_amount_vnd > 0
         )::bigint, 0),
         coalesce(pg_catalog.sum(r.amount_vnd::bigint) filter (
           where r.status in ('IN_PROGRESS', 'CHANGES_REQUESTED') and r.disbursed_amount_vnd = 0
         )::bigint, 0)
    into v_appr_spent, v_other_pending
    from public.approval_requests r
    join public.approval_templates t on t.template_id = r.template_id
   where r.branch_id = v_branch.branch_id
     and r.request_id <> v_req.request_id
     and r.parent_request_id is null
     and t.category = 'FINANCE_SPENDING'
     and r.status in ('COMPLETED', 'IN_PROGRESS', 'CHANGES_REQUESTED')
     and public.branch_finance__internal_request_period_month(r) = v_period;

  v_curr_req_vnd := case
    when v_req.status in ('REJECTED', 'WITHDRAWN') then 0
    else coalesce(v_req.settled_amount_vnd, nullif(v_req.disbursed_amount_vnd, 0), v_req.amount_vnd)::bigint
  end;

  v_spent_total := v_manual_spent + v_vendor_spent + v_appr_spent;
  v_projected := v_spent_total + v_other_pending + v_curr_req_vnd;

  if v_tier = 'FULL_FINANCE' then
    if v_branch.branch_kind = 'HO' then
      if coalesce(v_plan.opex_budget_vnd, 0) > 0 then
        v_ceiling := v_plan.opex_budget_vnd;
        v_ceiling_label := 'Hạn mức OPEX HO';
      end if;
    else
      if v_rev_actual > 0 then
        v_ceiling := v_rev_actual;
        v_ceiling_label := 'Doanh thu thực tế kỳ';
      elsif coalesce(v_plan.revenue_expected_vnd, 0) > 0 then
        v_ceiling := v_plan.revenue_expected_vnd;
        v_ceiling_label := 'Doanh thu kỳ vọng kỳ';
      elsif coalesce(v_plan.opex_budget_vnd, 0) > 0 then
        v_ceiling := v_plan.opex_budget_vnd;
        v_ceiling_label := 'Hạn mức OPEX chi nhánh';
      end if;
    end if;
  else
    -- BRANCH_OPS: NEVER expose revenue; use OPEX budget only when configured
    v_ceiling_label := 'Hạn mức OPEX/Mua sắm kỳ';
    if coalesce(v_plan.opex_budget_vnd, 0) > 0 then
      v_ceiling := v_plan.opex_budget_vnd;
    end if;
  end if;

  if v_ceiling is not null and v_ceiling > 0 then
    v_ratio := pg_catalog.round((v_projected::numeric * 100.0) / v_ceiling::numeric, 1);
    v_band := case
      when v_ratio > 100 then 'RED'
      when v_ratio >= 80 then 'AMBER'
      else 'GREEN'
    end;
  else
    v_ratio := null;
    v_band := 'GREEN';
  end if;

  -- Other requests in period list
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'request_id', r.request_id,
        'request_code', r.request_code,
        'template_code', r.template_code,
        'title', r.title,
        'status', r.status,
        'amount_vnd', coalesce(r.settled_amount_vnd, nullif(r.disbursed_amount_vnd, 0), r.amount_vnd)::bigint,
        'is_current', (r.request_id = v_req.request_id),
        'submitted_at', public.branch__internal_iso_utc(coalesce(r.submitted_at, r.created_at))
      )
      order by (r.request_id = v_req.request_id) desc, coalesce(r.submitted_at, r.created_at) desc
    ),
    '[]'::jsonb
  )
    into v_period_requests
    from public.approval_requests r
   where r.branch_id = v_branch.branch_id
     and r.parent_request_id is null
     and r.status not in ('DRAFT', 'WITHDRAWN')
     and public.branch_finance__internal_request_period_month(r) = v_period;

  -- 6-month OPEX + CAPEX bars
  with months as (
    select pg_catalog.to_char((v_period_start - (idx || ' months')::interval)::date, 'YYYY-MM') as pm
      from pg_catalog.generate_series(5, 0, -1) as idx
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'period_month', m.pm,
        'opex_vnd', (coalesce(me.opex_m, 0) + coalesce(ae.opex_a, 0)),
        'capex_vnd', (coalesce(me.capex_m, 0) + coalesce(ae.capex_a, 0))
      )
      order by m.pm asc
    ),
    '[]'::jsonb
  )
    into v_six_month_spend
    from months m
    left join lateral (
      select coalesce(pg_catalog.sum(e.amount_vnd) filter (
               where e.line_kind in ('OPEX_RECURRING', 'OPEX_ADHOC')
                 and (v_tier = 'FULL_FINANCE' or e.cost_category_code <> 'RENT_FACILITY')
             )::bigint, 0) as opex_m,
             coalesce(pg_catalog.sum(e.amount_vnd) filter (where e.line_kind = 'CAPEX_MANUAL')::bigint, 0) as capex_m
        from public.branch_finance_entries e
       where e.branch_id = v_branch.branch_id
         and e.period_month = m.pm
         and e.voided_at is null
    ) me on true
    left join lateral (
      select coalesce(pg_catalog.sum(sp.opex_vnd)::bigint, 0) as opex_a,
             coalesce(pg_catalog.sum(sp.capex_vnd)::bigint, 0) as capex_a
        from public.approval_requests r
        join public.approval_templates t on t.template_id = r.template_id
        cross join lateral public.branch_finance__internal_split_approval_opex_capex(
          r.form_data_json,
          coalesce(r.settled_amount_vnd, nullif(r.disbursed_amount_vnd, 0), r.amount_vnd)::bigint
        ) sp
       where r.branch_id = v_branch.branch_id
         and r.parent_request_id is null
         and t.category = 'FINANCE_SPENDING'
         and (r.status = 'COMPLETED' or r.disbursed_amount_vnd > 0)
         and public.branch_finance__internal_request_period_month(r) = m.pm
    ) ae on true;

  -- Current request items / terms for Stock Match & 12-Month SQL Duplicate Detector
  with req_terms as (
    select coalesce(nullif(pg_catalog.btrim(coalesce(it->>'name', it->>'item_name', '')), ''), v_req.title) as term_name,
           nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(it->>'cost_category_code', ''))), '') as cat_code
      from pg_catalog.jsonb_array_elements(
        case
          when pg_catalog.jsonb_typeof(v_req.form_data_json->'items') = 'array'
               and pg_catalog.jsonb_array_length(v_req.form_data_json->'items') > 0
            then v_req.form_data_json->'items'
          else pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('name', v_req.title))
        end
      ) as it
  ),
  matched_assets as (
    select a.asset_code,
           a.display_name,
           a.cost_category_code,
           case when a.branch_id = v_branch.branch_id and a.status = 'IN_STOCK' then a.available_quantity else 0 end as branch_in_stock_qty,
           case when a.branch_id = v_branch.branch_id and a.status in ('IN_STOCK', 'IN_USE') then greatest(0, a.total_quantity - a.available_quantity) else 0 end as branch_in_use_qty,
           case when a.branch_id = v_branch.branch_id and a.status = 'MAINTENANCE' then a.total_quantity else 0 end as branch_maint_qty,
           case when v_ho_branch_id is not null and v_ho_branch_id <> v_branch.branch_id and a.branch_id = v_ho_branch_id and a.status = 'IN_STOCK' then a.available_quantity else 0 end as ho_in_stock_qty
      from public.company_assets a
     where a.status in ('IN_STOCK', 'IN_USE', 'MAINTENANCE')
       and (a.branch_id = v_branch.branch_id or (v_ho_branch_id is not null and a.branch_id = v_ho_branch_id and a.status = 'IN_STOCK' and a.available_quantity > 0))
       and exists (
         select 1
           from req_terms rt
          where (rt.cat_code is not null and rt.cat_code <> 'OTHER' and a.cost_category_code = rt.cat_code)
             or public.branch_finance__internal_word_overlap_ratio(rt.term_name, a.display_name) >= 0.5
       )
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'asset_code', ma.asset_code,
        'display_name', ma.display_name,
        'cost_category_code', ma.cost_category_code,
        'branch_in_stock_qty', ma.branch_in_stock_qty,
        'branch_in_use_qty', ma.branch_in_use_qty,
        'branch_maintenance_qty', ma.branch_maint_qty,
        'ho_in_stock_qty', ma.ho_in_stock_qty
      )
      order by ma.branch_in_stock_qty desc, ma.ho_in_stock_qty desc, ma.asset_code asc
    ),
    '[]'::jsonb
  )
    into v_stock_matches
    from (select * from matched_assets limit 20) ma;

  -- 12-Month SQL Vietnamese-Folded Duplicate Detector (HIGH_MATCH >= 0.6 vs SAME_CATEGORY)
  with req_terms as (
    select coalesce(nullif(pg_catalog.btrim(coalesce(it->>'name', it->>'item_name', '')), ''), v_req.title) as term_name,
           nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(it->>'cost_category_code', ''))), '') as cat_code
      from pg_catalog.jsonb_array_elements(
        case
          when pg_catalog.jsonb_typeof(v_req.form_data_json->'items') = 'array'
               and pg_catalog.jsonb_array_length(v_req.form_data_json->'items') > 0
            then v_req.form_data_json->'items'
          else pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('name', v_req.title))
        end
      ) as it
  ),
  prior_lines as (
    select pr.request_id as prior_request_id,
           pr.request_code as prior_request_code,
           pr.title as prior_title,
           pr.status as prior_status,
           coalesce(pr.submitted_at, pr.created_at) as prior_ts,
           coalesce(nullif(pg_catalog.btrim(coalesce(pit->>'name', pit->>'item_name', '')), ''), pr.title) as prior_item_name,
           nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(pit->>'cost_category_code', ''))), '') as prior_cat,
           coalesce(
             (coalesce((pit->>'quantity')::numeric, 1) * coalesce((pit->>'unit_price_vnd')::numeric, 0))::bigint,
             pr.amount_vnd::bigint
           ) as line_amount_vnd
      from public.approval_requests pr
      cross join lateral pg_catalog.jsonb_array_elements(
        case
          when pg_catalog.jsonb_typeof(pr.form_data_json->'items') = 'array'
               and pg_catalog.jsonb_array_length(pr.form_data_json->'items') > 0
            then pr.form_data_json->'items'
          else pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('name', pr.title, 'unit_price_vnd', pr.amount_vnd, 'quantity', 1))
        end
      ) as pit
     where pr.branch_id = v_branch.branch_id
       and pr.request_id <> v_req.request_id
       and pr.parent_request_id is null
       and pr.status not in ('DRAFT', 'REJECTED', 'WITHDRAWN')
       and coalesce(pr.submitted_at, pr.created_at) >= (coalesce(v_req.submitted_at, v_req.created_at) - interval '366 days')
  ),
  scored as (
    select pl.*,
           pg_catalog.max(public.branch_finance__internal_word_overlap_ratio(rt.term_name, pl.prior_item_name)) as max_overlap,
           pg_catalog.bool_or(
             rt.cat_code is not null
             and rt.cat_code <> 'OTHER'
             and pl.prior_cat = rt.cat_code
           ) as cat_matched
      from prior_lines pl
      cross join req_terms rt
     group by pl.prior_request_id, pl.prior_request_code, pl.prior_title, pl.prior_status, pl.prior_ts, pl.prior_item_name, pl.prior_cat, pl.line_amount_vnd
  ),
  alerts as (
    select case
             when s.max_overlap >= 0.6 then 'HIGH_MATCH'
             else 'SAME_CATEGORY'
           end as severity,
           s.max_overlap,
           s.prior_request_id,
           s.prior_request_code,
           s.prior_title,
           s.prior_item_name,
           coalesce(s.prior_cat, 'OTHER') as cost_category_code,
           s.line_amount_vnd as amount_vnd,
           s.prior_status,
           s.prior_ts
      from scored s
     where s.max_overlap >= 0.6 or s.cat_matched
     order by (s.max_overlap >= 0.6) desc, s.max_overlap desc, s.prior_ts desc
     limit 15
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'severity', a.severity,
        'overlap_score', a.max_overlap,
        'prior_request_id', a.prior_request_id,
        'prior_request_code', a.prior_request_code,
        'prior_title', a.prior_title,
        'prior_item_name', a.prior_item_name,
        'cost_category_code', a.cost_category_code,
        'amount_vnd', a.amount_vnd,
        'status', a.prior_status,
        'submitted_at', public.branch__internal_iso_utc(a.prior_ts)
      )
    ),
    '[]'::jsonb
  )
    into v_duplicate_alerts
    from alerts a;

  return pg_catalog.jsonb_build_object(
    'access_tier', v_tier,
    'branch_id', v_branch.branch_id,
    'branch_code', v_branch.branch_code,
    'branch_name', v_branch.display_name,
    'branch_kind', v_branch.branch_kind,
    'period_month', v_period,
    'what_if', pg_catalog.jsonb_build_object(
      'baseline_ceiling_vnd', v_ceiling,
      'baseline_label', v_ceiling_label,
      'spent_in_period_vnd', v_spent_total,
      'other_pending_vnd', v_other_pending,
      'current_request_vnd', v_curr_req_vnd,
      'projected_total_vnd', v_projected,
      'ratio_pct', v_ratio,
      'band', v_band
    ),
    'period_requests', v_period_requests,
    'six_month_spend', v_six_month_spend,
    'stock_matches', v_stock_matches,
    'duplicate_alerts', v_duplicate_alerts
  );
end;
$function$;

revoke all on function public.approval_get_branch_spend_context_v1(uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_get_branch_spend_context_v1(uuid, uuid, uuid, text)
  to service_role;

-- =============================================================================
-- SECTION 4: Phase 5 Offboarding Asset Guard & n8n Expiration Scanner
-- =============================================================================

-- 4.1 Service-role RPC for API + DB offboarding asset guard & override audit logging
create or replace function public.asset_enforce_offboarding_guard_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_person_id uuid default null,
  p_target_app_user_id uuid default null,
  p_expected_version integer default null,
  p_override_reason text default null,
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
  v_person_id uuid := p_person_id;
  v_override text := pg_catalog.btrim(coalesce(p_override_reason, ''));
  v_idem text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_unreturned_cnt integer := 0;
  v_holdings jsonb := '[]'::jsonb;
  v_cur_ver integer := null;
  v_rec record;
begin
  perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
  perform public.asset__internal_assert_no_secret(v_override);

  if v_person_id is null and p_target_app_user_id is not null then
    select l.person_id
      into v_person_id
      from public.organization_account_person_links l
     where l.app_user_id = p_target_app_user_id
       and l.ended_at is null
     order by l.started_at desc, l.link_id desc
     limit 1;
  end if;

  if v_person_id is null then
    return pg_catalog.jsonb_build_object(
      'allowed', true,
      'unreturned_count', 0,
      'override_logged', false,
      'holdings', '[]'::jsonb
    );
  end if;

  select pg_catalog.count(*)::integer,
         coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'holding_id', h.holding_id,
               'asset_id', a.asset_id,
               'asset_code', a.asset_code,
               'display_name', a.display_name,
               'asset_class', a.asset_class,
               'cost_category_code', a.cost_category_code,
               'assigned_quantity', h.assigned_quantity,
               'serial_or_imei', a.serial_or_imei,
               'sim_phone_number', a.sim_phone_number,
               'branch_name', b.display_name,
               'warehouse_name', w.display_name
             )
             order by h.assigned_at desc
           ),
           '[]'::jsonb
         )
    into v_unreturned_cnt, v_holdings
    from public.company_asset_holdings h
    join public.company_assets a on a.asset_id = h.asset_id
    join public.attendance_branches b on b.branch_id = a.branch_id
    join public.branch_warehouses w on w.warehouse_id = a.warehouse_id
   where h.holder_person_id = v_person_id
     and h.returned_at is null;

  if coalesce(v_unreturned_cnt, 0) = 0 then
    return pg_catalog.jsonb_build_object(
      'allowed', true,
      'unreturned_count', 0,
      'override_logged', false,
      'holdings', '[]'::jsonb
    );
  end if;

  if pg_catalog.length(v_override) < 5 then
    return pg_catalog.jsonb_build_object(
      'allowed', false,
      'code', 'PERSON_HAS_UNRETURNED_ASSETS',
      'unreturned_count', v_unreturned_cnt,
      'override_logged', false,
      'holdings', v_holdings
    );
  end if;

  -- Avoid writing premature override audit events when OCC expected_version is already stale
  if p_expected_version is not null then
    if p_person_id is not null then
      select op.version into v_cur_ver from public.organization_persons op where op.person_id = p_person_id;
    elsif p_target_app_user_id is not null then
      select u.version into v_cur_ver from public.direct_entry_app_users u where u.app_user_id = p_target_app_user_id;
    end if;
    if v_cur_ver is not null and v_cur_ver <> p_expected_version then
      return pg_catalog.jsonb_build_object(
        'allowed', true,
        'unreturned_count', v_unreturned_cnt,
        'override_logged', false,
        'holdings', v_holdings
      );
    end if;
  end if;

  for v_rec in
    select h.holding_id, h.asset_id
      from public.company_asset_holdings h
     where h.holder_person_id = v_person_id
       and h.returned_at is null
  loop
    if v_idem is null or not exists (
      select 1
        from public.company_asset_events ev
       where ev.holding_id = v_rec.holding_id
         and ev.event_kind = 'OFFBOARDING_OVERRIDE_LOGGED'
         and (ev.payload_json->>'idempotency_key') = v_idem
    ) then
      insert into public.company_asset_events (
        asset_id,
        holding_id,
        event_kind,
        summary,
        payload_json,
        actor_user_id,
        occurred_at
      )
      values (
        v_rec.asset_id,
        v_rec.holding_id,
        'OFFBOARDING_OVERRIDE_LOGGED',
        pg_catalog.left('Xác nhận ngoại lệ vô hiệu hóa nhân sự còn giữ tài sản: ' || v_override, 1000),
        pg_catalog.jsonb_build_object(
          'person_id', v_person_id,
          'override_reason', v_override,
          'idempotency_key', v_idem
        ),
        p_app_user_id,
        v_now
      );
    end if;
  end loop;

  return pg_catalog.jsonb_build_object(
    'allowed', true,
    'unreturned_count', v_unreturned_cnt,
    'override_logged', true,
    'holdings', v_holdings
  );
end;
$function$;

revoke all on function public.asset_enforce_offboarding_guard_v1(uuid, uuid, uuid, uuid, integer, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.asset_enforce_offboarding_guard_v1(uuid, uuid, uuid, uuid, integer, text, text)
  to service_role;

-- Fail-closed DB trigger on organization_persons ACTIVE -> INACTIVE
create or replace function public.asset__internal_person_offboarding_guard_trg()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_unreturned_cnt integer := 0;
  v_uncovered_cnt integer := 0;
begin
  if old.status = 'ACTIVE' and new.status = 'INACTIVE' then
    select pg_catalog.count(*)::integer,
           pg_catalog.count(*) filter (
             where not exists (
               select 1
                 from public.company_asset_events ev
                where ev.holding_id = h.holding_id
                  and ev.event_kind = 'OFFBOARDING_OVERRIDE_LOGGED'
                  and ev.occurred_at >= h.assigned_at
             )
           )::integer
      into v_unreturned_cnt, v_uncovered_cnt
      from public.company_asset_holdings h
     where h.holder_person_id = new.person_id
       and h.returned_at is null;

    if coalesce(v_uncovered_cnt, 0) > 0 then
      raise exception 'PERSON_HAS_UNRETURNED_ASSETS'
        using errcode = 'PT409',
              detail = pg_catalog.jsonb_build_object('unreturned_count', v_unreturned_cnt)::text;
    end if;
  end if;
  return new;
end;
$function$;

revoke all on function public.asset__internal_person_offboarding_guard_trg()
  from public, anon, authenticated, service_role;

drop trigger if exists organization_persons_offboarding_asset_guard_trg on public.organization_persons;
create trigger organization_persons_offboarding_asset_guard_trg
  before update of status on public.organization_persons
  for each row
  execute function public.asset__internal_person_offboarding_guard_trg();

-- 4.2 Phase 5 n8n Expiration Scanner (service_role-only, Zero PII)
create or replace function public.branch_and_asset_scan_expirations_v1(
  p_days_ahead integer[] default array[30, 14, 7, 1],
  p_limit integer default 200
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today date := coalesce(
    nullif(pg_catalog.current_setting('direct_entry.test_authorization_date', true), '')::date,
    (pg_catalog.clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date
  );
  v_days integer[] := coalesce(p_days_ahead, array[30, 14, 7, 1]);
  v_limit integer := least(500, greatest(1, coalesce(p_limit, 200)));
  v_items jsonb := '[]'::jsonb;
  v_total integer := 0;
begin
  with admin_bod_recipients as (
    select coalesce(pg_catalog.array_agg(distinct u.app_user_id), array[]::uuid[]) as uids
      from public.direct_entry_app_users u
     where u.enabled = true
       and not public.partner__internal_is_partner_app_user(u.app_user_id)
       and not public.worker_account__internal_is_worker_app_user(u.app_user_id)
       and not public.direct_entry_authz__internal_is_external_account(u.app_user_id)
       and (
         public.crm__internal_is_full_admin(u.app_user_id)
         or public.direct_entry_authz__internal_group_has_module_role(u.app_user_id, 'approvals', 'APPROVAL_BOD_APPROVER')
         or public.direct_entry_authz__internal_group_has_module_role(u.app_user_id, 'approvals', 'APPROVAL_FINANCE_REVIEWER')
       )
  ),
  rent_dates as (
    select b.branch_id,
           b.branch_code,
           b.display_name,
           b.lease_payment_day,
           case
             when this_m.due_dt >= v_today then this_m.due_dt
             else next_m.due_dt
           end as next_rent_due_on
      from public.attendance_branches b
      cross join lateral (
        select pg_catalog.date_trunc('month', v_today)::date as m_start,
               (pg_catalog.date_trunc('month', v_today) + interval '1 month' - interval '1 day')::date as m_end,
               (pg_catalog.date_trunc('month', v_today) + interval '1 month')::date as nm_start,
               (pg_catalog.date_trunc('month', v_today) + interval '2 months' - interval '1 day')::date as nm_end
      ) cal
      cross join lateral (
        select (cal.m_start + (least(b.lease_payment_day::integer, extract(day from cal.m_end)::integer) - 1))::date as due_dt
      ) this_m
      cross join lateral (
        select (cal.nm_start + (least(b.lease_payment_day::integer, extract(day from cal.nm_end)::integer) - 1))::date as due_dt
      ) next_m
     where b.lifecycle_status = 'ACTIVE'
       and b.lease_payment_day is not null
  ),
  raw_alerts as (
    -- 1. Branch Lease Expiry (BoD / Admin / Finance only — never leak lease alerts to non-finance roles)
    select 'BRANCH_LEASE_EXPIRY'::text as alert_kind,
           b.branch_id,
           b.branch_code,
           b.display_name as branch_name,
           null::uuid as asset_id,
           null::text as asset_code,
           ('HĐ thuê mặt bằng ' || b.display_name)::text as title,
           'RENT_FACILITY'::text as cost_category_code,
           b.lease_end_date as due_on,
           (b.lease_end_date - v_today)::integer as days_remaining,
           false as auto_renew,
           ('/branches/' || b.branch_id::text)::text as deep_link_path,
           abr.uids as recipient_app_user_ids
      from public.attendance_branches b
      cross join admin_bod_recipients abr
     where b.lifecycle_status = 'ACTIVE'
       and b.lease_end_date is not null
       and (b.lease_end_date - v_today)::integer = any(v_days)
    union all
    -- 2. Monthly Branch Rent Payment Due Day
    select 'BRANCH_RENT_DUE'::text as alert_kind,
           rd.branch_id,
           rd.branch_code,
           rd.display_name as branch_name,
           null::uuid as asset_id,
           null::text as asset_code,
           ('Đến hạn thanh toán tiền thuê mặt bằng ' || rd.display_name)::text as title,
           'RENT_FACILITY'::text as cost_category_code,
           rd.next_rent_due_on as due_on,
           (rd.next_rent_due_on - v_today)::integer as days_remaining,
           false as auto_renew,
           ('/branches/' || rd.branch_id::text)::text as deep_link_path,
           abr.uids as recipient_app_user_ids
      from rent_dates rd
      cross join admin_bod_recipients abr
     where (rd.next_rent_due_on - v_today)::integer = any(v_days)
    union all
    -- 3. Physical Asset Warranty Expiry
    select 'ASSET_WARRANTY_EXPIRY'::text as alert_kind,
           a.branch_id,
           b.branch_code,
           b.display_name as branch_name,
           a.asset_id,
           a.asset_code,
           ('Sắp hết bảo hành: [' || a.asset_code || '] ' || a.display_name)::text as title,
           a.cost_category_code,
           a.warranty_expires_on as due_on,
           (a.warranty_expires_on - v_today)::integer as days_remaining,
           false as auto_renew,
           ('/assets/' || a.asset_code)::text as deep_link_path,
           coalesce(
             (
               select pg_catalog.array_agg(distinct x)
                 from pg_catalog.unnest(
                   abr.uids || coalesce(
                     array(
                       select bm.app_user_id
                         from public.branch_manager_assignments bm
                        where bm.branch_id = a.branch_id
                          and bm.revoked_at is null
                          and bm.valid_from <= v_today
                          and (bm.valid_to is null or v_today <= bm.valid_to)
                     ),
                     array[]::uuid[]
                   )
                 ) as x
             ),
             array[]::uuid[]
           ) as recipient_app_user_ids
      from public.company_assets a
      join public.attendance_branches b on b.branch_id = a.branch_id
      cross join admin_bod_recipients abr
     where a.asset_class = 'PHYSICAL'
       and a.status not in ('DISPOSED', 'LOST')
       and a.warranty_expires_on is not null
       and (a.warranty_expires_on - v_today)::integer = any(v_days)
    union all
    -- 4. Intangible License / Domain / Digital Cert Expiry
    select 'INTANGIBLE_ASSET_EXPIRY'::text as alert_kind,
           a.branch_id,
           b.branch_code,
           b.display_name as branch_name,
           a.asset_id,
           a.asset_code,
           ('Sắp hết hạn bản quyền / tài sản số: [' || a.asset_code || '] ' || a.display_name)::text as title,
           a.cost_category_code,
           a.expires_on as due_on,
           (a.expires_on - v_today)::integer as days_remaining,
           a.auto_renew,
           ('/assets/' || a.asset_code)::text as deep_link_path,
           coalesce(
             (
               select pg_catalog.array_agg(distinct x)
                 from pg_catalog.unnest(
                   abr.uids || coalesce(
                     array(
                       select bm.app_user_id
                         from public.branch_manager_assignments bm
                        where bm.branch_id = a.branch_id
                          and bm.revoked_at is null
                          and bm.valid_from <= v_today
                          and (bm.valid_to is null or v_today <= bm.valid_to)
                     ),
                     array[]::uuid[]
                   )
                 ) as x
             ),
             array[]::uuid[]
           ) as recipient_app_user_ids
      from public.company_assets a
      join public.attendance_branches b on b.branch_id = a.branch_id
      cross join admin_bod_recipients abr
     where a.asset_class = 'INTANGIBLE'
       and a.status not in ('DISPOSED', 'LOST')
       and a.expires_on is not null
       and (a.expires_on - v_today)::integer = any(v_days)
  ),
  limited as (
    select ra.*
      from raw_alerts ra
     order by ra.days_remaining asc, ra.alert_kind asc, ra.branch_code asc, ra.asset_code asc nulls first
     limit v_limit
  )
  select (select pg_catalog.count(*)::integer from raw_alerts),
         coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'alert_kind', l.alert_kind,
               'branch_id', l.branch_id,
               'branch_code', l.branch_code,
               'branch_name', l.branch_name,
               'asset_id', l.asset_id,
               'asset_code', l.asset_code,
               'title', l.title,
               'cost_category_code', l.cost_category_code,
               'due_on', l.due_on::text,
               'days_remaining', l.days_remaining,
               'auto_renew', l.auto_renew,
               'deep_link_path', l.deep_link_path,
               'recipient_app_user_ids', pg_catalog.to_jsonb(l.recipient_app_user_ids)
             )
             order by l.days_remaining asc, l.alert_kind asc, l.branch_code asc, l.asset_code asc nulls first
           ),
           '[]'::jsonb
         )
    into v_total, v_items
    from limited l;

  return pg_catalog.jsonb_build_object(
    'scanned_on', v_today::text,
    'days_ahead', pg_catalog.to_jsonb(v_days),
    'total_count', coalesce(v_total, 0),
    'items', v_items
  );
end;
$function$;

revoke all on function public.branch_and_asset_scan_expirations_v1(integer[], integer)
  from public, anon, authenticated, service_role;
grant execute on function public.branch_and_asset_scan_expirations_v1(integer[], integer)
  to service_role;

-- =============================================================================
-- SECTION 5: Owner Alignment & Fail-Closed Security Postcheck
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
    'public.branch_finance__internal_vn_fold_tokens(text)',
    'public.branch_finance__internal_word_overlap_ratio(text, text)',
    'public.branch_finance__internal_request_period_month(public.approval_requests)',
    'public.branch_finance__internal_split_approval_opex_capex(jsonb, bigint)',
    'public.asset__internal_person_offboarding_guard_trg()',
    'public.branch_finance_list_overview_v1(uuid, uuid, text)',
    'public.branch_finance_get_period_pnl_v1(uuid, uuid, uuid, text)',
    'public.branch_finance_save_period_plan_v1(uuid, uuid, jsonb, uuid)',
    'public.branch_finance_create_entry_v1(uuid, uuid, jsonb, uuid)',
    'public.branch_finance_void_entry_v1(uuid, uuid, jsonb, uuid)',
    'public.branch_finance_copy_recurring_from_prev_v1(uuid, uuid, jsonb, uuid)',
    'public.approval_get_branch_spend_context_v1(uuid, uuid, uuid, text)',
    'public.asset_enforce_offboarding_guard_v1(uuid, uuid, uuid, uuid, integer, text, text)',
    'public.branch_and_asset_scan_expirations_v1(integer[], integer)'
  ];
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entry_app_users'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Migration 20261217233000 owner_align failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  if not pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET') then
    return;
  end if;

  foreach v_tbl in array array[
    'branch_period_plans',
    'branch_finance_entries',
    'branch_finance_mutation_idempotency'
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
      raise exception 'Migration 20261217233000 owner_align failed: missing function %', v_sig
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
    'branch_period_plans',
    'branch_finance_entries',
    'branch_finance_mutation_idempotency'
  ];
  v_service_rpcs text[] := array[
    'public.branch_finance_list_overview_v1(uuid, uuid, text)',
    'public.branch_finance_get_period_pnl_v1(uuid, uuid, uuid, text)',
    'public.branch_finance_save_period_plan_v1(uuid, uuid, jsonb, uuid)',
    'public.branch_finance_create_entry_v1(uuid, uuid, jsonb, uuid)',
    'public.branch_finance_void_entry_v1(uuid, uuid, jsonb, uuid)',
    'public.branch_finance_copy_recurring_from_prev_v1(uuid, uuid, jsonb, uuid)',
    'public.approval_get_branch_spend_context_v1(uuid, uuid, uuid, text)',
    'public.asset_enforce_offboarding_guard_v1(uuid, uuid, uuid, uuid, integer, text, text)',
    'public.branch_and_asset_scan_expirations_v1(integer[], integer)'
  ];
  v_internal_fns text[] := array[
    'public.branch_finance__internal_vn_fold_tokens(text)',
    'public.branch_finance__internal_word_overlap_ratio(text, text)',
    'public.branch_finance__internal_request_period_month(public.approval_requests)',
    'public.branch_finance__internal_split_approval_opex_capex(jsonb, bigint)',
    'public.asset__internal_person_offboarding_guard_trg()'
  ];
  v_tbl text;
  v_sig text;
  v_oid oid;
  v_rec record;
  v_bad_grants integer := 0;
begin
  foreach v_tbl in array v_new_tables loop
    select c.relrowsecurity, c.relforcerowsecurity, c.oid
      into v_rec
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = v_tbl;

    if not found or not coalesce(v_rec.relrowsecurity, false) or not coalesce(v_rec.relforcerowsecurity, false) then
      raise exception 'Migration 20261217233000 postcheck failed: table public.% missing ENABLE + FORCE RLS', v_tbl
        using errcode = '55000';
    end if;

    select pg_catalog.count(*)::integer
      into v_bad_grants
      from information_schema.role_table_grants g
     where g.table_schema = 'public'
       and g.table_name = v_tbl
       and g.grantee in ('PUBLIC', 'anon', 'authenticated', 'service_role', 'bot_reporting_owner', 'n8n_bi_reader');

    if v_bad_grants <> 0 then
      raise exception 'Migration 20261217233000 postcheck failed: table public.% has % unexpected grant(s)', v_tbl, v_bad_grants
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_service_rpcs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261217233000 postcheck failed: missing service RPC %', v_sig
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
      raise exception 'Migration 20261217233000 postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Migration 20261217233000 postcheck failed: RPC ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_fns loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 20261217233000 postcheck failed: missing internal helper %', v_sig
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
      raise exception 'Migration 20261217233000 postcheck failed: internal definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;

    if pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') then
      raise exception 'Migration 20261217233000 postcheck failed: internal helper % has unexpected EXECUTE grant', v_sig
        using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;
