-- =============================================================================
-- Migration #424: Unified Payroll Wave 4 — Factory Employee Code, BCC
-- Reconciliation Diff & Batch Offboarding, and Bulk Bank STK Backfill
--
-- Scope (strictly additive — #421-#423 remain untouched):
--   1. Extends public.direct_entries with per-entry (per project/stint) factory
--      employee code columns & partial indexes:
--        - factory_employee_code (text NULL, trimmed 1..64)
--        - factory_employee_code_history (text[] NOT NULL DEFAULT '{}')
--        - factory_employee_code_updated_at (timestamptz NULL)
--      Architectural rule: factory_employee_code belongs strictly to a single
--      direct_entries row (project/stint). Project transfers create a new
--      direct_entries row starting at NULL and keep the old project code intact.
--   2. Internal helpers (0 EXECUTE grants to client/service roles):
--        - workday_payroll__internal_is_valid_factory_code(text)
--        - workday_payroll__internal_resolve_vn_bank(text)
--        - workday_payroll__internal_assert_project_reconciler(text, uuid, text)
--   3. Upgrades BCC matching & recompute:
--        - workday_payroll__internal_recompute_batch_state(uuid)
--        - workday_payroll_create_bcc_batch_v2(...) (priority: CCCD -> factory
--          code / history -> employee_code / worker_code -> name; fill-NULL-only
--          auto-backfill of factory_employee_code)
--        - workday_payroll_get_unified_ledger_frame_v2(...) (exposes
--          factory_employee_code & factory_employee_code_history)
--   4. New service_role-only RPCs (5):
--        - workday_payroll_backfill_factory_codes_v1
--        - workday_payroll_get_bcc_reconciliation_diff_v1
--        - workday_payroll_apply_bcc_offboarding_v1
--        - workday_payroll_preview_bank_backfill_v1
--        - workday_payroll_apply_bank_backfill_v1
--   5. Owner alignment ($owner_align$) and strict postchecks ($postcheck$).
-- =============================================================================

begin;

-- =============================================================================
-- SECTION 1: Extend public.direct_entries with per-entry factory_employee_code
-- =============================================================================

alter table public.direct_entries
  add column if not exists factory_employee_code text null,
  add column if not exists factory_employee_code_history text[] not null default '{}'::text[],
  add column if not exists factory_employee_code_updated_at timestamptz null;

alter table public.direct_entries
  drop constraint if exists direct_entries_factory_employee_code_chk;

alter table public.direct_entries
  add constraint direct_entries_factory_employee_code_chk
    check (
      factory_employee_code is null
      or (pg_catalog.length(pg_catalog.btrim(factory_employee_code)) between 1 and 64)
    );

create index if not exists direct_entries_project_factory_code_idx
  on public.direct_entries (project_id, pg_catalog.upper(pg_catalog.btrim(factory_employee_code)))
  where factory_employee_code is not null
    and voided_at is null
    and deleted_at is null;

create index if not exists direct_entries_factory_code_history_gin_idx
  on public.direct_entries using gin (factory_employee_code_history)
  where pg_catalog.array_length(factory_employee_code_history, 1) > 0;

comment on column public.direct_entries.factory_employee_code is
  'Per-project/stint factory worker badge code. Never copied across project transfers; same-entry changes append old code to factory_employee_code_history.';

-- 1.1 Scoped exemption in direct_entry_entry_version_guard() so factory badge code
--     backfill updates ONLY factory_employee_code* without bumping OCC version.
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
  v_is_factory_code_sync boolean := false;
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

  v_is_factory_code_sync :=
    coalesce(pg_catalog.current_setting('app.workday_payroll_factory_code_sync', true), '') = 'true'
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
    and new.is_ads_lead is not distinct from old.is_ads_lead
    and new.ads_source_channel is not distinct from old.ads_source_channel
    and new.source_crm_conversion_id is not distinct from old.source_crm_conversion_id
    and new.source_crm_care_cycle_id is not distinct from old.source_crm_care_cycle_id
    and new.is_borrowed_id is not distinct from old.is_borrowed_id
    and new.borrowed_holder_full_name is not distinct from old.borrowed_holder_full_name
    and new.borrowed_holder_cccd_normalized is not distinct from old.borrowed_holder_cccd_normalized
    and new.borrowed_holder_cccd_hash is not distinct from old.borrowed_holder_cccd_hash;

  if v_is_factory_code_sync then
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
    raise exception 'invalid entry mutation or stale version' using errcode = 'PT409';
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

-- =============================================================================
-- SECTION 2: Internal Helpers (0 EXECUTE grants)
-- =============================================================================

-- 2.1 Validate factory employee code (strictly excludes BI internal hrp-/NLD- & junk tokens)
create or replace function public.workday_payroll__internal_is_valid_factory_code(
  p_code text
)
returns boolean
language sql
immutable
set search_path = pg_catalog
as $function$
  select case
    when p_code is null then false
    when pg_catalog.btrim(p_code) = '' then false
    when pg_catalog.length(pg_catalog.btrim(p_code)) > 64 then false
    when pg_catalog.lower(pg_catalog.btrim(p_code)) ~ '^(0+|-+|#n/a|#ref!|#value!|n/a|null|none)$' then false
    when pg_catalog.lower(pg_catalog.btrim(p_code)) ~ '^(hrp-|nld-)' then false
    else true
  end;
$function$;

revoke all on function public.workday_payroll__internal_is_valid_factory_code(text)
  from public, anon, authenticated, service_role;

-- 2.2 Resolve Vietnamese bank free-text against public.direct_entry_banks & VietQR catalog
create or replace function public.workday_payroll__internal_resolve_vn_bank(
  p_raw text
)
returns table(bank_id text, bank_name text)
language plpgsql
stable
set search_path = pg_catalog, public
as $function$
declare
  v_raw text := nullif(pg_catalog.btrim(coalesce(p_raw, '')), '');
  v_norm text;
  v_mapped_id text := null;
  v_db_bank public.direct_entry_banks%rowtype;
  v_vietqr_name text;
begin
  if v_raw is null then
    return query select null::text, null::text;
    return;
  end if;

  v_norm := public.workday_payroll__internal_normalize_key(v_raw);

  -- Priority 1: direct match against active public.direct_entry_banks
  select b.*
    into v_db_bank
    from public.direct_entry_banks b
   where b.active = true
     and (
       pg_catalog.upper(pg_catalog.btrim(b.bank_id)) = pg_catalog.upper(v_raw)
       or public.workday_payroll__internal_normalize_key(b.display_name) = v_norm
     )
   order by (pg_catalog.upper(pg_catalog.btrim(b.bank_id)) = pg_catalog.upper(v_raw)) desc, b.bank_id asc
   limit 1;

  if found then
    return query select v_db_bank.bank_id, v_db_bank.display_name;
    return;
  end if;

  -- Priority 2: canonical Vietnamese bank full-name / short-name / code aliases
  v_mapped_id := case
    -- Order specific multi-word matches before shorter overlapping names
    when v_norm ~ '(pgbank|xang dau|thinh vuong va phat trien)' or v_norm ~ '(^| )pgb( |$)' then 'PGB'
    when v_norm ~ '(tmcp ky thuong|ky thuong|techcombank|techcom)' or v_norm ~ '(^| )tcb( |$)' then 'TCB'
    when v_norm ~ '(tmcp cong thuong|cong thuong|vietinbank|vietin)' or v_norm ~ '(^| )icb( |$)' then 'ICB'
    when v_norm ~ '(tmcp ngoai thuong|ngoai thuong|vietcombank|vietcom)' or v_norm ~ '(^| )vcb( |$)' then 'VCB'
    when v_norm ~ '(tmcp quan doi|quan doi|mb bank|mbbank)' or v_norm ~ '(^| )mb( |$)' then 'MB'
    when v_norm ~ '(nong nghiep|phat trien nong thon|agribank|agri bank)' or v_norm ~ '(^| )vba( |$)' then 'VBA'
    when v_norm ~ '(dau tu va phat trien|bidv)' then 'BIDV'
    when v_norm ~ '(viet nam thinh vuong|thinh vuong|vpbank|vp bank)' or v_norm ~ '(^| )vpb( |$)' then 'VPB'
    when v_norm ~ '(tien phong|tpbank|tp bank)' or v_norm ~ '(^| )tpb( |$)' then 'TPB'
    when v_norm ~ '(loc phat|buu dien|lien viet|lpbank|lienvietpostbank)' or v_norm ~ '(^| )lpb( |$)' then 'LPB'
    when v_norm ~ '(hang hai|maritime bank)' or v_norm ~ '(^| )msb( |$)' then 'MSB'
    when v_norm ~ '(sai gon ha noi|saigon hanoi)' or v_norm ~ '(^| )shb( |$)' then 'SHB'
    when v_norm ~ '(shinhan)' or v_norm ~ '(^| )shbvn( |$)' then 'SHBVN'
    when v_norm ~ '(sai gon thuong tin|sacombank)' or v_norm ~ '(^| )stb( |$)' then 'STB'
    when v_norm ~ '(sai gon cong thuong|saigonbank)' or v_norm ~ '(^| )sgicb( |$)' then 'SGICB'
    when v_norm ~ '(a chau)' or v_norm ~ '(^| )acb( |$)' then 'ACB'
    when v_norm ~ '(phat trien tp hcm|phat trien thanh pho ho chi minh|hdbank|hd bank)' or v_norm ~ '(^| )hdb( |$)' then 'HDB'
    when v_norm ~ '(quoc te)' or v_norm ~ '(^| )vib( |$)' then 'VIB'
    when v_norm ~ '(phuong dong)' or v_norm ~ '(^| )ocb( |$)' then 'OCB'
    when v_norm ~ '(xuat nhap khau|eximbank)' or v_norm ~ '(^| )eib( |$)' then 'EIB'
    when v_norm ~ '(dong nam a|seabank|sea bank)' or v_norm ~ '(^| )seab( |$)' then 'SEAB'
    when v_norm ~ '(bac a|bacabank)' or v_norm ~ '(^| )bab( |$)' then 'BAB'
    when v_norm ~ '(nam a|namabank)' or v_norm ~ '(^| )nab( |$)' then 'NAB'
    when v_norm ~ '(an binh|abbank)' or v_norm ~ '(^| )abb( |$)' then 'ABB'
    when v_norm ~ '(dai chung|pvcombank)' or v_norm ~ '(^| )pvcb( |$)' then 'PVCB'
    when v_norm ~ '(quoc dan)' or v_norm ~ '(^| )ncb( |$)' then 'NCB'
    when v_norm ~ '(kien long|kienlongbank)' or v_norm ~ '(^| )klb( |$)' then 'KLB'
    when v_norm ~ '(ban viet|vietcapital|bvbank)' or v_norm ~ '(^| )vccb( |$)' then 'VCCB'
    when v_norm ~ '(viet a|vietabank)' or v_norm ~ '(^| )vab( |$)' then 'VAB'
    when v_norm ~ '(viet nam thuong tin|vietbank)' then 'VIETBANK'
    when v_norm ~ '(bao viet|baovietbank)' or v_norm ~ '(^| )bvb( |$)' then 'BVB'
    when v_norm ~ '(woori)' or v_norm ~ '(^| )wvn( |$)' then 'WVN'
    when v_norm ~ '(^| )cake( |$)' then 'CAKE'
    when v_norm ~ '(^| )timo( |$)' then 'TIMO'
    when v_norm ~ '(^| )vikki( |$)' then 'VIKKI'
    when v_norm ~ '(^| )momo( |$)' then 'MOMO'
    when v_norm ~ '(zalopay|zalo pay)' then 'ZALOPAY'
    when v_norm ~ '(viettelpay|viettel pay|viettelmoney|viettel money)' then 'VIETTEL_PAY'
    when v_norm ~ '(vnptmoney|vnpt money)' then 'VNPTMONEY'
    when v_norm ~ '(liobank|lio bank)' then 'LIOBANK'
    when v_norm ~ '(^| )hsbc( |$)' then 'HSBC'
    when v_norm ~ '(^| )cimb( |$)' then 'CIMB'
    when v_norm ~ '(^| )uob( |$)' then 'UOB'
    when v_norm ~ '(standard chartered)' or v_norm ~ '(^| )scvn( |$)' then 'SCVN'
    when v_norm ~ '(public bank|publicbank)' or v_norm ~ '(^| )pbvn( |$)' then 'PBVN'
    when v_norm ~ '(indovina)' or v_norm ~ '(^| )ivb( |$)' then 'IVB'
    when v_norm ~ '(citibank|citi bank)' then 'CITIBANK'
    when v_norm ~ '(chinh sach xa hoi)' or v_norm ~ '(^| )vbsp( |$)' then 'VBSP'
    when v_norm ~ '(hop tac xa|coopbank|coop bank)' then 'COOPBANK'
    when v_norm ~ '(sai gon)' or v_norm ~ '(^| )scb( |$)' then 'SCB'
    else null
  end;

  if v_mapped_id is not null then
    select b.*
      into v_db_bank
      from public.direct_entry_banks b
     where b.bank_id = v_mapped_id
     limit 1;

    if found then
      if v_db_bank.active then
        return query select v_db_bank.bank_id, v_db_bank.display_name;
      else
        -- Inactive bank in catalog: never assign inactive FK
        return query select null::text, v_raw;
      end if;
      return;
    end if;

    v_vietqr_name := public.direct_entry_vietqr_bank_display_name(v_mapped_id);
    if v_vietqr_name is not null then
      return query select v_mapped_id, v_vietqr_name;
      return;
    end if;
  end if;

  -- Unknown bank: preserve raw name with NULL bank_id
  return query select null::text, v_raw;
end;
$function$;

revoke all on function public.workday_payroll__internal_resolve_vn_bank(text)
  from public, anon, authenticated, service_role;

-- 2.3 Assert Accountant / PM / Admin / BoD in project scope (used by Wave 4 reconciliation RPCs)
create or replace function public.workday_payroll__internal_assert_project_reconciler(
  p_auth_subject text,
  p_app_user_id uuid,
  p_scope_project_id text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_scope jsonb;
  v_can_manage boolean := false;
  v_acct_ids text[] := array[]::text[];
  v_pm_ids text[] := array[]::text[];
  v_scope_proj text := nullif(pg_catalog.btrim(coalesce(p_scope_project_id, '')), '');
begin
  v_scope := public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
  v_can_manage := coalesce((v_scope->>'can_manage_payroll')::boolean, false);

  if v_can_manage then
    return v_scope;
  end if;

  if v_scope_proj is null then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  v_acct_ids := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_scope->'accountant_project_ids')),
    array[]::text[]
  );
  v_pm_ids := coalesce(
    array(select pg_catalog.jsonb_array_elements_text(v_scope->'managed_project_ids')),
    array[]::text[]
  );

  if not (v_scope_proj = any(v_acct_ids) or v_scope_proj = any(v_pm_ids)) then
    raise exception 'WORKDAY_FORBIDDEN' using errcode = '42501';
  end if;

  return v_scope;
end;
$function$;

revoke all on function public.workday_payroll__internal_assert_project_reconciler(text, uuid, text)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- SECTION 3: Upgrade recompute_batch_state, create_bcc_batch_v2 & unified_ledger
-- =============================================================================

-- 3.1 Preserve DB-level ambiguous name collision flag during batch recompute
create or replace function public.workday_payroll__internal_recompute_batch_state(
  p_batch_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_batch public.payroll_import_batches%rowtype;
  v_total integer := 0;
  v_auto integer := 0;
  v_manual integer := 0;
  v_ai integer := 0;
  v_ambig integer := 0;
  v_unmatched integer := 0;
  v_unmapped_company integer := 0;
  v_unmapped_recruiter integer := 0;
  v_recruiter_mismatch integer := 0;
  v_borrowed_match integer := 0;
  v_issue_errors integer := 0;
  v_next_status text;
  v_summary jsonb;
begin
  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id
   for update;

  update public.payroll_import_rows r
     set has_duplicate_name_in_project = (
           (r.match_tier = 'AMBIGUOUS' and r.has_duplicate_name_in_project)
           or (
             r.project_id is not null
             and exists (
               select 1
                 from public.payroll_import_rows r2
                where r2.batch_id = r.batch_id
                  and r2.project_id = r.project_id
                  and r2.worker_name_norm = r.worker_name_norm
                  and r2.row_id <> r.row_id
             )
           )
         ),
         updated_at = v_now
   where r.batch_id = p_batch_id;

  select
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) filter (where r.match_tier = 'AUTO_DETERMINISTIC')::integer,
    pg_catalog.count(*) filter (where r.match_tier = 'CONFIRMED_MANUAL')::integer,
    pg_catalog.count(*) filter (where r.match_tier = 'AI_SUGGESTED')::integer,
    pg_catalog.count(*) filter (where r.match_tier = 'AMBIGUOUS')::integer,
    pg_catalog.count(*) filter (where r.match_tier = 'UNMATCHED')::integer,
    pg_catalog.count(*) filter (where r.project_id is null)::integer,
    pg_catalog.count(*) filter (
      where pg_catalog.btrim(r.recruiter_raw) <> ''
        and r.resolved_recruiter_id is null
        and r.bcc_recruiter_id is null
        and r.resolved_recruiter_user_id is null
        and r.recruiter_pool_code is null
    )::integer,
    pg_catalog.count(*) filter (where r.recruiter_mismatch = true)::integer,
    pg_catalog.count(*) filter (where r.matched_via_borrowed_cccd = true)::integer,
    pg_catalog.count(*) filter (
      where exists (
        select 1
          from pg_catalog.jsonb_array_elements(coalesce(r.parse_issues, '[]'::jsonb)) iss
         where iss->>'severity' = 'ERROR'
      )
    )::integer
    into
      v_total,
      v_auto,
      v_manual,
      v_ai,
      v_ambig,
      v_unmatched,
      v_unmapped_company,
      v_unmapped_recruiter,
      v_recruiter_mismatch,
      v_borrowed_match,
      v_issue_errors
    from public.payroll_import_rows r
   where r.batch_id = p_batch_id;

  v_summary := pg_catalog.jsonb_build_object(
    'total_rows', coalesce(v_total, 0),
    'auto_deterministic_count', coalesce(v_auto, 0),
    'confirmed_manual_count', coalesce(v_manual, 0),
    'ai_suggested_count', coalesce(v_ai, 0),
    'ambiguous_count', coalesce(v_ambig, 0),
    'unmatched_count', coalesce(v_unmatched, 0),
    'unmapped_company_count', coalesce(v_unmapped_company, 0),
    'unmapped_recruiter_count', coalesce(v_unmapped_recruiter, 0),
    'recruiter_mismatch_count', coalesce(v_recruiter_mismatch, 0),
    'borrowed_cccd_match_count', coalesce(v_borrowed_match, 0),
    'error_issue_count', coalesce(v_issue_errors, 0)
  );

  if v_batch.status in ('PUBLISHED', 'REJECTED') then
    v_next_status := v_batch.status;
  elsif v_unmapped_company > 0 or v_ambig > 0 or v_unmatched > 0 or v_ai > 0 or v_issue_errors > 0 then
    v_next_status := 'NEEDS_REVIEW';
  else
    v_next_status := 'VALIDATED';
  end if;

  update public.payroll_import_batches
     set status = v_next_status,
         summary_json = coalesce(summary_json, '{}'::jsonb) || v_summary,
         updated_at = v_now
   where batch_id = p_batch_id;

  return v_summary;
