begin;

-- =============================================================================
-- Migration #334: PR #102 Hotfix #1
--   Separate explicit Accounting Period (Kỳ công nợ / period_id) from
--   Transaction Date (Ngày thực hiện giao dịch / effective_date).
-- =============================================================================

alter table public.vendor_finance_entries
  add column if not exists period_id uuid null
    references public.finance_accounting_periods(period_id) on delete restrict;

create index if not exists vendor_finance_entries_period_idx
  on public.vendor_finance_entries (period_id, effective_date, ledger_cursor_seq)
  where period_id is not null;

-- -----------------------------------------------------------------------------
-- 1. Internal period validation helper (0 grants)
-- -----------------------------------------------------------------------------

create or replace function public.vendor_finance__internal_assert_target_period_open(
  p_period_id uuid,
  p_effective_date date
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_period public.finance_accounting_periods%rowtype;
begin
  perform pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('finance_accounting_periods_global')::bigint
  );

  if p_period_id is not null then
    select p.*
      into v_period
      from public.finance_accounting_periods p
     where p.period_id = p_period_id;

    if not found then
      raise exception 'FINANCE_PERIOD_NOT_FOUND'
        using errcode = 'P0002';
    end if;

    if v_period.status <> 'OPEN' then
      raise exception 'FINANCE_PERIOD_CLOSED'
        using errcode = 'P0001';
    end if;

    return v_period.period_id;
  end if;

  -- Legacy callers (p_period_id IS NULL) preserve historical effective_date lock semantics.
  perform public.vendor_finance__internal_assert_period_open(p_effective_date);
  return null;
