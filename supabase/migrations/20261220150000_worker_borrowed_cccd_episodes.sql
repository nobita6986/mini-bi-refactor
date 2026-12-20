-- Migration #374: Per-work-episode Borrowed National ID (Muon CCCD cua NLD)
--
-- Scope (Owner-locked decisions, NO borrowed_reason column or filter):
--   1. public.direct_entries: add is_borrowed_id, borrowed_holder_full_name,
--      borrowed_holder_cccd_normalized, borrowed_holder_cccd_hash + CHECK
--      constraint + partial index on (project_id, borrowed_holder_cccd_hash).
--   2. Internal helpers & version guard / snapshot updates.
--   3. Worker Identity create/attach/profile-summary RPCs:
--      - worker_identity_create_profile: allow creating an independent
--        LEGACY_UNVERIFIED worker_profiles row with null CCCD only when
--        allow_without_national_id = true (worker B has no own CCCD).
--      - worker_identity_attach_project: store borrowed CCCD on direct_entries
--        only; never write borrowed CCCD to worker_profiles or merge B into A.
--      - worker_identity__internal_build_profile_summary: expose borrowed fields
--        on episode summaries.
--   4. Direct Entry batch, privileged edit, read projection, directory search:
--      - direct_entry_create_full_profile_batch
--      - direct_entry_privileged_edit
--      - direct_entry_read_projection
--      - worker_identity_list_workers_filtered (adds p_borrowed_id_only)
--      - worker_identity_get_worker_directory_by_entry
--      - direct_entry_list_workers_search
--   5. Workday Payroll candidate loading & worker search RPCs:
--      - workday_payroll_get_matching_context_v1
--      - workday_payroll_search_workers_v1
--   6. Salary Advance eligibility & context/request RPCs:
--      - salary_advance__internal_evaluate_worker (relax BANK_ACCOUNT_NOT_SELF_OWNED
--        strictly when is_borrowed_id = true and complete bank account exists;
--        never falsely trigger WORKER_DUPLICATE_CCCD on borrowed episodes)
--      - salary_advance_list_project_workers
--      - salary_advance__internal_project_request_summary
--      - salary_advance_list_requests

begin;

-- -----------------------------------------------------------------------------
-- 1. Schema, Constraint, Partial Index, and Internal Helpers
-- -----------------------------------------------------------------------------

alter table public.direct_entries
  add column if not exists is_borrowed_id boolean not null default false,
  add column if not exists borrowed_holder_full_name text null,
  add column if not exists borrowed_holder_cccd_normalized text null,
  add column if not exists borrowed_holder_cccd_hash text null;

do $add_borrowed_id_chk$
begin
  if exists (
    select 1
      from pg_catalog.pg_constraint c
      join pg_catalog.pg_class t on t.oid = c.conrelid
      join pg_catalog.pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public'
       and t.relname = 'direct_entries'
       and c.conname = 'direct_entries_borrowed_id_check'
  ) then
    alter table public.direct_entries
      drop constraint direct_entries_borrowed_id_check;
  end if;

  alter table public.direct_entries
    add constraint direct_entries_borrowed_id_check check (
      (
        is_borrowed_id = false
        and borrowed_holder_full_name is null
        and borrowed_holder_cccd_normalized is null
        and borrowed_holder_cccd_hash is null
      )
      or (
        is_borrowed_id = true
        and borrowed_holder_full_name is not null
        and pg_catalog.length(pg_catalog.btrim(borrowed_holder_full_name)) between 1 and 256
        and borrowed_holder_full_name !~ '[[:cntrl:]]'
        and borrowed_holder_cccd_normalized is not null
        and borrowed_holder_cccd_normalized ~ '^[0-9]{12}$'
        and borrowed_holder_cccd_normalized <> '000000000000'
        and borrowed_holder_cccd_hash is not null
        and borrowed_holder_cccd_hash ~ '^[0-9a-f]{64}$'
        and borrowed_holder_cccd_hash = pg_catalog.encode(
          pg_catalog.sha256(pg_catalog.convert_to(borrowed_holder_cccd_normalized, 'UTF8')),
          'hex'
        )
      )
    );
end
$add_borrowed_id_chk$;

create index if not exists direct_entries_project_borrowed_cccd_hash_idx
  on public.direct_entries (project_id, borrowed_holder_cccd_hash)
  where is_borrowed_id = true
    and deleted_at is null
    and voided_at is null;

create or replace function public.direct_entry__internal_cccd_sha256(p_cccd_12 text)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  select case
    when p_cccd_12 is null then null
    else pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_cccd_12, 'UTF8')), 'hex')
  end;
$function$;

revoke all on function public.direct_entry__internal_cccd_sha256(text)
  from public, anon, authenticated, service_role;

create or replace function public.direct_entry__internal_mask_borrowed_cccd(p_cccd_12 text)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  select case
    when p_cccd_12 is not null and pg_catalog.length(p_cccd_12) >= 4
      then '***' || pg_catalog.right(p_cccd_12, 4)
    else null
  end;
$function$;

revoke all on function public.direct_entry__internal_mask_borrowed_cccd(text)
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Entry Version Guard & Revision Snapshot
-- -----------------------------------------------------------------------------

create or replace function public.direct_entry_entry_version_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_is_vendor_backfill boolean := false;
  v_is_worker_identity_link boolean := false;
  v_is_transfer_sync boolean := false;
  v_is_crm_ads_sync boolean := false;
  v_cycle_acq_channel text := null;
begin
  v_is_vendor_backfill :=
    old.provider_type = 'vendor'
    and old.vendor_id is null
    and new.vendor_id is not null
    and new.vendor_id <> '__system_vendor__'
    and new.version = old.version
    and new.entry_id is not distinct from old.entry_id
    and new.submission_id is not distinct from old.submission_id
    and new.candidate_id is not distinct from old.candidate_id
    and new.created_by_user_id is not distinct from old.created_by_user_id
    and new.project_id is not distinct from old.project_id
    and new.first_work_date is not distinct from old.first_work_date
    and new.employee_code is not distinct from old.employee_code
    and new.worker_details is not distinct from old.worker_details
    and new.recruiter_id is not distinct from old.recruiter_id
    and new.team_id is not distinct from old.team_id
    and new.provider_type is not distinct from old.provider_type
    and new.labor_type is not distinct from old.labor_type
    and new.created_at is not distinct from old.created_at
    and new.deleted_at is not distinct from old.deleted_at
    and new.general_note is not distinct from old.general_note
    and new.voided_at is not distinct from old.voided_at
    and new.voided_by_user_id is not distinct from old.voided_by_user_id
    and new.void_reason_id is not distinct from old.void_reason_id
    and new.collaborator_id is not distinct from old.collaborator_id
    and new.worker_id is not distinct from old.worker_id
    and new.intake_confirmation_status is not distinct from old.intake_confirmation_status
    and new.intake_confirmed_at is not distinct from old.intake_confirmed_at
    and new.transfer_source_entry_id is not distinct from old.transfer_source_entry_id
    and new.transfer_activation_pending is not distinct from old.transfer_activation_pending
    and new.assignment_kind is not distinct from old.assignment_kind
    and new.loan_home_entry_id is not distinct from old.loan_home_entry_id
    and new.counts_for_recruitment_kpi is not distinct from old.counts_for_recruitment_kpi
    and new.loan_counts_for_recruitment_kpi is not distinct from old.loan_counts_for_recruitment_kpi
    and new.loan_rejected_at is not distinct from old.loan_rejected_at
    and new.is_ads_lead is not distinct from old.is_ads_lead
    and new.ads_source_channel is not distinct from old.ads_source_channel
    and new.source_crm_conversion_id is not distinct from old.source_crm_conversion_id
    and new.source_crm_care_cycle_id is not distinct from old.source_crm_care_cycle_id
    and new.is_borrowed_id is not distinct from old.is_borrowed_id
    and new.borrowed_holder_full_name is not distinct from old.borrowed_holder_full_name
    and new.borrowed_holder_cccd_normalized is not distinct from old.borrowed_holder_cccd_normalized
    and new.borrowed_holder_cccd_hash is not distinct from old.borrowed_holder_cccd_hash;

  if v_is_vendor_backfill then
    new.updated_at := old.updated_at;
    return new;
  end if;

  v_is_worker_identity_link :=
    coalesce(pg_catalog.current_setting('app.worker_identity_linking', true), '') = 'true'
    and old.worker_id is null
    and new.worker_id is not null
    and new.version = old.version
    and new.entry_id is not distinct from old.entry_id
    and new.submission_id is not distinct from old.submission_id
    and new.candidate_id is not distinct from old.candidate_id
    and new.created_by_user_id is not distinct from old.created_by_user_id
    and new.project_id is not distinct from old.project_id
    and new.first_work_date is not distinct from old.first_work_date
    and new.employee_code is not distinct from old.employee_code
    and new.worker_details is not distinct from old.worker_details
    and new.recruiter_id is not distinct from old.recruiter_id
    and new.team_id is not distinct from old.team_id
    and new.provider_type is not distinct from old.provider_type
    and new.vendor_id is not distinct from old.vendor_id
    and new.collaborator_id is not distinct from old.collaborator_id
    and new.labor_type is not distinct from old.labor_type
    and new.created_at is not distinct from old.created_at
    and new.deleted_at is not distinct from old.deleted_at
    and new.general_note is not distinct from old.general_note
    and new.voided_at is not distinct from old.voided_at
    and new.voided_by_user_id is not distinct from old.voided_by_user_id
    and new.void_reason_id is not distinct from old.void_reason_id
    and new.intake_confirmation_status is not distinct from old.intake_confirmation_status
    and new.intake_confirmed_at is not distinct from old.intake_confirmed_at
    and new.transfer_source_entry_id is not distinct from old.transfer_source_entry_id
    and new.transfer_activation_pending is not distinct from old.transfer_activation_pending
    and new.assignment_kind is not distinct from old.assignment_kind
    and new.loan_home_entry_id is not distinct from old.loan_home_entry_id
    and new.counts_for_recruitment_kpi is not distinct from old.counts_for_recruitment_kpi
    and new.loan_counts_for_recruitment_kpi is not distinct from old.loan_counts_for_recruitment_kpi
    and new.loan_rejected_at is not distinct from old.loan_rejected_at
    and new.is_ads_lead is not distinct from old.is_ads_lead
    and new.ads_source_channel is not distinct from old.ads_source_channel
    and new.source_crm_conversion_id is not distinct from old.source_crm_conversion_id
    and new.source_crm_care_cycle_id is not distinct from old.source_crm_care_cycle_id
    and new.is_borrowed_id is not distinct from old.is_borrowed_id
    and new.borrowed_holder_full_name is not distinct from old.borrowed_holder_full_name
    and new.borrowed_holder_cccd_normalized is not distinct from old.borrowed_holder_cccd_normalized
    and new.borrowed_holder_cccd_hash is not distinct from old.borrowed_holder_cccd_hash;

  if v_is_worker_identity_link then
    new.updated_at := old.updated_at;
    return new;
  end if;

  v_is_transfer_sync :=
    coalesce(pg_catalog.current_setting('app.worker_identity_transfer_sync', true), '') = 'true'
    and new.version = old.version
    and new.entry_id is not distinct from old.entry_id
    and new.submission_id is not distinct from old.submission_id
    and new.candidate_id is not distinct from old.candidate_id
    and new.created_by_user_id is not distinct from old.created_by_user_id
    and new.project_id is not distinct from old.project_id
    and new.first_work_date is not distinct from old.first_work_date
    and new.employee_code is not distinct from old.employee_code
    and new.worker_details is not distinct from old.worker_details
    and new.recruiter_id is not distinct from old.recruiter_id
    and new.team_id is not distinct from old.team_id
    and new.provider_type is not distinct from old.provider_type
    and new.vendor_id is not distinct from old.vendor_id
    and new.collaborator_id is not distinct from old.collaborator_id
    and new.labor_type is not distinct from old.labor_type
    and new.created_at is not distinct from old.created_at
    and new.deleted_at is not distinct from old.deleted_at
    and new.general_note is not distinct from old.general_note
    and new.voided_at is not distinct from old.voided_at
    and new.voided_by_user_id is not distinct from old.voided_by_user_id
    and new.void_reason_id is not distinct from old.void_reason_id
    and new.worker_id is not distinct from old.worker_id
    and new.assignment_kind is not distinct from old.assignment_kind
    and new.loan_home_entry_id is not distinct from old.loan_home_entry_id
    and new.loan_counts_for_recruitment_kpi is not distinct from old.loan_counts_for_recruitment_kpi
    and new.is_ads_lead is not distinct from old.is_ads_lead
    and new.ads_source_channel is not distinct from old.ads_source_channel
    and new.source_crm_conversion_id is not distinct from old.source_crm_conversion_id
    and new.source_crm_care_cycle_id is not distinct from old.source_crm_care_cycle_id
    and new.is_borrowed_id is not distinct from old.is_borrowed_id
    and new.borrowed_holder_full_name is not distinct from old.borrowed_holder_full_name
    and new.borrowed_holder_cccd_normalized is not distinct from old.borrowed_holder_cccd_normalized
    and new.borrowed_holder_cccd_hash is not distinct from old.borrowed_holder_cccd_hash;

  if v_is_transfer_sync then
    new.updated_at := old.updated_at;
    return new;
  end if;

  v_is_crm_ads_sync :=
    coalesce(pg_catalog.current_setting('app.crm_ads_attribution_sync', true), '') = '1'
    and new.version = old.version
    and new.entry_id is not distinct from old.entry_id
    and new.submission_id is not distinct from old.submission_id
    and new.candidate_id is not distinct from old.candidate_id
    and new.created_by_user_id is not distinct from old.created_by_user_id
    and new.project_id is not distinct from old.project_id
    and new.first_work_date is not distinct from old.first_work_date
    and new.employee_code is not distinct from old.employee_code
    and new.worker_details is not distinct from old.worker_details
    and new.recruiter_id is not distinct from old.recruiter_id
    and new.team_id is not distinct from old.team_id
    and new.provider_type is not distinct from old.provider_type
    and new.vendor_id is not distinct from old.vendor_id
    and new.collaborator_id is not distinct from old.collaborator_id
    and new.labor_type is not distinct from old.labor_type
    and new.created_at is not distinct from old.created_at
    and new.deleted_at is not distinct from old.deleted_at
    and new.general_note is not distinct from old.general_note
    and new.voided_at is not distinct from old.voided_at
    and new.voided_by_user_id is not distinct from old.voided_by_user_id
    and new.void_reason_id is not distinct from old.void_reason_id
    and new.worker_id is not distinct from old.worker_id
    and new.intake_confirmation_status is not distinct from old.intake_confirmation_status
    and new.intake_confirmed_at is not distinct from old.intake_confirmed_at
    and new.transfer_source_entry_id is not distinct from old.transfer_source_entry_id
    and new.transfer_activation_pending is not distinct from old.transfer_activation_pending
    and new.assignment_kind is not distinct from old.assignment_kind
    and new.loan_home_entry_id is not distinct from old.loan_home_entry_id
    and new.counts_for_recruitment_kpi is not distinct from old.counts_for_recruitment_kpi
    and new.loan_counts_for_recruitment_kpi is not distinct from old.loan_counts_for_recruitment_kpi
    and new.loan_rejected_at is not distinct from old.loan_rejected_at
    and new.is_borrowed_id is not distinct from old.is_borrowed_id
    and new.borrowed_holder_full_name is not distinct from old.borrowed_holder_full_name
    and new.borrowed_holder_cccd_normalized is not distinct from old.borrowed_holder_cccd_normalized
    and new.borrowed_holder_cccd_hash is not distinct from old.borrowed_holder_cccd_hash;

  if v_is_crm_ads_sync then
    new.updated_at := old.updated_at;
    return new;
  end if;

  if old.assignment_kind = 'TEMPORARY_LOAN'
     and old.loan_counts_for_recruitment_kpi = false
     and (
       new.recruiter_id is distinct from old.recruiter_id
       or new.team_id is distinct from old.team_id
       or new.provider_type is distinct from old.provider_type
       or new.collaborator_id is distinct from old.collaborator_id
       or new.vendor_id is distinct from old.vendor_id
     ) then
    raise exception 'LOAN_ZERO_KPI_RECRUITER_LOCKED' using errcode = '22023';
  end if;

  if coalesce(pg_catalog.current_setting('app.crm_ads_attribution_sync', true), '') <> '1'
     and (
       new.is_ads_lead is distinct from old.is_ads_lead
       or new.ads_source_channel is distinct from old.ads_source_channel
       or new.source_crm_conversion_id is distinct from old.source_crm_conversion_id
       or new.source_crm_care_cycle_id is distinct from old.source_crm_care_cycle_id
     ) then
    raise exception 'CRM_ADS_ATTRIBUTION_IMMUTABLE' using errcode = '42501';
  end if;

  if new.entry_id <> old.entry_id
     or new.submission_id <> old.submission_id
     or new.candidate_id <> old.candidate_id
     or new.created_by_user_id <> old.created_by_user_id
     or new.version <> old.version + 1 then
    raise exception 'invalid entry mutation or stale version' using errcode = '40001';
  end if;

  if new.provider_type is distinct from old.provider_type
     or new.collaborator_id is distinct from old.collaborator_id then
    if new.provider_type <> 'hrp' or new.collaborator_id is not null then
      new.is_ads_lead := false;
      new.ads_source_channel := null;
    elsif new.source_crm_care_cycle_id is not null then
      select c.acquisition_source_channel
        into v_cycle_acq_channel
        from public.crm_care_cycles c
       where c.care_cycle_id = new.source_crm_care_cycle_id;

      if v_cycle_acq_channel in ('ZALO_OA', 'FACEBOOK')
         and (
           new.source_crm_conversion_id is null
           or exists (
             select 1
               from public.crm_conversions cv
              where cv.conversion_id = new.source_crm_conversion_id
                and cv.status = 'CONFIRMED'
           )
         ) then
        new.is_ads_lead := true;
        new.ads_source_channel := v_cycle_acq_channel;
      else
        new.is_ads_lead := false;
        new.ads_source_channel := null;
      end if;
    end if;
  end if;

  new.updated_at := now();
  return new;
end;
$function$;

revoke all on function public.direct_entry_entry_version_guard()
  from public, anon, authenticated, service_role;

