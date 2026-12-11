-- Finance V2 Auto Period Code, Edit & Empty Period Delete (PR #102 HF2).
-- 1. System auto-generates period_code (YYYY-MM, or YYYY-MM-2, YYYY-MM-3... when a month is split into multiple non-overlapping date ranges).
-- 2. Allows Full Admin to edit OPEN periods (label always editable; date ranges editable only while 0 entries are attached and non-overlapping).
-- 3. Allows Full Admin to delete empty (0-entry) OPEN periods cleanly while preserving immutable audit history and strict FK protection on non-empty periods.

begin;

alter table public.vendor_finance_audit_events
  drop constraint if exists vendor_finance_audit_events_period_id_fkey;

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
      'ACCOUNTING_PERIOD_UPDATED',
      'ACCOUNTING_PERIOD_DELETED',
      'ACCOUNTING_PERIOD_CLOSED',
      'ACCOUNTING_PERIOD_REOPENED',
      'PARTNER_TAX_TYPE_UPDATED'
    )
  );

-- -----------------------------------------------------------------------------
-- 1. Trigger guard: allow controlled delete of empty periods via RPC marker only
-- -----------------------------------------------------------------------------
create or replace function public.vendor_finance__internal_period_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if tg_op = 'DELETE' then
    if coalesce(pg_catalog.current_setting('vendor_finance.period_delete_marker', true), '') <> 'on' then
      raise exception 'FINANCE_PERIOD_DELETE_FORBIDDEN'
        using errcode = '55000';
    end if;

    if exists (
      select 1
        from public.vendor_finance_entries e
       where e.period_id = old.period_id
    ) then
      raise exception 'FINANCE_PERIOD_NOT_EMPTY'
        using errcode = '23503';
    end if;

    return old;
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

-- -----------------------------------------------------------------------------
-- 2. Internal period code generator + entry_count projection
-- -----------------------------------------------------------------------------
create or replace function public.vendor_finance__internal_next_period_code(
  p_start_date date,
  p_exclude_period_id uuid default null
)
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_base text;
  v_candidate text;
  v_suffix integer;
begin
  if p_start_date is null then
    raise exception 'VENDOR_FINANCE_DATE_INVALID'
      using errcode = '22023';
  end if;

  v_base := pg_catalog.to_char(p_start_date, 'YYYY-MM');

  if not exists (
    select 1
      from public.finance_accounting_periods p
     where p.period_code = v_base
       and (p_exclude_period_id is null or p.period_id <> p_exclude_period_id)
  ) then
    return v_base;
  end if;

  for v_suffix in 2..999 loop
    v_candidate := v_base || '-' || v_suffix::text;
    if not exists (
      select 1
        from public.finance_accounting_periods p
       where p.period_code = v_candidate
         and (p_exclude_period_id is null or p.period_id <> p_exclude_period_id)
    ) then
      return v_candidate;
    end if;
  end loop;

  raise exception 'FINANCE_PERIOD_CODE_EXISTS'
    using errcode = '23505';
end;
$function$;

