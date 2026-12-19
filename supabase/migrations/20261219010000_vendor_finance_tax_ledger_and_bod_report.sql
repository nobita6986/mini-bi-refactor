-- =============================================================================
-- Migration #373: Vendor Finance Tax Ledger (VAT vs TNCN), Default Tax Rates,
-- Append-Only Tax Settlements (Unpaid / Paid Lifecycle), and BoD Multi-Dimension
-- Debt & Tax Backlog Reporting.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Partner Catalog Default Tax Rates (`public.vendors` & `public.collaborators`)
-- -----------------------------------------------------------------------------
alter table public.vendors
  add column if not exists default_tax_rate_bps integer not null default 0;

alter table public.vendors
  drop constraint if exists vendors_default_tax_rate_bps_check;

alter table public.vendors
  add constraint vendors_default_tax_rate_bps_check
    check (
      default_tax_rate_bps between 0 and 10000
      and (tax_type is not null or default_tax_rate_bps = 0)
    );

alter table public.collaborators
  add column if not exists default_tax_rate_bps integer not null default 0;

alter table public.collaborators
  drop constraint if exists collaborators_default_tax_rate_bps_check;

alter table public.collaborators
  add constraint collaborators_default_tax_rate_bps_check
    check (
      default_tax_rate_bps between 0 and 10000
      and (tax_type is not null or default_tax_rate_bps = 0)
    );

-- -----------------------------------------------------------------------------
-- 2. Entry Tax Snapshot & Signed Tax Delta (`public.vendor_finance_entries`)
-- -----------------------------------------------------------------------------
alter table public.vendor_finance_entries
  add column if not exists tax_rate_bps_snapshot integer not null default 0,
  add column if not exists tax_amount_minor bigint not null default 0,
  add column if not exists tax_signed_delta_minor bigint not null default 0;

alter table public.vendor_finance_entries
  drop constraint if exists vendor_finance_entries_tax_rate_bps_snapshot_check,
  drop constraint if exists vendor_finance_entries_tax_amount_minor_check,
  drop constraint if exists vendor_finance_entries_tax_signed_delta_check;

alter table public.vendor_finance_entries
  add constraint vendor_finance_entries_tax_rate_bps_snapshot_check
    check (
      tax_rate_bps_snapshot between 0 and 10000
      and (tax_type_snapshot is not null or tax_rate_bps_snapshot = 0)
    ),
  add constraint vendor_finance_entries_tax_amount_minor_check
    check (
      tax_amount_minor >= 0
      and (tax_type_snapshot is not null or tax_amount_minor = 0)
    ),
  add constraint vendor_finance_entries_tax_signed_delta_check
    check (
      (
        entry_type in ('OPENING_PAYABLE', 'DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE')
        and tax_signed_delta_minor = tax_amount_minor
      )
      or (
        entry_type = 'ADJUSTMENT_DECREASE'
        and tax_signed_delta_minor = -tax_amount_minor
      )
      or (
        entry_type in ('OPENING_ADVANCE', 'PAYMENT_RECORDED', 'ADVANCE_RECORDED', 'ADVANCE_OFFSET_RECORDED')
        and tax_amount_minor = 0
        and tax_signed_delta_minor = 0
      )
      or (
        entry_type = 'REVERSAL'
        and pg_catalog.abs(tax_signed_delta_minor) = tax_amount_minor
      )
    );

create index if not exists vendor_finance_entries_tax_obligations_idx
  on public.vendor_finance_entries (tax_type_snapshot, effective_date desc, ledger_cursor_seq desc)
  where tax_amount_minor > 0;

-- -----------------------------------------------------------------------------
-- 3. Append-Only Tax Settlement Tables (`ENABLE + FORCE RLS`, `0` Direct Grants)
-- -----------------------------------------------------------------------------
create table if not exists public.vendor_finance_tax_document_counters (
  document_year integer primary key check (document_year between 1970 and 2999),
  last_number bigint not null check (last_number >= 0)
);

alter table public.vendor_finance_tax_document_counters enable row level security;
alter table public.vendor_finance_tax_document_counters force row level security;
revoke all on table public.vendor_finance_tax_document_counters
  from public, anon, authenticated, service_role;

create table if not exists public.vendor_finance_tax_settlements (
  settlement_id uuid primary key default pg_catalog.gen_random_uuid(),
  document_no text not null unique
    check (document_no ~ '^VTAX-[0-9]{4}-[0-9]{6,}$'),
  settlement_kind text not null
    check (settlement_kind in ('SETTLE', 'REVERSAL')),
  tax_type text not null
    check (tax_type in ('VAT', 'TNCN')),
  paid_date date not null
    check (pg_catalog.date_part('year', paid_date)::integer between 1970 and 2999),
  period_id uuid null
    references public.finance_accounting_periods(period_id) on delete restrict,
  entry_count integer not null
    check (entry_count between 1 and 200),
  total_tax_amount_minor bigint not null
    check (total_tax_amount_minor > 0),
  signed_tax_settled_minor bigint not null,
  reference_document_no text null
    check (
      reference_document_no is null
      or (
        pg_catalog.length(pg_catalog.btrim(reference_document_no)) between 1 and 128
        and reference_document_no !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      )
    ),
  reason text not null
    check (
      pg_catalog.length(pg_catalog.btrim(reason)) between 1 and 4000
      and reason !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
    ),
  reverses_settlement_id uuid null unique
    references public.vendor_finance_tax_settlements(settlement_id) on delete restrict,
  created_by_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_by_display_name_snapshot text not null
    check (pg_catalog.length(pg_catalog.btrim(created_by_display_name_snapshot)) between 1 and 200),
  created_at timestamptz not null default pg_catalog.now(),
  idempotency_key uuid not null,
  request_fingerprint text not null
    check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  constraint vendor_finance_tax_settlements_sign_check check (
    (
      settlement_kind = 'SETTLE'
      and signed_tax_settled_minor = total_tax_amount_minor
      and reverses_settlement_id is null
    )
    or (
      settlement_kind = 'REVERSAL'
      and signed_tax_settled_minor = -total_tax_amount_minor
      and reverses_settlement_id is not null
    )
  )
);

create index if not exists vendor_finance_tax_settlements_paid_date_idx
  on public.vendor_finance_tax_settlements (tax_type, paid_date desc, created_at desc);

create index if not exists vendor_finance_tax_settlements_period_idx
  on public.vendor_finance_tax_settlements (period_id, paid_date desc)
  where period_id is not null;

alter table public.vendor_finance_tax_settlements enable row level security;
alter table public.vendor_finance_tax_settlements force row level security;
revoke all on table public.vendor_finance_tax_settlements
  from public, anon, authenticated, service_role;

create table if not exists public.vendor_finance_tax_settlement_items (
  settlement_id uuid not null
    references public.vendor_finance_tax_settlements(settlement_id) on delete restrict,
  entry_id uuid not null
    references public.vendor_finance_entries(entry_id) on delete restrict,
  settlement_kind text not null
    check (settlement_kind in ('SETTLE', 'REVERSAL')),
  tax_type text not null
    check (tax_type in ('VAT', 'TNCN')),
  settled_tax_amount_minor bigint not null
    check (settled_tax_amount_minor > 0),
  signed_settled_tax_minor bigint not null,
  paid_date date not null
    check (pg_catalog.date_part('year', paid_date)::integer between 1970 and 2999),
  created_at timestamptz not null default pg_catalog.now(),
  primary key (settlement_id, entry_id),
  constraint vendor_finance_tax_settlement_items_sign_check check (
    (settlement_kind = 'SETTLE' and signed_settled_tax_minor = settled_tax_amount_minor)
    or (settlement_kind = 'REVERSAL' and signed_settled_tax_minor = -settled_tax_amount_minor)
  )
);

create index if not exists vendor_finance_tax_settlement_items_entry_paid_idx
  on public.vendor_finance_tax_settlement_items (entry_id, paid_date asc, settlement_id asc);

create index if not exists vendor_finance_tax_settlement_items_paid_entry_idx
  on public.vendor_finance_tax_settlement_items (paid_date asc, entry_id asc);

alter table public.vendor_finance_tax_settlement_items enable row level security;
alter table public.vendor_finance_tax_settlement_items force row level security;
revoke all on table public.vendor_finance_tax_settlement_items
  from public, anon, authenticated, service_role;

create or replace function public.vendor_finance__internal_tax_settlement_write_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if coalesce(pg_catalog.current_setting('vendor_finance.tax_settlement_write_marker', true), '') <> 'on' then
    raise exception 'VENDOR_FINANCE_DIRECT_WRITE_FORBIDDEN'
      using errcode = '42501';
  end if;
  return new;
end;
$function$;
revoke all on function public.vendor_finance__internal_tax_settlement_write_guard()
  from public, anon, authenticated, service_role;

drop trigger if exists vendor_finance_tax_settlements_immutable on public.vendor_finance_tax_settlements;
create trigger vendor_finance_tax_settlements_immutable
  before update or delete on public.vendor_finance_tax_settlements
  for each row execute function public.vendor_finance__internal_immutable_guard();

drop trigger if exists vendor_finance_tax_settlements_write_guard on public.vendor_finance_tax_settlements;
create trigger vendor_finance_tax_settlements_write_guard
  before insert on public.vendor_finance_tax_settlements
  for each row execute function public.vendor_finance__internal_tax_settlement_write_guard();

drop trigger if exists vendor_finance_tax_settlement_items_immutable on public.vendor_finance_tax_settlement_items;
create trigger vendor_finance_tax_settlement_items_immutable
  before update or delete on public.vendor_finance_tax_settlement_items
  for each row execute function public.vendor_finance__internal_immutable_guard();

drop trigger if exists vendor_finance_tax_settlement_items_write_guard on public.vendor_finance_tax_settlement_items;
create trigger vendor_finance_tax_settlement_items_write_guard
  before insert on public.vendor_finance_tax_settlement_items
  for each row execute function public.vendor_finance__internal_tax_settlement_write_guard();

-- Extend idempotency & audit action constraints
alter table public.vendor_finance_idempotency
  drop constraint if exists vendor_finance_idempotency_action_check;

alter table public.vendor_finance_idempotency
  add constraint vendor_finance_idempotency_action_check check (
    action in (
      'APPLY_OPENING_BATCH',
      'RECORD_ENTRY',
      'RECORD_ENTRIES_BATCH',
      'REVERSE_ENTRY',
      'CREATE_RECONCILIATION',
      'RESERVE_EVIDENCE',
      'ASSIGN_PROJECT_ACCOUNTANT',
      'END_PROJECT_ACCOUNTANT',
      'SET_PROJECT_VENDOR_LINK',
      'ASSIGN_GLOBAL_ROLE',
      'END_GLOBAL_ROLE',
      'CLASSIFY_SUBLEDGER_CONTRACT_TYPE',
      'FUND_SHARED_ADVANCE',
      'RECORD_VENDOR_REFUND',
      'APPLY_SHARED_ADVANCE_OFFSET',
      'RECORD_PAYMENT_WITH_OFFSET',
      'REVERSE_SHARED_ADVANCE_MOVEMENT',
      'CREATE_ACCOUNTING_PERIOD',
      'UPDATE_ACCOUNTING_PERIOD',
      'DELETE_ACCOUNTING_PERIOD',
      'CLOSE_ACCOUNTING_PERIOD',
      'REOPEN_ACCOUNTING_PERIOD',
      'UPDATE_PARTNER_TAX_TYPE',
      'UPDATE_ENTRY_TAX',
      'SETTLE_TAX_ENTRIES',
      'REVERSE_TAX_SETTLEMENT'
    )
  );

alter table public.vendor_finance_audit_events
  drop constraint if exists vendor_finance_audit_events_action_check;

alter table public.vendor_finance_audit_events
  add constraint vendor_finance_audit_events_action_check check (
    action in (
      'OPENING_BATCH_APPLIED',
      'ENTRY_RECORDED',
      'ENTRIES_BATCH_RECORDED',
      'ENTRY_REVERSED',
      'RECONCILIATION_CREATED',
      'EVIDENCE_RESERVED',
      'EVIDENCE_FINALIZED',
      'EVIDENCE_READY',
      'EVIDENCE_FAILED',
      'EVIDENCE_EXPIRED',
      'EVIDENCE_CLEANED',
      'PROJECT_ACCOUNTANT_ASSIGNED',
      'PROJECT_ACCOUNTANT_ENDED',
      'PROJECT_VENDOR_LINK_UPDATED',
      'GLOBAL_ROLE_ASSIGNED',
      'GLOBAL_ROLE_ENDED',
      'SUBLEDGER_CONTRACT_TYPE_CLASSIFIED',
      'SHARED_ADVANCE_FUNDED',
      'VENDOR_REFUND_RECORDED',
      'SHARED_ADVANCE_OFFSET_APPLIED',
      'SHARED_ADVANCE_MOVEMENT_REVERSED',
      'ACCOUNTING_PERIOD_CREATED',
      'ACCOUNTING_PERIOD_UPDATED',
      'ACCOUNTING_PERIOD_DELETED',
      'ACCOUNTING_PERIOD_CLOSED',
      'ACCOUNTING_PERIOD_REOPENED',
      'PARTNER_TAX_TYPE_UPDATED',
      'ENTRY_TAX_UPDATED',
      'TAX_SETTLEMENT_RECORDED',
      'TAX_SETTLEMENT_REVERSED'
    )
  );

create or replace function public.vendor_finance__internal_immutable_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if tg_op = 'UPDATE'
     and coalesce(pg_catalog.current_setting('vendor_finance.classify_write_marker', true), '') = 'on'
     and tg_table_name in (
       'vendor_finance_entries',
       'vendor_finance_reconciliations',
       'vendor_finance_opening_batches'
     )
     and old.ledger_scope = 'PROJECT_ACCOUNTANT'
     and old.contract_type = 'UNCLASSIFIED'
     and new.contract_type in ('SEASONAL', 'OFFICIAL')
     and (pg_catalog.to_jsonb(new) - 'contract_type') = (pg_catalog.to_jsonb(old) - 'contract_type') then
    return new;
  elsif tg_op = 'UPDATE'
     and coalesce(pg_catalog.current_setting('vendor_finance.entry_tax_write_marker', true), '') = 'on'
     and tg_table_name = 'vendor_finance_entries'
     and old.entry_type in (
       'OPENING_PAYABLE',
       'DEBT_RECORDED',
       'PAYROLL_RECORDED',
       'ADJUSTMENT_INCREASE',
       'ADJUSTMENT_DECREASE'
     )
     and (
       pg_catalog.to_jsonb(new) - array[
         'tax_type_snapshot',
         'tax_rate_bps_snapshot',
         'tax_amount_minor',
         'tax_signed_delta_minor'
       ]
     ) = (
       pg_catalog.to_jsonb(old) - array[
         'tax_type_snapshot',
         'tax_rate_bps_snapshot',
         'tax_amount_minor',
         'tax_signed_delta_minor'
       ]
     ) then
    return new;
  end if;

  raise exception 'VENDOR_FINANCE_IMMUTABLE_RECORD: % is append-only', tg_table_name
    using errcode = '55000';
end;
$function$;
revoke all on function public.vendor_finance__internal_immutable_guard()
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. Internal Helpers (0 grants)
-- -----------------------------------------------------------------------------
create or replace function public.vendor_finance__internal_entry_integrity_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_prev_after bigint;
  v_existing_count bigint;
  v_orig public.vendor_finance_entries%rowtype;
  v_partner_id text := coalesce(new.vendor_id, new.collaborator_id);
begin
  if coalesce(pg_catalog.current_setting('vendor_finance.entry_write_marker', true), '') <> 'on' then
    raise exception 'VENDOR_FINANCE_DIRECT_WRITE_FORBIDDEN'
      using errcode = '42501';
  end if;

  if new.vendor_sequence = 1 then
    if new.balance_before_minor <> 0 then
      raise exception 'VENDOR_FINANCE_LEDGER_INVARIANT_VIOLATION: sequence 1 must start at balance 0'
        using errcode = '23514';
    end if;

    select count(*)::bigint
      into v_existing_count
      from public.vendor_finance_entries e
     where e.partner_kind = new.partner_kind
       and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
       and e.ledger_scope = new.ledger_scope
       and e.project_id is not distinct from new.project_id
       and e.responsible_accountant_user_id is not distinct from new.responsible_accountant_user_id
       and e.contract_type = new.contract_type;

    if coalesce(v_existing_count, 0) <> 0 then
      raise exception 'VENDOR_FINANCE_LEDGER_INVARIANT_VIOLATION: sub-ledger already has entries'
        using errcode = '23505';
    end if;
  else
    if new.entry_type in ('OPENING_PAYABLE', 'OPENING_ADVANCE') then
      raise exception 'VENDOR_FINANCE_VENDOR_ALREADY_INITIALIZED'
        using errcode = '23505';
    end if;

    select e.balance_after_minor
      into v_prev_after
      from public.vendor_finance_entries e
     where e.partner_kind = new.partner_kind
       and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
       and e.ledger_scope = new.ledger_scope
       and e.project_id is not distinct from new.project_id
       and e.responsible_accountant_user_id is not distinct from new.responsible_accountant_user_id
       and e.contract_type = new.contract_type
       and e.vendor_sequence = new.vendor_sequence - 1;

    if not found or v_prev_after is distinct from new.balance_before_minor then
      raise exception 'VENDOR_FINANCE_LEDGER_INVARIANT_VIOLATION: broken balance chain on partner % (%)',
        v_partner_id, new.partner_kind
        using errcode = '23514';
    end if;
  end if;

  if new.entry_type = 'REVERSAL' then
    select e.*
      into v_orig
      from public.vendor_finance_entries e
     where e.entry_id = new.reverses_entry_id;

    if not found then
      raise exception 'VENDOR_FINANCE_ENTRY_NOT_FOUND'
        using errcode = 'P0002';
    end if;

    if v_orig.partner_kind <> new.partner_kind
       or coalesce(v_orig.vendor_id, v_orig.collaborator_id) <> v_partner_id then
      raise exception 'VENDOR_FINANCE_REVERSAL_VENDOR_MISMATCH'
        using errcode = '23514';
    end if;

    if v_orig.ledger_scope <> new.ledger_scope
       or v_orig.project_id is distinct from new.project_id
       or v_orig.responsible_accountant_user_id is distinct from new.responsible_accountant_user_id
       or v_orig.contract_type <> new.contract_type then
      raise exception 'VENDOR_FINANCE_REVERSAL_SUBLEDGER_MISMATCH'
        using errcode = '23514';
    end if;

    if v_orig.entry_type = 'REVERSAL' then
      raise exception 'VENDOR_FINANCE_CANNOT_REVERSE_REVERSAL'
        using errcode = '23514';
    end if;

    if new.effective_date < v_orig.effective_date then
      raise exception 'VENDOR_FINANCE_REVERSAL_DATE_INVALID'
        using errcode = '22023';
    end if;

    if new.amount_minor <> v_orig.amount_minor
       or new.balance_delta_minor <> -v_orig.balance_delta_minor
       or new.tax_amount_minor <> v_orig.tax_amount_minor
       or new.tax_signed_delta_minor <> -v_orig.tax_signed_delta_minor then
      raise exception 'VENDOR_FINANCE_REVERSAL_DELTA_MISMATCH'
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$function$;
revoke all on function public.vendor_finance__internal_entry_integrity_guard()
  from public, anon, authenticated, service_role;

create or replace function public.vendor_finance__internal_lock_partner(
  p_partner_kind text,
  p_partner_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_kind text := public.vendor_finance__internal_normalize_partner_kind(p_partner_kind, false);
  v_id text := public.vendor_finance__internal_resolve_partner_id(p_partner_id, null);
  v_vendor public.vendors%rowtype;
  v_collab public.collaborators%rowtype;
begin
  if v_kind = 'VENDOR' then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('vfin_vendor:' || v_id, 0)
    );
    select v.*
      into v_vendor
      from public.vendors v
     where v.vendor_id = v_id
       and v.vendor_id <> '__system_vendor__'
       for update;
    if not found then
      raise exception 'VENDOR_FINANCE_VENDOR_NOT_FOUND'
        using errcode = 'P0002';
    end if;
    return pg_catalog.jsonb_build_object(
      'partner_kind', 'VENDOR',
      'partner_id', v_vendor.vendor_id,
      'display_name', v_vendor.display_name,
      'active', v_vendor.active,
      'tax_type', v_vendor.tax_type,
      'default_tax_rate_bps', v_vendor.default_tax_rate_bps
    );
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('vfin_collaborator:' || v_id, 0)
  );
  select c.*
    into v_collab
    from public.collaborators c
   where c.collaborator_id = v_id
     and c.collaborator_id <> '__system_vendor__'
     for update;
  if not found then
    raise exception 'VENDOR_FINANCE_VENDOR_NOT_FOUND'
      using errcode = 'P0002';
  end if;
  return pg_catalog.jsonb_build_object(
    'partner_kind', 'COLLABORATOR',
    'partner_id', v_collab.collaborator_id,
    'display_name', v_collab.display_name,
    'active', v_collab.active,
    'tax_type', v_collab.tax_type,
    'default_tax_rate_bps', v_collab.default_tax_rate_bps
  );
end;
$function$;
revoke all on function public.vendor_finance__internal_lock_partner(text, text)
  from public, anon, authenticated, service_role;

create or replace function public.vendor_finance__internal_next_tax_document_no(
  p_paid_date date
)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_year integer;
  v_next bigint;
begin
  if p_paid_date is null then
    raise exception 'VENDOR_FINANCE_DATE_INVALID'
      using errcode = '22023';
  end if;
  v_year := pg_catalog.date_part('year', p_paid_date)::integer;
  if v_year not between 1970 and 2999 then
    raise exception 'VENDOR_FINANCE_DATE_INVALID'
      using errcode = '22023';
  end if;

  insert into public.vendor_finance_tax_document_counters (document_year, last_number)
  values (v_year, 1)
  on conflict (document_year) do update
    set last_number = public.vendor_finance_tax_document_counters.last_number + 1
  returning last_number into v_next;

  return 'VTAX-' || v_year::text || '-' || pg_catalog.lpad(v_next::text, 6, '0');
end;
$function$;
revoke all on function public.vendor_finance__internal_next_tax_document_no(date)
  from public, anon, authenticated, service_role;

create or replace function public.vendor_finance__internal_resolve_entry_tax(
  p_entry_type text,
  p_amount_minor bigint,
  p_partner_tax_type text,
  p_partner_default_rate_bps integer,
  p_apply_tax boolean default null,
  p_tax_rate_bps integer default null,
  p_tax_amount_minor text default null
)
returns jsonb
language plpgsql
immutable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_raw_tax_amt text := nullif(pg_catalog.btrim(coalesce(p_tax_amount_minor, '')), '');
  v_is_tax_bearing boolean := p_entry_type in (
    'OPENING_PAYABLE',
    'DEBT_RECORDED',
    'PAYROLL_RECORDED',
    'ADJUSTMENT_INCREASE',
    'ADJUSTMENT_DECREASE'
  );
  v_rate_bps integer := 0;
  v_tax_amount_num numeric := 0::numeric;
  v_tax_amount bigint := 0;
  v_tax_delta bigint := 0;
begin
  if not v_is_tax_bearing then
    if coalesce(p_apply_tax, false)
       or (p_tax_rate_bps is not null and p_tax_rate_bps <> 0)
       or (v_raw_tax_amt is not null and v_raw_tax_amt <> '0') then
      raise exception 'VENDOR_FINANCE_TAX_NOT_ALLOWED_ON_ENTRY_TYPE'
        using errcode = '22023';
    end if;
    return pg_catalog.jsonb_build_object(
      'tax_rate_bps', 0,
      'tax_amount_minor', 0::bigint,
      'tax_signed_delta_minor', 0::bigint
    );
  end if;

  if p_apply_tax is false then
    return pg_catalog.jsonb_build_object(
      'tax_rate_bps', 0,
      'tax_amount_minor', 0::bigint,
      'tax_signed_delta_minor', 0::bigint
    );
  end if;

  if p_partner_tax_type is null then
    if coalesce(p_apply_tax, false)
       or (p_tax_rate_bps is not null and p_tax_rate_bps > 0)
       or (v_raw_tax_amt is not null and v_raw_tax_amt <> '0') then
      raise exception 'VENDOR_FINANCE_PARTNER_TAX_TYPE_REQUIRED'
        using errcode = '22023';
    end if;
    return pg_catalog.jsonb_build_object(
      'tax_rate_bps', 0,
      'tax_amount_minor', 0::bigint,
      'tax_signed_delta_minor', 0::bigint
    );
  end if;

  if p_tax_rate_bps is not null then
    if p_tax_rate_bps not between 0 and 10000 then
      raise exception 'VENDOR_FINANCE_TAX_RATE_INVALID'
        using errcode = '22023';
    end if;
    v_rate_bps := p_tax_rate_bps;
  else
    v_rate_bps := coalesce(p_partner_default_rate_bps, 0);
  end if;

  if v_raw_tax_amt is not null then
    if v_raw_tax_amt !~ '^(?:0|[1-9][0-9]{0,18})$' then
      raise exception 'VENDOR_FINANCE_TAX_AMOUNT_INVALID'
        using errcode = '22023';
    end if;
    v_tax_amount_num := v_raw_tax_amt::numeric;
    if v_tax_amount_num < 0::numeric
       or v_tax_amount_num > (p_amount_minor::numeric * 2::numeric)
       or v_tax_amount_num > 9223372036854775807::numeric then
      raise exception 'VENDOR_FINANCE_TAX_AMOUNT_INVALID'
        using errcode = '22023';
    end if;
    v_tax_amount := v_tax_amount_num::bigint;
  elsif v_rate_bps > 0 then
    v_tax_amount_num := pg_catalog.trunc(
      (p_amount_minor::numeric * v_rate_bps::numeric + 5000::numeric) / 10000::numeric,
      0
    );
    if v_tax_amount_num > 9223372036854775807::numeric then
      raise exception 'VENDOR_FINANCE_AMOUNT_OVERFLOW'
        using errcode = '22003';
    end if;
    v_tax_amount := v_tax_amount_num::bigint;
  else
    v_tax_amount := 0;
  end if;

  if p_entry_type = 'ADJUSTMENT_DECREASE' then
    v_tax_delta := -v_tax_amount;
  else
    v_tax_delta := v_tax_amount;
  end if;

  return pg_catalog.jsonb_build_object(
    'tax_rate_bps', v_rate_bps,
    'tax_amount_minor', v_tax_amount,
    'tax_signed_delta_minor', v_tax_delta
  );
end;
$function$;
revoke all on function public.vendor_finance__internal_resolve_entry_tax(text, bigint, text, integer, boolean, integer, text)
  from public, anon, authenticated, service_role;

create or replace function public.vendor_finance__internal_entry_projection(
  p_entry public.vendor_finance_entries,
  p_auth jsonb,
  p_fifo_info jsonb default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_reverses_doc_no text;
  v_reversed_by_id uuid;
  v_reversed_by_doc_no text;
  v_partner_active boolean := false;
  v_partner_id text := coalesce(p_entry.vendor_id, p_entry.collaborator_id);
  v_evidence jsonb;
  v_actor_id uuid;
  v_can_write boolean := false;
  v_today date := (p_auth->>'authorization_date')::date;
  v_fifo jsonb := p_fifo_info;
  v_period_code text := null;
  v_period_label text := null;
  v_period_status text := null;
  v_is_period_open boolean := false;
  v_is_reversed_as_of boolean := false;
  v_tax_settle_id uuid := null;
  v_tax_settle_doc_no text := null;
  v_tax_paid_date date := null;
  v_tax_status text := 'NONE';
begin
  if p_entry.reverses_entry_id is not null then
    select e.document_no
      into v_reverses_doc_no
      from public.vendor_finance_entries e
     where e.entry_id = p_entry.reverses_entry_id;
  end if;

  select r.entry_id, r.document_no
    into v_reversed_by_id, v_reversed_by_doc_no
    from public.vendor_finance_entries r
   where r.reverses_entry_id = p_entry.entry_id;

  if p_entry.period_id is not null then
    select p.period_code, p.label, p.status
      into v_period_code, v_period_label, v_period_status
      from public.finance_accounting_periods p
     where p.period_id = p_entry.period_id;
    v_is_period_open := (v_period_status = 'OPEN');
  else
    v_is_period_open := not exists (
      select 1
        from public.finance_accounting_periods p
       where p.status = 'CLOSED'
         and p_entry.effective_date <= p.end_date
    );
  end if;

  if p_entry.partner_kind = 'COLLABORATOR' then
    select c.active
      into v_partner_active
      from public.collaborators c
     where c.collaborator_id = p_entry.collaborator_id;
  else
    select v.active
      into v_partner_active
      from public.vendors v
     where v.vendor_id = p_entry.vendor_id;
  end if;

  v_evidence := public.vendor_finance__internal_evidence_projection(p_entry.entry_id, null);
  v_actor_id := nullif(p_auth->>'actor_app_user_id', '')::uuid;

  if v_actor_id is not null then
    v_can_write := public.vendor_finance__internal_can_actor_write_subledger(
      p_auth,
      v_actor_id,
      'record',
      p_entry.ledger_scope,
      p_entry.project_id,
      p_entry.responsible_accountant_user_id
    );
  elsif coalesce(p_auth->>'record_scope', 'NONE') = 'ALL' then
    v_can_write := true;
  end if;

  if v_fifo is null then
    v_fifo := public.vendor_finance__internal_entry_fifo_status(p_entry, v_today);
  end if;

  v_is_reversed_as_of := coalesce(
    case when v_fifo ? 'is_reversed_as_of' then (v_fifo->>'is_reversed_as_of')::boolean else null end,
    v_reversed_by_id is not null
  );

  if p_entry.entry_type in ('OPENING_PAYABLE', 'DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE')
     and p_entry.tax_amount_minor > 0
     and p_entry.tax_type_snapshot is not null
     and v_reversed_by_id is null then
    select s.settlement_id, s.document_no, s.paid_date
      into v_tax_settle_id, v_tax_settle_doc_no, v_tax_paid_date
      from public.vendor_finance_tax_settlement_items tsi
      join public.vendor_finance_tax_settlements s
        on s.settlement_id = tsi.settlement_id
     where tsi.entry_id = p_entry.entry_id
       and s.settlement_kind = 'SETTLE'
       and not exists (
         select 1
           from public.vendor_finance_tax_settlements rev
          where rev.reverses_settlement_id = s.settlement_id
       )
     order by s.created_at desc
     limit 1;

    if v_tax_settle_id is not null then
      v_tax_status := 'PAID';
    else
      v_tax_status := 'UNPAID';
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'entry_id', p_entry.entry_id,
    'partner_kind', p_entry.partner_kind,
    'partner_id', v_partner_id,
    'partner_display_name_snapshot', p_entry.vendor_display_name_snapshot,
    'vendor_id', v_partner_id,
    'vendor_display_name_snapshot', p_entry.vendor_display_name_snapshot,
    'vendor_active', coalesce(v_partner_active, false),
    'partner_active', coalesce(v_partner_active, false),
    'tax_type', p_entry.tax_type_snapshot,
    'tax_rate_bps', p_entry.tax_rate_bps_snapshot,
    'tax_amount_minor', p_entry.tax_amount_minor::text,
    'tax_signed_delta_minor', p_entry.tax_signed_delta_minor::text,
    'tax_payee_kind', case p_entry.tax_type_snapshot
      when 'VAT' then 'PARTNER_VAT'
      when 'TNCN' then 'STATE_PIT'
      else null
    end,
    'tax_settlement_status', v_tax_status,
    'tax_paid_date', case when v_tax_paid_date is null then null else v_tax_paid_date::text end,
    'tax_settlement_id', v_tax_settle_id,
    'tax_settlement_document_no', v_tax_settle_doc_no,
    'can_settle_tax', (v_can_write and v_tax_status = 'UNPAID'),
    'can_reverse_tax_settlement', (v_can_write and v_tax_status = 'PAID'),
    'can_edit_tax', (
      v_can_write
      and p_entry.ledger_scope = 'PROJECT_ACCOUNTANT'
      and p_entry.entry_type in (
        'OPENING_PAYABLE',
        'DEBT_RECORDED',
        'PAYROLL_RECORDED',
        'ADJUSTMENT_INCREASE',
        'ADJUSTMENT_DECREASE'
      )
      and v_reversed_by_id is null
      and v_tax_settle_id is null
      and v_is_period_open
    ),
    'period_id', p_entry.period_id,
    'period_code', v_period_code,
    'period_label', v_period_label,
    'due_date', case when p_entry.due_date is null then null else p_entry.due_date::text end,
    'reference_document_no', p_entry.reference_document_no,
    'remaining_payable_minor', v_fifo->>'remaining_payable_minor',
    'due_status', v_fifo->>'due_status',
    'overdue_days', case when v_fifo->'overdue_days' is null or v_fifo->'overdue_days' = 'null'::jsonb then null else (v_fifo->>'overdue_days')::integer end
  ) || pg_catalog.jsonb_build_object(
    'ledger_scope', p_entry.ledger_scope,
    'project_id', p_entry.project_id,
    'project_display_name_snapshot', p_entry.project_display_name_snapshot,
    'accountant_ref', p_entry.responsible_accountant_user_id,
    'responsible_accountant_display_name', p_entry.responsible_accountant_display_name_snapshot,
    'contract_type', p_entry.contract_type,
    'vendor_sequence', p_entry.vendor_sequence,
    'cursor_sequence', p_entry.ledger_cursor_seq,
    'document_no', p_entry.document_no,
    'document_kind', public.vendor_finance__internal_document_kind(p_entry.entry_type),
    'document_title_vi', public.vendor_finance__internal_document_title_vi(p_entry.entry_type, p_entry.partner_kind),
    'entry_type', p_entry.entry_type,
    'amount_minor', p_entry.amount_minor::text,
    'balance_before_minor', p_entry.balance_before_minor::text,
    'balance_delta_minor', p_entry.balance_delta_minor::text,
    'balance_after_minor', p_entry.balance_after_minor::text,
    'effective_date', p_entry.effective_date::text,
    'reason', p_entry.reason,
    'opening_batch_id', p_entry.opening_batch_id,
    'reverses_entry_id', p_entry.reverses_entry_id,
    'reverses_document_no', v_reverses_doc_no,
    'reversed_by_entry_id', v_reversed_by_id,
    'reversed_by_document_no', v_reversed_by_doc_no,
    'is_reversed_as_of', v_is_reversed_as_of,
    'can_reverse', (
      v_can_write
      and p_entry.entry_type <> 'REVERSAL'
      and v_reversed_by_id is null
      and v_tax_settle_id is null
    ),
    'can_attach_evidence', (
      v_can_write
      and v_evidence is null
    ),
    'evidence', v_evidence,
    'created_by_display_name', p_entry.created_by_display_name_snapshot,
    'created_at', pg_catalog.to_jsonb(p_entry.created_at),
    'internal_disclaimer', public.vendor_finance__internal_disclaimer_vi()
  );
end;
$function$;
revoke all on function public.vendor_finance__internal_entry_projection(public.vendor_finance_entries, jsonb, jsonb)
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. Partner Tax Configuration & Entry Mutation RPCs
-- -----------------------------------------------------------------------------
drop function if exists public.vendor_finance_update_partner_tax_type(
  uuid, uuid, text, text, text, text, uuid, text
);