create or replace function public.direct_entry_entry_snapshot(p_entry_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select jsonb_build_object(
    'entry_id', e.entry_id,
    'submission_id', e.submission_id,
    'candidate_id', e.candidate_id,
    'worker_portrait', (
      select jsonb_build_object(
        'origin', c.worker_portrait_origin,
        'added_at', c.worker_portrait_added_at,
        'current', case when d.document_id is null then null else jsonb_build_object(
          'document_id', d.document_id, 'version', d.version,
          'checksum_sha256', d.checksum_sha256, 'mime_type', d.mime_type,
          'size_bytes', d.size_bytes
        ) end
      )
        from public.direct_entry_candidates c
        left join lateral (
          select cd.document_id, cd.version, cd.checksum_sha256, cd.mime_type, cd.size_bytes
            from public.direct_entry_current_documents cd
           where cd.candidate_id = c.candidate_id
             and cd.document_type = 'WORKER_PORTRAIT'
        ) d on true
       where c.candidate_id = e.candidate_id
    ),
    'created_by_user_id', e.created_by_user_id,
    'project_id', e.project_id,
    'first_work_date', e.first_work_date,
    'employee_code', e.employee_code,
    'worker_details', jsonb_build_object(
      'present', e.worker_details is not null and e.worker_details <> '{}'::jsonb
    ),
    'general_note', jsonb_build_object('present', e.general_note is not null),
    'is_borrowed_id', e.is_borrowed_id,
    'borrowed_holder_present', e.borrowed_holder_cccd_hash is not null,
    'recruiter_id', e.recruiter_id,
    'team_id', e.team_id,
    'provider_type', e.provider_type,
    'vendor_id', e.vendor_id,
    'collaborator_id', e.collaborator_id,
    'labor_type', e.labor_type,
    'version', e.version,
    'deleted_at', e.deleted_at,
    'voided_at', e.voided_at,
    'voided_by_user_id', e.voided_by_user_id,
    'void_reason_id', e.void_reason_id,
    'employment_status', (
      select jsonb_build_object(
        'status', st.status, 'effective_date', st.effective_date, 'version', st.version
      )
        from public.direct_entry_employment_status_events st
       where st.entry_id = e.entry_id
       order by st.version desc
       limit 1
    ),
    'documents', coalesce((
      select jsonb_agg(jsonb_build_object(
        'document_id', d.document_id, 'document_type', d.document_type,
        'version', d.version, 'upload_status', latest.upload_status,
        'scan_status', latest.scan_status, 'validation_status', latest.validation_status,
        'updated_at', latest.created_at
      ) order by d.document_type, d.version)
        from public.direct_entry_document_versions d
        join lateral (
          select ev.upload_status, ev.scan_status, ev.validation_status, ev.created_at
            from public.direct_entry_document_events ev
           where ev.document_id = d.document_id
           order by ev.version desc
           limit 1
        ) latest on true
       where d.candidate_id = e.candidate_id
    ), '[]'::jsonb),
    'payment', case when p.entry_id is null then null else jsonb_build_object(
      'state', p.state, 'version', p.version
    ) end
  )
  from public.direct_entries e
  left join public.direct_entry_payments p on p.entry_id = e.entry_id
  where e.entry_id = p_entry_id
$function$;

revoke all on function public.direct_entry_entry_snapshot(uuid)
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Worker Identity Profile Create, Attach Project, and Profile Summary
-- -----------------------------------------------------------------------------

create or replace function public.worker_identity_create_profile(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_payload jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_key text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_allow_without_cccd boolean := false;
  v_cccd_12 text := null;
  v_display_name text;
  v_dob date := null;
  v_gender text := null;
  v_phone text := null;
  v_address text := null;
  v_issued_at date := null;
  v_issued_place text := null;
  v_canonical_payload jsonb;
  v_prior jsonb;
  v_inspect jsonb;
  v_created jsonb;
  v_worker_id uuid;
  v_result jsonb;
begin
  if not public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id) then
    raise exception 'WORKER_IDENTITY_INTAKE_DENIED' using errcode = '42501';
  end if;

  if v_key is null or pg_catalog.length(v_key) > 128 then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'WORKER_PROFILE_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  if public.direct_entry_contains_authority(p_payload) then
    raise exception 'CLIENT_AUTHORITY_FIELD_FORBIDDEN' using errcode = '22023';
  end if;

  if p_payload ?| array['worker_code', 'identity_status', 'merged_into_worker_id', 'profile_candidate_id', 'version', 'worker_id'] then
    raise exception 'WORKER_PROFILE_FIELD_FORBIDDEN' using errcode = '22023';
  end if;

  if (p_payload - array[
    'national_id', 'display_name', 'date_of_birth', 'gender',
    'phone', 'address', 'national_id_issued_at', 'national_id_issued_place',
    'allow_without_national_id'
  ]) <> '{}'::jsonb then
    raise exception 'WORKER_PROFILE_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  if p_payload ? 'allow_without_national_id' then
    if jsonb_typeof(p_payload->'allow_without_national_id') <> 'boolean' then
      raise exception 'WORKER_PROFILE_PAYLOAD_INVALID' using errcode = '22023';
    end if;
    v_allow_without_cccd := (p_payload->>'allow_without_national_id')::boolean;
  end if;

  if v_allow_without_cccd
     and (
       not (p_payload ? 'national_id')
       or jsonb_typeof(p_payload->'national_id') = 'null'
       or (
         jsonb_typeof(p_payload->'national_id') = 'string'
         and nullif(pg_catalog.btrim(p_payload->>'national_id'), '') is null
       )
     ) then
    v_cccd_12 := null;
  else
    if not (p_payload ? 'national_id') or jsonb_typeof(p_payload->'national_id') <> 'string' then
      raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
    end if;
    v_cccd_12 := public.worker_identity_normalize_cccd_12(p_payload->>'national_id');
    if v_cccd_12 is null then
      raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
    end if;
  end if;

  if not (p_payload ? 'display_name') or jsonb_typeof(p_payload->'display_name') <> 'string' then
    raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;
  v_display_name := pg_catalog.regexp_replace(
    pg_catalog.btrim(normalize(p_payload->>'display_name', NFC)),
    '\s+', ' ', 'g'
  );
  if pg_catalog.length(v_display_name) not between 1 and 256 or v_display_name ~ '[[:cntrl:]]' then
    raise exception 'WORKER_DISPLAY_NAME_INVALID' using errcode = '22023';
  end if;

  if p_payload ? 'date_of_birth' and jsonb_typeof(p_payload->'date_of_birth') <> 'null' then
    if jsonb_typeof(p_payload->'date_of_birth') <> 'string' then
      raise exception 'WORKER_DATE_OF_BIRTH_INVALID' using errcode = '22023';
    end if;
    v_dob := public.worker_identity__internal_parse_iso_date(p_payload->>'date_of_birth', 'WORKER_DATE_OF_BIRTH_INVALID');
  end if;

  if p_payload ? 'gender' and jsonb_typeof(p_payload->'gender') <> 'null' then
    if jsonb_typeof(p_payload->'gender') <> 'string' then
      raise exception 'WORKER_GENDER_INVALID' using errcode = '22023';
    end if;
    v_gender := nullif(pg_catalog.btrim(p_payload->>'gender'), '');
    if v_gender is not null and v_gender not in ('MALE', 'FEMALE', 'OTHER') then
      raise exception 'WORKER_GENDER_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_payload ? 'phone' and jsonb_typeof(p_payload->'phone') <> 'null' then
    if jsonb_typeof(p_payload->'phone') <> 'string' then
      raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
    end if;
    v_phone := nullif(pg_catalog.btrim(p_payload->>'phone'), '');
    if v_phone is not null and (pg_catalog.length(v_phone) > 64 or v_phone ~ '[[:cntrl:]]') then
      raise exception 'WORKER_PHONE_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_payload ? 'address' and jsonb_typeof(p_payload->'address') <> 'null' then
    if jsonb_typeof(p_payload->'address') <> 'string' then
      raise exception 'WORKER_ADDRESS_INVALID' using errcode = '22023';
    end if;
    v_address := nullif(pg_catalog.btrim(p_payload->>'address'), '');
    if v_address is not null and (pg_catalog.length(v_address) > 1024 or v_address ~ '[[:cntrl:]]') then
      raise exception 'WORKER_ADDRESS_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_payload ? 'national_id_issued_at' and jsonb_typeof(p_payload->'national_id_issued_at') <> 'null' then
    if jsonb_typeof(p_payload->'national_id_issued_at') <> 'string' then
      raise exception 'WORKER_ISSUED_AT_INVALID' using errcode = '22023';
    end if;
    v_issued_at := public.worker_identity__internal_parse_iso_date(p_payload->>'national_id_issued_at', 'WORKER_ISSUED_AT_INVALID');
  end if;

  if p_payload ? 'national_id_issued_place' and jsonb_typeof(p_payload->'national_id_issued_place') <> 'null' then
    if jsonb_typeof(p_payload->'national_id_issued_place') <> 'string' then
      raise exception 'WORKER_ISSUED_PLACE_INVALID' using errcode = '22023';
    end if;
    v_issued_place := nullif(pg_catalog.btrim(p_payload->>'national_id_issued_place'), '');
    if v_issued_place is not null and (pg_catalog.length(v_issued_place) > 256 or v_issued_place ~ '[[:cntrl:]]') then
      raise exception 'WORKER_ISSUED_PLACE_INVALID' using errcode = '22023';
    end if;
  end if;

  v_canonical_payload := pg_catalog.jsonb_build_object(
    'national_id', v_cccd_12,
    'display_name', v_display_name,
    'date_of_birth', case when v_dob is null then null else pg_catalog.to_char(v_dob, 'YYYY-MM-DD') end,
    'gender', v_gender,
    'phone', v_phone,
    'address', v_address,
    'national_id_issued_at', case when v_issued_at is null then null else pg_catalog.to_char(v_issued_at, 'YYYY-MM-DD') end,
    'national_id_issued_place', v_issued_place
  ) || case
    when v_allow_without_cccd then pg_catalog.jsonb_build_object('allow_without_national_id', true)
    else '{}'::jsonb
  end;

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id,
    'worker_identity_create',
    v_key,
    public.direct_entry_payload_hash(v_canonical_payload)
  );
  if v_prior is not null then
    return v_prior || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  if v_cccd_12 is not null then
    perform pg_catalog.pg_advisory_xact_lock(public.worker_identity_cccd_lock_key(v_cccd_12));

    v_inspect := public.worker_identity__internal_inspect_cccd(v_cccd_12);
    if v_inspect->>'status' = 'NEEDS_RECONCILIATION' then
      raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED' using errcode = 'PT409';
    end if;

    if v_inspect->>'status' = 'EXISTING_PROFILE' then
      v_worker_id := (v_inspect->>'worker_id')::uuid;
      v_result := pg_catalog.jsonb_build_object(
        'outcome', 'EXISTING_PROFILE',
        'created', false,
        'replayed', false,
        'profile', public.worker_identity__internal_build_profile_summary(
          p_auth_subject, p_app_user_id, v_worker_id, true
        )
      );
      perform public.direct_entry_idempotency_finish(
        p_app_user_id, 'worker_identity_create', v_key, v_result
      );
      return v_result;
    end if;

    v_created := public.worker_identity_create_profile_guarded(
      'PENDING_VERIFICATION',
      v_display_name,
      v_cccd_12,
      'CCCD_12',
      v_dob,
      v_gender,
      v_phone,
      v_address,
      v_issued_at,
      v_issued_place,
      null,
      p_app_user_id,
      'INTAKE_CREATE',
      null,
      null
    );
  else
    -- Worker B without own CCCD (borrowing holder A's CCCD at episode attach):
    -- always create an independent LEGACY_UNVERIFIED profile with NULL national_id.
    v_created := public.worker_identity_create_profile_guarded(
      'LEGACY_UNVERIFIED',
      v_display_name,
      null,
      null,
      v_dob,
      v_gender,
      v_phone,
      v_address,
      v_issued_at,
      v_issued_place,
      null,
      p_app_user_id,
      'INTAKE_CREATE',
      null,
      null
    );
  end if;
  v_worker_id := (v_created->>'worker_id')::uuid;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'worker_identity_create', 'entry_create',
    v_worker_id::text, 'own', 'APPLIED', null, array['worker_profile_created']
  );

  v_result := pg_catalog.jsonb_build_object(
    'outcome', 'CREATED',
    'created', true,
    'replayed', false,
    'profile', public.worker_identity__internal_build_profile_summary(
      p_auth_subject, p_app_user_id, v_worker_id, true
    )
  );
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'worker_identity_create', v_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.worker_identity_create_profile(uuid, uuid, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_create_profile(uuid, uuid, jsonb, text)
  to service_role;

create or replace function public.worker_identity_attach_project(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_worker_id uuid,
  p_payload jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_key text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_auth_date date := public.direct_entry_authorization_date();
  v_authz_managed boolean := false;
  v_worker_id uuid;
  v_wp public.worker_profiles%rowtype;
  v_peek_nid_kind text;
  v_peek_nid_norm text;
  v_peek_merged uuid;
  v_peek_cccd text;
  v_inspect jsonb;
  v_project_id text;
  v_first_work_date date;
  v_recruiter_id uuid;
  v_requested_team_id uuid := null;
  v_requested_provider text := null;
  v_labor_type text;
  v_provider_type text;
  v_team_id uuid;
  v_vendor_id text;
  v_collaborator_id text := null;
  v_employment_status text := 'ON';
  v_leave_date date := null;
  v_leave_reason_text text := null;
  v_submission_state text := 'SUBMITTED';
  v_assignment_kind text := 'STANDARD';
  v_requested_loan_home_entry_id uuid := null;
  v_loan_home_entry_id uuid := null;
  v_loan_counts_for_recruitment_kpi boolean := true;
  v_is_zero_kpi_loan boolean := false;
  v_home record;
  v_loan_home_candidates uuid[] := '{}'::uuid[];
  v_loan_home_count integer := 0;
  v_general_note text := null;
  v_is_borrowed_id boolean := false;
  v_borrowed_holder_full_name text := null;
  v_borrowed_holder_cccd_normalized text := null;
  v_borrowed_holder_cccd_hash text := null;
  v_payment jsonb;
  v_payment_state text := null;
  v_account_number text := null;
  v_bank_id text := null;
  v_bank_name text := null;
  v_account_holder_name text := null;
  v_trim_chars text := E' \t\n\r' || chr(11) || chr(12) || chr(160) || chr(5760)
    || chr(8192) || chr(8193) || chr(8194) || chr(8195) || chr(8196) || chr(8197)
    || chr(8198) || chr(8199) || chr(8200) || chr(8201) || chr(8202) || chr(8232)
    || chr(8233) || chr(8239) || chr(8287) || chr(12288) || chr(65279);
  v_create_auth text;
  v_prior jsonb;
  v_canonical_payload jsonb;
  v_existing_ep record;
  v_visible boolean := false;
  v_year integer;
  v_sequence integer;
  v_employee_code text;
  v_worker_details jsonb;
  v_submission_id uuid := gen_random_uuid();
  v_candidate_id uuid;
  v_entry_id uuid;
  v_revision_id uuid;
  v_submission_revision_id uuid;
  v_entry_transfer record;
  v_conflicting_episode jsonb := null;
  v_reconciliation_hold_id uuid := null;
  v_result jsonb;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if p_worker_id is null then
    raise exception 'WORKER_PROFILE_ID_REQUIRED' using errcode = '22023';
  end if;
  if v_key is null or pg_catalog.length(v_key) > 128 then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
  end if;
  if public.direct_entry_contains_authority(p_payload) then
    raise exception 'CLIENT_AUTHORITY_FIELD_FORBIDDEN' using errcode = '22023';
  end if;
  if (p_payload - array[
    'project_id', 'first_work_date', 'recruiter_id', 'team_id', 'provider_type',
    'collaborator_id', 'labor_type', 'employment_status', 'leave_date',
    'leave_reason_text', 'general_note', 'payment', 'submission_state',
    'assignment_kind', 'loan_home_entry_id', 'loan_counts_for_recruitment_kpi',
    'is_borrowed_id', 'borrowed_holder_full_name', 'borrowed_holder_cccd'
  ]) <> '{}'::jsonb then
    raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  if p_payload ? 'is_borrowed_id' and jsonb_typeof(p_payload->'is_borrowed_id') <> 'null' then
    if jsonb_typeof(p_payload->'is_borrowed_id') <> 'boolean' then
      raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
    end if;
    v_is_borrowed_id := (p_payload->>'is_borrowed_id')::boolean;
  end if;

  if v_is_borrowed_id then
    if not (p_payload ? 'borrowed_holder_full_name')
       or jsonb_typeof(p_payload->'borrowed_holder_full_name') <> 'string' then
      raise exception 'BORROWED_HOLDER_NAME_REQUIRED' using errcode = '22023';
    end if;
    v_borrowed_holder_full_name := pg_catalog.regexp_replace(
      pg_catalog.btrim(normalize(p_payload->>'borrowed_holder_full_name', NFC)),
      '\s+', ' ', 'g'
    );
    if pg_catalog.length(v_borrowed_holder_full_name) not between 1 and 256
       or v_borrowed_holder_full_name ~ '[[:cntrl:]]' then
      raise exception 'BORROWED_HOLDER_NAME_REQUIRED' using errcode = '22023';
    end if;

    if not (p_payload ? 'borrowed_holder_cccd')
       or jsonb_typeof(p_payload->'borrowed_holder_cccd') <> 'string' then
      raise exception 'BORROWED_HOLDER_CCCD_INVALID' using errcode = '22023';
    end if;
    v_borrowed_holder_cccd_normalized := public.worker_identity_normalize_cccd_12(
      p_payload->>'borrowed_holder_cccd'
    );
    if v_borrowed_holder_cccd_normalized is null then
      raise exception 'BORROWED_HOLDER_CCCD_INVALID' using errcode = '22023';
    end if;
    v_borrowed_holder_cccd_hash := public.direct_entry__internal_cccd_sha256(
      v_borrowed_holder_cccd_normalized
    );
  else
    if (
      p_payload ? 'borrowed_holder_full_name'
      and jsonb_typeof(p_payload->'borrowed_holder_full_name') <> 'null'
      and not (
        jsonb_typeof(p_payload->'borrowed_holder_full_name') = 'string'
        and nullif(pg_catalog.btrim(p_payload->>'borrowed_holder_full_name'), '') is null
      )
    ) or (
      p_payload ? 'borrowed_holder_cccd'
      and jsonb_typeof(p_payload->'borrowed_holder_cccd') <> 'null'
      and not (
        jsonb_typeof(p_payload->'borrowed_holder_cccd') = 'string'
        and nullif(pg_catalog.btrim(p_payload->>'borrowed_holder_cccd'), '') is null
      )
    ) then
      raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
    end if;
  end if;

  v_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id);
  if v_worker_id is null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if jsonb_typeof(p_payload->'project_id') <> 'string' then
    raise exception 'PROJECT_NOT_ACTIVE' using errcode = '22023';
  end if;
  v_project_id := nullif(pg_catalog.btrim(p_payload->>'project_id'), '');
  if v_project_id is null
     or v_project_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or not exists (
       select 1 from public.direct_entry_projects p
        where p.project_id = v_project_id and p.active
     ) then
    raise exception 'PROJECT_NOT_ACTIVE' using errcode = '22023';
  end if;

  if jsonb_typeof(p_payload->'first_work_date') <> 'string' then
    raise exception 'PROFILE_DATE_INVALID' using errcode = '22023';
  end if;
  v_first_work_date := public.worker_identity__internal_parse_iso_date(
    p_payload->>'first_work_date', 'PROFILE_DATE_INVALID'
  );
  if v_first_work_date is null then
    raise exception 'PROFILE_DATE_INVALID' using errcode = '22023';
  end if;

  if not public.direct_entry_actor_can_access_project(p_app_user_id, v_project_id) then
    raise exception 'PROJECT_SCOPE_DENIED' using errcode = '42501';
  end if;

  v_create_auth := public.direct_entry_create_authority(
    p_auth_subject, p_app_user_id, v_project_id, v_first_work_date
  );

  if jsonb_typeof(p_payload->'recruiter_id') <> 'string'
     or coalesce(p_payload->>'recruiter_id', '') !~*
        '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception 'RECRUITER_NOT_ACTIVE' using errcode = '22023';
  end if;
  v_recruiter_id := (p_payload->>'recruiter_id')::uuid;
  v_is_zero_kpi_loan := coalesce(
    jsonb_typeof(p_payload->'assignment_kind') = 'string'
    and pg_catalog.upper(pg_catalog.btrim(p_payload->>'assignment_kind')) = 'TEMPORARY_LOAN'
    and jsonb_typeof(p_payload->'loan_counts_for_recruitment_kpi') = 'boolean'
    and not (p_payload->>'loan_counts_for_recruitment_kpi')::boolean,
    false
  );
  if not v_is_zero_kpi_loan and not exists (
    select 1 from public.recruiters r
     where r.recruiter_id = v_recruiter_id and r.active
  ) then
    raise exception 'RECRUITER_NOT_ACTIVE' using errcode = '22023';
  end if;

  if p_payload ? 'team_id' and jsonb_typeof(p_payload->'team_id') <> 'null' then
    if jsonb_typeof(p_payload->'team_id') <> 'string'
       or coalesce(p_payload->>'team_id', '') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception 'RECRUITER_MEMBERSHIP_INVALID' using errcode = '22023';
    end if;
    v_requested_team_id := (p_payload->>'team_id')::uuid;
  end if;

  if p_payload ? 'provider_type' and jsonb_typeof(p_payload->'provider_type') <> 'null' then
    if jsonb_typeof(p_payload->'provider_type') <> 'string' then
      raise exception 'PROVIDER_TYPE_INVALID' using errcode = '22023';
    end if;
    v_requested_provider := pg_catalog.lower(pg_catalog.btrim(p_payload->>'provider_type'));
    if v_requested_provider not in ('hrp', 'vendor', 'ctv') then
      raise exception 'PROVIDER_TYPE_INVALID' using errcode = '22023';
    end if;
  end if;

  if (p_payload ? 'collaborator_id')
     and jsonb_typeof(p_payload->'collaborator_id') not in ('string', 'null') then
    raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  if v_is_zero_kpi_loan then
    v_team_id := v_requested_team_id;
    v_provider_type := v_requested_provider;
    v_vendor_id := null;
    v_collaborator_id := case when jsonb_typeof(p_payload->'collaborator_id') = 'string'
      then nullif(pg_catalog.btrim(p_payload->>'collaborator_id'), '') else null end;
  else
    select rs.provider_type, rs.team_id, rs.vendor_id
      into v_provider_type, v_team_id, v_vendor_id
      from public.direct_entry__internal_resolve_recruiter_source(
        v_recruiter_id, '22023', 'RECRUITER_MEMBERSHIP_INVALID', 'RECRUITER_MEMBERSHIP_INVALID'
      ) rs;

    if v_requested_team_id is not null and v_requested_team_id is distinct from v_team_id then
      raise exception 'RECRUITER_MEMBERSHIP_INVALID' using errcode = '22023';
    end if;

    if v_requested_provider = 'vendor' and v_provider_type <> 'vendor' then
      raise exception 'RECRUITER_MEMBERSHIP_INVALID' using errcode = '22023';
    elsif v_requested_provider in ('hrp', 'ctv') and v_provider_type <> 'hrp' then
      raise exception 'RECRUITER_MEMBERSHIP_INVALID' using errcode = '22023';
    end if;

    v_collaborator_id := public.direct_entry_resolve_entry_collaborator_id(
      case when jsonb_typeof(p_payload->'collaborator_id') = 'string'
        then p_payload->>'collaborator_id' else null end,
      v_provider_type,
      true
    );
    if v_requested_provider = 'ctv' and v_collaborator_id is null then
      raise exception 'COLLABORATOR_REQUIRED' using errcode = '22023';
    end if;
  end if;

  if jsonb_typeof(p_payload->'labor_type') <> 'string' then
    raise exception 'LABOR_TYPE_INVALID' using errcode = '22023';
  end if;
  v_labor_type := nullif(pg_catalog.btrim(p_payload->>'labor_type'), '');
  if v_labor_type is null or not public.direct_entry_is_active_labor_type(v_labor_type) then
    raise exception 'LABOR_TYPE_INVALID' using errcode = '22023';
  end if;

  if p_payload ? 'submission_state' and jsonb_typeof(p_payload->'submission_state') <> 'null' then
    if jsonb_typeof(p_payload->'submission_state') <> 'string' then
      raise exception 'SUBMISSION_STATE_INVALID' using errcode = '22023';
    end if;
    v_submission_state := pg_catalog.upper(pg_catalog.btrim(p_payload->>'submission_state'));
    if v_submission_state not in ('SUBMITTED', 'DRAFT') then
      raise exception 'SUBMISSION_STATE_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_payload ? 'employment_status' and jsonb_typeof(p_payload->'employment_status') <> 'null' then
    if jsonb_typeof(p_payload->'employment_status') <> 'string' then
      raise exception 'EMPLOYMENT_STATUS_INVALID' using errcode = '22023';
    end if;
    v_employment_status := pg_catalog.upper(pg_catalog.btrim(p_payload->>'employment_status'));
    if v_employment_status not in ('ON', 'UNCONFIRMED', 'OFF') then
      raise exception 'EMPLOYMENT_STATUS_INVALID' using errcode = '22023';
    end if;
  end if;

  if v_employment_status = 'OFF' then
    if v_create_auth <> 'manager' then
      select coalesce(u.authz_managed, false)
        into v_authz_managed
        from public.direct_entry_app_users u
       where u.app_user_id = p_app_user_id;

      if not coalesce(v_authz_managed, false) or not (
        public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'employment_status.apply', 'ALL', null)
        or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'employment_status.apply', 'OWN', null)
      ) then
        raise exception 'CAPABILITY_DENIED' using errcode = '42501';
      end if;
    end if;

    if jsonb_typeof(p_payload->'leave_date') <> 'string' then
      raise exception 'OFF_REQUIRES_DATE_AND_REASON' using errcode = '22023';
    end if;
    v_leave_date := public.worker_identity__internal_parse_iso_date(
      p_payload->>'leave_date', 'OFF_REQUIRES_DATE_AND_REASON'
    );
    v_leave_reason_text := case when jsonb_typeof(p_payload->'leave_reason_text') = 'string'
      then nullif(pg_catalog.btrim(p_payload->>'leave_reason_text'), '') else null end;
    if v_leave_date is null
       or v_leave_date < v_first_work_date
       or v_leave_date > v_auth_date
       or v_leave_reason_text is null
       or pg_catalog.length(v_leave_reason_text) > 4000 then
      raise exception 'OFF_REQUIRES_DATE_AND_REASON' using errcode = '22023';
    end if;
  elsif (p_payload ? 'leave_date' and jsonb_typeof(p_payload->'leave_date') <> 'null')
        or (p_payload ? 'leave_reason_text' and jsonb_typeof(p_payload->'leave_reason_text') <> 'null') then
    raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  if p_payload ? 'assignment_kind' and jsonb_typeof(p_payload->'assignment_kind') <> 'null' then
    if jsonb_typeof(p_payload->'assignment_kind') <> 'string' then
      raise exception 'ASSIGNMENT_KIND_INVALID' using errcode = '22023';
    end if;
    v_assignment_kind := pg_catalog.upper(pg_catalog.btrim(p_payload->>'assignment_kind'));
    if v_assignment_kind not in ('STANDARD', 'TEMPORARY_LOAN') then
      raise exception 'ASSIGNMENT_KIND_INVALID' using errcode = '22023';
    end if;
  end if;

  if p_payload ? 'loan_home_entry_id' and jsonb_typeof(p_payload->'loan_home_entry_id') <> 'null' then
    if jsonb_typeof(p_payload->'loan_home_entry_id') <> 'string'
       or coalesce(p_payload->>'loan_home_entry_id', '') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception 'LOAN_HOME_ENTRY_INVALID' using errcode = '22023';
    end if;
    v_requested_loan_home_entry_id := (p_payload->>'loan_home_entry_id')::uuid;
  end if;

  if p_payload ? 'loan_counts_for_recruitment_kpi'
     and jsonb_typeof(p_payload->'loan_counts_for_recruitment_kpi') <> 'null' then
    if jsonb_typeof(p_payload->'loan_counts_for_recruitment_kpi') <> 'boolean' then
      raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
    end if;
    v_loan_counts_for_recruitment_kpi := (p_payload->>'loan_counts_for_recruitment_kpi')::boolean;
  end if;

  if v_assignment_kind <> 'TEMPORARY_LOAN' and not v_loan_counts_for_recruitment_kpi then
    raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  if v_assignment_kind = 'STANDARD' and v_requested_loan_home_entry_id is not null then
    raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
  end if;

  if v_assignment_kind = 'TEMPORARY_LOAN' then
    if v_loan_counts_for_recruitment_kpi
       and (v_provider_type <> 'hrp' or v_collaborator_id is not null) then
      raise exception 'LOAN_INTERNAL_HRP_ONLY' using errcode = '22023';
    end if;
    if v_employment_status <> 'ON' then
      raise exception 'LOAN_REQUIRES_ACTIVE_STATUS' using errcode = '22023';
    end if;
  end if;

  if p_payload ? 'general_note' and jsonb_typeof(p_payload->'general_note') <> 'null' then
    if jsonb_typeof(p_payload->'general_note') <> 'string' then
      raise exception 'GENERAL_NOTE_TOO_LONG' using errcode = '22023';
    end if;
    v_general_note := nullif(pg_catalog.btrim(p_payload->>'general_note'), '');
    if v_general_note is not null and pg_catalog.length(v_general_note) > 4000 then
      raise exception 'GENERAL_NOTE_TOO_LONG' using errcode = '22023';
    end if;
  end if;

  v_payment := nullif(p_payload->'payment', 'null'::jsonb);
  if v_payment is not null then
    if jsonb_typeof(v_payment) <> 'object'
       or (v_payment - array['state', 'account_number', 'bank_id', 'bank_name', 'account_holder_name']) <> '{}'::jsonb
       or not (v_payment ? 'state') then
      raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
    end if;
    v_payment_state := v_payment->>'state';
    if v_payment_state not in ('omitted', 'unknown', 'intentionally_blank', 'provided') then
      raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
    end if;
    v_account_number := nullif(pg_catalog.btrim(v_payment->>'account_number', v_trim_chars), '');
    v_bank_id := nullif(pg_catalog.btrim(v_payment->>'bank_id'), '');
    v_bank_name := nullif(pg_catalog.btrim(v_payment->>'bank_name', v_trim_chars), '');
    v_account_holder_name := nullif(pg_catalog.btrim(v_payment->>'account_holder_name', v_trim_chars), '');
    if (v_payment ? 'account_number' and jsonb_typeof(v_payment->'account_number') not in ('string', 'null'))
       or (v_payment ? 'bank_id' and jsonb_typeof(v_payment->'bank_id') not in ('string', 'null'))
       or (v_payment ? 'bank_name' and jsonb_typeof(v_payment->'bank_name') not in ('string', 'null'))
       or (v_payment ? 'account_holder_name' and jsonb_typeof(v_payment->'account_holder_name') not in ('string', 'null'))
       or (v_account_number is not null and (pg_catalog.length(v_account_number) not between 1 and 64 or v_account_number ~ '[[:cntrl:]]'))
       or (v_bank_name is not null and (pg_catalog.length(v_bank_name) not between 1 and 256 or v_bank_name ~ '[[:cntrl:]]'))
       or (v_account_holder_name is not null and (pg_catalog.length(v_account_holder_name) not between 1 and 256 or v_account_holder_name ~ '[[:cntrl:]]'))
       or (v_bank_id is not null and v_bank_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$') then
      raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
    end if;
    if v_bank_id is not null and not exists (
      select 1 from public.direct_entry_banks b
       where b.bank_id = v_bank_id and b.active
    ) then
      raise exception 'BANK_NOT_ACTIVE' using errcode = '22023';
    end if;
    if v_payment_state <> 'provided' then
      if v_account_number is not null or v_bank_id is not null or v_bank_name is not null or v_account_holder_name is not null then
        raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
      end if;
    elsif v_account_number is null and v_bank_name is null and v_account_holder_name is null then
      if v_bank_id is not null then
        raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
      end if;
      v_payment_state := 'omitted';
    end if;
  end if;

  v_canonical_payload := pg_catalog.jsonb_build_object(
    'worker_id', v_worker_id,
    'project_id', v_project_id,
    'first_work_date', pg_catalog.to_char(v_first_work_date, 'YYYY-MM-DD'),
    'recruiter_id', v_recruiter_id,
    'team_id', v_team_id,
    'provider_type', v_provider_type,
    'collaborator_id', v_collaborator_id,
    'labor_type', v_labor_type,
    'employment_status', v_employment_status,
    'leave_date', case when v_leave_date is null then null else pg_catalog.to_char(v_leave_date, 'YYYY-MM-DD') end,
    'leave_reason_text', v_leave_reason_text,
    'submission_state', v_submission_state,
    'general_note', v_general_note,
    'payment', v_payment,
    'assignment_kind', v_assignment_kind,
    'loan_home_entry_id', v_requested_loan_home_entry_id,
    'loan_counts_for_recruitment_kpi', v_loan_counts_for_recruitment_kpi
  ) || case
    when v_is_borrowed_id then pg_catalog.jsonb_build_object(
      'is_borrowed_id', true,
      'borrowed_holder_full_name', v_borrowed_holder_full_name,
      'borrowed_holder_cccd_hash', v_borrowed_holder_cccd_hash
    )
    else '{}'::jsonb
  end;

  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id,
    'worker_identity_attach_project',
    v_key,
    public.direct_entry_payload_hash(v_canonical_payload)
  );
  if v_prior is not null then
    return v_prior || pg_catalog.jsonb_build_object('replayed', true);
  end if;

  -- Global lock order: advisory(worker_cccd:...) -> advisory(worker_identity:...) -> worker_profiles FOR UPDATE -> direct_entries ORDER BY entry_id ASC
  select wp.national_id_kind, wp.national_id_normalized, wp.merged_into_worker_id
    into v_peek_nid_kind, v_peek_nid_norm, v_peek_merged
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id;

  if not found or v_peek_merged is not null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_peek_cccd := case when v_peek_nid_kind = 'CCCD_12' then v_peek_nid_norm else null end;
  if v_peek_cccd is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_peek_cccd, 0)
    );
    perform public.worker_identity__internal_lock_cccds(array[v_peek_cccd]);
  else
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_worker_id::text, 0)
    );
  end if;

  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = v_worker_id
   for update;

  if not found or v_wp.merged_into_worker_id is not null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if (case when v_wp.national_id_kind = 'CCCD_12' then v_wp.national_id_normalized else null end)
     is distinct from v_peek_cccd then
    raise exception 'VERSION_CONFLICT' using errcode = '40001';
  end if;

  if v_wp.national_id_kind = 'CCCD_12' and v_wp.national_id_normalized is not null then
    v_inspect := public.worker_identity__internal_inspect_cccd(v_wp.national_id_normalized);
    if v_inspect->>'status' = 'NEEDS_RECONCILIATION' then
      raise exception 'WORKER_IDENTITY_REVIEW_REQUIRED' using errcode = 'PT409';
    end if;
  end if;

  perform 1
    from public.direct_entries e
   where e.worker_id = v_worker_id
   order by e.entry_id asc
   for update;

  select e.entry_id,
         e.employee_code,
         e.submission_id,
         e.created_by_user_id,
         e.intake_confirmation_status,
         e.intake_confirmed_at,
         e.transfer_source_entry_id,
         e.assignment_kind,
         e.loan_home_entry_id,
         e.counts_for_recruitment_kpi,
         e.loan_counts_for_recruitment_kpi,
         e.is_borrowed_id,
         e.borrowed_holder_full_name,
         e.borrowed_holder_cccd_normalized,
         s.state as submission_state
    into v_existing_ep
    from public.direct_entries e
    join public.direct_entry_submissions s
      on s.submission_id = e.submission_id
   where e.worker_id = v_worker_id
     and e.project_id = v_project_id
     and e.first_work_date = v_first_work_date
     and e.deleted_at is null
     and e.voided_at is null
     and s.state in ('SUBMITTED', 'DRAFT', 'REVIEW')
   order by
     case when s.state = 'SUBMITTED' then 0 when s.state = 'REVIEW' then 1 else 2 end asc,
     e.created_at asc,
     e.entry_id asc
   limit 1;

  if found then
    v_visible := (v_existing_ep.submission_state <> 'DRAFT')
      or (v_existing_ep.created_by_user_id = p_app_user_id)
      or public.worker_identity__internal_has_global_view(p_app_user_id);

    v_result := pg_catalog.jsonb_build_object(
      'outcome', 'EXISTING_EPISODE',
      'created', false,
      'replayed', false,
      'worker_id', v_worker_id,
      'worker_code', v_wp.worker_code,
      'entry_id', case when v_visible then v_existing_ep.entry_id else null end,
      'employee_code', case when v_visible then v_existing_ep.employee_code else null end,
      'submission_id', case when v_visible then v_existing_ep.submission_id else null end,
      'submission_state', v_existing_ep.submission_state,
      'project_id', v_project_id,
      'first_work_date', pg_catalog.to_char(v_first_work_date, 'YYYY-MM-DD'),
      'visible', v_visible,
      'intake_confirmation_status', case when v_visible then v_existing_ep.intake_confirmation_status else null end,
      'intake_confirmed_at', case
        when v_visible and v_existing_ep.intake_confirmed_at is not null
          then pg_catalog.to_char(v_existing_ep.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
        else null
      end,
      'transfer_source_entry_id', case when v_visible then v_existing_ep.transfer_source_entry_id else null end,
      'assignment_kind', case when v_visible then v_existing_ep.assignment_kind else null end,
      'loan_home_entry_id', case when v_visible then v_existing_ep.loan_home_entry_id else null end,
      'counts_for_recruitment_kpi', case when v_visible then v_existing_ep.counts_for_recruitment_kpi else null end,
      'loan_counts_for_recruitment_kpi', case when v_visible then v_existing_ep.loan_counts_for_recruitment_kpi else null end,
      'is_borrowed_id', case when v_visible then v_existing_ep.is_borrowed_id else null end,
      'borrowed_holder_full_name', case when v_visible then v_existing_ep.borrowed_holder_full_name else null end,
      'borrowed_holder_cccd_masked', case
        when v_visible then public.direct_entry__internal_mask_borrowed_cccd(v_existing_ep.borrowed_holder_cccd_normalized)
        else null
      end,
      'conflicting_episode', null,
      'reconciliation_hold_id', null
    );
    perform public.direct_entry_idempotency_finish(
      p_app_user_id, 'worker_identity_attach_project', v_key, v_result
    );
    return v_result;
  end if;

  if v_assignment_kind = 'TEMPORARY_LOAN' then
    if exists (
      select 1
        from public.direct_entries e
        join public.direct_entry_submissions s
          on s.submission_id = e.submission_id
       where e.worker_id = v_worker_id
         and e.project_id = v_project_id
         and e.deleted_at is null
         and e.voided_at is null
         and s.state = 'SUBMITTED'
         and coalesce((
           select ev.status
             from public.direct_entry_employment_status_events ev
            where ev.entry_id = e.entry_id
              and not exists (
                select 1
                  from public.direct_entry_employment_status_events sup
                 where sup.supersedes_event_id = ev.event_id
              )
            order by ev.effective_date desc, ev.version desc
            limit 1
         ), 'UNCONFIRMED') = 'ON'
    ) then
      raise exception 'LOAN_ALREADY_ACTIVE_AT_PROJECT' using errcode = 'PT409';
    end if;

    select coalesce(pg_catalog.array_agg(cand.entry_id order by cand.entry_id asc), '{}'::uuid[]),
           count(*)::integer
      into v_loan_home_candidates, v_loan_home_count
      from (
        select e.entry_id
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
         where e.worker_id = v_worker_id
           and e.deleted_at is null
           and e.voided_at is null
           and s.state = 'SUBMITTED'
           and e.assignment_kind = 'STANDARD'
           and e.project_id is distinct from v_project_id
           and e.first_work_date <= v_auth_date
           and coalesce((
             select ev.status
               from public.direct_entry_employment_status_events ev
              where ev.entry_id = e.entry_id
                and ev.effective_date <= v_auth_date
                and not exists (
                  select 1
                    from public.direct_entry_employment_status_events sup
                   where sup.supersedes_event_id = ev.event_id
                )
              order by ev.effective_date desc, ev.version desc
              limit 1
           ), 'UNCONFIRMED') = 'ON'
      ) cand;

    if v_requested_loan_home_entry_id is not null then
      if not (v_requested_loan_home_entry_id = any(v_loan_home_candidates)) then
        raise exception 'LOAN_HOME_ENTRY_NOT_ACTIVE' using errcode = '22023';
      end if;
      v_loan_home_entry_id := v_requested_loan_home_entry_id;
    elsif v_loan_home_count = 0 then
      raise exception 'LOAN_HOME_ENTRY_REQUIRED' using errcode = '22023';
    elsif v_loan_home_count > 1 then
      raise exception 'LOAN_HOME_ENTRY_AMBIGUOUS' using errcode = 'PT409';
    else
      v_loan_home_entry_id := v_loan_home_candidates[1];
    end if;
  end if;

  if v_is_zero_kpi_loan then
    select h.recruiter_id, h.team_id, h.provider_type, h.vendor_id, h.collaborator_id
      into v_home
      from public.direct_entries h
     where h.entry_id = v_loan_home_entry_id;

    if not found
       or v_home.recruiter_id is distinct from v_recruiter_id
       or (v_requested_team_id is not null and v_requested_team_id is distinct from v_home.team_id)
       or (
         v_requested_provider is not null
         and not (
           (v_home.provider_type = 'vendor' and v_requested_provider = 'vendor')
           or (v_home.provider_type = 'hrp' and v_home.collaborator_id is not null
               and v_requested_provider in ('ctv', 'hrp'))
           or (v_home.provider_type = 'hrp' and v_home.collaborator_id is null
               and v_requested_provider = 'hrp')
         )
       )
       or v_collaborator_id is distinct from v_home.collaborator_id then
      raise exception 'LOAN_ZERO_KPI_RECRUITER_LOCKED' using errcode = '22023';
    end if;

    v_team_id := v_home.team_id;
    v_provider_type := v_home.provider_type;
    v_vendor_id := v_home.vendor_id;
    v_collaborator_id := v_home.collaborator_id;
  end if;

  perform public.worker_identity__internal_assert_no_closed_episode_overlap(
    v_worker_id,
    case when v_wp.national_id_kind = 'CCCD_12' then v_wp.national_id_normalized else null end,
    v_first_work_date,
    case when v_employment_status = 'OFF' then v_leave_date else null end,
    null,
    null,
    null,
    case when v_assignment_kind = 'TEMPORARY_LOAN' then v_project_id else null end
  );

  v_year := extract(year from v_first_work_date)::integer;
  insert into public.direct_entry_employee_code_counters (employee_year, last_sequence)
    values (v_year, 0)
    on conflict (employee_year) do nothing;

  update public.direct_entry_employee_code_counters
     set last_sequence = last_sequence + 1
   where employee_year = v_year
     and last_sequence < 999999
   returning last_sequence into v_sequence;

  if not found then
    raise exception 'EMPLOYEE_CODE_SEQUENCE_EXHAUSTED' using errcode = '22023';
  end if;

  v_employee_code := 'hrp-' || v_year::text || '-' || pg_catalog.lpad(v_sequence::text, 6, '0');

  -- INVARIANT: worker_details always reflects worker B's own profile, NEVER holder A's borrowed CCCD.
  v_worker_details := pg_catalog.jsonb_build_object(
    'display_name', v_wp.display_name,
    'gender', case when v_wp.gender in ('MALE', 'FEMALE', 'OTHER')
      then pg_catalog.jsonb_build_object('state', 'provided', 'value', v_wp.gender)
      else '{"state":"omitted"}'::jsonb end,
    'date_of_birth', case when v_wp.date_of_birth is not null
      then pg_catalog.jsonb_build_object('state', 'provided', 'value', pg_catalog.to_char(v_wp.date_of_birth, 'YYYY-MM-DD'))
      else '{"state":"omitted"}'::jsonb end,
    'national_id', case when v_wp.national_id_normalized is not null
      then pg_catalog.jsonb_build_object('state', 'provided', 'value', v_wp.national_id_normalized)
      else '{"state":"omitted"}'::jsonb end,
    'national_id_issued_at', case when v_wp.national_id_issued_at is not null
      then pg_catalog.jsonb_build_object('state', 'provided', 'value', pg_catalog.to_char(v_wp.national_id_issued_at, 'YYYY-MM-DD'))
      else '{"state":"omitted"}'::jsonb end,
    'national_id_issued_place', pg_catalog.jsonb_build_object(
      'state', 'provided',
      'value', coalesce(nullif(pg_catalog.btrim(v_wp.national_id_issued_place), ''), 'Bộ Công An')
    ),
    'address', case when nullif(pg_catalog.btrim(coalesce(v_wp.address, '')), '') is not null
      then pg_catalog.jsonb_build_object('state', 'provided', 'value', pg_catalog.btrim(v_wp.address))
      else '{"state":"omitted"}'::jsonb end,
    'phone', case when nullif(pg_catalog.btrim(coalesce(v_wp.phone, '')), '') is not null
      then pg_catalog.jsonb_build_object('state', 'provided', 'value', pg_catalog.btrim(v_wp.phone))
      else '{"state":"omitted"}'::jsonb end
  );

  if not public.direct_entry_valid_worker_details(v_worker_details) then
    raise exception 'WORKER_PROFILE_SNAPSHOT_INVALID' using errcode = '22023';
  end if;

  insert into public.direct_entry_submissions (
    submission_id, created_by_user_id, state, submitted_at
  ) values (
    v_submission_id,
    p_app_user_id,
    v_submission_state,
    case when v_submission_state = 'SUBMITTED' then now() else null end
  );

  insert into public.direct_entry_candidates default values
    returning candidate_id into v_candidate_id;

  insert into public.direct_entries (
    submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
    employee_code, worker_details, recruiter_id, team_id, provider_type,
    vendor_id, collaborator_id, labor_type, general_note, worker_id,
    assignment_kind, loan_home_entry_id,
    intake_confirmation_status, transfer_source_entry_id,
    counts_for_recruitment_kpi, loan_counts_for_recruitment_kpi,
    is_borrowed_id, borrowed_holder_full_name, borrowed_holder_cccd_normalized, borrowed_holder_cccd_hash
  ) values (
    v_submission_id, v_candidate_id, p_app_user_id, v_project_id, v_first_work_date,
    v_employee_code, v_worker_details, v_recruiter_id, v_team_id, v_provider_type,
    v_vendor_id, v_collaborator_id, v_labor_type, v_general_note, v_worker_id,
    v_assignment_kind, v_loan_home_entry_id,
    case when v_assignment_kind = 'TEMPORARY_LOAN' then 'PENDING' else 'CONFIRMED' end,
    case when v_assignment_kind = 'TEMPORARY_LOAN' then v_loan_home_entry_id else null end,
    case when v_assignment_kind = 'TEMPORARY_LOAN' then false else true end,
    case when v_assignment_kind = 'TEMPORARY_LOAN' then v_loan_counts_for_recruitment_kpi else true end,
    v_is_borrowed_id, v_borrowed_holder_full_name, v_borrowed_holder_cccd_normalized, v_borrowed_holder_cccd_hash
  ) returning entry_id into v_entry_id;

  if v_employment_status = 'OFF' then
    perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', 'true', true);
  end if;

  insert into public.direct_entry_employment_status_events (
    entry_id, status, effective_date, version, actor_user_id, reason_id
  ) values (
    v_entry_id,
    case when v_employment_status = 'UNCONFIRMED' then 'UNCONFIRMED' else 'ON' end,
    v_first_work_date,
    1,
    p_app_user_id,
    null
  );

  if v_employment_status = 'OFF' then
    perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', '', true);

    insert into public.direct_entry_employment_status_events (
      entry_id, status, effective_date, leave_date, leave_reason_text,
      version, actor_user_id, reason_id
    ) values (
      v_entry_id, 'OFF', v_leave_date, v_leave_date, v_leave_reason_text,
      2, p_app_user_id, null
    );
  end if;

  if v_submission_state = 'SUBMITTED' then
    perform public.worker_identity__internal_auto_link_worker_account_entry(v_entry_id);
  end if;

  if v_payment_state is not null and v_payment_state <> 'omitted' then
    insert into public.direct_entry_payments (
      entry_id, state, account_number, bank_id, bank_name, account_holder_name
    ) values (
      v_entry_id, v_payment_state, v_account_number, v_bank_id, v_bank_name, v_account_holder_name
    );
  end if;

  if v_wp.national_id_kind = 'CCCD_12' and v_wp.national_id_normalized is not null then
    insert into public.direct_entry_cccd_reconciliations (
      entry_id, candidate_id, status, entered_national_id
    ) values (
      v_entry_id, v_candidate_id, 'PENDING', v_wp.national_id_normalized
    )
    on conflict (entry_id) do update
      set entered_national_id = excluded.entered_national_id,
          updated_at = pg_catalog.clock_timestamp();
  end if;

  perform public.worker_identity__internal_register_entry_alias(
    v_worker_id, v_entry_id, v_employee_code
  );

  v_revision_id := public.direct_entry_write_revision(
    v_entry_id, p_app_user_id, null, null,
    public.direct_entry_entry_snapshot(v_entry_id), 1
  );

  v_submission_revision_id := public.direct_entry_write_submission_revision(
    v_submission_id, p_app_user_id, null, null,
    pg_catalog.jsonb_build_object(
      'state', v_submission_state,
      'version', 1,
      'entry_count', 1,
      'submitted_at', case when v_submission_state = 'SUBMITTED' then now() else null end
    ),
    1
  );

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, revision_id, submission_revision_id, changed_fields
  ) values (
    p_auth_subject,
    p_app_user_id,
    'worker_identity_attach_project',
    'entry_create',
    v_entry_id::text,
    case when v_create_auth = 'manager' then 'project' else 'own' end,
    'APPLIED',
    null,
    v_revision_id,
    v_submission_revision_id,
    array['entry_created', 'worker_id_linked']
      || case when v_is_borrowed_id then array['borrowed_id']::text[] else '{}'::text[] end
  );

  select e.intake_confirmation_status,
         e.intake_confirmed_at,
         e.transfer_source_entry_id,
         e.assignment_kind,
         e.loan_home_entry_id,
         e.counts_for_recruitment_kpi,
         e.loan_counts_for_recruitment_kpi
    into v_entry_transfer
    from public.direct_entries e
   where e.entry_id = v_entry_id;

  if v_entry_transfer.transfer_source_entry_id is not null then
    select pg_catalog.jsonb_build_object(
             'entry_id', src.entry_id,
             'project_id', src.project_id,
             'project_name', p.display_name
           )
      into v_conflicting_episode
      from public.direct_entries src
      join public.direct_entry_projects p
        on p.project_id = src.project_id
     where src.entry_id = v_entry_transfer.transfer_source_entry_id;
  end if;

  select h.hold_id
    into v_reconciliation_hold_id
    from public.worker_identity_review_holds h
   where h.target_entry_id = v_entry_id
     and h.hold_status = 'OPEN'
     and h.hold_reason = 'AMBIGUOUS_MULTI_SOURCE_TRANSFER'
   limit 1;

  v_result := pg_catalog.jsonb_build_object(
    'outcome', 'CREATED',
    'created', true,
    'replayed', false,
    'worker_id', v_worker_id,
    'worker_code', v_wp.worker_code,
    'entry_id', v_entry_id,
    'employee_code', v_employee_code,
    'submission_id', v_submission_id,
    'submission_state', v_submission_state,
    'project_id', v_project_id,
    'first_work_date', pg_catalog.to_char(v_first_work_date, 'YYYY-MM-DD'),
    'visible', true,
    'intake_confirmation_status', v_entry_transfer.intake_confirmation_status,
    'intake_confirmed_at', case
      when v_entry_transfer.intake_confirmed_at is not null
        then pg_catalog.to_char(v_entry_transfer.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'transfer_source_entry_id', v_entry_transfer.transfer_source_entry_id,
    'assignment_kind', v_entry_transfer.assignment_kind,
    'loan_home_entry_id', v_entry_transfer.loan_home_entry_id,
    'counts_for_recruitment_kpi', v_entry_transfer.counts_for_recruitment_kpi,
    'loan_counts_for_recruitment_kpi', v_entry_transfer.loan_counts_for_recruitment_kpi,
    'is_borrowed_id', v_is_borrowed_id,
    'borrowed_holder_full_name', v_borrowed_holder_full_name,
    'borrowed_holder_cccd_masked', public.direct_entry__internal_mask_borrowed_cccd(v_borrowed_holder_cccd_normalized),
    'conflicting_episode', v_conflicting_episode,
    'reconciliation_hold_id', v_reconciliation_hold_id
  );
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'worker_identity_attach_project', v_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.worker_identity_attach_project(uuid, uuid, uuid, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_attach_project(uuid, uuid, uuid, jsonb, text)
  to service_role;

create or replace function public.worker_identity__internal_build_profile_summary(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_worker_id uuid,
  p_active_only_episodes boolean default true
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_wp public.worker_profiles%rowtype;
  v_can_intake boolean := false;
  v_in_scope boolean := false;
  v_global_view boolean := false;
  v_authz_managed boolean := false;
  v_tl_team_id uuid := null;
  v_priv_auth text := null;
  v_cccd_locked boolean := false;
  v_episode_count integer := 0;
  v_episodes jsonb := '[]'::jsonb;
  v_loan_home_candidates jsonb := '[]'::jsonb;
  v_today_vn date := public.direct_entry_authorization_date();
  v_can_view_full_phone boolean := false;
  v_phone_masked boolean := false;
begin
  select wp.*
    into v_wp
    from public.worker_profiles wp
   where wp.worker_id = p_worker_id;

  if not found then
    return null;
  end if;

  v_can_intake := public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id);
  v_in_scope := public.worker_identity__internal_can_view_profile(p_auth_subject, p_app_user_id, v_wp.worker_id);
  v_global_view := public.worker_identity__internal_has_global_view(p_app_user_id);
  v_priv_auth := public.worker_identity__internal_can_privileged_edit_profile(p_auth_subject, p_app_user_id, p_worker_id);
  v_cccd_locked := public.worker_identity__internal_profile_cccd_locked(p_worker_id);
  v_can_view_full_phone := public.worker_identity__internal_can_view_full_phone(p_auth_subject, p_app_user_id, v_wp.worker_id);
  v_phone_masked := (v_wp.phone is not null and not v_can_view_full_phone);

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  begin
    v_tl_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_tl_team_id := null;
  end;

  with visible_episodes as (
    select e.entry_id,
           e.employee_code,
           e.project_id,
           coalesce(pr.display_name, e.project_id) as project_name,
           e.first_work_date,
           e.submission_id,
           s.state as submission_state,
           coalesce(st.status, 'ON') as employment_status,
           e.labor_type,
           e.provider_type,
           e.recruiter_id,
           e.team_id,
           e.version,
           e.created_at,
           e.assignment_kind,
           e.loan_home_entry_id,
           e.is_borrowed_id,
           e.borrowed_holder_full_name,
           e.borrowed_holder_cccd_normalized
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      left join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      left join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.version desc
         limit 1
      ) st on true
     where e.worker_id = p_worker_id
       and e.deleted_at is null
       and e.voided_at is null
       and (
         v_global_view
         or e.created_by_user_id = p_app_user_id
         or (
           s.state <> 'DRAFT'
           and (
             public.direct_entry_actor_can_access_project(p_app_user_id, e.project_id)
             or (v_tl_team_id is not null and e.team_id = v_tl_team_id)
             or (
               coalesce(v_authz_managed, false)
               and e.team_id is not null
               and (
                 public.direct_entry_authz__internal_has_paired_capability(
                   p_app_user_id, 'entry_privileged_edit', 'CONTEXT_TEAM', e.team_id::text
                 )
                 or public.direct_entry_authz__internal_has_paired_capability(
                   p_app_user_id, 'change_review', 'CONTEXT_TEAM', e.team_id::text
                 )
               )
             )
           )
         )
       )
  )
  select count(*)::integer,
         coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'entry_id', ep.entry_id,
               'employee_code', ep.employee_code,
               'project_id', ep.project_id,
               'project_name', ep.project_name,
               'first_work_date', pg_catalog.to_char(ep.first_work_date, 'YYYY-MM-DD'),
               'submission_id', ep.submission_id,
               'submission_state', ep.submission_state,
               'employment_status', ep.employment_status,
               'labor_type', ep.labor_type,
               'provider_type', ep.provider_type,
               'recruiter_id', ep.recruiter_id,
               'team_id', ep.team_id,
               'version', ep.version,
               'created_at', ep.created_at,
               'assignment_kind', ep.assignment_kind,
               'loan_home_entry_id', ep.loan_home_entry_id,
               'is_borrowed_id', ep.is_borrowed_id,
               'borrowed_holder_full_name', ep.borrowed_holder_full_name,
               'borrowed_holder_cccd_masked', public.direct_entry__internal_mask_borrowed_cccd(ep.borrowed_holder_cccd_normalized)
             )
             order by ep.first_work_date desc, ep.created_at desc, ep.entry_id desc
           ) filter (where not coalesce(p_active_only_episodes, true) or ep.employment_status <> 'OFF'),
           '[]'::jsonb
         )
    into v_episode_count, v_episodes
    from visible_episodes ep;

  if v_can_intake then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'entry_id', hc.entry_id,
                 'project_id', hc.project_id,
                 'project_name', hc.project_name,
                 'first_work_date', pg_catalog.to_char(hc.first_work_date, 'YYYY-MM-DD'),
                 'recruiter_id', hc.recruiter_id,
                 'recruiter_display_name', hc.recruiter_display_name,
                 'provider_type', hc.provider_type,
                 'team_id', hc.team_id,
                 'collaborator_id', hc.collaborator_id,
                 'collaborator_display_name', hc.collaborator_display_name,
                 'vendor_id', hc.vendor_id,
                 'vendor_display_name', hc.vendor_display_name
               )
               order by hc.first_work_date desc, hc.entry_id asc
             ),
             '[]'::jsonb
           )
      into v_loan_home_candidates
      from (
        select e.entry_id,
               e.project_id,
               coalesce(pr.display_name, e.project_id) as project_name,
               e.first_work_date,
               e.recruiter_id,
               coalesce(op.full_name, rc.display_name) as recruiter_display_name,
               e.provider_type,
               e.team_id,
               e.collaborator_id,
               co.display_name as collaborator_display_name,
               e.vendor_id,
               vd.display_name as vendor_display_name
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
          left join public.direct_entry_projects pr
            on pr.project_id = e.project_id
          left join public.recruiters rc
            on rc.recruiter_id = e.recruiter_id
          left join lateral (
            select p.full_name
              from public.organization_persons p
             where p.recruiter_id = e.recruiter_id
               and p.status = 'ACTIVE'
             order by p.person_id
             limit 1
          ) op on true
          left join public.collaborators co
            on co.collaborator_id = e.collaborator_id
          left join public.vendors vd
            on vd.vendor_id = e.vendor_id
         where e.worker_id = p_worker_id
           and e.deleted_at is null
           and e.voided_at is null
           and s.state = 'SUBMITTED'
           and e.assignment_kind = 'STANDARD'
           and e.first_work_date <= v_today_vn
           and coalesce((
             select ev.status
               from public.direct_entry_employment_status_events ev
              where ev.entry_id = e.entry_id
                and ev.effective_date <= v_today_vn
                and not exists (
                  select 1
                    from public.direct_entry_employment_status_events sup
                   where sup.supersedes_event_id = ev.event_id
                )
              order by ev.effective_date desc, ev.version desc
              limit 1
           ), 'UNCONFIRMED') = 'ON'
      ) hc;
  end if;

  return pg_catalog.jsonb_build_object(
    'worker_id', v_wp.worker_id,
    'worker_code', v_wp.worker_code,
    'identity_status', v_wp.identity_status,
    'display_name', v_wp.display_name,
    'date_of_birth', case when v_in_scope and v_wp.date_of_birth is not null then pg_catalog.to_char(v_wp.date_of_birth, 'YYYY-MM-DD') else null end,
    'gender', v_wp.gender,
    'phone', case when v_phone_masked then public.worker_identity__internal_mask_phone(v_wp.phone) else v_wp.phone end,
    'phone_masked', v_phone_masked,
    'address', case when v_in_scope then v_wp.address else null end,
    'national_id_kind', v_wp.national_id_kind,
    'national_id', case when v_can_intake and v_in_scope then v_wp.national_id_normalized else null end,
    'national_id_masked', public.worker_identity__internal_mask_cccd(v_wp.national_id_normalized),
    'cccd_ref', case when v_wp.national_id_kind = 'CCCD_12' then public.worker_identity__internal_cccd_ref(v_wp.national_id_normalized) else null end,
    'national_id_issued_at', case when v_in_scope and v_wp.national_id_issued_at is not null then pg_catalog.to_char(v_wp.national_id_issued_at, 'YYYY-MM-DD') else null end,
    'national_id_issued_place', case when v_in_scope then v_wp.national_id_issued_place else null end,
    'version', v_wp.version,
    'cccd_locked', v_cccd_locked,
    'created_at', v_wp.created_at,
    'updated_at', v_wp.updated_at,
    'allowed_actions', pg_catalog.jsonb_build_object(
      'can_intake_edit', (v_can_intake and v_wp.merged_into_worker_id is null),
      'can_privileged_edit', (v_priv_auth is not null and v_wp.merged_into_worker_id is null),
      'can_privileged_edit_cccd', (v_priv_auth is not null and not v_cccd_locked and v_wp.merged_into_worker_id is null),
      'can_attach_project', (v_can_intake and v_wp.merged_into_worker_id is null)
    ),
    'episode_count', v_episode_count,
    'active_episodes', v_episodes,
    'loan_home_candidates', v_loan_home_candidates
  );
