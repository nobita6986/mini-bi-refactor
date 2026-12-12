-- =============================================================================
-- PR #104 Hotfix Package:
--   1. Item 1.1 & 1.3: Expose submission_id, can_cancel_pending_intake,
--      sibling_pending_intake_count, and loan_counts_for_recruitment_kpi on
--      direct_entry_list_workers / direct_entry_list_workers_search /
--      worker_identity_list_workers_filtered / worker_identity_get_worker_directory_by_entry
--      / worker_identity_list_transfer_notifications; block offboarding PENDING
--      entries (PT409 INTAKE_PENDING_CANNOT_OFFBOARD) in privileged edit and
--      change request create/decide.
--   2. Item 5.1: Global profile search for intake actors with phone/CCCD masking,
--      in_my_scope + phone_masked metadata, exact normalized VN phone search,
--      out-of-scope get_profile with masked PII & revisions, and exact
--      normalized phone search in worker_identity_list_workers_filtered.
--   3. Item 6.1 & 6.2: Add direct_entries.loan_counts_for_recruitment_kpi
--      (default true, enforced on TEMPORARY_LOAN only), protect in
--      direct_entry_entry_version_guard, store in worker_identity_attach_project,
--      and honor across all 3 TEMPORARY_LOAN confirmation paths.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. direct_entries.loan_counts_for_recruitment_kpi + entry version guard
-- -----------------------------------------------------------------------------

alter table public.direct_entries
  add column if not exists loan_counts_for_recruitment_kpi boolean not null default true;

do $add_loan_kpi_choice_chk$
begin
  if not exists (
    select 1
      from pg_catalog.pg_constraint c
     where c.conrelid = 'public.direct_entries'::pg_catalog.regclass
       and c.conname = 'direct_entries_loan_kpi_choice_chk'
  ) then
    alter table public.direct_entries
      add constraint direct_entries_loan_kpi_choice_chk
      check (assignment_kind = 'TEMPORARY_LOAN' or loan_counts_for_recruitment_kpi = true);
  end if;
end
$add_loan_kpi_choice_chk$;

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
    and new.source_crm_care_cycle_id is not distinct from old.source_crm_care_cycle_id;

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
    and new.source_crm_care_cycle_id is not distinct from old.source_crm_care_cycle_id;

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
    and new.source_crm_care_cycle_id is not distinct from old.source_crm_care_cycle_id;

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
    and new.loan_rejected_at is not distinct from old.loan_rejected_at;

  if v_is_crm_ads_sync then
    new.updated_at := old.updated_at;
    return new;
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