create function public.vendor_finance_update_partner_tax_type(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_partner_kind text,
  p_partner_id text,
  p_tax_type text,
  p_reason text default null,
  p_idempotency_key uuid default null,
  p_request_fingerprint text default null,
  p_default_tax_rate_bps integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_authority_source text;
  v_existing_idem public.vendor_finance_idempotency%rowtype;
  v_partner_kind text;
  v_partner_id text;
  v_tax_type text;
  v_reason text := null;
  v_partner jsonb;
  v_partner_name text;
  v_partner_active boolean;
  v_prev_tax_type text;
  v_prev_rate_bps integer := 0;
  v_rate_bps integer := 0;
  v_changed boolean;
  v_base_payload jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'record');
  if not (
    coalesce(v_auth->>'visibility_scope', 'NONE') = 'ALL'
    and coalesce(v_auth->>'record_scope', 'NONE') = 'ALL'
  ) then
    raise exception 'VENDOR_FINANCE_ADMIN_DENIED'
      using errcode = '42501';
  end if;

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'VENDOR_FINANCE_IDEMPOTENCY_INVALID'
      using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('vfin_idem:' || p_app_user_id::text || ':' || p_idempotency_key::text, 0)
  );

  select i.*
    into v_existing_idem
    from public.vendor_finance_idempotency i
   where i.actor_user_id = p_app_user_id
     and i.idempotency_key = p_idempotency_key;

  if found then
    if v_existing_idem.action <> 'UPDATE_PARTNER_TAX_TYPE'
       or v_existing_idem.request_fingerprint <> p_request_fingerprint then
      raise exception 'VENDOR_FINANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;
    return v_existing_idem.result_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  v_partner_kind := public.vendor_finance__internal_normalize_partner_kind(p_partner_kind, false);
  v_partner_id := public.vendor_finance__internal_resolve_partner_id(p_partner_id, null);
  v_tax_type := public.vendor_finance__internal_normalize_tax_type(p_tax_type);

  if p_default_tax_rate_bps is not null then
    if p_default_tax_rate_bps not between 0 and 10000
       or (v_tax_type is null and p_default_tax_rate_bps <> 0) then
      raise exception 'VENDOR_FINANCE_TAX_RATE_INVALID'
        using errcode = '22023';
    end if;
  end if;

  if p_reason is not null then
    v_reason := nullif(pg_catalog.btrim(p_reason), '');
    if v_reason is not null and (
      pg_catalog.length(v_reason) > 500
      or v_reason ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
    ) then
      raise exception 'VENDOR_FINANCE_REASON_INVALID'
        using errcode = '22023';
    end if;
  end if;

  -- Canonical Lock DAG: [4]+[5] actor -> [6] partner
  v_auth := public.vendor_finance__internal_lock_actor_and_assert_authority(
    p_auth_subject,
    p_app_user_id,
    'record',
    array[]::uuid[]
  );
  if not (
    coalesce(v_auth->>'visibility_scope', 'NONE') = 'ALL'
    and coalesce(v_auth->>'record_scope', 'NONE') = 'ALL'
  ) then
    raise exception 'VENDOR_FINANCE_ADMIN_DENIED'
      using errcode = '42501';
  end if;
  v_authority_source := v_auth->>'authority_source';

  v_partner := public.vendor_finance__internal_lock_partner(v_partner_kind, v_partner_id);
  v_partner_name := v_partner->>'display_name';
  v_partner_active := coalesce((v_partner->>'active')::boolean, false);
  v_prev_tax_type := v_partner->>'tax_type';
  v_prev_rate_bps := coalesce((v_partner->>'default_tax_rate_bps')::integer, 0);

  if v_tax_type is null then
    v_rate_bps := 0;
  elsif p_default_tax_rate_bps is not null then
    v_rate_bps := p_default_tax_rate_bps;
  elsif v_prev_tax_type is not distinct from v_tax_type then
    v_rate_bps := v_prev_rate_bps;
  else
    v_rate_bps := 0;
  end if;

  v_changed := (v_prev_tax_type is distinct from v_tax_type)
               or (v_prev_rate_bps is distinct from v_rate_bps);

  if v_changed then
    if v_partner_kind = 'VENDOR' then
      update public.vendors
         set tax_type = v_tax_type,
             default_tax_rate_bps = v_rate_bps,
             version = version + 1
       where vendor_id = v_partner_id;
    else
      update public.collaborators
         set tax_type = v_tax_type,
             default_tax_rate_bps = v_rate_bps,
             version = version + 1
       where collaborator_id = v_partner_id;
    end if;

    insert into public.vendor_finance_audit_events (
      partner_kind,
      vendor_id,
      collaborator_id,
      actor_user_id,
      authority_source,
      action,
      reason,
      metadata,
      idempotency_key
    ) values (
      v_partner_kind,
      case when v_partner_kind = 'VENDOR' then v_partner_id else null end,
      case when v_partner_kind = 'COLLABORATOR' then v_partner_id else null end,
      p_app_user_id,
      v_authority_source,
      'PARTNER_TAX_TYPE_UPDATED',
      v_reason,
      pg_catalog.jsonb_build_object(
        'partner_kind', v_partner_kind,
        'partner_id', v_partner_id,
        'previous_tax_type', v_prev_tax_type,
        'tax_type', v_tax_type,
        'previous_default_tax_rate_bps', v_prev_rate_bps,
        'default_tax_rate_bps', v_rate_bps
      ),
      p_idempotency_key
    );
  end if;

  v_base_payload := pg_catalog.jsonb_build_object(
    'authorization_date', v_auth->>'authorization_date',
    'partner_kind', v_partner_kind,
    'partner_id', v_partner_id,
    'vendor_id', v_partner_id,
    'display_name', v_partner_name,
    'active', v_partner_active,
    'previous_tax_type', v_prev_tax_type,
    'tax_type', v_tax_type,
    'previous_default_tax_rate_bps', v_prev_rate_bps,
    'default_tax_rate_bps', v_rate_bps,
    'changed', v_changed
  );

  insert into public.vendor_finance_idempotency (
    actor_user_id,
    idempotency_key,
    action,
    request_fingerprint,
    result_payload
  ) values (
    p_app_user_id,
    p_idempotency_key,
    'UPDATE_PARTNER_TAX_TYPE',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;
revoke all on function public.vendor_finance_update_partner_tax_type(uuid, uuid, text, text, text, text, uuid, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_update_partner_tax_type(uuid, uuid, text, text, text, text, uuid, text, integer)
  to service_role;

drop function if exists public.vendor_finance_record_entry(
  uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, date, text, uuid
);

create function public.vendor_finance_record_entry(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_vendor_id text,
  p_project_id text,
  p_contract_type text,
  p_entry_type text,
  p_amount_minor text,
  p_effective_date date,
  p_reason text,
  p_idempotency_key uuid,
  p_request_fingerprint text,
  p_partner_kind text default 'VENDOR',
  p_partner_id text default null,
  p_due_date date default null,
  p_reference_document_no text default null,
  p_period_id uuid default null,
  p_apply_tax boolean default null,
  p_tax_rate_bps integer default null,
  p_tax_amount_minor text default null,
  p_settle_tax_immediately boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_today date;
  v_record_scope text;
  v_authority_source text;
  v_existing_idem public.vendor_finance_idempotency%rowtype;
  v_project public.direct_entry_projects%rowtype;
  v_pa_candidate_id uuid := null;
  v_partner_kind text := public.vendor_finance__internal_normalize_partner_kind(p_partner_kind, false);
  v_partner_id text := public.vendor_finance__internal_resolve_partner_id(p_partner_id, p_vendor_id);
  v_partner jsonb;
  v_partner_name text;
  v_partner_active boolean;
  v_partner_tax_type text;
  v_partner_default_rate_bps integer := 0;
  v_proj_acct jsonb;
  v_active_acct_id uuid;
  v_active_acct_name text;
  v_has_entries boolean;
  v_period_id uuid;
  v_amount bigint;
  v_delta bigint;
  v_tax_info jsonb;
  v_tax_rate_bps integer := 0;
  v_tax_amount bigint := 0;
  v_tax_delta bigint := 0;
  v_tax_doc_no text := null;
  v_tax_settle_id uuid := null;
  v_reason text;
  v_ref_doc_no text := nullif(pg_catalog.btrim(coalesce(p_reference_document_no, '')), '');
  v_actor_name text;
  v_prev_seq bigint;
  v_prev_balance bigint;
  v_next_seq bigint;
  v_after_balance bigint;
  v_doc_no text;
  v_inserted public.vendor_finance_entries%rowtype;
  v_base_payload jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'record');
  v_today := (v_auth->>'authorization_date')::date;

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'VENDOR_FINANCE_IDEMPOTENCY_INVALID'
      using errcode = '22023';
  end if;

  -- Lock DAG [0]: shared global accounting period lock BEFORE any other locks
  perform pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('finance_accounting_periods_global')::bigint
  );

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('vfin_idem:' || p_app_user_id::text || ':' || p_idempotency_key::text, 0)
  );

  select i.*
    into v_existing_idem
    from public.vendor_finance_idempotency i
   where i.actor_user_id = p_app_user_id
     and i.idempotency_key = p_idempotency_key;

  if found then
    if v_existing_idem.action <> 'RECORD_ENTRY'
       or v_existing_idem.request_fingerprint <> p_request_fingerprint then
      raise exception 'VENDOR_FINANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;
    return v_existing_idem.result_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if p_contract_type is null or p_contract_type not in ('SEASONAL', 'OFFICIAL') then
    raise exception 'VENDOR_FINANCE_CONTRACT_TYPE_INVALID'
      using errcode = '22023';
  end if;

  if p_entry_type is null or p_entry_type not in (
    'DEBT_RECORDED',
    'PAYROLL_RECORDED',
    'PAYMENT_RECORDED',
    'ADVANCE_RECORDED',
    'ADJUSTMENT_INCREASE',
    'ADJUSTMENT_DECREASE'
  ) then
    raise exception 'VENDOR_FINANCE_ENTRY_TYPE_INVALID'
      using errcode = '22023';
  end if;

  if p_entry_type = 'ADVANCE_RECORDED' then
    raise exception 'VENDOR_FINANCE_RECORD_DENIED'
      using errcode = '42501';
  end if;

  if p_effective_date is null
     or pg_catalog.date_part('year', p_effective_date)::integer not between 1970 and 2999 then
    raise exception 'VENDOR_FINANCE_DATE_INVALID'
      using errcode = '22023';
  end if;

  if p_due_date is not null then
    if p_entry_type not in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE') then
      raise exception 'VENDOR_FINANCE_DUE_DATE_NOT_ALLOWED'
        using errcode = '22023';
    end if;
    if pg_catalog.date_part('year', p_due_date)::integer not between 1970 and 2999
       or p_due_date < p_effective_date then
      raise exception 'VENDOR_FINANCE_DATE_INVALID'
        using errcode = '22023';
    end if;
  end if;

  if v_ref_doc_no is not null and (
    pg_catalog.length(v_ref_doc_no) > 128
    or v_ref_doc_no ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
  ) then
    raise exception 'VENDOR_FINANCE_REFERENCE_DOC_INVALID'
      using errcode = '22023';
  end if;

  v_period_id := public.vendor_finance__internal_assert_target_period_open(p_period_id, p_effective_date);

  v_amount := public.vendor_finance__internal_parse_positive_minor(p_amount_minor);
  v_reason := public.vendor_finance__internal_validate_reason(p_reason);

  -- Canonical DAG: [2]+[3] project -> [4]+[5] actor (+ active PA) -> [6] partner
  v_project := public.vendor_finance__internal_lock_project(p_project_id);

  select pa.accountant_user_id
    into v_pa_candidate_id
    from public.vendor_finance_project_accountants pa
   where pa.project_id = v_project.project_id
     and pa.valid_from <= v_today
     and (pa.valid_to is null or pa.valid_to > v_today)
     and (pa.valid_to is null or pa.valid_to > pa.valid_from)
   order by pa.valid_from desc, pa.version desc
   limit 1;

  v_auth := public.vendor_finance__internal_lock_actor_and_assert_authority(
    p_auth_subject,
    p_app_user_id,
    'record',
    array[v_pa_candidate_id]
  );
  v_today := (v_auth->>'authorization_date')::date;
  v_record_scope := coalesce(v_auth->>'record_scope', 'NONE');
  v_authority_source := v_auth->>'authority_source';
  v_actor_name := public.vendor_finance__internal_actor_display_name(p_app_user_id);

  v_partner := public.vendor_finance__internal_lock_partner(v_partner_kind, v_partner_id);
  v_partner_name := v_partner->>'display_name';
  v_partner_active := coalesce((v_partner->>'active')::boolean, false);
  v_partner_tax_type := v_partner->>'tax_type';
  v_partner_default_rate_bps := coalesce((v_partner->>'default_tax_rate_bps')::integer, 0);

  v_tax_info := public.vendor_finance__internal_resolve_entry_tax(
    p_entry_type,
    v_amount,
    v_partner_tax_type,
    v_partner_default_rate_bps,
    p_apply_tax,
    p_tax_rate_bps,
    p_tax_amount_minor
  );
  v_tax_rate_bps := (v_tax_info->>'tax_rate_bps')::integer;
  v_tax_amount := (v_tax_info->>'tax_amount_minor')::bigint;
  v_tax_delta := (v_tax_info->>'tax_signed_delta_minor')::bigint;

  if coalesce(p_settle_tax_immediately, false) then
    if p_entry_type not in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE')
       or v_partner_tax_type is null
       or v_tax_amount <= 0 then
      raise exception 'VENDOR_FINANCE_IMMEDIATE_TAX_SETTLE_INVALID'
        using errcode = '22023';
    end if;
  end if;

  v_proj_acct := public.vendor_finance__internal_resolve_active_project_accountant(v_project.project_id, v_today);

  if not coalesce((v_proj_acct->>'has_assignment')::boolean, false) then
    if v_record_scope = 'ASSIGNED_PROJECTS' then
      raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
        using errcode = '42501';
    end if;
    raise exception 'VENDOR_FINANCE_PROJECT_UNASSIGNED'
      using errcode = '40900';
  end if;

  v_active_acct_id := (v_proj_acct->>'accountant_user_id')::uuid;
  v_active_acct_name := v_proj_acct->>'accountant_display_name';

  if v_record_scope = 'ASSIGNED_PROJECTS' and v_active_acct_id <> p_app_user_id then
    raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  if not coalesce((v_proj_acct->>'accountant_active')::boolean, false) then
    raise exception 'VENDOR_FINANCE_PROJECT_ACCOUNTANT_INACTIVE'
      using errcode = '40900';
  end if;

  if not v_partner_active or not v_project.active then
    select exists (
             select 1
               from public.vendor_finance_entries e
              where e.partner_kind = v_partner_kind
                and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
                and e.ledger_scope = 'PROJECT_ACCOUNTANT'
                and e.project_id = v_project.project_id
                and e.responsible_accountant_user_id = v_active_acct_id
                and e.contract_type = p_contract_type
           )
      into v_has_entries;

    if not v_has_entries then
      if not v_project.active then
        raise exception 'VENDOR_FINANCE_PROJECT_INACTIVE'
          using errcode = '42200';
      end if;
      raise exception 'VENDOR_FINANCE_VENDOR_INACTIVE_ENTRY_FORBIDDEN'
        using errcode = '23514';
    end if;

    if p_entry_type not in ('PAYMENT_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE') then
      if not v_project.active then
        raise exception 'VENDOR_FINANCE_PROJECT_INACTIVE'
          using errcode = '42200';
      end if;
      raise exception 'VENDOR_FINANCE_VENDOR_INACTIVE_ENTRY_FORBIDDEN'
        using errcode = '23514';
    end if;
  end if;

  if p_entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE') then
    v_delta := v_amount;
  else
    v_delta := -v_amount;
  end if;

  select e.vendor_sequence, e.balance_after_minor
    into v_prev_seq, v_prev_balance
    from public.vendor_finance_entries e
   where e.partner_kind = v_partner_kind
     and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
     and e.ledger_scope = 'PROJECT_ACCOUNTANT'
     and e.project_id = v_project.project_id
     and e.responsible_accountant_user_id = v_active_acct_id
     and e.contract_type = p_contract_type
   order by e.vendor_sequence desc
   limit 1;

  if not found then
    v_prev_seq := 0;
    v_prev_balance := 0;
  end if;

  if p_entry_type = 'PAYMENT_RECORDED'
     and (v_prev_balance <= 0 or v_amount > v_prev_balance) then
    raise exception 'VENDOR_FINANCE_INSUFFICIENT_SUBLEDGER_PAYABLE'
      using errcode = '23514';
  end if;

  v_next_seq := v_prev_seq + 1;
  v_after_balance := public.vendor_finance__internal_checked_add_minor(v_prev_balance, v_delta);
  v_doc_no := public.vendor_finance__internal_next_document_no(p_effective_date);

  perform pg_catalog.set_config('vendor_finance.entry_write_marker', 'on', true);

  insert into public.vendor_finance_entries (
    partner_kind,
    vendor_id,
    collaborator_id,
    tax_type_snapshot,
    tax_rate_bps_snapshot,
    tax_amount_minor,
    tax_signed_delta_minor,
    period_id,
    due_date,
    reference_document_no,
    ledger_scope,
    project_id,
    project_display_name_snapshot,
    responsible_accountant_user_id,
    responsible_accountant_display_name_snapshot,
    contract_type,
    vendor_sequence,
    entry_type,
    amount_minor,
    balance_delta_minor,
    balance_before_minor,
    balance_after_minor,
    effective_date,
    reason,
    document_no,
    vendor_display_name_snapshot,
    opening_batch_id,
    reverses_entry_id,
    created_by_user_id,
    created_by_display_name_snapshot,
    idempotency_key,
    request_fingerprint
  ) values (
    v_partner_kind,
    case when v_partner_kind = 'VENDOR' then v_partner_id else null end,
    case when v_partner_kind = 'COLLABORATOR' then v_partner_id else null end,
    v_partner_tax_type,
    v_tax_rate_bps,
    v_tax_amount,
    v_tax_delta,
    v_period_id,
    p_due_date,
    v_ref_doc_no,
    'PROJECT_ACCOUNTANT',
    v_project.project_id,
    v_project.display_name,
    v_active_acct_id,
    v_active_acct_name,
    p_contract_type,
    v_next_seq,
    p_entry_type,
    v_amount,
    v_delta,
    v_prev_balance,
    v_after_balance,
    p_effective_date,
    v_reason,
    v_doc_no,
    v_partner_name,
    null,
    null,
    p_app_user_id,
    v_actor_name,
    p_idempotency_key,
    p_request_fingerprint
  )
  returning * into v_inserted;

  insert into public.vendor_finance_audit_events (
    partner_kind,
    vendor_id,
    collaborator_id,
    project_id,
    period_id,
    entry_id,
    actor_user_id,
    authority_source,
    action,
    reason,
    metadata,
    idempotency_key
  ) values (
    v_partner_kind,
    case when v_partner_kind = 'VENDOR' then v_partner_id else null end,
    case when v_partner_kind = 'COLLABORATOR' then v_partner_id else null end,
    v_project.project_id,
    v_inserted.period_id,
    v_inserted.entry_id,
    p_app_user_id,
    v_authority_source,
    'ENTRY_RECORDED',
    v_reason,
    pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'document_no', v_inserted.document_no,
      'project_id', v_inserted.project_id,
      'period_id', v_inserted.period_id,
      'responsible_accountant_user_id', v_inserted.responsible_accountant_user_id,
      'contract_type', v_inserted.contract_type,
      'entry_type', v_inserted.entry_type,
      'tax_type_snapshot', v_inserted.tax_type_snapshot,
      'tax_rate_bps_snapshot', v_inserted.tax_rate_bps_snapshot,
      'tax_amount_minor', v_inserted.tax_amount_minor::text,
      'tax_signed_delta_minor', v_inserted.tax_signed_delta_minor::text,
      'due_date', case when v_inserted.due_date is null then null else v_inserted.due_date::text end,
      'reference_document_no', v_inserted.reference_document_no,
      'amount_minor', v_inserted.amount_minor::text,
      'balance_before_minor', v_inserted.balance_before_minor::text,
      'balance_delta_minor', v_inserted.balance_delta_minor::text,
      'balance_after_minor', v_inserted.balance_after_minor::text,
      'effective_date', v_inserted.effective_date::text
    ),
    p_idempotency_key
  );

  if coalesce(p_settle_tax_immediately, false) and v_tax_amount > 0 then
    v_tax_doc_no := public.vendor_finance__internal_next_tax_document_no(p_effective_date);
    perform pg_catalog.set_config('vendor_finance.tax_settlement_write_marker', 'on', true);

    insert into public.vendor_finance_tax_settlements (
      document_no,
      settlement_kind,
      tax_type,
      paid_date,
      period_id,
      entry_count,
      total_tax_amount_minor,
      signed_tax_settled_minor,
      reference_document_no,
      reason,
      reverses_settlement_id,
      created_by_user_id,
      created_by_display_name_snapshot,
      idempotency_key,
      request_fingerprint
    ) values (
      v_tax_doc_no,
      'SETTLE',
      v_partner_tax_type,
      p_effective_date,
      v_period_id,
      1,
      v_tax_amount,
      v_tax_amount,
      v_ref_doc_no,
      v_reason,
      null,
      p_app_user_id,
      v_actor_name,
      p_idempotency_key,
      p_request_fingerprint
    )
    returning settlement_id into v_tax_settle_id;

    insert into public.vendor_finance_tax_settlement_items (
      settlement_id,
      entry_id,
      settlement_kind,
      tax_type,
      settled_tax_amount_minor,
      signed_settled_tax_minor,
      paid_date
    ) values (
      v_tax_settle_id,
      v_inserted.entry_id,
      'SETTLE',
      v_partner_tax_type,
      v_tax_amount,
      v_tax_amount,
      p_effective_date
    );

    insert into public.vendor_finance_audit_events (
      partner_kind,
      vendor_id,
      collaborator_id,
      project_id,
      period_id,
      entry_id,
      actor_user_id,
      authority_source,
      action,
      reason,
      metadata,
      idempotency_key
    ) values (
      v_partner_kind,
      case when v_partner_kind = 'VENDOR' then v_partner_id else null end,
      case when v_partner_kind = 'COLLABORATOR' then v_partner_id else null end,
      v_project.project_id,
      v_inserted.period_id,
      v_inserted.entry_id,
      p_app_user_id,
      v_authority_source,
      'TAX_SETTLEMENT_RECORDED',
      v_reason,
      pg_catalog.jsonb_build_object(
        'settlement_id', v_tax_settle_id,
        'document_no', v_tax_doc_no,
        'tax_type', v_partner_tax_type,
        'paid_date', p_effective_date::text,
        'total_tax_amount_minor', v_tax_amount::text,
        'entry_ids', pg_catalog.jsonb_build_array(v_inserted.entry_id::text),
        'immediate', true
      ),
      p_idempotency_key
    );
  end if;

  v_base_payload := pg_catalog.jsonb_build_object(
    'entry', public.vendor_finance__internal_entry_projection(v_inserted, v_auth)
  );

  insert into public.vendor_finance_idempotency (
    actor_user_id,
    idempotency_key,
    action,
    request_fingerprint,
    result_payload
  ) values (
    p_app_user_id,
    p_idempotency_key,
    'RECORD_ENTRY',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;
revoke all on function public.vendor_finance_record_entry(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, date, text, uuid, boolean, integer, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_record_entry(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, date, text, uuid, boolean, integer, text, boolean)
  to service_role;

create or replace function public.vendor_finance_update_entry_tax_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid,
  p_apply_tax boolean,
  p_tax_rate_bps integer default null,
  p_tax_amount_minor text default null,
  p_settle_tax_immediately boolean default false,
  p_reason text default null,
  p_idempotency_key uuid default null,
  p_request_fingerprint text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_today date;
  v_authority_source text;
  v_actor_name text;
  v_reason text;
  v_existing_idem public.vendor_finance_idempotency%rowtype;
  v_entry public.vendor_finance_entries%rowtype;
  v_updated public.vendor_finance_entries%rowtype;
  v_project public.direct_entry_projects%rowtype;
  v_pa_candidate_id uuid := null;
  v_pa_candidate_ids uuid[] := array[]::uuid[];
  v_partner_id text;
  v_partner_info jsonb;
  v_partner_tax_type text;
  v_partner_default_rate_bps integer;
  v_effective_tax_type text;
  v_tax_info jsonb;
  v_tax_rate_bps integer;
  v_tax_amount bigint;
  v_tax_delta bigint;
  v_tax_doc_no text;
  v_tax_settle_id uuid;
  v_base_payload jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'record');
  v_today := (v_auth->>'authorization_date')::date;

  if p_entry_id is null then
    raise exception 'VENDOR_FINANCE_ENTRY_INVALID'
      using errcode = '22023';
  end if;

  if p_apply_tax is null then
    raise exception 'VENDOR_FINANCE_PAYLOAD_INVALID'
      using errcode = '22023';
  end if;

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'VENDOR_FINANCE_IDEMPOTENCY_INVALID'
      using errcode = '22023';
  end if;

  v_reason := public.vendor_finance__internal_validate_reason(p_reason);

  -- Lock DAG [0]: shared global accounting period lock
  perform pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('finance_accounting_periods_global')::bigint
  );

  -- Lock DAG [1]: idempotency lock
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('vfin_idem:' || p_app_user_id::text || ':' || p_idempotency_key::text, 0)
  );

  select i.*
    into v_existing_idem
    from public.vendor_finance_idempotency i
   where i.actor_user_id = p_app_user_id
     and i.idempotency_key = p_idempotency_key;

  if found then
    if v_existing_idem.action <> 'UPDATE_ENTRY_TAX'
       or v_existing_idem.request_fingerprint <> p_request_fingerprint then
      raise exception 'VENDOR_FINANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;
    return v_existing_idem.result_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  select e.*
    into v_entry
    from public.vendor_finance_entries e
   where e.entry_id = p_entry_id;

  if not found then
    raise exception 'VENDOR_FINANCE_ENTRY_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  if v_entry.ledger_scope <> 'PROJECT_ACCOUNTANT' or v_entry.project_id is null then
    raise exception 'VENDOR_FINANCE_RECORD_DENIED'
      using errcode = '42501';
  end if;

  -- Lock DAG [2]+[3]: project lock
  v_project := public.vendor_finance__internal_lock_project(v_entry.project_id);

  select pa.accountant_user_id
    into v_pa_candidate_id
    from public.vendor_finance_project_accountants pa
   where pa.project_id = v_project.project_id
     and pa.valid_from <= v_today
     and (pa.valid_to is null or pa.valid_to > v_today)
     and (pa.valid_to is null or pa.valid_to > pa.valid_from)
   order by pa.valid_from desc, pa.version desc
   limit 1;

  if v_pa_candidate_id is not null then
    v_pa_candidate_ids := pg_catalog.array_append(v_pa_candidate_ids, v_pa_candidate_id);
  end if;
  if v_entry.responsible_accountant_user_id is not null then
    v_pa_candidate_ids := pg_catalog.array_append(v_pa_candidate_ids, v_entry.responsible_accountant_user_id);
  end if;

  -- Lock DAG [4]+[5]: actor & accountant users
  v_auth := public.vendor_finance__internal_lock_actor_and_assert_authority(
    p_auth_subject,
    p_app_user_id,
    'record',
    v_pa_candidate_ids
  );
  v_today := (v_auth->>'authorization_date')::date;
  v_authority_source := v_auth->>'authority_source';
  v_actor_name := public.vendor_finance__internal_actor_display_name(p_app_user_id);

  if not public.vendor_finance__internal_can_actor_write_subledger(
    v_auth,
    p_app_user_id,
    'record',
    v_entry.ledger_scope,
    v_entry.project_id,
    v_entry.responsible_accountant_user_id
  ) then
    raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  -- Lock DAG [6]: partner lock
  v_partner_id := coalesce(v_entry.vendor_id, v_entry.collaborator_id);
  v_partner_info := public.vendor_finance__internal_lock_partner(v_entry.partner_kind, v_partner_id);
  v_partner_tax_type := v_partner_info->>'tax_type';
  v_partner_default_rate_bps := coalesce((v_partner_info->>'default_tax_rate_bps')::integer, 0);

  -- Lock DAG [7]: entry tax lock (shared ordering with reverse_entry to block settle vs edit races)
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('vfin_tax_entry:' || p_entry_id::text, 0)
  );

  -- Re-read entry under partner, project & entry-tax locks
  select e.*
    into v_entry
    from public.vendor_finance_entries e
   where e.entry_id = p_entry_id;

  if v_entry.entry_type not in (
    'OPENING_PAYABLE',
    'DEBT_RECORDED',
    'PAYROLL_RECORDED',
    'ADJUSTMENT_INCREASE',
    'ADJUSTMENT_DECREASE'
  ) then
    raise exception 'VENDOR_FINANCE_TAX_NOT_ALLOWED_ON_ENTRY_TYPE'
      using errcode = '22023';
  end if;

  if exists (
    select 1
      from public.vendor_finance_entries rev
     where rev.reverses_entry_id = v_entry.entry_id
  ) then
    raise exception 'VENDOR_FINANCE_ENTRY_ALREADY_REVERSED'
      using errcode = '40900';
  end if;

  if exists (
    select 1
      from public.vendor_finance_tax_settlement_items tsi
      join public.vendor_finance_tax_settlements s
        on s.settlement_id = tsi.settlement_id
     where tsi.entry_id = v_entry.entry_id
       and s.settlement_kind = 'SETTLE'
       and not exists (
         select 1
           from public.vendor_finance_tax_settlements rev
          where rev.reverses_settlement_id = s.settlement_id
       )
  ) then
    raise exception 'VENDOR_FINANCE_ENTRY_TAX_ALREADY_SETTLED'
      using errcode = '40900';
  end if;

  -- Enforce Owner Rule #4: entry MUST still be in an OPEN accounting period!
  perform public.vendor_finance__internal_assert_target_period_open(
    v_entry.period_id,
    v_entry.effective_date
  );

  v_effective_tax_type := coalesce(v_entry.tax_type_snapshot, v_partner_tax_type);

  v_tax_info := public.vendor_finance__internal_resolve_entry_tax(
    v_entry.entry_type,
    v_entry.amount_minor,
    v_effective_tax_type,
    v_partner_default_rate_bps,
    p_apply_tax,
    p_tax_rate_bps,
    p_tax_amount_minor
  );
  v_tax_rate_bps := (v_tax_info->>'tax_rate_bps')::integer;
  v_tax_amount := (v_tax_info->>'tax_amount_minor')::bigint;
  v_tax_delta := (v_tax_info->>'tax_signed_delta_minor')::bigint;

  if coalesce(p_settle_tax_immediately, false) and (
    v_entry.entry_type not in ('OPENING_PAYABLE', 'DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE')
    or v_effective_tax_type is null
    or v_tax_amount <= 0
  ) then
    raise exception 'VENDOR_FINANCE_IMMEDIATE_TAX_SETTLE_INVALID'
      using errcode = '22023';
  end if;

  perform pg_catalog.set_config('vendor_finance.entry_tax_write_marker', 'on', true);

  update public.vendor_finance_entries e
     set tax_type_snapshot = v_effective_tax_type,
         tax_rate_bps_snapshot = v_tax_rate_bps,
         tax_amount_minor = v_tax_amount,
         tax_signed_delta_minor = v_tax_delta
   where e.entry_id = v_entry.entry_id
   returning * into v_updated;

  insert into public.vendor_finance_audit_events (
    partner_kind,
    vendor_id,
    collaborator_id,
    project_id,
    period_id,
    entry_id,
    actor_user_id,
    authority_source,
    action,
    reason,
    metadata,
    idempotency_key
  ) values (
    v_updated.partner_kind,
    v_updated.vendor_id,
    v_updated.collaborator_id,
    v_updated.project_id,
    v_updated.period_id,
    v_updated.entry_id,
    p_app_user_id,
    v_authority_source,
    'ENTRY_TAX_UPDATED',
    v_reason,
    pg_catalog.jsonb_build_object(
      'document_no', v_updated.document_no,
      'entry_type', v_updated.entry_type,
      'amount_minor', v_updated.amount_minor::text,
      'previous_tax_type_snapshot', v_entry.tax_type_snapshot,
      'previous_tax_rate_bps_snapshot', v_entry.tax_rate_bps_snapshot,
      'previous_tax_amount_minor', v_entry.tax_amount_minor::text,
      'previous_tax_signed_delta_minor', v_entry.tax_signed_delta_minor::text,
      'tax_type_snapshot', v_updated.tax_type_snapshot,
      'tax_rate_bps_snapshot', v_updated.tax_rate_bps_snapshot,
      'tax_amount_minor', v_updated.tax_amount_minor::text,
      'tax_signed_delta_minor', v_updated.tax_signed_delta_minor::text,
      'apply_tax', p_apply_tax
    ),
    p_idempotency_key
  );

  if coalesce(p_settle_tax_immediately, false) and v_tax_amount > 0 then
    v_tax_doc_no := public.vendor_finance__internal_next_tax_document_no(v_updated.effective_date);
    perform pg_catalog.set_config('vendor_finance.tax_settlement_write_marker', 'on', true);

    insert into public.vendor_finance_tax_settlements (
      document_no,
      settlement_kind,
      tax_type,
      paid_date,
      period_id,
      entry_count,
      total_tax_amount_minor,
      signed_tax_settled_minor,
      reference_document_no,
      reason,
      reverses_settlement_id,
      created_by_user_id,
      created_by_display_name_snapshot,
      idempotency_key,
      request_fingerprint
    ) values (
      v_tax_doc_no,
      'SETTLE',
      v_effective_tax_type,
      v_updated.effective_date,
      v_updated.period_id,
      1,
      v_tax_amount,
      v_tax_amount,
      v_updated.reference_document_no,
      v_reason,
      null,
      p_app_user_id,
      v_actor_name,
      p_idempotency_key,
      p_request_fingerprint
    )
    returning settlement_id into v_tax_settle_id;

    insert into public.vendor_finance_tax_settlement_items (
      settlement_id,
      entry_id,
      settlement_kind,
      tax_type,
      settled_tax_amount_minor,
      signed_settled_tax_minor,
      paid_date
    ) values (
      v_tax_settle_id,
      v_updated.entry_id,
      'SETTLE',
      v_effective_tax_type,
      v_tax_amount,
      v_tax_amount,
      v_updated.effective_date
    );

    insert into public.vendor_finance_audit_events (
      partner_kind,
      vendor_id,
      collaborator_id,
      project_id,
      period_id,
      entry_id,
      actor_user_id,
      authority_source,
      action,
      reason,
      metadata,
      idempotency_key
    ) values (
      v_updated.partner_kind,
      v_updated.vendor_id,
      v_updated.collaborator_id,
      v_updated.project_id,
      v_updated.period_id,
      v_updated.entry_id,
      p_app_user_id,
      v_authority_source,
      'TAX_SETTLEMENT_RECORDED',
      v_reason,
      pg_catalog.jsonb_build_object(
        'settlement_id', v_tax_settle_id,
        'document_no', v_tax_doc_no,
        'tax_type', v_effective_tax_type,
        'paid_date', v_updated.effective_date::text,
        'total_tax_amount_minor', v_tax_amount::text,
        'entry_ids', pg_catalog.jsonb_build_array(v_updated.entry_id::text),
        'immediate', true
      ),
      p_idempotency_key
    );
  end if;

  v_base_payload := pg_catalog.jsonb_build_object(
    'entry', public.vendor_finance__internal_entry_projection(v_updated, v_auth)
  );

  insert into public.vendor_finance_idempotency (
    actor_user_id,
    idempotency_key,
    action,
    request_fingerprint,
    result_payload
  ) values (
    p_app_user_id,
    p_idempotency_key,
    'UPDATE_ENTRY_TAX',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;
revoke all on function public.vendor_finance_update_entry_tax_v1(uuid, uuid, uuid, boolean, integer, text, boolean, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_update_entry_tax_v1(uuid, uuid, uuid, boolean, integer, text, boolean, text, uuid, text)
  to service_role;

create or replace function public.vendor_finance_reverse_entry(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid,
  p_effective_date date default null,
  p_reason text default null,
  p_idempotency_key uuid default null,
  p_request_fingerprint text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_authority_source text;
  v_record_scope text;
  v_existing_idem public.vendor_finance_idempotency%rowtype;
  v_orig public.vendor_finance_entries%rowtype;
  v_orig_mov public.vendor_finance_shared_advance_movements%rowtype;
  v_has_orig_mov boolean := false;
  v_partner_kind text;
  v_partner_id text;
  v_partner jsonb;
  v_partner_name text;
  v_effective_date date;
  v_period_id uuid;
  v_reason text;
  v_actor_name text;
  v_existing_rev uuid;
  v_existing_mov_rev uuid;
  v_active_tax_settled bigint := 0;
  v_prev_seq bigint;
  v_prev_balance bigint;
  v_next_seq bigint;
  v_delta bigint;
  v_after_balance bigint;
  v_doc_no text;
  v_inserted public.vendor_finance_entries%rowtype;
  v_mov_prev_seq bigint;
  v_mov_prev_balance bigint;
  v_mov_next_seq bigint;
  v_mov_delta bigint;
  v_mov_after_balance bigint;
  v_mov_doc_no text;
  v_inserted_mov public.vendor_finance_shared_advance_movements%rowtype;
  v_base_payload jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'record');

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'VENDOR_FINANCE_IDEMPOTENCY_INVALID'
      using errcode = '22023';
  end if;

  -- Lock DAG [0]: shared global accounting period lock BEFORE any other locks
  perform pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('finance_accounting_periods_global')::bigint
  );

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('vfin_idem:' || p_app_user_id::text || ':' || p_idempotency_key::text, 0)
  );

  select i.*
    into v_existing_idem
    from public.vendor_finance_idempotency i
   where i.actor_user_id = p_app_user_id
     and i.idempotency_key = p_idempotency_key;

  if found then
    if v_existing_idem.action <> 'REVERSE_ENTRY'
       or v_existing_idem.request_fingerprint <> p_request_fingerprint then
      raise exception 'VENDOR_FINANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;
    return v_existing_idem.result_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if p_entry_id is null then
    raise exception 'VENDOR_FINANCE_ENTRY_INVALID'
      using errcode = '22023';
  end if;

  v_effective_date := coalesce(p_effective_date, (v_auth->>'authorization_date')::date);
  if pg_catalog.date_part('year', v_effective_date)::integer not between 1970 and 2999 then
    raise exception 'VENDOR_FINANCE_DATE_INVALID'
      using errcode = '22023';
  end if;

  v_reason := public.vendor_finance__internal_validate_reason(p_reason);

  select e.*
    into v_orig
    from public.vendor_finance_entries e
   where e.entry_id = p_entry_id;

  if not found then
    raise exception 'VENDOR_FINANCE_ENTRY_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  v_period_id := public.vendor_finance__internal_assert_target_period_open(v_orig.period_id, v_effective_date);

  -- Canonical DAG: [2]+[3] project (if any) -> [4]+[5] actor + responsible accountant -> [6] partner -> [7] tax entry lock
  if v_orig.project_id is not null then
    perform public.vendor_finance__internal_lock_project(v_orig.project_id);
  end if;

  v_auth := public.vendor_finance__internal_lock_actor_and_assert_authority(
    p_auth_subject,
    p_app_user_id,
    'record',
    array[v_orig.responsible_accountant_user_id]
  );
  v_authority_source := v_auth->>'authority_source';
  v_record_scope := coalesce(v_auth->>'record_scope', 'NONE');
  v_actor_name := public.vendor_finance__internal_actor_display_name(p_app_user_id);

  if v_orig.entry_type in ('ADVANCE_RECORDED', 'OPENING_ADVANCE') and v_record_scope <> 'ALL' then
    raise exception 'VENDOR_FINANCE_RECORD_DENIED'
      using errcode = '42501';
  end if;

  v_partner_kind := v_orig.partner_kind;
  v_partner_id := coalesce(v_orig.vendor_id, v_orig.collaborator_id);
  v_partner := public.vendor_finance__internal_lock_partner(v_partner_kind, v_partner_id);
  v_partner_name := v_partner->>'display_name';

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('vfin_tax_entry:' || p_entry_id::text, 0)
  );

  select e.*
    into v_orig
    from public.vendor_finance_entries e
   where e.entry_id = p_entry_id;

  if not found then
    raise exception 'VENDOR_FINANCE_ENTRY_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  if not public.vendor_finance__internal_can_actor_write_subledger(
    v_auth,
    p_app_user_id,
    'record',
    v_orig.ledger_scope,
    v_orig.project_id,
    v_orig.responsible_accountant_user_id
  ) then
    raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  if v_orig.entry_type = 'REVERSAL' then
    raise exception 'VENDOR_FINANCE_CANNOT_REVERSE_REVERSAL'
      using errcode = '23514';
  end if;

  if v_effective_date < v_orig.effective_date then
    raise exception 'VENDOR_FINANCE_REVERSAL_DATE_INVALID'
      using errcode = '22023';
  end if;

  select r.entry_id
    into v_existing_rev
    from public.vendor_finance_entries r
   where r.reverses_entry_id = v_orig.entry_id;

  if found then
    raise exception 'VENDOR_FINANCE_ENTRY_ALREADY_REVERSED'
      using errcode = '23505';
  end if;

  select coalesce(pg_catalog.sum(tsi.signed_settled_tax_minor), 0)::bigint
    into v_active_tax_settled
    from public.vendor_finance_tax_settlement_items tsi
   where tsi.entry_id = v_orig.entry_id;

  if v_active_tax_settled > 0 then
    raise exception 'VENDOR_FINANCE_ENTRY_TAX_ALREADY_SETTLED'
      using errcode = '23514';
  end if;

  if v_orig.entry_type = 'ADVANCE_OFFSET_RECORDED' then
    select m.*
      into v_orig_mov
      from public.vendor_finance_shared_advance_movements m
     where m.project_entry_id = v_orig.entry_id
       and m.movement_type = 'PROJECT_OFFSET_APPLIED';

    if not found then
      raise exception 'VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_NOT_FOUND'
        using errcode = 'P0002';
    end if;

    v_has_orig_mov := true;

    select rm.movement_id
      into v_existing_mov_rev
      from public.vendor_finance_shared_advance_movements rm
     where rm.reverses_movement_id = v_orig_mov.movement_id;

    if found then
      raise exception 'VENDOR_FINANCE_ENTRY_ALREADY_REVERSED'
        using errcode = '23505';
    end if;
  end if;

  v_delta := -v_orig.balance_delta_minor;

  select e.vendor_sequence, e.balance_after_minor
    into v_prev_seq, v_prev_balance
    from public.vendor_finance_entries e
   where e.partner_kind = v_orig.partner_kind
     and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
     and e.ledger_scope = v_orig.ledger_scope
     and e.project_id is not distinct from v_orig.project_id
     and e.responsible_accountant_user_id is not distinct from v_orig.responsible_accountant_user_id
     and e.contract_type = v_orig.contract_type
   order by e.vendor_sequence desc
   limit 1;

  v_next_seq := coalesce(v_prev_seq, 0) + 1;
  v_after_balance := public.vendor_finance__internal_checked_add_minor(coalesce(v_prev_balance, 0), v_delta);
  v_doc_no := public.vendor_finance__internal_next_document_no(v_effective_date);

  perform pg_catalog.set_config('vendor_finance.entry_write_marker', 'on', true);

  insert into public.vendor_finance_entries (
    partner_kind,
    vendor_id,
    collaborator_id,
    tax_type_snapshot,
    tax_rate_bps_snapshot,
    tax_amount_minor,
    tax_signed_delta_minor,
    period_id,
    ledger_scope,
    project_id,
    project_display_name_snapshot,
    responsible_accountant_user_id,
    responsible_accountant_display_name_snapshot,
    contract_type,
    vendor_sequence,
    entry_type,
    amount_minor,
    balance_delta_minor,
    balance_before_minor,
    balance_after_minor,
    effective_date,
    reason,
    document_no,
    vendor_display_name_snapshot,
    opening_batch_id,
    reverses_entry_id,
    created_by_user_id,
    created_by_display_name_snapshot,
    idempotency_key,
    request_fingerprint
  ) values (
    v_partner_kind,
    case when v_partner_kind = 'VENDOR' then v_partner_id else null end,
    case when v_partner_kind = 'COLLABORATOR' then v_partner_id else null end,
    v_orig.tax_type_snapshot,
    v_orig.tax_rate_bps_snapshot,
    v_orig.tax_amount_minor,
    -v_orig.tax_signed_delta_minor,
    v_period_id,
    v_orig.ledger_scope,
    v_orig.project_id,
    v_orig.project_display_name_snapshot,
    v_orig.responsible_accountant_user_id,
    v_orig.responsible_accountant_display_name_snapshot,
    v_orig.contract_type,
    v_next_seq,
    'REVERSAL',
    v_orig.amount_minor,
    v_delta,
    coalesce(v_prev_balance, 0),
    v_after_balance,
    v_effective_date,
    v_reason,
    v_doc_no,
    v_partner_name,
    null,
    v_orig.entry_id,
    p_app_user_id,
    v_actor_name,
    p_idempotency_key,
    p_request_fingerprint
  )
  returning * into v_inserted;

  if v_has_orig_mov then
    select m.vendor_advance_sequence, m.balance_after_minor
      into v_mov_prev_seq, v_mov_prev_balance
      from public.vendor_finance_shared_advance_movements m
     where m.partner_kind = v_partner_kind
       and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id
     order by m.vendor_advance_sequence desc
     limit 1;

    v_mov_next_seq := coalesce(v_mov_prev_seq, 0) + 1;
    v_mov_delta := -v_orig_mov.balance_delta_minor;
    v_mov_after_balance := public.vendor_finance__internal_checked_add_minor(
      coalesce(v_mov_prev_balance, 0),
      v_mov_delta
    );
    v_mov_doc_no := public.vendor_finance__internal_next_document_no(v_effective_date);

    perform pg_catalog.set_config('vendor_finance.shared_advance_write_marker', 'on', true);

    insert into public.vendor_finance_shared_advance_movements (
      partner_kind,
      vendor_id,
      collaborator_id,
      tax_type_snapshot,
      vendor_display_name_snapshot,
      vendor_advance_sequence,
      movement_type,
      amount_minor,
      balance_delta_minor,
      balance_before_minor,
      balance_after_minor,
      effective_date,
      reason,
      document_no,
      project_entry_id,
      project_id,
      project_display_name_snapshot,
      responsible_accountant_user_id,
      responsible_accountant_display_name_snapshot,
      contract_type,
      reverses_movement_id,
      created_by_user_id,
      created_by_display_name_snapshot,
      idempotency_key,
      request_fingerprint
    ) values (
      v_partner_kind,
      case when v_partner_kind = 'VENDOR' then v_partner_id else null end,
      case when v_partner_kind = 'COLLABORATOR' then v_partner_id else null end,
      v_orig_mov.tax_type_snapshot,
      v_partner_name,
      v_mov_next_seq,
      'REVERSAL',
      v_orig_mov.amount_minor,
      v_mov_delta,
      coalesce(v_mov_prev_balance, 0),
      v_mov_after_balance,
      v_effective_date,
      v_reason,
      v_mov_doc_no,
      v_inserted.entry_id,
      v_orig.project_id,
      v_orig.project_display_name_snapshot,
      v_orig.responsible_accountant_user_id,
      v_orig.responsible_accountant_display_name_snapshot,
      v_orig.contract_type,
      v_orig_mov.movement_id,
      p_app_user_id,
      v_actor_name,
      p_idempotency_key,
      p_request_fingerprint
    )
    returning * into v_inserted_mov;

    select m.*
      into v_orig_mov
      from public.vendor_finance_shared_advance_movements m
     where m.movement_id = v_orig_mov.movement_id;
  end if;

  select e.* into v_orig from public.vendor_finance_entries e where e.entry_id = v_orig.entry_id;

  insert into public.vendor_finance_audit_events (
    partner_kind,
    vendor_id,
    collaborator_id,
    project_id,
    period_id,
    entry_id,
    actor_user_id,
    authority_source,
    action,
    reason,
    metadata,
    idempotency_key
  ) values (
    v_partner_kind,
    case when v_partner_kind = 'VENDOR' then v_partner_id else null end,
    case when v_partner_kind = 'COLLABORATOR' then v_partner_id else null end,
    v_orig.project_id,
    v_inserted.period_id,
    v_inserted.entry_id,
    p_app_user_id,
    v_authority_source,
    'ENTRY_REVERSED',
    v_reason,
    pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'document_no', v_inserted.document_no,
      'project_id', v_inserted.project_id,
      'period_id', v_inserted.period_id,
      'responsible_accountant_user_id', v_inserted.responsible_accountant_user_id,
      'contract_type', v_inserted.contract_type,
      'reverses_entry_id', v_orig.entry_id,
      'reverses_document_no', v_orig.document_no,
      'amount_minor', v_inserted.amount_minor::text,
      'tax_amount_minor', v_inserted.tax_amount_minor::text,
      'tax_signed_delta_minor', v_inserted.tax_signed_delta_minor::text,
      'balance_before_minor', v_inserted.balance_before_minor::text,
      'balance_delta_minor', v_inserted.balance_delta_minor::text,
      'balance_after_minor', v_inserted.balance_after_minor::text,
      'effective_date', v_inserted.effective_date::text
    ),
    p_idempotency_key
  );

  v_base_payload := pg_catalog.jsonb_build_object(
    'reversal_entry', public.vendor_finance__internal_entry_projection(v_inserted, v_auth),
    'reversed_entry', public.vendor_finance__internal_entry_projection(v_orig, v_auth)
  );

  if v_has_orig_mov then
    v_base_payload := v_base_payload || pg_catalog.jsonb_build_object(
      'reversal_movement', public.vendor_finance__internal_shared_advance_movement_projection(v_inserted_mov, v_auth),
      'reversed_movement', public.vendor_finance__internal_shared_advance_movement_projection(v_orig_mov, v_auth),
      'shared_advance_balance_minor', v_inserted_mov.balance_after_minor::text
    );
  end if;

  insert into public.vendor_finance_idempotency (
    actor_user_id,
    idempotency_key,
    action,
    request_fingerprint,
    result_payload
  ) values (
    p_app_user_id,
    p_idempotency_key,
    'REVERSE_ENTRY',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;
revoke all on function public.vendor_finance_reverse_entry(uuid, uuid, uuid, date, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_reverse_entry(uuid, uuid, uuid, date, text, uuid, text)
  to service_role;

-- -----------------------------------------------------------------------------
-- 6. Batch Preview & Record with Tax Calculation
-- -----------------------------------------------------------------------------
create or replace function public.vendor_finance_preview_entries_batch(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_items jsonb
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
  v_record_scope text;
  v_count integer;
  v_idx integer;
  v_item jsonb;
  v_row_number integer;
  v_partner_kind text;
  v_partner_id text;
  v_partner_name text;
  v_partner_active boolean;
  v_partner_tax_type text;
  v_partner_default_rate_bps integer;
  v_project_id text;
  v_project_name text;
  v_project_active boolean;
  v_period_id_text text;
  v_period_id uuid;
  v_period_code text;
  v_period_label text;
  v_period public.finance_accounting_periods%rowtype;
  v_contract_type text;
  v_entry_type text;
  v_eff_text text;
  v_effective_date date;
  v_due_text text;
  v_due_date date;
  v_ref_doc_no text;
  v_amount bigint;
  v_delta bigint;
  v_apply_tax boolean;
  v_req_tax_rate integer;
  v_req_tax_amount text;
  v_tax_info jsonb;
  v_tax_rate_bps integer;
  v_tax_amount bigint;
  v_tax_delta bigint;
  v_reason text;
  v_proj_acct jsonb;
  v_active_acct_id uuid;
  v_active_acct_name text;
  v_subledger_key text;
  v_db_seq bigint;
  v_db_balance bigint;
  v_db_has_entries boolean;
  v_has_entries boolean;
  v_prev_seq bigint;
  v_prev_balance bigint;
  v_next_seq bigint;
  v_after_balance bigint;
  v_vendor public.vendors%rowtype;
  v_collab public.collaborators%rowtype;
  v_running_balances jsonb := '{}'::jsonb;
  v_running_seqs jsonb := '{}'::jsonb;
  v_batch_seeded jsonb := '{}'::jsonb;
  v_rows_json jsonb := '[]'::jsonb;
  v_errors_json jsonb := '[]'::jsonb;
  v_valid_rows integer := 0;
  v_invalid_rows integer := 0;
  v_total_positive bigint := 0;
  v_total_negative bigint := 0;
  v_net_delta bigint := 0;
  v_total_tax bigint := 0;
  v_err_code text;
  v_err_msg text;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'record');
  v_today := (v_auth->>'authorization_date')::date;
  v_record_scope := coalesce(v_auth->>'record_scope', 'NONE');

  if p_items is null
     or pg_catalog.jsonb_typeof(p_items) <> 'array'
     or pg_catalog.jsonb_array_length(p_items) < 1 then
    raise exception 'VENDOR_FINANCE_BATCH_INVALID_ITEMS'
      using errcode = '22023';
  end if;

  v_count := pg_catalog.jsonb_array_length(p_items);
  if v_count > 500 then
    raise exception 'VENDOR_FINANCE_BATCH_LIMIT_EXCEEDED'
      using errcode = '22023';
  end if;

  for v_idx in 0 .. v_count - 1 loop
    v_item := p_items->v_idx;
    v_row_number := v_idx + 1;
    v_partner_kind := null;
    v_partner_id := null;
    v_partner_name := null;
    v_partner_tax_type := null;
    v_partner_default_rate_bps := 0;
    v_project_id := null;
    v_project_name := null;
    v_period_id_text := null;
    v_period_id := null;
    v_period_code := null;
    v_period_label := null;
    v_contract_type := null;
    v_entry_type := null;
    v_eff_text := null;
    v_effective_date := null;
    v_due_text := null;
    v_due_date := null;
    v_ref_doc_no := null;
    v_amount := null;
    v_delta := null;
    v_apply_tax := null;
    v_req_tax_rate := null;
    v_req_tax_amount := null;
    v_tax_rate_bps := 0;
    v_tax_amount := 0;
    v_tax_delta := 0;
    v_reason := null;
    v_active_acct_id := null;
    v_active_acct_name := null;
    v_prev_seq := null;
    v_prev_balance := null;
    v_next_seq := null;
    v_after_balance := null;
    v_has_entries := false;
    v_err_code := null;
    v_err_msg := null;

    begin
      if v_item is null or pg_catalog.jsonb_typeof(v_item) <> 'object' then
        raise exception 'VENDOR_FINANCE_BATCH_INVALID_ITEMS'
          using errcode = '22023';
      end if;

      if nullif(pg_catalog.btrim(coalesce(v_item->>'row_number', '')), '') is not null then
        if pg_catalog.btrim(v_item->>'row_number') !~ '^\d+$' then
          raise exception 'VENDOR_FINANCE_BATCH_INVALID_ITEMS'
            using errcode = '22023';
        end if;
        v_row_number := (v_item->>'row_number')::integer;
      end if;

      v_partner_kind := public.vendor_finance__internal_normalize_partner_kind(v_item->>'partner_kind', false);
      v_partner_id := public.vendor_finance__internal_resolve_partner_id(v_item->>'partner_id', v_item->>'vendor_id');
      v_project_id := pg_catalog.btrim(coalesce(v_item->>'project_id', ''));
      v_period_id_text := nullif(pg_catalog.btrim(coalesce(v_item->>'period_id', '')), '');
      v_contract_type := pg_catalog.btrim(coalesce(v_item->>'contract_type', ''));
      v_entry_type := pg_catalog.btrim(coalesce(v_item->>'entry_type', ''));
      v_eff_text := pg_catalog.btrim(coalesce(v_item->>'effective_date', ''));
      v_due_text := nullif(pg_catalog.btrim(coalesce(v_item->>'due_date', '')), '');
      v_ref_doc_no := nullif(pg_catalog.btrim(coalesce(v_item->>'reference_document_no', '')), '');

      if v_item ? 'apply_tax' and pg_catalog.jsonb_typeof(v_item->'apply_tax') <> 'null' then
        if pg_catalog.jsonb_typeof(v_item->'apply_tax') <> 'boolean' then
          raise exception 'VENDOR_FINANCE_BATCH_INVALID_ITEMS' using errcode = '22023';
        end if;
        v_apply_tax := (v_item->>'apply_tax')::boolean;
      end if;

      if v_item ? 'tax_rate_bps' and pg_catalog.jsonb_typeof(v_item->'tax_rate_bps') <> 'null' then
        if (v_item->>'tax_rate_bps') !~ '^\d{1,5}$' then
          raise exception 'VENDOR_FINANCE_TAX_RATE_INVALID' using errcode = '22023';
        end if;
        v_req_tax_rate := (v_item->>'tax_rate_bps')::integer;
      end if;

      if v_item ? 'tax_amount_minor' and pg_catalog.jsonb_typeof(v_item->'tax_amount_minor') <> 'null' then
        v_req_tax_amount := v_item->>'tax_amount_minor';
      end if;

      if v_period_id_text is null then
        raise exception 'FINANCE_PERIOD_REQUIRED'
          using errcode = '22023';
      end if;

      if v_period_id_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'FINANCE_PERIOD_INVALID'
          using errcode = '22023';
      end if;

      v_period_id := v_period_id_text::uuid;
      select p.*
        into v_period
        from public.finance_accounting_periods p
       where p.period_id = v_period_id;

      if not found then
        raise exception 'FINANCE_PERIOD_NOT_FOUND'
          using errcode = 'P0002';
      end if;

      v_period_code := v_period.period_code;
      v_period_label := v_period.label;

      if v_period.status <> 'OPEN' then
        raise exception 'FINANCE_PERIOD_CLOSED'
          using errcode = '23514';
      end if;

      if v_contract_type = '' or v_contract_type not in ('SEASONAL', 'OFFICIAL') then
        raise exception 'VENDOR_FINANCE_CONTRACT_TYPE_INVALID'
          using errcode = '22023';
      end if;

      if v_entry_type = 'ADVANCE_RECORDED' then
        raise exception 'VENDOR_FINANCE_RECORD_DENIED'
          using errcode = '42501';
      end if;

      if v_entry_type = '' or v_entry_type not in (
        'DEBT_RECORDED',
        'PAYROLL_RECORDED',
        'PAYMENT_RECORDED',
        'ADJUSTMENT_INCREASE',
        'ADJUSTMENT_DECREASE'
      ) then
        raise exception 'VENDOR_FINANCE_ENTRY_TYPE_INVALID'
          using errcode = '22023';
      end if;

      if v_eff_text !~ '^\d{4}-\d{2}-\d{2}$' then
        raise exception 'VENDOR_FINANCE_DATE_INVALID'
          using errcode = '22023';
      end if;

      begin
        v_effective_date := v_eff_text::date;
      exception
        when others then
          raise exception 'VENDOR_FINANCE_DATE_INVALID'
            using errcode = '22023';
      end;

      if pg_catalog.date_part('year', v_effective_date)::integer not between 1970 and 2999 then
        raise exception 'VENDOR_FINANCE_DATE_INVALID'
          using errcode = '22023';
      end if;

      if v_due_text is not null then
        if v_entry_type not in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE') then
          raise exception 'VENDOR_FINANCE_DUE_DATE_NOT_ALLOWED'
            using errcode = '22023';
        end if;

        if v_due_text !~ '^\d{4}-\d{2}-\d{2}$' then
          raise exception 'VENDOR_FINANCE_DATE_INVALID'
            using errcode = '22023';
        end if;

        begin
          v_due_date := v_due_text::date;
        exception
          when others then
            raise exception 'VENDOR_FINANCE_DATE_INVALID'
              using errcode = '22023';
        end;

        if pg_catalog.date_part('year', v_due_date)::integer not between 1970 and 2999
           or v_due_date < v_effective_date then
          raise exception 'VENDOR_FINANCE_DATE_INVALID'
            using errcode = '22023';
        end if;
      end if;

      if v_ref_doc_no is not null and (
        pg_catalog.length(v_ref_doc_no) > 128
        or v_ref_doc_no ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      ) then
        raise exception 'VENDOR_FINANCE_REFERENCE_DOC_INVALID'
          using errcode = '22023';
      end if;

      v_amount := public.vendor_finance__internal_parse_positive_minor(v_item->>'amount_minor');
      v_reason := public.vendor_finance__internal_validate_reason(v_item->>'reason');

      v_proj_acct := public.vendor_finance__internal_resolve_active_project_accountant(v_project_id, v_today);
      v_project_name := v_proj_acct->>'project_display_name';
      v_project_active := coalesce((v_proj_acct->>'project_active')::boolean, false);

      if v_partner_kind = 'VENDOR' then
        select v.*
          into v_vendor
          from public.vendors v
         where v.vendor_id = v_partner_id
           and v.vendor_id <> '__system_vendor__';
        if not found then
          raise exception 'VENDOR_FINANCE_VENDOR_NOT_FOUND'
            using errcode = 'P0002';
        end if;
        v_partner_name := v_vendor.display_name;
        v_partner_active := v_vendor.active;
        v_partner_tax_type := v_vendor.tax_type;
        v_partner_default_rate_bps := v_vendor.default_tax_rate_bps;
      else
        select c.*
          into v_collab
          from public.collaborators c
         where c.collaborator_id = v_partner_id
           and c.collaborator_id <> '__system_vendor__';
        if not found then
          raise exception 'VENDOR_FINANCE_VENDOR_NOT_FOUND'
            using errcode = 'P0002';
        end if;
        v_partner_name := v_collab.display_name;
        v_partner_active := v_collab.active;
        v_partner_tax_type := v_collab.tax_type;
        v_partner_default_rate_bps := v_collab.default_tax_rate_bps;
      end if;

      v_tax_info := public.vendor_finance__internal_resolve_entry_tax(
        v_entry_type,
        v_amount,
        v_partner_tax_type,
        v_partner_default_rate_bps,
        v_apply_tax,
        v_req_tax_rate,
        v_req_tax_amount
      );
      v_tax_rate_bps := (v_tax_info->>'tax_rate_bps')::integer;
      v_tax_amount := (v_tax_info->>'tax_amount_minor')::bigint;
      v_tax_delta := (v_tax_info->>'tax_signed_delta_minor')::bigint;

      if not coalesce((v_proj_acct->>'has_assignment')::boolean, false) then
        if v_record_scope = 'ASSIGNED_PROJECTS' then
          raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
            using errcode = '42501';
        end if;
        raise exception 'VENDOR_FINANCE_PROJECT_UNASSIGNED'
          using errcode = '40900';
      end if;

      v_active_acct_id := (v_proj_acct->>'accountant_user_id')::uuid;
      v_active_acct_name := v_proj_acct->>'accountant_display_name';

      if v_record_scope = 'ASSIGNED_PROJECTS' and v_active_acct_id <> p_app_user_id then
        raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
          using errcode = '42501';
      end if;

      if not coalesce((v_proj_acct->>'accountant_active')::boolean, false) then
        raise exception 'VENDOR_FINANCE_PROJECT_ACCOUNTANT_INACTIVE'
          using errcode = '40900';
      end if;

      v_subledger_key := v_partner_kind || '|' || v_partner_id || '|' || v_project_id
        || '|' || v_active_acct_id::text || '|' || v_contract_type;

      select e.vendor_sequence, e.balance_after_minor
        into v_db_seq, v_db_balance
        from public.vendor_finance_entries e
       where e.partner_kind = v_partner_kind
         and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
         and e.ledger_scope = 'PROJECT_ACCOUNTANT'
         and e.project_id = v_project_id
         and e.responsible_accountant_user_id = v_active_acct_id
         and e.contract_type = v_contract_type
       order by e.vendor_sequence desc
       limit 1;

      v_db_has_entries := found;
      v_has_entries := v_db_has_entries or coalesce((v_batch_seeded->>v_subledger_key)::boolean, false);

      if not v_partner_active or not v_project_active then
        if not v_has_entries then
          if not v_project_active then
            raise exception 'VENDOR_FINANCE_PROJECT_INACTIVE'
              using errcode = '42200';
          end if;
          raise exception 'VENDOR_FINANCE_VENDOR_INACTIVE_ENTRY_FORBIDDEN'
            using errcode = '23514';
        end if;

        if v_entry_type not in ('PAYMENT_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE') then
          if not v_project_active then
            raise exception 'VENDOR_FINANCE_PROJECT_INACTIVE'
              using errcode = '42200';
          end if;
          raise exception 'VENDOR_FINANCE_VENDOR_INACTIVE_ENTRY_FORBIDDEN'
            using errcode = '23514';
        end if;
      end if;

      if v_running_seqs ? v_subledger_key then
        v_prev_seq := (v_running_seqs->>v_subledger_key)::bigint;
        v_prev_balance := (v_running_balances->>v_subledger_key)::bigint;
      else
        v_prev_seq := coalesce(v_db_seq, 0);
        v_prev_balance := coalesce(v_db_balance, 0);
      end if;

      if v_entry_type = 'PAYMENT_RECORDED'
         and (v_prev_balance <= 0 or v_amount > v_prev_balance) then
        raise exception 'VENDOR_FINANCE_INSUFFICIENT_SUBLEDGER_PAYABLE'
          using errcode = '23514';
      end if;

      if v_entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE') then
        v_delta := v_amount;
      else
        v_delta := -v_amount;
      end if;

      v_next_seq := v_prev_seq + 1;
      v_after_balance := public.vendor_finance__internal_checked_add_minor(v_prev_balance, v_delta);

      v_running_seqs := v_running_seqs || pg_catalog.jsonb_build_object(v_subledger_key, v_next_seq::text);
      v_running_balances := v_running_balances || pg_catalog.jsonb_build_object(v_subledger_key, v_after_balance::text);
      v_batch_seeded := v_batch_seeded || pg_catalog.jsonb_build_object(v_subledger_key, true);

      v_valid_rows := v_valid_rows + 1;
      if v_delta > 0 then
        v_total_positive := public.vendor_finance__internal_checked_add_minor(v_total_positive, v_delta);
      else
        v_total_negative := public.vendor_finance__internal_checked_add_minor(v_total_negative, v_amount);
      end if;
      v_net_delta := public.vendor_finance__internal_checked_add_minor(v_net_delta, v_delta);
      v_total_tax := public.vendor_finance__internal_checked_add_minor(v_total_tax, v_tax_delta);

      v_rows_json := v_rows_json || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'row_index', v_idx,
          'row_number', v_row_number,
          'valid', true,
          'error_code', null,
          'error_message', null,
          'partner_kind', v_partner_kind,
          'partner_id', v_partner_id,
          'partner_display_name', v_partner_name,
          'tax_type', v_partner_tax_type,
          'tax_rate_bps', v_tax_rate_bps,
          'tax_amount_minor', v_tax_amount::text,
          'tax_signed_delta_minor', v_tax_delta::text,
          'project_id', v_project_id,
          'project_display_name', v_project_name,
          'period_id', v_period_id::text,
          'period_code', v_period_code,
          'period_label', v_period_label,
          'responsible_accountant_user_id', v_active_acct_id::text,
          'responsible_accountant_display_name', v_active_acct_name,
          'contract_type', v_contract_type,
          'entry_type', v_entry_type,
          'amount_minor', v_amount::text,
          'effective_date', v_effective_date::text,
          'due_date', case when v_due_date is null then null else v_due_date::text end,
          'reference_document_no', v_ref_doc_no,
          'reason', v_reason,
          'balance_before_minor', v_prev_balance::text,
          'balance_delta_minor', v_delta::text,
          'balance_after_minor', v_after_balance::text,
          'projected_sequence', v_next_seq,
          'existing_subledger', v_has_entries
        )
      );
    exception
      when others then
        v_err_msg := sqlerrm;
        if v_err_msg ~ '^(VENDOR_FINANCE|FINANCE)_[A-Z0-9_]+' then
          v_err_code := substring(v_err_msg from '^((?:VENDOR_FINANCE|FINANCE)_[A-Z0-9_]+)');
        elsif sqlstate in ('22007', '22008') then
          v_err_code := 'VENDOR_FINANCE_DATE_INVALID';
        else
          v_err_code := 'VENDOR_FINANCE_BATCH_ROW_INVALID';
        end if;

        v_invalid_rows := v_invalid_rows + 1;
        v_rows_json := v_rows_json || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'row_index', v_idx,
            'row_number', v_row_number,
            'valid', false,
            'error_code', v_err_code,
            'error_message', v_err_msg,
            'partner_kind', v_partner_kind,
            'partner_id', v_partner_id,
            'partner_display_name', v_partner_name,
            'tax_type', v_partner_tax_type,
            'tax_rate_bps', null,
            'tax_amount_minor', null,
            'tax_signed_delta_minor', null,
            'project_id', v_project_id,
            'project_display_name', v_project_name,
            'period_id', case when v_period_id is null then v_period_id_text else v_period_id::text end,
            'period_code', v_period_code,
            'period_label', v_period_label,
            'responsible_accountant_user_id', case when v_active_acct_id is null then null else v_active_acct_id::text end,
            'responsible_accountant_display_name', v_active_acct_name,
            'contract_type', nullif(v_contract_type, ''),
            'entry_type', nullif(v_entry_type, ''),
            'amount_minor', case when v_amount is null then v_item->>'amount_minor' else v_amount::text end,
            'effective_date', case when v_effective_date is null then v_eff_text else v_effective_date::text end,
            'due_date', case when v_due_date is null then v_due_text else v_due_date::text end,
            'reference_document_no', v_ref_doc_no,
            'reason', coalesce(v_reason, v_item->>'reason'),
            'balance_before_minor', null,
            'balance_delta_minor', null,
            'balance_after_minor', null,
            'projected_sequence', null,
            'existing_subledger', false
          )
        );
        v_errors_json := v_errors_json || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'row_index', v_idx,
            'row_number', v_row_number,
            'error_code', v_err_code,
            'error_message', v_err_msg
          )
        );
    end;
  end loop;

  return pg_catalog.jsonb_build_object(
    'total_rows', v_count,
    'valid_rows', v_valid_rows,
    'invalid_rows', v_invalid_rows,
    'can_commit', (v_invalid_rows = 0 and v_valid_rows > 0),
    'total_positive_minor', v_total_positive::text,
    'total_negative_minor', v_total_negative::text,
    'net_delta_minor', v_net_delta::text,
    'total_tax_minor', v_total_tax::text,
    'rows', v_rows_json,
    'errors', v_errors_json
  );