end;
$function$;

revoke all on function public.worker_identity__internal_build_profile_summary(uuid, uuid, uuid, boolean)
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. Direct Entry Full-Profile Batch, Privileged Edit, Read, Directory & Search
-- -----------------------------------------------------------------------------

create or replace function public.direct_entry_create_full_profile_batch(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_contract_version text,
  p_rows jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authz_managed boolean := false;
  v_auth_date date := public.direct_entry_authorization_date();
  v_row jsonb;
  v_worker_input jsonb;
  v_worker_details jsonb;
  v_payment jsonb;
  v_employment jsonb;
  v_note jsonb;
  v_state text;
  v_project_id text;
  v_recruiter_id uuid;
  v_first_work_date date;
  v_employee_code text;
  v_labor_type text;
  v_display_name text;
  v_general_note text;
  v_is_borrowed_id boolean;
  v_borrowed_holder_full_name text;
  v_borrowed_holder_cccd_normalized text;
  v_borrowed_holder_cccd_hash text;
  v_payment_state text;
  v_account_number text;
  v_bank_id text;
  v_bank_name text;
  v_account_holder_name text;
  v_status text;
  v_leave_date date;
  v_leave_reason_text text;
  v_provider_type text;
  v_team_id uuid;
  v_vendor_id text;
  v_collaborator_id text;
  v_worker_id uuid;
  v_created_profile jsonb;
  v_count integer;
  v_submission_id uuid := gen_random_uuid();
  v_candidate_id uuid;
  v_entry_id uuid;
  v_reason_id uuid;
  v_revision_id uuid;
  v_submission_revision_id uuid;
  v_trim_chars text := E' \t\n\r' || chr(11) || chr(12) || chr(160) || chr(5760)
    || chr(8192) || chr(8193) || chr(8194) || chr(8195) || chr(8196) || chr(8197)
    || chr(8198) || chr(8199) || chr(8200) || chr(8201) || chr(8202) || chr(8232)
    || chr(8233) || chr(8239) || chr(8287) || chr(12288) || chr(65279);
  v_entry_ids jsonb := '[]'::jsonb;
  v_codes text[] := '{}';
  v_national_ids text[] := '{}';
  v_national_id text;
  v_has_payment boolean := false;
  v_has_status boolean := false;
  v_prior jsonb;
  v_hash text;
  v_result jsonb;
begin
  if p_contract_version is null
     or p_contract_version not in ('worker-profile/1.0', 'worker-profile/1.2') then
    raise exception 'CONTRACT_VERSION_UNSUPPORTED' using errcode = '22023';
  end if;
  if p_idempotency_key is null
     or p_idempotency_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or jsonb_typeof(p_rows) <> 'array'
     or jsonb_array_length(p_rows) not between 1 and 100 then
    raise exception 'BATCH_INVALID' using errcode = '22023';
  end if;
  for v_row in select value from jsonb_array_elements(p_rows) loop
    if jsonb_typeof(v_row) <> 'object'
       or v_row - array[
         'project_id','first_work_date','employee_code','recruiter_id','labor_type','collaborator_id',
         'display_name','worker_details','general_note','payment','employment',
         'is_borrowed_id','borrowed_holder_full_name','borrowed_holder_cccd'
       ] <> '{}'::jsonb
       or ((v_row ? 'collaborator_id') and jsonb_typeof(v_row->'collaborator_id') not in ('string','null')) then
      raise exception 'BATCH_INVALID' using errcode = '22023';
    end if;
    if v_row ? 'payment'
       and coalesce(v_row->'payment'->>'state', 'omitted') <> 'omitted'
       and not (
         v_row->'payment'->>'state' = 'provided'
         and nullif(btrim(v_row->'payment'->>'account_number', v_trim_chars), '') is null
         and nullif(btrim(v_row->'payment'->>'bank_name', v_trim_chars), '') is null
         and nullif(btrim(v_row->'payment'->>'account_holder_name', v_trim_chars), '') is null
         and nullif(btrim(v_row->'payment'->>'bank_id'), '') is null
       ) then
      v_has_payment := true;
    end if;
    if coalesce(v_row->'employment'->>'initial_status', '') = 'OFF' then
      v_has_status := true;
    end if;
  end loop;

  select count(*)::int into v_count
    from jsonb_array_elements(p_rows) as e(value)
   where public.direct_entry_create_authority(
           p_auth_subject, p_app_user_id, e.value->>'project_id',
           case when coalesce(e.value->>'first_work_date','') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
             then (e.value->>'first_work_date')::date end
         ) <> 'manager';

  if v_has_status and v_count > 0 then
    perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

    select coalesce(u.authz_managed, false)
      into v_authz_managed
      from public.direct_entry_app_users u
     where u.app_user_id = p_app_user_id;

    if not coalesce(v_authz_managed, false) or not (
      public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'employment_status.apply', 'ALL', null)
      or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'employment_status.apply', 'OWN', null)
    ) then
      raise exception 'capability denied' using errcode = '42501';
    end if;
  end if;

  v_hash := public.direct_entry_payload_hash(jsonb_build_object(
    'contract_version', p_contract_version, 'rows', p_rows
  ));
  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id, 'full_profile_batch_create', p_idempotency_key, v_hash
  );
  if v_prior is not null then
    return v_prior || jsonb_build_object('replayed', true);
  end if;

  perform public.worker_identity__internal_lock_cccds(
    (
      select pg_catalog.array_agg(r.value->'worker_details'->'national_id'->>'value')
        from pg_catalog.jsonb_array_elements(p_rows) as r(value)
       where jsonb_typeof(r.value) = 'object'
         and jsonb_typeof(r.value->'worker_details') = 'object'
         and jsonb_typeof(r.value->'worker_details'->'national_id') = 'object'
         and r.value->'worker_details'->'national_id'->>'state' = 'provided'
         and jsonb_typeof(r.value->'worker_details'->'national_id'->'value') = 'string'
    )
  );

  insert into public.direct_entry_submissions (submission_id, created_by_user_id)
    values (v_submission_id, p_app_user_id);
  v_reason_id := null;

  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_is_borrowed_id := false;
    v_borrowed_holder_full_name := null;
    v_borrowed_holder_cccd_normalized := null;
    v_borrowed_holder_cccd_hash := null;

    if v_row ? 'is_borrowed_id' and jsonb_typeof(v_row->'is_borrowed_id') <> 'null' then
      if jsonb_typeof(v_row->'is_borrowed_id') <> 'boolean' then
        raise exception 'BATCH_INVALID' using errcode = '22023';
      end if;
      v_is_borrowed_id := (v_row->>'is_borrowed_id')::boolean;
    end if;

    if v_is_borrowed_id then
      if not (v_row ? 'borrowed_holder_full_name')
         or jsonb_typeof(v_row->'borrowed_holder_full_name') <> 'string' then
        raise exception 'BORROWED_HOLDER_NAME_REQUIRED' using errcode = '22023';
      end if;
      v_borrowed_holder_full_name := pg_catalog.regexp_replace(
        pg_catalog.btrim(normalize(v_row->>'borrowed_holder_full_name', NFC)),
        '\s+', ' ', 'g'
      );
      if pg_catalog.length(v_borrowed_holder_full_name) not between 1 and 256
         or v_borrowed_holder_full_name ~ '[[:cntrl:]]' then
        raise exception 'BORROWED_HOLDER_NAME_REQUIRED' using errcode = '22023';
      end if;
      if not (v_row ? 'borrowed_holder_cccd')
         or jsonb_typeof(v_row->'borrowed_holder_cccd') <> 'string' then
        raise exception 'BORROWED_HOLDER_CCCD_INVALID' using errcode = '22023';
      end if;
      v_borrowed_holder_cccd_normalized := public.worker_identity_normalize_cccd_12(
        v_row->>'borrowed_holder_cccd'
      );
      if v_borrowed_holder_cccd_normalized is null then
        raise exception 'BORROWED_HOLDER_CCCD_INVALID' using errcode = '22023';
      end if;
      v_borrowed_holder_cccd_hash := public.direct_entry__internal_cccd_sha256(
        v_borrowed_holder_cccd_normalized
      );
    else
      if (
        v_row ? 'borrowed_holder_full_name'
        and jsonb_typeof(v_row->'borrowed_holder_full_name') <> 'null'
        and not (
          jsonb_typeof(v_row->'borrowed_holder_full_name') = 'string'
          and nullif(pg_catalog.btrim(v_row->>'borrowed_holder_full_name'), '') is null
        )
      ) or (
        v_row ? 'borrowed_holder_cccd'
        and jsonb_typeof(v_row->'borrowed_holder_cccd') <> 'null'
        and not (
          jsonb_typeof(v_row->'borrowed_holder_cccd') = 'string'
          and nullif(pg_catalog.btrim(v_row->>'borrowed_holder_cccd'), '') is null
        )
      ) then
        raise exception 'BATCH_INVALID' using errcode = '22023';
      end if;
    end if;

    if v_row ? 'worker_details' and jsonb_typeof(v_row->'worker_details') <> 'object' then
      raise exception 'BATCH_INVALID' using errcode = '22023';
    end if;
    v_worker_input := coalesce(v_row->'worker_details', '{}'::jsonb);
    if v_worker_input - array[
      'gender','date_of_birth','national_id','national_id_issued_at',
      'national_id_issued_place','address','phone'
    ] <> '{}'::jsonb then
      raise exception 'BATCH_INVALID' using errcode = '22023';
    end if;

    v_project_id := v_row->>'project_id';
    v_recruiter_id := case
      when coalesce(v_row->>'recruiter_id','') ~*
        '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      then (v_row->>'recruiter_id')::uuid else null end;
    v_employee_code := v_row->>'employee_code';
    v_labor_type := v_row->>'labor_type';
    v_display_name := v_row->>'display_name';
    begin
      if coalesce(v_row->>'first_work_date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        raise exception 'invalid date';
      end if;
      v_first_work_date := (v_row->>'first_work_date')::date;
      if to_char(v_first_work_date, 'YYYY-MM-DD') <> v_row->>'first_work_date' then
        raise exception 'invalid date';
      end if;
    exception when others then
      raise exception 'PROFILE_DATE_INVALID' using errcode = '22023';
    end;

    if v_project_id is null or v_project_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
       or not exists (
         select 1 from public.direct_entry_projects p
          where p.project_id = v_project_id and p.active
       ) then
      raise exception 'PROJECT_NOT_ACTIVE' using errcode = '22023';
    end if;
    if v_recruiter_id is null or not exists (
      select 1 from public.recruiters r
       where r.recruiter_id = v_recruiter_id and r.active
    ) then
      raise exception 'RECRUITER_NOT_ACTIVE' using errcode = '22023';
    end if;
    if v_employee_code is null then
      raise exception 'BATCH_INVALID' using errcode = '22023';
    elsif v_employee_code ~ '^hrp-[0-9]{4}-[0-9]+$'
       and v_employee_code !~ '^hrp-[0-9]{4}-[0-9]{6}$' then
      raise exception 'EMPLOYEE_CODE_LEGACY_QUARANTINE' using errcode = '22023';
    elsif v_employee_code !~ '^hrp-[0-9]{4}-[0-9]{6}$' then
      raise exception 'BATCH_INVALID' using errcode = '22023';
    elsif substring(v_employee_code from 5 for 4) <> to_char(v_first_work_date, 'YYYY') then
      raise exception 'EMPLOYEE_CODE_YEAR' using errcode = '22023';
    end if;
    if v_employee_code = any(v_codes) then
      raise exception 'EMPLOYEE_CODE_DUPLICATE' using errcode = '22023';
    end if;
    v_codes := array_append(v_codes, v_employee_code);

    if p_contract_version = 'worker-profile/1.2' then
      if v_row ? 'display_name'
         and jsonb_typeof(v_row->'display_name') not in ('string', 'null') then
        raise exception 'BATCH_INVALID' using errcode = '22023';
      end if;
      v_display_name := coalesce(btrim(v_display_name, v_trim_chars), '');
      if length(v_display_name) > 256
         or (
           not v_is_borrowed_id
           and (
             coalesce(v_worker_input->'national_id'->>'state', '') <> 'provided'
             or coalesce(v_worker_input->'national_id'->>'value', '') !~ '^[0-9]{12}$'
             or v_worker_input->'national_id'->>'value' = '000000000000'
           )
         )
         or (
           v_is_borrowed_id
           and coalesce(v_worker_input->'national_id'->>'state', '') = 'provided'
           and (
             coalesce(v_worker_input->'national_id'->>'value', '') !~ '^[0-9]{12}$'
             or v_worker_input->'national_id'->>'value' = '000000000000'
           )
         )
         or coalesce(v_row->'employment'->>'initial_status', 'ON') = 'OFF'
         or (v_labor_type is not null and not public.direct_entry_is_active_labor_type(v_labor_type)) then
        raise exception 'BATCH_INVALID' using errcode = '22023';
      end if;
    elsif v_display_name is null or length(btrim(v_display_name)) not between 1 and 256
       or (v_labor_type is not null and not public.direct_entry_is_active_labor_type(v_labor_type)) then
      raise exception 'BATCH_INVALID' using errcode = '22023';
    end if;
    v_worker_details := jsonb_build_object(
      'display_name', v_display_name,
      'gender', coalesce(v_worker_input->'gender', '{"state":"omitted"}'::jsonb),
      'date_of_birth', coalesce(v_worker_input->'date_of_birth', '{"state":"omitted"}'::jsonb),
      'national_id', coalesce(v_worker_input->'national_id', '{"state":"omitted"}'::jsonb),
      'national_id_issued_at', coalesce(v_worker_input->'national_id_issued_at', '{"state":"omitted"}'::jsonb),
      'national_id_issued_place', '{"state":"provided","value":"Bộ Công An"}'::jsonb,
      'address', coalesce(v_worker_input->'address', '{"state":"omitted"}'::jsonb),
      'phone', coalesce(v_worker_input->'phone', '{"state":"omitted"}'::jsonb)
    );
    if not public.direct_entry_valid_worker_details(v_worker_details) then
      raise exception 'BATCH_INVALID' using errcode = '22023';
    end if;
    v_national_id := case
      when v_worker_details->'national_id'->>'state' = 'provided'
      then v_worker_details->'national_id'->>'value'
      else null
    end;
    if v_national_id is not null then
      v_national_ids := array_append(v_national_ids, v_national_id);
    end if;

    select rs.provider_type, rs.team_id, rs.vendor_id
      into v_provider_type, v_team_id, v_vendor_id
      from public.direct_entry__internal_resolve_recruiter_source(
        v_recruiter_id, '22023', 'RECRUITER_MEMBERSHIP_INVALID', 'RECRUITER_MEMBERSHIP_INVALID'
      ) rs;
    v_collaborator_id := public.direct_entry_resolve_entry_collaborator_id(
      case when jsonb_typeof(v_row->'collaborator_id') = 'string' then v_row->>'collaborator_id' else null end,
      v_provider_type,
      true
    );

    v_note := coalesce(v_row->'general_note', '{"state":"omitted"}'::jsonb);
    if jsonb_typeof(v_note) <> 'object'
       or v_note - array['state','value'] <> '{}'::jsonb
       or not (v_note ? 'state') then
      raise exception 'BATCH_INVALID' using errcode = '22023';
    end if;
    v_state := v_note->>'state';
    if v_state = 'provided' then
      v_general_note := v_note->>'value';
      if jsonb_typeof(v_note->'value') <> 'string'
         or not (v_note ? 'value')
         or length(btrim(v_general_note)) not between 1 and 4000 then
        raise exception 'GENERAL_NOTE_TOO_LONG' using errcode = '22023';
      end if;
    elsif v_state = 'omitted' then
      if v_note ? 'value' then
        raise exception 'BATCH_INVALID' using errcode = '22023';
      end if;
      v_general_note := null;
    else
      raise exception 'BATCH_INVALID' using errcode = '22023';
    end if;

    v_payment := nullif(v_row->'payment', 'null'::jsonb);
    v_payment_state := null;
    v_account_number := null;
    v_bank_id := null;
    v_bank_name := null;
    v_account_holder_name := null;
    if v_payment is not null then
      if jsonb_typeof(v_payment) <> 'object'
         or v_payment - array['state','account_number','bank_id','bank_name','account_holder_name'] <> '{}'::jsonb
         or not (v_payment ? 'state') then
        raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
      end if;
      v_payment_state := v_payment->>'state';
      if v_payment_state not in ('omitted','unknown','intentionally_blank','provided') then
        raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
      end if;
      v_account_number := nullif(btrim(v_payment->>'account_number', v_trim_chars), '');
      v_bank_id := nullif(btrim(v_payment->>'bank_id'), '');
      v_bank_name := nullif(btrim(v_payment->>'bank_name', v_trim_chars), '');
      v_account_holder_name := nullif(
        btrim(v_payment->>'account_holder_name', v_trim_chars), ''
      );
      if (v_payment ? 'account_number' and jsonb_typeof(v_payment->'account_number') not in ('string','null'))
         or (v_payment ? 'bank_id' and jsonb_typeof(v_payment->'bank_id') not in ('string','null'))
         or (v_payment ? 'bank_name' and jsonb_typeof(v_payment->'bank_name') not in ('string','null'))
         or (v_payment ? 'account_holder_name' and jsonb_typeof(v_payment->'account_holder_name') not in ('string','null'))
         or (v_account_number is not null and (length(v_account_number) not between 1 and 64
           or v_account_number ~ '[[:cntrl:]]'))
         or (v_bank_name is not null and (length(v_bank_name) not between 1 and 256
           or v_bank_name ~ '[[:cntrl:]]'))
         or (v_account_holder_name is not null and
           (length(v_account_holder_name) not between 1 and 256
             or v_account_holder_name ~ '[[:cntrl:]]'))
         or (v_bank_id is not null and
           v_bank_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$') then
        raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
      end if;
      if v_bank_id is not null and not exists (
        select 1 from public.direct_entry_banks b
         where b.bank_id = v_bank_id and b.active
      ) then
        raise exception 'BANK_NOT_ACTIVE' using errcode = '22023';
      end if;
      if v_payment_state <> 'provided' then
        if v_account_number is not null or v_bank_id is not null or v_bank_name is not null
           or v_account_holder_name is not null then
          raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
        end if;
      elsif v_account_number is null and v_bank_name is null and v_account_holder_name is null then
        if v_bank_id is not null then
          raise exception 'PAYMENT_DETAILS_INVALID' using errcode = '22023';
        end if;
        v_payment_state := 'omitted';
      end if;
    end if;

    v_employment := nullif(v_row->'employment', 'null'::jsonb);
    v_status := null;
    v_leave_date := null;
    v_leave_reason_text := null;
    if v_employment is not null then
      if jsonb_typeof(v_employment) <> 'object'
         or v_employment - array['initial_status','leave_date','leave_reason_text'] <> '{}'::jsonb
         or not (v_employment ? 'initial_status') then
        raise exception 'BATCH_INVALID' using errcode = '22023';
      end if;
      v_status := v_employment->>'initial_status';
      if v_status not in ('UNCONFIRMED','ON','OFF') then
        raise exception 'BATCH_INVALID' using errcode = '22023';
      end if;
      if v_status = 'OFF' then
        begin
          if coalesce(v_employment->>'leave_date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
            raise exception 'invalid date';
          end if;
          v_leave_date := (v_employment->>'leave_date')::date;
          if to_char(v_leave_date, 'YYYY-MM-DD') <> v_employment->>'leave_date' then
            raise exception 'invalid date';
          end if;
        exception when others then
          raise exception 'OFF_REQUIRES_DATE_AND_REASON' using errcode = '22023';
        end;
        v_leave_reason_text := v_employment->>'leave_reason_text';
        if v_leave_date < v_first_work_date or v_leave_date > v_auth_date
           or v_leave_reason_text is null
           or length(btrim(v_leave_reason_text)) not between 1 and 4000 then
          raise exception 'OFF_REQUIRES_DATE_AND_REASON' using errcode = '22023';
        end if;
      elsif v_employment ? 'leave_date' or v_employment ? 'leave_reason_text' then
        raise exception 'BATCH_INVALID' using errcode = '22023';
      end if;
    end if;

    if v_status = 'OFF' and v_leave_date is not null then
      perform pg_catalog.set_config('app.worker_identity_candidate_end_date', v_leave_date::text, true);
    else
      perform pg_catalog.set_config('app.worker_identity_candidate_end_date', '', true);
    end if;

    perform public.worker_identity__internal_assert_no_duplicate_episode(
      null,
      v_project_id,
      v_first_work_date,
      null,
      v_submission_id,
      case
        when coalesce(v_worker_details->'national_id'->>'state', 'omitted') = 'provided'
          then public.worker_identity_normalize_cccd_12(v_worker_details->'national_id'->>'value')
        else null
      end
    );

    perform pg_catalog.set_config('app.worker_identity_candidate_end_date', '', true);
    v_worker_id := public.worker_identity__internal_link_entry(
      null, null, v_worker_details, p_app_user_id, 'INTAKE_CREATE', true
    );

    -- When worker B borrows holder A's CCCD and has no own CCCD, create an
    -- independent LEGACY_UNVERIFIED profile for B (never linking to holder A).
    if v_worker_id is null
       and v_is_borrowed_id
       and v_national_id is null
       and length(btrim(v_display_name)) between 1 and 256 then
      v_created_profile := public.worker_identity_create_profile_guarded(
        'LEGACY_UNVERIFIED',
        v_display_name,
        null,
        null,
        public.worker_identity__internal_try_parse_iso_date(
          case when v_worker_details->'date_of_birth'->>'state' = 'provided'
            then v_worker_details->'date_of_birth'->>'value' else null end
        ),
        case
          when v_worker_details->'gender'->>'state' = 'provided'
               and v_worker_details->'gender'->>'value' in ('MALE', 'FEMALE', 'OTHER')
            then v_worker_details->'gender'->>'value'
          else null
        end,
        case
          when v_worker_details->'phone'->>'state' = 'provided'
            then nullif(pg_catalog.btrim(v_worker_details->'phone'->>'value'), '')
          else null
        end,
        case
          when v_worker_details->'address'->>'state' = 'provided'
            then nullif(pg_catalog.btrim(v_worker_details->'address'->>'value'), '')
          else null
        end,
        null,
        null,
        null,
        p_app_user_id,
        'INTAKE_CREATE',
        null,
        null
      );
      v_worker_id := (v_created_profile->>'worker_id')::uuid;
    end if;

    insert into public.direct_entry_candidates default values
      returning candidate_id into v_candidate_id;
    insert into public.direct_entries (
      submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
      employee_code, worker_details, recruiter_id, team_id, provider_type, vendor_id, collaborator_id, labor_type,
      general_note, worker_id,
      is_borrowed_id, borrowed_holder_full_name, borrowed_holder_cccd_normalized, borrowed_holder_cccd_hash
    ) values (
      v_submission_id, v_candidate_id, p_app_user_id, v_project_id, v_first_work_date,
      v_employee_code, v_worker_details, v_recruiter_id, v_team_id, v_provider_type, v_vendor_id, v_collaborator_id,
      v_labor_type, v_general_note, v_worker_id,
      v_is_borrowed_id, v_borrowed_holder_full_name, v_borrowed_holder_cccd_normalized, v_borrowed_holder_cccd_hash
    ) returning entry_id into v_entry_id;

    if v_worker_id is not null then
      perform public.worker_identity__internal_register_entry_alias(
        v_worker_id, v_entry_id, v_employee_code
      );
    end if;

    insert into public.direct_entry_employment_status_events (
      entry_id, status, effective_date, version, actor_user_id, reason_id
    ) values (
      v_entry_id, case when v_status = 'UNCONFIRMED' then 'UNCONFIRMED' else 'ON' end, v_first_work_date, 1, p_app_user_id, v_reason_id
    );
    if v_status = 'OFF' then
      insert into public.direct_entry_employment_status_events (
        entry_id, status, effective_date, leave_date, leave_reason_text,
        version, actor_user_id, reason_id
      ) values (
        v_entry_id, v_status,
        case when v_status = 'OFF' then v_leave_date else v_first_work_date end,
        v_leave_date, v_leave_reason_text, 2, p_app_user_id, v_reason_id
      );
    end if;
    if v_payment_state is not null and v_payment_state <> 'omitted' then
      insert into public.direct_entry_payments (
        entry_id, state, account_number, bank_id, bank_name, account_holder_name
      ) values (
        v_entry_id, v_payment_state, v_account_number, v_bank_id, v_bank_name, v_account_holder_name
      );
    end if;

    v_revision_id := public.direct_entry_write_revision(
      v_entry_id, p_app_user_id, v_reason_id, null,
      public.direct_entry_entry_snapshot(v_entry_id), 1
    );
    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, capability, resource_ref,
      scope_kind, outcome, reason_id, revision_id, changed_fields
    ) values (
      p_auth_subject, p_app_user_id, 'entry_create', 'entry_create',
      v_entry_id::text, 'own', 'APPLIED', v_reason_id, v_revision_id,
      array['entry_created','worker_details','general_note']
        || case when v_payment_state is not null and v_payment_state <> 'omitted'
             then array['payment']::text[] else '{}'::text[] end
        || case when v_status is not null
             then array['employment_status']::text[] else '{}'::text[] end
        || case when v_is_borrowed_id
             then array['borrowed_id']::text[] else '{}'::text[] end
    );
    if p_contract_version = 'worker-profile/1.2' and v_national_id is not null then
      insert into public.direct_entry_cccd_reconciliations (
        entry_id, candidate_id, status, entered_national_id
      ) values (
        v_entry_id, v_candidate_id, 'PENDING', v_national_id
      )
      on conflict (entry_id) do update
        set entered_national_id = excluded.entered_national_id,
            updated_at = clock_timestamp();
    end if;
    v_entry_ids := v_entry_ids || jsonb_build_array(v_entry_id);
  end loop;

  v_submission_revision_id := public.direct_entry_write_submission_revision(
    v_submission_id, p_app_user_id, v_reason_id, null,
    jsonb_build_object('state','DRAFT','version',1,'entry_count',jsonb_array_length(p_rows)), 1
  );
  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, submission_revision_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'full_profile_batch_create', 'entry_create',
    v_submission_id::text, 'own', 'APPLIED', v_reason_id,
    v_submission_revision_id, array['submission_created','entries_created']
  );
  v_result := jsonb_build_object(
    'submission_id', v_submission_id,
    'state', 'DRAFT',
    'version', 1,
    'entry_ids', v_entry_ids,
    'replayed', false
  );
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'full_profile_batch_create', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.direct_entry_create_full_profile_batch(uuid, uuid, text, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_create_full_profile_batch(uuid, uuid, text, jsonb, text)
  to service_role;

create or replace function public.direct_entry_privileged_edit(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid,
  p_expected_version integer,
  p_patch jsonb,
  p_reason text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_submission_state text;
  v_before jsonb;
  v_after jsonb;
  v_scope text;
  v_reason_id uuid;
  v_revision_id uuid;
  v_prior jsonb;
  v_result jsonb;
  v_fields text[];
  v_team uuid;
  v_provider text;
  v_vendor_id text;
  v_new_collaborator_id text;
  v_candidate_collaborator_id text;
  v_new_recruiter_id uuid;
  v_count integer;
  v_target_date date;
  v_status jsonb;
  v_latest_status public.direct_entry_employment_status_events%rowtype;
  v_status_version integer;
  v_status_effective_date date;
  v_target_status_code text;
  v_is_reopen boolean := false;
  v_is_flexible_status_edit boolean := false;
  v_supersedes_event_id uuid := null;
  v_prior_max_date date := null;
  v_resulting_closed_end date := null;
  v_effective_worker_details jsonb;
  v_effective_cccd text := null;
  v_payment jsonb;
  v_payment_account_number text;
  v_payment_bank_id text;
  v_payment_bank_name text;
  v_payment_account_holder text;
  v_vietqr_bank_name text;
  v_team_leader_team_id uuid;
  v_target_project_id text;
  v_is_full_admin boolean := false;
  v_current_team_leader_team_id uuid;
  v_direct_edit_authority text;
  v_target_direct_edit_authority text;
  v_cccd_check jsonb := null;
  v_peek_worker_id uuid := null;
  v_peek_canon_worker_id uuid := null;
  v_lock_worker_id uuid := null;
  v_peek_entry_cccd text := null;
  v_peek_wp_cccd text := null;
  v_patch_cccd text := null;
  v_may_change_cccd boolean := false;
  v_needs_worker_scope_lock boolean := false;
  v_wp_lock public.worker_profiles%rowtype;
  v_target_is_borrowed_id boolean := false;
  v_target_borrowed_name text := null;
  v_target_borrowed_cccd text := null;
  v_target_borrowed_hash text := null;
begin
  if p_reason is not null and length(p_reason) > 1000 then
    raise exception 'reason exceeds maximum length' using errcode = '22023';
  end if;
  p_reason := nullif(btrim(p_reason), '');
  if p_idempotency_key is null or length(p_idempotency_key) not between 1 and 128
     or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'
     or public.direct_entry_contains_authority(p_patch)
     or (p_patch - array[
          'project_id','first_work_date','employee_code','worker_details',
          'recruiter_id','labor_type','collaborator_id','employment_status','payment',
          'is_borrowed_id','borrowed_holder_full_name','borrowed_holder_cccd'
        ]) <> '{}'::jsonb
     or ((p_patch ? 'collaborator_id') and jsonb_typeof(p_patch->'collaborator_id') not in ('string','null'))
     or ((p_patch ? 'is_borrowed_id') and jsonb_typeof(p_patch->'is_borrowed_id') <> 'boolean')
     or ((p_patch ? 'borrowed_holder_full_name') and jsonb_typeof(p_patch->'borrowed_holder_full_name') not in ('string','null'))
     or ((p_patch ? 'borrowed_holder_cccd') and jsonb_typeof(p_patch->'borrowed_holder_cccd') not in ('string','null')) then
    raise exception 'invalid privileged edit input' using errcode = '22023';
  end if;
  if p_patch ? 'employment_status' then
    v_status := p_patch->'employment_status';
    if jsonb_typeof(v_status) <> 'object'
       or (v_status - array['status','effective_date','leave_reason']) <> '{}'::jsonb
       or jsonb_typeof(v_status->'status') <> 'string'
       or v_status->>'status' not in ('UNCONFIRMED','ON','OFF')
       or jsonb_typeof(v_status->'effective_date') <> 'string'
       or (v_status->>'status' = 'OFF' and (
         jsonb_typeof(v_status->'leave_reason') <> 'string'
         or length(btrim(v_status->>'leave_reason')) not between 1 and 4000
       ))
       or (v_status->>'status' <> 'OFF' and v_status ? 'leave_reason') then
      raise exception 'invalid privileged employment status' using errcode = '22023';
    end if;
    v_status_effective_date := public.worker_identity__internal_parse_iso_date(
      v_status->>'effective_date', 'PROFILE_DATE_INVALID'
    );
    if v_status_effective_date is null then
      raise exception 'invalid privileged employment status' using errcode = '22023';
    end if;
  end if;
  if p_patch ? 'payment' then
    v_payment := p_patch->'payment';
    if jsonb_typeof(v_payment) <> 'object'
       or (v_payment - array['state','account_number','bank_id','bank_name','account_holder_name']) <> '{}'::jsonb
       or not (v_payment ? 'state' and v_payment ? 'account_number' and v_payment ? 'bank_id' and v_payment ? 'account_holder_name')
       or jsonb_typeof(v_payment->'state') <> 'string'
       or v_payment->>'state' not in ('omitted','unknown','intentionally_blank','provided')
       or jsonb_typeof(v_payment->'account_number') not in ('string','null')
       or jsonb_typeof(v_payment->'bank_id') not in ('string','null')
       or (v_payment ? 'bank_name' and jsonb_typeof(v_payment->'bank_name') not in ('string','null'))
       or jsonb_typeof(v_payment->'account_holder_name') not in ('string','null') then
      raise exception 'invalid privileged payment input' using errcode = '22023';
    end if;
    v_payment_account_number := case
      when jsonb_typeof(v_payment->'account_number') = 'string' then btrim(v_payment->>'account_number')
      else null
    end;
    v_payment_bank_id := case
      when jsonb_typeof(v_payment->'bank_id') = 'string' then btrim(v_payment->>'bank_id')
      else null
    end;
    v_payment_bank_name := case
      when v_payment ? 'bank_name' and jsonb_typeof(v_payment->'bank_name') = 'string' then btrim(v_payment->>'bank_name')
      else null
    end;
    v_payment_account_holder := case
      when jsonb_typeof(v_payment->'account_holder_name') = 'string' then btrim(v_payment->>'account_holder_name')
      else null
    end;
    if v_payment->>'state' <> 'provided' then
      if v_payment_account_number is not null
         or v_payment_bank_id is not null
         or v_payment_bank_name is not null
         or v_payment_account_holder is not null then
        raise exception 'invalid privileged payment input' using errcode = '22023';
      end if;
    else
      if (v_payment_account_number is not null and v_payment_account_number !~ '^[0-9]{1,64}$')
         or (v_payment_bank_id is not null and v_payment_bank_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$')
         or (v_payment_bank_name is not null and (
           length(v_payment_bank_name) not between 1 and 256
           or v_payment_bank_name ~ '[[:cntrl:]]'
         ))
         or (v_payment_account_holder is not null and (
           length(v_payment_account_holder) not between 1 and 256
           or v_payment_account_holder ~ '[[:cntrl:]]'
         ))
         or (
           v_payment_account_number is null
           and v_payment_bank_id is null
           and v_payment_bank_name is null
           and v_payment_account_holder is null
         ) then
        raise exception 'invalid privileged payment input' using errcode = '22023';
      end if;
    end if;
  end if;

  select * into v_entry from public.direct_entries where entry_id = p_entry_id;
  if not found or v_entry.deleted_at is not null then
    raise exception 'entry not found' using errcode = 'P0002';
  end if;
  select s.state into v_submission_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;
  if v_submission_state is null then
    raise exception 'submission not found' using errcode = 'P0002';
  end if;
  if v_submission_state not in ('DRAFT', 'SUBMITTED') then
    raise exception 'privileged edit requires a draft or submitted entry' using errcode = '42501';
  end if;
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);
  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    null;
  end;
  begin
    v_current_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_current_team_leader_team_id := null;
  end;
  v_direct_edit_authority := public.direct_entry_resolve_direct_edit_authority(
    p_auth_subject, p_app_user_id, v_entry.created_by_user_id, v_entry.team_id,
    v_entry.project_id, v_is_full_admin, v_current_team_leader_team_id
  );
  if v_direct_edit_authority is null then
    raise exception 'entry scope/capability denied' using errcode = '42501';
  end if;
  v_scope := case
    when v_direct_edit_authority = 'admin_all' then 'all'
    when v_direct_edit_authority = 'team_leader' then 'team'
    when v_direct_edit_authority = 'project_manager' then 'project'
    when v_direct_edit_authority like 'privileged_%'
      then substring(v_direct_edit_authority from 12)
    else null
  end;
  v_team_leader_team_id := case when v_direct_edit_authority = 'team_leader'
    then v_current_team_leader_team_id else null end;
  v_prior := public.direct_entry_idempotency_begin(
    p_app_user_id, 'entry_privileged_edit', p_idempotency_key,
    public.direct_entry_payload_hash(jsonb_build_object(
      'entry_id', p_entry_id, 'version', p_expected_version, 'patch', p_patch, 'reason', p_reason
    ))
  );
  if v_prior is not null then return v_prior; end if;

  v_peek_worker_id := v_entry.worker_id;
  if v_entry.worker_details->'national_id'->>'state' = 'provided' then
    v_peek_entry_cccd := public.worker_identity_normalize_cccd_12(v_entry.worker_details->'national_id'->>'value');
  end if;
  if v_peek_worker_id is not null then
    v_peek_canon_worker_id := public.worker_identity__internal_resolve_canonical_worker_id(v_peek_worker_id);
    if v_peek_canon_worker_id is not null then
      select case when wp.national_id_kind = 'CCCD_12' then wp.national_id_normalized else null end
        into v_peek_wp_cccd
        from public.worker_profiles wp
       where wp.worker_id = v_peek_canon_worker_id;
    end if;
  end if;
  if p_patch ? 'worker_details' and jsonb_typeof(p_patch->'worker_details') = 'object' then
    if jsonb_typeof(p_patch->'worker_details'->'national_id') = 'object'
       and p_patch->'worker_details'->'national_id'->>'state' = 'provided'
       and jsonb_typeof(p_patch->'worker_details'->'national_id'->'value') = 'string' then
      v_patch_cccd := public.worker_identity_normalize_cccd_12(p_patch->'worker_details'->'national_id'->>'value');
    end if;
    v_may_change_cccd :=
      (coalesce(v_entry.worker_details->'national_id'->>'state', 'omitted')
        is distinct from coalesce(p_patch->'worker_details'->'national_id'->>'state', 'omitted'))
      or (coalesce(v_peek_entry_cccd, nullif(pg_catalog.btrim(coalesce(v_entry.worker_details->'national_id'->>'value', '')), ''))
        is distinct from coalesce(v_patch_cccd, nullif(pg_catalog.btrim(coalesce(p_patch->'worker_details'->'national_id'->>'value', '')), '')));
  end if;

  v_needs_worker_scope_lock :=
    v_may_change_cccd
    or (p_patch ? 'worker_details')
    or (p_patch ? 'employment_status')
    or (p_patch ? 'first_work_date')
    or (p_patch ? 'project_id');

  perform public.worker_identity__internal_lock_cccds(array[v_peek_entry_cccd, v_peek_wp_cccd, v_patch_cccd]);
  if v_peek_canon_worker_id is not null and v_peek_wp_cccd is null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_peek_canon_worker_id::text, 0)
    );
  end if;

  select public.worker_identity__internal_resolve_canonical_worker_id(e.worker_id)
    into v_lock_worker_id
    from public.direct_entries e
   where e.entry_id = p_entry_id;
  if v_lock_worker_id is not null and v_lock_worker_id is distinct from v_peek_canon_worker_id then
    raise exception 'entry version conflict' using errcode = 'PT409';
  end if;
  if v_needs_worker_scope_lock and v_lock_worker_id is not null then
    select wp.*
      into v_wp_lock
      from public.worker_profiles wp
     where wp.worker_id = v_lock_worker_id
     for update;
    if found and v_wp_lock.merged_into_worker_id is null
       and (case when v_wp_lock.national_id_kind = 'CCCD_12' then v_wp_lock.national_id_normalized else null end)
           is distinct from v_peek_wp_cccd then
      raise exception 'entry version conflict' using errcode = 'PT409';
    end if;
  end if;

  select s.state into v_submission_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id
   for update;
  if v_submission_state is null then
    raise exception 'submission not found' using errcode = 'P0002';
  end if;
  if v_submission_state not in ('DRAFT', 'SUBMITTED') then
    raise exception 'privileged edit requires a draft or submitted entry' using errcode = '42501';
  end if;

  if v_needs_worker_scope_lock and v_lock_worker_id is not null then
    perform 1
      from public.direct_entries e
     where e.entry_id = p_entry_id
        or (e.worker_id = v_lock_worker_id and e.deleted_at is null and e.voided_at is null)
     order by e.entry_id asc
     for update;
  end if;
  select * into v_entry from public.direct_entries where entry_id = p_entry_id for update;
  if not found or v_entry.deleted_at is not null then
    raise exception 'entry not found' using errcode = 'P0002';
  end if;
  if p_expected_version is null or p_expected_version <> v_entry.version
     or v_entry.worker_id is distinct from v_peek_worker_id
     or (case when v_entry.worker_details->'national_id'->>'state' = 'provided'
              then public.worker_identity_normalize_cccd_12(v_entry.worker_details->'national_id'->>'value')
              else null end) is distinct from v_peek_entry_cccd then
    raise exception 'entry version conflict' using errcode = 'PT409';
  end if;

  -- Resolve & validate target borrowed-ID state (strictly per episode on direct_entries).
  v_target_is_borrowed_id := case
    when p_patch ? 'is_borrowed_id' then (p_patch->>'is_borrowed_id')::boolean
    else v_entry.is_borrowed_id
  end;

  if v_target_is_borrowed_id then
    if p_patch ? 'borrowed_holder_full_name' then
      if jsonb_typeof(p_patch->'borrowed_holder_full_name') <> 'string' then
        raise exception 'BORROWED_HOLDER_NAME_REQUIRED' using errcode = '22023';
      end if;
      v_target_borrowed_name := pg_catalog.regexp_replace(
        pg_catalog.btrim(normalize(p_patch->>'borrowed_holder_full_name', NFC)),
        '\s+', ' ', 'g'
      );
    else
      v_target_borrowed_name := v_entry.borrowed_holder_full_name;
    end if;
    if v_target_borrowed_name is null
       or pg_catalog.length(v_target_borrowed_name) not between 1 and 256
       or v_target_borrowed_name ~ '[[:cntrl:]]' then
      raise exception 'BORROWED_HOLDER_NAME_REQUIRED' using errcode = '22023';
    end if;

    if p_patch ? 'borrowed_holder_cccd' then
      if jsonb_typeof(p_patch->'borrowed_holder_cccd') <> 'string' then
        raise exception 'BORROWED_HOLDER_CCCD_INVALID' using errcode = '22023';
      end if;
      v_target_borrowed_cccd := public.worker_identity_normalize_cccd_12(
        p_patch->>'borrowed_holder_cccd'
      );
    else
      v_target_borrowed_cccd := v_entry.borrowed_holder_cccd_normalized;
    end if;
    if v_target_borrowed_cccd is null then
      raise exception 'BORROWED_HOLDER_CCCD_INVALID' using errcode = '22023';
    end if;
    v_target_borrowed_hash := public.direct_entry__internal_cccd_sha256(v_target_borrowed_cccd);
  else
    if (
      p_patch ? 'borrowed_holder_full_name'
      and jsonb_typeof(p_patch->'borrowed_holder_full_name') = 'string'
      and nullif(pg_catalog.btrim(p_patch->>'borrowed_holder_full_name'), '') is not null
    ) or (
      p_patch ? 'borrowed_holder_cccd'
      and jsonb_typeof(p_patch->'borrowed_holder_cccd') = 'string'
      and nullif(pg_catalog.btrim(p_patch->>'borrowed_holder_cccd'), '') is not null
    ) then
      raise exception 'invalid privileged edit input' using errcode = '22023';
    end if;
    v_target_borrowed_name := null;
    v_target_borrowed_cccd := null;
    v_target_borrowed_hash := null;
  end if;

  v_before := public.direct_entry_entry_snapshot(p_entry_id);
  v_target_date := case when p_patch ? 'first_work_date'
    then (p_patch->>'first_work_date')::date else v_entry.first_work_date end;
  v_new_recruiter_id := case when p_patch ? 'recruiter_id'
    then (p_patch->>'recruiter_id')::uuid else v_entry.recruiter_id end;

  if v_entry.assignment_kind = 'TEMPORARY_LOAN'
     and not v_entry.loan_counts_for_recruitment_kpi
     and (
       v_new_recruiter_id is distinct from v_entry.recruiter_id
       or (
         p_patch ? 'collaborator_id'
         and nullif(pg_catalog.btrim(case when jsonb_typeof(p_patch->'collaborator_id') = 'string'
               then p_patch->>'collaborator_id' else null end), '')
             is distinct from v_entry.collaborator_id
       )
     ) then
    raise exception 'LOAN_ZERO_KPI_RECRUITER_LOCKED' using errcode = '22023';
  end if;

  if v_new_recruiter_id is distinct from v_entry.recruiter_id then
    select rs.provider_type, rs.team_id, rs.vendor_id
      into v_provider, v_team, v_vendor_id
      from public.direct_entry__internal_resolve_recruiter_source(
        v_new_recruiter_id, '42501', 'provider membership denied', 'team membership denied'
      ) rs;
  else
    v_team := v_entry.team_id;
    v_provider := v_entry.provider_type;
    v_vendor_id := v_entry.vendor_id;
  end if;
  if v_provider <> 'hrp' then
    if p_patch ? 'collaborator_id'
       and jsonb_typeof(p_patch->'collaborator_id') = 'string'
       and nullif(pg_catalog.btrim(p_patch->>'collaborator_id'), '') is not null then
      raise exception 'provider collaborator_id invalid' using errcode = '23514';
    end if;
    v_new_collaborator_id := null::text;
  elsif p_patch ? 'collaborator_id' then
    v_candidate_collaborator_id := nullif(
      pg_catalog.btrim(case when jsonb_typeof(p_patch->'collaborator_id') = 'string' then p_patch->>'collaborator_id' else null end),
      ''
    );
    if v_candidate_collaborator_id is null then
      v_new_collaborator_id := null::text;
    elsif v_candidate_collaborator_id is distinct from v_entry.collaborator_id then
      v_new_collaborator_id := public.direct_entry_resolve_entry_collaborator_id(
        v_candidate_collaborator_id, v_provider, true
      );
    else
      v_new_collaborator_id := v_entry.collaborator_id;
    end if;
  else
    v_new_collaborator_id := v_entry.collaborator_id;
  end if;

  v_target_project_id := case when p_patch ? 'project_id'
    then p_patch->>'project_id' else v_entry.project_id end;
  v_is_full_admin := false;
  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    null;
  end;
  v_current_team_leader_team_id := null;
  begin
    v_current_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    null;
  end;
  v_target_direct_edit_authority := public.direct_entry_resolve_direct_edit_authority(
    p_auth_subject, p_app_user_id, v_entry.created_by_user_id, v_team,
    v_target_project_id, v_is_full_admin, v_current_team_leader_team_id
  );
  if v_target_direct_edit_authority is null then
    raise exception 'direct edit target scope denied' using errcode = '42501';
  end if;
  if v_team_leader_team_id is not null then
    if v_entry.team_id is distinct from v_team_leader_team_id
       or v_team is distinct from v_team_leader_team_id then
      raise exception 'team leader edit target denied' using errcode = '42501';
    end if;
    if (p_patch ? 'recruiter_id' or p_patch ? 'project_id' or p_patch ? 'first_work_date')
       and (not public.direct_entry_project_team_scope_effective(v_entry.project_id, v_team_leader_team_id)
         or not public.direct_entry_project_team_scope_effective(v_target_project_id, v_team_leader_team_id)) then
      raise exception 'team leader project scope denied' using errcode = '42501';
    end if;
    perform public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, v_team_leader_team_id
    );
  end if;

  if p_patch ? 'worker_details' then
    v_cccd_check := public.worker_identity__internal_assert_entry_cccd_mutation_allowed(
      p_auth_subject, p_app_user_id, v_entry, p_patch->'worker_details', true
    );
  end if;

  select * into v_latest_status
    from public.direct_entry_employment_status_events ev
   where ev.entry_id = p_entry_id
     and not exists (
       select 1
         from public.direct_entry_employment_status_events sup
        where sup.supersedes_event_id = ev.event_id
     )
   order by ev.version desc
   limit 1
   for update;

  if v_status is not null then
    if not found then
      raise exception 'employment status not found' using errcode = '23514';
    end if;
    v_target_status_code := v_status->>'status';
    if v_target_status_code = 'OFF'
       and v_entry.intake_confirmation_status = 'PENDING' then
      raise exception 'INTAKE_PENDING_CANNOT_OFFBOARD' using errcode = 'PT409';
    end if;
    if v_status_effective_date < v_target_date
       or v_status_effective_date > public.direct_entry_authorization_date() then
      raise exception 'status effective date is outside the allowed interval' using errcode = '23514';
    end if;

    v_is_reopen := (v_latest_status.status = 'OFF' and v_target_status_code <> 'OFF');
    v_is_flexible_status_edit := v_is_reopen
      or (v_latest_status.status = 'OFF')
      or (v_target_status_code = v_latest_status.status)
      or (v_status_effective_date < v_latest_status.effective_date)
      or (v_latest_status.status = 'ON' and v_target_status_code = 'UNCONFIRMED');

    if v_is_flexible_status_edit then
      if v_direct_edit_authority not in ('admin_all', 'privileged_all', 'project_manager')
         or v_target_direct_edit_authority not in ('admin_all', 'privileged_all', 'project_manager') then
        raise exception 'status reopen denied' using errcode = '42501';
      end if;
      if v_latest_status.status = 'OFF' and p_reason is null then
        raise exception 'WORKER_EDIT_REASON_REQUIRED' using errcode = '22023';
      end if;
    end if;

    if v_latest_status.status = 'OFF'
       or v_target_status_code = v_latest_status.status
       or v_status_effective_date < v_latest_status.effective_date
       or (v_latest_status.status = 'ON' and v_target_status_code = 'UNCONFIRMED') then
      v_supersedes_event_id := v_latest_status.event_id;
      select max(ev.effective_date)
        into v_prior_max_date
        from public.direct_entry_employment_status_events ev
       where ev.entry_id = p_entry_id
         and ev.event_id <> v_latest_status.event_id
         and not exists (
           select 1
             from public.direct_entry_employment_status_events sup
            where sup.supersedes_event_id = ev.event_id
         );
      if v_prior_max_date is not null and v_status_effective_date < v_prior_max_date then
        raise exception 'status transition date must be current or backdated to latest status'
          using errcode = '23514';
      end if;
    else
      v_supersedes_event_id := null;
    end if;

    if v_is_reopen then
      perform public.worker_identity__internal_assert_no_reopen_active_conflict(v_entry);
    end if;

    v_resulting_closed_end := case
      when v_target_status_code = 'OFF' then v_status_effective_date
      else null
    end;
  elsif v_latest_status.event_id is not null and v_latest_status.status = 'OFF' then
    v_resulting_closed_end := coalesce(v_latest_status.leave_date, v_latest_status.effective_date);
    if v_resulting_closed_end < v_target_date then
      raise exception 'status effective date is outside the allowed interval' using errcode = '23514';
    end if;
  end if;

  v_reason_id := public.direct_entry_reason(p_app_user_id, p_reason);

  v_effective_worker_details := case when p_patch ? 'worker_details'
    then p_patch->'worker_details' else v_entry.worker_details end;
  if coalesce(v_effective_worker_details->'national_id'->>'state', 'omitted') = 'provided' then
    v_effective_cccd := public.worker_identity_normalize_cccd_12(v_effective_worker_details->'national_id'->>'value');
  end if;

  if (v_entry.worker_id is not null or v_effective_cccd is not null)
     and (
       v_target_project_id is distinct from v_entry.project_id
       or v_target_date is distinct from v_entry.first_work_date
       or (v_cccd_check is not null and coalesce((v_cccd_check->>'cccd_changed')::boolean, false))
       or (
         v_status is not null
         and not (
           v_latest_status.event_id is not null
           and v_latest_status.status in ('ON', 'UNCONFIRMED')
           and v_target_status_code = 'OFF'
         )
       )
     ) then
    perform public.worker_identity__internal_assert_no_closed_episode_overlap(
      v_entry.worker_id,
      v_effective_cccd,
      v_target_date,
      v_resulting_closed_end,
      p_entry_id,
      v_entry.submission_id,
      null,
      case when v_entry.assignment_kind = 'TEMPORARY_LOAN' then v_target_project_id else null end
    );
  end if;

  if (v_entry.worker_id is not null or v_effective_cccd is not null)
     and (
       v_target_project_id is distinct from v_entry.project_id
       or v_target_date is distinct from v_entry.first_work_date
       or (v_cccd_check is not null and coalesce((v_cccd_check->>'cccd_changed')::boolean, false))
     ) then
    perform pg_catalog.set_config('app.worker_identity_skip_overlap_in_dup_check', 'true', true);
    perform public.worker_identity__internal_assert_no_duplicate_episode(
      v_entry.worker_id,
      v_target_project_id,
      v_target_date,
      p_entry_id,
      v_entry.submission_id,
      v_effective_cccd
    );
    perform pg_catalog.set_config('app.worker_identity_skip_overlap_in_dup_check', '', true);
  end if;

  update public.direct_entries set
    project_id = case when p_patch ? 'project_id' then p_patch->>'project_id' else project_id end,
    first_work_date = v_target_date,
    employee_code = case when p_patch ? 'employee_code' then p_patch->>'employee_code' else employee_code end,
    worker_details = case when p_patch ? 'worker_details' then p_patch->'worker_details' else worker_details end,
    recruiter_id = v_new_recruiter_id,
    labor_type = case when p_patch ? 'labor_type' then p_patch->>'labor_type' else labor_type end,
    team_id = v_team,
    provider_type = v_provider,
    vendor_id = v_vendor_id,
    collaborator_id = v_new_collaborator_id,
    is_borrowed_id = v_target_is_borrowed_id,
    borrowed_holder_full_name = v_target_borrowed_name,
    borrowed_holder_cccd_normalized = v_target_borrowed_cccd,
    borrowed_holder_cccd_hash = v_target_borrowed_hash,
    version = version + 1
   where entry_id = p_entry_id;

  if v_entry.worker_id is not null and (p_patch ? 'employee_code') then
    perform public.worker_identity__internal_register_entry_alias(
      v_entry.worker_id, p_entry_id, p_patch->>'employee_code'
    );
  end if;

  if v_status is not null then
    select coalesce(max(ev.version), 0) + 1
      into v_status_version
      from public.direct_entry_employment_status_events ev
     where ev.entry_id = p_entry_id;

    if v_is_flexible_status_edit then
      perform pg_catalog.set_config('app.direct_entry_allow_status_reopen', 'true', true);
    end if;

    insert into public.direct_entry_employment_status_events (
      entry_id, status, effective_date, leave_date, leave_reason_text,
      version, actor_user_id, reason_id, supersedes_event_id
    ) values (
      p_entry_id, v_target_status_code, v_status_effective_date,
      case when v_target_status_code = 'OFF' then v_status_effective_date else null end,
      case when v_target_status_code = 'OFF' then btrim(v_status->>'leave_reason') else null end,
      v_status_version, p_app_user_id, v_reason_id, v_supersedes_event_id
    );

    if v_is_flexible_status_edit then
      perform pg_catalog.set_config('app.direct_entry_allow_status_reopen', '', true);
    end if;

    if v_is_reopen then
      perform public.worker_identity__internal_close_offboarding_crm_cycle(p_entry_id);
    end if;
  end if;

  if v_payment is not null then
    if v_payment->>'state' = 'provided' and v_payment_bank_id is not null then
      if not exists (
        select 1 from public.direct_entry_banks b where b.bank_id = v_payment_bank_id
      ) then
        v_vietqr_bank_name := public.direct_entry_vietqr_bank_display_name(v_payment_bank_id);
        if v_vietqr_bank_name is not null then
          insert into public.direct_entry_banks (bank_id, display_name, active)
          values (v_payment_bank_id, v_vietqr_bank_name, true)
          on conflict (bank_id) do nothing;
        end if;
      end if;
      if v_payment_bank_name is null then
        select b.display_name
          into v_payment_bank_name
          from public.direct_entry_banks b
         where b.bank_id = v_payment_bank_id;
      end if;
    end if;
    insert into public.direct_entry_payments (
      entry_id, state, account_number, bank_id, bank_name, account_holder_name, version
    ) values (
      p_entry_id,
      v_payment->>'state',
      v_payment_account_number,
      v_payment_bank_id,
      v_payment_bank_name,
      v_payment_account_holder,
      1
    )
    on conflict (entry_id) do update set
      state = excluded.state,
      account_number = excluded.account_number,
      bank_id = excluded.bank_id,
      bank_name = excluded.bank_name,
      account_holder_name = excluded.account_holder_name,
      version = public.direct_entry_payments.version + 1,
      updated_at = now();
  end if;
  v_after := public.direct_entry_entry_snapshot(p_entry_id);
  v_revision_id := public.direct_entry_write_revision(
    p_entry_id, p_app_user_id, v_reason_id, v_before, v_after, v_entry.version + 1
  );

  if (p_patch ? 'worker_details')
     and (
       v_entry.worker_id is not null
       or (v_cccd_check is not null and coalesce((v_cccd_check->>'cccd_changed')::boolean, false))
     ) then
    perform public.worker_identity__internal_sync_profile_from_entry_edit(
      p_entry_id,
      coalesce(nullif(v_cccd_check->>'worker_id', '')::uuid, v_entry.worker_id),
      case when p_patch ? 'employee_code' then p_patch->>'employee_code' else v_entry.employee_code end,
      v_entry.worker_details,
      p_patch->'worker_details',
      coalesce((v_cccd_check->>'cccd_changed')::boolean, false),
      nullif(v_cccd_check->>'new_cccd', ''),
      p_app_user_id,
      'PRIVILEGED_EDIT',
      v_reason_id,
      p_reason
    );
  end if;

  select array_agg(k order by k) into v_fields
    from (
      select key as k from jsonb_object_keys(p_patch) key
      union
      select 'collaborator_id'::text as k
       where v_new_collaborator_id is distinct from v_entry.collaborator_id
    ) changed_keys;
  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, scope_team_id, outcome, reason_id, revision_id, changed_fields
  ) values (
    p_auth_subject, p_app_user_id, 'entry_privileged_edit', 'entry_privileged_edit',
    p_entry_id::text, v_scope, case when v_scope = 'team' then v_team else null end,
    'APPLIED', v_reason_id, v_revision_id, v_fields
  );
  v_result := jsonb_build_object('entry_id', p_entry_id, 'version', v_entry.version + 1);
  perform public.direct_entry_idempotency_finish(
    p_app_user_id, 'entry_privileged_edit', p_idempotency_key, v_result
  );
  return v_result;
