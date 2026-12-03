-- =============================================================================
-- Finance v2 Schema: Tax Classification, Global Debt Periods, CTV Ledger Parity,
-- Due Dates & Reference Document Numbers
-- =============================================================================
-- 100% forward-only migration (zero edits to historical migrations).
-- Implements T0-approved Finance v2 schema changes:
--   1. Tax classification (`VAT` | `TNCN` | NULL) on `vendors` and `collaborators`,
--      plus immutable `tax_type_snapshot` on `vendor_finance_entries` and
--      `vendor_finance_shared_advance_movements`.
--   2. Global accounting periods (`public.finance_accounting_periods`) with forced
--      RLS, zero client grants, advisory-locked non-overlapping trigger, and
--      audit/idempotency action vocabulary extensions.
--   3. CTV (`COLLABORATOR`) ledger parity alongside `VENDOR` across entries,
--      shared advance movements, reconciliations, subledger classifications, and
--      audit events, with strict XOR partner constraints & disjoint indexes.
--   4. Optional `due_date` (on debt-increasing entries, `due_date >= effective_date`)
--      and `reference_document_no` on `vendor_finance_entries`.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Tax Classification on Partner Catalogs & Transactional Snapshots
-- -----------------------------------------------------------------------------
alter table public.vendors
  add column if not exists tax_type text null;

alter table public.vendors
  drop constraint if exists vendors_tax_type_check;

alter table public.vendors
  add constraint vendors_tax_type_check
  check (tax_type is null or tax_type in ('VAT', 'TNCN'));

alter table public.collaborators
  add column if not exists tax_type text null;

alter table public.collaborators
  drop constraint if exists collaborators_tax_type_check;

alter table public.collaborators
  add constraint collaborators_tax_type_check
  check (tax_type is null or tax_type in ('VAT', 'TNCN'));