end;
$function$;
revoke all on function public.vendor_finance_preview_entries_batch(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_preview_entries_batch(uuid, uuid, jsonb)
  to service_role;

create or replace function public.vendor_finance_record_entries_batch(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_items jsonb,
  p_batch_reason text,
  p_idempotency_key uuid,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_today date;
  v_record_scope text;
  v_authority_source text;
  v_actor_name text;
  v_batch_reason text;
  v_existing_idem public.vendor_finance_idempotency%rowtype;
  v_count integer;
  v_idx integer;
  v_item jsonb;
  v_partner_kind text;
  v_partner_id text;
  v_project_id text;
  v_period_id_text text;
  v_period_id uuid;
  v_contract_type text;
  v_entry_type text;
  v_eff_text text;
  v_effective_date date;
  v_due_text text;
  v_due_date date;
  v_ref_doc_no text;
  v_amount bigint;
  v_delta bigint;
  v_apply_tax boolean;
  v_req_tax_rate integer;
  v_req_tax_amount text;
  v_settle_immediately boolean;
  v_tax_info jsonb;
  v_tax_rate_bps integer;
  v_tax_amount bigint;
  v_tax_delta bigint;
  v_tax_doc_no text;
  v_tax_settle_id uuid;
  v_reason text;
  v_project_ids text[];
  v_pid_idx integer;
  v_project public.direct_entry_projects%rowtype;
  v_pa_candidate_id uuid;
  v_pa_candidate_ids uuid[] := array[]::uuid[];
  v_partner_pair record;
  v_partner_name text;
  v_partner_active boolean;
  v_partner_tax_type text;
  v_partner_default_rate_bps integer;
  v_vendor public.vendors%rowtype;
  v_collab public.collaborators%rowtype;
  v_proj_acct jsonb;
  v_active_acct_id uuid;
  v_active_acct_name text;
  v_has_entries boolean;
  v_prev_seq bigint;
  v_prev_balance bigint;
  v_next_seq bigint;
  v_after_balance bigint;
  v_doc_no text;
  v_hash_hex text;
  v_row_idempotency_key uuid;
  v_inserted public.vendor_finance_entries%rowtype;
  v_entries_json jsonb := '[]'::jsonb;
  v_entry_ids jsonb := '[]'::jsonb;
  v_doc_nos jsonb := '[]'::jsonb;
  v_total_positive bigint := 0;
  v_total_negative bigint := 0;
  v_net_delta bigint := 0;
  v_total_tax bigint := 0;
  v_batch_id uuid;
  v_base_payload jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'record');
  v_today := (v_auth->>'authorization_date')::date;

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'VENDOR_FINANCE_IDEMPOTENCY_INVALID'
      using errcode = '22023';
  end if;

  v_batch_reason := public.vendor_finance__internal_validate_reason(p_batch_reason);

  -- Lock DAG [0]: shared global accounting period lock BEFORE any other locks.
  perform pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('finance_accounting_periods_global')::bigint
  );

  -- Lock DAG [1]: batch idempotency lock.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('vfin_idem:' || p_app_user_id::text || ':' || p_idempotency_key::text, 0)
  );

  select i.*
    into v_existing_idem
    from public.vendor_finance_idempotency i
   where i.actor_user_id = p_app_user_id
     and i.idempotency_key = p_idempotency_key;

  if found then
    if v_existing_idem.action <> 'RECORD_ENTRIES_BATCH'
       or v_existing_idem.request_fingerprint <> p_request_fingerprint then
      raise exception 'VENDOR_FINANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;
    return v_existing_idem.result_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if p_items is null
     or pg_catalog.jsonb_typeof(p_items) <> 'array'
     or pg_catalog.jsonb_array_length(p_items) < 1 then
    raise exception 'VENDOR_FINANCE_BATCH_INVALID_ITEMS'
      using errcode = '22023';
  end if;

  v_count := pg_catalog.jsonb_array_length(p_items);
  if v_count > 500 then
    raise exception 'VENDOR_FINANCE_BATCH_LIMIT_EXCEEDED'
      using errcode = '22023';
  end if;

  -- Pass 1: scalar shape & explicit OPEN accounting period validation before entity locks.
  for v_idx in 0 .. v_count - 1 loop
    v_item := p_items->v_idx;
    if v_item is null or pg_catalog.jsonb_typeof(v_item) <> 'object' then
      raise exception 'VENDOR_FINANCE_BATCH_INVALID_ITEMS'
        using errcode = '22023';
    end if;

    perform public.vendor_finance__internal_normalize_partner_kind(v_item->>'partner_kind', false);
    perform public.vendor_finance__internal_resolve_partner_id(v_item->>'partner_id', v_item->>'vendor_id');

    v_project_id := pg_catalog.btrim(coalesce(v_item->>'project_id', ''));
    if v_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
      raise exception 'VENDOR_FINANCE_PROJECT_INVALID'
        using errcode = '22023';
    end if;

    v_period_id_text := nullif(pg_catalog.btrim(coalesce(v_item->>'period_id', '')), '');
    if v_period_id_text is null then
      raise exception 'FINANCE_PERIOD_REQUIRED'
        using errcode = '22023';
    end if;
    if v_period_id_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'FINANCE_PERIOD_INVALID'
        using errcode = '22023';
    end if;
    v_period_id := v_period_id_text::uuid;

    v_contract_type := pg_catalog.btrim(coalesce(v_item->>'contract_type', ''));
    if v_contract_type not in ('SEASONAL', 'OFFICIAL') then
      raise exception 'VENDOR_FINANCE_CONTRACT_TYPE_INVALID'
        using errcode = '22023';
    end if;

    v_entry_type := pg_catalog.btrim(coalesce(v_item->>'entry_type', ''));
    if v_entry_type = 'ADVANCE_RECORDED' then
      raise exception 'VENDOR_FINANCE_RECORD_DENIED'
        using errcode = '42501';
    end if;
    if v_entry_type not in (
      'DEBT_RECORDED',
      'PAYROLL_RECORDED',
      'PAYMENT_RECORDED',
      'ADJUSTMENT_INCREASE',
      'ADJUSTMENT_DECREASE'
    ) then
      raise exception 'VENDOR_FINANCE_ENTRY_TYPE_INVALID'
        using errcode = '22023';
    end if;

    v_eff_text := pg_catalog.btrim(coalesce(v_item->>'effective_date', ''));
    if v_eff_text !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'VENDOR_FINANCE_DATE_INVALID'
        using errcode = '22023';
    end if;
    begin
      v_effective_date := v_eff_text::date;
    exception
      when others then
        raise exception 'VENDOR_FINANCE_DATE_INVALID'
          using errcode = '22023';
    end;
    if pg_catalog.date_part('year', v_effective_date)::integer not between 1970 and 2999 then
      raise exception 'VENDOR_FINANCE_DATE_INVALID'
        using errcode = '22023';
    end if;

    v_due_text := nullif(pg_catalog.btrim(coalesce(v_item->>'due_date', '')), '');
    if v_due_text is not null then
      if v_entry_type not in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE') then
        raise exception 'VENDOR_FINANCE_DUE_DATE_NOT_ALLOWED'
          using errcode = '22023';
      end if;
      if v_due_text !~ '^\d{4}-\d{2}-\d{2}$' then
        raise exception 'VENDOR_FINANCE_DATE_INVALID'
          using errcode = '22023';
      end if;
      begin
        v_due_date := v_due_text::date;
      exception
        when others then
          raise exception 'VENDOR_FINANCE_DATE_INVALID'
            using errcode = '22023';
      end;
      if pg_catalog.date_part('year', v_due_date)::integer not between 1970 and 2999
         or v_due_date < v_effective_date then
        raise exception 'VENDOR_FINANCE_DATE_INVALID'
          using errcode = '22023';
      end if;
    end if;

    v_ref_doc_no := nullif(pg_catalog.btrim(coalesce(v_item->>'reference_document_no', '')), '');
    if v_ref_doc_no is not null and (
      pg_catalog.length(v_ref_doc_no) > 128
      or v_ref_doc_no ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
    ) then
      raise exception 'VENDOR_FINANCE_REFERENCE_DOC_INVALID'
        using errcode = '22023';
    end if;

    if v_item ? 'apply_tax' and pg_catalog.jsonb_typeof(v_item->'apply_tax') not in ('null', 'boolean') then
      raise exception 'VENDOR_FINANCE_BATCH_INVALID_ITEMS' using errcode = '22023';
    end if;
    if v_item ? 'settle_tax_immediately' and pg_catalog.jsonb_typeof(v_item->'settle_tax_immediately') not in ('null', 'boolean') then
      raise exception 'VENDOR_FINANCE_BATCH_INVALID_ITEMS' using errcode = '22023';
    end if;
    if v_item ? 'tax_rate_bps' and pg_catalog.jsonb_typeof(v_item->'tax_rate_bps') <> 'null' then
      if (v_item->>'tax_rate_bps') !~ '^\d{1,5}$' then
        raise exception 'VENDOR_FINANCE_TAX_RATE_INVALID' using errcode = '22023';
      end if;
    end if;

    perform public.vendor_finance__internal_assert_target_period_open(v_period_id, v_effective_date);
    perform public.vendor_finance__internal_parse_positive_minor(v_item->>'amount_minor');
    perform public.vendor_finance__internal_validate_reason(v_item->>'reason');
  end loop;

  -- Lock DAG [2]+[3]: sorted distinct projects first.
  v_project_ids := array(
    select distinct pg_catalog.btrim(t.x->>'project_id')
      from pg_catalog.jsonb_array_elements(p_items) as t(x)
     order by 1
  );

  for v_pid_idx in 1 .. pg_catalog.array_length(v_project_ids, 1) loop
    v_project := public.vendor_finance__internal_lock_project(v_project_ids[v_pid_idx]);
    v_pa_candidate_id := null;
    select pa.accountant_user_id
      into v_pa_candidate_id
      from public.vendor_finance_project_accountants pa
     where pa.project_id = v_project.project_id
       and pa.valid_from <= v_today
       and (pa.valid_to is null or pa.valid_to > v_today)
       and (pa.valid_to is null or pa.valid_to > pa.valid_from)
     order by pa.valid_from desc, pa.version desc
     limit 1;
    if v_pa_candidate_id is not null then
      v_pa_candidate_ids := pg_catalog.array_append(v_pa_candidate_ids, v_pa_candidate_id);
    end if;
  end loop;

  -- Lock DAG [4]+[5]: actor + active project accountant users.
  v_auth := public.vendor_finance__internal_lock_actor_and_assert_authority(
    p_auth_subject,
    p_app_user_id,
    'record',
    v_pa_candidate_ids
  );
  v_today := (v_auth->>'authorization_date')::date;
  v_record_scope := coalesce(v_auth->>'record_scope', 'NONE');
  v_authority_source := v_auth->>'authority_source';
  v_actor_name := public.vendor_finance__internal_actor_display_name(p_app_user_id);

  -- Lock DAG [6]: sorted distinct (partner_kind, partner_id) pairs.
  for v_partner_pair in
    select distinct
           public.vendor_finance__internal_normalize_partner_kind(t.x->>'partner_kind', false) as pk,
           public.vendor_finance__internal_resolve_partner_id(t.x->>'partner_id', t.x->>'vendor_id') as pid
      from pg_catalog.jsonb_array_elements(p_items) as t(x)
     order by 1, 2
  loop
    perform public.vendor_finance__internal_lock_partner(v_partner_pair.pk, v_partner_pair.pid);
  end loop;

  perform pg_catalog.set_config('vendor_finance.entry_write_marker', 'on', true);
  v_batch_id := pg_catalog.gen_random_uuid();

  -- Pass 2: validate business rules + write sequentially in exact item order.
  for v_idx in 0 .. v_count - 1 loop
    v_item := p_items->v_idx;
    v_partner_kind := public.vendor_finance__internal_normalize_partner_kind(v_item->>'partner_kind', false);
    v_partner_id := public.vendor_finance__internal_resolve_partner_id(v_item->>'partner_id', v_item->>'vendor_id');
    v_project_id := pg_catalog.btrim(v_item->>'project_id');
    v_period_id := (pg_catalog.btrim(v_item->>'period_id'))::uuid;
    v_contract_type := pg_catalog.btrim(v_item->>'contract_type');
    v_entry_type := pg_catalog.btrim(v_item->>'entry_type');
    v_effective_date := (pg_catalog.btrim(v_item->>'effective_date'))::date;
    v_due_text := nullif(pg_catalog.btrim(coalesce(v_item->>'due_date', '')), '');
    v_due_date := case when v_due_text is null then null else v_due_text::date end;
    v_ref_doc_no := nullif(pg_catalog.btrim(coalesce(v_item->>'reference_document_no', '')), '');
    v_amount := public.vendor_finance__internal_parse_positive_minor(v_item->>'amount_minor');
    v_reason := public.vendor_finance__internal_validate_reason(v_item->>'reason');
    v_apply_tax := case
      when v_item ? 'apply_tax' and pg_catalog.jsonb_typeof(v_item->'apply_tax') = 'boolean'
        then (v_item->>'apply_tax')::boolean
      else null
    end;
    v_req_tax_rate := case
      when v_item ? 'tax_rate_bps' and pg_catalog.jsonb_typeof(v_item->'tax_rate_bps') <> 'null'
        then (v_item->>'tax_rate_bps')::integer
      else null
    end;
    v_req_tax_amount := case
      when v_item ? 'tax_amount_minor' and pg_catalog.jsonb_typeof(v_item->'tax_amount_minor') <> 'null'
        then v_item->>'tax_amount_minor'
      else null
    end;
    v_settle_immediately := case
      when v_item ? 'settle_tax_immediately' and pg_catalog.jsonb_typeof(v_item->'settle_tax_immediately') = 'boolean'
        then (v_item->>'settle_tax_immediately')::boolean
      else false
    end;

    select p.*
      into v_project
      from public.direct_entry_projects p
     where p.project_id = v_project_id;

    v_proj_acct := public.vendor_finance__internal_resolve_active_project_accountant(v_project.project_id, v_today);

    if not coalesce((v_proj_acct->>'has_assignment')::boolean, false) then
      if v_record_scope = 'ASSIGNED_PROJECTS' then
        raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
          using errcode = '42501';
      end if;
      raise exception 'VENDOR_FINANCE_PROJECT_UNASSIGNED'
        using errcode = '40900';
    end if;

    v_active_acct_id := (v_proj_acct->>'accountant_user_id')::uuid;
    v_active_acct_name := v_proj_acct->>'accountant_display_name';

    if v_record_scope = 'ASSIGNED_PROJECTS' and v_active_acct_id <> p_app_user_id then
      raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
        using errcode = '42501';
    end if;

    if not coalesce((v_proj_acct->>'accountant_active')::boolean, false) then
      raise exception 'VENDOR_FINANCE_PROJECT_ACCOUNTANT_INACTIVE'
        using errcode = '40900';
    end if;

    if v_partner_kind = 'VENDOR' then
      select v.*
        into v_vendor
        from public.vendors v
       where v.vendor_id = v_partner_id;
      v_partner_name := v_vendor.display_name;
      v_partner_active := v_vendor.active;
      v_partner_tax_type := v_vendor.tax_type;
      v_partner_default_rate_bps := v_vendor.default_tax_rate_bps;
    else
      select c.*
        into v_collab
        from public.collaborators c
       where c.collaborator_id = v_partner_id;
      v_partner_name := v_collab.display_name;
      v_partner_active := v_collab.active;
      v_partner_tax_type := v_collab.tax_type;
      v_partner_default_rate_bps := v_collab.default_tax_rate_bps;
    end if;

    v_tax_info := public.vendor_finance__internal_resolve_entry_tax(
      v_entry_type,
      v_amount,
      v_partner_tax_type,
      v_partner_default_rate_bps,
      v_apply_tax,
      v_req_tax_rate,
      v_req_tax_amount
    );
    v_tax_rate_bps := (v_tax_info->>'tax_rate_bps')::integer;
    v_tax_amount := (v_tax_info->>'tax_amount_minor')::bigint;
    v_tax_delta := (v_tax_info->>'tax_signed_delta_minor')::bigint;

    if v_settle_immediately and (
      v_entry_type not in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE')
      or v_partner_tax_type is null
      or v_tax_amount <= 0
    ) then
      raise exception 'VENDOR_FINANCE_IMMEDIATE_TAX_SETTLE_INVALID'
        using errcode = '22023';
    end if;

    if not v_partner_active or not v_project.active then
      select exists (
               select 1
                 from public.vendor_finance_entries e
                where e.partner_kind = v_partner_kind
                  and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
                  and e.ledger_scope = 'PROJECT_ACCOUNTANT'
                  and e.project_id = v_project.project_id
                  and e.responsible_accountant_user_id = v_active_acct_id
                  and e.contract_type = v_contract_type
             )
        into v_has_entries;

      if not v_has_entries then
        if not v_project.active then
          raise exception 'VENDOR_FINANCE_PROJECT_INACTIVE'
            using errcode = '42200';
        end if;
        raise exception 'VENDOR_FINANCE_VENDOR_INACTIVE_ENTRY_FORBIDDEN'
          using errcode = '23514';
      end if;

      if v_entry_type not in ('PAYMENT_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE') then
        if not v_project.active then
          raise exception 'VENDOR_FINANCE_PROJECT_INACTIVE'
            using errcode = '42200';
        end if;
        raise exception 'VENDOR_FINANCE_VENDOR_INACTIVE_ENTRY_FORBIDDEN'
          using errcode = '23514';
      end if;
    end if;

    if v_entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE') then
      v_delta := v_amount;
    else
      v_delta := -v_amount;
    end if;

    select e.vendor_sequence, e.balance_after_minor
      into v_prev_seq, v_prev_balance
      from public.vendor_finance_entries e
     where e.partner_kind = v_partner_kind
       and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
       and e.ledger_scope = 'PROJECT_ACCOUNTANT'
       and e.project_id = v_project.project_id
       and e.responsible_accountant_user_id = v_active_acct_id
       and e.contract_type = v_contract_type
     order by e.vendor_sequence desc
     limit 1;

    if not found then
      v_prev_seq := 0;
      v_prev_balance := 0;
    end if;

    if v_entry_type = 'PAYMENT_RECORDED'
       and (v_prev_balance <= 0 or v_amount > v_prev_balance) then
      raise exception 'VENDOR_FINANCE_INSUFFICIENT_SUBLEDGER_PAYABLE'
        using errcode = '23514';
    end if;

    v_next_seq := v_prev_seq + 1;
    v_after_balance := public.vendor_finance__internal_checked_add_minor(v_prev_balance, v_delta);
    v_doc_no := public.vendor_finance__internal_next_document_no(v_effective_date);
    v_hash_hex := pg_catalog.md5(p_idempotency_key::text || ':row:' || v_idx::text);
    v_row_idempotency_key := (
      substr(v_hash_hex, 1, 8) || '-' ||
      substr(v_hash_hex, 9, 4) || '-4' ||
      substr(v_hash_hex, 14, 3) || '-a' ||
      substr(v_hash_hex, 18, 3) || '-' ||
      substr(v_hash_hex, 21, 12)
    )::uuid;

    insert into public.vendor_finance_entries (
      partner_kind,
      vendor_id,
      collaborator_id,
      tax_type_snapshot,
      tax_rate_bps_snapshot,
      tax_amount_minor,
      tax_signed_delta_minor,
      period_id,
      due_date,
      reference_document_no,
      ledger_scope,
      project_id,
      project_display_name_snapshot,
      responsible_accountant_user_id,
      responsible_accountant_display_name_snapshot,
      contract_type,
      vendor_sequence,
      entry_type,
      amount_minor,
      balance_delta_minor,
      balance_before_minor,
      balance_after_minor,
      effective_date,
      reason,
      document_no,
      vendor_display_name_snapshot,
      opening_batch_id,
      reverses_entry_id,
      created_by_user_id,
      created_by_display_name_snapshot,
      idempotency_key,
      request_fingerprint
    ) values (
      v_partner_kind,
      case when v_partner_kind = 'VENDOR' then v_partner_id else null end,
      case when v_partner_kind = 'COLLABORATOR' then v_partner_id else null end,
      v_partner_tax_type,
      v_tax_rate_bps,
      v_tax_amount,
      v_tax_delta,
      v_period_id,
      v_due_date,
      v_ref_doc_no,
      'PROJECT_ACCOUNTANT',
      v_project.project_id,
      v_project.display_name,
      v_active_acct_id,
      v_active_acct_name,
      v_contract_type,
      v_next_seq,
      v_entry_type,
      v_amount,
      v_delta,
      v_prev_balance,
      v_after_balance,
      v_effective_date,
      v_reason,
      v_doc_no,
      v_partner_name,
      null,
      null,
      p_app_user_id,
      v_actor_name,
      v_row_idempotency_key,
      p_request_fingerprint
    )
    returning * into v_inserted;

    insert into public.vendor_finance_audit_events (
      partner_kind,
      vendor_id,
      collaborator_id,
      project_id,
      period_id,
      entry_id,
      actor_user_id,
      authority_source,
      action,
      reason,
      metadata,
      idempotency_key
    ) values (
      v_partner_kind,
      case when v_partner_kind = 'VENDOR' then v_partner_id else null end,
      case when v_partner_kind = 'COLLABORATOR' then v_partner_id else null end,
      v_project.project_id,
      v_inserted.period_id,
      v_inserted.entry_id,
      p_app_user_id,
      v_authority_source,
      'ENTRY_RECORDED',
      v_reason,
      pg_catalog.jsonb_build_object(
        'partner_kind', v_partner_kind,
        'partner_id', v_partner_id,
        'document_no', v_inserted.document_no,
        'project_id', v_inserted.project_id,
        'period_id', v_inserted.period_id,
        'responsible_accountant_user_id', v_inserted.responsible_accountant_user_id,
        'contract_type', v_inserted.contract_type,
        'entry_type', v_inserted.entry_type,
        'tax_type_snapshot', v_inserted.tax_type_snapshot,
        'tax_rate_bps_snapshot', v_inserted.tax_rate_bps_snapshot,
        'tax_amount_minor', v_inserted.tax_amount_minor::text,
        'tax_signed_delta_minor', v_inserted.tax_signed_delta_minor::text,
        'due_date', case when v_inserted.due_date is null then null else v_inserted.due_date::text end,
        'reference_document_no', v_inserted.reference_document_no,
        'amount_minor', v_inserted.amount_minor::text,
        'balance_before_minor', v_inserted.balance_before_minor::text,
        'balance_delta_minor', v_inserted.balance_delta_minor::text,
        'balance_after_minor', v_inserted.balance_after_minor::text,
        'effective_date', v_inserted.effective_date::text,
        'batch_id', v_batch_id::text,
        'batch_row_index', v_idx
      ),
      v_row_idempotency_key
    );

    if v_settle_immediately and v_tax_amount > 0 then
      v_tax_doc_no := public.vendor_finance__internal_next_tax_document_no(v_effective_date);
      perform pg_catalog.set_config('vendor_finance.tax_settlement_write_marker', 'on', true);

      insert into public.vendor_finance_tax_settlements (
        document_no,
        settlement_kind,
        tax_type,
        paid_date,
        period_id,
        entry_count,
        total_tax_amount_minor,
        signed_tax_settled_minor,
        reference_document_no,
        reason,
        reverses_settlement_id,
        created_by_user_id,
        created_by_display_name_snapshot,
        idempotency_key,
        request_fingerprint
      ) values (
        v_tax_doc_no,
        'SETTLE',
        v_partner_tax_type,
        v_effective_date,
        v_period_id,
        1,
        v_tax_amount,
        v_tax_amount,
        v_ref_doc_no,
        v_reason,
        null,
        p_app_user_id,
        v_actor_name,
        v_row_idempotency_key,
        p_request_fingerprint
      )
      returning settlement_id into v_tax_settle_id;

      insert into public.vendor_finance_tax_settlement_items (
        settlement_id,
        entry_id,
        settlement_kind,
        tax_type,
        settled_tax_amount_minor,
        signed_settled_tax_minor,
        paid_date
      ) values (
        v_tax_settle_id,
        v_inserted.entry_id,
        'SETTLE',
        v_partner_tax_type,
        v_tax_amount,
        v_tax_amount,
        v_effective_date
      );

      insert into public.vendor_finance_audit_events (
        partner_kind,
        vendor_id,
        collaborator_id,
        project_id,
        period_id,
        entry_id,
        actor_user_id,
        authority_source,
        action,
        reason,
        metadata,
        idempotency_key
      ) values (
        v_inserted.partner_kind,
        v_inserted.vendor_id,
        v_inserted.collaborator_id,
        v_inserted.project_id,
        v_inserted.period_id,
        v_inserted.entry_id,
        p_app_user_id,
        v_authority_source,
        'TAX_SETTLEMENT_RECORDED',
        v_reason,
        pg_catalog.jsonb_build_object(
          'settlement_id', v_tax_settle_id,
          'tax_type', v_partner_tax_type,
          'tax_amount_minor', v_tax_amount::text,
          'paid_date', v_effective_date::text,
          'source', 'BATCH_IMPORT_IMMEDIATE'
        ),
        p_idempotency_key
      );
    end if;

    if v_delta > 0 then
      v_total_positive := public.vendor_finance__internal_checked_add_minor(v_total_positive, v_delta);
    else
      v_total_negative := public.vendor_finance__internal_checked_add_minor(v_total_negative, v_amount);
    end if;
    v_net_delta := public.vendor_finance__internal_checked_add_minor(v_net_delta, v_delta);
    v_total_tax := public.vendor_finance__internal_checked_add_minor(v_total_tax, v_tax_delta);

    v_entries_json := v_entries_json || pg_catalog.jsonb_build_array(
      public.vendor_finance__internal_entry_projection(v_inserted, v_auth)
    );
    v_entry_ids := v_entry_ids || pg_catalog.jsonb_build_array(v_inserted.entry_id::text);
    v_doc_nos := v_doc_nos || pg_catalog.jsonb_build_array(v_inserted.document_no);
  end loop;

  insert into public.vendor_finance_audit_events (
    partner_kind,
    vendor_id,
    collaborator_id,
    project_id,
    entry_id,
    actor_user_id,
    authority_source,
    action,
    reason,
    metadata,
    idempotency_key
  ) values (
    'VENDOR',
    null,
    null,
    null,
    null,
    p_app_user_id,
    v_authority_source,
    'ENTRIES_BATCH_RECORDED',
    v_batch_reason,
    pg_catalog.jsonb_build_object(
      'batch_id', v_batch_id::text,
      'entry_count', v_count,
      'entry_ids', v_entry_ids,
      'document_nos', v_doc_nos,
      'total_positive_minor', v_total_positive::text,
      'total_negative_minor', v_total_negative::text,
      'net_delta_minor', v_net_delta::text,
      'total_tax_minor', v_total_tax::text
    ),
    p_idempotency_key
  );

  v_base_payload := pg_catalog.jsonb_build_object(
    'batch_id', v_batch_id::text,
    'entry_count', v_count,
    'total_positive_minor', v_total_positive::text,
    'total_negative_minor', v_total_negative::text,
    'net_delta_minor', v_net_delta::text,
    'total_tax_minor', v_total_tax::text,
    'entries', v_entries_json
  );

  insert into public.vendor_finance_idempotency (
    actor_user_id,
    idempotency_key,
    action,
    request_fingerprint,
    result_payload
  ) values (
    p_app_user_id,
    p_idempotency_key,
    'RECORD_ENTRIES_BATCH',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;
revoke all on function public.vendor_finance_record_entries_batch(uuid, uuid, jsonb, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_record_entries_batch(uuid, uuid, jsonb, text, uuid, text)
  to service_role;

-- -----------------------------------------------------------------------------
-- 7. Tax Settlement Projection & Mutation RPCs (`SETTLE` & `REVERSAL`)
-- -----------------------------------------------------------------------------
create or replace function public.vendor_finance__internal_tax_settlement_projection(
  p_settlement public.vendor_finance_tax_settlements
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_reverses_doc_no text := null;
  v_reversed_by_id uuid := null;
  v_reversed_by_doc_no text := null;
  v_period_code text := null;
  v_period_label text := null;
  v_entry_ids jsonb := '[]'::jsonb;
begin
  if p_settlement.reverses_settlement_id is not null then
    select s.document_no
      into v_reverses_doc_no
      from public.vendor_finance_tax_settlements s
     where s.settlement_id = p_settlement.reverses_settlement_id;
  end if;

  select r.settlement_id, r.document_no
    into v_reversed_by_id, v_reversed_by_doc_no
    from public.vendor_finance_tax_settlements r
   where r.reverses_settlement_id = p_settlement.settlement_id;

  if p_settlement.period_id is not null then
    select p.period_code, p.label
      into v_period_code, v_period_label
      from public.finance_accounting_periods p
     where p.period_id = p_settlement.period_id;
  end if;

  select coalesce(pg_catalog.jsonb_agg(tsi.entry_id::text order by tsi.entry_id), '[]'::jsonb)
    into v_entry_ids
    from public.vendor_finance_tax_settlement_items tsi
   where tsi.settlement_id = p_settlement.settlement_id;

  return pg_catalog.jsonb_build_object(
    'settlement_id', p_settlement.settlement_id,
    'document_no', p_settlement.document_no,
    'settlement_kind', p_settlement.settlement_kind,
    'tax_type', p_settlement.tax_type,
    'tax_payee_kind', case p_settlement.tax_type
      when 'VAT' then 'PARTNER_VAT'
      else 'STATE_PIT'
    end,
    'paid_date', p_settlement.paid_date::text,
    'period_id', p_settlement.period_id,
    'period_code', v_period_code,
    'period_label', v_period_label,
    'entry_count', p_settlement.entry_count,
    'entry_ids', v_entry_ids,
    'total_tax_amount_minor', p_settlement.total_tax_amount_minor::text,
    'signed_tax_settled_minor', p_settlement.signed_tax_settled_minor::text,
    'reference_document_no', p_settlement.reference_document_no,
    'reason', p_settlement.reason,
    'reverses_settlement_id', p_settlement.reverses_settlement_id,
    'reverses_document_no', v_reverses_doc_no,
    'reversed_by_settlement_id', v_reversed_by_id,
    'reversed_by_document_no', v_reversed_by_doc_no,
    'created_by_display_name', p_settlement.created_by_display_name_snapshot,
    'created_at', pg_catalog.to_jsonb(p_settlement.created_at)
  );
end;
$function$;
revoke all on function public.vendor_finance__internal_tax_settlement_projection(public.vendor_finance_tax_settlements)
  from public, anon, authenticated, service_role;

create or replace function public.vendor_finance_settle_tax_entries_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_tax_type text,
  p_entry_ids uuid[],
  p_paid_date date,
  p_reason text,
  p_idempotency_key uuid,
  p_request_fingerprint text,
  p_period_id uuid default null,
  p_reference_document_no text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_authority_source text;
  v_existing_idem public.vendor_finance_idempotency%rowtype;
  v_tax_type text;
  v_sorted_ids uuid[];
  v_count integer;
  v_idx integer;
  v_eid uuid;
  v_entry public.vendor_finance_entries%rowtype;
  v_period_id uuid;
  v_reason text;
  v_ref_doc_no text := nullif(pg_catalog.btrim(coalesce(p_reference_document_no, '')), '');
  v_actor_name text;
  v_active_settled bigint;
  v_total_tax bigint := 0;
  v_doc_no text;
  v_inserted public.vendor_finance_tax_settlements%rowtype;
  v_entries_json jsonb := '[]'::jsonb;
  v_base_payload jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'record');

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'VENDOR_FINANCE_IDEMPOTENCY_INVALID'
      using errcode = '22023';
  end if;

  -- Lock DAG [0]: shared global accounting period lock
  perform pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('finance_accounting_periods_global')::bigint
  );

  -- Lock DAG [1]: idempotency lock
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('vfin_idem:' || p_app_user_id::text || ':' || p_idempotency_key::text, 0)
  );

  select i.*
    into v_existing_idem
    from public.vendor_finance_idempotency i
   where i.actor_user_id = p_app_user_id
     and i.idempotency_key = p_idempotency_key;

  if found then
    if v_existing_idem.action <> 'SETTLE_TAX_ENTRIES'
       or v_existing_idem.request_fingerprint <> p_request_fingerprint then
      raise exception 'VENDOR_FINANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;
    return v_existing_idem.result_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  v_tax_type := public.vendor_finance__internal_normalize_tax_type(p_tax_type);
  if v_tax_type is null then
    raise exception 'VENDOR_FINANCE_TAX_TYPE_INVALID'
      using errcode = '22023';
  end if;

  if p_paid_date is null
     or pg_catalog.date_part('year', p_paid_date)::integer not between 1970 and 2999
     or p_paid_date > (v_auth->>'authorization_date')::date then
    raise exception 'VENDOR_FINANCE_DATE_INVALID'
      using errcode = '22023';
  end if;

  if v_ref_doc_no is not null and (
    pg_catalog.length(v_ref_doc_no) > 128
    or v_ref_doc_no ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
  ) then
    raise exception 'VENDOR_FINANCE_REFERENCE_DOC_INVALID'
      using errcode = '22023';
  end if;

  if p_entry_ids is null or coalesce(pg_catalog.array_length(p_entry_ids, 1), 0) < 1 then
    raise exception 'VENDOR_FINANCE_TAX_SETTLEMENT_EMPTY'
      using errcode = '22023';
  end if;

  if exists (select 1 from pg_catalog.unnest(p_entry_ids) as u(eid) where u.eid is null) then
    raise exception 'VENDOR_FINANCE_ENTRY_INVALID'
      using errcode = '22023';
  end if;

  v_sorted_ids := array(
    select distinct u.eid
      from pg_catalog.unnest(p_entry_ids) as u(eid)
     order by u.eid asc
  );
  v_count := coalesce(pg_catalog.array_length(v_sorted_ids, 1), 0);
  if v_count <> pg_catalog.array_length(p_entry_ids, 1) then
    raise exception 'VENDOR_FINANCE_TAX_SETTLEMENT_DUPLICATE_ENTRY'
      using errcode = '22023';
  end if;
  if v_count > 200 then
    raise exception 'VENDOR_FINANCE_BATCH_LIMIT_EXCEEDED'
      using errcode = '22023';
  end if;

  v_period_id := public.vendor_finance__internal_assert_target_period_open(p_period_id, p_paid_date);
  v_reason := public.vendor_finance__internal_validate_reason(p_reason);

  v_auth := public.vendor_finance__internal_lock_actor_and_assert_authority(
    p_auth_subject,
    p_app_user_id,
    'record',
    array[]::uuid[]
  );
  v_authority_source := v_auth->>'authority_source';
  v_actor_name := public.vendor_finance__internal_actor_display_name(p_app_user_id);

  -- Lock DAG: partner locks (sorted) BEFORE entry-tax locks, matching update_entry_tax_v1 /
  -- reverse_entry ordering so audit-event FK checks on partner rows can never deadlock.
  perform public.vendor_finance__internal_lock_partner(lp.partner_kind, lp.partner_id)
     from (
       select distinct e.partner_kind, coalesce(e.vendor_id, e.collaborator_id) as partner_id
         from public.vendor_finance_entries e
        where e.entry_id = any(v_sorted_ids)
     ) lp
    order by lp.partner_kind, lp.partner_id;

  -- Acquire deterministic sorted advisory locks on every target tax entry
  for v_idx in 1 .. v_count loop
    v_eid := v_sorted_ids[v_idx];
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('vfin_tax_entry:' || v_eid::text, 0)
    );
  end loop;

  -- Validate every entry under lock
  for v_idx in 1 .. v_count loop
    v_eid := v_sorted_ids[v_idx];

    select e.*
      into v_entry
      from public.vendor_finance_entries e
     where e.entry_id = v_eid;

    if not found then
      raise exception 'VENDOR_FINANCE_ENTRY_NOT_FOUND'
        using errcode = 'P0002';
    end if;

    if not public.vendor_finance__internal_can_actor_write_subledger(
      v_auth,
      p_app_user_id,
      'record',
      v_entry.ledger_scope,
      v_entry.project_id,
      v_entry.responsible_accountant_user_id
    ) then
      raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
        using errcode = '42501';
    end if;

    if v_entry.entry_type not in ('OPENING_PAYABLE', 'DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE')
       or v_entry.tax_amount_minor <= 0
       or v_entry.tax_type_snapshot is distinct from v_tax_type then
      raise exception 'VENDOR_FINANCE_TAX_SETTLEMENT_ENTRY_INELIGIBLE'
        using errcode = '23514';
    end if;

    if exists (
      select 1
        from public.vendor_finance_entries rev
       where rev.reverses_entry_id = v_entry.entry_id
    ) then
      raise exception 'VENDOR_FINANCE_ENTRY_ALREADY_REVERSED'
        using errcode = '23505';
    end if;

    if p_paid_date < v_entry.effective_date then
      raise exception 'VENDOR_FINANCE_TAX_PAID_DATE_BEFORE_ENTRY'
        using errcode = '22023';
    end if;

    select coalesce(pg_catalog.sum(tsi.signed_settled_tax_minor), 0)::bigint
      into v_active_settled
      from public.vendor_finance_tax_settlement_items tsi
     where tsi.entry_id = v_entry.entry_id;

    if v_active_settled > 0 then
      raise exception 'VENDOR_FINANCE_TAX_ALREADY_SETTLED'
        using errcode = '23505';
    end if;

    v_total_tax := public.vendor_finance__internal_checked_add_minor(v_total_tax, v_entry.tax_amount_minor);
  end loop;

  v_doc_no := public.vendor_finance__internal_next_tax_document_no(p_paid_date);
  perform pg_catalog.set_config('vendor_finance.tax_settlement_write_marker', 'on', true);

  insert into public.vendor_finance_tax_settlements (
    document_no,
    settlement_kind,
    tax_type,
    paid_date,
    period_id,
    entry_count,
    total_tax_amount_minor,
    signed_tax_settled_minor,
    reference_document_no,
    reason,
    reverses_settlement_id,
    created_by_user_id,
    created_by_display_name_snapshot,
    idempotency_key,
    request_fingerprint
  ) values (
    v_doc_no,
    'SETTLE',
    v_tax_type,
    p_paid_date,
    v_period_id,
    v_count,
    v_total_tax,
    v_total_tax,
    v_ref_doc_no,
    v_reason,
    null,
    p_app_user_id,
    v_actor_name,
    p_idempotency_key,
    p_request_fingerprint
  )
  returning * into v_inserted;

  insert into public.vendor_finance_tax_settlement_items (
    settlement_id,
    entry_id,
    settlement_kind,
    tax_type,
    settled_tax_amount_minor,
    signed_settled_tax_minor,
    paid_date
  )
  select v_inserted.settlement_id,
         e.entry_id,
         'SETTLE',
         v_tax_type,
         e.tax_amount_minor,
         e.tax_amount_minor,
         p_paid_date
    from public.vendor_finance_entries e
   where e.entry_id = any(v_sorted_ids)
   order by e.entry_id asc;

  for v_idx in 1 .. v_count loop
    select e.* into v_entry from public.vendor_finance_entries e where e.entry_id = v_sorted_ids[v_idx];
    v_entries_json := v_entries_json || pg_catalog.jsonb_build_array(
      public.vendor_finance__internal_entry_projection(v_entry, v_auth)
    );
  end loop;

  insert into public.vendor_finance_audit_events (
    partner_kind,
    vendor_id,
    collaborator_id,
    project_id,
    period_id,
    entry_id,
    actor_user_id,
    authority_source,
    action,
    reason,
    metadata,
    idempotency_key
  ) values (
    case when v_count = 1 then v_entry.partner_kind else 'VENDOR' end,
    case when v_count = 1 and v_entry.partner_kind = 'VENDOR' then v_entry.vendor_id else null end,
    case when v_count = 1 and v_entry.partner_kind = 'COLLABORATOR' then v_entry.collaborator_id else null end,
    case when v_count = 1 then v_entry.project_id else null end,
    v_period_id,
    case when v_count = 1 then v_entry.entry_id else null end,
    p_app_user_id,
    v_authority_source,
    'TAX_SETTLEMENT_RECORDED',
    v_reason,
    pg_catalog.jsonb_build_object(
      'settlement_id', v_inserted.settlement_id,
      'document_no', v_inserted.document_no,
      'tax_type', v_inserted.tax_type,
      'paid_date', v_inserted.paid_date::text,
      'period_id', v_inserted.period_id,
      'entry_count', v_inserted.entry_count,
      'total_tax_amount_minor', v_inserted.total_tax_amount_minor::text,
      'reference_document_no', v_inserted.reference_document_no,
      'entry_ids', (
        select pg_catalog.jsonb_agg(eid::text order by eid)
          from pg_catalog.unnest(v_sorted_ids) as u(eid)
      )
    ),
    p_idempotency_key
  );

  v_base_payload := pg_catalog.jsonb_build_object(
    'settlement', public.vendor_finance__internal_tax_settlement_projection(v_inserted),
    'entries', v_entries_json
  );

  insert into public.vendor_finance_idempotency (
    actor_user_id,
    idempotency_key,
    action,
    request_fingerprint,
    result_payload
  ) values (
    p_app_user_id,
    p_idempotency_key,
    'SETTLE_TAX_ENTRIES',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;
revoke all on function public.vendor_finance_settle_tax_entries_v1(uuid, uuid, text, uuid[], date, text, uuid, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_settle_tax_entries_v1(uuid, uuid, text, uuid[], date, text, uuid, text, uuid, text)
  to service_role;

create or replace function public.vendor_finance_reverse_tax_settlement_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_settlement_id uuid,
  p_paid_date date default null,
  p_reason text default null,
  p_idempotency_key uuid default null,
  p_request_fingerprint text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_authority_source text;
  v_existing_idem public.vendor_finance_idempotency%rowtype;
  v_orig public.vendor_finance_tax_settlements%rowtype;
  v_paid_date date;
  v_period_id uuid;
  v_reason text;
  v_actor_name text;
  v_sorted_ids uuid[];
  v_count integer;
  v_idx integer;
  v_entry public.vendor_finance_entries%rowtype;
  v_existing_rev uuid;
  v_doc_no text;
  v_inserted public.vendor_finance_tax_settlements%rowtype;
  v_entries_json jsonb := '[]'::jsonb;
  v_base_payload jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'record');

  if p_idempotency_key is null
     or p_request_fingerprint is null
     or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'VENDOR_FINANCE_IDEMPOTENCY_INVALID'
      using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('finance_accounting_periods_global')::bigint
  );

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('vfin_idem:' || p_app_user_id::text || ':' || p_idempotency_key::text, 0)
  );

  select i.*
    into v_existing_idem
    from public.vendor_finance_idempotency i
   where i.actor_user_id = p_app_user_id
     and i.idempotency_key = p_idempotency_key;

  if found then
    if v_existing_idem.action <> 'REVERSE_TAX_SETTLEMENT'
       or v_existing_idem.request_fingerprint <> p_request_fingerprint then
      raise exception 'VENDOR_FINANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;
    return v_existing_idem.result_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if p_settlement_id is null then
    raise exception 'VENDOR_FINANCE_TAX_SETTLEMENT_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  v_paid_date := coalesce(p_paid_date, (v_auth->>'authorization_date')::date);
  if pg_catalog.date_part('year', v_paid_date)::integer not between 1970 and 2999
     or v_paid_date > (v_auth->>'authorization_date')::date then
    raise exception 'VENDOR_FINANCE_DATE_INVALID'
      using errcode = '22023';
  end if;

  v_reason := public.vendor_finance__internal_validate_reason(p_reason);

  select s.*
    into v_orig
    from public.vendor_finance_tax_settlements s
   where s.settlement_id = p_settlement_id;

  if not found then
    raise exception 'VENDOR_FINANCE_TAX_SETTLEMENT_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  if v_orig.settlement_kind <> 'SETTLE' then
    raise exception 'VENDOR_FINANCE_CANNOT_REVERSE_REVERSAL'
      using errcode = '23514';
  end if;

  if v_paid_date < v_orig.paid_date then
    raise exception 'VENDOR_FINANCE_REVERSAL_DATE_INVALID'
      using errcode = '22023';
  end if;

  v_period_id := public.vendor_finance__internal_assert_target_period_open(null, v_paid_date);

  v_auth := public.vendor_finance__internal_lock_actor_and_assert_authority(
    p_auth_subject,
    p_app_user_id,
    'record',
    array[]::uuid[]
  );
  v_authority_source := v_auth->>'authority_source';
  v_actor_name := public.vendor_finance__internal_actor_display_name(p_app_user_id);

  v_sorted_ids := array(
    select tsi.entry_id
      from public.vendor_finance_tax_settlement_items tsi
     where tsi.settlement_id = v_orig.settlement_id
     order by tsi.entry_id asc
  );
  v_count := coalesce(pg_catalog.array_length(v_sorted_ids, 1), 0);

  -- Lock DAG: partner locks (sorted) BEFORE entry-tax locks (same order as settle / edit / reverse_entry)
  perform public.vendor_finance__internal_lock_partner(lp.partner_kind, lp.partner_id)
     from (
       select distinct e.partner_kind, coalesce(e.vendor_id, e.collaborator_id) as partner_id
         from public.vendor_finance_entries e
        where e.entry_id = any(v_sorted_ids)
     ) lp
    order by lp.partner_kind, lp.partner_id;

  for v_idx in 1 .. v_count loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('vfin_tax_entry:' || v_sorted_ids[v_idx]::text, 0)
    );
  end loop;

  select r.settlement_id
    into v_existing_rev
    from public.vendor_finance_tax_settlements r
   where r.reverses_settlement_id = v_orig.settlement_id;

  if found then
    raise exception 'VENDOR_FINANCE_TAX_SETTLEMENT_ALREADY_REVERSED'
      using errcode = '23505';
  end if;

  for v_idx in 1 .. v_count loop
    select e.* into v_entry from public.vendor_finance_entries e where e.entry_id = v_sorted_ids[v_idx];
    if not public.vendor_finance__internal_can_actor_write_subledger(
      v_auth,
      p_app_user_id,
      'record',
      v_entry.ledger_scope,
      v_entry.project_id,
      v_entry.responsible_accountant_user_id
    ) then
      raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
        using errcode = '42501';
    end if;
  end loop;

  v_doc_no := public.vendor_finance__internal_next_tax_document_no(v_paid_date);
  perform pg_catalog.set_config('vendor_finance.tax_settlement_write_marker', 'on', true);

  insert into public.vendor_finance_tax_settlements (
    document_no,
    settlement_kind,
    tax_type,
    paid_date,
    period_id,
    entry_count,
    total_tax_amount_minor,
    signed_tax_settled_minor,
    reference_document_no,
    reason,
    reverses_settlement_id,
    created_by_user_id,
    created_by_display_name_snapshot,
    idempotency_key,
    request_fingerprint
  ) values (
    v_doc_no,
    'REVERSAL',
    v_orig.tax_type,
    v_paid_date,
    v_period_id,
    v_orig.entry_count,
    v_orig.total_tax_amount_minor,
    -v_orig.total_tax_amount_minor,
    v_orig.reference_document_no,
    v_reason,
    v_orig.settlement_id,
    p_app_user_id,
    v_actor_name,
    p_idempotency_key,
    p_request_fingerprint
  )
  returning * into v_inserted;

  insert into public.vendor_finance_tax_settlement_items (
    settlement_id,
    entry_id,
    settlement_kind,
    tax_type,
    settled_tax_amount_minor,
    signed_settled_tax_minor,
    paid_date
  )
  select v_inserted.settlement_id,
         tsi.entry_id,
         'REVERSAL',
         tsi.tax_type,
         tsi.settled_tax_amount_minor,
         -tsi.settled_tax_amount_minor,
         v_paid_date
    from public.vendor_finance_tax_settlement_items tsi
   where tsi.settlement_id = v_orig.settlement_id
   order by tsi.entry_id asc;

  for v_idx in 1 .. v_count loop
    select e.* into v_entry from public.vendor_finance_entries e where e.entry_id = v_sorted_ids[v_idx];
    v_entries_json := v_entries_json || pg_catalog.jsonb_build_array(
      public.vendor_finance__internal_entry_projection(v_entry, v_auth)
    );
  end loop;

  select s.* into v_orig from public.vendor_finance_tax_settlements s where s.settlement_id = v_orig.settlement_id;

  insert into public.vendor_finance_audit_events (
    partner_kind,
    vendor_id,
    collaborator_id,
    project_id,
    period_id,
    entry_id,
    actor_user_id,
    authority_source,
    action,
    reason,
    metadata,
    idempotency_key
  ) values (
    case when v_count = 1 then v_entry.partner_kind else 'VENDOR' end,
    case when v_count = 1 and v_entry.partner_kind = 'VENDOR' then v_entry.vendor_id else null end,
    case when v_count = 1 and v_entry.partner_kind = 'COLLABORATOR' then v_entry.collaborator_id else null end,
    case when v_count = 1 then v_entry.project_id else null end,
    v_period_id,
    case when v_count = 1 then v_entry.entry_id else null end,
    p_app_user_id,
    v_authority_source,
    'TAX_SETTLEMENT_REVERSED',
    v_reason,
    pg_catalog.jsonb_build_object(
      'settlement_id', v_inserted.settlement_id,
      'document_no', v_inserted.document_no,
      'reverses_settlement_id', v_orig.settlement_id,
      'reverses_document_no', v_orig.document_no,
      'tax_type', v_inserted.tax_type,
      'paid_date', v_inserted.paid_date::text,
      'total_tax_amount_minor', v_inserted.total_tax_amount_minor::text
    ),
    p_idempotency_key
  );

  v_base_payload := pg_catalog.jsonb_build_object(
    'reversal_settlement', public.vendor_finance__internal_tax_settlement_projection(v_inserted),
    'reversed_settlement', public.vendor_finance__internal_tax_settlement_projection(v_orig),
    'entries', v_entries_json
  );

  insert into public.vendor_finance_idempotency (
    actor_user_id,
    idempotency_key,
    action,
    request_fingerprint,
    result_payload
  ) values (
    p_app_user_id,
    p_idempotency_key,
    'REVERSE_TAX_SETTLEMENT',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;
revoke all on function public.vendor_finance_reverse_tax_settlement_v1(uuid, uuid, uuid, date, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_reverse_tax_settlement_v1(uuid, uuid, uuid, date, text, uuid, text)
  to service_role;

-- -----------------------------------------------------------------------------
-- 8. Read RPCs: Context Options, Get Vendor, List/Export Vendors, Tax Ledger & BoD Summary
-- -----------------------------------------------------------------------------
create or replace function public.vendor_finance_list_actor_context_options(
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
  v_auth jsonb;
  v_today date;
  v_vis text;
  v_projects jsonb;
  v_vendors jsonb;
  v_collaborators jsonb;
  v_partners jsonb;
  v_accountants jsonb;
  v_periods jsonb;
  v_has_legacy boolean := false;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'view');
  v_today := (v_auth->>'authorization_date')::date;
  v_vis := v_auth->>'visibility_scope';

  if v_vis = 'ALL' then
    select exists (
             select 1
               from public.vendor_finance_entries e
              where e.ledger_scope = 'LEGACY_UNALLOCATED'
             union all
             select 1
               from public.vendor_finance_reconciliations r
              where r.ledger_scope = 'LEGACY_UNALLOCATED'
           )
      into v_has_legacy;
  end if;

  with visible_project_ids as (
    select p.project_id
      from public.direct_entry_projects p
     where v_vis = 'ALL'
    union
    select pa.project_id
      from public.vendor_finance_project_accountants pa
     where v_vis = 'PROJECT_SCOPED'
       and pa.accountant_user_id = p_app_user_id
       and pa.valid_from <= v_today
       and (pa.valid_to is null or pa.valid_to > v_today)
       and (pa.valid_to is null or pa.valid_to > pa.valid_from)
       and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
    union
    select distinct e.project_id
      from public.vendor_finance_entries e
     where v_vis = 'PROJECT_SCOPED'
       and e.ledger_scope = 'PROJECT_ACCOUNTANT'
       and e.responsible_accountant_user_id = p_app_user_id
       and e.project_id is not null
    union
    select distinct r.project_id
      from public.vendor_finance_reconciliations r
     where v_vis = 'PROJECT_SCOPED'
       and r.ledger_scope = 'PROJECT_ACCOUNTANT'
       and r.responsible_accountant_user_id = p_app_user_id
       and r.project_id is not null
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'project_id', p.project_id,
               'display_name', p.display_name,
               'active', p.active,
               'active_accountant_ref', case
                 when v_vis = 'ALL' or (act_info->>'accountant_user_id')::uuid is not distinct from p_app_user_id
                   then act_info->'accountant_user_id'
                 else 'null'::jsonb
               end,
               'active_accountant_display_name', case
                 when v_vis = 'ALL' or (act_info->>'accountant_user_id')::uuid is not distinct from p_app_user_id
                   then act_info->'accountant_display_name'
                 else 'null'::jsonb
               end,
               'has_active_accountant', (
                 coalesce((act_info->>'has_assignment')::boolean, false)
                 and coalesce((act_info->>'accountant_active')::boolean, false)
               ),
               'can_record_for_project', (
                 coalesce((act_info->>'has_assignment')::boolean, false)
                 and coalesce((act_info->>'accountant_active')::boolean, false)
                 and (
                   (v_auth->>'record_scope') = 'ALL'
                   or (
                     (v_auth->>'record_scope') = 'ASSIGNED_PROJECTS'
                     and (act_info->>'accountant_user_id')::uuid is not distinct from p_app_user_id
                   )
                 )
               ),
               'can_reconcile_for_project', (
                 (v_auth->>'reconcile_scope') = 'ALL'
                 or (
                   (v_auth->>'reconcile_scope') = 'ASSIGNED_PROJECTS'
                   and coalesce((act_info->>'has_assignment')::boolean, false)
                   and coalesce((act_info->>'accountant_active')::boolean, false)
                   and (act_info->>'accountant_user_id')::uuid is not distinct from p_app_user_id
                 )
               )
             )
             order by (not p.active) asc, pg_catalog.lower(p.display_name) asc, p.project_id asc
           ),
           '[]'::jsonb
         )
    into v_projects
    from visible_project_ids vp
    join public.direct_entry_projects p on p.project_id = vp.project_id
    cross join lateral (
      select public.vendor_finance__internal_resolve_active_project_accountant(p.project_id, v_today) as act_info
    ) ai;

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'vendor_id', v.vendor_id,
               'display_name', v.display_name,
               'active', v.active,
               'tax_type', v.tax_type,
               'default_tax_rate_bps', v.default_tax_rate_bps,
               'account_username', pacc.username
             )
             order by (not v.active) asc, pg_catalog.lower(v.display_name) asc, v.vendor_id asc
           ),
           '[]'::jsonb
         )
    into v_vendors
    from public.vendors v
    left join public.partner_accounts pacc
      on pacc.partner_kind = 'VENDOR'
     and pacc.vendor_id = v.vendor_id
   where v.vendor_id <> '__system_vendor__'
     and (
       v_vis = 'ALL'
       or (v.active = true and exists (
         select 1 from public.vendor_finance_project_accountants pa
         join public.direct_entry_projects p on p.project_id = pa.project_id and p.active = true
         where pa.accountant_user_id = p_app_user_id
           and pa.valid_from <= v_today
           and (pa.valid_to is null or pa.valid_to > v_today)
           and (pa.valid_to is null or pa.valid_to > pa.valid_from)
           and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
       ))
       or exists (select 1 from public.vendor_finance_entries e where e.partner_kind = 'VENDOR' and e.vendor_id = v.vendor_id
         and e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id)
       or exists (select 1 from public.vendor_finance_reconciliations r where r.partner_kind = 'VENDOR' and r.vendor_id = v.vendor_id
         and r.ledger_scope = 'PROJECT_ACCOUNTANT' and r.responsible_accountant_user_id = p_app_user_id)
     );

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'collaborator_id', c.collaborator_id,
               'display_name', c.display_name,
               'active', c.active,
               'tax_type', c.tax_type,
               'default_tax_rate_bps', c.default_tax_rate_bps,
               'account_username', pacc.username
             )
             order by (not c.active) asc, pg_catalog.lower(c.display_name) asc, c.collaborator_id asc
           ),
           '[]'::jsonb
         )
    into v_collaborators
    from public.collaborators c
    left join public.partner_accounts pacc
      on pacc.partner_kind = 'COLLABORATOR'
     and pacc.collaborator_id = c.collaborator_id
   where c.collaborator_id <> '__system_vendor__'
     and (
       v_vis = 'ALL'
       or (c.active = true and exists (
         select 1 from public.vendor_finance_project_accountants pa
         join public.direct_entry_projects p on p.project_id = pa.project_id and p.active = true
         where pa.accountant_user_id = p_app_user_id
           and pa.valid_from <= v_today
           and (pa.valid_to is null or pa.valid_to > v_today)
           and (pa.valid_to is null or pa.valid_to > pa.valid_from)
           and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
       ))
       or exists (select 1 from public.vendor_finance_entries e where e.partner_kind = 'COLLABORATOR' and e.collaborator_id = c.collaborator_id
         and e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id)
       or exists (select 1 from public.vendor_finance_reconciliations r where r.partner_kind = 'COLLABORATOR' and r.collaborator_id = c.collaborator_id
         and r.ledger_scope = 'PROJECT_ACCOUNTANT' and r.responsible_accountant_user_id = p_app_user_id)
     );

  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'partner_kind', pt.partner_kind,
               'partner_id', pt.partner_id,
               'display_name', pt.display_name,
               'active', pt.active,
               'tax_type', pt.tax_type,
               'default_tax_rate_bps', pt.default_tax_rate_bps,
               'account_username', pt.account_username
             )
             order by (not pt.active) asc, pt.partner_kind asc, pg_catalog.lower(pt.display_name) asc, pt.partner_id asc
           ),
           '[]'::jsonb
         )
    into v_partners
    from (
      select 'VENDOR'::text as partner_kind,
             v.vendor_id as partner_id,
             v.display_name,
             v.active,
             v.tax_type,
             v.default_tax_rate_bps,
             pacc.username as account_username
        from public.vendors v
        left join public.partner_accounts pacc
          on pacc.partner_kind = 'VENDOR'
         and pacc.vendor_id = v.vendor_id
       where v.vendor_id <> '__system_vendor__'
         and (
           v_vis = 'ALL'
           or (v.active = true and exists (
             select 1 from public.vendor_finance_project_accountants pa
             join public.direct_entry_projects p on p.project_id = pa.project_id and p.active = true
             where pa.accountant_user_id = p_app_user_id
               and pa.valid_from <= v_today
               and (pa.valid_to is null or pa.valid_to > v_today)
               and (pa.valid_to is null or pa.valid_to > pa.valid_from)
               and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
           ))
           or exists (select 1 from public.vendor_finance_entries e where e.partner_kind = 'VENDOR' and e.vendor_id = v.vendor_id
             and e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id)
           or exists (select 1 from public.vendor_finance_reconciliations r where r.partner_kind = 'VENDOR' and r.vendor_id = v.vendor_id
             and r.ledger_scope = 'PROJECT_ACCOUNTANT' and r.responsible_accountant_user_id = p_app_user_id)
         )
      union all
      select 'COLLABORATOR'::text as partner_kind,
             c.collaborator_id as partner_id,
             c.display_name,
             c.active,
             c.tax_type,
             c.default_tax_rate_bps,
             pacc.username as account_username
        from public.collaborators c
        left join public.partner_accounts pacc
          on pacc.partner_kind = 'COLLABORATOR'
         and pacc.collaborator_id = c.collaborator_id
       where c.collaborator_id <> '__system_vendor__'
         and (
           v_vis = 'ALL'
           or (c.active = true and exists (
             select 1 from public.vendor_finance_project_accountants pa
             join public.direct_entry_projects p on p.project_id = pa.project_id and p.active = true
             where pa.accountant_user_id = p_app_user_id
               and pa.valid_from <= v_today
               and (pa.valid_to is null or pa.valid_to > v_today)
               and (pa.valid_to is null or pa.valid_to > pa.valid_from)
               and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
           ))
           or exists (select 1 from public.vendor_finance_entries e where e.partner_kind = 'COLLABORATOR' and e.collaborator_id = c.collaborator_id
             and e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id)
           or exists (select 1 from public.vendor_finance_reconciliations r where r.partner_kind = 'COLLABORATOR' and r.collaborator_id = c.collaborator_id
             and r.ledger_scope = 'PROJECT_ACCOUNTANT' and r.responsible_accountant_user_id = p_app_user_id)
         )
    ) pt;

  with visible_acct_ids as (
    select p_app_user_id as app_user_id
     where v_vis = 'PROJECT_SCOPED'
    union
    select distinct pa.accountant_user_id as app_user_id
      from public.vendor_finance_project_accountants pa
     where v_vis = 'ALL'
       and (pa.valid_to is null or pa.valid_to > pa.valid_from)
    union
    select distinct e.responsible_accountant_user_id as app_user_id
      from public.vendor_finance_entries e
     where v_vis = 'ALL'
       and e.ledger_scope = 'PROJECT_ACCOUNTANT'
       and e.responsible_accountant_user_id is not null
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'accountant_ref', va.app_user_id,
               'display_name', public.vendor_finance__internal_actor_display_name(va.app_user_id)
             )
             order by pg_catalog.lower(public.vendor_finance__internal_actor_display_name(va.app_user_id)), va.app_user_id
           ),
           '[]'::jsonb
         )
    into v_accountants
    from visible_acct_ids va;

  select coalesce(
           pg_catalog.jsonb_agg(
             public.vendor_finance__internal_period_projection(per, true)
             order by per.start_date desc, per.end_date desc
           ),
           '[]'::jsonb
         )
    into v_periods
    from public.finance_accounting_periods per;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_today::text,
    'allowed_actions', pg_catalog.jsonb_build_object(
      'visibility_scope', v_vis,
      'record_scope', v_auth->>'record_scope',
      'reconcile_scope', v_auth->>'reconcile_scope',
      'can_view', true,
      'can_record', coalesce((v_auth->>'can_record')::boolean, false),
      'can_reconcile', coalesce((v_auth->>'can_reconcile')::boolean, false),
      'can_manage_project_assignments', coalesce((v_auth->>'can_manage_project_assignments')::boolean, false),
      'can_manage_periods', coalesce((v_auth->>'can_manage_periods')::boolean, false),
      'can_manage_partner_tax_type', coalesce((v_auth->>'can_manage_partner_tax_type')::boolean, false),
      'can_view_shared_advance', coalesce((v_auth->>'can_view_shared_advance')::boolean, false),
      'can_fund_vendor_advance', coalesce((v_auth->>'can_fund_vendor_advance')::boolean, false),
      'can_record_vendor_refund', coalesce((v_auth->>'can_record_vendor_refund')::boolean, false),
      'can_apply_vendor_advance', coalesce((v_auth->>'can_apply_vendor_advance')::boolean, false)
    ),
    'has_legacy_unallocated', v_has_legacy,
    'projects', v_projects,
    'vendors', v_vendors,
    'collaborators', v_collaborators,
    'partners', v_partners,
    'accountants', v_accountants,
    'periods', v_periods
  );