end;
$function$;

revoke all on function public.direct_entry_privileged_edit(uuid, uuid, uuid, integer, jsonb, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_privileged_edit(uuid, uuid, uuid, integer, jsonb, text, text)
  to service_role;

create or replace function public.direct_entry_read_projection(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_entry_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_authz_managed boolean := false;
  v_entry public.direct_entries%rowtype;
  v_sub_state text;
  v_worker_code text := null;
  v_loan_home_project_name text := null;
  v_active_loan_out_project_name text := null;
  v_pending_loan_target_entry_id uuid := null;
  v_pending_loan_target_project_name text := null;
  v_scope text;
  v_result jsonb;
  v_pii boolean;
  v_payment boolean;
  v_documents boolean;
  v_is_full_admin boolean := false;
  v_team_leader_team_id uuid := null;
  v_can_direct_edit boolean := false;
begin
  select * into v_entry from public.direct_entries
   where entry_id = p_entry_id and deleted_at is null;
  if not found then
    raise exception 'entry not found' using errcode = 'P0002';
  end if;
  v_scope := public.direct_entry_resolve_submission_read_scope(
    p_auth_subject, p_app_user_id, v_entry.entry_id
  );
  if v_scope is null then
    v_scope := public.direct_entry_assert_entry_access(
      p_auth_subject, p_app_user_id, 'entry_privileged_edit',
      v_entry.created_by_user_id, v_entry.team_id, v_entry.first_work_date
    );
  end if;
  if v_scope is null then
    raise exception 'entry scope/capability denied' using errcode = '42501';
  end if;

  select coalesce(u.authz_managed, false)
    into v_authz_managed
    from public.direct_entry_app_users u
   where u.app_user_id = p_app_user_id;

  select s.state
    into v_sub_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;

  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  begin
    v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_team_leader_team_id := null;
  end;

  v_can_direct_edit := (
    v_sub_state in ('DRAFT', 'SUBMITTED')
    and v_entry.voided_at is null
    and public.direct_entry_resolve_direct_edit_authority(
      p_auth_subject,
      p_app_user_id,
      v_entry.created_by_user_id,
      v_entry.team_id,
      v_entry.project_id,
      v_is_full_admin,
      v_team_leader_team_id
    ) is not null
  );

  if v_entry.worker_id is not null then
    select wp.worker_code
      into v_worker_code
      from public.worker_profiles wp
     where wp.worker_id = v_entry.worker_id;
  end if;

  if v_entry.loan_home_entry_id is not null then
    select hp.display_name
      into v_loan_home_project_name
      from public.direct_entries he
      join public.direct_entry_projects hp
        on hp.project_id = he.project_id
     where he.entry_id = v_entry.loan_home_entry_id;
  end if;

  select hl.active_loan_out_project_name,
         hl.pending_loan_target_entry_id,
         hl.pending_loan_target_project_name
    into v_active_loan_out_project_name,
         v_pending_loan_target_entry_id,
         v_pending_loan_target_project_name
    from public.worker_identity__internal_home_entry_loan_state(v_entry.entry_id) hl;

  v_pii := true;
  v_payment := true;
  if coalesce(v_authz_managed, false) then
    v_documents :=
      public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'ALL', null)
      or (
        public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'OWN', null)
        and (
          v_entry.created_by_user_id = p_app_user_id
          or v_scope in ('project', 'team', 'team_review', 'recruited')
        )
      )
      or (
        v_entry.team_id is not null
        and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'CONTEXT_TEAM', v_entry.team_id::text)
      )
      or (
        v_scope = 'project'
        and public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'document_view', 'CONTEXT_PROJECT', v_entry.project_id)
      )
      or (
        v_entry.created_by_user_id = p_app_user_id
        and v_scope = 'project'
        and v_sub_state = 'DRAFT'
      );
  else
    v_documents := false;
  end if;

  if v_scope = 'project' and v_sub_state = 'SUBMITTED' then
    v_pii := true;
    v_payment := true;
  end if;

  v_result := jsonb_build_object(
    'created_at', pg_catalog.to_char(v_entry.created_at at time zone 'UTC', 'YYYY-MM-DD')
      || 'T' || pg_catalog.to_char(v_entry.created_at at time zone 'UTC', 'HH24:MI:SS.US') || 'Z',
    'created_by', (
      select jsonb_build_object(
        'display_name', coalesce(
          recruiter.display_name,
          nullif(creator.display_name, login.login_id)
        ),
        'login_id', login.login_id
      )
        from public.direct_entry_app_users creator
        left join auth.users auth_user on auth_user.id = creator.auth_subject
        cross join lateral (
          select lower(nullif(split_part(to_jsonb(auth_user)->>'email', pg_catalog.chr(64), 1), '')) as login_id
        ) login
        left join lateral (
          select r.display_name
            from public.direct_entry_app_user_recruiter_links l
            join public.recruiters r on r.recruiter_id = l.recruiter_id
           where l.app_user_id = creator.app_user_id
             and l.verified
             and l.is_current
           order by l.valid_from desc, l.link_id desc
           limit 1
        ) recruiter on true
       where creator.app_user_id = v_entry.created_by_user_id
    ),
    'entry_id', v_entry.entry_id, 'submission_id', v_entry.submission_id,
    'project_id', v_entry.project_id, 'first_work_date', v_entry.first_work_date,
    'employee_code', v_entry.employee_code,
    'worker_id', v_entry.worker_id,
    'worker_code', v_worker_code,
    'intake_confirmation_status', v_entry.intake_confirmation_status,
    'intake_confirmed_at', case
      when v_entry.intake_confirmed_at is not null
        then pg_catalog.to_char(v_entry.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'transfer_source_entry_id', v_entry.transfer_source_entry_id,
    'assignment_kind', v_entry.assignment_kind,
    'loan_home_entry_id', v_entry.loan_home_entry_id,
    'loan_home_project_name', v_loan_home_project_name,
    'counts_for_recruitment_kpi', v_entry.counts_for_recruitment_kpi,
    'active_loan_out_project_name', v_active_loan_out_project_name,
    'pending_loan_target_entry_id', v_pending_loan_target_entry_id,
    'pending_loan_target_project_name', v_pending_loan_target_project_name,
    'is_borrowed_id', v_entry.is_borrowed_id,
    'borrowed_holder_full_name', case when v_entry.is_borrowed_id then v_entry.borrowed_holder_full_name else null end,
    'borrowed_holder_cccd_masked', case
      when v_entry.is_borrowed_id then public.direct_entry__internal_mask_borrowed_cccd(v_entry.borrowed_holder_cccd_normalized)
      else null
    end,
    'borrowed_holder_cccd', case
      when v_pii and v_entry.is_borrowed_id then v_entry.borrowed_holder_cccd_normalized
      else null
    end,
    'can_self_withdraw', false,
    'allowed_actions', jsonb_build_object('direct_edit', v_can_direct_edit),
    'worker_details', case when v_pii then v_entry.worker_details else jsonb_build_object(
      'display_name', jsonb_build_object('present', v_entry.worker_details ? 'display_name'),
      'gender', jsonb_build_object('state', v_entry.worker_details->'gender'->>'state'),
      'date_of_birth', jsonb_build_object('state', v_entry.worker_details->'date_of_birth'->>'state'),
      'national_id', jsonb_build_object('state', v_entry.worker_details->'national_id'->>'state'),
      'national_id_issued_at', jsonb_build_object(
        'state', v_entry.worker_details->'national_id_issued_at'->>'state'
      ),
      'national_id_issued_place', jsonb_build_object(
        'state', v_entry.worker_details->'national_id_issued_place'->>'state'
      ),
      'address', jsonb_build_object('state', v_entry.worker_details->'address'->>'state'),
      'phone', jsonb_build_object('state', v_entry.worker_details->'phone'->>'state')
    ) end,
    'general_note', case when v_entry.general_note is null then null
      when v_pii then to_jsonb(v_entry.general_note)
      else jsonb_build_object('present', true) end,
    'recruiter_id', v_entry.recruiter_id, 'team_id', v_entry.team_id,
    'provider_type', v_entry.provider_type,
    'collaborator_id', v_entry.collaborator_id,
    'collaborator_display_name', (select c.display_name from public.collaborators c where c.collaborator_id = v_entry.collaborator_id),
    'labor_type', v_entry.labor_type,
    'labor_type_display', (select lt.display_name from public.direct_entry_labor_types lt
      where lt.labor_type_key = v_entry.labor_type),
    'cccd_locked', public.worker_account__internal_entry_cccd_locked(p_entry_id),
    'version', v_entry.version, 'scope_kind', v_scope,
    'payment', (
      select case when v_payment then jsonb_build_object(
        'state', p.state, 'account_number', p.account_number, 'bank_id', p.bank_id,
        'bank_name', p.bank_name, 'account_holder_name', p.account_holder_name,
        'version', p.version
      ) else jsonb_build_object(
        'state', p.state,
        'account_number', case when p.account_number is null then null
          else repeat('•', greatest(length(p.account_number) - 4, 0)) ||
            right(p.account_number, 4) end,
        'version', p.version
      ) end
        from public.direct_entry_payments p
       where p.entry_id = p_entry_id
    ),
    'employment_status', (
      select jsonb_build_object(
        'status', st.status, 'effective_date', st.effective_date, 'version', st.version
      )
        from public.direct_entry_employment_status_events st
       where st.entry_id = p_entry_id
       order by st.version desc
       limit 1
    ),
    'worker_portrait', case when v_documents then (
      select jsonb_build_object(
        'origin', case
          when current_document.document_id is not null then c.worker_portrait_origin
          when inherited_portrait.document_id is not null then inherited_portrait.resolved_origin
          else c.worker_portrait_origin
        end,
        'added_at', case
          when current_document.document_id is not null then c.worker_portrait_added_at
          when inherited_portrait.document_id is not null then inherited_portrait.resolved_added_at
          else c.worker_portrait_added_at
        end,
        'status', case
          when current_document.document_id is not null then coalesce(latest.upload_status, 'READY')
          when inherited_portrait.document_id is not null then coalesce(latest.upload_status, 'READY')
          else coalesce(latest.upload_status, 'MISSING')
        end,
        'current', case
          when current_document.document_id is not null then jsonb_build_object(
            'document_id', current_document.document_id,
            'version', current_document.version,
            'checksum_sha256', current_document.checksum_sha256,
            'mime_type', current_document.mime_type,
            'size_bytes', current_document.size_bytes
          )
          when inherited_portrait.document_id is not null then jsonb_build_object(
            'document_id', inherited_portrait.document_id,
            'version', inherited_portrait.version,
            'checksum_sha256', inherited_portrait.checksum_sha256,
            'mime_type', inherited_portrait.mime_type,
            'size_bytes', inherited_portrait.size_bytes
          )
          else null
        end
      )
        from public.direct_entry_candidates c
        left join lateral (
          select e.upload_status
            from public.direct_entry_document_versions d
            join lateral (
              select ev.upload_status
                from public.direct_entry_document_events ev
               where ev.document_id = d.document_id
               order by ev.version desc
               limit 1
            ) e on true
           where d.candidate_id = c.candidate_id
             and d.document_type = 'WORKER_PORTRAIT'
           order by d.version desc
           limit 1
        ) latest on true
        left join lateral (
          select cd.document_id, cd.version, cd.checksum_sha256, cd.mime_type, cd.size_bytes
            from public.direct_entry_current_documents cd
           where cd.candidate_id = c.candidate_id
             and cd.document_type = 'WORKER_PORTRAIT'
        ) current_document on true
        left join lateral (
          select cd.document_id,
                 cd.version,
                 cd.checksum_sha256,
                 cd.mime_type,
                 cd.size_bytes,
                 coalesce(sc.worker_portrait_origin, 'ENROLLMENT') as resolved_origin,
                 case
                   when coalesce(sc.worker_portrait_origin, 'ENROLLMENT') = 'LEGACY_ADDED'
                     then coalesce(sc.worker_portrait_added_at, cd.updated_at)
                   else null
                 end as resolved_added_at
            from public.direct_entries se
            join public.direct_entry_candidates sc
              on sc.candidate_id = se.candidate_id
            join public.direct_entry_current_documents cd
              on cd.candidate_id = se.candidate_id
             and cd.document_type = 'WORKER_PORTRAIT'
           where v_entry.worker_id is not null
             and se.worker_id = v_entry.worker_id
             and se.entry_id <> v_entry.entry_id
             and se.deleted_at is null
             and se.voided_at is null
             and cd.checksum_sha256 is not null
           order by cd.updated_at desc, se.created_at desc, cd.document_id desc
           limit 1
        ) inherited_portrait on current_document.document_id is null
       where c.candidate_id = v_entry.candidate_id
    ) else null end,
    'documents', case when v_documents then (
      with own_docs as (
        select d.document_id,
               d.document_type,
               d.version,
               d.size_bytes,
               d.mime_type,
               d.upload_status,
               d.scan_status,
               d.validation_status,
               null::uuid as inherited_from_entry_id
          from public.direct_entry_current_documents d
         where d.candidate_id = v_entry.candidate_id
           and d.document_type <> 'WORKER_PORTRAIT'
      ),
      inherited_identity_docs as (
        select distinct on (cd.document_type)
               cd.document_id,
               cd.document_type,
               cd.version,
               cd.size_bytes,
               cd.mime_type,
               cd.upload_status,
               cd.scan_status,
               cd.validation_status,
               se.entry_id as inherited_from_entry_id
          from public.direct_entries se
          join public.direct_entry_current_documents cd
            on cd.candidate_id = se.candidate_id
         where v_entry.worker_id is not null
           and se.worker_id = v_entry.worker_id
           and se.entry_id <> v_entry.entry_id
           and se.deleted_at is null
           and se.voided_at is null
           and cd.document_type in ('CCCD_FRONT', 'CCCD_BACK')
           and not exists (
             select 1 from own_docs od where od.document_type = cd.document_type
           )
         order by cd.document_type, cd.updated_at desc, se.created_at desc, cd.document_id desc
      ),
      combined as (
        select * from own_docs
        union all
        select * from inherited_identity_docs
      )
      select coalesce(jsonb_agg(
        case
          when d.inherited_from_entry_id is null then jsonb_build_object(
            'document_id', d.document_id, 'document_type', d.document_type,
            'version', d.version, 'size_bytes', d.size_bytes, 'mime_type', d.mime_type,
            'upload_status', d.upload_status, 'scan_status', d.scan_status,
            'validation_status', d.validation_status
          )
          else jsonb_build_object(
            'document_id', d.document_id, 'document_type', d.document_type,
            'version', d.version, 'size_bytes', d.size_bytes, 'mime_type', d.mime_type,
            'upload_status', d.upload_status, 'scan_status', d.scan_status,
            'validation_status', d.validation_status,
            'inherited_from_entry_id', d.inherited_from_entry_id
          )
        end
        order by d.document_type, d.version
      ), '[]'::jsonb)
        from combined d
    ) else '[]'::jsonb end
  );
  return v_result;
end;
$function$;

revoke all on function public.direct_entry_read_projection(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_read_projection(uuid, uuid, uuid)
  to service_role;

drop function if exists public.worker_identity_list_workers_filtered(
  uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean
);

create or replace function public.worker_identity_list_workers_filtered(
  p_actor_app_user_id uuid,
  p_scope text,
  p_worker_id uuid default null,
  p_intake_confirmation_status text default null,
  p_project_id text default null,
  p_search text default null,
  p_page_size integer default 25,
  p_authorization_date date default null,
  p_recruiter_id uuid default null,
  p_employment_status text default null,
  p_cursor text default null,
  p_first_work_date_from date default null,
  p_first_work_date_to date default null,
  p_provider_type text default null,
  p_labor_type text default null,
  p_include_worker_account_state boolean default false,
  p_borrowed_id_only boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_audience jsonb;
  v_scope text;
  v_recruiter_ids uuid[];
  v_project_ids text[];
  v_team_id uuid;
  v_is_full_admin boolean := false;
  v_can_own_submission boolean := false;
  v_can_provision boolean := false;
  v_team_leader_team_id uuid := null;
  v_page_size integer := coalesce(p_page_size, 25);
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_intake_status text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_intake_confirmation_status, ''))), '');
  v_provider_type text := nullif(pg_catalog.btrim(coalesce(p_provider_type, '')), '');
  v_labor_type text := nullif(pg_catalog.btrim(coalesce(p_labor_type, '')), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_digits text := null;
  v_filter_phone text := null;
  v_target_worker_id uuid := null;
  v_cursor_stamp timestamp with time zone := null;
  v_cursor_id uuid := null;
  v_scanned integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_next_cursor text := null;
  v_summary jsonb := pg_catalog.jsonb_build_object('total_workers', 0, 'project_count', 0, 'recruiter_count', 0);
begin
  if p_actor_app_user_id is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  select u.auth_subject
    into v_auth_subject
    from public.direct_entry_app_users u
   where u.app_user_id = p_actor_app_user_id
     and u.enabled;

  if not found or v_auth_subject is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  v_audience := public.direct_entry_worker_directory_audience(
    v_auth_subject, p_actor_app_user_id, p_scope, v_project_id
  );
  v_scope := v_audience->>'scope';
  v_team_id := nullif(v_audience->>'team_id', '')::uuid;
  v_recruiter_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'recruiter_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'recruiter_ids')::uuid)
  end;
  v_project_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'project_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'project_ids'))
  end;

  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;
  if v_intake_status is not null and v_intake_status not in ('PENDING', 'CONFIRMED') then
    raise exception 'invalid intake confirmation status filter' using errcode = '22023';
  end if;
  if p_employment_status is not null and p_employment_status not in ('UNCONFIRMED', 'ON', 'OFF') then
    raise exception 'invalid employment status filter' using errcode = '22023';
  end if;
  if v_provider_type is not null and v_provider_type not in ('hrp', 'hrp_direct', 'hrp_ctv', 'vendor') then
    raise exception 'invalid provider type filter' using errcode = '22023';
  end if;
  if v_labor_type is not null and v_labor_type !~ '^[A-Z][A-Z0-9_]{0,63}$' then
    raise exception 'invalid labor type filter' using errcode = '22023';
  end if;
  if p_first_work_date_from is not null
     and p_first_work_date_to is not null
     and p_first_work_date_from > p_first_work_date_to then
    raise exception 'invalid first work date range' using errcode = '22023';
  end if;
  if p_cursor is not null then
    if p_cursor !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'invalid cursor' using errcode = '22023';
    end if;
    v_cursor_stamp := pg_catalog.split_part(p_cursor, '|', 1)::timestamp with time zone;
    v_cursor_id := pg_catalog.split_part(p_cursor, '|', 2)::uuid;
  end if;
  if v_search is not null then
    if pg_catalog.char_length(v_search) > 100 or v_search ~ '[[:cntrl:]]' then
      raise exception 'invalid worker search' using errcode = '22023';
    end if;
    v_search_digits := nullif(pg_catalog.regexp_replace(v_search, '[^0-9]+', '', 'g'), '');
    if public.worker_identity_normalize_cccd_12(v_search) is null then
      v_filter_phone := public.crm__internal_normalize_phone(v_search);
    end if;
  end if;

  if p_worker_id is not null then
    v_target_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id),
      p_worker_id
    );
  end if;

  begin
    perform public.direct_entry_assert_actor_app_user_admin(v_auth_subject, p_actor_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  v_can_own_submission :=
    public.direct_entry_authz__internal_has_paired_capability(p_actor_app_user_id, 'submission_create', 'OWN', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_actor_app_user_id, 'submission_create', 'ALL', null);

  if coalesce(p_include_worker_account_state, false) then
    begin
      perform public.direct_entry_assert_actor_external_account_provisioner(v_auth_subject, p_actor_app_user_id);
      v_can_provision := true;
    exception when insufficient_privilege then
      v_can_provision := false;
    end;
  end if;

  begin
    v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      v_auth_subject, p_actor_app_user_id, null
    );
  exception when insufficient_privilege then
    v_team_leader_team_id := null;
  end;

  with candidates as (
    select e.entry_id,
           e.submission_id,
           s.created_by_user_id as submission_created_by_user_id,
           e.created_at,
           e.version,
           e.project_id,
           e.team_id,
           e.created_by_user_id,
           e.first_work_date,
           e.employee_code,
           e.worker_details,
           e.recruiter_id,
           e.provider_type,
           e.collaborator_id,
           col.display_name as collaborator_display_name,
           e.labor_type,
           (select lt.display_name from public.direct_entry_labor_types lt
             where lt.labor_type_key = e.labor_type) as labor_type_display,
           s.state,
           pr.display_name as project_display,
           rc.display_name as recruiter_display,
           st.status as employment_status,
           pay.state as payment_state,
           pay.account_number,
           pay.bank_id,
           pay.account_holder_name,
           pay.version as payment_version,
           e.worker_id,
           wp.worker_code,
           wp.version as worker_profile_version,
           wp.national_id_kind as wp_national_id_kind,
           wp.national_id_normalized as wp_national_id_normalized,
           e.intake_confirmation_status,
           e.intake_confirmed_at,
           e.transfer_source_entry_id,
           e.assignment_kind,
           e.loan_home_entry_id,
           loan_hp.display_name as loan_home_project_name,
           e.counts_for_recruitment_kpi,
           e.loan_counts_for_recruitment_kpi,
           e.is_borrowed_id,
           e.borrowed_holder_full_name,
           e.borrowed_holder_cccd_normalized
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      join public.recruiters rc
        on rc.recruiter_id = e.recruiter_id
      left join public.worker_profiles wp
        on wp.worker_id = e.worker_id
      left join public.collaborators col
        on col.collaborator_id = e.collaborator_id
      left join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.version desc
         limit 1
      ) st on true
      left join public.direct_entries loan_he
        on loan_he.entry_id = e.loan_home_entry_id
      left join public.direct_entry_projects loan_hp
        on loan_hp.project_id = loan_he.project_id
      left join public.direct_entry_payments pay
        on pay.entry_id = e.entry_id
     where e.deleted_at is null and e.voided_at is null
       and s.state = 'SUBMITTED'
       and (
         v_scope = 'all'
         or (v_scope = 'recruited' and e.recruiter_id = any(v_recruiter_ids))
         or (v_scope = 'managed' and e.project_id = any(v_project_ids))
         or (v_scope = 'team' and e.team_id = v_team_id)
       )
       and (v_target_worker_id is null or e.worker_id = v_target_worker_id)
       and (v_intake_status is null or e.intake_confirmation_status = v_intake_status)
       and (v_project_id is null or e.project_id = v_project_id)
       and (p_recruiter_id is null or e.recruiter_id = p_recruiter_id)
       and (p_employment_status is null or st.status = p_employment_status)
       and (p_first_work_date_from is null or e.first_work_date >= p_first_work_date_from)
       and (p_first_work_date_to is null or e.first_work_date <= p_first_work_date_to)
       and (
         v_provider_type is null
         or (v_provider_type = 'hrp' and e.provider_type = 'hrp')
         or (v_provider_type = 'hrp_direct' and e.provider_type = 'hrp' and e.collaborator_id is null)
         or (v_provider_type = 'hrp_ctv' and e.provider_type = 'hrp' and e.collaborator_id is not null)
         or (v_provider_type = 'vendor' and e.provider_type = 'vendor')
       )
       and (v_labor_type is null or e.labor_type = v_labor_type)
       and (not coalesce(p_borrowed_id_only, false) or e.is_borrowed_id = true)
       and (
         v_search is null
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.worker_details->>'display_name', '')), pg_catalog.lower(v_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.employee_code, '')), pg_catalog.lower(v_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(wp.worker_code, '')), pg_catalog.lower(v_search)) > 0
         or (
           e.is_borrowed_id
           and e.borrowed_holder_full_name is not null
           and pg_catalog.strpos(pg_catalog.lower(e.borrowed_holder_full_name), pg_catalog.lower(v_search)) > 0
         )
         or (
           v_search_digits is not null
           and pg_catalog.length(v_search_digits) >= 4
           and e.is_borrowed_id
           and e.borrowed_holder_cccd_normalized is not null
           and pg_catalog.strpos(e.borrowed_holder_cccd_normalized, v_search_digits) > 0
         )
         or (
           e.worker_id is not null
           and exists (
             select 1
               from public.worker_code_aliases wca
              where wca.worker_id = e.worker_id
                and wca.is_active
                and pg_catalog.strpos(pg_catalog.lower(wca.alias_code), pg_catalog.lower(v_search)) > 0
           )
         )
         or (
           v_filter_phone is not null
           and (
             public.crm__internal_normalize_phone(
               case
                 when e.worker_details->'phone'->>'state' = 'provided'
                   then e.worker_details->'phone'->>'value'
                 else null
               end
             ) = v_filter_phone
             or (
               e.worker_id is not null
               and public.crm__internal_normalize_phone(wp.phone) = v_filter_phone
             )
           )
         )
       )
  ),
  summary as (
    select count(*)::bigint as total_workers,
           count(distinct project_id)::bigint as project_count,
           count(distinct recruiter_id)::bigint as recruiter_count
      from candidates
  ),
  page as (
    select c.*,
           pg_catalog.to_char(c.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
             || '|' || c.entry_id::text as cursor
      from candidates c
     where v_cursor_stamp is null
        or (c.created_at, c.entry_id) < (v_cursor_stamp, v_cursor_id)
     order by c.created_at desc, c.entry_id desc
     limit v_page_size + 1
  ),
  trimmed as (
    select * from page order by created_at desc, entry_id desc limit v_page_size
  )
  select
    (select count(*)::int from page),
    (
      select coalesce(pg_catalog.jsonb_agg(
               (
                 pg_catalog.jsonb_build_object(
                   'entry_id', t.entry_id,
                   'submission_id', t.submission_id,
                   'entry_version', t.version,
                   'submission_state', t.state,
                   'employee_code', t.employee_code,
                   'display_name', t.worker_details->>'display_name',
                   'project_id', t.project_id,
                   'project_display', t.project_display,
                   'first_work_date', pg_catalog.to_char(t.first_work_date, 'YYYY-MM-DD'),
                   'labor_type', t.labor_type,
                   'labor_type_display', t.labor_type_display,
                   'employment_status', t.employment_status,
                   'recruiter_id', t.recruiter_id,
                   'recruiter_display', t.recruiter_display,
                   'provider_type', t.provider_type,
                   'collaborator_id', t.collaborator_id,
                   'collaborator_display_name', t.collaborator_display_name,
                   'worker_id', t.worker_id,
                   'worker_code', t.worker_code,
                   'intake_confirmation_status', t.intake_confirmation_status,
                   'intake_confirmed_at', case
                     when t.intake_confirmed_at is not null
                       then pg_catalog.to_char(t.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                     else null
                   end,
                   'transfer_source_entry_id', t.transfer_source_entry_id,
                   'assignment_kind', t.assignment_kind,
                   'loan_home_entry_id', t.loan_home_entry_id,
                   'loan_home_project_name', t.loan_home_project_name,
                   'counts_for_recruitment_kpi', t.counts_for_recruitment_kpi,
                   'loan_counts_for_recruitment_kpi', t.loan_counts_for_recruitment_kpi,
                   'active_loan_out_project_name', home_loan.active_loan_out_project_name,
                   'pending_loan_target_entry_id', home_loan.pending_loan_target_entry_id,
                   'pending_loan_target_project_name', home_loan.pending_loan_target_project_name,
                   'is_borrowed_id', t.is_borrowed_id,
                   'borrowed_holder_full_name', t.borrowed_holder_full_name,
                   'borrowed_holder_cccd_masked', public.direct_entry__internal_mask_borrowed_cccd(t.borrowed_holder_cccd_normalized),
                   'can_self_withdraw', false,
                   'can_cancel_pending_intake', (
                     t.intake_confirmation_status = 'PENDING'
                     and (
                       v_is_full_admin
                       or (
                         v_can_own_submission
                         and (
                           t.created_by_user_id = p_actor_app_user_id
                           or t.submission_created_by_user_id = p_actor_app_user_id
                         )
                       )
                     )
                   ),
                   'sibling_pending_intake_count', case
                     when t.intake_confirmation_status = 'PENDING'
                       and (
                         v_is_full_admin
                         or (
                           v_can_own_submission
                           and (
                             t.created_by_user_id = p_actor_app_user_id
                             or t.submission_created_by_user_id = p_actor_app_user_id
                           )
                         )
                       )
                       then coalesce(sib_pend.sibling_pending_count, 0)
                     else 0
                   end,
                   'payment', case
                     when t.payment_state is not null then pg_catalog.jsonb_build_object(
                       'state', t.payment_state,
                       'account_number', t.account_number,
                       'bank_id', t.bank_id,
                       'account_holder_name', t.account_holder_name,
                       'version', t.payment_version
                     )
                     else null
                   end,
                   'pending_request', case when pr.request_id is null then null else pg_catalog.jsonb_build_object(
                     'request_id', pr.request_id,
                     'state', 'PENDING',
                     'version', pr.version
                   ) end,
                   'last_decision', case when ld.state is null then null else pg_catalog.jsonb_build_object(
                     'state', ld.state,
                     'decided_at', pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'YYYY-MM-DD')
                       || 'T' || pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'HH24:MI:SS.US')
                       || 'Z'
                   ) end,
                   'is_project_manager', sw_ctx.is_pm,
                   'allowed_actions', pg_catalog.jsonb_build_object(
                     'view', true,
                     'view_pii', true,
                     'view_payment', true,
                     'direct_edit', public.direct_entry_resolve_direct_edit_authority(
                       v_auth_subject, p_actor_app_user_id, t.created_by_user_id, t.team_id,
                       t.project_id, v_is_full_admin, v_team_leader_team_id
                     ) is not null,
                     'propose_change', sw_ctx.is_pm,
                     'propose_change_code', case
                       when sw_ctx.is_pm then null
                       else 'NOT_PROJECT_MANAGER'
                     end
                   )
                 ) || case
                   when coalesce(p_include_worker_account_state, false) then pg_catalog.jsonb_build_object(
                     'worker_profile_version', t.worker_profile_version,
                     'worker_account_linked', l.is_linked,
                     'can_reset_worker_password', (v_is_full_admin and l.is_linked),
                     'cccd_locked', l.is_linked
                   ) || case
                     when v_can_provision then pg_catalog.jsonb_build_object(
                       'worker_account_state', case
                         when c.resolved_cccd is null then 'MISSING_CCCD'
                         when wa.account_state in ('ACTIVE', 'LOCKED') then 'EXISTS'
                         else 'AVAILABLE'
                       end
                     )
                     else '{}'::jsonb
                   end
                   else '{}'::jsonb
                 end
               )
               order by t.created_at desc, t.entry_id desc
             ), '[]'::jsonb)
        from trimmed t
        cross join lateral (
          select coalesce(public.direct_entry_actor_is_assigned_project_manager(p_actor_app_user_id, t.project_id), false) as is_pm
        ) sw_ctx
        left join lateral public.worker_identity__internal_home_entry_loan_state(t.entry_id) home_loan on true
        left join lateral (
          select count(*)::integer as sibling_pending_count
            from public.direct_entries sib
           where sib.submission_id = t.submission_id
             and sib.entry_id <> t.entry_id
             and sib.deleted_at is null
             and sib.voided_at is null
             and sib.intake_confirmation_status = 'PENDING'
        ) sib_pend on (t.intake_confirmation_status = 'PENDING')
        cross join lateral (
          select coalesce(
                   case
                     when t.wp_national_id_kind = 'CCCD_12'
                       then public.worker_account__internal_normalize_cccd(t.wp_national_id_normalized)
                     else null
                   end,
                   case
                     when t.worker_details->'national_id'->>'state' = 'provided'
                       then public.worker_account__internal_normalize_cccd(t.worker_details->'national_id'->>'value')
                     else null
                   end
                 ) as resolved_cccd
        ) c
        left join lateral (
          select wa_row.*
            from public.worker_accounts wa_row
           where (t.worker_id is not null and wa_row.worker_id = t.worker_id)
              or (t.worker_id is null and c.resolved_cccd is not null and wa_row.cccd_normalized = c.resolved_cccd)
              or (t.worker_id is not null and wa_row.worker_id is null and c.resolved_cccd is not null and wa_row.cccd_normalized = c.resolved_cccd)
           order by (t.worker_id is not null and wa_row.worker_id = t.worker_id) desc,
                    wa_row.created_at asc
           limit 1
        ) wa on true
        cross join lateral (
          select (
            public.worker_account__internal_entry_cccd_locked(t.entry_id)
            or (
              t.worker_id is not null
              and wa.worker_account_id is not null
              and wa.worker_id = t.worker_id
              and wa.account_state in ('ACTIVE', 'LOCKED')
              and not exists (
                select 1
                  from public.worker_account_entry_links el
                 where el.worker_account_id = wa.worker_account_id
              )
            )
          ) as is_linked
        ) l
        left join lateral (
          select r.request_id, r.version
            from public.direct_entry_change_requests r
            join public.direct_entry_change_request_items i
              on i.request_id = r.request_id
           where i.entry_id = t.entry_id
             and r.state = 'PENDING'
           order by r.created_at desc, r.request_id desc
           limit 1
        ) pr on true
        left join lateral (
          select r.state, r.decided_at
            from public.direct_entry_change_requests r
            join public.direct_entry_change_request_items i
              on i.request_id = r.request_id
           where i.entry_id = t.entry_id
             and r.state in ('APPROVED', 'REJECTED')
           order by r.decided_at desc nulls last, r.request_id desc
           limit 1
        ) ld on true
    ),
    (
      select t.cursor from trimmed t
       order by t.created_at asc, t.entry_id asc
       limit 1
    ),
    (
      select pg_catalog.jsonb_build_object(
        'total_workers', s.total_workers,
        'project_count', s.project_count,
        'recruiter_count', s.recruiter_count
      ) from summary s
    )
  into v_scanned, v_items, v_next_cursor, v_summary;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'scope', v_scope,
    'page_size', v_page_size,
    'has_more', v_scanned > v_page_size,
    'next_cursor', case when v_scanned > v_page_size then v_next_cursor else null end,
    'summary', v_summary,
    'authorization_date', coalesce(p_authorization_date, public.direct_entry_authorization_date())
  );
