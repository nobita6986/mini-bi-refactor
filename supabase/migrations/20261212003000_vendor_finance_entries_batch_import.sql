-- Bulk import RPCs for Vendor & Collaborator Finance entries.
-- Provides read-only server preview (`vendor_finance_preview_entries_batch`)
-- and atomic all-or-nothing batch recording (`vendor_finance_record_entries_batch`)
-- honoring Finance V2 closed-period, lock-DAG, VFIN sequence, running balance,
-- audit log, and idempotency invariants.

begin;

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
      'CLOSE_ACCOUNTING_PERIOD',
      'REOPEN_ACCOUNTING_PERIOD',
      'UPDATE_PARTNER_TAX_TYPE'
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
      'ACCOUNTING_PERIOD_CLOSED',
      'ACCOUNTING_PERIOD_REOPENED',
      'PARTNER_TAX_TYPE_UPDATED'
    )
  );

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
      v_contract_type := pg_catalog.btrim(coalesce(v_item->>'contract_type', ''));
      v_entry_type := pg_catalog.btrim(coalesce(v_item->>'entry_type', ''));
      v_eff_text := pg_catalog.btrim(coalesce(v_item->>'effective_date', ''));
      v_due_text := nullif(pg_catalog.btrim(coalesce(v_item->>'due_date', '')), '');
      v_ref_doc_no := nullif(pg_catalog.btrim(coalesce(v_item->>'reference_document_no', '')), '');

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

      if exists (
        select 1
          from public.finance_accounting_periods p
         where p.status = 'CLOSED'
           and v_effective_date <= p.end_date
      ) then
        raise exception 'FINANCE_PERIOD_CLOSED'
          using errcode = '23514';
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

  -- Pass 1: scalar shape & accounting period validation before acquiring entity locks.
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

    perform public.vendor_finance__internal_assert_period_open(v_effective_date);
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

commit;