end;
$function$;
revoke all on function public.vendor_finance_list_actor_context_options(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_list_actor_context_options(uuid, uuid)
  to service_role;

create or replace function public.vendor_finance_get_vendor(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_vendor_id text default null,
  p_project_id text default null,
  p_accountant_user_id uuid default null,
  p_ledger_scope text default null,
  p_contract_type text default null,
  p_partner_kind text default 'VENDOR',
  p_partner_id text default null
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
  v_record_scope text;
  v_can_view_shared boolean := false;
  v_partner_kind text := public.vendor_finance__internal_normalize_partner_kind(p_partner_kind, false);
  v_partner_id text := public.vendor_finance__internal_resolve_partner_id(p_partner_id, p_vendor_id);
  v_partner_display_name text;
  v_partner_active boolean := false;
  v_partner_tax_type text := null;
  v_partner_default_rate_bps integer := 0;
  v_shared_balance bigint := 0;
  v_shared_seq bigint := 0;
  v_shared_count integer := 0;
  v_sub_ledgers jsonb := '[]'::jsonb;
  v_sel jsonb := null;
  v_sel_scope text := null;
  v_sel_project_id text := null;
  v_sel_acct_id uuid := null;
  v_sel_contract_type text := null;
  v_sel_can_record boolean := false;
  v_sel_can_reconcile boolean := false;
  v_sel_project_active boolean := false;
  v_current_balance bigint := 0;
  v_latest_seq bigint := 0;
  v_entry_count integer := 0;
  v_has_opening boolean := false;
  v_sel_overdue_minor text := '0';
  v_sel_overdue_count integer := 0;
  v_total_overdue_minor text := '0';
  v_total_overdue_count integer := 0;
  v_sel_unpaid_tax_minor text := '0';
  v_sel_unpaid_vat_minor text := '0';
  v_sel_unpaid_tncn_minor text := '0';
  v_sel_unpaid_tax_count integer := 0;
  v_total_unpaid_tax_minor text := '0';
  v_total_unpaid_vat_minor text := '0';
  v_total_unpaid_tncn_minor text := '0';
  v_total_unpaid_tax_count integer := 0;
  v_totals jsonb;
  v_latest_rec jsonb := null;
  v_recent_recs jsonb := '[]'::jsonb;
  v_allowed_entry_types jsonb := '[]'::jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'view');
  v_today := (v_auth->>'authorization_date')::date;
  v_vis := v_auth->>'visibility_scope';
  v_record_scope := coalesce(v_auth->>'record_scope', 'NONE');
  v_can_view_shared := coalesce((v_auth->>'can_view_shared_advance')::boolean, false);

  if p_project_id is not null and p_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'VENDOR_FINANCE_PROJECT_INVALID'
      using errcode = '22023';
  end if;

  if p_ledger_scope is not null and p_ledger_scope not in ('PROJECT_ACCOUNTANT', 'LEGACY_UNALLOCATED') then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if p_contract_type is not null and p_contract_type not in ('SEASONAL', 'OFFICIAL', 'UNCLASSIFIED') then
    raise exception 'VENDOR_FINANCE_CONTRACT_TYPE_INVALID'
      using errcode = '22023';
  end if;

  if v_vis = 'PROJECT_SCOPED' and (
    p_ledger_scope = 'LEGACY_UNALLOCATED'
    or (p_accountant_user_id is not null and p_accountant_user_id <> p_app_user_id)
  ) then
    raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  if v_partner_kind = 'VENDOR' then
    select v.display_name, v.active, v.tax_type, v.default_tax_rate_bps
      into v_partner_display_name, v_partner_active, v_partner_tax_type, v_partner_default_rate_bps
      from public.vendors v
     where v.vendor_id = v_partner_id
       and v.vendor_id <> '__system_vendor__';
  else
    select c.display_name, c.active, c.tax_type, c.default_tax_rate_bps
      into v_partner_display_name, v_partner_active, v_partner_tax_type, v_partner_default_rate_bps
      from public.collaborators c
     where c.collaborator_id = v_partner_id
       and c.collaborator_id <> '__system_vendor__';
  end if;

  if not found then
    raise exception 'VENDOR_FINANCE_VENDOR_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  if v_can_view_shared then
    select coalesce(lat.balance_after_minor, 0)::bigint,
           coalesce(lat.vendor_advance_sequence, 0)::bigint,
           coalesce(cnt.cnt, 0)::integer
      into v_shared_balance, v_shared_seq, v_shared_count
      from (select 1) d
      left join lateral (
        select m.balance_after_minor, m.vendor_advance_sequence
          from public.vendor_finance_shared_advance_movements m
         where m.partner_kind = v_partner_kind
           and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id
         order by m.vendor_advance_sequence desc
         limit 1
      ) lat on true
      left join lateral (
        select count(*)::integer as cnt
          from public.vendor_finance_shared_advance_movements m
         where m.partner_kind = v_partner_kind
           and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id
      ) cnt on true;
  end if;

  with candidate_books as (
    select 'PROJECT_ACCOUNTANT'::text as ledger_scope,
           p.project_id,
           pa.accountant_user_id as accountant_ref,
           ct.contract_type
      from public.direct_entry_projects p
      join public.vendor_finance_project_accountants pa on pa.project_id = p.project_id
       and pa.valid_from <= v_today
       and (pa.valid_to is null or pa.valid_to > v_today)
       and (pa.valid_to is null or pa.valid_to > pa.valid_from)
       and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
      cross join (values ('SEASONAL'::text), ('OFFICIAL'::text)) as ct(contract_type)
     where p.active = true
       and v_partner_active = true
       and (
         p_project_id is not null
         or p_accountant_user_id is not null
         or p_ledger_scope = 'PROJECT_ACCOUNTANT'
         or p_contract_type in ('SEASONAL', 'OFFICIAL')
         or v_vis = 'PROJECT_SCOPED'
       )
       and (p_project_id is null or p.project_id = p_project_id)
       and (p_accountant_user_id is null or pa.accountant_user_id = p_accountant_user_id)
       and (v_vis = 'ALL' or pa.accountant_user_id = p_app_user_id)
    union
    select distinct e.ledger_scope,
           e.project_id,
           e.responsible_accountant_user_id as accountant_ref,
           e.contract_type
      from public.vendor_finance_entries e
     where e.partner_kind = v_partner_kind
       and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
       and (v_vis = 'ALL' or (e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id))
    union
    select distinct r.ledger_scope,
           r.project_id,
           r.responsible_accountant_user_id as accountant_ref,
           r.contract_type
      from public.vendor_finance_reconciliations r
     where r.partner_kind = v_partner_kind
       and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
       and (v_vis = 'ALL' or (r.ledger_scope = 'PROJECT_ACCOUNTANT' and r.responsible_accountant_user_id = p_app_user_id))
  ),
  active_entries as (
    select e.*,
           coalesce((
             select pg_catalog.sum(tsi.signed_settled_tax_minor)::numeric
               from public.vendor_finance_tax_settlement_items tsi
              where tsi.entry_id = e.entry_id
                and tsi.paid_date <= v_today
           ), 0::numeric) as settled_tax_num
      from public.vendor_finance_entries e
     where e.partner_kind = v_partner_kind
       and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
       and (v_vis = 'ALL' or (e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id))
       and e.effective_date <= v_today
       and e.entry_type <> 'REVERSAL'
       and not exists (
         select 1
           from public.vendor_finance_entries rev
          where rev.reverses_entry_id = e.entry_id
            and rev.effective_date <= v_today
       )
  ),
  subledger_tax as (
    select ae.ledger_scope,
           ae.project_id,
           ae.responsible_accountant_user_id as accountant_ref,
           ae.contract_type,
           greatest(
             0::numeric,
             coalesce(sum(ae.tax_signed_delta_minor::numeric) filter (where ae.tax_type_snapshot = 'VAT'), 0::numeric)
             - coalesce(sum(ae.settled_tax_num) filter (where ae.tax_type_snapshot = 'VAT'), 0::numeric)
           ) as unpaid_vat_num,
           greatest(
             0::numeric,
             coalesce(sum(ae.tax_signed_delta_minor::numeric) filter (where ae.tax_type_snapshot = 'TNCN'), 0::numeric)
             - coalesce(sum(ae.settled_tax_num) filter (where ae.tax_type_snapshot = 'TNCN'), 0::numeric)
           ) as unpaid_tncn_num,
           count(*) filter (
             where ae.tax_signed_delta_minor > 0
               and ae.settled_tax_num <= 0::numeric
           )::integer as unpaid_tax_entry_count
      from active_entries ae
     group by ae.ledger_scope, ae.project_id, ae.responsible_accountant_user_id, ae.contract_type
  ),
  subledger_reductions as (
    select ae.ledger_scope,
           ae.project_id,
           ae.responsible_accountant_user_id as accountant_ref,
           ae.contract_type,
           coalesce(sum(ae.amount_minor::numeric) filter (where ae.balance_delta_minor < 0), 0::numeric) as total_reduction_num
      from active_entries ae
     group by ae.ledger_scope, ae.project_id, ae.responsible_accountant_user_id, ae.contract_type
  ),
  charge_fifo as (
    select ae.ledger_scope,
           ae.project_id,
           ae.responsible_accountant_user_id as accountant_ref,
           ae.contract_type,
           ae.due_date,
           (
             ae.amount_minor::numeric - greatest(
               0::numeric,
               least(
                 ae.amount_minor::numeric,
                 coalesce(sr.total_reduction_num, 0::numeric) - (
                   sum(ae.amount_minor::numeric) over (
                     partition by ae.ledger_scope, ae.project_id, ae.responsible_accountant_user_id, ae.contract_type
                     order by ae.effective_date asc, ae.vendor_sequence asc
                     rows between unbounded preceding and current row
                   ) - ae.amount_minor::numeric
                 )
               )
             )
           ) as remaining_payable_num
      from active_entries ae
      left join subledger_reductions sr
        on sr.ledger_scope = ae.ledger_scope
       and sr.project_id is not distinct from ae.project_id
       and sr.accountant_ref is not distinct from ae.responsible_accountant_user_id
       and sr.contract_type = ae.contract_type
     where ae.balance_delta_minor > 0
  ),
  subledger_overdue as (
    select cf.ledger_scope,
           cf.project_id,
           cf.accountant_ref,
           cf.contract_type,
           coalesce(sum(cf.remaining_payable_num) filter (
             where cf.remaining_payable_num > 0 and cf.due_date is not null and cf.due_date < v_today
           ), 0::numeric) as overdue_payable_num,
           count(*) filter (
             where cf.remaining_payable_num > 0 and cf.due_date is not null and cf.due_date < v_today
           )::integer as overdue_entry_count
      from charge_fifo cf
     group by cf.ledger_scope, cf.project_id, cf.accountant_ref, cf.contract_type
  ),
  enriched as (
    select cb.ledger_scope,
           cb.project_id,
           p.display_name as project_display_name,
           coalesce(p.active, false) as project_active,
           cb.accountant_ref,
           case
             when cb.accountant_ref is null then null
             else public.vendor_finance__internal_actor_display_name(cb.accountant_ref)
           end as accountant_display_name,
           cb.contract_type,
           (
             cb.ledger_scope = 'PROJECT_ACCOUNTANT'
             and exists (
               select 1
                 from public.vendor_finance_project_accountants pa
                where pa.project_id = cb.project_id
                  and pa.accountant_user_id = cb.accountant_ref
                  and pa.valid_from <= v_today
                  and (pa.valid_to is null or pa.valid_to > v_today)
                  and (pa.valid_to is null or pa.valid_to > pa.valid_from)
                  and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
             )
           ) as is_active_assignment,
           coalesce(lat.balance_after_minor, 0)::bigint as current_balance_minor,
           coalesce(lat.vendor_sequence, 0)::bigint as latest_sequence,
           coalesce(cnt.entry_count, 0)::integer as entry_count,
           coalesce(cnt.has_opening, false) as has_opening_entry,
           coalesce(so.overdue_payable_num, 0::numeric) as overdue_payable_num,
           coalesce(so.overdue_entry_count, 0)::integer as overdue_entry_count,
           coalesce(st.unpaid_vat_num, 0::numeric) as unpaid_vat_num,
           coalesce(st.unpaid_tncn_num, 0::numeric) as unpaid_tncn_num,
           (coalesce(st.unpaid_vat_num, 0::numeric) + coalesce(st.unpaid_tncn_num, 0::numeric)) as unpaid_tax_num,
           coalesce(st.unpaid_tax_entry_count, 0)::integer as unpaid_tax_entry_count
      from candidate_books cb
      left join public.direct_entry_projects p on p.project_id = cb.project_id
      left join subledger_overdue so
        on so.ledger_scope = cb.ledger_scope
       and so.project_id is not distinct from cb.project_id
       and so.accountant_ref is not distinct from cb.accountant_ref
       and so.contract_type = cb.contract_type
      left join subledger_tax st
        on st.ledger_scope = cb.ledger_scope
       and st.project_id is not distinct from cb.project_id
       and st.accountant_ref is not distinct from cb.accountant_ref
       and st.contract_type = cb.contract_type
      left join lateral (
        select e.balance_after_minor, e.vendor_sequence
          from public.vendor_finance_entries e
         where e.partner_kind = v_partner_kind
           and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
           and e.ledger_scope = cb.ledger_scope
           and e.project_id is not distinct from cb.project_id
           and e.responsible_accountant_user_id is not distinct from cb.accountant_ref
           and e.contract_type = cb.contract_type
         order by e.vendor_sequence desc
         limit 1
      ) lat on true
      left join lateral (
        select count(*)::integer as entry_count,
               coalesce(bool_or(e.entry_type in ('OPENING_PAYABLE', 'OPENING_ADVANCE')), false) as has_opening
          from public.vendor_finance_entries e
         where e.partner_kind = v_partner_kind
           and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
           and e.ledger_scope = cb.ledger_scope
           and e.project_id is not distinct from cb.project_id
           and e.responsible_accountant_user_id is not distinct from cb.accountant_ref
           and e.contract_type = cb.contract_type
      ) cnt on true
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'partner_kind', v_partner_kind,
               'partner_id', v_partner_id,
               'ledger_scope', en.ledger_scope,
               'project_id', en.project_id,
               'project_display_name', en.project_display_name,
               'project_active', en.project_active,
               'accountant_ref', en.accountant_ref,
               'responsible_accountant_display_name', en.accountant_display_name,
               'contract_type', en.contract_type,
               'is_active_assignment', en.is_active_assignment,
               'current_balance_minor', en.current_balance_minor::text,
               'balance_direction', case
                 when en.current_balance_minor > 0 then 'PAYABLE'
                 when en.current_balance_minor < 0 then 'ADVANCE'
                 else 'BALANCED'
               end,
               'overdue_payable_minor', pg_catalog.trunc(en.overdue_payable_num, 0)::text,
               'overdue_entry_count', en.overdue_entry_count,
               'unpaid_tax_minor', pg_catalog.trunc(en.unpaid_tax_num, 0)::text,
               'unpaid_vat_tax_minor', pg_catalog.trunc(en.unpaid_vat_num, 0)::text,
               'unpaid_tncn_tax_minor', pg_catalog.trunc(en.unpaid_tncn_num, 0)::text,
               'unpaid_tax_entry_count', en.unpaid_tax_entry_count,
               'latest_sequence', en.latest_sequence,
               'entry_count', en.entry_count,
               'has_opening_entry', en.has_opening_entry,
               'eligible_for_opening', false,
               'can_record_entry', (
                 en.ledger_scope = 'PROJECT_ACCOUNTANT'
                 and en.contract_type in ('SEASONAL', 'OFFICIAL')
                 and en.is_active_assignment
                 and (en.entry_count > 0 or (v_partner_active and en.project_active))
                 and public.vendor_finance__internal_can_actor_write_subledger(
                   v_auth, p_app_user_id, 'record', en.ledger_scope, en.project_id, en.accountant_ref
                 )
               ),
               'can_apply_vendor_advance', (
                 en.ledger_scope = 'PROJECT_ACCOUNTANT'
                 and en.contract_type in ('SEASONAL', 'OFFICIAL')
                 and en.is_active_assignment
                 and en.current_balance_minor > 0
                 and coalesce((v_auth->>'can_apply_vendor_advance')::boolean, false)
                 and public.vendor_finance__internal_can_actor_write_subledger(
                   v_auth, p_app_user_id, 'record', en.ledger_scope, en.project_id, en.accountant_ref
                 )
               ),
               'can_reconcile', (
                 en.ledger_scope = 'PROJECT_ACCOUNTANT'
                 and (
                   en.entry_count > 0
                   or (en.contract_type in ('SEASONAL', 'OFFICIAL') and v_partner_active and en.project_active and en.is_active_assignment)
                   or exists (
                     select 1
                       from public.vendor_finance_reconciliations r
                      where r.partner_kind = v_partner_kind
                        and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
                        and r.ledger_scope = en.ledger_scope
                        and r.project_id is not distinct from en.project_id
                        and r.responsible_accountant_user_id is not distinct from en.accountant_ref
                        and r.contract_type = en.contract_type
                   )
                 )
                 and public.vendor_finance__internal_can_actor_write_subledger(
                   v_auth, p_app_user_id, 'reconcile', en.ledger_scope, en.project_id, en.accountant_ref
                 )
               ),
               'can_classify_contract_type', (
                 en.ledger_scope = 'PROJECT_ACCOUNTANT'
                 and en.contract_type = 'UNCLASSIFIED'
                 and en.entry_count > 0
                 and public.vendor_finance__internal_can_actor_write_subledger(
                   v_auth, p_app_user_id, 'record', en.ledger_scope, en.project_id, en.accountant_ref
                 )
                 and not exists (
                   select 1
                     from public.vendor_finance_subledger_classifications c
                    where c.partner_kind = v_partner_kind
                      and coalesce(c.vendor_id, c.collaborator_id) = v_partner_id
                      and c.project_id = en.project_id
                      and c.responsible_accountant_user_id = en.accountant_ref
                 )
               ),
               'classification', public.vendor_finance__internal_classification_projection(
                 v_partner_id,
                 en.project_id,
                 en.accountant_ref,
                 en.contract_type,
                 v_partner_kind
               )
             )
             order by
               (en.ledger_scope <> 'PROJECT_ACCOUNTANT') asc,
               (not en.is_active_assignment) asc,
               (en.entry_count = 0) asc,
               pg_catalog.lower(coalesce(en.project_display_name, '')) asc,
               coalesce(en.project_id, '') asc,
               pg_catalog.lower(coalesce(en.accountant_display_name, '')) asc,
               case en.contract_type
                 when 'SEASONAL' then 1
                 when 'OFFICIAL' then 2
                 else 3
               end asc
           ),
           '[]'::jsonb
         ),
         pg_catalog.trunc(coalesce(sum(en.overdue_payable_num), 0::numeric), 0)::text,
         coalesce(sum(en.overdue_entry_count), 0)::integer,
         pg_catalog.trunc(coalesce(sum(en.unpaid_tax_num), 0::numeric), 0)::text,
         pg_catalog.trunc(coalesce(sum(en.unpaid_vat_num), 0::numeric), 0)::text,
         pg_catalog.trunc(coalesce(sum(en.unpaid_tncn_num), 0::numeric), 0)::text,
         coalesce(sum(en.unpaid_tax_entry_count), 0)::integer
    into v_sub_ledgers,
         v_total_overdue_minor,
         v_total_overdue_count,
         v_total_unpaid_tax_minor,
         v_total_unpaid_vat_minor,
         v_total_unpaid_tncn_minor,
         v_total_unpaid_tax_count
    from enriched en;

  if v_vis = 'PROJECT_SCOPED' and pg_catalog.jsonb_array_length(v_sub_ledgers) = 0 then
    raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  if p_ledger_scope is not null
     or p_project_id is not null
     or p_accountant_user_id is not null
     or p_contract_type is not null then
    select item
      into v_sel
      from pg_catalog.jsonb_array_elements(v_sub_ledgers) as item
     where (p_ledger_scope is null or (item->>'ledger_scope') = p_ledger_scope)
       and (p_project_id is null or (item->>'project_id') = p_project_id)
       and (
         p_accountant_user_id is null
         or nullif(item->>'accountant_ref', '')::uuid = p_accountant_user_id
       )
       and (p_contract_type is null or (item->>'contract_type') = p_contract_type)
     limit 1;

    if v_sel is null then
      if v_vis = 'PROJECT_SCOPED' then
        raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
          using errcode = '42501';
      end if;
      raise exception 'VENDOR_FINANCE_SUBLEDGER_NOT_FOUND'
        using errcode = 'P0002';
    end if;
  elsif pg_catalog.jsonb_array_length(v_sub_ledgers) > 0 then
    v_sel := v_sub_ledgers->0;
  end if;

  if v_sel is not null then
    v_sel_scope := v_sel->>'ledger_scope';
    v_sel_project_id := v_sel->>'project_id';
    v_sel_acct_id := nullif(v_sel->>'accountant_ref', '')::uuid;
    v_sel_contract_type := v_sel->>'contract_type';
    v_sel_can_record := coalesce((v_sel->>'can_record_entry')::boolean, false);
    v_sel_can_reconcile := coalesce((v_sel->>'can_reconcile')::boolean, false);
    v_sel_project_active := coalesce((v_sel->>'project_active')::boolean, false);
    v_current_balance := (v_sel->>'current_balance_minor')::bigint;
    v_latest_seq := (v_sel->>'latest_sequence')::bigint;
    v_sel_overdue_minor := coalesce(v_sel->>'overdue_payable_minor', '0');
    v_sel_overdue_count := coalesce((v_sel->>'overdue_entry_count')::integer, 0);
    v_sel_unpaid_tax_minor := coalesce(v_sel->>'unpaid_tax_minor', '0');
    v_sel_unpaid_vat_minor := coalesce(v_sel->>'unpaid_vat_tax_minor', '0');
    v_sel_unpaid_tncn_minor := coalesce(v_sel->>'unpaid_tncn_tax_minor', '0');
    v_sel_unpaid_tax_count := coalesce((v_sel->>'unpaid_tax_entry_count')::integer, 0);

    with entry_rows as (
      select e.*,
             exists (
               select 1
                 from public.vendor_finance_entries rev
                where rev.reverses_entry_id = e.entry_id
             ) as is_reversed,
             coalesce((
               select pg_catalog.sum(tsi.signed_settled_tax_minor)::numeric
                 from public.vendor_finance_tax_settlement_items tsi
                where tsi.entry_id = e.entry_id
             ), 0::numeric) as settled_tax_num
        from public.vendor_finance_entries e
       where e.partner_kind = v_partner_kind
         and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
         and e.ledger_scope = v_sel_scope
         and e.project_id is not distinct from v_sel_project_id
         and e.responsible_accountant_user_id is not distinct from v_sel_acct_id
         and e.contract_type = v_sel_contract_type
    )
    select count(*)::integer,
           coalesce(bool_or(er.entry_type in ('OPENING_PAYABLE', 'OPENING_ADVANCE')), false),
           pg_catalog.jsonb_build_object(
             'opening_payable_minor', pg_catalog.trunc(coalesce(sum(er.amount_minor::numeric) filter (where er.entry_type = 'OPENING_PAYABLE' and not er.is_reversed), 0::numeric), 0)::text,
             'opening_advance_minor', pg_catalog.trunc(coalesce(sum(er.amount_minor::numeric) filter (where er.entry_type = 'OPENING_ADVANCE' and not er.is_reversed), 0::numeric), 0)::text,
             'debt_recorded_minor', pg_catalog.trunc(coalesce(sum(er.amount_minor::numeric) filter (where er.entry_type = 'DEBT_RECORDED' and not er.is_reversed), 0::numeric), 0)::text,
             'payroll_recorded_minor', pg_catalog.trunc(coalesce(sum(er.amount_minor::numeric) filter (where er.entry_type = 'PAYROLL_RECORDED' and not er.is_reversed), 0::numeric), 0)::text,
             'payment_recorded_minor', pg_catalog.trunc(coalesce(sum(er.amount_minor::numeric) filter (where er.entry_type = 'PAYMENT_RECORDED' and not er.is_reversed), 0::numeric), 0)::text,
             'advance_recorded_minor', pg_catalog.trunc(coalesce(sum(er.amount_minor::numeric) filter (where er.entry_type = 'ADVANCE_RECORDED' and not er.is_reversed), 0::numeric), 0)::text,
             'advance_offset_recorded_minor', pg_catalog.trunc(coalesce(sum(er.amount_minor::numeric) filter (where er.entry_type = 'ADVANCE_OFFSET_RECORDED' and not er.is_reversed), 0::numeric), 0)::text,
             'adjustment_increase_minor', pg_catalog.trunc(coalesce(sum(er.amount_minor::numeric) filter (where er.entry_type = 'ADJUSTMENT_INCREASE' and not er.is_reversed), 0::numeric), 0)::text,
             'adjustment_decrease_minor', pg_catalog.trunc(coalesce(sum(er.amount_minor::numeric) filter (where er.entry_type = 'ADJUSTMENT_DECREASE' and not er.is_reversed), 0::numeric), 0)::text,
             'tax_incurred_minor', pg_catalog.trunc(greatest(0::numeric, coalesce(sum(er.tax_signed_delta_minor::numeric) filter (where er.entry_type <> 'REVERSAL' and not er.is_reversed), 0::numeric)), 0)::text,
             'tax_paid_minor', pg_catalog.trunc(greatest(0::numeric, coalesce(sum(er.settled_tax_num) filter (where er.entry_type <> 'REVERSAL' and not er.is_reversed), 0::numeric)), 0)::text,
             'unpaid_tax_minor', v_sel_unpaid_tax_minor,
             'reversed_entry_count', count(*) filter (where er.entry_type = 'REVERSAL')::integer
           )
      into v_entry_count, v_has_opening, v_totals
      from entry_rows er;

    select coalesce(
             pg_catalog.jsonb_agg(
               public.vendor_finance__internal_reconciliation_projection(page_rec.rec_row, v_auth)
               order by page_rec.as_of_date desc, page_rec.created_at desc, page_rec.reconciliation_id desc
             ),
             '[]'::jsonb
           )
      into v_recent_recs
      from (
        select r as rec_row, r.as_of_date, r.created_at, r.reconciliation_id
          from public.vendor_finance_reconciliations r
         where r.partner_kind = v_partner_kind
           and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
           and r.ledger_scope = v_sel_scope
           and r.project_id is not distinct from v_sel_project_id
           and r.responsible_accountant_user_id is not distinct from v_sel_acct_id
           and r.contract_type = v_sel_contract_type
         order by r.as_of_date desc, r.created_at desc, r.reconciliation_id desc
         limit 10
      ) page_rec;

    if pg_catalog.jsonb_array_length(v_recent_recs) > 0 then
      v_latest_rec := v_recent_recs->0;
    end if;

    if not v_sel_can_record then
      v_allowed_entry_types := '[]'::jsonb;
    elsif v_partner_active and v_sel_project_active then
      v_allowed_entry_types := '["DEBT_RECORDED","PAYROLL_RECORDED","PAYMENT_RECORDED","ADJUSTMENT_INCREASE","ADJUSTMENT_DECREASE"]'::jsonb;
    else
      v_allowed_entry_types := '["PAYMENT_RECORDED","ADJUSTMENT_INCREASE","ADJUSTMENT_DECREASE"]'::jsonb;
    end if;
  else
    v_totals := pg_catalog.jsonb_build_object(
      'opening_payable_minor', '0',
      'opening_advance_minor', '0',
      'debt_recorded_minor', '0',
      'payroll_recorded_minor', '0',
      'payment_recorded_minor', '0',
      'advance_recorded_minor', '0',
      'advance_offset_recorded_minor', '0',
      'adjustment_increase_minor', '0',
      'adjustment_decrease_minor', '0',
      'tax_incurred_minor', '0',
      'tax_paid_minor', '0',
      'unpaid_tax_minor', '0',
      'reversed_entry_count', 0
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_auth->>'authorization_date',
    'allowed_actions', pg_catalog.jsonb_build_object(
      'visibility_scope', v_vis,
      'can_view', true,
      'can_record', v_sel_can_record,
      'can_reconcile', v_sel_can_reconcile,
      'can_manage_project_assignments', coalesce((v_auth->>'can_manage_project_assignments')::boolean, false),
      'can_manage_periods', coalesce((v_auth->>'can_manage_periods')::boolean, false),
      'can_manage_partner_tax_type', coalesce((v_auth->>'can_manage_partner_tax_type')::boolean, false),
      'can_view_shared_advance', v_can_view_shared,
      'can_fund_vendor_advance', coalesce((v_auth->>'can_fund_vendor_advance')::boolean, false),
      'can_record_vendor_refund', coalesce((v_auth->>'can_record_vendor_refund')::boolean, false),
      'can_apply_vendor_advance', (
        v_sel_can_record
        and coalesce((v_auth->>'can_apply_vendor_advance')::boolean, false)
      ),
      'allowed_entry_types', v_allowed_entry_types
    ),
    'selected_sub_ledger', v_sel,
    'sub_ledgers', v_sub_ledgers,
    'partner', pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'display_name', v_partner_display_name,
      'active', v_partner_active,
      'tax_type', v_partner_tax_type,
      'default_tax_rate_bps', v_partner_default_rate_bps
    ),
    'vendor', pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'vendor_id', v_partner_id,
      'display_name', v_partner_display_name,
      'active', v_partner_active,
      'tax_type', v_partner_tax_type,
      'default_tax_rate_bps', v_partner_default_rate_bps,
      'shared_advance_balance_minor', v_shared_balance::text,
      'shared_advance_latest_sequence', v_shared_seq,
      'shared_advance_movement_count', v_shared_count,
      'current_balance_minor', v_current_balance::text,
      'balance_direction', case
        when v_current_balance > 0 then 'PAYABLE'
        when v_current_balance < 0 then 'ADVANCE'
        else 'BALANCED'
      end,
      'overdue_payable_minor', v_sel_overdue_minor,
      'overdue_entry_count', v_sel_overdue_count,
      'total_overdue_payable_minor', v_total_overdue_minor,
      'total_overdue_entry_count', v_total_overdue_count,
      'unpaid_tax_minor', v_sel_unpaid_tax_minor,
      'unpaid_vat_tax_minor', v_sel_unpaid_vat_minor,
      'unpaid_tncn_tax_minor', v_sel_unpaid_tncn_minor,
      'unpaid_tax_entry_count', v_sel_unpaid_tax_count,
      'total_unpaid_tax_minor', v_total_unpaid_tax_minor,
      'total_unpaid_vat_tax_minor', v_total_unpaid_vat_minor,
      'total_unpaid_tncn_tax_minor', v_total_unpaid_tncn_minor,
      'total_unpaid_tax_entry_count', v_total_unpaid_tax_count,
      'latest_sequence', v_latest_seq,
      'entry_count', coalesce(v_entry_count, 0),
      'has_opening_entry', coalesce(v_has_opening, false),
      'eligible_for_opening', false,
      'totals', v_totals,
      'latest_reconciliation', v_latest_rec,
      'recent_reconciliations', v_recent_recs
    )
  );