end;
$function$;

revoke all on function public.worker_identity_list_workers_filtered(
  uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_list_workers_filtered(
  uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean, boolean
) to service_role;

create or replace function public.worker_identity_get_worker_directory_by_entry(
  p_actor_app_user_id uuid,
  p_scope text,
  p_entry_id uuid,
  p_project_id text default null,
  p_authorization_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_audience jsonb;
  v_scope text;
  v_team_id uuid;
  v_recruiter_ids uuid[];
  v_project_ids text[];
  v_is_full_admin boolean := false;
  v_can_own_submission boolean := false;
  v_can_provision boolean := false;
  v_team_leader_team_id uuid := null;
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_items jsonb := '[]'::jsonb;
  v_summary jsonb := pg_catalog.jsonb_build_object('total_workers', 0, 'project_count', 0, 'recruiter_count', 0);
begin
  if p_actor_app_user_id is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;
  if p_entry_id is null then
    raise exception 'invalid entry_id' using errcode = '22023';
  end if;

  select u.auth_subject
    into v_auth_subject
    from public.direct_entry_app_users u
   where u.app_user_id = p_actor_app_user_id
     and u.enabled;

  if not found or v_auth_subject is null then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  v_audience := public.direct_entry_worker_directory_audience(
    v_auth_subject, p_actor_app_user_id, p_scope, v_project_id
  );
  v_scope := v_audience->>'scope';
  v_team_id := nullif(v_audience->>'team_id', '')::uuid;
  v_recruiter_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'recruiter_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'recruiter_ids')::uuid)
  end;
  v_project_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'project_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'project_ids'))
  end;

  begin
    perform public.direct_entry_assert_actor_app_user_admin(v_auth_subject, p_actor_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  v_can_own_submission :=
    public.direct_entry_authz__internal_has_paired_capability(p_actor_app_user_id, 'submission_create', 'OWN', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_actor_app_user_id, 'submission_create', 'ALL', null);

  begin
    perform public.direct_entry_assert_actor_external_account_provisioner(v_auth_subject, p_actor_app_user_id);
    v_can_provision := true;
  exception when insufficient_privilege then
    v_can_provision := false;
  end;

  begin
    v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      v_auth_subject, p_actor_app_user_id, null
    );
  exception when insufficient_privilege then
    v_team_leader_team_id := null;
  end;

  with matched as (
    select e.entry_id,
           e.submission_id,
           s.created_by_user_id as submission_created_by_user_id,
           e.version,
           e.project_id,
           e.team_id,
           e.created_by_user_id,
           e.first_work_date,
           e.employee_code,
           e.worker_details,
           e.recruiter_id,
           e.provider_type,
           e.collaborator_id,
           col.display_name as collaborator_display_name,
           e.labor_type,
           (select lt.display_name from public.direct_entry_labor_types lt
             where lt.labor_type_key = e.labor_type) as labor_type_display,
           s.state,
           pr.display_name as project_display,
           rc.display_name as recruiter_display,
           st.status as employment_status,
           pay.state as payment_state,
           pay.account_number,
           pay.bank_id,
           pay.account_holder_name,
           pay.version as payment_version,
           e.worker_id,
           wp.worker_code,
           e.intake_confirmation_status,
           e.intake_confirmed_at,
           e.transfer_source_entry_id,
           e.assignment_kind,
           e.loan_home_entry_id,
           loan_hp.display_name as loan_home_project_name,
           e.counts_for_recruitment_kpi,
           e.loan_counts_for_recruitment_kpi,
           e.is_borrowed_id,
           e.borrowed_holder_full_name,
           e.borrowed_holder_cccd_normalized,
           public.worker_account__internal_entry_cccd_locked(e.entry_id) as is_linked,
           case when e.worker_details->'national_id'->>'state' = 'provided'
             then public.worker_account__internal_normalize_cccd(e.worker_details->'national_id'->>'value')
             else null
           end as normalized_cccd
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      join public.recruiters rc
        on rc.recruiter_id = e.recruiter_id
      left join public.worker_profiles wp
        on wp.worker_id = e.worker_id
      left join public.collaborators col
        on col.collaborator_id = e.collaborator_id
      left join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.version desc
         limit 1
      ) st on true
      left join public.direct_entries loan_he
        on loan_he.entry_id = e.loan_home_entry_id
      left join public.direct_entry_projects loan_hp
        on loan_hp.project_id = loan_he.project_id
      left join public.direct_entry_payments pay
        on pay.entry_id = e.entry_id
     where e.entry_id = p_entry_id
       and e.deleted_at is null
       and e.voided_at is null
       and s.state = 'SUBMITTED'
       and (
         v_scope = 'all'
         or (v_scope = 'recruited' and e.recruiter_id = any(v_recruiter_ids))
         or (v_scope = 'managed' and e.project_id = any(v_project_ids))
         or (v_scope = 'team' and e.team_id = v_team_id)
       )
       and (v_project_id is null or e.project_id = v_project_id)
     limit 1
  )
  select
    coalesce(pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'entry_id', t.entry_id,
        'submission_id', t.submission_id,
        'entry_version', t.version,
        'submission_state', t.state,
        'employee_code', t.employee_code,
        'display_name', t.worker_details->>'display_name',
        'project_id', t.project_id,
        'project_display', t.project_display,
        'first_work_date', pg_catalog.to_char(t.first_work_date, 'YYYY-MM-DD'),
        'labor_type', t.labor_type,
        'labor_type_display', t.labor_type_display,
        'employment_status', t.employment_status,
        'recruiter_id', t.recruiter_id,
        'recruiter_display', t.recruiter_display,
        'provider_type', t.provider_type,
        'collaborator_id', t.collaborator_id,
        'collaborator_display_name', t.collaborator_display_name,
        'worker_id', t.worker_id,
        'worker_code', t.worker_code,
        'intake_confirmation_status', t.intake_confirmation_status,
        'intake_confirmed_at', case
          when t.intake_confirmed_at is not null
            then pg_catalog.to_char(t.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
          else null
        end,
        'transfer_source_entry_id', t.transfer_source_entry_id,
        'assignment_kind', t.assignment_kind,
        'loan_home_entry_id', t.loan_home_entry_id,
        'loan_home_project_name', t.loan_home_project_name,
        'counts_for_recruitment_kpi', t.counts_for_recruitment_kpi,
        'loan_counts_for_recruitment_kpi', t.loan_counts_for_recruitment_kpi,
        'active_loan_out_project_name', home_loan.active_loan_out_project_name,
        'pending_loan_target_entry_id', home_loan.pending_loan_target_entry_id,
        'pending_loan_target_project_name', home_loan.pending_loan_target_project_name,
        'is_borrowed_id', t.is_borrowed_id,
        'borrowed_holder_full_name', t.borrowed_holder_full_name,
        'borrowed_holder_cccd_masked', public.direct_entry__internal_mask_borrowed_cccd(t.borrowed_holder_cccd_normalized),
        'can_self_withdraw', false,
        'can_cancel_pending_intake', (
          t.intake_confirmation_status = 'PENDING'
          and (
            v_is_full_admin
            or (
              v_can_own_submission
              and (
                t.created_by_user_id = p_actor_app_user_id
                or t.submission_created_by_user_id = p_actor_app_user_id
              )
            )
          )
        ),
        'sibling_pending_intake_count', case
          when t.intake_confirmation_status = 'PENDING'
            and (
              v_is_full_admin
              or (
                v_can_own_submission
                and (
                  t.created_by_user_id = p_actor_app_user_id
                  or t.submission_created_by_user_id = p_actor_app_user_id
                )
              )
            )
            then coalesce(sib_pend.sibling_pending_count, 0)
          else 0
        end,
        'worker_account_linked', t.is_linked,
        'can_reset_worker_password', (v_is_full_admin and t.is_linked),
        'cccd_locked', t.is_linked,
        'payment', case
          when t.payment_state is not null then pg_catalog.jsonb_build_object(
            'state', t.payment_state,
            'account_number', t.account_number,
            'bank_id', t.bank_id,
            'account_holder_name', t.account_holder_name,
            'version', t.payment_version
          )
          else null
        end,
        'pending_request', case when pr.request_id is null then null else pg_catalog.jsonb_build_object(
          'request_id', pr.request_id,
          'state', 'PENDING',
          'version', pr.version
        ) end,
        'last_decision', case when ld.state is null then null else pg_catalog.jsonb_build_object(
          'state', ld.state,
          'decided_at', pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'YYYY-MM-DD')
            || 'T' || pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'HH24:MI:SS.US')
            || 'Z'
        ) end,
        'is_project_manager', sw_ctx.is_pm,
        'allowed_actions', pg_catalog.jsonb_build_object(
          'view', true,
          'view_pii', true,
          'view_payment', true,
          'direct_edit', public.direct_entry_resolve_direct_edit_authority(
            v_auth_subject, p_actor_app_user_id, t.created_by_user_id, t.team_id,
            t.project_id, v_is_full_admin, v_team_leader_team_id
          ) is not null,
          'propose_change', sw_ctx.is_pm,
          'propose_change_code', case
            when sw_ctx.is_pm then null
            else 'NOT_PROJECT_MANAGER'
          end
        )
      ) || case
        when v_can_provision then pg_catalog.jsonb_build_object(
          'worker_account_state', case
            when t.normalized_cccd is null then 'MISSING_CCCD'
            when wa.account_state in ('ACTIVE', 'LOCKED') then 'EXISTS'
            else 'AVAILABLE'
          end
        )
        else '{}'::jsonb
      end
    ), '[]'::jsonb),
    pg_catalog.jsonb_build_object(
      'total_workers', count(*)::bigint,
      'project_count', count(distinct t.project_id)::bigint,
      'recruiter_count', count(distinct t.recruiter_id)::bigint
    )
    into v_items, v_summary
    from matched t
    cross join lateral (
      select coalesce(public.direct_entry_actor_is_assigned_project_manager(p_actor_app_user_id, t.project_id), false) as is_pm
    ) sw_ctx
    left join lateral public.worker_identity__internal_home_entry_loan_state(t.entry_id) home_loan on true
    left join lateral (
      select count(*)::integer as sibling_pending_count
        from public.direct_entries sib
       where sib.submission_id = t.submission_id
         and sib.entry_id <> t.entry_id
         and sib.deleted_at is null
         and sib.voided_at is null
         and sib.intake_confirmation_status = 'PENDING'
    ) sib_pend on (t.intake_confirmation_status = 'PENDING')
    left join public.worker_accounts wa
      on wa.cccd_normalized = t.normalized_cccd
    left join lateral (
      select r.request_id, r.version
        from public.direct_entry_change_requests r
        join public.direct_entry_change_request_items i
          on i.request_id = r.request_id
       where i.entry_id = t.entry_id
         and r.state = 'PENDING'
       order by r.created_at desc, r.request_id desc
       limit 1
    ) pr on true
    left join lateral (
      select r.state, r.decided_at
        from public.direct_entry_change_requests r
        join public.direct_entry_change_request_items i
          on i.request_id = r.request_id
       where i.entry_id = t.entry_id
         and r.state in ('APPROVED', 'REJECTED')
       order by r.decided_at desc nulls last, r.request_id desc
       limit 1
    ) ld on true;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'scope', v_scope,
    'page_size', 1,
    'has_more', false,
    'next_cursor', null,
    'summary', v_summary,
    'authorization_date', coalesce(p_authorization_date, public.direct_entry_authorization_date())
  );