-- -----------------------------------------------------------------------------
-- 2. TEMPORARY_LOAN loan_counts_for_recruitment_kpi across attach & all 3
--    confirmation paths
-- -----------------------------------------------------------------------------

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
  v_loan_home_candidates uuid[] := '{}'::uuid[];
  v_loan_home_count integer := 0;
  v_general_note text := null;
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
    'assignment_kind', 'loan_home_entry_id', 'loan_counts_for_recruitment_kpi'
  ]) <> '{}'::jsonb then
    raise exception 'ATTACH_PAYLOAD_INVALID' using errcode = '22023';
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
  if not exists (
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
    if v_provider_type <> 'hrp' or v_collaborator_id is not null then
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
  );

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

  -- Pre-lock existing worker episodes in deterministic ORDER BY entry_id ASC
  perform 1
    from public.direct_entries e
   where e.worker_id = v_worker_id
   order by e.entry_id asc
   for update;

  -- Duplicate (worker_id, project_id, first_work_date) idempotent guard across active states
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

  -- Closed-episode overlap guard: forbids overlapping any CLOSED (OFF) [x, y] episode,
  -- while allowing concurrent assignment when existing episodes are ON / UNCONFIRMED.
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
    counts_for_recruitment_kpi, loan_counts_for_recruitment_kpi
  ) values (
    v_submission_id, v_candidate_id, p_app_user_id, v_project_id, v_first_work_date,
    v_employee_code, v_worker_details, v_recruiter_id, v_team_id, v_provider_type,
    v_vendor_id, v_collaborator_id, v_labor_type, v_general_note, v_worker_id,
    v_assignment_kind, v_loan_home_entry_id,
    case when v_assignment_kind = 'TEMPORARY_LOAN' then 'PENDING' else 'CONFIRMED' end,
    case when v_assignment_kind = 'TEMPORARY_LOAN' then v_loan_home_entry_id else null end,
    case when v_assignment_kind = 'TEMPORARY_LOAN' then false else true end,
    case when v_assignment_kind = 'TEMPORARY_LOAN' then v_loan_counts_for_recruitment_kpi else true end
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

create or replace function public.worker_identity_confirm_temporary_loan(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_target_entry_id uuid,
  p_decision text,
  p_note text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := public.direct_entry_authorization_date();
  v_decision text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_decision, '')));
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_key text := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  v_canonical_payload jsonb;
  v_prior jsonb;
  v_peek_worker_id uuid;
  v_worker_id uuid;
  v_target public.direct_entries%rowtype;
  v_target_sub_state text;
  v_home public.direct_entries%rowtype;
  v_home_project_name text;
  v_target_project_name text;
  v_is_home_pm boolean := false;
  v_is_full_admin boolean := false;
  v_already_rejected boolean := false;
  v_target_latest_status text := null;
  v_target_latest_end date := null;
  v_target_latest_version integer := 0;
  v_eff_date date;
  v_counts_kpi boolean := false;
  v_loan_kpi_requested boolean := true;
  v_resolved_count integer := 0;
  v_void_reason_id uuid := null;
  v_before_guc_key text;
  v_had_before_guc boolean;
  v_result jsonb;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if public.direct_entry_authz__internal_is_external_account(p_app_user_id) then
    raise exception 'LOAN_APPROVAL_DENIED' using errcode = '42501';
  end if;

  if p_target_entry_id is null then
    raise exception 'LOAN_TARGET_ENTRY_INVALID' using errcode = '22023';
  end if;
  if v_decision not in ('APPROVE', 'REJECT') then
    raise exception 'LOAN_DECISION_INVALID' using errcode = '22023';
  end if;
  if v_note is not null and (pg_catalog.length(v_note) > 1000 or v_note ~ '[[:cntrl:]]') then
    raise exception 'LOAN_NOTE_INVALID' using errcode = '22023';
  end if;
  if v_key is not null and (pg_catalog.length(v_key) > 128 or v_key ~ '[[:cntrl:]]') then
    raise exception 'IDEMPOTENCY_KEY_INVALID' using errcode = '22023';
  end if;

  if v_key is not null then
    v_canonical_payload := pg_catalog.jsonb_build_object(
      'target_entry_id', p_target_entry_id,
      'decision', v_decision,
      'note', v_note
    );
    v_prior := public.direct_entry_idempotency_begin(
      p_app_user_id,
      'worker_identity_confirm_temporary_loan',
      v_key,
      public.direct_entry_payload_hash(v_canonical_payload)
    );
    if v_prior is not null then
      return v_prior || pg_catalog.jsonb_build_object('replayed', true);
    end if;
  end if;

  select e.worker_id
    into v_peek_worker_id
    from public.direct_entries e
   where e.entry_id = p_target_entry_id
     and e.deleted_at is null;

  if not found or v_peek_worker_id is null then
    raise exception 'LOAN_TARGET_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_worker_id := public.worker_identity__internal_lock_worker_transfer_scope(
    v_peek_worker_id,
    true
  );
  if v_worker_id is null then
    raise exception 'LOAN_TARGET_NOT_FOUND' using errcode = 'P0002';
  end if;

  select e.*
    into v_target
    from public.direct_entries e
   where e.entry_id = p_target_entry_id
     and e.deleted_at is null;

  if not found or v_target.assignment_kind <> 'TEMPORARY_LOAN' or v_target.loan_home_entry_id is null then
    raise exception 'LOAN_TARGET_NOT_FOUND' using errcode = 'P0002';
  end if;

  select s.state
    into v_target_sub_state
    from public.direct_entry_submissions s
   where s.submission_id = v_target.submission_id;

  if v_target_sub_state is distinct from 'SUBMITTED' then
    raise exception 'LOAN_TARGET_NOT_FOUND' using errcode = 'P0002';
  end if;

  select e.*
    into v_home
    from public.direct_entries e
   where e.entry_id = v_target.loan_home_entry_id;

  if not found then
    raise exception 'LOAN_HOME_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_is_home_pm := coalesce(
    public.direct_entry_actor_is_assigned_project_manager(p_app_user_id, v_home.project_id),
    false
  );
  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;
  if not v_is_full_admin then
    v_is_full_admin := coalesce(
      public.direct_entry_authz__internal_has_paired_capability(p_app_user_id, 'entry_admin', 'ALL', null),
      false
    );
  end if;
  if not (v_is_home_pm or v_is_full_admin) then
    raise exception 'LOAN_APPROVAL_DENIED' using errcode = '42501';
  end if;

  select p.display_name into v_home_project_name
    from public.direct_entry_projects p where p.project_id = v_home.project_id;
  select p.display_name into v_target_project_name
    from public.direct_entry_projects p where p.project_id = v_target.project_id;

  v_loan_kpi_requested := coalesce(v_target.loan_counts_for_recruitment_kpi, true);
  v_already_rejected := (v_target.loan_rejected_at is not null);

  if v_target.intake_confirmation_status = 'CONFIRMED' then
    if v_decision = 'APPROVE' then
      v_result := pg_catalog.jsonb_build_object(
        'decision', 'APPROVE',
        'changed', false,
        'replayed', false,
        'already_confirmed', true,
        'target_entry_id', v_target.entry_id,
        'home_entry_id', v_home.entry_id,
        'home_project_name', coalesce(v_home_project_name, v_home.project_id),
        'target_project_name', coalesce(v_target_project_name, v_target.project_id),
        'intake_confirmation_status', 'CONFIRMED',
        'counts_for_recruitment_kpi', v_target.counts_for_recruitment_kpi,
        'duplicate_kpi_suppressed', (v_loan_kpi_requested and not v_target.counts_for_recruitment_kpi),
        'loan_counts_for_recruitment_kpi', v_loan_kpi_requested,
        'notifications_resolved_count', 0
      );
      if v_key is not null then
        perform public.direct_entry_idempotency_finish(
          p_app_user_id, 'worker_identity_confirm_temporary_loan', v_key, v_result
        );
      end if;
      return v_result;
    end if;
    raise exception 'LOAN_ALREADY_CONFIRMED' using errcode = 'PT409';
  end if;

  if v_already_rejected or v_target.voided_at is not null then
    if v_decision = 'REJECT' then
      v_result := pg_catalog.jsonb_build_object(
        'decision', 'REJECT',
        'changed', false,
        'replayed', false,
        'already_rejected', true,
        'target_entry_id', v_target.entry_id,
        'home_entry_id', v_home.entry_id,
        'home_project_name', coalesce(v_home_project_name, v_home.project_id),
        'target_project_name', coalesce(v_target_project_name, v_target.project_id),
        'intake_confirmation_status', 'PENDING',
        'counts_for_recruitment_kpi', false,
        'duplicate_kpi_suppressed', false,
        'loan_counts_for_recruitment_kpi', v_loan_kpi_requested,
        'notifications_resolved_count', 0
      );
      if v_key is not null then
        perform public.direct_entry_idempotency_finish(
          p_app_user_id, 'worker_identity_confirm_temporary_loan', v_key, v_result
        );
      end if;
      return v_result;
    end if;
    raise exception 'LOAN_ALREADY_REJECTED' using errcode = 'PT409';
  end if;

  v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_target.entry_id::text, '-', '');
  v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

  if v_decision = 'APPROVE' then
    select ev.status, coalesce(ev.leave_date, ev.effective_date)
      into v_target_latest_status, v_target_latest_end
      from public.direct_entry_employment_status_events ev
     where ev.entry_id = v_target.entry_id
       and not exists (
         select 1
           from public.direct_entry_employment_status_events sup
          where sup.supersedes_event_id = ev.event_id
       )
     order by ev.version desc
     limit 1;

    -- Re-validate against any other closed episodes (excluding self and its concurrent home entry)
    perform public.worker_identity__internal_assert_no_closed_episode_overlap(
      v_target.worker_id,
      null,
      v_target.first_work_date,
      case when v_target_latest_status = 'OFF' then v_target_latest_end else null end,
      v_target.entry_id,
      v_target.submission_id,
      array[v_target.entry_id, v_target.loan_home_entry_id],
      case when v_target.assignment_kind = 'TEMPORARY_LOAN' then v_target.project_id else null end
    );

    v_eff_date := case
      when v_target.first_work_date <= v_today_vn then v_today_vn
      else v_target.first_work_date
    end;
    if not v_loan_kpi_requested then
      v_counts_kpi := false;
    else
      v_counts_kpi := public.worker_identity__internal_loan_kpi_eligible(
        v_target.worker_id,
        v_target.project_id,
        v_target.entry_id,
        v_eff_date
      );
    end if;

    perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
    update public.direct_entries
       set intake_confirmation_status = 'CONFIRMED',
           intake_confirmed_at = case
             when v_target.first_work_date <= v_today_vn then now()
             else null
           end,
           counts_for_recruitment_kpi = v_counts_kpi,
           transfer_activation_pending = false
     where entry_id = v_target.entry_id
       and intake_confirmation_status = 'PENDING';
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;

    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = 'LOAN_CONFIRMED'
     where n.target_entry_id = v_target.entry_id
       and n.resolved_at is null;
    get diagnostics v_resolved_count = row_count;

    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, capability, resource_ref,
      scope_kind, outcome, reason_id, changed_fields
    ) values (
      p_auth_subject,
      p_app_user_id,
      'worker_identity_confirm_temporary_loan',
      'entry_privileged_edit',
      v_target.entry_id::text,
      case when v_is_full_admin then 'all' else 'project' end,
      'APPLIED',
      public.direct_entry_reason(p_app_user_id, coalesce(v_note, 'Xác nhận điều động tăng cường')),
      array['intake_confirmation_status', 'counts_for_recruitment_kpi']
    );

    v_result := pg_catalog.jsonb_build_object(
      'decision', 'APPROVE',
      'changed', true,
      'replayed', false,
      'target_entry_id', v_target.entry_id,
      'home_entry_id', v_home.entry_id,
      'home_project_name', coalesce(v_home_project_name, v_home.project_id),
      'target_project_name', coalesce(v_target_project_name, v_target.project_id),
      'intake_confirmation_status', 'CONFIRMED',
      'counts_for_recruitment_kpi', v_counts_kpi,
      'duplicate_kpi_suppressed', (v_loan_kpi_requested and not v_counts_kpi),
      'loan_counts_for_recruitment_kpi', v_loan_kpi_requested,
      'notifications_resolved_count', v_resolved_count
    );
  else
    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = 'LOAN_REJECTED'
     where n.target_entry_id = v_target.entry_id
       and n.resolved_at is null;
    get diagnostics v_resolved_count = row_count;

    perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
    update public.direct_entries
       set loan_rejected_at = now(),
           transfer_source_entry_id = null,
           transfer_activation_pending = false,
           counts_for_recruitment_kpi = false
     where entry_id = v_target.entry_id
       and loan_rejected_at is null;
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;

    select ev.status
      into v_target_latest_status
      from public.direct_entry_employment_status_events ev
     where ev.entry_id = v_target.entry_id
       and not exists (
         select 1
           from public.direct_entry_employment_status_events sup
          where sup.supersedes_event_id = ev.event_id
       )
     order by ev.effective_date desc, ev.version desc
     limit 1;

    select coalesce(max(ev.version), 0)
      into v_target_latest_version
      from public.direct_entry_employment_status_events ev
     where ev.entry_id = v_target.entry_id;

    if v_target_latest_status = 'ON' and v_target.first_work_date <= v_today_vn then
      perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', 'true', true);
      insert into public.direct_entry_employment_status_events (
        entry_id, status, effective_date, leave_date, leave_reason_text,
        version, actor_user_id, reason_id
      ) values (
        v_target.entry_id,
        'OFF',
        v_today_vn,
        v_today_vn,
        coalesce(v_note, 'Dự án chính từ chối đề nghị tăng cường'),
        v_target_latest_version + 1,
        p_app_user_id,
        null
      );
      perform pg_catalog.set_config('app.worker_identity_skip_transfer_eval', '', true);
    elsif v_target.first_work_date > v_today_vn then
      v_void_reason_id := public.direct_entry_reason(
        p_app_user_id,
        coalesce(v_note, 'Dự án chính từ chối đề nghị tăng cường')
      );
      update public.direct_entries
         set voided_at = now(),
             voided_by_user_id = p_app_user_id,
             void_reason_id = v_void_reason_id,
             version = version + 1
       where entry_id = v_target.entry_id
         and voided_at is null;
    end if;

    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, capability, resource_ref,
      scope_kind, outcome, reason_id, changed_fields
    ) values (
      p_auth_subject,
      p_app_user_id,
      'worker_identity_confirm_temporary_loan',
      'entry_privileged_edit',
      v_target.entry_id::text,
      case when v_is_full_admin then 'all' else 'project' end,
      'APPLIED',
      public.direct_entry_reason(p_app_user_id, coalesce(v_note, 'Từ chối đề nghị tăng cường')),
      array['temporary_loan_rejected']
    );

    v_result := pg_catalog.jsonb_build_object(
      'decision', 'REJECT',
      'changed', true,
      'replayed', false,
      'target_entry_id', v_target.entry_id,
      'home_entry_id', v_home.entry_id,
      'home_project_name', coalesce(v_home_project_name, v_home.project_id),
      'target_project_name', coalesce(v_target_project_name, v_target.project_id),
      'intake_confirmation_status', 'PENDING',
      'counts_for_recruitment_kpi', false,
      'duplicate_kpi_suppressed', false,
      'loan_counts_for_recruitment_kpi', v_loan_kpi_requested,
      'notifications_resolved_count', v_resolved_count
    );
  end if;

  if v_key is not null then
    perform public.direct_entry_idempotency_finish(
      p_app_user_id, 'worker_identity_confirm_temporary_loan', v_key, v_result
    );
  end if;

  return v_result;