end;
$function$;
revoke all on function public.vendor_finance_get_vendor(uuid, uuid, text, text, uuid, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_get_vendor(uuid, uuid, text, text, uuid, text, text, text, text)
  to service_role;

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
       or pr.partner_id ilike '%' || v_search || '%'
       or pr.display_name ilike '%' || v_search || '%'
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
         or sr.project_id ilike '%' || v_search || '%'
         or sr.project_display_name ilike '%' || v_search || '%'
         or sr.partner_id ilike '%' || v_search || '%'
         or sr.partner_display_name ilike '%' || v_search || '%'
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
$function$;
revoke all on function public.vendor_finance_list_vendors(
  uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean, text, uuid, text, date, date
) from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_list_vendors(
  uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean, text, uuid, text, date, date
) to service_role;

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
                 'default_tax_rate_bps', (c.item->>'default_tax_rate_bps')::integer,
                 'active', (c.item->>'active')::boolean,
                 'sub_ledger_count', (c.item->>'sub_ledger_count')::integer,
                 'opening_balance_total_minor', c.item->>'opening_balance_total_minor',
                 'period_payable_total_minor', c.item->>'period_payable_total_minor',
                 'period_tax_total_minor', c.item->>'period_tax_total_minor',
                 'period_vat_tax_total_minor', c.item->>'period_vat_tax_total_minor',
                 'period_tncn_tax_total_minor', c.item->>'period_tncn_tax_total_minor',
                 'period_tax_paid_total_minor', c.item->>'period_tax_paid_total_minor',
                 'unpaid_tax_minor', c.item->>'unpaid_tax_minor',
                 'unpaid_vat_tax_minor', c.item->>'unpaid_vat_tax_minor',
                 'unpaid_tncn_tax_minor', c.item->>'unpaid_tncn_tax_minor',
                 'unpaid_tax_entry_count', (c.item->>'unpaid_tax_entry_count')::integer,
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
                 'period_tax_total_minor', c.item->>'period_tax_total_minor',
                 'period_vat_tax_total_minor', c.item->>'period_vat_tax_total_minor',
                 'period_tncn_tax_total_minor', c.item->>'period_tncn_tax_total_minor',
                 'period_tax_paid_total_minor', c.item->>'period_tax_paid_total_minor',
                 'unpaid_tax_minor', c.item->>'unpaid_tax_minor',
                 'unpaid_vat_tax_minor', c.item->>'unpaid_vat_tax_minor',
                 'unpaid_tncn_tax_minor', c.item->>'unpaid_tncn_tax_minor',
                 'unpaid_tax_entry_count', (c.item->>'unpaid_tax_entry_count')::integer,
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

create or replace function public.vendor_finance_list_tax_ledger_items_v1(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_tax_type text default 'all',
  p_settlement_status text default 'UNPAID',
  p_partner_kind text default 'ALL',
  p_partner_id text default null,
  p_project_id text default null,
  p_period_id uuid default null,
  p_from_date date default null,
  p_to_date date default null,
  p_limit integer default 200
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_vis text;
  v_today date;
  v_tax_type text := nullif(pg_catalog.btrim(coalesce(p_tax_type, 'all')), '');
  v_status text := pg_catalog.upper(nullif(pg_catalog.btrim(coalesce(p_settlement_status, 'UNPAID')), ''));
  v_partner_kind text := public.vendor_finance__internal_normalize_partner_kind(p_partner_kind, true);
  v_partner_id text := nullif(pg_catalog.btrim(coalesce(p_partner_id, '')), '');
  v_summary jsonb;
  v_items jsonb := '[]'::jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'view');
  v_vis := v_auth->>'visibility_scope';
  v_today := (v_auth->>'authorization_date')::date;

  if p_limit is null or p_limit < 1 or p_limit > 200 then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if v_tax_type is null or pg_catalog.lower(v_tax_type) = 'all' then
    v_tax_type := 'all';
  elsif pg_catalog.upper(v_tax_type) in ('VAT', 'TNCN') then
    v_tax_type := pg_catalog.upper(v_tax_type);
  else
    raise exception 'VENDOR_FINANCE_TAX_TYPE_INVALID'
      using errcode = '22023';
  end if;

  if v_status is null then
    v_status := 'UNPAID';
  end if;
  if v_status not in ('ALL', 'UNPAID', 'PAID') then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if p_project_id is not null and p_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'VENDOR_FINANCE_PROJECT_INVALID'
      using errcode = '22023';
  end if;

  if v_partner_id is not null and (
    v_partner_id = '__system_vendor__'
    or v_partner_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$'
  ) then
    raise exception 'VENDOR_FINANCE_VENDOR_INVALID'
      using errcode = '22023';
  end if;

  if (p_from_date is not null) <> (p_to_date is not null)
     or (p_from_date is not null and p_to_date < p_from_date) then
    raise exception 'VENDOR_FINANCE_DATE_INVALID'
      using errcode = '22023';
  end if;

  with eligible_entries as (
    select e.*,
           coalesce(e.vendor_id, e.collaborator_id) as resolved_partner_id,
           ep.period_code,
           ep.label as period_label,
           act_settle.settlement_id as active_settlement_id,
           act_settle.document_no as active_settlement_doc_no,
           act_settle.paid_date as active_paid_date,
           case when act_settle.settlement_id is not null then 'PAID' else 'UNPAID' end as settlement_status,
           public.vendor_finance__internal_can_actor_write_subledger(
             v_auth,
             p_app_user_id,
             'record',
             e.ledger_scope,
             e.project_id,
             e.responsible_accountant_user_id
           ) as can_write
      from public.vendor_finance_entries e
      left join public.finance_accounting_periods ep
        on ep.period_id = e.period_id
      left join lateral (
        select s.settlement_id, s.document_no, s.paid_date
          from public.vendor_finance_tax_settlement_items tsi
          join public.vendor_finance_tax_settlements s
            on s.settlement_id = tsi.settlement_id
         where tsi.entry_id = e.entry_id
           and s.settlement_kind = 'SETTLE'
           and not exists (
             select 1
               from public.vendor_finance_tax_settlements rev
              where rev.reverses_settlement_id = s.settlement_id
           )
         order by s.created_at desc
         limit 1
      ) act_settle on true
     where e.entry_type in ('OPENING_PAYABLE', 'DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE')
       and e.tax_amount_minor > 0
       and e.tax_type_snapshot in ('VAT', 'TNCN')
       and not exists (
         select 1
           from public.vendor_finance_entries rev
          where rev.reverses_entry_id = e.entry_id
       )
       and (v_vis = 'ALL' or (e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id))
       and (v_tax_type = 'all' or e.tax_type_snapshot = v_tax_type)
       and (v_partner_kind = 'ALL' or e.partner_kind = v_partner_kind)
       and (v_partner_id is null or coalesce(e.vendor_id, e.collaborator_id) = v_partner_id)
       and (p_project_id is null or e.project_id = p_project_id)
       and (p_period_id is null or e.period_id = p_period_id)
       and (p_from_date is null or (e.effective_date >= p_from_date and e.effective_date <= p_to_date))
  ),
  filtered as (
    select ee.*
      from eligible_entries ee
     where v_status = 'ALL' or ee.settlement_status = v_status
  )
  select pg_catalog.jsonb_build_object(
           'unpaid_total_minor', pg_catalog.trunc(coalesce(sum(ee.tax_amount_minor::numeric) filter (where ee.settlement_status = 'UNPAID'), 0::numeric), 0)::text,
           'unpaid_vat_minor', pg_catalog.trunc(coalesce(sum(ee.tax_amount_minor::numeric) filter (where ee.settlement_status = 'UNPAID' and ee.tax_type_snapshot = 'VAT'), 0::numeric), 0)::text,
           'unpaid_tncn_minor', pg_catalog.trunc(coalesce(sum(ee.tax_amount_minor::numeric) filter (where ee.settlement_status = 'UNPAID' and ee.tax_type_snapshot = 'TNCN'), 0::numeric), 0)::text,
           'paid_total_minor', pg_catalog.trunc(coalesce(sum(ee.tax_amount_minor::numeric) filter (where ee.settlement_status = 'PAID'), 0::numeric), 0)::text,
           'paid_vat_minor', pg_catalog.trunc(coalesce(sum(ee.tax_amount_minor::numeric) filter (where ee.settlement_status = 'PAID' and ee.tax_type_snapshot = 'VAT'), 0::numeric), 0)::text,
           'paid_tncn_minor', pg_catalog.trunc(coalesce(sum(ee.tax_amount_minor::numeric) filter (where ee.settlement_status = 'PAID' and ee.tax_type_snapshot = 'TNCN'), 0::numeric), 0)::text,
           'unpaid_count', count(*) filter (where ee.settlement_status = 'UNPAID')::integer,
           'paid_count', count(*) filter (where ee.settlement_status = 'PAID')::integer
         ),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'entry_id', f.entry_id,
                        'document_no', f.document_no,
                        'entry_type', f.entry_type,
                        'partner_kind', f.partner_kind,
                        'partner_id', f.resolved_partner_id,
                        'partner_display_name', f.vendor_display_name_snapshot,
                        'project_id', f.project_id,
                        'project_display_name', f.project_display_name_snapshot,
                        'contract_type', f.contract_type,
                        'period_id', f.period_id,
                        'period_code', f.period_code,
                        'period_label', f.period_label,
                        'effective_date', f.effective_date::text,
                        'base_amount_minor', f.amount_minor::text,
                        'tax_type', f.tax_type_snapshot,
                        'tax_payee_kind', case f.tax_type_snapshot
                          when 'VAT' then 'PARTNER_VAT'
                          else 'STATE_PIT'
                        end,
                        'tax_rate_bps', f.tax_rate_bps_snapshot,
                        'tax_amount_minor', f.tax_amount_minor::text,
                        'tax_settlement_status', f.settlement_status,
                        'tax_paid_date', case when f.active_paid_date is null then null else f.active_paid_date::text end,
                        'tax_settlement_id', f.active_settlement_id,
                        'tax_settlement_document_no', f.active_settlement_doc_no,
                        'reference_document_no', f.reference_document_no,
                        'reason', f.reason,
                        'can_settle_tax', (f.can_write and f.settlement_status = 'UNPAID'),
                        'can_reverse_tax_settlement', (f.can_write and f.settlement_status = 'PAID')
                      )
                      order by (f.settlement_status = 'PAID') asc, f.effective_date asc, f.ledger_cursor_seq asc
                    )
               from (
                 select fl.*
                   from filtered fl
                  order by (fl.settlement_status = 'PAID') asc, fl.effective_date asc, fl.ledger_cursor_seq asc
                  limit p_limit
               ) f
           ),
           '[]'::jsonb
         )
    into v_summary, v_items
    from eligible_entries ee;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_today::text,
    'summary', v_summary,
    'items', v_items
  );