end;
$function$;

revoke all on function public.workday_payroll__internal_recompute_batch_state(uuid)
  from public, anon, authenticated, service_role;

-- 3.2 Upgrade workday_payroll_create_bcc_batch_v2 (exact existing 15-arg signature)
--     Matching priority:
--       1a. primary CCCD hash (worker_profiles.national_id_normalized)
--       1b. borrowed CCCD hash (direct_entries.borrowed_holder_cccd_hash / normalized)
--       2.  factory_employee_code OR ANY(factory_employee_code_history) (in project)
--       3a. employee_code (direct_entries.employee_code)
--       3b. worker_code / worker_code_aliases fallback
--       4.  exact worker_name_norm (display_name / display_name_norm / borrowed_holder_full_name;
--           sets has_duplicate_name_in_project = true when >1 active match!)
--     Also performs fill-NULL-only auto-backfill of direct_entries.factory_employee_code.
create or replace function public.workday_payroll_create_bcc_batch_v2(
  p_auth_subject text,
  p_app_user_id uuid,
  p_period_id uuid default null,
  p_project_pay_period_id uuid default null,
  p_scope_project_id text default null,
  p_bcc_profile_id uuid default null,
  p_file_name text default null,
  p_file_sha256 text default null,
  p_r2_object_key text default null,
  p_file_size_bytes bigint default null,
  p_source_file_ext text default null,
  p_invoice_split_label text default null,
  p_schema_version text default 'bcc_universal_v2',
  p_summary_json jsonb default '{}'::jsonb,
  p_rows jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_period_id uuid := p_period_id;
  v_scope_project_id text := nullif(pg_catalog.btrim(coalesce(p_scope_project_id, p_summary_json->>'scope_project_id', '')), '');
  v_source_ext text := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_source_file_ext, ''))), '');
  v_invoice_split text := nullif(pg_catalog.btrim(coalesce(p_invoice_split_label, '')), '');
  v_schema text := coalesce(nullif(pg_catalog.btrim(coalesce(p_schema_version, '')), ''), 'bcc_universal_v2');
  v_pay_period public.project_pay_periods%rowtype;
  v_period public.workday_recon_periods%rowtype;
  v_profile public.project_bcc_import_profiles%rowtype;
  v_next_rev integer := 1;
  v_batch public.payroll_import_batches%rowtype;
  v_rows jsonb := coalesce(p_rows, '[]'::jsonb);
  v_row jsonb;
  v_row_id uuid;
  v_comp_norm text;
  v_rec_norm text;
  v_explicit_proj_id text;
  v_alias_proj_id text;
  v_other_proj_id text;
  v_proj_id text;
  v_emp_code_raw text;
  v_factory_code_raw text;
  v_cccd_hash text;
  v_name_raw text;
  v_name_norm text;
  v_join_date date;
  v_leave_date date;
  v_resolved_entry_id uuid;
  v_resolved_worker_id uuid;
  v_resolved_recruiter_id uuid;
  v_resolved_recruiter_user_id uuid;
  v_bcc_recruiter_id uuid;
  v_bcc_user_id uuid;
  v_pool_code text;
  v_recruiter_mismatch boolean;
  v_matched_via_borrowed boolean;
  v_has_dup_name boolean;
  v_match_tier text;
  v_match_score numeric(5, 2);
  v_match_candidates jsonb;
  v_cand_count integer;
  v_cand_worker_id uuid;
  v_cand_entry_id uuid;
  v_cand_recruiter_id uuid;
  v_cand_borrowed boolean;
  v_reg_day numeric(10, 2);
  v_reg_night numeric(10, 2);
  v_ot_day numeric(10, 2);
  v_ot_night_150 numeric(10, 2);
  v_ot_night_200 numeric(10, 2);
  v_sun_day numeric(10, 2);
  v_sun_night numeric(10, 2);
  v_hol_day numeric(10, 2);
  v_hol_night numeric(10, 2);
  v_night_allow numeric(10, 2);
  v_paid_leave numeric(10, 2);
  v_unpaid_leave numeric(10, 2);
  v_absent numeric(10, 2);
  v_late_min integer;
  v_early_min integer;
  v_meal_cnt numeric(8, 2);
  v_total_hours numeric(10, 2);
  v_daily_breakdown jsonb;
  v_metric jsonb;
  v_bmonth text;
  v_prev_month text;
  v_m_code text;
  v_m_val numeric;
  v_m_unit text;
  v_m_col text;
  v_summary jsonb;
  v_auto_backfilled integer := 0;
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  if p_project_pay_period_id is not null then
    select pp.*
      into v_pay_period
      from public.project_pay_periods pp
     where pp.project_pay_period_id = p_project_pay_period_id;

    if not found then
      perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
      raise exception 'PROJECT_PAY_PERIOD_NOT_FOUND' using errcode = '22023';
    end if;

    if v_period_id is not null and v_period_id <> v_pay_period.period_id then
      raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
    end if;
    v_period_id := v_pay_period.period_id;

    if v_scope_project_id is not null and v_scope_project_id <> v_pay_period.project_id then
      raise exception 'WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN' using errcode = '42501';
    end if;
    v_scope_project_id := v_pay_period.project_id;

    if v_pay_period.status = 'CLOSED' then
      raise exception 'WORKDAY_PERIOD_CLOSED' using errcode = '22023';
    end if;
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_scope_project_id
  );

  if v_period_id is null
     or pg_catalog.jsonb_typeof(v_rows) <> 'array'
     or v_schema not in ('schema_v1', 'bcc_universal_v2')
     or (v_source_ext is not null and v_source_ext not in ('xlsx', 'xls', 'csv'))
     or (v_invoice_split is not null and pg_catalog.length(v_invoice_split) > 120)
     or coalesce(p_file_size_bytes, 0) not between 1 and 52428800
     or pg_catalog.btrim(coalesce(p_file_name, '')) = ''
     or pg_catalog.length(pg_catalog.btrim(coalesce(p_file_name, ''))) > 255
     or pg_catalog.btrim(coalesce(p_r2_object_key, '')) = ''
     or pg_catalog.length(pg_catalog.btrim(coalesce(p_r2_object_key, ''))) not between 3 and 512
     or coalesce(p_file_sha256, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  if v_scope_project_id is not null and not exists (
    select 1 from public.direct_entry_projects prj where prj.project_id = v_scope_project_id
  ) then
    raise exception 'WORKDAY_PROJECT_NOT_FOUND' using errcode = '22023';
  end if;

  if p_bcc_profile_id is not null then
    select bp.*
      into v_profile
      from public.project_bcc_import_profiles bp
     where bp.profile_id = p_bcc_profile_id;

    if not found then
      raise exception 'WORKDAY_BCC_PROFILE_NOT_FOUND' using errcode = '22023';
    end if;
    if v_scope_project_id is not null and v_profile.project_id <> v_scope_project_id then
      raise exception 'WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN' using errcode = '42501';
    end if;
  end if;

  select p.*
    into v_period
    from public.workday_recon_periods p
   where p.period_id = v_period_id
   for update;

  if not found then
    raise exception 'WORKDAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;
  if v_period.status <> 'OPEN' then
    raise exception 'WORKDAY_PERIOD_CLOSED' using errcode = '22023';
  end if;

  v_bmonth := coalesce(v_pay_period.period_month, pg_catalog.left(v_period.period_code, 7));
  v_prev_month := pg_catalog.to_char((pg_catalog.to_date(v_bmonth || '-01', 'YYYY-MM-DD') - interval '1 month')::date, 'YYYY-MM');

  if v_scope_project_id is null then
    select coalesce(pg_catalog.max(b.revision), 0) + 1
      into v_next_rev
      from public.payroll_import_batches b
     where b.period_id = v_period_id
       and b.scope_project_id is null;
  else
    select coalesce(pg_catalog.max(b.revision), 0) + 1
      into v_next_rev
      from public.payroll_import_batches b
     where b.period_id = v_period_id
       and b.scope_project_id = v_scope_project_id;
  end if;

  insert into public.payroll_import_batches (
    period_id,
    project_pay_period_id,
    scope_project_id,
    bcc_profile_id,
    source_file_ext,
    invoice_split_label,
    revision,
    file_name,
    file_sha256,
    r2_object_key,
    file_size_bytes,
    schema_version,
    status,
    summary_json,
    uploaded_by_app_user_id
  )
  values (
    v_period_id,
    p_project_pay_period_id,
    v_scope_project_id,
    p_bcc_profile_id,
    v_source_ext,
    v_invoice_split,
    v_next_rev,
    pg_catalog.btrim(p_file_name),
    p_file_sha256,
    pg_catalog.btrim(p_r2_object_key),
    p_file_size_bytes,
    v_schema,
    'RECEIVED',
    coalesce(p_summary_json, '{}'::jsonb),
    p_app_user_id
  )
  returning * into v_batch;

  for v_row in select value from pg_catalog.jsonb_array_elements(v_rows)
  loop
    v_comp_norm := public.workday_payroll__internal_normalize_key(coalesce(v_row->>'company_raw', ''));
    v_rec_norm := public.workday_payroll__internal_normalize_key(coalesce(v_row->>'recruiter_raw', ''));

    v_explicit_proj_id := nullif(pg_catalog.btrim(coalesce(v_row->>'project_id', '')), '');
    v_alias_proj_id := null;
    if v_comp_norm <> '' then
      select a.project_id
        into v_alias_proj_id
        from public.payroll_company_aliases a
       where a.normalized_alias = v_comp_norm
         and a.active = true
       limit 1;
    end if;

    v_proj_id := coalesce(v_explicit_proj_id, v_alias_proj_id);

    if v_scope_project_id is not null then
      if v_explicit_proj_id is not null and v_explicit_proj_id <> v_scope_project_id then
        raise exception 'WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN' using errcode = '42501';
      end if;
      if v_alias_proj_id is not null and v_alias_proj_id <> v_scope_project_id then
        raise exception 'WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN' using errcode = '42501';
      end if;
      if v_proj_id is null and v_comp_norm <> '' then
        select prj.project_id
          into v_other_proj_id
          from public.direct_entry_projects prj
         where prj.project_id <> v_scope_project_id
           and (
             public.workday_payroll__internal_normalize_key(prj.project_id) = v_comp_norm
             or public.workday_payroll__internal_normalize_key(prj.display_name) = v_comp_norm
           )
         limit 1;
        if v_other_proj_id is not null then
          raise exception 'WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN' using errcode = '42501';
        end if;
      end if;
      v_proj_id := v_scope_project_id;
    end if;

    v_emp_code_raw := nullif(pg_catalog.btrim(coalesce(v_row->>'employee_code_raw', '')), '');
    v_factory_code_raw := nullif(pg_catalog.btrim(coalesce(v_row->>'factory_worker_code_raw', '')), '');
    v_cccd_hash := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(v_row->>'extracted_cccd_hash', ''))), '');
    v_name_raw := coalesce(v_row->>'worker_name_raw', '');
    v_name_norm := coalesce(
      nullif(pg_catalog.btrim(coalesce(v_row->>'worker_name_norm', '')), ''),
      public.workday_payroll__internal_normalize_key(v_name_raw)
    );
    v_join_date := nullif(pg_catalog.btrim(coalesce(v_row->>'join_date', '')), '')::date;
    v_leave_date := nullif(pg_catalog.btrim(coalesce(v_row->>'leave_date', '')), '')::date;

    -- Resolve BCC recruiter column via payroll_recruiter_aliases
    v_bcc_recruiter_id := null;
    v_bcc_user_id := null;
    v_pool_code := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_row->>'recruiter_pool_code', ''))), '');

    if v_rec_norm <> '' then
      select ra.target_recruiter_id, ra.app_user_id, coalesce(v_pool_code, ra.pool_code)
        into v_bcc_recruiter_id, v_bcc_user_id, v_pool_code
        from public.payroll_recruiter_aliases ra
       where ra.normalized_alias = v_rec_norm
         and ra.active = true
       limit 1;
    end if;

    if v_bcc_recruiter_id is null and v_bcc_user_id is null and v_pool_code is null then
      if v_rec_norm in ('', 'hr', 'mkt', 'ctv', 'vendor') then
        v_pool_code := 'SYSTEM_POOL';
      end if;
    end if;

    v_resolved_entry_id := nullif(pg_catalog.btrim(coalesce(v_row->>'resolved_entry_id', '')), '')::uuid;
    v_resolved_worker_id := nullif(pg_catalog.btrim(coalesce(v_row->>'resolved_worker_id', '')), '')::uuid;
    v_resolved_recruiter_id := null;
    v_matched_via_borrowed := coalesce((v_row->>'matched_via_borrowed_cccd')::boolean, false);
    v_has_dup_name := false;
    v_match_tier := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(v_row->>'match_tier', ''))), '');
    v_match_score := (v_row->>'match_score')::numeric(5, 2);
    v_match_candidates := coalesce(v_row->'match_candidates_json', '[]'::jsonb);

    if v_resolved_entry_id is not null then
      select coalesce(wp.merged_into_worker_id, wp.worker_id),
             e.recruiter_id,
             (e.is_borrowed_id and v_cccd_hash is not null and e.borrowed_holder_cccd_hash = v_cccd_hash)
        into v_resolved_worker_id, v_resolved_recruiter_id, v_matched_via_borrowed
        from public.direct_entries e
        left join public.worker_profiles wp on wp.worker_id = e.worker_id
       where e.entry_id = v_resolved_entry_id
         and e.deleted_at is null
         and e.voided_at is null;
      if v_match_tier is null then
        v_match_tier := 'AUTO_DETERMINISTIC';
      end if;
    elsif v_resolved_worker_id is not null then
      select e.entry_id, e.recruiter_id
        into v_resolved_entry_id, v_resolved_recruiter_id
        from public.direct_entries e
        join public.worker_profiles wp on wp.worker_id = e.worker_id
       where e.deleted_at is null
         and e.voided_at is null
         and e.loan_rejected_at is null
         and coalesce(wp.merged_into_worker_id, wp.worker_id) = v_resolved_worker_id
         and (v_proj_id is null or e.project_id = v_proj_id)
       order by (v_proj_id is not null and e.project_id = v_proj_id) desc, e.first_work_date desc, e.entry_id desc
       limit 1;
      if v_match_tier is null then
        v_match_tier := 'AUTO_DETERMINISTIC';
      end if;
    else
      v_match_tier := 'UNMATCHED';
      v_match_score := null;

      -- Priority 1a & 1b: CCCD hash (primary OR borrowed CCCD)
      if v_cccd_hash is not null and v_cccd_hash ~ '^[0-9a-f]{64}$' then
        with cccd_primary as (
          select coalesce(wp.merged_into_worker_id, wp.worker_id) as root_worker_id,
                 e.entry_id,
                 e.recruiter_id,
                 e.first_work_date
            from public.direct_entries e
            join public.worker_profiles wp on wp.worker_id = e.worker_id
           where e.deleted_at is null
             and e.voided_at is null
             and e.loan_rejected_at is null
             and (v_proj_id is null or e.project_id = v_proj_id)
             and wp.national_id_normalized is not null
             and pg_catalog.encode(
               pg_catalog.sha256(pg_catalog.convert_to(wp.national_id_normalized, 'UTF8')),
               'hex'
             ) = v_cccd_hash
        )
        select pg_catalog.count(distinct cp.root_worker_id)::integer,
               (pg_catalog.array_agg(cp.root_worker_id order by cp.first_work_date desc, cp.entry_id desc))[1],
               (pg_catalog.array_agg(cp.entry_id order by cp.first_work_date desc, cp.entry_id desc))[1],
               (pg_catalog.array_agg(cp.recruiter_id order by cp.first_work_date desc, cp.entry_id desc))[1]
          into v_cand_count, v_cand_worker_id, v_cand_entry_id, v_cand_recruiter_id
          from cccd_primary cp;

        if coalesce(v_cand_count, 0) = 1 then
          v_resolved_worker_id := v_cand_worker_id;
          v_resolved_entry_id := v_cand_entry_id;
          v_resolved_recruiter_id := v_cand_recruiter_id;
          v_matched_via_borrowed := false;
          v_match_tier := 'AUTO_DETERMINISTIC';
          v_match_score := 100.00;
        end if;

        if v_resolved_worker_id is null then
          with cccd_borrowed as (
            select coalesce(wp.merged_into_worker_id, wp.worker_id) as root_worker_id,
                   e.entry_id,
                   e.recruiter_id,
                   e.first_work_date
              from public.direct_entries e
              join public.worker_profiles wp on wp.worker_id = e.worker_id
             where e.deleted_at is null
               and e.voided_at is null
               and e.loan_rejected_at is null
               and (v_proj_id is null or e.project_id = v_proj_id)
               and e.is_borrowed_id = true
               and (
                 e.borrowed_holder_cccd_hash = v_cccd_hash
                 or (
                   e.borrowed_holder_cccd_normalized is not null
                   and public.direct_entry__internal_cccd_sha256(e.borrowed_holder_cccd_normalized) = v_cccd_hash
                 )
               )
          )
          select pg_catalog.count(distinct cb.root_worker_id)::integer,
                 (pg_catalog.array_agg(cb.root_worker_id order by cb.first_work_date desc, cb.entry_id desc))[1],
                 (pg_catalog.array_agg(cb.entry_id order by cb.first_work_date desc, cb.entry_id desc))[1],
                 (pg_catalog.array_agg(cb.recruiter_id order by cb.first_work_date desc, cb.entry_id desc))[1]
            into v_cand_count, v_cand_worker_id, v_cand_entry_id, v_cand_recruiter_id
            from cccd_borrowed cb;

          if coalesce(v_cand_count, 0) = 1 then
            v_resolved_worker_id := v_cand_worker_id;
            v_resolved_entry_id := v_cand_entry_id;
            v_resolved_recruiter_id := v_cand_recruiter_id;
            v_matched_via_borrowed := true;
            v_match_tier := 'AUTO_DETERMINISTIC';
            v_match_score := 99.00;
          end if;
        end if;
      end if;

      -- Priority 2: direct_entries.factory_employee_code OR factory_employee_code_history (in project)
      if v_resolved_worker_id is null
         and v_proj_id is not null
         and public.workday_payroll__internal_is_valid_factory_code(v_factory_code_raw) then
        with fcode_match as (
          select coalesce(wp.merged_into_worker_id, wp.worker_id) as root_worker_id,
                 e.entry_id,
                 e.recruiter_id,
                 e.first_work_date,
                 (pg_catalog.upper(pg_catalog.btrim(coalesce(e.factory_employee_code, ''))) = pg_catalog.upper(v_factory_code_raw)) as is_current_code
            from public.direct_entries e
            join public.worker_profiles wp on wp.worker_id = e.worker_id
           where e.deleted_at is null
             and e.voided_at is null
             and e.loan_rejected_at is null
             and e.project_id = v_proj_id
             and (
               (e.factory_employee_code is not null
                 and pg_catalog.upper(pg_catalog.btrim(e.factory_employee_code)) = pg_catalog.upper(v_factory_code_raw))
               or exists (
                 select 1
                   from pg_catalog.unnest(e.factory_employee_code_history) as h(old_code)
                  where pg_catalog.upper(pg_catalog.btrim(h.old_code)) = pg_catalog.upper(v_factory_code_raw)
               )
             )
        )
        select pg_catalog.count(distinct fm.root_worker_id)::integer,
               (pg_catalog.array_agg(fm.root_worker_id order by fm.is_current_code desc, fm.first_work_date desc, fm.entry_id desc))[1],
               (pg_catalog.array_agg(fm.entry_id order by fm.is_current_code desc, fm.first_work_date desc, fm.entry_id desc))[1],
               (pg_catalog.array_agg(fm.recruiter_id order by fm.is_current_code desc, fm.first_work_date desc, fm.entry_id desc))[1]
          into v_cand_count, v_cand_worker_id, v_cand_entry_id, v_cand_recruiter_id
          from fcode_match fm;

        if coalesce(v_cand_count, 0) = 1 then
          v_resolved_worker_id := v_cand_worker_id;
          v_resolved_entry_id := v_cand_entry_id;
          v_resolved_recruiter_id := v_cand_recruiter_id;
          v_matched_via_borrowed := false;
          v_match_tier := 'AUTO_DETERMINISTIC';
          v_match_score := 98.50;
        end if;
      end if;

      -- Priority 3a: employee_code (direct_entries.employee_code)
      if v_resolved_worker_id is null and coalesce(v_emp_code_raw, v_factory_code_raw) is not null then
        with emp_match as (
          select coalesce(wp.merged_into_worker_id, wp.worker_id) as root_worker_id,
                 e.entry_id,
                 e.recruiter_id,
                 e.first_work_date
            from public.direct_entries e
            join public.worker_profiles wp on wp.worker_id = e.worker_id
           where e.deleted_at is null
             and e.voided_at is null
             and e.loan_rejected_at is null
             and (v_proj_id is null or e.project_id = v_proj_id)
             and (
               (v_emp_code_raw is not null and pg_catalog.lower(pg_catalog.btrim(e.employee_code)) = pg_catalog.lower(v_emp_code_raw))
               or (v_factory_code_raw is not null and pg_catalog.lower(pg_catalog.btrim(e.employee_code)) = pg_catalog.lower(v_factory_code_raw))
             )
        )
        select pg_catalog.count(distinct em.root_worker_id)::integer,
               (pg_catalog.array_agg(em.root_worker_id order by em.first_work_date desc, em.entry_id desc))[1],
               (pg_catalog.array_agg(em.entry_id order by em.first_work_date desc, em.entry_id desc))[1],
               (pg_catalog.array_agg(em.recruiter_id order by em.first_work_date desc, em.entry_id desc))[1]
          into v_cand_count, v_cand_worker_id, v_cand_entry_id, v_cand_recruiter_id
          from emp_match em;

        if coalesce(v_cand_count, 0) = 1 then
          v_resolved_worker_id := v_cand_worker_id;
          v_resolved_entry_id := v_cand_entry_id;
          v_resolved_recruiter_id := v_cand_recruiter_id;
          v_matched_via_borrowed := false;
          v_match_tier := 'AUTO_DETERMINISTIC';
          v_match_score := 98.00;
        end if;
      end if;

      -- Priority 3b: worker_code / worker_code_aliases fallback
      if v_resolved_worker_id is null and coalesce(v_factory_code_raw, v_emp_code_raw) is not null then
        with wcode_match as (
          select coalesce(wp.merged_into_worker_id, wp.worker_id) as root_worker_id,
                 e.entry_id,
                 e.recruiter_id,
                 e.first_work_date
            from public.direct_entries e
            join public.worker_profiles wp on wp.worker_id = e.worker_id
           where e.deleted_at is null
             and e.voided_at is null
             and e.loan_rejected_at is null
             and (v_proj_id is null or e.project_id = v_proj_id)
             and (
               (v_factory_code_raw is not null and pg_catalog.lower(pg_catalog.btrim(wp.worker_code)) = pg_catalog.lower(v_factory_code_raw))
               or (v_emp_code_raw is not null and pg_catalog.lower(pg_catalog.btrim(wp.worker_code)) = pg_catalog.lower(v_emp_code_raw))
               or exists (
                 select 1
                   from public.worker_code_aliases wca
                  where wca.worker_id = wp.worker_id
                    and wca.is_active = true
                    and (
                      (v_factory_code_raw is not null and pg_catalog.lower(pg_catalog.btrim(wca.alias_code)) = pg_catalog.lower(v_factory_code_raw))
                      or (v_emp_code_raw is not null and pg_catalog.lower(pg_catalog.btrim(wca.alias_code)) = pg_catalog.lower(v_emp_code_raw))
                    )
               )
             )
        )
        select pg_catalog.count(distinct wm.root_worker_id)::integer,
               (pg_catalog.array_agg(wm.root_worker_id order by wm.first_work_date desc, wm.entry_id desc))[1],
               (pg_catalog.array_agg(wm.entry_id order by wm.first_work_date desc, wm.entry_id desc))[1],
               (pg_catalog.array_agg(wm.recruiter_id order by wm.first_work_date desc, wm.entry_id desc))[1]
          into v_cand_count, v_cand_worker_id, v_cand_entry_id, v_cand_recruiter_id
          from wcode_match wm;

        if coalesce(v_cand_count, 0) = 1 then
          v_resolved_worker_id := v_cand_worker_id;
          v_resolved_entry_id := v_cand_entry_id;
          v_resolved_recruiter_id := v_cand_recruiter_id;
          v_matched_via_borrowed := false;
          v_match_tier := 'AUTO_DETERMINISTIC';
          v_match_score := 95.00;
        end if;
      end if;

      -- Priority 4: Normalized name within project_id (+ join_date disambiguation)
      if v_resolved_worker_id is null and v_proj_id is not null and v_name_norm <> '' then
        with name_match as (
          select distinct on (coalesce(wp.merged_into_worker_id, wp.worker_id))
                 coalesce(wp.merged_into_worker_id, wp.worker_id) as root_worker_id,
                 e.entry_id,
                 e.recruiter_id,
                 e.first_work_date,
                 e.employee_code,
                 wp.worker_code,
                 wp.display_name as full_name,
                 (
                   public.workday_payroll__internal_normalize_key(wp.display_name) <> v_name_norm
                   and e.is_borrowed_id = true
                   and e.borrowed_holder_full_name is not null
                   and public.workday_payroll__internal_normalize_key(e.borrowed_holder_full_name) = v_name_norm
                 ) as via_borrowed
            from public.direct_entries e
            join public.worker_profiles wp on wp.worker_id = e.worker_id
           where e.deleted_at is null
             and e.voided_at is null
             and e.loan_rejected_at is null
             and e.project_id = v_proj_id
             and (
               public.workday_payroll__internal_normalize_key(wp.display_name) = v_name_norm
               or wp.display_name_norm = v_name_norm
               or (
                 e.is_borrowed_id = true
                 and e.borrowed_holder_full_name is not null
                 and public.workday_payroll__internal_normalize_key(e.borrowed_holder_full_name) = v_name_norm
               )
             )
           order by coalesce(wp.merged_into_worker_id, wp.worker_id), e.first_work_date desc, e.entry_id desc
        )
        select pg_catalog.count(*)::integer,
               (pg_catalog.array_agg(nm.root_worker_id order by nm.first_work_date desc, nm.entry_id desc))[1],
               (pg_catalog.array_agg(nm.entry_id order by nm.first_work_date desc, nm.entry_id desc))[1],
               (pg_catalog.array_agg(nm.recruiter_id order by nm.first_work_date desc, nm.entry_id desc))[1],
               (pg_catalog.array_agg(nm.via_borrowed order by nm.first_work_date desc, nm.entry_id desc))[1],
               coalesce(
                 pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object(
                     'worker_id', nm.root_worker_id,
                     'entry_id', nm.entry_id,
                     'worker_code', nm.worker_code,
                     'employee_code', nm.employee_code,
                     'full_name', nm.full_name,
                     'join_date', nm.first_work_date::text,
                     'recruiter_id', nm.recruiter_id
                   )
                   order by nm.first_work_date desc, nm.entry_id desc
                 ),
                 '[]'::jsonb
               )
          into v_cand_count, v_cand_worker_id, v_cand_entry_id, v_cand_recruiter_id, v_cand_borrowed, v_match_candidates
          from name_match nm;

        if coalesce(v_cand_count, 0) = 1 then
          v_resolved_worker_id := v_cand_worker_id;
          v_resolved_entry_id := v_cand_entry_id;
          v_resolved_recruiter_id := v_cand_recruiter_id;
          v_matched_via_borrowed := coalesce(v_cand_borrowed, false);
          v_match_tier := 'AUTO_DETERMINISTIC';
          v_match_score := 85.00;
        elsif coalesce(v_cand_count, 0) > 1 then
          v_has_dup_name := true;
          if v_join_date is not null then
            with jd_narrow as (
              select distinct on (coalesce(wp.merged_into_worker_id, wp.worker_id))
                     coalesce(wp.merged_into_worker_id, wp.worker_id) as root_worker_id,
                     e.entry_id,
                     e.recruiter_id,
                     e.first_work_date,
                     (
                       public.workday_payroll__internal_normalize_key(wp.display_name) <> v_name_norm
                       and e.is_borrowed_id = true
                       and e.borrowed_holder_full_name is not null
                       and public.workday_payroll__internal_normalize_key(e.borrowed_holder_full_name) = v_name_norm
                     ) as via_borrowed
                from public.direct_entries e
                join public.worker_profiles wp on wp.worker_id = e.worker_id
               where e.deleted_at is null
                 and e.voided_at is null
                 and e.loan_rejected_at is null
                 and e.project_id = v_proj_id
                 and e.first_work_date = v_join_date
                 and (
                   public.workday_payroll__internal_normalize_key(wp.display_name) = v_name_norm
                   or wp.display_name_norm = v_name_norm
                   or (
                     e.is_borrowed_id = true
                     and e.borrowed_holder_full_name is not null
                     and public.workday_payroll__internal_normalize_key(e.borrowed_holder_full_name) = v_name_norm
                   )
                 )
               order by coalesce(wp.merged_into_worker_id, wp.worker_id), e.entry_id desc
            )
            select pg_catalog.count(*)::integer,
                   (pg_catalog.array_agg(j.root_worker_id))[1],
                   (pg_catalog.array_agg(j.entry_id))[1],
                   (pg_catalog.array_agg(j.recruiter_id))[1],
                   (pg_catalog.array_agg(j.via_borrowed))[1]
              into v_cand_count, v_cand_worker_id, v_cand_entry_id, v_cand_recruiter_id, v_cand_borrowed
              from jd_narrow j;

            if coalesce(v_cand_count, 0) = 1 then
              v_resolved_worker_id := v_cand_worker_id;
              v_resolved_entry_id := v_cand_entry_id;
              v_resolved_recruiter_id := v_cand_recruiter_id;
              v_matched_via_borrowed := coalesce(v_cand_borrowed, false);
              v_has_dup_name := false;
              v_match_tier := 'AUTO_DETERMINISTIC';
              v_match_score := 90.00;
            else
              v_match_tier := 'AMBIGUOUS';
              v_match_score := 50.00;
            end if;
          else
            v_match_tier := 'AMBIGUOUS';
            v_match_score := 50.00;
          end if;
        end if;
      end if;
    end if;

    v_resolved_recruiter_user_id := null;
    if v_resolved_recruiter_id is not null then
      select l.app_user_id
        into v_resolved_recruiter_user_id
        from public.direct_entry_app_user_recruiter_links l
       where l.recruiter_id = v_resolved_recruiter_id
         and l.verified = true
         and l.is_current = true
       order by l.valid_from desc, l.link_id desc
       limit 1;
    else
      v_resolved_recruiter_user_id := coalesce(
        nullif(pg_catalog.btrim(coalesce(v_row->>'resolved_recruiter_user_id', '')), '')::uuid,
        v_bcc_user_id
      );
    end if;

    v_recruiter_mismatch := (
      v_resolved_recruiter_id is not null
      and v_bcc_recruiter_id is not null
      and v_resolved_recruiter_id <> v_bcc_recruiter_id
    );

    v_reg_day := (v_row->>'regular_day_100_h')::numeric(10, 2);
    v_reg_night := (v_row->>'regular_night_130_h')::numeric(10, 2);
    v_ot_day := (v_row->>'ot_day_150_h')::numeric(10, 2);
    v_ot_night_150 := (v_row->>'ot_night_150_h')::numeric(10, 2);
    v_ot_night_200 := (v_row->>'ot_night_200_h')::numeric(10, 2);
    v_sun_day := (v_row->>'sunday_day_200_h')::numeric(10, 2);
    v_sun_night := (v_row->>'sunday_night_270_h')::numeric(10, 2);
    v_hol_day := (v_row->>'holiday_day_300_h')::numeric(10, 2);
    v_hol_night := (v_row->>'holiday_night_390_h')::numeric(10, 2);
    v_night_allow := (v_row->>'night_allowance_30_h')::numeric(10, 2);
    v_paid_leave := (v_row->>'paid_leave_h')::numeric(10, 2);
    v_unpaid_leave := (v_row->>'unpaid_leave_h')::numeric(10, 2);
    v_absent := (v_row->>'absent_h')::numeric(10, 2);
    v_late_min := (v_row->>'late_minutes')::integer;
    v_early_min := (v_row->>'early_leave_minutes')::integer;
    v_meal_cnt := (v_row->>'meal_count')::numeric(8, 2);
    v_daily_breakdown := case
      when v_row ? 'daily_breakdown_json' and pg_catalog.jsonb_typeof(v_row->'daily_breakdown_json') <> 'null'
        then v_row->'daily_breakdown_json'
      else null
    end;

    v_total_hours := (v_row->>'total_hours')::numeric(10, 2);
    if v_total_hours is null
       and (
         v_reg_day is not null or v_reg_night is not null or v_ot_day is not null
         or v_ot_night_150 is not null or v_ot_night_200 is not null
         or v_sun_day is not null or v_sun_night is not null
         or v_hol_day is not null or v_hol_night is not null
       ) then
      v_total_hours := coalesce(v_reg_day, 0) + coalesce(v_reg_night, 0)
        + coalesce(v_ot_day, 0) + coalesce(v_ot_night_150, 0) + coalesce(v_ot_night_200, 0)
        + coalesce(v_sun_day, 0) + coalesce(v_sun_night, 0)
        + coalesce(v_hol_day, 0) + coalesce(v_hol_night, 0);
    end if;

    insert into public.payroll_import_rows (
      batch_id,
      period_id,
      sheet_name,
      row_index,
      company_raw,
      project_id,
      worker_name_raw,
      worker_name_norm,
      factory_worker_code_raw,
      employee_code_raw,
      extracted_cccd_hash,
      join_date,
      leave_date,
      recruiter_raw,
      resolved_recruiter_user_id,
      resolved_recruiter_id,
      bcc_recruiter_id,
      recruiter_mismatch,
      matched_via_borrowed_cccd,
      recruiter_pool_code,
      prev_month_workdays,
      hc_workdays,
      cn_workdays,
      holiday_workdays,
      total_workdays,
      total_hours,
      regular_day_100_h,
      regular_night_130_h,
      ot_day_150_h,
      ot_night_150_h,
      ot_night_200_h,
      sunday_day_200_h,
      sunday_night_270_h,
      holiday_day_300_h,
      holiday_night_390_h,
      night_allowance_30_h,
      paid_leave_h,
      unpaid_leave_h,
      absent_h,
      late_minutes,
      early_leave_minutes,
      meal_count,
      daily_breakdown_json,
      note_raw,
      resolved_worker_id,
      resolved_entry_id,
      match_tier,
      match_score,
      match_candidates_json,
      ai_match_candidates,
      has_duplicate_name_in_project,
      parse_issues,
      raw_row
    )
    values (
      v_batch.batch_id,
      v_period_id,
      coalesce(nullif(pg_catalog.btrim(coalesce(v_row->>'sheet_name', '')), ''), 'BCC'),
      (v_row->>'row_index')::integer,
      coalesce(v_row->>'company_raw', ''),
      v_proj_id,
      v_name_raw,
      v_name_norm,
      v_factory_code_raw,
      v_emp_code_raw,
      v_cccd_hash,
      v_join_date,
      v_leave_date,
      coalesce(v_row->>'recruiter_raw', ''),
      v_resolved_recruiter_user_id,
      v_resolved_recruiter_id,
      v_bcc_recruiter_id,
      v_recruiter_mismatch,
      v_matched_via_borrowed,
      v_pool_code,
      (v_row->>'prev_month_workdays')::numeric(10, 2),
      (v_row->>'hc_workdays')::numeric(10, 2),
      (v_row->>'cn_workdays')::numeric(10, 2),
      (v_row->>'holiday_workdays')::numeric(10, 2),
      (v_row->>'total_workdays')::numeric(10, 2),
      v_total_hours,
      v_reg_day,
      v_reg_night,
      v_ot_day,
      v_ot_night_150,
      v_ot_night_200,
      v_sun_day,
      v_sun_night,
      v_hol_day,
      v_hol_night,
      v_night_allow,
      v_paid_leave,
      v_unpaid_leave,
      v_absent,
      v_late_min,
      v_early_min,
      v_meal_cnt,
      v_daily_breakdown,
      nullif(pg_catalog.btrim(coalesce(v_row->>'note_raw', '')), ''),
      v_resolved_worker_id,
      v_resolved_entry_id,
      v_match_tier,
      v_match_score,
      coalesce(v_match_candidates, '[]'::jsonb),
      coalesce(v_row->'ai_match_candidates', '[]'::jsonb),
      v_has_dup_name,
      coalesce(v_row->'parse_issues', '[]'::jsonb),
      coalesce(v_row->'raw_row', '{}'::jsonb)
    )
    returning row_id into v_row_id;

    if pg_catalog.jsonb_typeof(v_row->'metrics') = 'array' and pg_catalog.jsonb_array_length(v_row->'metrics') > 0 then
      for v_metric in select value from pg_catalog.jsonb_array_elements(v_row->'metrics')
      loop
        v_m_code := pg_catalog.upper(pg_catalog.btrim(v_metric->>'metric_code'));
        v_m_val := (v_metric->>'numeric_value')::numeric(12, 4);
        v_m_unit := coalesce(nullif(pg_catalog.btrim(v_metric->>'unit'), ''), 'hours');
        v_m_col := coalesce(nullif(pg_catalog.btrim(v_metric->>'source_column'), ''), 'BCC');
        insert into public.payroll_import_row_metrics (
          row_id, metric_code, business_month, numeric_value, unit, source_column
        )
        values (
          v_row_id,
          v_m_code,
          coalesce(
            nullif(pg_catalog.btrim(coalesce(v_metric->>'business_month', '')), ''),
            case when v_m_code = 'PREV_MONTH_WORKDAYS' then v_prev_month else v_bmonth end
          ),
          v_m_val,
          v_m_unit,
          v_m_col
        )
        on conflict (row_id, metric_code, business_month) do update
           set numeric_value = excluded.numeric_value;
      end loop;
    else
      insert into public.payroll_import_row_metrics (
        row_id, metric_code, business_month, numeric_value, unit, source_column
      )
      select
        v_row_id,
        m.mc,
        case when m.mc = 'PREV_MONTH_WORKDAYS' then v_prev_month else v_bmonth end,
        m.mv,
        m.mu,
        m.mcol
      from (
        values
          ('PREV_MONTH_WORKDAYS', (v_row->>'prev_month_workdays')::numeric(12, 4), 'days', 'F'),
          ('HC_WORKDAYS', (v_row->>'hc_workdays')::numeric(12, 4), 'days', 'G'),
          ('CN_WORKDAYS', (v_row->>'cn_workdays')::numeric(12, 4), 'days', 'H'),
          ('HOLIDAY_WORKDAYS', (v_row->>'holiday_workdays')::numeric(12, 4), 'days', 'I'),
          ('TOTAL_WORKDAYS', (v_row->>'total_workdays')::numeric(12, 4), 'days', 'J'),
          ('TOTAL_HOURS', v_total_hours::numeric(12, 4), 'hours', 'K')
      ) as m(mc, mv, mu, mcol)
      where m.mv is not null
      on conflict (row_id, metric_code, business_month) do update
         set numeric_value = excluded.numeric_value;
    end if;
  end loop;

  v_summary := public.workday_payroll__internal_recompute_batch_state(v_batch.batch_id);

  -- Wave 4: fill-NULL-only auto-backfill of direct_entries.factory_employee_code
  -- for unambiguously matched rows (never overwrites existing code, skips internal hrp-/NLD- codes)
  perform pg_catalog.set_config('app.workday_payroll_factory_code_sync', 'true', true);

  with safe_candidates as (
    select r.resolved_entry_id as entry_id,
           pg_catalog.min(pg_catalog.btrim(r.factory_worker_code_raw)) as factory_code,
           pg_catalog.count(distinct pg_catalog.upper(pg_catalog.btrim(r.factory_worker_code_raw))) as distinct_code_count
      from public.payroll_import_rows r
     where r.batch_id = v_batch.batch_id
       and not r.is_stale
       and r.resolved_entry_id is not null
       and not r.has_duplicate_name_in_project
       and r.match_tier = 'AUTO_DETERMINISTIC'
       and public.workday_payroll__internal_is_valid_factory_code(r.factory_worker_code_raw)
     group by r.resolved_entry_id
    having pg_catalog.count(distinct pg_catalog.upper(pg_catalog.btrim(r.factory_worker_code_raw))) = 1
  ),
  unique_codes as (
    select sc.entry_id, sc.factory_code
      from safe_candidates sc
      join public.direct_entries e on e.entry_id = sc.entry_id
     where e.deleted_at is null
       and e.voided_at is null
       and e.factory_employee_code is null
       and (v_scope_project_id is null or e.project_id = v_scope_project_id)
       and not exists (
         select 1
           from safe_candidates sc2
           join public.direct_entries e2 on e2.entry_id = sc2.entry_id
          where sc2.entry_id <> sc.entry_id
            and e2.project_id = e.project_id
            and pg_catalog.upper(pg_catalog.btrim(sc2.factory_code)) = pg_catalog.upper(pg_catalog.btrim(sc.factory_code))
       )
  ),
  updated_entries as (
    update public.direct_entries e
       set factory_employee_code = uc.factory_code,
           factory_employee_code_updated_at = v_now
      from unique_codes uc
     where e.entry_id = uc.entry_id
       and e.factory_employee_code is null
    returning e.entry_id
  )
  select pg_catalog.count(*)::integer
    into v_auto_backfilled
    from updated_entries;

  perform pg_catalog.set_config('app.workday_payroll_factory_code_sync', '', true);

  v_summary := v_summary || pg_catalog.jsonb_build_object(
    'auto_backfilled_factory_codes_count', coalesce(v_auto_backfilled, 0)
  );

  update public.payroll_import_batches
     set summary_json = coalesce(summary_json, '{}'::jsonb) || pg_catalog.jsonb_build_object(
           'auto_backfilled_factory_codes_count', coalesce(v_auto_backfilled, 0)
         ),
         updated_at = v_now
   where batch_id = v_batch.batch_id;

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = v_batch.batch_id;

  return pg_catalog.jsonb_build_object(
    'batch', public.workday_payroll__internal_batch_json(v_batch),
    'matching_summary', v_summary
  );