end;
$function$;
revoke all on function public.vendor_finance__internal_assert_target_period_open(uuid, date)
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Internal entry projection: expose period_id, period_code, period_label
-- -----------------------------------------------------------------------------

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
    select p.period_code, p.label
      into v_period_code, v_period_label
      from public.finance_accounting_periods p
     where p.period_id = p_entry.period_id;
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
    'period_id', p_entry.period_id,
    'period_code', v_period_code,
    'period_label', v_period_label,
    'due_date', case when p_entry.due_date is null then null else p_entry.due_date::text end,
    'reference_document_no', p_entry.reference_document_no,
    'remaining_payable_minor', v_fifo->>'remaining_payable_minor',
    'due_status', v_fifo->>'due_status',
    'overdue_days', case when v_fifo->'overdue_days' is null or v_fifo->'overdue_days' = 'null'::jsonb then null else (v_fifo->>'overdue_days')::integer end,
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
    'is_reversed_as_of', coalesce(
      case when v_fifo ? 'is_reversed_as_of' then (v_fifo->>'is_reversed_as_of')::boolean else null end,
      v_reversed_by_id is not null
    ),
    'can_reverse', (
      v_can_write
      and p_entry.entry_type <> 'REVERSAL'
      and v_reversed_by_id is null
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
-- 3. Replaced write RPCs adding explicit p_period_id uuid default null
-- -----------------------------------------------------------------------------

drop function public.vendor_finance_record_entry(
  uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, date, text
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
  p_period_id uuid default null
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
  v_proj_acct jsonb;
  v_active_acct_id uuid;
  v_active_acct_name text;
  v_has_entries boolean;
  v_period_id uuid;
  v_amount bigint;
  v_delta bigint;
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
revoke all on function public.vendor_finance_record_entry(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, date, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_record_entry(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, date, text, uuid)
  to service_role;

drop function public.vendor_finance_record_payment_with_offset(
  uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, text
);

create function public.vendor_finance_record_payment_with_offset(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_vendor_id text,
  p_project_id text,
  p_contract_type text,
  p_payment_amount_minor text,
  p_offset_amount_minor text,
  p_effective_date date,
  p_reason text,
  p_idempotency_key uuid,
  p_request_fingerprint text,
  p_partner_kind text default 'VENDOR',
  p_partner_id text default null,
  p_reference_document_no text default null,
  p_period_id uuid default null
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
  v_proj_acct jsonb;
  v_active_acct_id uuid;
  v_active_acct_name text;
  v_has_entries boolean;
  v_period_id uuid;
  v_payment_amount bigint;
  v_offset_amount bigint;
  v_total_settlement bigint;
  v_payment_delta bigint;
  v_offset_delta bigint;
  v_reason text;
  v_ref_doc_no text := nullif(pg_catalog.btrim(coalesce(p_reference_document_no, '')), '');
  v_actor_name text;
  v_shared_prev_seq bigint;
  v_shared_prev_balance bigint;
  v_shared_next_seq bigint;
  v_shared_after_balance bigint;
  v_sub_prev_seq bigint;
  v_sub_prev_balance bigint;
  v_payment_seq bigint;
  v_after_payment_balance bigint;
  v_offset_seq bigint;
  v_after_offset_balance bigint;
  v_payment_doc_no text;
  v_offset_entry_doc_no text;
  v_mov_doc_no text;
  v_offset_entry_idem_key uuid;
  v_payment_entry public.vendor_finance_entries%rowtype;
  v_offset_entry public.vendor_finance_entries%rowtype;
  v_inserted_mov public.vendor_finance_shared_advance_movements%rowtype;
  v_base_payload jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(
    p_auth_subject,
    p_app_user_id,
    'shared_advance_apply'
  );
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
    if v_existing_idem.action <> 'RECORD_PAYMENT_WITH_OFFSET'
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

  if p_effective_date is null
     or pg_catalog.date_part('year', p_effective_date)::integer not between 1970 and 2999 then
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

  v_period_id := public.vendor_finance__internal_assert_target_period_open(p_period_id, p_effective_date);

  v_payment_amount := public.vendor_finance__internal_parse_positive_minor(p_payment_amount_minor);
  v_offset_amount := public.vendor_finance__internal_parse_positive_minor(p_offset_amount_minor);
  v_total_settlement := public.vendor_finance__internal_checked_add_minor(v_payment_amount, v_offset_amount);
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
    'shared_advance_apply',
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
  end if;

  select e.vendor_sequence, e.balance_after_minor
    into v_sub_prev_seq, v_sub_prev_balance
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
    v_sub_prev_seq := 0;
    v_sub_prev_balance := 0;
  end if;

  if v_sub_prev_balance <= 0 or v_total_settlement > v_sub_prev_balance then
    raise exception 'VENDOR_FINANCE_INSUFFICIENT_SUBLEDGER_PAYABLE'
      using errcode = '23514';
  end if;

  select m.vendor_advance_sequence, m.balance_after_minor
    into v_shared_prev_seq, v_shared_prev_balance
    from public.vendor_finance_shared_advance_movements m
   where m.partner_kind = v_partner_kind
     and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id
   order by m.vendor_advance_sequence desc
   limit 1;

  if not found then
    v_shared_prev_seq := 0;
    v_shared_prev_balance := 0;
  end if;

  if v_shared_prev_balance <= 0 or v_offset_amount > v_shared_prev_balance then
    raise exception 'VENDOR_FINANCE_INSUFFICIENT_SHARED_ADVANCE'
      using errcode = '23514';
  end if;

  v_payment_delta := -v_payment_amount;
  v_offset_delta := -v_offset_amount;

  v_payment_seq := v_sub_prev_seq + 1;
  v_after_payment_balance := public.vendor_finance__internal_checked_add_minor(
    v_sub_prev_balance,
    v_payment_delta
  );

  v_offset_seq := v_sub_prev_seq + 2;
  v_after_offset_balance := public.vendor_finance__internal_checked_add_minor(
    v_after_payment_balance,
    v_offset_delta
  );

  v_shared_next_seq := v_shared_prev_seq + 1;
  v_shared_after_balance := public.vendor_finance__internal_checked_add_minor(
    v_shared_prev_balance,
    v_offset_delta
  );

  v_payment_doc_no := public.vendor_finance__internal_next_document_no(p_effective_date);
  v_offset_entry_doc_no := public.vendor_finance__internal_next_document_no(p_effective_date);
  v_mov_doc_no := public.vendor_finance__internal_next_document_no(p_effective_date);

  v_offset_entry_idem_key := pg_catalog.md5('vfin_05_offset_entry:' || p_idempotency_key::text)::uuid;
  if v_offset_entry_idem_key = p_idempotency_key then
    v_offset_entry_idem_key := pg_catalog.md5('vfin_05_offset_entry_alt:' || p_idempotency_key::text)::uuid;
  end if;

  perform pg_catalog.set_config('vendor_finance.entry_write_marker', 'on', true);
  perform pg_catalog.set_config('vendor_finance.shared_advance_write_marker', 'on', true);

  insert into public.vendor_finance_entries (
    partner_kind,
    vendor_id,
    collaborator_id,
    tax_type_snapshot,
    period_id,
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
    v_period_id,
    v_ref_doc_no,
    'PROJECT_ACCOUNTANT',
    v_project.project_id,
    v_project.display_name,
    v_active_acct_id,
    v_active_acct_name,
    p_contract_type,
    v_payment_seq,
    'PAYMENT_RECORDED',
    v_payment_amount,
    v_payment_delta,
    v_sub_prev_balance,
    v_after_payment_balance,
    p_effective_date,
    v_reason,
    v_payment_doc_no,
    v_partner_name,
    null,
    null,
    p_app_user_id,
    v_actor_name,
    p_idempotency_key,
    p_request_fingerprint
  )
  returning * into v_payment_entry;

  insert into public.vendor_finance_entries (
    partner_kind,
    vendor_id,
    collaborator_id,
    tax_type_snapshot,
    period_id,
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
    v_period_id,
    v_ref_doc_no,
    'PROJECT_ACCOUNTANT',
    v_project.project_id,
    v_project.display_name,
    v_active_acct_id,
    v_active_acct_name,
    p_contract_type,
    v_offset_seq,
    'ADVANCE_OFFSET_RECORDED',
    v_offset_amount,
    v_offset_delta,
    v_after_payment_balance,
    v_after_offset_balance,
    p_effective_date,
    v_reason,
    v_offset_entry_doc_no,
    v_partner_name,
    null,
    null,
    p_app_user_id,
    v_actor_name,
    v_offset_entry_idem_key,
    p_request_fingerprint
  )
  returning * into v_offset_entry;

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
    v_partner_tax_type,
    v_partner_name,
    v_shared_next_seq,
    'PROJECT_OFFSET_APPLIED',
    v_offset_amount,
    v_offset_delta,
    v_shared_prev_balance,
    v_shared_after_balance,
    p_effective_date,
    v_reason,
    v_mov_doc_no,
    v_offset_entry.entry_id,
    v_project.project_id,
    v_project.display_name,
    v_active_acct_id,
    v_active_acct_name,
    p_contract_type,
    null,
    p_app_user_id,
    v_actor_name,
    p_idempotency_key,
    p_request_fingerprint
  )
  returning * into v_inserted_mov;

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
    v_payment_entry.period_id,
    v_payment_entry.entry_id,
    p_app_user_id,
    v_authority_source,
    'ENTRY_RECORDED',
    v_reason,
    pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'document_no', v_payment_entry.document_no,
      'project_id', v_payment_entry.project_id,
      'period_id', v_payment_entry.period_id,
      'responsible_accountant_user_id', v_payment_entry.responsible_accountant_user_id,
      'contract_type', v_payment_entry.contract_type,
      'entry_type', v_payment_entry.entry_type,
      'tax_type_snapshot', v_payment_entry.tax_type_snapshot,
      'amount_minor', v_payment_entry.amount_minor::text,
      'balance_before_minor', v_payment_entry.balance_before_minor::text,
      'balance_delta_minor', v_payment_entry.balance_delta_minor::text,
      'balance_after_minor', v_payment_entry.balance_after_minor::text,
      'effective_date', v_payment_entry.effective_date::text
    ),
    p_idempotency_key
  );

  insert into public.vendor_finance_audit_events (
    partner_kind,
    vendor_id,
    collaborator_id,
    project_id,
    period_id,
    entry_id,
    shared_advance_movement_id,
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
    v_offset_entry.period_id,
    v_offset_entry.entry_id,
    v_inserted_mov.movement_id,
    p_app_user_id,
    v_authority_source,
    'SHARED_ADVANCE_OFFSET_APPLIED',
    v_reason,
    pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'movement_id', v_inserted_mov.movement_id,
      'movement_document_no', v_inserted_mov.document_no,
      'entry_id', v_offset_entry.entry_id,
      'entry_document_no', v_offset_entry.document_no,
      'project_id', v_offset_entry.project_id,
      'period_id', v_offset_entry.period_id,
      'responsible_accountant_user_id', v_offset_entry.responsible_accountant_user_id,
      'contract_type', v_offset_entry.contract_type,
      'tax_type_snapshot', v_offset_entry.tax_type_snapshot,
      'amount_minor', v_offset_entry.amount_minor::text,
      'subledger_balance_before_minor', v_offset_entry.balance_before_minor::text,
      'subledger_balance_after_minor', v_offset_entry.balance_after_minor::text,
      'shared_advance_before_minor', v_inserted_mov.balance_before_minor::text,
      'shared_advance_after_minor', v_inserted_mov.balance_after_minor::text,
      'effective_date', v_offset_entry.effective_date::text
    ),
    p_idempotency_key
  );

  v_base_payload := pg_catalog.jsonb_build_object(
    'payment_entry', public.vendor_finance__internal_entry_projection(v_payment_entry, v_auth),
    'offset_entry', public.vendor_finance__internal_entry_projection(v_offset_entry, v_auth),
    'movement', public.vendor_finance__internal_shared_advance_movement_projection(v_inserted_mov, v_auth),
    'shared_advance_balance_minor', v_inserted_mov.balance_after_minor::text,
    'subledger_balance_after_minor', v_offset_entry.balance_after_minor::text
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
    'RECORD_PAYMENT_WITH_OFFSET',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;
revoke all on function public.vendor_finance_record_payment_with_offset(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_record_payment_with_offset(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, text, uuid)
  to service_role;

drop function public.vendor_finance_apply_shared_advance_offset(
  uuid, uuid, text, text, text, text, date, text, uuid, text, text, text, text
);

create function public.vendor_finance_apply_shared_advance_offset(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_vendor_id text,
  p_project_id text,
  p_contract_type text,
  p_amount_minor text,
  p_effective_date date,
  p_reason text,
  p_idempotency_key uuid,
  p_request_fingerprint text,
  p_partner_kind text default 'VENDOR',
  p_partner_id text default null,
  p_reference_document_no text default null,
  p_period_id uuid default null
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
  v_partner_tax_type text;
  v_proj_acct jsonb;
  v_active_acct_id uuid;
  v_active_acct_name text;
  v_period_id uuid;
  v_amount bigint;
  v_delta bigint;
  v_reason text;
  v_ref_doc_no text := nullif(pg_catalog.btrim(coalesce(p_reference_document_no, '')), '');
  v_actor_name text;
  v_shared_prev_seq bigint;
  v_shared_prev_balance bigint;
  v_shared_next_seq bigint;
  v_shared_after_balance bigint;
  v_sub_prev_seq bigint;
  v_sub_prev_balance bigint;
  v_sub_next_seq bigint;
  v_sub_after_balance bigint;
  v_entry_doc_no text;
  v_mov_doc_no text;
  v_inserted_entry public.vendor_finance_entries%rowtype;
  v_inserted_mov public.vendor_finance_shared_advance_movements%rowtype;
  v_base_payload jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(
    p_auth_subject,
    p_app_user_id,
    'shared_advance_apply'
  );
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
    if v_existing_idem.action <> 'APPLY_SHARED_ADVANCE_OFFSET'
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

  if p_effective_date is null
     or pg_catalog.date_part('year', p_effective_date)::integer not between 1970 and 2999 then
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
    'shared_advance_apply',
    array[v_pa_candidate_id]
  );
  v_today := (v_auth->>'authorization_date')::date;
  v_record_scope := coalesce(v_auth->>'record_scope', 'NONE');
  v_authority_source := v_auth->>'authority_source';
  v_actor_name := public.vendor_finance__internal_actor_display_name(p_app_user_id);

  v_partner := public.vendor_finance__internal_lock_partner(v_partner_kind, v_partner_id);
  v_partner_name := v_partner->>'display_name';
  v_partner_tax_type := v_partner->>'tax_type';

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

  select m.vendor_advance_sequence, m.balance_after_minor
    into v_shared_prev_seq, v_shared_prev_balance
    from public.vendor_finance_shared_advance_movements m
   where m.partner_kind = v_partner_kind
     and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id
   order by m.vendor_advance_sequence desc
   limit 1;

  if not found then
    v_shared_prev_seq := 0;
    v_shared_prev_balance := 0;
  end if;

  if v_shared_prev_balance <= 0 or v_amount > v_shared_prev_balance then
    raise exception 'VENDOR_FINANCE_INSUFFICIENT_SHARED_ADVANCE'
      using errcode = '23514';
  end if;

  select e.vendor_sequence, e.balance_after_minor
    into v_sub_prev_seq, v_sub_prev_balance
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
    v_sub_prev_seq := 0;
    v_sub_prev_balance := 0;
  end if;

  if v_sub_prev_balance <= 0 or v_amount > v_sub_prev_balance then
    raise exception 'VENDOR_FINANCE_INSUFFICIENT_SUBLEDGER_PAYABLE'
      using errcode = '23514';
  end if;

  v_delta := -v_amount;
  v_sub_next_seq := v_sub_prev_seq + 1;
  v_sub_after_balance := public.vendor_finance__internal_checked_add_minor(v_sub_prev_balance, v_delta);

  v_shared_next_seq := v_shared_prev_seq + 1;
  v_shared_after_balance := public.vendor_finance__internal_checked_add_minor(v_shared_prev_balance, v_delta);

  v_entry_doc_no := public.vendor_finance__internal_next_document_no(p_effective_date);
  v_mov_doc_no := public.vendor_finance__internal_next_document_no(p_effective_date);

  perform pg_catalog.set_config('vendor_finance.entry_write_marker', 'on', true);
  perform pg_catalog.set_config('vendor_finance.shared_advance_write_marker', 'on', true);

  insert into public.vendor_finance_entries (
    partner_kind,
    vendor_id,
    collaborator_id,
    tax_type_snapshot,
    period_id,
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
    v_period_id,
    v_ref_doc_no,
    'PROJECT_ACCOUNTANT',
    v_project.project_id,
    v_project.display_name,
    v_active_acct_id,
    v_active_acct_name,
    p_contract_type,
    v_sub_next_seq,
    'ADVANCE_OFFSET_RECORDED',
    v_amount,
    v_delta,
    v_sub_prev_balance,
    v_sub_after_balance,
    p_effective_date,
    v_reason,
    v_entry_doc_no,
    v_partner_name,
    null,
    null,
    p_app_user_id,
    v_actor_name,
    p_idempotency_key,
    p_request_fingerprint
  )
  returning * into v_inserted_entry;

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
    v_partner_tax_type,
    v_partner_name,
    v_shared_next_seq,
    'PROJECT_OFFSET_APPLIED',
    v_amount,
    v_delta,
    v_shared_prev_balance,
    v_shared_after_balance,
    p_effective_date,
    v_reason,
    v_mov_doc_no,
    v_inserted_entry.entry_id,
    v_project.project_id,
    v_project.display_name,
    v_active_acct_id,
    v_active_acct_name,
    p_contract_type,
    null,
    p_app_user_id,
    v_actor_name,
    p_idempotency_key,
    p_request_fingerprint
  )
  returning * into v_inserted_mov;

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
    v_inserted_entry.period_id,
    v_inserted_entry.entry_id,
    p_app_user_id,
    v_authority_source,
    'SHARED_ADVANCE_OFFSET_APPLIED',
    v_reason,
    pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'movement_id', v_inserted_mov.movement_id,
      'movement_document_no', v_inserted_mov.document_no,
      'entry_id', v_inserted_entry.entry_id,
      'entry_document_no', v_inserted_entry.document_no,
      'project_id', v_inserted_entry.project_id,
      'period_id', v_inserted_entry.period_id,
      'responsible_accountant_user_id', v_inserted_entry.responsible_accountant_user_id,
      'contract_type', v_inserted_entry.contract_type,
      'tax_type_snapshot', v_inserted_entry.tax_type_snapshot,
      'amount_minor', v_inserted_entry.amount_minor::text,
      'subledger_balance_before_minor', v_inserted_entry.balance_before_minor::text,
      'subledger_balance_after_minor', v_inserted_entry.balance_after_minor::text,
      'shared_advance_before_minor', v_inserted_mov.balance_before_minor::text,
      'shared_advance_after_minor', v_inserted_mov.balance_after_minor::text,
      'effective_date', v_inserted_entry.effective_date::text
    ),
    p_idempotency_key
  );

  v_base_payload := pg_catalog.jsonb_build_object(
    'movement', public.vendor_finance__internal_shared_advance_movement_projection(v_inserted_mov, v_auth),
    'entry', public.vendor_finance__internal_entry_projection(v_inserted_entry, v_auth),
    'shared_advance_balance_minor', v_inserted_mov.balance_after_minor::text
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
    'APPLY_SHARED_ADVANCE_OFFSET',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;
revoke all on function public.vendor_finance_apply_shared_advance_offset(uuid, uuid, text, text, text, text, date, text, uuid, text, text, text, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_apply_shared_advance_offset(uuid, uuid, text, text, text, text, date, text, uuid, text, text, text, text, uuid)
  to service_role;

-- -----------------------------------------------------------------------------
-- 4. Reverse entry: validate & propagate v_orig.period_id
-- -----------------------------------------------------------------------------

create or replace function public.vendor_finance_reverse_entry(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid,
  p_effective_date date,
  p_reason text,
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

  -- Canonical DAG: [2]+[3] project (if any) -> [4]+[5] actor + responsible accountant (ASC) -> [6] partner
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
-- 5. Batch Preview & Record: strictly require per-item period_id (OPEN)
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
      end if;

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
    else
      select c.*
        into v_collab
        from public.collaborators c
       where c.collaborator_id = v_partner_id;
      v_partner_name := v_collab.display_name;
      v_partner_active := v_collab.active;
      v_partner_tax_type := v_collab.tax_type;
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

    if v_delta > 0 then
      v_total_positive := public.vendor_finance__internal_checked_add_minor(v_total_positive, v_delta);
    else
      v_total_negative := public.vendor_finance__internal_checked_add_minor(v_total_negative, v_amount);
    end if;
    v_net_delta := public.vendor_finance__internal_checked_add_minor(v_net_delta, v_delta);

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
      'net_delta_minor', v_net_delta::text
    ),
    p_idempotency_key
  );

  v_base_payload := pg_catalog.jsonb_build_object(
    'batch_id', v_batch_id::text,
    'entry_count', v_count,
    'total_positive_minor', v_total_positive::text,
    'total_negative_minor', v_total_negative::text,
    'net_delta_minor', v_net_delta::text,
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
-- 6. Read & Report RPCs: slice by explicit period_id when filtering by period_id
-- -----------------------------------------------------------------------------

create or replace function public.vendor_finance_list_vendor_entries(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_vendor_id text default null,
  p_before_sequence bigint default null,
  p_entry_type text default null,
  p_page_size integer default 25,
  p_project_id text default null,
  p_accountant_user_id uuid default null,
  p_ledger_scope text default null,
  p_month text default null,
  p_contract_type text default null,
  p_partner_kind text default 'VENDOR',
  p_partner_id text default null,
  p_period_id uuid default null,
  p_from_date date default null,
  p_to_date date default null,
  p_due_status text default null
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
  v_partner_kind text := public.vendor_finance__internal_normalize_partner_kind(p_partner_kind, false);
  v_partner_id text := public.vendor_finance__internal_resolve_partner_id(p_partner_id, p_vendor_id);
  v_window jsonb := null;
  v_start date := null;
  v_end date := null;
  v_as_of date;
  v_due_status text := pg_catalog.upper(nullif(pg_catalog.btrim(coalesce(p_due_status, '')), ''));
  v_entries jsonb := '[]'::jsonb;
  v_has_more boolean := false;
  v_next_before_sequence bigint := null;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'view');
  v_vis := v_auth->>'visibility_scope';
  v_today := (v_auth->>'authorization_date')::date;

  if p_page_size is null or p_page_size < 1 or p_page_size > 100
     or (p_before_sequence is not null and p_before_sequence < 1)
     or (p_ledger_scope is not null and p_ledger_scope not in ('PROJECT_ACCOUNTANT', 'LEGACY_UNALLOCATED')) then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if p_contract_type is not null and p_contract_type not in ('SEASONAL', 'OFFICIAL', 'UNCLASSIFIED') then
    raise exception 'VENDOR_FINANCE_CONTRACT_TYPE_INVALID'
      using errcode = '22023';
  end if;

  if p_project_id is not null and p_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'VENDOR_FINANCE_PROJECT_INVALID'
      using errcode = '22023';
  end if;

  if v_due_status = 'ALL' then
    v_due_status := null;
  end if;
  if v_due_status is not null and v_due_status not in ('PAID', 'NO_DUE_DATE', 'UPCOMING', 'DUE_TODAY', 'OVERDUE') then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  v_window := public.vendor_finance__internal_resolve_period_window(p_month, p_period_id, p_from_date, p_to_date, false);
  if v_window is not null then
    v_start := (v_window->>'start_date')::date;
    v_end := (v_window->>'end_date')::date;
  end if;
  v_as_of := coalesce(v_end, v_today);

  if p_entry_type is not null and p_entry_type not in (
    'OPENING_PAYABLE',
    'OPENING_ADVANCE',
    'DEBT_RECORDED',
    'PAYROLL_RECORDED',
    'PAYMENT_RECORDED',
    'ADVANCE_RECORDED',
    'ADVANCE_OFFSET_RECORDED',
    'ADJUSTMENT_INCREASE',
    'ADJUSTMENT_DECREASE',
    'REVERSAL'
  ) then
    raise exception 'VENDOR_FINANCE_ENTRY_TYPE_INVALID'
      using errcode = '22023';
  end if;

  if v_partner_kind = 'VENDOR' then
    if not exists (
      select 1 from public.vendors v where v.vendor_id = v_partner_id and v.vendor_id <> '__system_vendor__'
    ) then
      raise exception 'VENDOR_FINANCE_VENDOR_NOT_FOUND' using errcode = 'P0002';
    end if;
  else
    if not exists (
      select 1 from public.collaborators c where c.collaborator_id = v_partner_id and c.collaborator_id <> '__system_vendor__'
    ) then
      raise exception 'VENDOR_FINANCE_VENDOR_NOT_FOUND' using errcode = 'P0002';
    end if;
  end if;

  if v_vis = 'PROJECT_SCOPED' then
    if p_ledger_scope = 'LEGACY_UNALLOCATED'
       or (p_accountant_user_id is not null and p_accountant_user_id <> p_app_user_id) then
      raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
        using errcode = '42501';
    end if;

    if not exists (
      select 1
        from public.vendor_finance_project_accountants pa
        join public.direct_entry_projects p on p.project_id = pa.project_id and p.active = true
       where pa.valid_from <= v_today and (pa.valid_to is null or pa.valid_to > v_today)
         and (pa.valid_to is null or pa.valid_to > pa.valid_from)
         and pa.accountant_user_id = p_app_user_id
         and (p_project_id is null or pa.project_id = p_project_id)
      union all
      select 1
        from public.vendor_finance_entries e
       where e.partner_kind = v_partner_kind
         and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
         and e.ledger_scope = 'PROJECT_ACCOUNTANT'
         and e.responsible_accountant_user_id = p_app_user_id
         and (p_project_id is null or e.project_id = p_project_id)
      union all
      select 1
        from public.vendor_finance_reconciliations r
       where r.partner_kind = v_partner_kind
         and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
         and r.ledger_scope = 'PROJECT_ACCOUNTANT'
         and r.responsible_accountant_user_id = p_app_user_id
         and (p_project_id is null or r.project_id = p_project_id)
    ) then
      raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
        using errcode = '42501';
    end if;
  end if;

  with active_entries as (
    select e.entry_id,
           e.ledger_scope,
           e.project_id,
           e.responsible_accountant_user_id as accountant_ref,
           e.contract_type,
           e.vendor_sequence,
           e.entry_type,
           e.amount_minor,
           e.balance_delta_minor,
           e.effective_date,
           e.due_date
      from public.vendor_finance_entries e
      left join public.finance_accounting_periods ep
        on ep.period_id = e.period_id
     where e.partner_kind = v_partner_kind
       and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
       and (v_vis = 'ALL' or (e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id))
       and (p_ledger_scope is null or e.ledger_scope = p_ledger_scope)
       and (p_project_id is null or e.project_id = p_project_id)
       and (p_accountant_user_id is null or e.responsible_accountant_user_id = p_accountant_user_id)
       and (p_contract_type is null or e.contract_type = p_contract_type)
       and (
         case when p_period_id is not null then
           ((e.period_id is not null and ep.end_date <= v_end) or (e.period_id is null and e.effective_date <= v_end))
         else e.effective_date <= v_as_of
         end
       )
       and e.entry_type <> 'REVERSAL'
       and not exists (
         select 1
           from public.vendor_finance_entries rev
           left join public.finance_accounting_periods rep
             on rep.period_id = rev.period_id
          where rev.reverses_entry_id = e.entry_id
            and (
              case when p_period_id is not null then
                ((rev.period_id is not null and rep.end_date <= v_end) or (rev.period_id is null and rev.effective_date <= v_end))
              else rev.effective_date <= v_as_of
              end
            )
       )
  ),
  subledger_reductions as (
    select ae.ledger_scope,
           ae.project_id,
           ae.accountant_ref,
           ae.contract_type,
           coalesce(sum(ae.amount_minor::numeric) filter (where ae.balance_delta_minor < 0), 0::numeric) as total_reduction_num
      from active_entries ae
     group by ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
  ),
  fifo_computed as (
    select ae.entry_id,
           (
             ae.amount_minor::numeric - greatest(
               0::numeric,
               least(
                 ae.amount_minor::numeric,
                 coalesce(sr.total_reduction_num, 0::numeric) - (
                   sum(ae.amount_minor::numeric) over (
                     partition by ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
                     order by ae.effective_date asc, ae.vendor_sequence asc
                     rows between unbounded preceding and current row
                   ) - ae.amount_minor::numeric
                 )
               )
             )
           )::bigint as remaining_payable_minor,
           ae.due_date
      from active_entries ae
      left join subledger_reductions sr
        on sr.ledger_scope = ae.ledger_scope
       and sr.project_id is not distinct from ae.project_id
       and sr.accountant_ref is not distinct from ae.accountant_ref
       and sr.contract_type = ae.contract_type
     where ae.balance_delta_minor > 0
  ),
  fifo_status as (
    select fc.entry_id,
           fc.remaining_payable_minor,
           case
             when fc.remaining_payable_minor = 0 then 'PAID'
             when fc.due_date is null then 'NO_DUE_DATE'
             when fc.due_date > v_as_of then 'UPCOMING'
             when fc.due_date = v_as_of then 'DUE_TODAY'
             else 'OVERDUE'
           end as due_status,
           case
             when fc.remaining_payable_minor > 0 and fc.due_date is not null and fc.due_date < v_as_of
               then (v_as_of - fc.due_date)::integer
             else 0
           end as overdue_days
      from fifo_computed fc
  ),
  matched as (
    select e as entry_row,
           e.ledger_cursor_seq,
           fs.remaining_payable_minor,
           fs.due_status,
           fs.overdue_days,
           exists (
             select 1
               from public.vendor_finance_entries rev
               left join public.finance_accounting_periods rep
                 on rep.period_id = rev.period_id
              where rev.reverses_entry_id = e.entry_id
                and (
                  case when p_period_id is not null then
                    ((rev.period_id is not null and rep.end_date <= v_end) or (rev.period_id is null and rev.effective_date <= v_end))
                  else (v_end is null or rev.effective_date <= v_end)
                  end
                )
           ) as is_reversed_as_of
      from public.vendor_finance_entries e
      left join fifo_status fs on fs.entry_id = e.entry_id
     where e.partner_kind = v_partner_kind
       and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
       and (v_vis = 'ALL' or (e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id))
       and (p_ledger_scope is null or e.ledger_scope = p_ledger_scope)
       and (p_project_id is null or e.project_id = p_project_id)
       and (p_accountant_user_id is null or e.responsible_accountant_user_id = p_accountant_user_id)
       and (p_contract_type is null or e.contract_type = p_contract_type)
       and (
         case when p_period_id is not null then
           ((e.period_id = p_period_id) or (e.period_id is null and e.effective_date >= v_start and e.effective_date <= v_end))
         else (v_start is null or (e.effective_date >= v_start and e.effective_date <= v_end))
         end
       )
       and (p_before_sequence is null or e.ledger_cursor_seq < p_before_sequence)
       and (p_entry_type is null or e.entry_type = p_entry_type)
       and (v_due_status is null or fs.due_status = v_due_status)
  ),
  fetched as (
    select m.*,
           pg_catalog.row_number() over (order by m.ledger_cursor_seq desc) as rn
      from matched m
     order by m.ledger_cursor_seq desc
     limit (p_page_size + 1)
  )
  select exists (select 1 from fetched where rn > p_page_size),
         (select min(ledger_cursor_seq) from fetched where rn <= p_page_size),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      public.vendor_finance__internal_entry_projection(
                        f.entry_row,
                        v_auth,
                        pg_catalog.jsonb_build_object(
                          'remaining_payable_minor', case when f.remaining_payable_minor is null then null else f.remaining_payable_minor::text end,
                          'due_status', f.due_status,
                          'overdue_days', f.overdue_days,
                          'is_reversed_as_of', f.is_reversed_as_of
                        )
                      )
                      order by f.ledger_cursor_seq desc
                    )
               from fetched f
              where f.rn <= p_page_size
           ),
           '[]'::jsonb
         )
    into v_has_more, v_next_before_sequence, v_entries;

  if not v_has_more then
    v_next_before_sequence := null;
  end if;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_auth->>'authorization_date',
    'partner_kind', v_partner_kind,
    'partner_id', v_partner_id,
    'vendor_id', v_partner_id,
    'as_of_date', v_as_of::text,
    'page_size', p_page_size,
    'has_more', coalesce(v_has_more, false),
    'next_before_sequence', v_next_before_sequence,
    'entries', v_entries
  );