end;
$function$;

revoke all on function public.worker_identity_get_worker_directory_by_entry(uuid, text, uuid, text, date)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_get_worker_directory_by_entry(uuid, text, uuid, text, date)
  to service_role;

create or replace function public.direct_entry_list_workers_search(
  p_search text,
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_scope text,
  p_project_id text,
  p_recruiter_id uuid,
  p_employment_status text,
  p_cursor text,
  p_page_size integer,
  p_first_work_date_from date,
  p_first_work_date_to date,
  p_provider_type text,
  p_labor_type text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_audience jsonb;
  v_scope text;
  v_recruiter_ids uuid[];
  v_project_ids text[];
  v_view_pii boolean;
  v_view_payment boolean;
  v_is_full_admin boolean := false;
  v_can_own_submission boolean := false;
  v_team_leader_team_id uuid;
  v_page_size integer;
  v_cursor_stamp timestamptz;
  v_cursor_id uuid;
  v_scanned integer;
  v_items jsonb;
  v_next_cursor text;
  v_summary jsonb;
  v_team_id uuid;
  v_filter_phone text := null;
  v_search_digits text := null;
begin
  v_audience := public.direct_entry_worker_directory_audience(
    p_auth_subject, p_app_user_id, p_scope, p_project_id
  );

  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    null;
  end;
  v_can_own_submission :=
    public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'OWN', null)
    or public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'submission_create', 'ALL', null);
  begin
    v_team_leader_team_id := public.direct_entry_assert_team_leader_current_team(
      p_auth_subject, p_app_user_id, null
    );
  exception when insufficient_privilege then
    v_team_leader_team_id := null;
  end;
  v_scope := v_audience->>'scope';
  v_team_id := nullif(v_audience->>'team_id', '')::uuid;
  v_view_pii := true;
  v_view_payment := true;
  v_recruiter_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'recruiter_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'recruiter_ids')::uuid)
  end;
  v_project_ids := case
    when pg_catalog.jsonb_array_length(v_audience->'project_ids') = 0 then null
    else array(select pg_catalog.jsonb_array_elements_text(v_audience->'project_ids'))
  end;

  v_page_size := coalesce(p_page_size, 25);
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'invalid page size' using errcode = '22023';
  end if;
  if p_employment_status is not null
     and p_employment_status not in ('UNCONFIRMED', 'ON', 'OFF') then
    raise exception 'invalid employment status filter' using errcode = '22023';
  end if;
  p_provider_type := nullif(pg_catalog.btrim(p_provider_type), '');
  if p_provider_type is not null
     and p_provider_type not in ('hrp', 'hrp_direct', 'hrp_ctv', 'vendor') then
    raise exception 'invalid provider type filter' using errcode = '22023';
  end if;
  p_labor_type := nullif(pg_catalog.btrim(p_labor_type), '');
  if p_labor_type is not null
     and p_labor_type !~ '^[A-Z][A-Z0-9_]{0,63}$' then
    raise exception 'invalid labor type filter' using errcode = '22023';
  end if;
  if p_first_work_date_from is not null
     and p_first_work_date_to is not null
     and p_first_work_date_from > p_first_work_date_to then
    raise exception 'invalid first work date range' using errcode = '22023';
  end if;
  if p_cursor is not null then
    if p_cursor !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'invalid cursor' using errcode = '22023';
    end if;
    v_cursor_stamp := pg_catalog.split_part(p_cursor, '|', 1)::timestamptz;
    v_cursor_id := pg_catalog.split_part(p_cursor, '|', 2)::uuid;
  end if;

  p_search := nullif(pg_catalog.btrim(p_search), '');
  if p_search is not null and
     (pg_catalog.char_length(p_search) > 100 or p_search ~ '[[:cntrl:]]') then
    raise exception 'invalid worker search' using errcode = '22023';
  end if;

  if p_search is not null then
    v_search_digits := nullif(pg_catalog.regexp_replace(p_search, '[^0-9]+', '', 'g'), '');
    if public.worker_identity_normalize_cccd_12(p_search) is null then
      v_filter_phone := public.crm__internal_normalize_phone(p_search);
    end if;
  end if;

  with candidates as (
    select e.entry_id,
           e.submission_id,
           s.created_by_user_id as submission_created_by_user_id,
           e.created_at,
           e.version,
           e.project_id,
           e.team_id,
           e.created_by_user_id,
           e.first_work_date,
           e.employee_code,
           e.worker_details,
           e.recruiter_id,
           e.provider_type,
           e.collaborator_id,
           col.display_name as collaborator_display_name,
           e.labor_type,
           (select lt.display_name from public.direct_entry_labor_types lt
             where lt.labor_type_key = e.labor_type) as labor_type_display,
           s.state,
           pr.display_name as project_display,
           rc.display_name as recruiter_display,
           st.status as employment_status,
           pay.state as payment_state,
           pay.account_number,
           pay.bank_id,
           pay.account_holder_name,
           pay.version as payment_version,
           e.worker_id,
           wp.worker_code,
           e.intake_confirmation_status,
           e.intake_confirmed_at,
           e.transfer_source_entry_id,
           e.assignment_kind,
           e.loan_home_entry_id,
           loan_hp.display_name as loan_home_project_name,
           e.counts_for_recruitment_kpi,
           e.loan_counts_for_recruitment_kpi,
           e.is_borrowed_id,
           e.borrowed_holder_full_name,
           e.borrowed_holder_cccd_normalized
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
      join public.direct_entry_projects pr
        on pr.project_id = e.project_id
      join public.recruiters rc
        on rc.recruiter_id = e.recruiter_id
      left join public.worker_profiles wp
        on wp.worker_id = e.worker_id
      left join public.collaborators col
        on col.collaborator_id = e.collaborator_id
      left join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.version desc
         limit 1
      ) st on true
      left join public.direct_entries loan_he
        on loan_he.entry_id = e.loan_home_entry_id
      left join public.direct_entry_projects loan_hp
        on loan_hp.project_id = loan_he.project_id
      left join public.direct_entry_payments pay
        on pay.entry_id = e.entry_id
     where e.deleted_at is null and e.voided_at is null
       and s.state = 'SUBMITTED'
       and (
         v_scope = 'all'
         or (v_scope = 'recruited' and e.recruiter_id = any(v_recruiter_ids))
         or (v_scope = 'managed' and e.project_id = any(v_project_ids))
         or (v_scope = 'team' and e.team_id = v_team_id)
       )
       and (p_project_id is null or e.project_id = p_project_id)
       and (p_recruiter_id is null or e.recruiter_id = p_recruiter_id)
       and (p_employment_status is null or st.status = p_employment_status)
       and (p_first_work_date_from is null or e.first_work_date >= p_first_work_date_from)
       and (p_first_work_date_to is null or e.first_work_date <= p_first_work_date_to)
       and (
         p_provider_type is null
         or (p_provider_type = 'hrp' and e.provider_type = 'hrp')
         or (p_provider_type = 'hrp_direct' and e.provider_type = 'hrp' and e.collaborator_id is null)
         or (p_provider_type = 'hrp_ctv' and e.provider_type = 'hrp' and e.collaborator_id is not null)
         or (p_provider_type = 'vendor' and e.provider_type = 'vendor')
       )
       and (p_labor_type is null or e.labor_type = p_labor_type)
       and (
         p_search is null
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.worker_details->>'display_name', '')), pg_catalog.lower(p_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.employee_code, '')), pg_catalog.lower(p_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(wp.worker_code, '')), pg_catalog.lower(p_search)) > 0
         or (
           e.is_borrowed_id
           and e.borrowed_holder_full_name is not null
           and pg_catalog.strpos(pg_catalog.lower(e.borrowed_holder_full_name), pg_catalog.lower(p_search)) > 0
         )
         or (
           v_search_digits is not null
           and pg_catalog.length(v_search_digits) >= 4
           and e.is_borrowed_id
           and e.borrowed_holder_cccd_normalized is not null
           and pg_catalog.strpos(e.borrowed_holder_cccd_normalized, v_search_digits) > 0
         )
         or (
           e.worker_id is not null
           and exists (
             select 1
               from public.worker_code_aliases wca
              where wca.worker_id = e.worker_id
                and wca.is_active
                and pg_catalog.strpos(pg_catalog.lower(wca.alias_code), pg_catalog.lower(p_search)) > 0
           )
         )
         or (
           v_filter_phone is not null
           and (
             public.crm__internal_normalize_phone(
               case
                 when e.worker_details->'phone'->>'state' = 'provided'
                   then e.worker_details->'phone'->>'value'
                 else null
               end
             ) = v_filter_phone
             or (
               e.worker_id is not null
               and public.crm__internal_normalize_phone(wp.phone) = v_filter_phone
             )
           )
         )
       )
  ),
  summary as (
    select count(*)::bigint as total_workers,
           count(distinct project_id)::bigint as project_count,
           count(distinct recruiter_id)::bigint as recruiter_count
      from candidates
  ),
  page as (
    select c.*,
           pg_catalog.to_char(c.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
             || '|' || c.entry_id::text as cursor
      from candidates c
     where v_cursor_stamp is null
        or (c.created_at, c.entry_id) < (v_cursor_stamp, v_cursor_id)
     order by c.created_at desc, c.entry_id desc
     limit v_page_size + 1
  ),
  trimmed as (
    select * from page order by created_at desc, entry_id desc limit v_page_size
  )
  select
    (select count(*)::int from page),
    (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'entry_id', t.entry_id,
               'submission_id', t.submission_id,
               'entry_version', t.version,
               'submission_state', t.state,
               'employee_code', t.employee_code,
               'display_name', t.worker_details->>'display_name',
               'project_id', t.project_id,
               'project_display', t.project_display,
               'first_work_date', pg_catalog.to_char(t.first_work_date, 'YYYY-MM-DD'),
               'labor_type', t.labor_type,
               'labor_type_display', t.labor_type_display,
               'employment_status', t.employment_status,
               'recruiter_id', t.recruiter_id,
               'recruiter_display', t.recruiter_display,
               'provider_type', t.provider_type,
               'collaborator_id', t.collaborator_id,
               'collaborator_display_name', t.collaborator_display_name,
               'worker_id', t.worker_id,
               'worker_code', t.worker_code,
               'intake_confirmation_status', t.intake_confirmation_status,
               'intake_confirmed_at', case
                 when t.intake_confirmed_at is not null
                   then pg_catalog.to_char(t.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                 else null
               end,
               'transfer_source_entry_id', t.transfer_source_entry_id,
               'assignment_kind', t.assignment_kind,
               'loan_home_entry_id', t.loan_home_entry_id,
               'loan_home_project_name', t.loan_home_project_name,
               'counts_for_recruitment_kpi', t.counts_for_recruitment_kpi,
               'loan_counts_for_recruitment_kpi', t.loan_counts_for_recruitment_kpi,
               'active_loan_out_project_name', home_loan.active_loan_out_project_name,
               'pending_loan_target_entry_id', home_loan.pending_loan_target_entry_id,
               'pending_loan_target_project_name', home_loan.pending_loan_target_project_name,
               'is_borrowed_id', t.is_borrowed_id,
               'borrowed_holder_full_name', t.borrowed_holder_full_name,
               'borrowed_holder_cccd_masked', public.direct_entry__internal_mask_borrowed_cccd(t.borrowed_holder_cccd_normalized),
               'can_self_withdraw', false,
               'can_cancel_pending_intake', (
                 t.intake_confirmation_status = 'PENDING'
                 and (
                   v_is_full_admin
                   or (
                     v_can_own_submission
                     and (
                       t.created_by_user_id = p_app_user_id
                       or t.submission_created_by_user_id = p_app_user_id
                     )
                   )
                 )
               ),
               'sibling_pending_intake_count', case
                 when t.intake_confirmation_status = 'PENDING'
                   and (
                     v_is_full_admin
                     or (
                       v_can_own_submission
                       and (
                         t.created_by_user_id = p_app_user_id
                         or t.submission_created_by_user_id = p_app_user_id
                       )
                     )
                   )
                   then coalesce(sib_pend.sibling_pending_count, 0)
                 else 0
               end,
               'payment', case
                 when v_view_payment and t.payment_state is not null then pg_catalog.jsonb_build_object(
                   'state', t.payment_state,
                   'account_number', t.account_number,
                   'bank_id', t.bank_id,
                   'account_holder_name', t.account_holder_name,
                   'version', t.payment_version
                 )
                 else null
               end,
               'pending_request', case when pr.request_id is null then null else pg_catalog.jsonb_build_object(
                 'request_id', pr.request_id,
                 'state', 'PENDING',
                 'version', pr.version
               ) end,
               'last_decision', case when ld.state is null then null else pg_catalog.jsonb_build_object(
                 'state', ld.state,
                 'decided_at', pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'YYYY-MM-DD')
                   || 'T' || pg_catalog.to_char(ld.decided_at at time zone 'UTC', 'HH24:MI:SS.US')
                   || 'Z'
               ) end,
               'is_project_manager', sw_ctx.is_pm,
               'allowed_actions', pg_catalog.jsonb_build_object(
                 'view', true,
                 'view_pii', v_view_pii,
                 'view_payment', v_view_payment,
                 'direct_edit', public.direct_entry_resolve_direct_edit_authority(
                   p_auth_subject, p_app_user_id, t.created_by_user_id, t.team_id,
                   t.project_id, v_is_full_admin, v_team_leader_team_id
                 ) is not null,
                 'propose_change', sw_ctx.is_pm,
                 'propose_change_code', case
                   when sw_ctx.is_pm then null
                   else 'NOT_PROJECT_MANAGER'
                 end
               )
             ) order by t.created_at desc, t.entry_id desc), '[]'::jsonb)
        from trimmed t
        cross join lateral (
          select coalesce(public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, t.project_id), false) as is_pm
        ) sw_ctx
        left join lateral public.worker_identity__internal_home_entry_loan_state(t.entry_id) home_loan on true
        left join lateral (
          select count(*)::integer as sibling_pending_count
            from public.direct_entries sib
           where sib.submission_id = t.submission_id
             and sib.entry_id <> t.entry_id
             and sib.deleted_at is null
             and sib.voided_at is null
             and sib.intake_confirmation_status = 'PENDING'
        ) sib_pend on (t.intake_confirmation_status = 'PENDING')
        left join lateral (
          select r.request_id, r.version
            from public.direct_entry_change_requests r
            join public.direct_entry_change_request_items i
              on i.request_id = r.request_id
           where i.entry_id = t.entry_id
             and r.state = 'PENDING'
           order by r.created_at desc, r.request_id desc
           limit 1
        ) pr on true
        left join lateral (
          select r.state, r.decided_at
            from public.direct_entry_change_requests r
            join public.direct_entry_change_request_items i
              on i.request_id = r.request_id
           where i.entry_id = t.entry_id
             and r.state in ('APPROVED', 'REJECTED')
           order by r.decided_at desc nulls last, r.request_id desc
           limit 1
        ) ld on true
    ),
    (
      select t.cursor from trimmed t
       order by t.created_at asc, t.entry_id asc
       limit 1
    ),
    (
      select pg_catalog.jsonb_build_object(
        'total_workers', s.total_workers,
        'project_count', s.project_count,
        'recruiter_count', s.recruiter_count
      ) from summary s
    )
  into v_scanned, v_items, v_next_cursor, v_summary;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'scope', v_scope,
    'page_size', v_page_size,
    'has_more', v_scanned > v_page_size,
    'next_cursor', case when v_scanned > v_page_size then v_next_cursor else null end,
    'summary', v_summary,
    'authorization_date', public.direct_entry_authorization_date()
  );