end;
$function$;

revoke all on function public.workday_payroll_create_bcc_batch_v2(
  text, uuid, uuid, uuid, text, uuid, text, text, text, bigint, text, text, text, jsonb, jsonb
) from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_create_bcc_batch_v2(
  text, uuid, uuid, uuid, text, uuid, text, text, text, bigint, text, text, text, jsonb, jsonb
) to service_role;

-- 3.3 Expose factory_employee_code & factory_employee_code_history in unified ledger frame v2
create or replace function public.workday_payroll_get_unified_ledger_frame_v2(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_pay_period_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_pp public.project_pay_periods%rowtype;
  v_period public.workday_recon_periods%rowtype;
  v_project public.direct_entry_projects%rowtype;
  v_wd_batch public.payroll_import_batches%rowtype;
  v_has_wd_batch boolean := false;
  v_latest_monthly_id uuid := null;
  v_latest_monthly_status text := null;
  v_subperiods jsonb := '[]'::jsonb;
  v_rows jsonb := '[]'::jsonb;
  v_vendor_ded_summary jsonb := '[]'::jsonb;
  v_totals jsonb := '{}'::jsonb;
begin
  if p_project_pay_period_id is null then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select pp.*
    into v_pp
    from public.project_pay_periods pp
   where pp.project_pay_period_id = p_project_pay_period_id;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'PROJECT_PAY_PERIOD_NOT_FOUND' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_pp.project_id
  );

  select p.* into v_period from public.workday_recon_periods p where p.period_id = v_pp.period_id;
  select prj.* into v_project from public.direct_entry_projects prj where prj.project_id = v_pp.project_id;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'subperiod_id', sp.subperiod_id,
        'week_index', sp.week_index,
        'label', sp.label,
        'start_date', sp.start_date::text,
        'end_date', sp.end_date::text,
        'status', sp.status
      )
      order by sp.week_index asc
    ),
    '[]'::jsonb
  )
    into v_subperiods
    from public.project_pay_subperiods sp
   where sp.project_pay_period_id = v_pp.project_pay_period_id;

  select b.*
    into v_wd_batch
    from public.payroll_import_batches b
   where not b.is_stale
     and b.status <> 'REJECTED'
     and (
       b.project_pay_period_id = v_pp.project_pay_period_id
       or (
         b.period_id = v_pp.period_id
         and (
           b.scope_project_id = v_pp.project_id
           or (
             b.scope_project_id is null
             and exists (
               select 1
                 from public.payroll_import_rows r0
                where r0.batch_id = b.batch_id
                  and r0.project_id = v_pp.project_id
                  and not r0.is_stale
             )
           )
         )
       )
     )
   order by
     (b.project_pay_period_id = v_pp.project_pay_period_id) desc,
     (b.status = 'PUBLISHED') desc,
     (b.workday_finalized_at is not null) desc,
     b.revision desc
   limit 1;

  v_has_wd_batch := found;

  select pb.payslip_batch_id, pb.status
    into v_latest_monthly_id, v_latest_monthly_status
    from public.project_payroll_payslip_batches pb
   where pb.project_id = v_pp.project_id
     and pb.batch_kind = 'MONTHLY'
     and not pb.is_stale
     and pb.status <> 'REJECTED'
     and (
       pb.project_pay_period_id = v_pp.project_pay_period_id
       or (pb.project_pay_period_id is null and pb.period_id = v_pp.period_id)
     )
   order by (pb.project_pay_period_id = v_pp.project_pay_period_id) desc, pb.revision desc
   limit 1;

  with bcc_rows as (
    select coalesce(wp.merged_into_worker_id, pr.resolved_worker_id) as worker_id,
           (pg_catalog.array_agg(pr.row_id order by pr.row_index asc))[1] as source_workday_row_id,
           (pg_catalog.array_agg(pr.resolved_entry_id order by pr.row_index asc) filter (where pr.resolved_entry_id is not null))[1] as bcc_entry_id,
           pg_catalog.min(pr.row_index) as first_row_index,
           coalesce(pg_catalog.sum(pr.total_workdays), 0)::numeric(10, 2) as total_workdays,
           coalesce(pg_catalog.sum(pr.hc_workdays), 0)::numeric(10, 2) as hc_workdays,
           coalesce(pg_catalog.sum(pr.cn_workdays), 0)::numeric(10, 2) as cn_workdays,
           coalesce(pg_catalog.sum(pr.holiday_workdays), 0)::numeric(10, 2) as holiday_workdays,
           coalesce(pg_catalog.sum(pr.prev_month_workdays), 0)::numeric(10, 2) as prev_month_workdays,
           coalesce(pg_catalog.sum(pr.total_hours), 0)::numeric(10, 2) as total_hours,
           pg_catalog.jsonb_build_object(
             'regular_day_100_h', coalesce(pg_catalog.sum(pr.regular_day_100_h), 0)::numeric(10, 2),
             'regular_night_130_h', coalesce(pg_catalog.sum(pr.regular_night_130_h), 0)::numeric(10, 2),
             'ot_day_150_h', coalesce(pg_catalog.sum(pr.ot_day_150_h), 0)::numeric(10, 2),
             'ot_night_150_h', coalesce(pg_catalog.sum(pr.ot_night_150_h), 0)::numeric(10, 2),
             'ot_night_200_h', coalesce(pg_catalog.sum(pr.ot_night_200_h), 0)::numeric(10, 2),
             'sunday_day_200_h', coalesce(pg_catalog.sum(pr.sunday_day_200_h), 0)::numeric(10, 2),
             'sunday_night_270_h', coalesce(pg_catalog.sum(pr.sunday_night_270_h), 0)::numeric(10, 2),
             'holiday_day_300_h', coalesce(pg_catalog.sum(pr.holiday_day_300_h), 0)::numeric(10, 2),
             'holiday_night_390_h', coalesce(pg_catalog.sum(pr.holiday_night_390_h), 0)::numeric(10, 2),
             'night_allowance_30_h', coalesce(pg_catalog.sum(pr.night_allowance_30_h), 0)::numeric(10, 2),
             'paid_leave_h', coalesce(pg_catalog.sum(pr.paid_leave_h), 0)::numeric(10, 2),
             'unpaid_leave_h', coalesce(pg_catalog.sum(pr.unpaid_leave_h), 0)::numeric(10, 2),
             'absent_h', coalesce(pg_catalog.sum(pr.absent_h), 0)::numeric(10, 2),
             'late_minutes', coalesce(pg_catalog.sum(pr.late_minutes), 0)::integer,
             'early_leave_minutes', coalesce(pg_catalog.sum(pr.early_leave_minutes), 0)::integer,
             'meal_count', coalesce(pg_catalog.sum(pr.meal_count), 0)::numeric(8, 2)
           ) as bcc_shift_hours,
           (pg_catalog.array_agg(wc.confirmation_state order by pr.row_index asc))[1] as confirmation_state
      from public.payroll_import_rows pr
      left join public.worker_profiles wp on wp.worker_id = pr.resolved_worker_id
      left join public.worker_workday_confirmations wc on wc.row_id = pr.row_id
     where v_has_wd_batch
       and pr.batch_id = v_wd_batch.batch_id
       and pr.project_id = v_pp.project_id
       and not pr.is_stale
       and pr.resolved_worker_id is not null
       and pr.match_tier in ('AUTO_DETERMINISTIC', 'CONFIRMED_MANUAL')
     group by coalesce(wp.merged_into_worker_id, pr.resolved_worker_id)
  ),
  adv as (
    select * from public.workday_payroll__internal_period_worker_advances_v2(v_pp.project_pay_period_id)
  ),
  wk as (
    select * from public.workday_payroll__internal_period_weekly_payouts(v_pp.project_pay_period_id)
  ),
  prev_neg as (
    select coalesce(wp.merged_into_worker_id, nc.resolved_worker_id) as worker_id,
           coalesce(pg_catalog.sum(nc.amount_vnd), 0)::numeric(14, 0) as prev_negative_carryover_vnd,
           coalesce(pg_catalog.jsonb_agg(nc.carryover_id order by nc.source_period_month asc, nc.carryover_id asc), '[]'::jsonb) as carryover_ids
      from public.project_payroll_negative_carryovers nc
      join public.project_payroll_payslip_rows sr on sr.payslip_row_id = nc.source_payslip_row_id
      join public.project_payroll_payslip_batches sb on sb.payslip_batch_id = nc.source_payslip_batch_id
      left join public.worker_profiles wp on wp.worker_id = nc.resolved_worker_id
     where nc.project_id = v_pp.project_id
       and nc.disposition = 'CARRYOVER_NEXT_PERIOD'
       and nc.source_period_month < v_pp.period_month
       and not sr.is_stale
       and not sb.is_stale
       and sb.status <> 'REJECTED'
     group by coalesce(wp.merged_into_worker_id, nc.resolved_worker_id)
  ),
  ded as (
    select coalesce(wp.merged_into_worker_id, d.resolved_worker_id, e.worker_id) as worker_id,
           coalesce(
             pg_catalog.sum(d.amount_vnd) filter (
               where d.routing_target = 'WORKER_PAYSLIP_HRP'
                 and d.item_type in ('UNIFORM', 'IC_CARD', 'LOCKER_KEY', 'OTHER')
             ),
             0
           )::numeric(14, 0) as uniform_gear_deduction_vnd,
           coalesce(
             pg_catalog.sum(d.amount_vnd) filter (
               where d.routing_target = 'WORKER_PAYSLIP_HRP'
                 and d.item_type in ('UNDER_3_DAYS_PENALTY', 'LATE_EARLY')
             ),
             0
           )::numeric(14, 0) as late_penalty_deduction_vnd,
           coalesce(
             pg_catalog.sum(d.amount_vnd) filter (
               where d.routing_target = 'VENDOR_SETTLEMENT_DEDUCTION'
             ),
             0
           )::numeric(14, 0) as vendor_routed_deduction_vnd
      from public.project_payroll_deduction_items d
      join public.direct_entries e on e.entry_id = d.worker_entry_id
      left join public.worker_profiles wp on wp.worker_id = coalesce(d.resolved_worker_id, e.worker_id)
     where d.project_pay_period_id = v_pp.project_pay_period_id
       and d.deleted_at is null
     group by coalesce(wp.merged_into_worker_id, d.resolved_worker_id, e.worker_id)
  ),
  active_entries as (
    select distinct on (coalesce(wp.merged_into_worker_id, e.worker_id))
           coalesce(wp.merged_into_worker_id, e.worker_id) as worker_id,
           e.entry_id,
           e.employee_code,
           e.factory_employee_code,
           e.factory_employee_code_history,
           e.recruiter_id,
           e.first_work_date,
           e.worker_details,
           st.status as emp_status,
           st.leave_date
      from public.direct_entries e
      join public.direct_entry_submissions s on s.submission_id = e.submission_id and s.state = 'SUBMITTED'
      join public.worker_profiles wp on wp.worker_id = e.worker_id
      left join lateral (
        select ev.status, ev.leave_date
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
         order by ev.version desc
         limit 1
      ) st on true
     where e.project_id = v_pp.project_id
       and e.deleted_at is null
       and e.voided_at is null
       and e.worker_id is not null
       and e.first_work_date <= v_pp.cycle_end_date
       and (
         e.labor_type = v_pp.labor_track
         or coalesce(wp.merged_into_worker_id, e.worker_id) in (
           select worker_id from bcc_rows
           union select worker_id from adv
           union select worker_id from wk
           union select worker_id from prev_neg
           union select worker_id from ded
         )
       )
       and (
         coalesce(st.status, 'ON') <> 'OFF'
         or (st.leave_date is not null and st.leave_date >= v_pp.cycle_start_date)
         or coalesce(wp.merged_into_worker_id, e.worker_id) in (
           select worker_id from bcc_rows
           union select worker_id from adv
           union select worker_id from wk
           union select worker_id from prev_neg
           union select worker_id from ded
         )
       )
     order by coalesce(wp.merged_into_worker_id, e.worker_id),
              (e.labor_type = v_pp.labor_track) desc,
              e.first_work_date desc,
              e.entry_id desc
  ),
  worker_universe as (
    select worker_id from bcc_rows
    union select worker_id from adv
    union select worker_id from wk
    union select worker_id from prev_neg
    union select worker_id from ded
    union select worker_id from active_entries
  ),
  assembled as (
    select pg_catalog.row_number() over (
             order by coalesce(b.first_row_index, 999999) asc,
                      coalesce(prov.provider_type, 'hrp') asc,
                      wp.worker_code asc
           )::integer as row_index,
           wu.worker_id,
           ent.entry_id as worker_entry_id,
           b.source_workday_row_id,
           wp.worker_code,
           ent.employee_code,
           ent.factory_employee_code,
           coalesce(ent.factory_employee_code_history, '{}'::text[]) as factory_employee_code_history,
           coalesce(wp.display_name, public.salary_advance__internal_worker_display_name(ent.worker_details)) as full_name,
           ent.recruiter_id,
           coalesce(rec.display_name, 'Chưa cập nhật') as recruiter_name,
           coalesce(prov.provider_type, 'hrp') as provider_type,
           prov.vendor_id,
           prov.vendor_name,
           ent.first_work_date as hire_date,
           ent.leave_date,
           coalesce(ent.emp_status, 'ON') as employment_status,
           pay_info.account_number as bank_account_number,
           pay_info.bank_name,
           pay_info.account_holder_name as bank_account_holder_name,
           (pay_info.account_number is not null and pay_info.bank_name is not null) as has_valid_bank,
           b.total_workdays as bcc_total_workdays,
           b.total_hours as bcc_total_hours,
           b.hc_workdays as bcc_hc_workdays,
           b.cn_workdays as bcc_cn_workdays,
           b.holiday_workdays as bcc_holiday_workdays,
           b.prev_month_workdays as bcc_prev_month_workdays,
           b.bcc_shift_hours,
           b.confirmation_state as bcc_confirmation_state,
           coalesce(adv.total_approved_vnd, 0)::numeric(14, 0) as system_advance_deduction_vnd,
           coalesce(adv.disbursed_vnd, 0)::numeric(14, 0) as system_advance_disbursed_vnd,
           coalesce(adv.approved_unpaid_vnd, 0)::numeric(14, 0) as system_advance_approved_unpaid_vnd,
           coalesce(adv.approved_count, 0)::integer as approved_advance_count,
           coalesce(adv.advances_json, '[]'::jsonb) as advances,
           coalesce(wk.weekly_paid_w1_vnd, 0)::numeric(14, 0) as weekly_paid_w1_vnd,
           coalesce(wk.weekly_paid_w2_vnd, 0)::numeric(14, 0) as weekly_paid_w2_vnd,
           coalesce(wk.weekly_paid_w3_vnd, 0)::numeric(14, 0) as weekly_paid_w3_vnd,
           coalesce(wk.weekly_paid_w4_vnd, 0)::numeric(14, 0) as weekly_paid_w4_vnd,
           coalesce(wk.weekly_paid_w5_vnd, 0)::numeric(14, 0) as weekly_paid_w5_vnd,
           coalesce(wk.system_weekly_paid_total_vnd, 0)::numeric(14, 0) as system_weekly_paid_total_vnd,
           coalesce(wk.weekly_published_unpaid_vnd, 0)::numeric(14, 0) as weekly_published_unpaid_vnd,
           coalesce(wk.weekly_paid_hours, 0)::numeric(10, 2) as weekly_paid_hours,
           case
             when coalesce(wk.weekly_paid_hours, 0) > 0 and b.total_hours is not null
               then pg_catalog.round(wk.weekly_paid_hours - b.total_hours, 2)::numeric(10, 2)
             else null
           end as weekly_vs_bcc_diff_hours,
           (
             coalesce(wk.weekly_paid_hours, 0) > 0
             and b.total_hours is not null
             and wk.weekly_paid_hours > b.total_hours
           ) as overpaid_weekly_warning,
           coalesce(pn.prev_negative_carryover_vnd, 0)::numeric(14, 0) as prev_negative_carryover_vnd,
           coalesce(pn.carryover_ids, '[]'::jsonb) as prev_negative_carryover_ids,
           case
             when coalesce(prov.provider_type, 'hrp') = 'hrp'
               then coalesce(d.uniform_gear_deduction_vnd, 0)::numeric(14, 0)
             else 0::numeric(14, 0)
           end as uniform_gear_deduction_vnd,
           case
             when coalesce(prov.provider_type, 'hrp') = 'hrp'
               then coalesce(d.late_penalty_deduction_vnd, 0)::numeric(14, 0)
             else 0::numeric(14, 0)
           end as late_penalty_deduction_vnd,
           coalesce(d.vendor_routed_deduction_vnd, 0)::numeric(14, 0) as vendor_routed_deduction_vnd
      from worker_universe wu
      join public.worker_profiles wp on wp.worker_id = wu.worker_id
      left join bcc_rows b on b.worker_id = wu.worker_id
      left join adv on adv.worker_id = wu.worker_id
      left join wk on wk.worker_id = wu.worker_id
      left join prev_neg pn on pn.worker_id = wu.worker_id
      left join ded d on d.worker_id = wu.worker_id
      left join lateral (
        select e.entry_id,
               e.employee_code,
               e.factory_employee_code,
               e.factory_employee_code_history,
               e.recruiter_id,
               e.first_work_date,
               e.worker_details,
               st.status as emp_status,
               st.leave_date
          from public.direct_entries e
          join public.worker_profiles wp2 on wp2.worker_id = e.worker_id
          left join lateral (
            select ev.status, ev.leave_date
              from public.direct_entry_employment_status_events ev
             where ev.entry_id = e.entry_id
             order by ev.version desc
             limit 1
          ) st on true
         where e.project_id = v_pp.project_id
           and e.deleted_at is null
           and e.voided_at is null
           and coalesce(wp2.merged_into_worker_id, wp2.worker_id) = wu.worker_id
         order by (e.entry_id is not distinct from b.bcc_entry_id) desc,
                  (e.labor_type = v_pp.labor_track) desc,
                  e.first_work_date desc,
                  e.entry_id desc
         limit 1
      ) ent on true
      left join public.recruiters rec on rec.recruiter_id = ent.recruiter_id
      left join lateral public.workday_payroll__internal_resolve_entry_provider(ent.entry_id) prov on true
      left join lateral (
        select nullif(pg_catalog.btrim(pay.account_number), '') as account_number,
               nullif(
                 pg_catalog.btrim(
                   coalesce(
                     nullif(pg_catalog.btrim(pay.bank_name), ''),
                     bnk.display_name,
                     public.direct_entry_vietqr_bank_display_name(pay.bank_id),
                     pay.bank_id
                   )
                 ),
                 ''
               ) as bank_name,
               nullif(pg_catalog.btrim(pay.account_holder_name), '') as account_holder_name
          from public.direct_entry_payments pay
          left join public.direct_entry_banks bnk on bnk.bank_id = pay.bank_id
         where pay.entry_id = ent.entry_id
           and pay.state = 'provided'
         limit 1
      ) pay_info on true
  )
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'row_index', a.row_index,
               'worker_id', a.worker_id,
               'worker_entry_id', a.worker_entry_id,
               'source_workday_row_id', a.source_workday_row_id,
               'worker_code', a.worker_code,
               'employee_code', a.employee_code,
               'full_name', a.full_name,
               'recruiter_id', a.recruiter_id,
               'recruiter_name', a.recruiter_name,
               'provider_type', a.provider_type,
               'vendor_id', a.vendor_id,
               'vendor_name', a.vendor_name,
               'hire_date', case when a.hire_date is not null then a.hire_date::text else null end,
               'leave_date', case when a.leave_date is not null then a.leave_date::text else null end,
               'employment_status', a.employment_status,
               'bank_account_number', a.bank_account_number,
               'bank_name', a.bank_name,
               'bank_account_holder_name', a.bank_account_holder_name,
               'has_valid_bank', a.has_valid_bank,
               'bcc_total_workdays', a.bcc_total_workdays,
               'bcc_total_hours', a.bcc_total_hours,
               'bcc_hc_workdays', a.bcc_hc_workdays,
               'bcc_cn_workdays', a.bcc_cn_workdays,
               'bcc_holiday_workdays', a.bcc_holiday_workdays,
               'bcc_prev_month_workdays', a.bcc_prev_month_workdays,
               'bcc_shift_hours', a.bcc_shift_hours,
               'bcc_confirmation_state', a.bcc_confirmation_state,
               'system_advance_deduction_vnd', a.system_advance_deduction_vnd::text,
               'system_advance_disbursed_vnd', a.system_advance_disbursed_vnd::text,
               'system_advance_approved_unpaid_vnd', a.system_advance_approved_unpaid_vnd::text,
               'approved_advance_count', a.approved_advance_count,
               'advances', a.advances
             ) || pg_catalog.jsonb_build_object(
               'factory_employee_code', a.factory_employee_code,
               'factory_employee_code_history', pg_catalog.to_jsonb(a.factory_employee_code_history),
               'weekly_paid_w1_vnd', a.weekly_paid_w1_vnd::text,
               'weekly_paid_w2_vnd', a.weekly_paid_w2_vnd::text,
               'weekly_paid_w3_vnd', a.weekly_paid_w3_vnd::text,
               'weekly_paid_w4_vnd', a.weekly_paid_w4_vnd::text,
               'weekly_paid_w5_vnd', a.weekly_paid_w5_vnd::text,
               'system_weekly_paid_total_vnd', a.system_weekly_paid_total_vnd::text,
               'weekly_published_unpaid_vnd', a.weekly_published_unpaid_vnd::text,
               'weekly_paid_hours', a.weekly_paid_hours,
               'weekly_vs_bcc_diff_hours', a.weekly_vs_bcc_diff_hours,
               'overpaid_weekly_warning', a.overpaid_weekly_warning,
               'prev_negative_carryover_vnd', a.prev_negative_carryover_vnd::text,
               'prev_negative_carryover_ids', a.prev_negative_carryover_ids,
               'uniform_gear_deduction_vnd', a.uniform_gear_deduction_vnd::text,
               'late_penalty_deduction_vnd', a.late_penalty_deduction_vnd::text,
               'vendor_routed_deduction_vnd', a.vendor_routed_deduction_vnd::text
             )
             order by a.row_index asc
           ),
           '[]'::jsonb
         ),
         pg_catalog.jsonb_build_object(
           'total_rows', pg_catalog.count(*)::integer,
           'hrp_count', pg_catalog.count(*) filter (where a.provider_type = 'hrp')::integer,
           'vendor_count', pg_catalog.count(*) filter (where a.provider_type = 'vendor')::integer,
           'overpaid_weekly_count', pg_catalog.count(*) filter (where a.overpaid_weekly_warning)::integer,
           'missing_bank_count', pg_catalog.count(*) filter (where a.provider_type = 'hrp' and not a.has_valid_bank)::integer,
           'sum_advance_vnd', coalesce(pg_catalog.sum(a.system_advance_deduction_vnd), 0)::text,
           'sum_weekly_paid_vnd', coalesce(pg_catalog.sum(a.system_weekly_paid_total_vnd), 0)::text,
           'sum_prev_negative_carryover_vnd', coalesce(pg_catalog.sum(a.prev_negative_carryover_vnd), 0)::text,
           'sum_hrp_uniform_gear_vnd', coalesce(pg_catalog.sum(a.uniform_gear_deduction_vnd), 0)::text,
           'sum_hrp_late_penalty_vnd', coalesce(pg_catalog.sum(a.late_penalty_deduction_vnd), 0)::text,
           'sum_vendor_routed_deduction_vnd', coalesce(pg_catalog.sum(a.vendor_routed_deduction_vnd), 0)::text
         )
    into v_rows, v_totals
    from assembled a;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'vendor_id', vd.vendor_id,
        'vendor_name', vd.vendor_name,
        'item_count', vd.item_count,
        'total_amount_vnd', vd.total_amount_vnd::text
      )
      order by vd.total_amount_vnd desc, vd.vendor_name asc
    ),
    '[]'::jsonb
  )
    into v_vendor_ded_summary
    from (
      select coalesce(d.vendor_id_snapshot, '') as vendor_id,
             coalesce(d.vendor_name_snapshot, v.display_name, 'Vendor') as vendor_name,
             pg_catalog.count(*)::integer as item_count,
             coalesce(pg_catalog.sum(d.amount_vnd), 0)::numeric(14, 0) as total_amount_vnd
        from public.project_payroll_deduction_items d
        left join public.vendors v on v.vendor_id = d.vendor_id_snapshot
       where d.project_pay_period_id = v_pp.project_pay_period_id
         and d.deleted_at is null
         and d.routing_target = 'VENDOR_SETTLEMENT_DEDUCTION'
       group by coalesce(d.vendor_id_snapshot, ''), coalesce(d.vendor_name_snapshot, v.display_name, 'Vendor')
    ) vd;

  return pg_catalog.jsonb_build_object(
    'project_pay_period', pg_catalog.jsonb_build_object(
      'project_pay_period_id', v_pp.project_pay_period_id,
      'period_id', v_pp.period_id,
      'project_id', v_pp.project_id,
      'project_name', v_project.display_name,
      'labor_track', v_pp.labor_track,
      'period_month', v_pp.period_month,
      'cycle_start_date', v_pp.cycle_start_date::text,
      'cycle_end_date', v_pp.cycle_end_date::text,
      'status', v_pp.status
    ),
    'period', pg_catalog.jsonb_build_object(
      'period_id', v_period.period_id,
      'period_code', v_period.period_code,
      'label', v_period.label,
      'default_start_date', v_period.default_start_date::text,
      'default_end_date', v_period.default_end_date::text,
      'status', v_period.status
    ),
    'subperiods', v_subperiods,
    'source_workday_batch_id', case when v_has_wd_batch then v_wd_batch.batch_id else null end,
    'latest_monthly_payslip_batch_id', v_latest_monthly_id,
    'latest_monthly_payslip_status', v_latest_monthly_status,
    'rows', v_rows,
    'vendor_deductions_summary', v_vendor_ded_summary,
    'totals', v_totals
  );