end;
$function$;
revoke all on function public.vendor_finance_list_vendor_entries(uuid, uuid, text, bigint, text, integer, text, uuid, text, text, text, text, text, uuid, date, date, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_list_vendor_entries(uuid, uuid, text, bigint, text, integer, text, uuid, text, text, text, text, text, uuid, date, date, text)
  to service_role;

create or replace function public.vendor_finance_get_monthly_report(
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
  p_group_by text default 'partner'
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
  v_window jsonb;
  v_start date;
  v_end date;
  v_partner_kind text := public.vendor_finance__internal_normalize_partner_kind(p_partner_kind, true);
  v_partner_filter text := coalesce(
    nullif(pg_catalog.btrim(coalesce(p_partner_id, '')), ''),
    nullif(pg_catalog.btrim(coalesce(p_vendor_id, '')), '')
  );
  v_tax_type text := nullif(pg_catalog.btrim(coalesce(p_tax_type, 'all')), '');
  v_group_by text := pg_catalog.lower(nullif(pg_catalog.btrim(coalesce(p_group_by, 'partner')), ''));
  v_totals jsonb;
  v_project_acct_summaries jsonb := '[]'::jsonb;
  v_project_summaries jsonb := '[]'::jsonb;
  v_partner_summaries jsonb := '[]'::jsonb;
  v_rows jsonb := '[]'::jsonb;
  v_legacy_rows jsonb := '[]'::jsonb;
  v_shared_advance_rows jsonb := '[]'::jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'view');
  v_vis := v_auth->>'visibility_scope';
  v_can_view_shared := coalesce((v_auth->>'can_view_shared_advance')::boolean, false);
  v_today := (v_auth->>'authorization_date')::date;

  v_window := public.vendor_finance__internal_resolve_period_window(p_month, p_period_id, p_from_date, p_to_date, true);
  v_start := (v_window->>'start_date')::date;
  v_end := (v_window->>'end_date')::date;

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
           orig.effective_date as orig_effective_date,
           (
             case when p_period_id is not null then
               ((e.period_id is not null and ep.end_date < v_start) or (e.period_id is null and e.effective_date < v_start))
             else e.effective_date < v_start
             end
           ) as is_before_window,
           (
             case when p_period_id is not null then
               ((e.period_id = p_period_id) or (e.period_id is null and e.effective_date >= v_start and e.effective_date <= v_end))
             else (e.effective_date >= v_start and e.effective_date <= v_end)
             end
           ) as is_in_window,
           (
             case when p_period_id is not null then
               ((e.period_id is not null and ep.end_date <= v_end) or (e.period_id is null and e.effective_date <= v_end))
             else e.effective_date <= v_end
             end
           ) as is_up_to_end,
           (
             case when p_period_id is not null then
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
                  case when p_period_id is not null then
                    ((rev.period_id is not null and rep.end_date <= v_end) or (rev.period_id is null and rev.effective_date <= v_end))
                  else rev.effective_date <= v_end
                  end
                )
           ) as is_reversed_as_of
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
    select ae.project_id,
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
           coalesce(max(bo.overdue_entry_count), 0)::integer as overdue_entry_count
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
              cb.partner_kind, cb.partner_id, fc.display_name, fc.active, fc.tax_type,
              cb.contract_type
  ),
  book_metrics_enriched as (
    select bm.*,
           (bm.paid_num + bm.advanced_num) as paid_and_advanced_num,
           greatest(bm.closing_num, 0::numeric) as closing_payable_num,
           greatest(-bm.closing_num, 0::numeric) as closing_advance_num,
           greatest(bm.before_month_num + bm.opening_payable_num - bm.opening_advance_num, 0::numeric) as opening_net_payable_num,
           greatest(-(bm.before_month_num + bm.opening_payable_num - bm.opening_advance_num), 0::numeric) as opening_net_advance_num
      from book_metrics bm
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
           coalesce(sum(bme.in_month_entry_count), 0)::integer as in_month_entry_count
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
           coalesce(sum(bme.in_month_entry_count), 0)::integer as in_month_entry_count
      from book_metrics_enriched bme
     group by bme.project_id, bme.project_display_name, bme.project_active
  ),
  shared_adv_agg as (
    select m.partner_kind,
           coalesce(m.vendor_id, m.collaborator_id) as partner_id,
           fc.display_name,
           fc.tax_type,
           coalesce(sum(m.balance_delta_minor::numeric) filter (where m.effective_date < v_start), 0::numeric) as opening_num,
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
                 or (m.movement_type = 'REVERSAL' and m.balance_delta_minor > 0 and orig_m.effective_date < v_start)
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
                 or (m.movement_type = 'REVERSAL' and m.balance_delta_minor < 0 and orig_m.effective_date < v_start)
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
     group by m.partner_kind, coalesce(m.vendor_id, m.collaborator_id), fc.display_name, fc.tax_type
  ),
  partner_groups as (
    select bme.partner_kind,
           bme.partner_id,
           bme.partner_display_name,
           bme.partner_tax_type,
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
           coalesce(max(sa.closing_num), 0::numeric) as shared_advance_closing_num
      from book_metrics_enriched bme
      left join shared_adv_agg sa
        on sa.partner_kind = bme.partner_kind
       and sa.partner_id = bme.partner_id
     group by bme.partner_kind, bme.partner_id, bme.partner_display_name, bme.partner_tax_type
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
           'shared_advance_closing_minor', pg_catalog.trunc(coalesce((select sum(closing_num) from shared_adv_agg), 0::numeric), 0)::text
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
                        'in_month_entry_count', pg.in_month_entry_count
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
                        'in_month_entry_count', pj.in_month_entry_count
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
                        'in_month_entry_count', pt.in_month_entry_count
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
                        'overdue_payable_minor', pg_catalog.trunc(r.overdue_payable_num, 0)::text,
                        'overdue_entry_count', r.overdue_entry_count,
                        'current_balance_minor', pg_catalog.trunc(r.current_num, 0)::text,
                        'in_month_entry_count', r.in_month_entry_count,
                        'total_entry_count', r.total_entry_count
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
    into v_totals, v_project_acct_summaries, v_project_summaries, v_partner_summaries, v_rows, v_shared_advance_rows;

  if v_vis = 'ALL'
     and p_project_id is null
     and p_accountant_user_id is null
     and p_contract_type in ('all', 'UNCLASSIFIED') then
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
               case when p_period_id is not null then
                 ((e.period_id is not null and ep.end_date < v_start) or (e.period_id is null and e.effective_date < v_start))
               else e.effective_date < v_start
               end
             ) as is_before_window,
             (
               case when p_period_id is not null then
                 ((e.period_id = p_period_id) or (e.period_id is null and e.effective_date >= v_start and e.effective_date <= v_end))
               else (e.effective_date >= v_start and e.effective_date <= v_end)
               end
             ) as is_in_window,
             (
               case when p_period_id is not null then
                 ((e.period_id is not null and ep.end_date <= v_end) or (e.period_id is null and e.effective_date <= v_end))
               else e.effective_date <= v_end
               end
             ) as is_up_to_end,
             (
               case when p_period_id is not null then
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
                    case when p_period_id is not null then
                      ((rev.period_id is not null and rep.end_date <= v_end) or (rev.period_id is null and rev.effective_date <= v_end))
                    else rev.effective_date <= v_end
                    end
                  )
             ) as is_reversed_as_of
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
             coalesce(max(lo.overdue_entry_count), 0)::integer as overdue_entry_count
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
                 'in_month_entry_count', lb.in_month_entry_count
               )
               order by pg_catalog.abs(lb.closing_num) desc, lb.partner_kind asc, pg_catalog.lower(lb.partner_display_name) asc, lb.partner_id asc
             ),
             '[]'::jsonb
           )
      into v_legacy_rows
      from legacy_books lb;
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
      'month', p_month,
      'period_id', p_period_id,
      'from_date', v_start::text,
      'to_date', v_end::text,
      'project_id', p_project_id,
      'accountant_ref', p_accountant_user_id,
      'vendor_id', v_partner_filter,
      'partner_id', v_partner_filter,
      'partner_kind', v_partner_kind,
      'tax_type', v_tax_type,
      'contract_type', p_contract_type,
      'group_by', v_group_by
    ),
    'totals', v_totals,
    'project_accountant_summaries', v_project_acct_summaries,
    'project_summaries', v_project_summaries,
    'partner_summaries', v_partner_summaries,
    'rows', v_rows,
    'legacy_unallocated_rows', v_legacy_rows,
    'shared_advance_rows', v_shared_advance_rows
  );
end;
$function$;
revoke all on function public.vendor_finance_get_monthly_report(uuid, uuid, text, text, uuid, text, text, text, text, text, uuid, date, date, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_get_monthly_report(uuid, uuid, text, text, uuid, text, text, text, text, text, uuid, date, date, text)
  to service_role;

commit;