end;
$function$;
revoke all on function public.vendor_finance_list_tax_ledger_items_v1(uuid, uuid, text, text, text, text, text, uuid, date, date, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_list_tax_ledger_items_v1(uuid, uuid, text, text, text, text, text, uuid, date, date, integer)
  to service_role;

create or replace function public.vendor_finance_get_bod_tax_backlog_v1(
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
  v_auth jsonb;
  v_today date;
  v_payload jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'view');
  if coalesce(v_auth->>'visibility_scope', 'NONE') <> 'ALL' then
    return null;
  end if;
  v_today := (v_auth->>'authorization_date')::date;

  with active_tax_entries as (
    select e.entry_id,
           e.partner_kind,
           coalesce(e.vendor_id, e.collaborator_id) as partner_id,
           e.ledger_scope,
           e.project_id,
           e.responsible_accountant_user_id as accountant_ref,
           e.contract_type,
           e.tax_type_snapshot,
           e.tax_signed_delta_minor,
           coalesce((
             select pg_catalog.sum(tsi.signed_settled_tax_minor)::numeric
               from public.vendor_finance_tax_settlement_items tsi
              where tsi.entry_id = e.entry_id
                and tsi.paid_date <= v_today
           ), 0::numeric) as settled_num
      from public.vendor_finance_entries e
     where e.effective_date <= v_today
       and e.tax_amount_minor > 0
       and e.tax_type_snapshot in ('VAT', 'TNCN')
       and e.entry_type <> 'REVERSAL'
       and not exists (
         select 1
           from public.vendor_finance_entries rev
          where rev.reverses_entry_id = e.entry_id
            and rev.effective_date <= v_today
       )
  ),
  subledger_backlog as (
    select ate.partner_kind,
           ate.partner_id,
           ate.ledger_scope,
           ate.project_id,
           ate.accountant_ref,
           ate.contract_type,
           greatest(
             0::numeric,
             coalesce(sum(ate.tax_signed_delta_minor::numeric) filter (where ate.tax_type_snapshot = 'VAT'), 0::numeric)
             - coalesce(sum(ate.settled_num) filter (where ate.tax_type_snapshot = 'VAT'), 0::numeric)
           ) as unpaid_vat_num,
           greatest(
             0::numeric,
             coalesce(sum(ate.tax_signed_delta_minor::numeric) filter (where ate.tax_type_snapshot = 'TNCN'), 0::numeric)
             - coalesce(sum(ate.settled_num) filter (where ate.tax_type_snapshot = 'TNCN'), 0::numeric)
           ) as unpaid_tncn_num,
           count(*) filter (where ate.tax_signed_delta_minor > 0 and ate.settled_num <= 0::numeric)::integer as unpaid_cnt
      from active_tax_entries ate
     group by ate.partner_kind, ate.partner_id, ate.ledger_scope, ate.project_id, ate.accountant_ref, ate.contract_type
  )
  select pg_catalog.jsonb_build_object(
           'unpaid_tax_total_minor', pg_catalog.trunc(coalesce(sum(sb.unpaid_vat_num + sb.unpaid_tncn_num), 0::numeric), 0)::bigint,
           'unpaid_vat_minor', pg_catalog.trunc(coalesce(sum(sb.unpaid_vat_num), 0::numeric), 0)::bigint,
           'unpaid_tncn_minor', pg_catalog.trunc(coalesce(sum(sb.unpaid_tncn_num), 0::numeric), 0)::bigint,
           'unpaid_entry_count', coalesce(sum(sb.unpaid_cnt), 0)::integer,
           'partners_with_unpaid_tax_count', count(distinct (sb.partner_kind || ':' || sb.partner_id)) filter (where (sb.unpaid_vat_num + sb.unpaid_tncn_num) > 0)::integer
         )
    into v_payload
    from subledger_backlog sb;

  return v_payload;
end;
$function$;
revoke all on function public.vendor_finance_get_bod_tax_backlog_v1(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_get_bod_tax_backlog_v1(uuid, uuid)
  to service_role;


-- =============================================================================
-- SECTION 9: BoD Multi-Dimension Monthly & Cumulative Debt + Tax Backlog Report
-- =============================================================================
drop function if exists public.vendor_finance_get_monthly_report(
  uuid, uuid, text, text, uuid, text, text, text, text, text, uuid, date, date, text
);

create function public.vendor_finance_get_monthly_report(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_month text default null,
  p_project_id text default null,
  p_accountant_user_id uuid default null,
  p_vendor_id text default null,
  p_contract_type text default 'all',
  p_partner_kind text default 'ALL',
  p_partner_id text default null,
  p_tax_type text default 'all',
  p_period_id uuid default null,
  p_from_date date default null,
  p_to_date date default null,
  p_group_by text default 'partner',
  p_period_mode text default null,
  p_tax_status text default 'all'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_vis text;
  v_can_view_shared boolean := false;
  v_today date;
  v_raw_period_mode text := pg_catalog.lower(nullif(pg_catalog.btrim(coalesce(p_period_mode, '')), ''));
  v_resolved_mode text;
  v_is_all_periods boolean := false;
  v_window jsonb;
  v_start date;
  v_end date;
  v_partner_kind text := public.vendor_finance__internal_normalize_partner_kind(p_partner_kind, true);
  v_partner_filter text := coalesce(
    nullif(pg_catalog.btrim(coalesce(p_partner_id, '')), ''),
    nullif(pg_catalog.btrim(coalesce(p_vendor_id, '')), '')
  );
  v_tax_type text := nullif(pg_catalog.btrim(coalesce(p_tax_type, 'all')), '');
  v_tax_status text := pg_catalog.lower(nullif(pg_catalog.btrim(coalesce(p_tax_status, 'all')), ''));
  v_group_by text := pg_catalog.lower(nullif(pg_catalog.btrim(coalesce(p_group_by, 'partner')), ''));
  v_probe_count integer := 0;
  v_totals jsonb;
  v_project_acct_summaries jsonb := '[]'::jsonb;
  v_project_summaries jsonb := '[]'::jsonb;
  v_partner_summaries jsonb := '[]'::jsonb;
  v_period_tax_summaries jsonb := '[]'::jsonb;
  v_rows jsonb := '[]'::jsonb;
  v_legacy_rows jsonb := '[]'::jsonb;
  v_shared_advance_rows jsonb := '[]'::jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'view');
  v_vis := v_auth->>'visibility_scope';
  v_can_view_shared := coalesce((v_auth->>'can_view_shared_advance')::boolean, false);
  v_today := (v_auth->>'authorization_date')::date;

  if v_raw_period_mode is not null
     and v_raw_period_mode not in ('all', 'period', 'month', 'custom') then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if v_raw_period_mode = 'all' then
    if p_period_id is not null
       or nullif(pg_catalog.btrim(coalesce(p_month, '')), '') is not null
       or p_from_date is not null
       or p_to_date is not null then
      raise exception 'VENDOR_FINANCE_DATE_INVALID'
        using errcode = '22023';
    end if;
    v_is_all_periods := true;
    v_start := date '1970-01-01';
    v_end := v_today;
    v_window := pg_catalog.jsonb_build_object(
      'mode', 'all',
      'period_id', null,
      'period_code', null,
      'label', 'Tất cả các kỳ (Lũy kế)',
      'start_date', '1970-01-01',
      'end_date', v_today::text,
      'status', null,
      'month', null
    );
  else
    v_window := public.vendor_finance__internal_resolve_period_window(p_month, p_period_id, p_from_date, p_to_date, true);
    v_resolved_mode := case
      when p_period_id is not null then 'period'
      when p_from_date is not null then 'custom'
      else 'month'
    end;
    if v_raw_period_mode is not null and v_resolved_mode <> v_raw_period_mode then
      raise exception 'VENDOR_FINANCE_DATE_INVALID'
        using errcode = '22023';
    end if;
    v_window := v_window || pg_catalog.jsonb_build_object('mode', v_resolved_mode);
    v_start := (v_window->>'start_date')::date;
    v_end := (v_window->>'end_date')::date;
  end if;

  if p_contract_type is null or p_contract_type not in ('all', 'SEASONAL', 'OFFICIAL', 'UNCLASSIFIED') then
    raise exception 'VENDOR_FINANCE_CONTRACT_TYPE_INVALID'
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

  if v_tax_status is null then
    v_tax_status := 'all';
  elsif v_tax_status not in ('all', 'unpaid', 'settled', 'has_tax') then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if v_group_by is null or v_group_by not in ('partner', 'project') then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if p_project_id is not null and p_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'VENDOR_FINANCE_PROJECT_INVALID'
      using errcode = '22023';
  end if;

  if v_partner_filter is not null and (
    v_partner_filter = '__system_vendor__'
    or v_partner_filter !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$'
  ) then
    raise exception 'VENDOR_FINANCE_VENDOR_INVALID'
      using errcode = '22023';
  end if;

  if v_vis = 'PROJECT_SCOPED' then
    if p_accountant_user_id is not null and p_accountant_user_id <> p_app_user_id then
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
         and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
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

  -- SEC-21: Fail-closed 10,000 row cap probe BEFORE materializing JSONB aggregates
  with partner_catalog as (
    select 'VENDOR'::text as partner_kind, v.vendor_id as partner_id, v.tax_type
      from public.vendors v
     where v.vendor_id <> '__system_vendor__'
       and v_partner_kind in ('ALL', 'VENDOR')
    union all
    select 'COLLABORATOR'::text as partner_kind, c.collaborator_id as partner_id, c.tax_type
      from public.collaborators c
     where c.collaborator_id <> '__system_vendor__'
       and v_partner_kind in ('ALL', 'COLLABORATOR')
  ),
  filtered_catalog as (
    select pc.partner_kind, pc.partner_id
      from partner_catalog pc
     where (v_partner_filter is null or pc.partner_id = v_partner_filter)
       and (
         v_tax_type = 'all'
         or (v_tax_type = 'UNCLASSIFIED' and pc.tax_type is null)
         or pc.tax_type = v_tax_type
       )
  ),
  candidate_probe as (
    select distinct
           src.project_id,
           src.accountant_user_id,
           src.partner_kind,
           src.partner_id,
           src.contract_type
      from (
        select e.project_id,
               e.responsible_accountant_user_id as accountant_user_id,
               e.partner_kind,
               coalesce(e.vendor_id, e.collaborator_id) as partner_id,
               e.contract_type
          from public.vendor_finance_entries e
         where e.ledger_scope = 'PROJECT_ACCOUNTANT'
        union
        select r.project_id,
               r.responsible_accountant_user_id as accountant_user_id,
               r.partner_kind,
               coalesce(r.vendor_id, r.collaborator_id) as partner_id,
               r.contract_type
          from public.vendor_finance_reconciliations r
         where r.ledger_scope = 'PROJECT_ACCOUNTANT'
      ) src
      join filtered_catalog fc
        on fc.partner_kind = src.partner_kind
       and fc.partner_id = src.partner_id
     where (v_vis = 'ALL' or src.accountant_user_id = p_app_user_id)
       and (p_project_id is null or src.project_id = p_project_id)
       and (p_accountant_user_id is null or src.accountant_user_id = p_accountant_user_id)
       and (p_contract_type = 'all' or src.contract_type = p_contract_type)
     limit 10001
  )
  select pg_catalog.count(*)::integer
    into v_probe_count
    from candidate_probe;

  if v_probe_count > 10000 then
    raise exception 'ROW_LIMIT_EXCEEDED' using errcode = '22023';
  end if;

  if v_can_view_shared and v_vis = 'ALL' and p_project_id is null and p_accountant_user_id is null then
    with partner_catalog as (
      select 'VENDOR'::text as partner_kind, v.vendor_id as partner_id, v.tax_type
        from public.vendors v
       where v.vendor_id <> '__system_vendor__'
         and v_partner_kind in ('ALL', 'VENDOR')
      union all
      select 'COLLABORATOR'::text as partner_kind, c.collaborator_id as partner_id, c.tax_type
        from public.collaborators c
       where c.collaborator_id <> '__system_vendor__'
         and v_partner_kind in ('ALL', 'COLLABORATOR')
    ),
    filtered_catalog as (
      select pc.partner_kind, pc.partner_id
        from partner_catalog pc
       where (v_partner_filter is null or pc.partner_id = v_partner_filter)
         and (
           v_tax_type = 'all'
           or (v_tax_type = 'UNCLASSIFIED' and pc.tax_type is null)
           or pc.tax_type = v_tax_type
         )
    ),
    shared_probe as (
      select distinct m.partner_kind, coalesce(m.vendor_id, m.collaborator_id) as partner_id
        from public.vendor_finance_shared_advance_movements m
        join filtered_catalog fc
          on fc.partner_kind = m.partner_kind
         and fc.partner_id = coalesce(m.vendor_id, m.collaborator_id)
       where m.effective_date <= v_end
       limit 10001
    )
    select pg_catalog.count(*)::integer
      into v_probe_count
      from shared_probe;

    if v_probe_count > 10000 then
      raise exception 'ROW_LIMIT_EXCEEDED' using errcode = '22023';
    end if;
  end if;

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
     where (v_partner_filter is null or pc.partner_id = v_partner_filter)
       and (
         v_tax_type = 'all'
         or (v_tax_type = 'UNCLASSIFIED' and pc.tax_type is null)
         or pc.tax_type = v_tax_type
       )
  ),
  active_assignments as (
    select pa.project_id,
           pa.accountant_user_id
      from public.vendor_finance_project_accountants pa
      join public.direct_entry_app_users u
        on u.app_user_id = pa.accountant_user_id
       and u.enabled = true
     where pa.valid_from <= v_today
       and (pa.valid_to is null or pa.valid_to > v_today)
       and (pa.valid_to is null or pa.valid_to > pa.valid_from)
       and public.org_department__internal_has_active_membership(pa.accountant_user_id, 'ACCOUNTING', v_today)
  ),
  candidate_books as (
    select distinct
           src.project_id,
           src.accountant_user_id,
           src.partner_kind,
           src.partner_id,
           src.contract_type
      from (
        select e.project_id,
               e.responsible_accountant_user_id as accountant_user_id,
               e.partner_kind,
               coalesce(e.vendor_id, e.collaborator_id) as partner_id,
               e.contract_type
          from public.vendor_finance_entries e
         where e.ledger_scope = 'PROJECT_ACCOUNTANT'
        union
        select r.project_id,
               r.responsible_accountant_user_id as accountant_user_id,
               r.partner_kind,
               coalesce(r.vendor_id, r.collaborator_id) as partner_id,
               r.contract_type
          from public.vendor_finance_reconciliations r
         where r.ledger_scope = 'PROJECT_ACCOUNTANT'
      ) src
      join filtered_catalog fc
        on fc.partner_kind = src.partner_kind
       and fc.partner_id = src.partner_id
     where (v_vis = 'ALL' or src.accountant_user_id = p_app_user_id)
       and (p_project_id is null or src.project_id = p_project_id)
       and (p_accountant_user_id is null or src.accountant_user_id = p_accountant_user_id)
       and (p_contract_type = 'all' or src.contract_type = p_contract_type)
  ),
  entry_flags as (
    select e.*,
           coalesce(e.vendor_id, e.collaborator_id) as partner_id,
           ep.period_code as entry_period_code,
           ep.label as entry_period_label,
           ep.start_date as entry_period_start_date,
           ep.end_date as entry_period_end_date,
           orig.effective_date as orig_effective_date,
           (
             case
               when v_is_all_periods then false
               when p_period_id is not null then
                 ((e.period_id is not null and ep.end_date < v_start) or (e.period_id is null and e.effective_date < v_start))
               else e.effective_date < v_start
             end
           ) as is_before_window,
           (
             case
               when v_is_all_periods then e.effective_date <= v_end
               when p_period_id is not null then
                 ((e.period_id = p_period_id) or (e.period_id is null and e.effective_date >= v_start and e.effective_date <= v_end))
               else (e.effective_date >= v_start and e.effective_date <= v_end)
             end
           ) as is_in_window,
           (
             case
               when v_is_all_periods then e.effective_date <= v_end
               when p_period_id is not null then
                 ((e.period_id is not null and ep.end_date <= v_end) or (e.period_id is null and e.effective_date <= v_end))
               else e.effective_date <= v_end
             end
           ) as is_up_to_end,
           (
             case
               when v_is_all_periods then false
               when p_period_id is not null then
                 ((orig.period_id is not null and orig_ep.end_date < v_start) or (orig.period_id is null and orig.effective_date < v_start))
               else orig.effective_date < v_start
             end
           ) as orig_is_before_window,
           exists (
             select 1
               from public.vendor_finance_entries rev
               left join public.finance_accounting_periods rep
                 on rep.period_id = rev.period_id
              where rev.reverses_entry_id = e.entry_id
                and (
                  case
                    when v_is_all_periods then false
                    when p_period_id is not null then
                      ((rev.period_id is not null and rep.end_date < v_start) or (rev.period_id is null and rev.effective_date < v_start))
                    else rev.effective_date < v_start
                  end
                )
           ) as is_reversed_before_window,
           exists (
             select 1
               from public.vendor_finance_entries rev
               left join public.finance_accounting_periods rep
                 on rep.period_id = rev.period_id
              where rev.reverses_entry_id = e.entry_id
                and (
                  case
                    when v_is_all_periods then rev.effective_date <= v_end
                    when p_period_id is not null then
                      ((rev.period_id is not null and rep.end_date <= v_end) or (rev.period_id is null and rev.effective_date <= v_end))
                    else rev.effective_date <= v_end
                  end
                )
           ) as is_reversed_as_of,
           coalesce(ts_agg.settled_before_window_num, 0::numeric) as settled_before_window_num,
           coalesce(ts_agg.settled_in_window_num, 0::numeric) as settled_in_window_num,
           coalesce(ts_agg.settled_up_to_end_num, 0::numeric) as settled_up_to_end_num
      from public.vendor_finance_entries e
      join filtered_catalog fc
        on fc.partner_kind = e.partner_kind
       and fc.partner_id = coalesce(e.vendor_id, e.collaborator_id)
      left join public.finance_accounting_periods ep
        on ep.period_id = e.period_id
      left join public.vendor_finance_entries orig
        on orig.entry_id = e.reverses_entry_id
      left join public.finance_accounting_periods orig_ep
        on orig_ep.period_id = orig.period_id
      left join lateral (
        select case
                 when v_is_all_periods then 0::numeric
                 else coalesce(pg_catalog.sum(tsi.signed_settled_tax_minor::numeric) filter (
                   where tsi.paid_date < v_start
                 ), 0::numeric)
               end as settled_before_window_num,
               coalesce(pg_catalog.sum(tsi.signed_settled_tax_minor::numeric) filter (
                 where case
                   when v_is_all_periods then tsi.paid_date <= v_end
                   else (tsi.paid_date >= v_start and tsi.paid_date <= v_end)
                 end
               ), 0::numeric) as settled_in_window_num,
               coalesce(pg_catalog.sum(tsi.signed_settled_tax_minor::numeric) filter (
                 where tsi.paid_date <= v_end
               ), 0::numeric) as settled_up_to_end_num
          from public.vendor_finance_tax_settlement_items tsi
         where e.tax_amount_minor > 0
           and e.entry_type <> 'REVERSAL'
           and tsi.entry_id = e.entry_id
      ) ts_agg on true
     where e.ledger_scope = 'PROJECT_ACCOUNTANT'
       and (v_vis = 'ALL' or e.responsible_accountant_user_id = p_app_user_id)
       and (p_project_id is null or e.project_id = p_project_id)
       and (p_accountant_user_id is null or e.responsible_accountant_user_id = p_accountant_user_id)
       and (p_contract_type = 'all' or e.contract_type = p_contract_type)
  ),
  active_as_of_entries as (
    select ef.*
      from entry_flags ef
     where ef.is_up_to_end
       and ef.entry_type <> 'REVERSAL'
       and not ef.is_reversed_as_of
  ),
  book_reductions as (
    select ae.project_id,
           ae.responsible_accountant_user_id as accountant_user_id,
           ae.partner_kind,
           ae.partner_id,
           ae.contract_type,
           coalesce(sum(ae.amount_minor::numeric) filter (where ae.balance_delta_minor < 0), 0::numeric) as total_reduction_num
      from active_as_of_entries ae
     group by ae.project_id, ae.responsible_accountant_user_id, ae.partner_kind, ae.partner_id, ae.contract_type
  ),
  book_charge_fifo as (
    select ae.entry_id,
           ae.project_id,
           ae.responsible_accountant_user_id as accountant_user_id,
           ae.partner_kind,
           ae.partner_id,
           ae.contract_type,
           ae.due_date,
           (
             ae.amount_minor::numeric - greatest(
               0::numeric,
               least(
                 ae.amount_minor::numeric,
                 coalesce(br.total_reduction_num, 0::numeric) - (
                   sum(ae.amount_minor::numeric) over (
                     partition by ae.project_id, ae.responsible_accountant_user_id, ae.partner_kind, ae.partner_id, ae.contract_type
                     order by ae.effective_date asc, ae.vendor_sequence asc
                     rows between unbounded preceding and current row
                   ) - ae.amount_minor::numeric
                 )
               )
             )
           ) as remaining_payable_num
      from active_as_of_entries ae
      left join book_reductions br
        on br.project_id = ae.project_id
       and br.accountant_user_id = ae.responsible_accountant_user_id
       and br.partner_kind = ae.partner_kind
       and br.partner_id = ae.partner_id
       and br.contract_type = ae.contract_type
     where ae.balance_delta_minor > 0
  ),
  book_overdue as (
    select bcf.project_id,
           bcf.accountant_user_id,
           bcf.partner_kind,
           bcf.partner_id,
           bcf.contract_type,
           coalesce(sum(bcf.remaining_payable_num) filter (
             where bcf.remaining_payable_num > 0 and bcf.due_date is not null and bcf.due_date < v_end
           ), 0::numeric) as overdue_payable_num,
           count(*) filter (
             where bcf.remaining_payable_num > 0 and bcf.due_date is not null and bcf.due_date < v_end
           )::integer as overdue_entry_count
      from book_charge_fifo bcf
     group by bcf.project_id, bcf.accountant_user_id, bcf.partner_kind, bcf.partner_id, bcf.contract_type
  ),
  book_metrics as (
    select cb.project_id,
           p.display_name as project_display_name,
           p.active as project_active,
           cb.accountant_user_id,
           public.vendor_finance__internal_actor_display_name(cb.accountant_user_id) as accountant_display_name,
           coalesce(aa.accountant_user_id = cb.accountant_user_id, false) as is_currently_assigned,
           cb.partner_kind,
           cb.partner_id,
           fc.display_name as partner_display_name,
           fc.active as partner_active,
           fc.tax_type as partner_tax_type,
           fc.default_tax_rate_bps as partner_default_tax_rate_bps,
           cb.contract_type,
           coalesce(sum(ef.balance_delta_minor::numeric) filter (where ef.is_before_window), 0::numeric) as before_month_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.is_in_window
               and ef.entry_type = 'OPENING_PAYABLE'
               and not ef.is_reversed_as_of
           ), 0::numeric) as opening_payable_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.is_in_window
               and ef.entry_type = 'OPENING_ADVANCE'
               and not ef.is_reversed_as_of
           ), 0::numeric) as opening_advance_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.is_in_window
               and (
                 (ef.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE') and not ef.is_reversed_as_of)
                 or (ef.entry_type = 'REVERSAL' and ef.balance_delta_minor > 0 and ef.orig_is_before_window)
               )
           ), 0::numeric) as obligations_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.is_in_window
               and (
                 (ef.entry_type in ('PAYMENT_RECORDED', 'ADJUSTMENT_DECREASE') and not ef.is_reversed_as_of)
                 or (ef.entry_type = 'REVERSAL' and ef.balance_delta_minor < 0 and ef.orig_is_before_window)
               )
           ), 0::numeric) as paid_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.is_in_window
               and ef.entry_type = 'ADVANCE_RECORDED'
               and not ef.is_reversed_as_of
           ), 0::numeric) as advanced_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.is_in_window
               and ef.entry_type = 'ADVANCE_OFFSET_RECORDED'
               and not ef.is_reversed_as_of
           ), 0::numeric) as advance_offset_num,
           coalesce(sum(ef.balance_delta_minor::numeric) filter (
             where ef.is_in_window
           ), 0::numeric) as net_change_num,
           coalesce(sum(ef.balance_delta_minor::numeric) filter (
             where ef.is_up_to_end
           ), 0::numeric) as closing_num,
           coalesce(sum(ef.balance_delta_minor::numeric), 0::numeric) as current_num,
           count(ef.entry_id) filter (
             where ef.is_in_window
           )::integer as in_month_entry_count,
           count(ef.entry_id)::integer as total_entry_count,
           coalesce(max(bo.overdue_payable_num), 0::numeric) as overdue_payable_num,
           coalesce(max(bo.overdue_entry_count), 0)::integer as overdue_entry_count,
           case
             when v_is_all_periods then 0::numeric
             else greatest(
               0::numeric,
               coalesce(sum(ef.tax_signed_delta_minor::numeric - ef.settled_before_window_num) filter (
                 where ef.entry_type <> 'REVERSAL'
                   and ef.tax_type_snapshot = 'VAT'
                   and ef.is_before_window
                   and not ef.is_reversed_before_window
               ), 0::numeric)
             )
           end as opening_unpaid_vat_num,
           case
             when v_is_all_periods then 0::numeric
             else greatest(
               0::numeric,
               coalesce(sum(ef.tax_signed_delta_minor::numeric - ef.settled_before_window_num) filter (
                 where ef.entry_type <> 'REVERSAL'
                   and ef.tax_type_snapshot = 'TNCN'
                   and ef.is_before_window
                   and not ef.is_reversed_before_window
               ), 0::numeric)
             )
           end as opening_unpaid_tncn_num,
           coalesce(sum(
             case
               when ef.entry_type <> 'REVERSAL' and ef.tax_type_snapshot = 'VAT' then
                 (case
                   when ef.is_in_window and not ef.is_reversed_as_of then 1
                   when ef.is_before_window and not ef.is_reversed_before_window and ef.is_reversed_as_of then -1
                   else 0
                 end)::numeric * ef.tax_signed_delta_minor::numeric
               else 0::numeric
             end
           ), 0::numeric) as vat_tax_in_month_num,
           coalesce(sum(
             case
               when ef.entry_type <> 'REVERSAL' and ef.tax_type_snapshot = 'TNCN' then
                 (case
                   when ef.is_in_window and not ef.is_reversed_as_of then 1
                   when ef.is_before_window and not ef.is_reversed_before_window and ef.is_reversed_as_of then -1
                   else 0
                 end)::numeric * ef.tax_signed_delta_minor::numeric
               else 0::numeric
             end
           ), 0::numeric) as tncn_tax_in_month_num,
           coalesce(sum(ef.settled_in_window_num) filter (
             where ef.entry_type <> 'REVERSAL' and ef.tax_type_snapshot = 'VAT'
           ), 0::numeric) as vat_tax_paid_in_month_num,
           coalesce(sum(ef.settled_in_window_num) filter (
             where ef.entry_type <> 'REVERSAL' and ef.tax_type_snapshot = 'TNCN'
           ), 0::numeric) as tncn_tax_paid_in_month_num,
           greatest(
             0::numeric,
             coalesce(sum(ef.tax_signed_delta_minor::numeric - ef.settled_up_to_end_num) filter (
               where ef.entry_type <> 'REVERSAL'
                 and ef.tax_type_snapshot = 'VAT'
                 and ef.is_up_to_end
                 and not ef.is_reversed_as_of
             ), 0::numeric)
           ) as closing_unpaid_vat_num,
           greatest(
             0::numeric,
             coalesce(sum(ef.tax_signed_delta_minor::numeric - ef.settled_up_to_end_num) filter (
               where ef.entry_type <> 'REVERSAL'
                 and ef.tax_type_snapshot = 'TNCN'
                 and ef.is_up_to_end
                 and not ef.is_reversed_as_of
             ), 0::numeric)
           ) as closing_unpaid_tncn_num,
           coalesce(sum(ef.tax_signed_delta_minor::numeric) filter (
             where ef.entry_type <> 'REVERSAL'
               and ef.is_up_to_end
               and not ef.is_reversed_as_of
           ), 0::numeric) as tax_incurred_up_to_end_num,
           count(ef.entry_id) filter (
             where ef.entry_type <> 'REVERSAL'
               and ef.is_up_to_end
               and not ef.is_reversed_as_of
               and ef.tax_signed_delta_minor > 0
               and ef.settled_up_to_end_num <= 0::numeric
           )::integer as unpaid_tax_entry_count
      from candidate_books cb
      join public.direct_entry_projects p on p.project_id = cb.project_id
      join filtered_catalog fc
        on fc.partner_kind = cb.partner_kind
       and fc.partner_id = cb.partner_id
      left join active_assignments aa on aa.project_id = cb.project_id
      left join entry_flags ef
        on ef.project_id = cb.project_id
       and ef.responsible_accountant_user_id = cb.accountant_user_id
       and ef.partner_kind = cb.partner_kind
       and ef.partner_id = cb.partner_id
       and ef.contract_type = cb.contract_type
      left join book_overdue bo
        on bo.project_id = cb.project_id
       and bo.accountant_user_id = cb.accountant_user_id
       and bo.partner_kind = cb.partner_kind
       and bo.partner_id = cb.partner_id
       and bo.contract_type = cb.contract_type
     group by cb.project_id, p.display_name, p.active,
              cb.accountant_user_id, aa.accountant_user_id,
              cb.partner_kind, cb.partner_id, fc.display_name, fc.active, fc.tax_type, fc.default_tax_rate_bps,
              cb.contract_type
  ),
  book_metrics_enriched as (
    select bm.*,
           (bm.paid_num + bm.advanced_num) as paid_and_advanced_num,
           greatest(bm.closing_num, 0::numeric) as closing_payable_num,
           greatest(-bm.closing_num, 0::numeric) as closing_advance_num,
           greatest(bm.before_month_num + bm.opening_payable_num - bm.opening_advance_num, 0::numeric) as opening_net_payable_num,
           greatest(-(bm.before_month_num + bm.opening_payable_num - bm.opening_advance_num), 0::numeric) as opening_net_advance_num,
           (bm.opening_unpaid_vat_num + bm.opening_unpaid_tncn_num) as opening_unpaid_tax_num,
           (bm.vat_tax_in_month_num + bm.tncn_tax_in_month_num) as tax_in_month_num,
           (bm.vat_tax_paid_in_month_num + bm.tncn_tax_paid_in_month_num) as tax_paid_in_month_num,
           (bm.closing_unpaid_vat_num + bm.closing_unpaid_tncn_num) as closing_unpaid_tax_num
      from book_metrics bm
     where v_tax_status = 'all'
        or (v_tax_status = 'unpaid' and (bm.closing_unpaid_vat_num + bm.closing_unpaid_tncn_num) > 0)
        or (
          v_tax_status = 'settled'
          and bm.tax_incurred_up_to_end_num > 0
          and (bm.closing_unpaid_vat_num + bm.closing_unpaid_tncn_num) = 0
        )
        or (
          v_tax_status = 'has_tax'
          and (
            (bm.vat_tax_in_month_num + bm.tncn_tax_in_month_num) <> 0
            or (bm.vat_tax_paid_in_month_num + bm.tncn_tax_paid_in_month_num) <> 0
            or (bm.closing_unpaid_vat_num + bm.closing_unpaid_tncn_num) > 0
            or bm.tax_incurred_up_to_end_num > 0
          )
        )
  ),
  pa_groups as (
    select bme.project_id,
           bme.project_display_name,
           bme.project_active,
           bme.accountant_user_id,
           bme.accountant_display_name,
           bme.is_currently_assigned,
           bme.contract_type,
           count(*)::integer as vendor_count,
           count(distinct (bme.partner_kind || '|' || bme.partner_id))::integer as partner_count,
           coalesce(sum(bme.obligations_num), 0::numeric) as obligations_num,
           coalesce(sum(bme.paid_num), 0::numeric) as paid_num,
           coalesce(sum(bme.advanced_num), 0::numeric) as advanced_num,
           coalesce(sum(bme.advance_offset_num), 0::numeric) as advance_offset_num,
           coalesce(sum(bme.paid_and_advanced_num), 0::numeric) as paid_and_advanced_num,
           coalesce(sum(bme.closing_payable_num), 0::numeric) as closing_payable_num,
           coalesce(sum(bme.closing_advance_num), 0::numeric) as closing_advance_num,
           coalesce(sum(bme.overdue_payable_num), 0::numeric) as overdue_payable_num,
           coalesce(sum(bme.overdue_entry_count), 0)::integer as overdue_entry_count,
           coalesce(sum(bme.in_month_entry_count), 0)::integer as in_month_entry_count,
           coalesce(sum(bme.opening_unpaid_tax_num), 0::numeric) as opening_unpaid_tax_num,
           coalesce(sum(bme.tax_in_month_num), 0::numeric) as tax_in_month_num,
           coalesce(sum(bme.vat_tax_in_month_num), 0::numeric) as vat_tax_in_month_num,
           coalesce(sum(bme.tncn_tax_in_month_num), 0::numeric) as tncn_tax_in_month_num,
           coalesce(sum(bme.tax_paid_in_month_num), 0::numeric) as tax_paid_in_month_num,
           coalesce(sum(bme.vat_tax_paid_in_month_num), 0::numeric) as vat_tax_paid_in_month_num,
           coalesce(sum(bme.tncn_tax_paid_in_month_num), 0::numeric) as tncn_tax_paid_in_month_num,
           coalesce(sum(bme.closing_unpaid_tax_num), 0::numeric) as closing_unpaid_tax_num,
           coalesce(sum(bme.closing_unpaid_vat_num), 0::numeric) as closing_unpaid_vat_num,
           coalesce(sum(bme.closing_unpaid_tncn_num), 0::numeric) as closing_unpaid_tncn_num,
           coalesce(sum(bme.unpaid_tax_entry_count), 0)::integer as unpaid_tax_entry_count
      from book_metrics_enriched bme
     group by bme.project_id, bme.project_display_name, bme.project_active,
              bme.accountant_user_id, bme.accountant_display_name, bme.is_currently_assigned,
              bme.contract_type
  ),
  proj_groups as (
    select bme.project_id,
           bme.project_display_name,
           bme.project_active,
           count(distinct (bme.partner_kind || '|' || bme.partner_id))::integer as partner_count,
           count(*)::integer as sub_ledger_count,
           coalesce(sum(bme.obligations_num), 0::numeric) as obligations_num,
           coalesce(sum(bme.paid_num), 0::numeric) as paid_num,
           coalesce(sum(bme.advanced_num), 0::numeric) as advanced_num,
           coalesce(sum(bme.advance_offset_num), 0::numeric) as advance_offset_num,
           coalesce(sum(bme.paid_and_advanced_num), 0::numeric) as paid_and_advanced_num,
           coalesce(sum(bme.closing_payable_num), 0::numeric) as closing_payable_num,
           coalesce(sum(bme.closing_advance_num), 0::numeric) as closing_advance_num,
           coalesce(sum(bme.overdue_payable_num), 0::numeric) as overdue_payable_num,
           coalesce(sum(bme.overdue_entry_count), 0)::integer as overdue_entry_count,
           coalesce(sum(bme.in_month_entry_count), 0)::integer as in_month_entry_count,
           coalesce(sum(bme.opening_unpaid_tax_num), 0::numeric) as opening_unpaid_tax_num,
           coalesce(sum(bme.tax_in_month_num), 0::numeric) as tax_in_month_num,
           coalesce(sum(bme.vat_tax_in_month_num), 0::numeric) as vat_tax_in_month_num,
           coalesce(sum(bme.tncn_tax_in_month_num), 0::numeric) as tncn_tax_in_month_num,
           coalesce(sum(bme.tax_paid_in_month_num), 0::numeric) as tax_paid_in_month_num,
           coalesce(sum(bme.vat_tax_paid_in_month_num), 0::numeric) as vat_tax_paid_in_month_num,
           coalesce(sum(bme.tncn_tax_paid_in_month_num), 0::numeric) as tncn_tax_paid_in_month_num,
           coalesce(sum(bme.closing_unpaid_tax_num), 0::numeric) as closing_unpaid_tax_num,
           coalesce(sum(bme.closing_unpaid_vat_num), 0::numeric) as closing_unpaid_vat_num,
           coalesce(sum(bme.closing_unpaid_tncn_num), 0::numeric) as closing_unpaid_tncn_num,
           coalesce(sum(bme.unpaid_tax_entry_count), 0)::integer as unpaid_tax_entry_count
      from book_metrics_enriched bme
     group by bme.project_id, bme.project_display_name, bme.project_active
  ),
  shared_adv_agg as (
    select m.partner_kind,
           coalesce(m.vendor_id, m.collaborator_id) as partner_id,
           fc.display_name,
           fc.tax_type,
           coalesce(sum(m.balance_delta_minor::numeric) filter (where not v_is_all_periods and m.effective_date < v_start), 0::numeric) as opening_num,
           coalesce(sum(m.amount_minor::numeric) filter (
             where m.effective_date >= v_start and m.effective_date <= v_end
               and (
                 (
                   m.movement_type = 'ADVANCE_FUNDED'
                   and not exists (
                     select 1 from public.vendor_finance_shared_advance_movements rm
                      where rm.reverses_movement_id = m.movement_id and rm.effective_date <= v_end
                   )
                 )
                 or (not v_is_all_periods and m.movement_type = 'REVERSAL' and m.balance_delta_minor > 0 and orig_m.effective_date < v_start)
               )
           ), 0::numeric) as funded_num,
           coalesce(sum(m.amount_minor::numeric) filter (
             where m.effective_date >= v_start and m.effective_date <= v_end
               and (
                 (
                   m.movement_type = 'VENDOR_REFUND_RECORDED'
                   and not exists (
                     select 1 from public.vendor_finance_shared_advance_movements rm
                      where rm.reverses_movement_id = m.movement_id and rm.effective_date <= v_end
                   )
                 )
                 or (not v_is_all_periods and m.movement_type = 'REVERSAL' and m.balance_delta_minor < 0 and orig_m.effective_date < v_start)
               )
           ), 0::numeric) as refunded_num,
           coalesce(sum(m.amount_minor::numeric) filter (
             where m.effective_date >= v_start and m.effective_date <= v_end
               and m.movement_type = 'PROJECT_OFFSET_APPLIED'
               and not exists (
                 select 1 from public.vendor_finance_shared_advance_movements rm
                  where rm.reverses_movement_id = m.movement_id and rm.effective_date <= v_end
               )
           ), 0::numeric) as offset_num,
           coalesce(sum(m.balance_delta_minor::numeric) filter (where m.effective_date <= v_end), 0::numeric) as closing_num
      from public.vendor_finance_shared_advance_movements m
      join filtered_catalog fc
        on fc.partner_kind = m.partner_kind
       and fc.partner_id = coalesce(m.vendor_id, m.collaborator_id)
      left join public.vendor_finance_shared_advance_movements orig_m
        on orig_m.movement_id = m.reverses_movement_id
     where v_can_view_shared
       and m.effective_date <= v_end
       and (
         (v_vis = 'ALL' and p_project_id is null and p_accountant_user_id is null and v_tax_status = 'all')
         or exists (
           select 1
             from book_metrics_enriched bme_vis
            where bme_vis.partner_kind = m.partner_kind
              and bme_vis.partner_id = coalesce(m.vendor_id, m.collaborator_id)
         )
       )
     group by m.partner_kind, coalesce(m.vendor_id, m.collaborator_id), fc.display_name, fc.tax_type
  ),
  partner_groups as (
    select bme.partner_kind,
           bme.partner_id,
           bme.partner_display_name,
           bme.partner_tax_type,
           max(bme.partner_default_tax_rate_bps)::integer as partner_default_tax_rate_bps,
           count(*)::integer as sub_ledger_count,
           coalesce(sum(bme.obligations_num), 0::numeric) as obligations_num,
           coalesce(sum(bme.paid_num), 0::numeric) as paid_num,
           coalesce(sum(bme.advanced_num), 0::numeric) as advanced_num,
           coalesce(sum(bme.advance_offset_num), 0::numeric) as advance_offset_num,
           coalesce(sum(bme.paid_and_advanced_num), 0::numeric) as paid_and_advanced_num,
           coalesce(sum(bme.closing_payable_num), 0::numeric) as closing_payable_num,
           coalesce(sum(bme.closing_advance_num), 0::numeric) as closing_advance_num,
           coalesce(sum(bme.overdue_payable_num), 0::numeric) as overdue_payable_num,
           coalesce(sum(bme.overdue_entry_count), 0)::integer as overdue_entry_count,
           coalesce(sum(bme.in_month_entry_count), 0)::integer as in_month_entry_count,
           coalesce(max(sa.closing_num), 0::numeric) as shared_advance_closing_num,
           coalesce(sum(bme.opening_unpaid_tax_num), 0::numeric) as opening_unpaid_tax_num,
           coalesce(sum(bme.tax_in_month_num), 0::numeric) as tax_in_month_num,
           coalesce(sum(bme.vat_tax_in_month_num), 0::numeric) as vat_tax_in_month_num,
           coalesce(sum(bme.tncn_tax_in_month_num), 0::numeric) as tncn_tax_in_month_num,
           coalesce(sum(bme.tax_paid_in_month_num), 0::numeric) as tax_paid_in_month_num,
           coalesce(sum(bme.vat_tax_paid_in_month_num), 0::numeric) as vat_tax_paid_in_month_num,
           coalesce(sum(bme.tncn_tax_paid_in_month_num), 0::numeric) as tncn_tax_paid_in_month_num,
           coalesce(sum(bme.closing_unpaid_tax_num), 0::numeric) as closing_unpaid_tax_num,
           coalesce(sum(bme.closing_unpaid_vat_num), 0::numeric) as closing_unpaid_vat_num,
           coalesce(sum(bme.closing_unpaid_tncn_num), 0::numeric) as closing_unpaid_tncn_num,
           coalesce(sum(bme.unpaid_tax_entry_count), 0)::integer as unpaid_tax_entry_count
      from book_metrics_enriched bme
      left join shared_adv_agg sa
        on sa.partner_kind = bme.partner_kind
       and sa.partner_id = bme.partner_id
     group by bme.partner_kind, bme.partner_id, bme.partner_display_name, bme.partner_tax_type
  ),
  period_origin_groups as (
    select coalesce(ae.period_id::text, 'month:' || pg_catalog.to_char(ae.effective_date, 'YYYY-MM')) as period_key,
           ae.period_id,
           ae.entry_period_code as period_code,
           coalesce(
             ae.entry_period_label,
             'Tháng ' || pg_catalog.to_char(ae.effective_date, 'MM/YYYY') || ' (chưa gắn kỳ)'
           ) as period_label,
           coalesce(ae.entry_period_start_date, pg_catalog.date_trunc('month', ae.effective_date)::date) as start_date,
           coalesce(
             ae.entry_period_end_date,
             (pg_catalog.date_trunc('month', ae.effective_date) + interval '1 month - 1 day')::date
           ) as end_date,
           coalesce(sum(ae.balance_delta_minor::numeric) filter (
             where ae.entry_type in ('OPENING_PAYABLE', 'DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'ADJUSTMENT_DECREASE')
           ), 0::numeric) as base_obligations_num,
           coalesce(sum(coalesce(bcf.remaining_payable_num, 0::numeric)), 0::numeric) as remaining_payable_num,
           coalesce(sum(ae.tax_signed_delta_minor::numeric), 0::numeric) as tax_incurred_num,
           coalesce(sum(ae.tax_signed_delta_minor::numeric) filter (where ae.tax_type_snapshot = 'VAT'), 0::numeric) as vat_tax_incurred_num,
           coalesce(sum(ae.tax_signed_delta_minor::numeric) filter (where ae.tax_type_snapshot = 'TNCN'), 0::numeric) as tncn_tax_incurred_num,
           coalesce(sum(ae.settled_up_to_end_num), 0::numeric) as tax_paid_num,
           coalesce(sum(ae.settled_up_to_end_num) filter (where ae.tax_type_snapshot = 'VAT'), 0::numeric) as vat_tax_paid_num,
           coalesce(sum(ae.settled_up_to_end_num) filter (where ae.tax_type_snapshot = 'TNCN'), 0::numeric) as tncn_tax_paid_num,
           greatest(
             0::numeric,
             coalesce(sum(ae.tax_signed_delta_minor::numeric - ae.settled_up_to_end_num) filter (where ae.tax_type_snapshot = 'VAT'), 0::numeric)
           ) as unpaid_vat_num,
           greatest(
             0::numeric,
             coalesce(sum(ae.tax_signed_delta_minor::numeric - ae.settled_up_to_end_num) filter (where ae.tax_type_snapshot = 'TNCN'), 0::numeric)
           ) as unpaid_tncn_num,
           count(ae.entry_id) filter (
             where ae.tax_signed_delta_minor > 0 and ae.settled_up_to_end_num <= 0::numeric
           )::integer as unpaid_tax_entry_count
      from active_as_of_entries ae
      join book_metrics_enriched bme
        on bme.project_id = ae.project_id
       and bme.accountant_user_id = ae.responsible_accountant_user_id
       and bme.partner_kind = ae.partner_kind
       and bme.partner_id = ae.partner_id
       and bme.contract_type = ae.contract_type
      left join book_charge_fifo bcf
        on bcf.entry_id = ae.entry_id
     group by coalesce(ae.period_id::text, 'month:' || pg_catalog.to_char(ae.effective_date, 'YYYY-MM')),
              ae.period_id,
              ae.entry_period_code,
              coalesce(
                ae.entry_period_label,
                'Tháng ' || pg_catalog.to_char(ae.effective_date, 'MM/YYYY') || ' (chưa gắn kỳ)'
              ),
              coalesce(ae.entry_period_start_date, pg_catalog.date_trunc('month', ae.effective_date)::date),
              coalesce(
                ae.entry_period_end_date,
                (pg_catalog.date_trunc('month', ae.effective_date) + interval '1 month - 1 day')::date
              )
  )
  select pg_catalog.jsonb_build_object(
           'project_revenue_status', 'MISSING_CANONICAL_SOURCE',
           'project_revenue_minor', null,
           'project_accountant_book_count', (select count(*)::integer from pa_groups),
           'sub_ledger_count', (select count(*)::integer from book_metrics_enriched),
           'obligations_in_month_minor', pg_catalog.trunc(coalesce((select sum(obligations_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'paid_in_month_minor', pg_catalog.trunc(coalesce((select sum(paid_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'advanced_in_month_minor', pg_catalog.trunc(coalesce((select sum(advanced_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'advance_offset_in_month_minor', pg_catalog.trunc(coalesce((select sum(advance_offset_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'paid_and_advanced_in_month_minor', pg_catalog.trunc(coalesce((select sum(paid_and_advanced_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'closing_payable_minor', pg_catalog.trunc(coalesce((select sum(closing_payable_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'closing_advance_minor', pg_catalog.trunc(coalesce((select sum(closing_advance_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'overdue_payable_minor', pg_catalog.trunc(coalesce((select sum(overdue_payable_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'overdue_entry_count', coalesce((select sum(overdue_entry_count) from book_metrics_enriched), 0)::integer,
           'shared_advance_closing_minor', pg_catalog.trunc(coalesce((select sum(closing_num) from shared_adv_agg), 0::numeric), 0)::text,
           'opening_unpaid_tax_minor', pg_catalog.trunc(coalesce((select sum(opening_unpaid_tax_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'tax_in_month_minor', pg_catalog.trunc(coalesce((select sum(tax_in_month_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'vat_tax_in_month_minor', pg_catalog.trunc(coalesce((select sum(vat_tax_in_month_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'tncn_tax_in_month_minor', pg_catalog.trunc(coalesce((select sum(tncn_tax_in_month_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'tax_paid_in_month_minor', pg_catalog.trunc(coalesce((select sum(tax_paid_in_month_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'vat_tax_paid_in_month_minor', pg_catalog.trunc(coalesce((select sum(vat_tax_paid_in_month_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'tncn_tax_paid_in_month_minor', pg_catalog.trunc(coalesce((select sum(tncn_tax_paid_in_month_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'closing_unpaid_tax_minor', pg_catalog.trunc(coalesce((select sum(closing_unpaid_tax_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'closing_unpaid_vat_minor', pg_catalog.trunc(coalesce((select sum(closing_unpaid_vat_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'closing_unpaid_tncn_minor', pg_catalog.trunc(coalesce((select sum(closing_unpaid_tncn_num) from book_metrics_enriched), 0::numeric), 0)::text,
           'unpaid_tax_entry_count', coalesce((select sum(unpaid_tax_entry_count) from book_metrics_enriched), 0)::integer
         ),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'project_id', pg.project_id,
                        'project_display_name', pg.project_display_name,
                        'project_active', pg.project_active,
                        'accountant_ref', pg.accountant_user_id,
                        'responsible_accountant_display_name', pg.accountant_display_name,
                        'is_currently_assigned', pg.is_currently_assigned,
                        'contract_type', pg.contract_type,
                        'project_revenue_status', 'MISSING_CANONICAL_SOURCE',
                        'project_revenue_minor', null,
                        'vendor_count', pg.vendor_count,
                        'partner_count', pg.partner_count,
                        'obligations_in_month_minor', pg_catalog.trunc(pg.obligations_num, 0)::text,
                        'paid_in_month_minor', pg_catalog.trunc(pg.paid_num, 0)::text,
                        'advanced_in_month_minor', pg_catalog.trunc(pg.advanced_num, 0)::text,
                        'advance_offset_in_month_minor', pg_catalog.trunc(pg.advance_offset_num, 0)::text,
                        'paid_and_advanced_in_month_minor', pg_catalog.trunc(pg.paid_and_advanced_num, 0)::text,
                        'closing_payable_minor', pg_catalog.trunc(pg.closing_payable_num, 0)::text,
                        'closing_advance_minor', pg_catalog.trunc(pg.closing_advance_num, 0)::text,
                        'overdue_payable_minor', pg_catalog.trunc(pg.overdue_payable_num, 0)::text,
                        'overdue_entry_count', pg.overdue_entry_count,
                        'in_month_entry_count', pg.in_month_entry_count,
                        'opening_unpaid_tax_minor', pg_catalog.trunc(pg.opening_unpaid_tax_num, 0)::text,
                        'tax_in_month_minor', pg_catalog.trunc(pg.tax_in_month_num, 0)::text,
                        'vat_tax_in_month_minor', pg_catalog.trunc(pg.vat_tax_in_month_num, 0)::text,
                        'tncn_tax_in_month_minor', pg_catalog.trunc(pg.tncn_tax_in_month_num, 0)::text,
                        'tax_paid_in_month_minor', pg_catalog.trunc(pg.tax_paid_in_month_num, 0)::text,
                        'vat_tax_paid_in_month_minor', pg_catalog.trunc(pg.vat_tax_paid_in_month_num, 0)::text,
                        'tncn_tax_paid_in_month_minor', pg_catalog.trunc(pg.tncn_tax_paid_in_month_num, 0)::text,
                        'closing_unpaid_tax_minor', pg_catalog.trunc(pg.closing_unpaid_tax_num, 0)::text,
                        'closing_unpaid_vat_minor', pg_catalog.trunc(pg.closing_unpaid_vat_num, 0)::text,
                        'closing_unpaid_tncn_minor', pg_catalog.trunc(pg.closing_unpaid_tncn_num, 0)::text,
                        'unpaid_tax_entry_count', pg.unpaid_tax_entry_count
                      )
                      order by
                        (not pg.is_currently_assigned) asc,
                        pg_catalog.lower(pg.project_display_name) asc,
                        pg.project_id asc,
                        pg_catalog.lower(pg.accountant_display_name) asc,
                        case pg.contract_type
                          when 'SEASONAL' then 1
                          when 'OFFICIAL' then 2
                          else 3
                        end asc
                    )
               from pa_groups pg
           ),
           '[]'::jsonb
         ),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'project_id', pj.project_id,
                        'project_display_name', pj.project_display_name,
                        'project_active', pj.project_active,
                        'partner_count', pj.partner_count,
                        'sub_ledger_count', pj.sub_ledger_count,
                        'obligations_in_month_minor', pg_catalog.trunc(pj.obligations_num, 0)::text,
                        'paid_in_month_minor', pg_catalog.trunc(pj.paid_num, 0)::text,
                        'advanced_in_month_minor', pg_catalog.trunc(pj.advanced_num, 0)::text,
                        'advance_offset_in_month_minor', pg_catalog.trunc(pj.advance_offset_num, 0)::text,
                        'paid_and_advanced_in_month_minor', pg_catalog.trunc(pj.paid_and_advanced_num, 0)::text,
                        'closing_payable_minor', pg_catalog.trunc(pj.closing_payable_num, 0)::text,
                        'closing_advance_minor', pg_catalog.trunc(pj.closing_advance_num, 0)::text,
                        'overdue_payable_minor', pg_catalog.trunc(pj.overdue_payable_num, 0)::text,
                        'overdue_entry_count', pj.overdue_entry_count,
                        'in_month_entry_count', pj.in_month_entry_count,
                        'opening_unpaid_tax_minor', pg_catalog.trunc(pj.opening_unpaid_tax_num, 0)::text,
                        'tax_in_month_minor', pg_catalog.trunc(pj.tax_in_month_num, 0)::text,
                        'vat_tax_in_month_minor', pg_catalog.trunc(pj.vat_tax_in_month_num, 0)::text,
                        'tncn_tax_in_month_minor', pg_catalog.trunc(pj.tncn_tax_in_month_num, 0)::text,
                        'tax_paid_in_month_minor', pg_catalog.trunc(pj.tax_paid_in_month_num, 0)::text,
                        'vat_tax_paid_in_month_minor', pg_catalog.trunc(pj.vat_tax_paid_in_month_num, 0)::text,
                        'tncn_tax_paid_in_month_minor', pg_catalog.trunc(pj.tncn_tax_paid_in_month_num, 0)::text,
                        'closing_unpaid_tax_minor', pg_catalog.trunc(pj.closing_unpaid_tax_num, 0)::text,
                        'closing_unpaid_vat_minor', pg_catalog.trunc(pj.closing_unpaid_vat_num, 0)::text,
                        'closing_unpaid_tncn_minor', pg_catalog.trunc(pj.closing_unpaid_tncn_num, 0)::text,
                        'unpaid_tax_entry_count', pj.unpaid_tax_entry_count
                      )
                      order by pg_catalog.lower(pj.project_display_name) asc, pj.project_id asc
                    )
               from proj_groups pj
           ),
           '[]'::jsonb
         ),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'partner_kind', pt.partner_kind,
                        'partner_id', pt.partner_id,
                        'display_name', pt.partner_display_name,
                        'tax_type', pt.partner_tax_type,
                        'default_tax_rate_bps', pt.partner_default_tax_rate_bps,
                        'sub_ledger_count', pt.sub_ledger_count,
                        'obligations_in_month_minor', pg_catalog.trunc(pt.obligations_num, 0)::text,
                        'paid_in_month_minor', pg_catalog.trunc(pt.paid_num, 0)::text,
                        'advanced_in_month_minor', pg_catalog.trunc(pt.advanced_num, 0)::text,
                        'advance_offset_in_month_minor', pg_catalog.trunc(pt.advance_offset_num, 0)::text,
                        'paid_and_advanced_in_month_minor', pg_catalog.trunc(pt.paid_and_advanced_num, 0)::text,
                        'closing_payable_minor', pg_catalog.trunc(pt.closing_payable_num, 0)::text,
                        'closing_advance_minor', pg_catalog.trunc(pt.closing_advance_num, 0)::text,
                        'shared_advance_closing_minor', pg_catalog.trunc(pt.shared_advance_closing_num, 0)::text,
                        'overdue_payable_minor', pg_catalog.trunc(pt.overdue_payable_num, 0)::text,
                        'overdue_entry_count', pt.overdue_entry_count,
                        'in_month_entry_count', pt.in_month_entry_count,
                        'opening_unpaid_tax_minor', pg_catalog.trunc(pt.opening_unpaid_tax_num, 0)::text,
                        'tax_in_month_minor', pg_catalog.trunc(pt.tax_in_month_num, 0)::text,
                        'vat_tax_in_month_minor', pg_catalog.trunc(pt.vat_tax_in_month_num, 0)::text,
                        'tncn_tax_in_month_minor', pg_catalog.trunc(pt.tncn_tax_in_month_num, 0)::text,
                        'tax_paid_in_month_minor', pg_catalog.trunc(pt.tax_paid_in_month_num, 0)::text,
                        'vat_tax_paid_in_month_minor', pg_catalog.trunc(pt.vat_tax_paid_in_month_num, 0)::text,
                        'tncn_tax_paid_in_month_minor', pg_catalog.trunc(pt.tncn_tax_paid_in_month_num, 0)::text,
                        'closing_unpaid_tax_minor', pg_catalog.trunc(pt.closing_unpaid_tax_num, 0)::text,
                        'closing_unpaid_vat_minor', pg_catalog.trunc(pt.closing_unpaid_vat_num, 0)::text,
                        'closing_unpaid_tncn_minor', pg_catalog.trunc(pt.closing_unpaid_tncn_num, 0)::text,
                        'unpaid_tax_entry_count', pt.unpaid_tax_entry_count
                      )
                      order by pt.partner_kind asc, pg_catalog.lower(pt.partner_display_name) asc, pt.partner_id asc
                    )
               from partner_groups pt
           ),
           '[]'::jsonb
         ),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'period_key', pog.period_key,
                        'period_id', pog.period_id,
                        'period_code', pog.period_code,
                        'period_label', pog.period_label,
                        'start_date', pog.start_date::text,
                        'end_date', pog.end_date::text,
                        'base_obligations_minor', pg_catalog.trunc(pog.base_obligations_num, 0)::text,
                        'remaining_payable_minor', pg_catalog.trunc(pog.remaining_payable_num, 0)::text,
                        'tax_incurred_minor', pg_catalog.trunc(pog.tax_incurred_num, 0)::text,
                        'vat_tax_incurred_minor', pg_catalog.trunc(pog.vat_tax_incurred_num, 0)::text,
                        'tncn_tax_incurred_minor', pg_catalog.trunc(pog.tncn_tax_incurred_num, 0)::text,
                        'tax_paid_minor', pg_catalog.trunc(pog.tax_paid_num, 0)::text,
                        'vat_tax_paid_minor', pg_catalog.trunc(pog.vat_tax_paid_num, 0)::text,
                        'tncn_tax_paid_minor', pg_catalog.trunc(pog.tncn_tax_paid_num, 0)::text,
                        'unpaid_tax_minor', pg_catalog.trunc(pog.unpaid_vat_num + pog.unpaid_tncn_num, 0)::text,
                        'unpaid_vat_minor', pg_catalog.trunc(pog.unpaid_vat_num, 0)::text,
                        'unpaid_tncn_minor', pg_catalog.trunc(pog.unpaid_tncn_num, 0)::text,
                        'unpaid_tax_entry_count', pog.unpaid_tax_entry_count
                      )
                      order by pog.start_date desc, pog.period_key desc
                    )
               from period_origin_groups pog
           ),
           '[]'::jsonb
         ),
         coalesce(
           (
            select pg_catalog.jsonb_agg(
                     (
                       pg_catalog.jsonb_build_object(
                         'project_id', r.project_id,
                         'project_display_name', r.project_display_name,
                         'project_active', r.project_active,
                         'accountant_ref', r.accountant_user_id,
                         'responsible_accountant_display_name', r.accountant_display_name,
                         'is_currently_assigned', r.is_currently_assigned,
                         'partner_kind', r.partner_kind,
                         'partner_id', r.partner_id,
                         'vendor_id', r.partner_id,
                         'vendor_display_name', r.partner_display_name,
                         'partner_display_name', r.partner_display_name,
                         'vendor_active', r.partner_active,
                         'partner_active', r.partner_active,
                         'tax_type', r.partner_tax_type,
                         'default_tax_rate_bps', r.partner_default_tax_rate_bps,
                         'contract_type', r.contract_type,
                         'project_revenue_status', 'MISSING_CANONICAL_SOURCE',
                         'project_revenue_minor', null,
                         'balance_before_month_minor', pg_catalog.trunc(r.before_month_num, 0)::text,
                         'opening_payable_in_month_minor', pg_catalog.trunc(r.opening_payable_num, 0)::text,
                         'opening_advance_in_month_minor', pg_catalog.trunc(r.opening_advance_num, 0)::text,
                         'opening_payable_minor', pg_catalog.trunc(r.opening_net_payable_num, 0)::text,
                         'opening_advance_minor', pg_catalog.trunc(r.opening_net_advance_num, 0)::text,
                         'obligations_in_month_minor', pg_catalog.trunc(r.obligations_num, 0)::text,
                         'paid_in_month_minor', pg_catalog.trunc(r.paid_num, 0)::text,
                         'advanced_in_month_minor', pg_catalog.trunc(r.advanced_num, 0)::text,
                         'advance_offset_in_month_minor', pg_catalog.trunc(r.advance_offset_num, 0)::text
                       )
                       || pg_catalog.jsonb_build_object(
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
                         'overdue_payable_minor', pg_catalog.trunc(r.overdue_payable_num, 0)::text,
                         'overdue_entry_count', r.overdue_entry_count,
                         'current_balance_minor', pg_catalog.trunc(r.current_num, 0)::text,
                         'in_month_entry_count', r.in_month_entry_count,
                         'total_entry_count', r.total_entry_count,
                         'opening_unpaid_tax_minor', pg_catalog.trunc(r.opening_unpaid_tax_num, 0)::text,
                         'tax_in_month_minor', pg_catalog.trunc(r.tax_in_month_num, 0)::text,
                         'vat_tax_in_month_minor', pg_catalog.trunc(r.vat_tax_in_month_num, 0)::text,
                         'tncn_tax_in_month_minor', pg_catalog.trunc(r.tncn_tax_in_month_num, 0)::text,
                         'tax_paid_in_month_minor', pg_catalog.trunc(r.tax_paid_in_month_num, 0)::text,
                         'vat_tax_paid_in_month_minor', pg_catalog.trunc(r.vat_tax_paid_in_month_num, 0)::text,
                         'tncn_tax_paid_in_month_minor', pg_catalog.trunc(r.tncn_tax_paid_in_month_num, 0)::text,
                         'closing_unpaid_tax_minor', pg_catalog.trunc(r.closing_unpaid_tax_num, 0)::text,
                         'closing_unpaid_vat_minor', pg_catalog.trunc(r.closing_unpaid_vat_num, 0)::text,
                         'closing_unpaid_tncn_minor', pg_catalog.trunc(r.closing_unpaid_tncn_num, 0)::text,
                         'unpaid_tax_entry_count', r.unpaid_tax_entry_count
                       )
                     )
                      order by
                        (not r.is_currently_assigned) asc,
                        pg_catalog.lower(r.project_display_name) asc,
                        r.project_id asc,
                        pg_catalog.lower(r.accountant_display_name) asc,
                        case r.contract_type
                          when 'SEASONAL' then 1
                          when 'OFFICIAL' then 2
                          else 3
                        end asc,
                        pg_catalog.abs(r.closing_num) desc,
                        r.partner_kind asc,
                        pg_catalog.lower(r.partner_display_name) asc,
                        r.partner_id asc
                    )
               from book_metrics_enriched r
           ),
           '[]'::jsonb
         ),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'partner_kind', sa.partner_kind,
                        'partner_id', sa.partner_id,
                        'display_name', sa.display_name,
                        'tax_type', sa.tax_type,
                        'opening_balance_minor', pg_catalog.trunc(sa.opening_num, 0)::text,
                        'funded_in_period_minor', pg_catalog.trunc(sa.funded_num, 0)::text,
                        'refunded_in_period_minor', pg_catalog.trunc(sa.refunded_num, 0)::text,
                        'offset_in_period_minor', pg_catalog.trunc(sa.offset_num, 0)::text,
                        'closing_balance_minor', pg_catalog.trunc(sa.closing_num, 0)::text
                      )
                      order by sa.partner_kind asc, pg_catalog.lower(sa.display_name) asc, sa.partner_id asc
                    )
               from shared_adv_agg sa
           ),
           '[]'::jsonb
         )
    into v_totals,
         v_project_acct_summaries,
         v_project_summaries,
         v_partner_summaries,
         v_period_tax_summaries,
         v_rows,
         v_shared_advance_rows;

  if v_vis = 'ALL'
     and p_project_id is null
     and p_accountant_user_id is null
     and p_contract_type in ('all', 'UNCLASSIFIED') then
    with partner_catalog as (
      select 'VENDOR'::text as partner_kind, v.vendor_id as partner_id, v.tax_type
        from public.vendors v
       where v.vendor_id <> '__system_vendor__'
         and v_partner_kind in ('ALL', 'VENDOR')
      union all
      select 'COLLABORATOR'::text as partner_kind, c.collaborator_id as partner_id, c.tax_type
        from public.collaborators c
       where c.collaborator_id <> '__system_vendor__'
         and v_partner_kind in ('ALL', 'COLLABORATOR')
    ),
    filtered_catalog as (
      select pc.partner_kind, pc.partner_id
        from partner_catalog pc
       where (v_partner_filter is null or pc.partner_id = v_partner_filter)
         and (
           v_tax_type = 'all'
           or (v_tax_type = 'UNCLASSIFIED' and pc.tax_type is null)
           or pc.tax_type = v_tax_type
         )
    ),
    legacy_probe as (
      select distinct e.partner_kind, coalesce(e.vendor_id, e.collaborator_id) as partner_id
        from public.vendor_finance_entries e
        join filtered_catalog fc
          on fc.partner_kind = e.partner_kind
         and fc.partner_id = coalesce(e.vendor_id, e.collaborator_id)
       where e.ledger_scope = 'LEGACY_UNALLOCATED'
       limit 10001
    )
    select pg_catalog.count(*)::integer
      into v_probe_count
      from legacy_probe;

    if v_probe_count > 10000 then
      raise exception 'ROW_LIMIT_EXCEEDED' using errcode = '22023';
    end if;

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
       where (v_partner_filter is null or pc.partner_id = v_partner_filter)
         and (
           v_tax_type = 'all'
           or (v_tax_type = 'UNCLASSIFIED' and pc.tax_type is null)
           or pc.tax_type = v_tax_type
         )
    ),
    legacy_flags as (
      select e.*,
             coalesce(e.vendor_id, e.collaborator_id) as partner_id,
             orig.effective_date as orig_effective_date,
             (
               case
                 when v_is_all_periods then false
                 when p_period_id is not null then
                   ((e.period_id is not null and ep.end_date < v_start) or (e.period_id is null and e.effective_date < v_start))
                 else e.effective_date < v_start
               end
             ) as is_before_window,
             (
               case
                 when v_is_all_periods then e.effective_date <= v_end
                 when p_period_id is not null then
                   ((e.period_id = p_period_id) or (e.period_id is null and e.effective_date >= v_start and e.effective_date <= v_end))
                 else (e.effective_date >= v_start and e.effective_date <= v_end)
               end
             ) as is_in_window,
             (
               case
                 when v_is_all_periods then e.effective_date <= v_end
                 when p_period_id is not null then
                   ((e.period_id is not null and ep.end_date <= v_end) or (e.period_id is null and e.effective_date <= v_end))
                 else e.effective_date <= v_end
               end
             ) as is_up_to_end,
             (
               case
                 when v_is_all_periods then false
                 when p_period_id is not null then
                   ((orig.period_id is not null and orig_ep.end_date < v_start) or (orig.period_id is null and orig.effective_date < v_start))
                 else orig.effective_date < v_start
               end
             ) as orig_is_before_window,
             exists (
               select 1
                 from public.vendor_finance_entries rev
                 left join public.finance_accounting_periods rep
                   on rep.period_id = rev.period_id
                where rev.reverses_entry_id = e.entry_id
                  and (
                    case
                      when v_is_all_periods then false
                      when p_period_id is not null then
                        ((rev.period_id is not null and rep.end_date < v_start) or (rev.period_id is null and rev.effective_date < v_start))
                      else rev.effective_date < v_start
                    end
                  )
             ) as is_reversed_before_window,
             exists (
               select 1
                 from public.vendor_finance_entries rev
                 left join public.finance_accounting_periods rep
                   on rep.period_id = rev.period_id
                where rev.reverses_entry_id = e.entry_id
                  and (
                    case
                      when v_is_all_periods then rev.effective_date <= v_end
                      when p_period_id is not null then
                        ((rev.period_id is not null and rep.end_date <= v_end) or (rev.period_id is null and rev.effective_date <= v_end))
                      else rev.effective_date <= v_end
                    end
                  )
             ) as is_reversed_as_of,
             coalesce(ts_agg.settled_before_window_num, 0::numeric) as settled_before_window_num,
             coalesce(ts_agg.settled_in_window_num, 0::numeric) as settled_in_window_num,
             coalesce(ts_agg.settled_up_to_end_num, 0::numeric) as settled_up_to_end_num
        from public.vendor_finance_entries e
        join filtered_catalog fc
          on fc.partner_kind = e.partner_kind
         and fc.partner_id = coalesce(e.vendor_id, e.collaborator_id)
        left join public.finance_accounting_periods ep
          on ep.period_id = e.period_id
        left join public.vendor_finance_entries orig
          on orig.entry_id = e.reverses_entry_id
        left join public.finance_accounting_periods orig_ep
          on orig_ep.period_id = orig.period_id
        left join lateral (
          select case
                   when v_is_all_periods then 0::numeric
                   else coalesce(pg_catalog.sum(tsi.signed_settled_tax_minor::numeric) filter (
                     where tsi.paid_date < v_start
                   ), 0::numeric)
                 end as settled_before_window_num,
                 coalesce(pg_catalog.sum(tsi.signed_settled_tax_minor::numeric) filter (
                   where case
                     when v_is_all_periods then tsi.paid_date <= v_end
                     else (tsi.paid_date >= v_start and tsi.paid_date <= v_end)
                   end
                 ), 0::numeric) as settled_in_window_num,
                 coalesce(pg_catalog.sum(tsi.signed_settled_tax_minor::numeric) filter (
                   where tsi.paid_date <= v_end
                 ), 0::numeric) as settled_up_to_end_num
            from public.vendor_finance_tax_settlement_items tsi
           where e.tax_amount_minor > 0
             and e.entry_type <> 'REVERSAL'
             and tsi.entry_id = e.entry_id
        ) ts_agg on true
       where e.ledger_scope = 'LEGACY_UNALLOCATED'
    ),
    legacy_active as (
      select lf.*
        from legacy_flags lf
       where lf.is_up_to_end
         and lf.entry_type <> 'REVERSAL'
         and not lf.is_reversed_as_of
    ),
    legacy_reductions as (
      select la.partner_kind,
             la.partner_id,
             coalesce(sum(la.amount_minor::numeric) filter (where la.balance_delta_minor < 0), 0::numeric) as total_reduction_num
        from legacy_active la
       group by la.partner_kind, la.partner_id
    ),
    legacy_fifo as (
      select la.partner_kind,
             la.partner_id,
             la.due_date,
             (
               la.amount_minor::numeric - greatest(
                 0::numeric,
                 least(
                   la.amount_minor::numeric,
                   coalesce(lr.total_reduction_num, 0::numeric) - (
                     sum(la.amount_minor::numeric) over (
                       partition by la.partner_kind, la.partner_id
                       order by la.effective_date asc, la.vendor_sequence asc
                       rows between unbounded preceding and current row
                     ) - la.amount_minor::numeric
                   )
                 )
               )
             ) as remaining_payable_num
        from legacy_active la
        left join legacy_reductions lr
          on lr.partner_kind = la.partner_kind
         and lr.partner_id = la.partner_id
       where la.balance_delta_minor > 0
    ),
    legacy_overdue as (
      select lfi.partner_kind,
             lfi.partner_id,
             coalesce(sum(lfi.remaining_payable_num) filter (
               where lfi.remaining_payable_num > 0 and lfi.due_date is not null and lfi.due_date < v_end
             ), 0::numeric) as overdue_payable_num,
             count(*) filter (
               where lfi.remaining_payable_num > 0 and lfi.due_date is not null and lfi.due_date < v_end
             )::integer as overdue_entry_count
        from legacy_fifo lfi
       group by lfi.partner_kind, lfi.partner_id
    ),
    legacy_books as (
      select lf.partner_kind,
             lf.partner_id,
             fc.display_name as partner_display_name,
             fc.active as partner_active,
             fc.tax_type as partner_tax_type,
             coalesce(sum(lf.balance_delta_minor::numeric) filter (where lf.is_before_window), 0::numeric) as before_month_num,
             coalesce(sum(lf.amount_minor::numeric) filter (
               where lf.is_in_window
                 and (
                   (lf.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE') and not lf.is_reversed_as_of)
                   or (lf.entry_type = 'REVERSAL' and lf.balance_delta_minor > 0 and lf.orig_is_before_window)
                 )
             ), 0::numeric) as obligations_num,
             coalesce(sum(lf.amount_minor::numeric) filter (
               where lf.is_in_window
                 and (
                   (lf.entry_type in ('PAYMENT_RECORDED', 'ADVANCE_RECORDED', 'ADJUSTMENT_DECREASE') and not lf.is_reversed_as_of)
                   or (lf.entry_type = 'REVERSAL' and lf.balance_delta_minor < 0 and lf.orig_is_before_window)
                 )
             ), 0::numeric) as paid_and_advanced_num,
             coalesce(sum(lf.balance_delta_minor::numeric) filter (where lf.is_up_to_end), 0::numeric) as closing_num,
             count(*) filter (where lf.is_in_window)::integer as in_month_entry_count,
             coalesce(max(lo.overdue_payable_num), 0::numeric) as overdue_payable_num,
             coalesce(max(lo.overdue_entry_count), 0)::integer as overdue_entry_count,
             case
               when v_is_all_periods then 0::numeric
               else greatest(
                 0::numeric,
                 coalesce(sum(lf.tax_signed_delta_minor::numeric - lf.settled_before_window_num) filter (
                   where lf.entry_type <> 'REVERSAL'
                     and lf.is_before_window
                     and not lf.is_reversed_before_window
                 ), 0::numeric)
               )
             end as opening_unpaid_tax_num,
             coalesce(sum(
               case
                 when lf.entry_type <> 'REVERSAL' then
                   (case
                     when lf.is_in_window and not lf.is_reversed_as_of then 1
                     when lf.is_before_window and not lf.is_reversed_before_window and lf.is_reversed_as_of then -1
                     else 0
                   end)::numeric * lf.tax_signed_delta_minor::numeric
                 else 0::numeric
               end
             ), 0::numeric) as tax_in_month_num,
             coalesce(sum(lf.settled_in_window_num) filter (where lf.entry_type <> 'REVERSAL'), 0::numeric) as tax_paid_in_month_num,
             greatest(
               0::numeric,
               coalesce(sum(lf.tax_signed_delta_minor::numeric - lf.settled_up_to_end_num) filter (
                 where lf.entry_type <> 'REVERSAL'
                   and lf.tax_type_snapshot = 'VAT'
                   and lf.is_up_to_end
                   and not lf.is_reversed_as_of
               ), 0::numeric)
             ) as closing_unpaid_vat_num,
             greatest(
               0::numeric,
               coalesce(sum(lf.tax_signed_delta_minor::numeric - lf.settled_up_to_end_num) filter (
                 where lf.entry_type <> 'REVERSAL'
                   and lf.tax_type_snapshot = 'TNCN'
                   and lf.is_up_to_end
                   and not lf.is_reversed_as_of
               ), 0::numeric)
             ) as closing_unpaid_tncn_num,
             coalesce(sum(lf.tax_signed_delta_minor::numeric) filter (
               where lf.entry_type <> 'REVERSAL'
                 and lf.is_up_to_end
                 and not lf.is_reversed_as_of
             ), 0::numeric) as tax_incurred_up_to_end_num,
             count(*) filter (
               where lf.entry_type <> 'REVERSAL'
                 and lf.is_up_to_end
                 and not lf.is_reversed_as_of
                 and lf.tax_signed_delta_minor > 0
                 and lf.settled_up_to_end_num <= 0::numeric
             )::integer as unpaid_tax_entry_count
        from legacy_flags lf
        join filtered_catalog fc
          on fc.partner_kind = lf.partner_kind
         and fc.partner_id = lf.partner_id
        left join legacy_overdue lo
          on lo.partner_kind = lf.partner_kind
         and lo.partner_id = lf.partner_id
       group by lf.partner_kind, lf.partner_id, fc.display_name, fc.active, fc.tax_type
    )
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'partner_kind', lb.partner_kind,
                 'partner_id', lb.partner_id,
                 'vendor_id', lb.partner_id,
                 'vendor_display_name', lb.partner_display_name,
                 'partner_display_name', lb.partner_display_name,
                 'vendor_active', lb.partner_active,
                 'partner_active', lb.partner_active,
                 'tax_type', lb.partner_tax_type,
                 'balance_before_month_minor', pg_catalog.trunc(lb.before_month_num, 0)::text,
                 'obligations_in_month_minor', pg_catalog.trunc(lb.obligations_num, 0)::text,
                 'paid_and_advanced_in_month_minor', pg_catalog.trunc(lb.paid_and_advanced_num, 0)::text,
                 'closing_balance_minor', pg_catalog.trunc(lb.closing_num, 0)::text,
                 'closing_direction', case
                   when lb.closing_num > 0 then 'PAYABLE'
                   when lb.closing_num < 0 then 'ADVANCE'
                   else 'BALANCED'
                 end,
                 'overdue_payable_minor', pg_catalog.trunc(lb.overdue_payable_num, 0)::text,
                 'overdue_entry_count', lb.overdue_entry_count,
                 'in_month_entry_count', lb.in_month_entry_count,
                 'opening_unpaid_tax_minor', pg_catalog.trunc(lb.opening_unpaid_tax_num, 0)::text,
                 'tax_in_month_minor', pg_catalog.trunc(lb.tax_in_month_num, 0)::text,
                 'tax_paid_in_month_minor', pg_catalog.trunc(lb.tax_paid_in_month_num, 0)::text,
                 'closing_unpaid_tax_minor', pg_catalog.trunc(lb.closing_unpaid_vat_num + lb.closing_unpaid_tncn_num, 0)::text,
                 'closing_unpaid_vat_minor', pg_catalog.trunc(lb.closing_unpaid_vat_num, 0)::text,
                 'closing_unpaid_tncn_minor', pg_catalog.trunc(lb.closing_unpaid_tncn_num, 0)::text,
                 'unpaid_tax_entry_count', lb.unpaid_tax_entry_count
               )
               order by pg_catalog.abs(lb.closing_num) desc, lb.partner_kind asc, pg_catalog.lower(lb.partner_display_name) asc, lb.partner_id asc
             ),
             '[]'::jsonb
           )
      into v_legacy_rows
      from legacy_books lb
     where v_tax_status = 'all'
        or (v_tax_status = 'unpaid' and (lb.closing_unpaid_vat_num + lb.closing_unpaid_tncn_num) > 0)
        or (
          v_tax_status = 'settled'
          and lb.tax_incurred_up_to_end_num > 0
          and (lb.closing_unpaid_vat_num + lb.closing_unpaid_tncn_num) = 0
        )
        or (
          v_tax_status = 'has_tax'
          and (
            lb.tax_in_month_num <> 0
            or lb.tax_paid_in_month_num <> 0
            or (lb.closing_unpaid_vat_num + lb.closing_unpaid_tncn_num) > 0
            or lb.tax_incurred_up_to_end_num > 0
          )
        );
  end if;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_auth->>'authorization_date',
    'allowed_actions', pg_catalog.jsonb_build_object(
      'visibility_scope', v_vis,
      'can_view', true,
      'can_record', coalesce((v_auth->>'can_record')::boolean, false),
      'can_reconcile', coalesce((v_auth->>'can_reconcile')::boolean, false),
      'can_manage_project_assignments', coalesce((v_auth->>'can_manage_project_assignments')::boolean, false),
      'can_manage_periods', coalesce((v_auth->>'can_manage_periods')::boolean, false),
      'can_view_shared_advance', v_can_view_shared,
      'can_fund_vendor_advance', coalesce((v_auth->>'can_fund_vendor_advance')::boolean, false),
      'can_record_vendor_refund', coalesce((v_auth->>'can_record_vendor_refund')::boolean, false),
      'can_apply_vendor_advance', coalesce((v_auth->>'can_apply_vendor_advance')::boolean, false),
      'active_assigned_project_count', coalesce((v_auth->>'active_assigned_project_count')::integer, 0)
    ),
    'period', v_window,
    'filters', pg_catalog.jsonb_build_object(
      'period_mode', coalesce(v_window->>'mode', 'month'),
      'month', p_month,
      'period_id', p_period_id,
      'from_date', case when v_is_all_periods then null else v_start::text end,
      'to_date', case when v_is_all_periods then null else v_end::text end,
      'project_id', p_project_id,
      'accountant_ref', p_accountant_user_id,
      'vendor_id', v_partner_filter,
      'partner_id', v_partner_filter,
      'partner_kind', v_partner_kind,
      'tax_type', v_tax_type,
      'tax_status', v_tax_status,
      'contract_type', p_contract_type,
      'group_by', v_group_by
    ),
    'totals', v_totals,
    'project_accountant_summaries', v_project_acct_summaries,
    'project_summaries', v_project_summaries,
    'partner_summaries', v_partner_summaries,
    'period_tax_summaries', v_period_tax_summaries,
    'rows', v_rows,
    'legacy_unallocated_rows', v_legacy_rows,
    'shared_advance_rows', v_shared_advance_rows
  );
end;
$function$;

revoke all on function public.vendor_finance_get_monthly_report(
  uuid, uuid, text, text, uuid, text, text, text, text, text, uuid, date, date, text, text, text
) from public, anon, authenticated, service_role;

grant execute on function public.vendor_finance_get_monthly_report(
  uuid, uuid, text, text, uuid, text, text, text, text, text, uuid, date, date, text, text, text
) to service_role;

-- =============================================================================
-- SECTION 10: Ownership Alignment ($owner_align$)
-- =============================================================================
do $owner_align$
declare
  v_base_owner_oid oid;
  v_base_owner name;
  v_base_owner_bypassrls boolean := false;
  v_tbl text;
  v_tbl_oid oid;
  v_tbl_owner oid;
  v_sig text;
  v_oid oid;
  v_proc_owner oid;
  v_all_tables constant text[] := array[
    'public.vendor_finance_tax_document_counters',
    'public.vendor_finance_tax_settlements',
    'public.vendor_finance_tax_settlement_items'
  ];
  v_all_sigs constant text[] := array[
    'public.vendor_finance__internal_immutable_guard()',
    'public.vendor_finance__internal_tax_settlement_write_guard()',
    'public.vendor_finance__internal_entry_integrity_guard()',
    'public.vendor_finance__internal_lock_partner(text, text)',
    'public.vendor_finance__internal_next_tax_document_no(date)',
    'public.vendor_finance__internal_resolve_entry_tax(text, bigint, text, integer, boolean, integer, text)',
    'public.vendor_finance__internal_entry_projection(public.vendor_finance_entries, jsonb, jsonb)',
    'public.vendor_finance__internal_tax_settlement_projection(public.vendor_finance_tax_settlements)',
    'public.vendor_finance_update_partner_tax_type(uuid, uuid, text, text, text, text, uuid, text, integer)',
    'public.vendor_finance_record_entry(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, date, text, uuid, boolean, integer, text, boolean)',
    'public.vendor_finance_update_entry_tax_v1(uuid, uuid, uuid, boolean, integer, text, boolean, text, uuid, text)',
    'public.vendor_finance_reverse_entry(uuid, uuid, uuid, date, text, uuid, text)',
    'public.vendor_finance_preview_entries_batch(uuid, uuid, jsonb)',
    'public.vendor_finance_record_entries_batch(uuid, uuid, jsonb, text, uuid, text)',
    'public.vendor_finance_settle_tax_entries_v1(uuid, uuid, text, uuid[], date, text, uuid, text, uuid, text)',
    'public.vendor_finance_reverse_tax_settlement_v1(uuid, uuid, uuid, date, text, uuid, text)',
    'public.vendor_finance_list_actor_context_options(uuid, uuid)',
    'public.vendor_finance_get_vendor(uuid, uuid, text, text, uuid, text, text, text, text)',
    'public.vendor_finance_list_vendors(uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean, text, uuid, text, date, date)',
    'public.vendor_finance_export_vendors(uuid, uuid, text, text, text, text, uuid, text, text, text, text, boolean, text, text, uuid, text, date, date)',
    'public.vendor_finance_list_tax_ledger_items_v1(uuid, uuid, text, text, text, text, text, uuid, date, date, integer)',
    'public.vendor_finance_get_bod_tax_backlog_v1(uuid, uuid)',
    'public.vendor_finance_get_monthly_report(uuid, uuid, text, text, uuid, text, text, text, text, text, uuid, date, date, text, text, text)'
  ];
begin
  select c.relowner, r.rolname, (r.rolsuper or r.rolbypassrls)
    into v_base_owner_oid, v_base_owner, v_base_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_base_owner is null or v_base_owner_oid is null or not coalesce(v_base_owner_bypassrls, false) then
    raise exception 'Migration 373 owner_align failed: base owner missing or lacks BYPASSRLS'
      using errcode = '55000';
  end if;

  foreach v_tbl in array v_all_tables loop
    v_tbl_oid := pg_catalog.to_regclass(v_tbl);
    if v_tbl_oid is null then
      raise exception 'Migration 373 owner_align failed: missing table %', v_tbl
        using errcode = '55000';
    end if;
    select c.relowner into v_tbl_owner from pg_catalog.pg_class c where c.oid = v_tbl_oid;
    if pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET')
       and v_tbl_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter table %s owner to %I', v_tbl, v_base_owner);
    end if;
  end loop;

  foreach v_sig in array v_all_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 373 owner_align failed: missing routine %', v_sig
        using errcode = '55000';
    end if;
    select p.proowner into v_proc_owner from pg_catalog.pg_proc p where p.oid = v_oid;
    if pg_catalog.pg_has_role(current_user, v_base_owner_oid, 'SET')
       and v_proc_owner is distinct from v_base_owner_oid then
      execute pg_catalog.format('alter function %s owner to %I', v_sig, v_base_owner);
    end if;
  end loop;
end
$owner_align$;

-- =============================================================================
-- SECTION 11: Fail-Closed Security, RLS, Zero-Overload & ACL Postcheck
-- =============================================================================
do $postcheck$
declare
  v_tbl text;
  v_tbl_oid oid;
  v_tbl_rec record;
  v_sig text;
  v_oid oid;
  v_rec record;
  v_fn_name text;
  v_overload_count integer;
  v_bad_internal_count integer := 0;
  v_new_tables constant text[] := array[
    'public.vendor_finance_tax_document_counters',
    'public.vendor_finance_tax_settlements',
    'public.vendor_finance_tax_settlement_items'
  ];
  v_retired_sigs constant text[] := array[
    'public.vendor_finance_update_partner_tax_type(uuid, uuid, text, text, text, text, uuid, text)',
    'public.vendor_finance_record_entry(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, date, text, uuid)',
    'public.vendor_finance_get_monthly_report(uuid, uuid, text, text, uuid, text, text, text, text, text, uuid, date, date, text)'
  ];
  v_public_sigs constant text[] := array[
    'public.vendor_finance_update_partner_tax_type(uuid, uuid, text, text, text, text, uuid, text, integer)',
    'public.vendor_finance_record_entry(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, date, text, uuid, boolean, integer, text, boolean)',
    'public.vendor_finance_update_entry_tax_v1(uuid, uuid, uuid, boolean, integer, text, boolean, text, uuid, text)',
    'public.vendor_finance_reverse_entry(uuid, uuid, uuid, date, text, uuid, text)',
    'public.vendor_finance_preview_entries_batch(uuid, uuid, jsonb)',
    'public.vendor_finance_record_entries_batch(uuid, uuid, jsonb, text, uuid, text)',
    'public.vendor_finance_settle_tax_entries_v1(uuid, uuid, text, uuid[], date, text, uuid, text, uuid, text)',
    'public.vendor_finance_reverse_tax_settlement_v1(uuid, uuid, uuid, date, text, uuid, text)',
    'public.vendor_finance_list_actor_context_options(uuid, uuid)',
    'public.vendor_finance_get_vendor(uuid, uuid, text, text, uuid, text, text, text, text)',
    'public.vendor_finance_list_vendors(uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean, text, uuid, text, date, date)',
    'public.vendor_finance_export_vendors(uuid, uuid, text, text, text, text, uuid, text, text, text, text, boolean, text, text, uuid, text, date, date)',
    'public.vendor_finance_list_tax_ledger_items_v1(uuid, uuid, text, text, text, text, text, uuid, date, date, integer)',
    'public.vendor_finance_get_bod_tax_backlog_v1(uuid, uuid)',
    'public.vendor_finance_get_monthly_report(uuid, uuid, text, text, uuid, text, text, text, text, text, uuid, date, date, text, text, text)'
  ];
  v_internal_definer_sigs constant text[] := array[
    'public.vendor_finance__internal_immutable_guard()',
    'public.vendor_finance__internal_tax_settlement_write_guard()',
    'public.vendor_finance__internal_entry_integrity_guard()',
    'public.vendor_finance__internal_lock_partner(text, text)',
    'public.vendor_finance__internal_next_tax_document_no(date)',
    'public.vendor_finance__internal_resolve_entry_tax(text, bigint, text, integer, boolean, integer, text)',
    'public.vendor_finance__internal_entry_projection(public.vendor_finance_entries, jsonb, jsonb)',
    'public.vendor_finance__internal_tax_settlement_projection(public.vendor_finance_tax_settlements)'
  ];
  v_unique_fn_names constant text[] := array[
    'vendor_finance_update_partner_tax_type',
    'vendor_finance_record_entry',
    'vendor_finance_update_entry_tax_v1',
    'vendor_finance_reverse_entry',
    'vendor_finance_preview_entries_batch',
    'vendor_finance_record_entries_batch',
    'vendor_finance_settle_tax_entries_v1',
    'vendor_finance_reverse_tax_settlement_v1',
    'vendor_finance_list_actor_context_options',
    'vendor_finance_get_vendor',
    'vendor_finance_list_vendors',
    'vendor_finance_export_vendors',
    'vendor_finance_list_tax_ledger_items_v1',
    'vendor_finance_get_bod_tax_backlog_v1',
    'vendor_finance_get_monthly_report'
  ];
begin
  foreach v_sig in array v_retired_sigs loop
    if pg_catalog.to_regprocedure(v_sig) is not null then
      raise exception 'Migration 373 postcheck failed: retired signature still exists: %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  foreach v_tbl in array v_new_tables loop
    v_tbl_oid := pg_catalog.to_regclass(v_tbl);
    if v_tbl_oid is null then
      raise exception 'Migration 373 postcheck failed: missing table %', v_tbl
        using errcode = '55000';
    end if;
    select c.relrowsecurity, c.relforcerowsecurity, (r.rolsuper or r.rolbypassrls) as owner_bypassrls
      into v_tbl_rec
      from pg_catalog.pg_class c
      join pg_catalog.pg_roles r on r.oid = c.relowner
     where c.oid = v_tbl_oid;
    if not coalesce(v_tbl_rec.relrowsecurity, false)
       or not coalesce(v_tbl_rec.relforcerowsecurity, false)
       or not coalesce(v_tbl_rec.owner_bypassrls, false) then
      raise exception 'Migration 373 postcheck failed: RLS/FORCE RLS/owner invalid on %', v_tbl
        using errcode = '55000';
    end if;
    if pg_catalog.has_table_privilege('public', v_tbl_oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       or pg_catalog.has_table_privilege('anon', v_tbl_oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       or pg_catalog.has_table_privilege('authenticated', v_tbl_oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       or pg_catalog.has_table_privilege('service_role', v_tbl_oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') then
      raise exception 'Migration 373 postcheck failed: unexpected table grant on %', v_tbl
        using errcode = '55000';
    end if;
  end loop;

  foreach v_fn_name in array v_unique_fn_names loop
    select count(*)::integer
      into v_overload_count
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = v_fn_name;
    if v_overload_count <> 1 then
      raise exception 'Migration 373 postcheck failed: expected 1 overload for %, got %', v_fn_name, v_overload_count
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_public_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 373 postcheck failed: missing public RPC %', v_sig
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
      raise exception 'Migration 373 postcheck failed: definer/search_path/BYPASSRLS invalid on %', v_sig
        using errcode = '55000';
    end if;
    if not pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Migration 373 postcheck failed: ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_definer_sigs loop
    v_oid := pg_catalog.to_regprocedure(v_sig);
    if v_oid is null then
      raise exception 'Migration 373 postcheck failed: missing internal helper %', v_sig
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
      raise exception 'Migration 373 postcheck failed: definer/search_path/BYPASSRLS invalid on internal %', v_sig
        using errcode = '55000';
    end if;
    if pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('public', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') then
      raise exception 'Migration 373 postcheck failed: non-zero grant on internal helper %', v_sig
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
    raise exception 'Migration 373 postcheck failed: % internal helper(s) have unexpected EXECUTE grants', v_bad_internal_count
      using errcode = '55000';
  end if;
end
$postcheck$;

commit;