end;
$function$;

revoke all on function public.workday_payroll_get_unified_ledger_frame_v2(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_get_unified_ledger_frame_v2(text, uuid, uuid)
  to service_role;

-- =============================================================================
-- SECTION 4: Item 1 RPC — workday_payroll_backfill_factory_codes_v1
-- =============================================================================

create or replace function public.workday_payroll_backfill_factory_codes_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_batch_id uuid,
  p_items jsonb default null,
  p_overwrite_existing boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_batch public.payroll_import_batches%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_item jsonb;
  v_row public.payroll_import_rows%rowtype;
  v_entry public.direct_entries%rowtype;
  v_row_id uuid;
  v_entry_id uuid;
  v_new_code text;
  v_old_code text;
  v_allow_item_overwrite boolean;
  v_new_history text[];
  v_filled integer := 0;
  v_overwritten integer := 0;
  v_unchanged integer := 0;
  v_skipped_existing integer := 0;
  v_skipped_invalid integer := 0;
  v_skipped_ambiguous integer := 0;
  v_results jsonb := '[]'::jsonb;
begin
  if p_batch_id is null then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;
  if p_items is not null and pg_catalog.jsonb_typeof(p_items) <> 'array' then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'WORKDAY_BATCH_NOT_FOUND' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_reconciler(
    p_auth_subject, p_app_user_id, v_batch.scope_project_id
  );
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  perform pg_catalog.set_config('app.workday_payroll_factory_code_sync', 'true', true);

  if p_items is not null then
    for v_item in select value from pg_catalog.jsonb_array_elements(p_items)
    loop
      v_row_id := nullif(pg_catalog.btrim(coalesce(v_item->>'row_id', '')), '')::uuid;
      v_entry_id := nullif(pg_catalog.btrim(coalesce(v_item->>'entry_id', '')), '')::uuid;
      v_allow_item_overwrite := coalesce(p_overwrite_existing, false)
        and coalesce((v_item->>'overwrite')::boolean, true);

      if v_row_id is not null then
        select r.*
          into v_row
          from public.payroll_import_rows r
         where r.batch_id = p_batch_id
           and r.row_id = v_row_id
           and not r.is_stale;
      elsif v_entry_id is not null then
        select r.*
          into v_row
          from public.payroll_import_rows r
         where r.batch_id = p_batch_id
           and r.resolved_entry_id = v_entry_id
           and not r.is_stale
         order by r.row_index asc
         limit 1;
      else
        v_skipped_invalid := v_skipped_invalid + 1;
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('status', 'SKIPPED_INVALID', 'reason_code', 'MISSING_ROW_OR_ENTRY_ID')
        );
        continue;
      end if;

      if not found then
        v_skipped_invalid := v_skipped_invalid + 1;
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'row_id', v_row_id,
            'entry_id', v_entry_id,
            'status', 'SKIPPED_INVALID',
            'reason_code', 'ROW_NOT_FOUND'
          )
        );
        continue;
      end if;

      if v_row.resolved_entry_id is null or v_row.has_duplicate_name_in_project then
        v_skipped_ambiguous := v_skipped_ambiguous + 1;
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'row_id', v_row.row_id,
            'entry_id', v_row.resolved_entry_id,
            'status', 'SKIPPED_AMBIGUOUS',
            'reason_code', case when v_row.resolved_entry_id is null then 'UNMATCHED' else 'DUPLICATE_NAME_IN_PROJECT' end
          )
        );
        continue;
      end if;

      v_new_code := pg_catalog.btrim(coalesce(
        nullif(pg_catalog.btrim(coalesce(v_item->>'factory_employee_code', '')), ''),
        v_row.factory_worker_code_raw,
        ''
      ));

      if not public.workday_payroll__internal_is_valid_factory_code(v_new_code) then
        v_skipped_invalid := v_skipped_invalid + 1;
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'row_id', v_row.row_id,
            'entry_id', v_row.resolved_entry_id,
            'status', 'SKIPPED_INVALID',
            'reason_code', 'INVALID_OR_INTERNAL_CODE'
          )
        );
        continue;
      end if;

      select e.*
        into v_entry
        from public.direct_entries e
       where e.entry_id = v_row.resolved_entry_id
       for update;

      if not found or v_entry.deleted_at is not null or v_entry.voided_at is not null
         or (v_batch.scope_project_id is not null and v_entry.project_id <> v_batch.scope_project_id) then
        v_skipped_invalid := v_skipped_invalid + 1;
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'row_id', v_row.row_id,
            'entry_id', v_row.resolved_entry_id,
            'status', 'SKIPPED_INVALID',
            'reason_code', 'ENTRY_INVALID_OR_WRONG_PROJECT'
          )
        );
        continue;
      end if;

      v_old_code := nullif(pg_catalog.btrim(coalesce(v_entry.factory_employee_code, '')), '');

      if v_old_code is null then
        update public.direct_entries
           set factory_employee_code = v_new_code,
               factory_employee_code_updated_at = v_now,
               updated_at = v_now
         where entry_id = v_entry.entry_id;

        v_filled := v_filled + 1;
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'row_id', v_row.row_id,
            'entry_id', v_entry.entry_id,
            'status', 'FILLED',
            'previous_code', null,
            'new_code', v_new_code
          )
        );
      elsif pg_catalog.upper(v_old_code) = pg_catalog.upper(v_new_code) then
        v_unchanged := v_unchanged + 1;
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'row_id', v_row.row_id,
            'entry_id', v_entry.entry_id,
            'status', 'UNCHANGED',
            'previous_code', v_old_code,
            'new_code', v_old_code
          )
        );
      elsif not v_allow_item_overwrite then
        v_skipped_existing := v_skipped_existing + 1;
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'row_id', v_row.row_id,
            'entry_id', v_entry.entry_id,
            'status', 'SKIPPED_EXISTING',
            'previous_code', v_old_code,
            'candidate_code', v_new_code
          )
        );
      else
        if exists (
          select 1
            from pg_catalog.unnest(v_entry.factory_employee_code_history) as h(c)
           where pg_catalog.upper(pg_catalog.btrim(h.c)) = pg_catalog.upper(v_old_code)
        ) then
          v_new_history := v_entry.factory_employee_code_history;
        else
          v_new_history := pg_catalog.array_append(v_entry.factory_employee_code_history, v_old_code);
        end if;

        update public.direct_entries
           set factory_employee_code = v_new_code,
               factory_employee_code_history = v_new_history,
               factory_employee_code_updated_at = v_now,
               updated_at = v_now
         where entry_id = v_entry.entry_id;

        v_overwritten := v_overwritten + 1;
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'row_id', v_row.row_id,
            'entry_id', v_entry.entry_id,
            'status', 'OVERWRITTEN',
            'previous_code', v_old_code,
            'new_code', v_new_code,
            'history_length', coalesce(pg_catalog.array_length(v_new_history, 1), 0)
          )
        );
      end if;
    end loop;
  else
    for v_row in
      select r.*
        from public.payroll_import_rows r
       where r.batch_id = p_batch_id
         and not r.is_stale
         and r.resolved_entry_id is not null
         and nullif(pg_catalog.btrim(coalesce(r.factory_worker_code_raw, '')), '') is not null
       order by r.row_index asc
    loop
      if v_row.has_duplicate_name_in_project then
        v_skipped_ambiguous := v_skipped_ambiguous + 1;
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'row_id', v_row.row_id,
            'entry_id', v_row.resolved_entry_id,
            'status', 'SKIPPED_AMBIGUOUS',
            'reason_code', 'DUPLICATE_NAME_IN_PROJECT'
          )
        );
        continue;
      end if;

      v_new_code := pg_catalog.btrim(v_row.factory_worker_code_raw);
      if not public.workday_payroll__internal_is_valid_factory_code(v_new_code) then
        v_skipped_invalid := v_skipped_invalid + 1;
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'row_id', v_row.row_id,
            'entry_id', v_row.resolved_entry_id,
            'status', 'SKIPPED_INVALID',
            'reason_code', 'INVALID_OR_INTERNAL_CODE'
          )
        );
        continue;
      end if;

      select e.*
        into v_entry
        from public.direct_entries e
       where e.entry_id = v_row.resolved_entry_id
       for update;

      if not found or v_entry.deleted_at is not null or v_entry.voided_at is not null
         or (v_batch.scope_project_id is not null and v_entry.project_id <> v_batch.scope_project_id) then
        v_skipped_invalid := v_skipped_invalid + 1;
        continue;
      end if;

      v_old_code := nullif(pg_catalog.btrim(coalesce(v_entry.factory_employee_code, '')), '');

      if v_old_code is null then
        update public.direct_entries
           set factory_employee_code = v_new_code,
               factory_employee_code_updated_at = v_now,
               updated_at = v_now
         where entry_id = v_entry.entry_id;

        v_filled := v_filled + 1;
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'row_id', v_row.row_id,
            'entry_id', v_entry.entry_id,
            'status', 'FILLED',
            'previous_code', null,
            'new_code', v_new_code
          )
        );
      elsif pg_catalog.upper(v_old_code) = pg_catalog.upper(v_new_code) then
        v_unchanged := v_unchanged + 1;
      elsif not coalesce(p_overwrite_existing, false) then
        v_skipped_existing := v_skipped_existing + 1;
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'row_id', v_row.row_id,
            'entry_id', v_entry.entry_id,
            'status', 'SKIPPED_EXISTING',
            'previous_code', v_old_code,
            'candidate_code', v_new_code
          )
        );
      else
        if exists (
          select 1
            from pg_catalog.unnest(v_entry.factory_employee_code_history) as h(c)
           where pg_catalog.upper(pg_catalog.btrim(h.c)) = pg_catalog.upper(v_old_code)
        ) then
          v_new_history := v_entry.factory_employee_code_history;
        else
          v_new_history := pg_catalog.array_append(v_entry.factory_employee_code_history, v_old_code);
        end if;

        update public.direct_entries
           set factory_employee_code = v_new_code,
               factory_employee_code_history = v_new_history,
               factory_employee_code_updated_at = v_now,
               updated_at = v_now
         where entry_id = v_entry.entry_id;

        v_overwritten := v_overwritten + 1;
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'row_id', v_row.row_id,
            'entry_id', v_entry.entry_id,
            'status', 'OVERWRITTEN',
            'previous_code', v_old_code,
            'new_code', v_new_code,
            'history_length', coalesce(pg_catalog.array_length(v_new_history, 1), 0)
          )
        );
      end if;
    end loop;
  end if;

  if v_filled > 0 or v_overwritten > 0 then
    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, resource_ref, outcome, changed_fields
    )
    values (
      v_user.auth_subject,
      v_user.app_user_id,
      'workday_payroll_backfill_factory_codes',
      p_batch_id::text,
      'APPLIED',
      case
        when v_overwritten > 0 then array['factory_employee_code', 'factory_employee_code_history']
        else array['factory_employee_code']
      end
    );
  end if;

  perform pg_catalog.set_config('app.workday_payroll_factory_code_sync', '', true);

  return pg_catalog.jsonb_build_object(
    'batch_id', p_batch_id,
    'filled_count', v_filled,
    'overwritten_count', v_overwritten,
    'unchanged_count', v_unchanged,
    'skipped_existing_count', v_skipped_existing,
    'skipped_invalid_count', v_skipped_invalid,
    'skipped_ambiguous_count', v_skipped_ambiguous,
    'results', v_results
  );