end;
$function$;

revoke all on function public.direct_entry_list_workers_search(
  text, uuid, uuid, text, text, uuid, text, text, integer, date, date, text, text
) from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. Workday Payroll Candidate Loading & Worker Search RPCs
-- -----------------------------------------------------------------------------

create or replace function public.workday_payroll_get_matching_context_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_period_id uuid,
  p_project_ids text[] default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope jsonb;
  v_can_all boolean := false;
  v_allowed text[] := array[]::text[];
  v_req_projs text[] := p_project_ids;
  v_filter_projs text[] := null;
  v_period public.workday_recon_periods%rowtype;
  v_win_start date;
  v_win_end date;
  v_candidates jsonb := '[]'::jsonb;
  v_comp_aliases jsonb := '[]'::jsonb;
  v_rec_aliases jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);

  select p.*
    into v_period
    from public.workday_recon_periods p
   where p.period_id = p_period_id;

  if not found then
    raise exception 'WORKDAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  if v_req_projs is not null and coalesce(pg_catalog.array_length(v_req_projs, 1), 0) > 0 then
    if not v_can_all and exists (
      select 1
        from pg_catalog.unnest(v_req_projs) as rp
       where not (rp = any(v_allowed))
    ) then
      raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
    end if;
    v_filter_projs := v_req_projs;
  elsif not v_can_all then
    v_filter_projs := v_allowed;
  else
    select coalesce(pg_catalog.array_agg(p.project_id order by p.project_id), array[]::text[])
      into v_filter_projs
      from public.direct_entry_projects p
     where p.active = true;
  end if;

  v_win_start := (v_period.default_start_date - interval '15 days')::date;
  v_win_end := v_period.default_end_date;

  with target_entries as (
    select e.entry_id,
           coalesce(wp.merged_into_worker_id, wp.worker_id) as root_worker_id,
           e.project_id,
           e.assignment_kind,
           home_e.project_id as home_project_id,
           e.first_work_date,
           e.recruiter_id,
           coalesce(l.app_user_id, e.created_by_user_id) as recruiter_user_id,
           ls.status as emp_status,
           case when ls.status = 'OFF' then coalesce(ls.leave_date, ls.effective_date) else null end as leave_date,
           e.is_borrowed_id,
           e.borrowed_holder_full_name,
           e.borrowed_holder_cccd_normalized,
           e.borrowed_holder_cccd_hash
      from public.direct_entries e
      join public.worker_profiles wp
        on wp.worker_id = e.worker_id
      left join public.direct_entries home_e
        on home_e.entry_id = e.loan_home_entry_id
      left join public.direct_entry_app_user_recruiter_links l
        on l.recruiter_id = e.recruiter_id
       and l.verified = true
       and l.is_current = true
      left join lateral (
        select se.status, se.effective_date, se.leave_date
          from public.direct_entry_employment_status_events se
         where se.entry_id = e.entry_id
         order by se.effective_date desc, se.applied_at desc, se.event_id desc
         limit 1
      ) ls on true
     where e.deleted_at is null
       and e.worker_id is not null
       and e.loan_rejected_at is null
       and (
         e.project_id = any(v_filter_projs)
         or (home_e.project_id is not null and home_e.project_id = any(v_filter_projs))
       )
  ),
  att_by_worker_proj as (
    select te.root_worker_id,
           ae.project_id,
           pg_catalog.array_agg(distinct ae.shift_business_date::text order by ae.shift_business_date::text) as dates
      from target_entries te
      join public.worker_attendance_events ae
        on ae.entry_id = te.entry_id
       and ae.punch_type = 'CHECK_IN'
       and ae.shift_business_date between v_win_start and v_win_end
     group by te.root_worker_id, ae.project_id
  ),
  att_all_by_worker as (
    select abp.root_worker_id,
           pg_catalog.jsonb_object_agg(abp.project_id, pg_catalog.to_jsonb(abp.dates)) as by_project,
           (
             select coalesce(pg_catalog.jsonb_agg(distinct d order by d), '[]'::jsonb)
               from pg_catalog.unnest(
                 (select pg_catalog.array_agg(dt)
                    from att_by_worker_proj abp2, pg_catalog.unnest(abp2.dates) as dt
                   where abp2.root_worker_id = abp.root_worker_id)
               ) as d
           ) as all_dates
      from att_by_worker_proj abp
     group by abp.root_worker_id
  ),
  workers as (
    select distinct te.root_worker_id
      from target_entries te
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'worker_id', wp.worker_id,
        'worker_code', wp.worker_code,
        'full_name', wp.display_name,
        'national_id_hash', case
          when wp.national_id_normalized is not null
          then pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(wp.national_id_normalized, 'UTF8')), 'hex')
          else null
        end,
        'masked_cccd', case
          when wp.national_id_normalized is not null
          then '***' || pg_catalog.right(wp.national_id_normalized, 4)
          else null
        end,
        'episodes', coalesce((
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'episode_id', te.entry_id,
              'project_id', te.project_id,
              'episode_type', case when te.assignment_kind = 'TEMPORARY_LOAN' then 'TEMPORARY_LOAN' else 'PRIMARY' end,
              'home_project_id', te.home_project_id,
              'loan_to_project_id', case when te.assignment_kind = 'TEMPORARY_LOAN' then te.project_id else null end,
              'join_date', te.first_work_date::text,
              'leave_date', case when te.leave_date is not null then te.leave_date::text else null end,
              'recruiter_user_id', te.recruiter_user_id,
              'recruiter_id', te.recruiter_id::text,
              'status', coalesce(te.emp_status, 'ON'),
              'is_borrowed_id', te.is_borrowed_id,
              'borrowed_holder_full_name', te.borrowed_holder_full_name,
              'borrowed_holder_cccd_hash', te.borrowed_holder_cccd_hash,
              'borrowed_holder_cccd_masked', public.direct_entry__internal_mask_borrowed_cccd(te.borrowed_holder_cccd_normalized)
            )
            order by te.first_work_date desc, te.entry_id asc
          )
            from target_entries te
           where te.root_worker_id = wp.worker_id
        ), '[]'::jsonb),
        'attendance_dates', coalesce(aw.all_dates, '[]'::jsonb),
        'checkin_dates_by_project', coalesce(aw.by_project, '{}'::jsonb)
      )
      order by wp.worker_code asc
    ),
    '[]'::jsonb
  )
    into v_candidates
    from workers w
    join public.worker_profiles wp on wp.worker_id = w.root_worker_id
    left join att_all_by_worker aw on aw.root_worker_id = w.root_worker_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'alias_id', a.alias_id,
        'normalized_alias', a.normalized_alias,
        'raw_alias', a.raw_alias,
        'project_id', a.project_id
      )
      order by a.normalized_alias asc
    ),
    '[]'::jsonb
  )
    into v_comp_aliases
    from public.payroll_company_aliases a
   where a.active = true
     and (v_can_all or a.project_id = any(v_allowed));

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'alias_id', ra.alias_id,
        'normalized_alias', ra.normalized_alias,
        'raw_alias', ra.raw_alias,
        'app_user_id', ra.app_user_id,
        'recruiter_id', ra.recruiter_id,
        'pool_code', ra.pool_code
      )
      order by ra.normalized_alias asc
    ),
    '[]'::jsonb
  )
    into v_rec_aliases
    from public.payroll_recruiter_aliases ra
   where ra.active = true;

  return pg_catalog.jsonb_build_object(
    'period', pg_catalog.jsonb_build_object(
      'period_id', v_period.period_id,
      'period_code', v_period.period_code,
      'label', v_period.label,
      'default_start_date', v_period.default_start_date::text,
      'default_end_date', v_period.default_end_date::text,
      'status', v_period.status
    ),
    'project_ids', pg_catalog.to_jsonb(v_filter_projs),
    'candidates', v_candidates,
    'company_aliases', v_comp_aliases,
    'recruiter_aliases', v_rec_aliases
  );
end;
$function$;

revoke all on function public.workday_payroll_get_matching_context_v1(text, uuid, uuid, text[])
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_get_matching_context_v1(text, uuid, uuid, text[])
  to service_role;

