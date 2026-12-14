-- =============================================================================
-- Migration #348: Bot Telegram BI-Auto 7-Domain Executive Suite v1 (Option B2)
--
-- Scope & Security Invariants:
--   1. Preserves `bot_reporting.recruitment_summary_v1(date, date, text)` 100%
--      untouched.
--   2. Preserves kernel-level Zero Worker PII isolation (`Option B2`):
--      - `bot_reporting_owner` (NOLOGIN NOINHERIT NOBYPASSRLS) holds strictly
--        minimal column-level SELECT + narrow FOR SELECT RLS policies across
--        non-PII operational columns only.
--      - ZERO privileges on `direct_entries.worker_details`,
--        `direct_entries.general_note`, `direct_entries.employee_code`,
--        `worker_profiles.(display_name, display_name_norm, national_id_normalized,
--        national_id_kind, national_id_issued_at, national_id_issued_place,
--        date_of_birth, gender, phone, address)`,
--        `direct_entry_payments`, `worker_accounts`,
--        `salary_advance_requests.payment_destination_snapshot`,
--        `crm_contacts.full_name*`, `crm_contact_phones`,
--        `crm_conversation_messages`, `crm_contact_attempts`,
--        `organization_persons.(phone, contact_email, address)`,
--        raw GPS `latitude`/`longitude` on `attendance_checkins`,
--        `attendance_branches`, and `direct_entry_projects`,
--        `recruitment_project_briefs.manager_phone`, and
--        `recruitment_job_applications`.
--   3. Adds ONE unified, strictly-typed entry-point RPC owned by
--      `bot_reporting_owner` and granted EXECUTE ONLY to `n8n_bi_reader`:
--        `bot_reporting.executive_query_v1(p_domain text, p_params jsonb DEFAULT '{}'::jsonb) RETURNS jsonb`
--      - Pinned header: `LANGUAGE plpgsql STABLE SECURITY DEFINER`
--        `SET search_path = pg_catalog SET statement_timeout = '10s' SET lock_timeout = '2s'`
--      - Zero dynamic SQL (`0` `EXECUTE` statements); 100% static compiled
--        queries dispatched across 7 allowlisted executive domains:
--          1. `recruitment_analytics`
--          2. `workforce_snapshot`
--          3. `org_and_project_directory`
--          4. `hrp_attendance_and_leave`
--          5. `work_reports_digest`
--          6. `crm_funnel_summary`
--          7. `finance_executive_summary`
--   4. Fail-closed inline `$postcheck$` asserting zero PII column grants,
--      narrow RLS policies on all FORCE RLS tables, zero table/view/sequence
--      grants on `n8n_bi_reader`, and exact 2 executable routines for
--      `n8n_bi_reader`.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Ensure roles exist idempotently (without altering LOGIN state on active envs)
-- -----------------------------------------------------------------------------

do $ensure_bot_reporting_roles_v2$
begin
  if not exists (
    select 1
      from pg_catalog.pg_roles r
     where r.rolname = 'bot_reporting_owner'
  ) then
    create role bot_reporting_owner
      nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_roles r
     where r.rolname = 'n8n_bi_reader'
  ) then
    create role n8n_bi_reader
      nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls
      connection limit 5;
  end if;
end
$ensure_bot_reporting_roles_v2$;

-- -----------------------------------------------------------------------------
-- 2. Minimal non-PII column-level SELECT grants & narrow FOR SELECT RLS policies
--    for `bot_reporting_owner` across all 7 domains
-- -----------------------------------------------------------------------------

grant usage on schema public to bot_reporting_owner;

-- Reset table-level privileges defensively before applying exact column grants
revoke all on table
  public.direct_entries,
  public.direct_entry_submissions,
  public.direct_entry_employment_status_events,
  public.worker_profiles,
  public.direct_entry_projects,
  public.administrative_provinces,
  public.industrial_parks,
  public.direct_entry_project_manager_assignments,
  public.direct_entry_project_team_scopes,
  public.teams,
  public.direct_entry_team_leader_assignments,
  public.recruiter_team_memberships,
  public.recruiters,
  public.recruiter_provider_memberships,
  public.vendors,
  public.collaborators,
  public.direct_entry_labor_types,
  public.recruitment_project_briefs,
  public.organization_persons,
  public.organization_departments,
  public.organization_person_department_memberships,
  public.organization_account_person_links,
  public.direct_entry_app_users,
  public.direct_entry_app_user_recruiter_links,
  public.attendance_checkins,
  public.attendance_branches,
  public.attendance_branch_assignments,
  public.leave_requests,
  public.leave_request_days,
  public.leave_employee_profiles,
  public.work_report_templates,
  public.work_report_template_versions,
  public.work_report_obligations,
  public.work_report_submissions,
  public.work_report_submission_revisions,
  public.crm_contacts,
  public.crm_care_cycles,
  public.crm_lead_sources,
  public.crm_conversions,
  public.crm_conversations,
  public.crm_channel_accounts,
  public.finance_accounting_periods,
  public.vendor_finance_entries,
  public.vendor_finance_shared_advance_movements,
  public.salary_advance_requests
from bot_reporting_owner;

-- 2.1 Direct Entry & Worker Identity (ZERO worker_details, general_note, employee_code, worker PII)
grant select (
  entry_id,
  submission_id,
  project_id,
  first_work_date,
  recruiter_id,
  team_id,
  provider_type,
  vendor_id,
  collaborator_id,
  labor_type,
  worker_id,
  deleted_at,
  voided_at,
  loan_rejected_at,
  intake_confirmation_status,
  intake_confirmed_at,
  assignment_kind,
  counts_for_recruitment_kpi,
  is_ads_lead,
  ads_source_channel
) on public.direct_entries to bot_reporting_owner;

grant select (
  submission_id,
  state
) on public.direct_entry_submissions to bot_reporting_owner;

grant select (
  event_id,
  entry_id,
  status,
  effective_date,
  leave_date,
  leave_reason_text,
  version,
  supersedes_event_id
) on public.direct_entry_employment_status_events to bot_reporting_owner;

grant select (
  worker_id,
  worker_code,
  merged_into_worker_id,
  voided_at
) on public.worker_profiles to bot_reporting_owner;

-- 2.2 Projects, Geography, Authority & Catalogs (ZERO raw GPS, operational_notes, vendor/CTV phones)
grant select (
  project_id,
  display_name,
  active,
  lifecycle_status,
  priority_level,
  customer_name,
  manufacturing_industry,
  default_province_id,
  default_industrial_park_id
) on public.direct_entry_projects to bot_reporting_owner;

grant select (
  province_id,
  province_code,
  display_name,
  active
) on public.administrative_provinces to bot_reporting_owner;

grant select (
  industrial_park_id,
  industrial_park_code,
  province_id,
  display_name,
  active
) on public.industrial_parks to bot_reporting_owner;

grant select (
  assignment_id,
  project_id,
  manager_recruiter_id,
  valid_from,
  valid_to,
  revoked_at,
  is_current
) on public.direct_entry_project_manager_assignments to bot_reporting_owner;

grant select (
  mapping_id,
  project_id,
  team_id,
  valid_from,
  valid_to,
  revoked_at,
  is_current
) on public.direct_entry_project_team_scopes to bot_reporting_owner;

grant select (
  team_id,
  code,
  display_name,
  active,
  department_id
) on public.teams to bot_reporting_owner;

grant select (
  assignment_id,
  team_id,
  leader_app_user_id,
  leader_recruiter_id,
  valid_from,
  valid_to,
  is_current,
  suspended_by_account_disable
) on public.direct_entry_team_leader_assignments to bot_reporting_owner;

grant select (
  membership_id,
  recruiter_id,
  team_id,
  valid_from,
  valid_to,
  is_current
) on public.recruiter_team_memberships to bot_reporting_owner;

grant select (
  recruiter_id,
  display_name,
  active,
  personnel_code,
  personnel_position
) on public.recruiters to bot_reporting_owner;

grant select (
  membership_id,
  recruiter_id,
  provider_type,
  vendor_id,
  valid_from,
  valid_to,
  is_current
) on public.recruiter_provider_memberships to bot_reporting_owner;

grant select (
  vendor_id,
  display_name,
  active,
  tax_type
) on public.vendors to bot_reporting_owner;

grant select (
  collaborator_id,
  display_name,
  active,
  tax_type
) on public.collaborators to bot_reporting_owner;

grant select (
  labor_type_key,
  display_name,
  reporting_key,
  sort_order,
  active
) on public.direct_entry_labor_types to bot_reporting_owner;

-- 2.3 Recruitment Posts (ZERO manager_phone, ZERO recruitment_job_applications)
grant select (
  brief_id,
  project_id,
  industrial_park_id,
  status,
  published_at,
  updated_at,
  customer_name,
  manufacturing_industry,
  shift_pattern,
  expected_headcount,
  gender_requirement,
  age_min,
  age_max,
  average_income_min_vnd,
  average_income_max_vnd,
  base_salary_vnd
) on public.recruitment_project_briefs to bot_reporting_owner;

-- 2.4 HRP Internal Staff Org, Attendance & Leave (ZERO personal phone/email/address, ZERO raw GPS)
grant select (
  person_id,
  employee_code,
  full_name,
  status,
  recruiter_id,
  job_title
) on public.organization_persons to bot_reporting_owner;

grant select (
  department_id,
  system_key,
  code,
  name,
  is_active
) on public.organization_departments to bot_reporting_owner;

grant select (
  membership_id,
  person_id,
  department_id,
  started_at,
  ended_at
) on public.organization_person_department_memberships to bot_reporting_owner;

grant select (
  link_id,
  app_user_id,
  person_id,
  started_at,
  ended_at
) on public.organization_account_person_links to bot_reporting_owner;

grant select (
  app_user_id,
  enabled,
  display_name,
  authz_managed
) on public.direct_entry_app_users to bot_reporting_owner;

grant select (
  link_id,
  app_user_id,
  recruiter_id,
  verified,
  valid_from,
  valid_to,
  is_current,
  suspended_by_account_disable
) on public.direct_entry_app_user_recruiter_links to bot_reporting_owner;

grant select (
  checkin_id,
  app_user_id,
  business_date,
  sequence_in_day,
  captured_at,
  received_at,
  time_verified,
  distance_target_kind,
  branch_id_used,
  branch_code_used,
  branch_name_used,
  distance_meters,
  distance_status
) on public.attendance_checkins to bot_reporting_owner;

grant select (
  branch_id,
  branch_code,
  display_name,
  active
) on public.attendance_branches to bot_reporting_owner;

grant select (
  assignment_id,
  app_user_id,
  branch_id,
  valid_from,
  valid_to
) on public.attendance_branch_assignments to bot_reporting_owner;

grant select (
  request_id,
  app_user_id,
  status,
  pay_treatment,
  requested_units,
  submitted_at,
  decided_at,
  routed_team_name,
  routed_department_name
) on public.leave_requests to bot_reporting_owner;

grant select (
  request_day_id,
  request_id,
  app_user_id,
  leave_date,
  session_code,
  half_day_units,
  is_active,
  leave_type
) on public.leave_request_days to bot_reporting_owner;

grant select (
  app_user_id,
  employment_status
) on public.leave_employee_profiles to bot_reporting_owner;

-- 2.5 Work Reports (ZERO draft_payload_json)
grant select (
  template_id,
  template_code,
  display_name,
  default_frequency,
  status
) on public.work_report_templates to bot_reporting_owner;

grant select (
  version_id,
  template_id,
  version_no,
  status,
  requires_review,
  schema_json
) on public.work_report_template_versions to bot_reporting_owner;

grant select (
  obligation_id,
  template_id,
  template_version_id,
  assignment_id,
  assignee_app_user_id,
  snapshot_team_id,
  snapshot_team_code,
  snapshot_team_display_name,
  snapshot_group_name,
  period_type,
  period_key,
  period_start_date,
  period_end_date,
  due_at,
  is_mandatory,
  obligation_status,
  reopened_until
) on public.work_report_obligations to bot_reporting_owner;

grant select (
  submission_id,
  obligation_id,
  template_id,
  template_version_id,
  assignee_app_user_id,
  current_revision_id,
  state,
  first_submitted_at,
  latest_submitted_at,
  is_late,
  has_post_deadline_amendment,
  reviewed_at
) on public.work_report_submissions to bot_reporting_owner;

grant select (
  revision_id,
  submission_id,
  obligation_id,
  template_version_id,
  revision_no,
  payload_json,
  created_at
) on public.work_report_submission_revisions to bot_reporting_owner;

-- 2.6 CRM Funnel (ZERO crm_contacts.full_name*, ZERO crm_contact_phones, ZERO messages)
grant select (
  contact_id,
  do_not_contact,
  desired_project_id,
  created_at
) on public.crm_contacts to bot_reporting_owner;

grant select (
  care_cycle_id,
  contact_id,
  queue_state,
  stage,
  assigned_app_user_id,
  assigned_person_id,
  assigned_at,
  first_attempt_at,
  last_attempt_at,
  last_meaningful_touch_at,
  next_action_due_at,
  latest_source_channel,
  acquisition_source_channel,
  target_project_id,
  offboarding_origin_kind,
  stop_care_proposed_at,
  archived_to_stop_care,
  created_at,
  closed_at
) on public.crm_care_cycles to bot_reporting_owner;

grant select (
  lead_source_id,
  contact_id,
  care_cycle_id,
  source_channel,
  campaign_id,
  brief_id,
  captured_at
) on public.crm_lead_sources to bot_reporting_owner;

grant select (
  conversion_id,
  care_cycle_id,
  contact_id,
  marketing_owner_app_user_id,
  marketing_owner_person_id,
  match_tier,
  status,
  target_project_id,
  confirmed_at,
  created_at
) on public.crm_conversions to bot_reporting_owner;

grant select (
  conversation_id,
  channel_account_id,
  care_cycle_id,
  has_phone,
  needs_human_attention,
  handover_mode,
  human_active_until,
  waiting_agent_reply_since,
  first_agent_reply_at,
  created_at
) on public.crm_conversations to bot_reporting_owner;

grant select (
  channel_account_id,
  channel_kind,
  display_name,
  active
) on public.crm_channel_accounts to bot_reporting_owner;

-- 2.7 Vendor Finance & Salary Advance (ZERO direct_entry_payments, ZERO payment_destination_snapshot)
grant select (
  period_id,
  period_code,
  label,
  start_date,
  end_date,
  status,
  closed_at
) on public.finance_accounting_periods to bot_reporting_owner;

grant select (
  entry_id,
  vendor_id,
  collaborator_id,
  partner_kind,
  vendor_sequence,
  entry_type,
  amount_minor,
  balance_delta_minor,
  balance_before_minor,
  balance_after_minor,
  effective_date,
  due_date,
  ledger_scope,
  project_id,
  responsible_accountant_user_id,
  contract_type,
  reverses_entry_id,
  period_id
) on public.vendor_finance_entries to bot_reporting_owner;

grant select (
  movement_id,
  partner_kind,
  vendor_id,
  collaborator_id,
  vendor_advance_sequence,
  movement_type,
  amount_minor,
  balance_delta_minor,
  balance_after_minor,
  effective_date,
  project_id,
  reverses_movement_id
) on public.vendor_finance_shared_advance_movements to bot_reporting_owner;

grant select (
  request_id,
  project_id,
  requested_amount_vnd,
  request_state,
  evidence_review_state,
  payment_method,
  created_at,
  decided_at,
  handled_externally_at,
  evidence_reviewed_at
) on public.salary_advance_requests to bot_reporting_owner;

-- 2.8 Narrow FOR SELECT RLS policies for `bot_reporting_owner` on all FORCE RLS tables
drop policy if exists bot_reporting_owner_select_eligible_direct_entries on public.direct_entries;
create policy bot_reporting_owner_select_eligible_direct_entries
  on public.direct_entries
  for select
  to bot_reporting_owner
  using (
    deleted_at is null
    and voided_at is null
    and loan_rejected_at is null
  );

drop policy if exists bot_reporting_owner_select_submitted_direct_entry_submissions on public.direct_entry_submissions;
create policy bot_reporting_owner_select_submitted_direct_entry_submissions
  on public.direct_entry_submissions
  for select
  to bot_reporting_owner
  using (state = 'SUBMITTED');

drop policy if exists bot_reporting_owner_select_status_events on public.direct_entry_employment_status_events;
create policy bot_reporting_owner_select_status_events
  on public.direct_entry_employment_status_events
  for select
  to bot_reporting_owner
  using (entry_id is not null);

drop policy if exists bot_reporting_owner_select_active_worker_profiles on public.worker_profiles;
create policy bot_reporting_owner_select_active_worker_profiles
  on public.worker_profiles
  for select
  to bot_reporting_owner
  using (voided_at is null);

drop policy if exists bot_reporting_owner_select_projects on public.direct_entry_projects;
create policy bot_reporting_owner_select_projects
  on public.direct_entry_projects
  for select
  to bot_reporting_owner
  using (project_id is not null);

drop policy if exists bot_reporting_owner_select_provinces on public.administrative_provinces;
create policy bot_reporting_owner_select_provinces
  on public.administrative_provinces
  for select
  to bot_reporting_owner
  using (province_id is not null);

drop policy if exists bot_reporting_owner_select_industrial_parks on public.industrial_parks;
create policy bot_reporting_owner_select_industrial_parks
  on public.industrial_parks
  for select
  to bot_reporting_owner
  using (industrial_park_id is not null);

drop policy if exists bot_reporting_owner_select_pm_assignments on public.direct_entry_project_manager_assignments;
create policy bot_reporting_owner_select_pm_assignments
  on public.direct_entry_project_manager_assignments
  for select
  to bot_reporting_owner
  using (revoked_at is null);

drop policy if exists bot_reporting_owner_select_project_team_scopes on public.direct_entry_project_team_scopes;
create policy bot_reporting_owner_select_project_team_scopes
  on public.direct_entry_project_team_scopes
  for select
  to bot_reporting_owner
  using (revoked_at is null);

drop policy if exists bot_reporting_owner_select_teams on public.teams;
create policy bot_reporting_owner_select_teams
  on public.teams
  for select
  to bot_reporting_owner
  using (team_id is not null);

drop policy if exists bot_reporting_owner_select_team_leaders on public.direct_entry_team_leader_assignments;
create policy bot_reporting_owner_select_team_leaders
  on public.direct_entry_team_leader_assignments
  for select
  to bot_reporting_owner
  using (is_current = true and not suspended_by_account_disable);

drop policy if exists bot_reporting_owner_select_recruiter_teams on public.recruiter_team_memberships;
create policy bot_reporting_owner_select_recruiter_teams
  on public.recruiter_team_memberships
  for select
  to bot_reporting_owner
  using (membership_id is not null);

drop policy if exists bot_reporting_owner_select_recruiters on public.recruiters;
create policy bot_reporting_owner_select_recruiters
  on public.recruiters
  for select
  to bot_reporting_owner
  using (recruiter_id is not null);

drop policy if exists bot_reporting_owner_select_recruiter_providers on public.recruiter_provider_memberships;
create policy bot_reporting_owner_select_recruiter_providers
  on public.recruiter_provider_memberships
  for select
  to bot_reporting_owner
  using (membership_id is not null);

drop policy if exists bot_reporting_owner_select_vendors on public.vendors;
create policy bot_reporting_owner_select_vendors
  on public.vendors
  for select
  to bot_reporting_owner
  using (vendor_id <> '__system_vendor__');

drop policy if exists bot_reporting_owner_select_collaborators on public.collaborators;
create policy bot_reporting_owner_select_collaborators
  on public.collaborators
  for select
  to bot_reporting_owner
  using (collaborator_id <> '__system_vendor__');

drop policy if exists bot_reporting_owner_select_labor_types on public.direct_entry_labor_types;
create policy bot_reporting_owner_select_labor_types
  on public.direct_entry_labor_types
  for select
  to bot_reporting_owner
  using (labor_type_key is not null);

drop policy if exists bot_reporting_owner_select_recruitment_briefs on public.recruitment_project_briefs;
create policy bot_reporting_owner_select_recruitment_briefs
  on public.recruitment_project_briefs
  for select
  to bot_reporting_owner
  using (status in ('PUBLISHED', 'WITHDRAWN'));

drop policy if exists bot_reporting_owner_select_org_persons on public.organization_persons;
create policy bot_reporting_owner_select_org_persons
  on public.organization_persons
  for select
  to bot_reporting_owner
  using (person_id is not null);

drop policy if exists bot_reporting_owner_select_org_departments on public.organization_departments;
create policy bot_reporting_owner_select_org_departments
  on public.organization_departments
  for select
  to bot_reporting_owner
  using (department_id is not null);

drop policy if exists bot_reporting_owner_select_org_person_depts on public.organization_person_department_memberships;
create policy bot_reporting_owner_select_org_person_depts
  on public.organization_person_department_memberships
  for select
  to bot_reporting_owner
  using (ended_at is null);

drop policy if exists bot_reporting_owner_select_org_account_links on public.organization_account_person_links;
create policy bot_reporting_owner_select_org_account_links
  on public.organization_account_person_links
  for select
  to bot_reporting_owner
  using (ended_at is null);

drop policy if exists bot_reporting_owner_select_app_users on public.direct_entry_app_users;
create policy bot_reporting_owner_select_app_users
  on public.direct_entry_app_users
  for select
  to bot_reporting_owner
  using (app_user_id is not null);

drop policy if exists bot_reporting_owner_select_app_user_recruiter_links on public.direct_entry_app_user_recruiter_links;
create policy bot_reporting_owner_select_app_user_recruiter_links
  on public.direct_entry_app_user_recruiter_links
  for select
  to bot_reporting_owner
  using (verified = true);

drop policy if exists bot_reporting_owner_select_attendance_checkins on public.attendance_checkins;
create policy bot_reporting_owner_select_attendance_checkins
  on public.attendance_checkins
  for select
  to bot_reporting_owner
  using (checkin_id is not null);

drop policy if exists bot_reporting_owner_select_attendance_branches on public.attendance_branches;
create policy bot_reporting_owner_select_attendance_branches
  on public.attendance_branches
  for select
  to bot_reporting_owner
  using (branch_id is not null);

drop policy if exists bot_reporting_owner_select_attendance_branch_assignments on public.attendance_branch_assignments;
create policy bot_reporting_owner_select_attendance_branch_assignments
  on public.attendance_branch_assignments
  for select
  to bot_reporting_owner
  using (assignment_id is not null);