end;
$function$;

revoke all on function public.workday_payroll_backfill_factory_codes_v1(text, uuid, uuid, jsonb, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_backfill_factory_codes_v1(text, uuid, uuid, jsonb, boolean)
  to service_role;

-- =============================================================================
-- SECTION 5: Item 2 RPCs — BCC Reconciliation Diff & Batch ON -> OFF Sync
-- =============================================================================

-- 5.1 workday_payroll_get_bcc_reconciliation_diff_v1
create or replace function public.workday_payroll_get_bcc_reconciliation_diff_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_batch_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_batch public.payroll_import_batches%rowtype;
  v_period_start date;
  v_period_end date;
  v_scope_project_id text;
  v_factory_code_candidates jsonb := '[]'::jsonb;
  v_bcc_left_but_bi_still_on jsonb := '[]'::jsonb;
  v_bi_off_before_period_but_worked jsonb := '[]'::jsonb;
  v_ghost_on_in_bi jsonb := '[]'::jsonb;
  v_unmatched_bcc_rows jsonb := '[]'::jsonb;
  v_fc_fill_count integer := 0;
  v_fc_overwrite_count integer := 0;
  v_missing_bank_count integer := 0;
  v_unmatched_other_proj_count integer := 0;
  v_unmatched_legacy_count integer := 0;
begin
  if p_batch_id is null then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'WORKDAY_BATCH_NOT_FOUND' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_reconciler(
    p_auth_subject, p_app_user_id, v_batch.scope_project_id
  );

  v_scope_project_id := v_batch.scope_project_id;

  if v_batch.project_pay_period_id is not null then
    select pp.cycle_start_date, pp.cycle_end_date
      into v_period_start, v_period_end
      from public.project_pay_periods pp
     where pp.project_pay_period_id = v_batch.project_pay_period_id;
  end if;

  if v_period_start is null or v_period_end is null then
    select p.default_start_date, p.default_end_date
      into v_period_start, v_period_end
      from public.workday_recon_periods p
     where p.period_id = v_batch.period_id;
  end if;

  -- Bucket 1: factory_code_candidates
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'row_id', fc.row_id,
               'entry_id', fc.entry_id,
               'worker_id', fc.worker_id,
               'employee_code', fc.employee_code,
               'worker_name', fc.worker_name,
               'current_factory_code', fc.current_factory_code,
               'candidate_factory_code', fc.candidate_factory_code,
               'change_kind', fc.change_kind,
               'has_duplicate_name_in_project', fc.has_duplicate_name_in_project,
               'match_tier', fc.match_tier,
               'match_score', fc.match_score,
               'factory_code_history', pg_catalog.to_jsonb(fc.factory_employee_code_history)
             )
             order by fc.change_kind asc, fc.row_index asc
           ),
           '[]'::jsonb
         ),
         pg_catalog.count(*) filter (where fc.change_kind = 'FILL_NULL')::integer,
         pg_catalog.count(*) filter (where fc.change_kind = 'OVERWRITE_CHANGED')::integer
    into v_factory_code_candidates, v_fc_fill_count, v_fc_overwrite_count
    from (
      select r.row_id,
             r.row_index,
             e.entry_id,
             e.worker_id,
             e.employee_code,
             coalesce(wp.display_name, r.worker_name_raw) as worker_name,
             e.factory_employee_code as current_factory_code,
             pg_catalog.btrim(r.factory_worker_code_raw) as candidate_factory_code,
             case when e.factory_employee_code is null then 'FILL_NULL' else 'OVERWRITE_CHANGED' end as change_kind,
             r.has_duplicate_name_in_project,
             r.match_tier,
             r.match_score,
             e.factory_employee_code_history
        from public.payroll_import_rows r
        join public.direct_entries e on e.entry_id = r.resolved_entry_id
        left join public.worker_profiles wp on wp.worker_id = e.worker_id
       where r.batch_id = p_batch_id
         and not r.is_stale
         and e.deleted_at is null
         and e.voided_at is null
         and public.workday_payroll__internal_is_valid_factory_code(r.factory_worker_code_raw)
         and (
           e.factory_employee_code is null
           or pg_catalog.upper(pg_catalog.btrim(e.factory_employee_code)) <> pg_catalog.upper(pg_catalog.btrim(r.factory_worker_code_raw))
         )
    ) fc;

  -- Bucket 2: bcc_left_but_bi_still_on
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'row_id', b.row_id,
               'entry_id', b.entry_id,
               'worker_id', b.worker_id,
               'employee_code', b.employee_code,
               'factory_employee_code', b.factory_employee_code,
               'worker_name', b.worker_name,
               'labor_type', b.labor_type,
               'bcc_leave_date', b.bcc_leave_date::text,
               'bi_status', b.bi_status,
               'bi_first_work_date', b.bi_first_work_date::text,
               'total_hours', b.total_hours,
               'total_workdays', b.total_workdays
             )
             order by b.bcc_leave_date asc, b.row_index asc
           ),
           '[]'::jsonb
         )
    into v_bcc_left_but_bi_still_on
    from (
      select r.row_id,
             r.row_index,
             e.entry_id,
             e.worker_id,
             e.employee_code,
             e.factory_employee_code,
             coalesce(wp.display_name, r.worker_name_raw) as worker_name,
             e.labor_type,
             r.leave_date as bcc_leave_date,
             coalesce(st.status, 'UNCONFIRMED') as bi_status,
             e.first_work_date as bi_first_work_date,
             r.total_hours,
             r.total_workdays
        from public.payroll_import_rows r
        join public.direct_entries e on e.entry_id = r.resolved_entry_id
        left join public.worker_profiles wp on wp.worker_id = e.worker_id
        left join lateral (
          select ev.status, ev.leave_date, ev.effective_date
            from public.direct_entry_employment_status_events ev
           where ev.entry_id = e.entry_id
           order by ev.version desc
           limit 1
        ) st on true
       where r.batch_id = p_batch_id
         and not r.is_stale
         and e.deleted_at is null
         and e.voided_at is null
         and r.leave_date is not null
         and r.leave_date <= v_period_end
         and coalesce(st.status, 'UNCONFIRMED') = 'ON'
    ) b;

  -- Bucket 3: bi_off_before_period_but_worked
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'row_id', w.row_id,
               'entry_id', w.entry_id,
               'worker_id', w.worker_id,
               'employee_code', w.employee_code,
               'factory_employee_code', w.factory_employee_code,
               'worker_name', w.worker_name,
               'labor_type', w.labor_type,
               'bi_status', w.bi_status,
               'bi_leave_date', case when w.bi_leave_date is not null then w.bi_leave_date::text else null end,
               'bi_effective_date', case when w.bi_effective_date is not null then w.bi_effective_date::text else null end,
               'total_hours', w.total_hours,
               'total_workdays', w.total_workdays
             )
             order by w.bi_effective_date asc nulls last, w.row_index asc
           ),
           '[]'::jsonb
         )
    into v_bi_off_before_period_but_worked
    from (
      select r.row_id,
             r.row_index,
             e.entry_id,
             e.worker_id,
             e.employee_code,
             e.factory_employee_code,
             coalesce(wp.display_name, r.worker_name_raw) as worker_name,
             e.labor_type,
             st.status as bi_status,
             st.leave_date as bi_leave_date,
             st.effective_date as bi_effective_date,
             r.total_hours,
             r.total_workdays
        from public.payroll_import_rows r
        join public.direct_entries e on e.entry_id = r.resolved_entry_id
        left join public.worker_profiles wp on wp.worker_id = e.worker_id
        join lateral (
          select ev.status, ev.leave_date, ev.effective_date
            from public.direct_entry_employment_status_events ev
           where ev.entry_id = e.entry_id
           order by ev.version desc
           limit 1
        ) st on true
       where r.batch_id = p_batch_id
         and not r.is_stale
         and e.deleted_at is null
         and e.voided_at is null
         and st.status = 'OFF'
         and coalesce(st.leave_date, st.effective_date) < v_period_start
         and (coalesce(r.total_hours, 0) > 0 or coalesce(r.total_workdays, 0) > 0)
    ) w;

  -- Bucket 4: ghost_on_in_bi
  if v_scope_project_id is not null then
    select coalesce(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'entry_id', g.entry_id,
                 'worker_id', g.worker_id,
                 'employee_code', g.employee_code,
                 'factory_employee_code', g.factory_employee_code,
                 'worker_name', g.worker_name,
                 'labor_type', g.labor_type,
                 'provider_type', g.provider_type,
                 'first_work_date', g.first_work_date::text,
                 'bi_status', g.bi_status,
                 'has_valid_bank', g.has_valid_bank
               )
               order by g.labor_type asc, g.first_work_date asc, g.employee_code asc
             ),
             '[]'::jsonb
           )
      into v_ghost_on_in_bi
      from (
        select e.entry_id,
               e.worker_id,
               e.employee_code,
               e.factory_employee_code,
               coalesce(wp.display_name, public.salary_advance__internal_worker_display_name(e.worker_details)) as worker_name,
               e.labor_type,
               e.provider_type,
               e.first_work_date,
               st.status as bi_status,
               exists (
                 select 1
                   from public.direct_entry_payments pay
                  where pay.entry_id = e.entry_id
                    and pay.state = 'provided'
                    and nullif(pg_catalog.btrim(coalesce(pay.account_number, '')), '') is not null
               ) as has_valid_bank
          from public.direct_entries e
          join public.direct_entry_submissions s on s.submission_id = e.submission_id and s.state = 'SUBMITTED'
          left join public.worker_profiles wp on wp.worker_id = e.worker_id
          join lateral (
            select ev.status
              from public.direct_entry_employment_status_events ev
             where ev.entry_id = e.entry_id
             order by ev.version desc
             limit 1
          ) st on true
         where e.project_id = v_scope_project_id
           and e.deleted_at is null
           and e.voided_at is null
           and e.loan_rejected_at is null
           and st.status = 'ON'
           and e.first_work_date <= v_period_end
           and not exists (
             select 1
               from public.payroll_import_rows r2
              where r2.batch_id = p_batch_id
                and not r2.is_stale
                and r2.resolved_entry_id = e.entry_id
           )
      ) g;
  end if;

  -- Bucket 5: unmatched_bcc_rows (enriched with cross-project lookup & legacy pre-BI hint)
  select coalesce(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'row_id', u.row_id,
               'row_index', u.row_index,
               'sheet_name', u.sheet_name,
               'worker_name_raw', u.worker_name_raw,
               'factory_worker_code_raw', u.factory_worker_code_raw,
               'employee_code_raw', u.employee_code_raw,
               'join_date', case when u.join_date is not null then u.join_date::text else null end,
               'leave_date', case when u.leave_date is not null then u.leave_date::text else null end,
               'total_hours', u.total_hours,
               'total_workdays', u.total_workdays,
               'match_tier', u.match_tier,
               'has_duplicate_name_in_project', u.has_duplicate_name_in_project,
               'other_project_match', u.other_project_match,
               'is_legacy_pre_bi_hint', u.is_legacy_pre_bi_hint
             )
             order by u.row_index asc
           ),
           '[]'::jsonb
         ),
         pg_catalog.count(*) filter (where u.other_project_match is not null)::integer,
         pg_catalog.count(*) filter (where u.is_legacy_pre_bi_hint)::integer
    into v_unmatched_bcc_rows, v_unmatched_other_proj_count, v_unmatched_legacy_count
    from (
      select r.row_id,
             r.row_index,
             r.sheet_name,
             r.worker_name_raw,
             r.factory_worker_code_raw,
             r.employee_code_raw,
             r.join_date,
             r.leave_date,
             r.total_hours,
             r.total_workdays,
             r.match_tier,
             r.has_duplicate_name_in_project,
             (
               r.join_date is not null
               and v_period_start is not null
               and r.join_date < (v_period_start - interval '30 days')::date
             ) as is_legacy_pre_bi_hint,
             (
               select pg_catalog.jsonb_build_object(
                        'entry_id', om.entry_id,
                        'project_id', om.project_id,
                        'project_name', om.project_name,
                        'latest_status', om.latest_status,
                        'match_by', om.match_by
                      )
                 from (
                   select e2.entry_id,
                          e2.project_id,
                          prj.display_name as project_name,
                          coalesce(st2.status, 'UNCONFIRMED') as latest_status,
                          case
                            when r.extracted_cccd_hash is not null
                                 and (
                                   (wp2.national_id_normalized is not null
                                     and pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(wp2.national_id_normalized, 'UTF8')), 'hex') = r.extracted_cccd_hash)
                                   or (e2.is_borrowed_id = true and e2.borrowed_holder_cccd_hash = r.extracted_cccd_hash)
                                 )
                              then 'CCCD'
                            else 'NAME'
                          end as match_by,
                          e2.first_work_date
                     from public.direct_entries e2
                     join public.direct_entry_projects prj on prj.project_id = e2.project_id
                     left join public.worker_profiles wp2 on wp2.worker_id = e2.worker_id
                     left join lateral (
                       select ev2.status
                         from public.direct_entry_employment_status_events ev2
                        where ev2.entry_id = e2.entry_id
                        order by ev2.version desc
                        limit 1
                     ) st2 on true
                    where e2.deleted_at is null
                      and e2.voided_at is null
                      and e2.loan_rejected_at is null
                      and e2.project_id <> coalesce(r.project_id, v_scope_project_id, '')
                      and (
                        (r.extracted_cccd_hash is not null
                          and (
                            (wp2.national_id_normalized is not null
                              and pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(wp2.national_id_normalized, 'UTF8')), 'hex') = r.extracted_cccd_hash)
                            or (e2.is_borrowed_id = true and e2.borrowed_holder_cccd_hash = r.extracted_cccd_hash)
                          )
                        )
                        or (
                          r.worker_name_norm <> ''
                          and (
                            public.workday_payroll__internal_normalize_key(wp2.display_name) = r.worker_name_norm
                            or wp2.display_name_norm = r.worker_name_norm
                          )
                        )
                      )
                 ) om
                order by (om.match_by = 'CCCD') desc,
                         (om.latest_status = 'ON') desc,
                         om.first_work_date desc,
                         om.entry_id desc
                limit 1
             ) as other_project_match
        from public.payroll_import_rows r
       where r.batch_id = p_batch_id
         and not r.is_stale
         and r.resolved_entry_id is null
    ) u;

  -- missing_bank_count for active ON entries in scope project (or matched in batch)
  select pg_catalog.count(distinct e.entry_id)::integer
    into v_missing_bank_count
    from public.direct_entries e
    join public.direct_entry_submissions s on s.submission_id = e.submission_id and s.state = 'SUBMITTED'
    left join lateral (
      select ev.status
        from public.direct_entry_employment_status_events ev
       where ev.entry_id = e.entry_id
       order by ev.version desc
       limit 1
    ) st on true
   where e.deleted_at is null
     and e.voided_at is null
     and e.loan_rejected_at is null
     and (
       (v_scope_project_id is not null and e.project_id = v_scope_project_id and coalesce(st.status, 'ON') = 'ON')
       or exists (
         select 1
           from public.payroll_import_rows r3
          where r3.batch_id = p_batch_id
            and not r3.is_stale
            and r3.resolved_entry_id = e.entry_id
       )
     )
     and not exists (
       select 1
         from public.direct_entry_payments pay
        where pay.entry_id = e.entry_id
          and pay.state = 'provided'
          and nullif(pg_catalog.btrim(coalesce(pay.account_number, '')), '') is not null
     );

  return pg_catalog.jsonb_build_object(
    'batch_id', p_batch_id,
    'project_id', v_scope_project_id,
    'period_start', case when v_period_start is not null then v_period_start::text else null end,
    'period_end', case when v_period_end is not null then v_period_end::text else null end,
    'summary', pg_catalog.jsonb_build_object(
      'factory_code_candidates_count', pg_catalog.jsonb_array_length(v_factory_code_candidates),
      'factory_code_fill_null_count', coalesce(v_fc_fill_count, 0),
      'factory_code_overwrite_count', coalesce(v_fc_overwrite_count, 0),
      'bcc_left_but_bi_still_on_count', pg_catalog.jsonb_array_length(v_bcc_left_but_bi_still_on),
      'bi_off_before_period_but_worked_count', pg_catalog.jsonb_array_length(v_bi_off_before_period_but_worked),
      'ghost_on_in_bi_count', pg_catalog.jsonb_array_length(v_ghost_on_in_bi),
      'unmatched_bcc_rows_count', pg_catalog.jsonb_array_length(v_unmatched_bcc_rows),
      'unmatched_other_project_count', coalesce(v_unmatched_other_proj_count, 0),
      'unmatched_legacy_pre_bi_count', coalesce(v_unmatched_legacy_count, 0),
      'missing_bank_count', coalesce(v_missing_bank_count, 0)
    ),
    'factory_code_candidates', v_factory_code_candidates,
    'bcc_left_but_bi_still_on', v_bcc_left_but_bi_still_on,
    'bi_off_before_period_but_worked', v_bi_off_before_period_but_worked,
    'ghost_on_in_bi', v_ghost_on_in_bi,
    'unmatched_bcc_rows', v_unmatched_bcc_rows
  );