-- -----------------------------------------------------------------------------
-- 2. Global Debt Periods (`public.finance_accounting_periods`)
-- -----------------------------------------------------------------------------
create table if not exists public.finance_accounting_periods (
  period_id uuid primary key default gen_random_uuid(),
  period_code text not null unique
    check (
      pg_catalog.length(pg_catalog.btrim(period_code)) between 1 and 64
      and period_code ~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$'
    ),
  label text not null
    check (
      pg_catalog.length(pg_catalog.btrim(label)) between 1 and 128
      and label !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
    ),
  start_date date not null
    check (start_date >= date '1970-01-01' and start_date <= date '2999-12-31'),
  end_date date not null
    check (end_date >= start_date and end_date <= date '2999-12-31'),
  status text not null default 'OPEN'
    check (status in ('OPEN', 'CLOSED')),
  closed_at timestamptz null,
  closed_by_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  close_reason text null
    check (
      close_reason is null
      or (
        pg_catalog.length(pg_catalog.btrim(close_reason)) between 1 and 4000
        and close_reason !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      )
    ),
  reopened_at timestamptz null,
  reopened_by_user_id uuid null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  reopen_reason text null
    check (
      reopen_reason is null
      or (
        pg_catalog.length(pg_catalog.btrim(reopen_reason)) between 1 and 4000
        and reopen_reason !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      )
    ),
  version integer not null default 1
    check (version >= 1),
  created_by_user_id uuid not null
    references public.direct_entry_app_users(app_user_id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists finance_accounting_periods_dates_idx
  on public.finance_accounting_periods (start_date desc, end_date desc);

create index if not exists finance_accounting_periods_status_dates_idx
  on public.finance_accounting_periods (status, start_date, end_date);

alter table public.finance_accounting_periods enable row level security;
alter table public.finance_accounting_periods force row level security;

revoke all on table public.finance_accounting_periods
  from public, anon, authenticated, service_role;

create or replace function public.vendor_finance__internal_period_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if tg_op = 'DELETE' then
    raise exception 'FINANCE_PERIOD_DELETE_FORBIDDEN'
      using errcode = '55000';
  end if;

  if coalesce(pg_catalog.current_setting('vendor_finance.period_write_marker', true), '') <> 'on' then
    raise exception 'VENDOR_FINANCE_DIRECT_WRITE_FORBIDDEN'
      using errcode = '42501';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('finance_accounting_periods_global')::bigint
  );

  if exists (
    select 1
      from public.finance_accounting_periods p
     where p.period_id <> new.period_id
       and p.start_date <= new.end_date
       and p.end_date >= new.start_date
  ) then
    raise exception 'FINANCE_PERIOD_OVERLAP'
      using errcode = '23505';
  end if;

  return new;
end;
$function$;

revoke all on function public.vendor_finance__internal_period_guard()
  from public, anon, authenticated, service_role;

drop trigger if exists finance_accounting_periods_guard
  on public.finance_accounting_periods;
create trigger finance_accounting_periods_guard
  before insert or update or delete on public.finance_accounting_periods
  for each row execute function public.vendor_finance__internal_period_guard();

-- -----------------------------------------------------------------------------
-- 3. CTV Ledger Parity, Tax Snapshots, Due Date & Reference Doc on Finance Tables
-- -----------------------------------------------------------------------------

-- 3a. vendor_finance_entries
alter table public.vendor_finance_entries
  alter column vendor_id drop not null;

alter table public.vendor_finance_entries
  add column if not exists partner_kind text not null default 'VENDOR',
  add column if not exists collaborator_id text null
    references public.collaborators(collaborator_id) on delete restrict,
  add column if not exists tax_type_snapshot text null,
  add column if not exists due_date date null,
  add column if not exists reference_document_no text null;

alter table public.vendor_finance_entries
  drop constraint if exists vendor_finance_entries_partner_kind_check,
  drop constraint if exists vendor_finance_entries_collaborator_id_check,
  drop constraint if exists vendor_finance_entries_partner_xor_check,
  drop constraint if exists vendor_finance_entries_tax_type_snapshot_check,
  drop constraint if exists vendor_finance_entries_due_date_check,
  drop constraint if exists vendor_finance_entries_reference_doc_no_check;

alter table public.vendor_finance_entries
  add constraint vendor_finance_entries_partner_kind_check
    check (partner_kind in ('VENDOR', 'COLLABORATOR')),
  add constraint vendor_finance_entries_collaborator_id_check
    check (
      collaborator_id is null
      or (
        collaborator_id <> '__system_vendor__'
        and collaborator_id ~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$'
      )
    ),
  add constraint vendor_finance_entries_partner_xor_check
    check (
      (partner_kind = 'VENDOR' and vendor_id is not null and collaborator_id is null)
      or (partner_kind = 'COLLABORATOR' and collaborator_id is not null and vendor_id is null)
    ),
  add constraint vendor_finance_entries_tax_type_snapshot_check
    check (tax_type_snapshot is null or tax_type_snapshot in ('VAT', 'TNCN')),
  add constraint vendor_finance_entries_due_date_check
    check (
      due_date is null
      or (
        entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE', 'OPENING_PAYABLE')
        and due_date >= effective_date
        and due_date <= date '2999-12-31'
      )
    ),
  add constraint vendor_finance_entries_reference_doc_no_check
    check (
      reference_document_no is null
      or (
        pg_catalog.length(pg_catalog.btrim(reference_document_no)) between 1 and 128
        and reference_document_no !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'
      )
    );

drop index if exists public.vendor_finance_entries_legacy_seq_uidx;
create unique index vendor_finance_entries_legacy_seq_uidx
  on public.vendor_finance_entries (
    partner_kind,
    coalesce(vendor_id, collaborator_id),
    vendor_sequence
  )
  where ledger_scope = 'LEGACY_UNALLOCATED';

drop index if exists public.vendor_finance_entries_project_acct_seq_uidx;
create unique index vendor_finance_entries_project_acct_seq_uidx
  on public.vendor_finance_entries (
    partner_kind,
    coalesce(vendor_id, collaborator_id),
    project_id,
    responsible_accountant_user_id,
    contract_type,
    vendor_sequence
  )
  where ledger_scope = 'PROJECT_ACCOUNTANT';

drop index if exists public.vendor_finance_entries_one_opening_legacy_uidx;
create unique index vendor_finance_entries_one_opening_legacy_uidx
  on public.vendor_finance_entries (
    partner_kind,
    coalesce(vendor_id, collaborator_id)
  )
  where ledger_scope = 'LEGACY_UNALLOCATED'
    and entry_type in ('OPENING_PAYABLE', 'OPENING_ADVANCE');

drop index if exists public.vendor_finance_entries_one_opening_project_acct_uidx;
create unique index vendor_finance_entries_one_opening_project_acct_uidx
  on public.vendor_finance_entries (
    partner_kind,
    coalesce(vendor_id, collaborator_id),
    project_id,
    responsible_accountant_user_id,
    contract_type
  )
  where ledger_scope = 'PROJECT_ACCOUNTANT'
    and entry_type in ('OPENING_PAYABLE', 'OPENING_ADVANCE');

create index if not exists vendor_finance_entries_partner_effective_idx
  on public.vendor_finance_entries (
    partner_kind,
    coalesce(vendor_id, collaborator_id),
    effective_date desc,
    vendor_sequence desc
  );

create index if not exists vendor_finance_entries_partner_subledger_cursor_idx
  on public.vendor_finance_entries (
    partner_kind,
    coalesce(vendor_id, collaborator_id),
    project_id,
    responsible_accountant_user_id,
    contract_type,
    ledger_cursor_seq desc
  )
  where ledger_scope = 'PROJECT_ACCOUNTANT';

create index if not exists vendor_finance_entries_effective_date_idx
  on public.vendor_finance_entries (effective_date desc, ledger_cursor_seq desc);

-- 3b. vendor_finance_shared_advance_movements
alter table public.vendor_finance_shared_advance_movements
  alter column vendor_id drop not null;

alter table public.vendor_finance_shared_advance_movements
  add column if not exists partner_kind text not null default 'VENDOR',
  add column if not exists collaborator_id text null
    references public.collaborators(collaborator_id) on delete restrict,
  add column if not exists tax_type_snapshot text null;

alter table public.vendor_finance_shared_advance_movements
  drop constraint if exists vendor_finance_shared_advance_movements_vendor_seq_key,
  drop constraint if exists vendor_finance_shared_advance_movements_partner_kind_check,
  drop constraint if exists vendor_finance_shared_advance_movements_collaborator_id_check,
  drop constraint if exists vendor_finance_shared_advance_movements_partner_xor_check,
  drop constraint if exists vendor_finance_shared_advance_movements_tax_type_snapshot_check;

alter table public.vendor_finance_shared_advance_movements
  add constraint vendor_finance_shared_advance_movements_partner_kind_check
    check (partner_kind in ('VENDOR', 'COLLABORATOR')),
  add constraint vendor_finance_shared_advance_movements_collaborator_id_check
    check (
      collaborator_id is null
      or (
        collaborator_id <> '__system_vendor__'
        and collaborator_id ~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$'
      )
    ),
  add constraint vendor_finance_shared_advance_movements_partner_xor_check
    check (
      (partner_kind = 'VENDOR' and vendor_id is not null and collaborator_id is null)
      or (partner_kind = 'COLLABORATOR' and collaborator_id is not null and vendor_id is null)
    ),
  add constraint vendor_finance_shared_advance_movements_tax_type_snapshot_check
    check (tax_type_snapshot is null or tax_type_snapshot in ('VAT', 'TNCN'));

drop index if exists public.vendor_finance_shared_advance_movements_partner_seq_uidx;
create unique index vendor_finance_shared_advance_movements_partner_seq_uidx
  on public.vendor_finance_shared_advance_movements (
    partner_kind,
    coalesce(vendor_id, collaborator_id),
    vendor_advance_sequence
  );

create index if not exists vendor_finance_shared_advance_movements_partner_seq_desc_idx
  on public.vendor_finance_shared_advance_movements (
    partner_kind,
    coalesce(vendor_id, collaborator_id),
    vendor_advance_sequence desc
  );

create index if not exists vendor_finance_shared_advance_movements_partner_cursor_desc_idx
  on public.vendor_finance_shared_advance_movements (
    partner_kind,
    coalesce(vendor_id, collaborator_id),
    movement_cursor_seq desc
  );

create index if not exists vendor_finance_shared_advance_movements_effective_idx
  on public.vendor_finance_shared_advance_movements (effective_date desc, movement_cursor_seq desc);

-- 3c. vendor_finance_reconciliations
alter table public.vendor_finance_reconciliations
  alter column vendor_id drop not null;

alter table public.vendor_finance_reconciliations
  add column if not exists partner_kind text not null default 'VENDOR',
  add column if not exists collaborator_id text null
    references public.collaborators(collaborator_id) on delete restrict;

alter table public.vendor_finance_reconciliations
  drop constraint if exists vendor_finance_reconciliations_partner_kind_check,
  drop constraint if exists vendor_finance_reconciliations_collaborator_id_check,
  drop constraint if exists vendor_finance_reconciliations_partner_xor_check;

alter table public.vendor_finance_reconciliations
  add constraint vendor_finance_reconciliations_partner_kind_check
    check (partner_kind in ('VENDOR', 'COLLABORATOR')),
  add constraint vendor_finance_reconciliations_collaborator_id_check
    check (
      collaborator_id is null
      or (
        collaborator_id <> '__system_vendor__'
        and collaborator_id ~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$'
      )
    ),
  add constraint vendor_finance_reconciliations_partner_xor_check
    check (
      (partner_kind = 'VENDOR' and vendor_id is not null and collaborator_id is null)
      or (partner_kind = 'COLLABORATOR' and collaborator_id is not null and vendor_id is null)
    );

create index if not exists vendor_finance_reconciliations_partner_subledger_idx
  on public.vendor_finance_reconciliations (
    partner_kind,
    coalesce(vendor_id, collaborator_id),
    project_id,
    responsible_accountant_user_id,
    contract_type,
    as_of_date desc,
    created_at desc
  )
  where ledger_scope = 'PROJECT_ACCOUNTANT';

-- 3d. vendor_finance_subledger_classifications
alter table public.vendor_finance_subledger_classifications
  alter column vendor_id drop not null;

alter table public.vendor_finance_subledger_classifications
  add column if not exists partner_kind text not null default 'VENDOR',
  add column if not exists collaborator_id text null
    references public.collaborators(collaborator_id) on delete restrict;

alter table public.vendor_finance_subledger_classifications
  drop constraint if exists vendor_finance_subledger_classifications_subledger_key,
  drop constraint if exists vendor_finance_subledger_classifications_partner_kind_check,
  drop constraint if exists vendor_finance_subledger_classifications_collaborator_id_check,
  drop constraint if exists vendor_finance_subledger_classifications_partner_xor_check;

alter table public.vendor_finance_subledger_classifications
  add constraint vendor_finance_subledger_classifications_partner_kind_check
    check (partner_kind in ('VENDOR', 'COLLABORATOR')),
  add constraint vendor_finance_subledger_classifications_collaborator_id_check
    check (
      collaborator_id is null
      or (
        collaborator_id <> '__system_vendor__'
        and collaborator_id ~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$'
      )
    ),
  add constraint vendor_finance_subledger_classifications_partner_xor_check
    check (
      (partner_kind = 'VENDOR' and vendor_id is not null and collaborator_id is null)
      or (partner_kind = 'COLLABORATOR' and collaborator_id is not null and vendor_id is null)
    );

drop index if exists public.vendor_finance_subledger_classifications_partner_uidx;
create unique index vendor_finance_subledger_classifications_partner_uidx
  on public.vendor_finance_subledger_classifications (
    partner_kind,
    coalesce(vendor_id, collaborator_id),
    project_id,
    responsible_accountant_user_id
  );

-- 3e. vendor_finance_idempotency & vendor_finance_audit_events
alter table public.vendor_finance_idempotency
  drop constraint if exists vendor_finance_idempotency_action_check;

alter table public.vendor_finance_idempotency
  add constraint vendor_finance_idempotency_action_check check (
    action in (
      'APPLY_OPENING_BATCH',
      'RECORD_ENTRY',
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
      'CLOSE_ACCOUNTING_PERIOD',
      'REOPEN_ACCOUNTING_PERIOD'
    )
  );

alter table public.vendor_finance_audit_events
  add column if not exists partner_kind text not null default 'VENDOR',
  add column if not exists collaborator_id text null
    references public.collaborators(collaborator_id) on delete restrict,
  add column if not exists period_id uuid null
    references public.finance_accounting_periods(period_id) on delete restrict;

alter table public.vendor_finance_audit_events
  drop constraint if exists vendor_finance_audit_events_partner_kind_check,
  drop constraint if exists vendor_finance_audit_events_partner_xor_check,
  drop constraint if exists vendor_finance_audit_events_action_check;

alter table public.vendor_finance_audit_events
  add constraint vendor_finance_audit_events_partner_kind_check
    check (partner_kind in ('VENDOR', 'COLLABORATOR')),
  add constraint vendor_finance_audit_events_partner_xor_check
    check (
      (vendor_id is null and collaborator_id is null)
      or (partner_kind = 'VENDOR' and vendor_id is not null and collaborator_id is null)
      or (partner_kind = 'COLLABORATOR' and collaborator_id is not null and vendor_id is null)
    ),
  add constraint vendor_finance_audit_events_action_check check (
    action in (
      'OPENING_BATCH_APPLIED',
      'ENTRY_RECORDED',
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
      'ACCOUNTING_PERIOD_CLOSED',
      'ACCOUNTING_PERIOD_REOPENED'
    )
  );

create index if not exists vendor_finance_audit_events_collaborator_idx
  on public.vendor_finance_audit_events (collaborator_id, created_at desc)
  where collaborator_id is not null;

create index if not exists vendor_finance_audit_events_period_idx
  on public.vendor_finance_audit_events (period_id, created_at desc)
  where period_id is not null;

-- -----------------------------------------------------------------------------
-- 4. Update Integrity Triggers for CTV Ledger Partitioning & Reversal Date Invariant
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
       or new.balance_delta_minor <> -v_orig.balance_delta_minor then
      raise exception 'VENDOR_FINANCE_REVERSAL_DELTA_MISMATCH'
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$function$;

revoke all on function public.vendor_finance__internal_entry_integrity_guard()
  from public, anon, authenticated, service_role;

create or replace function public.vendor_finance__internal_shared_advance_integrity_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_prev_after bigint;
  v_existing_count bigint;
  v_orig public.vendor_finance_shared_advance_movements%rowtype;
  v_partner_id text := coalesce(new.vendor_id, new.collaborator_id);
begin
  if coalesce(pg_catalog.current_setting('vendor_finance.shared_advance_write_marker', true), '') <> 'on' then
    raise exception 'VENDOR_FINANCE_DIRECT_WRITE_FORBIDDEN'
      using errcode = '42501';
  end if;

  if new.vendor_advance_sequence = 1 then
    if new.balance_before_minor <> 0 then
      raise exception 'VENDOR_FINANCE_LEDGER_INVARIANT_VIOLATION: shared advance sequence 1 must start at balance 0'
        using errcode = '23514';
    end if;

    select count(*)::bigint
      into v_existing_count
      from public.vendor_finance_shared_advance_movements m
     where m.partner_kind = new.partner_kind
       and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id;

    if coalesce(v_existing_count, 0) <> 0 then
      raise exception 'VENDOR_FINANCE_LEDGER_INVARIANT_VIOLATION: partner already has shared advance movements'
        using errcode = '23505';
    end if;
  else
    select m.balance_after_minor
      into v_prev_after
      from public.vendor_finance_shared_advance_movements m
     where m.partner_kind = new.partner_kind
       and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id
       and m.vendor_advance_sequence = new.vendor_advance_sequence - 1;

    if not found or v_prev_after is distinct from new.balance_before_minor then
      raise exception 'VENDOR_FINANCE_LEDGER_INVARIANT_VIOLATION: broken shared advance balance chain on partner % (%)',
        v_partner_id, new.partner_kind
        using errcode = '23514';
    end if;
  end if;

  if new.movement_type = 'REVERSAL' then
    select m.*
      into v_orig
      from public.vendor_finance_shared_advance_movements m
     where m.movement_id = new.reverses_movement_id;

    if not found then
      raise exception 'VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_NOT_FOUND'
        using errcode = 'P0002';
    end if;

    if v_orig.partner_kind <> new.partner_kind
       or coalesce(v_orig.vendor_id, v_orig.collaborator_id) <> v_partner_id then
      raise exception 'VENDOR_FINANCE_REVERSAL_VENDOR_MISMATCH'
        using errcode = '23514';
    end if;

    if v_orig.movement_type = 'REVERSAL' then
      raise exception 'VENDOR_FINANCE_CANNOT_REVERSE_REVERSAL'
        using errcode = '23514';
    end if;

    if new.effective_date < v_orig.effective_date then
      raise exception 'VENDOR_FINANCE_REVERSAL_DATE_INVALID'
        using errcode = '22023';
    end if;

    if new.amount_minor <> v_orig.amount_minor
       or new.balance_delta_minor <> -v_orig.balance_delta_minor then
      raise exception 'VENDOR_FINANCE_REVERSAL_DELTA_MISMATCH'
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$function$;

revoke all on function public.vendor_finance__internal_shared_advance_integrity_guard()
  from public, anon, authenticated, service_role;

commit;