drop policy if exists bot_reporting_owner_select_leave_requests on public.leave_requests;
create policy bot_reporting_owner_select_leave_requests
  on public.leave_requests
  for select
  to bot_reporting_owner
  using (status in ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'));

drop policy if exists bot_reporting_owner_select_leave_request_days on public.leave_request_days;
create policy bot_reporting_owner_select_leave_request_days
  on public.leave_request_days
  for select
  to bot_reporting_owner
  using (is_active = true);

drop policy if exists bot_reporting_owner_select_leave_profiles on public.leave_employee_profiles;
create policy bot_reporting_owner_select_leave_profiles
  on public.leave_employee_profiles
  for select
  to bot_reporting_owner
  using (app_user_id is not null);

drop policy if exists bot_reporting_owner_select_wr_templates on public.work_report_templates;
create policy bot_reporting_owner_select_wr_templates
  on public.work_report_templates
  for select
  to bot_reporting_owner
  using (template_id is not null);

drop policy if exists bot_reporting_owner_select_wr_template_versions on public.work_report_template_versions;
create policy bot_reporting_owner_select_wr_template_versions
  on public.work_report_template_versions
  for select
  to bot_reporting_owner
  using (version_id is not null);

drop policy if exists bot_reporting_owner_select_wr_obligations on public.work_report_obligations;
create policy bot_reporting_owner_select_wr_obligations
  on public.work_report_obligations
  for select
  to bot_reporting_owner
  using (obligation_status in ('ACTIVE', 'EXEMPTED'));

drop policy if exists bot_reporting_owner_select_wr_submissions on public.work_report_submissions;
create policy bot_reporting_owner_select_wr_submissions
  on public.work_report_submissions
  for select
  to bot_reporting_owner
  using (submission_id is not null);

drop policy if exists bot_reporting_owner_select_wr_revisions on public.work_report_submission_revisions;
create policy bot_reporting_owner_select_wr_revisions
  on public.work_report_submission_revisions
  for select
  to bot_reporting_owner
  using (revision_id is not null);

drop policy if exists bot_reporting_owner_select_crm_contacts on public.crm_contacts;
create policy bot_reporting_owner_select_crm_contacts
  on public.crm_contacts
  for select
  to bot_reporting_owner
  using (contact_id is not null);

drop policy if exists bot_reporting_owner_select_crm_care_cycles on public.crm_care_cycles;
create policy bot_reporting_owner_select_crm_care_cycles
  on public.crm_care_cycles
  for select
  to bot_reporting_owner
  using (care_cycle_id is not null);

drop policy if exists bot_reporting_owner_select_crm_lead_sources on public.crm_lead_sources;
create policy bot_reporting_owner_select_crm_lead_sources
  on public.crm_lead_sources
  for select
  to bot_reporting_owner
  using (lead_source_id is not null);

drop policy if exists bot_reporting_owner_select_crm_conversions on public.crm_conversions;
create policy bot_reporting_owner_select_crm_conversions
  on public.crm_conversions
  for select
  to bot_reporting_owner
  using (conversion_id is not null);

drop policy if exists bot_reporting_owner_select_crm_conversations on public.crm_conversations;
create policy bot_reporting_owner_select_crm_conversations
  on public.crm_conversations
  for select
  to bot_reporting_owner
  using (conversation_id is not null);

drop policy if exists bot_reporting_owner_select_crm_channel_accounts on public.crm_channel_accounts;
create policy bot_reporting_owner_select_crm_channel_accounts
  on public.crm_channel_accounts
  for select
  to bot_reporting_owner
  using (channel_account_id is not null);

drop policy if exists bot_reporting_owner_select_finance_periods on public.finance_accounting_periods;
create policy bot_reporting_owner_select_finance_periods
  on public.finance_accounting_periods
  for select
  to bot_reporting_owner
  using (period_id is not null);

drop policy if exists bot_reporting_owner_select_vfin_entries on public.vendor_finance_entries;
create policy bot_reporting_owner_select_vfin_entries
  on public.vendor_finance_entries
  for select
  to bot_reporting_owner
  using (entry_id is not null);

drop policy if exists bot_reporting_owner_select_vfin_shared_adv on public.vendor_finance_shared_advance_movements;
create policy bot_reporting_owner_select_vfin_shared_adv
  on public.vendor_finance_shared_advance_movements
  for select
  to bot_reporting_owner
  using (movement_id is not null);

drop policy if exists bot_reporting_owner_select_salary_advance_requests on public.salary_advance_requests;
create policy bot_reporting_owner_select_salary_advance_requests
  on public.salary_advance_requests
  for select
  to bot_reporting_owner
  using (request_id is not null);

-- -----------------------------------------------------------------------------
-- 3. Switch to `bot_reporting_owner` safely under superuser or CREATEROLE
-- -----------------------------------------------------------------------------

do $prepare_bot_reporting_ownership_v2$
declare
  v_installer name := current_user;
  v_is_superuser boolean := false;
begin
  perform pg_catalog.set_config('mini_bi.bot_reporting_prev_role', v_installer, true);
  perform pg_catalog.set_config('mini_bi.bot_reporting_added_set_membership', 'false', true);

  select r.rolsuper
    into v_is_superuser
    from pg_catalog.pg_roles r
   where r.rolname = v_installer;

  if not coalesce(v_is_superuser, false) and v_installer <> 'bot_reporting_owner' then
    if not pg_catalog.pg_has_role(v_installer, 'bot_reporting_owner', 'SET') then
      if exists (
        select 1
          from pg_catalog.pg_auth_members m
         where m.member = v_installer::pg_catalog.regrole
           and m.roleid = 'bot_reporting_owner'::pg_catalog.regrole
           and m.grantor = v_installer::pg_catalog.regrole
      ) then
        raise exception 'bot_reporting migration cannot temporarily elevate existing self-granted membership on bot_reporting_owner'
          using errcode = '55000';
      end if;

      execute pg_catalog.format(
        'grant bot_reporting_owner to %I with admin false, inherit false, set true',
        v_installer
      );
      perform pg_catalog.set_config('mini_bi.bot_reporting_added_set_membership', 'true', true);
    end if;
  end if;
end
$prepare_bot_reporting_ownership_v2$;

set local role bot_reporting_owner;

-- -----------------------------------------------------------------------------
-- 4. Internal pure-SQL helpers in `bot_reporting` (ZERO execute grants to all
--    roles including `n8n_bi_reader`; callable only inside SECURITY DEFINER
--    `bot_reporting_owner` context)
-- -----------------------------------------------------------------------------

create or replace function bot_reporting._norm_words(
  p_raw text
)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  select case
    when p_raw is null then null
    else pg_catalog.btrim(
      pg_catalog.regexp_replace(
        pg_catalog.regexp_replace(
          pg_catalog.regexp_replace(
            pg_catalog.btrim(
              pg_catalog.regexp_replace(
                pg_catalog.regexp_replace(
                  pg_catalog.regexp_replace(
                    pg_catalog.regexp_replace(
                      pg_catalog.lower(
                        pg_catalog.translate(
                          normalize(p_raw, NFC),
                          'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ'
                          || 'ÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ',
                          'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd'
                          || 'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd'
                        )
                      ),
                      '[^a-z0-9]+',
                      ' ',
                      'g'
                    ),
                    '([a-z])([0-9])',
                    '\1 \2',
                    'g'
                  ),
                  '([0-9])([a-z])',
                  '\1 \2',
                  'g'
                ),
                '\s+',
                ' ',
                'g'
              )
            ),
            '\m(nhom|tem|group)\M',
            'team',
            'g'
          ),
          '\m(we|wi)\s+sum\M',
          'wesum',
          'g'
        ),
        '\mwisum\M',
        'wesum',
        'g'
      )
    )
  end;
$function$;

revoke all on function bot_reporting._norm_words(text)
  from public, anon, authenticated, service_role, n8n_bi_reader;

create or replace function bot_reporting._norm_compact(
  p_raw text
)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  select case
    when p_raw is null then null
    else pg_catalog.replace(
      pg_catalog.replace(bot_reporting._norm_words(p_raw), ' ', ''),
      'wisum',
      'wesum'
    )
  end;
$function$;

revoke all on function bot_reporting._norm_compact(text)
  from public, anon, authenticated, service_role, n8n_bi_reader;

create or replace function bot_reporting._fuzzy_match_norm(
  p_haystack text,
  p_needle_nw text,
  p_needle_nc text
)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog
as $function$
declare
  v_hw text;
  v_hc text;
begin
  if p_needle_nw is null or p_needle_nw = '' then
    return false;
  end if;
  if p_haystack is null or pg_catalog.btrim(p_haystack) = '' then
    return false;
  end if;

  v_hw := bot_reporting._norm_words(p_haystack);
  if v_hw is null or v_hw = '' then
    return false;
  end if;

  if p_needle_nw ~ '[0-9]' then
    return pg_catalog.strpos(' ' || v_hw || ' ', ' ' || p_needle_nw || ' ') > 0;
  end if;

  if pg_catalog.strpos(v_hw, p_needle_nw) > 0 then
    return true;
  end if;

  if p_needle_nc is not null and pg_catalog.length(p_needle_nc) >= 3 then
    v_hc := pg_catalog.replace(pg_catalog.replace(v_hw, ' ', ''), 'wisum', 'wesum');
    return pg_catalog.strpos(v_hc, p_needle_nc) > 0;
  end if;

  return false;
end;
$function$;

revoke all on function bot_reporting._fuzzy_match_norm(text, text, text)
  from public, anon, authenticated, service_role, n8n_bi_reader;

create or replace function bot_reporting._fuzzy_match(
  p_haystack text,
  p_needle text
)
returns boolean
language sql
immutable
set search_path = pg_catalog
as $function$
  select case
    when p_needle is null or pg_catalog.btrim(p_needle) = '' then true
    when p_haystack is null or pg_catalog.btrim(p_haystack) = '' then false
    else bot_reporting._fuzzy_match_norm(
      p_haystack,
      bot_reporting._norm_words(p_needle),
      bot_reporting._norm_compact(p_needle)
    )
  end;
$function$;

revoke all on function bot_reporting._fuzzy_match(text, text)
  from public, anon, authenticated, service_role, n8n_bi_reader;

create or replace function bot_reporting._parse_iso_date(
  p_raw text,
  p_err_code text default 'BOT_INVALID_DATE'
)
returns date
language plpgsql
immutable
set search_path = pg_catalog
as $function$
declare
  v_trimmed text := pg_catalog.btrim(coalesce(p_raw, ''));
  v_parsed date;
begin
  if v_trimmed !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception '%', p_err_code using errcode = '22023';
  end if;

  begin
    v_parsed := v_trimmed::date;
  exception when others then
    raise exception '%', p_err_code using errcode = '22023';
  end;

  if pg_catalog.to_char(v_parsed, 'YYYY-MM-DD') <> v_trimmed then
    raise exception '%', p_err_code using errcode = '22023';
  end if;

  return v_parsed;
end;
$function$;

revoke all on function bot_reporting._parse_iso_date(text, text)
  from public, anon, authenticated, service_role, n8n_bi_reader;

create or replace function bot_reporting._classify_leave_reason(
  p_raw text
)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  select case
    when nullif(pg_catalog.btrim(coalesce(p_raw, '')), '') is null then 'missing_or_unknown'
    when pg_catalog.lower(pg_catalog.btrim(p_raw)) ~ '^(chưa rõ|chua ro|không rõ|khong ro|chưa xác định|chua xac dinh|không xác định|khong xac dinh|chưa biết|chua biet|không biết|khong biet|n/a|na|-|\?|\.+)$'
      or pg_catalog.lower(pg_catalog.btrim(p_raw)) ~ '(chưa rõ lý do|chua ro ly do|không rõ lý do|khong ro ly do)'
      then 'missing_or_unknown'
    when pg_catalog.lower(pg_catalog.btrim(p_raw)) ~ '(gia đình|gia dinh|cá nhân|ca nhan|việc riêng|viec rieng|con nhỏ|con nho|chăm con|cham con|chăm bố|cham bo|chăm mẹ|cham me|kết hôn|ket hon|đám cưới|dam cuoi|thai sản|thai san|sinh con|về quê|ve que)'
      then 'personal_or_family'
    when pg_catalog.lower(pg_catalog.btrim(p_raw)) ~ '(sức khỏe|suc khoe|ốm đau|om dau|bị ốm|bi om|bệnh|benh|tai nạn|tai nan|điều trị|dieu tri|nhập viện|nhap vien|khám bệnh|kham benh|đau lưng|dau lung|dị ứng|di ung|không đủ sức|khong du suc)'
      then 'health'
    when pg_catalog.lower(pg_catalog.btrim(p_raw)) ~ '(lương|luong|thu nhập|thu nhap|chế độ|che do|phụ cấp|phu cap|thưởng|thuong|bảo hiểm|bao hiem|bhxh|công nợ|cong no|chậm lương|cham luong)'
      then 'compensation_or_benefits'
    when pg_catalog.lower(pg_catalog.btrim(p_raw)) ~ '(ca đêm|ca dem|xoay ca|tăng ca|tang ca|áp lực|ap luc|nặng nhọc|nang nhoc|vất vả|vat va|môi trường|moi truong|không hợp việc|khong hop viec|không phù hợp|khong phu hop|tiếng ồn|tieng on|đứng nhiều|dung nhieu|công việc nặng|cong viec nang)'
      then 'work_conditions_or_shift'
    when pg_catalog.lower(pg_catalog.btrim(p_raw)) ~ '(xa nhà|xa nha|đi lại|di lai|chỗ ở|cho o|phòng trọ|phong tro|nhà trọ|nha tro|chuyển chỗ|chuyen cho|chuyển nhà|chuyen nha|xe đưa đón|xe dua don|tuyến xe|tuyen xe|khoảng cách|khoang cach)'
      then 'relocation_or_distance'
    when pg_catalog.lower(pg_catalog.btrim(p_raw)) ~ '(hết hạn|het han|hết hợp đồng|het hop dong|kết thúc dự án|ket thuc du an|kết thúc đợt|ket thuc dot|hết việc|het viec|giảm sản lượng|giam san luong|cắt giảm|cat giam|hoàn thành đợt|hoan thanh dot|hết thời vụ|het thoi vu)'
      then 'contract_or_project_end'
    when pg_catalog.lower(pg_catalog.btrim(p_raw)) ~ '(kỷ luật|ky luat|vi phạm|vi pham|tự ý nghỉ|tu y nghi|bỏ việc|bo viec|không báo trước|khong bao truoc|không đạt|khong dat|sa thải|sa thai|nghỉ quá ngày|nghi qua ngay|nội quy|noi quy)'
      then 'discipline_or_performance'
    when pg_catalog.lower(pg_catalog.btrim(p_raw)) ~ '(đi học|di hoc|nhập học|nhap hoc|nhập ngũ|nhap ngu|nghĩa vụ|nghia vu|chuyển công ty|chuyen cong ty|công việc mới|cong viec moi|tìm việc khác|tim viec khac|đổi nghề|doi nghe)'
      then 'other_career_or_study'
    else 'unclassified_free_text'
  end;
$function$;

revoke all on function bot_reporting._classify_leave_reason(text)
  from public, anon, authenticated, service_role, n8n_bi_reader;

create or replace function bot_reporting._format_work_report_snippet(
  p_schema_json jsonb,
  p_payload_json jsonb
)
returns text
language sql
immutable
set search_path = pg_catalog
as $function$
  with schema_fields as (
    select
      sec.sec_ord,
      fld.fld_ord,
      fld.val->>'field_key' as field_key,
      coalesce(nullif(pg_catalog.btrim(fld.val->>'label'), ''), fld.val->>'field_key') as field_label,
      fld.val->>'field_type' as field_type,
      coalesce(fld.val->'options', '[]'::jsonb) as options_json,
      p_payload_json -> (fld.val->>'field_key') as raw_val
    from pg_catalog.jsonb_array_elements(
      case
        when pg_catalog.jsonb_typeof(p_schema_json->'sections') = 'array' then p_schema_json->'sections'
        else '[]'::jsonb
      end
    ) with ordinality as sec(val, sec_ord)
    cross join lateral pg_catalog.jsonb_array_elements(
      case
        when pg_catalog.jsonb_typeof(sec.val->'fields') = 'array' then sec.val->'fields'
        else '[]'::jsonb
      end
    ) with ordinality as fld(val, fld_ord)
    where pg_catalog.jsonb_typeof(p_payload_json) = 'object'
      and (p_payload_json ? (fld.val->>'field_key'))
      and pg_catalog.jsonb_typeof(p_payload_json -> (fld.val->>'field_key')) <> 'null'
  ),
  rendered_fields as (
    select
      sf.sec_ord,
      sf.fld_ord,
      sf.field_key,
      sf.field_label,
      case
        when pg_catalog.jsonb_typeof(sf.raw_val) = 'boolean' then
          case when (sf.raw_val #>> '{}')::boolean then 'Có' else 'Không' end
        when sf.field_type = 'single_select' and pg_catalog.jsonb_typeof(sf.raw_val) = 'string' then
          coalesce(
            (
              select opt.val->>'label'
                from pg_catalog.jsonb_array_elements(
                  case when pg_catalog.jsonb_typeof(sf.options_json) = 'array' then sf.options_json else '[]'::jsonb end
                ) as opt(val)
               where opt.val->>'option_key' = (sf.raw_val #>> '{}')
               limit 1
            ),
            sf.raw_val #>> '{}'
          )
        when pg_catalog.jsonb_typeof(sf.raw_val) = 'array' then
          coalesce(
            (
              select pg_catalog.string_agg(
                coalesce(
                  (
                    select opt.val->>'label'
                      from pg_catalog.jsonb_array_elements(
                        case when pg_catalog.jsonb_typeof(sf.options_json) = 'array' then sf.options_json else '[]'::jsonb end
                      ) as opt(val)
                     where opt.val->>'option_key' = elem.item_text
                     limit 1
                  ),
                  elem.item_text
                ),
                ', ' order by elem.ord
              )
              from pg_catalog.jsonb_array_elements_text(sf.raw_val) with ordinality as elem(item_text, ord)
            ),
            ''
          )
        else
          coalesce(sf.raw_val #>> '{}', '')
      end as val_text
    from schema_fields sf
  ),
  non_empty_rendered as (
    select rf.sec_ord, rf.fld_ord, rf.field_key, rf.field_label, pg_catalog.btrim(rf.val_text) as val_text
      from rendered_fields rf
     where pg_catalog.btrim(coalesce(rf.val_text, '')) <> ''
  ),
  raw_joined as (
    select coalesce(
      (
        select pg_catalog.string_agg(
          ner.field_label || ': ' || ner.val_text,
          '; ' order by ner.sec_ord asc, ner.fld_ord asc, ner.field_key asc
        )
        from non_empty_rendered ner
      ),
      (
        select pg_catalog.string_agg(
          kv.key || ': ' || pg_catalog.btrim(kv.value),
          '; ' order by kv.key asc
        )
        from pg_catalog.jsonb_each_text(
          case when pg_catalog.jsonb_typeof(p_payload_json) = 'object' then p_payload_json else '{}'::jsonb end
        ) as kv(key, value)
        where pg_catalog.btrim(coalesce(kv.value, '')) <> ''
      ),
      ''
    ) as txt
  ),
  sanitized as (
    select pg_catalog.btrim(
      pg_catalog.regexp_replace(
        pg_catalog.regexp_replace(
          pg_catalog.regexp_replace(
            rj.txt,
            '[\x00-\x1F\x7F]+',
            ' ',
            'g'
          ),
          '(^|[^0-9])[0-9]{9,12}([^0-9]|$)',
          '\1[REDACTED]\2',
          'g'
        ),
        '\s+',
        ' ',
        'g'
      )
    ) as clean_txt
    from raw_joined rj
  )
  select case
    when pg_catalog.char_length(s.clean_txt) > 500 then pg_catalog.left(s.clean_txt, 497) || '...'
    else s.clean_txt
  end
  from sanitized s;
$function$;

revoke all on function bot_reporting._format_work_report_snippet(jsonb, jsonb)
  from public, anon, authenticated, service_role, n8n_bi_reader;

-- -----------------------------------------------------------------------------
-- 5. Unified 7-Domain Executive Entry-Point RPC:
--    `bot_reporting.executive_query_v1(p_domain text, p_params jsonb DEFAULT '{}'::jsonb)`
--    Zero dynamic SQL; owned by `bot_reporting_owner`; EXECUTE ONLY for `n8n_bi_reader`
-- -----------------------------------------------------------------------------

create or replace function bot_reporting.executive_query_v1(
  p_domain text,
  p_params jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
set statement_timeout = '10s'
set lock_timeout = '2s'
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_today_vn date := (v_now at time zone 'Asia/Ho_Chi_Minh')::date;
  v_month_start_vn date := pg_catalog.date_trunc('month', v_today_vn::timestamp)::date;
  v_generated_at_vn text := pg_catalog.to_char(v_now at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI:SS');
  v_domain text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_domain, '')));
  v_allowed_keys text[];
  v_max_limit integer := 100;
  v_default_limit integer := 25;
  v_limit integer;
  v_search text := null;
  v_search_nw text := null;
  v_search_nc text := null;
  v_from_date date := null;
  v_to_date date := null;
  v_date date := null;
  v_as_of_date date := null;
  v_period_days integer := null;
  v_has_from boolean := false;
  v_has_to boolean := false;
  v_has_date boolean := false;
  v_provider text := 'all';
  v_group_by text := null;
  v_topic text := null;
  v_mode text := null;
  v_source_channel text := 'all';
  v_late_after_hhmm text := '08:00';
  v_late_after_time time := '08:00:00'::time;
  v_include_zero boolean := false;
  v_compare_prev boolean := false;
  v_include_leave boolean := true;
  v_prev_from date := null;
  v_prev_to date := null;
  v_result jsonb;
begin
  -- 5.1 Strict domain & top-level params object validation
  if v_domain not in (
    'recruitment_analytics',
    'workforce_snapshot',
    'org_and_project_directory',
    'hrp_attendance_and_leave',
    'work_reports_digest',
    'crm_funnel_summary',
    'finance_executive_summary'
  ) then
    raise exception 'BOT_INVALID_DOMAIN' using errcode = '22023';
  end if;

  if p_params is null or pg_catalog.jsonb_typeof(p_params) <> 'object' then
    raise exception 'BOT_INVALID_PARAMS' using errcode = '22023';
  end if;

  case v_domain
    when 'recruitment_analytics' then
      v_allowed_keys := array[
        'from_date', 'to_date', 'provider', 'group_by',
        'search', 'include_zero', 'compare_previous_period', 'limit'
      ];
      v_max_limit := 100;
      v_default_limit := 25;
    when 'workforce_snapshot' then
      v_allowed_keys := array[
        'search', 'group_by', 'from_date', 'to_date', 'limit'
      ];
      v_max_limit := 100;
      v_default_limit := 25;
    when 'org_and_project_directory' then
      v_allowed_keys := array[
        'topic', 'search', 'from_date', 'to_date', 'limit'
      ];
      v_max_limit := 100;
      v_default_limit := 25;
    when 'hrp_attendance_and_leave' then
      v_allowed_keys := array[
        'date', 'late_after_hhmm', 'search', 'include_leave', 'limit'
      ];
      v_max_limit := 100;
      v_default_limit := 25;
    when 'work_reports_digest' then
      v_allowed_keys := array[
        'date', 'from_date', 'to_date', 'search', 'mode', 'limit'
      ];
      v_max_limit := 50;
      v_default_limit := 20;
    when 'crm_funnel_summary' then
      v_allowed_keys := array[
        'from_date', 'to_date', 'source_channel', 'search', 'limit'
      ];
      v_max_limit := 100;
      v_default_limit := 20;
    when 'finance_executive_summary' then
      v_allowed_keys := array[
        'topic', 'from_date', 'to_date', 'search', 'limit'
      ];
      v_max_limit := 50;
      v_default_limit := 20;
  end case;

  if exists (
    select 1
      from pg_catalog.jsonb_object_keys(p_params) as k(key_name)
     where not (k.key_name = any(v_allowed_keys))
  ) then
    raise exception 'BOT_UNKNOWN_PARAM_KEY' using errcode = '22023';
  end if;

  -- 5.2 Common shared parameter validation (`search`, `limit`, `from_date`, `to_date`, `date`)
  if p_params ? 'search' and pg_catalog.jsonb_typeof(p_params->'search') <> 'null' then
    if pg_catalog.jsonb_typeof(p_params->'search') <> 'string' then
      raise exception 'BOT_INVALID_SEARCH' using errcode = '22023';
    end if;
    if (p_params->>'search') ~ '[\x00-\x1F\x7F]' then
      raise exception 'BOT_INVALID_SEARCH' using errcode = '22023';
    end if;
    v_search := nullif(pg_catalog.btrim(p_params->>'search'), '');
    if v_search is not null and pg_catalog.char_length(v_search) > 120 then
      raise exception 'BOT_INVALID_SEARCH' using errcode = '22023';
    end if;
    if v_search is not null then
      v_search_nw := bot_reporting._norm_words(v_search);
      v_search_nc := pg_catalog.replace(pg_catalog.replace(v_search_nw, ' ', ''), 'wisum', 'wesum');
    end if;
  end if;

  v_limit := v_default_limit;
  if p_params ? 'limit' and pg_catalog.jsonb_typeof(p_params->'limit') <> 'null' then
    if pg_catalog.jsonb_typeof(p_params->'limit') <> 'number'
       or (p_params->>'limit') !~ '^[0-9]{1,4}$' then
      raise exception 'BOT_INVALID_LIMIT' using errcode = '22023';
    end if;
    v_limit := (p_params->>'limit')::integer;
    if v_limit < 1 or v_limit > v_max_limit then
      raise exception 'BOT_INVALID_LIMIT' using errcode = '22023';
    end if;
  end if;

  if p_params ? 'from_date' then
    if pg_catalog.jsonb_typeof(p_params->'from_date') <> 'string' then
      raise exception 'BOT_INVALID_DATE_RANGE' using errcode = '22023';
    end if;
    v_from_date := bot_reporting._parse_iso_date(p_params->>'from_date', 'BOT_INVALID_DATE_RANGE');
    v_has_from := true;
  end if;

  if p_params ? 'to_date' then
    if pg_catalog.jsonb_typeof(p_params->'to_date') <> 'string' then
      raise exception 'BOT_INVALID_DATE_RANGE' using errcode = '22023';
    end if;
    v_to_date := bot_reporting._parse_iso_date(p_params->>'to_date', 'BOT_INVALID_DATE_RANGE');
    v_has_to := true;
  end if;

  if p_params ? 'date' then
    if pg_catalog.jsonb_typeof(p_params->'date') <> 'string' then
      raise exception 'BOT_INVALID_DATE' using errcode = '22023';
    end if;
    v_date := bot_reporting._parse_iso_date(p_params->>'date', 'BOT_INVALID_DATE');
    v_has_date := true;
  end if;

  -- ===========================================================================
  -- DOMAIN 1: `recruitment_analytics`
  -- ===========================================================================
  if v_domain = 'recruitment_analytics' then
    if v_has_from <> v_has_to then
      raise exception 'BOT_INVALID_DATE_RANGE' using errcode = '22023';
    end if;
    if not v_has_from then
      v_from_date := v_month_start_vn;
      v_to_date := v_today_vn;
    end if;
    if v_from_date > v_to_date then
      raise exception 'BOT_INVALID_DATE_RANGE' using errcode = '22023';
    end if;
    if ((v_to_date - v_from_date)::bigint + 1) > 366 then
      raise exception 'BOT_DATE_RANGE_EXCEEDED' using errcode = '22023';
    end if;
    v_period_days := (v_to_date - v_from_date + 1)::integer;

    if p_params ? 'provider' and pg_catalog.jsonb_typeof(p_params->'provider') <> 'null' then
      if pg_catalog.jsonb_typeof(p_params->'provider') <> 'string' then
        raise exception 'BOT_INVALID_PROVIDER' using errcode = '22023';
      end if;
      v_provider := pg_catalog.lower(pg_catalog.btrim(p_params->>'provider'));
    else
      v_provider := 'all';
    end if;
    if v_provider not in ('all', 'hrp_direct', 'hrp_ctv', 'vendor') then
      raise exception 'BOT_INVALID_PROVIDER' using errcode = '22023';
    end if;

    if p_params ? 'group_by' and pg_catalog.jsonb_typeof(p_params->'group_by') <> 'null' then
      if pg_catalog.jsonb_typeof(p_params->'group_by') <> 'string' then
        raise exception 'BOT_INVALID_GROUP_BY' using errcode = '22023';
      end if;
      v_group_by := pg_catalog.lower(pg_catalog.btrim(p_params->>'group_by'));
    else
      v_group_by := 'summary';
    end if;
    if v_group_by not in ('summary', 'date', 'project', 'team', 'recruiter', 'vendor', 'labor_type') then
      raise exception 'BOT_INVALID_GROUP_BY' using errcode = '22023';
    end if;

    if p_params ? 'include_zero' and pg_catalog.jsonb_typeof(p_params->'include_zero') <> 'null' then
      if pg_catalog.jsonb_typeof(p_params->'include_zero') <> 'boolean' then
        raise exception 'BOT_INVALID_PARAM_TYPE' using errcode = '22023';
      end if;
      v_include_zero := (p_params->>'include_zero')::boolean;
    end if;

    if p_params ? 'compare_previous_period' and pg_catalog.jsonb_typeof(p_params->'compare_previous_period') <> 'null' then
      if pg_catalog.jsonb_typeof(p_params->'compare_previous_period') <> 'boolean' then
        raise exception 'BOT_INVALID_PARAM_TYPE' using errcode = '22023';
      end if;
      v_compare_prev := (p_params->>'compare_previous_period')::boolean;
    end if;

    v_prev_from := v_from_date - v_period_days;
    v_prev_to := v_from_date - 1;

    with matching_projects as materialized (
      select p.project_id
        from public.direct_entry_projects p
       where v_search is not null
         and (
           bot_reporting._fuzzy_match_norm(p.project_id, v_search_nw, v_search_nc)
           or bot_reporting._fuzzy_match_norm(p.display_name, v_search_nw, v_search_nc)
           or bot_reporting._fuzzy_match_norm(p.customer_name, v_search_nw, v_search_nc)
         )
    ),
    matching_teams as materialized (
      select t.team_id
        from public.teams t
       where v_search is not null
         and (
           bot_reporting._fuzzy_match_norm(t.code, v_search_nw, v_search_nc)
           or bot_reporting._fuzzy_match_norm(t.display_name, v_search_nw, v_search_nc)
         )
    ),
    matching_recruiters as materialized (
      select r.recruiter_id
        from public.recruiters r
       where v_search is not null
         and (
           bot_reporting._fuzzy_match_norm(r.display_name, v_search_nw, v_search_nc)
           or bot_reporting._fuzzy_match_norm(r.personnel_code, v_search_nw, v_search_nc)
         )
    ),
    matching_vendors as materialized (
      select vnd.vendor_id
        from public.vendors vnd
       where v_search is not null
         and vnd.vendor_id <> '__system_vendor__'
         and bot_reporting._fuzzy_match_norm(vnd.display_name, v_search_nw, v_search_nc)
    ),
    matching_collaborators as materialized (
      select ctv.collaborator_id
        from public.collaborators ctv
       where v_search is not null
         and ctv.collaborator_id <> '__system_vendor__'
         and bot_reporting._fuzzy_match_norm(ctv.display_name, v_search_nw, v_search_nc)
    ),
    kpi_entries as materialized (
      select
        e.entry_id,
        coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date) as eff_date,
        e.project_id,
        e.team_id,
        e.recruiter_id,
        e.provider_type,
        e.vendor_id,
        e.collaborator_id,
        e.labor_type,
        e.assignment_kind,
        coalesce(e.is_ads_lead, false) as is_ads_lead,
        e.ads_source_channel,
        case
          when e.provider_type = 'vendor' then 'vendor'
          when e.provider_type = 'hrp' and e.collaborator_id is not null then 'hrp_ctv'
          else 'hrp_direct'
        end as channel_key
      from public.direct_entries e
      join public.direct_entry_submissions s on s.submission_id = e.submission_id
      join public.direct_entry_projects p on p.project_id = e.project_id
      join public.recruiters r on r.recruiter_id = e.recruiter_id
      where s.state = 'SUBMITTED'
        and e.deleted_at is null
        and e.voided_at is null
        and e.loan_rejected_at is null
        and e.intake_confirmation_status = 'CONFIRMED'
        and e.counts_for_recruitment_kpi = true
        and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date)
            between (case when v_compare_prev then v_prev_from else v_from_date end) and v_to_date
        and (
          v_provider = 'all'
          or (v_provider = 'hrp_direct' and e.provider_type = 'hrp' and e.collaborator_id is null)
          or (v_provider = 'hrp_ctv' and e.provider_type = 'hrp' and e.collaborator_id is not null)
          or (v_provider = 'vendor' and e.provider_type = 'vendor')
        )
        and (
          v_search is null
          or e.project_id in (select mp.project_id from matching_projects mp)
          or e.team_id in (select mt.team_id from matching_teams mt)
          or e.recruiter_id in (select mr.recruiter_id from matching_recruiters mr)
          or e.vendor_id in (select mv.vendor_id from matching_vendors mv)
          or e.collaborator_id in (select mc.collaborator_id from matching_collaborators mc)
        )
    ),
    cur_rows as materialized (
      select * from kpi_entries ke where ke.eff_date between v_from_date and v_to_date
    ),
    prev_rows as materialized (
      select * from kpi_entries ke where v_compare_prev and ke.eff_date between v_prev_from and v_prev_to
    ),
    daily_counts as materialized (
      select cr.eff_date as hire_date, pg_catalog.count(*)::integer as day_count
        from cur_rows cr
       group by cr.eff_date
    ),
    cur_agg as materialized (
      select
        pg_catalog.count(*)::integer as total_hired,
        pg_catalog.count(*) filter (where cr.assignment_kind = 'TEMPORARY_LOAN')::integer as temporary_loan_hired_count,
        pg_catalog.count(*) filter (where cr.channel_key = 'hrp_direct')::integer as hrp_direct_count,
        pg_catalog.count(*) filter (where cr.channel_key = 'hrp_direct' and not cr.is_ads_lead)::integer as hrp_direct_self_count,
        pg_catalog.count(*) filter (where cr.channel_key = 'hrp_direct' and cr.is_ads_lead)::integer as hrp_direct_ads_count,
        pg_catalog.count(*) filter (where cr.channel_key = 'hrp_direct' and cr.is_ads_lead and cr.ads_source_channel = 'ZALO_OA')::integer as ads_zalo_oa_count,
        pg_catalog.count(*) filter (where cr.channel_key = 'hrp_direct' and cr.is_ads_lead and cr.ads_source_channel = 'FACEBOOK')::integer as ads_facebook_count,
        pg_catalog.count(*) filter (where cr.channel_key = 'hrp_ctv')::integer as hrp_ctv_count,
        pg_catalog.count(*) filter (where cr.channel_key = 'vendor')::integer as vendor_count
      from cur_rows cr
    ),
    summary_stats as (
      select
        ca.total_hired,
        (select pg_catalog.count(*)::integer from daily_counts) as active_days_count,
        pg_catalog.round(
          (ca.total_hired::numeric / v_period_days::numeric),
          2
        )::double precision as avg_daily_count,
        coalesce((select pg_catalog.max(dc.day_count) from daily_counts dc), 0)::integer as peak_daily_count,
        (
          select pg_catalog.to_char(dc.hire_date, 'YYYY-MM-DD')
            from daily_counts dc
           order by dc.day_count desc, dc.hire_date asc
           limit 1
        ) as peak_date,
        ca.temporary_loan_hired_count,
        ca.hrp_direct_count,
        ca.hrp_direct_self_count,
        ca.hrp_direct_ads_count,
        ca.ads_zalo_oa_count,
        ca.ads_facebook_count,
        ca.hrp_ctv_count,
        ca.vendor_count,
        (select pg_catalog.count(*)::integer from prev_rows) as prev_total_hired
      from cur_agg ca
    ),
    grouped_universe as materialized (
      -- Date grouping
      select
        pg_catalog.to_char(dc.hire_date, 'YYYY-MM-DD') as code,
        pg_catalog.to_char(dc.hire_date, 'YYYY-MM-DD') as display_name,
        null::text as extra_label,
        dc.day_count as hired_count,
        null::integer as prev_hired_count
      from daily_counts dc
      where v_group_by = 'date'

      union all

      -- Project grouping (supports include_zero over active projects)
      select
        p.project_id as code,
        p.display_name as display_name,
        p.lifecycle_status as extra_label,
        coalesce(cur_p.cnt, 0)::integer as hired_count,
        case when v_compare_prev then coalesce(prv_p.cnt, 0)::integer else null::integer end as prev_hired_count
      from public.direct_entry_projects p
      left join (
        select cr.project_id, pg_catalog.count(*)::integer as cnt
          from cur_rows cr
         group by cr.project_id
      ) cur_p on cur_p.project_id = p.project_id
      left join (
        select pr.project_id, pg_catalog.count(*)::integer as cnt
          from prev_rows pr
         group by pr.project_id
      ) prv_p on prv_p.project_id = p.project_id
      where v_group_by = 'project'
        and (
          coalesce(cur_p.cnt, 0) > 0
          or (
            v_include_zero
            and p.active = true
            and (
              v_search is null
              or p.project_id in (select mp.project_id from matching_projects mp)
            )
          )
        )

      union all

      -- Team grouping (supports include_zero over active non-vendor teams)
      select
        t.code as code,
        t.display_name as display_name,
        case when t.active then 'ACTIVE' else 'INACTIVE' end as extra_label,
        coalesce(cur_t.cnt, 0)::integer as hired_count,
        case when v_compare_prev then coalesce(prv_t.cnt, 0)::integer else null::integer end as prev_hired_count
      from public.teams t
      left join (
        select cr.team_id, pg_catalog.count(*)::integer as cnt
          from cur_rows cr
         group by cr.team_id
      ) cur_t on cur_t.team_id = t.team_id
      left join (
        select pr.team_id, pg_catalog.count(*)::integer as cnt
          from prev_rows pr
         group by pr.team_id
      ) prv_t on prv_t.team_id = t.team_id
      where v_group_by = 'team'
        and t.code <> '__system_vendor__'
        and (
          coalesce(cur_t.cnt, 0) > 0
          or (
            v_include_zero
            and t.active = true
            and (
              v_search is null
              or t.team_id in (select mt.team_id from matching_teams mt)
            )
          )
        )

      union all

      -- Recruiter grouping (supports include_zero over active HRP recruiting staff)
      select
        coalesce(r.personnel_code, op.employee_code, '') as code,
        r.display_name as display_name,
        tm_cur.team_name as extra_label,
        coalesce(cur_r.cnt, 0)::integer as hired_count,
        case when v_compare_prev then coalesce(prv_r.cnt, 0)::integer else null::integer end as prev_hired_count
      from public.recruiters r
      left join public.organization_persons op
        on op.recruiter_id = r.recruiter_id
      left join lateral (
        select tm.team_id, tm.display_name as team_name, tm.code as team_code
          from public.recruiter_team_memberships rtm
          join public.teams tm on tm.team_id = rtm.team_id and tm.code <> '__system_vendor__'
         where rtm.recruiter_id = r.recruiter_id
           and rtm.is_current = true
         order by rtm.valid_from desc, rtm.membership_id desc
         limit 1
      ) tm_cur on true
      left join (
        select cr.recruiter_id, pg_catalog.count(*)::integer as cnt
          from cur_rows cr
         group by cr.recruiter_id
      ) cur_r on cur_r.recruiter_id = r.recruiter_id
      left join (
        select pr.recruiter_id, pg_catalog.count(*)::integer as cnt
          from prev_rows pr
         group by pr.recruiter_id
      ) prv_r on prv_r.recruiter_id = r.recruiter_id
      where v_group_by = 'recruiter'
        and (
          coalesce(cur_r.cnt, 0) > 0
          or (
            v_include_zero
            and r.active = true
            and (op.person_id is null or op.status = 'ACTIVE')
            and exists (
              select 1
                from public.recruiter_provider_memberships rpm
               where rpm.recruiter_id = r.recruiter_id
                 and rpm.is_current = true
                 and (
                   (v_provider = 'vendor' and rpm.provider_type = 'vendor')
                   or (v_provider <> 'vendor' and rpm.provider_type = 'hrp')
                 )
            )
            and (
              v_search is null
              or r.recruiter_id in (select mr.recruiter_id from matching_recruiters mr)
              or bot_reporting._fuzzy_match_norm(op.employee_code, v_search_nw, v_search_nc)
              or tm_cur.team_id in (select mt.team_id from matching_teams mt)
            )
          )
        )

      union all

      -- Vendor grouping (supports include_zero over active vendors)
      select
        v.vendor_id as code,
        v.display_name as display_name,
        case when v.active then 'ACTIVE' else 'INACTIVE' end as extra_label,
        coalesce(cur_v.cnt, 0)::integer as hired_count,
        case when v_compare_prev then coalesce(prv_v.cnt, 0)::integer else null::integer end as prev_hired_count
      from public.vendors v
      left join (
        select cr.vendor_id, pg_catalog.count(*)::integer as cnt
          from cur_rows cr
         where cr.vendor_id is not null
         group by cr.vendor_id
      ) cur_v on cur_v.vendor_id = v.vendor_id
      left join (
        select pr.vendor_id, pg_catalog.count(*)::integer as cnt
          from prev_rows pr
         where pr.vendor_id is not null
         group by pr.vendor_id
      ) prv_v on prv_v.vendor_id = v.vendor_id
      where v_group_by = 'vendor'
        and v.vendor_id <> '__system_vendor__'
        and (
          coalesce(cur_v.cnt, 0) > 0
          or (
            v_include_zero
            and v.active = true
            and (
              v_search is null
              or v.vendor_id in (select mv.vendor_id from matching_vendors mv)
              or bot_reporting._fuzzy_match_norm(v.vendor_id, v_search_nw, v_search_nc)
            )
          )
        )

      union all

      -- Labor type grouping
      select
        lt.labor_type_key as code,
        lt.display_name as display_name,
        lt.reporting_key as extra_label,
        coalesce(cur_lt.cnt, 0)::integer as hired_count,
        case when v_compare_prev then coalesce(prv_lt.cnt, 0)::integer else null::integer end as prev_hired_count
      from public.direct_entry_labor_types lt
      left join (
        select cr.labor_type, pg_catalog.count(*)::integer as cnt
          from cur_rows cr
         group by cr.labor_type
      ) cur_lt on cur_lt.labor_type = lt.labor_type_key
      left join (
        select pr.labor_type, pg_catalog.count(*)::integer as cnt
          from prev_rows pr
         group by pr.labor_type
      ) prv_lt on prv_lt.labor_type = lt.labor_type_key
      where v_group_by = 'labor_type'
        and (coalesce(cur_lt.cnt, 0) > 0 or (v_include_zero and lt.active = true))
    )
    select pg_catalog.jsonb_build_object(
      'schema_version', 'bot_reporting.executive_query.v1',
      'domain', v_domain,
      'generated_at_vn', v_generated_at_vn,
      'timezone', 'Asia/Ho_Chi_Minh',
      'filters', pg_catalog.jsonb_build_object(
        'from_date', pg_catalog.to_char(v_from_date, 'YYYY-MM-DD'),
        'to_date', pg_catalog.to_char(v_to_date, 'YYYY-MM-DD'),
        'period_days', v_period_days,
        'provider', v_provider,
        'group_by', v_group_by,
        'search', v_search,
        'include_zero', v_include_zero,
        'compare_previous_period', v_compare_prev,
        'limit', v_limit
      ),
      'kpi_definition', pg_catalog.jsonb_build_object(
        'entity', 'eligible_submitted_direct_entries',
        'hired_rule', 'confirmed_and_counts_for_recruitment_kpi_v2'
      ),
      'summary', pg_catalog.jsonb_build_object(
        'total_hired', ss.total_hired,
        'active_days_count', ss.active_days_count,
        'avg_daily_count', ss.avg_daily_count,
        'peak_daily_count', ss.peak_daily_count,
        'peak_date', ss.peak_date,
        'temporary_loan_hired_count', ss.temporary_loan_hired_count,
        'by_channel', pg_catalog.jsonb_build_object(
          'hrp_direct', ss.hrp_direct_count,
          'hrp_direct_self', ss.hrp_direct_self_count,
          'hrp_direct_ads', ss.hrp_direct_ads_count,
          'ads_zalo_oa', ss.ads_zalo_oa_count,
          'ads_facebook', ss.ads_facebook_count,
          'hrp_ctv', ss.hrp_ctv_count,
          'vendor', ss.vendor_count
        ),
        'entities_with_hires_count', (
          select pg_catalog.count(*)::integer from grouped_universe gu where gu.hired_count > 0
        ),
        'zero_hire_entities_count', case
          when v_include_zero then (
            select pg_catalog.count(*)::integer from grouped_universe gu where gu.hired_count = 0
          )
          else null
        end
      ),
      'previous_period', case
        when v_compare_prev then pg_catalog.jsonb_build_object(
          'from_date', pg_catalog.to_char(v_prev_from, 'YYYY-MM-DD'),
          'to_date', pg_catalog.to_char(v_prev_to, 'YYYY-MM-DD'),
          'period_days', v_period_days,
          'total_hired', ss.prev_total_hired,
          'avg_daily_count', pg_catalog.round((ss.prev_total_hired::numeric / v_period_days::numeric), 2)::double precision,
          'delta_hired', (ss.total_hired - ss.prev_total_hired),
          'delta_pct', case
            when ss.prev_total_hired > 0 then
              pg_catalog.round(((ss.total_hired - ss.prev_total_hired)::numeric * 100.0 / ss.prev_total_hired::numeric), 1)::double precision
            else null
          end
        )
        else null
      end,
      'daily_series', coalesce(
        (
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'date', pg_catalog.to_char(dc2.hire_date, 'YYYY-MM-DD'),
              'count', dc2.day_count
            )
            order by dc2.hire_date asc
          )
          from daily_counts dc2
        ),
        '[]'::jsonb
      ),
      'items', case
        when v_group_by = 'summary' then '[]'::jsonb
        else coalesce(
          (
            select pg_catalog.jsonb_agg(sub.item)
              from (
                select pg_catalog.jsonb_build_object(
                  'code', nullif(gu.code, ''),
                  'display_name', gu.display_name,
                  'context', gu.extra_label,
                  'hired_count', gu.hired_count,
                  'previous_hired_count', gu.prev_hired_count,
                  'delta_hired', case
                    when gu.prev_hired_count is not null then (gu.hired_count - gu.prev_hired_count)
                    else null
                  end
                ) as item
                from grouped_universe gu
                order by
                  case when v_group_by = 'date' then 0 else gu.hired_count end desc,
                  case when v_group_by = 'date' then gu.code else gu.display_name end asc,
                  gu.code asc
                limit v_limit
              ) sub
          ),
          '[]'::jsonb
        )
      end,
      'zero_hire_items', case
        when v_include_zero and v_group_by not in ('summary', 'date') then coalesce(
          (
            select pg_catalog.jsonb_agg(sub0.item)
              from (
                select pg_catalog.jsonb_build_object(
                  'code', nullif(gu0.code, ''),
                  'display_name', gu0.display_name,
                  'context', gu0.extra_label,
                  'hired_count', 0,
                  'previous_hired_count', gu0.prev_hired_count
                ) as item
                from grouped_universe gu0
                where gu0.hired_count = 0
                order by gu0.display_name asc, gu0.code asc
                limit v_limit
              ) sub0
          ),
          '[]'::jsonb
        )
        else '[]'::jsonb
      end
    )
    into v_result
    from summary_stats ss;

    return v_result;
  end if;

  -- ===========================================================================
  -- DOMAIN 2: `workforce_snapshot`
  -- ===========================================================================
  if v_domain = 'workforce_snapshot' then
    if not v_has_from and not v_has_to then
      v_from_date := v_month_start_vn;
      v_to_date := v_today_vn;
    elsif v_has_from and not v_has_to then
      v_to_date := greatest(v_today_vn, v_from_date);
    elsif not v_has_from and v_has_to then
      v_from_date := pg_catalog.date_trunc('month', v_to_date::timestamp)::date;
    end if;
    if v_from_date > v_to_date then
      raise exception 'BOT_INVALID_DATE_RANGE' using errcode = '22023';
    end if;
    if ((v_to_date - v_from_date)::bigint + 1) > 366 then
      raise exception 'BOT_DATE_RANGE_EXCEEDED' using errcode = '22023';
    end if;
    v_as_of_date := v_to_date;

    if p_params ? 'group_by' and pg_catalog.jsonb_typeof(p_params->'group_by') <> 'null' then
      if pg_catalog.jsonb_typeof(p_params->'group_by') <> 'string' then
        raise exception 'BOT_INVALID_GROUP_BY' using errcode = '22023';
      end if;
      v_group_by := pg_catalog.lower(pg_catalog.btrim(p_params->>'group_by'));
    else
      v_group_by := 'project';
    end if;
    if v_group_by not in ('project', 'team', 'provider', 'multi_project_workers') then
      raise exception 'BOT_INVALID_GROUP_BY' using errcode = '22023';
    end if;

    with matching_projects as materialized (
      select
        p.project_id,
        (
          v_search is null
          or bot_reporting._fuzzy_match_norm(p.project_id, v_search_nw, v_search_nc)
          or bot_reporting._fuzzy_match_norm(p.display_name, v_search_nw, v_search_nc)
        ) as matches_id_or_name
      from public.direct_entry_projects p
      where v_search is null
         or bot_reporting._fuzzy_match_norm(p.project_id, v_search_nw, v_search_nc)
         or bot_reporting._fuzzy_match_norm(p.display_name, v_search_nw, v_search_nc)
         or bot_reporting._fuzzy_match_norm(p.customer_name, v_search_nw, v_search_nc)
    ),
    matching_all_teams as materialized (
      select t.team_id, t.code as team_code, t.display_name as team_name, t.active
        from public.teams t
       where v_search is null
          or bot_reporting._fuzzy_match_norm(t.code, v_search_nw, v_search_nc)
          or bot_reporting._fuzzy_match_norm(t.display_name, v_search_nw, v_search_nc)
    ),
    matching_teams as materialized (
      select mat.team_id, mat.team_code, mat.team_name, mat.active
        from matching_all_teams mat
       where mat.team_code <> '__system_vendor__'
    ),
    team_scoped_projects as materialized (
      select distinct mt.team_id, p_id.project_id
        from matching_teams mt
        join (
          select s.team_id, s.project_id
            from public.direct_entry_project_team_scopes s
           where s.is_current = true
             and s.revoked_at is null
             and s.valid_to is null
          union
          select rtm.team_id, pma.project_id
            from public.direct_entry_project_manager_assignments pma
            join public.recruiter_team_memberships rtm
              on rtm.recruiter_id = pma.manager_recruiter_id
             and rtm.is_current = true
           where pma.is_current = true
             and pma.revoked_at is null
        ) p_id on p_id.team_id = mt.team_id
    ),
    latest_ev as materialized (
      select distinct on (ev.entry_id)
        ev.entry_id,
        ev.status,
        ev.effective_date,
        ev.leave_date,
        ev.leave_reason_text
      from public.direct_entry_employment_status_events ev
      where ev.effective_date <= v_as_of_date
        and not exists (
          select 1
            from public.direct_entry_employment_status_events sup
           where sup.supersedes_event_id = ev.event_id
        )
      order by ev.entry_id, ev.effective_date desc, ev.version desc
    ),
    episodes as materialized (
      select
        e.entry_id,
        e.project_id,
        p.display_name as project_name,
        p.lifecycle_status as project_lifecycle_status,
        e.team_id,
        e.recruiter_id,
        e.provider_type,
        e.vendor_id,
        e.collaborator_id,
        e.assignment_kind,
        e.intake_confirmation_status,
        e.first_work_date,
        coalesce(wp.merged_into_worker_id, e.worker_id) as canonical_worker_id,
        case
          when e.provider_type = 'vendor' then 'vendor'
          when e.provider_type = 'hrp' and e.collaborator_id is not null then 'hrp_ctv'
          else 'hrp_direct'
        end as channel_key,
        case
          when e.first_work_date > v_as_of_date then 'FUTURE'
          when le.status in ('ON', 'UNCONFIRMED', 'OFF') then le.status
          else 'UNKNOWN'
        end as as_of_status,
        case
          when e.first_work_date <= v_as_of_date
               and le.status = 'OFF'
               and coalesce(le.leave_date, le.effective_date) between v_from_date and v_to_date
            then true
          else false
        end as is_off_in_period,
        case
          when e.first_work_date <= v_as_of_date and le.status = 'OFF'
            then le.leave_reason_text
          else null
        end as off_leave_reason_text
      from public.direct_entries e
      join public.direct_entry_submissions s on s.submission_id = e.submission_id
      join public.direct_entry_projects p on p.project_id = e.project_id
      left join public.worker_profiles wp on wp.worker_id = e.worker_id
      left join latest_ev le on le.entry_id = e.entry_id
      where s.state = 'SUBMITTED'
        and e.deleted_at is null
        and e.voided_at is null
        and e.loan_rejected_at is null
    ),
    filtered_episodes as materialized (
      select ep.*
        from episodes ep
       where v_search is null
          or (
            v_group_by <> 'team'
            and (
              ep.project_id in (select mp.project_id from matching_projects mp)
              or ep.team_id in (select mat.team_id from matching_all_teams mat)
            )
          )
          or (
            v_group_by = 'team'
            and (
              ep.team_id in (select mt.team_id from matching_teams mt)
              or ep.project_id in (select tsp.project_id from team_scoped_projects tsp)
            )
          )
    ),
    overall_agg as (
      select
        pg_catalog.count(*) filter (where fe.as_of_status = 'ON')::integer as working_on_total,
        pg_catalog.count(*) filter (where fe.as_of_status = 'ON' and fe.intake_confirmation_status = 'CONFIRMED')::integer as working_on_confirmed,
        pg_catalog.count(*) filter (where fe.as_of_status = 'ON' and fe.intake_confirmation_status = 'PENDING')::integer as working_on_pending_confirmation,
        pg_catalog.count(*) filter (where fe.as_of_status = 'ON' and fe.assignment_kind = 'TEMPORARY_LOAN')::integer as working_temporary_loan,
        pg_catalog.count(*) filter (where fe.as_of_status = 'UNCONFIRMED')::integer as unconfirmed_waiting,
        pg_catalog.count(*) filter (where fe.as_of_status = 'OFF')::integer as off_total_as_of,
        pg_catalog.count(*) filter (where fe.is_off_in_period)::integer as off_in_period,
        pg_catalog.count(*) filter (where fe.as_of_status = 'FUTURE')::integer as future_episode_count
      from filtered_episodes fe
    ),
    leave_reason_agg as (
      select coalesce(
        pg_catalog.jsonb_object_agg(lr.cat, lr.cnt),
        '{}'::jsonb
      ) as in_period_reasons
      from (
        select
          coalesce(bot_reporting._classify_leave_reason(fe.off_leave_reason_text), 'missing_or_unknown') as cat,
          pg_catalog.count(*)::integer as cnt
        from filtered_episodes fe
        where fe.is_off_in_period
        group by coalesce(bot_reporting._classify_leave_reason(fe.off_leave_reason_text), 'missing_or_unknown')
      ) lr
    ),
    multi_workers as materialized (
      select
        cwp.worker_code,
        pg_catalog.count(distinct ep.project_id)::integer as active_projects_count,
        pg_catalog.count(*)::integer as active_episodes_count,
        pg_catalog.bool_or(ep.assignment_kind = 'TEMPORARY_LOAN') as has_temporary_loan,
        pg_catalog.jsonb_agg(distinct ep.project_name order by ep.project_name) as projects
      from episodes ep
      join public.worker_profiles cwp
        on cwp.worker_id = ep.canonical_worker_id
       and cwp.voided_at is null
      where ep.as_of_status = 'ON'
        and ep.canonical_worker_id is not null
      group by cwp.worker_id, cwp.worker_code
      having pg_catalog.count(distinct ep.project_id) >= 2
         and (
           v_search is null
           or bot_reporting._fuzzy_match_norm(cwp.worker_code, v_search_nw, v_search_nc)
           or pg_catalog.bool_or(
             ep.project_id in (
               select mp.project_id
                 from matching_projects mp
                where mp.matches_id_or_name
             )
           )
         )
    )
    select pg_catalog.jsonb_build_object(
      'schema_version', 'bot_reporting.executive_query.v1',
      'domain', v_domain,
      'generated_at_vn', v_generated_at_vn,
      'timezone', 'Asia/Ho_Chi_Minh',
      'filters', pg_catalog.jsonb_build_object(
        'as_of_date', pg_catalog.to_char(v_as_of_date, 'YYYY-MM-DD'),
        'from_date', pg_catalog.to_char(v_from_date, 'YYYY-MM-DD'),
        'to_date', pg_catalog.to_char(v_to_date, 'YYYY-MM-DD'),
        'group_by', v_group_by,
        'search', v_search,
        'limit', v_limit
      ),
      'summary', pg_catalog.jsonb_build_object(
        'working_on_total', oa.working_on_total,
        'working_on_confirmed', oa.working_on_confirmed,
        'working_on_pending_confirmation', oa.working_on_pending_confirmation,
        'working_temporary_loan', oa.working_temporary_loan,
        'unconfirmed_waiting', oa.unconfirmed_waiting,
        'off_in_period', oa.off_in_period,
        'off_total_as_of', oa.off_total_as_of,
        'future_episode_count', oa.future_episode_count,
        'multi_project_workers_count', (select pg_catalog.count(*)::integer from multi_workers),
        'leave_reasons_in_period', lra.in_period_reasons
      ),
      'items', case
        when v_group_by = 'project' then coalesce(
          (
            select pg_catalog.jsonb_agg(sub_p.item)
              from (
                select pg_catalog.jsonb_build_object(
                  'project_code', p.project_id,
                  'project_name', p.display_name,
                  'lifecycle_status', p.lifecycle_status,
                  'working_on_total', pg_catalog.count(fe.entry_id) filter (where fe.as_of_status = 'ON')::integer,
                  'working_on_confirmed', pg_catalog.count(fe.entry_id) filter (where fe.as_of_status = 'ON' and fe.intake_confirmation_status = 'CONFIRMED')::integer,
                  'working_on_pending_confirmation', pg_catalog.count(fe.entry_id) filter (where fe.as_of_status = 'ON' and fe.intake_confirmation_status = 'PENDING')::integer,
                  'working_temporary_loan', pg_catalog.count(fe.entry_id) filter (where fe.as_of_status = 'ON' and fe.assignment_kind = 'TEMPORARY_LOAN')::integer,
                  'unconfirmed_waiting', pg_catalog.count(fe.entry_id) filter (where fe.as_of_status = 'UNCONFIRMED')::integer,
                  'off_in_period', pg_catalog.count(fe.entry_id) filter (where fe.is_off_in_period)::integer,
                  'off_total_as_of', pg_catalog.count(fe.entry_id) filter (where fe.as_of_status = 'OFF')::integer,
                  'by_channel', pg_catalog.jsonb_build_object(
                    'hrp_direct', pg_catalog.count(fe.entry_id) filter (where fe.as_of_status = 'ON' and fe.channel_key = 'hrp_direct')::integer,
                    'hrp_ctv', pg_catalog.count(fe.entry_id) filter (where fe.as_of_status = 'ON' and fe.channel_key = 'hrp_ctv')::integer,
                    'vendor', pg_catalog.count(fe.entry_id) filter (where fe.as_of_status = 'ON' and fe.channel_key = 'vendor')::integer
                  )
                ) as item
                from public.direct_entry_projects p
                left join filtered_episodes fe on fe.project_id = p.project_id
                where (
                  v_search is not null
                  and p.project_id in (select mp.project_id from matching_projects mp)
                ) or (
                  v_search is null and fe.entry_id is not null
                )
                group by p.project_id, p.display_name, p.lifecycle_status
                order by
                  pg_catalog.count(fe.entry_id) filter (where fe.as_of_status = 'ON') desc,
                  p.display_name asc
                limit v_limit
              ) sub_p
          ),
          '[]'::jsonb
        )
        when v_group_by = 'provider' then coalesce(
          (
            select pg_catalog.jsonb_agg(sub_pr.item order by sub_pr.ord asc)
              from (
                select
                  ch.ord,
                  pg_catalog.jsonb_build_object(
                    'channel_key', ch.k,
                    'channel_label', ch.lbl,
                    'working_on_total', pg_catalog.count(fe.entry_id) filter (where fe.as_of_status = 'ON')::integer,
                    'working_on_confirmed', pg_catalog.count(fe.entry_id) filter (where fe.as_of_status = 'ON' and fe.intake_confirmation_status = 'CONFIRMED')::integer,
                    'working_on_pending_confirmation', pg_catalog.count(fe.entry_id) filter (where fe.as_of_status = 'ON' and fe.intake_confirmation_status = 'PENDING')::integer,
                    'working_temporary_loan', pg_catalog.count(fe.entry_id) filter (where fe.as_of_status = 'ON' and fe.assignment_kind = 'TEMPORARY_LOAN')::integer,
                    'unconfirmed_waiting', pg_catalog.count(fe.entry_id) filter (where fe.as_of_status = 'UNCONFIRMED')::integer,
                    'off_in_period', pg_catalog.count(fe.entry_id) filter (where fe.is_off_in_period)::integer
                  ) as item
                  from (
                    values
                      ('hrp_direct', 'HRP Trực tiếp', 1),
                      ('hrp_ctv', 'HRP Cộng tác viên', 2),
                      ('vendor', 'Vendor', 3)
                  ) as ch(k, lbl, ord)
                  left join filtered_episodes fe on fe.channel_key = ch.k
                 group by ch.k, ch.lbl, ch.ord
              ) sub_pr
          ),
          '[]'::jsonb
        )
        when v_group_by = 'multi_project_workers' then coalesce(
          (
            select pg_catalog.jsonb_agg(sub_mw.item)
              from (
                select pg_catalog.jsonb_build_object(
                  'worker_code', mw.worker_code,
                  'active_projects_count', mw.active_projects_count,
                  'active_episodes_count', mw.active_episodes_count,
                  'has_temporary_loan', mw.has_temporary_loan,
                  'projects', mw.projects
                ) as item
                from multi_workers mw
                order by mw.active_projects_count desc, mw.active_episodes_count desc, mw.worker_code asc
                limit v_limit
              ) sub_mw
          ),
          '[]'::jsonb
        )
        else '[]'::jsonb
      end,
      'by_managed_or_scoped_projects', case
        when v_group_by = 'team' then coalesce(
          (
            select pg_catalog.jsonb_agg(sub_tp.item)
              from (
                select pg_catalog.jsonb_build_object(
                  'team_code', mt.team_code,
                  'team_name', mt.team_name,
                  'active', mt.active,
                  'scoped_projects_count', pg_catalog.count(distinct tsp.project_id)::integer,
                  'projects', coalesce(
                    (
                      select pg_catalog.jsonb_agg(prj.display_name order by prj.display_name)
                        from team_scoped_projects tsp2
                        join public.direct_entry_projects prj on prj.project_id = tsp2.project_id
                       where tsp2.team_id = mt.team_id
                    ),
                    '[]'::jsonb
                  ),
                  'working_on_total', pg_catalog.count(ep.entry_id) filter (where ep.as_of_status = 'ON')::integer,
                  'working_on_confirmed', pg_catalog.count(ep.entry_id) filter (where ep.as_of_status = 'ON' and ep.intake_confirmation_status = 'CONFIRMED')::integer,
                  'working_on_pending_confirmation', pg_catalog.count(ep.entry_id) filter (where ep.as_of_status = 'ON' and ep.intake_confirmation_status = 'PENDING')::integer,
                  'working_temporary_loan', pg_catalog.count(ep.entry_id) filter (where ep.as_of_status = 'ON' and ep.assignment_kind = 'TEMPORARY_LOAN')::integer,
                  'unconfirmed_waiting', pg_catalog.count(ep.entry_id) filter (where ep.as_of_status = 'UNCONFIRMED')::integer,
                  'off_in_period', pg_catalog.count(ep.entry_id) filter (where ep.is_off_in_period)::integer
                ) as item
                from matching_teams mt
                left join team_scoped_projects tsp on tsp.team_id = mt.team_id
                left join episodes ep on ep.project_id = tsp.project_id
                where mt.active = true or ep.entry_id is not null
                group by mt.team_id, mt.team_code, mt.team_name, mt.active
                order by
                  pg_catalog.count(ep.entry_id) filter (where ep.as_of_status = 'ON') desc,
                  mt.team_name asc
                limit v_limit
              ) sub_tp
          ),
          '[]'::jsonb
        )
        else null
      end,
      'by_team_recruiters', case
        when v_group_by = 'team' then coalesce(
          (
            select pg_catalog.jsonb_agg(sub_tr.item)
              from (
                select pg_catalog.jsonb_build_object(
                  'team_code', mt.team_code,
                  'team_name', mt.team_name,
                  'active', mt.active,
                  'working_on_total', pg_catalog.count(ep.entry_id) filter (where ep.as_of_status = 'ON')::integer,
                  'working_on_confirmed', pg_catalog.count(ep.entry_id) filter (where ep.as_of_status = 'ON' and ep.intake_confirmation_status = 'CONFIRMED')::integer,
                  'working_on_pending_confirmation', pg_catalog.count(ep.entry_id) filter (where ep.as_of_status = 'ON' and ep.intake_confirmation_status = 'PENDING')::integer,
                  'working_temporary_loan', pg_catalog.count(ep.entry_id) filter (where ep.as_of_status = 'ON' and ep.assignment_kind = 'TEMPORARY_LOAN')::integer,
                  'unconfirmed_waiting', pg_catalog.count(ep.entry_id) filter (where ep.as_of_status = 'UNCONFIRMED')::integer,
                  'off_in_period', pg_catalog.count(ep.entry_id) filter (where ep.is_off_in_period)::integer
                ) as item
                from matching_teams mt
                left join episodes ep on ep.team_id = mt.team_id
                where mt.active = true or ep.entry_id is not null
                group by mt.team_id, mt.team_code, mt.team_name, mt.active
                order by
                  pg_catalog.count(ep.entry_id) filter (where ep.as_of_status = 'ON') desc,
                  mt.team_name asc
                limit v_limit
              ) sub_tr
          ),
          '[]'::jsonb
        )
        else null
      end
    )
    into v_result
    from overall_agg oa
    cross join leave_reason_agg lra;

    return v_result;
  end if;

  -- ===========================================================================
  -- DOMAIN 3: `org_and_project_directory`
  -- ===========================================================================
  if v_domain = 'org_and_project_directory' then
    if not v_has_from and not v_has_to then
      v_from_date := v_month_start_vn;
      v_to_date := v_today_vn;
    elsif v_has_from and not v_has_to then
      v_to_date := greatest(v_today_vn, v_from_date);
    elsif not v_has_from and v_has_to then
      v_from_date := pg_catalog.date_trunc('month', v_to_date::timestamp)::date;
    end if;
    if v_from_date > v_to_date then
      raise exception 'BOT_INVALID_DATE_RANGE' using errcode = '22023';
    end if;
    if ((v_to_date - v_from_date)::bigint + 1) > 366 then
      raise exception 'BOT_DATE_RANGE_EXCEEDED' using errcode = '22023';
    end if;

    if p_params ? 'topic' and pg_catalog.jsonb_typeof(p_params->'topic') <> 'null' then
      if pg_catalog.jsonb_typeof(p_params->'topic') <> 'string' then
        raise exception 'BOT_INVALID_TOPIC' using errcode = '22023';
      end if;
      v_topic := pg_catalog.lower(pg_catalog.btrim(p_params->>'topic'));
    else
      v_topic := 'projects';
    end if;
    if v_topic not in ('projects', 'managers', 'teams', 'vendors', 'recruitment_posts') then
      raise exception 'BOT_INVALID_TOPIC' using errcode = '22023';
    end if;

    with latest_ev as materialized (
      select distinct on (ev.entry_id)
        ev.entry_id,
        ev.status,
        ev.effective_date,
        ev.leave_date
      from public.direct_entry_employment_status_events ev
      where ev.effective_date <= v_today_vn
        and not exists (
          select 1
            from public.direct_entry_employment_status_events sup
           where sup.supersedes_event_id = ev.event_id
        )
      order by ev.entry_id, ev.effective_date desc, ev.version desc
    ),
    ep_stats as materialized (
      select
        e.entry_id,
        e.project_id,
        e.recruiter_id,
        e.team_id,
        e.vendor_id,
        (
          e.first_work_date <= v_today_vn
          and le.status = 'ON'
        ) as is_working_on,
        (
          e.first_work_date <= v_today_vn
          and le.status = 'OFF'
          and coalesce(le.leave_date, le.effective_date) between v_from_date and v_to_date
        ) as is_off_in_period,
        (
          e.intake_confirmation_status = 'CONFIRMED'
          and e.counts_for_recruitment_kpi = true
          and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date)
              between v_from_date and v_to_date
        ) as is_hired_in_period
      from public.direct_entries e
      join public.direct_entry_submissions s on s.submission_id = e.submission_id
      left join latest_ev le on le.entry_id = e.entry_id
      where s.state = 'SUBMITTED'
        and e.deleted_at is null
        and e.voided_at is null
        and e.loan_rejected_at is null
    ),
    proj_agg as materialized (
      select
        es.project_id,
        pg_catalog.count(*) filter (where es.is_working_on)::integer as working_on_count,
        pg_catalog.count(*) filter (where es.is_hired_in_period)::integer as period_hired_count,
        pg_catalog.count(*) filter (where es.is_off_in_period)::integer as off_in_period_count
      from ep_stats es
      group by es.project_id
    ),
    rec_agg as materialized (
      select
        es.recruiter_id,
        pg_catalog.count(*) filter (where es.is_working_on)::integer as working_on_count,
        pg_catalog.count(*) filter (where es.is_hired_in_period)::integer as period_hired_count
      from ep_stats es
      group by es.recruiter_id
    ),
    team_agg as materialized (
      select
        es.team_id,
        pg_catalog.count(*) filter (where es.is_working_on)::integer as working_on_count,
        pg_catalog.count(*) filter (where es.is_hired_in_period)::integer as period_hired_count
      from ep_stats es
      where es.team_id is not null
      group by es.team_id
    ),
    vnd_agg as materialized (
      select
        es.vendor_id,
        pg_catalog.count(*) filter (where es.is_working_on)::integer as working_on_count,
        pg_catalog.count(*) filter (where es.is_hired_in_period)::integer as period_hired_count
      from ep_stats es
      where es.vendor_id is not null
      group by es.vendor_id
    )
    select pg_catalog.jsonb_build_object(
      'schema_version', 'bot_reporting.executive_query.v1',
      'domain', v_domain,
      'generated_at_vn', v_generated_at_vn,
      'timezone', 'Asia/Ho_Chi_Minh',
      'filters', pg_catalog.jsonb_build_object(
        'topic', v_topic,
        'search', v_search,
        'from_date', pg_catalog.to_char(v_from_date, 'YYYY-MM-DD'),
        'to_date', pg_catalog.to_char(v_to_date, 'YYYY-MM-DD'),
        'limit', v_limit
      ),
      'summary', case
        when v_topic = 'projects' then (
          select pg_catalog.jsonb_build_object(
            'total_projects', pg_catalog.count(*)::integer,
            'active_projects', pg_catalog.count(*) filter (where p.active)::integer,
            'inactive_projects', pg_catalog.count(*) filter (where not p.active)::integer
          )
          from public.direct_entry_projects p
        )
        when v_topic = 'managers' then (
          select pg_catalog.jsonb_build_object(
            'active_project_managers_count', pg_catalog.count(distinct pma.manager_recruiter_id)::integer,
            'managed_projects_count', pg_catalog.count(distinct pma.project_id)::integer
          )
          from public.direct_entry_project_manager_assignments pma
          where pma.is_current = true and pma.revoked_at is null
        )
        when v_topic = 'teams' then (
          select pg_catalog.jsonb_build_object(
            'active_teams_count', pg_catalog.count(*) filter (where t.active)::integer,
            'inactive_teams_count', pg_catalog.count(*) filter (where not t.active)::integer
          )
          from public.teams t
          where t.code <> '__system_vendor__'
        )
        when v_topic = 'vendors' then pg_catalog.jsonb_build_object(
          'active_vendors_count', (
            select pg_catalog.count(*)::integer from public.vendors v where v.vendor_id <> '__system_vendor__' and v.active = true
          ),
          'inactive_vendors_count', (
            select pg_catalog.count(*)::integer from public.vendors v where v.vendor_id <> '__system_vendor__' and v.active = false
          ),
          'active_collaborators_count', (
            select pg_catalog.count(*)::integer from public.collaborators c where c.collaborator_id <> '__system_vendor__' and c.active = true
          )
        )
        else (
          select pg_catalog.jsonb_build_object(
            'published_open_count', pg_catalog.count(*) filter (where b.status = 'PUBLISHED')::integer,
            'withdrawn_count', pg_catalog.count(*) filter (where b.status = 'WITHDRAWN')::integer,
            'total_expected_headcount_open', coalesce(
              pg_catalog.sum(b.expected_headcount) filter (where b.status = 'PUBLISHED'),
              0
            )::bigint
          )
          from public.recruitment_project_briefs b
        )
      end,
      'items', case
        when v_topic = 'projects' then coalesce(
          (
            select pg_catalog.jsonb_agg(sub_prj.item)
              from (
                select pg_catalog.jsonb_build_object(
                  'project_code', p.project_id,
                  'project_name', p.display_name,
                  'customer_name', p.customer_name,
                  'manufacturing_industry', p.manufacturing_industry,
                  'lifecycle_status', p.lifecycle_status,
                  'priority_level', p.priority_level,
                  'province_name', ap.display_name,
                  'industrial_park_name', ip.display_name,
                  'working_on_count', coalesce(pa.working_on_count, 0),
                  'period_hired_count', coalesce(pa.period_hired_count, 0),
                  'off_in_period_count', coalesce(pa.off_in_period_count, 0),
                  'open_recruitment_posts_count', (
                    select pg_catalog.count(*)::integer
                      from public.recruitment_project_briefs b
                     where b.project_id = p.project_id
                       and b.status = 'PUBLISHED'
                  ),
                  'managers', coalesce(
                    (
                      select pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'manager_name', coalesce(op.full_name, r.display_name),
                          'personnel_code', coalesce(op.employee_code, r.personnel_code)
                        )
                        order by coalesce(op.full_name, r.display_name) asc
                      )
                      from public.direct_entry_project_manager_assignments pma
                      join public.recruiters r on r.recruiter_id = pma.manager_recruiter_id
                      left join public.organization_persons op on op.recruiter_id = r.recruiter_id
                      where pma.project_id = p.project_id
                        and pma.is_current = true
                        and pma.revoked_at is null
                    ),
                    '[]'::jsonb
                  ),
                  'scoped_teams', coalesce(
                    (
                      select pg_catalog.jsonb_agg(tm.display_name order by tm.display_name)
                        from public.direct_entry_project_team_scopes pts
                        join public.teams tm on tm.team_id = pts.team_id and tm.code <> '__system_vendor__'
                       where pts.project_id = p.project_id
                         and pts.is_current = true
                         and pts.revoked_at is null
                         and pts.valid_to is null
                    ),
                    '[]'::jsonb
                  )
                ) as item
                from public.direct_entry_projects p
                left join public.administrative_provinces ap on ap.province_id = p.default_province_id
                left join public.industrial_parks ip on ip.industrial_park_id = p.default_industrial_park_id
                left join proj_agg pa on pa.project_id = p.project_id
                where v_search is null
                   or bot_reporting._fuzzy_match_norm(p.project_id, v_search_nw, v_search_nc)
                   or bot_reporting._fuzzy_match_norm(p.display_name, v_search_nw, v_search_nc)
                   or bot_reporting._fuzzy_match_norm(p.customer_name, v_search_nw, v_search_nc)
                   or bot_reporting._fuzzy_match_norm(ap.display_name, v_search_nw, v_search_nc)
                   or bot_reporting._fuzzy_match_norm(ip.display_name, v_search_nw, v_search_nc)
                   or exists (
                     select 1
                       from public.direct_entry_project_manager_assignments pma2
                       join public.recruiters r2 on r2.recruiter_id = pma2.manager_recruiter_id
                       left join public.organization_persons op2 on op2.recruiter_id = r2.recruiter_id
                      where pma2.project_id = p.project_id
                        and pma2.is_current = true
                        and pma2.revoked_at is null
                        and (
                          bot_reporting._fuzzy_match_norm(r2.display_name, v_search_nw, v_search_nc)
                          or bot_reporting._fuzzy_match_norm(op2.full_name, v_search_nw, v_search_nc)
                          or bot_reporting._fuzzy_match_norm(op2.employee_code, v_search_nw, v_search_nc)
                        )
                   )
                order by p.active desc, coalesce(pa.working_on_count, 0) desc, p.display_name asc
                limit v_limit
              ) sub_prj
          ),
          '[]'::jsonb
        )
        when v_topic = 'managers' then coalesce(
          (
            select pg_catalog.jsonb_agg(sub_mgr.item)
              from (
                select pg_catalog.jsonb_build_object(
                  'manager_name', coalesce(op.full_name, r.display_name),
                  'personnel_code', coalesce(op.employee_code, r.personnel_code),
                  'team_name', (
                    select tm.display_name
                      from public.recruiter_team_memberships rtm
                      join public.teams tm on tm.team_id = rtm.team_id and tm.code <> '__system_vendor__'
                     where rtm.recruiter_id = r.recruiter_id
                       and rtm.is_current = true
                     order by rtm.valid_from desc
                     limit 1
                  ),
                  'managed_projects_count', pg_catalog.count(distinct p.project_id)::integer,
                  'total_working_on_count', coalesce(pg_catalog.sum(coalesce(pa.working_on_count, 0)), 0)::integer,
                  'total_period_hired_count', coalesce(pg_catalog.sum(coalesce(pa.period_hired_count, 0)), 0)::integer,
                  'total_off_in_period_count', coalesce(pg_catalog.sum(coalesce(pa.off_in_period_count, 0)), 0)::integer,
                  'own_recruited_in_period_count', coalesce(max(ra.period_hired_count), 0)::integer,
                  'managed_projects', pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object(
                      'project_code', p.project_id,
                      'project_name', p.display_name,
                      'lifecycle_status', p.lifecycle_status,
                      'working_on_count', coalesce(pa.working_on_count, 0),
                      'period_hired_count', coalesce(pa.period_hired_count, 0),
                      'off_in_period_count', coalesce(pa.off_in_period_count, 0)
                    )
                    order by coalesce(pa.working_on_count, 0) desc, p.display_name asc
                  )
                ) as item
                from public.direct_entry_project_manager_assignments pma
                join public.recruiters r on r.recruiter_id = pma.manager_recruiter_id
                join public.direct_entry_projects p on p.project_id = pma.project_id
                left join public.organization_persons op on op.recruiter_id = r.recruiter_id
                left join proj_agg pa on pa.project_id = p.project_id
                left join rec_agg ra on ra.recruiter_id = r.recruiter_id
                where pma.is_current = true
                  and pma.revoked_at is null
                  and (
                    v_search is null
                    or bot_reporting._fuzzy_match_norm(r.display_name, v_search_nw, v_search_nc)
                    or bot_reporting._fuzzy_match_norm(r.personnel_code, v_search_nw, v_search_nc)
                    or bot_reporting._fuzzy_match_norm(op.full_name, v_search_nw, v_search_nc)
                    or bot_reporting._fuzzy_match_norm(op.employee_code, v_search_nw, v_search_nc)
                    or bot_reporting._fuzzy_match_norm(p.project_id, v_search_nw, v_search_nc)
                    or bot_reporting._fuzzy_match_norm(p.display_name, v_search_nw, v_search_nc)
                    or bot_reporting._fuzzy_match_norm(p.customer_name, v_search_nw, v_search_nc)
                  )
                group by r.recruiter_id, r.display_name, r.personnel_code, op.full_name, op.employee_code
                order by
                  coalesce(pg_catalog.sum(coalesce(pa.working_on_count, 0)), 0) desc,
                  coalesce(op.full_name, r.display_name) asc
                limit v_limit
              ) sub_mgr
          ),
          '[]'::jsonb
        )
        when v_topic = 'teams' then coalesce(
          (
            select pg_catalog.jsonb_agg(sub_tm.item)
              from (
                select pg_catalog.jsonb_build_object(
                  'team_code', t.code,
                  'team_name', t.display_name,
                  'active', t.active,
                  'leaders', coalesce(
                    (
                      select pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'leader_name', coalesce(op_l.full_name, r_l.display_name, u_l.display_name),
                          'personnel_code', coalesce(op_l.employee_code, r_l.personnel_code)
                        )
                        order by coalesce(op_l.full_name, r_l.display_name, u_l.display_name) asc
                      )
                      from public.direct_entry_team_leader_assignments tla
                      left join public.recruiters r_l on r_l.recruiter_id = tla.leader_recruiter_id
                      left join public.direct_entry_app_users u_l on u_l.app_user_id = tla.leader_app_user_id
                      left join public.organization_persons op_l on op_l.recruiter_id = tla.leader_recruiter_id
                      where tla.team_id = t.team_id
                        and tla.is_current = true
                        and not tla.suspended_by_account_disable
                    ),
                    '[]'::jsonb
                  ),
                  'active_members_count', (
                    select pg_catalog.count(*)::integer
                      from public.recruiter_team_memberships rtm
                      join public.recruiters r_m on r_m.recruiter_id = rtm.recruiter_id and r_m.active = true
                     where rtm.team_id = t.team_id
                       and rtm.is_current = true
                  ),
                  'scoped_projects_count', (
                    select pg_catalog.count(distinct pts.project_id)::integer
                      from public.direct_entry_project_team_scopes pts
                     where pts.team_id = t.team_id
                       and pts.is_current = true
                       and pts.revoked_at is null
                       and pts.valid_to is null
                  ),
                  'team_working_on_count', coalesce(ta.working_on_count, 0),
                  'team_period_hired_count', coalesce(ta.period_hired_count, 0),
                  'members', coalesce(
                    (
                      select pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'member_name', coalesce(op_m.full_name, r_m.display_name),
                          'personnel_code', coalesce(op_m.employee_code, r_m.personnel_code),
                          'is_leader', exists (
                            select 1
                              from public.direct_entry_team_leader_assignments tla2
                             where tla2.team_id = t.team_id
                               and tla2.leader_recruiter_id = r_m.recruiter_id
                               and tla2.is_current = true
                               and not tla2.suspended_by_account_disable
                          ),
                          'period_hired_count', coalesce(ra_m.period_hired_count, 0),
                          'working_on_count', coalesce(ra_m.working_on_count, 0)
                        )
                        order by
                          exists (
                            select 1
                              from public.direct_entry_team_leader_assignments tla3
                             where tla3.team_id = t.team_id
                               and tla3.leader_recruiter_id = r_m.recruiter_id
                               and tla3.is_current = true
                               and not tla3.suspended_by_account_disable
                          ) desc,
                          coalesce(ra_m.period_hired_count, 0) desc,
                          coalesce(op_m.full_name, r_m.display_name) asc
                      )
                      from public.recruiter_team_memberships rtm
                      join public.recruiters r_m on r_m.recruiter_id = rtm.recruiter_id and r_m.active = true
                      left join public.organization_persons op_m on op_m.recruiter_id = r_m.recruiter_id
                      left join rec_agg ra_m on ra_m.recruiter_id = r_m.recruiter_id
                      where rtm.team_id = t.team_id
                        and rtm.is_current = true
                    ),
                    '[]'::jsonb
                  )
                ) as item
                from public.teams t
                left join team_agg ta on ta.team_id = t.team_id
                where t.code <> '__system_vendor__'
                  and (
                    v_search is null
                    or bot_reporting._fuzzy_match_norm(t.code, v_search_nw, v_search_nc)
                    or bot_reporting._fuzzy_match_norm(t.display_name, v_search_nw, v_search_nc)
                    or exists (
                      select 1
                        from public.recruiter_team_memberships rtm_s
                        join public.recruiters r_s on r_s.recruiter_id = rtm_s.recruiter_id
                        left join public.organization_persons op_s on op_s.recruiter_id = r_s.recruiter_id
                       where rtm_s.team_id = t.team_id
                         and rtm_s.is_current = true
                         and (
                           bot_reporting._fuzzy_match_norm(r_s.display_name, v_search_nw, v_search_nc)
                           or bot_reporting._fuzzy_match_norm(op_s.full_name, v_search_nw, v_search_nc)
                         )
                    )
                  )
                order by t.active desc, t.display_name asc
                limit v_limit
              ) sub_tm
          ),
          '[]'::jsonb
        )
        when v_topic = 'vendors' then coalesce(
          (
            select pg_catalog.jsonb_agg(sub_vnd.item)
              from (
                select pg_catalog.jsonb_build_object(
                  'vendor_code', v.vendor_id,
                  'vendor_name', v.display_name,
                  'active', v.active,
                  'tax_type', v.tax_type,
                  'working_on_count', coalesce(va.working_on_count, 0),
                  'period_hired_count', coalesce(va.period_hired_count, 0)
                ) as item
                from public.vendors v
                left join vnd_agg va on va.vendor_id = v.vendor_id
                where v.vendor_id <> '__system_vendor__'
                  and (
                    v_search is null
                    or bot_reporting._fuzzy_match_norm(v.vendor_id, v_search_nw, v_search_nc)
                    or bot_reporting._fuzzy_match_norm(v.display_name, v_search_nw, v_search_nc)
                  )
                order by v.active desc, coalesce(va.working_on_count, 0) desc, v.display_name asc
                limit v_limit
              ) sub_vnd
          ),
          '[]'::jsonb
        )
        else coalesce(
          (
            select pg_catalog.jsonb_agg(sub_post.item)
              from (
                select pg_catalog.jsonb_build_object(
                  'project_code', b.project_id,
                  'project_name', p.display_name,
                  'customer_name', b.customer_name,
                  'status', b.status,
                  'province_name', ap.display_name,
                  'industrial_park_name', ip.display_name,
                  'manufacturing_industry', b.manufacturing_industry,
                  'shift_pattern', b.shift_pattern,
                  'gender_requirement', b.gender_requirement,
                  'age_min', b.age_min,
                  'age_max', b.age_max,
                  'expected_headcount', b.expected_headcount,
                  'base_salary_vnd', b.base_salary_vnd,
                  'average_income_min_vnd', b.average_income_min_vnd,
                  'average_income_max_vnd', b.average_income_max_vnd,
                  'published_at_vn', pg_catalog.to_char(b.published_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI')
                ) as item
                from public.recruitment_project_briefs b
                join public.direct_entry_projects p on p.project_id = b.project_id
                join public.industrial_parks ip on ip.industrial_park_id = b.industrial_park_id
                left join public.administrative_provinces ap on ap.province_id = ip.province_id
                where (v_search is not null or b.status = 'PUBLISHED')
                  and (
                    v_search is null
                    or bot_reporting._fuzzy_match_norm(b.project_id, v_search_nw, v_search_nc)
                    or bot_reporting._fuzzy_match_norm(p.display_name, v_search_nw, v_search_nc)
                    or bot_reporting._fuzzy_match_norm(b.customer_name, v_search_nw, v_search_nc)
                    or bot_reporting._fuzzy_match_norm(ip.display_name, v_search_nw, v_search_nc)
                    or bot_reporting._fuzzy_match_norm(ap.display_name, v_search_nw, v_search_nc)
                  )
                order by (b.status = 'PUBLISHED') desc, b.updated_at desc, b.published_at desc
                limit v_limit
              ) sub_post
          ),
          '[]'::jsonb
        )
      end
    )
    into v_result;

    return v_result;
  end if;

  -- ===========================================================================
  -- DOMAIN 4: `hrp_attendance_and_leave`
  -- ===========================================================================
  if v_domain = 'hrp_attendance_and_leave' then
    v_date := coalesce(v_date, v_today_vn);

    if p_params ? 'late_after_hhmm' and pg_catalog.jsonb_typeof(p_params->'late_after_hhmm') <> 'null' then
      if pg_catalog.jsonb_typeof(p_params->'late_after_hhmm') <> 'string' then
        raise exception 'BOT_INVALID_TIME_FORMAT' using errcode = '22023';
      end if;
      v_late_after_hhmm := pg_catalog.btrim(p_params->>'late_after_hhmm');
    else
      v_late_after_hhmm := '08:00';
    end if;
    if v_late_after_hhmm !~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$' then
      raise exception 'BOT_INVALID_TIME_FORMAT' using errcode = '22023';
    end if;
    v_late_after_time := (v_late_after_hhmm || ':00')::time;

    if p_params ? 'include_leave' and pg_catalog.jsonb_typeof(p_params->'include_leave') <> 'null' then
      if pg_catalog.jsonb_typeof(p_params->'include_leave') <> 'boolean' then
        raise exception 'BOT_INVALID_PARAM_TYPE' using errcode = '22023';
      end if;
      v_include_leave := (p_params->>'include_leave')::boolean;
    end if;

    with staff_directory as materialized (
      select
        u.app_user_id,
        u.display_name as login_display_name,
        u.enabled,
        op.person_id,
        coalesce(op.full_name, r_link.recruiter_name, u.display_name) as staff_name,
        coalesce(op.employee_code, r_link.personnel_code) as employee_code,
        op.status as person_status,
        dept_cur.department_name,
        r_link.team_name,
        (
          u.enabled = true
          and coalesce(u.authz_managed, false) = true
          and op.person_id is not null
          and op.status = 'ACTIVE'
        ) as is_active_hrp_staff
      from public.direct_entry_app_users u
      left join lateral (
        select opl.person_id
          from public.organization_account_person_links opl
         where opl.app_user_id = u.app_user_id
           and opl.ended_at is null
         order by opl.started_at desc, opl.link_id desc
         limit 1
      ) lnk on true
      left join public.organization_persons op on op.person_id = lnk.person_id
      left join lateral (
        select od.name as department_name
          from public.organization_person_department_memberships pdm
          join public.organization_departments od on od.department_id = pdm.department_id
         where pdm.person_id = op.person_id
           and pdm.ended_at is null
         order by pdm.started_at desc, pdm.membership_id desc
         limit 1
      ) dept_cur on op.person_id is not null
      left join lateral (
        select
          r.display_name as recruiter_name,
          r.personnel_code,
          (
            select tm.display_name
              from public.recruiter_team_memberships rtm
              join public.teams tm on tm.team_id = rtm.team_id and tm.code <> '__system_vendor__'
             where rtm.recruiter_id = r.recruiter_id
               and rtm.is_current = true
             order by rtm.valid_from desc
             limit 1
          ) as team_name
        from public.direct_entry_app_user_recruiter_links arl
        join public.recruiters r on r.recruiter_id = arl.recruiter_id
        where arl.app_user_id = u.app_user_id
          and arl.verified = true
          and arl.is_current = true
          and not arl.suspended_by_account_disable
        order by arl.valid_from desc, arl.link_id desc
        limit 1
      ) r_link on true
    ),
    day_checkins as materialized (
      select
        c.app_user_id,
        pg_catalog.count(*)::integer as checkin_count,
        pg_catalog.min(c.captured_at) as first_captured_at,
        pg_catalog.max(c.captured_at) as last_captured_at,
        (pg_catalog.array_agg(
          coalesce(
            c.branch_name_used,
            c.branch_code_used,
            case when c.distance_target_kind = 'HQ' then 'Văn phòng HQ' else 'Chấm công di động' end
          )
          order by c.captured_at asc, c.sequence_in_day asc
        ))[1] as first_location_name,
        (pg_catalog.array_agg(
          coalesce(c.distance_status, 'HQ_OR_UNCONFIGURED')
          order by c.captured_at asc, c.sequence_in_day asc
        ))[1] as first_distance_status
      from public.attendance_checkins c
      where c.business_date = v_date
      group by c.app_user_id
    ),
    day_leaves as materialized (
      select
        d.app_user_id,
        (pg_catalog.array_agg(lr.status order by (lr.status = 'APPROVED') desc, lr.submitted_at desc))[1] as top_status,
        pg_catalog.string_agg(distinct d.session_code, '+' order by d.session_code) as sessions,
        (pg_catalog.array_agg(d.leave_type order by d.request_day_id))[1] as leave_type,
        (pg_catalog.array_agg(lr.pay_treatment order by lr.submitted_at desc))[1] as pay_treatment
      from public.leave_request_days d
      join public.leave_requests lr on lr.request_id = d.request_id
      where d.leave_date = v_date
        and d.is_active = true
        and lr.status in ('APPROVED', 'PENDING')
      group by d.app_user_id
    ),
    combined_day as materialized (
      select
        sd.app_user_id,
        sd.staff_name,
        sd.login_display_name,
        sd.employee_code,
        sd.department_name,
        sd.team_name,
        sd.is_active_hrp_staff,
        dc.checkin_count,
        dc.first_captured_at,
        dc.last_captured_at,
        (dc.first_captured_at at time zone 'Asia/Ho_Chi_Minh')::time as first_time_vn,
        (
          dc.first_captured_at is not null
          and (dc.first_captured_at at time zone 'Asia/Ho_Chi_Minh')::time > v_late_after_time
        ) as is_late,
        dc.first_location_name,
        dc.first_distance_status,
        dl.top_status as leave_status_on_date,
        dl.sessions as leave_sessions_on_date,
        dl.leave_type,
        dl.pay_treatment
      from staff_directory sd
      left join day_checkins dc on dc.app_user_id = sd.app_user_id
      left join day_leaves dl on dl.app_user_id = sd.app_user_id
      where (sd.is_active_hrp_staff or dc.app_user_id is not null or dl.app_user_id is not null)
        and (
          v_search is null
          or bot_reporting._fuzzy_match_norm(sd.staff_name, v_search_nw, v_search_nc)
          or bot_reporting._fuzzy_match_norm(sd.login_display_name, v_search_nw, v_search_nc)
          or bot_reporting._fuzzy_match_norm(sd.employee_code, v_search_nw, v_search_nc)
          or bot_reporting._fuzzy_match_norm(sd.department_name, v_search_nw, v_search_nc)
          or bot_reporting._fuzzy_match_norm(sd.team_name, v_search_nw, v_search_nc)
          or bot_reporting._fuzzy_match_norm(dc.first_location_name, v_search_nw, v_search_nc)
        )
    )
    select pg_catalog.jsonb_build_object(
      'schema_version', 'bot_reporting.executive_query.v1',
      'domain', v_domain,
      'generated_at_vn', v_generated_at_vn,
      'timezone', 'Asia/Ho_Chi_Minh',
      'filters', pg_catalog.jsonb_build_object(
        'date', pg_catalog.to_char(v_date, 'YYYY-MM-DD'),
        'late_after_hhmm', v_late_after_hhmm,
        'search', v_search,
        'include_leave', v_include_leave,
        'limit', v_limit
      ),
      'summary', pg_catalog.jsonb_build_object(
        'active_hrp_staff_count', (
          select pg_catalog.count(*)::integer from combined_day cd where cd.is_active_hrp_staff
        ),
        'checked_in_staff_count', (
          select pg_catalog.count(*)::integer from combined_day cd where coalesce(cd.checkin_count, 0) > 0
        ),
        'total_checkins_count', (
          select coalesce(pg_catalog.sum(cd.checkin_count), 0)::integer from combined_day cd
        ),
        'on_time_staff_count', (
          select pg_catalog.count(*)::integer from combined_day cd where coalesce(cd.checkin_count, 0) > 0 and not cd.is_late
        ),
        'late_staff_count', (
          select pg_catalog.count(*)::integer from combined_day cd where cd.is_late
        ),
        'not_checked_in_staff_count', (
          select pg_catalog.count(*)::integer from combined_day cd where cd.is_active_hrp_staff and coalesce(cd.checkin_count, 0) = 0
        ),
        'not_checked_in_without_approved_leave_count', (
          select pg_catalog.count(*)::integer
            from combined_day cd
           where cd.is_active_hrp_staff
             and coalesce(cd.checkin_count, 0) = 0
             and coalesce(cd.leave_status_on_date, '') <> 'APPROVED'
        ),
        'approved_leave_on_date_count', (
          select pg_catalog.count(*)::integer from combined_day cd where cd.leave_status_on_date = 'APPROVED'
        ),
        'pending_leave_on_date_count', (
          select pg_catalog.count(*)::integer from combined_day cd where cd.leave_status_on_date = 'PENDING'
        ),
        'pending_leave_inbox_total_count', (
          select pg_catalog.count(*)::integer from public.leave_requests lr where lr.status = 'PENDING'
        )
      ),
      'checked_in_items', coalesce(
        (
          select pg_catalog.jsonb_agg(sub_ci.item)
            from (
              select pg_catalog.jsonb_build_object(
                'staff_name', cd.staff_name,
                'employee_code', cd.employee_code,
                'account_display_name', cd.login_display_name,
                'department_name', cd.department_name,
                'team_name', cd.team_name,
                'first_checkin_time_vn', pg_catalog.to_char(cd.first_captured_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI:SS'),
                'last_checkin_time_vn', pg_catalog.to_char(cd.last_captured_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI:SS'),
                'checkin_count', cd.checkin_count,
                'is_late', cd.is_late,
                'location_name', cd.first_location_name,
                'distance_status', cd.first_distance_status
              ) as item
              from combined_day cd
              where coalesce(cd.checkin_count, 0) > 0
              order by cd.first_captured_at asc, cd.staff_name asc
              limit v_limit
            ) sub_ci
        ),
        '[]'::jsonb
      ),
      'late_items', coalesce(
        (
          select pg_catalog.jsonb_agg(sub_lt.item)
            from (
              select pg_catalog.jsonb_build_object(
                'staff_name', cd.staff_name,
                'employee_code', cd.employee_code,
                'account_display_name', cd.login_display_name,
                'department_name', cd.department_name,
                'team_name', cd.team_name,
                'first_checkin_time_vn', pg_catalog.to_char(cd.first_captured_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI:SS'),
                'minutes_after_threshold', pg_catalog.floor(extract(epoch from (cd.first_time_vn - v_late_after_time)) / 60.0)::integer,
                'location_name', cd.first_location_name,
                'distance_status', cd.first_distance_status
              ) as item
              from combined_day cd
              where cd.is_late
              order by cd.first_captured_at desc, cd.staff_name asc
              limit v_limit
            ) sub_lt
        ),
        '[]'::jsonb
      ),
      'missing_checkin_items', coalesce(
        (
          select pg_catalog.jsonb_agg(sub_ms.item)
            from (
              select pg_catalog.jsonb_build_object(
                'staff_name', cd.staff_name,
                'employee_code', cd.employee_code,
                'account_display_name', cd.login_display_name,
                'department_name', cd.department_name,
                'team_name', cd.team_name,
                'leave_status_on_date', cd.leave_status_on_date,
                'leave_sessions_on_date', cd.leave_sessions_on_date
              ) as item
              from combined_day cd
              where cd.is_active_hrp_staff
                and coalesce(cd.checkin_count, 0) = 0
              order by (cd.leave_status_on_date is null) desc, cd.staff_name asc
              limit v_limit
            ) sub_ms
        ),
        '[]'::jsonb
      ),
      'staff_latest_checkins', case
        when v_search is not null then coalesce(
          (
            select pg_catalog.jsonb_agg(sub_lat.item)
              from (
                select pg_catalog.jsonb_build_object(
                  'staff_name', sd.staff_name,
                  'employee_code', sd.employee_code,
                  'account_display_name', sd.login_display_name,
                  'department_name', sd.department_name,
                  'team_name', sd.team_name,
                  'latest_business_date', pg_catalog.to_char(lc.business_date, 'YYYY-MM-DD'),
                  'latest_captured_at_vn', pg_catalog.to_char(lc.captured_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI:SS'),
                  'sequence_in_day', lc.sequence_in_day,
                  'time_verified', lc.time_verified,
                  'location_name', coalesce(
                    lc.branch_name_used,
                    lc.branch_code_used,
                    case when lc.distance_target_kind = 'HQ' then 'Văn phòng HQ' else 'Chấm công di động' end
                  ),
                  'distance_target_kind', coalesce(lc.distance_target_kind, 'HQ'),
                  'distance_status', coalesce(lc.distance_status, 'HQ_OR_UNCONFIGURED'),
                  'distance_meters_rounded', case
                    when lc.distance_status = 'COMPUTED' and lc.distance_meters is not null
                      then pg_catalog.round(lc.distance_meters::numeric, 0)::integer
                    else null
                  end
                ) as item
                from staff_directory sd
                left join lateral (
                  select
                    c.checkin_id,
                    c.business_date,
                    c.captured_at,
                    c.sequence_in_day,
                    c.time_verified,
                    c.branch_name_used,
                    c.branch_code_used,
                    c.distance_target_kind,
                    c.distance_status,
                    c.distance_meters
                    from public.attendance_checkins c
                   where c.app_user_id = sd.app_user_id
                   order by c.captured_at desc, c.sequence_in_day desc
                   limit 1
                ) lc on true
                where (sd.is_active_hrp_staff or lc.checkin_id is not null)
                  and (
                    bot_reporting._fuzzy_match_norm(sd.staff_name, v_search_nw, v_search_nc)
                    or bot_reporting._fuzzy_match_norm(sd.login_display_name, v_search_nw, v_search_nc)
                    or bot_reporting._fuzzy_match_norm(sd.employee_code, v_search_nw, v_search_nc)
                  )
                order by lc.captured_at desc nulls last, sd.staff_name asc
                limit v_limit
              ) sub_lat
          ),
          '[]'::jsonb
        )
        else '[]'::jsonb
      end,
      'leave_on_date_items', case
        when v_include_leave then coalesce(
          (
            select pg_catalog.jsonb_agg(sub_lv.item)
              from (
                select pg_catalog.jsonb_build_object(
                  'staff_name', cd.staff_name,
                  'employee_code', cd.employee_code,
                  'department_name', cd.department_name,
                  'team_name', cd.team_name,
                  'status', cd.leave_status_on_date,
                  'sessions', cd.leave_sessions_on_date,
                  'leave_type', cd.leave_type,
                  'pay_treatment', cd.pay_treatment
                ) as item
                from combined_day cd
                where cd.leave_status_on_date is not null
                order by (cd.leave_status_on_date = 'PENDING') desc, cd.staff_name asc
                limit v_limit
              ) sub_lv
          ),
          '[]'::jsonb
        )
        else '[]'::jsonb
      end,
      'pending_leave_requests', case
        when v_include_leave then coalesce(
          (
            select pg_catalog.jsonb_agg(sub_pl.item)
              from (
                select pg_catalog.jsonb_build_object(
                  'staff_name', coalesce(sd.staff_name, 'Nhân sự HRP'),
                  'employee_code', sd.employee_code,
                  'department_name', coalesce(sd.department_name, lr.routed_department_name),
                  'team_name', coalesce(sd.team_name, lr.routed_team_name),
                  'requested_days', pg_catalog.round((lr.requested_units::numeric / 2.0), 1)::double precision,
                  'pay_treatment', lr.pay_treatment,
                  'start_date', (
                    select pg_catalog.to_char(pg_catalog.min(d2.leave_date), 'YYYY-MM-DD')
                      from public.leave_request_days d2
                     where d2.request_id = lr.request_id and d2.is_active = true
                  ),
                  'end_date', (
                    select pg_catalog.to_char(pg_catalog.max(d2.leave_date), 'YYYY-MM-DD')
                      from public.leave_request_days d2
                     where d2.request_id = lr.request_id and d2.is_active = true
                  ),
                  'submitted_at_vn', pg_catalog.to_char(lr.submitted_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI')
                ) as item
                from public.leave_requests lr
                left join staff_directory sd on sd.app_user_id = lr.app_user_id
                where lr.status = 'PENDING'
                  and (
                    v_search is null
                    or bot_reporting._fuzzy_match_norm(sd.staff_name, v_search_nw, v_search_nc)
                    or bot_reporting._fuzzy_match_norm(sd.login_display_name, v_search_nw, v_search_nc)
                    or bot_reporting._fuzzy_match_norm(sd.employee_code, v_search_nw, v_search_nc)
                  )
                order by lr.submitted_at desc
                limit v_limit
              ) sub_pl
          ),
          '[]'::jsonb
        )
        else '[]'::jsonb
      end
    )
    into v_result;

    return v_result;
  end if;

  -- ===========================================================================
  -- DOMAIN 5: `work_reports_digest`
  -- ===========================================================================
  if v_domain = 'work_reports_digest' then
    if p_params ? 'mode' and pg_catalog.jsonb_typeof(p_params->'mode') <> 'null' then
      if pg_catalog.jsonb_typeof(p_params->'mode') <> 'string' then
        raise exception 'BOT_INVALID_MODE' using errcode = '22023';
      end if;
      v_mode := pg_catalog.lower(pg_catalog.btrim(p_params->>'mode'));
    else
      v_mode := 'overview';
    end if;
    if v_mode not in ('overview', 'staff_detail') then
      raise exception 'BOT_INVALID_MODE' using errcode = '22023';
    end if;

    if v_has_date and (v_has_from or v_has_to) then
      if (v_has_from and v_from_date <> v_date) or (v_has_to and v_to_date <> v_date) then
        raise exception 'BOT_INVALID_DATE_RANGE' using errcode = '22023';
      end if;
    end if;

    if v_has_date then
      v_from_date := v_date;
      v_to_date := v_date;
    elsif v_has_from and v_has_to then
      null;
    elsif v_has_from and not v_has_to then
      v_to_date := greatest(v_today_vn, v_from_date);
    elsif not v_has_from and v_has_to then
      v_from_date := v_to_date;
    else
      if v_mode = 'staff_detail' then
        v_from_date := v_today_vn - 90;
        v_to_date := v_today_vn;
      else
        v_from_date := v_today_vn;
        v_to_date := v_today_vn;
      end if;
    end if;

    if v_from_date > v_to_date then
      raise exception 'BOT_INVALID_DATE_RANGE' using errcode = '22023';
    end if;
    if ((v_to_date - v_from_date)::bigint + 1) > 366 then
      raise exception 'BOT_DATE_RANGE_EXCEEDED' using errcode = '22023';
    end if;

    with staff_info as materialized (
      select
        u.app_user_id,
        u.display_name as account_display_name,
        coalesce(op.full_name, r.display_name, u.display_name) as staff_name,
        coalesce(op.employee_code, r.personnel_code) as employee_code,
        (
          v_search is not null
          and (
            bot_reporting._fuzzy_match_norm(coalesce(op.full_name, r.display_name, u.display_name), v_search_nw, v_search_nc)
            or bot_reporting._fuzzy_match_norm(u.display_name, v_search_nw, v_search_nc)
            or bot_reporting._fuzzy_match_norm(coalesce(op.employee_code, r.personnel_code), v_search_nw, v_search_nc)
          )
        ) as matches_staff_search
      from public.direct_entry_app_users u
      left join lateral (
        select opl.person_id
          from public.organization_account_person_links opl
         where opl.app_user_id = u.app_user_id
           and opl.ended_at is null
         order by opl.started_at desc, opl.link_id desc
         limit 1
      ) lnk on true
      left join public.organization_persons op on op.person_id = lnk.person_id
      left join lateral (
        select r0.display_name, r0.personnel_code
          from public.direct_entry_app_user_recruiter_links arl
          join public.recruiters r0 on r0.recruiter_id = arl.recruiter_id
         where arl.app_user_id = u.app_user_id
           and arl.verified = true
           and arl.is_current = true
           and not arl.suspended_by_account_disable
         order by arl.valid_from desc, arl.link_id desc
         limit 1
      ) r on true
    ),
    templates_dim as materialized (
      select
        t.template_id,
        t.display_name,
        (
          v_search is not null
          and bot_reporting._fuzzy_match_norm(t.display_name, v_search_nw, v_search_nc)
        ) as matches_template_search
      from public.work_report_templates t
    ),
    teams_dim as materialized (
      select
        tm.team_id,
        tm.display_name,
        (
          v_search is not null
          and bot_reporting._fuzzy_match_norm(tm.display_name, v_search_nw, v_search_nc)
        ) as matches_team_search
      from public.teams tm
    ),
    scoped_obligations as materialized (
      select
        o.obligation_id,
        o.template_id,
        t.display_name as template_name,
        o.template_version_id,
        o.assignee_app_user_id,
        si.staff_name,
        si.employee_code,
        si.account_display_name,
        coalesce(o.snapshot_team_display_name, tm.display_name, o.snapshot_group_name) as team_name,
        o.period_type,
        o.period_key,
        o.period_start_date,
        o.period_end_date,
        o.due_at,
        s.submission_id,
        s.current_revision_id,
        coalesce(s.state, 'NOT_STARTED') as submission_state,
        s.latest_submitted_at,
        coalesce(s.is_late, false) as is_late,
        (
          s.submission_id is not null
          and s.current_revision_id is not null
          and s.state in ('COMPLETED', 'PENDING_REVIEW', 'APPROVED', 'REJECTED')
        ) as is_submitted,
        (
          coalesce(s.state, 'NOT_STARTED') in ('NOT_STARTED', 'DRAFT')
          and v_now > o.due_at
          and coalesce(o.reopened_until < v_now, true)
        ) as is_overdue_missing
      from public.work_report_obligations o
      join templates_dim t on t.template_id = o.template_id
      join staff_info si on si.app_user_id = o.assignee_app_user_id
      left join teams_dim tm on tm.team_id = o.snapshot_team_id
      left join public.work_report_submissions s on s.obligation_id = o.obligation_id
      where o.obligation_status = 'ACTIVE'
        and o.period_start_date between v_from_date and v_to_date
        and (
          v_search is null
          or si.matches_staff_search
          or t.matches_template_search
          or (
            o.snapshot_team_display_name is null
            and coalesce(tm.matches_team_search, false)
          )
          or (
            o.snapshot_team_display_name is not null
            and tm.display_name is not null
            and o.snapshot_team_display_name = tm.display_name
            and tm.matches_team_search
          )
          or (
            o.snapshot_team_display_name is not null
            and (tm.display_name is null or o.snapshot_team_display_name <> tm.display_name)
            and bot_reporting._fuzzy_match_norm(o.snapshot_team_display_name, v_search_nw, v_search_nc)
          )
        )
    )
    select pg_catalog.jsonb_build_object(
      'schema_version', 'bot_reporting.executive_query.v1',
      'domain', v_domain,
      'generated_at_vn', v_generated_at_vn,
      'timezone', 'Asia/Ho_Chi_Minh',
      'filters', pg_catalog.jsonb_build_object(
        'from_date', pg_catalog.to_char(v_from_date, 'YYYY-MM-DD'),
        'to_date', pg_catalog.to_char(v_to_date, 'YYYY-MM-DD'),
        'mode', v_mode,
        'search', v_search,
        'limit', v_limit
      ),
      'summary', (
        select pg_catalog.jsonb_build_object(
          'total_obligations', pg_catalog.count(*)::integer,
          'submitted_total_count', pg_catalog.count(*) filter (where so.is_submitted)::integer,
          'submitted_on_time_count', pg_catalog.count(*) filter (where so.is_submitted and not so.is_late)::integer,
          'submitted_late_count', pg_catalog.count(*) filter (where so.is_submitted and so.is_late)::integer,
          'missing_total_count', pg_catalog.count(*) filter (where not so.is_submitted)::integer,
          'overdue_missing_count', pg_catalog.count(*) filter (where so.is_overdue_missing)::integer,
          'pending_not_due_yet_count', pg_catalog.count(*) filter (where not so.is_submitted and not so.is_overdue_missing)::integer,
          'pending_review_count', pg_catalog.count(*) filter (where so.submission_state = 'PENDING_REVIEW')::integer,
          'approved_count', pg_catalog.count(*) filter (where so.submission_state = 'APPROVED')::integer,
          'rejected_count', pg_catalog.count(*) filter (where so.submission_state = 'REJECTED')::integer
        )
        from scoped_obligations so
      ),
      'submitted_items', coalesce(
        (
          select pg_catalog.jsonb_agg(sub_ok.item)
            from (
              select pg_catalog.jsonb_build_object(
                'staff_name', so.staff_name,
                'employee_code', so.employee_code,
                'account_display_name', so.account_display_name,
                'team_name', so.team_name,
                'template_name', so.template_name,
                'period_key', so.period_key,
                'state', so.submission_state,
                'is_late', so.is_late,
                'submitted_at_vn', pg_catalog.to_char(so.latest_submitted_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI')
              ) as item
              from scoped_obligations so
              where so.is_submitted
              order by so.latest_submitted_at desc nulls last, so.staff_name asc
              limit v_limit
            ) sub_ok
        ),
        '[]'::jsonb
      ),
      'missing_items', coalesce(
        (
          select pg_catalog.jsonb_agg(sub_ms.item)
            from (
              select pg_catalog.jsonb_build_object(
                'staff_name', so.staff_name,
                'employee_code', so.employee_code,
                'account_display_name', so.account_display_name,
                'team_name', so.team_name,
                'template_name', so.template_name,
                'period_key', so.period_key,
                'due_at_vn', pg_catalog.to_char(so.due_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI'),
                'is_overdue', so.is_overdue_missing
              ) as item
              from scoped_obligations so
              where not so.is_submitted
              order by so.is_overdue_missing desc, so.due_at asc, so.staff_name asc
              limit v_limit
            ) sub_ms
        ),
        '[]'::jsonb
      ),
      'staff_reports', case
        when v_mode = 'staff_detail' then coalesce(
          (
            select pg_catalog.jsonb_agg(sub_dt.item order by sub_dt.ord asc)
              from (
                select
                  top_so.ord,
                  pg_catalog.jsonb_build_object(
                    'staff_name', top_so.staff_name,
                    'employee_code', top_so.employee_code,
                    'account_display_name', top_so.account_display_name,
                    'team_name', top_so.team_name,
                    'template_name', top_so.template_name,
                    'period_key', top_so.period_key,
                    'period_start_date', pg_catalog.to_char(top_so.period_start_date, 'YYYY-MM-DD'),
                    'state', top_so.submission_state,
                    'is_late', top_so.is_late,
                    'submitted_at_vn', pg_catalog.to_char(top_so.latest_submitted_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI'),
                    'summary_snippet', bot_reporting._format_work_report_snippet(tv.schema_json, rev.payload_json)
                  ) as item
                from (
                  select
                    so.*,
                    pg_catalog.row_number() over (
                      order by so.latest_submitted_at desc nulls last, so.period_start_date desc
                    ) as ord
                  from scoped_obligations so
                  where so.is_submitted
                    and exists (
                      select 1
                        from public.work_report_submission_revisions rev0
                        join public.work_report_template_versions tv0 on tv0.version_id = rev0.template_version_id
                       where rev0.revision_id = so.current_revision_id
                    )
                  order by so.latest_submitted_at desc nulls last, so.period_start_date desc
                  limit v_limit
                ) top_so
                join public.work_report_submission_revisions rev on rev.revision_id = top_so.current_revision_id
                join public.work_report_template_versions tv on tv.version_id = rev.template_version_id
              ) sub_dt
          ),
          '[]'::jsonb
        )
        else '[]'::jsonb
      end
    )
    into v_result;

    return v_result;
  end if;

  -- ===========================================================================
  -- DOMAIN 6: `crm_funnel_summary`
  -- ===========================================================================
  if v_domain = 'crm_funnel_summary' then
    if not v_has_from and not v_has_to then
      v_from_date := v_month_start_vn;
      v_to_date := v_today_vn;
    elsif v_has_from and not v_has_to then
      v_to_date := greatest(v_today_vn, v_from_date);
    elsif not v_has_from and v_has_to then
      v_from_date := pg_catalog.date_trunc('month', v_to_date::timestamp)::date;
    end if;
    if v_from_date > v_to_date then
      raise exception 'BOT_INVALID_DATE_RANGE' using errcode = '22023';
    end if;
    if ((v_to_date - v_from_date)::bigint + 1) > 366 then
      raise exception 'BOT_DATE_RANGE_EXCEEDED' using errcode = '22023';
    end if;

    if p_params ? 'source_channel' and pg_catalog.jsonb_typeof(p_params->'source_channel') <> 'null' then
      if pg_catalog.jsonb_typeof(p_params->'source_channel') <> 'string' then
        raise exception 'BOT_INVALID_SOURCE_CHANNEL' using errcode = '22023';
      end if;
      v_source_channel := pg_catalog.upper(pg_catalog.btrim(p_params->>'source_channel'));
      if v_source_channel = 'ALL' then
        v_source_channel := 'all';
      end if;
    else
      v_source_channel := 'all';
    end if;
    if v_source_channel not in ('all', 'FACEBOOK', 'ZALO_OA', 'WEB_PORTAL', 'OFFBOARDING', 'OTHER') then
      raise exception 'BOT_INVALID_SOURCE_CHANNEL' using errcode = '22023';
    end if;

    with staff_lookup as materialized (
      select
        u.app_user_id,
        coalesce(op.full_name, r.display_name, u.display_name) as staff_name,
        coalesce(op.employee_code, r.personnel_code) as employee_code,
        r.team_code,
        r.team_name,
        (
          v_search is not null
          and (
            bot_reporting._fuzzy_match_norm(coalesce(op.full_name, r.display_name, u.display_name), v_search_nw, v_search_nc)
            or bot_reporting._fuzzy_match_norm(coalesce(op.employee_code, r.personnel_code), v_search_nw, v_search_nc)
            or bot_reporting._fuzzy_match_norm(r.team_code, v_search_nw, v_search_nc)
            or bot_reporting._fuzzy_match_norm(r.team_name, v_search_nw, v_search_nc)
          )
        ) as matches_staff_search
      from public.direct_entry_app_users u
      left join lateral (
        select opl.person_id
          from public.organization_account_person_links opl
         where opl.app_user_id = u.app_user_id
           and opl.ended_at is null
         order by opl.started_at desc, opl.link_id desc
         limit 1
      ) lnk on true
      left join public.organization_persons op on op.person_id = lnk.person_id
      left join lateral (
        select
          r0.display_name,
          r0.personnel_code,
          tm.code as team_code,
          tm.display_name as team_name
        from public.direct_entry_app_user_recruiter_links arl
        join public.recruiters r0 on r0.recruiter_id = arl.recruiter_id
        left join lateral (
          select rtm.team_id
            from public.recruiter_team_memberships rtm
           where rtm.recruiter_id = r0.recruiter_id
             and rtm.is_current = true
           order by rtm.valid_from desc
           limit 1
        ) cur_tm on true
        left join public.teams tm on tm.team_id = cur_tm.team_id and tm.code <> '__system_vendor__'
        where arl.app_user_id = u.app_user_id
          and arl.verified = true
          and arl.is_current = true
          and not arl.suspended_by_account_disable
        order by arl.valid_from desc, arl.link_id desc
        limit 1
      ) r on true
    ),
    projects_lookup as materialized (
      select
        prj.project_id,
        prj.display_name,
        (
          v_search is not null
          and (
            bot_reporting._fuzzy_match_norm(prj.project_id, v_search_nw, v_search_nc)
            or bot_reporting._fuzzy_match_norm(prj.display_name, v_search_nw, v_search_nc)
          )
        ) as matches_project_search
      from public.direct_entry_projects prj
    ),
    confirmed_conversions as materialized (
      select distinct cv.care_cycle_id
        from public.crm_conversions cv
       where cv.status = 'CONFIRMED'
         and cv.care_cycle_id is not null
    ),
    cycles_enriched as materialized (
      select
        c.care_cycle_id,
        c.queue_state,
        c.stage,
        c.assigned_app_user_id,
        sl.staff_name,
        sl.employee_code,
        sl.team_code,
        sl.team_name,
        c.first_attempt_at,
        c.next_action_due_at,
        coalesce(c.acquisition_source_channel, c.latest_source_channel, 'OTHER') as eff_channel,
        c.target_project_id,
        prj.display_name as target_project_name,
        c.offboarding_origin_kind,
        c.stop_care_proposed_at,
        c.archived_to_stop_care,
        (c.created_at at time zone 'Asia/Ho_Chi_Minh')::date as created_date_vn,
        (
          c.stage = 'CONVERTED'
          or cc.care_cycle_id is not null
        ) as is_converted
      from public.crm_care_cycles c
      left join staff_lookup sl on sl.app_user_id = c.assigned_app_user_id
      left join projects_lookup prj on prj.project_id = c.target_project_id
      left join confirmed_conversions cc on cc.care_cycle_id = c.care_cycle_id
      where (
        v_source_channel = 'all'
        or (v_source_channel <> 'OTHER' and coalesce(c.acquisition_source_channel, c.latest_source_channel, 'OTHER') = v_source_channel)
        or (v_source_channel = 'OTHER' and coalesce(c.acquisition_source_channel, c.latest_source_channel, 'OTHER') in ('OTHER', 'MANUAL'))
      )
      and (
        v_search is null
        or coalesce(sl.matches_staff_search, false)
        or coalesce(prj.matches_project_search, false)
      )
    ),
    period_sources_agg as materialized (
      select
        pg_catalog.count(*)::integer as total_cnt,
        pg_catalog.count(*) filter (where ls.source_channel = 'FACEBOOK')::integer as facebook_cnt,
        pg_catalog.count(*) filter (where ls.source_channel = 'ZALO_OA')::integer as zalo_oa_cnt,
        pg_catalog.count(*) filter (where ls.source_channel = 'WEB_PORTAL')::integer as web_portal_cnt,
        pg_catalog.count(*) filter (where ls.source_channel = 'OFFBOARDING')::integer as offboarding_cnt,
        pg_catalog.count(*) filter (where ls.source_channel = 'MANUAL')::integer as manual_cnt,
        pg_catalog.count(*) filter (where ls.source_channel = 'OTHER')::integer as other_cnt
      from public.crm_lead_sources ls
      where (ls.captured_at at time zone 'Asia/Ho_Chi_Minh')::date between v_from_date and v_to_date
        and (
          v_source_channel = 'all'
          or (v_source_channel <> 'OTHER' and ls.source_channel = v_source_channel)
          or (v_source_channel = 'OTHER' and ls.source_channel in ('OTHER', 'MANUAL'))
        )
    ),
    period_cycles as materialized (
      select * from cycles_enriched ce where ce.created_date_vn between v_from_date and v_to_date
    )
    select pg_catalog.jsonb_build_object(
      'schema_version', 'bot_reporting.executive_query.v1',
      'domain', v_domain,
      'generated_at_vn', v_generated_at_vn,
      'timezone', 'Asia/Ho_Chi_Minh',
      'filters', pg_catalog.jsonb_build_object(
        'from_date', pg_catalog.to_char(v_from_date, 'YYYY-MM-DD'),
        'to_date', pg_catalog.to_char(v_to_date, 'YYYY-MM-DD'),
        'source_channel', v_source_channel,
        'search', v_search,
        'limit', v_limit
      ),
      'new_leads_in_period', (
        select pg_catalog.jsonb_build_object(
          'lead_sources_captured_total', psa.total_cnt,
          'new_care_cycles_total', (select pg_catalog.count(*)::integer from period_cycles),
          'by_source_channel', pg_catalog.jsonb_build_object(
            'FACEBOOK', psa.facebook_cnt,
            'ZALO_OA', psa.zalo_oa_cnt,
            'WEB_PORTAL', psa.web_portal_cnt,
            'OFFBOARDING', psa.offboarding_cnt,
            'MANUAL', psa.manual_cnt,
            'OTHER', psa.other_cnt
          )
        )
        from period_sources_agg psa
      ),
      'pool_and_queue_live', (
        select pg_catalog.jsonb_build_object(
          'common_pool_queued_count', pg_catalog.count(*) filter (where ce.queue_state = 'QUEUED' and not ce.archived_to_stop_care)::integer,
          'vendor_pool_queued_count', pg_catalog.count(*) filter (where ce.queue_state = 'QUEUED' and not ce.archived_to_stop_care and ce.offboarding_origin_kind = 'VENDOR')::integer,
          'active_assigned_count', pg_catalog.count(*) filter (where ce.queue_state = 'ASSIGNED' and not ce.archived_to_stop_care)::integer,
          'overdue_care_count', pg_catalog.count(*) filter (
            where ce.queue_state = 'ASSIGNED'
              and not ce.archived_to_stop_care
              and ce.next_action_due_at is not null
              and ce.next_action_due_at < v_now
          )::integer,
          'untouched_assigned_count', pg_catalog.count(*) filter (
            where ce.queue_state = 'ASSIGNED'
              and not ce.archived_to_stop_care
              and ce.first_attempt_at is null
          )::integer,
          'stop_care_proposed_count', pg_catalog.count(*) filter (
            where ce.queue_state = 'ASSIGNED'
              and not ce.archived_to_stop_care
              and ce.stop_care_proposed_at is not null
          )::integer,
          'archived_stop_care_count', pg_catalog.count(*) filter (where ce.archived_to_stop_care)::integer,
          'do_not_contact_contacts_count', (
            select pg_catalog.count(*)::integer from public.crm_contacts ct where ct.do_not_contact = true
          )
        )
        from cycles_enriched ce
      ),
      'funnel_in_period', (
        select pg_catalog.jsonb_build_object(
          'cycles_created_count', pg_catalog.count(*)::integer,
          'contacted_count', pg_catalog.count(*) filter (where pc.first_attempt_at is not null)::integer,
          'interview_scheduled_count', pg_catalog.count(*) filter (where pc.stage = 'INTERVIEW_SCHEDULED')::integer,
          'converted_count', pg_catalog.count(*) filter (where pc.is_converted)::integer,
          'conversion_rate_pct', case
            when pg_catalog.count(*) = 0 then 0::double precision
            else pg_catalog.round(
              (pg_catalog.count(*) filter (where pc.is_converted)::numeric * 100.0 / pg_catalog.count(*)::numeric),
              2
            )::double precision
          end,
          'pending_reconcile_conversions_count', (
            select pg_catalog.count(*)::integer
              from public.crm_conversions cv
             where cv.status = 'PENDING_RECONCILE'
          ),
          'ads_hired_in_period', (
            select pg_catalog.jsonb_build_object(
              'total', pg_catalog.count(*)::integer,
              'zalo_oa', pg_catalog.count(*) filter (where e.ads_source_channel = 'ZALO_OA')::integer,
              'facebook', pg_catalog.count(*) filter (where e.ads_source_channel = 'FACEBOOK')::integer
            )
            from public.direct_entries e
            join public.direct_entry_submissions s on s.submission_id = e.submission_id
            where s.state = 'SUBMITTED'
              and e.deleted_at is null
              and e.voided_at is null
              and e.loan_rejected_at is null
              and e.intake_confirmation_status = 'CONFIRMED'
              and e.counts_for_recruitment_kpi = true
              and e.is_ads_lead = true
              and coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date)
                  between v_from_date and v_to_date
          )
        )
        from period_cycles pc
      ),
      'omnichannel_inbox_in_period', (
        select pg_catalog.jsonb_build_object(
          'conversations_total', pg_catalog.count(*)::integer,
          'zalo_oa_conversations', pg_catalog.count(*) filter (where ca.channel_kind = 'ZALO_OA')::integer,
          'facebook_conversations', pg_catalog.count(*) filter (where ca.channel_kind = 'FACEBOOK_PAGE')::integer,
          'phone_captured_count', pg_catalog.count(*) filter (where cv.has_phone = true)::integer,
          'sla_breached_open_count', pg_catalog.count(*) filter (
            where cv.waiting_agent_reply_since is not null
              and cv.waiting_agent_reply_since <= (v_now - interval '10 minutes')
          )::integer
        )
        from public.crm_conversations cv
        join public.crm_channel_accounts ca on ca.channel_account_id = cv.channel_account_id
        where (cv.created_at at time zone 'Asia/Ho_Chi_Minh')::date between v_from_date and v_to_date
      ),
      'by_staff', coalesce(
        (
          select pg_catalog.jsonb_agg(sub_st.item)
            from (
              select pg_catalog.jsonb_build_object(
                'staff_name', coalesce(ce.staff_name, 'Chưa phân công'),
                'employee_code', ce.employee_code,
                'team_name', ce.team_name,
                'active_assigned_count', pg_catalog.count(*) filter (where ce.queue_state = 'ASSIGNED' and not ce.archived_to_stop_care)::integer,
                'overdue_care_count', pg_catalog.count(*) filter (
                  where ce.queue_state = 'ASSIGNED'
                    and not ce.archived_to_stop_care
                    and ce.next_action_due_at is not null
                    and ce.next_action_due_at < v_now
                )::integer,
                'untouched_assigned_count', pg_catalog.count(*) filter (
                  where ce.queue_state = 'ASSIGNED'
                    and not ce.archived_to_stop_care
                    and ce.first_attempt_at is null
                )::integer,
                'cycles_in_period_count', pg_catalog.count(*) filter (where ce.created_date_vn between v_from_date and v_to_date)::integer,
                'converted_in_period_count', pg_catalog.count(*) filter (where ce.created_date_vn between v_from_date and v_to_date and ce.is_converted)::integer
              ) as item
              from cycles_enriched ce
              where ce.assigned_app_user_id is not null
              group by ce.assigned_app_user_id, ce.staff_name, ce.employee_code, ce.team_name
              order by
                pg_catalog.count(*) filter (
                  where ce.queue_state = 'ASSIGNED'
                    and not ce.archived_to_stop_care
                    and ce.next_action_due_at is not null
                    and ce.next_action_due_at < v_now
                ) desc,
                pg_catalog.count(*) filter (where ce.queue_state = 'ASSIGNED' and not ce.archived_to_stop_care) desc,
                ce.staff_name asc
              limit v_limit
            ) sub_st
        ),
        '[]'::jsonb
      ),
      'by_team', coalesce(
        (
          select pg_catalog.jsonb_agg(sub_tm.item)
            from (
              select pg_catalog.jsonb_build_object(
                'team_code', coalesce(ce.team_code, 'UNASSIGNED'),
                'team_name', coalesce(ce.team_name, 'Chưa gắn nhóm'),
                'active_assigned_count', pg_catalog.count(*) filter (where ce.queue_state = 'ASSIGNED' and not ce.archived_to_stop_care)::integer,
                'overdue_care_count', pg_catalog.count(*) filter (
                  where ce.queue_state = 'ASSIGNED'
                    and not ce.archived_to_stop_care
                    and ce.next_action_due_at is not null
                    and ce.next_action_due_at < v_now
                )::integer,
                'cycles_in_period_count', pg_catalog.count(*) filter (where ce.created_date_vn between v_from_date and v_to_date)::integer,
                'converted_in_period_count', pg_catalog.count(*) filter (where ce.created_date_vn between v_from_date and v_to_date and ce.is_converted)::integer
              ) as item
              from cycles_enriched ce
              where ce.assigned_app_user_id is not null
              group by ce.team_code, ce.team_name
              order by
                pg_catalog.count(*) filter (where ce.queue_state = 'ASSIGNED' and not ce.archived_to_stop_care) desc,
                coalesce(ce.team_name, '') asc
              limit v_limit
            ) sub_tm
        ),
        '[]'::jsonb
      )
    )
    into v_result;

    return v_result;
  end if;

  -- ===========================================================================
  -- DOMAIN 7: `finance_executive_summary`
  -- ===========================================================================
  if not v_has_from and not v_has_to then
    v_from_date := v_month_start_vn;
    v_to_date := v_today_vn;
  elsif v_has_from and not v_has_to then
    v_to_date := greatest(v_today_vn, v_from_date);
  elsif not v_has_from and v_has_to then
    v_from_date := pg_catalog.date_trunc('month', v_to_date::timestamp)::date;
  end if;
  if v_from_date > v_to_date then
    raise exception 'BOT_INVALID_DATE_RANGE' using errcode = '22023';
  end if;
  if ((v_to_date - v_from_date)::bigint + 1) > 366 then
    raise exception 'BOT_DATE_RANGE_EXCEEDED' using errcode = '22023';
  end if;

  if p_params ? 'topic' and pg_catalog.jsonb_typeof(p_params->'topic') <> 'null' then
    if pg_catalog.jsonb_typeof(p_params->'topic') <> 'string' then
      raise exception 'BOT_INVALID_TOPIC' using errcode = '22023';
    end if;
    v_topic := pg_catalog.lower(pg_catalog.btrim(p_params->>'topic'));
  else
    v_topic := 'all';
  end if;
  if v_topic not in ('all', 'vendor_finance', 'salary_advance') then
    raise exception 'BOT_INVALID_TOPIC' using errcode = '22023';
  end if;

  with partner_cat as materialized (
    select
      p_raw.partner_kind,
      p_raw.partner_id,
      p_raw.display_name,
      (
        v_search is not null
        and (
          bot_reporting._fuzzy_match_norm(p_raw.partner_id, v_search_nw, v_search_nc)
          or bot_reporting._fuzzy_match_norm(p_raw.display_name, v_search_nw, v_search_nc)
        )
      ) as matches_partner_search
    from (
      select 'VENDOR'::text as partner_kind, v.vendor_id as partner_id, v.display_name
        from public.vendors v
       where v.vendor_id <> '__system_vendor__'
      union all
      select 'COLLABORATOR'::text as partner_kind, c.collaborator_id as partner_id, c.display_name
        from public.collaborators c
       where c.collaborator_id <> '__system_vendor__'
    ) p_raw
  ),
  projects_fin as materialized (
    select
      prj.project_id,
      prj.display_name,
      (
        v_search is not null
        and (
          bot_reporting._fuzzy_match_norm(prj.project_id, v_search_nw, v_search_nc)
          or bot_reporting._fuzzy_match_norm(prj.display_name, v_search_nw, v_search_nc)
        )
      ) as matches_vfin_project,
      (
        v_search is not null
        and (
          bot_reporting._fuzzy_match_norm(prj.project_id, v_search_nw, v_search_nc)
          or bot_reporting._fuzzy_match_norm(prj.display_name, v_search_nw, v_search_nc)
          or bot_reporting._fuzzy_match_norm(prj.customer_name, v_search_nw, v_search_nc)
        )
      ) as matches_sa_project
    from public.direct_entry_projects prj
  ),
  periods_fin as materialized (
    select
      ap.period_id,
      ap.period_code,
      ap.label,
      ap.start_date,
      ap.end_date,
      ap.status,
      (
        v_search is not null
        and (
          bot_reporting._fuzzy_match_norm(ap.period_code, v_search_nw, v_search_nc)
          or bot_reporting._fuzzy_match_norm(ap.label, v_search_nw, v_search_nc)
        )
      ) as matches_period_search
    from public.finance_accounting_periods ap
  ),
  active_vfin_entries as materialized (
    select
      e.entry_id,
      e.partner_kind,
      coalesce(e.vendor_id, e.collaborator_id) as partner_id,
      pc.display_name as partner_name,
      e.ledger_scope,
      e.project_id,
      prj.display_name as project_name,
      e.responsible_accountant_user_id as accountant_ref,
      e.contract_type,
      e.vendor_sequence,
      e.balance_delta_minor,
      e.amount_minor,
      e.effective_date,
      e.due_date,
      e.period_id,
      ap.period_code,
      ap.label as period_label
    from public.vendor_finance_entries e
    left join partner_cat pc
      on pc.partner_kind = e.partner_kind
     and pc.partner_id = coalesce(e.vendor_id, e.collaborator_id)
    left join projects_fin prj on prj.project_id = e.project_id
    left join periods_fin ap on ap.period_id = e.period_id
    where e.effective_date <= v_today_vn
      and e.entry_type <> 'REVERSAL'
      and not exists (
        select 1
          from public.vendor_finance_entries rev
         where rev.reverses_entry_id = e.entry_id
           and rev.effective_date <= v_today_vn
      )
      and (
        v_search is null
        or coalesce(
          pc.matches_partner_search,
          bot_reporting._fuzzy_match_norm(coalesce(e.vendor_id, e.collaborator_id), v_search_nw, v_search_nc)
        )
        or coalesce(prj.matches_vfin_project, false)
        or coalesce(ap.matches_period_search, false)
      )
  ),
  sub_red as materialized (
    select
      ae.partner_kind,
      ae.partner_id,
      ae.ledger_scope,
      ae.project_id,
      ae.accountant_ref,
      ae.contract_type,
      coalesce(pg_catalog.sum(ae.amount_minor::numeric) filter (where ae.balance_delta_minor < 0), 0::numeric) as total_red
    from active_vfin_entries ae
    group by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
  ),
  fifo as (
    select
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
            coalesce(sr.total_red, 0::numeric) - (
              pg_catalog.sum(ae.amount_minor::numeric) over (
                partition by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
                order by ae.effective_date asc, ae.vendor_sequence asc
                rows between unbounded preceding and current row
              ) - ae.amount_minor::numeric
            )
          )
        )
      ) as rem_payable
    from active_vfin_entries ae
    left join sub_red sr
      on sr.partner_kind = ae.partner_kind
     and sr.partner_id = ae.partner_id
     and sr.ledger_scope = ae.ledger_scope
     and sr.project_id is not distinct from ae.project_id
     and sr.accountant_ref is not distinct from ae.accountant_ref
     and sr.contract_type = ae.contract_type
    where ae.balance_delta_minor > 0
  ),
  sub_due as materialized (
    select
      f.partner_kind,
      f.partner_id,
      f.ledger_scope,
      f.project_id,
      f.accountant_ref,
      f.contract_type,
      coalesce(
        pg_catalog.sum(f.rem_payable) filter (where f.rem_payable > 0 and f.due_date is not null and f.due_date < v_today_vn),
        0::numeric
      )::bigint as overdue_vnd,
      coalesce(
        pg_catalog.sum(f.rem_payable) filter (where f.rem_payable > 0 and f.due_date = v_today_vn),
        0::numeric
      )::bigint as due_today_vnd
    from fifo f
    group by f.partner_kind, f.partner_id, f.ledger_scope, f.project_id, f.accountant_ref, f.contract_type
  ),
  sub_balances as materialized (
    select
      ae.partner_kind,
      ae.partner_id,
      max(ae.partner_name) as partner_name,
      ae.ledger_scope,
      ae.project_id,
      max(ae.project_name) as project_name,
      ae.accountant_ref,
      ae.contract_type,
      coalesce(pg_catalog.sum(ae.balance_delta_minor), 0)::bigint as current_balance_vnd
    from active_vfin_entries ae
    group by ae.partner_kind, ae.partner_id, ae.ledger_scope, ae.project_id, ae.accountant_ref, ae.contract_type
  ),
  sa_scoped as materialized (
    select
      r.request_id,
      r.project_id,
      prj.display_name as project_name,
      r.requested_amount_vnd,
      r.request_state,
      r.evidence_review_state,
      (r.created_at at time zone 'Asia/Ho_Chi_Minh')::date as created_date_vn,
      (coalesce(r.decided_at, r.handled_externally_at) at time zone 'Asia/Ho_Chi_Minh')::date as decided_date_vn,
      (r.evidence_reviewed_at at time zone 'Asia/Ho_Chi_Minh')::date as reviewed_date_vn
    from public.salary_advance_requests r
    join projects_fin prj on prj.project_id = r.project_id
    where v_search is null
       or prj.matches_sa_project
  )
  select pg_catalog.jsonb_build_object(
    'schema_version', 'bot_reporting.executive_query.v1',
    'domain', v_domain,
    'generated_at_vn', v_generated_at_vn,
    'timezone', 'Asia/Ho_Chi_Minh',
    'currency', 'VND',
    'filters', pg_catalog.jsonb_build_object(
      'topic', v_topic,
      'from_date', pg_catalog.to_char(v_from_date, 'YYYY-MM-DD'),
      'to_date', pg_catalog.to_char(v_to_date, 'YYYY-MM-DD'),
      'search', v_search,
      'limit', v_limit
    ),
    'vendor_finance', case
      when v_topic in ('all', 'vendor_finance') then pg_catalog.jsonb_build_object(
        'summary', pg_catalog.jsonb_build_object(
          'total_current_payable_vnd', coalesce(
            (select pg_catalog.sum(sb.current_balance_vnd) from sub_balances sb where sb.current_balance_vnd > 0),
            0
          )::bigint,
          'total_current_advance_credit_vnd', coalesce(
            (select pg_catalog.sum(pg_catalog.abs(sb.current_balance_vnd)) from sub_balances sb where sb.current_balance_vnd < 0),
            0
          )::bigint,
          'net_balance_vnd', coalesce(
            (select pg_catalog.sum(sb.current_balance_vnd) from sub_balances sb),
            0
          )::bigint,
          'overdue_payable_vnd', coalesce(
            (select pg_catalog.sum(sd.overdue_vnd) from sub_due sd),
            0
          )::bigint,
          'due_today_payable_vnd', coalesce(
            (select pg_catalog.sum(sd.due_today_vnd) from sub_due sd),
            0
          )::bigint,
          'shared_advance_balance_vnd', coalesce(
            (
              select pg_catalog.sum(lat.balance_after_minor)
                from (
                  select distinct on (m.partner_kind, coalesce(m.vendor_id, m.collaborator_id))
                    m.balance_after_minor
                    from public.vendor_finance_shared_advance_movements m
                    left join partner_cat pc2
                      on pc2.partner_kind = m.partner_kind
                     and pc2.partner_id = coalesce(m.vendor_id, m.collaborator_id)
                   where v_search is null
                      or coalesce(
                        pc2.matches_partner_search,
                        bot_reporting._fuzzy_match_norm(coalesce(m.vendor_id, m.collaborator_id), v_search_nw, v_search_nc)
                      )
                   order by m.partner_kind, coalesce(m.vendor_id, m.collaborator_id), m.vendor_advance_sequence desc
                ) lat
            ),
            0
          )::bigint,
          'period_debt_added_vnd', coalesce(
            (
              select pg_catalog.sum(ae.balance_delta_minor)
                from active_vfin_entries ae
               where ae.effective_date between v_from_date and v_to_date
                 and ae.balance_delta_minor > 0
            ),
            0
          )::bigint,
          'period_paid_or_reduced_vnd', coalesce(
            (
              select pg_catalog.sum(pg_catalog.abs(ae.balance_delta_minor))
                from active_vfin_entries ae
               where ae.effective_date between v_from_date and v_to_date
                 and ae.balance_delta_minor < 0
            ),
            0
          )::bigint
        ),
        'by_subledger', coalesce(
          (
            select pg_catalog.jsonb_agg(sub_vf.item)
              from (
                select pg_catalog.jsonb_build_object(
                  'partner_kind', sb.partner_kind,
                  'partner_code', sb.partner_id,
                  'partner_name', coalesce(sb.partner_name, sb.partner_id),
                  'project_code', sb.project_id,
                  'project_name', sb.project_name,
                  'contract_type', sb.contract_type,
                  'current_balance_vnd', sb.current_balance_vnd,
                  'overdue_payable_vnd', coalesce(sd.overdue_vnd, 0),
                  'due_today_payable_vnd', coalesce(sd.due_today_vnd, 0)
                ) as item
                from sub_balances sb
                left join sub_due sd
                  on sd.partner_kind = sb.partner_kind
                 and sd.partner_id = sb.partner_id
                 and sd.ledger_scope = sb.ledger_scope
                 and sd.project_id is not distinct from sb.project_id
                 and sd.accountant_ref is not distinct from sb.accountant_ref
                 and sd.contract_type = sb.contract_type
                where sb.current_balance_vnd <> 0
                   or coalesce(sd.overdue_vnd, 0) > 0
                   or coalesce(sd.due_today_vnd, 0) > 0
                order by coalesce(sd.overdue_vnd, 0) desc, sb.current_balance_vnd desc, sb.partner_id asc
                limit v_limit
              ) sub_vf
          ),
          '[]'::jsonb
        ),
        'by_accounting_period', coalesce(
          (
            select pg_catalog.jsonb_agg(sub_ap.item)
              from (
                select pg_catalog.jsonb_build_object(
                  'period_code', ap.period_code,
                  'label', ap.label,
                  'start_date', pg_catalog.to_char(ap.start_date, 'YYYY-MM-DD'),
                  'end_date', pg_catalog.to_char(ap.end_date, 'YYYY-MM-DD'),
                  'status', ap.status,
                  'entry_count', pg_catalog.count(ae.entry_id)::integer,
                  'debt_added_vnd', coalesce(pg_catalog.sum(ae.balance_delta_minor) filter (where ae.balance_delta_minor > 0), 0)::bigint,
                  'paid_or_reduced_vnd', coalesce(pg_catalog.sum(pg_catalog.abs(ae.balance_delta_minor)) filter (where ae.balance_delta_minor < 0), 0)::bigint,
                  'net_delta_vnd', coalesce(pg_catalog.sum(ae.balance_delta_minor), 0)::bigint
                ) as item
                from periods_fin ap
                left join active_vfin_entries ae on ae.period_id = ap.period_id
                where v_search is null
                   or ae.entry_id is not null
                   or ap.matches_period_search
                group by ap.period_id, ap.period_code, ap.label, ap.start_date, ap.end_date, ap.status
                order by ap.start_date desc, ap.period_code desc
                limit v_limit
              ) sub_ap
          ),
          '[]'::jsonb
        )
      )
      else null
    end,
    'salary_advance', case
      when v_topic in ('all', 'salary_advance') then pg_catalog.jsonb_build_object(
        'live_queue_summary', (
          select pg_catalog.jsonb_build_object(
            'open_pending_approval_count', pg_catalog.count(*) filter (where sa.request_state = 'OPEN')::integer,
            'open_pending_approval_amount_vnd', coalesce(pg_catalog.sum(sa.requested_amount_vnd) filter (where sa.request_state = 'OPEN'), 0)::bigint,
            'needs_info_count', pg_catalog.count(*) filter (where sa.request_state = 'NEEDS_INFO')::integer,
            'needs_info_amount_vnd', coalesce(pg_catalog.sum(sa.requested_amount_vnd) filter (where sa.request_state = 'NEEDS_INFO'), 0)::bigint,
            'approved_pending_evidence_upload_count', pg_catalog.count(*) filter (where sa.request_state = 'APPROVED' and sa.evidence_review_state = 'NOT_UPLOADED')::integer,
            'approved_pending_evidence_upload_amount_vnd', coalesce(pg_catalog.sum(sa.requested_amount_vnd) filter (where sa.request_state = 'APPROVED' and sa.evidence_review_state = 'NOT_UPLOADED'), 0)::bigint,
            'approved_pending_evidence_review_count', pg_catalog.count(*) filter (where sa.request_state = 'APPROVED' and sa.evidence_review_state = 'PENDING_REVIEW')::integer,
            'approved_pending_evidence_review_amount_vnd', coalesce(pg_catalog.sum(sa.requested_amount_vnd) filter (where sa.request_state = 'APPROVED' and sa.evidence_review_state = 'PENDING_REVIEW'), 0)::bigint,
            'approved_retake_required_count', pg_catalog.count(*) filter (where sa.request_state = 'APPROVED' and sa.evidence_review_state = 'RETAKE_REQUIRED')::integer,
            'approved_retake_required_amount_vnd', coalesce(pg_catalog.sum(sa.requested_amount_vnd) filter (where sa.request_state = 'APPROVED' and sa.evidence_review_state = 'RETAKE_REQUIRED'), 0)::bigint
          )
          from sa_scoped sa
        ),
        'period_summary', (
          select pg_catalog.jsonb_build_object(
            'created_in_period_count', pg_catalog.count(*) filter (where sa.created_date_vn between v_from_date and v_to_date)::integer,
            'created_in_period_amount_vnd', coalesce(pg_catalog.sum(sa.requested_amount_vnd) filter (where sa.created_date_vn between v_from_date and v_to_date), 0)::bigint,
            'approved_in_period_count', pg_catalog.count(*) filter (
              where sa.request_state in ('APPROVED', 'HANDLED_EXTERNALLY')
                and sa.decided_date_vn between v_from_date and v_to_date
            )::integer,
            'approved_in_period_amount_vnd', coalesce(
              pg_catalog.sum(sa.requested_amount_vnd) filter (
                where sa.request_state in ('APPROVED', 'HANDLED_EXTERNALLY')
                  and sa.decided_date_vn between v_from_date and v_to_date
              ),
              0
            )::bigint,
            'evidence_reviewed_in_period_count', pg_catalog.count(*) filter (
              where sa.evidence_review_state = 'REVIEWED'
                and sa.reviewed_date_vn between v_from_date and v_to_date
            )::integer,
            'evidence_reviewed_in_period_amount_vnd', coalesce(
              pg_catalog.sum(sa.requested_amount_vnd) filter (
                where sa.evidence_review_state = 'REVIEWED'
                  and sa.reviewed_date_vn between v_from_date and v_to_date
              ),
              0
            )::bigint,
            'rejected_in_period_count', pg_catalog.count(*) filter (
              where sa.request_state = 'REJECTED'
                and sa.decided_date_vn between v_from_date and v_to_date
            )::integer,
            'withdrawn_in_period_count', pg_catalog.count(*) filter (
              where sa.request_state = 'WITHDRAWN'
                and sa.created_date_vn between v_from_date and v_to_date
            )::integer
          )
          from sa_scoped sa
        ),
        'by_project', coalesce(
          (
            select pg_catalog.jsonb_agg(sub_sap.item)
              from (
                select pg_catalog.jsonb_build_object(
                  'project_code', sa.project_id,
                  'project_name', sa.project_name,
                  'open_count', pg_catalog.count(*) filter (where sa.request_state = 'OPEN')::integer,
                  'open_amount_vnd', coalesce(pg_catalog.sum(sa.requested_amount_vnd) filter (where sa.request_state = 'OPEN'), 0)::bigint,
                  'needs_info_count', pg_catalog.count(*) filter (where sa.request_state = 'NEEDS_INFO')::integer,
                  'approved_total_count', pg_catalog.count(*) filter (where sa.request_state in ('APPROVED', 'HANDLED_EXTERNALLY'))::integer,
                  'approved_total_amount_vnd', coalesce(pg_catalog.sum(sa.requested_amount_vnd) filter (where sa.request_state in ('APPROVED', 'HANDLED_EXTERNALLY')), 0)::bigint,
                  'pending_evidence_review_count', pg_catalog.count(*) filter (where sa.request_state = 'APPROVED' and sa.evidence_review_state = 'PENDING_REVIEW')::integer,
                  'evidence_reviewed_count', pg_catalog.count(*) filter (where sa.evidence_review_state = 'REVIEWED')::integer,
                  'created_in_period_count', pg_catalog.count(*) filter (where sa.created_date_vn between v_from_date and v_to_date)::integer,
                  'created_in_period_amount_vnd', coalesce(pg_catalog.sum(sa.requested_amount_vnd) filter (where sa.created_date_vn between v_from_date and v_to_date), 0)::bigint
                ) as item
                from sa_scoped sa
                group by sa.project_id, sa.project_name
                order by
                  coalesce(pg_catalog.sum(sa.requested_amount_vnd) filter (where sa.request_state = 'OPEN'), 0) desc,
                  pg_catalog.count(*) desc,
                  sa.project_name asc
                limit v_limit
              ) sub_sap
          ),
          '[]'::jsonb
        ),
        'by_state_matrix', coalesce(
          (
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'request_state', sm.request_state,
                'evidence_review_state', sm.evidence_review_state,
                'request_count', sm.cnt,
                'total_amount_vnd', sm.amt
              )
              order by sm.request_state asc, sm.evidence_review_state asc
            )
            from (
              select
                sa.request_state,
                sa.evidence_review_state,
                pg_catalog.count(*)::integer as cnt,
                coalesce(pg_catalog.sum(sa.requested_amount_vnd), 0)::bigint as amt
              from sa_scoped sa
              group by sa.request_state, sa.evidence_review_state
            ) sm
          ),
          '[]'::jsonb
        )
      )
      else null
    end
  )
  into v_result;

  return v_result;
end;
$function$;

revoke all on function bot_reporting.executive_query_v1(text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function bot_reporting.executive_query_v1(text, jsonb)
  to n8n_bi_reader;

-- -----------------------------------------------------------------------------
-- 6. Restore installer role and remove temporary SET membership
-- -----------------------------------------------------------------------------

do $cleanup_bot_reporting_ownership_v2$
declare
  v_prev_role name := pg_catalog.current_setting('mini_bi.bot_reporting_prev_role', true);
  v_added_set boolean := pg_catalog.current_setting('mini_bi.bot_reporting_added_set_membership', true) = 'true';
begin
  if v_prev_role is null or v_prev_role = session_user then
    execute 'reset role';
  else
    execute pg_catalog.format('set local role %I', v_prev_role);
  end if;

  if v_added_set then
    execute pg_catalog.format(
      'revoke bot_reporting_owner from %I granted by %I',
      current_user,
      current_user
    );
  end if;
end
$cleanup_bot_reporting_ownership_v2$;

-- -----------------------------------------------------------------------------
-- 7. Fail-closed inline `$postcheck$` (Zero PII, Zero Table Grants, Exact 2 RPCs)
-- -----------------------------------------------------------------------------

do $postcheck$
declare
  v_owner record;
  v_reader record;
  v_reader_gucs text[];
  v_schema record;
  v_fn_exec record;
  v_fn_sum record;
  v_exec_def text;
  v_overload_count integer;
  v_reader_exec_sigs text[];
  v_reader_rel_count integer;
  v_owner_table_priv_count integer;
  v_missing_rls_count integer;
  v_pii_check record;
begin
  -- 7.1 Verify bot_reporting_owner attributes and isolation
  select r.oid,
         r.rolcanlogin,
         r.rolinherit,
         r.rolsuper,
         r.rolcreatedb,
         r.rolcreaterole,
         r.rolreplication,
         r.rolbypassrls
    into v_owner
    from pg_catalog.pg_roles r
   where r.rolname = 'bot_reporting_owner';

  if not found
     or v_owner.rolcanlogin
     or v_owner.rolinherit
     or v_owner.rolsuper
     or v_owner.rolcreatedb
     or v_owner.rolcreaterole
     or v_owner.rolreplication
     or v_owner.rolbypassrls then
    raise exception 'Migration 20261214153000 postcheck failed: invalid bot_reporting_owner attributes'
      using errcode = '55000';
  end if;

  if exists (
       select 1
         from pg_catalog.pg_auth_members m
        where m.member = v_owner.oid
     ) then
    raise exception 'Migration 20261214153000 postcheck failed: bot_reporting_owner must not inherit any role'
      using errcode = '55000';
  end if;

  if exists (
       select 1
         from pg_catalog.pg_auth_members m
        where m.roleid = v_owner.oid
          and m.member = current_user::pg_catalog.regrole
          and m.grantor = current_user::pg_catalog.regrole
     ) then
    raise exception 'Migration 20261214153000 postcheck failed: temporary self-granted SET membership on bot_reporting_owner survived'
      using errcode = '55000';
  end if;

  if pg_catalog.pg_has_role('n8n_bi_reader', v_owner.oid, 'MEMBER')
     or pg_catalog.pg_has_role('anon', v_owner.oid, 'MEMBER')
     or pg_catalog.pg_has_role('authenticated', v_owner.oid, 'MEMBER')
     or pg_catalog.pg_has_role('service_role', v_owner.oid, 'MEMBER') then
    raise exception 'Migration 20261214153000 postcheck failed: runtime role must not be a member of bot_reporting_owner'
      using errcode = '55000';
  end if;

  -- 7.2 Verify n8n_bi_reader isolation, GUCs, and CONNECTION LIMIT 5
  select r.oid,
         r.rolinherit,
         r.rolsuper,
         r.rolcreatedb,
         r.rolcreaterole,
         r.rolreplication,
         r.rolbypassrls,
         r.rolconnlimit
    into v_reader
    from pg_catalog.pg_roles r
   where r.rolname = 'n8n_bi_reader';

  if not found
     or v_reader.rolinherit
     or v_reader.rolsuper
     or v_reader.rolcreatedb
     or v_reader.rolcreaterole
     or v_reader.rolreplication
     or v_reader.rolbypassrls
     or v_reader.rolconnlimit <> 5 then
    raise exception 'Migration 20261214153000 postcheck failed: invalid n8n_bi_reader attributes'
      using errcode = '55000';
  end if;

  if exists (
       select 1
         from pg_catalog.pg_auth_members m
        where m.member = v_reader.oid
     ) then
    raise exception 'Migration 20261214153000 postcheck failed: n8n_bi_reader must have zero role memberships'
      using errcode = '55000';
  end if;

  select coalesce(s.setconfig, array[]::text[])
    into v_reader_gucs
    from pg_catalog.pg_db_role_setting s
   where s.setrole = v_reader.oid
     and s.setdatabase = 0;

  v_reader_gucs := coalesce(v_reader_gucs, array[]::text[]);

  if not ('default_transaction_read_only=on' = any(v_reader_gucs))
     or not ('statement_timeout=10s' = any(v_reader_gucs))
     or not ('lock_timeout=2s' = any(v_reader_gucs))
     or not ('idle_in_transaction_session_timeout=15s' = any(v_reader_gucs))
     or not ('search_path=""' = any(v_reader_gucs) or 'search_path=' = any(v_reader_gucs)) then
    raise exception 'Migration 20261214153000 postcheck failed: missing required role GUC defaults on n8n_bi_reader (%)' , v_reader_gucs
      using errcode = '55000';
  end if;

  if pg_catalog.current_setting('server_version_num')::integer >= 170000
     and not ('transaction_timeout=15s' = any(v_reader_gucs)) then
    raise exception 'Migration 20261214153000 postcheck failed: missing transaction_timeout=15s on PG17+ for n8n_bi_reader'
      using errcode = '55000';
  end if;

  -- 7.3 Verify bot_reporting schema ownership and strict USAGE-only ACL
  select n.oid, n.nspowner
    into v_schema
    from pg_catalog.pg_namespace n
   where n.nspname = 'bot_reporting';

  if not found or v_schema.nspowner <> v_owner.oid then
    raise exception 'Migration 20261214153000 postcheck failed: bot_reporting schema missing or wrong owner'
      using errcode = '55000';
  end if;

  if not pg_catalog.has_schema_privilege(v_reader.oid, v_schema.oid, 'USAGE')
     or pg_catalog.has_schema_privilege(v_reader.oid, v_schema.oid, 'CREATE')
     or pg_catalog.has_schema_privilege('public', v_schema.oid, 'USAGE')
     or pg_catalog.has_schema_privilege('public', v_schema.oid, 'CREATE')
     or pg_catalog.has_schema_privilege('anon', v_schema.oid, 'USAGE')
     or pg_catalog.has_schema_privilege('authenticated', v_schema.oid, 'USAGE')
     or pg_catalog.has_schema_privilege('service_role', v_schema.oid, 'USAGE')
     or exists (
       select 1
         from pg_catalog.pg_namespace n2
         cross join lateral pg_catalog.aclexplode(
           coalesce(n2.nspacl, pg_catalog.acldefault('n', n2.nspowner))
         ) acl
        where n2.nspname <> 'bot_reporting'
          and acl.grantee = v_reader.oid
     ) then
    raise exception 'Migration 20261214153000 postcheck failed: n8n_bi_reader schema USAGE boundary violated'
      using errcode = '55000';
  end if;

  -- 7.4 Verify executive_query_v1 & recruitment_summary_v1 signatures, proconfig, zero dynamic SQL, and exact 2 executable RPCs
  select pg_catalog.count(*)::integer
    into v_overload_count
    from pg_catalog.pg_proc p
   where p.pronamespace = v_schema.oid
     and p.proname = 'executive_query_v1';

  if v_overload_count <> 1 then
    raise exception 'Migration 20261214153000 postcheck failed: expected 1 overload for bot_reporting.executive_query_v1, got %', v_overload_count
      using errcode = '55000';
  end if;

  select p.oid,
         p.proowner,
         p.prosecdef,
         p.provolatile,
         coalesce(p.proconfig, array[]::text[]) as proconfig,
         p.proacl,
         pg_catalog.pg_get_function_identity_arguments(p.oid) as identity_args
    into v_fn_exec
    from pg_catalog.pg_proc p
   where p.pronamespace = v_schema.oid
     and p.proname = 'executive_query_v1';

  if not found
     or v_fn_exec.identity_args <> 'p_domain text, p_params jsonb'
     or v_fn_exec.proowner <> v_owner.oid
     or not v_fn_exec.prosecdef
     or v_fn_exec.provolatile <> 's'
     or not ('search_path=pg_catalog' = any(v_fn_exec.proconfig))
     or not ('statement_timeout=10s' = any(v_fn_exec.proconfig))
     or not ('lock_timeout=2s' = any(v_fn_exec.proconfig)) then
    raise exception 'Migration 20261214153000 postcheck failed: bot_reporting.executive_query_v1 security contract mismatch'
      using errcode = '55000';
  end if;

  v_exec_def := pg_catalog.pg_get_functiondef(v_fn_exec.oid);
  if v_exec_def ~* '\mexecute\M' then
    raise exception 'Migration 20261214153000 postcheck failed: dynamic SQL EXECUTE is forbidden inside bot_reporting.executive_query_v1'
      using errcode = '55000';
  end if;

  select p.oid,
         p.proowner,
         p.prosecdef,
         p.provolatile,
         coalesce(p.proconfig, array[]::text[]) as proconfig,
         pg_catalog.pg_get_function_identity_arguments(p.oid) as identity_args
    into v_fn_sum
    from pg_catalog.pg_proc p
   where p.pronamespace = v_schema.oid
     and p.proname = 'recruitment_summary_v1';

  if not found
     or v_fn_sum.identity_args <> 'p_from_date date, p_to_date date, p_provider text'
     or v_fn_sum.proowner <> v_owner.oid
     or not v_fn_sum.prosecdef
     or v_fn_sum.provolatile <> 's'
     or not ('search_path=pg_catalog' = any(v_fn_sum.proconfig)) then
    raise exception 'Migration 20261214153000 postcheck failed: bot_reporting.recruitment_summary_v1 must remain intact'
      using errcode = '55000';
  end if;

  -- Assert ALL routines in bot_reporting deny PUBLIC/anon/authenticated/service_role
  if exists (
       select 1
         from pg_catalog.pg_proc p
        where p.pronamespace = v_schema.oid
          and (
            pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')
            or pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
            or pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
            or pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
            or exists (
              select 1
                from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
               where a.grantee = 0 and a.privilege_type = 'EXECUTE'
            )
          )
     ) then
    raise exception 'Migration 20261214153000 postcheck failed: bot_reporting routine leaked EXECUTE to PUBLIC or API roles'
      using errcode = '55000';
  end if;

  -- Assert n8n_bi_reader has 0 accessible relations anywhere and EXECUTE ONLY on the exact 2 RPCs
  select pg_catalog.count(*)::integer
    into v_reader_rel_count
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname not in ('pg_catalog', 'information_schema')
     and n.nspname not like 'pg_%'
     and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
     and (
       (c.relkind <> 'S' and (
         pg_catalog.has_table_privilege(v_reader.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
         or pg_catalog.has_any_column_privilege(v_reader.oid, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
       ))
       or (c.relkind = 'S' and pg_catalog.has_sequence_privilege(v_reader.oid, c.oid, 'USAGE, SELECT, UPDATE'))
     );

  if v_reader_rel_count <> 0 then
    raise exception 'Migration 20261214153000 postcheck failed: n8n_bi_reader must have 0 accessible relations, got %', v_reader_rel_count
      using errcode = '55000';
  end if;

  select coalesce(pg_catalog.array_agg(p.oid::pg_catalog.regprocedure::text order by p.oid::pg_catalog.regprocedure::text), array[]::text[])
    into v_reader_exec_sigs
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema')
     and n.nspname not like 'pg_%'
     and (
       exists (
         select 1
           from pg_catalog.aclexplode(
             coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))
           ) acl
          where acl.grantee = v_reader.oid
            and acl.privilege_type = 'EXECUTE'
       )
       or (
         (
           p.pronamespace = v_schema.oid
           or (
             not pg_catalog.has_schema_privilege('public', 'public'::pg_catalog.regnamespace, 'USAGE')
             and pg_catalog.has_schema_privilege(v_reader.oid, n.oid, 'USAGE')
           )
         )
         and pg_catalog.has_function_privilege(v_reader.oid, p.oid, 'EXECUTE')
       )
     );

  if v_reader_exec_sigs <> array[
       'bot_reporting.executive_query_v1(text,jsonb)',
       'bot_reporting.recruitment_summary_v1(date,date,text)'
     ] then
    raise exception 'Migration 20261214153000 postcheck failed: n8n_bi_reader executable routines mismatch (%)' , v_reader_exec_sigs
      using errcode = '55000';
  end if;

  -- 7.5 Assert bot_reporting_owner holds ZERO table-level grants in public and FORCE RLS + explicit SELECT policy on every column-granted table
  select pg_catalog.count(*)::integer
    into v_owner_table_priv_count
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and pg_catalog.has_table_privilege(
       v_owner.oid,
       c.oid,
       'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'
     );

  if v_owner_table_priv_count <> 0 then
    raise exception 'Migration 20261214153000 postcheck failed: bot_reporting_owner must hold 0 table-level grants in public, got %', v_owner_table_priv_count
      using errcode = '55000';
  end if;

  select pg_catalog.count(*)::integer
    into v_missing_rls_count
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind in ('r', 'p')
     and pg_catalog.has_any_column_privilege(v_owner.oid, c.oid, 'SELECT')
     and (
       not c.relrowsecurity
       or not c.relforcerowsecurity
       or not exists (
         select 1
           from pg_catalog.pg_policies pol
          where pol.schemaname = 'public'
            and pol.tablename = c.relname
            and pol.cmd = 'SELECT'
            and 'bot_reporting_owner'::name = any(pol.roles)
       )
     );

  if v_missing_rls_count <> 0 then
    raise exception 'Migration 20261214153000 postcheck failed: % table(s) granted to bot_reporting_owner lack FORCE RLS or explicit SELECT policy', v_missing_rls_count
      using errcode = '55000';
  end if;

  -- 7.6 Assert ZERO column privileges on ALL PII, GPS, bank-account, and secret columns/tables
  for v_pii_check in
    select *
      from (
        values
          ('public.direct_entries', 'worker_details'),
          ('public.direct_entries', 'general_note'),
          ('public.direct_entries', 'employee_code'),
          ('public.worker_profiles', 'display_name'),
          ('public.worker_profiles', 'display_name_norm'),
          ('public.worker_profiles', 'national_id_normalized'),
          ('public.worker_profiles', 'national_id_kind'),
          ('public.worker_profiles', 'national_id_issued_at'),
          ('public.worker_profiles', 'national_id_issued_place'),
          ('public.worker_profiles', 'date_of_birth'),
          ('public.worker_profiles', 'gender'),
          ('public.worker_profiles', 'phone'),
          ('public.worker_profiles', 'address'),
          ('public.crm_contacts', 'full_name'),
          ('public.crm_contacts', 'full_name_norm'),
          ('public.crm_contacts', 'full_name_folded'),
          ('public.crm_contacts', 'birth_year'),
          ('public.crm_contacts', 'area_text'),
          ('public.crm_contacts', 'demand_note'),
          ('public.crm_conversations', 'external_display_name'),
          ('public.crm_conversations', 'external_user_id'),
          ('public.crm_conversations', 'last_message_preview'),
          ('public.crm_channel_accounts', 'encrypted_access_token'),
          ('public.crm_channel_accounts', 'encrypted_refresh_token'),
          ('public.organization_persons', 'phone'),
          ('public.organization_persons', 'contact_email'),
          ('public.organization_persons', 'address'),
          ('public.attendance_checkins', 'latitude'),
          ('public.attendance_checkins', 'longitude'),
          ('public.attendance_checkins', 'accuracy_meters'),
          ('public.attendance_checkins', 'address_hint'),
          ('public.attendance_checkins', 'note'),
          ('public.attendance_checkins', 'photo_storage_key'),
          ('public.attendance_branches', 'latitude'),
          ('public.attendance_branches', 'longitude'),
          ('public.attendance_branches', 'address'),
          ('public.direct_entry_projects', 'location_latitude'),
          ('public.direct_entry_projects', 'location_longitude'),
          ('public.direct_entry_projects', 'operational_notes'),
          ('public.vendors', 'phone'),
          ('public.vendors', 'address'),
          ('public.collaborators', 'phone'),
          ('public.collaborators', 'address'),
          ('public.recruitment_project_briefs', 'manager_phone'),
          ('public.salary_advance_requests', 'worker_entry_id'),
          ('public.salary_advance_requests', 'initial_content'),
          ('public.salary_advance_requests', 'payment_destination_snapshot')
      ) as t(tbl_name, col_name)
  loop
    if pg_catalog.to_regclass(v_pii_check.tbl_name) is not null
       and exists (
         select 1
           from pg_catalog.pg_attribute a
          where a.attrelid = pg_catalog.to_regclass(v_pii_check.tbl_name)
            and a.attname = v_pii_check.col_name
            and not a.attisdropped
       )
       and pg_catalog.has_column_privilege(
         v_owner.oid,
         pg_catalog.to_regclass(v_pii_check.tbl_name),
         v_pii_check.col_name,
         'SELECT, INSERT, UPDATE, REFERENCES'
       ) then
      raise exception 'Migration 20261214153000 postcheck failed: bot_reporting_owner holds forbidden PII/GPS privilege on %.%',
        v_pii_check.tbl_name, v_pii_check.col_name
        using errcode = '55000';
    end if;
  end loop;

  for v_pii_check in
    select *
      from (
        values
          ('public.crm_contact_phones'),
          ('public.crm_conversation_messages'),
          ('public.crm_contact_attempts'),
          ('public.direct_entry_payments'),
          ('public.worker_accounts'),
          ('public.partner_accounts'),
          ('public.recruitment_job_applications'),
          ('public.schema_migrations')
      ) as t(tbl_name)
  loop
    if pg_catalog.to_regclass(v_pii_check.tbl_name) is not null
       and (
         pg_catalog.has_table_privilege(
           v_owner.oid,
           pg_catalog.to_regclass(v_pii_check.tbl_name),
           'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'
         )
         or pg_catalog.has_any_column_privilege(
           v_owner.oid,
           pg_catalog.to_regclass(v_pii_check.tbl_name),
           'SELECT, INSERT, UPDATE, REFERENCES'
         )
       ) then
      raise exception 'Migration 20261214153000 postcheck failed: bot_reporting_owner holds forbidden privilege on restricted table %',
        v_pii_check.tbl_name
        using errcode = '55000';
    end if;
  end loop;
end
$postcheck$;

commit;