end;
$function$;

revoke all on function public.workday_payroll_get_bcc_reconciliation_diff_v1(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_get_bcc_reconciliation_diff_v1(text, uuid, uuid)
  to service_role;

-- 5.2 workday_payroll_apply_bcc_offboarding_v1 (idempotent batch ON -> OFF sync)
create or replace function public.workday_payroll_apply_bcc_offboarding_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_batch_id uuid,
  p_items jsonb,
  p_default_reason text default 'Đồng bộ nghỉ việc theo BCC nhà máy'
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_batch public.payroll_import_batches%rowtype;
  v_item jsonb;
  v_entry public.direct_entries%rowtype;
  v_prev public.direct_entry_employment_status_events%rowtype;
  v_has_prev boolean := false;
  v_entry_id uuid;
  v_leave_date date;
  v_reason_text text;
  v_reason_id uuid;
  v_today date := public.direct_entry_authorization_date();
  v_init_event_id uuid;
  v_new_event_id uuid;
  v_next_version integer;
  v_applied integer := 0;
  v_already_off integer := 0;
  v_skipped integer := 0;
  v_results jsonb := '[]'::jsonb;
  v_used_flexible boolean := false;
begin
  if p_batch_id is null or p_items is null or pg_catalog.jsonb_typeof(p_items) <> 'array' then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  select b.*
    into v_batch
    from public.payroll_import_batches b
   where b.batch_id = p_batch_id;

  if not found then
    perform public.workday_payroll__internal_resolve_actor_scope(p_auth_subject, p_app_user_id);
    raise exception 'WORKDAY_BATCH_NOT_FOUND' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_reconciler(
    p_auth_subject, p_app_user_id, v_batch.scope_project_id
  );
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  for v_item in select value from pg_catalog.jsonb_array_elements(p_items)
  loop
    v_entry_id := nullif(pg_catalog.btrim(coalesce(v_item->>'entry_id', '')), '')::uuid;
    if v_entry_id is null then
      v_skipped := v_skipped + 1;
      v_results := v_results || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('status', 'SKIPPED', 'reason_code', 'MISSING_ENTRY_ID')
      );
      continue;
    end if;

    select e.*
      into v_entry
      from public.direct_entries e
     where e.entry_id = v_entry_id
     for update;

    if not found or v_entry.deleted_at is not null or v_entry.voided_at is not null then
      v_skipped := v_skipped + 1;
      v_results := v_results || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'status', 'SKIPPED', 'reason_code', 'ENTRY_NOT_ACTIVE')
      );
      continue;
    end if;

    if v_batch.scope_project_id is not null and v_entry.project_id <> v_batch.scope_project_id then
      v_skipped := v_skipped + 1;
      v_results := v_results || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry_id, 'status', 'SKIPPED', 'reason_code', 'WRONG_PROJECT')
      );
      continue;
    end if;

    select ev.*
      into v_prev
      from public.direct_entry_employment_status_events ev
     where ev.entry_id = v_entry.entry_id
     order by ev.version desc
     limit 1;
    v_has_prev := found;

    if v_has_prev and v_prev.status = 'OFF' then
      v_already_off := v_already_off + 1;
      v_results := v_results || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'entry_id', v_entry.entry_id,
          'status', 'ALREADY_OFF',
          'existing_leave_date', case when v_prev.leave_date is not null then v_prev.leave_date::text else null end
        )
      );
      continue;
    end if;

    v_leave_date := nullif(pg_catalog.btrim(coalesce(v_item->>'leave_date', '')), '')::date;
    if v_leave_date is null then
      select r.leave_date
        into v_leave_date
        from public.payroll_import_rows r
       where r.batch_id = p_batch_id
         and not r.is_stale
         and r.resolved_entry_id = v_entry.entry_id
         and r.leave_date is not null
       order by r.leave_date desc, r.row_index asc
       limit 1;
    end if;

    if v_leave_date is null then
      v_skipped := v_skipped + 1;
      v_results := v_results || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry.entry_id, 'status', 'SKIPPED', 'reason_code', 'MISSING_LEAVE_DATE')
      );
      continue;
    end if;

    if v_leave_date < v_entry.first_work_date then
      v_skipped := v_skipped + 1;
      v_results := v_results || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry.entry_id, 'status', 'SKIPPED', 'reason_code', 'LEAVE_DATE_BEFORE_HIRE')
      );
      continue;
    end if;

    if v_leave_date > v_today then
      v_skipped := v_skipped + 1;
      v_results := v_results || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry.entry_id, 'status', 'SKIPPED', 'reason_code', 'LEAVE_DATE_IN_FUTURE')
      );
      continue;
    end if;

    v_reason_text := pg_catalog.left(
      pg_catalog.btrim(
        coalesce(
          nullif(pg_catalog.btrim(coalesce(v_item->>'reason', '')), ''),
          nullif(pg_catalog.btrim(coalesce(p_default_reason, '')), ''),
          'Đồng bộ nghỉ việc theo BCC nhà máy'
        )
      ),
      4000
    );

    insert into public.direct_entry_restricted_reasons (actor_user_id, reason_text)
    values (v_user.app_user_id, v_reason_text)
    returning reason_id into v_reason_id;

    -- Handle rare entry with no initial status event yet
    if not v_has_prev then
      insert into public.direct_entry_employment_status_events (
        entry_id, status, effective_date, leave_date, leave_reason_text,
        version, actor_user_id, reason_id, supersedes_event_id
      )
      values (
        v_entry.entry_id, 'ON', v_entry.first_work_date, null, null,
        1, v_user.app_user_id, v_reason_id, null
      )
      returning event_id into v_init_event_id;
      v_next_version := 2;
      v_used_flexible := (v_leave_date < v_entry.first_work_date);
    else
      v_next_version := v_prev.version + 1;
      v_used_flexible := (v_leave_date < v_prev.effective_date);
    end if;

    -- Append-only ON -> OFF transition (supersedes_event_id = NULL preserves historical ON row).
    -- Enable scoped flexible flag only when backdated before latest ON effective_date, then reset immediately.
    if v_used_flexible then
      perform pg_catalog.set_config('app.direct_entry_allow_status_reopen', 'true', true);
    end if;

    insert into public.direct_entry_employment_status_events (
      entry_id, status, effective_date, leave_date, leave_reason_text,
      version, actor_user_id, reason_id, supersedes_event_id
    )
    values (
      v_entry.entry_id, 'OFF', v_leave_date, v_leave_date, v_reason_text,
      v_next_version, v_user.app_user_id, v_reason_id, null
    )
    returning event_id into v_new_event_id;

    if v_used_flexible then
      perform pg_catalog.set_config('app.direct_entry_allow_status_reopen', '', true);
    end if;

    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, resource_ref, outcome, reason_id, changed_fields
    )
    values (
      v_user.auth_subject,
      v_user.app_user_id,
      'workday_payroll_apply_bcc_offboarding',
      v_entry.entry_id::text,
      'APPLIED',
      v_reason_id,
      array['employment_status', 'leave_date', 'leave_reason_text']
    );

    v_applied := v_applied + 1;
    v_results := v_results || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'entry_id', v_entry.entry_id,
        'event_id', v_new_event_id,
        'status', 'APPLIED',
        'leave_date', v_leave_date::text,
        'version', v_next_version
      )
    );
  end loop;

  return pg_catalog.jsonb_build_object(
    'batch_id', p_batch_id,
    'applied_count', v_applied,
    'already_off_count', v_already_off,
    'skipped_count', v_skipped,
    'results', v_results
  );