end;
$function$;

revoke all on function public.worker_identity_confirm_temporary_loan(uuid, uuid, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_confirm_temporary_loan(uuid, uuid, uuid, text, text, text)
  to service_role;

create or replace function public.worker_identity__internal_reconcile_source_off(
  p_source_entry_id uuid,
  p_resolution_reason text default 'SOURCE_OFF',
  p_acquire_advisory boolean default false
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_today_vn date := public.direct_entry_authorization_date();
  v_peek_worker_id uuid;
  v_worker_id uuid;
  v_target record;
  v_confirmed_count integer := 0;
  v_before_guc_key text;
  v_had_before_guc boolean;
  v_reason text := coalesce(nullif(pg_catalog.btrim(p_resolution_reason), ''), 'SOURCE_OFF');
  v_counts_kpi boolean := true;
begin
  if p_source_entry_id is null then
    return 0;
  end if;

  select e.worker_id
    into v_peek_worker_id
    from public.direct_entries e
   where e.entry_id = p_source_entry_id;

  if not found then
    return 0;
  end if;

  if v_peek_worker_id is not null then
    v_worker_id := public.worker_identity__internal_lock_worker_transfer_scope(
      v_peek_worker_id,
      p_acquire_advisory
    );
  end if;

  -- Confirm every PENDING target B linked to source A (even if B already transitioned to OFF
  -- after having started ON — never mutates B's employment status).
  for v_target in
    select b.entry_id, b.worker_id, b.project_id, b.first_work_date, b.assignment_kind,
           b.loan_counts_for_recruitment_kpi, b.loan_rejected_at, b.deleted_at, b.voided_at
      from public.direct_entries b
      join public.direct_entry_submissions bs
        on bs.submission_id = b.submission_id
       and bs.state = 'SUBMITTED'
     where b.transfer_source_entry_id = p_source_entry_id
       and b.intake_confirmation_status = 'PENDING'
     order by b.entry_id asc
     for update
  loop
    if v_target.deleted_at is null
       and v_target.voided_at is null
       and exists (
         select 1
           from public.direct_entry_employment_status_events se
          where se.entry_id = v_target.entry_id
            and se.status = 'ON'
            and not exists (
              select 1
                from public.direct_entry_employment_status_events sup
               where sup.supersedes_event_id = se.event_id
            )
       ) then
      v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_target.entry_id::text, '-', '');
      v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

      -- Skip confirming a TEMPORARY_LOAN that home PM/Admin already explicitly rejected
      if v_target.loan_rejected_at is not null then
        continue;
      end if;

      if v_target.assignment_kind = 'TEMPORARY_LOAN' then
        if not coalesce(v_target.loan_counts_for_recruitment_kpi, true) then
          v_counts_kpi := false;
        else
          v_counts_kpi := public.worker_identity__internal_loan_kpi_eligible(
            v_target.worker_id,
            v_target.project_id,
            v_target.entry_id,
            case when v_target.first_work_date <= v_today_vn then v_today_vn else v_target.first_work_date end
          );
        end if;
      else
        v_counts_kpi := true;
      end if;

      perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
      update public.direct_entries
         set intake_confirmation_status = 'CONFIRMED',
             intake_confirmed_at = case
               when v_target.first_work_date <= v_today_vn then now()
               else null
             end,
             counts_for_recruitment_kpi = v_counts_kpi,
             transfer_activation_pending = false
       where entry_id = v_target.entry_id
         and intake_confirmation_status = 'PENDING';
      perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);

      if not v_had_before_guc then
        perform pg_catalog.set_config(v_before_guc_key, '', true);
      end if;

      v_confirmed_count := v_confirmed_count + 1;
    end if;

    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = v_reason
     where n.source_entry_id = p_source_entry_id
       and n.target_entry_id = v_target.entry_id
       and n.resolved_at is null;
  end loop;

  -- Safety sweep for any remaining open notifications referencing p_source_entry_id
  update public.worker_identity_transfer_notifications n
     set channel_state = 'RESOLVED',
         resolved_at = now(),
         resolution_reason = v_reason
   where n.source_entry_id = p_source_entry_id
     and n.resolved_at is null;

  return v_confirmed_count;
end;
$function$;

revoke all on function public.worker_identity__internal_reconcile_source_off(uuid, text, boolean)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity_resolve_review_hold(
  p_actor_app_user_id uuid,
  p_hold_id uuid,
  p_resolution text,
  p_note text default null,
  p_confirm_target_entry boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_auth_subject uuid;
  v_resolution text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_resolution, '')));
  v_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  v_stored_note text;
  v_today_vn date := public.direct_entry_authorization_date();
  v_peek record;
  v_lock_cccd text := null;
  v_canonical_worker_id uuid := null;
  v_hold public.worker_identity_review_holds%rowtype;
  v_is_transfer_hold boolean := false;
  v_target public.direct_entries%rowtype;
  v_has_target boolean := false;
  v_target_sub_state text := null;
  v_target_had_on boolean := false;
  v_active_cross_project_on_count integer := 0;
  v_unlinked_legacy_count integer := 0;
  v_auto_link_worker_id uuid := null;
  v_eid uuid;
  v_target_confirmed boolean := false;
  v_eff_date date;
  v_counts_kpi boolean := true;
  v_before_guc_key text;
  v_had_before_guc boolean;
