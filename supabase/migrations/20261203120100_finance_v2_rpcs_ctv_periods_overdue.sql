-- =============================================================================
-- Finance v2 RPCs: Tax Classification, Global Accounting Periods, CTV Parity,
-- Due Dates, As-Of Reversals, FIFO Overdue Attribution & Opening Batch Retirement
-- =============================================================================
-- 100% forward-only migration (zero edits to historical migrations).
-- Security invariants:
--   - Every function uses SECURITY DEFINER SET search_path = pg_catalog, public.
--   - Every function executes REVOKE ALL FROM PUBLIC, anon, authenticated, service_role.
--   - Only allowlisted external RPCs GRANT EXECUTE TO service_role.
--   - Canonical Lock DAG:
--       Period mutations: vfin_idem -> exclusive finance_accounting_periods_global -> app_users
--       Finance writes/reversals: shared finance_accounting_periods_global -> vfin_idem
--         -> project -> actor/PA -> partner (vendors / collaborators)
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Drop Retired Opening Batch RPCs & Superseded Overloads
-- -----------------------------------------------------------------------------
revoke all on function public.vendor_finance_preview_opening_batch(uuid, uuid, text, text, date, jsonb)
  from public, anon, authenticated, service_role;
drop function if exists public.vendor_finance_preview_opening_batch(uuid, uuid, text, text, date, jsonb);

revoke all on function public.vendor_finance_apply_opening_batch(uuid, uuid, text, text, date, jsonb, text, uuid, text)
  from public, anon, authenticated, service_role;
drop function if exists public.vendor_finance_apply_opening_batch(uuid, uuid, text, text, date, jsonb, text, uuid, text);

-- Drop superseded catalog create/update overloads before adding p_tax_type
drop function if exists public.direct_entry_create_vendor(uuid, uuid, integer, text, text, date, text, text, text, text);
drop function if exists public.direct_entry_update_vendor(uuid, uuid, text, integer, text, text, text, text, text);
drop function if exists public.direct_entry_create_collaborator(uuid, uuid, integer, text, text, text, text, text, text);
drop function if exists public.direct_entry_update_collaborator(uuid, uuid, text, integer, text, text, text, text, text);

-- Drop superseded internal finance overloads before adding CTV/period/overdue params
drop function if exists public.vendor_finance_list_vendors(uuid, uuid, text, text, text, text, uuid, text, text, integer, integer);
drop function if exists public.vendor_finance_export_vendors(uuid, uuid, text, text, text, text, uuid, text, text);
drop function if exists public.vendor_finance_get_vendor(uuid, uuid, text, text, uuid, text, text);
drop function if exists public.vendor_finance_list_vendor_entries(uuid, uuid, text, bigint, text, integer, text, uuid, text, text, text);
drop function if exists public.vendor_finance_list_vendor_reconciliations(uuid, uuid, text, integer, integer, text, uuid, text, text);
drop function if exists public.vendor_finance_list_shared_advance_movements(uuid, uuid, text, bigint, text, integer);
drop function if exists public.vendor_finance_get_monthly_report(uuid, uuid, text, text, uuid, text, text);
drop function if exists public.vendor_finance_record_entry(uuid, uuid, text, text, text, text, text, date, text, uuid, text);
drop function if exists public.vendor_finance_record_payment_with_offset(uuid, uuid, text, text, text, text, text, date, text, uuid, text);
drop function if exists public.vendor_finance_fund_shared_advance(uuid, uuid, text, text, date, text, uuid, text);
drop function if exists public.vendor_finance_record_vendor_refund(uuid, uuid, text, text, date, text, uuid, text);
drop function if exists public.vendor_finance_apply_shared_advance_offset(uuid, uuid, text, text, text, text, date, text, uuid, text);
drop function if exists public.vendor_finance_create_reconciliation(uuid, uuid, text, text, uuid, text, date, text, text, uuid, text);
drop function if exists public.vendor_finance_classify_unclassified_subledger(uuid, uuid, text, text, uuid, text, text, uuid, text);

-- Drop superseded partner portal overloads
drop function if exists public.partner_vendor_finance_list_transactions(uuid, uuid, text, text, text, text, integer, integer);
drop function if exists public.partner_vendor_finance_monthly_report(uuid, uuid, text, text, text);

-- Drop superseded internal helper overloads whose trailing DEFAULT parameters were added
drop function if exists public.vendor_finance__internal_document_title_vi(text);
drop function if exists public.vendor_finance__internal_shared_advance_document_title_vi(text);
drop function if exists public.vendor_finance__internal_classification_projection(text, text, uuid, text);
drop function if exists public.vendor_finance__internal_entry_projection(public.vendor_finance_entries, jsonb);

-- -----------------------------------------------------------------------------
-- 2. Catalog Tax Classification Updates (Vendors & Collaborators)
-- -----------------------------------------------------------------------------
create or replace function public.vendor_finance__internal_normalize_tax_type(
  p_tax_type text
)
returns text
language plpgsql
immutable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_clean text := nullif(pg_catalog.btrim(coalesce(p_tax_type, '')), '');
begin
  if v_clean is null then
    return null;
  end if;
  v_clean := pg_catalog.upper(v_clean);
  if v_clean not in ('VAT', 'TNCN') then
    raise exception 'invalid tax_type' using errcode = '22023';
  end if;
  return v_clean;
end;
$function$;
revoke all on function public.vendor_finance__internal_normalize_tax_type(text)
  from public, anon, authenticated, service_role;