end;
$function$;

revoke all on function public.workday_payroll_apply_bcc_offboarding_v1(text, uuid, uuid, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_apply_bcc_offboarding_v1(text, uuid, uuid, jsonb, text)
  to service_role;

-- =============================================================================
-- SECTION 6: Item 3 RPCs — Bulk Bank STK Backfill Preview & Apply
-- =============================================================================

-- 6.1 workday_payroll_preview_bank_backfill_v1
create or replace function public.workday_payroll_preview_bank_backfill_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_id text,
  p_rows jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_row jsonb;
  v_idx integer := 0;
  v_row_index integer;
  v_name_raw text;
  v_name_norm text;
  v_acct_raw text;
  v_acct_norm text;
  v_bank_raw text;
  v_bank_short text;
  v_holder_raw text;
  v_emp_code text;
  v_factory_code text;
  v_cccd_hash text;
  v_resolved_bank_id text;
  v_resolved_bank_name text;
  v_match_count integer;
  v_match_entry_id uuid;
  v_match_worker_id uuid;
  v_match_emp_code text;
  v_match_factory_code text;
  v_match_display_name text;
  v_match_by text;
  v_classification text;
  v_existing public.direct_entry_payments%rowtype;
  v_existing_acct_norm text;
  v_existing_masked text;
  v_existing_bank_name text;
  v_out_rows jsonb := '[]'::jsonb;
  v_will_fill integer := 0;
  v_already_matches integer := 0;
  v_conflicts integer := 0;
  v_ambiguous integer := 0;
  v_unmatched integer := 0;
begin
  if v_project_id is null or p_rows is null or pg_catalog.jsonb_typeof(p_rows) <> 'array' then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_project_id
  );

  if not exists (
    select 1 from public.direct_entry_projects p where p.project_id = v_project_id
  ) then
    raise exception 'WORKDAY_PROJECT_NOT_FOUND' using errcode = '22023';
  end if;

  for v_row in select value from pg_catalog.jsonb_array_elements(p_rows)
  loop
    v_idx := v_idx + 1;
    v_row_index := coalesce((v_row->>'row_index')::integer, v_idx);
    v_name_raw := pg_catalog.btrim(coalesce(v_row->>'worker_name', v_row->>'worker_name_raw', ''));
    v_name_norm := public.workday_payroll__internal_normalize_key(v_name_raw);
    v_acct_raw := pg_catalog.btrim(coalesce(v_row->>'account_number', ''));
    v_acct_norm := pg_catalog.regexp_replace(v_acct_raw, '[\s\-]+', '', 'g');
    v_bank_raw := nullif(pg_catalog.btrim(coalesce(v_row->>'bank_raw', v_row->>'bank_name', '')), '');
    v_bank_short := nullif(pg_catalog.btrim(coalesce(v_row->>'bank_short_raw', '')), '');
    v_holder_raw := nullif(pg_catalog.btrim(coalesce(v_row->>'account_holder_name', v_name_raw)), '');
    v_emp_code := nullif(pg_catalog.btrim(coalesce(v_row->>'employee_code', '')), '');
    v_factory_code := nullif(pg_catalog.btrim(coalesce(v_row->>'factory_code', v_row->>'factory_employee_code', '')), '');
    v_cccd_hash := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(v_row->>'cccd_hash', v_row->>'extracted_cccd_hash', ''))), '');

    -- Resolve bank catalog (try primary bank_raw first, then adjacent short name hint)
    v_resolved_bank_id := null;
    v_resolved_bank_name := null;
    if v_bank_raw is not null then
      select rb.bank_id, rb.bank_name
        into v_resolved_bank_id, v_resolved_bank_name
        from public.workday_payroll__internal_resolve_vn_bank(v_bank_raw) rb;
    end if;
    if v_resolved_bank_id is null and v_bank_short is not null then
      select rb.bank_id, rb.bank_name
        into v_resolved_bank_id, v_resolved_bank_name
        from public.workday_payroll__internal_resolve_vn_bank(v_bank_short) rb;
      if v_resolved_bank_id is null and v_resolved_bank_name is null then
        v_resolved_bank_name := coalesce(v_bank_raw, v_bank_short);
      elsif v_resolved_bank_id is null then
        v_resolved_bank_name := coalesce(v_bank_raw, v_bank_short);
      end if;
    end if;

    v_match_count := 0;
    v_match_entry_id := null;
    v_match_worker_id := null;
    v_match_emp_code := null;
    v_match_factory_code := null;
    v_match_display_name := null;
    v_match_by := null;
    v_existing_masked := null;
    v_existing_bank_name := null;

    -- Priority 1: CCCD hash (primary OR borrowed)
    if v_cccd_hash is not null and v_cccd_hash ~ '^[0-9a-f]{64}$' then
      select pg_catalog.count(distinct e.entry_id)::integer,
             (pg_catalog.array_agg(e.entry_id order by e.first_work_date desc, e.entry_id desc))[1],
             (pg_catalog.array_agg(e.worker_id order by e.first_work_date desc, e.entry_id desc))[1],
             (pg_catalog.array_agg(e.employee_code order by e.first_work_date desc, e.entry_id desc))[1],
             (pg_catalog.array_agg(e.factory_employee_code order by e.first_work_date desc, e.entry_id desc))[1],
             (pg_catalog.array_agg(coalesce(wp.display_name, public.salary_advance__internal_worker_display_name(e.worker_details)) order by e.first_work_date desc, e.entry_id desc))[1]
        into v_match_count, v_match_entry_id, v_match_worker_id, v_match_emp_code, v_match_factory_code, v_match_display_name
        from public.direct_entries e
        left join public.worker_profiles wp on wp.worker_id = e.worker_id
       where e.project_id = v_project_id
         and e.deleted_at is null
         and e.voided_at is null
         and e.loan_rejected_at is null
         and (
           (wp.national_id_normalized is not null
             and pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(wp.national_id_normalized, 'UTF8')), 'hex') = v_cccd_hash)
           or (e.is_borrowed_id = true and e.borrowed_holder_cccd_hash = v_cccd_hash)
         );
      if v_match_count > 0 then
        v_match_by := 'CCCD';
      end if;
    end if;

    -- Priority 2: factory_employee_code (or history)
    if v_match_count = 0 and public.workday_payroll__internal_is_valid_factory_code(v_factory_code) then
      select pg_catalog.count(distinct e.entry_id)::integer,
             (pg_catalog.array_agg(e.entry_id order by e.first_work_date desc, e.entry_id desc))[1],
             (pg_catalog.array_agg(e.worker_id order by e.first_work_date desc, e.entry_id desc))[1],
             (pg_catalog.array_agg(e.employee_code order by e.first_work_date desc, e.entry_id desc))[1],
             (pg_catalog.array_agg(e.factory_employee_code order by e.first_work_date desc, e.entry_id desc))[1],
             (pg_catalog.array_agg(coalesce(wp.display_name, public.salary_advance__internal_worker_display_name(e.worker_details)) order by e.first_work_date desc, e.entry_id desc))[1]
        into v_match_count, v_match_entry_id, v_match_worker_id, v_match_emp_code, v_match_factory_code, v_match_display_name
        from public.direct_entries e
        left join public.worker_profiles wp on wp.worker_id = e.worker_id
       where e.project_id = v_project_id
         and e.deleted_at is null
         and e.voided_at is null
         and e.loan_rejected_at is null
         and (
           (e.factory_employee_code is not null
             and pg_catalog.upper(pg_catalog.btrim(e.factory_employee_code)) = pg_catalog.upper(v_factory_code))
           or exists (
             select 1
               from pg_catalog.unnest(e.factory_employee_code_history) as h(old_code)
              where pg_catalog.upper(pg_catalog.btrim(h.old_code)) = pg_catalog.upper(v_factory_code)
           )
         );
      if v_match_count > 0 then
        v_match_by := 'FACTORY_CODE';
      end if;
    end if;

    -- Priority 3: employee_code (also check when factory_code holds hrp-xxx)
    if v_match_count = 0 and coalesce(v_emp_code, v_factory_code) is not null then
      select pg_catalog.count(distinct e.entry_id)::integer,
             (pg_catalog.array_agg(e.entry_id order by e.first_work_date desc, e.entry_id desc))[1],
             (pg_catalog.array_agg(e.worker_id order by e.first_work_date desc, e.entry_id desc))[1],
             (pg_catalog.array_agg(e.employee_code order by e.first_work_date desc, e.entry_id desc))[1],
             (pg_catalog.array_agg(e.factory_employee_code order by e.first_work_date desc, e.entry_id desc))[1],
             (pg_catalog.array_agg(coalesce(wp.display_name, public.salary_advance__internal_worker_display_name(e.worker_details)) order by e.first_work_date desc, e.entry_id desc))[1]
        into v_match_count, v_match_entry_id, v_match_worker_id, v_match_emp_code, v_match_factory_code, v_match_display_name
        from public.direct_entries e
        left join public.worker_profiles wp on wp.worker_id = e.worker_id
       where e.project_id = v_project_id
         and e.deleted_at is null
         and e.voided_at is null
         and e.loan_rejected_at is null
         and (
           (v_emp_code is not null and pg_catalog.lower(pg_catalog.btrim(e.employee_code)) = pg_catalog.lower(v_emp_code))
           or (v_factory_code is not null and pg_catalog.lower(pg_catalog.btrim(e.employee_code)) = pg_catalog.lower(v_factory_code))
         );
      if v_match_count > 0 then
        v_match_by := 'EMPLOYEE_CODE';
      end if;
    end if;

    -- Priority 4: exact worker_name_norm (flag AMBIGUOUS_NAME if >1 active match!)
    if v_match_count = 0 and v_name_norm <> '' then
      select pg_catalog.count(distinct e.entry_id)::integer,
             (pg_catalog.array_agg(e.entry_id order by e.first_work_date desc, e.entry_id desc))[1],
             (pg_catalog.array_agg(e.worker_id order by e.first_work_date desc, e.entry_id desc))[1],
             (pg_catalog.array_agg(e.employee_code order by e.first_work_date desc, e.entry_id desc))[1],
             (pg_catalog.array_agg(e.factory_employee_code order by e.first_work_date desc, e.entry_id desc))[1],
             (pg_catalog.array_agg(coalesce(wp.display_name, public.salary_advance__internal_worker_display_name(e.worker_details)) order by e.first_work_date desc, e.entry_id desc))[1]
        into v_match_count, v_match_entry_id, v_match_worker_id, v_match_emp_code, v_match_factory_code, v_match_display_name
        from public.direct_entries e
        left join public.worker_profiles wp on wp.worker_id = e.worker_id
       where e.project_id = v_project_id
         and e.deleted_at is null
         and e.voided_at is null
         and e.loan_rejected_at is null
         and (
           public.workday_payroll__internal_normalize_key(coalesce(wp.display_name, public.salary_advance__internal_worker_display_name(e.worker_details))) = v_name_norm
           or wp.display_name_norm = v_name_norm
           or (
             e.is_borrowed_id = true
             and e.borrowed_holder_full_name is not null
             and public.workday_payroll__internal_normalize_key(e.borrowed_holder_full_name) = v_name_norm
           )
         );
      if v_match_count > 0 then
        v_match_by := 'NAME';
      end if;
    end if;

    if v_acct_norm = '' or pg_catalog.length(v_acct_norm) > 64 then
      v_classification := 'UNMATCHED';
      v_unmatched := v_unmatched + 1;
    elsif v_match_count = 0 then
      v_classification := 'UNMATCHED';
      v_unmatched := v_unmatched + 1;
    elsif v_match_count > 1 then
      v_classification := 'AMBIGUOUS_NAME';
      v_match_entry_id := null;
      v_match_worker_id := null;
      v_ambiguous := v_ambiguous + 1;
    else
      select p.*
        into v_existing
        from public.direct_entry_payments p
       where p.entry_id = v_match_entry_id;

      if found and v_existing.state = 'provided'
         and nullif(pg_catalog.btrim(coalesce(v_existing.account_number, '')), '') is not null then
        v_existing_acct_norm := pg_catalog.regexp_replace(pg_catalog.btrim(v_existing.account_number), '[\s\-]+', '', 'g');
        v_existing_masked := pg_catalog.repeat('*', greatest(pg_catalog.length(v_existing_acct_norm) - 4, 0))
          || pg_catalog.right(v_existing_acct_norm, least(pg_catalog.length(v_existing_acct_norm), 4));
        v_existing_bank_name := coalesce(
          nullif(pg_catalog.btrim(coalesce(v_existing.bank_name, '')), ''),
          public.direct_entry_vietqr_bank_display_name(v_existing.bank_id),
          v_existing.bank_id
        );

        if v_existing_acct_norm = v_acct_norm
           and (
             (v_existing.bank_id is not null and v_resolved_bank_id is not null and v_existing.bank_id = v_resolved_bank_id)
             or (v_existing.bank_id is null and v_resolved_bank_id is null
                 and public.workday_payroll__internal_normalize_key(coalesce(v_existing.bank_name, ''))
                     = public.workday_payroll__internal_normalize_key(coalesce(v_resolved_bank_name, '')))
             or (v_resolved_bank_id is null and v_resolved_bank_name is null)
           ) then
          v_classification := 'ALREADY_MATCHES';
          v_already_matches := v_already_matches + 1;
        else
          v_classification := 'CONFLICT_EXISTING_BANK';
          v_conflicts := v_conflicts + 1;
        end if;
      else
        v_classification := 'WILL_FILL';
        v_will_fill := v_will_fill + 1;
      end if;
    end if;

    v_out_rows := v_out_rows || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'row_index', v_row_index,
        'classification', v_classification,
        'match_by', v_match_by,
        'match_count', v_match_count,
        'entry_id', v_match_entry_id,
        'worker_id', v_match_worker_id,
        'employee_code', v_match_emp_code,
        'factory_employee_code', v_match_factory_code,
        'worker_name', coalesce(v_match_display_name, nullif(v_name_raw, '')),
        'input_worker_name', nullif(v_name_raw, ''),
        'account_number', nullif(v_acct_norm, ''),
        'account_holder_name', v_holder_raw,
        'bank_raw', v_bank_raw,
        'resolved_bank_id', v_resolved_bank_id,
        'resolved_bank_name', v_resolved_bank_name,
        'existing_account_masked', v_existing_masked,
        'existing_bank_name', v_existing_bank_name
      )
    );
  end loop;

  return pg_catalog.jsonb_build_object(
    'project_id', v_project_id,
    'summary', pg_catalog.jsonb_build_object(
      'total_rows', v_idx,
      'will_fill_count', v_will_fill,
      'already_matches_count', v_already_matches,
      'conflict_existing_bank_count', v_conflicts,
      'ambiguous_name_count', v_ambiguous,
      'unmatched_count', v_unmatched
    ),
    'rows', v_out_rows
  );