revoke all on function public.vendor_finance__internal_next_period_code(date, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.vendor_finance__internal_period_projection(
  p_period public.finance_accounting_periods,
  p_partner_safe_only boolean default false
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select case
    when p_partner_safe_only then pg_catalog.jsonb_build_object(
      'period_id', p_period.period_id,
      'period_code', p_period.period_code,
      'label', p_period.label,
      'start_date', p_period.start_date::text,
      'end_date', p_period.end_date::text,
      'status', p_period.status
    )
    else pg_catalog.jsonb_build_object(
      'period_id', p_period.period_id,
      'period_code', p_period.period_code,
      'label', p_period.label,
      'start_date', p_period.start_date::text,
      'end_date', p_period.end_date::text,
      'status', p_period.status,
      'entry_count', (
        select count(*)::integer
          from public.vendor_finance_entries e
         where e.period_id = p_period.period_id
      ),
      'closed_at', pg_catalog.to_jsonb(p_period.closed_at),
      'closed_by_display_name', case
        when p_period.closed_by_user_id is null then null
        else public.vendor_finance__internal_actor_display_name(p_period.closed_by_user_id)
      end,
      'close_reason', p_period.close_reason,
      'reopened_at', pg_catalog.to_jsonb(p_period.reopened_at),
      'reopened_by_display_name', case
        when p_period.reopened_by_user_id is null then null
        else public.vendor_finance__internal_actor_display_name(p_period.reopened_by_user_id)
      end,
      'reopen_reason', p_period.reopen_reason,
      'version', p_period.version,
      'created_at', pg_catalog.to_jsonb(p_period.created_at),
      'updated_at', pg_catalog.to_jsonb(p_period.updated_at)
    )
  end;
$function$;

revoke all on function public.vendor_finance__internal_period_projection(public.finance_accounting_periods, boolean)
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Auto-generate period_code in finance_create_accounting_period
-- -----------------------------------------------------------------------------
create or replace function public.finance_create_accounting_period(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_period_code text,
  p_label text,
  p_start_date date,
  p_end_date date,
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
  v_existing_idem public.vendor_finance_idempotency%rowtype;
  v_code text;
  v_label text := nullif(pg_catalog.btrim(coalesce(p_label, '')), '');
  v_inserted public.finance_accounting_periods%rowtype;
  v_base_payload jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'record');
  if not coalesce((v_auth->>'can_manage_periods')::boolean, false) then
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
    if v_existing_idem.action <> 'CREATE_ACCOUNTING_PERIOD'
       or v_existing_idem.request_fingerprint <> p_request_fingerprint then
      raise exception 'VENDOR_FINANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;
    return v_existing_idem.result_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if v_label is null
     or pg_catalog.length(v_label) > 128
     or v_label ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'FINANCE_PERIOD_LABEL_INVALID'
      using errcode = '22023';
  end if;

  if p_start_date is null or p_end_date is null
     or pg_catalog.date_part('year', p_start_date)::integer not between 1970 and 2999
     or pg_catalog.date_part('year', p_end_date)::integer not between 1970 and 2999
     or p_end_date < p_start_date then
    raise exception 'VENDOR_FINANCE_DATE_INVALID'
      using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('finance_accounting_periods_global')::bigint
  );

  v_auth := public.vendor_finance__internal_lock_actor_and_assert_authority(
    p_auth_subject, p_app_user_id, 'record', array[]::uuid[]
  );
  if not coalesce((v_auth->>'can_manage_periods')::boolean, false) then
    raise exception 'VENDOR_FINANCE_ADMIN_DENIED'
      using errcode = '42501';
  end if;
  v_authority_source := v_auth->>'authority_source';

  if exists (
    select 1
      from public.finance_accounting_periods p
     where p.start_date <= p_end_date
       and p.end_date >= p_start_date
  ) then
    raise exception 'FINANCE_PERIOD_OVERLAP'
      using errcode = '23505';
  end if;

  v_code := public.vendor_finance__internal_next_period_code(p_start_date, null);

  perform pg_catalog.set_config('vendor_finance.period_write_marker', 'on', true);

  insert into public.finance_accounting_periods (
    period_code,
    label,
    start_date,
    end_date,
    status,
    version,
    created_by_user_id
  ) values (
    v_code,
    v_label,
    p_start_date,
    p_end_date,
    'OPEN',
    1,
    p_app_user_id
  )
  returning * into v_inserted;

  insert into public.vendor_finance_audit_events (
    period_id,
    actor_user_id,
    authority_source,
    action,
    reason,
    metadata,
    idempotency_key
  ) values (
    v_inserted.period_id,
    p_app_user_id,
    v_authority_source,
    'ACCOUNTING_PERIOD_CREATED',
    v_inserted.label,
    pg_catalog.jsonb_build_object(
      'period_id', v_inserted.period_id,
      'period_code', v_inserted.period_code,
      'label', v_inserted.label,
      'start_date', v_inserted.start_date::text,
      'end_date', v_inserted.end_date::text,
      'status', v_inserted.status,
      'version', v_inserted.version
    ),
    p_idempotency_key
  );

  v_base_payload := pg_catalog.jsonb_build_object(
    'period', public.vendor_finance__internal_period_projection(v_inserted, false)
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
    'CREATE_ACCOUNTING_PERIOD',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;

revoke all on function public.finance_create_accounting_period(uuid, uuid, text, text, date, date, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.finance_create_accounting_period(uuid, uuid, text, text, date, date, uuid, text)
  to service_role;

-- -----------------------------------------------------------------------------
-- 4. Update OPEN accounting period RPC
-- -----------------------------------------------------------------------------
create or replace function public.finance_update_accounting_period(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_period_id uuid,
  p_expected_version integer,
  p_label text,
  p_start_date date,
  p_end_date date,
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
  v_existing_idem public.vendor_finance_idempotency%rowtype;
  v_label text := nullif(pg_catalog.btrim(coalesce(p_label, '')), '');
  v_reason text;
  v_period public.finance_accounting_periods%rowtype;
  v_entry_count integer := 0;
  v_new_code text;
  v_updated public.finance_accounting_periods%rowtype;
  v_base_payload jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'record');
  if not coalesce((v_auth->>'can_manage_periods')::boolean, false) then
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
    if v_existing_idem.action <> 'UPDATE_ACCOUNTING_PERIOD'
       or v_existing_idem.request_fingerprint <> p_request_fingerprint then
      raise exception 'VENDOR_FINANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;
    return v_existing_idem.result_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if p_period_id is null or p_expected_version is null or p_expected_version < 1 then
    raise exception 'FINANCE_PERIOD_INVALID'
      using errcode = '22023';
  end if;

  if v_label is null
     or pg_catalog.length(v_label) > 128
     or v_label ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' then
    raise exception 'FINANCE_PERIOD_LABEL_INVALID'
      using errcode = '22023';
  end if;

  if p_start_date is null or p_end_date is null
     or pg_catalog.date_part('year', p_start_date)::integer not between 1970 and 2999
     or pg_catalog.date_part('year', p_end_date)::integer not between 1970 and 2999
     or p_end_date < p_start_date then
    raise exception 'VENDOR_FINANCE_DATE_INVALID'
      using errcode = '22023';
  end if;

  if p_reason is not null and pg_catalog.btrim(p_reason) <> '' then
    v_reason := public.vendor_finance__internal_validate_reason(p_reason);
  else
    v_reason := null;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('finance_accounting_periods_global')::bigint
  );

  v_auth := public.vendor_finance__internal_lock_actor_and_assert_authority(
    p_auth_subject, p_app_user_id, 'record', array[]::uuid[]
  );
  if not coalesce((v_auth->>'can_manage_periods')::boolean, false) then
    raise exception 'VENDOR_FINANCE_ADMIN_DENIED'
      using errcode = '42501';
  end if;
  v_authority_source := v_auth->>'authority_source';

  select p.*
    into v_period
    from public.finance_accounting_periods p
   where p.period_id = p_period_id
   for update;

  if not found then
    raise exception 'FINANCE_PERIOD_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  if v_period.version <> p_expected_version then
    raise exception 'FINANCE_PERIOD_VERSION_CONFLICT'
      using errcode = 'PT409';
  end if;

  if v_period.status <> 'OPEN' then
    raise exception 'FINANCE_PERIOD_CLOSED'
      using errcode = 'P0001';
  end if;

  select count(*)::integer
    into v_entry_count
    from public.vendor_finance_entries e
   where e.period_id = p_period_id;

  if v_entry_count > 0
     and (p_start_date <> v_period.start_date or p_end_date <> v_period.end_date) then
    raise exception 'FINANCE_PERIOD_DATES_LOCKED_BY_ENTRIES'
      using errcode = '23514';
  end if;

  if exists (
    select 1
      from public.finance_accounting_periods p
     where p.period_id <> v_period.period_id
       and p.start_date <= p_end_date
       and p.end_date >= p_start_date
  ) then
    raise exception 'FINANCE_PERIOD_OVERLAP'
      using errcode = '23505';
  end if;

  if v_entry_count = 0
     and pg_catalog.left(v_period.period_code, 7) <> pg_catalog.to_char(p_start_date, 'YYYY-MM') then
    v_new_code := public.vendor_finance__internal_next_period_code(p_start_date, v_period.period_id);
  else
    v_new_code := v_period.period_code;
  end if;

  perform pg_catalog.set_config('vendor_finance.period_write_marker', 'on', true);

  update public.finance_accounting_periods
     set label = v_label,
         start_date = p_start_date,
         end_date = p_end_date,
         period_code = v_new_code,
         version = version + 1,
         updated_at = now()
   where period_id = v_period.period_id
  returning * into v_updated;

  insert into public.vendor_finance_audit_events (
    period_id,
    actor_user_id,
    authority_source,
    action,
    reason,
    metadata,
    idempotency_key
  ) values (
    v_updated.period_id,
    p_app_user_id,
    v_authority_source,
    'ACCOUNTING_PERIOD_UPDATED',
    coalesce(v_reason, v_updated.label),
    pg_catalog.jsonb_build_object(
      'period_id', v_updated.period_id,
      'period_code', v_updated.period_code,
      'old_period_code', v_period.period_code,
      'old_label', v_period.label,
      'new_label', v_updated.label,
      'old_start_date', v_period.start_date::text,
      'new_start_date', v_updated.start_date::text,
      'old_end_date', v_period.end_date::text,
      'new_end_date', v_updated.end_date::text,
      'entry_count', v_entry_count,
      'version', v_updated.version
    ),
    p_idempotency_key
  );

  v_base_payload := pg_catalog.jsonb_build_object(
    'period', public.vendor_finance__internal_period_projection(v_updated, false)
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
    'UPDATE_ACCOUNTING_PERIOD',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;

revoke all on function public.finance_update_accounting_period(uuid, uuid, uuid, integer, text, date, date, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.finance_update_accounting_period(uuid, uuid, uuid, integer, text, date, date, text, uuid, text)
  to service_role;

-- -----------------------------------------------------------------------------
-- 5. Delete empty OPEN accounting period RPC
-- -----------------------------------------------------------------------------
create or replace function public.finance_delete_accounting_period(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_period_id uuid,
  p_expected_version integer,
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
  v_existing_idem public.vendor_finance_idempotency%rowtype;
  v_reason text;
  v_period public.finance_accounting_periods%rowtype;
  v_base_payload jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'record');
  if not coalesce((v_auth->>'can_manage_periods')::boolean, false) then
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
    if v_existing_idem.action <> 'DELETE_ACCOUNTING_PERIOD'
       or v_existing_idem.request_fingerprint <> p_request_fingerprint then
      raise exception 'VENDOR_FINANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;
    return v_existing_idem.result_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if p_period_id is null or p_expected_version is null or p_expected_version < 1 then
    raise exception 'FINANCE_PERIOD_INVALID'
      using errcode = '22023';
  end if;

  if p_reason is not null and pg_catalog.btrim(p_reason) <> '' then
    v_reason := public.vendor_finance__internal_validate_reason(p_reason);
  else
    v_reason := null;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('finance_accounting_periods_global')::bigint
  );

  v_auth := public.vendor_finance__internal_lock_actor_and_assert_authority(
    p_auth_subject, p_app_user_id, 'record', array[]::uuid[]
  );
  if not coalesce((v_auth->>'can_manage_periods')::boolean, false) then
    raise exception 'VENDOR_FINANCE_ADMIN_DENIED'
      using errcode = '42501';
  end if;
  v_authority_source := v_auth->>'authority_source';

  select p.*
    into v_period
    from public.finance_accounting_periods p
   where p.period_id = p_period_id
   for update;

  if not found then
    raise exception 'FINANCE_PERIOD_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  if v_period.version <> p_expected_version then
    raise exception 'FINANCE_PERIOD_VERSION_CONFLICT'
      using errcode = 'PT409';
  end if;

  if v_period.status <> 'OPEN' then
    raise exception 'FINANCE_PERIOD_CLOSED'
      using errcode = 'P0001';
  end if;

  if exists (
    select 1
      from public.vendor_finance_entries e
     where e.period_id = v_period.period_id
  ) then
    raise exception 'FINANCE_PERIOD_NOT_EMPTY'
      using errcode = '23503';
  end if;

  insert into public.vendor_finance_audit_events (
    period_id,
    actor_user_id,
    authority_source,
    action,
    reason,
    metadata,
    idempotency_key
  ) values (
    v_period.period_id,
    p_app_user_id,
    v_authority_source,
    'ACCOUNTING_PERIOD_DELETED',
    coalesce(v_reason, v_period.label),
    pg_catalog.jsonb_build_object(
      'period_id', v_period.period_id,
      'period_code', v_period.period_code,
      'label', v_period.label,
      'start_date', v_period.start_date::text,
      'end_date', v_period.end_date::text,
      'version', v_period.version
    ),
    p_idempotency_key
  );

  perform pg_catalog.set_config('vendor_finance.period_delete_marker', 'on', true);

  delete from public.finance_accounting_periods
   where period_id = v_period.period_id;

  v_base_payload := pg_catalog.jsonb_build_object(
    'deleted_period_id', v_period.period_id,
    'deleted_period_code', v_period.period_code,
    'deleted_label', v_period.label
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
    'DELETE_ACCOUNTING_PERIOD',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;

revoke all on function public.finance_delete_accounting_period(uuid, uuid, uuid, integer, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.finance_delete_accounting_period(uuid, uuid, uuid, integer, text, uuid, text)
  to service_role;

commit;