create or replace function public.workday_payroll_search_workers_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_id text,
  p_search text default null,
  p_limit integer default 20
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope jsonb;
  v_can_all boolean := false;
  v_allowed text[] := array[]::text[];
  v_proj text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_search text := nullif(pg_catalog.btrim(coalesce(p_search, '')), '');
  v_search_like text := null;
  v_search_digits text := null;
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 50));
  v_workers jsonb := '[]'::jsonb;
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_all := coalesce((v_scope->>'can_read_all_projects')::boolean, false);
  v_allowed := coalesce(array(select pg_catalog.jsonb_array_elements_text(v_scope->'allowed_project_ids')), array[]::text[]);

  if v_proj is null then
    raise exception 'WORKDAY_INVALID_QUERY' using errcode = '22023';
  end if;
  if not v_can_all and not (v_proj = any(v_allowed)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  if v_search is not null then
    v_search_like := '%' || pg_catalog.replace(
      pg_catalog.replace(pg_catalog.replace(pg_catalog.lower(v_search), '\', '\\'), '%', '\%'),
      '_', '\_'
    ) || '%';
    v_search_digits := nullif(pg_catalog.regexp_replace(v_search, '[^0-9]+', '', 'g'), '');
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'worker_id', x.worker_id,
        'worker_code', x.worker_code,
        'full_name', x.full_name,
        'entry_id', x.entry_id,
        'assignment_kind', x.assignment_kind,
        'join_date', x.first_work_date::text,
        'leave_date', x.leave_date,
        'is_borrowed_id', x.is_borrowed_id,
        'borrowed_holder_full_name', x.borrowed_holder_full_name,
        'borrowed_holder_cccd_masked', public.direct_entry__internal_mask_borrowed_cccd(x.borrowed_holder_cccd_normalized)
      )
      order by x.full_name asc, x.worker_code asc
    ),
    '[]'::jsonb
  )
    into v_workers
    from (
      select distinct on (coalesce(wp.merged_into_worker_id, wp.worker_id))
             coalesce(wp.merged_into_worker_id, wp.worker_id) as worker_id,
             wp.worker_code,
             wp.display_name as full_name,
             e.entry_id,
             e.assignment_kind,
             e.first_work_date,
             case when ls.status = 'OFF' then coalesce(ls.leave_date, ls.effective_date)::text else null end as leave_date,
             e.is_borrowed_id,
             e.borrowed_holder_full_name,
             e.borrowed_holder_cccd_normalized
        from public.direct_entries e
        join public.worker_profiles wp on wp.worker_id = e.worker_id
        left join lateral (
          select se.status, se.effective_date, se.leave_date
            from public.direct_entry_employment_status_events se
           where se.entry_id = e.entry_id
           order by se.effective_date desc, se.applied_at desc, se.event_id desc
           limit 1
        ) ls on true
       where e.project_id = v_proj
         and e.deleted_at is null
         and e.loan_rejected_at is null
         and e.worker_id is not null
         and (
           v_search_like is null
           or pg_catalog.lower(wp.worker_code) like v_search_like escape '\'
           or pg_catalog.lower(wp.display_name) like v_search_like escape '\'
           or pg_catalog.lower(wp.display_name_norm) like v_search_like escape '\'
           or (e.is_borrowed_id and e.borrowed_holder_full_name is not null
               and pg_catalog.lower(e.borrowed_holder_full_name) like v_search_like escape '\')
           or (v_search_digits is not null and pg_catalog.length(v_search_digits) >= 4
               and e.is_borrowed_id and e.borrowed_holder_cccd_normalized is not null
               and pg_catalog.strpos(e.borrowed_holder_cccd_normalized, v_search_digits) > 0)
         )
       order by coalesce(wp.merged_into_worker_id, wp.worker_id), e.first_work_date desc
       limit v_limit
    ) x;

  return pg_catalog.jsonb_build_object(
    'project_id', v_proj,
    'workers', v_workers
  );
end;
$function$;

revoke all on function public.workday_payroll_search_workers_v1(text, uuid, text, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_search_workers_v1(text, uuid, text, text, integer)
  to service_role;

-- -----------------------------------------------------------------------------
-- 6. Salary Advance Eligibility & Context / Request RPCs
-- -----------------------------------------------------------------------------

create or replace function public.salary_advance__internal_evaluate_worker(
  p_worker_entry_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_sub_state text;
  v_display_name text := '';
  v_normalized_worker_name text := '';
  v_latest_status text := 'OFF';
  v_cccd text := null;
  v_active_on_project_count integer := 0;
  v_in_duplicate_cccd_group boolean := false;
  v_recruiter_info jsonb;
  v_is_vendor_recruited boolean := false;
  v_reasons jsonb := '[]'::jsonb;
  v_is_eligible boolean := false;
  v_pay record;
  v_account_number text := null;
  v_account_masked text := null;
  v_institution_name text := null;
  v_account_holder_name text := null;
  v_normalized_holder_name text := '';
  v_has_complete_bank boolean := false;
  v_is_self_owned_bank boolean := false;
  v_bank_transfer_eligible boolean := false;
  v_bank_ineligible_reason text := 'BANK_ACCOUNT_MISSING';
  v_bank_json jsonb := null;
begin
  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_worker_entry_id;

  if not found then
    return pg_catalog.jsonb_build_object(
      'employment_status', 'OFF',
      'active_on_project_count', 0,
      'has_duplicate_cccd', false,
      'is_vendor_recruited', false,
      'provider_type', 'hrp',
      'recruiter_display_name', 'Chưa cập nhật',
      'recruiter_code', null,
      'is_eligible', false,
      'ineligible_reasons', pg_catalog.jsonb_build_array('WORKER_STATUS_OFF'),
      'bank_transfer_eligible', false,
      'bank_ineligible_reason', 'BANK_ACCOUNT_MISSING',
      'bank_account', null,
      'is_borrowed_id', false,
      'borrowed_holder_full_name', null,
      'borrowed_holder_cccd_masked', null
    );
  end if;

  select s.state
    into v_sub_state
    from public.direct_entry_submissions s
   where s.submission_id = v_entry.submission_id;

  v_display_name := public.salary_advance__internal_worker_display_name(v_entry.worker_details);
  v_normalized_worker_name := public.salary_advance__internal_normalize_person_name(v_display_name);
  v_recruiter_info := public.salary_advance__internal_worker_recruiter_info(v_entry.entry_id);
  v_is_vendor_recruited := coalesce((v_recruiter_info->>'is_vendor_recruited')::boolean, false);

  if v_entry.deleted_at is not null
     or v_entry.voided_at is not null
     or coalesce(v_sub_state, '') <> 'SUBMITTED' then
    v_latest_status := 'OFF';
  else
    select coalesce(
             (
               select st.status
                 from public.direct_entry_employment_status_events st
                where st.entry_id = v_entry.entry_id
                order by st.version desc
                limit 1
             ),
             'UNCONFIRMED'
           )
      into v_latest_status;
  end if;

  if coalesce(v_entry.worker_details->'national_id'->>'state', '') = 'provided' then
    v_cccd := public.direct_entry_canonical_national_id(
      v_entry.worker_details->'national_id'->>'value'
    );
    if not public.direct_entry_is_canonical_national_id(v_cccd) then
      v_cccd := null;
    end if;
  end if;

  select count(distinct d.project_id)::integer
    into v_active_on_project_count
    from public.direct_entries d
   where d.deleted_at is null
     and d.voided_at is null
     and (
       d.entry_id = v_entry.entry_id
       or d.candidate_id = v_entry.candidate_id
       or (
         v_cccd is not null
         and coalesce(d.worker_details->'national_id'->>'state', '') = 'provided'
         and public.direct_entry_canonical_national_id(d.worker_details->'national_id'->>'value') = v_cccd
       )
     )
     and coalesce(
           (
             select st.status
               from public.direct_entry_employment_status_events st
              where st.entry_id = d.entry_id
              order by st.version desc
              limit 1
           ),
           'UNCONFIRMED'
         ) = 'ON';

  -- Borrowed-ID episodes are never blocked with WORKER_DUPLICATE_CCCD due to holder A's CCCD.
  if not coalesce(v_entry.is_borrowed_id, false) and v_cccd is not null then
    select exists (
      with canonical as (
        select d.entry_id,
               d.project_id,
               d.first_work_date,
               public.direct_entry_canonical_national_id(
                 d.worker_details->'national_id'->>'value'
               ) as cccd
          from public.direct_entries d
         where d.deleted_at is null
           and d.voided_at is null
           and d.worker_details->'national_id'->>'state' = 'provided'
      ),
      statused as (
        select c.entry_id,
               c.cccd,
               case
                 when c.project_id is not null and c.first_work_date is not null then
                   count(*) over (
                     partition by c.cccd, c.project_id, c.first_work_date
                   )
                 else 1
               end as same_project_day_count
          from canonical c
         where public.direct_entry_is_canonical_national_id(c.cccd)
           and c.cccd = v_cccd
      ),
      live as (
        select s.entry_id,
               s.cccd
          from statused s
         where s.same_project_day_count >= 2
      )
      select 1
        from live l
       group by l.cccd
      having count(*) >= 2
    )
      into v_in_duplicate_cccd_group;
  end if;

  if v_latest_status = 'OFF' then
    v_reasons := v_reasons || pg_catalog.jsonb_build_array('WORKER_STATUS_OFF');
  elsif v_latest_status <> 'ON' then
    v_reasons := v_reasons || pg_catalog.jsonb_build_array('WORKER_STATUS_UNCONFIRMED');
  end if;

  if v_active_on_project_count >= 2 then
    v_reasons := v_reasons || pg_catalog.jsonb_build_array('WORKER_MULTI_PROJECT_ON');
  end if;

  if v_in_duplicate_cccd_group then
    v_reasons := v_reasons || pg_catalog.jsonb_build_array('WORKER_DUPLICATE_CCCD');
  end if;

  if v_is_vendor_recruited then
    v_reasons := v_reasons || pg_catalog.jsonb_build_array('WORKER_VENDOR_RECRUITED');
  end if;

  v_is_eligible := (
    v_latest_status = 'ON'
    and v_active_on_project_count < 2
    and not v_in_duplicate_cccd_group
    and not v_is_vendor_recruited
  );

  select p.state,
         p.account_number,
         p.bank_id,
         p.bank_name,
         p.account_holder_name,
         p.version as payment_version,
         b.display_name as catalog_bank_name
    into v_pay
    from public.direct_entry_payments p
    left join public.direct_entry_banks b
      on b.bank_id = p.bank_id
   where p.entry_id = v_entry.entry_id;

  if found and coalesce(v_pay.state, '') = 'provided' then
    v_account_number := nullif(pg_catalog.btrim(coalesce(v_pay.account_number, '')), '');
    v_institution_name := coalesce(
      nullif(pg_catalog.btrim(coalesce(v_pay.bank_name, '')), ''),
      nullif(pg_catalog.btrim(coalesce(v_pay.catalog_bank_name, '')), ''),
      public.direct_entry_vietqr_bank_display_name(v_pay.bank_id),
      nullif(pg_catalog.btrim(coalesce(v_pay.bank_id, '')), '')
    );
    v_account_holder_name := nullif(pg_catalog.btrim(coalesce(v_pay.account_holder_name, '')), '');
    v_normalized_holder_name := public.salary_advance__internal_normalize_person_name(v_account_holder_name);

    if v_account_number is not null then
      if pg_catalog.char_length(v_account_number) <= 4 then
        v_account_masked := v_account_number;
      else
        v_account_masked := pg_catalog.repeat(
          '•',
          greatest(pg_catalog.char_length(v_account_number) - 4, 2)
        ) || pg_catalog.right(v_account_number, 4);
      end if;
    end if;

    v_has_complete_bank := (
      v_account_number is not null
      and v_account_holder_name is not null
      and v_normalized_holder_name <> ''
    );

    if v_has_complete_bank then
      v_is_self_owned_bank := (
        v_normalized_worker_name <> ''
        and v_normalized_holder_name = v_normalized_worker_name
      );
      -- Owner-locked policy: allow BANK_TRANSFER for borrowed-ID episodes with a valid
      -- bank account on file (relative/holder account + up to 5 relationship-proof photos);
      -- keep strict self-owned enforcement for normal episodes.
      v_bank_transfer_eligible := (
        v_is_self_owned_bank
        or coalesce(v_entry.is_borrowed_id, false)
      );
      v_bank_ineligible_reason := case
        when v_bank_transfer_eligible then null
        else 'BANK_ACCOUNT_NOT_SELF_OWNED'
      end;
    else
      v_is_self_owned_bank := false;
      v_bank_transfer_eligible := false;
      v_bank_ineligible_reason := 'BANK_ACCOUNT_MISSING';
    end if;

    if v_account_number is not null or v_institution_name is not null or v_account_holder_name is not null then
      v_bank_json := pg_catalog.jsonb_build_object(
        'bank_id', v_pay.bank_id,
        'institution_name', v_institution_name,
        'account_number', v_account_number,
        'account_number_masked', v_account_masked,
        'account_holder_name', v_account_holder_name,
        'normalized_holder_name', nullif(v_normalized_holder_name, ''),
        'normalized_worker_name', nullif(v_normalized_worker_name, ''),
        'has_bank_account', v_has_complete_bank,
        'is_self_owned', v_is_self_owned_bank,
        'payment_version', coalesce(v_pay.payment_version, 1)
      );
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'employment_status', v_latest_status,
    'active_on_project_count', v_active_on_project_count,
    'has_duplicate_cccd', v_in_duplicate_cccd_group,
    'is_vendor_recruited', v_is_vendor_recruited,
    'provider_type', coalesce(v_recruiter_info->>'provider_type', 'hrp'),
    'recruiter_display_name', coalesce(v_recruiter_info->>'recruiter_display_name', 'Chưa cập nhật'),
    'recruiter_code', v_recruiter_info->'recruiter_code',
    'is_eligible', v_is_eligible,
    'ineligible_reasons', v_reasons,
    'bank_transfer_eligible', v_bank_transfer_eligible,
    'bank_ineligible_reason', v_bank_ineligible_reason,
    'bank_account', v_bank_json,
    'is_borrowed_id', coalesce(v_entry.is_borrowed_id, false),
    'borrowed_holder_full_name', case when coalesce(v_entry.is_borrowed_id, false) then v_entry.borrowed_holder_full_name else null end,
    'borrowed_holder_cccd_masked', case
      when coalesce(v_entry.is_borrowed_id, false) then public.direct_entry__internal_mask_borrowed_cccd(v_entry.borrowed_holder_cccd_normalized)
      else null
    end
  );
end;
$function$;

revoke all on function public.salary_advance__internal_evaluate_worker(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.salary_advance_list_project_workers(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_project_id text,
  p_search text default null,
  p_cursor text default null,
  p_page_size integer default 25
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_managed_project_ids text[] := array[]::text[];
  v_today date;
  v_page_size integer;
  v_search text;
  v_search_digits text := null;
  v_cursor_code text := null;
  v_cursor_id uuid := null;
  v_items jsonb := '[]'::jsonb;
  v_total_fetched integer := 0;
  v_next_cursor text := null;
begin
  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);

  if p_project_id is null or p_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
    raise exception 'SALARY_ADVANCE_PROJECT_INVALID'
      using errcode = '22023';
  end if;

  v_today := coalesce(
    (v_auth->>'authorization_date')::date,
    public.direct_entry_authorization_date()
  );

  if not public.salary_advance__internal_is_effective_project_manager(p_app_user_id, p_project_id, v_today) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  v_managed_project_ids := array(
    select pg_catalog.jsonb_array_elements_text(coalesce(v_auth->'managed_project_ids', '[]'::jsonb))
  );

  v_page_size := coalesce(p_page_size, 25);
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'SALARY_ADVANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  v_search := public.salary_advance__internal_validate_text(
    p_search,
    1,
    120,
    true,
    'SALARY_ADVANCE_QUERY_INVALID'
  );
  if v_search is not null then
    v_search_digits := nullif(pg_catalog.regexp_replace(v_search, '[^0-9]+', '', 'g'), '');
  end if;

  if p_cursor is not null and pg_catalog.btrim(p_cursor) <> '' then
    if p_cursor !~ '^[^|]+\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'SALARY_ADVANCE_QUERY_INVALID'
        using errcode = '22023';
    end if;
    v_cursor_code := pg_catalog.split_part(p_cursor, '|', 1);
    v_cursor_id := pg_catalog.split_part(p_cursor, '|', 2)::uuid;
  end if;

  with eligible as (
    select e.entry_id as worker_entry_id,
           e.employee_code,
           public.salary_advance__internal_worker_display_name(e.worker_details) as display_name,
           pg_catalog.to_char(e.first_work_date, 'YYYY-MM-DD') as first_work_date,
           (public.salary_advance__internal_resolve_worker_portrait(e.candidate_id) is not null) as has_portrait,
           e.is_borrowed_id,
           e.borrowed_holder_full_name,
           e.borrowed_holder_cccd_normalized
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where e.project_id = p_project_id
       and e.deleted_at is null
       and e.voided_at is null
       and s.state = 'SUBMITTED'
       and coalesce(e.provider_type, '') <> 'vendor'
       and not exists (
         select 1
           from public.recruiter_provider_memberships m
          where m.recruiter_id = e.recruiter_id
            and m.is_current = true
            and (m.provider_type = 'vendor' or m.vendor_id is not null)
       )
  ),
  filtered as (
    select w.*
      from eligible w
     where (
       v_search is null
       or pg_catalog.lower(w.employee_code) like '%' || pg_catalog.lower(v_search) || '%'
       or pg_catalog.lower(w.display_name) like '%' || pg_catalog.lower(v_search) || '%'
       or (w.is_borrowed_id and w.borrowed_holder_full_name is not null
           and pg_catalog.lower(w.borrowed_holder_full_name) like '%' || pg_catalog.lower(v_search) || '%')
       or (v_search_digits is not null and pg_catalog.length(v_search_digits) >= 4
           and w.is_borrowed_id and w.borrowed_holder_cccd_normalized is not null
           and pg_catalog.strpos(w.borrowed_holder_cccd_normalized, v_search_digits) > 0)
     )
       and (
         v_cursor_code is null
         or (w.employee_code, w.worker_entry_id::text) > (v_cursor_code, v_cursor_id::text)
       )
     order by w.employee_code asc, w.worker_entry_id asc
     limit v_page_size + 1
  ),
  trimmed as (
    select t.*,
           public.salary_advance__internal_evaluate_worker(t.worker_entry_id) as eval,
           public.salary_advance__internal_compute_worker_30d_summary(
             t.worker_entry_id,
             false,
             v_managed_project_ids,
             v_today
           ) as advance_30d_summary
      from (
        select *
          from filtered
         order by employee_code asc, worker_entry_id asc
         limit v_page_size
      ) t
  )
  select (select count(*)::integer from filtered),
         coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'worker_entry_id', t.worker_entry_id,
               'employee_code', t.employee_code,
               'display_name', t.display_name,
               'first_work_date', t.first_work_date,
               'provider_type', coalesce(t.eval->>'provider_type', 'hrp'),
               'recruiter_display_name', t.eval->>'recruiter_display_name',
               'recruiter_code', t.eval->'recruiter_code',
               'has_portrait', t.has_portrait,
               'employment_status', t.eval->>'employment_status',
               'active_on_project_count', (t.eval->>'active_on_project_count')::integer,
               'has_duplicate_cccd', (t.eval->>'has_duplicate_cccd')::boolean,
               'is_eligible', (t.eval->>'is_eligible')::boolean,
               'ineligible_reasons', t.eval->'ineligible_reasons',
               'bank_transfer_eligible', (t.eval->>'bank_transfer_eligible')::boolean,
               'bank_ineligible_reason', t.eval->'bank_ineligible_reason',
               'is_borrowed_id', t.is_borrowed_id,
               'borrowed_holder_full_name', t.borrowed_holder_full_name,
               'borrowed_holder_cccd_masked', public.direct_entry__internal_mask_borrowed_cccd(t.borrowed_holder_cccd_normalized),
               'bank_account', case
                 when t.eval->'bank_account' is not null
                      and pg_catalog.jsonb_typeof(t.eval->'bank_account') = 'object' then
                   pg_catalog.jsonb_build_object(
                     'bank_id', t.eval->'bank_account'->'bank_id',
                     'institution_name', t.eval->'bank_account'->'institution_name',
                     'account_number', t.eval->'bank_account'->'account_number',
                     'account_number_masked', t.eval->'bank_account'->'account_number_masked',
                     'account_holder_name', t.eval->'bank_account'->'account_holder_name',
                     'has_bank_account', t.eval->'bank_account'->'has_bank_account',
                     'is_self_owned', t.eval->'bank_account'->'is_self_owned'
                   )
                 else null
               end,
               'advance_30d_summary', t.advance_30d_summary
             )
             order by t.employee_code asc, t.worker_entry_id asc
           ),
           '[]'::jsonb
         ),
         (
           select t2.employee_code || '|' || t2.worker_entry_id::text
             from trimmed t2
            order by t2.employee_code desc, t2.worker_entry_id desc
            limit 1
         )
    into v_total_fetched, v_items, v_next_cursor
    from trimmed t;

  return pg_catalog.jsonb_build_object(
    'project_id', p_project_id,
    'workers', v_items,
    'has_more', (v_total_fetched > v_page_size),
    'next_cursor', case when v_total_fetched > v_page_size then v_next_cursor else null end
  );
end;
$function$;

revoke all on function public.salary_advance_list_project_workers(uuid, uuid, text, text, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.salary_advance_list_project_workers(uuid, uuid, text, text, text, integer)
  to service_role;

create or replace function public.salary_advance__internal_project_request_summary(
  p_req public.salary_advance_requests,
  p_auth jsonb,
  p_app_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_entry public.direct_entries%rowtype;
  v_project public.direct_entry_projects%rowtype;
  v_access jsonb;
  v_portrait jsonb;
  v_worker_eval jsonb;
  v_recruiter_info jsonb;
  v_payment_method text;
  v_evidence_kind text;
begin
  select e.*
    into v_entry
    from public.direct_entries e
   where e.entry_id = p_req.worker_entry_id;

  select pr.*
    into v_project
    from public.direct_entry_projects pr
   where pr.project_id = p_req.project_id;

  v_access := public.salary_advance__internal_request_access(p_auth, p_app_user_id, p_req);
  v_portrait := public.salary_advance__internal_resolve_worker_portrait(v_entry.candidate_id);
  v_worker_eval := public.salary_advance__internal_evaluate_worker(p_req.worker_entry_id);
  v_recruiter_info := public.salary_advance__internal_worker_recruiter_info(p_req.worker_entry_id);
  v_payment_method := coalesce(p_req.payment_method, 'CASH');
  v_evidence_kind := case
    when v_payment_method = 'BANK_TRANSFER' then 'BANK_TRANSFER_RECEIPT'
    else 'CASH_HANDOVER_PHOTO'
  end;

  return pg_catalog.jsonb_build_object(
    'request_id', p_req.request_id,
    'project_id', p_req.project_id,
    'project_display_name', coalesce(v_project.display_name, p_req.project_id),
    'worker_entry_id', p_req.worker_entry_id,
    'worker_employee_code', v_entry.employee_code,
    'worker_display_name', public.salary_advance__internal_worker_display_name(v_entry.worker_details),
    'worker_first_work_date', coalesce(
      v_recruiter_info->>'first_work_date',
      pg_catalog.to_char(v_entry.first_work_date, 'YYYY-MM-DD')
    ),
    'worker_recruiter_display_name', coalesce(v_recruiter_info->>'recruiter_display_name', 'Chưa cập nhật'),
    'worker_recruiter_code', v_recruiter_info->'recruiter_code',
    'worker_provider_type', coalesce(v_recruiter_info->>'provider_type', 'hrp'),
    'is_borrowed_id', coalesce(v_entry.is_borrowed_id, false),
    'borrowed_holder_full_name', case when coalesce(v_entry.is_borrowed_id, false) then v_entry.borrowed_holder_full_name else null end,
    'borrowed_holder_cccd_masked', case
      when coalesce(v_entry.is_borrowed_id, false) then public.direct_entry__internal_mask_borrowed_cccd(v_entry.borrowed_holder_cccd_normalized)
      else null
    end,
    'worker_portrait', v_portrait,
    'worker_eligibility', pg_catalog.jsonb_build_object(
      'employment_status', v_worker_eval->>'employment_status',
      'active_on_project_count', (v_worker_eval->>'active_on_project_count')::integer,
      'has_duplicate_cccd', (v_worker_eval->>'has_duplicate_cccd')::boolean,
      'is_eligible', (v_worker_eval->>'is_eligible')::boolean,
      'ineligible_reasons', v_worker_eval->'ineligible_reasons'
    ),
    'requested_amount_vnd', p_req.requested_amount_vnd::text,
    'initial_content', p_req.initial_content,
    'payment_method', v_payment_method,
    'evidence_kind', v_evidence_kind,
    'payment_destination_snapshot', p_req.payment_destination_snapshot,
    'request_state', p_req.request_state,
    'evidence_review_state', p_req.evidence_review_state,
    'version', p_req.version,
    'created_by_user_id', p_req.created_by_user_id,
    'created_by_display_name', public.salary_advance__internal_actor_display_name(p_req.created_by_user_id),
    'decided_by_user_id', p_req.decided_by_user_id,
    'decided_by_display_name', case
      when p_req.decided_by_user_id is not null
        then public.salary_advance__internal_actor_display_name(p_req.decided_by_user_id)
      else null
    end,
    'decided_at', case
      when p_req.decided_at is not null
        then pg_catalog.to_char(p_req.decided_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'decision_note', p_req.decision_note,
    'handled_externally_by_user_id', p_req.handled_externally_by_user_id,
    'handled_externally_by_display_name', case
      when p_req.handled_externally_by_user_id is not null
        then public.salary_advance__internal_actor_display_name(p_req.handled_externally_by_user_id)
      else null
    end,
    'handled_externally_at', case
      when p_req.handled_externally_at is not null
        then pg_catalog.to_char(p_req.handled_externally_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'handled_externally_note', p_req.handled_externally_note,
    'withdrawn_by_user_id', p_req.withdrawn_by_user_id,
    'withdrawn_by_display_name', case
      when p_req.withdrawn_by_user_id is not null
        then public.salary_advance__internal_actor_display_name(p_req.withdrawn_by_user_id)
      else null
    end,
    'withdrawn_at', case
      when p_req.withdrawn_at is not null
        then pg_catalog.to_char(p_req.withdrawn_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'withdrawn_note', p_req.withdrawn_note,
    'current_evidence', case
      when p_req.current_evidence_version >= 1 then
        pg_catalog.jsonb_build_object(
          'evidence_version', p_req.current_evidence_version,
          'evidence_kind', v_evidence_kind,
          'mime_type', p_req.current_evidence_mime_type,
          'size_bytes', p_req.current_evidence_size_bytes,
          'checksum_sha256', p_req.current_evidence_checksum_sha256,
          'uploaded_by_user_id', p_req.current_evidence_uploaded_by_user_id,
          'uploaded_by_display_name', public.salary_advance__internal_actor_display_name(p_req.current_evidence_uploaded_by_user_id),
          'uploaded_at', pg_catalog.to_char(p_req.current_evidence_uploaded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
          'reviewed_by_user_id', p_req.evidence_reviewed_by_user_id,
          'reviewed_by_display_name', case
            when p_req.evidence_reviewed_by_user_id is not null
              then public.salary_advance__internal_actor_display_name(p_req.evidence_reviewed_by_user_id)
            else null
          end,
          'reviewed_at', case
            when p_req.evidence_reviewed_at is not null
              then pg_catalog.to_char(p_req.evidence_reviewed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
            else null
          end,
          'review_note', p_req.evidence_review_note,
          'reviewed_worker_portrait_document_id', p_req.reviewed_worker_portrait_document_id,
          'reviewed_worker_portrait_version', p_req.reviewed_worker_portrait_version
        )
      else null
    end,
    'current_project_accountant', v_access->'current_project_accountant',
    'allowed_actions', v_access->'allowed_actions',
    'last_activity_at', pg_catalog.to_char(p_req.last_activity_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'created_at', pg_catalog.to_char(p_req.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'updated_at', pg_catalog.to_char(p_req.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  );
end;
$function$;

revoke all on function public.salary_advance__internal_project_request_summary(public.salary_advance_requests, jsonb, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.salary_advance_list_requests(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_queue text default null,
  p_project_id text default null,
  p_request_state text default null,
  p_evidence_review_state text default null,
  p_search text default null,
  p_cursor text default null,
  p_page_size integer default 25
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth jsonb;
  v_is_pm boolean;
  v_is_acct boolean;
  v_is_sup boolean;
  v_managed_ids text[];
  v_accountant_ids text[];
  v_queue text;
  v_page_size integer;
  v_search text;
  v_search_digits text := null;
  v_cursor_ts timestamptz := null;
  v_cursor_id uuid := null;
  v_total_fetched integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_next_cursor text := null;
begin
  v_auth := public.salary_advance__internal_resolve_authority(p_auth_subject, p_app_user_id);
  if not coalesce((v_auth->>'allowed')::boolean, false) then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  v_is_pm := (v_auth->>'is_project_manager')::boolean;
  v_is_acct := (v_auth->>'is_project_accountant')::boolean;
  v_is_sup := (v_auth->>'is_supervisory_viewer')::boolean;
  v_managed_ids := array(select pg_catalog.jsonb_array_elements_text(v_auth->'managed_project_ids'));
  v_accountant_ids := array(select pg_catalog.jsonb_array_elements_text(v_auth->'accountant_project_ids'));

  v_queue := coalesce(nullif(pg_catalog.btrim(coalesce(p_queue, '')), ''), 'ALL');
  if v_queue not in ('ALL', 'PM', 'ACCOUNTANT', 'SUPERVISORY') then
    raise exception 'SALARY_ADVANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if v_queue = 'PM' and not v_is_pm then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;
  if v_queue = 'ACCOUNTANT' and not v_is_acct then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;
  if v_queue = 'SUPERVISORY' and not v_is_sup then
    raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
      using errcode = '42501';
  end if;

  if p_project_id is not null and pg_catalog.btrim(p_project_id) <> '' then
    if p_project_id !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$' then
      raise exception 'SALARY_ADVANCE_PROJECT_INVALID'
        using errcode = '22023';
    end if;

    if v_queue = 'PM' and not (p_project_id = any(v_managed_ids)) then
      raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
        using errcode = '42501';
    elsif v_queue = 'ACCOUNTANT' and not (p_project_id = any(v_accountant_ids)) then
      raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
        using errcode = '42501';
    elsif v_queue = 'ALL'
          and not v_is_sup
          and not (p_project_id = any(v_managed_ids))
          and not (p_project_id = any(v_accountant_ids)) then
      raise exception 'SALARY_ADVANCE_ACCESS_DENIED'
        using errcode = '42501';
    end if;
  end if;

  if p_request_state is not null
     and p_request_state not in (
       'OPEN',
       'NEEDS_INFO',
       'APPROVED',
       'REJECTED',
       'WITHDRAWN',
       'HANDLED_EXTERNALLY'
     ) then
    raise exception 'SALARY_ADVANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  if p_evidence_review_state is not null
     and p_evidence_review_state not in (
       'NOT_UPLOADED',
       'PENDING_REVIEW',
       'REVIEWED',
       'RETAKE_REQUIRED'
     ) then
    raise exception 'SALARY_ADVANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  v_page_size := coalesce(p_page_size, 25);
  if v_page_size < 1 or v_page_size > 100 then
    raise exception 'SALARY_ADVANCE_QUERY_INVALID'
      using errcode = '22023';
  end if;

  v_search := public.salary_advance__internal_validate_text(
    p_search,
    1,
    120,
    true,
    'SALARY_ADVANCE_QUERY_INVALID'
  );
  if v_search is not null then
    v_search_digits := nullif(pg_catalog.regexp_replace(v_search, '[^0-9]+', '', 'g'), '');
  end if;

  if p_cursor is not null and pg_catalog.btrim(p_cursor) <> '' then
    if p_cursor !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'SALARY_ADVANCE_QUERY_INVALID'
        using errcode = '22023';
    end if;
    v_cursor_ts := pg_catalog.split_part(p_cursor, '|', 1)::timestamptz;
    v_cursor_id := pg_catalog.split_part(p_cursor, '|', 2)::uuid;
  end if;

  with visible as (
    select r.*
      from public.salary_advance_requests r
      join public.direct_entries e
        on e.entry_id = r.worker_entry_id
     where (
       (v_queue = 'PM' and r.created_by_user_id = p_app_user_id and r.project_id = any(v_managed_ids))
       or (v_queue = 'ACCOUNTANT' and r.project_id = any(v_accountant_ids))
       or (v_queue = 'SUPERVISORY' and v_is_sup)
       or (
         v_queue = 'ALL'
         and (
           v_is_sup
           or r.project_id = any(v_accountant_ids)
           or (r.created_by_user_id = p_app_user_id and r.project_id = any(v_managed_ids))
         )
       )
     )
       and (p_project_id is null or r.project_id = p_project_id)
       and (p_request_state is null or r.request_state = p_request_state)
       and (p_evidence_review_state is null or r.evidence_review_state = p_evidence_review_state)
       and (
         v_search is null
         or pg_catalog.lower(e.employee_code) like '%' || pg_catalog.lower(v_search) || '%'
         or pg_catalog.lower(public.salary_advance__internal_worker_display_name(e.worker_details))
            like '%' || pg_catalog.lower(v_search) || '%'
         or (e.is_borrowed_id and e.borrowed_holder_full_name is not null
             and pg_catalog.lower(e.borrowed_holder_full_name) like '%' || pg_catalog.lower(v_search) || '%')
         or (v_search_digits is not null and pg_catalog.length(v_search_digits) >= 4
             and e.is_borrowed_id and e.borrowed_holder_cccd_normalized is not null
             and pg_catalog.strpos(e.borrowed_holder_cccd_normalized, v_search_digits) > 0)
       )
       and (
         v_cursor_ts is null
         or (r.last_activity_at, r.request_id::text) < (v_cursor_ts, v_cursor_id::text)
       )
     order by r.last_activity_at desc, r.request_id desc
     limit v_page_size + 1
  ),
  trimmed as (
    select *
      from visible
     order by last_activity_at desc, request_id desc
     limit v_page_size
  )
  select (select count(*)::integer from visible),
         coalesce(
           pg_catalog.jsonb_agg(
             public.salary_advance__internal_project_request_summary(t, v_auth, p_app_user_id)
             order by t.last_activity_at desc, t.request_id desc
           ),
           '[]'::jsonb
         ),
         (
           select pg_catalog.to_char(t2.last_activity_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                  || '|' || t2.request_id::text
             from trimmed t2
            order by t2.last_activity_at asc, t2.request_id asc
            limit 1
         )
    into v_total_fetched, v_items, v_next_cursor
    from trimmed t;

  return pg_catalog.jsonb_build_object(
    'requests', v_items,
    'has_more', (v_total_fetched > v_page_size),
    'next_cursor', case when v_total_fetched > v_page_size then v_next_cursor else null end
  );
end;
$function$;

revoke all on function public.salary_advance_list_requests(uuid, uuid, text, text, text, text, text, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.salary_advance_list_requests(uuid, uuid, text, text, text, text, text, text, integer)
  to service_role;

-- -----------------------------------------------------------------------------
-- 7. Postcheck: verify schema, constraint, index, and ACL invariants
-- -----------------------------------------------------------------------------

do $postcheck$
declare
  v_sig text;
  v_public_rpcs text[] := array[
    'public.worker_identity_create_profile(uuid, uuid, jsonb, text)',
    'public.worker_identity_attach_project(uuid, uuid, uuid, jsonb, text)',
    'public.direct_entry_create_full_profile_batch(uuid, uuid, text, jsonb, text)',
    'public.direct_entry_privileged_edit(uuid, uuid, uuid, integer, jsonb, text, text)',
    'public.direct_entry_read_projection(uuid, uuid, uuid)',
    'public.worker_identity_list_workers_filtered(uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean, boolean)',
    'public.worker_identity_get_worker_directory_by_entry(uuid, text, uuid, text, date)',
    'public.workday_payroll_get_matching_context_v1(text, uuid, uuid, text[])',
    'public.workday_payroll_search_workers_v1(text, uuid, text, text, integer)',
    'public.salary_advance_list_project_workers(uuid, uuid, text, text, text, integer)',
    'public.salary_advance_list_requests(uuid, uuid, text, text, text, text, text, text, integer)'
  ];
  v_internal_fns text[] := array[
    'public.direct_entry__internal_cccd_sha256(text)',
    'public.direct_entry__internal_mask_borrowed_cccd(text)',
    'public.direct_entry_entry_version_guard()',
    'public.direct_entry_entry_snapshot(uuid)',
    'public.worker_identity__internal_build_profile_summary(uuid, uuid, uuid, boolean)',
    'public.direct_entry_list_workers_search(text, uuid, uuid, text, text, uuid, text, text, integer, date, date, text, text)',
    'public.salary_advance__internal_evaluate_worker(uuid)',
    'public.salary_advance__internal_project_request_summary(public.salary_advance_requests, jsonb, uuid)'
  ];
begin
  if exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'direct_entries'
       and column_name = 'borrowed_reason'
  ) then
    raise exception 'Migration 20261220150000 postcheck failed: borrowed_reason column must not exist'
      using errcode = '55000';
  end if;

  if (
    select count(*)
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'direct_entries'
       and column_name in (
         'is_borrowed_id',
         'borrowed_holder_full_name',
         'borrowed_holder_cccd_normalized',
         'borrowed_holder_cccd_hash'
       )
  ) <> 4 then
    raise exception 'Migration 20261220150000 postcheck failed: missing borrowed-ID columns on direct_entries'
      using errcode = '55000';
  end if;

  foreach v_sig in array v_public_rpcs loop
    if pg_catalog.has_function_privilege('anon', v_sig, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_sig, 'EXECUTE')
       or not pg_catalog.has_function_privilege('service_role', v_sig, 'EXECUTE') then
      raise exception 'Migration 20261220150000 postcheck failed: public RPC ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;

  foreach v_sig in array v_internal_fns loop
    if pg_catalog.has_function_privilege('anon', v_sig, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_sig, 'EXECUTE')
       or pg_catalog.has_function_privilege('service_role', v_sig, 'EXECUTE') then
      raise exception 'Migration 20261220150000 postcheck failed: internal function ACL invalid on %', v_sig
        using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;