end;
$function$;

revoke all on function public.workday_payroll_preview_bank_backfill_v1(text, uuid, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_preview_bank_backfill_v1(text, uuid, text, jsonb)
  to service_role;

-- 6.2 workday_payroll_apply_bank_backfill_v1
create or replace function public.workday_payroll_apply_bank_backfill_v1(
  p_auth_subject text,
  p_app_user_id uuid,
  p_project_id text,
  p_items jsonb,
  p_allow_overwrite boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_user public.direct_entry_app_users%rowtype;
  v_project_id text := nullif(pg_catalog.btrim(coalesce(p_project_id, '')), '');
  v_item jsonb;
  v_entry public.direct_entries%rowtype;
  v_prev public.direct_entry_payments%rowtype;
  v_has_prev boolean := false;
  v_entry_id uuid;
  v_acct_norm text;
  v_existing_acct_norm text;
  v_raw_bank_id text;
  v_raw_bank_name text;
  v_bank_id text;
  v_bank_name text;
  v_vietqr_name text;
  v_bank_active boolean;
  v_holder text;
  v_wp_name text;
  v_is_overwrite boolean := false;
  v_has_existing_stk boolean := false;
  v_is_conflict boolean := false;
  v_next_version integer;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_filled integer := 0;
  v_overwritten integer := 0;
  v_skipped_conflict integer := 0;
  v_skipped_invalid integer := 0;
  v_unchanged integer := 0;
  v_results jsonb := '[]'::jsonb;
begin
  if v_project_id is null or p_items is null or pg_catalog.jsonb_typeof(p_items) <> 'array' then
    raise exception 'WORKDAY_INVALID_INPUT' using errcode = '22023';
  end if;

  perform public.workday_payroll__internal_assert_project_manager_or_accountant(
    p_auth_subject, p_app_user_id, v_project_id
  );
  v_user := public.approval__internal_assert_internal_actor(p_auth_subject, p_app_user_id);

  if not exists (
    select 1 from public.direct_entry_projects p where p.project_id = v_project_id
  ) then
    raise exception 'WORKDAY_PROJECT_NOT_FOUND' using errcode = '22023';
  end if;

  for v_item in select value from pg_catalog.jsonb_array_elements(p_items)
  loop
    v_entry_id := nullif(pg_catalog.btrim(coalesce(v_item->>'entry_id', '')), '')::uuid;
    v_acct_norm := pg_catalog.regexp_replace(pg_catalog.btrim(coalesce(v_item->>'account_number', '')), '[\s\-]+', '', 'g');

    if v_entry_id is null or v_acct_norm = '' or pg_catalog.length(v_acct_norm) > 64 then
      v_skipped_invalid := v_skipped_invalid + 1;
      v_results := v_results || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'entry_id', v_entry_id,
          'status', 'SKIPPED_INVALID',
          'reason_code', 'INVALID_ENTRY_OR_ACCOUNT_NUMBER'
        )
      );
      continue;
    end if;

    select e.*
      into v_entry
      from public.direct_entries e
     where e.entry_id = v_entry_id
     for update;

    if not found or v_entry.deleted_at is not null or v_entry.voided_at is not null
       or v_entry.project_id <> v_project_id then
      v_skipped_invalid := v_skipped_invalid + 1;
      v_results := v_results || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'entry_id', v_entry_id,
          'status', 'SKIPPED_INVALID',
          'reason_code', 'ENTRY_INVALID_OR_WRONG_PROJECT'
        )
      );
      continue;
    end if;

    -- Resolve bank catalog (explicit bank_id first, then Vietnamese alias lookup)
    v_raw_bank_id := nullif(pg_catalog.btrim(coalesce(v_item->>'bank_id', '')), '');
    v_raw_bank_name := nullif(pg_catalog.btrim(coalesce(v_item->>'bank_raw', v_item->>'bank_name', '')), '');
    v_bank_id := null;
    v_bank_name := v_raw_bank_name;

    if v_raw_bank_id is not null then
      select b.bank_id, b.display_name, b.active
        into v_bank_id, v_bank_name, v_bank_active
        from public.direct_entry_banks b
       where b.bank_id = v_raw_bank_id
       limit 1;

      if found then
        if not v_bank_active then
          v_bank_id := null;
          v_bank_name := coalesce(v_raw_bank_name, v_bank_name);
        end if;
      else
        v_vietqr_name := public.direct_entry_vietqr_bank_display_name(v_raw_bank_id);
        if v_vietqr_name is not null then
          insert into public.direct_entry_banks (bank_id, display_name, active)
          values (v_raw_bank_id, v_vietqr_name, true)
          on conflict (bank_id) do nothing;

          select b.bank_id, b.display_name, b.active
            into v_bank_id, v_bank_name, v_bank_active
            from public.direct_entry_banks b
           where b.bank_id = v_raw_bank_id;

          if not coalesce(v_bank_active, false) then
            v_bank_id := null;
            v_bank_name := coalesce(v_raw_bank_name, v_vietqr_name);
          end if;
        else
          v_bank_id := null;
          v_bank_name := coalesce(v_raw_bank_name, v_raw_bank_id);
        end if;
      end if;
    elsif v_raw_bank_name is not null then
      select rb.bank_id, rb.bank_name
        into v_bank_id, v_bank_name
        from public.workday_payroll__internal_resolve_vn_bank(v_raw_bank_name) rb;

      if v_bank_id is not null then
        v_vietqr_name := coalesce(public.direct_entry_vietqr_bank_display_name(v_bank_id), v_bank_name, v_bank_id);
        insert into public.direct_entry_banks (bank_id, display_name, active)
        values (v_bank_id, v_vietqr_name, true)
        on conflict (bank_id) do nothing;

        select b.active, b.display_name
          into v_bank_active, v_bank_name
          from public.direct_entry_banks b
         where b.bank_id = v_bank_id;

        if not coalesce(v_bank_active, false) then
          v_bank_id := null;
          v_bank_name := v_raw_bank_name;
        end if;
      end if;
    end if;

    select p.*
      into v_prev
      from public.direct_entry_payments p
     where p.entry_id = v_entry.entry_id
     for update;
    v_has_prev := found;

    v_has_existing_stk := v_has_prev
      and v_prev.state = 'provided'
      and nullif(pg_catalog.btrim(coalesce(v_prev.account_number, '')), '') is not null;
    v_is_overwrite := false;
    v_is_conflict := false;

    if v_has_existing_stk then
      v_existing_acct_norm := pg_catalog.regexp_replace(pg_catalog.btrim(v_prev.account_number), '[\s\-]+', '', 'g');
      if v_existing_acct_norm = v_acct_norm
         and (
           (v_prev.bank_id is not null and v_bank_id is not null and v_prev.bank_id = v_bank_id)
           or (v_prev.bank_id is null and v_bank_id is null
               and public.workday_payroll__internal_normalize_key(coalesce(v_prev.bank_name, ''))
                   = public.workday_payroll__internal_normalize_key(coalesce(v_bank_name, '')))
           or (v_bank_id is null and v_bank_name is null)
         ) then
        v_unchanged := v_unchanged + 1;
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('entry_id', v_entry.entry_id, 'status', 'UNCHANGED')
        );
        continue;
      end if;

      v_is_conflict := true;
      if not (coalesce(p_allow_overwrite, false) and coalesce((v_item->>'overwrite')::boolean, false)) then
        v_skipped_conflict := v_skipped_conflict + 1;
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('entry_id', v_entry.entry_id, 'status', 'SKIPPED_CONFLICT')
        );
        continue;
      end if;
      v_is_overwrite := true;
    end if;

    select wp.display_name
      into v_wp_name
      from public.worker_profiles wp
     where wp.worker_id = v_entry.worker_id;

    v_holder := nullif(
      pg_catalog.left(
        pg_catalog.btrim(
          coalesce(
            nullif(pg_catalog.btrim(coalesce(v_item->>'account_holder_name', '')), ''),
            v_wp_name,
            case when v_has_prev then v_prev.account_holder_name else null end,
            public.salary_advance__internal_worker_display_name(v_entry.worker_details),
            ''
          )
        ),
        256
      ),
      ''
    );

    v_bank_name := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(v_bank_name, '')), 256), '');
    v_next_version := case when v_has_prev then v_prev.version + 1 else 1 end;

    insert into public.direct_entry_payments (
      entry_id, state, account_number, bank_id, bank_name, account_holder_name, version, updated_at
    )
    values (
      v_entry.entry_id, 'provided', v_acct_norm, v_bank_id, v_bank_name, v_holder, v_next_version, v_now
    )
    on conflict (entry_id) do update
       set state = 'provided',
           account_number = excluded.account_number,
           bank_id = excluded.bank_id,
           bank_name = excluded.bank_name,
           account_holder_name = excluded.account_holder_name,
           version = public.direct_entry_payments.version + 1,
           updated_at = v_now;

    insert into public.direct_entry_audit_events (
      auth_subject, app_user_id, action, resource_ref, outcome, changed_fields
    )
    values (
      v_user.auth_subject,
      v_user.app_user_id,
      'workday_payroll_apply_bank_backfill',
      v_entry.entry_id::text,
      'APPLIED',
      array['state', 'account_number', 'bank_id', 'bank_name', 'account_holder_name']
    );

    if v_is_overwrite then
      v_overwritten := v_overwritten + 1;
      v_results := v_results || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry.entry_id, 'status', 'OVERWRITTEN', 'bank_id', v_bank_id, 'bank_name', v_bank_name)
      );
    else
      v_filled := v_filled + 1;
      v_results := v_results || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('entry_id', v_entry.entry_id, 'status', 'FILLED', 'bank_id', v_bank_id, 'bank_name', v_bank_name)
      );
    end if;
  end loop;

  return pg_catalog.jsonb_build_object(
    'project_id', v_project_id,
    'filled_count', v_filled,
    'overwritten_count', v_overwritten,
    'skipped_conflict_count', v_skipped_conflict,
    'skipped_invalid_count', v_skipped_invalid,
    'unchanged_count', v_unchanged,
    'results', v_results
  );
end;
$function$;

revoke all on function public.workday_payroll_apply_bank_backfill_v1(text, uuid, text, jsonb, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.workday_payroll_apply_bank_backfill_v1(text, uuid, text, jsonb, boolean)
  to service_role;

-- =============================================================================
-- SECTION 7: Owner Alignment & Strict Postchecks
-- =============================================================================

do $owner_align$
declare
  v_owner name;
  v_owner_oid oid;
  v_owner_bypassrls boolean;
  v_obj record;
begin
  select r.rolname, r.oid, (r.rolsuper or r.rolbypassrls)
    into v_owner, v_owner_oid, v_owner_bypassrls
    from pg_catalog.pg_class c
    join pg_catalog.pg_roles r on r.oid = c.relowner
   where c.oid = 'public.direct_entries'::pg_catalog.regclass;

  if v_owner is null or v_owner_oid is null or not coalesce(v_owner_bypassrls, false) then
    raise exception 'MIGRATION_424_OWNER_LOOKUP_FAILED';
  end if;

  if not pg_catalog.pg_has_role(current_user, v_owner_oid, 'SET') then
    return;
  end if;

  for v_obj in
    select p.oid::regprocedure as sig
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proowner is distinct from v_owner_oid
       and p.proname in (
         'direct_entry_entry_version_guard',
         'workday_payroll__internal_is_valid_factory_code',
         'workday_payroll__internal_resolve_vn_bank',
         'workday_payroll__internal_assert_project_reconciler',
         'workday_payroll__internal_recompute_batch_state',
         'workday_payroll_create_bcc_batch_v2',
         'workday_payroll_get_unified_ledger_frame_v2',
         'workday_payroll_backfill_factory_codes_v1',
         'workday_payroll_get_bcc_reconciliation_diff_v1',
         'workday_payroll_apply_bcc_offboarding_v1',
         'workday_payroll_preview_bank_backfill_v1',
         'workday_payroll_apply_bank_backfill_v1'
       )
  loop
    execute pg_catalog.format('alter function %s owner to %I', v_obj.sig, v_owner);
  end loop;
end;
$owner_align$;

do $postcheck$
declare
  v_fn text;
  v_has_grant boolean;
  v_has_svc_grant boolean;
  v_secdef boolean;
  v_sp_ok boolean;
begin
  if not exists (
    select 1
      from pg_catalog.pg_attribute a
     where a.attrelid = 'public.direct_entries'::pg_catalog.regclass
       and a.attname = 'factory_employee_code'
       and not a.attisdropped
  ) or not exists (
    select 1
      from pg_catalog.pg_attribute a
     where a.attrelid = 'public.direct_entries'::pg_catalog.regclass
       and a.attname = 'factory_employee_code_history'
       and not a.attisdropped
  ) or not exists (
    select 1
      from pg_catalog.pg_attribute a
     where a.attrelid = 'public.direct_entries'::pg_catalog.regclass
       and a.attname = 'factory_employee_code_updated_at'
       and not a.attisdropped
  ) then
    raise exception 'MIGRATION_424_DIRECT_ENTRIES_COLUMNS_FAILED';
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_constraint con
     where con.conrelid = 'public.direct_entries'::pg_catalog.regclass
       and con.conname = 'direct_entries_factory_employee_code_chk'
       and con.contype = 'c'
  ) then
    raise exception 'MIGRATION_424_FACTORY_CODE_CONSTRAINT_FAILED';
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = 'direct_entries_project_factory_code_idx'
       and c.relkind = 'i'
  ) or not exists (
    select 1
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = 'direct_entries_factory_code_history_gin_idx'
       and c.relkind = 'i'
  ) then
    raise exception 'MIGRATION_424_FACTORY_CODE_INDEX_FAILED';
  end if;

  foreach v_fn in array array[
    'workday_payroll__internal_is_valid_factory_code(text)',
    'workday_payroll__internal_resolve_vn_bank(text)',
    'workday_payroll__internal_assert_project_reconciler(text,uuid,text)',
    'workday_payroll__internal_recompute_batch_state(uuid)'
  ]
  loop
    select exists (
      select 1
        from pg_catalog.unnest(array['public', 'anon', 'authenticated', 'service_role']) as r
       where pg_catalog.has_function_privilege(r, ('public.' || v_fn)::regprocedure, 'EXECUTE')
    ) into v_has_grant;

    if v_has_grant then
      raise exception 'MIGRATION_424_INTERNAL_GRANT_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;

  foreach v_fn in array array[
    'workday_payroll_backfill_factory_codes_v1(text,uuid,uuid,jsonb,boolean)',
    'workday_payroll_get_bcc_reconciliation_diff_v1(text,uuid,uuid)',
    'workday_payroll_apply_bcc_offboarding_v1(text,uuid,uuid,jsonb,text)',
    'workday_payroll_preview_bank_backfill_v1(text,uuid,text,jsonb)',
    'workday_payroll_apply_bank_backfill_v1(text,uuid,text,jsonb,boolean)',
    'workday_payroll_create_bcc_batch_v2(text,uuid,uuid,uuid,text,uuid,text,text,text,bigint,text,text,text,jsonb,jsonb)',
    'workday_payroll_get_unified_ledger_frame_v2(text,uuid,uuid)'
  ]
  loop
    select p.prosecdef,
           ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[])))
      into v_secdef, v_sp_ok
      from pg_catalog.pg_proc p
     where p.oid = ('public.' || v_fn)::regprocedure;

    if not coalesce(v_secdef, false) or not coalesce(v_sp_ok, false) then
      raise exception 'MIGRATION_424_RPC_SECDEF_POSTCHECK_FAILED: %', v_fn;
    end if;

    select exists (
      select 1
        from pg_catalog.unnest(array['public', 'anon', 'authenticated']) as r
       where pg_catalog.has_function_privilege(r, ('public.' || v_fn)::regprocedure, 'EXECUTE')
    ) into v_has_grant;

    v_has_svc_grant := pg_catalog.has_function_privilege('service_role', ('public.' || v_fn)::regprocedure, 'EXECUTE');

    if v_has_grant or not v_has_svc_grant then
      raise exception 'MIGRATION_424_RPC_ACL_POSTCHECK_FAILED: %', v_fn;
    end if;
  end loop;
end;
$postcheck$;

commit;