begin
  v_auth_subject := public.worker_identity__internal_assert_review_hold_ops(p_actor_app_user_id);

  if p_hold_id is null then
    raise exception 'REVIEW_HOLD_ID_REQUIRED' using errcode = '22023';
  end if;

  if v_resolution not in ('RESOLVED', 'CONFIRMED_TARGET', 'KEPT_PENDING', 'MERGED', 'DISMISSED') then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if (v_resolution in ('KEPT_PENDING', 'DISMISSED') and coalesce(p_confirm_target_entry, false))
     or (v_resolution = 'CONFIRMED_TARGET' and not coalesce(p_confirm_target_entry, false)) then
    raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
  end if;

  if v_note is not null and (pg_catalog.length(v_note) > 1000 or v_note ~ '[[:cntrl:]]') then
    raise exception 'REVIEW_HOLD_NOTE_INVALID' using errcode = '22023';
  end if;

  select h.national_id_normalized, h.worker_id, h.source_entry_ids
    into v_peek
    from public.worker_identity_review_holds h
   where h.hold_id = p_hold_id;

  if not found then
    raise exception 'REVIEW_HOLD_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_peek.worker_id is not null then
    v_canonical_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(v_peek.worker_id),
      v_peek.worker_id
    );
  end if;

  v_lock_cccd := v_peek.national_id_normalized;
  if v_lock_cccd is null and v_canonical_worker_id is not null then
    select case when wp.national_id_kind = 'CCCD_12' then wp.national_id_normalized else null end
      into v_lock_cccd
      from public.worker_profiles wp
     where wp.worker_id = v_canonical_worker_id;
  end if;

  -- Strict global lock order (#629) before locking hold & direct_entries
  if v_lock_cccd is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_cccd:' || v_lock_cccd, 0)
    );
    perform public.worker_identity__internal_lock_cccds(array[v_lock_cccd]);
  elsif v_canonical_worker_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_canonical_worker_id::text, 0)
    );
  end if;

  if v_canonical_worker_id is not null then
    perform 1
      from public.worker_profiles wp
     where wp.worker_id = v_canonical_worker_id
     for update;
  end if;

  if v_canonical_worker_id is not null
     or coalesce(pg_catalog.cardinality(v_peek.source_entry_ids), 0) > 0 then
    perform 1
      from public.direct_entries e
     where (v_canonical_worker_id is not null and e.worker_id = v_canonical_worker_id)
        or (
          coalesce(pg_catalog.cardinality(v_peek.source_entry_ids), 0) > 0
          and e.entry_id = any(v_peek.source_entry_ids)
        )
     order by e.entry_id asc
     for update;
  end if;

  select h.*
    into v_hold
    from public.worker_identity_review_holds h
   where h.hold_id = p_hold_id
   for update;

  if not found then
    raise exception 'REVIEW_HOLD_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_hold.hold_status <> 'OPEN' then
    raise exception 'REVIEW_HOLD_ALREADY_RESOLVED' using errcode = 'PT409';
  end if;

  -- Legacy conflict/missing-DOB merges must create/link a canonical profile atomically.
  if v_resolution = 'MERGED'
     and v_hold.hold_reason in ('LEGACY_IDENTITY_CONFLICT', 'LEGACY_MISSING_DOB') then
    raise exception 'REVIEW_HOLD_LEGACY_MERGE_REQUIRED' using errcode = '22023';
  end if;

  v_is_transfer_hold := v_hold.hold_reason in ('AMBIGUOUS_MULTI_SOURCE_TRANSFER', 'SOURCE_ENTRY_VOIDED');

  if v_hold.target_entry_id is not null then
    select e.*
      into v_target
      from public.direct_entries e
     where e.entry_id = v_hold.target_entry_id;
    v_has_target := found;
  end if;

  v_stored_note := case
    when v_note is not null then '[' || v_resolution || '] ' || v_note
    else '[' || v_resolution || ']'
  end;

  -- KEPT_PENDING: record note & audit while keeping hold strictly OPEN in the active queue.
  if v_resolution = 'KEPT_PENDING' then
    perform pg_catalog.set_config('app.worker_identity_resolving_hold', 'true', true);
    update public.worker_identity_review_holds
       set hold_status = 'OPEN',
           resolved_by_user_id = null,
           resolved_at = null,
           resolution_note = v_stored_note,
           updated_at = now()
     where hold_id = v_hold.hold_id
     returning * into v_hold;
    perform pg_catalog.set_config('app.worker_identity_resolving_hold', '', true);

    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, capability, resource_ref,
      scope_kind, outcome, reason_id, changed_fields
    ) values (
      v_auth_subject,
      p_actor_app_user_id,
      'worker_identity_resolve_review_hold',
      'entry_admin',
      v_hold.hold_id::text,
      'all',
      'APPLIED',
      null,
      array['review_hold_kept_pending']
    );

    return pg_catalog.jsonb_build_object(
      'ok', true,
      'hold_id', v_hold.hold_id,
      'hold_status', v_hold.hold_status,
      'hold_reason', v_hold.hold_reason,
      'resolution', v_resolution,
      'resolution_note', v_hold.resolution_note,
      'resolved_by_user_id', null,
      'resolved_at', null,
      'target_entry_id', v_hold.target_entry_id,
      'target_entry_confirmed', false,
      'target_intake_confirmation_status', case when v_has_target then v_target.intake_confirmation_status else null end,
      'target_intake_confirmed_at', case
        when v_has_target and v_target.intake_confirmed_at is not null
          then pg_catalog.to_char(v_target.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
        else null
      end
    );
  end if;

  -- Fail-closed checks BEFORE mutating hold_status to RESOLVED
  if coalesce(p_confirm_target_entry, false) then
    if not v_is_transfer_hold or not v_has_target then
      raise exception 'REVIEW_HOLD_RESOLUTION_INVALID' using errcode = '22023';
    end if;

    v_active_cross_project_on_count := public.worker_identity__internal_count_active_cross_project_on(
      coalesce(v_canonical_worker_id, v_target.worker_id),
      v_target.entry_id,
      v_target.project_id,
      v_today_vn
    );

    if v_active_cross_project_on_count > 0 then
      raise exception 'REVIEW_HOLD_SOURCE_STILL_ACTIVE' using errcode = 'PT409';
    end if;

    if v_target.assignment_kind = 'TEMPORARY_LOAN'
       and v_target.loan_rejected_at is not null then
      raise exception 'LOAN_ALREADY_REJECTED' using errcode = 'PT409';
    end if;

    if v_target.deleted_at is not null
       or v_target.voided_at is not null
       or v_target.intake_confirmation_status <> 'PENDING'
       or v_target.first_work_date > v_today_vn then
      raise exception 'REVIEW_HOLD_TRANSFER_UNRESOLVED' using errcode = 'PT409';
    end if;

    select s.state
      into v_target_sub_state
      from public.direct_entry_submissions s
     where s.submission_id = v_target.submission_id;

    select exists (
             select 1
               from public.direct_entry_employment_status_events ev
              where ev.entry_id = v_target.entry_id
                and ev.status = 'ON'
                and ev.effective_date <= v_today_vn
                and not exists (
                  select 1
                    from public.direct_entry_employment_status_events sup
                   where sup.supersedes_event_id = ev.event_id
                )
           )
      into v_target_had_on;

    if v_target_sub_state is distinct from 'SUBMITTED' or not v_target_had_on then
      raise exception 'REVIEW_HOLD_TRANSFER_UNRESOLVED' using errcode = 'PT409';
    end if;

    v_before_guc_key := 'bi.worker_edit_history_before_' || pg_catalog.replace(v_target.entry_id::text, '-', '');
    v_had_before_guc := nullif(pg_catalog.current_setting(v_before_guc_key, true), '') is not null;

    if v_target.assignment_kind = 'TEMPORARY_LOAN' then
      if not coalesce(v_target.loan_counts_for_recruitment_kpi, true) then
        v_counts_kpi := false;
      else
        v_eff_date := case
          when v_target.first_work_date <= v_today_vn then v_today_vn
          else v_target.first_work_date
        end;
        v_counts_kpi := public.worker_identity__internal_loan_kpi_eligible(
          coalesce(v_canonical_worker_id, v_target.worker_id),
          v_target.project_id,
          v_target.entry_id,
          v_eff_date
        );
      end if;
    else
      v_counts_kpi := coalesce(v_target.counts_for_recruitment_kpi, true);
    end if;

    perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
    update public.direct_entries
       set intake_confirmation_status = 'CONFIRMED',
           intake_confirmed_at = now(),
           counts_for_recruitment_kpi = v_counts_kpi,
           transfer_activation_pending = false
     where entry_id = v_target.entry_id
     returning * into v_target;
    perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
    if not v_had_before_guc then
      perform pg_catalog.set_config(v_before_guc_key, '', true);
    end if;

    update public.worker_identity_transfer_notifications n
       set channel_state = 'RESOLVED',
           resolved_at = now(),
           resolution_reason = 'HOLD_RESOLVED_CONFIRMED'
     where n.target_entry_id = v_target.entry_id
       and n.resolved_at is null;

    v_target_confirmed := true;
  elsif v_is_transfer_hold
        and v_has_target
        and v_target.deleted_at is null
        and v_target.voided_at is null
        and v_target.intake_confirmation_status = 'PENDING'
        and v_target.transfer_source_entry_id is null then
    raise exception 'REVIEW_HOLD_TRANSFER_UNRESOLVED' using errcode = 'PT409';
  elsif not v_is_transfer_hold
        and (
          v_hold.hold_reason in (
            'LEGACY_IDENTITY_CONFLICT',
            'LEGACY_MISSING_DOB',
            'LEGACY_MULTI_ACTIVE',
            'LEGACY_DUPLICATE_EPISODE'
          )
          or coalesce(pg_catalog.cardinality(v_hold.source_entry_ids), 0) > 0
        ) then
    select count(*)::integer
      into v_unlinked_legacy_count
      from public.direct_entries e
      join public.direct_entry_submissions s
        on s.submission_id = e.submission_id
     where e.entry_id = any(coalesce(v_hold.source_entry_ids, '{}'::uuid[]))
       and e.deleted_at is null
       and e.voided_at is null
       and s.state = 'SUBMITTED'
       and e.worker_id is null;

    if v_unlinked_legacy_count > 0 then
      raise exception 'REVIEW_HOLD_LEGACY_UNRESOLVED' using errcode = 'PT409';
    end if;
  end if;

  update public.worker_identity_review_holds
     set hold_status = 'RESOLVED',
         resolved_by_user_id = p_actor_app_user_id,
         resolved_at = now(),
         resolution_note = v_stored_note,
         resolved_worker_id = coalesce(resolved_worker_id, v_canonical_worker_id)
   where hold_id = v_hold.hold_id
   returning * into v_hold;

  if v_hold.hold_reason in ('LEGACY_IDENTITY_CONFLICT', 'LEGACY_MISSING_DOB') then
    v_auto_link_worker_id := coalesce(
      public.worker_identity__internal_resolve_canonical_worker_id(
        coalesce(v_hold.resolved_worker_id, v_hold.worker_id, v_canonical_worker_id)
      ),
      v_hold.resolved_worker_id,
      v_hold.worker_id,
      v_canonical_worker_id
    );
    if v_auto_link_worker_id is not null then
      for v_eid in
        select e.entry_id
          from public.direct_entries e
          join public.direct_entry_submissions s
            on s.submission_id = e.submission_id
         where e.worker_id = v_auto_link_worker_id
           and e.deleted_at is null
           and e.voided_at is null
           and s.state = 'SUBMITTED'
         order by e.entry_id asc
      loop
        perform public.worker_identity__internal_auto_link_worker_account_entry(v_eid);
      end loop;
    end if;
  end if;

  insert into public.direct_entry_audit_events (
    auth_subject, app_user_id, action, capability, resource_ref,
    scope_kind, outcome, reason_id, changed_fields
  ) values (
    v_auth_subject,
    p_actor_app_user_id,
    'worker_identity_resolve_review_hold',
    'entry_admin',
    v_hold.hold_id::text,
    'all',
    'APPLIED',
    null,
    case when v_target_confirmed
      then array['review_hold_resolved', 'intake_confirmation_confirmed']
      else array['review_hold_resolved']
    end
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'hold_id', v_hold.hold_id,
    'hold_status', v_hold.hold_status,
    'hold_reason', v_hold.hold_reason,
    'resolution', v_resolution,
    'resolution_note', v_hold.resolution_note,
    'resolved_by_user_id', v_hold.resolved_by_user_id,
    'resolved_at', case
      when v_hold.resolved_at is not null
        then pg_catalog.to_char(v_hold.resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end,
    'target_entry_id', v_hold.target_entry_id,
    'target_entry_confirmed', v_target_confirmed,
    'target_intake_confirmation_status', case when v_has_target then v_target.intake_confirmation_status else null end,
    'target_intake_confirmed_at', case
      when v_has_target and v_target.intake_confirmed_at is not null
        then pg_catalog.to_char(v_target.intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      else null
    end
  );
end;
$function$;

revoke all on function public.worker_identity_resolve_review_hold(uuid, uuid, text, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_resolve_review_hold(uuid, uuid, text, text, boolean)
  to service_role;

-- -----------------------------------------------------------------------------
-- 3. Block offboarding PENDING entries (INTAKE_PENDING_CANNOT_OFFBOARD)
-- -----------------------------------------------------------------------------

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
begin
  if p_reason is not null and length(p_reason) > 1000 then
    raise exception 'reason exceeds maximum length' using errcode = '22023';
  end if;
  p_reason := nullif(btrim(p_reason), '');
  if p_idempotency_key is null or length(p_idempotency_key) not between 1 and 128
     or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'
     or public.direct_entry_contains_authority(p_patch)
     or (p_patch - array['project_id','first_work_date','employee_code','worker_details',
                        'recruiter_id','labor_type','collaborator_id','employment_status','payment']) <> '{}'::jsonb
     or ((p_patch ? 'collaborator_id') and jsonb_typeof(p_patch->'collaborator_id') not in ('string','null')) then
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

  -- Unlocked peek + authority check BEFORE idempotency and locks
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

  -- Tier 2a/2b -> Tier 3b -> Tier 4b -> Tier 4c (global deadlock-free lock order)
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

  -- Tier 2a: sorted CCCD advisory locks
  perform public.worker_identity__internal_lock_cccds(array[v_peek_entry_cccd, v_peek_wp_cccd, v_patch_cccd]);
  -- Tier 2b: null-CCCD profile advisory lock
  if v_peek_canon_worker_id is not null and v_peek_wp_cccd is null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('worker_identity_profile:' || v_peek_canon_worker_id::text, 0)
    );
  end if;

  -- Tier 3b: lock canonical worker_profile BEFORE Tier 4b/4c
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

  -- Tier 4b: lock submission BEFORE entries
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

  -- Tier 4c: lock target entry (plus active sibling entries when identity/interval/status changes) in ORDER BY entry_id ASC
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

  v_before := public.direct_entry_entry_snapshot(p_entry_id);
  v_target_date := case when p_patch ? 'first_work_date'
    then (p_patch->>'first_work_date')::date else v_entry.first_work_date end;
  v_new_recruiter_id := case when p_patch ? 'recruiter_id'
    then (p_patch->>'recruiter_id')::uuid else v_entry.recruiter_id end;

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

do $patch_change_request_pending_offboard$
declare
  v_create_sig pg_catalog.regprocedure :=
    'public.direct_entry_create_change_request(uuid,uuid,jsonb,text,text)'::pg_catalog.regprocedure;
  v_decide_sig pg_catalog.regprocedure :=
    'public.direct_entry_decide_change_request(uuid,uuid,uuid,integer,text,text,text)'::pg_catalog.regprocedure;
  v_def text;
  v_updated text;
begin
  v_def := pg_catalog.replace(pg_catalog.pg_get_functiondef(v_create_sig), chr(13) || chr(10), chr(10));
  v_updated := pg_catalog.replace(
    v_def,
$old$    insert into public.direct_entry_change_request_items (
      request_id, entry_id, target_kind, expected_version, proposal
    ) values ($old$,
$new$    if v_item->>'target_kind' = 'WORK_STATUS'
       and (v_item->'proposal'->>'status') = 'OFF'
       and v_entry.intake_confirmation_status = 'PENDING' then
      raise exception 'INTAKE_PENDING_CANNOT_OFFBOARD' using errcode = 'PT409';
    end if;
    insert into public.direct_entry_change_request_items (
      request_id, entry_id, target_kind, expected_version, proposal
    ) values ($new$
  );
  if v_updated = v_def then
    raise exception 'failed to patch direct_entry_create_change_request for pending offboard guard'
      using errcode = '55000';
  end if;
  execute v_updated;

  v_def := pg_catalog.replace(pg_catalog.pg_get_functiondef(v_decide_sig), chr(13) || chr(10), chr(10));
  v_updated := pg_catalog.replace(
    v_def,
$old$      perform public.direct_entry_apply_change_item($old$,
$new$      if v_item.target_kind = 'WORK_STATUS'
         and (v_item.proposal->>'status') = 'OFF'
         and v_entry.intake_confirmation_status = 'PENDING' then
        raise exception 'INTAKE_PENDING_CANNOT_OFFBOARD' using errcode = 'PT409';
      end if;
      perform public.direct_entry_apply_change_item($new$
  );
  if v_updated = v_def then
    raise exception 'failed to patch direct_entry_decide_change_request for pending offboard guard'
      using errcode = '55000';
  end if;
  execute v_updated;
end
$patch_change_request_pending_offboard$;

revoke all on function public.direct_entry_create_change_request(uuid, uuid, jsonb, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.direct_entry_create_change_request(uuid, uuid, jsonb, text, text)
  to service_role;

revoke all on function public.direct_entry_decide_change_request(uuid, uuid, uuid, integer, text, text, text)
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. Directory & Transfer Notification Projections + Normalized Phone Search
-- -----------------------------------------------------------------------------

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

  if p_search is not null and public.worker_identity_normalize_cccd_12(p_search) is null then
    v_filter_phone := public.crm__internal_normalize_phone(p_search);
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
           e.loan_counts_for_recruitment_kpi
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
  p_include_worker_account_state boolean default false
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
           e.loan_counts_for_recruitment_kpi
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
       and (
         v_search is null
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.worker_details->>'display_name', '')), pg_catalog.lower(v_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(e.employee_code, '')), pg_catalog.lower(v_search)) > 0
         or pg_catalog.strpos(pg_catalog.lower(coalesce(wp.worker_code, '')), pg_catalog.lower(v_search)) > 0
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
  uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_list_workers_filtered(
  uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean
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

create or replace function public.worker_identity_list_transfer_notifications(
  p_actor_app_user_id uuid,
  p_include_resolved boolean default false,
  p_limit integer default 30
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_limit integer := coalesce(p_limit, 30);
  v_unread_count integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  if p_actor_app_user_id is null
     or public.direct_entry_authz__internal_is_external_account(p_actor_app_user_id)
     or not exists (
       select 1
         from public.direct_entry_app_users u
        where u.app_user_id = p_actor_app_user_id
          and u.enabled
     ) then
    raise exception 'actor mapping denied' using errcode = '42501';
  end if;

  if v_limit < 1 or v_limit > 100 then
    raise exception 'NOTIFICATION_LIMIT_INVALID' using errcode = '22023';
  end if;

  select count(*)::integer
    into v_unread_count
    from public.worker_identity_transfer_notifications n
   where n.recipient_app_user_id = p_actor_app_user_id
     and n.resolved_at is null
     and n.read_at is null
     and n.channel_state in ('IN_APP_READY', 'OUTBOX_PENDING', 'DELIVERED', 'FAILED');

  with selected as (
    select n.*,
           coalesce(tp.display_name, n.target_project_id) as target_project_name,
           coalesce(te.loan_counts_for_recruitment_kpi, true) as loan_counts_for_recruitment_kpi
      from public.worker_identity_transfer_notifications n
      left join public.direct_entry_projects tp
        on tp.project_id = n.target_project_id
      left join public.direct_entries te
        on te.entry_id = n.target_entry_id
     where n.recipient_app_user_id = p_actor_app_user_id
       and (coalesce(p_include_resolved, false) or n.resolved_at is null)
     order by (n.resolved_at is not null) asc,
              (n.read_at is not null) asc,
              n.created_at desc,
              n.notification_id desc
     limit v_limit
  )
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'notification_id', s.notification_id,
        'event_key', s.event_key,
        'worker_id', s.worker_id,
        'source_entry_id', s.source_entry_id,
        'source_project_id', s.source_project_id,
        'source_project_name', s.source_project_name,
        'target_entry_id', s.target_entry_id,
        'target_project_id', s.target_project_id,
        'target_project_name', s.target_project_name,
        'notification_kind', s.notification_kind,
        'loan_counts_for_recruitment_kpi', s.loan_counts_for_recruitment_kpi,
        'worker_display_name', s.worker_display_name,
        'action_summary', s.action_summary,
        'deep_link_path', s.deep_link_path,
        'channel_state', s.channel_state,
        'read_at', case
          when s.read_at is not null
            then pg_catalog.to_char(s.read_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
          else null
        end,
        'resolved_at', case
          when s.resolved_at is not null
            then pg_catalog.to_char(s.resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
          else null
        end,
        'resolution_reason', s.resolution_reason,
        'created_at', pg_catalog.to_char(s.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      )
      order by (s.resolved_at is not null) asc,
               (s.read_at is not null) asc,
               s.created_at desc,
               s.notification_id desc
    ),
    '[]'::jsonb
  )
    into v_items
    from selected s;

  return pg_catalog.jsonb_build_object(
    'unread_count', v_unread_count,
    'items', v_items
  );
end;
$function$;

revoke all on function public.worker_identity_list_transfer_notifications(uuid, boolean, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_list_transfer_notifications(uuid, boolean, integer)
  to service_role;

-- -----------------------------------------------------------------------------
-- 5. Item 5.1: Global Profile Search & Detail for Intake Actors (Masked PII
--    + Exact Normalized Phone Search)
-- -----------------------------------------------------------------------------

create or replace function public.worker_identity__internal_mask_revision_snapshot(
  p_snapshot jsonb,
  p_mask_phone boolean,
  p_mask_national_id boolean
)
returns jsonb
language plpgsql
immutable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_snap jsonb := p_snapshot;
begin
  if v_snap is null then
    return null;
  end if;

  if p_mask_phone
     and (v_snap ? 'phone')
     and nullif(pg_catalog.btrim(coalesce(v_snap->>'phone', '')), '') is not null then
    v_snap := pg_catalog.jsonb_set(
      v_snap,
      '{phone}',
      pg_catalog.to_jsonb(public.worker_identity__internal_mask_phone(v_snap->>'phone')),
      false
    );
  end if;

  if p_mask_national_id
     and (v_snap ? 'national_id_normalized')
     and nullif(pg_catalog.btrim(coalesce(v_snap->>'national_id_normalized', '')), '') is not null then
    v_snap := pg_catalog.jsonb_set(
      v_snap,
      '{national_id_normalized}',
      pg_catalog.to_jsonb(public.worker_identity__internal_mask_cccd(v_snap->>'national_id_normalized')),
      false
    );
  end if;

  return v_snap;
end;
$function$;

revoke all on function public.worker_identity__internal_mask_revision_snapshot(jsonb, boolean, boolean)
  from public, anon, authenticated, service_role;

create or replace function public.worker_identity_search_profiles_v2(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_query text default null,
  p_national_id text default null,
  p_code text default null,
  p_page_size integer default 20,
  p_offset integer default 0,
  p_only_unattached boolean default false,
  p_authorization_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset integer := coalesce(p_offset, 0);
  v_only_unattached boolean := coalesce(p_only_unattached, false);
  v_today_vn date := coalesce(p_authorization_date, public.direct_entry_authorization_date());
  v_query text := nullif(pg_catalog.btrim(coalesce(p_query, '')), '');
  v_raw_nid text := nullif(pg_catalog.btrim(coalesce(p_national_id, '')), '');
  v_raw_code text := nullif(pg_catalog.btrim(coalesce(p_code, '')), '');
  v_query_digits text := null;
  v_can_intake boolean := false;
  v_is_full_admin boolean := false;
  v_can_provision boolean := false;
  v_filter_cccd text := null;
  v_filter_nid_kind text := null;
  v_filter_phone text := null;
  v_normalized_phone text := null;
  v_filter_code_mode boolean := false;
  v_code_resolved jsonb := null;
  v_filter_code_worker_id uuid := null;
  v_matched_entry_id uuid := null;
  v_filter_name_folded text := null;
  v_filter_name_tokens text[] := null;
  v_matched_via text := 'LIST';
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  if not public.worker_identity__internal_can_view_any(p_auth_subject, p_app_user_id) then
    raise exception 'WORKER_IDENTITY_ACCESS_DENIED' using errcode = '42501';
  end if;

  if v_page_size < 1 or v_page_size > 50 or v_offset < 0 or v_offset > 5000 then
    raise exception 'WORKER_SEARCH_PAGE_INVALID' using errcode = '22023';
  end if;

  if (v_query is not null and (pg_catalog.char_length(v_query) > 200 or v_query ~ '[[:cntrl:]]'))
     or (v_raw_nid is not null and (pg_catalog.char_length(v_raw_nid) > 64 or v_raw_nid ~ '[[:cntrl:]]'))
     or (v_raw_code is not null and (pg_catalog.char_length(v_raw_code) > 64 or v_raw_code ~ '[[:cntrl:]]')) then
    raise exception 'WORKER_SEARCH_QUERY_INVALID' using errcode = '22023';
  end if;

  v_can_intake := public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id);

  begin
    perform public.direct_entry_assert_actor_app_user_admin(p_auth_subject, p_app_user_id);
    v_is_full_admin := true;
  exception when insufficient_privilege then
    v_is_full_admin := false;
  end;

  begin
    perform public.direct_entry_assert_actor_external_account_provisioner(p_auth_subject, p_app_user_id);
    v_can_provision := true;
  exception when insufficient_privilege then
    v_can_provision := false;
  end;

  if v_raw_nid is not null then
    v_filter_cccd := public.worker_identity_normalize_cccd_12(v_raw_nid);
    if v_filter_cccd is null then
      raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
    end if;
    v_filter_nid_kind := 'CCCD_12';
    v_matched_via := 'CCCD';
  end if;

  if v_raw_code is not null then
    v_filter_code_mode := true;
    v_code_resolved := public.worker_identity_resolve_code(v_raw_code);
    if coalesce((v_code_resolved->>'found')::boolean, false)
       and nullif(v_code_resolved->>'worker_id', '') is not null then
      v_filter_code_worker_id := (v_code_resolved->>'worker_id')::uuid;
      v_matched_entry_id := nullif(v_code_resolved->>'entry_id', '')::uuid;
    end if;
    v_matched_via := 'CODE';
  end if;

  if v_query is not null then
    v_query_digits := pg_catalog.regexp_replace(v_query, '[\s\-]+', '', 'g');
    if not v_filter_code_mode and (v_query ~* '^NLD-[0-9]{7,}$' or v_query ~* '^hrp-[0-9]{4}-[0-9]{6}$') then
      v_filter_code_mode := true;
      v_code_resolved := public.worker_identity_resolve_code(v_query);
      if coalesce((v_code_resolved->>'found')::boolean, false)
         and nullif(v_code_resolved->>'worker_id', '') is not null then
        v_filter_code_worker_id := (v_code_resolved->>'worker_id')::uuid;
        v_matched_entry_id := nullif(v_code_resolved->>'entry_id', '')::uuid;
      end if;
      v_matched_via := 'CODE';
    elsif v_filter_cccd is null and public.worker_identity_normalize_cccd_12(v_query) is not null then
      v_filter_cccd := public.worker_identity_normalize_cccd_12(v_query);
      v_filter_nid_kind := 'CCCD_12';
      v_matched_via := 'CCCD';
    elsif v_filter_cccd is null
          and v_query_digits ~ '^[0-9]{9}$'
          and v_query_digits <> '000000000' then
      v_filter_cccd := v_query_digits;
      v_filter_nid_kind := 'CMND_9';
      v_matched_via := 'CCCD';
    else
      v_normalized_phone := public.crm__internal_normalize_phone(v_query);
      if v_normalized_phone is not null then
        v_filter_phone := v_normalized_phone;
        if v_matched_via = 'LIST' then
          v_matched_via := 'PHONE';
        end if;
      else
        v_filter_name_folded := nullif(public.worker_identity_fold_vietnamese(v_query), '');
        v_filter_name_tokens := case
          when v_filter_name_folded is not null
            then pg_catalog.regexp_split_to_array(v_filter_name_folded, '\s+')
          else array[pg_catalog.lower(v_query)]
        end;
        if v_matched_via = 'LIST' then
          v_matched_via := 'NAME';
        end if;
      end if;
    end if;
  end if;

  if v_filter_code_mode and v_filter_code_worker_id is null then
    return pg_catalog.jsonb_build_object(
      'items', '[]'::jsonb,
      'total', 0,
      'page_size', v_page_size,
      'offset', v_offset
    );
  end if;

  with matched as (
    select wp.*
      from public.worker_profiles wp
     where wp.merged_into_worker_id is null
       and wp.voided_at is null
       and (
         v_filter_cccd is null
         or (wp.national_id_kind = v_filter_nid_kind and wp.national_id_normalized = v_filter_cccd)
       )
       and (v_filter_code_worker_id is null or wp.worker_id = v_filter_code_worker_id)
       and (
         v_filter_phone is null
         or public.crm__internal_normalize_phone(wp.phone) = v_filter_phone
         or exists (
           select 1
             from public.direct_entries e
            where e.worker_id = wp.worker_id
              and e.deleted_at is null
              and e.voided_at is null
              and e.worker_details->'phone'->>'state' = 'provided'
              and public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value') = v_filter_phone
         )
       )
       and (
         v_filter_name_tokens is null
         or not exists (
           select 1
             from pg_catalog.unnest(v_filter_name_tokens) as tok(token)
            where tok.token <> ''
              and pg_catalog.strpos(public.worker_identity_fold_vietnamese(wp.display_name), tok.token) = 0
         )
       )
       and (
         not v_only_unattached
         or not exists (
           select 1
             from public.direct_entries e
            where e.worker_id = wp.worker_id
              and e.deleted_at is null
              and e.voided_at is null
         )
       )
       and (
         v_can_intake
         or public.worker_identity__internal_can_view_profile(p_auth_subject, p_app_user_id, wp.worker_id)
       )
  ),
  counted as (
    select count(*)::integer as total from matched
  ),
  paged as (
    select m.*
      from matched m
     order by m.updated_at desc, m.worker_id desc
     limit v_page_size
    offset v_offset
  )
  select (select total from counted),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'worker_id', p.worker_id,
                        'worker_code', p.worker_code,
                        'identity_status', p.identity_status,
                        'display_name', p.display_name,
                        'date_of_birth', case when p.date_of_birth is null then null else pg_catalog.to_char(p.date_of_birth, 'YYYY-MM-DD') end,
                        'gender', p.gender,
                        'phone', case
                          when not v_can_intake then null
                          when sf.can_full_phone then p.phone
                          else public.worker_identity__internal_mask_phone(p.phone)
                        end,
                        'phone_masked', (p.phone is not null and not sf.can_full_phone),
                        'address', case when v_can_intake then p.address else null end,
                        'national_id_kind', p.national_id_kind,
                        'national_id_masked', public.worker_identity__internal_mask_cccd(p.national_id_normalized),
                        'national_id', case
                          when v_can_intake and (sf.in_my_scope or v_matched_via = 'CCCD')
                            then p.national_id_normalized
                          else null
                        end,
                        'cccd_ref', case when p.national_id_kind = 'CCCD_12' then public.worker_identity__internal_cccd_ref(p.national_id_normalized) else null end,
                        'version', p.version,
                        'cccd_locked', public.worker_identity__internal_profile_cccd_locked(p.worker_id),
                        'in_my_scope', sf.in_my_scope,
                        'worker_account_id', case
                          when sf.in_my_scope
                           and wa.worker_account_id is not null
                           and wa.account_state in ('ACTIVE', 'LOCKED')
                            then wa.worker_account_id
                          else null
                        end,
                        'worker_account_linked', (
                          sf.in_my_scope
                          and wa.worker_account_id is not null
                          and wa.account_state in ('ACTIVE', 'LOCKED')
                        ),
                        'can_reset_worker_password', (
                          sf.in_my_scope
                          and v_is_full_admin
                          and wa.worker_account_id is not null
                          and wa.account_state in ('ACTIVE', 'LOCKED')
                        ),
                        'worker_account_state', case
                          when not v_can_provision or not sf.in_my_scope then null
                          when p.national_id_kind is distinct from 'CCCD_12'
                            or public.worker_account__internal_normalize_cccd(p.national_id_normalized) is null
                            then 'MISSING_CCCD'
                          when wa.worker_account_id is not null and wa.account_state in ('ACTIVE', 'LOCKED')
                            then 'EXISTS'
                          when p.identity_status not in ('VERIFIED', 'PENDING_VERIFICATION')
                            then 'NEEDS_VERIFICATION'
                          else 'AVAILABLE'
                        end,
                        'episode_count', coalesce(ep.episode_count, 0),
                        'active_episode_count', coalesce(ep.active_episode_count, 0),
                        'off_episode_count', coalesce(ep.off_episode_count, 0),
                        'matched_via', v_matched_via,
                        'matched_entry_id', case when v_matched_via = 'CODE' then v_matched_entry_id else null end,
                        'created_at', p.created_at,
                        'updated_at', p.updated_at
                      )
                      order by p.updated_at desc, p.worker_id desc
                    )
               from paged p
               cross join lateral (
                 select public.worker_identity__internal_can_view_profile(p_auth_subject, p_app_user_id, p.worker_id) as in_my_scope,
                        public.worker_identity__internal_can_view_full_phone(p_auth_subject, p_app_user_id, p.worker_id) as can_full_phone
               ) sf
               left join lateral (
                 select wa_row.*
                   from public.worker_accounts wa_row
                  where wa_row.worker_id = p.worker_id
                     or (
                       wa_row.worker_id is null
                       and p.national_id_kind = 'CCCD_12'
                       and p.national_id_normalized is not null
                       and wa_row.cccd_normalized = p.national_id_normalized
                     )
                  order by (wa_row.worker_id = p.worker_id) desc, wa_row.created_at asc
                  limit 1
               ) wa on true
               left join lateral (
                 select count(*)::integer as episode_count,
                        count(*) filter (where est.latest_status = 'ON')::integer as active_episode_count,
                        count(*) filter (where est.latest_status = 'OFF')::integer as off_episode_count
                   from public.direct_entries e
                   left join lateral (
                     select coalesce((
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
                     ), 'UNCONFIRMED') as latest_status
                   ) est on true
                  where e.worker_id = p.worker_id
                    and e.deleted_at is null
                    and e.voided_at is null
               ) ep on true
           ),
           '[]'::jsonb
         )
    into v_total, v_items;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'total', coalesce(v_total, 0),
    'page_size', v_page_size,
    'offset', v_offset
  );
end;
$function$;

revoke all on function public.worker_identity_search_profiles_v2(
  uuid, uuid, text, text, text, integer, integer, boolean, date
) from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_search_profiles_v2(
  uuid, uuid, text, text, text, integer, integer, boolean, date
) to service_role;

create or replace function public.worker_identity_search_profiles(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_query text default null,
  p_national_id text default null,
  p_code text default null,
  p_page_size integer default 20,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_page_size integer := coalesce(p_page_size, 20);
  v_offset integer := coalesce(p_offset, 0);
  v_query text := nullif(pg_catalog.btrim(coalesce(p_query, '')), '');
  v_raw_nid text := nullif(pg_catalog.btrim(coalesce(p_national_id, '')), '');
  v_raw_code text := nullif(pg_catalog.btrim(coalesce(p_code, '')), '');
  v_query_digits text := null;
  v_can_intake boolean := false;
  v_filter_cccd text := null;
  v_filter_nid_kind text := null;
  v_filter_phone text := null;
  v_normalized_phone text := null;
  v_filter_code_mode boolean := false;
  v_code_resolved jsonb := null;
  v_filter_code_worker_id uuid := null;
  v_matched_entry_id uuid := null;
  v_filter_name_norm text := null;
  v_matched_via text := 'LIST';
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  if not public.worker_identity__internal_can_view_any(p_auth_subject, p_app_user_id) then
    raise exception 'WORKER_IDENTITY_ACCESS_DENIED' using errcode = '42501';
  end if;

  if v_page_size < 1 or v_page_size > 50 or v_offset < 0 or v_offset > 5000 then
    raise exception 'WORKER_SEARCH_PAGE_INVALID' using errcode = '22023';
  end if;

  if (v_query is not null and (pg_catalog.char_length(v_query) > 200 or v_query ~ '[[:cntrl:]]'))
     or (v_raw_nid is not null and (pg_catalog.char_length(v_raw_nid) > 64 or v_raw_nid ~ '[[:cntrl:]]'))
     or (v_raw_code is not null and (pg_catalog.char_length(v_raw_code) > 64 or v_raw_code ~ '[[:cntrl:]]')) then
    raise exception 'WORKER_SEARCH_QUERY_INVALID' using errcode = '22023';
  end if;

  v_can_intake := public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id);

  if v_raw_nid is not null then
    v_filter_cccd := public.worker_identity_normalize_cccd_12(v_raw_nid);
    if v_filter_cccd is null then
      raise exception 'WORKER_NATIONAL_ID_INVALID' using errcode = '22023';
    end if;
    v_filter_nid_kind := 'CCCD_12';
    v_matched_via := 'CCCD';
  end if;

  if v_raw_code is not null then
    v_filter_code_mode := true;
    v_code_resolved := public.worker_identity_resolve_code(v_raw_code);
    if coalesce((v_code_resolved->>'found')::boolean, false)
       and nullif(v_code_resolved->>'worker_id', '') is not null then
      v_filter_code_worker_id := (v_code_resolved->>'worker_id')::uuid;
      v_matched_entry_id := nullif(v_code_resolved->>'entry_id', '')::uuid;
    end if;
    v_matched_via := 'CODE';
  end if;

  if v_query is not null then
    v_query_digits := pg_catalog.regexp_replace(v_query, '[\s\-]+', '', 'g');
    if not v_filter_code_mode and (v_query ~* '^NLD-[0-9]{7,}$' or v_query ~* '^hrp-[0-9]{4}-[0-9]{6}$') then
      v_filter_code_mode := true;
      v_code_resolved := public.worker_identity_resolve_code(v_query);
      if coalesce((v_code_resolved->>'found')::boolean, false)
         and nullif(v_code_resolved->>'worker_id', '') is not null then
        v_filter_code_worker_id := (v_code_resolved->>'worker_id')::uuid;
        v_matched_entry_id := nullif(v_code_resolved->>'entry_id', '')::uuid;
      end if;
      v_matched_via := 'CODE';
    elsif v_filter_cccd is null and public.worker_identity_normalize_cccd_12(v_query) is not null then
      v_filter_cccd := public.worker_identity_normalize_cccd_12(v_query);
      v_filter_nid_kind := 'CCCD_12';
      v_matched_via := 'CCCD';
    elsif v_filter_cccd is null
          and v_query_digits ~ '^[0-9]{9}$'
          and v_query_digits <> '000000000' then
      v_filter_cccd := v_query_digits;
      v_filter_nid_kind := 'CMND_9';
      v_matched_via := 'CCCD';
    else
      v_normalized_phone := public.crm__internal_normalize_phone(v_query);
      if v_normalized_phone is not null then
        v_filter_phone := v_normalized_phone;
        if v_matched_via = 'LIST' then
          v_matched_via := 'PHONE';
        end if;
      else
        v_filter_name_norm := public.worker_identity_normalize_name(v_query);
        if v_matched_via = 'LIST' then
          v_matched_via := 'NAME';
        end if;
      end if;
    end if;
  end if;

  if v_filter_code_mode and v_filter_code_worker_id is null then
    return pg_catalog.jsonb_build_object(
      'items', '[]'::jsonb,
      'total', 0,
      'page_size', v_page_size,
      'offset', v_offset
    );
  end if;

  with matched as (
    select wp.*
      from public.worker_profiles wp
     where wp.merged_into_worker_id is null
       and wp.voided_at is null
       and (
         v_filter_cccd is null
         or (wp.national_id_kind = v_filter_nid_kind and wp.national_id_normalized = v_filter_cccd)
       )
       and (v_filter_code_worker_id is null or wp.worker_id = v_filter_code_worker_id)
       and (
         v_filter_phone is null
         or public.crm__internal_normalize_phone(wp.phone) = v_filter_phone
         or exists (
           select 1
             from public.direct_entries e
            where e.worker_id = wp.worker_id
              and e.deleted_at is null
              and e.voided_at is null
              and e.worker_details->'phone'->>'state' = 'provided'
              and public.crm__internal_normalize_phone(e.worker_details->'phone'->>'value') = v_filter_phone
         )
       )
       and (v_filter_name_norm is null or pg_catalog.strpos(wp.display_name_norm, v_filter_name_norm) > 0)
       and (
         v_can_intake
         or public.worker_identity__internal_can_view_profile(p_auth_subject, p_app_user_id, wp.worker_id)
       )
  ),
  counted as (
    select count(*)::integer as total from matched
  ),
  paged as (
    select m.*
      from matched m
     order by m.updated_at desc, m.worker_id desc
     limit v_page_size
    offset v_offset
  )
  select (select total from counted),
         coalesce(
           (
             select pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'worker_id', p.worker_id,
                        'worker_code', p.worker_code,
                        'identity_status', p.identity_status,
                        'display_name', p.display_name,
                        'date_of_birth', case when p.date_of_birth is null then null else pg_catalog.to_char(p.date_of_birth, 'YYYY-MM-DD') end,
                        'gender', p.gender,
                        'phone', case
                          when not v_can_intake then null
                          when sf.can_full_phone then p.phone
                          else public.worker_identity__internal_mask_phone(p.phone)
                        end,
                        'phone_masked', (p.phone is not null and not sf.can_full_phone),
                        'address', case when v_can_intake then p.address else null end,
                        'national_id_kind', p.national_id_kind,
                        'national_id_masked', public.worker_identity__internal_mask_cccd(p.national_id_normalized),
                        'national_id', case
                          when v_can_intake and (sf.in_my_scope or v_matched_via = 'CCCD')
                            then p.national_id_normalized
                          else null
                        end,
                        'cccd_ref', case when p.national_id_kind = 'CCCD_12' then public.worker_identity__internal_cccd_ref(p.national_id_normalized) else null end,
                        'version', p.version,
                        'cccd_locked', public.worker_identity__internal_profile_cccd_locked(p.worker_id),
                        'in_my_scope', sf.in_my_scope,
                        'episode_count', (
                          select count(*)::integer
                            from public.direct_entries e
                           where e.worker_id = p.worker_id
                             and e.deleted_at is null
                             and e.voided_at is null
                        ),
                        'matched_via', v_matched_via,
                        'matched_entry_id', case when v_matched_via = 'CODE' then v_matched_entry_id else null end,
                        'created_at', p.created_at,
                        'updated_at', p.updated_at
                      )
                      order by p.updated_at desc, p.worker_id desc
                    )
               from paged p
               cross join lateral (
                 select public.worker_identity__internal_can_view_profile(p_auth_subject, p_app_user_id, p.worker_id) as in_my_scope,
                        public.worker_identity__internal_can_view_full_phone(p_auth_subject, p_app_user_id, p.worker_id) as can_full_phone
               ) sf
           ),
           '[]'::jsonb
         )
    into v_total, v_items;

  return pg_catalog.jsonb_build_object(
    'items', v_items,
    'total', coalesce(v_total, 0),
    'page_size', v_page_size,
    'offset', v_offset
  );
end;
$function$;

revoke all on function public.worker_identity_search_profiles(uuid, uuid, text, text, text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_search_profiles(uuid, uuid, text, text, text, integer, integer)
  to service_role;

create or replace function public.worker_identity_get_profile(
  p_auth_subject uuid,
  p_app_user_id uuid,
  p_worker_id uuid,
  p_include_revisions boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_canonical_id uuid;
  v_summary jsonb;
  v_can_intake boolean := false;
  v_in_scope boolean := false;
  v_can_full_phone boolean := false;
  v_revisions jsonb := null;
begin
  perform public.direct_entry_assert_actor_mapping(p_auth_subject, p_app_user_id);

  if p_worker_id is null then
    raise exception 'WORKER_PROFILE_ID_REQUIRED' using errcode = '22023';
  end if;

  v_canonical_id := public.worker_identity__internal_resolve_canonical_worker_id(p_worker_id);
  if v_canonical_id is null then
    raise exception 'WORKER_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_can_intake := public.worker_identity__internal_can_intake(p_auth_subject, p_app_user_id);
  v_in_scope := public.worker_identity__internal_can_view_profile(p_auth_subject, p_app_user_id, v_canonical_id);
  if not (v_can_intake or v_in_scope) then
    raise exception 'WORKER_PROFILE_ACCESS_DENIED' using errcode = '42501';
  end if;

  v_can_full_phone := public.worker_identity__internal_can_view_full_phone(p_auth_subject, p_app_user_id, v_canonical_id);
  v_summary := public.worker_identity__internal_build_profile_summary(
    p_auth_subject,
    p_app_user_id,
    v_canonical_id,
    false
  );

  if not v_in_scope then
    v_summary := pg_catalog.jsonb_set(v_summary, '{national_id}', 'null'::jsonb, true);
    v_summary := pg_catalog.jsonb_set(
      v_summary,
      '{episode_count}',
      pg_catalog.to_jsonb((
        select count(*)::integer
          from public.direct_entries e
         where e.worker_id = v_canonical_id
           and e.deleted_at is null
           and e.voided_at is null
      )),
      true
    );
  end if;

  if coalesce(p_include_revisions, false) then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'revision_id', r.revision_id,
                 'version', r.version,
                 'source_flow', r.source_flow,
                 'actor_user_id', r.actor_user_id,
                 'actor_display_name', u.display_name,
                 'changed_fields', pg_catalog.to_jsonb(r.changed_fields),
                 'before_snapshot', public.worker_identity__internal_mask_revision_snapshot(
                   r.before_snapshot,
                   not v_can_full_phone,
                   (not v_can_intake or not v_in_scope)
                 ),
                 'after_snapshot', public.worker_identity__internal_mask_revision_snapshot(
                   r.after_snapshot,
                   not v_can_full_phone,
                   (not v_can_intake or not v_in_scope)
                 ),
                 'reason_id', r.reason_id,
                 'reason_note', r.reason_note,
                 'created_at', r.created_at
               )
               order by r.version desc
             ),
             '[]'::jsonb
           )
      into v_revisions
      from (
        select rev.*
          from public.worker_profile_revisions rev
         where rev.worker_id = v_canonical_id
         order by rev.version desc
         limit 100
      ) r
      left join public.direct_entry_app_users u
        on u.app_user_id = r.actor_user_id;
  end if;

  return (v_summary - 'active_episodes') || pg_catalog.jsonb_build_object(
    'requested_worker_id', p_worker_id,
    'merged_from_worker_id', case when v_canonical_id <> p_worker_id then p_worker_id else null end,
    'episodes', v_summary->'active_episodes',
    'revisions', v_revisions
  );
end;
$function$;

revoke all on function public.worker_identity_get_profile(uuid, uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.worker_identity_get_profile(uuid, uuid, uuid, boolean)
  to service_role;

commit;