create or replace function public.direct_entry_vendor_snapshot(
  p_vendor public.vendors
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select pg_catalog.jsonb_build_object(
    'vendor_id', p_vendor.vendor_id,
    'display_name', p_vendor.display_name,
    'address', p_vendor.address,
    'phone', p_vendor.phone,
    'tax_type', p_vendor.tax_type,
    'active', p_vendor.active,
    'version', p_vendor.version
  )
$function$;
revoke all on function public.direct_entry_vendor_snapshot(public.vendors)
  from public, anon, authenticated, service_role;

create or replace function public.direct_entry_vendor_admin_projection(
  p_vendor public.vendors,
  p_revision_count integer,
  p_recruiter_id uuid
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select pg_catalog.jsonb_build_object(
    'vendor_id', p_vendor.vendor_id,
    'display_name', p_vendor.display_name,
    'address', p_vendor.address,
    'phone', p_vendor.phone,
    'tax_type', p_vendor.tax_type,
    'active', p_vendor.active,
    'version', p_vendor.version,
    'revision_count', coalesce(p_revision_count, 0),
    'recruiter_id', p_recruiter_id,
    'partner_account', public.partner__internal_account_summary_by_partner('VENDOR', p_vendor.vendor_id)
  )
$function$;
revoke all on function public.direct_entry_vendor_admin_projection(public.vendors, integer, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.direct_entry_create_vendor(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_expected_version integer,
  p_vendor_id text,
  p_display_name text,
  p_valid_from date,
  p_reason text,
  p_idempotency_key text,
  p_address text default null,
  p_phone text default null,
  p_tax_type text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authority text;
  v_vendor_id text;
  v_display text;
  v_address text;
  v_phone text;
  v_tax_type text;
  v_canonical text;
  v_reason_id uuid;
  v_vendor public.vendors;
  v_recruiter_id uuid;
  v_revision_id uuid;
  v_changed text[];
  v_prior jsonb;
  v_result jsonb;
begin
  v_authority := public.direct_entry_assert_catalog_operator(p_auth_subject, p_app_user_id);

  if p_expected_version is distinct from 0 then
    raise exception 'create expected version must be zero' using errcode = '22023';
  end if;
  if p_vendor_id is null or btrim(p_vendor_id) = '' then
    raise exception 'vendor required' using errcode = '22023';
  end if;
  v_vendor_id := btrim(p_vendor_id);
  if v_vendor_id = '__system_vendor__' then
    raise exception 'vendor id is reserved' using errcode = '22023';
  end if;
  if length(v_vendor_id) > 128
     or v_vendor_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'vendor id is not canonical' using errcode = '22023';
  end if;
  if p_display_name is null or length(btrim(p_display_name)) not between 1 and 256 then
    raise exception 'vendor display name required' using errcode = '22023';
  end if;
  v_display := btrim(p_display_name);
  v_address := public.partner__internal_normalize_address(p_address);
  v_phone := public.partner__internal_normalize_phone(p_phone);
  v_tax_type := public.vendor_finance__internal_normalize_tax_type(p_tax_type);
  if p_valid_from is null then
    raise exception 'vendor valid from required' using errcode = '22023';
  end if;
  if p_valid_from > public.direct_entry_authorization_date() then
    raise exception 'future vendor memberships require explicit activation' using errcode = '22023';
  end if;
  if p_reason is null or length(btrim(p_reason)) not between 1 and 4000 then
    raise exception 'reason required' using errcode = '22023';
  end if;
  if p_idempotency_key is null or length(p_idempotency_key) not between 1 and 128 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id, 'vendor_create', p_idempotency_key,
    public.direct_entry_payload_hash(jsonb_build_object(
      'vendor_id', v_vendor_id,
      'display_name', v_display,
      'address', v_address,
      'phone', v_phone,
      'tax_type', v_tax_type,
      'valid_from', p_valid_from
    ))
  );
  if v_prior is not null then
    return v_prior;
  end if;

  v_canonical := lower(v_vendor_id);
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('partner_code:' || v_canonical, 0)
  );

  if exists (select 1 from public.vendors v where v.vendor_id = v_vendor_id) then
    raise exception 'vendor already exists' using errcode = '23505';
  end if;

  v_reason_id := public.direct_entry_reason(p_app_user_id, p_reason);

  insert into public.vendors (vendor_id, display_name, address, phone, tax_type, active, version)
  values (v_vendor_id, v_display, v_address, v_phone, v_tax_type, true, 1)
  returning * into v_vendor;

  insert into public.recruiters (display_name, active, version)
  values (v_display, true, 1)
  returning recruiter_id into v_recruiter_id;

  insert into public.recruiter_provider_memberships
    (recruiter_id, provider_type, vendor_id, valid_from, is_current)
  values
    (v_recruiter_id, 'vendor', v_vendor.vendor_id, p_valid_from, true);

  v_revision_id := public.direct_entry_write_vendor_revision(
    v_vendor.vendor_id, v_vendor.version, p_app_user_id, v_reason_id,
    null, public.direct_entry_vendor_snapshot(v_vendor)
  );

  v_changed := array['vendor_id', 'display_name', 'address', 'phone', 'active'];
  if v_tax_type is not null then
    v_changed := array_append(v_changed, 'tax_type');
  end if;

  insert into public.direct_entry_audit_events
    (auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
     outcome, reason_id, changed_fields, vendor_revision_id)
  values
    (p_auth_subject, p_app_user_id, 'vendor_create', v_authority,
     v_vendor.vendor_id, 'all', 'APPLIED', v_reason_id,
     v_changed, v_revision_id);

  v_result := jsonb_build_object(
    'vendor_id', v_vendor.vendor_id,
    'display_name', v_vendor.display_name,
    'address', v_vendor.address,
    'phone', v_vendor.phone,
    'tax_type', v_vendor.tax_type,
    'active', v_vendor.active,
    'version', v_vendor.version,
    'revision_id', v_revision_id,
    'recruiter_id', v_recruiter_id,
    'partner_account', public.partner__internal_account_summary_by_partner('VENDOR', v_vendor.vendor_id),
    'created', true
  );
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'vendor_create', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;
revoke all on function public.direct_entry_create_vendor(uuid, uuid, integer, text, text, date, text, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_create_vendor(uuid, uuid, integer, text, text, date, text, text, text, text, text)
  to service_role;

create or replace function public.direct_entry_update_vendor(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_vendor_id text,
  p_expected_version integer,
  p_display_name text,
  p_reason text,
  p_idempotency_key text,
  p_address text default null,
  p_phone text default null,
  p_tax_type text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authority text;
  v_display text;
  v_address text;
  v_phone text;
  v_tax_type text;
  v_reason_id uuid;
  v_before public.vendors;
  v_after public.vendors;
  v_vendor_version integer;
  v_revision_id uuid;
  v_changed text[] := array[]::text[];
  v_partner_app_user_id uuid;
  v_prior jsonb;
  v_result jsonb;
begin
  v_authority := public.direct_entry_assert_catalog_operator(p_auth_subject, p_app_user_id);

  if p_vendor_id is null or btrim(p_vendor_id) = '' then
    raise exception 'vendor required' using errcode = '22023';
  end if;
  if p_display_name is null or length(btrim(p_display_name)) not between 1 and 256 then
    raise exception 'vendor display name required' using errcode = '22023';
  end if;
  v_display := btrim(p_display_name);
  v_address := public.partner__internal_normalize_address(p_address);
  v_phone := public.partner__internal_normalize_phone(p_phone);
  v_tax_type := public.vendor_finance__internal_normalize_tax_type(p_tax_type);
  if p_reason is null or length(btrim(p_reason)) not between 1 and 4000 then
    raise exception 'reason required' using errcode = '22023';
  end if;
  if p_idempotency_key is null or length(p_idempotency_key) not between 1 and 128 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id, 'vendor_update', p_idempotency_key,
    public.direct_entry_payload_hash(jsonb_build_object(
      'vendor_id', btrim(p_vendor_id),
      'expected_version', p_expected_version,
      'display_name', v_display,
      'address', v_address,
      'phone', v_phone,
      'tax_type', v_tax_type
    ))
  );
  if v_prior is not null then
    return v_prior;
  end if;

  v_before := public.direct_entry_lock_vendor(btrim(p_vendor_id), p_expected_version);
  if v_before.display_name = v_display
     and v_before.address is not distinct from v_address
     and v_before.phone is not distinct from v_phone
     and v_before.tax_type is not distinct from v_tax_type then
    raise exception 'vendor display name is unchanged' using errcode = '22023';
  end if;

  v_reason_id := public.direct_entry_reason(p_app_user_id, p_reason);

  update public.vendors
     set display_name = v_display,
         address = v_address,
         phone = v_phone,
         tax_type = v_tax_type
   where vendor_id = v_before.vendor_id
  returning * into v_after;

  if v_after.display_name is distinct from v_before.display_name then
    v_changed := array_append(v_changed, 'display_name');
    select pa.app_user_id
      into v_partner_app_user_id
      from public.partner_accounts pa
     where pa.partner_kind = 'VENDOR'
       and pa.vendor_id = v_after.vendor_id
       and pa.app_user_id is not null
     for share;
    if v_partner_app_user_id is not null then
      update public.direct_entry_app_users
         set display_name = v_after.display_name,
             updated_at = pg_catalog.clock_timestamp()
       where app_user_id = v_partner_app_user_id;
    end if;
  end if;
  if v_after.address is distinct from v_before.address then
    v_changed := array_append(v_changed, 'address');
  end if;
  if v_after.phone is distinct from v_before.phone then
    v_changed := array_append(v_changed, 'phone');
  end if;
  if v_after.tax_type is distinct from v_before.tax_type then
    v_changed := array_append(v_changed, 'tax_type');
  end if;

  select b.vendor_version, b.revision_id
    into v_vendor_version, v_revision_id
    from public.direct_entry_bump_vendor_version(
      v_after.vendor_id, p_app_user_id, v_reason_id,
      public.direct_entry_vendor_snapshot(v_before)
    ) b;

  insert into public.direct_entry_audit_events
    (auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
     outcome, reason_id, changed_fields, vendor_revision_id)
  values
    (p_auth_subject, p_app_user_id, 'vendor_update', v_authority,
     v_after.vendor_id, 'all', 'APPLIED', v_reason_id,
     v_changed, v_revision_id);

  v_result := jsonb_build_object(
    'vendor_id', v_after.vendor_id,
    'display_name', v_after.display_name,
    'address', v_after.address,
    'phone', v_after.phone,
    'tax_type', v_after.tax_type,
    'active', v_after.active,
    'version', v_vendor_version,
    'revision_id', v_revision_id,
    'recruiter_id', public.direct_entry_vendor_representation_recruiter(v_after.vendor_id),
    'partner_account', public.partner__internal_account_summary_by_partner('VENDOR', v_after.vendor_id)
  );
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'vendor_update', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;
revoke all on function public.direct_entry_update_vendor(uuid, uuid, text, integer, text, text, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_update_vendor(uuid, uuid, text, integer, text, text, text, text, text, text)
  to service_role;

create or replace function public.direct_entry_collaborator_snapshot(
  p_collaborator public.collaborators
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select pg_catalog.jsonb_build_object(
    'collaborator_id', p_collaborator.collaborator_id,
    'display_name', p_collaborator.display_name,
    'address', p_collaborator.address,
    'phone', p_collaborator.phone,
    'tax_type', p_collaborator.tax_type,
    'active', p_collaborator.active,
    'version', p_collaborator.version
  )
$function$;
revoke all on function public.direct_entry_collaborator_snapshot(public.collaborators)
  from public, anon, authenticated, service_role;

create or replace function public.direct_entry_collaborator_admin_projection(
  p_collaborator public.collaborators
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select pg_catalog.jsonb_build_object(
    'collaborator_id', p_collaborator.collaborator_id,
    'display_name', p_collaborator.display_name,
    'address', p_collaborator.address,
    'phone', p_collaborator.phone,
    'tax_type', p_collaborator.tax_type,
    'active', p_collaborator.active,
    'version', p_collaborator.version,
    'created_at', p_collaborator.created_at,
    'updated_at', p_collaborator.updated_at,
    'partner_account', public.partner__internal_account_summary_by_partner('COLLABORATOR', p_collaborator.collaborator_id)
  )
$function$;
revoke all on function public.direct_entry_collaborator_admin_projection(public.collaborators)
  from public, anon, authenticated, service_role;

create or replace function public.direct_entry_create_collaborator(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_expected_version integer,
  p_collaborator_id text,
  p_display_name text,
  p_reason text,
  p_idempotency_key text,
  p_address text default null,
  p_phone text default null,
  p_tax_type text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authority text;
  v_collaborator_id text;
  v_display text;
  v_address text;
  v_phone text;
  v_tax_type text;
  v_canonical text;
  v_reason text;
  v_reason_id uuid;
  v_collaborator public.collaborators;
  v_revision_id uuid;
  v_changed text[];
  v_prior jsonb;
  v_result jsonb;
begin
  v_authority := public.direct_entry_assert_catalog_operator(p_auth_subject, p_app_user_id);

  if p_expected_version is distinct from 0 then
    raise exception 'create expected version must be zero' using errcode = '22023';
  end if;
  if p_collaborator_id is null or btrim(p_collaborator_id) = '' then
    raise exception 'collaborator required' using errcode = '22023';
  end if;
  v_collaborator_id := btrim(p_collaborator_id);
  if v_collaborator_id = '__system_vendor__' then
    raise exception 'collaborator id is reserved' using errcode = '22023';
  end if;
  if length(v_collaborator_id) > 128
     or v_collaborator_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'collaborator id is not canonical' using errcode = '22023';
  end if;
  if p_display_name is null or length(btrim(p_display_name)) not between 1 and 256 then
    raise exception 'collaborator display name required' using errcode = '22023';
  end if;
  v_display := btrim(p_display_name);
  v_address := public.partner__internal_normalize_address(p_address);
  v_phone := public.partner__internal_normalize_phone(p_phone);
  v_tax_type := public.vendor_finance__internal_normalize_tax_type(p_tax_type);
  if p_reason is not null and length(p_reason) > 4000 then
    raise exception 'reason exceeds maximum length' using errcode = '22023';
  end if;
  v_reason := nullif(btrim(p_reason), '');
  if p_idempotency_key is null or length(btrim(p_idempotency_key)) = 0 or length(p_idempotency_key) > 128 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id, 'collaborator_create', p_idempotency_key,
    public.direct_entry_payload_hash(jsonb_build_object(
      'collaborator_id', v_collaborator_id,
      'display_name', v_display,
      'address', v_address,
      'phone', v_phone,
      'tax_type', v_tax_type
    ))
  );
  if v_prior is not null then
    return v_prior;
  end if;

  v_canonical := lower(v_collaborator_id);
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('partner_code:' || v_canonical, 0)
  );

  if exists (select 1 from public.collaborators c where c.collaborator_id = v_collaborator_id) then
    raise exception 'collaborator already exists' using errcode = '23505';
  end if;

  v_reason_id := public.direct_entry_reason(p_app_user_id, v_reason);

  insert into public.collaborators (collaborator_id, display_name, address, phone, tax_type, active, version)
  values (v_collaborator_id, v_display, v_address, v_phone, v_tax_type, true, 1)
  returning * into v_collaborator;

  insert into public.direct_entry_collaborator_revisions (
    collaborator_id, version, actor_user_id, reason_id, before_snapshot, after_snapshot
  ) values (
    v_collaborator.collaborator_id,
    v_collaborator.version,
    p_app_user_id,
    v_reason_id,
    null,
    public.direct_entry_collaborator_snapshot(v_collaborator)
  ) returning revision_id into v_revision_id;

  v_changed := array['collaborator_id', 'display_name', 'address', 'phone', 'active'];
  if v_tax_type is not null then
    v_changed := array_append(v_changed, 'tax_type');
  end if;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields, collaborator_revision_id
  ) values (
    p_auth_subject, p_app_user_id, 'collaborator_create', v_authority,
    v_collaborator.collaborator_id, 'all', 'APPLIED', v_reason_id,
    v_changed, v_revision_id
  );

  v_result := public.direct_entry_collaborator_admin_projection(v_collaborator);
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'collaborator_create', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;
revoke all on function public.direct_entry_create_collaborator(uuid, uuid, integer, text, text, text, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_create_collaborator(uuid, uuid, integer, text, text, text, text, text, text, text)
  to service_role;

create or replace function public.direct_entry_update_collaborator(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_collaborator_id text,
  p_expected_version integer,
  p_display_name text,
  p_reason text,
  p_idempotency_key text,
  p_address text default null,
  p_phone text default null,
  p_tax_type text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authority text;
  v_display text;
  v_address text;
  v_phone text;
  v_tax_type text;
  v_reason text;
  v_reason_id uuid;
  v_before public.collaborators;
  v_after public.collaborators;
  v_revision_id uuid;
  v_changed text[] := array[]::text[];
  v_partner_app_user_id uuid;
  v_prior jsonb;
  v_result jsonb;
begin
  v_authority := public.direct_entry_assert_catalog_operator(p_auth_subject, p_app_user_id);

  if p_collaborator_id is null or btrim(p_collaborator_id) = '' then
    raise exception 'collaborator required' using errcode = '22023';
  end if;
  if p_display_name is null or length(btrim(p_display_name)) not between 1 and 256 then
    raise exception 'collaborator display name required' using errcode = '22023';
  end if;
  v_display := btrim(p_display_name);
  v_address := public.partner__internal_normalize_address(p_address);
  v_phone := public.partner__internal_normalize_phone(p_phone);
  v_tax_type := public.vendor_finance__internal_normalize_tax_type(p_tax_type);
  if p_reason is not null and length(p_reason) > 4000 then
    raise exception 'reason exceeds maximum length' using errcode = '22023';
  end if;
  v_reason := nullif(btrim(p_reason), '');
  if p_idempotency_key is null or length(btrim(p_idempotency_key)) = 0 or length(p_idempotency_key) > 128 then
    raise exception 'idempotency key required' using errcode = '22023';
  end if;

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id, 'collaborator_update', p_idempotency_key,
    public.direct_entry_payload_hash(jsonb_build_object(
      'collaborator_id', btrim(p_collaborator_id),
      'expected_version', p_expected_version,
      'display_name', v_display,
      'address', v_address,
      'phone', v_phone,
      'tax_type', v_tax_type
    ))
  );
  if v_prior is not null then
    return v_prior;
  end if;

  v_before := public.direct_entry_lock_collaborator(btrim(p_collaborator_id), p_expected_version);
  if v_before.display_name = v_display
     and v_before.address is not distinct from v_address
     and v_before.phone is not distinct from v_phone
     and v_before.tax_type is not distinct from v_tax_type then
    raise exception 'collaborator display name is unchanged' using errcode = '22023';
  end if;

  v_reason_id := public.direct_entry_reason(p_app_user_id, v_reason);

  update public.collaborators
     set display_name = v_display,
         address = v_address,
         phone = v_phone,
         tax_type = v_tax_type,
         version = version + 1
   where collaborator_id = v_before.collaborator_id
  returning * into v_after;

  if v_after.display_name is distinct from v_before.display_name then
    v_changed := array_append(v_changed, 'display_name');
    select pa.app_user_id
      into v_partner_app_user_id
      from public.partner_accounts pa
     where pa.partner_kind = 'COLLABORATOR'
       and pa.collaborator_id = v_after.collaborator_id
       and pa.app_user_id is not null
     for share;
    if v_partner_app_user_id is not null then
      update public.direct_entry_app_users
         set display_name = v_after.display_name,
             updated_at = pg_catalog.clock_timestamp()
       where app_user_id = v_partner_app_user_id;
    end if;
  end if;
  if v_after.address is distinct from v_before.address then
    v_changed := array_append(v_changed, 'address');
  end if;
  if v_after.phone is distinct from v_before.phone then
    v_changed := array_append(v_changed, 'phone');
  end if;
  if v_after.tax_type is distinct from v_before.tax_type then
    v_changed := array_append(v_changed, 'tax_type');
  end if;

  insert into public.direct_entry_collaborator_revisions (
    collaborator_id, version, actor_user_id, reason_id, before_snapshot, after_snapshot
  ) values (
    v_after.collaborator_id,
    v_after.version,
    p_app_user_id,
    v_reason_id,
    public.direct_entry_collaborator_snapshot(v_before),
    public.direct_entry_collaborator_snapshot(v_after)
  ) returning revision_id into v_revision_id;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref, scope_kind,
    outcome, reason_id, changed_fields, collaborator_revision_id
  ) values (
    p_auth_subject, p_app_user_id, 'collaborator_update', v_authority,
    v_after.collaborator_id, 'all', 'APPLIED', v_reason_id,
    v_changed, v_revision_id
  );

  v_result := public.direct_entry_collaborator_admin_projection(v_after);
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'collaborator_update', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;
revoke all on function public.direct_entry_update_collaborator(uuid, uuid, text, integer, text, text, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_update_collaborator(uuid, uuid, text, integer, text, text, text, text, text, text)
  to service_role;

-- -----------------------------------------------------------------------------
-- 3. Finance v2 Internal Authority, Partner Lock, Period & FIFO Helpers
-- -----------------------------------------------------------------------------
create or replace function public.vendor_finance__internal_resolve_authority(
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
  v_today date;
  v_full_admin boolean := false;
  v_direct_record boolean := false;
  v_direct_view boolean := false;
  v_accounting_member boolean := false;
  v_group_global_role text := null;
  v_global_role text := null;
  v_visibility_scope text := 'NONE';
  v_record_scope text := 'NONE';
  v_reconcile_scope text := 'NONE';
  v_authority_source text := 'none';
  v_assigned_project_count integer := 0;
  v_can_view_shared_advance boolean := false;
  v_can_fund_vendor_advance boolean := false;
  v_can_record_vendor_refund boolean := false;
  v_can_apply_vendor_advance boolean := false;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  v_today := public.direct_entry_authorization_date();

  v_full_admin := public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null)
    and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'recruiter_master_manage', 'ALL', null)
    and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'team_master_manage', 'ALL', null);

  v_direct_record := public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'vendor_finance_record', 'ALL', null);
  v_direct_view := public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'vendor_finance_view', 'ALL', null);

  v_accounting_member := public.org_department__internal_has_active_membership(
    p_app_user_id,
    'ACCOUNTING',
    v_today
  );

  v_group_global_role := public.direct_entry_authz__internal_group_vfin_global_role(p_app_user_id);
  v_global_role := v_group_global_role;

  if v_accounting_member then
    select count(*)::integer
      into v_assigned_project_count
      from public.vendor_finance_project_accountants pa
      join public.direct_entry_projects p
        on p.project_id = pa.project_id
       and p.active = true
     where pa.accountant_user_id = p_app_user_id
       and pa.valid_from <= v_today
       and (pa.valid_to is null or pa.valid_to > v_today)
       and (pa.valid_to is null or pa.valid_to > pa.valid_from);
  end if;

  if v_full_admin or v_direct_record or v_direct_view or v_global_role is not null then
    v_visibility_scope := 'ALL';
  elsif v_accounting_member then
    v_visibility_scope := 'PROJECT_SCOPED';
  else
    v_visibility_scope := 'NONE';
  end if;

  if v_full_admin or v_direct_record or v_global_role = 'CASH_HOLDER_RECORD_BEHALF' then
    v_record_scope := 'ALL';
  elsif v_accounting_member then
    v_record_scope := 'ASSIGNED_PROJECTS';
  else
    v_record_scope := 'NONE';
  end if;

  if v_full_admin
     or v_direct_record
     or v_global_role in ('CASH_HOLDER', 'CASH_HOLDER_RECORD_BEHALF', 'GLOBAL_RECONCILER') then
    v_reconcile_scope := 'ALL';
  elsif v_accounting_member then
    v_reconcile_scope := 'ASSIGNED_PROJECTS';
  else
    v_reconcile_scope := 'NONE';
  end if;

  if v_full_admin then
    v_authority_source := 'full_admin';
  elsif v_global_role = 'CASH_HOLDER_RECORD_BEHALF' then
    v_authority_source := 'cash_holder_record_behalf';
  elsif v_direct_record then
    v_authority_source := 'direct_grant_record';
  elsif v_global_role = 'CASH_HOLDER' then
    v_authority_source := 'cash_holder';
  elsif v_global_role = 'GLOBAL_RECONCILER' then
    v_authority_source := 'global_reconciler';
  elsif v_global_role = 'GLOBAL_VIEWER' or v_direct_view then
    v_authority_source := 'direct_grant_view';
  elsif v_accounting_member then
    v_authority_source := 'accounting_department';
  else
    v_authority_source := 'none';
  end if;

  v_can_view_shared_advance := coalesce(
    v_visibility_scope = 'ALL'
    or (v_visibility_scope = 'PROJECT_SCOPED' and v_assigned_project_count > 0),
    false
  );

  v_can_fund_vendor_advance := coalesce(
    v_full_admin
    or v_direct_record
    or v_global_role in ('CASH_HOLDER', 'CASH_HOLDER_RECORD_BEHALF'),
    false
  );
  v_can_record_vendor_refund := v_can_fund_vendor_advance;

  v_can_apply_vendor_advance := coalesce(
    v_record_scope = 'ALL'
    or (v_record_scope = 'ASSIGNED_PROJECTS' and v_assigned_project_count > 0),
    false
  );

  return pg_catalog.jsonb_build_object(
    'allowed', (v_visibility_scope <> 'NONE'),
    'authority_source', v_authority_source,
    'visibility_scope', v_visibility_scope,
    'record_scope', v_record_scope,
    'reconcile_scope', v_reconcile_scope,
    'global_role_code', v_global_role,
    'can_view', (v_visibility_scope <> 'NONE'),
    'can_record', (v_record_scope <> 'NONE'),
    'can_reconcile', (v_reconcile_scope <> 'NONE'),
    'can_manage_project_assignments', v_full_admin,
    'can_manage_periods', (v_visibility_scope = 'ALL' and v_record_scope = 'ALL'),
    'can_view_shared_advance', v_can_view_shared_advance,
    'can_fund_vendor_advance', v_can_fund_vendor_advance,
    'can_record_vendor_refund', v_can_record_vendor_refund,
    'can_apply_vendor_advance', v_can_apply_vendor_advance,
    'active_assigned_project_count', v_assigned_project_count,
    'authorization_date', v_today::text
  );
end;
$function$;
revoke all on function public.vendor_finance__internal_resolve_authority(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.vendor_finance__internal_normalize_partner_kind(
  p_partner_kind text,
  p_allow_all boolean default false
)
returns text
language plpgsql
immutable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_clean text := pg_catalog.upper(nullif(pg_catalog.btrim(coalesce(p_partner_kind, '')), ''));
begin
  if v_clean is null then
    return case when p_allow_all then 'ALL' else 'VENDOR' end;
  end if;
  if p_allow_all and v_clean = 'ALL' then
    return 'ALL';
  end if;
  if v_clean in ('VENDOR', 'COLLABORATOR') then
    return v_clean;
  end if;
  raise exception 'VENDOR_FINANCE_PARTNER_KIND_INVALID'
    using errcode = '22023';
end;
$function$;
revoke all on function public.vendor_finance__internal_normalize_partner_kind(text, boolean)
  from public, anon, authenticated, service_role;

create or replace function public.vendor_finance__internal_resolve_partner_id(
  p_partner_id text,
  p_vendor_id text
)
returns text
language plpgsql
immutable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_id text := coalesce(
    nullif(pg_catalog.btrim(coalesce(p_partner_id, '')), ''),
    nullif(pg_catalog.btrim(coalesce(p_vendor_id, '')), '')
  );
begin
  if v_id is null
     or v_id = '__system_vendor__'
     or v_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'VENDOR_FINANCE_VENDOR_INVALID'
      using errcode = '22023';
  end if;
  return v_id;
end;
$function$;
revoke all on function public.vendor_finance__internal_resolve_partner_id(text, text)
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
      'tax_type', v_vendor.tax_type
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
    'tax_type', v_collab.tax_type
  );
end;
$function$;
revoke all on function public.vendor_finance__internal_lock_partner(text, text)
  from public, anon, authenticated, service_role;

create or replace function public.vendor_finance__internal_assert_period_open(
  p_effective_date date
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('finance_accounting_periods_global')::bigint
  );
  if p_effective_date is not null and exists (
    select 1
      from public.finance_accounting_periods p
     where p.status = 'CLOSED'
       and p_effective_date <= p.end_date
  ) then
    raise exception 'FINANCE_PERIOD_CLOSED'
      using errcode = 'P0001';
  end if;
end;
$function$;
revoke all on function public.vendor_finance__internal_assert_period_open(date)
  from public, anon, authenticated, service_role;

create or replace function public.vendor_finance__internal_resolve_period_window(
  p_month text,
  p_period_id uuid,
  p_from_date date,
  p_to_date date,
  p_required boolean default true
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_month text := nullif(pg_catalog.btrim(coalesce(p_month, '')), '');
  v_period public.finance_accounting_periods%rowtype;
  v_start date;
  v_end date;
begin
  if p_period_id is not null then
    if p_from_date is not null or p_to_date is not null then
      raise exception 'VENDOR_FINANCE_DATE_INVALID'
        using errcode = '22023';
    end if;
    select p.*
      into v_period
      from public.finance_accounting_periods p
     where p.period_id = p_period_id;
    if not found then
      raise exception 'FINANCE_PERIOD_NOT_FOUND'
        using errcode = 'P0002';
    end if;
    return pg_catalog.jsonb_build_object(
      'period_id', v_period.period_id,
      'period_code', v_period.period_code,
      'label', v_period.label,
      'start_date', v_period.start_date::text,
      'end_date', v_period.end_date::text,
      'status', v_period.status,
      'month', v_month
    );
  end if;

  if p_from_date is not null or p_to_date is not null then
    if p_from_date is null or p_to_date is null
       or pg_catalog.date_part('year', p_from_date)::integer not between 1970 and 2999
       or pg_catalog.date_part('year', p_to_date)::integer not between 1970 and 2999
       or p_to_date < p_from_date then
      raise exception 'VENDOR_FINANCE_DATE_INVALID'
        using errcode = '22023';
    end if;
    return pg_catalog.jsonb_build_object(
      'period_id', null,
      'period_code', null,
      'label', null,
      'start_date', p_from_date::text,
      'end_date', p_to_date::text,
      'status', null,
      'month', v_month
    );
  end if;

  if v_month is not null then
    if v_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
      raise exception 'VENDOR_FINANCE_DATE_INVALID'
        using errcode = '22023';
    end if;
    v_start := pg_catalog.to_date(v_month || '-01', 'YYYY-MM-DD');
    if pg_catalog.date_part('year', v_start)::integer not between 1970 and 2999 then
      raise exception 'VENDOR_FINANCE_DATE_INVALID'
        using errcode = '22023';
    end if;
    v_end := (v_start + interval '1 month' - interval '1 day')::date;
    return pg_catalog.jsonb_build_object(
      'period_id', null,
      'period_code', null,
      'label', null,
      'start_date', v_start::text,
      'end_date', v_end::text,
      'status', null,
      'month', v_month
    );
  end if;

  if p_required then
    raise exception 'VENDOR_FINANCE_DATE_INVALID'
      using errcode = '22023';
  end if;

  return null;
end;
$function$;
revoke all on function public.vendor_finance__internal_resolve_period_window(text, uuid, date, date, boolean)
  from public, anon, authenticated, service_role;

create or replace function public.vendor_finance__internal_document_title_vi(
  p_entry_type text,
  p_partner_kind text
)
returns text
language sql
immutable
security definer
set search_path = pg_catalog, public
as $function$
  select case p_entry_type
    when 'PAYROLL_RECORDED' then
      case when p_partner_kind = 'COLLABORATOR' then 'Phiếu ghi nhận lương phải trả CTV' else 'Phiếu ghi nhận lương phải trả Vendor' end
    when 'PAYMENT_RECORDED' then
      case when p_partner_kind = 'COLLABORATOR' then 'Phiếu ghi nhận thanh toán công nợ CTV' else 'Phiếu ghi nhận thanh toán công nợ Vendor' end
    when 'ADVANCE_RECORDED' then
      case when p_partner_kind = 'COLLABORATOR' then 'Phiếu ghi nhận ứng CTV' else 'Phiếu ghi nhận ứng Vendor' end
    when 'ADVANCE_OFFSET_RECORDED' then
      case when p_partner_kind = 'COLLABORATOR' then 'Phiếu khấu trừ số dư ứng CTV' else 'Phiếu khấu trừ số dư ứng Vendor' end
    when 'OPENING_PAYABLE' then 'Phiếu ghi nhận số dư đầu kỳ'
    when 'OPENING_ADVANCE' then 'Phiếu ghi nhận số dư đầu kỳ'
    else 'Phiếu ghi nhận phát sinh/điều chỉnh công nợ'
  end;
$function$;
revoke all on function public.vendor_finance__internal_document_title_vi(text, text)
  from public, anon, authenticated, service_role;

create or replace function public.vendor_finance__internal_shared_advance_document_title_vi(
  p_movement_type text,
  p_partner_kind text
)
returns text
language sql
immutable
security definer
set search_path = pg_catalog, public
as $function$
  select case p_movement_type
    when 'ADVANCE_FUNDED' then
      case when p_partner_kind = 'COLLABORATOR' then 'Phiếu ghi nhận ứng tiền dùng chung cho CTV' else 'Phiếu ghi nhận ứng tiền dùng chung cho Vendor' end
    when 'VENDOR_REFUND_RECORDED' then
      case when p_partner_kind = 'COLLABORATOR' then 'Phiếu ghi nhận CTV hoàn ứng' else 'Phiếu ghi nhận Vendor hoàn ứng' end
    when 'PROJECT_OFFSET_APPLIED' then
      case when p_partner_kind = 'COLLABORATOR' then 'Biên bản khấu trừ số dư ứng CTV vào công nợ dự án' else 'Biên bản khấu trừ số dư ứng Vendor vào công nợ dự án' end
    when 'REVERSAL' then
      case when p_partner_kind = 'COLLABORATOR' then 'Biên bản đảo biến động số dư ứng CTV' else 'Biên bản đảo biến động số dư ứng Vendor' end
    else 'Chứng từ số dư ứng nội bộ'
  end;
$function$;
revoke all on function public.vendor_finance__internal_shared_advance_document_title_vi(text, text)
  from public, anon, authenticated, service_role;

-- Single-entry FIFO lookup helper (used by get_entry & mutation projections)
create or replace function public.vendor_finance__internal_entry_fifo_status(
  p_entry public.vendor_finance_entries,
  p_as_of_date date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_partner_id text := coalesce(p_entry.vendor_id, p_entry.collaborator_id);
  v_is_reversed boolean := false;
  v_total_reduction numeric := 0::numeric;
  v_cum_before numeric := 0::numeric;
  v_paid numeric := 0::numeric;
  v_remaining bigint := 0;
  v_due_status text := null;
  v_overdue_days integer := 0;
begin
  if p_entry.entry_type = 'REVERSAL' or p_entry.balance_delta_minor <= 0 then
    return pg_catalog.jsonb_build_object(
      'remaining_payable_minor', null,
      'due_status', null,
      'overdue_days', null
    );
  end if;

  select exists (
           select 1
             from public.vendor_finance_entries rev
            where rev.reverses_entry_id = p_entry.entry_id
              and rev.effective_date <= p_as_of_date
         )
    into v_is_reversed;

  if v_is_reversed then
    return pg_catalog.jsonb_build_object(
      'remaining_payable_minor', null,
      'due_status', null,
      'overdue_days', null
    );
  end if;

  if p_entry.effective_date > p_as_of_date then
    v_remaining := p_entry.amount_minor;
    v_due_status := case when p_entry.due_date is null then 'NO_DUE_DATE' else 'UPCOMING' end;
    return pg_catalog.jsonb_build_object(
      'remaining_payable_minor', v_remaining::text,
      'due_status', v_due_status,
      'overdue_days', 0
    );
  end if;

  select coalesce(sum(e.amount_minor::numeric), 0::numeric)
    into v_total_reduction
    from public.vendor_finance_entries e
   where e.partner_kind = p_entry.partner_kind
     and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
     and e.ledger_scope = p_entry.ledger_scope
     and e.project_id is not distinct from p_entry.project_id
     and e.responsible_accountant_user_id is not distinct from p_entry.responsible_accountant_user_id
     and e.contract_type = p_entry.contract_type
     and e.effective_date <= p_as_of_date
     and e.entry_type <> 'REVERSAL'
     and e.balance_delta_minor < 0
     and not exists (
       select 1
         from public.vendor_finance_entries rev
        where rev.reverses_entry_id = e.entry_id
          and rev.effective_date <= p_as_of_date
     );

  select coalesce(sum(c.amount_minor::numeric), 0::numeric)
    into v_cum_before
    from public.vendor_finance_entries c
   where c.partner_kind = p_entry.partner_kind
     and coalesce(c.vendor_id, c.collaborator_id) = v_partner_id
     and c.ledger_scope = p_entry.ledger_scope
     and c.project_id is not distinct from p_entry.project_id
     and c.responsible_accountant_user_id is not distinct from p_entry.responsible_accountant_user_id
     and c.contract_type = p_entry.contract_type
     and c.effective_date <= p_as_of_date
     and c.entry_type <> 'REVERSAL'
     and c.balance_delta_minor > 0
     and not exists (
       select 1
         from public.vendor_finance_entries rev
        where rev.reverses_entry_id = c.entry_id
          and rev.effective_date <= p_as_of_date
     )
     and (
       c.effective_date < p_entry.effective_date
       or (c.effective_date = p_entry.effective_date and c.vendor_sequence < p_entry.vendor_sequence)
     );

  v_paid := greatest(
    0::numeric,
    least(p_entry.amount_minor::numeric, v_total_reduction - v_cum_before)
  );
  v_remaining := (p_entry.amount_minor::numeric - v_paid)::bigint;

  if v_remaining = 0 then
    v_due_status := 'PAID';
    v_overdue_days := 0;
  elsif p_entry.due_date is null then
    v_due_status := 'NO_DUE_DATE';
    v_overdue_days := 0;
  elsif p_entry.due_date > p_as_of_date then
    v_due_status := 'UPCOMING';
    v_overdue_days := 0;
  elsif p_entry.due_date = p_as_of_date then
    v_due_status := 'DUE_TODAY';
    v_overdue_days := 0;
  else
    v_due_status := 'OVERDUE';
    v_overdue_days := (p_as_of_date - p_entry.due_date)::integer;
  end if;

  return pg_catalog.jsonb_build_object(
    'remaining_payable_minor', v_remaining::text,
    'due_status', v_due_status,
    'overdue_days', v_overdue_days
  );
end;
$function$;
revoke all on function public.vendor_finance__internal_entry_fifo_status(public.vendor_finance_entries, date)
  from public, anon, authenticated, service_role;

create or replace function public.vendor_finance__internal_classification_projection(
  p_partner_id text,
  p_project_id text,
  p_accountant_user_id uuid,
  p_contract_type text,
  p_partner_kind text default 'VENDOR'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_row public.vendor_finance_subledger_classifications%rowtype;
  v_project_display_name text;
  v_accountant_display_name text;
  v_kind text := coalesce(nullif(pg_catalog.btrim(p_partner_kind), ''), 'VENDOR');
begin
  if p_partner_id is null
     or p_project_id is null
     or p_accountant_user_id is null
     or p_contract_type is null
     or p_contract_type not in ('SEASONAL', 'OFFICIAL') then
    return null;
  end if;

  select c.*
    into v_row
    from public.vendor_finance_subledger_classifications c
   where c.partner_kind = v_kind
     and coalesce(c.vendor_id, c.collaborator_id) = p_partner_id
     and c.project_id = p_project_id
     and c.responsible_accountant_user_id = p_accountant_user_id
     and c.target_contract_type = p_contract_type;

  if not found then
    return null;
  end if;

  select p.display_name
    into v_project_display_name
    from public.direct_entry_projects p
   where p.project_id = v_row.project_id;

  v_accountant_display_name := public.vendor_finance__internal_actor_display_name(v_row.responsible_accountant_user_id);

  return pg_catalog.jsonb_build_object(
    'classification_id', v_row.classification_id,
    'partner_kind', v_row.partner_kind,
    'partner_id', coalesce(v_row.vendor_id, v_row.collaborator_id),
    'vendor_id', coalesce(v_row.vendor_id, v_row.collaborator_id),
    'project_id', v_row.project_id,
    'project_display_name_snapshot', coalesce(v_project_display_name, v_row.project_id),
    'accountant_ref', v_row.responsible_accountant_user_id,
    'responsible_accountant_display_name', v_accountant_display_name,
    'source_contract_type', v_row.source_contract_type,
    'target_contract_type', v_row.target_contract_type,
    'classified_entry_count', v_row.classified_entry_count,
    'classified_reconciliation_count', v_row.classified_reconciliation_count,
    'closing_balance_minor', v_row.closing_balance_minor::text,
    'reason', v_row.reason,
    'classified_by_display_name', v_row.classified_by_display_name_snapshot,
    'classified_at', pg_catalog.to_jsonb(v_row.classified_at)
  );
end;
$function$;
revoke all on function public.vendor_finance__internal_classification_projection(text, text, uuid, text, text)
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

create or replace function public.vendor_finance__internal_reconciliation_projection(
  p_rec public.vendor_finance_reconciliations,
  p_auth jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_evidence jsonb;
  v_actor_id uuid;
  v_can_reconcile boolean := false;
  v_partner_id text := coalesce(p_rec.vendor_id, p_rec.collaborator_id);
begin
  v_evidence := public.vendor_finance__internal_evidence_projection(null, p_rec.reconciliation_id);
  v_actor_id := nullif(p_auth->>'actor_app_user_id', '')::uuid;

  if v_actor_id is not null then
    v_can_reconcile := public.vendor_finance__internal_can_actor_write_subledger(
      p_auth,
      v_actor_id,
      'reconcile',
      p_rec.ledger_scope,
      p_rec.project_id,
      p_rec.responsible_accountant_user_id
    );
  elsif coalesce(p_auth->>'reconcile_scope', 'NONE') = 'ALL' then
    v_can_reconcile := true;
  end if;

  return pg_catalog.jsonb_build_object(
    'reconciliation_id', p_rec.reconciliation_id,
    'partner_kind', p_rec.partner_kind,
    'partner_id', v_partner_id,
    'vendor_id', v_partner_id,
    'ledger_scope', p_rec.ledger_scope,
    'project_id', p_rec.project_id,
    'project_display_name_snapshot', p_rec.project_display_name_snapshot,
    'accountant_ref', p_rec.responsible_accountant_user_id,
    'responsible_accountant_display_name', p_rec.responsible_accountant_display_name_snapshot,
    'contract_type', p_rec.contract_type,
    'as_of_date', p_rec.as_of_date::text,
    'system_balance_minor', p_rec.system_balance_minor::text,
    'confirmed_balance_minor', p_rec.confirmed_balance_minor::text,
    'difference_minor', p_rec.difference_minor::text,
    'ledger_sequence_at_reconciliation', p_rec.ledger_sequence_at_reconciliation,
    'reason', p_rec.reason,
    'can_attach_evidence', (v_can_reconcile and v_evidence is null),
    'evidence', v_evidence,
    'created_by_display_name', p_rec.created_by_display_name_snapshot,
    'created_at', pg_catalog.to_jsonb(p_rec.created_at)
  );
end;
$function$;
revoke all on function public.vendor_finance__internal_reconciliation_projection(public.vendor_finance_reconciliations, jsonb)
  from public, anon, authenticated, service_role;

create or replace function public.vendor_finance__internal_shared_advance_movement_projection(
  p_movement public.vendor_finance_shared_advance_movements,
  p_auth jsonb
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
  v_partner_active boolean := false;
  v_partner_id text := coalesce(p_movement.vendor_id, p_movement.collaborator_id);
  v_vis text := coalesce(p_auth->>'visibility_scope', 'NONE');
  v_actor_id uuid := nullif(p_auth->>'actor_app_user_id', '')::uuid;
  v_can_fund boolean := coalesce((p_auth->>'can_fund_vendor_advance')::boolean, false);
  v_can_write_subledger boolean := false;
  v_can_reverse boolean := false;
  v_can_see_project_details boolean := false;
begin
  if p_movement.reverses_movement_id is not null then
    select m.document_no
      into v_reverses_doc_no
      from public.vendor_finance_shared_advance_movements m
     where m.movement_id = p_movement.reverses_movement_id;
  end if;

  select r.movement_id, r.document_no
    into v_reversed_by_id, v_reversed_by_doc_no
    from public.vendor_finance_shared_advance_movements r
   where r.reverses_movement_id = p_movement.movement_id;

  if p_movement.partner_kind = 'COLLABORATOR' then
    select c.active
      into v_partner_active
      from public.collaborators c
     where c.collaborator_id = p_movement.collaborator_id;
  else
    select v.active
      into v_partner_active
      from public.vendors v
     where v.vendor_id = p_movement.vendor_id;
  end if;

  if p_movement.project_id is not null and v_actor_id is not null then
    v_can_write_subledger := public.vendor_finance__internal_can_actor_write_subledger(
      p_auth,
      v_actor_id,
      'record',
      'PROJECT_ACCOUNTANT',
      p_movement.project_id,
      p_movement.responsible_accountant_user_id
    );
  elsif p_movement.project_id is not null and coalesce(p_auth->>'record_scope', 'NONE') = 'ALL' then
    v_can_write_subledger := true;
  end if;

  if p_movement.movement_type in ('ADVANCE_FUNDED', 'VENDOR_REFUND_RECORDED') then
    v_can_reverse := (v_can_fund and v_reversed_by_id is null);
  elsif p_movement.movement_type = 'PROJECT_OFFSET_APPLIED' then
    v_can_reverse := (v_can_write_subledger and v_reversed_by_id is null);
  else
    v_can_reverse := false;
  end if;

  v_can_see_project_details := (
    v_vis = 'ALL'
    or (
      p_movement.project_id is not null
      and v_actor_id is not null
      and p_movement.responsible_accountant_user_id is not distinct from v_actor_id
    )
  );

  return pg_catalog.jsonb_build_object(
    'movement_id', p_movement.movement_id,
    'partner_kind', p_movement.partner_kind,
    'partner_id', v_partner_id,
    'partner_display_name_snapshot', p_movement.vendor_display_name_snapshot,
    'vendor_id', v_partner_id,
    'vendor_display_name_snapshot', p_movement.vendor_display_name_snapshot,
    'vendor_active', coalesce(v_partner_active, false),
    'partner_active', coalesce(v_partner_active, false),
    'tax_type', p_movement.tax_type_snapshot,
    'vendor_advance_sequence', p_movement.vendor_advance_sequence,
    'cursor_sequence', p_movement.movement_cursor_seq,
    'document_no', p_movement.document_no,
    'document_kind', public.vendor_finance__internal_shared_advance_document_kind(p_movement.movement_type),
    'document_title_vi', public.vendor_finance__internal_shared_advance_document_title_vi(p_movement.movement_type, p_movement.partner_kind),
    'movement_type', p_movement.movement_type,
    'amount_minor', p_movement.amount_minor::text,
    'balance_before_minor', p_movement.balance_before_minor::text,
    'balance_delta_minor', p_movement.balance_delta_minor::text,
    'balance_after_minor', p_movement.balance_after_minor::text,
    'effective_date', p_movement.effective_date::text,
    'reason', case when v_can_see_project_details then p_movement.reason else null end,
    'project_entry_id', case when v_can_see_project_details then p_movement.project_entry_id else null end,
    'project_id', case when v_can_see_project_details then p_movement.project_id else null end,
    'project_display_name_snapshot', case when v_can_see_project_details then p_movement.project_display_name_snapshot else null end,
    'accountant_ref', case when v_can_see_project_details then p_movement.responsible_accountant_user_id else null end,
    'responsible_accountant_display_name', case when v_can_see_project_details then p_movement.responsible_accountant_display_name_snapshot else null end,
    'contract_type', case when v_can_see_project_details then p_movement.contract_type else null end,
    'reverses_movement_id', p_movement.reverses_movement_id,
    'reverses_document_no', v_reverses_doc_no,
    'reversed_by_movement_id', v_reversed_by_id,
    'reversed_by_document_no', v_reversed_by_doc_no,
    'can_reverse', v_can_reverse,
    'can_attach_evidence', false,
    'evidence', null,
    'created_by_display_name', case when v_can_see_project_details then p_movement.created_by_display_name_snapshot else null end,
    'created_at', pg_catalog.to_jsonb(p_movement.created_at),
    'internal_disclaimer', public.vendor_finance__internal_disclaimer_vi()
  );
end;
$function$;
revoke all on function public.vendor_finance__internal_shared_advance_movement_projection(public.vendor_finance_shared_advance_movements, jsonb)
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. Global Accounting Periods RPCs
-- -----------------------------------------------------------------------------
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

create or replace function public.finance_list_accounting_periods(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_status text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb := null;
  v_is_partner boolean := false;
  v_today date := (pg_catalog.timezone('Asia/Ho_Chi_Minh', pg_catalog.now()))::date;
  v_status text := pg_catalog.upper(nullif(pg_catalog.btrim(coalesce(p_status, '')), ''));
  v_periods jsonb := '[]'::jsonb;
begin
  if v_status = 'ALL' then
    v_status := null;
  end if;
  if v_status is not null and v_status not in ('OPEN', 'CLOSED') then
    raise exception 'FINANCE_PERIOD_QUERY_INVALID'
      using errcode = '22023';
  end if;

  begin
    v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'view');
    v_today := (v_auth->>'authorization_date')::date;
  exception when insufficient_privilege then
    perform public.partner__internal_assert_partner_session(p_auth_subject, p_app_user_id, false, null);
    v_is_partner := true;
  end;

  select coalesce(
           pg_catalog.jsonb_agg(
             public.vendor_finance__internal_period_projection(p, v_is_partner)
             order by p.start_date desc, p.end_date desc, p.created_at desc
           ),
           '[]'::jsonb
         )
    into v_periods
    from public.finance_accounting_periods p
   where v_status is null or p.status = v_status;

  if v_is_partner then
    return pg_catalog.jsonb_build_object(
      'authorization_date', v_today::text,
      'periods', v_periods
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_today::text,
    'can_manage_periods', coalesce((v_auth->>'can_manage_periods')::boolean, false),
    'periods', v_periods
  );
end;
$function$;
revoke all on function public.finance_list_accounting_periods(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.finance_list_accounting_periods(uuid, uuid, text)
  to service_role;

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
  v_code text := nullif(pg_catalog.btrim(coalesce(p_period_code, '')), '');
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

  if v_code is null
     or pg_catalog.length(v_code) > 64
     or v_code !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$' then
    raise exception 'FINANCE_PERIOD_CODE_INVALID'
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

  -- Period Lock DAG: global period lock BEFORE actor row lock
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

  if exists (select 1 from public.finance_accounting_periods p where p.period_code = v_code) then
    raise exception 'FINANCE_PERIOD_CODE_EXISTS'
      using errcode = '23505';
  end if;

  if exists (
    select 1
      from public.finance_accounting_periods p
     where p.start_date <= p_end_date
       and p.end_date >= p_start_date
  ) then
    raise exception 'FINANCE_PERIOD_OVERLAP'
      using errcode = '23505';
  end if;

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

create or replace function public.finance_close_accounting_period(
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
  v_reason text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
  v_period public.finance_accounting_periods%rowtype;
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
    if v_existing_idem.action <> 'CLOSE_ACCOUNTING_PERIOD'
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

  if v_reason is not null then
    v_reason := public.vendor_finance__internal_validate_reason(v_reason);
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

  if v_period.status = 'CLOSED' then
    raise exception 'FINANCE_PERIOD_ALREADY_CLOSED'
      using errcode = 'PT409';
  end if;

  perform pg_catalog.set_config('vendor_finance.period_write_marker', 'on', true);

  update public.finance_accounting_periods
     set status = 'CLOSED',
         closed_at = now(),
         closed_by_user_id = p_app_user_id,
         close_reason = v_reason,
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
    'ACCOUNTING_PERIOD_CLOSED',
    v_reason,
    pg_catalog.jsonb_build_object(
      'period_id', v_updated.period_id,
      'period_code', v_updated.period_code,
      'start_date', v_updated.start_date::text,
      'end_date', v_updated.end_date::text,
      'status', v_updated.status,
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
    'CLOSE_ACCOUNTING_PERIOD',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;
revoke all on function public.finance_close_accounting_period(uuid, uuid, uuid, integer, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.finance_close_accounting_period(uuid, uuid, uuid, integer, text, uuid, text)
  to service_role;

create or replace function public.finance_reopen_accounting_period(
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
    if v_existing_idem.action <> 'REOPEN_ACCOUNTING_PERIOD'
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

  v_reason := public.vendor_finance__internal_validate_reason(p_reason);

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

  if v_period.status = 'OPEN' then
    raise exception 'FINANCE_PERIOD_ALREADY_OPEN'
      using errcode = 'PT409';
  end if;

  perform pg_catalog.set_config('vendor_finance.period_write_marker', 'on', true);

  update public.finance_accounting_periods
     set status = 'OPEN',
         reopened_at = now(),
         reopened_by_user_id = p_app_user_id,
         reopen_reason = v_reason,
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
    'ACCOUNTING_PERIOD_REOPENED',
    v_reason,
    pg_catalog.jsonb_build_object(
      'period_id', v_updated.period_id,
      'period_code', v_updated.period_code,
      'start_date', v_updated.start_date::text,
      'end_date', v_updated.end_date::text,
      'status', v_updated.status,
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
    'REOPEN_ACCOUNTING_PERIOD',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;
revoke all on function public.finance_reopen_accounting_period(uuid, uuid, uuid, integer, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.finance_reopen_accounting_period(uuid, uuid, uuid, integer, text, uuid, text)
  to service_role;

-- -----------------------------------------------------------------------------
-- 5. Internal Finance Read & Report RPCs (CTV Parity + Tax + Periods + FIFO)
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
               'tax_type', v.tax_type
             )
             order by (not v.active) asc, pg_catalog.lower(v.display_name) asc, v.vendor_id asc
           ),
           '[]'::jsonb
         )
    into v_vendors
    from public.vendors v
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
               'tax_type', c.tax_type
             )
             order by (not c.active) asc, pg_catalog.lower(c.display_name) asc, c.collaborator_id asc
           ),
           '[]'::jsonb
         )
    into v_collaborators
    from public.collaborators c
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
               'tax_type', pt.tax_type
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
             v.tax_type
        from public.vendors v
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
             c.tax_type
        from public.collaborators c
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
  p_overdue_only boolean default false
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
     or p_balance_filter is null or p_balance_filter not in ('all', 'payable', 'advance', 'nonzero', 'uninitialized', 'overdue')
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
  active_entries as (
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
           e.due_date
      from public.vendor_finance_entries e
     where e.effective_date <= v_today
       and e.entry_type <> 'REVERSAL'
       and not exists (
         select 1
           from public.vendor_finance_entries rev
          where rev.reverses_entry_id = e.entry_id
            and rev.effective_date <= v_today
       )
       and exists (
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
               and cf.due_date < v_today
           ), 0::numeric) as overdue_payable_num,
           count(*) filter (
             where cf.remaining_payable_num > 0
               and cf.due_date is not null
               and cf.due_date < v_today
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
           coalesce(lat.balance_after_minor, 0)::bigint as current_balance_minor,
           coalesce(so.overdue_payable_num, 0::numeric) as overdue_payable_num,
           coalesce(so.overdue_entry_count, 0)::integer as overdue_entry_count,
           coalesce(stats.entry_count, 0)::integer as entry_count,
           coalesce(stats.has_opening_entry, false) as has_opening_entry,
           stats.last_effective_date,
           stats.last_entry_at,
           rec.last_reconciled_as_of_date
      from filtered_subledgers fs
      join filtered_catalog fc
        on fc.partner_kind = fs.partner_kind
       and fc.partner_id = fs.partner_id
      left join public.direct_entry_projects p on p.project_id = fs.project_id
      left join subledger_overdue so
        on so.partner_kind = fs.partner_kind
       and so.partner_id = fs.partner_id
       and so.ledger_scope = fs.ledger_scope
       and so.project_id is not distinct from fs.project_id
       and so.accountant_ref is not distinct from fs.accountant_ref
       and so.contract_type = fs.contract_type
      left join lateral (
        select e.balance_after_minor
          from public.vendor_finance_entries e
         where e.partner_kind = fs.partner_kind
           and coalesce(e.vendor_id, e.collaborator_id) = fs.partner_id
           and e.ledger_scope = fs.ledger_scope
           and e.project_id is not distinct from fs.project_id
           and e.responsible_accountant_user_id is not distinct from fs.accountant_ref
           and e.contract_type = fs.contract_type
         order by e.vendor_sequence desc
         limit 1
      ) lat on true
      left join lateral (
        select count(*)::integer as entry_count,
               coalesce(bool_or(e.entry_type in ('OPENING_PAYABLE', 'OPENING_ADVANCE')), false) as has_opening_entry,
               max(e.effective_date) as last_effective_date,
               max(e.created_at) as last_entry_at
          from public.vendor_finance_entries e
         where e.partner_kind = fs.partner_kind
           and coalesce(e.vendor_id, e.collaborator_id) = fs.partner_id
           and e.ledger_scope = fs.ledger_scope
           and e.project_id is not distinct from fs.project_id
           and e.responsible_accountant_user_id is not distinct from fs.accountant_ref
           and e.contract_type = fs.contract_type
      ) stats on true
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
           coalesce(agg.payable_total_num, 0::numeric) as payable_total_num,
           coalesce(agg.advance_total_num, 0::numeric) as advance_total_num,
           coalesce(agg.overdue_payable_num, 0::numeric) as overdue_payable_num,
           coalesce(agg.overdue_entry_count, 0)::integer as overdue_entry_count,
           case
             when v_can_view_shared then coalesce(sh.balance_after_minor, 0)::bigint
             else 0::bigint
           end as shared_advance_balance_minor,
           coalesce(agg.single_balance_minor, 0)::bigint as single_balance_minor,
           coalesce(agg.entry_count, 0)::integer as entry_count,
           coalesce(agg.has_opening_entry, false) as has_opening_entry,
           agg.last_effective_date,
           agg.last_entry_at,
           agg.last_reconciled_as_of_date,
           coalesce(agg.sub_ledgers_json, '[]'::jsonb) as sub_ledgers_json
      from visible_partners vp
      left join lateral (
        select m.balance_after_minor
          from public.vendor_finance_shared_advance_movements m
         where m.partner_kind = vp.partner_kind
           and coalesce(m.vendor_id, m.collaborator_id) = vp.partner_id
         order by m.vendor_advance_sequence desc
         limit 1
      ) sh on true
      left join lateral (
        select count(*)::integer as sub_ledger_count,
               coalesce(sum(sr.current_balance_minor::numeric) filter (where sr.current_balance_minor > 0), 0::numeric) as payable_total_num,
               coalesce(sum((-sr.current_balance_minor::numeric)) filter (where sr.current_balance_minor < 0), 0::numeric) as advance_total_num,
               coalesce(sum(sr.overdue_payable_num), 0::numeric) as overdue_payable_num,
               coalesce(sum(sr.overdue_entry_count), 0)::integer as overdue_entry_count,
               case when count(*) = 1 then max(sr.current_balance_minor) else 0::bigint end as single_balance_minor,
               coalesce(sum(sr.entry_count), 0)::integer as entry_count,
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
                   'current_balance_minor', sr.current_balance_minor::text,
                   'balance_direction', case
                     when sr.current_balance_minor > 0 then 'PAYABLE'
                     when sr.current_balance_minor < 0 then 'ADVANCE'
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
             select sum(sr.current_balance_minor::numeric)
               from subledger_rollups sr
              where sr.current_balance_minor > 0
           ), 0::numeric) as total_payable_num,
           coalesce((
             select sum((-sr.current_balance_minor::numeric))
               from subledger_rollups sr
              where sr.current_balance_minor < 0
           ), 0::numeric) as total_advance_num,
           coalesce(sum(pr.shared_advance_balance_minor::numeric), 0::numeric) as total_shared_advance_num,
           coalesce((
             select sum(sr.current_balance_minor::numeric)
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
           count(*) filter (where pr.entry_count = 0 and pr.shared_advance_balance_minor = 0)::integer as uninitialized_vendor_count,
           (select count(*)::integer from subledger_rollups) as active_sub_ledger_count
      from partner_rollups pr
  ),
  non_project_rollup as (
    select coalesce((select sum(pr.shared_advance_balance_minor::numeric) from partner_rollups pr), 0::numeric) as shared_advance_total_num,
           (select count(*)::integer from partner_rollups pr where pr.shared_advance_balance_minor > 0) as shared_advance_partner_count,
           coalesce((select sum(sr.current_balance_minor::numeric) from subledger_rollups sr where sr.ledger_scope = 'LEGACY_UNALLOCATED' and sr.current_balance_minor > 0), 0::numeric) as legacy_payable_num,
           coalesce((select sum((-sr.current_balance_minor::numeric)) from subledger_rollups sr where sr.ledger_scope = 'LEGACY_UNALLOCATED' and sr.current_balance_minor < 0), 0::numeric) as legacy_advance_num,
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
       or (p_balance_filter = 'uninitialized' and pr.entry_count = 0 and pr.shared_advance_balance_minor = 0)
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
           coalesce(sum(sr.current_balance_minor::numeric) filter (where sr.current_balance_minor > 0), 0::numeric) as payable_total_num,
           coalesce(sum((-sr.current_balance_minor::numeric)) filter (where sr.current_balance_minor < 0), 0::numeric) as advance_total_num,
           coalesce(sum(sr.overdue_payable_num), 0::numeric) as overdue_payable_num,
           coalesce(sum(sr.overdue_entry_count), 0)::integer as overdue_entry_count,
           coalesce(sum(sr.entry_count), 0)::integer as entry_count,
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
               'current_balance_minor', sr.current_balance_minor::text,
               'balance_direction', case
                 when sr.current_balance_minor > 0 then 'PAYABLE'
                 when sr.current_balance_minor < 0 then 'ADVANCE'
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
               pg_catalog.abs(sr.current_balance_minor) desc,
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
       or (p_balance_filter = 'uninitialized' and pj.entry_count = 0)
       or (p_balance_filter = 'overdue' and pj.overdue_payable_num > 0)
     )
       and (not v_overdue_only or pj.overdue_payable_num > 0)
  )
  select pg_catalog.jsonb_build_object(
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
                          'payable_total_minor', pg_catalog.trunc(page_row.payable_total_num, 0)::text,
                          'advance_total_minor', pg_catalog.trunc(page_row.advance_total_num, 0)::text,
                          'shared_advance_balance_minor', page_row.shared_advance_balance_minor::text,
                          'overdue_payable_minor', pg_catalog.trunc(page_row.overdue_payable_num, 0)::text,
                          'overdue_entry_count', page_row.overdue_entry_count,
                          'current_balance_minor', case
                            when page_row.sub_ledger_count = 1 then page_row.single_balance_minor::text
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
                          'payable_total_minor', pg_catalog.trunc(page_row.payable_total_num, 0)::text,
                          'advance_total_minor', pg_catalog.trunc(page_row.advance_total_num, 0)::text,
                          'overdue_payable_minor', pg_catalog.trunc(page_row.overdue_payable_num, 0)::text,
                          'overdue_entry_count', page_row.overdue_entry_count,
                          'entry_count', page_row.entry_count,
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
      'overdue_only', v_overdue_only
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
revoke all on function public.vendor_finance_list_vendors(uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_list_vendors(uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean)
  to service_role;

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
  p_overdue_only boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_res jsonb;
  v_cap constant integer := 10000;
  v_total integer;
begin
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
    'partner',
    p_overdue_only
  );
  v_total := coalesce((v_res->>'total')::integer, 0);
  if v_total > v_cap then
    raise exception 'VENDOR_FINANCE_EXPORT_ROW_CAP_EXCEEDED'
      using errcode = 'P0001';
  end if;

  -- Re-run unbounded up to 10,000 rows cleanly via CTE
  return (
    with partner_rows as (
      select page_num
        from pg_catalog.generate_series(1, greatest(1, ((v_total + 99) / 100))) as page_num
    ),
    collected as (
      select item
        from partner_rows pr,
             lateral pg_catalog.jsonb_array_elements(
               public.vendor_finance_list_vendors(
                 p_auth_subject,
                 p_app_user_id,
                 p_search,
                 p_active_filter,
                 p_balance_filter,
                 p_project_id,
                 p_accountant_user_id,
                 p_ledger_scope,
                 p_contract_type,
                 pr.page_num,
                 100,
                 p_partner_kind,
                 p_tax_type,
                 'partner',
                 p_overdue_only
               )->'vendors'
             ) with ordinality as t(item, ord)
       order by pr.page_num asc, ord asc
    )
    select pg_catalog.jsonb_build_object(
      'authorization_date', v_res->>'authorization_date',
      'filters', v_res->'filters',
      'row_cap', v_cap,
      'total', v_total,
      'vendors', coalesce(
        (
          select pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object(
                     'partner_kind', item->>'partner_kind',
                     'partner_id', item->>'partner_id',
                     'vendor_id', item->>'vendor_id',
                     'display_name', item->>'display_name',
                     'tax_type', item->'tax_type',
                     'active', (item->>'active')::boolean,
                     'sub_ledger_count', (item->>'sub_ledger_count')::integer,
                     'payable_total_minor', item->>'payable_total_minor',
                     'advance_total_minor', item->>'advance_total_minor',
                     'shared_advance_balance_minor', item->>'shared_advance_balance_minor',
                     'overdue_payable_minor', item->>'overdue_payable_minor',
                     'overdue_entry_count', (item->>'overdue_entry_count')::integer,
                     'last_effective_date', item->'last_effective_date'
                   )
                 )
            from collected
        ),
        '[]'::jsonb
      )
    )
  );
end;
$function$;
revoke all on function public.vendor_finance_export_vendors(uuid, uuid, text, text, text, text, uuid, text, text, text, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_export_vendors(uuid, uuid, text, text, text, text, uuid, text, text, text, text, boolean)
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
    select v.display_name, v.active, v.tax_type
      into v_partner_display_name, v_partner_active, v_partner_tax_type
      from public.vendors v
     where v.vendor_id = v_partner_id
       and v.vendor_id <> '__system_vendor__';
  else
    select c.display_name, c.active, c.tax_type
      into v_partner_display_name, v_partner_active, v_partner_tax_type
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
    select e.*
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
           coalesce(so.overdue_entry_count, 0)::integer as overdue_entry_count
      from candidate_books cb
      left join public.direct_entry_projects p on p.project_id = cb.project_id
      left join subledger_overdue so
        on so.ledger_scope = cb.ledger_scope
       and so.project_id is not distinct from cb.project_id
       and so.accountant_ref is not distinct from cb.accountant_ref
       and so.contract_type = cb.contract_type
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
         coalesce(sum(en.overdue_entry_count), 0)::integer
    into v_sub_ledgers, v_total_overdue_minor, v_total_overdue_count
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

    with entry_rows as (
      select e.*,
             exists (
               select 1
                 from public.vendor_finance_entries rev
                where rev.reverses_entry_id = e.entry_id
             ) as is_reversed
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
      'tax_type', v_partner_tax_type
    ),
    'vendor', pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'vendor_id', v_partner_id,
      'display_name', v_partner_display_name,
      'active', v_partner_active,
      'tax_type', v_partner_tax_type,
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
     where e.partner_kind = v_partner_kind
       and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
       and (v_vis = 'ALL' or (e.ledger_scope = 'PROJECT_ACCOUNTANT' and e.responsible_accountant_user_id = p_app_user_id))
       and (p_ledger_scope is null or e.ledger_scope = p_ledger_scope)
       and (p_project_id is null or e.project_id = p_project_id)
       and (p_accountant_user_id is null or e.responsible_accountant_user_id = p_accountant_user_id)
       and (p_contract_type is null or e.contract_type = p_contract_type)
       and e.effective_date <= v_as_of
       and e.entry_type <> 'REVERSAL'
       and not exists (
         select 1
           from public.vendor_finance_entries rev
          where rev.reverses_entry_id = e.entry_id
            and rev.effective_date <= v_as_of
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
              where rev.reverses_entry_id = e.entry_id
                and (v_end is null or rev.effective_date <= v_end)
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
       and (v_start is null or (e.effective_date >= v_start and e.effective_date <= v_end))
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

create or replace function public.vendor_finance_list_vendor_reconciliations(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_vendor_id text default null,
  p_page integer default 1,
  p_page_size integer default 25,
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
  v_vis text;
  v_today date;
  v_partner_kind text := public.vendor_finance__internal_normalize_partner_kind(p_partner_kind, false);
  v_partner_id text := public.vendor_finance__internal_resolve_partner_id(p_partner_id, p_vendor_id);
  v_offset integer;
  v_total integer;
  v_items jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'view');
  v_vis := v_auth->>'visibility_scope';
  v_today := (v_auth->>'authorization_date')::date;

  if p_page is null or p_page < 1 or p_page > 1000
     or p_page_size is null or p_page_size < 1 or p_page_size > 100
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

  if v_partner_kind = 'VENDOR' then
    if not exists (select 1 from public.vendors v where v.vendor_id = v_partner_id and v.vendor_id <> '__system_vendor__') then
      raise exception 'VENDOR_FINANCE_VENDOR_NOT_FOUND' using errcode = 'P0002';
    end if;
  else
    if not exists (select 1 from public.collaborators c where c.collaborator_id = v_partner_id and c.collaborator_id <> '__system_vendor__') then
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

  v_offset := (p_page - 1) * p_page_size;

  select count(*)::integer,
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      public.vendor_finance__internal_reconciliation_projection(page_row.rec_row, v_auth)
                      order by page_row.as_of_date desc, page_row.created_at desc, page_row.reconciliation_id desc
                    )
               from (
                 select r as rec_row, r.as_of_date, r.created_at, r.reconciliation_id
                   from public.vendor_finance_reconciliations r
                  where r.partner_kind = v_partner_kind
                    and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
                    and (v_vis = 'ALL' or (r.ledger_scope = 'PROJECT_ACCOUNTANT' and r.responsible_accountant_user_id = p_app_user_id))
                    and (p_ledger_scope is null or r.ledger_scope = p_ledger_scope)
                    and (p_project_id is null or r.project_id = p_project_id)
                    and (p_accountant_user_id is null or r.responsible_accountant_user_id = p_accountant_user_id)
                    and (p_contract_type is null or r.contract_type = p_contract_type)
                  order by r.as_of_date desc, r.created_at desc, r.reconciliation_id desc
                  limit p_page_size offset v_offset
               ) page_row
           ),
           '[]'::jsonb
         )
    into v_total, v_items
    from public.vendor_finance_reconciliations r0
   where r0.partner_kind = v_partner_kind
     and coalesce(r0.vendor_id, r0.collaborator_id) = v_partner_id
     and (v_vis = 'ALL' or (r0.ledger_scope = 'PROJECT_ACCOUNTANT' and r0.responsible_accountant_user_id = p_app_user_id))
     and (p_ledger_scope is null or r0.ledger_scope = p_ledger_scope)
     and (p_project_id is null or r0.project_id = p_project_id)
     and (p_accountant_user_id is null or r0.responsible_accountant_user_id = p_accountant_user_id)
     and (p_contract_type is null or r0.contract_type = p_contract_type);

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_auth->>'authorization_date',
    'partner_kind', v_partner_kind,
    'partner_id', v_partner_id,
    'vendor_id', v_partner_id,
    'page', p_page,
    'page_size', p_page_size,
    'total', coalesce(v_total, 0),
    'has_more', (v_offset + p_page_size) < coalesce(v_total, 0),
    'reconciliations', v_items
  );
end;
$function$;
revoke all on function public.vendor_finance_list_vendor_reconciliations(uuid, uuid, text, integer, integer, text, uuid, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_list_vendor_reconciliations(uuid, uuid, text, integer, integer, text, uuid, text, text, text, text)
  to service_role;

create or replace function public.vendor_finance_list_shared_advance_movements(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_vendor_id text default null,
  p_before_sequence bigint default null,
  p_movement_type text default null,
  p_page_size integer default 25,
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
  v_partner_kind text := public.vendor_finance__internal_normalize_partner_kind(p_partner_kind, false);
  v_partner_id text := public.vendor_finance__internal_resolve_partner_id(p_partner_id, p_vendor_id);
  v_partner_tax_type text := null;
  v_shared_balance bigint := 0;
  v_shared_seq bigint := 0;
  v_movements jsonb := '[]'::jsonb;
  v_has_more boolean := false;
  v_next_before_sequence bigint := null;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'shared_advance_view');

  if p_page_size is null or p_page_size < 1 or p_page_size > 100
     or (p_before_sequence is not null and p_before_sequence < 1) then
    raise exception 'VENDOR_FINANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if p_movement_type is not null and p_movement_type not in (
    'ADVANCE_FUNDED',
    'VENDOR_REFUND_RECORDED',
    'PROJECT_OFFSET_APPLIED',
    'REVERSAL'
  ) then
    raise exception 'VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_TYPE_INVALID'
      using errcode = '22023';
  end if;

  if v_partner_kind = 'VENDOR' then
    select v.tax_type into v_partner_tax_type
      from public.vendors v
     where v.vendor_id = v_partner_id and v.vendor_id <> '__system_vendor__';
  else
    select c.tax_type into v_partner_tax_type
      from public.collaborators c
     where c.collaborator_id = v_partner_id and c.collaborator_id <> '__system_vendor__';
  end if;

  if not found then
    raise exception 'VENDOR_FINANCE_VENDOR_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  select coalesce(m.balance_after_minor, 0)::bigint,
         coalesce(m.vendor_advance_sequence, 0)::bigint
    into v_shared_balance, v_shared_seq
    from public.vendor_finance_shared_advance_movements m
   where m.partner_kind = v_partner_kind
     and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id
   order by m.vendor_advance_sequence desc
   limit 1;

  if not found then
    v_shared_balance := 0;
    v_shared_seq := 0;
  end if;

  with fetched as (
    select m as movement_row,
           m.movement_cursor_seq,
           pg_catalog.row_number() over (order by m.movement_cursor_seq desc) as rn
      from public.vendor_finance_shared_advance_movements m
     where m.partner_kind = v_partner_kind
       and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id
       and (p_before_sequence is null or m.movement_cursor_seq < p_before_sequence)
       and (p_movement_type is null or m.movement_type = p_movement_type)
     order by m.movement_cursor_seq desc
     limit (p_page_size + 1)
  )
  select exists (select 1 from fetched where rn > p_page_size),
         (select min(movement_cursor_seq) from fetched where rn <= p_page_size),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      public.vendor_finance__internal_shared_advance_movement_projection(f.movement_row, v_auth)
                      order by f.movement_cursor_seq desc
                    )
               from fetched f
              where f.rn <= p_page_size
           ),
           '[]'::jsonb
         )
    into v_has_more, v_next_before_sequence, v_movements;

  if not v_has_more then
    v_next_before_sequence := null;
  end if;

  return pg_catalog.jsonb_build_object(
    'authorization_date', v_auth->>'authorization_date',
    'partner_kind', v_partner_kind,
    'partner_id', v_partner_id,
    'vendor_id', v_partner_id,
    'tax_type', v_partner_tax_type,
    'shared_advance_balance_minor', v_shared_balance::text,
    'shared_advance_latest_sequence', v_shared_seq,
    'page_size', p_page_size,
    'has_more', coalesce(v_has_more, false),
    'next_before_sequence', v_next_before_sequence,
    'movements', v_movements
  );
end;
$function$;
revoke all on function public.vendor_finance_list_shared_advance_movements(uuid, uuid, text, bigint, text, integer, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_list_shared_advance_movements(uuid, uuid, text, bigint, text, integer, text, text)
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
           exists (
             select 1
               from public.vendor_finance_entries rev
              where rev.reverses_entry_id = e.entry_id
                and rev.effective_date <= v_end
           ) as is_reversed_as_of
      from public.vendor_finance_entries e
      join filtered_catalog fc
        on fc.partner_kind = e.partner_kind
       and fc.partner_id = coalesce(e.vendor_id, e.collaborator_id)
      left join public.vendor_finance_entries orig
        on orig.entry_id = e.reverses_entry_id
     where e.ledger_scope = 'PROJECT_ACCOUNTANT'
       and (v_vis = 'ALL' or e.responsible_accountant_user_id = p_app_user_id)
       and (p_project_id is null or e.project_id = p_project_id)
       and (p_accountant_user_id is null or e.responsible_accountant_user_id = p_accountant_user_id)
       and (p_contract_type = 'all' or e.contract_type = p_contract_type)
  ),
  active_as_of_entries as (
    select ef.*
      from entry_flags ef
     where ef.effective_date <= v_end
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
           coalesce(sum(ef.balance_delta_minor::numeric) filter (where ef.effective_date < v_start), 0::numeric) as before_month_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.effective_date >= v_start
               and ef.effective_date <= v_end
               and ef.entry_type = 'OPENING_PAYABLE'
               and not ef.is_reversed_as_of
           ), 0::numeric) as opening_payable_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.effective_date >= v_start
               and ef.effective_date <= v_end
               and ef.entry_type = 'OPENING_ADVANCE'
               and not ef.is_reversed_as_of
           ), 0::numeric) as opening_advance_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.effective_date >= v_start
               and ef.effective_date <= v_end
               and (
                 (ef.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE') and not ef.is_reversed_as_of)
                 or (ef.entry_type = 'REVERSAL' and ef.balance_delta_minor > 0 and ef.orig_effective_date < v_start)
               )
           ), 0::numeric) as obligations_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.effective_date >= v_start
               and ef.effective_date <= v_end
               and (
                 (ef.entry_type in ('PAYMENT_RECORDED', 'ADJUSTMENT_DECREASE') and not ef.is_reversed_as_of)
                 or (ef.entry_type = 'REVERSAL' and ef.balance_delta_minor < 0 and ef.orig_effective_date < v_start)
               )
           ), 0::numeric) as paid_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.effective_date >= v_start
               and ef.effective_date <= v_end
               and ef.entry_type = 'ADVANCE_RECORDED'
               and not ef.is_reversed_as_of
           ), 0::numeric) as advanced_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.effective_date >= v_start
               and ef.effective_date <= v_end
               and ef.entry_type = 'ADVANCE_OFFSET_RECORDED'
               and not ef.is_reversed_as_of
           ), 0::numeric) as advance_offset_num,
           coalesce(sum(ef.balance_delta_minor::numeric) filter (
             where ef.effective_date >= v_start
               and ef.effective_date <= v_end
           ), 0::numeric) as net_change_num,
           coalesce(sum(ef.balance_delta_minor::numeric) filter (
             where ef.effective_date <= v_end
           ), 0::numeric) as closing_num,
           coalesce(sum(ef.balance_delta_minor::numeric), 0::numeric) as current_num,
           count(ef.entry_id) filter (
             where ef.effective_date >= v_start
               and ef.effective_date <= v_end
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
             exists (
               select 1
                 from public.vendor_finance_entries rev
                where rev.reverses_entry_id = e.entry_id
                  and rev.effective_date <= v_end
             ) as is_reversed_as_of
        from public.vendor_finance_entries e
        join filtered_catalog fc
          on fc.partner_kind = e.partner_kind
         and fc.partner_id = coalesce(e.vendor_id, e.collaborator_id)
        left join public.vendor_finance_entries orig
          on orig.entry_id = e.reverses_entry_id
       where e.ledger_scope = 'LEGACY_UNALLOCATED'
    ),
    legacy_active as (
      select lf.*
        from legacy_flags lf
       where lf.effective_date <= v_end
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
             coalesce(sum(lf.balance_delta_minor::numeric) filter (where lf.effective_date < v_start), 0::numeric) as before_month_num,
             coalesce(sum(lf.amount_minor::numeric) filter (
               where lf.effective_date >= v_start
                 and lf.effective_date <= v_end
                 and (
                   (lf.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE') and not lf.is_reversed_as_of)
                   or (lf.entry_type = 'REVERSAL' and lf.balance_delta_minor > 0 and lf.orig_effective_date < v_start)
                 )
             ), 0::numeric) as obligations_num,
             coalesce(sum(lf.amount_minor::numeric) filter (
               where lf.effective_date >= v_start
                 and lf.effective_date <= v_end
                 and (
                   (lf.entry_type in ('PAYMENT_RECORDED', 'ADVANCE_RECORDED', 'ADJUSTMENT_DECREASE') and not lf.is_reversed_as_of)
                   or (lf.entry_type = 'REVERSAL' and lf.balance_delta_minor < 0 and lf.orig_effective_date < v_start)
                 )
             ), 0::numeric) as paid_and_advanced_num,
             coalesce(sum(lf.balance_delta_minor::numeric) filter (where lf.effective_date <= v_end), 0::numeric) as closing_num,
             count(*) filter (where lf.effective_date >= v_start and lf.effective_date <= v_end)::integer as in_month_entry_count,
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

-- -----------------------------------------------------------------------------
-- 6. Internal Finance Write, Reversal, Reconciliation, Classification & Evidence RPCs
-- -----------------------------------------------------------------------------
create or replace function public.vendor_finance_record_entry(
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
  p_reference_document_no text default null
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

  perform public.vendor_finance__internal_assert_period_open(p_effective_date);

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
revoke all on function public.vendor_finance_record_entry(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, date, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_record_entry(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, date, text)
  to service_role;

create or replace function public.vendor_finance_record_payment_with_offset(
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
  p_reference_document_no text default null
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

  perform public.vendor_finance__internal_assert_period_open(p_effective_date);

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
revoke all on function public.vendor_finance_record_payment_with_offset(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_record_payment_with_offset(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, text)
  to service_role;

create or replace function public.vendor_finance_fund_shared_advance(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_vendor_id text,
  p_amount_minor text,
  p_effective_date date,
  p_reason text,
  p_idempotency_key uuid,
  p_request_fingerprint text,
  p_partner_kind text default 'VENDOR',
  p_partner_id text default null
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
  v_partner_kind text := public.vendor_finance__internal_normalize_partner_kind(p_partner_kind, false);
  v_partner_id text := public.vendor_finance__internal_resolve_partner_id(p_partner_id, p_vendor_id);
  v_partner jsonb;
  v_partner_name text;
  v_partner_active boolean;
  v_partner_tax_type text;
  v_amount bigint;
  v_reason text;
  v_actor_name text;
  v_prev_seq bigint;
  v_prev_balance bigint;
  v_next_seq bigint;
  v_after_balance bigint;
  v_doc_no text;
  v_inserted public.vendor_finance_shared_advance_movements%rowtype;
  v_base_payload jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(
    p_auth_subject,
    p_app_user_id,
    'shared_advance_fund'
  );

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
    if v_existing_idem.action <> 'FUND_SHARED_ADVANCE'
       or v_existing_idem.request_fingerprint <> p_request_fingerprint then
      raise exception 'VENDOR_FINANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;
    return v_existing_idem.result_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if p_effective_date is null
     or pg_catalog.date_part('year', p_effective_date)::integer not between 1970 and 2999 then
    raise exception 'VENDOR_FINANCE_DATE_INVALID'
      using errcode = '22023';
  end if;

  perform public.vendor_finance__internal_assert_period_open(p_effective_date);

  v_amount := public.vendor_finance__internal_parse_positive_minor(p_amount_minor);
  v_reason := public.vendor_finance__internal_validate_reason(p_reason);

  -- Canonical DAG: [4]+[5] actor -> [6] partner
  v_auth := public.vendor_finance__internal_lock_actor_and_assert_authority(
    p_auth_subject,
    p_app_user_id,
    'shared_advance_fund',
    array[]::uuid[]
  );
  v_authority_source := v_auth->>'authority_source';
  v_actor_name := public.vendor_finance__internal_actor_display_name(p_app_user_id);

  v_partner := public.vendor_finance__internal_lock_partner(v_partner_kind, v_partner_id);
  v_partner_name := v_partner->>'display_name';
  v_partner_active := coalesce((v_partner->>'active')::boolean, false);
  v_partner_tax_type := v_partner->>'tax_type';

  if not v_partner_active then
    raise exception 'VENDOR_FINANCE_VENDOR_INACTIVE_ENTRY_FORBIDDEN'
      using errcode = '23514';
  end if;

  select m.vendor_advance_sequence, m.balance_after_minor
    into v_prev_seq, v_prev_balance
    from public.vendor_finance_shared_advance_movements m
   where m.partner_kind = v_partner_kind
     and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id
   order by m.vendor_advance_sequence desc
   limit 1;

  if not found then
    v_prev_seq := 0;
    v_prev_balance := 0;
  end if;

  v_next_seq := v_prev_seq + 1;
  v_after_balance := public.vendor_finance__internal_checked_add_minor(v_prev_balance, v_amount);
  v_doc_no := public.vendor_finance__internal_next_document_no(p_effective_date);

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
    v_partner_tax_type,
    v_partner_name,
    v_next_seq,
    'ADVANCE_FUNDED',
    v_amount,
    v_amount,
    v_prev_balance,
    v_after_balance,
    p_effective_date,
    v_reason,
    v_doc_no,
    null,
    null,
    null,
    null,
    null,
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
    'SHARED_ADVANCE_FUNDED',
    v_reason,
    pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'movement_id', v_inserted.movement_id,
      'document_no', v_inserted.document_no,
      'movement_type', v_inserted.movement_type,
      'tax_type_snapshot', v_inserted.tax_type_snapshot,
      'amount_minor', v_inserted.amount_minor::text,
      'balance_before_minor', v_inserted.balance_before_minor::text,
      'balance_delta_minor', v_inserted.balance_delta_minor::text,
      'balance_after_minor', v_inserted.balance_after_minor::text,
      'effective_date', v_inserted.effective_date::text
    ),
    p_idempotency_key
  );

  v_base_payload := pg_catalog.jsonb_build_object(
    'movement', public.vendor_finance__internal_shared_advance_movement_projection(v_inserted, v_auth),
    'shared_advance_balance_minor', v_inserted.balance_after_minor::text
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
    'FUND_SHARED_ADVANCE',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;
revoke all on function public.vendor_finance_fund_shared_advance(uuid, uuid, text, text, date, text, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_fund_shared_advance(uuid, uuid, text, text, date, text, uuid, text, text, text)
  to service_role;

create or replace function public.vendor_finance_record_vendor_refund(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_vendor_id text,
  p_amount_minor text,
  p_effective_date date,
  p_reason text,
  p_idempotency_key uuid,
  p_request_fingerprint text,
  p_partner_kind text default 'VENDOR',
  p_partner_id text default null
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
  v_partner_kind text := public.vendor_finance__internal_normalize_partner_kind(p_partner_kind, false);
  v_partner_id text := public.vendor_finance__internal_resolve_partner_id(p_partner_id, p_vendor_id);
  v_partner jsonb;
  v_partner_name text;
  v_partner_tax_type text;
  v_amount bigint;
  v_delta bigint;
  v_reason text;
  v_actor_name text;
  v_prev_seq bigint;
  v_prev_balance bigint;
  v_next_seq bigint;
  v_after_balance bigint;
  v_doc_no text;
  v_inserted public.vendor_finance_shared_advance_movements%rowtype;
  v_base_payload jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(
    p_auth_subject,
    p_app_user_id,
    'shared_advance_refund'
  );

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
    if v_existing_idem.action <> 'RECORD_VENDOR_REFUND'
       or v_existing_idem.request_fingerprint <> p_request_fingerprint then
      raise exception 'VENDOR_FINANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;
    return v_existing_idem.result_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if p_effective_date is null
     or pg_catalog.date_part('year', p_effective_date)::integer not between 1970 and 2999 then
    raise exception 'VENDOR_FINANCE_DATE_INVALID'
      using errcode = '22023';
  end if;

  perform public.vendor_finance__internal_assert_period_open(p_effective_date);

  v_amount := public.vendor_finance__internal_parse_positive_minor(p_amount_minor);
  v_reason := public.vendor_finance__internal_validate_reason(p_reason);

  -- Canonical DAG: [4]+[5] actor -> [6] partner
  v_auth := public.vendor_finance__internal_lock_actor_and_assert_authority(
    p_auth_subject,
    p_app_user_id,
    'shared_advance_refund',
    array[]::uuid[]
  );
  v_authority_source := v_auth->>'authority_source';
  v_actor_name := public.vendor_finance__internal_actor_display_name(p_app_user_id);

  v_partner := public.vendor_finance__internal_lock_partner(v_partner_kind, v_partner_id);
  v_partner_name := v_partner->>'display_name';
  v_partner_tax_type := v_partner->>'tax_type';

  select m.vendor_advance_sequence, m.balance_after_minor
    into v_prev_seq, v_prev_balance
    from public.vendor_finance_shared_advance_movements m
   where m.partner_kind = v_partner_kind
     and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id
   order by m.vendor_advance_sequence desc
   limit 1;

  if not found then
    v_prev_seq := 0;
    v_prev_balance := 0;
  end if;

  if v_amount > v_prev_balance then
    raise exception 'VENDOR_FINANCE_INSUFFICIENT_SHARED_ADVANCE'
      using errcode = '23514';
  end if;

  v_next_seq := v_prev_seq + 1;
  v_delta := -v_amount;
  v_after_balance := public.vendor_finance__internal_checked_add_minor(v_prev_balance, v_delta);
  v_doc_no := public.vendor_finance__internal_next_document_no(p_effective_date);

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
    v_partner_tax_type,
    v_partner_name,
    v_next_seq,
    'VENDOR_REFUND_RECORDED',
    v_amount,
    v_delta,
    v_prev_balance,
    v_after_balance,
    p_effective_date,
    v_reason,
    v_doc_no,
    null,
    null,
    null,
    null,
    null,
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
    'VENDOR_REFUND_RECORDED',
    v_reason,
    pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'movement_id', v_inserted.movement_id,
      'document_no', v_inserted.document_no,
      'movement_type', v_inserted.movement_type,
      'tax_type_snapshot', v_inserted.tax_type_snapshot,
      'amount_minor', v_inserted.amount_minor::text,
      'balance_before_minor', v_inserted.balance_before_minor::text,
      'balance_delta_minor', v_inserted.balance_delta_minor::text,
      'balance_after_minor', v_inserted.balance_after_minor::text,
      'effective_date', v_inserted.effective_date::text
    ),
    p_idempotency_key
  );

  v_base_payload := pg_catalog.jsonb_build_object(
    'movement', public.vendor_finance__internal_shared_advance_movement_projection(v_inserted, v_auth),
    'shared_advance_balance_minor', v_inserted.balance_after_minor::text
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
    'RECORD_VENDOR_REFUND',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;
revoke all on function public.vendor_finance_record_vendor_refund(uuid, uuid, text, text, date, text, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_record_vendor_refund(uuid, uuid, text, text, date, text, uuid, text, text, text)
  to service_role;

create or replace function public.vendor_finance_apply_shared_advance_offset(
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
  p_reference_document_no text default null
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

  perform public.vendor_finance__internal_assert_period_open(p_effective_date);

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
revoke all on function public.vendor_finance_apply_shared_advance_offset(uuid, uuid, text, text, text, text, date, text, uuid, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_apply_shared_advance_offset(uuid, uuid, text, text, text, text, date, text, uuid, text, text, text, text)
  to service_role;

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

  perform public.vendor_finance__internal_assert_period_open(v_effective_date);

  v_reason := public.vendor_finance__internal_validate_reason(p_reason);

  select e.*
    into v_orig
    from public.vendor_finance_entries e
   where e.entry_id = p_entry_id;

  if not found then
    raise exception 'VENDOR_FINANCE_ENTRY_NOT_FOUND'
      using errcode = 'P0002';
  end if;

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

create or replace function public.vendor_finance_reverse_shared_advance_movement(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_movement_id uuid,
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
  v_existing_idem public.vendor_finance_idempotency%rowtype;
  v_orig_mov public.vendor_finance_shared_advance_movements%rowtype;
  v_orig_entry public.vendor_finance_entries%rowtype;
  v_has_orig_entry boolean := false;
  v_partner_kind text;
  v_partner_id text;
  v_partner jsonb;
  v_partner_name text;
  v_effective_date date;
  v_reason text;
  v_actor_name text;
  v_existing_mov_rev uuid;
  v_existing_entry_rev uuid;
  v_mov_prev_seq bigint;
  v_mov_prev_balance bigint;
  v_mov_next_seq bigint;
  v_mov_delta bigint;
  v_mov_after_balance bigint;
  v_mov_doc_no text;
  v_inserted_mov public.vendor_finance_shared_advance_movements%rowtype;
  v_entry_prev_seq bigint;
  v_entry_prev_balance bigint;
  v_entry_next_seq bigint;
  v_entry_delta bigint;
  v_entry_after_balance bigint;
  v_entry_doc_no text;
  v_inserted_entry public.vendor_finance_entries%rowtype;
  v_base_payload jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'view');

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
    if v_existing_idem.action <> 'REVERSE_SHARED_ADVANCE_MOVEMENT'
       or v_existing_idem.request_fingerprint <> p_request_fingerprint then
      raise exception 'VENDOR_FINANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;
    return v_existing_idem.result_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if p_movement_id is null then
    raise exception 'VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_INVALID'
      using errcode = '22023';
  end if;

  v_effective_date := coalesce(p_effective_date, (v_auth->>'authorization_date')::date);
  if pg_catalog.date_part('year', v_effective_date)::integer not between 1970 and 2999 then
    raise exception 'VENDOR_FINANCE_DATE_INVALID'
      using errcode = '22023';
  end if;

  perform public.vendor_finance__internal_assert_period_open(v_effective_date);

  v_reason := public.vendor_finance__internal_validate_reason(p_reason);

  select m.*
    into v_orig_mov
    from public.vendor_finance_shared_advance_movements m
   where m.movement_id = p_movement_id;

  if not found then
    raise exception 'VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  if v_orig_mov.movement_type = 'REVERSAL' then
    raise exception 'VENDOR_FINANCE_CANNOT_REVERSE_REVERSAL'
      using errcode = '23514';
  end if;

  if v_effective_date < v_orig_mov.effective_date then
    raise exception 'VENDOR_FINANCE_REVERSAL_DATE_INVALID'
      using errcode = '22023';
  end if;

  v_partner_kind := v_orig_mov.partner_kind;
  v_partner_id := coalesce(v_orig_mov.vendor_id, v_orig_mov.collaborator_id);

  if v_orig_mov.movement_type in ('ADVANCE_FUNDED', 'VENDOR_REFUND_RECORDED') then
    v_auth := public.vendor_finance__internal_lock_actor_and_assert_authority(
      p_auth_subject,
      p_app_user_id,
      'shared_advance_fund',
      array[v_orig_mov.responsible_accountant_user_id]
    );
    v_authority_source := v_auth->>'authority_source';
    v_actor_name := public.vendor_finance__internal_actor_display_name(p_app_user_id);
    v_partner := public.vendor_finance__internal_lock_partner(v_partner_kind, v_partner_id);
    v_partner_name := v_partner->>'display_name';

    select m.*
      into v_orig_mov
      from public.vendor_finance_shared_advance_movements m
     where m.movement_id = p_movement_id;
  elsif v_orig_mov.movement_type = 'PROJECT_OFFSET_APPLIED' then
    perform public.vendor_finance__internal_lock_project(v_orig_mov.project_id);
    v_auth := public.vendor_finance__internal_lock_actor_and_assert_authority(
      p_auth_subject,
      p_app_user_id,
      'shared_advance_apply',
      array[
        v_orig_mov.responsible_accountant_user_id,
        (select e.responsible_accountant_user_id from public.vendor_finance_entries e where e.entry_id = v_orig_mov.project_entry_id)
      ]
    );
    v_authority_source := v_auth->>'authority_source';
    v_actor_name := public.vendor_finance__internal_actor_display_name(p_app_user_id);
    v_partner := public.vendor_finance__internal_lock_partner(v_partner_kind, v_partner_id);
    v_partner_name := v_partner->>'display_name';

    select m.*
      into v_orig_mov
      from public.vendor_finance_shared_advance_movements m
     where m.movement_id = p_movement_id;

    if not public.vendor_finance__internal_can_actor_write_subledger(
      v_auth,
      p_app_user_id,
      'record',
      'PROJECT_ACCOUNTANT',
      v_orig_mov.project_id,
      v_orig_mov.responsible_accountant_user_id
    ) then
      raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
        using errcode = '42501';
    end if;

    select e.*
      into v_orig_entry
      from public.vendor_finance_entries e
     where e.entry_id = v_orig_mov.project_entry_id;

    if not found then
      raise exception 'VENDOR_FINANCE_ENTRY_NOT_FOUND'
        using errcode = 'P0002';
    end if;

    if v_effective_date < v_orig_entry.effective_date then
      raise exception 'VENDOR_FINANCE_REVERSAL_DATE_INVALID'
        using errcode = '22023';
    end if;

    v_has_orig_entry := true;
  else
    raise exception 'VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_INVALID'
      using errcode = '22023';
  end if;

  select rm.movement_id
    into v_existing_mov_rev
    from public.vendor_finance_shared_advance_movements rm
   where rm.reverses_movement_id = v_orig_mov.movement_id;

  if found then
    raise exception 'VENDOR_FINANCE_MOVEMENT_ALREADY_REVERSED'
      using errcode = '23505';
  end if;

  if v_has_orig_entry then
    select re.entry_id
      into v_existing_entry_rev
      from public.vendor_finance_entries re
     where re.reverses_entry_id = v_orig_entry.entry_id;

    if found then
      raise exception 'VENDOR_FINANCE_MOVEMENT_ALREADY_REVERSED'
        using errcode = '23505';
    end if;
  end if;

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

  if v_mov_after_balance < 0 then
    raise exception 'VENDOR_FINANCE_INSUFFICIENT_SHARED_ADVANCE'
      using errcode = '23514';
  end if;

  if v_has_orig_entry then
    v_entry_delta := -v_orig_entry.balance_delta_minor;

    select e.vendor_sequence, e.balance_after_minor
      into v_entry_prev_seq, v_entry_prev_balance
      from public.vendor_finance_entries e
     where e.partner_kind = v_orig_entry.partner_kind
       and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
       and e.ledger_scope = v_orig_entry.ledger_scope
       and e.project_id is not distinct from v_orig_entry.project_id
       and e.responsible_accountant_user_id is not distinct from v_orig_entry.responsible_accountant_user_id
       and e.contract_type = v_orig_entry.contract_type
     order by e.vendor_sequence desc
     limit 1;

    v_entry_next_seq := coalesce(v_entry_prev_seq, 0) + 1;
    v_entry_after_balance := public.vendor_finance__internal_checked_add_minor(
      coalesce(v_entry_prev_balance, 0),
      v_entry_delta
    );
    v_entry_doc_no := public.vendor_finance__internal_next_document_no(v_effective_date);

    perform pg_catalog.set_config('vendor_finance.entry_write_marker', 'on', true);

    insert into public.vendor_finance_entries (
      partner_kind,
      vendor_id,
      collaborator_id,
      tax_type_snapshot,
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
      v_orig_entry.tax_type_snapshot,
      v_orig_entry.ledger_scope,
      v_orig_entry.project_id,
      v_orig_entry.project_display_name_snapshot,
      v_orig_entry.responsible_accountant_user_id,
      v_orig_entry.responsible_accountant_display_name_snapshot,
      v_orig_entry.contract_type,
      v_entry_next_seq,
      'REVERSAL',
      v_orig_entry.amount_minor,
      v_entry_delta,
      coalesce(v_entry_prev_balance, 0),
      v_entry_after_balance,
      v_effective_date,
      v_reason,
      v_entry_doc_no,
      v_partner_name,
      null,
      v_orig_entry.entry_id,
      p_app_user_id,
      v_actor_name,
      p_idempotency_key,
      p_request_fingerprint
    )
    returning * into v_inserted_entry;
  end if;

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
    case when v_has_orig_entry then v_inserted_entry.entry_id else null end,
    v_orig_mov.project_id,
    v_orig_mov.project_display_name_snapshot,
    v_orig_mov.responsible_accountant_user_id,
    v_orig_mov.responsible_accountant_display_name_snapshot,
    v_orig_mov.contract_type,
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

  if v_has_orig_entry then
    select e.*
      into v_orig_entry
      from public.vendor_finance_entries e
     where e.entry_id = v_orig_entry.entry_id;
  end if;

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
    v_orig_mov.project_id,
    case when v_has_orig_entry then v_inserted_entry.entry_id else null end,
    p_app_user_id,
    v_authority_source,
    'SHARED_ADVANCE_MOVEMENT_REVERSED',
    v_reason,
    pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'movement_id', v_inserted_mov.movement_id,
      'document_no', v_inserted_mov.document_no,
      'reverses_movement_id', v_orig_mov.movement_id,
      'reverses_document_no', v_orig_mov.document_no,
      'amount_minor', v_inserted_mov.amount_minor::text,
      'balance_before_minor', v_inserted_mov.balance_before_minor::text,
      'balance_delta_minor', v_inserted_mov.balance_delta_minor::text,
      'balance_after_minor', v_inserted_mov.balance_after_minor::text,
      'effective_date', v_inserted_mov.effective_date::text
    ),
    p_idempotency_key
  );

  v_base_payload := pg_catalog.jsonb_build_object(
    'reversal_movement', public.vendor_finance__internal_shared_advance_movement_projection(v_inserted_mov, v_auth),
    'reversed_movement', public.vendor_finance__internal_shared_advance_movement_projection(v_orig_mov, v_auth),
    'shared_advance_balance_minor', v_inserted_mov.balance_after_minor::text
  );

  if v_has_orig_entry then
    v_base_payload := v_base_payload || pg_catalog.jsonb_build_object(
      'reversal_entry', public.vendor_finance__internal_entry_projection(v_inserted_entry, v_auth),
      'reversed_entry', public.vendor_finance__internal_entry_projection(v_orig_entry, v_auth)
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
    'REVERSE_SHARED_ADVANCE_MOVEMENT',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;
revoke all on function public.vendor_finance_reverse_shared_advance_movement(uuid, uuid, uuid, date, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_reverse_shared_advance_movement(uuid, uuid, uuid, date, text, uuid, text)
  to service_role;

create or replace function public.vendor_finance_create_reconciliation(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_vendor_id text,
  p_project_id text,
  p_accountant_user_id uuid,
  p_contract_type text,
  p_as_of_date date,
  p_confirmed_balance_minor text,
  p_reason text,
  p_idempotency_key uuid,
  p_request_fingerprint text,
  p_partner_kind text default 'VENDOR',
  p_partner_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_today date;
  v_reconcile_scope text;
  v_authority_source text;
  v_existing_idem public.vendor_finance_idempotency%rowtype;
  v_project public.direct_entry_projects%rowtype;
  v_pa_candidate_id uuid := null;
  v_partner_kind text := public.vendor_finance__internal_normalize_partner_kind(p_partner_kind, false);
  v_partner_id text := public.vendor_finance__internal_resolve_partner_id(p_partner_id, p_vendor_id);
  v_partner jsonb;
  v_partner_active boolean;
  v_proj_acct jsonb;
  v_target_acct_id uuid;
  v_target_acct_name text;
  v_confirmed bigint;
  v_reason text;
  v_actor_name text;
  v_system_num numeric;
  v_system bigint;
  v_latest_seq bigint;
  v_diff bigint;
  v_inserted public.vendor_finance_reconciliations%rowtype;
  v_base_payload jsonb;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'reconcile');
  v_today := (v_auth->>'authorization_date')::date;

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
    if v_existing_idem.action <> 'CREATE_RECONCILIATION'
       or v_existing_idem.request_fingerprint <> p_request_fingerprint then
      raise exception 'VENDOR_FINANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;
    return v_existing_idem.result_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if p_contract_type is null or p_contract_type not in ('SEASONAL', 'OFFICIAL', 'UNCLASSIFIED') then
    raise exception 'VENDOR_FINANCE_CONTRACT_TYPE_INVALID'
      using errcode = '22023';
  end if;

  if p_as_of_date is null
     or pg_catalog.date_part('year', p_as_of_date)::integer not between 1970 and 2999 then
    raise exception 'VENDOR_FINANCE_DATE_INVALID'
      using errcode = '22023';
  end if;

  v_confirmed := public.vendor_finance__internal_parse_signed_minor(p_confirmed_balance_minor);
  v_reason := public.vendor_finance__internal_validate_reason(p_reason);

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
    'reconcile',
    array[v_pa_candidate_id, p_accountant_user_id]
  );
  v_today := (v_auth->>'authorization_date')::date;
  v_reconcile_scope := coalesce(v_auth->>'reconcile_scope', 'NONE');
  v_authority_source := v_auth->>'authority_source';
  v_actor_name := public.vendor_finance__internal_actor_display_name(p_app_user_id);

  v_partner := public.vendor_finance__internal_lock_partner(v_partner_kind, v_partner_id);
  v_partner_active := coalesce((v_partner->>'active')::boolean, false);

  v_proj_acct := public.vendor_finance__internal_resolve_active_project_accountant(v_project.project_id, v_today);

  if p_accountant_user_id is null then
    if not coalesce((v_proj_acct->>'has_assignment')::boolean, false) then
      if v_reconcile_scope = 'ASSIGNED_PROJECTS' then
        raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
          using errcode = '42501';
      end if;
      raise exception 'VENDOR_FINANCE_PROJECT_UNASSIGNED'
        using errcode = '40900';
    end if;

    v_target_acct_id := (v_proj_acct->>'accountant_user_id')::uuid;
    v_target_acct_name := v_proj_acct->>'accountant_display_name';
  else
    v_target_acct_id := p_accountant_user_id;
    if v_reconcile_scope = 'ASSIGNED_PROJECTS' and v_target_acct_id <> p_app_user_id then
      raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
        using errcode = '42501';
    end if;

    if not exists (
      select 1
        from public.vendor_finance_project_accountants pa
       where pa.project_id = v_project.project_id
         and pa.accountant_user_id = v_target_acct_id
      union all
      select 1
        from public.vendor_finance_entries e
       where e.partner_kind = v_partner_kind
         and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
         and e.ledger_scope = 'PROJECT_ACCOUNTANT'
         and e.project_id = v_project.project_id
         and e.responsible_accountant_user_id = v_target_acct_id
    ) then
      raise exception 'VENDOR_FINANCE_ACCOUNT_NOT_ELIGIBLE'
        using errcode = '42200';
    end if;

    v_target_acct_name := public.vendor_finance__internal_actor_display_name(v_target_acct_id);
  end if;

  if not public.vendor_finance__internal_can_actor_write_subledger(
    v_auth,
    p_app_user_id,
    'reconcile',
    'PROJECT_ACCOUNTANT',
    v_project.project_id,
    v_target_acct_id
  ) then
    raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  if v_reconcile_scope = 'ASSIGNED_PROJECTS'
     and not coalesce((v_proj_acct->>'accountant_active')::boolean, false) then
    raise exception 'VENDOR_FINANCE_PROJECT_ACCOUNTANT_INACTIVE'
      using errcode = '40900';
  end if;

  if not exists (
    select 1 from public.vendor_finance_entries e
     where e.partner_kind = v_partner_kind
       and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
       and e.ledger_scope = 'PROJECT_ACCOUNTANT'
       and e.project_id = v_project.project_id
       and e.responsible_accountant_user_id = v_target_acct_id
       and e.contract_type = p_contract_type
    union all
    select 1 from public.vendor_finance_reconciliations r
     where r.partner_kind = v_partner_kind
       and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
       and r.ledger_scope = 'PROJECT_ACCOUNTANT'
       and r.project_id = v_project.project_id
       and r.responsible_accountant_user_id = v_target_acct_id
       and r.contract_type = p_contract_type
    union all
    select 1 from public.vendor_finance_project_accountants pa
     where p_contract_type in ('SEASONAL', 'OFFICIAL')
       and v_partner_active = true
       and v_project.active = true
       and coalesce((v_proj_acct->>'has_assignment')::boolean, false)
       and coalesce((v_proj_acct->>'accountant_active')::boolean, false)
       and pa.project_id = v_project.project_id
       and pa.accountant_user_id = v_target_acct_id
       and pa.valid_from <= v_today
       and (pa.valid_to is null or pa.valid_to > v_today)
       and (pa.valid_to is null or pa.valid_to > pa.valid_from)
  ) then
    raise exception 'VENDOR_FINANCE_SUBLEDGER_NOT_FOUND' using errcode = 'P0002';
  end if;

  select coalesce(sum(e.balance_delta_minor::numeric) filter (where e.effective_date <= p_as_of_date), 0::numeric),
         coalesce(max(e.vendor_sequence), 0)::bigint
    into v_system_num, v_latest_seq
    from public.vendor_finance_entries e
   where e.partner_kind = v_partner_kind
     and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
     and e.ledger_scope = 'PROJECT_ACCOUNTANT'
     and e.project_id = v_project.project_id
     and e.responsible_accountant_user_id = v_target_acct_id
     and e.contract_type = p_contract_type;

  if v_system_num < (-9223372036854775808)::numeric
     or v_system_num > 9223372036854775807::numeric then
    raise exception 'VENDOR_FINANCE_AMOUNT_OVERFLOW'
      using errcode = '22003';
  end if;

  v_system := v_system_num::bigint;
  v_diff := public.vendor_finance__internal_checked_sub_minor(v_confirmed, v_system);

  insert into public.vendor_finance_reconciliations (
    partner_kind,
    vendor_id,
    collaborator_id,
    ledger_scope,
    project_id,
    project_display_name_snapshot,
    responsible_accountant_user_id,
    responsible_accountant_display_name_snapshot,
    contract_type,
    as_of_date,
    system_balance_minor,
    confirmed_balance_minor,
    difference_minor,
    ledger_sequence_at_reconciliation,
    reason,
    created_by_user_id,
    created_by_display_name_snapshot,
    idempotency_key,
    request_fingerprint
  ) values (
    v_partner_kind,
    case when v_partner_kind = 'VENDOR' then v_partner_id else null end,
    case when v_partner_kind = 'COLLABORATOR' then v_partner_id else null end,
    'PROJECT_ACCOUNTANT',
    v_project.project_id,
    v_project.display_name,
    v_target_acct_id,
    v_target_acct_name,
    p_contract_type,
    p_as_of_date,
    v_system,
    v_confirmed,
    v_diff,
    v_latest_seq,
    v_reason,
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
    reconciliation_id,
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
    v_inserted.reconciliation_id,
    p_app_user_id,
    v_authority_source,
    'RECONCILIATION_CREATED',
    v_reason,
    pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'project_id', v_inserted.project_id,
      'responsible_accountant_user_id', v_inserted.responsible_accountant_user_id,
      'contract_type', v_inserted.contract_type,
      'as_of_date', v_inserted.as_of_date::text,
      'system_balance_minor', v_inserted.system_balance_minor::text,
      'confirmed_balance_minor', v_inserted.confirmed_balance_minor::text,
      'difference_minor', v_inserted.difference_minor::text,
      'ledger_sequence_at_reconciliation', v_inserted.ledger_sequence_at_reconciliation
    ),
    p_idempotency_key
  );

  v_base_payload := pg_catalog.jsonb_build_object(
    'reconciliation', public.vendor_finance__internal_reconciliation_projection(v_inserted, v_auth)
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
    'CREATE_RECONCILIATION',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;
revoke all on function public.vendor_finance_create_reconciliation(uuid, uuid, text, text, uuid, text, date, text, text, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_create_reconciliation(uuid, uuid, text, text, uuid, text, date, text, text, uuid, text, text, text)
  to service_role;

create or replace function public.vendor_finance_classify_unclassified_subledger(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_vendor_id text,
  p_project_id text,
  p_accountant_user_id uuid,
  p_target_contract_type text,
  p_reason text,
  p_idempotency_key uuid,
  p_request_fingerprint text,
  p_partner_kind text default 'VENDOR',
  p_partner_id text default null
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
  v_proj_acct jsonb;
  v_target_acct_id uuid;
  v_target_acct_name text;
  v_reason text;
  v_actor_name text;
  v_entry_count integer;
  v_rec_count integer;
  v_closing_balance bigint;
  v_target_busy boolean;
  v_inserted public.vendor_finance_subledger_classifications%rowtype;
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

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('vfin_idem:' || p_app_user_id::text || ':' || p_idempotency_key::text, 0)
  );

  select i.*
    into v_existing_idem
    from public.vendor_finance_idempotency i
   where i.actor_user_id = p_app_user_id
     and i.idempotency_key = p_idempotency_key;

  if found then
    if v_existing_idem.action <> 'CLASSIFY_SUBLEDGER_CONTRACT_TYPE'
       or v_existing_idem.request_fingerprint <> p_request_fingerprint then
      raise exception 'VENDOR_FINANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;
    return v_existing_idem.result_payload || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if p_target_contract_type is null or p_target_contract_type not in ('SEASONAL', 'OFFICIAL') then
    raise exception 'VENDOR_FINANCE_CONTRACT_TYPE_INVALID'
      using errcode = '22023';
  end if;

  v_reason := public.vendor_finance__internal_validate_reason(p_reason);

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
    array[v_pa_candidate_id, p_accountant_user_id]
  );
  v_today := (v_auth->>'authorization_date')::date;
  v_record_scope := coalesce(v_auth->>'record_scope', 'NONE');
  v_authority_source := v_auth->>'authority_source';
  v_actor_name := public.vendor_finance__internal_actor_display_name(p_app_user_id);

  v_partner := public.vendor_finance__internal_lock_partner(v_partner_kind, v_partner_id);

  v_proj_acct := public.vendor_finance__internal_resolve_active_project_accountant(v_project.project_id, v_today);

  if p_accountant_user_id is null then
    if not coalesce((v_proj_acct->>'has_assignment')::boolean, false) then
      if v_record_scope = 'ASSIGNED_PROJECTS' then
        raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
          using errcode = '42501';
      end if;
      raise exception 'VENDOR_FINANCE_PROJECT_UNASSIGNED'
        using errcode = '40900';
    end if;
    v_target_acct_id := (v_proj_acct->>'accountant_user_id')::uuid;
  else
    v_target_acct_id := p_accountant_user_id;
    if v_record_scope = 'ASSIGNED_PROJECTS' and v_target_acct_id <> p_app_user_id then
      raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
        using errcode = '42501';
    end if;
  end if;

  if not public.vendor_finance__internal_can_actor_write_subledger(
    v_auth,
    p_app_user_id,
    'record',
    'PROJECT_ACCOUNTANT',
    v_project.project_id,
    v_target_acct_id
  ) then
    raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  if v_record_scope = 'ASSIGNED_PROJECTS'
     and not coalesce((v_proj_acct->>'accountant_active')::boolean, false) then
    raise exception 'VENDOR_FINANCE_PROJECT_ACCOUNTANT_INACTIVE'
      using errcode = '40900';
  end if;

  if exists (
    select 1
      from public.vendor_finance_subledger_classifications c
     where c.partner_kind = v_partner_kind
       and coalesce(c.vendor_id, c.collaborator_id) = v_partner_id
       and c.project_id = v_project.project_id
       and c.responsible_accountant_user_id = v_target_acct_id
  ) then
    raise exception 'VENDOR_FINANCE_CONTRACT_TYPE_ALREADY_CLASSIFIED'
      using errcode = '23505';
  end if;

  select count(*)::integer
    into v_entry_count
    from public.vendor_finance_entries e
   where e.partner_kind = v_partner_kind
     and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
     and e.ledger_scope = 'PROJECT_ACCOUNTANT'
     and e.project_id = v_project.project_id
     and e.responsible_accountant_user_id = v_target_acct_id
     and e.contract_type = 'UNCLASSIFIED';

  if coalesce(v_entry_count, 0) = 0 then
    raise exception 'VENDOR_FINANCE_SUBLEDGER_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  select count(*)::integer
    into v_rec_count
    from public.vendor_finance_reconciliations r
   where r.partner_kind = v_partner_kind
     and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
     and r.ledger_scope = 'PROJECT_ACCOUNTANT'
     and r.project_id = v_project.project_id
     and r.responsible_accountant_user_id = v_target_acct_id
     and r.contract_type = 'UNCLASSIFIED';

  select e.balance_after_minor
    into v_closing_balance
    from public.vendor_finance_entries e
   where e.partner_kind = v_partner_kind
     and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
     and e.ledger_scope = 'PROJECT_ACCOUNTANT'
     and e.project_id = v_project.project_id
     and e.responsible_accountant_user_id = v_target_acct_id
     and e.contract_type = 'UNCLASSIFIED'
   order by e.vendor_sequence desc
   limit 1;

  select exists (
           select 1
             from public.vendor_finance_entries e
            where e.partner_kind = v_partner_kind
              and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
              and e.ledger_scope = 'PROJECT_ACCOUNTANT'
              and e.project_id = v_project.project_id
              and e.responsible_accountant_user_id = v_target_acct_id
              and e.contract_type = p_target_contract_type
           union all
           select 1
             from public.vendor_finance_reconciliations r
            where r.partner_kind = v_partner_kind
              and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
              and r.ledger_scope = 'PROJECT_ACCOUNTANT'
              and r.project_id = v_project.project_id
              and r.responsible_accountant_user_id = v_target_acct_id
              and r.contract_type = p_target_contract_type
         )
    into v_target_busy;

  if v_target_busy then
    raise exception 'VENDOR_FINANCE_CONTRACT_TYPE_TARGET_NOT_EMPTY'
      using errcode = '23505';
  end if;

  v_target_acct_name := public.vendor_finance__internal_actor_display_name(v_target_acct_id);

  perform pg_catalog.set_config('vendor_finance.classify_write_marker', 'on', true);

  update public.vendor_finance_entries e
     set contract_type = p_target_contract_type
   where e.partner_kind = v_partner_kind
     and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
     and e.ledger_scope = 'PROJECT_ACCOUNTANT'
     and e.project_id = v_project.project_id
     and e.responsible_accountant_user_id = v_target_acct_id
     and e.contract_type = 'UNCLASSIFIED';

  update public.vendor_finance_reconciliations r
     set contract_type = p_target_contract_type
   where r.partner_kind = v_partner_kind
     and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
     and r.ledger_scope = 'PROJECT_ACCOUNTANT'
     and r.project_id = v_project.project_id
     and r.responsible_accountant_user_id = v_target_acct_id
     and r.contract_type = 'UNCLASSIFIED';

  update public.vendor_finance_opening_batches b
     set contract_type = p_target_contract_type
   where b.ledger_scope = 'PROJECT_ACCOUNTANT'
     and b.project_id = v_project.project_id
     and b.responsible_accountant_user_id = v_target_acct_id
     and b.contract_type = 'UNCLASSIFIED'
     and exists (
       select 1
         from public.vendor_finance_entries e
        where e.opening_batch_id = b.batch_id
          and e.partner_kind = v_partner_kind
          and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
          and e.contract_type = p_target_contract_type
     )
     and not exists (
       select 1
         from public.vendor_finance_entries e2
        where e2.opening_batch_id = b.batch_id
          and e2.contract_type <> p_target_contract_type
     );

  insert into public.vendor_finance_subledger_classifications (
    partner_kind,
    vendor_id,
    collaborator_id,
    project_id,
    responsible_accountant_user_id,
    source_contract_type,
    target_contract_type,
    classified_entry_count,
    classified_reconciliation_count,
    closing_balance_minor,
    reason,
    classified_by_user_id,
    classified_by_display_name_snapshot,
    idempotency_key,
    request_fingerprint
  ) values (
    v_partner_kind,
    case when v_partner_kind = 'VENDOR' then v_partner_id else null end,
    case when v_partner_kind = 'COLLABORATOR' then v_partner_id else null end,
    v_project.project_id,
    v_target_acct_id,
    'UNCLASSIFIED',
    p_target_contract_type,
    v_entry_count,
    coalesce(v_rec_count, 0),
    coalesce(v_closing_balance, 0),
    v_reason,
    p_app_user_id,
    v_actor_name,
    p_idempotency_key,
    p_request_fingerprint
  )
  returning * into v_inserted;

  perform pg_catalog.set_config('vendor_finance.classify_write_marker', '', true);

  insert into public.vendor_finance_audit_events (
    partner_kind,
    vendor_id,
    collaborator_id,
    project_id,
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
    p_app_user_id,
    v_authority_source,
    'SUBLEDGER_CONTRACT_TYPE_CLASSIFIED',
    v_reason,
    pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'classification_id', v_inserted.classification_id,
      'project_id', v_inserted.project_id,
      'responsible_accountant_user_id', v_inserted.responsible_accountant_user_id,
      'source_contract_type', v_inserted.source_contract_type,
      'target_contract_type', v_inserted.target_contract_type,
      'classified_entry_count', v_inserted.classified_entry_count,
      'classified_reconciliation_count', v_inserted.classified_reconciliation_count,
      'closing_balance_minor', v_inserted.closing_balance_minor::text
    ),
    p_idempotency_key
  );

  v_base_payload := pg_catalog.jsonb_build_object(
    'classification', pg_catalog.jsonb_build_object(
      'classification_id', v_inserted.classification_id,
      'partner_kind', v_inserted.partner_kind,
      'partner_id', v_partner_id,
      'vendor_id', v_partner_id,
      'project_id', v_inserted.project_id,
      'project_display_name_snapshot', v_project.display_name,
      'accountant_ref', v_inserted.responsible_accountant_user_id,
      'responsible_accountant_display_name', v_target_acct_name,
      'source_contract_type', v_inserted.source_contract_type,
      'target_contract_type', v_inserted.target_contract_type,
      'classified_entry_count', v_inserted.classified_entry_count,
      'classified_reconciliation_count', v_inserted.classified_reconciliation_count,
      'closing_balance_minor', v_inserted.closing_balance_minor::text,
      'reason', v_inserted.reason,
      'classified_by_display_name', v_inserted.classified_by_display_name_snapshot,
      'classified_at', pg_catalog.to_jsonb(v_inserted.classified_at)
    )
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
    'CLASSIFY_SUBLEDGER_CONTRACT_TYPE',
    p_request_fingerprint,
    v_base_payload
  );

  return v_base_payload || pg_catalog.jsonb_build_object('replayed', false);
end;
$function$;
revoke all on function public.vendor_finance_classify_unclassified_subledger(uuid, uuid, text, text, uuid, text, text, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_classify_unclassified_subledger(uuid, uuid, text, text, uuid, text, text, uuid, text, text, text)
  to service_role;

-- Update evidence RPCs to support COLLABORATOR as well as VENDOR
create or replace function public.vendor_finance_reserve_evidence(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_target_kind text,
  p_target_id uuid,
  p_mime_type text,
  p_size_bytes integer,
  p_checksum_sha256 text,
  p_ttl_seconds integer,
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
  v_replayed_ev public.vendor_finance_evidence%rowtype;
  v_entry public.vendor_finance_entries%rowtype;
  v_rec public.vendor_finance_reconciliations%rowtype;
  v_partner_kind text;
  v_partner_id text;
  v_project_id text := null;
  v_ledger_scope text;
  v_acct_id uuid := null;
  v_entry_id uuid := null;
  v_reconciliation_id uuid := null;
  v_target_segment text;
  v_write_mode text;
  v_ready_exists boolean;
  v_superseded_keys text[] := array[]::text[];
  v_evidence_id uuid;
  v_storage_key text;
  v_now timestamptz := now();
  v_expires_at timestamptz;
  v_inserted public.vendor_finance_evidence%rowtype;
  v_base_payload jsonb;
begin
  v_write_mode := case when p_target_kind = 'RECONCILIATION' then 'reconcile' else 'record' end;
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, v_write_mode);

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
    if v_existing_idem.action <> 'RESERVE_EVIDENCE'
       or v_existing_idem.request_fingerprint <> p_request_fingerprint then
      raise exception 'VENDOR_FINANCE_IDEMPOTENCY_CONFLICT'
        using errcode = '23505';
    end if;

    select ev.*
      into v_replayed_ev
      from public.vendor_finance_evidence ev
     where ev.evidence_id = (v_existing_idem.result_payload->'reservation'->>'evidence_id')::uuid;

    if not found or v_replayed_ev.status <> 'RESERVED' or v_replayed_ev.expires_at <= v_now then
      if found and v_replayed_ev.status = 'READY' then
        raise exception 'VENDOR_FINANCE_EVIDENCE_ALREADY_ATTACHED'
          using errcode = '23505';
      end if;
      raise exception 'VENDOR_FINANCE_EVIDENCE_RESERVATION_EXPIRED'
        using errcode = '40900';
    end if;

    return pg_catalog.jsonb_build_object(
      'reservation', v_existing_idem.result_payload->'reservation',
      'superseded_storage_keys', '[]'::jsonb,
      'replayed', true
    );
  end if;

  if p_target_kind is null or p_target_kind not in ('ENTRY', 'RECONCILIATION')
     or p_target_id is null then
    raise exception 'VENDOR_FINANCE_EVIDENCE_TARGET_INVALID'
      using errcode = '22023';
  end if;

  if p_mime_type is null or p_mime_type not in ('image/jpeg', 'image/png') then
    raise exception 'VENDOR_FINANCE_EVIDENCE_MIME_INVALID'
      using errcode = '22023';
  end if;

  if p_size_bytes is null or p_size_bytes < 1 or p_size_bytes > 10485760 then
    raise exception 'VENDOR_FINANCE_EVIDENCE_SIZE_INVALID'
      using errcode = '22023';
  end if;

  if p_checksum_sha256 is null or p_checksum_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'VENDOR_FINANCE_EVIDENCE_CHECKSUM_INVALID'
      using errcode = '22023';
  end if;

  if p_ttl_seconds is null or p_ttl_seconds < 1 or p_ttl_seconds > 900 then
    raise exception 'VENDOR_FINANCE_EVIDENCE_TTL_INVALID'
      using errcode = '22023';
  end if;

  if p_target_kind = 'ENTRY' then
    select e.*
      into v_entry
      from public.vendor_finance_entries e
     where e.entry_id = p_target_id;

    if not found then
      raise exception 'VENDOR_FINANCE_ENTRY_NOT_FOUND'
        using errcode = 'P0002';
    end if;

    v_partner_kind := v_entry.partner_kind;
    v_partner_id := coalesce(v_entry.vendor_id, v_entry.collaborator_id);
    v_project_id := v_entry.project_id;
    v_ledger_scope := v_entry.ledger_scope;
    v_acct_id := v_entry.responsible_accountant_user_id;
    v_entry_id := v_entry.entry_id;
    v_target_segment := 'entry';
  else
    select r.*
      into v_rec
      from public.vendor_finance_reconciliations r
     where r.reconciliation_id = p_target_id;

    if not found then
      raise exception 'VENDOR_FINANCE_RECONCILIATION_NOT_FOUND'
        using errcode = 'P0002';
    end if;

    v_partner_kind := v_rec.partner_kind;
    v_partner_id := coalesce(v_rec.vendor_id, v_rec.collaborator_id);
    v_project_id := v_rec.project_id;
    v_ledger_scope := v_rec.ledger_scope;
    v_acct_id := v_rec.responsible_accountant_user_id;
    v_reconciliation_id := v_rec.reconciliation_id;
    v_target_segment := 'reconciliation';
  end if;

  if v_project_id is not null then
    perform public.vendor_finance__internal_lock_project(v_project_id);
  end if;

  v_auth := public.vendor_finance__internal_lock_actor_and_assert_authority(
    p_auth_subject,
    p_app_user_id,
    v_write_mode,
    array[]::uuid[]
  );
  v_authority_source := v_auth->>'authority_source';

  if not public.vendor_finance__internal_can_actor_write_subledger(
    v_auth, p_app_user_id, v_write_mode, v_ledger_scope, v_project_id, v_acct_id
  ) then
    raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  perform public.vendor_finance__internal_lock_partner(v_partner_kind, v_partner_id);

  if v_entry_id is not null then
    select exists (
             select 1
               from public.vendor_finance_evidence ev
              where ev.entry_id = v_entry_id
                and ev.status = 'READY'
           )
      into v_ready_exists;
  else
    select exists (
             select 1
               from public.vendor_finance_evidence ev
              where ev.reconciliation_id = v_reconciliation_id
                and ev.status = 'READY'
           )
      into v_ready_exists;
  end if;

  if v_ready_exists then
    raise exception 'VENDOR_FINANCE_EVIDENCE_ALREADY_ATTACHED'
      using errcode = '23505';
  end if;

  perform pg_catalog.set_config('vendor_finance.evidence_transition', 'on', true);

  if v_entry_id is not null then
    with superseded as (
      update public.vendor_finance_evidence ev
         set status = 'EXPIRED',
             cleanup_after = v_now,
             failure_code = 'SUPERSEDED_BY_RETRY'
       where ev.entry_id = v_entry_id
         and ev.status = 'RESERVED'
      returning ev.storage_key
    )
    select coalesce(pg_catalog.array_agg(s.storage_key), array[]::text[])
      into v_superseded_keys
      from superseded s;
  else
    with superseded as (
      update public.vendor_finance_evidence ev
         set status = 'EXPIRED',
             cleanup_after = v_now,
             failure_code = 'SUPERSEDED_BY_RETRY'
       where ev.reconciliation_id = v_reconciliation_id
         and ev.status = 'RESERVED'
      returning ev.storage_key
    )
    select coalesce(pg_catalog.array_agg(s.storage_key), array[]::text[])
      into v_superseded_keys
      from superseded s;
  end if;

  v_evidence_id := gen_random_uuid();
  v_storage_key := 'vfin-01/' || v_target_segment || '/' || p_target_id::text || '/' || v_evidence_id::text;
  v_expires_at := v_now + pg_catalog.make_interval(secs => p_ttl_seconds);

  insert into public.vendor_finance_evidence (
    evidence_id,
    entry_id,
    reconciliation_id,
    status,
    storage_key,
    mime_type,
    size_bytes,
    checksum_sha256,
    reserved_by_user_id,
    reserved_at,
    expires_at,
    idempotency_key,
    request_fingerprint
  ) values (
    v_evidence_id,
    v_entry_id,
    v_reconciliation_id,
    'RESERVED',
    v_storage_key,
    p_mime_type,
    p_size_bytes,
    p_checksum_sha256,
    p_app_user_id,
    v_now,
    v_expires_at,
    p_idempotency_key,
    p_request_fingerprint
  )
  returning * into v_inserted;

  insert into public.vendor_finance_audit_events (
    partner_kind,
    vendor_id,
    collaborator_id,
    project_id,
    entry_id,
    reconciliation_id,
    evidence_id,
    actor_user_id,
    authority_source,
    action,
    metadata,
    idempotency_key
  ) values (
    v_partner_kind,
    case when v_partner_kind = 'VENDOR' then v_partner_id else null end,
    case when v_partner_kind = 'COLLABORATOR' then v_partner_id else null end,
    v_project_id,
    v_entry_id,
    v_reconciliation_id,
    v_inserted.evidence_id,
    p_app_user_id,
    v_authority_source,
    'EVIDENCE_RESERVED',
    pg_catalog.jsonb_build_object(
      'target_kind', p_target_kind,
      'target_id', p_target_id,
      'storage_key', v_inserted.storage_key,
      'mime_type', v_inserted.mime_type,
      'size_bytes', v_inserted.size_bytes
    ),
    p_idempotency_key
  );

  v_base_payload := pg_catalog.jsonb_build_object(
    'reservation', pg_catalog.jsonb_build_object(
      'evidence_id', v_inserted.evidence_id,
      'target_kind', p_target_kind,
      'target_id', p_target_id,
      'status', v_inserted.status,
      'storage_key', v_inserted.storage_key,
      'mime_type', v_inserted.mime_type,
      'size_bytes', v_inserted.size_bytes,
      'checksum_sha256', v_inserted.checksum_sha256,
      'expires_at', pg_catalog.to_jsonb(v_inserted.expires_at)
    )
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
    'RESERVE_EVIDENCE',
    p_request_fingerprint,
    v_base_payload
  );

  return pg_catalog.jsonb_build_object(
    'reservation', v_base_payload->'reservation',
    'superseded_storage_keys', pg_catalog.to_jsonb(coalesce(v_superseded_keys, array[]::text[])),
    'replayed', false
  );
end;
$function$;
revoke all on function public.vendor_finance_reserve_evidence(uuid, uuid, text, uuid, text, integer, text, integer, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_reserve_evidence(uuid, uuid, text, uuid, text, integer, text, integer, uuid, text)
  to service_role;

create or replace function public.vendor_finance_complete_evidence(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_evidence_id uuid,
  p_outcome text,
  p_failure_code text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_authority_source text;
  v_ev public.vendor_finance_evidence%rowtype;
  v_entry public.vendor_finance_entries%rowtype;
  v_rec public.vendor_finance_reconciliations%rowtype;
  v_partner_kind text;
  v_partner_id text;
  v_project_id text := null;
  v_ledger_scope text;
  v_acct_id uuid := null;
  v_write_mode text;
  v_now timestamptz := now();
  v_updated public.vendor_finance_evidence%rowtype;
  v_target_kind text;
  v_target_id uuid;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'view');

  if not coalesce((v_auth->>'can_record')::boolean, false)
     and not coalesce((v_auth->>'can_reconcile')::boolean, false) then
    raise exception 'VENDOR_FINANCE_RECORD_DENIED'
      using errcode = '42501';
  end if;

  if p_evidence_id is null
     or p_outcome is null
     or p_outcome not in ('INFO', 'READY', 'FAILED', 'EXPIRED') then
    raise exception 'VENDOR_FINANCE_EVIDENCE_INVALID'
      using errcode = '22023';
  end if;

  select ev.*
    into v_ev
    from public.vendor_finance_evidence ev
   where ev.evidence_id = p_evidence_id;

  if not found then
    raise exception 'VENDOR_FINANCE_EVIDENCE_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  if v_ev.entry_id is not null then
    select e.* into v_entry
      from public.vendor_finance_entries e
     where e.entry_id = v_ev.entry_id;

    v_partner_kind := v_entry.partner_kind;
    v_partner_id := coalesce(v_entry.vendor_id, v_entry.collaborator_id);
    v_project_id := v_entry.project_id;
    v_ledger_scope := v_entry.ledger_scope;
    v_acct_id := v_entry.responsible_accountant_user_id;
    v_write_mode := 'record';
    v_target_kind := 'ENTRY';
    v_target_id := v_ev.entry_id;
  else
    select r.* into v_rec
      from public.vendor_finance_reconciliations r
     where r.reconciliation_id = v_ev.reconciliation_id;

    v_partner_kind := v_rec.partner_kind;
    v_partner_id := coalesce(v_rec.vendor_id, v_rec.collaborator_id);
    v_project_id := v_rec.project_id;
    v_ledger_scope := v_rec.ledger_scope;
    v_acct_id := v_rec.responsible_accountant_user_id;
    v_write_mode := 'reconcile';
    v_target_kind := 'RECONCILIATION';
    v_target_id := v_ev.reconciliation_id;
  end if;

  if v_project_id is not null then
    perform public.vendor_finance__internal_lock_project(v_project_id);
  end if;

  v_auth := public.vendor_finance__internal_lock_actor_and_assert_authority(
    p_auth_subject,
    p_app_user_id,
    v_write_mode,
    array[]::uuid[]
  );
  v_authority_source := v_auth->>'authority_source';

  if not public.vendor_finance__internal_can_actor_write_subledger(
    v_auth, p_app_user_id, v_write_mode, v_ledger_scope, v_project_id, v_acct_id
  ) then
    raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  perform public.vendor_finance__internal_lock_partner(v_partner_kind, v_partner_id);

  select ev.* into v_ev
    from public.vendor_finance_evidence ev
   where ev.evidence_id = p_evidence_id;

  if p_outcome = 'INFO' then
    if v_ev.status = 'RESERVED' and v_ev.expires_at <= v_now then
      perform pg_catalog.set_config('vendor_finance.evidence_transition', 'on', true);

      update public.vendor_finance_evidence ev
         set status = 'EXPIRED',
             cleanup_after = v_now,
             failure_code = 'RESERVATION_TTL_EXPIRED'
       where ev.evidence_id = v_ev.evidence_id
      returning * into v_ev;

      insert into public.vendor_finance_audit_events (
        partner_kind,
        vendor_id,
        collaborator_id,
        project_id,
        entry_id,
        reconciliation_id,
        evidence_id,
        actor_user_id,
        authority_source,
        action,
        metadata
      ) values (
        v_partner_kind,
        case when v_partner_kind = 'VENDOR' then v_partner_id else null end,
        case when v_partner_kind = 'COLLABORATOR' then v_partner_id else null end,
        v_project_id,
        v_ev.entry_id,
        v_ev.reconciliation_id,
        v_ev.evidence_id,
        p_app_user_id,
        v_authority_source,
        'EVIDENCE_EXPIRED',
        pg_catalog.jsonb_build_object(
          'failure_code', v_ev.failure_code
        )
      );
    end if;

    return pg_catalog.jsonb_build_object(
      'evidence_id', v_ev.evidence_id,
      'target_kind', v_target_kind,
      'target_id', v_target_id,
      'status', v_ev.status,
      'storage_key', v_ev.storage_key,
      'mime_type', v_ev.mime_type,
      'size_bytes', v_ev.size_bytes,
      'checksum_sha256', v_ev.checksum_sha256,
      'expires_at', pg_catalog.to_jsonb(v_ev.expires_at),
      'finalized_at', pg_catalog.to_jsonb(v_ev.finalized_at),
      'is_expired', (v_ev.status = 'EXPIRED')
    );
  end if;

  if v_ev.status = 'READY' then
    if p_outcome = 'READY' then
      return pg_catalog.jsonb_build_object(
        'evidence', pg_catalog.jsonb_build_object(
          'evidence_id', v_ev.evidence_id,
          'target_kind', v_target_kind,
          'target_id', v_target_id,
          'status', v_ev.status,
          'mime_type', v_ev.mime_type,
          'size_bytes', v_ev.size_bytes,
          'checksum_sha256', v_ev.checksum_sha256,
          'finalized_at', pg_catalog.to_jsonb(v_ev.finalized_at)
        ),
        'replayed', true
      );
    end if;
    raise exception 'VENDOR_FINANCE_EVIDENCE_ALREADY_ATTACHED'
      using errcode = '23505';
  end if;

  if p_outcome = 'EXPIRED' then
    if v_ev.status in ('EXPIRED', 'FAILED') then
      return pg_catalog.jsonb_build_object(
        'evidence_id', v_ev.evidence_id,
        'status', v_ev.status,
        'storage_key', v_ev.storage_key
      );
    end if;

    perform pg_catalog.set_config('vendor_finance.evidence_transition', 'on', true);

    update public.vendor_finance_evidence ev
       set status = 'EXPIRED',
           cleanup_after = v_now,
           failure_code = coalesce(nullif(pg_catalog.btrim(p_failure_code), ''), 'RESERVATION_TTL_EXPIRED')
     where ev.evidence_id = v_ev.evidence_id
    returning * into v_updated;

    insert into public.vendor_finance_audit_events (
      partner_kind,
      vendor_id,
      collaborator_id,
      project_id,
      entry_id,
      reconciliation_id,
      evidence_id,
      actor_user_id,
      authority_source,
      action,
      metadata
    ) values (
      v_partner_kind,
      case when v_partner_kind = 'VENDOR' then v_partner_id else null end,
      case when v_partner_kind = 'COLLABORATOR' then v_partner_id else null end,
      v_project_id,
      v_updated.entry_id,
      v_updated.reconciliation_id,
      v_updated.evidence_id,
      p_app_user_id,
      v_authority_source,
      'EVIDENCE_EXPIRED',
      pg_catalog.jsonb_build_object(
        'failure_code', v_updated.failure_code
      )
    );

    return pg_catalog.jsonb_build_object(
      'evidence_id', v_updated.evidence_id,
      'status', v_updated.status,
      'storage_key', v_updated.storage_key
    );
  end if;

  if p_outcome = 'FAILED' then
    if v_ev.status in ('FAILED', 'EXPIRED') then
      return pg_catalog.jsonb_build_object(
        'evidence_id', v_ev.evidence_id,
        'status', v_ev.status,
        'storage_key', v_ev.storage_key
      );
    end if;

    perform pg_catalog.set_config('vendor_finance.evidence_transition', 'on', true);

    update public.vendor_finance_evidence ev
       set status = 'FAILED',
           cleanup_after = v_now,
           failure_code = coalesce(nullif(pg_catalog.btrim(p_failure_code), ''), 'EVIDENCE_VERIFICATION_FAILED')
     where ev.evidence_id = v_ev.evidence_id
    returning * into v_updated;

    insert into public.vendor_finance_audit_events (
      partner_kind,
      vendor_id,
      collaborator_id,
      project_id,
      entry_id,
      reconciliation_id,
      evidence_id,
      actor_user_id,
      authority_source,
      action,
      metadata
    ) values (
      v_partner_kind,
      case when v_partner_kind = 'VENDOR' then v_partner_id else null end,
      case when v_partner_kind = 'COLLABORATOR' then v_partner_id else null end,
      v_project_id,
      v_updated.entry_id,
      v_updated.reconciliation_id,
      v_updated.evidence_id,
      p_app_user_id,
      v_authority_source,
      'EVIDENCE_FAILED',
      pg_catalog.jsonb_build_object(
        'failure_code', v_updated.failure_code
      )
    );

    return pg_catalog.jsonb_build_object(
      'evidence_id', v_updated.evidence_id,
      'status', v_updated.status,
      'storage_key', v_updated.storage_key
    );
  end if;

  -- READY
  if v_ev.status <> 'RESERVED' then
    raise exception 'VENDOR_FINANCE_EVIDENCE_RESERVATION_EXPIRED'
      using errcode = '40900';
  end if;

  if v_ev.expires_at <= v_now then
    perform pg_catalog.set_config('vendor_finance.evidence_transition', 'on', true);

    update public.vendor_finance_evidence ev
       set status = 'EXPIRED',
           cleanup_after = v_now,
           failure_code = 'RESERVATION_TTL_EXPIRED'
     where ev.evidence_id = v_ev.evidence_id
    returning * into v_updated;

    insert into public.vendor_finance_audit_events (
      partner_kind,
      vendor_id,
      collaborator_id,
      project_id,
      entry_id,
      reconciliation_id,
      evidence_id,
      actor_user_id,
      authority_source,
      action,
      metadata
    ) values (
      v_partner_kind,
      case when v_partner_kind = 'VENDOR' then v_partner_id else null end,
      case when v_partner_kind = 'COLLABORATOR' then v_partner_id else null end,
      v_project_id,
      v_updated.entry_id,
      v_updated.reconciliation_id,
      v_updated.evidence_id,
      p_app_user_id,
      v_authority_source,
      'EVIDENCE_EXPIRED',
      pg_catalog.jsonb_build_object(
        'failure_code', v_updated.failure_code
      )
    );

    raise exception 'VENDOR_FINANCE_EVIDENCE_RESERVATION_EXPIRED'
      using errcode = '40900';
  end if;

  perform pg_catalog.set_config('vendor_finance.evidence_transition', 'on', true);

  update public.vendor_finance_evidence ev
     set status = 'READY',
         finalized_at = v_now,
         cleanup_after = null,
         failure_code = null
   where ev.evidence_id = v_ev.evidence_id
  returning * into v_updated;

  insert into public.vendor_finance_audit_events (
    partner_kind,
    vendor_id,
    collaborator_id,
    project_id,
    entry_id,
    reconciliation_id,
    evidence_id,
    actor_user_id,
    authority_source,
    action,
    metadata
  ) values (
    v_partner_kind,
    case when v_partner_kind = 'VENDOR' then v_partner_id else null end,
    case when v_partner_kind = 'COLLABORATOR' then v_partner_id else null end,
    v_project_id,
    v_updated.entry_id,
    v_updated.reconciliation_id,
    v_updated.evidence_id,
    p_app_user_id,
    v_authority_source,
    'EVIDENCE_FINALIZED',
    pg_catalog.jsonb_build_object(
      'target_kind', v_target_kind,
      'target_id', v_target_id,
      'storage_key', v_updated.storage_key
    )
  );

  return pg_catalog.jsonb_build_object(
    'evidence', pg_catalog.jsonb_build_object(
      'evidence_id', v_updated.evidence_id,
      'target_kind', v_target_kind,
      'target_id', v_target_id,
      'status', v_updated.status,
      'mime_type', v_updated.mime_type,
      'size_bytes', v_updated.size_bytes,
      'checksum_sha256', v_updated.checksum_sha256,
      'finalized_at', pg_catalog.to_jsonb(v_updated.finalized_at)
    ),
    'replayed', false
  );
end;
$function$;
revoke all on function public.vendor_finance_complete_evidence(uuid, uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_complete_evidence(uuid, uuid, uuid, text, text)
  to service_role;

create or replace function public.vendor_finance_mark_evidence_cleaned(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_evidence_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_ev public.vendor_finance_evidence%rowtype;
  v_entry public.vendor_finance_entries%rowtype;
  v_rec public.vendor_finance_reconciliations%rowtype;
  v_partner_kind text;
  v_partner_id text;
  v_project_id text := null;
  v_ledger_scope text;
  v_acct_id uuid := null;
  v_write_mode text;
begin
  v_auth := public.vendor_finance__internal_assert_authority(p_auth_subject, p_app_user_id, 'view');

  if not coalesce((v_auth->>'can_record')::boolean, false)
     and not coalesce((v_auth->>'can_reconcile')::boolean, false) then
    raise exception 'VENDOR_FINANCE_RECORD_DENIED'
      using errcode = '42501';
  end if;

  if p_evidence_id is null then
    raise exception 'VENDOR_FINANCE_EVIDENCE_INVALID'
      using errcode = '22023';
  end if;

  select ev.*
    into v_ev
    from public.vendor_finance_evidence ev
   where ev.evidence_id = p_evidence_id;

  if not found then
    raise exception 'VENDOR_FINANCE_EVIDENCE_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  if v_ev.entry_id is not null then
    select e.* into v_entry
      from public.vendor_finance_entries e
     where e.entry_id = v_ev.entry_id;

    v_partner_kind := v_entry.partner_kind;
    v_partner_id := coalesce(v_entry.vendor_id, v_entry.collaborator_id);
    v_project_id := v_entry.project_id;
    v_ledger_scope := v_entry.ledger_scope;
    v_acct_id := v_entry.responsible_accountant_user_id;
    v_write_mode := 'record';
  else
    select r.* into v_rec
      from public.vendor_finance_reconciliations r
     where r.reconciliation_id = v_ev.reconciliation_id;

    v_partner_kind := v_rec.partner_kind;
    v_partner_id := coalesce(v_rec.vendor_id, v_rec.collaborator_id);
    v_project_id := v_rec.project_id;
    v_ledger_scope := v_rec.ledger_scope;
    v_acct_id := v_rec.responsible_accountant_user_id;
    v_write_mode := 'reconcile';
  end if;

  if v_project_id is not null then
    perform public.vendor_finance__internal_lock_project(v_project_id);
  end if;

  v_auth := public.vendor_finance__internal_lock_actor_and_assert_authority(
    p_auth_subject,
    p_app_user_id,
    v_write_mode,
    array[]::uuid[]
  );

  if not public.vendor_finance__internal_can_actor_write_subledger(
    v_auth, p_app_user_id, v_write_mode, v_ledger_scope, v_project_id, v_acct_id
  ) then
    raise exception 'VENDOR_FINANCE_PROJECT_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  perform public.vendor_finance__internal_lock_partner(v_partner_kind, v_partner_id);

  select ev.*
    into v_ev
    from public.vendor_finance_evidence ev
   where ev.evidence_id = p_evidence_id;

  if v_ev.status not in ('FAILED', 'EXPIRED') then
    raise exception 'VENDOR_FINANCE_EVIDENCE_CLEANUP_INVALID'
      using errcode = '22023';
  end if;

  if v_ev.cleaned_up_at is null then
    perform pg_catalog.set_config('vendor_finance.evidence_transition', 'on', true);
    update public.vendor_finance_evidence ev
       set cleaned_up_at = now()
     where ev.evidence_id = v_ev.evidence_id;
  end if;

  return pg_catalog.jsonb_build_object(
    'evidence_id', v_ev.evidence_id,
    'cleaned', true
  );
end;
$function$;
revoke all on function public.vendor_finance_mark_evidence_cleaned(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.vendor_finance_mark_evidence_cleaned(uuid, uuid, uuid)
  to service_role;

-- -----------------------------------------------------------------------------
-- 7. Partner Portal Finance RPCs (VENDOR + COLLABORATOR, Periods, Due Dates & FIFO)
-- -----------------------------------------------------------------------------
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
  v_partner_kind text;
  v_partner_id text;
  v_partner_display_name text;
  v_partner_tax_type text := null;
  v_today date := (pg_catalog.timezone('Asia/Ho_Chi_Minh', pg_catalog.now()))::date;
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_shared_balance numeric := 0::numeric;
  v_shared_count integer := 0;
  v_has_any_ledger boolean := false;
  v_summary jsonb;
  v_sub_ledgers jsonb := '[]'::jsonb;
  v_available_projects jsonb := '[]'::jsonb;
  v_periods jsonb := '[]'::jsonb;
begin
  v_pa := public.partner__internal_assert_partner_session(p_auth_subject, p_app_user_id, false, null);
  v_partner_kind := v_pa.partner_kind;
  v_partner_id := case when v_partner_kind = 'VENDOR' then v_pa.vendor_id else v_pa.collaborator_id end;

  if v_project_id is not null and v_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  if p_contract_type is null or p_contract_type not in ('all', 'SEASONAL', 'OFFICIAL', 'UNCLASSIFIED') then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  if v_partner_kind = 'VENDOR' then
    select v.display_name, v.tax_type
      into v_partner_display_name, v_partner_tax_type
      from public.vendors v
     where v.vendor_id = v_partner_id
       and v.vendor_id <> '__system_vendor__';
  else
    select c.display_name, c.tax_type
      into v_partner_display_name, v_partner_tax_type
      from public.collaborators c
     where c.collaborator_id = v_partner_id
       and c.collaborator_id <> '__system_vendor__';
  end if;

  if not found then
    raise exception 'PARTNER_VENDOR_NOT_FOUND' using errcode = 'P0002';
  end if;

  select (
    exists (
      select 1 from public.vendor_finance_entries e
       where e.partner_kind = v_partner_kind and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
    )
    or exists (
      select 1 from public.vendor_finance_reconciliations r
       where r.partner_kind = v_partner_kind and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
    )
    or exists (
      select 1 from public.vendor_finance_shared_advance_movements m
       where m.partner_kind = v_partner_kind and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id
    )
  )
    into v_has_any_ledger;

  select coalesce(lat.balance_after_minor, 0)::numeric,
         coalesce(cnt.cnt, 0)::integer
    into v_shared_balance, v_shared_count
    from (select 1) d
    left join lateral (
      select m.balance_after_minor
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

  with project_ids as (
    select distinct e.project_id
      from public.vendor_finance_entries e
     where e.partner_kind = v_partner_kind
       and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
       and e.ledger_scope = 'PROJECT_ACCOUNTANT'
       and e.project_id is not null
    union
    select distinct r.project_id
      from public.vendor_finance_reconciliations r
     where r.partner_kind = v_partner_kind
       and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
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

  select coalesce(
           pg_catalog.jsonb_agg(
             public.vendor_finance__internal_period_projection(per, true)
             order by per.start_date desc, per.end_date desc
           ),
           '[]'::jsonb
         )
    into v_periods
    from public.finance_accounting_periods per;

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
         where e.partner_kind = v_partner_kind
           and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
        union
        select distinct
               r.ledger_scope,
               r.project_id,
               r.responsible_accountant_user_id as accountant_ref,
               r.contract_type
          from public.vendor_finance_reconciliations r
         where r.partner_kind = v_partner_kind
           and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
      ) src
     where (v_project_id is null or (src.ledger_scope = 'PROJECT_ACCOUNTANT' and src.project_id = v_project_id))
       and (p_contract_type = 'all' or src.contract_type = p_contract_type)
  ),
  active_entries as (
    select e.*
      from public.vendor_finance_entries e
     where e.partner_kind = v_partner_kind
       and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
       and e.effective_date <= v_today
       and e.entry_type <> 'REVERSAL'
       and not exists (
         select 1
           from public.vendor_finance_entries rev
          where rev.reverses_entry_id = e.entry_id
            and rev.effective_date <= v_today
       )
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
           coalesce(so.overdue_payable_num, 0::numeric) as overdue_payable_num,
           coalesce(so.overdue_entry_count, 0)::integer as overdue_entry_count,
           coalesce(cnt.entry_count, 0)::integer as entry_count,
           coalesce(cnt.has_opening_entry, false) as has_opening_entry,
           cnt.latest_effective_date::text as latest_effective_date
      from candidate_books cb
      left join public.direct_entry_projects p
        on p.project_id = cb.project_id
      left join subledger_overdue so
        on so.ledger_scope = cb.ledger_scope
       and so.project_id is not distinct from cb.project_id
       and so.accountant_ref is not distinct from cb.accountant_ref
       and so.contract_type = cb.contract_type
      left join lateral (
        select e.balance_after_minor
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
               coalesce(bool_or(e.entry_type in ('OPENING_PAYABLE', 'OPENING_ADVANCE')), false) as has_opening_entry,
               max(e.effective_date) as latest_effective_date
          from public.vendor_finance_entries e
         where e.partner_kind = v_partner_kind
           and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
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
           'overdue_payable_minor', pg_catalog.trunc(coalesce(sum(en.overdue_payable_num), 0::numeric), 0)::text,
           'overdue_entry_count', coalesce(sum(en.overdue_entry_count), 0)::integer,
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
               'overdue_payable_minor', pg_catalog.trunc(en.overdue_payable_num, 0)::text,
               'overdue_entry_count', en.overdue_entry_count,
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
      'vendor_id', v_partner_id,
      'display_name', v_partner_display_name
    ),
    'partner', pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'display_name', v_partner_display_name,
      'tax_type', v_partner_tax_type
    ),
    'filters', pg_catalog.jsonb_build_object(
      'project_id', v_project_id,
      'contract_type', p_contract_type
    ),
    'summary', v_summary,
    'sub_ledgers', v_sub_ledgers,
    'available_projects', v_available_projects,
    'periods', v_periods
  );
end;
$function$;
revoke all on function public.partner_vendor_finance_overview(uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.partner_vendor_finance_overview(uuid, uuid, text, text)
  to service_role;

create or replace function public.partner_vendor_finance_list_transactions(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text default null,
  p_contract_type text default 'all',
  p_month text default null,
  p_transaction_category text default 'all',
  p_page integer default 1,
  p_page_size integer default 25,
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
  v_pa public.partner_accounts%rowtype;
  v_partner_kind text;
  v_partner_id text;
  v_today date := (pg_catalog.timezone('Asia/Ho_Chi_Minh', pg_catalog.now()))::date;
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_month text := nullif(pg_catalog.btrim(coalesce(p_month, '')), '');
  v_window jsonb := null;
  v_start date := null;
  v_end date := null;
  v_as_of date;
  v_due_status text := pg_catalog.upper(nullif(pg_catalog.btrim(coalesce(p_due_status, '')), ''));
  v_total integer := 0;
  v_total_pages integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  v_pa := public.partner__internal_assert_partner_session(p_auth_subject, p_app_user_id, false, null);
  v_partner_kind := v_pa.partner_kind;
  v_partner_id := case when v_partner_kind = 'VENDOR' then v_pa.vendor_id else v_pa.collaborator_id end;

  if v_project_id is not null and v_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  if p_contract_type is null or p_contract_type not in ('all', 'SEASONAL', 'OFFICIAL', 'UNCLASSIFIED') then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  if v_due_status = 'ALL' then
    v_due_status := null;
  end if;
  if v_due_status is not null and v_due_status not in ('PAID', 'NO_DUE_DATE', 'UPCOMING', 'DUE_TODAY', 'OVERDUE') then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  begin
    v_window := public.vendor_finance__internal_resolve_period_window(v_month, p_period_id, p_from_date, p_to_date, false);
  exception when others then
    if sqlstate = 'P0002' then
      raise exception 'FINANCE_PERIOD_NOT_FOUND' using errcode = 'P0002';
    end if;
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end;

  if v_window is not null then
    v_start := (v_window->>'start_date')::date;
    v_end := (v_window->>'end_date')::date;
  end if;
  v_as_of := coalesce(v_end, v_today);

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

  if v_partner_kind = 'VENDOR' then
    if not exists (
      select 1 from public.vendors v where v.vendor_id = v_partner_id and v.vendor_id <> '__system_vendor__'
    ) then
      raise exception 'PARTNER_VENDOR_NOT_FOUND' using errcode = 'P0002';
    end if;
  else
    if not exists (
      select 1 from public.collaborators c where c.collaborator_id = v_partner_id and c.collaborator_id <> '__system_vendor__'
    ) then
      raise exception 'PARTNER_VENDOR_NOT_FOUND' using errcode = 'P0002';
    end if;
  end if;

  with active_entries as (
    select e.*
      from public.vendor_finance_entries e
     where e.partner_kind = v_partner_kind
       and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
       and e.effective_date <= v_as_of
       and e.entry_type <> 'REVERSAL'
       and not exists (
         select 1
           from public.vendor_finance_entries rev
          where rev.reverses_entry_id = e.entry_id
            and rev.effective_date <= v_as_of
       )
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
  fifo_computed as (
    select ae.entry_id,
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
           )::bigint as remaining_payable_minor,
           ae.due_date
      from active_entries ae
      left join subledger_reductions sr
        on sr.ledger_scope = ae.ledger_scope
       and sr.project_id is not distinct from ae.project_id
       and sr.accountant_ref is not distinct from ae.responsible_accountant_user_id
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
  combined as (
    select e.entry_id as transaction_id,
           'SUB_LEDGER'::text as source_kind,
           e.ledger_scope,
           e.effective_date,
           e.due_date,
           e.reference_document_no,
           e.tax_type_snapshot as tax_type,
           fs.remaining_payable_minor,
           fs.due_status,
           fs.overdue_days,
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
                and (v_end is null or rev.effective_date <= v_end)
           ) as is_reversed,
           orig.document_no as reversed_document_no,
           e.created_at as created_at_ts
      from public.vendor_finance_entries e
      left join fifo_status fs
        on fs.entry_id = e.entry_id
      left join public.direct_entry_projects p
        on p.project_id = e.project_id
      left join public.vendor_finance_entries orig
        on orig.entry_id = e.reverses_entry_id
     where e.partner_kind = v_partner_kind
       and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id

    union all

    select m.movement_id as transaction_id,
           'SHARED_ADVANCE'::text as source_kind,
           'SHARED_ADVANCE'::text as ledger_scope,
           m.effective_date,
           null::date as due_date,
           null::text as reference_document_no,
           m.tax_type_snapshot as tax_type,
           null::bigint as remaining_payable_minor,
           null::text as due_status,
           null::integer as overdue_days,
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
                and (v_end is null or rev.effective_date <= v_end)
           ) as is_reversed,
           orig.document_no as reversed_document_no,
           m.created_at as created_at_ts
      from public.vendor_finance_shared_advance_movements m
      left join public.vendor_finance_shared_advance_movements orig
        on orig.movement_id = m.reverses_movement_id
     where m.partner_kind = v_partner_kind
       and coalesce(m.vendor_id, m.collaborator_id) = v_partner_id
       and m.movement_type <> 'PROJECT_OFFSET_APPLIED'
       and not (m.movement_type = 'REVERSAL' and orig.movement_type = 'PROJECT_OFFSET_APPLIED')
  ),
  filtered as (
    select c.*
      from combined c
     where (v_project_id is null or c.project_id = v_project_id)
       and (p_contract_type = 'all' or c.contract_type = p_contract_type)
       and (v_start is null or (c.effective_date >= v_start and c.effective_date <= v_end))
       and (p_transaction_category = 'all' or c.transaction_category = p_transaction_category)
       and (v_due_status is null or c.due_status = v_due_status)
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
            'due_date', case when pg_row.due_date is null then null else pg_row.due_date::text end,
            'reference_document_no', pg_row.reference_document_no,
            'tax_type', pg_row.tax_type,
            'remaining_payable_minor', case when pg_row.remaining_payable_minor is null then null else pg_row.remaining_payable_minor::text end,
            'due_status', pg_row.due_status,
            'overdue_days', pg_row.overdue_days,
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
      'period_id', p_period_id,
      'from_date', case when v_start is null then null else v_start::text end,
      'to_date', case when v_end is null then null else v_end::text end,
      'category', p_transaction_category,
      'due_status', v_due_status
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
revoke all on function public.partner_vendor_finance_list_transactions(uuid, uuid, text, text, text, text, integer, integer, uuid, date, date, text)
  from public, anon, authenticated, service_role;
grant execute on function public.partner_vendor_finance_list_transactions(uuid, uuid, text, text, text, text, integer, integer, uuid, date, date, text)
  to service_role;

create or replace function public.partner_vendor_finance_monthly_report(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_month text default null,
  p_project_id text default null,
  p_contract_type text default 'all',
  p_period_id uuid default null,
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
  v_pa public.partner_accounts%rowtype;
  v_partner_kind text;
  v_partner_id text;
  v_partner_display_name text;
  v_partner_tax_type text := null;
  v_today date := (pg_catalog.timezone('Asia/Ho_Chi_Minh', pg_catalog.now()))::date;
  v_month text := nullif(pg_catalog.btrim(coalesce(p_month, '')), '');
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_window jsonb;
  v_start date;
  v_end date;
  v_totals jsonb;
  v_rows jsonb := '[]'::jsonb;
  v_legacy_rows jsonb := '[]'::jsonb;
begin
  v_pa := public.partner__internal_assert_partner_session(p_auth_subject, p_app_user_id, false, null);
  v_partner_kind := v_pa.partner_kind;
  v_partner_id := case when v_partner_kind = 'VENDOR' then v_pa.vendor_id else v_pa.collaborator_id end;

  begin
    v_window := public.vendor_finance__internal_resolve_period_window(v_month, p_period_id, p_from_date, p_to_date, true);
  exception when others then
    if sqlstate = 'P0002' then
      raise exception 'FINANCE_PERIOD_NOT_FOUND' using errcode = 'P0002';
    end if;
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end;
  v_start := (v_window->>'start_date')::date;
  v_end := (v_window->>'end_date')::date;

  if v_project_id is not null and v_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  if p_contract_type is null or p_contract_type not in ('all', 'SEASONAL', 'OFFICIAL', 'UNCLASSIFIED') then
    raise exception 'PARTNER_INVALID' using errcode = '22023';
  end if;

  if v_partner_kind = 'VENDOR' then
    select v.display_name, v.tax_type
      into v_partner_display_name, v_partner_tax_type
      from public.vendors v
     where v.vendor_id = v_partner_id
       and v.vendor_id <> '__system_vendor__';
  else
    select c.display_name, c.tax_type
      into v_partner_display_name, v_partner_tax_type
      from public.collaborators c
     where c.collaborator_id = v_partner_id
       and c.collaborator_id <> '__system_vendor__';
  end if;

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
         where e.partner_kind = v_partner_kind
           and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
           and e.ledger_scope = 'PROJECT_ACCOUNTANT'
        union
        select r.project_id,
               r.responsible_accountant_user_id as accountant_user_id,
               r.contract_type
          from public.vendor_finance_reconciliations r
         where r.partner_kind = v_partner_kind
           and coalesce(r.vendor_id, r.collaborator_id) = v_partner_id
           and r.ledger_scope = 'PROJECT_ACCOUNTANT'
      ) src
     where (v_project_id is null or src.project_id = v_project_id)
       and (p_contract_type = 'all' or src.contract_type = p_contract_type)
  ),
  entry_flags as (
    select e.*,
           orig.effective_date as orig_effective_date,
           exists (
             select 1
               from public.vendor_finance_entries rev
              where rev.reverses_entry_id = e.entry_id
                and rev.effective_date <= v_end
           ) as is_reversed_as_of
      from public.vendor_finance_entries e
      left join public.vendor_finance_entries orig
        on orig.entry_id = e.reverses_entry_id
     where e.partner_kind = v_partner_kind
       and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
       and e.ledger_scope = 'PROJECT_ACCOUNTANT'
       and (v_project_id is null or e.project_id = v_project_id)
       and (p_contract_type = 'all' or e.contract_type = p_contract_type)
  ),
  active_as_of as (
    select ef.*
      from entry_flags ef
     where ef.effective_date <= v_end
       and ef.entry_type <> 'REVERSAL'
       and not ef.is_reversed_as_of
  ),
  book_reductions as (
    select ae.project_id,
           ae.responsible_accountant_user_id as accountant_user_id,
           ae.contract_type,
           coalesce(sum(ae.amount_minor::numeric) filter (where ae.balance_delta_minor < 0), 0::numeric) as total_reduction_num
      from active_as_of ae
     group by ae.project_id, ae.responsible_accountant_user_id, ae.contract_type
  ),
  book_fifo as (
    select ae.project_id,
           ae.responsible_accountant_user_id as accountant_user_id,
           ae.contract_type,
           ae.due_date,
           (
             ae.amount_minor::numeric - greatest(
               0::numeric,
               least(
                 ae.amount_minor::numeric,
                 coalesce(br.total_reduction_num, 0::numeric) - (
                   sum(ae.amount_minor::numeric) over (
                     partition by ae.project_id, ae.responsible_accountant_user_id, ae.contract_type
                     order by ae.effective_date asc, ae.vendor_sequence asc
                     rows between unbounded preceding and current row
                   ) - ae.amount_minor::numeric
                 )
               )
             )
           ) as remaining_payable_num
      from active_as_of ae
      left join book_reductions br
        on br.project_id = ae.project_id
       and br.accountant_user_id = ae.responsible_accountant_user_id
       and br.contract_type = ae.contract_type
     where ae.balance_delta_minor > 0
  ),
  book_overdue as (
    select bf.project_id,
           bf.accountant_user_id,
           bf.contract_type,
           coalesce(sum(bf.remaining_payable_num) filter (
             where bf.remaining_payable_num > 0 and bf.due_date is not null and bf.due_date < v_end
           ), 0::numeric) as overdue_payable_num,
           count(*) filter (
             where bf.remaining_payable_num > 0 and bf.due_date is not null and bf.due_date < v_end
           )::integer as overdue_entry_count
      from book_fifo bf
     group by bf.project_id, bf.accountant_user_id, bf.contract_type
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
           coalesce(sum(ef.balance_delta_minor::numeric) filter (where ef.effective_date < v_start), 0::numeric) as before_month_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.effective_date >= v_start
               and ef.effective_date <= v_end
               and ef.entry_type = 'OPENING_PAYABLE'
               and not ef.is_reversed_as_of
           ), 0::numeric) as opening_payable_in_month_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.effective_date >= v_start
               and ef.effective_date <= v_end
               and ef.entry_type = 'OPENING_ADVANCE'
               and not ef.is_reversed_as_of
           ), 0::numeric) as opening_advance_in_month_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.effective_date >= v_start
               and ef.effective_date <= v_end
               and (
                 (ef.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE') and not ef.is_reversed_as_of)
                 or (ef.entry_type = 'REVERSAL' and ef.balance_delta_minor > 0 and ef.orig_effective_date < v_start)
               )
           ), 0::numeric) as obligations_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.effective_date >= v_start
               and ef.effective_date <= v_end
               and (
                 (ef.entry_type in ('PAYMENT_RECORDED', 'ADJUSTMENT_DECREASE') and not ef.is_reversed_as_of)
                 or (ef.entry_type = 'REVERSAL' and ef.balance_delta_minor < 0 and ef.orig_effective_date < v_start)
               )
           ), 0::numeric) as paid_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.effective_date >= v_start
               and ef.effective_date <= v_end
               and ef.entry_type = 'ADVANCE_RECORDED'
               and not ef.is_reversed_as_of
           ), 0::numeric) as advanced_num,
           coalesce(sum(ef.amount_minor::numeric) filter (
             where ef.effective_date >= v_start
               and ef.effective_date <= v_end
               and ef.entry_type = 'ADVANCE_OFFSET_RECORDED'
               and not ef.is_reversed_as_of
           ), 0::numeric) as advance_offset_num,
           coalesce(sum(ef.balance_delta_minor::numeric) filter (
             where ef.effective_date >= v_start
               and ef.effective_date <= v_end
           ), 0::numeric) as net_change_num,
           coalesce(sum(ef.balance_delta_minor::numeric) filter (
             where ef.effective_date <= v_end
           ), 0::numeric) as closing_num,
           coalesce(sum(ef.balance_delta_minor::numeric), 0::numeric) as current_num,
           count(ef.entry_id) filter (
             where ef.effective_date >= v_start
               and ef.effective_date <= v_end
           )::integer as in_month_entry_count,
           count(ef.entry_id)::integer as total_entry_count,
           coalesce(max(bo.overdue_payable_num), 0::numeric) as overdue_payable_num,
           coalesce(max(bo.overdue_entry_count), 0)::integer as overdue_entry_count
      from candidate_books cb
      join public.direct_entry_projects p
        on p.project_id = cb.project_id
      left join entry_flags ef
        on ef.project_id = cb.project_id
       and ef.responsible_accountant_user_id = cb.accountant_user_id
       and ef.contract_type = cb.contract_type
      left join book_overdue bo
        on bo.project_id = cb.project_id
       and bo.accountant_user_id = cb.accountant_user_id
       and bo.contract_type = cb.contract_type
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
           'closing_advance_minor', pg_catalog.trunc(coalesce(sum(closing_advance_num), 0::numeric), 0)::text,
           'overdue_payable_minor', pg_catalog.trunc(coalesce(sum(overdue_payable_num), 0::numeric), 0)::text,
           'overdue_entry_count', coalesce(sum(overdue_entry_count), 0)::integer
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
               'overdue_payable_minor', pg_catalog.trunc(r.overdue_payable_num, 0)::text,
               'overdue_entry_count', r.overdue_entry_count,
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
             orig.effective_date as orig_effective_date,
             exists (
               select 1
                 from public.vendor_finance_entries rev
                where rev.reverses_entry_id = e.entry_id
                  and rev.effective_date <= v_end
             ) as is_reversed_as_of
        from public.vendor_finance_entries e
        left join public.vendor_finance_entries orig
          on orig.entry_id = e.reverses_entry_id
       where e.partner_kind = v_partner_kind
         and coalesce(e.vendor_id, e.collaborator_id) = v_partner_id
         and e.ledger_scope = 'LEGACY_UNALLOCATED'
    ),
    legacy_active as (
      select lf.*
        from legacy_flags lf
       where lf.effective_date <= v_end
         and lf.entry_type <> 'REVERSAL'
         and not lf.is_reversed_as_of
    ),
    legacy_reduction as (
      select coalesce(sum(la.amount_minor::numeric) filter (where la.balance_delta_minor < 0), 0::numeric) as total_reduction_num
        from legacy_active la
    ),
    legacy_fifo as (
      select la.due_date,
             (
               la.amount_minor::numeric - greatest(
                 0::numeric,
                 least(
                   la.amount_minor::numeric,
                   lr.total_reduction_num - (
                     sum(la.amount_minor::numeric) over (
                       order by la.effective_date asc, la.vendor_sequence asc
                       rows between unbounded preceding and current row
                     ) - la.amount_minor::numeric
                   )
                 )
               )
             ) as remaining_payable_num
        from legacy_active la
        cross join legacy_reduction lr
       where la.balance_delta_minor > 0
    ),
    legacy_overdue as (
      select coalesce(sum(lfi.remaining_payable_num) filter (
               where lfi.remaining_payable_num > 0 and lfi.due_date is not null and lfi.due_date < v_end
             ), 0::numeric) as overdue_payable_num,
             count(*) filter (
               where lfi.remaining_payable_num > 0 and lfi.due_date is not null and lfi.due_date < v_end
             )::integer as overdue_entry_count
        from legacy_fifo lfi
    ),
    legacy_books as (
      select v_partner_id as partner_id,
             coalesce(sum(lf.balance_delta_minor::numeric) filter (where lf.effective_date < v_start), 0::numeric) as before_month_num,
             coalesce(sum(lf.amount_minor::numeric) filter (
               where lf.effective_date >= v_start
                 and lf.effective_date <= v_end
                 and (
                   (lf.entry_type in ('DEBT_RECORDED', 'PAYROLL_RECORDED', 'ADJUSTMENT_INCREASE') and not lf.is_reversed_as_of)
                   or (lf.entry_type = 'REVERSAL' and lf.balance_delta_minor > 0 and lf.orig_effective_date < v_start)
                 )
             ), 0::numeric) as obligations_num,
             coalesce(sum(lf.amount_minor::numeric) filter (
               where lf.effective_date >= v_start
                 and lf.effective_date <= v_end
                 and (
                   (lf.entry_type in ('PAYMENT_RECORDED', 'ADVANCE_RECORDED', 'ADJUSTMENT_DECREASE') and not lf.is_reversed_as_of)
                   or (lf.entry_type = 'REVERSAL' and lf.balance_delta_minor < 0 and lf.orig_effective_date < v_start)
                 )
             ), 0::numeric) as paid_and_advanced_num,
             coalesce(sum(lf.balance_delta_minor::numeric) filter (where lf.effective_date <= v_end), 0::numeric) as closing_num,
             count(*) filter (where lf.effective_date >= v_start and lf.effective_date <= v_end)::integer as in_month_entry_count,
             max(lo.overdue_payable_num) as overdue_payable_num,
             max(lo.overdue_entry_count)::integer as overdue_entry_count
        from legacy_flags lf
        cross join legacy_overdue lo
       group by v_partner_id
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
                 'overdue_payable_minor', pg_catalog.trunc(coalesce(lb.overdue_payable_num, 0::numeric), 0)::text,
                 'overdue_entry_count', coalesce(lb.overdue_entry_count, 0),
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
      'vendor_id', v_partner_id,
      'display_name', v_partner_display_name
    ),
    'partner', pg_catalog.jsonb_build_object(
      'partner_kind', v_partner_kind,
      'partner_id', v_partner_id,
      'display_name', v_partner_display_name,
      'tax_type', v_partner_tax_type
    ),
    'period', v_window,
    'filters', pg_catalog.jsonb_build_object(
      'month', v_month,
      'period_id', p_period_id,
      'from_date', v_start::text,
      'to_date', v_end::text,
      'project_id', v_project_id,
      'contract_type', p_contract_type
    ),
    'totals', v_totals,
    'rows', v_rows,
    'legacy_rows', v_legacy_rows
  );
end;
$function$;
revoke all on function public.partner_vendor_finance_monthly_report(uuid, uuid, text, text, text, uuid, date, date)
  from public, anon, authenticated, service_role;
grant execute on function public.partner_vendor_finance_monthly_report(uuid, uuid, text, text, text, uuid, date, date)
  to service_role;

commit;
