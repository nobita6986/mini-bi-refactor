/**
 * S0-T1-C RPC ACL regression on an isolated, native PostgreSQL cluster.
 *
 * Starts initdb/pg_ctl in a temporary directory, applies the current migration
 * baseline, simulates broad staging grants, then applies the S0-T1-C forward
 * migration. It reads catalog metadata and uses scratch-only trigger probes.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Client } from "pg";

import {
  F1_WORK_REPORTS_MIGRATION_NAME,
  F1_WORK_REPORTS_ASSIGNMENT_OPTIONS_MIGRATION_NAME,
  F1_WORK_REPORTS_ASSIGNMENT_OPTIONS_RPC_SIGNATURE,
  F1_WORK_REPORTS_ASSIGNMENT_TRACKING_MIGRATION_NAME,
  F1_WORK_REPORTS_ASSIGNMENT_TRACKING_RPC_SIGNATURE,
  F1_5_WORK_REPORTS_ANALYTICS_MIGRATION_NAME,
  F1_5_WORK_REPORTS_ANALYTICS_RPC_SIGNATURES,
  F1_WORK_REPORTS_SERVICE_RPC_SIGNATURES,
  F2_WORK_REPORTS_REVIEW_AND_DELEGATION_MIGRATION_NAME,
  F2_WORK_REPORTS_REVIEW_AND_DELEGATION_RPC_SIGNATURES,
  PROJECT_TEAM_SCOPE_SEARCH_MIGRATION_NAME,
  PROJECT_TEAM_SCOPE_SEARCH_RPC_SIGNATURE,
  WF01_WORKFORCE_SNAPSHOT_MIGRATION_NAME,
  WF01_WORKFORCE_SNAPSHOT_RPC_SIGNATURE,
  WF02_WORKFORCE_BALANCE_WAITING_MIGRATION_NAME,
  DUPLICATE_CCCD_SELF_SERVICE_MIGRATION_NAME,
  DUPLICATE_CCCD_SELF_SERVICE_RPC_SIGNATURES,
  WORK_REPORTS_READER_CONTRACT_MIGRATION_NAME,
  WORK_REPORTS_READER_CONTRACT_RPC_SIGNATURES,
  ATTENDANCE_WP1_MIGRATION_NAME,
  ATTENDANCE_WP1_RPC_SIGNATURES,
  ATTENDANCE_ADMIN_REPORT_RPC_SIGNATURES,
  ASYNC_DOCUMENTS_ATTENDANCE_PHOTO_MIGRATION_NAME,
  ASYNC_DOCUMENTS_ATTENDANCE_PHOTO_RPC_SIGNATURE,
  HF_OFFBOARDING_SUPPRESSION_AND_ATTENDANCE_FILTER_MIGRATION_NAME,
  HF_OFFBOARDING_SUPPRESSION_AND_ATTENDANCE_FILTER_RPC_SIGNATURES,
  HF_OFFBOARDING_REPORT_QUERY_PERFORMANCE_MIGRATION_NAME,
  ATTENDANCE_SELF_HISTORY_MIGRATION_NAME,
  ATTENDANCE_SELF_HISTORY_RPC_SIGNATURES,
  ORG_SHELL_01_DEPARTMENTS_MIGRATION_NAME,
  ORG_SHELL_01_DEPARTMENTS_RPC_SIGNATURES,
  VFIN_01_BACKEND_MIGRATION_NAME,
  VFIN_01_BACKEND_RPC_SIGNATURES,
  HF_WORK_REPORTS_GROUPS_AND_ANALYTICS_OPTIONS_MIGRATION_NAME,
  HF_WORK_REPORTS_GROUPS_AND_ANALYTICS_OPTIONS_RPC_SIGNATURES,
  VFIN_02_PROJECT_LEDGERS_MIGRATION_NAME,
  VFIN_02_PROJECT_LEDGERS_RPC_SIGNATURES,
  HF_VFIN_02_IMPLICIT_VENDOR_PROJECT_MIGRATION_NAME,
  HF_VFIN_02_IMPLICIT_VENDOR_PROJECT_RPC_SIGNATURES,
  VFIN_03_CONTRACT_TYPE_LEDGERS_MIGRATION_NAME,
  CCCD_QR_ASYNC_STAGE1_MIGRATION_NAME,
  CCCD_QR_ASYNC_STAGE1_RPC_SIGNATURES,
  PRE_WAVE2_CCCD_REVIEW_MIGRATION_NAME,
  PRE_WAVE2_CCCD_REVIEW_RPC_SIGNATURES,
  CCCD_REVIEW_MANUAL_RESOLUTION_MIGRATION_NAME,
  CCCD_REVIEW_MANUAL_RESOLUTION_RPC_SIGNATURE,
  WORK_REPORTS_ANDROID_SYNC_AND_UX_MIGRATION_NAME,
  WORK_REPORTS_ANDROID_SYNC_AND_UX_RPC_SIGNATURE,
  ADMIN_LINK_EXISTING_PERSONNEL_ACCOUNT_MIGRATION_NAME,
  ADMIN_LINK_EXISTING_PERSONNEL_ACCOUNT_RPC_SIGNATURES,
  LEAVE_MANAGEMENT_WP1_MIGRATION_NAME,
  LEAVE_MANAGEMENT_WP1_RPC_SIGNATURES,
  LEAVE_ADMIN_ACCOUNT_STATUS_FILTER_MIGRATION_NAME,
  LEAVE_ADMIN_ACCOUNT_STATUS_FILTER_RPC_SIGNATURE,
  SALARY_ADVANCE_WP1_MIGRATION_NAME,
  SALARY_ADVANCE_WP1_RPC_SIGNATURES,
  HF_SALARY_ADVANCE_ACTOR_DISPLAY_NAME_MIGRATION_NAME,
  HF_SALARY_ADVANCE_ACTOR_DISPLAY_NAME_RPC_SIGNATURE,
  HF_SALARY_ADVANCE_VENDOR_EXCLUSION_AND_WORKER_HISTORY_MIGRATION_NAME,
  HF_SALARY_ADVANCE_VENDOR_EXCLUSION_AND_WORKER_HISTORY_RPC_SIGNATURE,
  HF_SALARY_ADVANCE_PM_WORKER_HISTORY_MIGRATION_NAME,
  HF_SALARY_ADVANCE_PM_WORKER_HISTORY_RPC_SIGNATURE,
  T1A_HOTFIX_SALARY_ADVANCE_ACTOR_ACCESS_RPC_SIGNATURE,
  HF_DUPLICATE_CCCD_RESIGNED_WITHDRAW_AND_WORKER_FILTERS_MIGRATION_NAME,
  HF_DUPLICATE_CCCD_RESIGNED_WITHDRAW_AND_WORKER_FILTERS_RPC_SIGNATURES,
  DASHBOARD_DETAILED_RECRUITMENT_MATRIX_CATALOG_MIGRATION_NAME,
  DASHBOARD_DETAILED_RECRUITMENT_MATRIX_CATALOG_RPC_SIGNATURE,
  WORKER_EDIT_HISTORY_ADMIN_RPC_SIGNATURES,
  ATTENDANCE_MONTHLY_MATRIX_BRANCHES_PROJECT_COORDS_MIGRATION_NAME,
  ATTENDANCE_MONTHLY_MATRIX_BRANCHES_PROJECT_COORDS_RPC_SIGNATURES,
  ATTENDANCE_SLOT_POLICY_AND_FOUR_SLOT_MATRIX_MIGRATION_NAME,
  ATTENDANCE_SLOT_POLICY_AND_FOUR_SLOT_MATRIX_RPC_SIGNATURES,
  ATTENDANCE_FLEXIBLE_SLOT_POLICY_MIGRATION_NAME,
  ATTENDANCE_FLEXIBLE_SLOT_POLICY_RPC_SIGNATURES,
  ATTENDANCE_EXPLANATIONS_WAVE2_MIGRATION_NAME,
  ATTENDANCE_EXPLANATIONS_WAVE2_RPC_SIGNATURES,
  ATTENDANCE_MULTI_SLOT_POLICY_PROFILES_MIGRATION_NAME,
  ATTENDANCE_MULTI_SLOT_POLICY_PROFILES_RPC_SIGNATURES,
  WORKER_DIRECTORY_LABOR_TYPE_FILTER_MIGRATION_NAME,
  WORKER_DIRECTORY_LABOR_TYPE_FILTER_RPC_SIGNATURES,
  VFIN_04_SHARED_VENDOR_ADVANCE_MIGRATION_NAME,
  VFIN_04_SHARED_VENDOR_ADVANCE_NEW_RPC_SIGNATURES,
  VFIN_05_COMBINED_PAYMENT_OFFSET_MIGRATION_NAME,
  VFIN_05_COMBINED_PAYMENT_OFFSET_NEW_RPC_SIGNATURES,
  VFIN_05_COMBINED_PAYMENT_OFFSET_RPC_SIGNATURES,
  RECRUITMENT_LOCATION_CATALOG_MIGRATION_NAME,
  RECRUITMENT_LOCATION_CATALOG_RPC_SIGNATURES,
  RECRUITMENT_POSTS_MIGRATION_NAME,
  RECRUITMENT_POSTS_RPC_SIGNATURES,
  RECRUITMENT_POST_LIST_MINE_MIGRATION_NAME,
  RECRUITMENT_POST_LIST_MINE_RPC_SIGNATURES,
  RECRUITMENT_POST_PUBLIC_FEED_V1_MIGRATION_NAME,
  RECRUITMENT_POST_PUBLIC_FEED_V1_RPC_SIGNATURES,
  RECRUITMENT_POST_LIST_WITH_FACETS_MIGRATION_NAME,
  RECRUITMENT_POST_LIST_WITH_FACETS_RPC_SIGNATURES,
  WP2A_EFFECTIVE_ACCESS_SHADOW_MIGRATION_NAME,
  WP2A_EFFECTIVE_ACCESS_SHADOW_RPC_SIGNATURES,
  WP3B_PERSON_ACCOUNT_ORG_MIGRATION_NAME,
  WP3B_PERSON_ACCOUNT_ORG_RPC_SIGNATURES,
  WP3B_SUPERSEDED_ORG_RPC_SIGNATURES,
  WP5B1_ROLE_EFFECTIVE_ACCESS_MIGRATION_NAME,
  WP5B1_ROLE_EFFECTIVE_ACCESS_RPC_SIGNATURES,
  WP7B_ATTENDANCE_ORG_SCOPE_MIGRATION_NAME,
  WP7B_ATTENDANCE_ORG_SCOPE_RPC_SIGNATURES,
  WP8D_NAV_READONLY_MIGRATION_NAME,
  WP8D_NAV_READONLY_RPC_SIGNATURES,
  WP13_PR0_BACKEND_FILTERS_OPTIONAL_REASON_MIGRATION_NAME,
  WP13_PR0_BACKEND_FILTERS_OPTIONAL_REASON_RPC_SIGNATURES,
  PR28_UNIFIED_USER_DIRECTORY_READER_MIGRATION_NAME,
  PR28_UNIFIED_USER_DIRECTORY_READER_RPC_SIGNATURES,
  PR28_PERMISSION_GROUPS_FOUNDATION_MIGRATION_NAME,
  PR28_PERMISSION_GROUPS_FOUNDATION_RPC_SIGNATURES,
  PR28_CLEANUP_MIGRATION_NAME,
  PR28_CLEANUP_RETIRED_RPC_SIGNATURES,
  PR28_CLEANUP_ADDED_RPC_SIGNATURES,
  HF_WORKER_EDIT_HISTORY_NAMES_AND_EMPLOYEE_CODE_MIGRATION_NAME,
  HF_WORKER_EDIT_HISTORY_RETIRED_RPC_SIGNATURES,
  HF_WORKER_EDIT_HISTORY_ADDED_RPC_SIGNATURES,
  HF_BLOCK_MOVE_UNASSIGN_TEAM_LEADER_MIGRATION_NAME,
  HF_BLOCK_MOVE_UNASSIGN_TEAM_LEADER_RPC_SIGNATURES,
  VENDOR_REFERRER_ATTRIBUTION_MIGRATION_NAME,
  RETIRE_VENDOR_REFERRER_FLOW_MIGRATION_NAME,
  VENDOR_REFERRER_ATTRIBUTION_RPC_SIGNATURES,
  HR_BULLETINS_MIGRATION_NAME,
  HR_BULLETINS_RPC_SIGNATURES,
  COLLABORATORS_CATALOG_MIGRATION_NAME,
  COLLABORATORS_CATALOG_RPC_SIGNATURES,
  PUBLIC_JOBS_PORTAL_MIGRATION_NAME,
  PUBLIC_JOBS_PORTAL_RPC_SIGNATURES,
  PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_MIGRATION_NAME,
  PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_ADDED_RPC_SIGNATURES,
  PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_RETIRED_RPC_SIGNATURES,
  PARTNER_VENDOR_FINANCE_PORTAL_MIGRATION_NAME,
  PARTNER_VENDOR_FINANCE_PORTAL_RPC_SIGNATURES,
  WORKER_ACCOUNT_PROVISIONING_AUTHZ_MIGRATION_NAME,
  WORKER_ACCOUNT_PROVISIONING_AUTHZ_RPC_SIGNATURES,
  WORKER_PORTAL_PHASE1_ACCOUNTS_AND_LINKS_MIGRATION_NAME,
  WORKER_PORTAL_PHASE1_ACCOUNTS_AND_LINKS_RPC_SIGNATURES,
  WORKER_ATTENDANCE_MIGRATION_NAME,
  WORKER_ATTENDANCE_RPC_SIGNATURES,
  WORKER_DIRECTORY_ACCOUNT_ACTIONS_MIGRATION_NAME,
  WORKER_DIRECTORY_ACCOUNT_ACTIONS_RPC_SIGNATURE,
  WORKER_PORTAL_QUICK_APPLY_CONTACT_MIGRATION_NAME,
  WORKER_PORTAL_QUICK_APPLY_CONTACT_RPC_SIGNATURE,
  REPORTING_OVERVIEW_API_MIGRATION_NAME,
  REPORTING_OVERVIEW_API_RPC_SIGNATURE,
  FINANCE_V2_RPCS_MIGRATION_NAME,
  FINANCE_V2_ADDED_RPC_SIGNATURES,
  FINANCE_V2_RETIRED_RPC_SIGNATURES,
  FINANCE_V2_UAT_FIX_MIGRATION_NAME,
  FINANCE_V2_UAT_FIX_ADDED_RPC_SIGNATURES,
  FINANCE_V2_UAT_FIX_RETIRED_RPC_SIGNATURES,
  WORKER_ATTENDANCE_RECONCILIATION_REPORT_MIGRATION_NAME,
  WORKER_ATTENDANCE_RECONCILIATION_REPORT_RPC_SIGNATURES,
  WORKER_ATTENDANCE_MID_SHIFT_TRANSFER_MIGRATION_NAME,
  WORKER_ATTENDANCE_MID_SHIFT_TRANSFER_RPC_SIGNATURES,
  WORKER_IDENTITY_R3_ROOT_ACCOUNT_MIGRATION_NAME,
  WORKER_IDENTITY_R3_ROOT_ACCOUNT_RPC_SIGNATURES,
  HRP_TECH_FIXES_SESSION_PM_FILTER_MIGRATION_NAME,
  HRP_TECH_FIXES_SESSION_PM_FILTER_RPC_SIGNATURE,
  CRM_V1_FOUNDATION_MIGRATION_NAME,
  CRM_V1_FOUNDATION_RPC_SIGNATURES,
  CRM_V1_PHASE2_MIGRATION_NAME,
  CRM_V1_PHASE2_RPC_SIGNATURES,
  CRM_V1_PHASE3_OMNICHANNEL_MIGRATION_NAME,
  CRM_V1_PHASE3_OMNICHANNEL_RPC_SIGNATURES,
  CRM_V1_PHASE4_DISPATCH_MIGRATION_NAME,
  CRM_V1_PHASE4_DISPATCH_ADDED_RPC_SIGNATURES,
  CRM_V1_PHASE4_DISPATCH_RETIRED_RPC_SIGNATURES,
  CRM_V1_OFFBOARDING_3_SOURCES_MIGRATION_NAME,
  CRM_V1_OFFBOARDING_3_SOURCES_RPC_SIGNATURES,
  CRM_V1_HOTFIX2_MIGRATION_NAME,
  CRM_V1_HOTFIX2_RPC_SIGNATURES,
  CRM_V1_HOTFIX3_MIGRATION_NAME,
  CRM_V1_HOTFIX3_REPLACED_RPC_SIGNATURES,
  CRM_V1_HOTFIX4_MIGRATION_NAME,
  CRM_V1_HOTFIX4_REPLACED_RPC_SIGNATURES,
  CRM_V1_UNIFIED_POOL_MIGRATION_NAME,
  CRM_V1_UNIFIED_POOL_RPC_SIGNATURES,
  CRM_V1_UNIFIED_POOL_REPLACED_RPC_SIGNATURES,
  CRM_QLDA_HANDOFF_MIGRATION_NAME,
  CRM_QLDA_HANDOFF_RPC_SIGNATURES,
  CRM_QLDA_HANDOFF_REPLACED_RPC_SIGNATURES,
  CRM_PENDING_INTAKE_MISMATCH_MIGRATION_NAME,
  CRM_PENDING_INTAKE_MISMATCH_RPC_SIGNATURES,
  CRM_PENDING_INTAKE_MISMATCH_REPLACED_RPC_SIGNATURES,
  CRM_DISPUTE_QLDA_AND_RESOLVER_MIGRATION_NAME,
  CRM_DISPUTE_QLDA_AND_RESOLVER_RPC_SIGNATURES,
  CRM_DISPUTE_QLDA_AND_RESOLVER_REPLACED_RPC_SIGNATURES,
  PUBLIC_JOB_APPLICATIONS_MIGRATION_NAME,
  PUBLIC_JOB_APPLICATIONS_RPC_SIGNATURES,
  WORK_REPORT_ASSIGNMENT_ACCESS_PROBE_RPC_SIGNATURE,
  RETIRE_AI_REPORTS_MIGRATION_NAME,
  RETIRED_AI_REPORTS_RPC_SIGNATURES,
  ELIMINATE_DUPLICATE_CCCD_MIGRATION_NAME,
  ELIMINATE_DUPLICATE_CCCD_RETIRED_RPC_SIGNATURES,
  OFFBOARDING_REPORT_MIGRATION_NAME,
  OFFBOARDING_REPORT_RPC_SIGNATURES,
  BI_UNIVERSAL_HOME_MIGRATION_NAME,
  BI_UNIVERSAL_HOME_RPC_SIGNATURES,
  VENDOR_FINANCE_ENTRIES_BATCH_MIGRATION_NAME,
  VENDOR_FINANCE_ENTRIES_BATCH_RPC_SIGNATURES,
  VENDOR_FINANCE_EXPLICIT_PERIOD_MIGRATION_NAME,
  VENDOR_FINANCE_EXPLICIT_PERIOD_ADDED_RPC_SIGNATURES,
  VENDOR_FINANCE_EXPLICIT_PERIOD_RETIRED_RPC_SIGNATURES,
  VENDOR_FINANCE_AUTO_PERIOD_EDIT_DELETE_MIGRATION_NAME,
  VENDOR_FINANCE_AUTO_PERIOD_EDIT_DELETE_RPC_SIGNATURES,
  VENDOR_FINANCE_LIST_PERIOD_METRICS_MIGRATION_NAME,
  VENDOR_FINANCE_LIST_PERIOD_METRICS_ADDED_RPC_SIGNATURES,
  VENDOR_FINANCE_LIST_PERIOD_METRICS_RETIRED_RPC_SIGNATURES,
  WORKER_IDENTITY_TEMPORARY_LOAN_MIGRATION_NAME,
  WORKER_IDENTITY_TEMPORARY_LOAN_RPC_SIGNATURES,
  WORKER_STATUS_REOPEN_AND_CLOSED_OVERLAP_MIGRATION_NAME,
  WORKER_STATUS_REOPEN_AND_CLOSED_OVERLAP_UPDATED_RPC_SIGNATURES,
  CRM_OA_FB_ADS_ATTRIBUTION_MIGRATION_NAME,
  CRM_OA_FB_ADS_ATTRIBUTION_UPDATED_CRM_RPC_SIGNATURES,
  CRM_OA_FB_ADS_ATTRIBUTION_UPDATED_OTHER_RPC_SIGNATURES,
  PENDING_INTAKE_CANCEL_AND_BATCH_VIEW_MIGRATION_NAME,
  PENDING_INTAKE_CANCEL_AND_BATCH_VIEW_RPC_SIGNATURES,
  PR104_HF_UNIFY_MIGRATION_NAME,
  PR104_HF_UNIFY_UPDATED_RPC_SIGNATURES,
  HRP_SELF_PROFILE_BIO_AND_HOME_BANNER_MIGRATION_NAME,
  HRP_SELF_PROFILE_BIO_AND_HOME_BANNER_UPDATED_RPC_SIGNATURES,
  HRP_SELF_PROFILE_BIO_AND_HOME_BANNER_INTERNAL_SIGNATURES,
  PROJECT_HUB_360_MIGRATION_NAME,
  PROJECT_HUB_360_RPC_SIGNATURES,
  PROJECT_HUB_360_INTERNAL_SIGNATURES,
  PROJECT_HUB_360_MEDIA_MIGRATION_NAME,
  PROJECT_HUB_360_MEDIA_RPC_SIGNATURES,
  PROJECT_HUB_360_MEDIA_INTERNAL_SIGNATURES,
  SECURITY_AUDIT_HARDENING_MIGRATION_NAME,
  SECURITY_AUDIT_HARDENING_RPC_SIGNATURES,
  SECURITY_AUDIT_HARDENING_INTERNAL_SIGNATURES,
  BOT_REPORTING_EXECUTIVE_SUITE_MIGRATION_NAME,
  CRM_PUSH_NOTIFICATIONS_MIGRATION_NAME,
  CRM_PUSH_NOTIFICATIONS_CRM_RPC_SIGNATURES,
  CRM_PUSH_NOTIFICATIONS_RPC_SIGNATURES,
  CRM_PUSH_NOTIFICATIONS_INTERNAL_SIGNATURES,
  CRM_VENDOR_OFFBOARDING_PM_HYBRID_MIGRATION_NAME,
  CRM_VENDOR_OFFBOARDING_PM_HYBRID_RPC_SIGNATURES,
  CRM_VENDOR_OFFBOARDING_PM_HYBRID_INTERNAL_SIGNATURES,
  CRM_TELESALE_AND_POOL_CLEANUP_MIGRATION_NAME,
  CRM_TELESALE_AND_POOL_CLEANUP_RPC_SIGNATURES,
  APPROVAL_HUB_PHASE1_MIGRATION_NAME,
  APPROVAL_HUB_PHASE1_RPC_SIGNATURES,
  APPROVAL_HUB_PHASE1_INTERNAL_SIGNATURES,
  APPROVAL_HUB_PHASE2_MIGRATION_NAME,
  APPROVAL_HUB_PHASE2_RPC_SIGNATURES,
  APPROVAL_HUB_PHASE2_INTERNAL_SIGNATURES,
  WORKDAY_PAYROLL_PHASE3_MIGRATION_NAME,
  WORKDAY_PAYROLL_PHASE3_RPC_SIGNATURES,
  WORKDAY_PAYROLL_PHASE3_INTERNAL_SIGNATURES,
  APPROVAL_WORKDAY_PHASE4A_MIGRATION_NAME,
  APPROVAL_WORKDAY_PHASE4A_RPC_SIGNATURES,
  APPROVAL_WORKDAY_PHASE4A_INTERNAL_SIGNATURES,
  APPROVAL_WORKDAY_PHASE5_MIGRATION_NAME,
  APPROVAL_WORKDAY_PHASE5_RPC_SIGNATURES,
  APPROVAL_WORKDAY_PHASE5_INTERNAL_SIGNATURES,
  WORKER_COMPLAINTS_AND_REFERRALS_MIGRATION_NAME,
  WORKER_COMPLAINTS_AND_REFERRALS_RPC_SIGNATURES,
  WORKER_COMPLAINTS_AND_REFERRALS_INTERNAL_SIGNATURES,
  WORKER_COMPLAINTS_GOVERNANCE_V2_MIGRATION_NAME,
  WORKER_COMPLAINTS_GOVERNANCE_V2_RPC_SIGNATURES,
  WORKER_COMPLAINTS_GOVERNANCE_V2_INTERNAL_SIGNATURES,
  JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_MIGRATION_NAME,
  JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_ADDED_RPC_SIGNATURES,
  JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_RETIRED_RPC_SIGNATURES,
  JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_INTERNAL_SIGNATURES,
  USER_PERSONAL_APPEARANCE_PREFERENCES_MIGRATION_NAME,
  USER_PERSONAL_APPEARANCE_PREFERENCES_RPC_SIGNATURES,
  BRANCH_360_PHASE1_MIGRATION_NAME,
  BRANCH_360_PHASE1_RPC_SIGNATURES,
  BRANCH_360_PHASE1_INTERNAL_SIGNATURES,
  BRANCH_360_PHASE2_AND_3_MIGRATION_NAME,
  BRANCH_360_PHASE2_AND_3_ADDED_RPC_SIGNATURES,
  BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES,
  BRANCH_360_PHASE2_AND_3_INTERNAL_SIGNATURES,
  BRANCH_360_PHASE4_AND_5_MIGRATION_NAME,
  BRANCH_360_PHASE4_AND_5_RPC_SIGNATURES,
  BRANCH_360_PHASE4_AND_5_INTERNAL_SIGNATURES,
  VENDOR_FINANCE_TAX_LEDGER_MIGRATION_NAME,
  VENDOR_FINANCE_TAX_LEDGER_ADDED_RPC_SIGNATURES,
  VENDOR_FINANCE_TAX_LEDGER_RETIRED_RPC_SIGNATURES,
  VENDOR_FINANCE_TAX_LEDGER_INTERNAL_SIGNATURES,
  WORKER_BORROWED_CCCD_MIGRATION_NAME,
  WORKER_BORROWED_CCCD_ADDED_RPC_SIGNATURES,
  WORKER_BORROWED_CCCD_RETIRED_RPC_SIGNATURES,
  WORKER_BORROWED_CCCD_INTERNAL_SIGNATURES,
  APPROVAL_ADMIN_TEMPLATE_TOGGLE_AND_DELETE_VERSION_MIGRATION_NAME,
  APPROVAL_ADMIN_TEMPLATE_TOGGLE_AND_DELETE_VERSION_RPC_SIGNATURES,
  APPROVAL_CUSTOM_APPROVER_GROUPS_MIGRATION_NAME,
  APPROVAL_CUSTOM_APPROVER_GROUPS_RPC_SIGNATURES,
  CRM_MULTI_FANPAGE_BRANCH_ROUTING_MIGRATION_NAME,
  CRM_MULTI_FANPAGE_BRANCH_ROUTING_RPC_SIGNATURES,
  ASSETS_UX_UPGRADES_MIGRATION_NAME,
  ASSETS_UX_UPGRADES_RPC_SIGNATURES,
  WORKER_BANK_QR_MIGRATION_NAME,
  WORKER_BANK_QR_RPC_SIGNATURES,
  ADMIN_DELETE_EPISODE_MIGRATION_NAME,
  ADMIN_DELETE_EPISODE_RPC_SIGNATURES,
  SALARY_ADVANCE_ADMIN_BOD_EDIT_MIGRATION_NAME,
  SALARY_ADVANCE_ADMIN_BOD_EDIT_RPC_SIGNATURES,
  SALARY_ADVANCE_DISBURSING_ACCOUNTANTS_MIGRATION_NAME,
  SALARY_ADVANCE_DISBURSING_ACCOUNTANTS_RPC_SIGNATURES,
  SALARY_ADVANCE_DISBURSEMENT_BATCHES_MIGRATION_NAME,
  SALARY_ADVANCE_DISBURSEMENT_BATCHES_RPC_SIGNATURES,
  WORKER_PORTAL_SALARY_ADVANCES_MIGRATION_NAME,
  WORKER_PORTAL_SALARY_ADVANCES_RPC_SIGNATURES,
  CRM_RETURNED_TO_WORK_SYNC_AND_AUDIT_MIGRATION_NAME,
  CRM_RETURNED_TO_WORK_SYNC_AND_AUDIT_RPC_SIGNATURES,
  LEAVE_APPROVAL_INBOX_FILTERS_AND_HISTORY_MIGRATION_NAME,
  LEAVE_APPROVAL_INBOX_FILTERS_AND_HISTORY_RPC_SIGNATURES,
  DIRECT_ENTRY_PERMANENT_OVER_90D_AUDIT_MIGRATION_NAME,
  DIRECT_ENTRY_PERMANENT_OVER_90D_AUDIT_RPC_SIGNATURES,
  CRM_BRANCH_LEADER_HARD_SCOPING_MIGRATION_NAME,
  CRM_BRANCH_LEADER_HARD_SCOPING_RPC_SIGNATURES,
  CRM_BRANCH_OFFBOARDING_RECALL_MIGRATION_NAME,
  CRM_BRANCH_OFFBOARDING_RECALL_RPC_SIGNATURES,
  PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_MIGRATION_NAME,
  PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_RPC_SIGNATURES,
  PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_INTERNAL_SIGNATURES,
  PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_MIGRATION_NAME,
  PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_RPC_SIGNATURES,
  PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_INTERNAL_SIGNATURES,
  ACCOUNTING_KPI_QUANTITATIVE_ENGINE_MIGRATION_NAME,
  ACCOUNTING_KPI_QUANTITATIVE_ENGINE_RPC_SIGNATURES,
  ACCOUNTING_KPI_QUANTITATIVE_ENGINE_INTERNAL_SIGNATURES,
  WORKER_APP_NOTIFICATIONS_V2_MIGRATION_NAME,
  WORKER_APP_NOTIFICATIONS_V2_RPC_SIGNATURES,
  WORKER_APP_NOTIFICATIONS_V2_INTERNAL_SIGNATURES,
  WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_MIGRATION_NAME,
  WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_RPC_SIGNATURES,
  WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_DIRECTORY_RETIRED_SIGNATURES,
  WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_DIRECTORY_ADDED_SIGNATURES,
  WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_INTERNAL_SIGNATURES,
  UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_MIGRATION_NAME,
  UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_RPC_SIGNATURES,
  UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_INTERNAL_SIGNATURES,
  WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_MIGRATION_NAME,
  WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_RPC_SIGNATURES,
  WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_INTERNAL_SIGNATURES,
  UNIFIED_PAYROLL_LEDGER_WAVE3_MIGRATION_NAME,
  UNIFIED_PAYROLL_LEDGER_WAVE3_RPC_SIGNATURES,
  UNIFIED_PAYROLL_LEDGER_WAVE3_INTERNAL_SIGNATURES,
  BCC_RECONCILIATION_WAVE4_MIGRATION_NAME,
  BCC_RECONCILIATION_WAVE4_RPC_SIGNATURES,
  BCC_RECONCILIATION_WAVE4_INTERNAL_SIGNATURES,
  WORKER_GUEST_SELF_REGISTRATION_MIGRATION_NAME,
  WORKER_GUEST_SELF_REGISTRATION_RPC_SIGNATURES,
  WORKER_GUEST_SELF_REGISTRATION_INTERNAL_SIGNATURES,
  migrationChecksum,
  migrationSqlForTransaction,
  runMigrationApply,
  runMigrationValidation,
  S0_T1_C_PRE_PR92_CHECKSUM,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const ACL_MIGRATION = "20261020180000_s0_t1_c_rpc_acl_allowlist.sql";
const R1_2_MIGRATION = "20261021100000_r1_2_worker_management_uat_fixes.sql";
const R2_1_MIGRATION = "20261021120000_r2_1_change_request_queues_and_project_team_guard.sql";
const R1_2_SERVICE_RPC =
  "public.direct_entry_list_workers(uuid, uuid, text, text, uuid, text, text, integer, text)";
const TARGET_PATTERN = "^(direct_entry_|worker_edit_history_|worker_account_|worker_portal_|worker_attendance_|worker_notification_|worker_payroll_mode_|work_report_|attendance_|branch_|asset_|org_department_|finance_|vendor_finance_|leave_management_|salary_advance_|hrp_sync_|ai_report_|ai_provider_config_|recruitment_|administrative_province_|industrial_park_|hr_bulletin_|partner_|crm_|push_device_|project_hub_|public_jobs_|approval_|workday_payroll_|accounting_kpi_|user_appearance_|(expand|replace|reject|upsert)_daily_recruitment|record_recruitment_source_failure_|set_updated_at$)";

function binary(name) {
  const binDir = process.env.P3_1_W02A_PG_BIN
    ?? (process.platform === "win32" ? "C:\\Program Files\\PostgreSQL\\18\\bin" : "");
  const candidate = binDir ? path.join(binDir, `${name}${process.platform === "win32" ? ".exe" : ""}`)
    : name;
  const result = spawnSync(candidate, ["--version"], { encoding: "utf8", windowsHide: true });
  return result.error ? null : candidate;
}

function run(file, args, { ignoreOutput = false } = {}) {
  const result = spawnSync(file, args, {
    encoding: "utf8",
    windowsHide: true,
    ...(ignoreOutput ? { stdio: "ignore" } : {}),
  });
  assert.equal(result.status, 0, `${path.basename(file)} failed:\n${result.stderr || result.stdout}`);
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function connect(port, database = "postgres", applicationName = "s0-t1-c-acl") {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database,
    application_name: applicationName,
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  return client;
}

async function prepareDatabase(client) {
  await client.query(
    "create role anon nologin; create role authenticated nologin;"
      + " create role service_role nologin bypassrls;"
      + " create schema auth; create table auth.users (id uuid primary key);"
      + " create table public.schema_migrations (version text primary key, checksum text not null, applied_at timestamptz not null default now());",
  );
}

async function migrationNames() {
  return (await readdir(MIGRATION_DIR)).filter((name) => name.endsWith(".sql")).sort();
}

async function applyMigrations(client, names) {
  for (const name of names) {
    await client.query(await readFile(path.join(MIGRATION_DIR, name), "utf8"));
  }
}

async function aclSnapshot(client) {
  const { rows } = await client.query(
    `select p.oid::bigint as oid,
            p.proname,
            p.oid::pg_catalog.regprocedure::text as signature,
            p.prosecdef,
            pg_catalog.has_function_privilege(p.proowner, p.oid, 'EXECUTE') as owner_exec,
            pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
            pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_exec,
            pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as service_exec,
            exists (
              select 1
                from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
               where a.grantee = 0 and a.privilege_type = 'EXECUTE'
            ) as public_exec
       from pg_catalog.pg_proc p
       join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.prokind in ('f', 'p')
        and p.proname ~ $1
      order by p.proname, p.oid::pg_catalog.regprocedure::text`,
    [TARGET_PATTERN],
  );
  return rows;
}

async function policySnapshot(client) {
  const { rows } = await client.query(
    `select p.polrelid::pg_catalog.regclass::text as table_name,
            p.polname,
            p.polcmd,
            p.polpermissive,
            p.polroles::text as role_oids,
            pg_catalog.pg_get_expr(p.polqual, p.polrelid) as using_expr,
            pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid) as check_expr
       from pg_catalog.pg_policy p
       join pg_catalog.pg_class c on c.oid = p.polrelid
       join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public'
      order by table_name, p.polname`,
  );
  return rows;
}

async function miniBiPolicyRoutineDependencies(client) {
  const { rows } = await client.query(
    `select pol.polrelid::pg_catalog.regclass::text as table_name,
            pol.polname,
            p.oid::pg_catalog.regprocedure::text as function_signature
       from pg_catalog.pg_depend d
       join pg_catalog.pg_policy pol
         on d.classid = 'pg_catalog.pg_policy'::pg_catalog.regclass and d.objid = pol.oid
       join pg_catalog.pg_proc p
         on d.refclassid = 'pg_catalog.pg_proc'::pg_catalog.regclass and d.refobjid = p.oid
       join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.prokind in ('f', 'p')
        and p.proname ~ $1
      order by table_name, pol.polname, function_signature`,
    [TARGET_PATTERN],
  );
  return rows;
}

async function triggerSnapshot(client) {
  const { rows } = await client.query(
    `select t.tgrelid::pg_catalog.regclass::text as table_name,
            t.tgname,
            t.tgfoid::pg_catalog.regprocedure::text as function_signature,
            pg_catalog.pg_get_triggerdef(t.oid, true) as definition
       from pg_catalog.pg_trigger t
       join pg_catalog.pg_class c on c.oid = t.tgrelid
       join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and not t.tgisinternal
      order by table_name, t.tgname`,
  );
  return rows;
}

async function aclDefaultsSnapshot(client) {
  const { rows } = await client.query(
    `select d.defaclrole::regrole::text as role_name,
            d.defaclnamespace::regnamespace::text as schema_name,
            d.defaclobjtype,
            d.defaclacl::text as acl
       from pg_catalog.pg_default_acl d
      order by role_name, schema_name, d.defaclobjtype`,
  );
  return rows;
}

test("S0-T1-C revokes broad Mini BI RPC ACLs while preserving the server allowlist and trigger paths",
  async (t) => {
    const initdb = binary("initdb");
    const pgCtl = binary("pg_ctl");
    if (!initdb || !pgCtl) {
      t.skip("PostgreSQL initdb and pg_ctl are required for the native ACL regression");
      return;
    }

    const tempDir = await mkdtemp(path.join(os.tmpdir(), "s0-t1-c-rpc-acl-"));
    const dataDir = path.join(tempDir, "data");
    const logFile = path.join(tempDir, "postgres.log");
    const port = await freePort();
    const databaseName = `s0_t1c_${process.pid}`;
    let serverStarted = false;
    let admin;
    let client;

    try {
      run(initdb, [
        "--username=postgres",
        "--auth-local=trust",
        "--auth-host=trust",
        "--no-locale",
        "--encoding=UTF8",
        "--pgdata", dataDir,
      ]);
      run(pgCtl, [
        "-D", dataDir,
        "-l", logFile,
        "-o", `-h 127.0.0.1 -p ${port}${process.platform === "win32" ? "" : ` -k ${tempDir}`}`,
        "-w", "start",
      ], { ignoreOutput: process.platform === "win32" });
      serverStarted = true;

      admin = await connect(port);
      await admin.query(`create database ${databaseName}`);
      client = await connect(port, databaseName, "s0-t1-c-setup");
      await prepareDatabase(client);
      const names = await migrationNames();
      const aclMigrationIndex = names.indexOf(ACL_MIGRATION);
      assert.notEqual(aclMigrationIndex, -1, "the T1-C migration is present in the migration chain");
      assert.ok(names.slice(0, aclMigrationIndex).includes("20261019130000_pre_w2_hf_draft_submission_delete.sql"),
        "the selected c29 baseline is applied before the T1-C migration");
      await applyMigrations(client, names.slice(0, aclMigrationIndex));

      const before = await aclSnapshot(client);
      const sourceService = before.filter((row) => row.service_exec);
      const sourceOpen = before.filter((row) => row.anon_exec || row.authenticated_exec || row.public_exec);
      const sourceAnon = before.filter((row) => row.anon_exec).length;
      const sourceAuthenticated = before.filter((row) => row.authenticated_exec).length;
      const sourcePublic = before.filter((row) => row.public_exec).length;
      const sourceSecurityDefiner = before.filter((row) => row.prosecdef).length;
      assert.equal(sourceOpen.length, 1, "only the audit trigger helper has an open source-baseline grant");
      assert.deepEqual(sourceOpen.map((row) => row.signature), ["ai_report_audit_immutable()"],
        "the only open source-baseline routine is the audit trigger helper");

      const policiesBefore = await policySnapshot(client);
      const policyRoutineDependenciesBefore = await miniBiPolicyRoutineDependencies(client);
      assert.deepEqual(policyRoutineDependenciesBefore, [],
        "no RLS policy directly depends on a Mini BI RPC whose client EXECUTE grant is removed");
      const triggersBefore = await triggerSnapshot(client);
      const defaultsBefore = await aclDefaultsSnapshot(client);

      await client.query(
        "create role s0_t1c_runner nologin createrole bypassrls;"
          + " grant postgres to s0_t1c_runner with admin false, inherit true, set false;"
          + " grant direct_entry_catalog_bootstrap_executor to s0_t1c_runner"
          + " with admin true, inherit false, set false;",
      );
      const { rows: runnerMembershipBefore } = await client.query(
        `select m.grantor::regrole::text as grantor, m.admin_option, m.inherit_option, m.set_option
           from pg_catalog.pg_auth_members m
          where m.member = 's0_t1c_runner'::regrole
            and m.roleid = 'direct_entry_catalog_bootstrap_executor'::regrole
          order by grantor`,
      );
      assert.equal(runnerMembershipBefore.length, 1);
      assert.equal(runnerMembershipBefore[0].set_option, false,
        "the migration runner has ADMIN but not SET on the executor role");
      const { rows: runnerSetBefore } = await client.query(
        `select pg_catalog.pg_has_role('s0_t1c_runner',
          'direct_entry_catalog_bootstrap_executor', 'SET') as can_set_executor`,
      );
      assert.equal(runnerSetBefore[0].can_set_executor, false,
        "the migration runner must use the temporary scoped membership path");

      // Reproduce the live bootstrap-owner ACL drift before broad staging grants.
      await client.query("set role direct_entry_catalog_bootstrap_executor");
      await client.query(
        "grant execute on function public.direct_entry_catalog_bootstrap_projection(),"
          + " public.direct_entry_catalog_bootstrap_plan(uuid,uuid),"
          + " public.direct_entry_apply_catalog_bootstrap(uuid,uuid,text,text,text)"
          + " to public, anon, authenticated, service_role",
      );
      await client.query("reset role");

      // Model the broad staging ACL with catalog-only grants inside this disposable cluster.
      await client.query(
        "create function public.s0_t1c_unrelated_probe() returns integer language sql immutable as $$ select 1 $$;"
          + " grant execute on all functions in schema public to public, anon, authenticated, service_role;",
      );
      const broadened = await aclSnapshot(client);
      assert.equal(broadened.filter((row) => row.anon_exec).length, broadened.length);
      assert.equal(broadened.filter((row) => row.authenticated_exec).length, broadened.length);
      assert.equal(broadened.filter((row) => row.service_exec).length, broadened.length);
      const migration = await readFile(path.join(MIGRATION_DIR, ACL_MIGRATION), "utf8");
      await client.query("set session authorization s0_t1c_runner");
      try {
        await client.query("begin");
        await client.query(migration);
        await client.query("commit");
      } catch (error) {
        await client.query("rollback").catch(() => {});
        throw error;
      } finally {
        await client.query("reset session authorization");
      }
      const { rows: runnerMembershipAfter } = await client.query(
        `select m.grantor::regrole::text as grantor, m.admin_option, m.inherit_option, m.set_option
           from pg_catalog.pg_auth_members m
          where m.member = 's0_t1c_runner'::regrole
            and m.roleid = 'direct_entry_catalog_bootstrap_executor'::regrole
          order by grantor`,
      );
      assert.deepEqual(runnerMembershipAfter, runnerMembershipBefore,
        "the migration removes its temporary SET membership and preserves the original role grant");
      const { rows: runnerSetAfter } = await client.query(
        `select pg_catalog.pg_has_role('s0_t1c_runner',
          'direct_entry_catalog_bootstrap_executor', 'SET') as can_set_executor`,
      );
      assert.equal(runnerSetAfter[0].can_set_executor, false,
        "the temporary SET capability does not survive migration commit");
      const policiesAfterAcl = await policySnapshot(client);
      const triggersAfterAcl = await triggerSnapshot(client);
      const defaultsAfterAcl = await aclDefaultsSnapshot(client);
      assert.deepEqual(policiesAfterAcl, policiesBefore, "the ACL migration leaves RLS policy definitions and role lists unchanged");
      assert.deepEqual(await miniBiPolicyRoutineDependencies(client), policyRoutineDependenciesBefore,
        "the ACL migration leaves RLS policy function dependencies unchanged");
      assert.deepEqual(triggersAfterAcl, triggersBefore, "the ACL migration leaves trigger bindings unchanged");
      assert.deepEqual(defaultsAfterAcl, defaultsBefore,
        "the ACL migration does not alter global or schema default privileges");
      const r2_1Index = names.indexOf(R2_1_MIGRATION);
      assert.notEqual(r2_1Index, -1, "the R2.1 migration is present in the migration chain");
      await applyMigrations(client, names.slice(aclMigrationIndex + 1, r2_1Index));

      // Seed schema_migrations for #1..#128 with #124 carrying its pre-PR #92 historical checksum:
      for (const appliedName of names.slice(0, r2_1Index)) {
        const sqlText = await readFile(path.join(MIGRATION_DIR, appliedName), "utf8");
        const checksum =
          appliedName === ACL_MIGRATION
            ? S0_T1_C_PRE_PR92_CHECKSUM
            : migrationChecksum(sqlText);
        await client.query(
          "insert into public.schema_migrations (version, checksum) values ($1, $2)",
          [appliedName, checksum],
        );
      }

      const passthroughClient = () => ({
        async connect() {},
        query: (sql, params) => client.query(sql, params),
        async end() {},
      });

      // Verify fail-closed when an internal helper's ACL is broadened on a DB with #124's pre-PR #92 checksum:
      await client.query(
        "grant execute on function public.set_updated_at() to service_role",
      );
      await client.query("set session authorization s0_t1c_runner");
      try {
        const failedPreflight = await runMigrationValidation({
          mode: "dry-run",
          directory: MIGRATION_DIR,
          loadConfig: async () => ({ databaseUrl: "postgres://local" }),
          createClient: passthroughClient,
          log() {},
        });
        assert.deepEqual(
          failedPreflight.mismatches,
          [ACL_MIGRATION],
          "historical #124 checksum must fail closed when ACL postconditions are violated",
        );
      } finally {
        await client.query("reset session authorization");
      }
      await client.query(
        "revoke execute on function public.set_updated_at() from service_role",
      );

      // Reproduce the broad staging table ACL before WF-01, then verify the forward migration removes it.
      await client.query(
        "grant all on table public.direct_entry_employment_status_events to public, anon, authenticated, service_role",
      );

      // Verify preflight dry-run PASSES and official runMigrationApply applies #129 onward under non-superuser s0_t1c_runner
      // without mutating #124's historical ledger checksum or re-executing #124:
      await client.query("set session authorization s0_t1c_runner");
      try {
        const preflight = await runMigrationValidation({
          mode: "dry-run",
          directory: MIGRATION_DIR,
          loadConfig: async () => ({ databaseUrl: "postgres://local" }),
          createClient: passthroughClient,
          log() {},
        });
        assert.deepEqual(preflight.mismatches, [], "preflight dry-run passes when #124 postconditions hold");

        const applySummary = await runMigrationApply({
          directory: MIGRATION_DIR,
          loadConfig: async () => ({ databaseUrl: "postgres://local", projectRef: "s0t1" }),
          createClient: passthroughClient,
          log() {},
        });
        assert.equal(
          applySummary.appliedCount,
          names.length - r2_1Index,
          "only migrations from #129 onward are applied",
        );
        assert.equal(applySummary.skippedCount, r2_1Index, "all 128 prior migrations are skipped");
      } finally {
        await client.query("reset session authorization");
      }

      const { rows: statusTableAclAfter } = await client.query(
        `select coalesce(grantee_role.rolname, 'PUBLIC') as grantee, acl.privilege_type
           from pg_catalog.pg_class c
           cross join lateral pg_catalog.aclexplode(
             coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))
           ) acl
           left join pg_catalog.pg_roles grantee_role on grantee_role.oid = acl.grantee
          where c.oid = 'public.direct_entry_employment_status_events'::pg_catalog.regclass
            and (acl.grantee = 0 or acl.grantee in (
              'anon'::pg_catalog.regrole,
              'authenticated'::pg_catalog.regrole,
              'service_role'::pg_catalog.regrole
            ))
          order by grantee, acl.privilege_type`,
      );
      assert.deepEqual(statusTableAclAfter, [],
        "the forward migration removes every direct table privilege from PUBLIC and client/service roles");

      const { rows: ledger124After } = await client.query(
        "select checksum from public.schema_migrations where version = $1",
        [ACL_MIGRATION],
      );
      assert.equal(
        ledger124After[0]?.checksum,
        S0_T1_C_PRE_PR92_CHECKSUM,
        "compatibility check never rewrites #124's historical ledger checksum",
      );
      const { rows: ledgerCountAfter } = await client.query(
        "select count(*)::integer as total from public.schema_migrations",
      );
      assert.equal(ledgerCountAfter[0]?.total, names.length, "ledger reaches every migration source entry after applying the pending tail");

      const expectedSignatures = [...migration.matchAll(/^\s+'(public\.[^']+)'[,]?$/gm)]
        .map((match) => match[1])
        .filter((sig) => !RETIRED_AI_REPORTS_RPC_SIGNATURES.includes(sig))
        .filter((sig) => !names.includes(ELIMINATE_DUPLICATE_CCCD_MIGRATION_NAME) || !ELIMINATE_DUPLICATE_CCCD_RETIRED_RPC_SIGNATURES.includes(sig));
      const retireAiMigration = await readFile(
        path.join(MIGRATION_DIR, RETIRE_AI_REPORTS_MIGRATION_NAME),
        "utf8",
      );
      const retireAiNormalized = retireAiMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of RETIRED_AI_REPORTS_RPC_SIGNATURES) {
        assert.ok(
          retireAiNormalized.includes(`drop function ${sig.toLowerCase()} restrict;`),
          `AI retirement migration explicitly drops ${sig} with RESTRICT`,
        );
      }
      const r1_2Migration = await readFile(path.join(MIGRATION_DIR, R1_2_MIGRATION), "utf8");
      const r1_2Normalized = r1_2Migration.replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").toLowerCase();
      const r1_2Grant = "grant execute on function " + R1_2_SERVICE_RPC.toLowerCase() + " to service_role;";
      const r1_2Revoke = "revoke all on function " + R1_2_SERVICE_RPC.toLowerCase() +
        " from public, anon, authenticated, service_role;";
      assert.ok(r1_2Normalized.includes(r1_2Grant),
        "R1.2 explicitly grants only its new search RPC to service_role");
      assert.ok(r1_2Normalized.includes(r1_2Revoke),
        "R1.2 revokes client and inherited role access before adding the service grant");
      const f1Migration = await readFile(path.join(MIGRATION_DIR, F1_WORK_REPORTS_MIGRATION_NAME), "utf8");
      assert.match(
        f1Migration,
        /revoke all on function %s from public, anon, authenticated, service_role/,
        "F1 Work Reports revokes all work_report_* functions before granting allowlisted RPCs",
      );
      const assignmentOptionsMigration = await readFile(
        path.join(MIGRATION_DIR, F1_WORK_REPORTS_ASSIGNMENT_OPTIONS_MIGRATION_NAME), "utf8",
      );
      const assignmentOptionsNormalized = assignmentOptionsMigration.replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").toLowerCase();
      const assignmentOptionsGrant = `grant execute on function ${F1_WORK_REPORTS_ASSIGNMENT_OPTIONS_RPC_SIGNATURE.toLowerCase()} to service_role;`;
      const assignmentOptionsRevoke = `revoke all on function ${F1_WORK_REPORTS_ASSIGNMENT_OPTIONS_RPC_SIGNATURE.toLowerCase()} from public, anon, authenticated, service_role;`;
      assert.ok(assignmentOptionsNormalized.includes(assignmentOptionsGrant),
        "assignment options RPC is explicitly granted only to service_role");
      assert.ok(assignmentOptionsNormalized.includes(assignmentOptionsRevoke),
        "assignment options RPC revokes default/client EXECUTE before granting service_role");
      const assignmentTrackingMigration = await readFile(
        path.join(MIGRATION_DIR, F1_WORK_REPORTS_ASSIGNMENT_TRACKING_MIGRATION_NAME), "utf8",
      );
      const assignmentTrackingNormalized = assignmentTrackingMigration.replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").toLowerCase();
      const assignmentTrackingGrant = `grant execute on function ${F1_WORK_REPORTS_ASSIGNMENT_TRACKING_RPC_SIGNATURE.toLowerCase()} to service_role;`;
      const assignmentTrackingRevoke = `revoke all on function ${F1_WORK_REPORTS_ASSIGNMENT_TRACKING_RPC_SIGNATURE.toLowerCase()} from public, anon, authenticated, service_role;`;
      assert.ok(assignmentTrackingNormalized.includes(assignmentTrackingGrant),
        "assignment tracking RPC is explicitly granted only to service_role");
      assert.ok(assignmentTrackingNormalized.includes(assignmentTrackingRevoke),
        "assignment tracking RPC revokes client and inherited EXECUTE before granting service_role");
      const f1_5AnalyticsMigration = await readFile(
        path.join(MIGRATION_DIR, F1_5_WORK_REPORTS_ANALYTICS_MIGRATION_NAME), "utf8",
      );
      assert.match(
        f1_5AnalyticsMigration,
        /revoke all on function public\.work_report__internal_resolve_analytics_scope\(uuid, uuid, boolean, uuid, uuid, uuid\)\s+from public, anon, authenticated, service_role;/i,
        "F1.5 internal analytics scope helper revokes EXECUTE from all roles including service_role",
      );
      const f2ReviewAndDelegationMigration = await readFile(
        path.join(MIGRATION_DIR, F2_WORK_REPORTS_REVIEW_AND_DELEGATION_MIGRATION_NAME), "utf8",
      );
      assert.match(
        f2ReviewAndDelegationMigration,
        /revoke all on function public\.work_report__internal_resolve_capability_authority\(uuid, text, uuid, uuid, timestamptz\)\s+from public, anon, authenticated, service_role;/i,
        "F2 internal capability authority helper revokes EXECUTE from all roles including service_role",
      );
      const wf01Migration = await readFile(
        path.join(MIGRATION_DIR, WF01_WORKFORCE_SNAPSHOT_MIGRATION_NAME), "utf8",
      );
      const wf01Normalized = wf01Migration.replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").toLowerCase();
      const wf01Grant = `grant execute on function ${WF01_WORKFORCE_SNAPSHOT_RPC_SIGNATURE.toLowerCase()} to service_role;`;
      const wf01Revoke = `revoke all on function ${WF01_WORKFORCE_SNAPSHOT_RPC_SIGNATURE.toLowerCase()} from public, anon, authenticated, service_role;`;
      assert.ok(wf01Normalized.includes(wf01Grant),
        "WF-01 workforce reporting RPC is explicitly granted only to service_role");
      assert.ok(wf01Normalized.includes(wf01Revoke),
        "WF-01 workforce reporting RPC revokes client and inherited EXECUTE before granting service_role");
      const wf02Migration = await readFile(
        path.join(MIGRATION_DIR, WF02_WORKFORCE_BALANCE_WAITING_MIGRATION_NAME), "utf8",
      );
      const wf02Normalized = wf02Migration.replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").toLowerCase();
      assert.ok(wf02Normalized.includes(wf01Grant),
        "WF-02 workforce reporting RPC is explicitly granted only to service_role");
      assert.ok(wf02Normalized.includes(wf01Revoke),
        "WF-02 workforce reporting RPC revokes client and inherited EXECUTE before granting service_role");
      const searchMigration = await readFile(
        path.join(MIGRATION_DIR, PROJECT_TEAM_SCOPE_SEARCH_MIGRATION_NAME), "utf8",
      );
      const searchNormalized = searchMigration.replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").toLowerCase();
      const searchGrant = `grant execute on function ${PROJECT_TEAM_SCOPE_SEARCH_RPC_SIGNATURE.toLowerCase()} to service_role;`;
      const searchRevoke = `revoke all on function ${PROJECT_TEAM_SCOPE_SEARCH_RPC_SIGNATURE.toLowerCase()} from public, anon, authenticated, service_role;`;
      assert.ok(searchNormalized.includes(searchGrant),
        "Project<->Team mapping search RPC is explicitly granted only to service_role");
      assert.ok(searchNormalized.includes(searchRevoke),
        "Project<->Team mapping search RPC revokes client and inherited EXECUTE before granting service_role");
      const duplicateSelfServiceMigration = await readFile(
        path.join(MIGRATION_DIR, DUPLICATE_CCCD_SELF_SERVICE_MIGRATION_NAME), "utf8",
      );
      const duplicateSelfServiceNormalized = duplicateSelfServiceMigration.replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").toLowerCase();
      for (const sig of DUPLICATE_CCCD_SELF_SERVICE_RPC_SIGNATURES) {
        const sigGrant = `grant execute on function ${sig.toLowerCase()} to service_role;`;
        const sigRevoke = `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`;
        assert.ok(duplicateSelfServiceNormalized.includes(sigGrant),
          `duplicate CCCD self-service RPC ${sig} is explicitly granted only to service_role`);
        assert.ok(duplicateSelfServiceNormalized.includes(sigRevoke),
          `duplicate CCCD self-service RPC ${sig} revokes client and inherited EXECUTE before granting service_role`);
      }
      assert.match(
        duplicateSelfServiceMigration,
        /revoke all on function public\.direct_entry__internal_apply_entry_void\(\s*uuid,\s*uuid,\s*uuid,\s*integer,\s*uuid,\s*text,\s*text,\s*text,\s*uuid\s*\)\s*from public, anon, authenticated, service_role;/i,
        "shared internal entry-void helper revokes EXECUTE from all roles including service_role",
      );
      const workReportsReaderMigration = await readFile(
        path.join(MIGRATION_DIR, WORK_REPORTS_READER_CONTRACT_MIGRATION_NAME), "utf8",
      );
      const workReportsReaderNormalized = workReportsReaderMigration.replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").toLowerCase();
      for (const sig of WORK_REPORTS_READER_CONTRACT_RPC_SIGNATURES) {
        const sigGrant = `grant execute on function ${sig.toLowerCase()} to service_role;`;
        const sigRevoke = `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`;
        assert.ok(workReportsReaderNormalized.includes(sigGrant),
          `Work Reports reader RPC ${sig} is explicitly granted only to service_role`);
        assert.ok(workReportsReaderNormalized.includes(sigRevoke),
          `Work Reports reader RPC ${sig} revokes client and inherited EXECUTE before granting service_role`);
      }
      const attendanceWp1Migration = await readFile(
        path.join(MIGRATION_DIR, ATTENDANCE_WP1_MIGRATION_NAME), "utf8",
      );
      const attendanceWp1Normalized = attendanceWp1Migration.replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").toLowerCase();
      for (const sig of ATTENDANCE_WP1_RPC_SIGNATURES) {
        const sigGrant = `grant execute on function ${sig.toLowerCase()} to service_role;`;
        const sigRevoke = `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`;
        assert.ok(attendanceWp1Normalized.includes(sigGrant),
          `Attendance WP1 RPC ${sig} is explicitly granted only to service_role`);
        assert.ok(attendanceWp1Normalized.includes(sigRevoke),
          `Attendance WP1 RPC ${sig} revokes client and inherited EXECUTE before granting service_role`);
      }
      assert.match(
        attendanceWp1Migration,
        /revoke all on function public\.attendance__internal_immutable_guard\(\)\s+from public, anon, authenticated, service_role;/i,
        "Attendance WP1 immutable guard trigger helper revokes EXECUTE from all roles including service_role",
      );
      const offboardingMigration = await readFile(
        path.join(MIGRATION_DIR, OFFBOARDING_REPORT_MIGRATION_NAME), "utf8",
      );
      const offboardingNormalized = offboardingMigration.replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").toLowerCase();
      for (const sig of OFFBOARDING_REPORT_RPC_SIGNATURES) {
        const sigGrant = `grant execute on function ${sig.toLowerCase()} to service_role;`;
        const sigRevoke = `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`;
        assert.ok(offboardingNormalized.includes(sigGrant),
          `Offboarding RPC ${sig} is explicitly granted only to service_role`);
        assert.ok(offboardingNormalized.includes(sigRevoke),
          `Offboarding RPC ${sig} revokes client and inherited EXECUTE before granting service_role`);
      }
      const asyncPhotoMigration = await readFile(
        path.join(MIGRATION_DIR, ASYNC_DOCUMENTS_ATTENDANCE_PHOTO_MIGRATION_NAME), "utf8",
      );
      const asyncPhotoNormalized = asyncPhotoMigration.replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").toLowerCase();
      assert.ok(
        asyncPhotoNormalized.includes(
          `grant execute on function ${ASYNC_DOCUMENTS_ATTENDANCE_PHOTO_RPC_SIGNATURE.toLowerCase()} to service_role;`,
        ),
        "Attendance private-photo RPC is explicitly granted only to service_role",
      );
      assert.ok(
        asyncPhotoNormalized.includes(
          `revoke all on function ${ASYNC_DOCUMENTS_ATTENDANCE_PHOTO_RPC_SIGNATURE.toLowerCase()} from public, anon, authenticated, service_role;`,
        ),
        "Attendance private-photo RPC revokes client and inherited EXECUTE before granting service_role",
      );
      const hfOffboardingAndAttendanceMigration = await readFile(
        path.join(MIGRATION_DIR, HF_OFFBOARDING_SUPPRESSION_AND_ATTENDANCE_FILTER_MIGRATION_NAME),
        "utf8",
      );
      const hfOffboardingAndAttendanceNormalized = hfOffboardingAndAttendanceMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of HF_OFFBOARDING_SUPPRESSION_AND_ATTENDANCE_FILTER_RPC_SIGNATURES) {
        const sigGrant = `grant execute on function ${sig.toLowerCase()} to service_role;`;
        const sigRevoke = `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`;
        assert.ok(
          hfOffboardingAndAttendanceNormalized.includes(sigGrant),
          `HF offboarding/attendance RPC ${sig} is explicitly granted only to service_role`,
        );
        assert.ok(
          hfOffboardingAndAttendanceNormalized.includes(sigRevoke),
          `HF offboarding/attendance RPC ${sig} revokes client and inherited EXECUTE before granting service_role`,
        );
      }
      const hfOffboardingPerfMigration = await readFile(
        path.join(MIGRATION_DIR, HF_OFFBOARDING_REPORT_QUERY_PERFORMANCE_MIGRATION_NAME),
        "utf8",
      );
      const hfOffboardingPerfNormalized = hfOffboardingPerfMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      assert.ok(
        hfOffboardingPerfNormalized.includes(
          "revoke all on function public.direct_entry_offboarding_authority(uuid, uuid) from public, anon, authenticated, service_role;",
        ),
        "HF offboarding performance authority helper revokes EXECUTE from all runtime roles",
      );
      assert.ok(
        hfOffboardingPerfNormalized.includes(
          "revoke all on function public.direct_entry__internal_offboarding_candidates(text, uuid, date) from public, anon, authenticated, service_role;",
        ),
        "HF offboarding performance internal candidate helper revokes EXECUTE from all runtime roles",
      );
      for (const sig of [
        ...OFFBOARDING_REPORT_RPC_SIGNATURES,
        "public.direct_entry_offboarding_hide_snapshot(uuid, uuid, uuid, uuid, text, text)",
      ]) {
        assert.ok(
          hfOffboardingPerfNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `HF offboarding performance RPC ${sig} revokes inherited EXECUTE before granting service_role`,
        );
        assert.ok(
          hfOffboardingPerfNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `HF offboarding performance RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      const attendanceSelfHistoryMigration = await readFile(
        path.join(MIGRATION_DIR, ATTENDANCE_SELF_HISTORY_MIGRATION_NAME), "utf8",
      );
      const attendanceSelfHistoryNormalized = attendanceSelfHistoryMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of ATTENDANCE_SELF_HISTORY_RPC_SIGNATURES) {
        const sigGrant = `grant execute on function ${sig.toLowerCase()} to service_role;`;
        const sigRevoke = `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`;
        assert.ok(
          attendanceSelfHistoryNormalized.includes(sigGrant),
          `Attendance self-history RPC ${sig} is explicitly granted only to service_role`,
        );
        assert.ok(
          attendanceSelfHistoryNormalized.includes(sigRevoke),
          `Attendance self-history RPC ${sig} revokes client and inherited EXECUTE before granting service_role`,
        );
      }
      const orgShell01Migration = await readFile(
        path.join(MIGRATION_DIR, ORG_SHELL_01_DEPARTMENTS_MIGRATION_NAME),
        "utf8",
      );
      const orgShell01Normalized = orgShell01Migration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of ORG_SHELL_01_DEPARTMENTS_RPC_SIGNATURES) {
        const sigGrant = `grant execute on function ${sig.toLowerCase()} to service_role;`;
        const sigRevoke = `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`;
        assert.ok(
          orgShell01Normalized.includes(sigGrant),
          `ORG-SHELL-01 RPC ${sig} is explicitly granted only to service_role`,
        );
        assert.ok(
          orgShell01Normalized.includes(sigRevoke),
          `ORG-SHELL-01 RPC ${sig} revokes client and inherited EXECUTE before granting service_role`,
        );
      }
      assert.match(
        orgShell01Migration,
        /revoke all on function public\.org_department__internal_resolve_vfin_default_authority\(uuid, uuid, date\)\s+from public, anon, authenticated, service_role;/i,
        "ORG-SHELL-01 internal VFIN default authority primitive revokes EXECUTE from all roles including service_role",
      );
      const vfin01Migration = await readFile(
        path.join(MIGRATION_DIR, VFIN_01_BACKEND_MIGRATION_NAME),
        "utf8",
      );
      const vfin01Normalized = vfin01Migration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of VFIN_01_BACKEND_RPC_SIGNATURES) {
        const sigGrant = `grant execute on function ${sig.toLowerCase()} to service_role;`;
        const sigRevoke = `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`;
        assert.ok(
          vfin01Normalized.includes(sigGrant),
          `VFIN-01 RPC ${sig} is explicitly granted only to service_role`,
        );
        assert.ok(
          vfin01Normalized.includes(sigRevoke),
          `VFIN-01 RPC ${sig} revokes client and inherited EXECUTE before granting service_role`,
        );
      }
      assert.match(
        vfin01Migration,
        /revoke all on function public\.vendor_finance__internal_resolve_authority\(uuid, uuid\)\s+from public, anon, authenticated, service_role;/i,
        "VFIN-01 internal authority primitive revokes EXECUTE from all roles including service_role",
      );
      const hfWorkReportsMigration = await readFile(
        path.join(MIGRATION_DIR, HF_WORK_REPORTS_GROUPS_AND_ANALYTICS_OPTIONS_MIGRATION_NAME),
        "utf8",
      );
      const hfWorkReportsNormalized = hfWorkReportsMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of HF_WORK_REPORTS_GROUPS_AND_ANALYTICS_OPTIONS_RPC_SIGNATURES) {
        const sigGrant = `grant execute on function ${sig.toLowerCase()} to service_role;`;
        const sigRevoke = `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`;
        assert.ok(
          hfWorkReportsNormalized.includes(sigGrant),
          `HF Work Reports RPC ${sig} is explicitly granted only to service_role`,
        );
        assert.ok(
          hfWorkReportsNormalized.includes(sigRevoke),
          `HF Work Reports RPC ${sig} revokes client and inherited EXECUTE before granting service_role`,
        );
      }
      const vfin02Migration = await readFile(
        path.join(MIGRATION_DIR, VFIN_02_PROJECT_LEDGERS_MIGRATION_NAME),
        "utf8",
      );
      const vfin02Normalized = vfin02Migration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of VFIN_02_PROJECT_LEDGERS_RPC_SIGNATURES) {
        const sigGrant = `grant execute on function ${sig.toLowerCase()} to service_role;`;
        const sigRevoke = `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`;
        assert.ok(
          vfin02Normalized.includes(sigGrant),
          `VFIN-02 RPC ${sig} is explicitly granted only to service_role`,
        );
        assert.ok(
          vfin02Normalized.includes(sigRevoke),
          `VFIN-02 RPC ${sig} revokes client and inherited EXECUTE before granting service_role`,
        );
      }
      const hfVfin02Migration = await readFile(
        path.join(MIGRATION_DIR, HF_VFIN_02_IMPLICIT_VENDOR_PROJECT_MIGRATION_NAME),
        "utf8",
      );
      const hfVfin02Normalized = hfVfin02Migration.replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").toLowerCase();
      assert.equal(HF_VFIN_02_IMPLICIT_VENDOR_PROJECT_RPC_SIGNATURES.length, 23);
      for (const sig of HF_VFIN_02_IMPLICIT_VENDOR_PROJECT_RPC_SIGNATURES) {
        assert.ok(hfVfin02Normalized.includes(`grant execute on function ${sig.toLowerCase()} to service_role;`));
        assert.ok(hfVfin02Normalized.includes(`revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`));
      }
      assert.match(hfVfin02Migration, /drop function public\.vendor_finance_list_project_vendors_admin\(/i);
      assert.match(hfVfin02Migration, /drop function public\.vendor_finance_set_project_vendor_link_admin\(/i);
      assert.match(
        vfin02Migration,
        /revoke all on function public\.vendor_finance__internal_can_actor_write_subledger\(jsonb, uuid, text, text, text, uuid\)\s+from public, anon, authenticated, service_role;/i,
        "VFIN-02 internal sub-ledger write guard revokes EXECUTE from all roles including service_role",
      );
      const cccdQrStage1Migration = await readFile(
        path.join(MIGRATION_DIR, CCCD_QR_ASYNC_STAGE1_MIGRATION_NAME),
        "utf8",
      );
      const cccdQrStage1Normalized = cccdQrStage1Migration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of CCCD_QR_ASYNC_STAGE1_RPC_SIGNATURES) {
        const sigGrant = `grant execute on function ${sig.toLowerCase()} to service_role;`;
        const sigRevoke = `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`;
        assert.ok(
          cccdQrStage1Normalized.includes(sigGrant),
          `CCCD QR Stage 1 RPC ${sig} is explicitly granted only to service_role`,
        );
        assert.ok(
          cccdQrStage1Normalized.includes(sigRevoke),
          `CCCD QR Stage 1 RPC ${sig} revokes client and inherited EXECUTE before granting service_role`,
        );
      }
      assert.ok(
        cccdQrStage1Normalized.includes(
          "revoke all on function public.direct_entry__internal_assert_cccd_qr_read_access(uuid, uuid, uuid) from public, anon, authenticated, service_role;",
        ),
        "CCCD QR Stage 1 internal read-access helper revokes EXECUTE from all roles including service_role",
      );
      assert.ok(
        cccdQrStage1Normalized.includes(
          "revoke all on function public.direct_entry__internal_project_cccd_qr_extraction(public.direct_entry_cccd_qr_extractions, jsonb) from public, anon, authenticated, service_role;",
        ),
        "CCCD QR Stage 1 internal projection helper revokes EXECUTE from all roles including service_role",
      );
      const preWave2CccdReviewMigration = await readFile(
        path.join(MIGRATION_DIR, PRE_WAVE2_CCCD_REVIEW_MIGRATION_NAME),
        "utf8",
      );
      const preWave2CccdReviewNormalized = preWave2CccdReviewMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of PRE_WAVE2_CCCD_REVIEW_RPC_SIGNATURES) {
        const sigGrant = `grant execute on function ${sig.toLowerCase()} to service_role;`;
        const sigRevoke = `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`;
        assert.ok(
          preWave2CccdReviewNormalized.includes(sigGrant),
          `Pre-Wave-2 CCCD Review RPC ${sig} is explicitly granted only to service_role`,
        );
        assert.ok(
          preWave2CccdReviewNormalized.includes(sigRevoke),
          `Pre-Wave-2 CCCD Review RPC ${sig} revokes client and inherited EXECUTE before granting service_role`,
        );
      }
      const cccdManualResolutionMigration = await readFile(
        path.join(MIGRATION_DIR, CCCD_REVIEW_MANUAL_RESOLUTION_MIGRATION_NAME),
        "utf8",
      );
      const cccdManualResolutionNormalized = cccdManualResolutionMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      const cccdManualSig = CCCD_REVIEW_MANUAL_RESOLUTION_RPC_SIGNATURE;
      assert.ok(
        cccdManualResolutionNormalized.includes(
          `grant execute on function ${cccdManualSig} to service_role;`,
        ),
        "manual CCCD review RPC is explicitly granted only to service_role",
      );
      assert.ok(
        cccdManualResolutionNormalized.includes(
          `revoke all on function ${cccdManualSig} from public, anon, authenticated, service_role;`,
        ),
        "manual CCCD review RPC revokes client and inherited EXECUTE before granting service_role",
      );
      assert.ok(
        preWave2CccdReviewNormalized.includes(
          "revoke all on function public.direct_entry__internal_resolve_cccd_review_authority(uuid, uuid, uuid, uuid, text, boolean, uuid) from public, anon, authenticated, service_role;",
        ),
        "Pre-Wave-2 CCCD Review internal authority helper revokes EXECUTE from all roles including service_role",
      );
      assert.ok(
        preWave2CccdReviewNormalized.includes(
          "revoke all on function public.direct_entry__internal_recompute_cccd_reconciliation(uuid, uuid) from public, anon, authenticated, service_role;",
        ),
        "Pre-Wave-2 CCCD Review internal reconciliation helper revokes EXECUTE from all roles including service_role",
      );

      const workReportsAndroidSyncMigration = await readFile(
        path.join(MIGRATION_DIR, WORK_REPORTS_ANDROID_SYNC_AND_UX_MIGRATION_NAME),
        "utf8",
      );
      const workReportsAndroidSyncNormalized = workReportsAndroidSyncMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      assert.ok(
        workReportsAndroidSyncNormalized.includes(
          `grant execute on function ${WORK_REPORTS_ANDROID_SYNC_AND_UX_RPC_SIGNATURE} to service_role;`,
        ),
        "work_report_get_assignment_detail RPC is explicitly granted only to service_role",
      );
      assert.ok(
        workReportsAndroidSyncNormalized.includes(
          `revoke all on function ${WORK_REPORTS_ANDROID_SYNC_AND_UX_RPC_SIGNATURE} from public, anon, authenticated, service_role;`,
        ),
        "work_report_get_assignment_detail RPC revokes client and inherited EXECUTE before granting service_role",
      );

      const adminLinkPersonnelAccountMigration = await readFile(
        path.join(MIGRATION_DIR, ADMIN_LINK_EXISTING_PERSONNEL_ACCOUNT_MIGRATION_NAME),
        "utf8",
      );
      const adminLinkPersonnelAccountNormalized = adminLinkPersonnelAccountMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of ADMIN_LINK_EXISTING_PERSONNEL_ACCOUNT_RPC_SIGNATURES) {
        const sigGrant = `grant execute on function ${sig.toLowerCase()} to service_role;`;
        const sigRevoke = `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`;
        assert.ok(
          adminLinkPersonnelAccountNormalized.includes(sigGrant),
          `Admin Link Personnel Account RPC ${sig} is explicitly granted only to service_role`,
        );
        assert.ok(
          adminLinkPersonnelAccountNormalized.includes(sigRevoke),
          `Admin Link Personnel Account RPC ${sig} revokes client and inherited EXECUTE before granting service_role`,
        );
      }

      const vfin03ContractTypeLedgersMigration = await readFile(
        path.join(MIGRATION_DIR, VFIN_03_CONTRACT_TYPE_LEDGERS_MIGRATION_NAME),
        "utf8",
      );
      const vfin03ContractTypeLedgersNormalized = vfin03ContractTypeLedgersMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of [
        "public.vendor_finance_list_vendors(uuid, uuid, text, text, text, text, uuid, text, text, integer, integer)",
        "public.vendor_finance_get_vendor(uuid, uuid, text, text, uuid, text, text)",
        "public.vendor_finance_list_vendor_entries(uuid, uuid, text, bigint, text, integer, text, uuid, text, text, text)",
        "public.vendor_finance_list_vendor_reconciliations(uuid, uuid, text, integer, integer, text, uuid, text, text)",
        "public.vendor_finance_record_entry(uuid, uuid, text, text, text, text, text, date, text, uuid, text)",
        "public.vendor_finance_preview_opening_batch(uuid, uuid, text, text, date, jsonb)",
        "public.vendor_finance_apply_opening_batch(uuid, uuid, text, text, date, jsonb, text, uuid, text)",
        "public.vendor_finance_create_reconciliation(uuid, uuid, text, text, uuid, text, date, text, text, uuid, text)",
        "public.vendor_finance_classify_unclassified_subledger(uuid, uuid, text, text, uuid, text, text, uuid, text)",
        "public.vendor_finance_get_monthly_report(uuid, uuid, text, text, uuid, text, text)",
      ]) {
        const sigGrant = `grant execute on function ${sig.toLowerCase()} to service_role;`;
        const sigRevoke = `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`;
        assert.ok(
          vfin03ContractTypeLedgersNormalized.includes(sigGrant),
          `VFIN-03 RPC ${sig} is explicitly granted only to service_role`,
        );
        assert.ok(
          vfin03ContractTypeLedgersNormalized.includes(sigRevoke),
          `VFIN-03 RPC ${sig} revokes client and inherited EXECUTE before granting service_role`,
        );
      }

      const leaveWp1Migration = await readFile(
        path.join(MIGRATION_DIR, LEAVE_MANAGEMENT_WP1_MIGRATION_NAME),
        "utf8",
      );
      const leaveWp1Normalized = leaveWp1Migration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of LEAVE_MANAGEMENT_WP1_RPC_SIGNATURES) {
        assert.ok(
          leaveWp1Normalized.includes(sig.toLowerCase()),
          `Leave Management WP1 migration includes signature ${sig}`,
        );
      }

      expectedSignatures.push(R1_2_SERVICE_RPC, ...F1_WORK_REPORTS_SERVICE_RPC_SIGNATURES,
        F1_WORK_REPORTS_ASSIGNMENT_OPTIONS_RPC_SIGNATURE,
        F1_WORK_REPORTS_ASSIGNMENT_TRACKING_RPC_SIGNATURE,
        ...F1_5_WORK_REPORTS_ANALYTICS_RPC_SIGNATURES,
        ...F2_WORK_REPORTS_REVIEW_AND_DELEGATION_RPC_SIGNATURES,
        WF01_WORKFORCE_SNAPSHOT_RPC_SIGNATURE,
        PROJECT_TEAM_SCOPE_SEARCH_RPC_SIGNATURE,
        ...DUPLICATE_CCCD_SELF_SERVICE_RPC_SIGNATURES,
        ...WORK_REPORTS_READER_CONTRACT_RPC_SIGNATURES,
        ...ATTENDANCE_WP1_RPC_SIGNATURES,
        ...ATTENDANCE_ADMIN_REPORT_RPC_SIGNATURES,
        ...OFFBOARDING_REPORT_RPC_SIGNATURES,
        ASYNC_DOCUMENTS_ATTENDANCE_PHOTO_RPC_SIGNATURE,
        ...HF_OFFBOARDING_SUPPRESSION_AND_ATTENDANCE_FILTER_RPC_SIGNATURES,
        ...ATTENDANCE_SELF_HISTORY_RPC_SIGNATURES,
        ...ORG_SHELL_01_DEPARTMENTS_RPC_SIGNATURES.filter(
          (sig) => !WP3B_SUPERSEDED_ORG_RPC_SIGNATURES.includes(sig),
        ),
        ...VFIN_05_COMBINED_PAYMENT_OFFSET_RPC_SIGNATURES,
        ...HF_WORK_REPORTS_GROUPS_AND_ANALYTICS_OPTIONS_RPC_SIGNATURES,
        ...CCCD_QR_ASYNC_STAGE1_RPC_SIGNATURES,
        ...PRE_WAVE2_CCCD_REVIEW_RPC_SIGNATURES,
        CCCD_REVIEW_MANUAL_RESOLUTION_RPC_SIGNATURE,
        WORK_REPORTS_ANDROID_SYNC_AND_UX_RPC_SIGNATURE,
        ...ADMIN_LINK_EXISTING_PERSONNEL_ACCOUNT_RPC_SIGNATURES,
        ...LEAVE_MANAGEMENT_WP1_RPC_SIGNATURES,
        LEAVE_ADMIN_ACCOUNT_STATUS_FILTER_RPC_SIGNATURE,
        ...SALARY_ADVANCE_WP1_RPC_SIGNATURES,
        HF_SALARY_ADVANCE_ACTOR_DISPLAY_NAME_RPC_SIGNATURE,
        HF_SALARY_ADVANCE_VENDOR_EXCLUSION_AND_WORKER_HISTORY_RPC_SIGNATURE,
        HF_SALARY_ADVANCE_PM_WORKER_HISTORY_RPC_SIGNATURE,
        T1A_HOTFIX_SALARY_ADVANCE_ACTOR_ACCESS_RPC_SIGNATURE,
        ...HF_DUPLICATE_CCCD_RESIGNED_WITHDRAW_AND_WORKER_FILTERS_RPC_SIGNATURES,
        DASHBOARD_DETAILED_RECRUITMENT_MATRIX_CATALOG_RPC_SIGNATURE,
        ...WORKER_EDIT_HISTORY_ADMIN_RPC_SIGNATURES,
        ...ATTENDANCE_MONTHLY_MATRIX_BRANCHES_PROJECT_COORDS_RPC_SIGNATURES,
        ...ATTENDANCE_SLOT_POLICY_AND_FOUR_SLOT_MATRIX_RPC_SIGNATURES,
        ...ATTENDANCE_FLEXIBLE_SLOT_POLICY_RPC_SIGNATURES,
        ...ATTENDANCE_EXPLANATIONS_WAVE2_RPC_SIGNATURES,
        ...ATTENDANCE_MULTI_SLOT_POLICY_PROFILES_RPC_SIGNATURES,
        ...WORKER_DIRECTORY_LABOR_TYPE_FILTER_RPC_SIGNATURES,
        ...RECRUITMENT_LOCATION_CATALOG_RPC_SIGNATURES,
        ...RECRUITMENT_POSTS_RPC_SIGNATURES,
        ...RECRUITMENT_POST_LIST_MINE_RPC_SIGNATURES,
        ...RECRUITMENT_POST_PUBLIC_FEED_V1_RPC_SIGNATURES,
        ...RECRUITMENT_POST_LIST_WITH_FACETS_RPC_SIGNATURES,
        ...WP2A_EFFECTIVE_ACCESS_SHADOW_RPC_SIGNATURES,
        ...WP3B_PERSON_ACCOUNT_ORG_RPC_SIGNATURES,
        ...WP5B1_ROLE_EFFECTIVE_ACCESS_RPC_SIGNATURES,
        ...WP7B_ATTENDANCE_ORG_SCOPE_RPC_SIGNATURES,
        ...WP8D_NAV_READONLY_RPC_SIGNATURES,
        ...WP13_PR0_BACKEND_FILTERS_OPTIONAL_REASON_RPC_SIGNATURES,
        ...PR28_UNIFIED_USER_DIRECTORY_READER_RPC_SIGNATURES,
        ...PR28_PERMISSION_GROUPS_FOUNDATION_RPC_SIGNATURES,
        ...PR28_CLEANUP_ADDED_RPC_SIGNATURES,
        ...HF_WORKER_EDIT_HISTORY_ADDED_RPC_SIGNATURES,
        ...HF_BLOCK_MOVE_UNASSIGN_TEAM_LEADER_RPC_SIGNATURES,
        ...VENDOR_REFERRER_ATTRIBUTION_RPC_SIGNATURES,
        ...HR_BULLETINS_RPC_SIGNATURES,
        ...COLLABORATORS_CATALOG_RPC_SIGNATURES,
        ...(names.includes(PUBLIC_JOBS_PORTAL_MIGRATION_NAME) ? PUBLIC_JOBS_PORTAL_RPC_SIGNATURES : []),
        ...PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_ADDED_RPC_SIGNATURES,
        ...(names.includes(PUBLIC_JOB_APPLICATIONS_MIGRATION_NAME) ? PUBLIC_JOB_APPLICATIONS_RPC_SIGNATURES : []),
        ...(names.includes(PARTNER_VENDOR_FINANCE_PORTAL_MIGRATION_NAME) ? PARTNER_VENDOR_FINANCE_PORTAL_RPC_SIGNATURES : []),
        ...(names.includes(WORKER_ACCOUNT_PROVISIONING_AUTHZ_MIGRATION_NAME)
          ? WORKER_ACCOUNT_PROVISIONING_AUTHZ_RPC_SIGNATURES
          : []),
        ...(names.includes(WORKER_PORTAL_PHASE1_ACCOUNTS_AND_LINKS_MIGRATION_NAME)
          ? WORKER_PORTAL_PHASE1_ACCOUNTS_AND_LINKS_RPC_SIGNATURES
          : []),
        ...(names.includes(WORKER_ATTENDANCE_MIGRATION_NAME)
          ? WORKER_ATTENDANCE_RPC_SIGNATURES
          : []),
        ...(names.includes(WORKER_DIRECTORY_ACCOUNT_ACTIONS_MIGRATION_NAME)
          ? [WORKER_DIRECTORY_ACCOUNT_ACTIONS_RPC_SIGNATURE]
          : []),
        ...(names.includes(WORKER_PORTAL_QUICK_APPLY_CONTACT_MIGRATION_NAME)
          ? [WORKER_PORTAL_QUICK_APPLY_CONTACT_RPC_SIGNATURE]
          : []),
        ...(names.includes(REPORTING_OVERVIEW_API_MIGRATION_NAME)
          ? [REPORTING_OVERVIEW_API_RPC_SIGNATURE]
          : []),
        ...(names.includes(FINANCE_V2_RPCS_MIGRATION_NAME)
          ? FINANCE_V2_ADDED_RPC_SIGNATURES
          : []),
        ...(names.includes(FINANCE_V2_UAT_FIX_MIGRATION_NAME)
          ? FINANCE_V2_UAT_FIX_ADDED_RPC_SIGNATURES
          : []),
        ...(names.includes(WORKER_ATTENDANCE_RECONCILIATION_REPORT_MIGRATION_NAME)
          ? WORKER_ATTENDANCE_RECONCILIATION_REPORT_RPC_SIGNATURES
          : []),
        ...(names.includes(WORKER_ATTENDANCE_MID_SHIFT_TRANSFER_MIGRATION_NAME)
          ? WORKER_ATTENDANCE_MID_SHIFT_TRANSFER_RPC_SIGNATURES
          : []),
        ...(names.includes(WORKER_IDENTITY_R3_ROOT_ACCOUNT_MIGRATION_NAME)
          ? WORKER_IDENTITY_R3_ROOT_ACCOUNT_RPC_SIGNATURES
          : []),
        ...(names.includes(HRP_TECH_FIXES_SESSION_PM_FILTER_MIGRATION_NAME)
          ? [HRP_TECH_FIXES_SESSION_PM_FILTER_RPC_SIGNATURE]
          : []),
        ...(names.includes(CRM_V1_FOUNDATION_MIGRATION_NAME)
          ? CRM_V1_FOUNDATION_RPC_SIGNATURES
          : []),
        ...(names.includes(CRM_V1_PHASE2_MIGRATION_NAME)
          ? CRM_V1_PHASE2_RPC_SIGNATURES
          : []),
        ...(names.includes(CRM_V1_PHASE3_OMNICHANNEL_MIGRATION_NAME)
          ? CRM_V1_PHASE3_OMNICHANNEL_RPC_SIGNATURES
          : []),
        ...(names.includes(CRM_V1_PHASE4_DISPATCH_MIGRATION_NAME)
          ? CRM_V1_PHASE4_DISPATCH_ADDED_RPC_SIGNATURES
          : []),
        ...(names.includes(CRM_V1_OFFBOARDING_3_SOURCES_MIGRATION_NAME)
          ? CRM_V1_OFFBOARDING_3_SOURCES_RPC_SIGNATURES
          : []),
        ...(names.includes(CRM_V1_HOTFIX2_MIGRATION_NAME)
          ? CRM_V1_HOTFIX2_RPC_SIGNATURES
          : []),
        ...(names.includes(CRM_V1_UNIFIED_POOL_MIGRATION_NAME)
          ? CRM_V1_UNIFIED_POOL_RPC_SIGNATURES
          : []),
        ...(names.includes(VENDOR_FINANCE_ENTRIES_BATCH_MIGRATION_NAME)
          ? VENDOR_FINANCE_ENTRIES_BATCH_RPC_SIGNATURES
          : []),
        ...(names.includes(VENDOR_FINANCE_EXPLICIT_PERIOD_MIGRATION_NAME)
          ? VENDOR_FINANCE_EXPLICIT_PERIOD_ADDED_RPC_SIGNATURES
          : []),
        ...(names.includes(VENDOR_FINANCE_AUTO_PERIOD_EDIT_DELETE_MIGRATION_NAME)
          ? VENDOR_FINANCE_AUTO_PERIOD_EDIT_DELETE_RPC_SIGNATURES
          : []),
        ...(names.includes(VENDOR_FINANCE_LIST_PERIOD_METRICS_MIGRATION_NAME)
          ? VENDOR_FINANCE_LIST_PERIOD_METRICS_ADDED_RPC_SIGNATURES
          : []),
        ...(names.includes(CRM_QLDA_HANDOFF_MIGRATION_NAME)
          ? CRM_QLDA_HANDOFF_RPC_SIGNATURES
          : []),
        ...(names.includes(CRM_PENDING_INTAKE_MISMATCH_MIGRATION_NAME)
          ? CRM_PENDING_INTAKE_MISMATCH_RPC_SIGNATURES
          : []),
        ...(names.includes(CRM_DISPUTE_QLDA_AND_RESOLVER_MIGRATION_NAME)
          ? CRM_DISPUTE_QLDA_AND_RESOLVER_RPC_SIGNATURES
          : []),
        ...(names.includes(PENDING_INTAKE_CANCEL_AND_BATCH_VIEW_MIGRATION_NAME)
          ? PENDING_INTAKE_CANCEL_AND_BATCH_VIEW_RPC_SIGNATURES
          : []),
        ...(names.includes(PROJECT_HUB_360_MIGRATION_NAME)
          ? PROJECT_HUB_360_RPC_SIGNATURES
          : []),
        ...(names.includes(PROJECT_HUB_360_MEDIA_MIGRATION_NAME)
          ? PROJECT_HUB_360_MEDIA_RPC_SIGNATURES
          : []),
        ...(names.includes(SECURITY_AUDIT_HARDENING_MIGRATION_NAME)
          ? SECURITY_AUDIT_HARDENING_RPC_SIGNATURES
          : []),
        ...(names.includes(CRM_PUSH_NOTIFICATIONS_MIGRATION_NAME)
          ? CRM_PUSH_NOTIFICATIONS_RPC_SIGNATURES
          : []),
        ...(names.includes(CRM_VENDOR_OFFBOARDING_PM_HYBRID_MIGRATION_NAME)
          ? CRM_VENDOR_OFFBOARDING_PM_HYBRID_RPC_SIGNATURES
          : []),
        ...(names.includes(CRM_TELESALE_AND_POOL_CLEANUP_MIGRATION_NAME)
          ? CRM_TELESALE_AND_POOL_CLEANUP_RPC_SIGNATURES
          : []),
        ...(names.includes(APPROVAL_HUB_PHASE1_MIGRATION_NAME)
          ? APPROVAL_HUB_PHASE1_RPC_SIGNATURES
          : []),
        ...(names.includes(APPROVAL_HUB_PHASE2_MIGRATION_NAME)
          ? APPROVAL_HUB_PHASE2_RPC_SIGNATURES
          : []),
        ...(names.includes(WORKDAY_PAYROLL_PHASE3_MIGRATION_NAME)
          ? WORKDAY_PAYROLL_PHASE3_RPC_SIGNATURES
          : []),
        ...(names.includes(APPROVAL_WORKDAY_PHASE4A_MIGRATION_NAME)
          ? APPROVAL_WORKDAY_PHASE4A_RPC_SIGNATURES
          : []),
        ...(names.includes(APPROVAL_WORKDAY_PHASE5_MIGRATION_NAME)
          ? APPROVAL_WORKDAY_PHASE5_RPC_SIGNATURES
          : []),
        ...(names.includes(WORKER_COMPLAINTS_AND_REFERRALS_MIGRATION_NAME)
          ? WORKER_COMPLAINTS_AND_REFERRALS_RPC_SIGNATURES
          : []),
        ...(names.includes(WORKER_COMPLAINTS_GOVERNANCE_V2_MIGRATION_NAME)
          ? WORKER_COMPLAINTS_GOVERNANCE_V2_RPC_SIGNATURES
          : []),
        ...(names.includes(JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_MIGRATION_NAME)
          ? JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_ADDED_RPC_SIGNATURES
          : []),
        ...(names.includes(USER_PERSONAL_APPEARANCE_PREFERENCES_MIGRATION_NAME)
          ? USER_PERSONAL_APPEARANCE_PREFERENCES_RPC_SIGNATURES
          : []),
        ...(names.includes(BRANCH_360_PHASE1_MIGRATION_NAME)
          ? BRANCH_360_PHASE1_RPC_SIGNATURES
          : []),
        ...(names.includes(BRANCH_360_PHASE2_AND_3_MIGRATION_NAME)
          ? BRANCH_360_PHASE2_AND_3_ADDED_RPC_SIGNATURES
          : []),
        ...(names.includes(BRANCH_360_PHASE4_AND_5_MIGRATION_NAME)
          ? BRANCH_360_PHASE4_AND_5_RPC_SIGNATURES
          : []),
        ...(names.includes(VENDOR_FINANCE_TAX_LEDGER_MIGRATION_NAME)
          ? VENDOR_FINANCE_TAX_LEDGER_ADDED_RPC_SIGNATURES
          : []),
        ...(names.includes(APPROVAL_ADMIN_TEMPLATE_TOGGLE_AND_DELETE_VERSION_MIGRATION_NAME)
          ? APPROVAL_ADMIN_TEMPLATE_TOGGLE_AND_DELETE_VERSION_RPC_SIGNATURES
          : []),
        ...(names.includes(APPROVAL_CUSTOM_APPROVER_GROUPS_MIGRATION_NAME)
          ? APPROVAL_CUSTOM_APPROVER_GROUPS_RPC_SIGNATURES
          : []),
        ...(names.includes(CRM_MULTI_FANPAGE_BRANCH_ROUTING_MIGRATION_NAME)
          ? CRM_MULTI_FANPAGE_BRANCH_ROUTING_RPC_SIGNATURES
          : []),
        ...(names.includes(ASSETS_UX_UPGRADES_MIGRATION_NAME)
          ? ASSETS_UX_UPGRADES_RPC_SIGNATURES
          : []),
        ...(names.includes(WORKER_BANK_QR_MIGRATION_NAME)
          ? WORKER_BANK_QR_RPC_SIGNATURES
          : []),
        ...(names.includes(ADMIN_DELETE_EPISODE_MIGRATION_NAME)
          ? ADMIN_DELETE_EPISODE_RPC_SIGNATURES
          : []),
        ...(names.includes(SALARY_ADVANCE_ADMIN_BOD_EDIT_MIGRATION_NAME)
          ? SALARY_ADVANCE_ADMIN_BOD_EDIT_RPC_SIGNATURES
          : []),
        ...(names.includes(SALARY_ADVANCE_DISBURSING_ACCOUNTANTS_MIGRATION_NAME)
          ? SALARY_ADVANCE_DISBURSING_ACCOUNTANTS_RPC_SIGNATURES
          : []),
        ...(names.includes(SALARY_ADVANCE_DISBURSEMENT_BATCHES_MIGRATION_NAME)
          ? SALARY_ADVANCE_DISBURSEMENT_BATCHES_RPC_SIGNATURES
          : []),
        ...(names.includes(WORKER_PORTAL_SALARY_ADVANCES_MIGRATION_NAME)
          ? WORKER_PORTAL_SALARY_ADVANCES_RPC_SIGNATURES
          : []),
        ...(names.includes(CRM_RETURNED_TO_WORK_SYNC_AND_AUDIT_MIGRATION_NAME)
          ? CRM_RETURNED_TO_WORK_SYNC_AND_AUDIT_RPC_SIGNATURES
          : []),
        ...(names.includes(LEAVE_APPROVAL_INBOX_FILTERS_AND_HISTORY_MIGRATION_NAME)
          ? LEAVE_APPROVAL_INBOX_FILTERS_AND_HISTORY_RPC_SIGNATURES
          : []),
        ...(names.includes(DIRECT_ENTRY_PERMANENT_OVER_90D_AUDIT_MIGRATION_NAME)
          ? DIRECT_ENTRY_PERMANENT_OVER_90D_AUDIT_RPC_SIGNATURES
          : []),
        ...(names.includes(CRM_BRANCH_LEADER_HARD_SCOPING_MIGRATION_NAME)
          ? CRM_BRANCH_LEADER_HARD_SCOPING_RPC_SIGNATURES
          : []),
        ...(names.includes(CRM_BRANCH_OFFBOARDING_RECALL_MIGRATION_NAME)
          ? CRM_BRANCH_OFFBOARDING_RECALL_RPC_SIGNATURES
        : []),
        ...(names.includes(PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_MIGRATION_NAME)
          ? PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_RPC_SIGNATURES
          : []),
        ...(names.includes(PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_MIGRATION_NAME)
          ? PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_RPC_SIGNATURES
          : []),
        ...(names.includes(ACCOUNTING_KPI_QUANTITATIVE_ENGINE_MIGRATION_NAME)
          ? ACCOUNTING_KPI_QUANTITATIVE_ENGINE_RPC_SIGNATURES
          : []),
        ...(names.includes(WORKER_APP_NOTIFICATIONS_V2_MIGRATION_NAME)
          ? WORKER_APP_NOTIFICATIONS_V2_RPC_SIGNATURES
          : []),
        ...(names.includes(WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_MIGRATION_NAME)
          ? WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_RPC_SIGNATURES
          : []),
        ...(names.includes(UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_MIGRATION_NAME)
          ? UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_RPC_SIGNATURES
          : []),
        ...(names.includes(WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_MIGRATION_NAME)
          ? WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_RPC_SIGNATURES
          : []),
        ...(names.includes(UNIFIED_PAYROLL_LEDGER_WAVE3_MIGRATION_NAME)
          ? UNIFIED_PAYROLL_LEDGER_WAVE3_RPC_SIGNATURES
          : []),
        ...(names.includes(BCC_RECONCILIATION_WAVE4_MIGRATION_NAME)
          ? BCC_RECONCILIATION_WAVE4_RPC_SIGNATURES
          : []),
        ...(names.includes(WORKER_GUEST_SELF_REGISTRATION_MIGRATION_NAME)
          ? WORKER_GUEST_SELF_REGISTRATION_RPC_SIGNATURES
          : []),
        WORK_REPORT_ASSIGNMENT_ACCESS_PROBE_RPC_SIGNATURE);
      const retireVendorReferrerApplied = names.includes(RETIRE_VENDOR_REFERRER_FLOW_MIGRATION_NAME);
      const financeV2RpcsApplied = names.includes(FINANCE_V2_RPCS_MIGRATION_NAME);
      const financeV2UatFixApplied = names.includes(FINANCE_V2_UAT_FIX_MIGRATION_NAME);
      const eliminateDuplicateCccdApplied = names.includes(ELIMINATE_DUPLICATE_CCCD_MIGRATION_NAME);
      const crmPhase4DispatchApplied = names.includes(CRM_V1_PHASE4_DISPATCH_MIGRATION_NAME);
      const vendorFinanceExplicitPeriodApplied = names.includes(VENDOR_FINANCE_EXPLICIT_PERIOD_MIGRATION_NAME);
      const vendorFinanceListPeriodMetricsApplied = names.includes(
        VENDOR_FINANCE_LIST_PERIOD_METRICS_MIGRATION_NAME,
      );
      const jobsContactPhoneAndFinanceFixesApplied = names.includes(
        JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_MIGRATION_NAME,
      );
      const branch360Phase2And3Applied = names.includes(
        BRANCH_360_PHASE2_AND_3_MIGRATION_NAME,
      );
      const vendorFinanceTaxLedgerApplied = names.includes(
        VENDOR_FINANCE_TAX_LEDGER_MIGRATION_NAME,
      );
      for (let idx = expectedSignatures.length - 1; idx >= 0; idx -= 1) {
        if (
          PR28_CLEANUP_RETIRED_RPC_SIGNATURES.includes(expectedSignatures[idx]) ||
          HF_WORKER_EDIT_HISTORY_RETIRED_RPC_SIGNATURES.includes(expectedSignatures[idx]) ||
          PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_RETIRED_RPC_SIGNATURES.includes(expectedSignatures[idx]) ||
          (retireVendorReferrerApplied &&
            VENDOR_REFERRER_ATTRIBUTION_RPC_SIGNATURES.includes(expectedSignatures[idx])) ||
          (financeV2RpcsApplied &&
            FINANCE_V2_RETIRED_RPC_SIGNATURES.includes(expectedSignatures[idx])) ||
          (financeV2UatFixApplied &&
            FINANCE_V2_UAT_FIX_RETIRED_RPC_SIGNATURES.includes(expectedSignatures[idx])) ||
          (eliminateDuplicateCccdApplied &&
            ELIMINATE_DUPLICATE_CCCD_RETIRED_RPC_SIGNATURES.includes(expectedSignatures[idx])) ||
          (crmPhase4DispatchApplied &&
            CRM_V1_PHASE4_DISPATCH_RETIRED_RPC_SIGNATURES.includes(expectedSignatures[idx])) ||
          (vendorFinanceExplicitPeriodApplied &&
            VENDOR_FINANCE_EXPLICIT_PERIOD_RETIRED_RPC_SIGNATURES.includes(expectedSignatures[idx])) ||
          (vendorFinanceListPeriodMetricsApplied &&
            VENDOR_FINANCE_LIST_PERIOD_METRICS_RETIRED_RPC_SIGNATURES.includes(expectedSignatures[idx])) ||
          (jobsContactPhoneAndFinanceFixesApplied &&
            JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_RETIRED_RPC_SIGNATURES.includes(expectedSignatures[idx])) ||
          (branch360Phase2And3Applied &&
            BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES.includes(expectedSignatures[idx])) ||
          (vendorFinanceTaxLedgerApplied &&
            VENDOR_FINANCE_TAX_LEDGER_RETIRED_RPC_SIGNATURES.includes(expectedSignatures[idx]))
        ) {
          expectedSignatures.splice(idx, 1);
        }
      }
      assert.ok(expectedSignatures.length > 0, "the explicit server/invoker allowlist is not empty");
      assert.equal(new Set(expectedSignatures).size, expectedSignatures.length, "the allowlist has no duplicates");
      const { rows: resolvedExpected } = await client.query(
        "select signature, pg_catalog.to_regprocedure(signature)::oid::bigint as oid"
          + " from unnest($1::text[]) as signatures(signature) order by 1",
        [expectedSignatures],
      );
      assert.ok(resolvedExpected.every((row) => row.oid !== null), "all explicit allowlist signatures resolve");
      const expectedOids = resolvedExpected.map((row) => String(row.oid)).sort();
      const expectedOidSet = new Set(expectedOids);
      const sourceServiceOidSet = new Set(sourceService.map((row) => String(row.oid)));
      const allowlistMissingFromSource = resolvedExpected
        .filter((row) => !sourceServiceOidSet.has(String(row.oid))).map((row) => row.signature);
      assert.deepEqual(
        allowlistMissingFromSource,
        [R1_2_SERVICE_RPC, ...F1_WORK_REPORTS_SERVICE_RPC_SIGNATURES,
          F1_WORK_REPORTS_ASSIGNMENT_OPTIONS_RPC_SIGNATURE,
          F1_WORK_REPORTS_ASSIGNMENT_TRACKING_RPC_SIGNATURE,
          ...F1_5_WORK_REPORTS_ANALYTICS_RPC_SIGNATURES,
          ...F2_WORK_REPORTS_REVIEW_AND_DELEGATION_RPC_SIGNATURES,
          WF01_WORKFORCE_SNAPSHOT_RPC_SIGNATURE,
          PROJECT_TEAM_SCOPE_SEARCH_RPC_SIGNATURE,
          ...DUPLICATE_CCCD_SELF_SERVICE_RPC_SIGNATURES,
          ...WORK_REPORTS_READER_CONTRACT_RPC_SIGNATURES,
          ...ATTENDANCE_WP1_RPC_SIGNATURES,
          ...ATTENDANCE_ADMIN_REPORT_RPC_SIGNATURES,
          ...OFFBOARDING_REPORT_RPC_SIGNATURES,
          ASYNC_DOCUMENTS_ATTENDANCE_PHOTO_RPC_SIGNATURE,
          ...HF_OFFBOARDING_SUPPRESSION_AND_ATTENDANCE_FILTER_RPC_SIGNATURES,
          ...ATTENDANCE_SELF_HISTORY_RPC_SIGNATURES,
          ...ORG_SHELL_01_DEPARTMENTS_RPC_SIGNATURES.filter(
          (sig) => !WP3B_SUPERSEDED_ORG_RPC_SIGNATURES.includes(sig),
        ),
          ...VFIN_05_COMBINED_PAYMENT_OFFSET_RPC_SIGNATURES,
          ...HF_WORK_REPORTS_GROUPS_AND_ANALYTICS_OPTIONS_RPC_SIGNATURES,
          ...CCCD_QR_ASYNC_STAGE1_RPC_SIGNATURES,
          ...PRE_WAVE2_CCCD_REVIEW_RPC_SIGNATURES,
          CCCD_REVIEW_MANUAL_RESOLUTION_RPC_SIGNATURE,
          WORK_REPORTS_ANDROID_SYNC_AND_UX_RPC_SIGNATURE,
          ...ADMIN_LINK_EXISTING_PERSONNEL_ACCOUNT_RPC_SIGNATURES,
          ...LEAVE_MANAGEMENT_WP1_RPC_SIGNATURES,
          LEAVE_ADMIN_ACCOUNT_STATUS_FILTER_RPC_SIGNATURE,
          ...SALARY_ADVANCE_WP1_RPC_SIGNATURES,
          HF_SALARY_ADVANCE_ACTOR_DISPLAY_NAME_RPC_SIGNATURE,
          HF_SALARY_ADVANCE_VENDOR_EXCLUSION_AND_WORKER_HISTORY_RPC_SIGNATURE,
          HF_SALARY_ADVANCE_PM_WORKER_HISTORY_RPC_SIGNATURE,
          T1A_HOTFIX_SALARY_ADVANCE_ACTOR_ACCESS_RPC_SIGNATURE,
          ...HF_DUPLICATE_CCCD_RESIGNED_WITHDRAW_AND_WORKER_FILTERS_RPC_SIGNATURES,
          DASHBOARD_DETAILED_RECRUITMENT_MATRIX_CATALOG_RPC_SIGNATURE,
          ...WORKER_EDIT_HISTORY_ADMIN_RPC_SIGNATURES,
          ...ATTENDANCE_MONTHLY_MATRIX_BRANCHES_PROJECT_COORDS_RPC_SIGNATURES,
          ...ATTENDANCE_SLOT_POLICY_AND_FOUR_SLOT_MATRIX_RPC_SIGNATURES,
          ...ATTENDANCE_FLEXIBLE_SLOT_POLICY_RPC_SIGNATURES,
          ...ATTENDANCE_EXPLANATIONS_WAVE2_RPC_SIGNATURES,
          ...ATTENDANCE_MULTI_SLOT_POLICY_PROFILES_RPC_SIGNATURES,
          ...WORKER_DIRECTORY_LABOR_TYPE_FILTER_RPC_SIGNATURES,
          ...RECRUITMENT_LOCATION_CATALOG_RPC_SIGNATURES,
          ...RECRUITMENT_POSTS_RPC_SIGNATURES,
          ...RECRUITMENT_POST_LIST_MINE_RPC_SIGNATURES,
          ...RECRUITMENT_POST_PUBLIC_FEED_V1_RPC_SIGNATURES,
          ...RECRUITMENT_POST_LIST_WITH_FACETS_RPC_SIGNATURES,
          ...WP2A_EFFECTIVE_ACCESS_SHADOW_RPC_SIGNATURES,
          ...WP3B_PERSON_ACCOUNT_ORG_RPC_SIGNATURES,
          ...WP5B1_ROLE_EFFECTIVE_ACCESS_RPC_SIGNATURES,
          ...WP7B_ATTENDANCE_ORG_SCOPE_RPC_SIGNATURES,
          ...WP8D_NAV_READONLY_RPC_SIGNATURES,
          ...WP13_PR0_BACKEND_FILTERS_OPTIONAL_REASON_RPC_SIGNATURES,
          ...PR28_UNIFIED_USER_DIRECTORY_READER_RPC_SIGNATURES,
          ...PR28_PERMISSION_GROUPS_FOUNDATION_RPC_SIGNATURES,
          ...PR28_CLEANUP_ADDED_RPC_SIGNATURES,
          ...HF_WORKER_EDIT_HISTORY_ADDED_RPC_SIGNATURES,
          ...HF_BLOCK_MOVE_UNASSIGN_TEAM_LEADER_RPC_SIGNATURES,
          ...VENDOR_REFERRER_ATTRIBUTION_RPC_SIGNATURES,
          ...HR_BULLETINS_RPC_SIGNATURES,
          ...COLLABORATORS_CATALOG_RPC_SIGNATURES,
          ...(names.includes(PUBLIC_JOBS_PORTAL_MIGRATION_NAME) ? PUBLIC_JOBS_PORTAL_RPC_SIGNATURES : []),
          ...PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_ADDED_RPC_SIGNATURES,
          ...(names.includes(PUBLIC_JOB_APPLICATIONS_MIGRATION_NAME) ? PUBLIC_JOB_APPLICATIONS_RPC_SIGNATURES : []),
          ...(names.includes(PARTNER_VENDOR_FINANCE_PORTAL_MIGRATION_NAME) ? PARTNER_VENDOR_FINANCE_PORTAL_RPC_SIGNATURES : []),
          ...(names.includes(WORKER_ACCOUNT_PROVISIONING_AUTHZ_MIGRATION_NAME)
            ? WORKER_ACCOUNT_PROVISIONING_AUTHZ_RPC_SIGNATURES
            : []),
          ...(names.includes(WORKER_PORTAL_PHASE1_ACCOUNTS_AND_LINKS_MIGRATION_NAME)
            ? WORKER_PORTAL_PHASE1_ACCOUNTS_AND_LINKS_RPC_SIGNATURES
            : []),
          ...(names.includes(WORKER_ATTENDANCE_MIGRATION_NAME)
            ? WORKER_ATTENDANCE_RPC_SIGNATURES
            : []),
          ...(names.includes(WORKER_DIRECTORY_ACCOUNT_ACTIONS_MIGRATION_NAME)
            ? [WORKER_DIRECTORY_ACCOUNT_ACTIONS_RPC_SIGNATURE]
            : []),
          ...(names.includes(WORKER_PORTAL_QUICK_APPLY_CONTACT_MIGRATION_NAME)
            ? [WORKER_PORTAL_QUICK_APPLY_CONTACT_RPC_SIGNATURE]
            : []),
          ...(names.includes(REPORTING_OVERVIEW_API_MIGRATION_NAME)
            ? [REPORTING_OVERVIEW_API_RPC_SIGNATURE]
            : []),
          ...(financeV2RpcsApplied
            ? FINANCE_V2_ADDED_RPC_SIGNATURES
            : []),
          ...(financeV2UatFixApplied
            ? FINANCE_V2_UAT_FIX_ADDED_RPC_SIGNATURES
            : []),
          ...(names.includes(WORKER_ATTENDANCE_RECONCILIATION_REPORT_MIGRATION_NAME)
            ? WORKER_ATTENDANCE_RECONCILIATION_REPORT_RPC_SIGNATURES
            : []),
          ...(names.includes(WORKER_ATTENDANCE_MID_SHIFT_TRANSFER_MIGRATION_NAME)
            ? WORKER_ATTENDANCE_MID_SHIFT_TRANSFER_RPC_SIGNATURES
            : []),
          ...(names.includes(WORKER_IDENTITY_R3_ROOT_ACCOUNT_MIGRATION_NAME)
            ? WORKER_IDENTITY_R3_ROOT_ACCOUNT_RPC_SIGNATURES
            : []),
          ...(names.includes(HRP_TECH_FIXES_SESSION_PM_FILTER_MIGRATION_NAME)
            ? [HRP_TECH_FIXES_SESSION_PM_FILTER_RPC_SIGNATURE]
            : []),
          ...(names.includes(CRM_V1_FOUNDATION_MIGRATION_NAME)
            ? CRM_V1_FOUNDATION_RPC_SIGNATURES
            : []),
          ...(names.includes(CRM_V1_PHASE2_MIGRATION_NAME)
            ? CRM_V1_PHASE2_RPC_SIGNATURES
            : []),
          ...(names.includes(CRM_V1_PHASE3_OMNICHANNEL_MIGRATION_NAME)
            ? CRM_V1_PHASE3_OMNICHANNEL_RPC_SIGNATURES
            : []),
          ...(crmPhase4DispatchApplied
            ? CRM_V1_PHASE4_DISPATCH_ADDED_RPC_SIGNATURES
            : []),
          ...(names.includes(CRM_V1_OFFBOARDING_3_SOURCES_MIGRATION_NAME)
            ? CRM_V1_OFFBOARDING_3_SOURCES_RPC_SIGNATURES
            : []),
          ...(names.includes(CRM_V1_HOTFIX2_MIGRATION_NAME)
            ? CRM_V1_HOTFIX2_RPC_SIGNATURES
            : []),
          ...(names.includes(CRM_V1_UNIFIED_POOL_MIGRATION_NAME)
            ? CRM_V1_UNIFIED_POOL_RPC_SIGNATURES
            : []),
          ...(names.includes(VENDOR_FINANCE_ENTRIES_BATCH_MIGRATION_NAME)
            ? VENDOR_FINANCE_ENTRIES_BATCH_RPC_SIGNATURES
            : []),
          ...(vendorFinanceExplicitPeriodApplied
            ? VENDOR_FINANCE_EXPLICIT_PERIOD_ADDED_RPC_SIGNATURES
            : []),
          ...(names.includes(VENDOR_FINANCE_AUTO_PERIOD_EDIT_DELETE_MIGRATION_NAME)
            ? VENDOR_FINANCE_AUTO_PERIOD_EDIT_DELETE_RPC_SIGNATURES
            : []),
          ...(vendorFinanceListPeriodMetricsApplied
            ? VENDOR_FINANCE_LIST_PERIOD_METRICS_ADDED_RPC_SIGNATURES
            : []),
          ...(names.includes(CRM_QLDA_HANDOFF_MIGRATION_NAME)
            ? CRM_QLDA_HANDOFF_RPC_SIGNATURES
            : []),
          ...(names.includes(CRM_PENDING_INTAKE_MISMATCH_MIGRATION_NAME)
            ? CRM_PENDING_INTAKE_MISMATCH_RPC_SIGNATURES
            : []),
          ...(names.includes(CRM_DISPUTE_QLDA_AND_RESOLVER_MIGRATION_NAME)
            ? CRM_DISPUTE_QLDA_AND_RESOLVER_RPC_SIGNATURES
            : []),
          ...(names.includes(PENDING_INTAKE_CANCEL_AND_BATCH_VIEW_MIGRATION_NAME)
            ? PENDING_INTAKE_CANCEL_AND_BATCH_VIEW_RPC_SIGNATURES
            : []),
          ...(names.includes(PROJECT_HUB_360_MIGRATION_NAME)
            ? PROJECT_HUB_360_RPC_SIGNATURES
            : []),
          ...(names.includes(PROJECT_HUB_360_MEDIA_MIGRATION_NAME)
            ? PROJECT_HUB_360_MEDIA_RPC_SIGNATURES
            : []),
          ...(names.includes(SECURITY_AUDIT_HARDENING_MIGRATION_NAME)
            ? SECURITY_AUDIT_HARDENING_RPC_SIGNATURES
            : []),
          ...(names.includes(CRM_PUSH_NOTIFICATIONS_MIGRATION_NAME)
            ? CRM_PUSH_NOTIFICATIONS_RPC_SIGNATURES
            : []),
          ...(names.includes(CRM_VENDOR_OFFBOARDING_PM_HYBRID_MIGRATION_NAME)
            ? CRM_VENDOR_OFFBOARDING_PM_HYBRID_RPC_SIGNATURES
            : []),
          ...(names.includes(CRM_TELESALE_AND_POOL_CLEANUP_MIGRATION_NAME)
            ? CRM_TELESALE_AND_POOL_CLEANUP_RPC_SIGNATURES
            : []),
          ...(names.includes(APPROVAL_HUB_PHASE1_MIGRATION_NAME)
            ? APPROVAL_HUB_PHASE1_RPC_SIGNATURES
            : []),
          ...(names.includes(APPROVAL_HUB_PHASE2_MIGRATION_NAME)
            ? APPROVAL_HUB_PHASE2_RPC_SIGNATURES
            : []),
          ...(names.includes(WORKDAY_PAYROLL_PHASE3_MIGRATION_NAME)
            ? WORKDAY_PAYROLL_PHASE3_RPC_SIGNATURES
            : []),
          ...(names.includes(APPROVAL_WORKDAY_PHASE4A_MIGRATION_NAME)
            ? APPROVAL_WORKDAY_PHASE4A_RPC_SIGNATURES
            : []),
          ...(names.includes(APPROVAL_WORKDAY_PHASE5_MIGRATION_NAME)
            ? APPROVAL_WORKDAY_PHASE5_RPC_SIGNATURES
            : []),
          ...(names.includes(WORKER_COMPLAINTS_AND_REFERRALS_MIGRATION_NAME)
            ? WORKER_COMPLAINTS_AND_REFERRALS_RPC_SIGNATURES
            : []),
          ...(names.includes(WORKER_COMPLAINTS_GOVERNANCE_V2_MIGRATION_NAME)
            ? WORKER_COMPLAINTS_GOVERNANCE_V2_RPC_SIGNATURES
            : []),
          ...(names.includes(JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_MIGRATION_NAME)
            ? JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_ADDED_RPC_SIGNATURES
            : []),
          ...(names.includes(USER_PERSONAL_APPEARANCE_PREFERENCES_MIGRATION_NAME)
            ? USER_PERSONAL_APPEARANCE_PREFERENCES_RPC_SIGNATURES
            : []),
          ...(names.includes(BRANCH_360_PHASE1_MIGRATION_NAME)
            ? BRANCH_360_PHASE1_RPC_SIGNATURES
            : []),
          ...(names.includes(BRANCH_360_PHASE2_AND_3_MIGRATION_NAME)
            ? BRANCH_360_PHASE2_AND_3_ADDED_RPC_SIGNATURES
            : []),
          ...(names.includes(BRANCH_360_PHASE4_AND_5_MIGRATION_NAME)
            ? BRANCH_360_PHASE4_AND_5_RPC_SIGNATURES
            : []),
          ...(vendorFinanceTaxLedgerApplied
            ? VENDOR_FINANCE_TAX_LEDGER_ADDED_RPC_SIGNATURES
            : []),
          ...(names.includes(APPROVAL_ADMIN_TEMPLATE_TOGGLE_AND_DELETE_VERSION_MIGRATION_NAME)
            ? APPROVAL_ADMIN_TEMPLATE_TOGGLE_AND_DELETE_VERSION_RPC_SIGNATURES
            : []),
          ...(names.includes(APPROVAL_CUSTOM_APPROVER_GROUPS_MIGRATION_NAME)
            ? APPROVAL_CUSTOM_APPROVER_GROUPS_RPC_SIGNATURES
            : []),
          ...(names.includes(CRM_MULTI_FANPAGE_BRANCH_ROUTING_MIGRATION_NAME)
            ? CRM_MULTI_FANPAGE_BRANCH_ROUTING_RPC_SIGNATURES
            : []),
          ...(names.includes(ASSETS_UX_UPGRADES_MIGRATION_NAME)
            ? ASSETS_UX_UPGRADES_RPC_SIGNATURES
            : []),
          ...(names.includes(WORKER_BANK_QR_MIGRATION_NAME)
            ? WORKER_BANK_QR_RPC_SIGNATURES
            : []),
          ...(names.includes(ADMIN_DELETE_EPISODE_MIGRATION_NAME)
            ? ADMIN_DELETE_EPISODE_RPC_SIGNATURES
            : []),
          ...(names.includes(SALARY_ADVANCE_ADMIN_BOD_EDIT_MIGRATION_NAME)
            ? SALARY_ADVANCE_ADMIN_BOD_EDIT_RPC_SIGNATURES
            : []),
          ...(names.includes(SALARY_ADVANCE_DISBURSING_ACCOUNTANTS_MIGRATION_NAME)
            ? SALARY_ADVANCE_DISBURSING_ACCOUNTANTS_RPC_SIGNATURES
            : []),
          ...(names.includes(SALARY_ADVANCE_DISBURSEMENT_BATCHES_MIGRATION_NAME)
            ? SALARY_ADVANCE_DISBURSEMENT_BATCHES_RPC_SIGNATURES
            : []),
          ...(names.includes(WORKER_PORTAL_SALARY_ADVANCES_MIGRATION_NAME)
            ? WORKER_PORTAL_SALARY_ADVANCES_RPC_SIGNATURES
            : []),
          ...(names.includes(CRM_RETURNED_TO_WORK_SYNC_AND_AUDIT_MIGRATION_NAME)
            ? CRM_RETURNED_TO_WORK_SYNC_AND_AUDIT_RPC_SIGNATURES
            : []),
          ...(names.includes(LEAVE_APPROVAL_INBOX_FILTERS_AND_HISTORY_MIGRATION_NAME)
            ? LEAVE_APPROVAL_INBOX_FILTERS_AND_HISTORY_RPC_SIGNATURES
            : []),
          ...(names.includes(DIRECT_ENTRY_PERMANENT_OVER_90D_AUDIT_MIGRATION_NAME)
            ? DIRECT_ENTRY_PERMANENT_OVER_90D_AUDIT_RPC_SIGNATURES
            : []),
          ...(names.includes(CRM_BRANCH_LEADER_HARD_SCOPING_MIGRATION_NAME)
            ? CRM_BRANCH_LEADER_HARD_SCOPING_RPC_SIGNATURES
            : []),
          ...(names.includes(CRM_BRANCH_OFFBOARDING_RECALL_MIGRATION_NAME)
            ? CRM_BRANCH_OFFBOARDING_RECALL_RPC_SIGNATURES
          : []),
          ...(names.includes(PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_MIGRATION_NAME)
            ? PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_RPC_SIGNATURES
            : []),
          ...(names.includes(PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_MIGRATION_NAME)
            ? PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_RPC_SIGNATURES
            : []),
          ...(names.includes(ACCOUNTING_KPI_QUANTITATIVE_ENGINE_MIGRATION_NAME)
            ? ACCOUNTING_KPI_QUANTITATIVE_ENGINE_RPC_SIGNATURES
            : []),
          ...(names.includes(WORKER_APP_NOTIFICATIONS_V2_MIGRATION_NAME)
            ? WORKER_APP_NOTIFICATIONS_V2_RPC_SIGNATURES
            : []),
          ...(names.includes(WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_MIGRATION_NAME)
            ? WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_RPC_SIGNATURES
            : []),
          ...(names.includes(UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_MIGRATION_NAME)
            ? UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_RPC_SIGNATURES
            : []),
          ...(names.includes(WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_MIGRATION_NAME)
            ? WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_RPC_SIGNATURES
            : []),
          ...(names.includes(UNIFIED_PAYROLL_LEDGER_WAVE3_MIGRATION_NAME)
            ? UNIFIED_PAYROLL_LEDGER_WAVE3_RPC_SIGNATURES
            : []),
          ...(names.includes(BCC_RECONCILIATION_WAVE4_MIGRATION_NAME)
            ? BCC_RECONCILIATION_WAVE4_RPC_SIGNATURES
            : []),
          ...(names.includes(WORKER_GUEST_SELF_REGISTRATION_MIGRATION_NAME)
            ? WORKER_GUEST_SELF_REGISTRATION_RPC_SIGNATURES
            : []),
          WORK_REPORT_ASSIGNMENT_ACCESS_PROBE_RPC_SIGNATURE]
          .filter((sig) => !PR28_CLEANUP_RETIRED_RPC_SIGNATURES.includes(sig))
          .filter((sig) => !HF_WORKER_EDIT_HISTORY_RETIRED_RPC_SIGNATURES.includes(sig))
          .filter((sig) => !PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_RETIRED_RPC_SIGNATURES.includes(sig))
          .filter(
            (sig) =>
              !retireVendorReferrerApplied ||
              !VENDOR_REFERRER_ATTRIBUTION_RPC_SIGNATURES.includes(sig),
          )
          .filter(
            (sig) =>
              !financeV2RpcsApplied ||
              !FINANCE_V2_RETIRED_RPC_SIGNATURES.includes(sig),
          )
          .filter(
            (sig) =>
              !financeV2UatFixApplied ||
              !FINANCE_V2_UAT_FIX_RETIRED_RPC_SIGNATURES.includes(sig),
          )
          .filter(
            (sig) =>
              !eliminateDuplicateCccdApplied ||
              !ELIMINATE_DUPLICATE_CCCD_RETIRED_RPC_SIGNATURES.includes(sig),
          )
          .filter(
            (sig) =>
              !crmPhase4DispatchApplied ||
              !CRM_V1_PHASE4_DISPATCH_RETIRED_RPC_SIGNATURES.includes(sig),
          )
          .filter(
            (sig) =>
              !vendorFinanceExplicitPeriodApplied ||
              !VENDOR_FINANCE_EXPLICIT_PERIOD_RETIRED_RPC_SIGNATURES.includes(sig),
          )
          .filter(
            (sig) =>
              !vendorFinanceListPeriodMetricsApplied ||
              !VENDOR_FINANCE_LIST_PERIOD_METRICS_RETIRED_RPC_SIGNATURES.includes(sig),
          )
          .filter(
            (sig) =>
              !jobsContactPhoneAndFinanceFixesApplied ||
              !JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_RETIRED_RPC_SIGNATURES.includes(sig),
          )
          .filter(
            (sig) =>
              !branch360Phase2And3Applied ||
              !BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES.includes(sig),
          )
          .filter(
            (sig) =>
              !vendorFinanceTaxLedgerApplied ||
              !VENDOR_FINANCE_TAX_LEDGER_RETIRED_RPC_SIGNATURES.includes(sig),
          )
          .sort(),
        "only explicitly reviewed post-S0 RPCs add service_role grants after the S0 baseline",
      );
      const recruitmentLocationCatalogMigration = await readFile(
        path.join(MIGRATION_DIR, RECRUITMENT_LOCATION_CATALOG_MIGRATION_NAME),
        "utf8",
      );
      const recruitmentLocationCatalogNormalized = recruitmentLocationCatalogMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of RECRUITMENT_LOCATION_CATALOG_RPC_SIGNATURES) {
        assert.ok(
          recruitmentLocationCatalogNormalized.includes(sig.toLowerCase()),
          `recruitment location catalog migration includes signature ${sig}`,
        );
      }
      const recruitmentPostsMigration = await readFile(
        path.join(MIGRATION_DIR, RECRUITMENT_POSTS_MIGRATION_NAME),
        "utf8",
      );
      const recruitmentPostsNormalized = recruitmentPostsMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of RECRUITMENT_POSTS_RPC_SIGNATURES) {
        assert.ok(
          recruitmentPostsNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `recruitment posts RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          recruitmentPostsNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `recruitment posts RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      for (const internalSig of [
        "public.recruitment_post__internal_actor_is_full_admin_or_bod(uuid)",
        "public.recruitment_post__internal_actor_label(uuid)",
        "public.recruitment_post__internal_idempotency_begin(uuid, text, text, text)",
        "public.recruitment_post__internal_filter_hash(text, uuid, uuid, text, date, date)",
        "public.recruitment_post__internal_normalize_payload(text, jsonb)",
        "public.recruitment_post__internal_snapshot(public.recruitment_project_briefs, text[])",
        "public.recruitment_post__internal_projection(public.recruitment_project_briefs, uuid)",
        "public.recruitment_post__internal_briefs_write_guard()",
        "public.recruitment_post__internal_brief_labor_write_guard()",
        "public.recruitment_post__internal_guard_park_province_change()",
      ]) {
        assert.ok(
          recruitmentPostsNormalized.includes(
            `revoke all on function ${internalSig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `recruitment posts internal helper ${internalSig} revokes EXECUTE from all roles including service_role`,
        );
      }
      const recruitmentPostListMineMigration = await readFile(
        path.join(MIGRATION_DIR, RECRUITMENT_POST_LIST_MINE_MIGRATION_NAME),
        "utf8",
      );
      const recruitmentPostListMineNormalized = recruitmentPostListMineMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of [
        "public.recruitment_post_list(uuid, uuid, text, uuid, uuid, text, date, date, text, text, integer)",
        ...RECRUITMENT_POST_LIST_MINE_RPC_SIGNATURES,
      ]) {
        assert.ok(
          recruitmentPostListMineNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `recruitment posts list/mine RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          recruitmentPostListMineNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `recruitment posts list/mine RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      const recruitmentPostPublicFeedV1Migration = await readFile(
        path.join(MIGRATION_DIR, RECRUITMENT_POST_PUBLIC_FEED_V1_MIGRATION_NAME),
        "utf8",
      );
      const recruitmentPostPublicFeedV1Normalized = recruitmentPostPublicFeedV1Migration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of RECRUITMENT_POST_PUBLIC_FEED_V1_RPC_SIGNATURES) {
        assert.ok(
          recruitmentPostPublicFeedV1Normalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `recruitment posts public feed v1 RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          recruitmentPostPublicFeedV1Normalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `recruitment posts public feed v1 RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      const recruitmentPostListWithFacetsMigration = await readFile(
        path.join(MIGRATION_DIR, RECRUITMENT_POST_LIST_WITH_FACETS_MIGRATION_NAME),
        "utf8",
      );
      const recruitmentPostListWithFacetsNormalized = recruitmentPostListWithFacetsMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of RECRUITMENT_POST_LIST_WITH_FACETS_RPC_SIGNATURES) {
        assert.ok(
          recruitmentPostListWithFacetsNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `recruitment posts list with facets RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          recruitmentPostListWithFacetsNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `recruitment posts list with facets RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      const wp2aShadowMigration = await readFile(
        path.join(MIGRATION_DIR, WP2A_EFFECTIVE_ACCESS_SHADOW_MIGRATION_NAME),
        "utf8",
      );
      const wp2aShadowNormalized = wp2aShadowMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of WP2A_EFFECTIVE_ACCESS_SHADOW_RPC_SIGNATURES) {
        assert.ok(
          wp2aShadowNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `WP2A shadow RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          wp2aShadowNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `WP2A shadow RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      const wp3bMigration = await readFile(
        path.join(MIGRATION_DIR, WP3B_PERSON_ACCOUNT_ORG_MIGRATION_NAME),
        "utf8",
      );
      const wp3bNormalized = wp3bMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of WP3B_PERSON_ACCOUNT_ORG_RPC_SIGNATURES) {
        assert.ok(
          wp3bNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `WP3B RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          wp3bNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `WP3B RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      const wp5b1Migration = await readFile(
        path.join(MIGRATION_DIR, WP5B1_ROLE_EFFECTIVE_ACCESS_MIGRATION_NAME),
        "utf8",
      );
      const wp5b1Normalized = wp5b1Migration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of WP5B1_ROLE_EFFECTIVE_ACCESS_RPC_SIGNATURES) {
        assert.ok(
          wp5b1Normalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `WP5B-1 RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          wp5b1Normalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `WP5B-1 RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      const wp7bMigration = await readFile(
        path.join(MIGRATION_DIR, WP7B_ATTENDANCE_ORG_SCOPE_MIGRATION_NAME),
        "utf8",
      );
      const wp7bNormalized = wp7bMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of WP7B_ATTENDANCE_ORG_SCOPE_RPC_SIGNATURES) {
        assert.ok(
          wp7bNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `WP7B RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          wp7bNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `WP7B RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      for (const internalSig of [
        "public.attendance__internal_is_non_employee_account(uuid, timestamptz)",
        "public.attendance__internal_day_as_of(date, date, timestamptz)",
        "public.attendance__internal_is_employee_in_scope_on_date(text, uuid[], uuid[], uuid, date, date, timestamptz)",
        "public.attendance__internal_has_any_scope_day_in_range(text, uuid[], uuid[], uuid, date, date, date, timestamptz)",
        "public.attendance__internal_resolve_report_scope_v2(uuid, uuid)",
      ]) {
        assert.ok(
          wp7bNormalized.includes(
            `revoke all on function ${internalSig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `WP7B internal helper ${internalSig} revokes EXECUTE from all roles including service_role`,
        );
      }
      const wp8dNavReadonlyMigration = await readFile(
        path.join(MIGRATION_DIR, WP8D_NAV_READONLY_MIGRATION_NAME),
        "utf8",
      );
      const wp8dNavReadonlyNormalized = wp8dNavReadonlyMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of WP8D_NAV_READONLY_RPC_SIGNATURES) {
        assert.ok(
          wp8dNavReadonlyNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `WP8D nav readonly RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          wp8dNavReadonlyNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `WP8D nav readonly RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      for (const internalSig of [
        "public.work_report__internal_actor_materialization_candidates(uuid, date, integer)",
        "public.work_report__internal_materialize_actor_obligations(uuid, date, integer)",
        "public.work_report__internal_has_active_obligations_for_date(uuid, date, integer)",
      ]) {
        assert.ok(
          wp8dNavReadonlyNormalized.includes(
            `revoke all on function ${internalSig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `WP8D nav readonly internal helper ${internalSig} revokes EXECUTE from all roles including service_role`,
        );
      }
      const wp13Pr0Migration = await readFile(
        path.join(MIGRATION_DIR, WP13_PR0_BACKEND_FILTERS_OPTIONAL_REASON_MIGRATION_NAME),
        "utf8",
      );
      const wp13Pr0Normalized = wp13Pr0Migration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of [
        ...WP13_PR0_BACKEND_FILTERS_OPTIONAL_REASON_RPC_SIGNATURES,
        "public.direct_entry_list_app_users_admin(uuid, uuid, text, text, integer, integer)",
        "public.direct_entry_list_personnel_admin(uuid, uuid, text, boolean, integer, integer)",
        "public.direct_entry_create_team(uuid, uuid, integer, text, text, text, text)",
        "public.direct_entry_update_personnel(uuid, uuid, uuid, integer, text, text, text, text, text)",
        "public.direct_entry_account_operation_update_display_name(uuid, uuid, uuid, text, integer, text, text)",
      ]) {
        assert.ok(
          wp13Pr0Normalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `WP13 PR-0 RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          wp13Pr0Normalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `WP13 PR-0 RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      const pr28DirectoryMigration = await readFile(
        path.join(MIGRATION_DIR, PR28_UNIFIED_USER_DIRECTORY_READER_MIGRATION_NAME),
        "utf8",
      );
      const pr28DirectoryNormalized = pr28DirectoryMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of PR28_UNIFIED_USER_DIRECTORY_READER_RPC_SIGNATURES) {
        assert.ok(
          pr28DirectoryNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `PR #28 unified user directory RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          pr28DirectoryNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `PR #28 unified user directory RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      const pr28GroupsMigration = await readFile(
        path.join(MIGRATION_DIR, PR28_PERMISSION_GROUPS_FOUNDATION_MIGRATION_NAME),
        "utf8",
      );
      const pr28GroupsNormalized = pr28GroupsMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of PR28_PERMISSION_GROUPS_FOUNDATION_RPC_SIGNATURES) {
        assert.ok(
          pr28GroupsNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `PR #28 permission groups RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          pr28GroupsNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `PR #28 permission groups RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      const pr28CleanupMigration = await readFile(
        path.join(MIGRATION_DIR, PR28_CLEANUP_MIGRATION_NAME),
        "utf8",
      );
      const pr28CleanupNormalized = pr28CleanupMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of PR28_CLEANUP_ADDED_RPC_SIGNATURES) {
        assert.ok(
          pr28CleanupNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `PR #28 cleanup RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          pr28CleanupNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `PR #28 cleanup RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      for (const sig of PR28_CLEANUP_RETIRED_RPC_SIGNATURES) {
        const { rows: dropped } = await client.query(
          "select pg_catalog.to_regprocedure($1) as reg",
          [sig],
        );
        assert.equal(dropped[0].reg, null, `PR #28 cleanup dropped retired RPC ${sig}`);
      }
      const hfWorkerEditHistoryMigration = await readFile(
        path.join(MIGRATION_DIR, HF_WORKER_EDIT_HISTORY_NAMES_AND_EMPLOYEE_CODE_MIGRATION_NAME),
        "utf8",
      );
      const hfWorkerEditHistoryNormalized = hfWorkerEditHistoryMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of [
        ...HF_WORKER_EDIT_HISTORY_ADDED_RPC_SIGNATURES,
        "public.worker_edit_history_get_revision(uuid, uuid, uuid, uuid)",
      ]) {
        assert.ok(
          hfWorkerEditHistoryNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `HF worker edit history RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          hfWorkerEditHistoryNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `HF worker edit history RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      for (const sig of HF_WORKER_EDIT_HISTORY_RETIRED_RPC_SIGNATURES) {
        const { rows: dropped } = await client.query(
          "select pg_catalog.to_regprocedure($1) as reg",
          [sig],
        );
        assert.equal(dropped[0].reg, null, `HF worker edit history dropped retired RPC ${sig}`);
      }
      const hfBlockMoveUnassignTlMigration = await readFile(
        path.join(MIGRATION_DIR, HF_BLOCK_MOVE_UNASSIGN_TEAM_LEADER_MIGRATION_NAME),
        "utf8",
      );
      const hfBlockMoveUnassignTlNormalized = hfBlockMoveUnassignTlMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of HF_BLOCK_MOVE_UNASSIGN_TEAM_LEADER_RPC_SIGNATURES) {
        assert.ok(
          hfBlockMoveUnassignTlNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `HF block move/unassign TL RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          hfBlockMoveUnassignTlNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `HF block move/unassign TL RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      const vendorReferrerMigration = await readFile(
        path.join(MIGRATION_DIR, VENDOR_REFERRER_ATTRIBUTION_MIGRATION_NAME),
        "utf8",
      );
      const vendorReferrerNormalized = vendorReferrerMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of VENDOR_REFERRER_ATTRIBUTION_RPC_SIGNATURES) {
        assert.ok(
          vendorReferrerNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `Vendor referrer RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          vendorReferrerNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `Vendor referrer RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      const hrBulletinsMigration = await readFile(
        path.join(MIGRATION_DIR, HR_BULLETINS_MIGRATION_NAME),
        "utf8",
      );
      const hrBulletinsNormalized = hrBulletinsMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .replace(/\btimestamptz\b/gi, "timestamp with time zone")
        .toLowerCase();
      for (const sig of HR_BULLETINS_RPC_SIGNATURES) {
        assert.ok(
          hrBulletinsNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `HR bulletins RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          hrBulletinsNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `HR bulletins RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      const collaboratorsCatalogMigration = await readFile(
        path.join(MIGRATION_DIR, COLLABORATORS_CATALOG_MIGRATION_NAME),
        "utf8",
      );
      const collaboratorsCatalogNormalized = collaboratorsCatalogMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of COLLABORATORS_CATALOG_RPC_SIGNATURES) {
        assert.ok(
          collaboratorsCatalogNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `Collaborators catalog RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          collaboratorsCatalogNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `Collaborators catalog RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      const partnerPortalMigration = await readFile(
        path.join(MIGRATION_DIR, PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_MIGRATION_NAME),
        "utf8",
      );
      const partnerPortalNormalized = partnerPortalMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_ADDED_RPC_SIGNATURES) {
        assert.ok(
          partnerPortalNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `Partner accounts/vendor portal RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          partnerPortalNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `Partner accounts/vendor portal RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      for (const sig of PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_RETIRED_RPC_SIGNATURES) {
        const { rows: dropped } = await client.query(
          "select pg_catalog.to_regprocedure($1) as reg",
          [sig],
        );
        assert.equal(dropped[0].reg, null, `Partner accounts migration dropped retired RPC ${sig}`);
      }
      if (names.includes(PUBLIC_JOBS_PORTAL_MIGRATION_NAME)) {
        const publicJobsPortalMigration = await readFile(
          path.join(MIGRATION_DIR, PUBLIC_JOBS_PORTAL_MIGRATION_NAME),
          "utf8",
        );
        const publicJobsPortalNormalized = publicJobsPortalMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
        for (const sig of PUBLIC_JOBS_PORTAL_RPC_SIGNATURES) {
          assert.ok(
            publicJobsPortalNormalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `Public jobs portal RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            publicJobsPortalNormalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `Public jobs portal RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
      }
      const publicJobApplicationsMigration = await readFile(
        path.join(MIGRATION_DIR, PUBLIC_JOB_APPLICATIONS_MIGRATION_NAME),
        "utf8",
      );
      const publicJobApplicationsNormalized = publicJobApplicationsMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of PUBLIC_JOB_APPLICATIONS_RPC_SIGNATURES) {
        assert.ok(
          publicJobApplicationsNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `Public job applications RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          publicJobApplicationsNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `Public job applications RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      if (names.includes(PARTNER_VENDOR_FINANCE_PORTAL_MIGRATION_NAME)) {
        const partnerVendorFinanceMigration = await readFile(
          path.join(MIGRATION_DIR, PARTNER_VENDOR_FINANCE_PORTAL_MIGRATION_NAME),
          "utf8",
        );
        const partnerVendorFinanceNormalized = partnerVendorFinanceMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
        for (const sig of PARTNER_VENDOR_FINANCE_PORTAL_RPC_SIGNATURES) {
          assert.ok(
            partnerVendorFinanceNormalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `Partner vendor finance portal RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            partnerVendorFinanceNormalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `Partner vendor finance portal RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
      }
      if (names.includes(WORKER_ACCOUNT_PROVISIONING_AUTHZ_MIGRATION_NAME)) {
        const workerAuthzMigration = await readFile(
          path.join(MIGRATION_DIR, WORKER_ACCOUNT_PROVISIONING_AUTHZ_MIGRATION_NAME),
          "utf8",
        );
        const workerAuthzNormalized = workerAuthzMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
        for (const sig of WORKER_ACCOUNT_PROVISIONING_AUTHZ_RPC_SIGNATURES) {
          assert.ok(
            workerAuthzNormalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `Worker provisioning authz RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            workerAuthzNormalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `Worker provisioning authz RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
      }
      if (names.includes(WORKER_PORTAL_PHASE1_ACCOUNTS_AND_LINKS_MIGRATION_NAME)) {
        const workerPortalMigration = await readFile(
          path.join(MIGRATION_DIR, WORKER_PORTAL_PHASE1_ACCOUNTS_AND_LINKS_MIGRATION_NAME),
          "utf8",
        );
        const workerPortalNormalized = workerPortalMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
        for (const sig of WORKER_PORTAL_PHASE1_ACCOUNTS_AND_LINKS_RPC_SIGNATURES) {
          assert.ok(
            workerPortalNormalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `Worker portal RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            workerPortalNormalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `Worker portal RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
      }
      if (names.includes(WORKER_ATTENDANCE_MIGRATION_NAME)) {
        const workerAttendanceMigration = await readFile(
          path.join(MIGRATION_DIR, WORKER_ATTENDANCE_MIGRATION_NAME),
          "utf8",
        );
        const workerAttendanceNormalized = workerAttendanceMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
        for (const sig of WORKER_ATTENDANCE_RPC_SIGNATURES) {
          assert.ok(
            workerAttendanceNormalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `Worker attendance RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            workerAttendanceNormalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `Worker attendance RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
      }
      if (names.includes(FINANCE_V2_RPCS_MIGRATION_NAME)) {
        const financeV2Migration = await readFile(
          path.join(MIGRATION_DIR, FINANCE_V2_RPCS_MIGRATION_NAME),
          "utf8",
        );
        const financeV2Normalized = financeV2Migration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
        for (const sig of FINANCE_V2_ADDED_RPC_SIGNATURES) {
          assert.ok(
            financeV2Normalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `Finance v2 RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            financeV2Normalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `Finance v2 RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
      }
      if (names.includes(FINANCE_V2_UAT_FIX_MIGRATION_NAME)) {
        const financeV2UatFixMigration = await readFile(
          path.join(MIGRATION_DIR, FINANCE_V2_UAT_FIX_MIGRATION_NAME),
          "utf8",
        );
        const financeV2UatFixNormalized = financeV2UatFixMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
        for (const sig of [
          ...FINANCE_V2_UAT_FIX_ADDED_RPC_SIGNATURES,
          "public.vendor_finance_list_actor_context_options(uuid, uuid)",
          "public.vendor_finance_list_vendors(uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean)",
          "public.vendor_finance_get_vendor(uuid, uuid, text, text, uuid, text, text, text, text)",
        ]) {
          assert.ok(
            financeV2UatFixNormalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `Finance v2 UAT fix RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            financeV2UatFixNormalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `Finance v2 UAT fix RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
        assert.ok(
          financeV2UatFixNormalized.includes(
            "revoke all on function public.vendor_finance__internal_resolve_authority(uuid, uuid) from public, anon, authenticated, service_role;",
          ),
          "Finance v2 UAT fix internal authority helper revokes all grants",
        );
      }
      if (names.includes(WORKER_ATTENDANCE_RECONCILIATION_REPORT_MIGRATION_NAME)) {
        const reportMigration = await readFile(
          path.join(MIGRATION_DIR, WORKER_ATTENDANCE_RECONCILIATION_REPORT_MIGRATION_NAME),
          "utf8",
        );
        const reportNormalized = reportMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
        for (const sig of [
          ...WORKER_ATTENDANCE_RECONCILIATION_REPORT_RPC_SIGNATURES,
          "public.worker_attendance_reconciliation_list(uuid, uuid, date, date, text, integer, integer, integer)",
        ]) {
          assert.ok(
            reportNormalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `Worker attendance report RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            reportNormalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `Worker attendance report RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
      }
      if (names.includes(WORKER_ATTENDANCE_MID_SHIFT_TRANSFER_MIGRATION_NAME)) {
        const transferMigration = await readFile(
          path.join(MIGRATION_DIR, WORKER_ATTENDANCE_MID_SHIFT_TRANSFER_MIGRATION_NAME),
          "utf8",
        );
        const transferNormalized = transferMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
        for (const sig of [
          ...WORKER_ATTENDANCE_MID_SHIFT_TRANSFER_RPC_SIGNATURES,
          "public.worker_attendance_get_context(uuid, uuid, uuid, integer)",
          "public.worker_attendance_list_history(uuid, uuid, uuid, integer)",
          "public.worker_attendance_reconciliation_list_v2(uuid, uuid, date, date, text, text, text, integer, integer, integer)",
        ]) {
          assert.ok(
            transferNormalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `Worker attendance transfer RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            transferNormalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `Worker attendance transfer RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
      }
      if (names.includes(WORKER_IDENTITY_R3_ROOT_ACCOUNT_MIGRATION_NAME)) {
        const r3RootMigration = await readFile(
          path.join(MIGRATION_DIR, WORKER_IDENTITY_R3_ROOT_ACCOUNT_MIGRATION_NAME),
          "utf8",
        );
        const r3RootNormalized = r3RootMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
        for (const sig of WORKER_IDENTITY_R3_ROOT_ACCOUNT_RPC_SIGNATURES) {
          assert.ok(
            r3RootNormalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `Worker identity R3 RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            r3RootNormalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `Worker identity R3 RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
      }
      if (names.includes(HRP_TECH_FIXES_SESSION_PM_FILTER_MIGRATION_NAME)) {
        const hrpFixesMigration = await readFile(
          path.join(MIGRATION_DIR, HRP_TECH_FIXES_SESSION_PM_FILTER_MIGRATION_NAME),
          "utf8",
        );
        const hrpFixesNormalized = hrpFixesMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
        assert.ok(
          hrpFixesNormalized.includes(
            `revoke all on function ${HRP_TECH_FIXES_SESSION_PM_FILTER_RPC_SIGNATURE.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          "HRP tech fixes session verify RPC revokes inherited RPC grants",
        );
        assert.ok(
          hrpFixesNormalized.includes(
            `grant execute on function ${HRP_TECH_FIXES_SESSION_PM_FILTER_RPC_SIGNATURE.toLowerCase()} to service_role;`,
          ),
          "HRP tech fixes session verify RPC grants EXECUTE only to service_role",
        );
      }
      if (names.includes(VENDOR_FINANCE_ENTRIES_BATCH_MIGRATION_NAME)) {
        const batchMigration = await readFile(
          path.join(MIGRATION_DIR, VENDOR_FINANCE_ENTRIES_BATCH_MIGRATION_NAME),
          "utf8",
        );
        const batchNormalized = batchMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
        for (const sig of VENDOR_FINANCE_ENTRIES_BATCH_RPC_SIGNATURES) {
          assert.ok(
            batchNormalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `Vendor Finance Batch RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            batchNormalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `Vendor Finance Batch RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
      }

      if (names.includes(CRM_V1_FOUNDATION_MIGRATION_NAME)) {
        const crmMigration = await readFile(
          path.join(MIGRATION_DIR, CRM_V1_FOUNDATION_MIGRATION_NAME),
          "utf8",
        );
        const crmNormalized = crmMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .replace(/\btimestamptz\b/gi, "timestamp with time zone")
          .toLowerCase();
        for (const sig of CRM_V1_FOUNDATION_RPC_SIGNATURES) {
          assert.ok(
            crmNormalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `CRM V1 RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            crmNormalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `CRM V1 RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
      }
      if (names.includes(CRM_V1_PHASE2_MIGRATION_NAME)) {
        const crmP2Migration = await readFile(
          path.join(MIGRATION_DIR, CRM_V1_PHASE2_MIGRATION_NAME),
          "utf8",
        );
        const crmP2Normalized = crmP2Migration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .replace(/\btimestamptz\b/gi, "timestamp with time zone")
          .toLowerCase();
        for (const sig of [
          ...CRM_V1_PHASE2_RPC_SIGNATURES,
          "public.crm_list_care_cycles_v1(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer)",
          "public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)",
          "public.crm_get_analytics_summary_v1(uuid, uuid, date, date, text, uuid, text)",
          "public.crm_get_today_workspace_v1(uuid, uuid)",
        ]) {
          assert.ok(
            crmP2Normalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `CRM V1 Phase 2 RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            crmP2Normalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `CRM V1 Phase 2 RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
      }
      if (names.includes(CRM_V1_PHASE3_OMNICHANNEL_MIGRATION_NAME)) {
        const crmP3Migration = await readFile(
          path.join(MIGRATION_DIR, CRM_V1_PHASE3_OMNICHANNEL_MIGRATION_NAME),
          "utf8",
        );
        const crmP3Normalized = crmP3Migration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .replace(/\btimestamptz\b/gi, "timestamp with time zone")
          .toLowerCase();
        for (const sig of [
          ...CRM_V1_PHASE3_OMNICHANNEL_RPC_SIGNATURES,
          "public.crm_get_analytics_summary_v1(uuid, uuid, date, date, text, uuid, text)",
        ]) {
          assert.ok(
            crmP3Normalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `CRM V1 Phase 3 RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            crmP3Normalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `CRM V1 Phase 3 RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
        for (const internalSig of [
          "public.crm__internal_trg_conversation_messages_append_only()",
          "public.crm__internal_extract_first_vn_phone(text)",
          "public.crm__internal_redact_phones_in_text(text)",
        ]) {
          assert.ok(
            crmP3Normalized.includes(
              `revoke all on function ${internalSig} from public, anon, authenticated, service_role;`,
            ),
            `CRM V1 Phase 3 internal helper ${internalSig} revokes all EXECUTE grants`,
          );
        }
      }
      if (names.includes(CRM_V1_PHASE4_DISPATCH_MIGRATION_NAME)) {
        const crmP4Migration = await readFile(
          path.join(MIGRATION_DIR, CRM_V1_PHASE4_DISPATCH_MIGRATION_NAME),
          "utf8",
        );
        const crmP4Normalized = crmP4Migration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .replace(/\btimestamptz\b/gi, "timestamp with time zone")
          .toLowerCase();
        for (const retiredSig of CRM_V1_PHASE4_DISPATCH_RETIRED_RPC_SIGNATURES) {
          assert.ok(
            crmP4Normalized.includes(`drop function if exists ${retiredSig.toLowerCase()};`),
            `CRM V1 Phase 4 explicitly drops replaced RPC signature ${retiredSig}`,
          );
        }
        for (const sig of [
          ...CRM_V1_PHASE4_DISPATCH_ADDED_RPC_SIGNATURES,
          "public.crm_get_policy_and_presets_v1(uuid, uuid)",
          "public.crm_create_manual_lead_v1(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, text, integer, text, boolean, boolean, text)",
          "public.crm_get_today_workspace_v1(uuid, uuid)",
          "public.crm_list_care_cycles_v2(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text)",
          "public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)",
          "public.crm_assign_or_claim_cycles_v1(uuid, uuid, text, uuid[], uuid, integer, text, text)",
          "public.crm_record_contact_attempt_v1(uuid, uuid, uuid, integer, text, text, text, boolean, text, timestamp with time zone, text, text, text, boolean, text, text)",
          "public.crm_resolve_reconcile_conversion_v1(uuid, uuid, uuid, integer, text, text, uuid, text)",
          "public.crm_enqueue_offboarding_candidates_v1(uuid, uuid, uuid[], boolean, text, uuid, uuid, text)",
          "public.crm_list_conversations_v1(uuid, uuid, text, text, uuid, boolean, text, integer, integer)",
          "public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)",
          "public.crm_assign_or_claim_conversation_v1(uuid, uuid, text, uuid, uuid, text, text)",
          "public.crm_record_outbound_message_v1(uuid, uuid, uuid, uuid, uuid, uuid, text, text, text, text, jsonb, text, text, text)",
          "public.crm_ingest_webhook_event_v1(text, text, text, text, text, text, text, jsonb, text, text, text, text, text, timestamp with time zone)",
          "public.crm_attach_phone_to_social_contact_v1(uuid, uuid, uuid, text, boolean, text)",
          "public.recruitment_post_public_portal_apply_v1(text, text, text, text)",
        ]) {
          assert.ok(
            crmP4Normalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `CRM V1 Phase 4 RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            crmP4Normalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `CRM V1 Phase 4 RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
        for (const internalSig of [
          "public.crm__internal_user_can_operate_leads(uuid)",
          "public.crm__internal_pick_weighted_agent(uuid, uuid[], jsonb)",
          "public.crm__internal_resolve_offboarding_priority_recruiter(uuid)",
          "public.crm__internal_resolve_web_lead_priority_pm(text, uuid)",
          "public.crm__internal_trg_employment_status_offboarding()",
        ]) {
          assert.ok(
            crmP4Normalized.includes(
              `revoke all on function ${internalSig} from public, anon, authenticated, service_role;`,
            ),
            `CRM V1 Phase 4 internal helper ${internalSig} revokes all EXECUTE grants`,
          );
        }
      }
      if (names.includes(CRM_V1_OFFBOARDING_3_SOURCES_MIGRATION_NAME)) {
        const crmOff3Migration = await readFile(
          path.join(MIGRATION_DIR, CRM_V1_OFFBOARDING_3_SOURCES_MIGRATION_NAME),
          "utf8",
        );
        const crmOff3Normalized = crmOff3Migration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .replace(/\btimestamptz\b/gi, "timestamp with time zone")
          .toLowerCase();
        for (const sig of [
          ...CRM_V1_OFFBOARDING_3_SOURCES_RPC_SIGNATURES,
          "public.crm_enqueue_offboarding_candidates_v1(uuid, uuid, uuid[], boolean, text, uuid, uuid, text)",
          "public.crm_reclaim_expired_priority_cycles_internal_v1(integer)",
          "public.crm_assign_or_claim_cycles_v1(uuid, uuid, text, uuid[], uuid, integer, text, text)",
          "public.crm_list_care_cycles_v2(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text)",
          "public.crm_list_care_cycles_v1(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer)",
          "public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)",
          "public.crm_get_today_workspace_v1(uuid, uuid)",
          "public.crm_list_offboarding_candidates_v1(uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer)",
        ]) {
          assert.ok(
            crmOff3Normalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `CRM V1 Offboarding 3-Sources RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            crmOff3Normalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `CRM V1 Offboarding 3-Sources RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
        for (const internalSig of [
          "public.crm__internal_resolve_offboarding_priority_recruiter(uuid)",
          "public.crm__internal_trg_employment_status_offboarding()",
        ]) {
          assert.ok(
            crmOff3Normalized.includes(
              `revoke all on function ${internalSig} from public, anon, authenticated, service_role;`,
            ),
            `CRM V1 Offboarding 3-Sources internal helper ${internalSig} revokes all EXECUTE grants`,
          );
        }
      }
      if (names.includes(CRM_V1_HOTFIX2_MIGRATION_NAME)) {
        const crmHf2Migration = await readFile(
          path.join(MIGRATION_DIR, CRM_V1_HOTFIX2_MIGRATION_NAME),
          "utf8",
        );
        const crmHf2Normalized = crmHf2Migration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .replace(/\btimestamptz\b/gi, "timestamp with time zone")
          .toLowerCase();
        for (const tbl of ["crm_attribution_disputes", "crm_notifications"]) {
          assert.ok(
            crmHf2Normalized.includes(`alter table public.${tbl} enable row level security;`),
            `CRM V1 Hotfix 2 enables RLS on public.${tbl}`,
          );
          assert.ok(
            crmHf2Normalized.includes(`alter table public.${tbl} force row level security;`),
            `CRM V1 Hotfix 2 forces RLS on public.${tbl}`,
          );
          assert.ok(
            crmHf2Normalized.includes(
              `revoke all on table public.${tbl} from public, anon, authenticated, service_role;`,
            ),
            `CRM V1 Hotfix 2 revokes all table grants on public.${tbl}`,
          );
        }
        for (const sig of [
          ...CRM_V1_HOTFIX2_RPC_SIGNATURES,
          "public.crm_upsert_appointment_v1(uuid, uuid, uuid, uuid, integer, text, text, timestamp with time zone, text, uuid, text, text, text)",
          "public.crm_link_tier1_worker_conversion_v1(uuid, uuid, uuid, uuid, text, text, text)",
          "public.crm_record_contact_attempt_v1(uuid, uuid, uuid, integer, text, text, text, boolean, text, timestamp with time zone, text, text, text, boolean, text, text)",
          "public.crm_upsert_tag_v1(uuid, uuid, uuid, integer, text, text, text, text, integer, boolean, text)",
          "public.crm_list_care_cycles_v3(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text)",
          "public.crm_get_analytics_summary_v1(uuid, uuid, date, date, text, uuid, text)",
          "public.crm_get_today_workspace_v1(uuid, uuid)",
          "public.crm_list_offboarding_candidates_v2(uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer, text)",
          "public.crm_list_offboarding_candidates_v1(uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer)",
        ]) {
          assert.ok(
            crmHf2Normalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `CRM V1 Hotfix 2 RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            crmHf2Normalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `CRM V1 Hotfix 2 RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
        for (const internalSig of [
          "public.crm__internal_is_bod_viewer_only(uuid)",
          "public.crm__internal_user_can_manage_crm(uuid)",
          "public.crm__internal_is_any_active_project_manager(uuid, date)",
          "public.crm__internal_sync_entry_conversion(uuid)",
        ]) {
          assert.ok(
            crmHf2Normalized.includes(
              `revoke all on function ${internalSig} from public, anon, authenticated, service_role;`,
            ),
            `CRM V1 Hotfix 2 internal helper ${internalSig} revokes all EXECUTE grants`,
          );
        }
      }
      if (names.includes(CRM_V1_HOTFIX3_MIGRATION_NAME)) {
        const crmHf3Migration = await readFile(
          path.join(MIGRATION_DIR, CRM_V1_HOTFIX3_MIGRATION_NAME),
          "utf8",
        );
        const crmHf3Normalized = crmHf3Migration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .replace(/\btimestamptz\b/gi, "timestamp with time zone")
          .toLowerCase();
        for (const sig of CRM_V1_HOTFIX3_REPLACED_RPC_SIGNATURES) {
          assert.ok(
            crmHf3Normalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `CRM V1 Hotfix 3 RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            crmHf3Normalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `CRM V1 Hotfix 3 RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
      }
      if (names.includes(CRM_V1_HOTFIX4_MIGRATION_NAME)) {
        const crmHf4Migration = await readFile(
          path.join(MIGRATION_DIR, CRM_V1_HOTFIX4_MIGRATION_NAME),
          "utf8",
        );
        const crmHf4Normalized = crmHf4Migration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .replace(/\btimestamptz\b/gi, "timestamp with time zone")
          .toLowerCase();
        for (const sig of CRM_V1_HOTFIX4_REPLACED_RPC_SIGNATURES) {
          assert.ok(
            crmHf4Normalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `CRM V1 Hotfix 4 RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            crmHf4Normalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `CRM V1 Hotfix 4 RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
      }
      if (names.includes(CRM_V1_UNIFIED_POOL_MIGRATION_NAME)) {
        const crmUnifiedPoolMigration = await readFile(
          path.join(MIGRATION_DIR, CRM_V1_UNIFIED_POOL_MIGRATION_NAME),
          "utf8",
        );
        const crmUnifiedPoolNormalized = crmUnifiedPoolMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .replace(/\btimestamptz\b/gi, "timestamp with time zone")
          .toLowerCase();
        for (const sig of [
          ...CRM_V1_UNIFIED_POOL_RPC_SIGNATURES,
          ...CRM_V1_UNIFIED_POOL_REPLACED_RPC_SIGNATURES,
        ]) {
          assert.ok(
            crmUnifiedPoolNormalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `CRM V1 Unified Pool RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            crmUnifiedPoolNormalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `CRM V1 Unified Pool RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
        assert.ok(
          crmUnifiedPoolNormalized.includes(
            "revoke all on function public.crm__internal_trg_employment_status_offboarding() from public, anon, authenticated, service_role;",
          ),
          "CRM V1 Unified Pool internal offboarding trigger revokes all EXECUTE grants",
        );
      }
      if (names.includes(CRM_QLDA_HANDOFF_MIGRATION_NAME)) {
        const crmQldaHandoffMigration = await readFile(
          path.join(MIGRATION_DIR, CRM_QLDA_HANDOFF_MIGRATION_NAME),
          "utf8",
        );
        const crmQldaHandoffNormalized = crmQldaHandoffMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .replace(/\btimestamptz\b/gi, "timestamp with time zone")
          .toLowerCase();
        for (const sig of [
          ...CRM_QLDA_HANDOFF_RPC_SIGNATURES,
          ...CRM_QLDA_HANDOFF_REPLACED_RPC_SIGNATURES,
        ]) {
          assert.ok(
            crmQldaHandoffNormalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `CRM QLDA Handoff RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            crmQldaHandoffNormalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `CRM QLDA Handoff RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
        for (const internalSig of [
          "public.crm__internal_resolve_user_display_name(uuid)",
          "public.crm__internal_entry_latest_status(uuid)",
          "public.crm__internal_entry_eligible_for_cycle(uuid, uuid)",
          "public.crm__internal_sync_entry_conversion(uuid)",
          "public.worker_identity__internal_can_view_profile(uuid, uuid, uuid)",
        ]) {
          assert.ok(
            crmQldaHandoffNormalized.includes(
              `revoke all on function ${internalSig} from public, anon, authenticated, service_role;`,
            ),
            `CRM QLDA Handoff internal helper ${internalSig} revokes all EXECUTE grants`,
          );
        }
      }
      if (names.includes(CRM_PENDING_INTAKE_MISMATCH_MIGRATION_NAME)) {
        const crmPendingIntakeMigration = await readFile(
          path.join(MIGRATION_DIR, CRM_PENDING_INTAKE_MISMATCH_MIGRATION_NAME),
          "utf8",
        );
        const crmPendingIntakeNormalized = crmPendingIntakeMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .replace(/\btimestamptz\b/gi, "timestamp with time zone")
          .toLowerCase();
        for (const sig of [
          ...CRM_PENDING_INTAKE_MISMATCH_RPC_SIGNATURES,
          ...CRM_PENDING_INTAKE_MISMATCH_REPLACED_RPC_SIGNATURES,
        ]) {
          assert.ok(
            crmPendingIntakeNormalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `CRM Pending Intake RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            crmPendingIntakeNormalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `CRM Pending Intake RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
        for (const internalSig of [
          "public.crm__internal_resolve_advisor_hrp_recruiter_id(uuid)",
          "public.crm__internal_entry_matches_advisor_source(uuid, uuid)",
          "public.crm__internal_build_cycle_intake_status(uuid)",
          "public.crm__internal_sync_entry_conversion(uuid)",
        ]) {
          assert.ok(
            crmPendingIntakeNormalized.includes(
              `revoke all on function ${internalSig} from public, anon, authenticated, service_role;`,
            ),
            `CRM Pending Intake internal helper ${internalSig} revokes all EXECUTE grants`,
          );
        }
      }
      if (names.includes(CRM_DISPUTE_QLDA_AND_RESOLVER_MIGRATION_NAME)) {
        const crmDisputeQldaMigration = await readFile(
          path.join(MIGRATION_DIR, CRM_DISPUTE_QLDA_AND_RESOLVER_MIGRATION_NAME),
          "utf8",
        );
        const crmDisputeQldaNormalized = crmDisputeQldaMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .replace(/\btimestamptz\b/gi, "timestamp with time zone")
          .toLowerCase();
        for (const sig of [
          ...CRM_DISPUTE_QLDA_AND_RESOLVER_RPC_SIGNATURES,
          ...CRM_DISPUTE_QLDA_AND_RESOLVER_REPLACED_RPC_SIGNATURES,
        ]) {
          assert.ok(
            crmDisputeQldaNormalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `CRM Dispute QLDA & Resolver RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            crmDisputeQldaNormalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `CRM Dispute QLDA & Resolver RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
        for (const internalSig of [
          "public.crm__internal_user_has_explicit_dispute_or_manage_role(uuid)",
          "public.crm__internal_user_can_resolve_disputes(uuid)",
          "public.crm__internal_is_bod_viewer_only(uuid)",
          "public.crm__internal_is_qlda_for_entry(uuid, uuid, date)",
          "public.crm__internal_build_cycle_intake_status(uuid)",
          "public.crm__internal_assert_access(uuid, uuid, text)",
        ]) {
          assert.ok(
            crmDisputeQldaNormalized.includes(
              `revoke all on function ${internalSig} from public, anon, authenticated, service_role;`,
            ),
            `CRM Dispute QLDA & Resolver internal helper ${internalSig} revokes all EXECUTE grants`,
          );
        }
      }
      if (names.includes(CRM_OA_FB_ADS_ATTRIBUTION_MIGRATION_NAME)) {
        const crmAdsMigration = await readFile(
          path.join(MIGRATION_DIR, CRM_OA_FB_ADS_ATTRIBUTION_MIGRATION_NAME),
          "utf8",
        );
        const crmAdsNormalized = crmAdsMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .replace(/\btimestamptz\b/gi, "timestamp with time zone")
          .toLowerCase();
        for (const sig of [
          ...CRM_OA_FB_ADS_ATTRIBUTION_UPDATED_CRM_RPC_SIGNATURES,
          ...CRM_OA_FB_ADS_ATTRIBUTION_UPDATED_OTHER_RPC_SIGNATURES,
        ]) {
          assert.ok(
            crmAdsNormalized.includes(
              `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
            ),
            `CRM OA/FB Ads Attribution RPC ${sig} revokes inherited RPC grants`,
          );
          assert.ok(
            crmAdsNormalized.includes(
              `grant execute on function ${sig.toLowerCase()} to service_role;`,
            ),
            `CRM OA/FB Ads Attribution RPC ${sig} grants EXECUTE only to service_role`,
          );
        }
        for (const internalSig of [
          "public.crm__internal_resolve_cycle_acquisition_channel(text, text, uuid, text, timestamp with time zone, timestamp with time zone)",
          "public.crm__internal_trg_conversion_ads_sync()",
          "public.crm__internal_sync_entry_recruiter_on_approval(uuid, uuid, uuid, uuid, text)",
          "public.direct_entry_entry_version_guard()",
          "public.direct_entry_reporting__internal_scoped_facts_entries(jsonb, date, date, text, text)",
        ]) {
          assert.ok(
            crmAdsNormalized.includes(
              `revoke all on function ${internalSig} from public, anon, authenticated, service_role;`,
            ),
            `CRM OA/FB Ads Attribution internal helper ${internalSig} revokes all EXECUTE grants`,
          );
        }
      }
      if (names.includes(WORKER_PORTAL_QUICK_APPLY_CONTACT_MIGRATION_NAME)) {
        const quickApplyContactMigration = await readFile(
          path.join(MIGRATION_DIR, WORKER_PORTAL_QUICK_APPLY_CONTACT_MIGRATION_NAME),
          "utf8",
        );
        const quickApplyContactNormalized = quickApplyContactMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
        const sig = WORKER_PORTAL_QUICK_APPLY_CONTACT_RPC_SIGNATURE.toLowerCase();
        assert.ok(
          quickApplyContactNormalized.includes(
            `revoke all on function ${sig} from public, anon, authenticated, service_role;`,
          ),
          "Worker quick apply contact RPC revokes inherited RPC grants",
        );
        assert.ok(
          quickApplyContactNormalized.includes(
            `grant execute on function ${sig} to service_role;`,
          ),
          "Worker quick apply contact RPC grants EXECUTE only to service_role",
        );
      }
      const attendanceSlotPolicyFourSlotMigration = await readFile(
        path.join(MIGRATION_DIR, ATTENDANCE_SLOT_POLICY_AND_FOUR_SLOT_MATRIX_MIGRATION_NAME),
        "utf8",
      );
      const attendanceSlotPolicyFourSlotNormalized = attendanceSlotPolicyFourSlotMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of ATTENDANCE_SLOT_POLICY_AND_FOUR_SLOT_MATRIX_RPC_SIGNATURES) {
        assert.ok(
          attendanceSlotPolicyFourSlotNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `attendance slot policy RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          attendanceSlotPolicyFourSlotNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `attendance slot policy RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      const attendanceFlexibleSlotPolicyMigration = await readFile(
        path.join(MIGRATION_DIR, ATTENDANCE_FLEXIBLE_SLOT_POLICY_MIGRATION_NAME),
        "utf8",
      );
      const attendanceFlexibleSlotPolicyNormalized = attendanceFlexibleSlotPolicyMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of ATTENDANCE_FLEXIBLE_SLOT_POLICY_RPC_SIGNATURES) {
        assert.ok(
          attendanceFlexibleSlotPolicyNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `attendance flexible slot policy RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          attendanceFlexibleSlotPolicyNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `attendance flexible slot policy RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      const attendanceExplanationsWave2Migration = await readFile(
        path.join(MIGRATION_DIR, ATTENDANCE_EXPLANATIONS_WAVE2_MIGRATION_NAME),
        "utf8",
      );
      const attendanceExplanationsWave2Normalized = attendanceExplanationsWave2Migration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of ATTENDANCE_EXPLANATIONS_WAVE2_RPC_SIGNATURES) {
        assert.ok(
          attendanceExplanationsWave2Normalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `attendance explanations wave2 RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          attendanceExplanationsWave2Normalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `attendance explanations wave2 RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      const attendanceMultiSlotPolicyProfilesMigration = await readFile(
        path.join(MIGRATION_DIR, ATTENDANCE_MULTI_SLOT_POLICY_PROFILES_MIGRATION_NAME),
        "utf8",
      );
      const attendanceMultiSlotPolicyProfilesNormalized = attendanceMultiSlotPolicyProfilesMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of ATTENDANCE_MULTI_SLOT_POLICY_PROFILES_RPC_SIGNATURES) {
        assert.ok(
          attendanceMultiSlotPolicyProfilesNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `attendance multi slot policy profiles RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          attendanceMultiSlotPolicyProfilesNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `attendance multi slot policy profiles RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      const dashboardDetailedMatrixCatalogMigration = await readFile(
        path.join(MIGRATION_DIR, DASHBOARD_DETAILED_RECRUITMENT_MATRIX_CATALOG_MIGRATION_NAME),
        "utf8",
      );
      const attendanceMonthlyMatrixBranchesMigration = await readFile(
        path.join(MIGRATION_DIR, ATTENDANCE_MONTHLY_MATRIX_BRANCHES_PROJECT_COORDS_MIGRATION_NAME),
        "utf8",
      );
      const attendanceMonthlyMatrixBranchesNormalized = attendanceMonthlyMatrixBranchesMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      for (const sig of ATTENDANCE_MONTHLY_MATRIX_BRANCHES_PROJECT_COORDS_RPC_SIGNATURES) {
        assert.ok(
          attendanceMonthlyMatrixBranchesNormalized.includes(
            `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
          ),
          `attendance monthly matrix / branch / project location / hrp catalog RPC ${sig} revokes inherited RPC grants`,
        );
        assert.ok(
          attendanceMonthlyMatrixBranchesNormalized.includes(
            `grant execute on function ${sig.toLowerCase()} to service_role;`,
          ),
          `attendance monthly matrix / branch / project location / hrp catalog RPC ${sig} grants EXECUTE only to service_role`,
        );
      }
      const dashboardDetailedMatrixCatalogNormalized =
        dashboardDetailedMatrixCatalogMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
      assert.ok(
        dashboardDetailedMatrixCatalogNormalized.includes(
          `revoke all on function ${DASHBOARD_DETAILED_RECRUITMENT_MATRIX_CATALOG_RPC_SIGNATURE.toLowerCase()} from public, anon, authenticated, service_role;`,
        ),
        "detailed recruitment matrix catalog RPC revokes inherited RPC grants before granting service_role",
      );
      assert.ok(
        dashboardDetailedMatrixCatalogNormalized.includes(
          `grant execute on function ${DASHBOARD_DETAILED_RECRUITMENT_MATRIX_CATALOG_RPC_SIGNATURE.toLowerCase()} to service_role;`,
        ),
        "detailed recruitment matrix catalog RPC grants RPC execution only to service_role",
      );
      const hfDuplicateCccdResignedWithdrawAndWorkerFiltersMigration = await readFile(
        path.join(MIGRATION_DIR, HF_DUPLICATE_CCCD_RESIGNED_WITHDRAW_AND_WORKER_FILTERS_MIGRATION_NAME),
        "utf8",
      );
      const hfDuplicateCccdResignedWithdrawAndWorkerFiltersNormalized =
        hfDuplicateCccdResignedWithdrawAndWorkerFiltersMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
      for (const sig of HF_DUPLICATE_CCCD_RESIGNED_WITHDRAW_AND_WORKER_FILTERS_RPC_SIGNATURES) {
        const sigGrant = `grant execute on function ${sig.toLowerCase()} to service_role;`;
        const sigRevoke = `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`;
        assert.ok(
          hfDuplicateCccdResignedWithdrawAndWorkerFiltersNormalized.includes(sigRevoke),
          `duplicate CCCD resigned withdraw / worker filters RPC ${sig} revokes inherited RPC grants before granting service_role`,
        );
        assert.ok(
          hfDuplicateCccdResignedWithdrawAndWorkerFiltersNormalized.includes(sigGrant),
          `duplicate CCCD resigned withdraw / worker filters RPC ${sig} grants RPC execution only to service_role`,
        );
      }
      const workerDirectoryLaborTypeFilterMigration = await readFile(
        path.join(MIGRATION_DIR, WORKER_DIRECTORY_LABOR_TYPE_FILTER_MIGRATION_NAME),
        "utf8",
      );
      const workerDirectoryLaborTypeFilterNormalized =
        workerDirectoryLaborTypeFilterMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
      for (const sig of WORKER_DIRECTORY_LABOR_TYPE_FILTER_RPC_SIGNATURES) {
        const sigGrant = `grant execute on function ${sig.toLowerCase()} to service_role;`;
        const sigRevoke = `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`;
        assert.ok(
          workerDirectoryLaborTypeFilterNormalized.includes(sigRevoke),
          `worker directory labor_type filter RPC ${sig} revokes inherited RPC grants before granting service_role`,
        );
        assert.ok(
          workerDirectoryLaborTypeFilterNormalized.includes(sigGrant),
          `worker directory labor_type filter RPC ${sig} grants RPC execution only to service_role`,
        );
      }
      const vfin04SharedVendorAdvanceMigration = await readFile(
        path.join(MIGRATION_DIR, VFIN_04_SHARED_VENDOR_ADVANCE_MIGRATION_NAME),
        "utf8",
      );
      const vfin04SharedVendorAdvanceNormalized =
        vfin04SharedVendorAdvanceMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
      for (const sig of VFIN_04_SHARED_VENDOR_ADVANCE_NEW_RPC_SIGNATURES) {
        const sigGrant = `grant execute on function ${sig.toLowerCase()} to service_role;`;
        const sigRevoke = `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`;
        assert.ok(
          vfin04SharedVendorAdvanceNormalized.includes(sigRevoke),
          `VFIN-04 shared advance RPC ${sig} revokes inherited RPC grants before granting service_role`,
        );
        assert.ok(
          vfin04SharedVendorAdvanceNormalized.includes(sigGrant),
          `VFIN-04 shared advance RPC ${sig} grants RPC execution only to service_role`,
        );
      }
      const vfin05CombinedPaymentOffsetMigration = await readFile(
        path.join(MIGRATION_DIR, VFIN_05_COMBINED_PAYMENT_OFFSET_MIGRATION_NAME),
        "utf8",
      );
      const vfin05CombinedPaymentOffsetNormalized =
        vfin05CombinedPaymentOffsetMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
      for (const sig of VFIN_05_COMBINED_PAYMENT_OFFSET_NEW_RPC_SIGNATURES) {
        const sigGrant = `grant execute on function ${sig.toLowerCase()} to service_role;`;
        const sigRevoke = `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`;
        assert.ok(
          vfin05CombinedPaymentOffsetNormalized.includes(sigRevoke),
          `VFIN-05 combined payment+offset RPC ${sig} revokes inherited RPC grants before granting service_role`,
        );
        assert.ok(
          vfin05CombinedPaymentOffsetNormalized.includes(sigGrant),
          `VFIN-05 combined payment+offset RPC ${sig} grants RPC execution only to service_role`,
        );
      }
      const hfSalaryAdvancePmWorkerHistoryMigration = await readFile(
        path.join(MIGRATION_DIR, HF_SALARY_ADVANCE_PM_WORKER_HISTORY_MIGRATION_NAME),
        "utf8",
      );
      assert.match(
        hfSalaryAdvancePmWorkerHistoryMigration,
        /revoke all on function[\s\S]*public\.salary_advance_list_project_worker_history\(uuid, uuid, text, uuid, text, text, text, text, text, integer\)[\s\S]*from public, anon, authenticated, service_role;/i,
        "salary advance PM worker history migration revokes inherited RPC grants before granting service_role",
      );
      assert.match(
        hfSalaryAdvancePmWorkerHistoryMigration,
        /grant execute on function[\s\S]*public\.salary_advance_list_project_worker_history\(uuid, uuid, text, uuid, text, text, text, text, text, integer\)[\s\S]*to service_role;/i,
        "salary advance PM worker history migration grants RPC execution only to service_role",
      );
      const hfSalaryAdvanceWorkerHistoryMigration = await readFile(
        path.join(MIGRATION_DIR, HF_SALARY_ADVANCE_VENDOR_EXCLUSION_AND_WORKER_HISTORY_MIGRATION_NAME),
        "utf8",
      );
      assert.match(
        hfSalaryAdvanceWorkerHistoryMigration,
        /revoke all on function[\s\S]*public\.salary_advance_list_worker_history\(uuid, uuid, uuid, text, text, text, text, text, integer\)[\s\S]*from public, anon, authenticated, service_role;/i,
        "salary advance worker history migration revokes inherited RPC grants before granting service_role",
      );
      assert.match(
        hfSalaryAdvanceWorkerHistoryMigration,
        /grant execute on function[\s\S]*public\.salary_advance_list_worker_history\(uuid, uuid, uuid, text, text, text, text, text, integer\)[\s\S]*to service_role;/i,
        "salary advance worker history migration grants RPC execution only to service_role",
      );
      const hfSalaryAdvanceActorMigration = await readFile(
        path.join(MIGRATION_DIR, HF_SALARY_ADVANCE_ACTOR_DISPLAY_NAME_MIGRATION_NAME),
        "utf8",
      );
      assert.match(
        hfSalaryAdvanceActorMigration,
        /revoke all on function[\s\S]*public\.salary_advance_create_request\(uuid, uuid, text, uuid, text, text, text, text, text\)[\s\S]*from public, anon, authenticated, service_role;/i,
        "salary advance hotfix migration revokes inherited RPC grants before granting service_role",
      );
      assert.match(
        hfSalaryAdvanceActorMigration,
        /grant execute on function[\s\S]*public\.salary_advance_create_request\(uuid, uuid, text, uuid, text, text, text, text, text\)[\s\S]*to service_role;/i,
        "salary advance hotfix migration grants RPC execution only to service_role",
      );
      const salaryAdvanceWp1Migration = await readFile(
        path.join(MIGRATION_DIR, SALARY_ADVANCE_WP1_MIGRATION_NAME),
        "utf8",
      );
      assert.match(
        salaryAdvanceWp1Migration,
        /revoke all on function[\s\S]*public\.salary_advance_get_actor_context\(uuid, uuid\)[\s\S]*from public, anon, authenticated, service_role;/i,
        "salary advance WP1 migration revokes inherited RPC grants before granting service_role",
      );
      assert.match(
        salaryAdvanceWp1Migration,
        /grant execute on function[\s\S]*public\.salary_advance_get_actor_context\(uuid, uuid\)[\s\S]*to service_role;/i,
        "salary advance WP1 migration grants RPC execution only to service_role",
      );
      const leaveAccountStatusMigration = await readFile(
        path.join(MIGRATION_DIR, LEAVE_ADMIN_ACCOUNT_STATUS_FILTER_MIGRATION_NAME),
        "utf8",
      );
      const leaveAccountStatusMigrationNormalized = leaveAccountStatusMigration
        .replace(/\s+/g, " ")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .toLowerCase();
      assert.ok(
        leaveAccountStatusMigrationNormalized.includes(LEAVE_ADMIN_ACCOUNT_STATUS_FILTER_RPC_SIGNATURE),
        "leave account status migration defines the filtered admin overview RPC",
      );
      assert.ok(
        leaveAccountStatusMigrationNormalized.includes(
          `revoke all on function ${LEAVE_ADMIN_ACCOUNT_STATUS_FILTER_RPC_SIGNATURE} from public, anon, authenticated, service_role;`,
        ),
        "leave account status migration revokes inherited RPC grants",
      );
      assert.ok(
        leaveAccountStatusMigrationNormalized.includes(
          `grant execute on function ${LEAVE_ADMIN_ACCOUNT_STATUS_FILTER_RPC_SIGNATURE} to service_role;`,
        ),
        "leave account status migration grants RPC execution only to service_role",
      );
      const removedSourceService = sourceService
        .filter((row) => !expectedOidSet.has(String(row.oid))).map((row) => row.signature).sort();

      const after = await aclSnapshot(client);
      assert.ok(after.every((row) => !row.anon_exec && !row.authenticated_exec && !row.public_exec),
        "no current or later Mini BI RPC exposes EXECUTE to anon, authenticated or PUBLIC");
      const serviceOids = after.filter((row) => row.service_exec).map((row) => String(row.oid)).sort();
      assert.deepEqual(serviceOids, expectedOids, "service_role EXECUTE exactly matches the explicit allowlist");
      assert.ok(after.every((row) => row.owner_exec), "function owners retain owner EXECUTE");

      const { rows: bootstrapOwner } = await client.query(
        `select pg_catalog.has_function_privilege('direct_entry_catalog_bootstrap_executor',
          'public.direct_entry_catalog_bootstrap_plan(uuid,uuid)', 'EXECUTE') as plan_exec,
          pg_catalog.has_function_privilege('direct_entry_catalog_bootstrap_executor',
          'public.direct_entry_apply_catalog_bootstrap(uuid,uuid,text,text,text)', 'EXECUTE') as apply_exec,
          pg_catalog.has_function_privilege('direct_entry_catalog_bootstrap_executor',
          'public.direct_entry_catalog_bootstrap_projection()', 'EXECUTE') as projection_exec,
          pg_catalog.pg_has_role('s0_t1c_runner',
          'direct_entry_catalog_bootstrap_executor', 'MEMBER') as membership_unchanged`,
      );
      assert.equal(bootstrapOwner[0].plan_exec, true, "catalog bootstrap executor retains its intended plan rights");
      assert.equal(bootstrapOwner[0].apply_exec, true, "catalog bootstrap executor retains its intended apply rights");
      assert.equal(bootstrapOwner[0].projection_exec, true, "catalog bootstrap executor retains owner rights to its private projection helper");
      assert.equal(bootstrapOwner[0].membership_unchanged, true, "the migration does not alter executor role membership");

      // Open-schema functions outside Mini BI's name families are untouched.
      const { rows: unrelated } = await client.query(
        `select pg_catalog.has_function_privilege('anon', 'public.s0_t1c_unrelated_probe()', 'EXECUTE') as anon_exec,
                pg_catalog.has_function_privilege('service_role', 'public.s0_t1c_unrelated_probe()', 'EXECUTE') as service_exec`,
      );
      assert.equal(unrelated[0].anon_exec, true);
      assert.equal(unrelated[0].service_exec, true);

      // Neither client role can invoke a SECURITY DEFINER entry point directly.
      for (const role of ["anon", "authenticated"]) {
        await client.query(`set role ${role}`);
        await assert.rejects(
          client.query("select public.direct_entry_resolve_actor_context($1::uuid)",
            ["00000000-0000-4000-8000-000000000001"]),
          (error) => error?.code === "42501",
          `${role} must be rejected by function EXECUTE ACL before the RPC body runs`,
        );
        await client.query("reset role");
      }

      // A representative allowlisted server RPC executes cleanly with zero application rows.
      await client.query("set role service_role");
      const feed = await client.query("select public.recruitment_post_public_feed_v1() as value");
      await client.query("reset role");
      assert.equal(feed.rows[0].value.schema_version, 1, "service_role can still call an allowlisted server RPC");
      const { rows: remainingRetired } = await client.query(
        "select signature from unnest($1::text[]) as signatures(signature) where pg_catalog.to_regprocedure(signature) is not null",
        [RETIRED_AI_REPORTS_RPC_SIGNATURES],
      );
      assert.deepEqual(remainingRetired, [], "all retired AI RPC signatures are absent after retirement migration");

      if (retireVendorReferrerApplied) {
        const retireVrMigration = await readFile(
          path.join(MIGRATION_DIR, RETIRE_VENDOR_REFERRER_FLOW_MIGRATION_NAME),
          "utf8",
        );
        const retireVrNormalized = retireVrMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
        for (const sig of VENDOR_REFERRER_ATTRIBUTION_RPC_SIGNATURES) {
          assert.ok(
            retireVrNormalized.includes(`drop function ${sig.toLowerCase()} restrict;`),
            `Vendor referrer retirement migration explicitly drops ${sig} with RESTRICT`,
          );
        }
        const { rows: remainingRetiredVr } = await client.query(
          "select signature from unnest($1::text[]) as signatures(signature) where pg_catalog.to_regprocedure(signature) is not null",
          [VENDOR_REFERRER_ATTRIBUTION_RPC_SIGNATURES],
        );
        assert.deepEqual(
          remainingRetiredVr,
          [],
          "all retired vendor referrer RPC signatures are absent after retirement migration",
        );
      }

      if (eliminateDuplicateCccdApplied) {
        const elimDupMigration = await readFile(
          path.join(MIGRATION_DIR, ELIMINATE_DUPLICATE_CCCD_MIGRATION_NAME),
          "utf8",
        );
        const elimDupNormalized = elimDupMigration
          .replace(/\s+/g, " ")
          .replace(/\(\s+/g, "(")
          .replace(/\s+\)/g, ")")
          .toLowerCase();
        const retiredAll = [
          ...ELIMINATE_DUPLICATE_CCCD_RETIRED_RPC_SIGNATURES,
          "public.direct_entry_submission_duplicate_cccd_state(uuid)",
          "public.direct_entry_assert_duplicate_cccd_report_actor(uuid, uuid)",
        ];
        for (const sig of retiredAll) {
          assert.ok(
            elimDupNormalized.includes(`drop function if exists ${sig.toLowerCase()} restrict;`),
            `Duplicate CCCD elimination migration explicitly drops ${sig} with RESTRICT`,
          );
        }
        const { rows: remainingRetiredDup } = await client.query(
          "select signature from unnest($1::text[]) as signatures(signature) where pg_catalog.to_regprocedure(signature) is not null",
          [retiredAll],
        );
        assert.deepEqual(
          remainingRetiredDup,
          [],
          "all retired duplicate CCCD RPCs and helpers are absent after 20261210083000",
        );
      }

      // WF-01 regression on ephemeral native PostgreSQL:
      // 1. Verify catalog invariants for direct_entry_workforce_reporting_scoped (SECURITY DEFINER, owner privileges
      //    on FORCE RLS table direct_entry_employment_status_events, locked search_path, and strict EXECUTE ACL).
      const assertWf01CatalogInvariants = async (expectedOwnerName) => {
        const { rows: wf01Catalog } = await client.query(
          `select
             p.oid::pg_catalog.regprocedure::text as signature,
             p.prosecdef,
             p.proconfig,
             owner_role.rolname as proc_owner,
             owner_role.rolsuper as owner_is_super,
             owner_role.rolbypassrls as owner_bypassrls,
             table_owner_role.rolname as status_table_owner,
             facts_owner_role.rolname as facts_rpc_owner,
             pg_catalog.pg_has_role(p.proowner, c.relowner, 'USAGE') as owner_has_table_owner_privs,
             c.relrowsecurity as status_rls_enabled,
             c.relforcerowsecurity as status_rls_forced,
             (
               select count(*)::integer
                 from pg_catalog.pg_policy pol
                where pol.polrelid = c.oid
                  and not (
                    pol.polcmd = 'r'
                    and exists (
                      select 1
                        from pg_catalog.pg_roles br
                       where br.rolname = 'bot_reporting_owner'
                         and pol.polroles = array[br.oid]
                    )
                  )
             ) as status_non_bot_policy_count,
             (
               select count(*)::integer
                 from pg_catalog.pg_policy pol
                 join pg_catalog.pg_roles br on br.rolname = 'bot_reporting_owner'
                where pol.polrelid = c.oid
                  and pol.polcmd = 'r'
                  and pol.polroles = array[br.oid]
             ) as status_bot_select_policy_count,
             pg_catalog.has_table_privilege(p.proowner, c.oid, 'SELECT') as owner_status_select,
             pg_catalog.has_table_privilege('anon', c.oid, 'SELECT') as anon_status_select,
             pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT') as authenticated_status_select,
             pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT') as service_status_select,
             pg_catalog.has_function_privilege(p.proowner, 'public.direct_entry_reporting_resolve_audience(uuid, uuid)'::pg_catalog.regprocedure, 'EXECUTE') as owner_resolve_audience_exec,
             pg_catalog.has_function_privilege(p.proowner, 'public.direct_entry_reporting_authorized_entries(uuid, uuid)'::pg_catalog.regprocedure, 'EXECUTE') as owner_authorized_entries_exec,
             pg_catalog.has_function_privilege(p.proowner, 'public.direct_entry_authorization_date()'::pg_catalog.regprocedure, 'EXECUTE') as owner_auth_date_exec,
             pg_catalog.has_function_privilege(p.proowner, p.oid, 'EXECUTE') as owner_exec,
             pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as service_exec,
             pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
             pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_exec,
             pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as public_role_exec,
             exists (
               select 1
                 from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
                where a.grantee = 0
                  and a.privilege_type = 'EXECUTE'
             ) as public_acl_exec
           from pg_catalog.pg_proc p
           join pg_catalog.pg_roles owner_role on owner_role.oid = p.proowner
           join pg_catalog.pg_class c on c.oid = 'public.direct_entry_employment_status_events'::pg_catalog.regclass
           join pg_catalog.pg_roles table_owner_role on table_owner_role.oid = c.relowner
           join pg_catalog.pg_proc facts_proc on facts_proc.oid = 'public.direct_entry_reporting_scoped_facts(uuid, uuid, jsonb)'::pg_catalog.regprocedure
           join pg_catalog.pg_roles facts_owner_role on facts_owner_role.oid = facts_proc.proowner
           where p.oid = 'public.direct_entry_workforce_reporting_scoped(uuid, uuid, jsonb)'::pg_catalog.regprocedure`,
        );
        assert.equal(wf01Catalog.length, 1, "direct_entry_workforce_reporting_scoped exists in pg_proc");
        const row = wf01Catalog[0];
        assert.equal(row.signature, "direct_entry_workforce_reporting_scoped(uuid,uuid,jsonb)");
        assert.equal(row.prosecdef, true, "direct_entry_workforce_reporting_scoped must be SECURITY DEFINER");
        assert.equal(row.proc_owner, expectedOwnerName, `expected owner ${expectedOwnerName}`);
        assert.equal(row.status_table_owner, "postgres");
        assert.equal(row.facts_rpc_owner, "postgres");
        assert.equal(row.owner_has_table_owner_privs, true, "RPC owner must hold table owner privileges");
        assert.equal(row.status_rls_enabled, true, "direct_entry_employment_status_events has RLS enabled");
        assert.equal(row.status_rls_forced, true, "direct_entry_employment_status_events has FORCE RLS enabled");
        assert.equal(row.status_non_bot_policy_count, 0, "direct_entry_employment_status_events is default-deny for all API/client roles");
        assert.equal(
          row.status_bot_select_policy_count,
          names.includes(BOT_REPORTING_EXECUTIVE_SUITE_MIGRATION_NAME) ? 1 : 0,
          "direct_entry_employment_status_events allows only narrow bot_reporting_owner SELECT policy when #348 is applied",
        );
        assert.equal(row.owner_status_select, true, "RPC owner has SELECT on direct_entry_employment_status_events");
        assert.equal(Boolean(row.owner_is_super || row.owner_bypassrls), true, "RPC owner bypasses FORCE RLS on direct_entry_employment_status_events");
        assert.equal(row.anon_status_select, false, "anon has no SELECT on direct_entry_employment_status_events");
        assert.equal(row.authenticated_status_select, false, "authenticated has no SELECT on direct_entry_employment_status_events");
        assert.equal(row.service_status_select, false, "service_role has no direct SELECT on direct_entry_employment_status_events");
        assert.equal(row.owner_resolve_audience_exec, true, "RPC owner can execute direct_entry_reporting_resolve_audience");
        assert.equal(row.owner_authorized_entries_exec, true, "RPC owner can execute direct_entry_reporting_authorized_entries");
        assert.equal(row.owner_auth_date_exec, true, "RPC owner can execute direct_entry_authorization_date");
        assert.deepEqual(row.proconfig, ["search_path=pg_catalog, public"], "search_path is locked to pg_catalog, public");
        assert.equal(row.owner_exec, true, "RPC owner retains EXECUTE");
        assert.equal(row.service_exec, true, "service_role has EXECUTE");
        assert.equal(row.anon_exec, false, "anon does not have EXECUTE");
        assert.equal(row.authenticated_exec, false, "authenticated does not have EXECUTE");
        assert.equal(row.public_role_exec, false, "PUBLIC does not have EXECUTE");
        assert.equal(row.public_acl_exec, false, "proacl has no PUBLIC (grantee=0) EXECUTE grant");
      };

      const assertWf01RuntimeReadUnderServiceRole = async () => {
        for (const role of ["anon", "authenticated"]) {
          await client.query(`set role ${role}`);
          try {
            await assert.rejects(
              client.query(
                "select public.direct_entry_workforce_reporting_scoped($1::uuid, $2::uuid, '{}'::jsonb)",
                ["00000000-0000-4000-8000-000000000901", "00000000-0000-4000-8000-000000000902"],
              ),
              (error) => error?.code === "42501",
              `${role} must be rejected by function EXECUTE ACL on direct_entry_workforce_reporting_scoped`,
            );
          } finally {
            await client.query("reset role");
          }
        }

        await client.query("set role service_role");
        try {
          await assert.rejects(
            client.query("select count(*) from public.direct_entry_employment_status_events"),
            (error) => error?.code === "42501",
            "service_role must not have direct table SELECT on direct_entry_employment_status_events",
          );
        } finally {
          await client.query("reset role");
        }

        await client.query("begin");
        try {
          const authSub = "00000000-0000-4000-8000-000000000901";
          const appUser = "00000000-0000-4000-8000-000000000902";
          const teamId = "00000000-0000-4000-8000-000000000903";
          const recId = "00000000-0000-4000-8000-000000000904";
          const candId = "00000000-0000-4000-8000-000000000905";
          const subId = "00000000-0000-4000-8000-000000000906";
          const entryId = "00000000-0000-4000-8000-000000000907";
          const reasonId = "00000000-0000-4000-8000-000000000908";
          const eventId = "00000000-0000-4000-8000-000000000909";

          await client.query("insert into auth.users (id) values ($1)", [authSub]);
          await client.query(
            "insert into public.direct_entry_app_users (app_user_id, auth_subject, enabled, authz_managed, display_name) values ($1, $2, true, true, 'WF01 Probe Actor')",
            [appUser, authSub],
          );
          await client.query(
            `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
             select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'WF01 runtime read probe'
               from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
            [appUser],
          );
          await client.query(
            "insert into public.teams (team_id, code, display_name) values ($1, 'WF01_T', 'WF01 Team')",
            [teamId],
          );
          await client.query(
            "insert into public.recruiters (recruiter_id, display_name) values ($1, 'WF01 Recruiter')",
            [recId],
          );
          await client.query(
            "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1, 'hrp', '2020-01-01', true)",
            [recId],
          );
          await client.query(
            "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1, $2, '2020-01-01', true)",
            [recId, teamId],
          );
          await client.query(
            "insert into public.recruiter_aliases (recruiter_id, reporting_key, valid_from) values ($1, 'wf01 rec', '2020-01-01')",
            [recId],
          );
          await client.query(
            "insert into public.direct_entry_projects (project_id, display_name) values ('wf01_proj', 'WF01 Project')",
          );
          await client.query("insert into public.direct_entry_candidates (candidate_id) values ($1)", [candId]);
          await client.query(
            "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1, $2, 'DRAFT')",
            [subId, appUser],
          );
          await client.query(
            `insert into public.direct_entries (
               entry_id, submission_id, candidate_id, created_by_user_id, project_id,
               first_work_date, employee_code, worker_details, recruiter_id, team_id, provider_type, labor_type
             ) values (
               $1, $2, $3, $4, 'wf01_proj', '2026-03-05', 'hrp-2026-990001',
               '{"display_name":"WF01 Worker","date_of_birth":{"state":"omitted"},"national_id":{"state":"omitted"},"address":{"state":"omitted"},"phone":{"state":"omitted"}}'::jsonb,
               $5, $6, 'hrp', 'TEMPORARY'
             )`,
            [entryId, subId, candId, appUser, recId, teamId],
          );
          await client.query("set constraints all immediate");
          await client.query(
            "alter table public.direct_entry_submissions disable trigger direct_entry_submission_transition",
          );
          await client.query(
            "update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = 2 where submission_id = $1",
            [subId],
          );
          await client.query(
            "alter table public.direct_entry_submissions enable trigger direct_entry_submission_transition",
          );
          await client.query("set constraints all deferred");
          await client.query(
            "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1, $2, 'WF01 probe')",
            [reasonId, appUser],
          );
          await client.query(
            `insert into public.direct_entry_employment_status_events (
               event_id, entry_id, status, effective_date, leave_date, leave_reason_text,
               version, actor_user_id, reason_id, supersedes_event_id
             ) values ($1, $2, 'ON', '2026-03-05', null, null, 1, $3, $4, null)`,
            [eventId, entryId, appUser, reasonId],
          );

          await client.query("set role service_role");
          try {
            const { rows: wf01Probe } = await client.query(
              "select public.direct_entry_workforce_reporting_scoped($1::uuid, $2::uuid, $3::jsonb) as payload",
              [authSub, appUser, JSON.stringify({ from: "2026-03-01", to: "2026-03-10", project: "wf01 project" })],
            );
            assert.equal(wf01Probe[0]?.payload?.snapshot?.eligible_episode_total, 1);
            assert.equal(wf01Probe[0]?.payload?.snapshot?.on_count, 1, "SECURITY DEFINER owner must read ON event across FORCE RLS");
            assert.equal(wf01Probe[0]?.payload?.snapshot?.unknown_count, 0);
            assert.equal(wf01Probe[0]?.payload?.transitions?.initial?.on?.event_count, 1);
            assert.equal(wf01Probe[0]?.payload?.balance?.applicable, true);
            assert.equal(wf01Probe[0]?.payload?.balance?.by_status?.on?.new_episode_inflow_count, 1);
            assert.equal(wf01Probe[0]?.payload?.balance?.by_status?.on?.closing_count, 1);
            assert.equal(wf01Probe[0]?.payload?.waiting?.direct_on_episode_count, 1);
          } finally {
            await client.query("reset role");
          }
        } finally {
          await client.query("rollback");
        }
      };

      // Verify both under non-superuser BYPASSRLS migration runner (`s0_t1c_runner`) and under the
      // `load-supabase-config.mjs` `postgres` owner alignment path:
      await assertWf01CatalogInvariants("s0_t1c_runner");
      await assertWf01RuntimeReadUnderServiceRole();

      // Verify fail-closed migration self-check when an operator role lacks BYPASSRLS and cannot align owner to `postgres`:
      await client.query("begin");
      try {
        await client.query("alter role s0_t1c_runner nobypassrls");
        await client.query("set local session authorization s0_t1c_runner");
        await assert.rejects(
          client.query(migrationSqlForTransaction(wf01Migration)),
          (error) =>
            error?.code === "55000" &&
            String(error?.message).includes("WF-01 RPC security definer owner/RLS/ACL boundary drift"),
          "WF-01 migration must fail closed if function owner cannot bypass FORCE RLS on direct_entry_employment_status_events",
        );
      } finally {
        await client.query("rollback");
      }

      await client.query("begin");
      try {
        await client.query("alter role s0_t1c_runner nobypassrls");
        await client.query("set local session authorization s0_t1c_runner");
        await assert.rejects(
          client.query(migrationSqlForTransaction(wf02Migration)),
          (error) =>
            error?.code === "55000" &&
            String(error?.message).includes("WF-02 RPC security definer owner/RLS/ACL boundary drift"),
          "WF-02 migration must fail closed if function owner cannot bypass FORCE RLS on direct_entry_employment_status_events",
        );
      } finally {
        await client.query("rollback");
      }

      // Verify owner alignment to `postgres` when the runner has SET on `postgres` (or connects as `postgres` per `load-supabase-config.mjs`):
      await client.query("begin");
      try {
        await client.query(
          "drop policy if exists bot_reporting_owner_select_status_events on public.direct_entry_employment_status_events",
        );
        await client.query(migrationSqlForTransaction(wf02Migration));
        if (names.includes(BOT_REPORTING_EXECUTIVE_SUITE_MIGRATION_NAME)) {
          await client.query(
            "create policy bot_reporting_owner_select_status_events on public.direct_entry_employment_status_events for select to bot_reporting_owner using (entry_id is not null)",
          );
        }
        await client.query("commit");
      } catch (err) {
        await client.query("rollback").catch(() => {});
        throw err;
      }
      await assertWf01CatalogInvariants("postgres");
      await assertWf01RuntimeReadUnderServiceRole();

      // WP5B-1 security boundary verification:
      // 1. Internal helpers & triggers have zero EXECUTE privileges for PUBLIC/anon/authenticated/service_role.
      {
        const { rows: wp5InternalPrivs } = await client.query(
          `select p.oid::pg_catalog.regprocedure::text as signature
             from pg_catalog.pg_proc p
             join pg_catalog.pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public'
              and (p.proname like 'direct_entry_authz\\_\\_internal\\_%' escape '\\'
                   or p.proname like 'direct_entry_authz\\_\\_trg\\_%' escape '\\')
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
              )`,
        );
        assert.deepEqual(
          wp5InternalPrivs,
          [],
          "WP5B-1 internal helpers and trigger functions expose zero EXECUTE privileges",
        );

        // 2. All 7 authz_* tables enforce FORCE ROW LEVEL SECURITY with 0 permissive policies and 0 direct table grants.
        const wp5Tables = [
          "authz_system_state",
          "authz_role_definitions",
          "authz_role_capabilities",
          "authz_account_role_assignments",
          "authz_direct_capability_grants",
          "authz_audit_events",
          "authz_idempotency",
        ];
        const { rows: wp5TableRows } = await client.query(
          `select c.relname,
                  c.relrowsecurity,
                  c.relforcerowsecurity,
                  (select count(*)::integer from pg_catalog.pg_policy pol where pol.polrelid = c.oid) as policy_count,
                  pg_catalog.has_table_privilege('public', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as pub_priv,
                  pg_catalog.has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as anon_priv,
                  pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as auth_priv,
                  pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as service_priv
             from pg_catalog.pg_class c
             join pg_catalog.pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public'
              and c.relname = any($1::text[])
            order by c.relname`,
          [wp5Tables],
        );
        assert.equal(wp5TableRows.length, wp5Tables.length, "all 7 WP5B-1 authz_* tables exist");
        for (const row of wp5TableRows) {
          assert.equal(row.relrowsecurity, true, `${row.relname} has RLS enabled`);
          assert.equal(row.relforcerowsecurity, true, `${row.relname} has FORCE RLS enabled`);
          assert.equal(row.policy_count, 0, `${row.relname} has 0 policies (default deny)`);
          assert.equal(row.pub_priv, false, `${row.relname} grants nothing to PUBLIC`);
          assert.equal(row.anon_priv, false, `${row.relname} grants nothing to anon`);
          assert.equal(row.auth_priv, false, `${row.relname} grants nothing to authenticated`);
          assert.equal(row.service_priv, false, `${row.relname} grants nothing directly to service_role`);
        }

        // 3. Direct table reads/writes under service_role must fail with 42501.
        await client.query("set role service_role");
        try {
          for (const tbl of wp5Tables) {
            await assert.rejects(
              client.query(`select count(*) from public.${tbl}`),
              (error) => error?.code === "42501",
              `service_role cannot directly SELECT from public.${tbl}`,
            );
          }
        } finally {
          await client.query("reset role");
        }

        // 4. Fail-closed WP5B-1 migration self-checks when runner or function owner lacks BYPASSRLS:
        await client.query("begin");
        try {
          await client.query("alter role s0_t1c_runner nobypassrls");
          await client.query("set local session authorization s0_t1c_runner");
          await assert.rejects(
            client.query(migrationSqlForTransaction(wp5b1Migration)),
            (error) => error?.code === "42501",
            "WP5B-1 migration must fail closed under FORCE RLS when runner lacks BYPASSRLS",
          );
        } finally {
          await client.query("rollback");
        }

        // Post-#237: all retired PR28 global-role & module-grant RPCs are dropped, and altering a surviving PR28 group RPC
        // owner to a non-BYPASSRLS role causes FORCE RLS to fail closed with 42501 under service_role.
        for (const sig of PR28_CLEANUP_RETIRED_RPC_SIGNATURES) {
          const retiredCheck = await client.query("select to_regprocedure($1)::text as reg", [sig]);
          assert.equal(retiredCheck.rows[0].reg, null, `retired RPC must be absent post-#237: ${sig}`);
        }

        const ownerCheck = await client.query(
          `select r.rolbypassrls
             from pg_catalog.pg_proc p
             join pg_catalog.pg_roles r on r.oid = p.proowner
            where p.oid = 'public.direct_entry_authz_list_groups_admin(uuid, uuid, uuid, boolean)'::pg_catalog.regprocedure`,
        );
        assert.equal(ownerCheck.rows[0]?.rolbypassrls, true, "PR28 group RPC owner must have BYPASSRLS");

        await client.query("begin");
        try {
          await client.query("alter role s0_t1c_runner nobypassrls");
          await client.query(
            "alter function public.direct_entry_authz_list_groups_admin(uuid, uuid, uuid, boolean) owner to s0_t1c_runner",
          );
          await client.query("set local role service_role");
          await assert.rejects(
            client.query(
              "select public.direct_entry_authz_list_groups_admin('00000000-0000-4000-8000-000000000001'::uuid, '00000000-0000-4000-8000-000000000002'::uuid, null::uuid, false)",
            ),
            (error) => error?.code === "42501",
            "PR28 group RPC must fail closed under FORCE RLS if owner lacks BYPASSRLS",
          );
        } finally {
          await client.query("rollback");
        }

        // Partner & Worker Portal tables + RPC security postconditions (RLS/FORCE RLS + BYPASSRLS fail-closed).
        for (const tbl of [
          "public.partner_code_registry",
          "public.partner_accounts",
          "public.worker_accounts",
          "public.worker_account_entry_links",
          "public.worker_account_events",
          "public.worker_attendance_events",
          "public.worker_attendance_photos",
        ]) {
          const { rows: [tblInfo] } = await client.query(
            `select relrowsecurity, relforcerowsecurity,
                    pg_catalog.has_table_privilege('anon', $1, 'SELECT') as anon_sel,
                    pg_catalog.has_table_privilege('authenticated', $1, 'SELECT') as auth_sel,
                    pg_catalog.has_table_privilege('service_role', $1, 'SELECT') as svc_sel,
                    pg_catalog.has_table_privilege('service_role', $1, 'INSERT') as svc_ins
               from pg_catalog.pg_class
              where oid = $1::pg_catalog.regclass`,
            [tbl],
          );
          assert.equal(tblInfo.relrowsecurity, true, `${tbl} has RLS enabled`);
          assert.equal(tblInfo.relforcerowsecurity, true, `${tbl} has FORCE RLS enabled`);
          assert.equal(tblInfo.anon_sel, false, `${tbl} denies anon SELECT`);
          assert.equal(tblInfo.auth_sel, false, `${tbl} denies authenticated SELECT`);
          assert.equal(tblInfo.svc_sel, false, `${tbl} denies service_role direct SELECT`);
          assert.equal(tblInfo.svc_ins, false, `${tbl} denies service_role direct INSERT`);
        }

        for (const sig of [
          "public.partner_account_activate_begin(text, text, integer)",
          "public.partner_account_activate_finalize(uuid, uuid, text)",
          "public.partner_account_activate_release(uuid, uuid, text)",
          "public.partner_account_verify_session(uuid, uuid)",
          "public.worker_account_resolve_login_identifier(text)",
          "public.worker_account_verify_session(uuid, uuid)",
          "public.worker_portal_get_profile(uuid, uuid)",
          "public.worker_portal_list_episodes(uuid, uuid, integer, integer)",
          "public.worker_attendance_get_context(uuid, uuid, uuid, integer)",
          "public.worker_attendance_list_history(uuid, uuid, uuid, integer)",
          "public.worker_attendance_get_photo(uuid, uuid, uuid, uuid)",
        ]) {
          const partnerOwnerCheck = await client.query(
            `select r.rolbypassrls
               from pg_catalog.pg_proc p
               join pg_catalog.pg_roles r on r.oid = p.proowner
              where p.oid = $1::pg_catalog.regprocedure`,
            [sig],
          );
          assert.equal(partnerOwnerCheck.rows[0]?.rolbypassrls, true, `${sig} owner must have BYPASSRLS`);
        }

        // HRP auto employee code sequence & internal allocator strict ACL verification.
        {
          const { rows: [autoCodeAcl] } = await client.query(
            `select
               pg_catalog.has_sequence_privilege('public', 'public.organization_persons_employee_code_seq', 'USAGE, SELECT, UPDATE') as seq_pub,
               pg_catalog.has_sequence_privilege('anon', 'public.organization_persons_employee_code_seq', 'USAGE, SELECT, UPDATE') as seq_anon,
               pg_catalog.has_sequence_privilege('authenticated', 'public.organization_persons_employee_code_seq', 'USAGE, SELECT, UPDATE') as seq_auth,
               pg_catalog.has_sequence_privilege('service_role', 'public.organization_persons_employee_code_seq', 'USAGE, SELECT, UPDATE') as seq_svc,
               p.prosecdef as alloc_secdef,
               ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as alloc_search_path,
               (r.rolsuper or r.rolbypassrls) as alloc_owner_bypassrls,
               pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as alloc_pub,
               pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as alloc_anon,
               pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as alloc_auth,
               pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as alloc_svc
             from pg_catalog.pg_proc p
             join pg_catalog.pg_roles r on r.oid = p.proowner
            where p.oid = 'public.org_department__internal_allocate_employee_code()'::pg_catalog.regprocedure`,
          );
          assert.deepEqual(
            autoCodeAcl,
            {
              seq_pub: false,
              seq_anon: false,
              seq_auth: false,
              seq_svc: false,
              alloc_secdef: true,
              alloc_search_path: true,
              alloc_owner_bypassrls: true,
              alloc_pub: false,
              alloc_anon: false,
              alloc_auth: false,
              alloc_svc: false,
            },
            "organization_persons_employee_code_seq and internal allocator enforce strict zero-exposure ACL",
          );
        }

        // HRP unify joined_on/work_start_date write & unified read RPC strict ACL & volatility check.
        {
          const expectedRpcs = [
            { sig: "public.leave_management_upsert_employee_profile_admin(uuid, uuid, uuid, text, text, date, date, date, integer, integer, text, text, text)", vol: "v", svc: true },
            { sig: "public.org_department_create_person_admin(uuid, uuid, text, text, date, uuid, uuid, integer, uuid, text, uuid, text)", vol: "v", svc: true },
            { sig: "public.org_department_update_person_admin(uuid, uuid, uuid, integer, text, text, date, text, text, uuid, text)", vol: "v", svc: true },
            { sig: "public.org_department_link_account_person_admin(uuid, uuid, uuid, uuid, integer, integer, uuid, text, uuid, text)", vol: "v", svc: true },
            { sig: "public.hrp_profile_get_me(uuid, uuid, date, date, date)", vol: "s", svc: true },
            { sig: "public.hrp_profile_get_detail_admin(uuid, uuid, uuid, date, date, date)", vol: "s", svc: true },
            { sig: "public.hrp_profile__internal_build_unified(uuid, uuid, text, boolean, date, date, date)", vol: "s", svc: false },
          ];
          for (const item of expectedRpcs) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      p.provolatile::text as vol,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [item.sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                vol: item.vol,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: item.svc,
              },
              `${item.sig} must enforce strict ACL, SECURITY DEFINER, search_path, BYPASSRLS, and volatility=${item.vol}`,
            );
          }
        }

        // BI Universal Home Summary v1 strict security boundary: STABLE, SECURITY DEFINER,
        // search_path=pg_catalog, public, BYPASSRLS owner, service_role-only EXECUTE, 0 overloads.
        if (names.includes(BI_UNIVERSAL_HOME_MIGRATION_NAME)) {
          for (const sig of BI_UNIVERSAL_HOME_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      p.provolatile::text as vol,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec,
                      exists (
                        select 1
                          from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
                         where a.grantee = 0 and a.privilege_type = 'EXECUTE'
                      ) as public_acl_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                vol: "s",
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
                public_acl_exec: false,
              },
              `${sig} must enforce SECURITY DEFINER, search_path, BYPASSRLS owner, STABLE, and service_role-only EXECUTE`,
            );
          }

          const { rows: biHomeOverloads } = await client.query(
            `select p.proname
               from pg_catalog.pg_proc p
               join pg_catalog.pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public'
                and p.proname like 'bi\\_home\\_%' escape '\\'
              group by p.proname
             having count(*) > 1`,
          );
          assert.equal(
            biHomeOverloads.length,
            0,
            "zero PGRST203 overloads allowed on public.bi_home_* RPCs",
          );

          for (const role of ["anon", "authenticated"]) {
            await client.query(`set role ${role}`);
            try {
              await assert.rejects(
                client.query(
                  "select public.bi_home_get_summary_v1($1::uuid, $2::uuid)",
                  ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"],
                ),
                (error) => error?.code === "42501",
                `${role} must be denied EXECUTE on bi_home_get_summary_v1`,
              );
            } finally {
              await client.query("reset role");
            }
          }
        }

        // Temporary Loan / Secondment strict security boundary: service_role-only EXECUTE on public RPC,
        // 0 grants incl. service_role on internal KPI dedup helper.
        if (names.includes(WORKER_IDENTITY_TEMPORARY_LOAN_MIGRATION_NAME)) {
          for (const sig of WORKER_IDENTITY_TEMPORARY_LOAN_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must enforce SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          const { rows: [internalRow] } = await client.query(
            `select p.prosecdef as secdef,
                    ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                    pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                    pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                    pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                    pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
               from pg_catalog.pg_proc p
              where p.oid = 'public.worker_identity__internal_loan_kpi_eligible(uuid, text, uuid, date)'::pg_catalog.regprocedure`,
          );
          assert.deepEqual(
            internalRow,
            {
              secdef: true,
              search_path_ok: true,
              pub_exec: false,
              anon_exec: false,
              auth_exec: false,
              svc_exec: false,
            },
            "worker_identity__internal_loan_kpi_eligible must remain strictly internal (0 grants incl. service_role)",
          );
        }

        if (names.includes(WORKER_STATUS_REOPEN_AND_CLOSED_OVERLAP_MIGRATION_NAME)) {
          for (const sig of WORKER_STATUS_REOPEN_AND_CLOSED_OVERLAP_UPDATED_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of [
            "public.worker_identity__internal_assert_no_closed_episode_overlap(uuid, text, date, date, uuid, uuid, uuid[], text)",
            "public.worker_identity__internal_assert_no_reopen_active_conflict(public.direct_entries)",
            "public.worker_identity__internal_close_offboarding_crm_cycle(uuid)",
            "public.worker_identity__internal_assert_no_duplicate_episode(uuid, text, date, uuid, uuid, text)",
            "public.worker_identity__trg_assert_no_closed_overlap_on_link()",
            "public.direct_entry_guard_episode_status_event()",
            "public.direct_entry_validate_status_event()",
            "public.direct_entry_apply_change_item(uuid, uuid, uuid, public.direct_entries, text, jsonb, uuid)",
          ]) {
            const { rows: [internalRow] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            const expectedSecdef = internalSig !== "public.direct_entry_validate_status_event()";
            assert.deepEqual(
              internalRow,
              {
                secdef: expectedSecdef,
                search_path_ok: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: false,
              },
              `${internalSig} must remain strictly internal (0 grants incl. service_role)`,
            );
          }
        }

        if (names.includes(CRM_OA_FB_ADS_ATTRIBUTION_MIGRATION_NAME)) {
          for (const sig of CRM_OA_FB_ADS_ATTRIBUTION_UPDATED_OTHER_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of [
            "public.direct_entry_entry_version_guard()",
            "public.direct_entry_reporting__internal_scoped_facts_entries(jsonb, date, date, text, text)",
          ]) {
            const { rows: [internalRow] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
            if (internalRow.secdef) {
              assert.equal(internalRow.search_path_ok, true, `${internalSig} locks search_path`);
            }
          }
        }

        if (names.includes(WORKER_BORROWED_CCCD_MIGRATION_NAME)) {
          for (const retiredSig of WORKER_BORROWED_CCCD_RETIRED_RPC_SIGNATURES) {
            const { rows: [retiredRow] } = await client.query(
              "select pg_catalog.to_regprocedure($1) as oid",
              [retiredSig],
            );
            assert.equal(retiredRow.oid, null, `${retiredSig} must be dropped when migration 374 is applied`);
          }
          for (const sig of WORKER_BORROWED_CCCD_ADDED_RPC_SIGNATURES) {
            if (
              names.includes(WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_MIGRATION_NAME) &&
              WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_DIRECTORY_RETIRED_SIGNATURES.includes(sig)
            ) {
              continue;
            }
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of WORKER_BORROWED_CCCD_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_MIGRATION_NAME)) {
          for (const retiredSig of WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_DIRECTORY_RETIRED_SIGNATURES) {
            const { rows: [retiredRow] } = await client.query(
              "select pg_catalog.to_regprocedure($1) as oid",
              [retiredSig],
            );
            assert.equal(retiredRow.oid, null, `${retiredSig} must be dropped when migration 419 is applied`);
          }
          for (const sig of [
            ...WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_RPC_SIGNATURES,
            ...WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_DIRECTORY_ADDED_SIGNATURES,
          ]) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_MIGRATION_NAME)) {
          for (const sig of UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_MIGRATION_NAME)) {
          for (const sig of WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(UNIFIED_PAYROLL_LEDGER_WAVE3_MIGRATION_NAME)) {
          for (const sig of UNIFIED_PAYROLL_LEDGER_WAVE3_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of UNIFIED_PAYROLL_LEDGER_WAVE3_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(BCC_RECONCILIATION_WAVE4_MIGRATION_NAME)) {
          for (const sig of BCC_RECONCILIATION_WAVE4_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of BCC_RECONCILIATION_WAVE4_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(WORKER_GUEST_SELF_REGISTRATION_MIGRATION_NAME)) {
          for (const sig of WORKER_GUEST_SELF_REGISTRATION_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of WORKER_GUEST_SELF_REGISTRATION_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(HRP_SELF_PROFILE_BIO_AND_HOME_BANNER_MIGRATION_NAME)) {
          const hrpSelfEditMigration = await readFile(
            path.join(MIGRATION_DIR, HRP_SELF_PROFILE_BIO_AND_HOME_BANNER_MIGRATION_NAME),
            "utf8",
          );
          const hrpSelfEditNormalized = hrpSelfEditMigration
            .replace(/\s+/g, " ")
            .replace(/\(\s+/g, "(")
            .replace(/\s+\)/g, ")")
            .toLowerCase();
          for (const sig of HRP_SELF_PROFILE_BIO_AND_HOME_BANNER_UPDATED_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of HRP_SELF_PROFILE_BIO_AND_HOME_BANNER_INTERNAL_SIGNATURES) {
            assert.ok(
              hrpSelfEditNormalized.includes(
                `revoke all on function ${internalSig.toLowerCase()} from public, anon, authenticated, service_role;`,
              ),
              `migration #341 explicitly revokes all grants on ${internalSig}`,
            );
            const { rows: [internalRow] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
            assert.equal(internalRow.secdef, true, `${internalSig} is SECURITY DEFINER`);
            assert.equal(internalRow.search_path_ok, true, `${internalSig} locks search_path`);
          }
        }

        if (names.includes(APPROVAL_HUB_PHASE2_MIGRATION_NAME)) {
          for (const sig of APPROVAL_HUB_PHASE2_RPC_SIGNATURES.filter(
            (s) =>
              !names.includes(BRANCH_360_PHASE2_AND_3_MIGRATION_NAME) ||
              !BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES.includes(s),
          )) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of APPROVAL_HUB_PHASE2_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(WORKDAY_PAYROLL_PHASE3_MIGRATION_NAME)) {
          for (const sig of WORKDAY_PAYROLL_PHASE3_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of WORKDAY_PAYROLL_PHASE3_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(PROJECT_HUB_360_MIGRATION_NAME)) {
          const projectHubMigration = await readFile(
            path.join(MIGRATION_DIR, PROJECT_HUB_360_MIGRATION_NAME),
            "utf8",
          );
          const projectHubNormalized = projectHubMigration
            .replace(/\s+/g, " ")
            .replace(/\(\s+/g, "(")
            .replace(/\s+\)/g, ")")
            .toLowerCase();
          for (const sig of PROJECT_HUB_360_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of PROJECT_HUB_360_INTERNAL_SIGNATURES) {
            assert.ok(
              projectHubNormalized.includes(
                `revoke all on function ${internalSig.toLowerCase()} from public, anon, authenticated, service_role;`,
              ),
              `migration #344 explicitly revokes all grants on ${internalSig}`,
            );
            const { rows: [internalRow] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
            assert.equal(internalRow.secdef, true, `${internalSig} is SECURITY DEFINER`);
            assert.equal(internalRow.search_path_ok, true, `${internalSig} locks search_path`);
          }
        }

        if (names.includes(APPROVAL_HUB_PHASE2_MIGRATION_NAME)) {
          for (const sig of APPROVAL_HUB_PHASE2_RPC_SIGNATURES.filter(
            (s) =>
              !names.includes(BRANCH_360_PHASE2_AND_3_MIGRATION_NAME) ||
              !BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES.includes(s),
          )) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of APPROVAL_HUB_PHASE2_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(WORKDAY_PAYROLL_PHASE3_MIGRATION_NAME)) {
          for (const sig of WORKDAY_PAYROLL_PHASE3_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of WORKDAY_PAYROLL_PHASE3_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(PROJECT_HUB_360_MEDIA_MIGRATION_NAME)) {
          const projectHubMediaMigration = await readFile(
            path.join(MIGRATION_DIR, PROJECT_HUB_360_MEDIA_MIGRATION_NAME),
            "utf8",
          );
          const projectHubMediaNormalized = projectHubMediaMigration
            .replace(/\s+/g, " ")
            .replace(/\(\s+/g, "(")
            .replace(/\s+\)/g, ")")
            .toLowerCase();
          for (const sig of PROJECT_HUB_360_MEDIA_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of PROJECT_HUB_360_MEDIA_INTERNAL_SIGNATURES) {
            assert.ok(
              projectHubMediaNormalized.includes(
                `revoke all on function ${internalSig.toLowerCase()} from public, anon, authenticated, service_role;`,
              ),
              `migration #345 explicitly revokes all grants on ${internalSig}`,
            );
            const { rows: [internalRow] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
            assert.equal(internalRow.secdef, true, `${internalSig} is SECURITY DEFINER`);
            assert.equal(internalRow.search_path_ok, true, `${internalSig} locks search_path`);
          }
        }

        if (names.includes(APPROVAL_HUB_PHASE2_MIGRATION_NAME)) {
          for (const sig of APPROVAL_HUB_PHASE2_RPC_SIGNATURES.filter(
            (s) =>
              !names.includes(BRANCH_360_PHASE2_AND_3_MIGRATION_NAME) ||
              !BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES.includes(s),
          )) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of APPROVAL_HUB_PHASE2_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(WORKDAY_PAYROLL_PHASE3_MIGRATION_NAME)) {
          for (const sig of WORKDAY_PAYROLL_PHASE3_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of WORKDAY_PAYROLL_PHASE3_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(SECURITY_AUDIT_HARDENING_MIGRATION_NAME)) {
          for (const sig of SECURITY_AUDIT_HARDENING_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of SECURITY_AUDIT_HARDENING_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
            assert.equal(internalRow.secdef, true, `${internalSig} is SECURITY DEFINER`);
            assert.equal(internalRow.search_path_ok, true, `${internalSig} locks search_path`);
          }
        }

        if (names.includes(APPROVAL_HUB_PHASE2_MIGRATION_NAME)) {
          for (const sig of APPROVAL_HUB_PHASE2_RPC_SIGNATURES.filter(
            (s) =>
              !names.includes(BRANCH_360_PHASE2_AND_3_MIGRATION_NAME) ||
              !BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES.includes(s),
          )) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of APPROVAL_HUB_PHASE2_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(WORKDAY_PAYROLL_PHASE3_MIGRATION_NAME)) {
          for (const sig of WORKDAY_PAYROLL_PHASE3_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of WORKDAY_PAYROLL_PHASE3_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(CRM_PUSH_NOTIFICATIONS_MIGRATION_NAME)) {
          for (const sig of CRM_PUSH_NOTIFICATIONS_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of CRM_PUSH_NOTIFICATIONS_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))
                       or 'search_path=pg_catalog' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
            assert.equal(internalRow.search_path_ok, true, `${internalSig} locks search_path`);
          }
          const { rows: [pushDevTbl] } = await client.query(
            `select c.relrowsecurity,
                    c.relforcerowsecurity,
                    (select count(*)::integer from pg_catalog.pg_policy pol where pol.polrelid = c.oid) as policy_count,
                    pg_catalog.has_table_privilege('public', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as pub_priv,
                    pg_catalog.has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as anon_priv,
                    pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as auth_priv,
                    pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as service_priv
               from pg_catalog.pg_class c
               join pg_catalog.pg_namespace n on n.oid = c.relnamespace
              where n.nspname = 'public' and c.relname = 'user_push_devices'`,
          );
          assert.deepEqual(pushDevTbl, {
            relrowsecurity: true,
            relforcerowsecurity: true,
            policy_count: 0,
            pub_priv: false,
            anon_priv: false,
            auth_priv: false,
            service_priv: false,
          }, "user_push_devices must enforce FORCE RLS with 0 policies and 0 table grants");
        }

        if (names.includes(CRM_VENDOR_OFFBOARDING_PM_HYBRID_MIGRATION_NAME)) {
          for (const sig of CRM_VENDOR_OFFBOARDING_PM_HYBRID_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of CRM_VENDOR_OFFBOARDING_PM_HYBRID_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))
                       or 'search_path=pg_catalog' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.secdef, true, `${internalSig} is SECURITY DEFINER`);
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
            assert.equal(internalRow.search_path_ok, true, `${internalSig} locks search_path`);
          }
        }

        if (names.includes(CRM_TELESALE_AND_POOL_CLEANUP_MIGRATION_NAME)) {
          for (const sig of CRM_TELESALE_AND_POOL_CLEANUP_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
        }

        if (names.includes(APPROVAL_HUB_PHASE1_MIGRATION_NAME)) {
          for (const sig of APPROVAL_HUB_PHASE1_RPC_SIGNATURES.filter(
            (s) =>
              !names.includes(BRANCH_360_PHASE2_AND_3_MIGRATION_NAME) ||
              !BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES.includes(s),
          )) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of APPROVAL_HUB_PHASE1_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))
                       or 'search_path=pg_catalog' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
            assert.equal(internalRow.secdef, true, `${internalSig} is SECURITY DEFINER`);
            assert.equal(internalRow.search_path_ok, true, `${internalSig} locks search_path`);
          }
        }

        if (names.includes(APPROVAL_HUB_PHASE2_MIGRATION_NAME)) {
          for (const sig of APPROVAL_HUB_PHASE2_RPC_SIGNATURES.filter(
            (s) =>
              !names.includes(BRANCH_360_PHASE2_AND_3_MIGRATION_NAME) ||
              !BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES.includes(s),
          )) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of APPROVAL_HUB_PHASE2_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(WORKDAY_PAYROLL_PHASE3_MIGRATION_NAME)) {
          for (const sig of WORKDAY_PAYROLL_PHASE3_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of WORKDAY_PAYROLL_PHASE3_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(BOT_REPORTING_EXECUTIVE_SUITE_MIGRATION_NAME)) {
          const { rows: [botExecRow] } = await client.query(
            `select p.prosecdef as secdef,
                    ('search_path=pg_catalog' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                    r.rolname as owner_name,
                    pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                    pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                    pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                    pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec,
                    pg_catalog.has_function_privilege('n8n_bi_reader', p.oid, 'EXECUTE') as reader_exec
               from pg_catalog.pg_proc p
               join pg_catalog.pg_roles r on r.oid = p.proowner
              where p.oid = 'bot_reporting.executive_query_v1(text, jsonb)'::pg_catalog.regprocedure`,
          );
          assert.deepEqual(
            botExecRow,
            {
              secdef: true,
              search_path_ok: true,
              owner_name: "bot_reporting_owner",
              pub_exec: false,
              anon_exec: false,
              auth_exec: false,
              svc_exec: false,
              reader_exec: true,
            },
            "bot_reporting.executive_query_v1 must preserve Option B2 bot_reporting_owner ownership and n8n_bi_reader-only EXECUTE",
          );
        }

        if (names.includes(PR104_HF_UNIFY_MIGRATION_NAME)) {
          for (const sig of PR104_HF_UNIFY_UPDATED_RPC_SIGNATURES) {
            if (
              names.includes(WORKER_BORROWED_CCCD_MIGRATION_NAME) &&
              WORKER_BORROWED_CCCD_RETIRED_RPC_SIGNATURES.includes(sig)
            ) {
              continue;
            }
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of [
            "public.worker_identity__internal_mask_revision_snapshot(jsonb, boolean, boolean)",
            "public.direct_entry_entry_version_guard()",
            "public.worker_identity__internal_reconcile_source_off(uuid, text, boolean)",
            "public.direct_entry_decide_change_request(uuid, uuid, uuid, integer, text, text, text)",
            "public.direct_entry_list_workers_search(text, uuid, uuid, text, text, uuid, text, text, integer, date, date, text, text)",
          ]) {
            const { rows: [internalRow] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
            if (internalRow.secdef) {
              assert.equal(internalRow.search_path_ok, true, `${internalSig} locks search_path`);
            }
          }
        }

        if (names.includes(WORKER_BORROWED_CCCD_MIGRATION_NAME)) {
          for (const retiredSig of WORKER_BORROWED_CCCD_RETIRED_RPC_SIGNATURES) {
            const { rows: [retiredRow] } = await client.query(
              "select pg_catalog.to_regprocedure($1) as oid",
              [retiredSig],
            );
            assert.equal(retiredRow.oid, null, `${retiredSig} must be dropped when migration 374 is applied`);
          }
          for (const sig of WORKER_BORROWED_CCCD_ADDED_RPC_SIGNATURES) {
            if (
              names.includes(WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_MIGRATION_NAME) &&
              WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_DIRECTORY_RETIRED_SIGNATURES.includes(sig)
            ) {
              continue;
            }
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of WORKER_BORROWED_CCCD_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_MIGRATION_NAME)) {
          for (const retiredSig of WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_DIRECTORY_RETIRED_SIGNATURES) {
            const { rows: [retiredRow] } = await client.query(
              "select pg_catalog.to_regprocedure($1) as oid",
              [retiredSig],
            );
            assert.equal(retiredRow.oid, null, `${retiredSig} must be dropped when migration 419 is applied`);
          }
          for (const sig of [
            ...WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_RPC_SIGNATURES,
            ...WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_DIRECTORY_ADDED_SIGNATURES,
          ]) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_MIGRATION_NAME)) {
          for (const sig of UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_MIGRATION_NAME)) {
          for (const sig of WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(UNIFIED_PAYROLL_LEDGER_WAVE3_MIGRATION_NAME)) {
          for (const sig of UNIFIED_PAYROLL_LEDGER_WAVE3_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of UNIFIED_PAYROLL_LEDGER_WAVE3_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(BCC_RECONCILIATION_WAVE4_MIGRATION_NAME)) {
          for (const sig of BCC_RECONCILIATION_WAVE4_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of BCC_RECONCILIATION_WAVE4_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(WORKER_GUEST_SELF_REGISTRATION_MIGRATION_NAME)) {
          for (const sig of WORKER_GUEST_SELF_REGISTRATION_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of WORKER_GUEST_SELF_REGISTRATION_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(HRP_SELF_PROFILE_BIO_AND_HOME_BANNER_MIGRATION_NAME)) {
          const hrpSelfEditMigration = await readFile(
            path.join(MIGRATION_DIR, HRP_SELF_PROFILE_BIO_AND_HOME_BANNER_MIGRATION_NAME),
            "utf8",
          );
          const hrpSelfEditNormalized = hrpSelfEditMigration
            .replace(/\s+/g, " ")
            .replace(/\(\s+/g, "(")
            .replace(/\s+\)/g, ")")
            .toLowerCase();
          for (const sig of HRP_SELF_PROFILE_BIO_AND_HOME_BANNER_UPDATED_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of HRP_SELF_PROFILE_BIO_AND_HOME_BANNER_INTERNAL_SIGNATURES) {
            assert.ok(
              hrpSelfEditNormalized.includes(
                `revoke all on function ${internalSig.toLowerCase()} from public, anon, authenticated, service_role;`,
              ),
              `migration #341 explicitly revokes all grants on ${internalSig}`,
            );
            const { rows: [internalRow] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
            assert.equal(internalRow.secdef, true, `${internalSig} is SECURITY DEFINER`);
            assert.equal(internalRow.search_path_ok, true, `${internalSig} locks search_path`);
          }
        }

        if (names.includes(APPROVAL_HUB_PHASE2_MIGRATION_NAME)) {
          for (const sig of APPROVAL_HUB_PHASE2_RPC_SIGNATURES.filter(
            (s) =>
              !names.includes(BRANCH_360_PHASE2_AND_3_MIGRATION_NAME) ||
              !BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES.includes(s),
          )) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of APPROVAL_HUB_PHASE2_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(WORKDAY_PAYROLL_PHASE3_MIGRATION_NAME)) {
          for (const sig of WORKDAY_PAYROLL_PHASE3_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of WORKDAY_PAYROLL_PHASE3_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(APPROVAL_WORKDAY_PHASE4A_MIGRATION_NAME)) {
          for (const sig of APPROVAL_WORKDAY_PHASE4A_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of APPROVAL_WORKDAY_PHASE4A_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(APPROVAL_WORKDAY_PHASE5_MIGRATION_NAME)) {
          for (const sig of APPROVAL_WORKDAY_PHASE5_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of APPROVAL_WORKDAY_PHASE5_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(WORKER_COMPLAINTS_AND_REFERRALS_MIGRATION_NAME)) {
          for (const sig of WORKER_COMPLAINTS_AND_REFERRALS_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of WORKER_COMPLAINTS_AND_REFERRALS_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(WORKER_COMPLAINTS_GOVERNANCE_V2_MIGRATION_NAME)) {
          for (const sig of WORKER_COMPLAINTS_GOVERNANCE_V2_RPC_SIGNATURES) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} must preserve SECURITY DEFINER, search_path, BYPASSRLS owner, and service_role-only EXECUTE`,
            );
          }
          for (const internalSig of WORKER_COMPLAINTS_GOVERNANCE_V2_INTERNAL_SIGNATURES) {
            const { rows: [internalRow] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.equal(internalRow.pub_exec, false, `${internalSig} denies PUBLIC EXECUTE`);
            assert.equal(internalRow.anon_exec, false, `${internalSig} denies anon EXECUTE`);
            assert.equal(internalRow.auth_exec, false, `${internalSig} denies authenticated EXECUTE`);
            assert.equal(internalRow.svc_exec, false, `${internalSig} denies service_role EXECUTE`);
          }
        }

        if (names.includes(JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_MIGRATION_NAME)) {
          const m362Normalized = (
            await readFile(path.join(MIGRATION_DIR, JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_MIGRATION_NAME), "utf8")
          )
            .replace(/\s+/g, " ")
            .replace(/\(\s+/g, "(")
            .replace(/\s+\)/g, ")")
            .toLowerCase();
          for (const sig of JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_ADDED_RPC_SIGNATURES) {
            assert.ok(
              m362Normalized.includes(
                `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
              ),
              `Migration 362 RPC ${sig} revokes inherited grants`,
            );
            assert.ok(
              m362Normalized.includes(`grant execute on function ${sig.toLowerCase()} to service_role;`),
              `Migration 362 RPC ${sig} grants EXECUTE only to service_role`,
            );
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(row, {
              secdef: true,
              search_path_ok: true,
              owner_bypassrls: true,
              pub_exec: false,
              anon_exec: false,
              auth_exec: false,
              svc_exec: true,
            }, `${sig} ACL/definer invalid`);
          }
          for (const retiredSig of JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_RETIRED_RPC_SIGNATURES) {
            const { rows: [r] } = await client.query(
              "select pg_catalog.to_regprocedure($1) as oid",
              [retiredSig],
            );
            assert.equal(r.oid, null, `Retired RPC must be dropped: ${retiredSig}`);
          }
          for (const internalSig of JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_INTERNAL_SIGNATURES) {
            const { rows: [ir] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.deepEqual(ir, { pub_exec: false, anon_exec: false, auth_exec: false, svc_exec: false }, `${internalSig} must have 0 grants`);
          }
        }

        if (names.includes(USER_PERSONAL_APPEARANCE_PREFERENCES_MIGRATION_NAME)) {
          const userAppearanceNormalized = (
            await readFile(
              path.join(MIGRATION_DIR, USER_PERSONAL_APPEARANCE_PREFERENCES_MIGRATION_NAME),
              "utf8",
            )
          )
            .replace(/\s+/g, " ")
            .replace(/\(\s+/g, "(")
            .replace(/\s+\)/g, ")")
            .toLowerCase();
          for (const sig of USER_PERSONAL_APPEARANCE_PREFERENCES_RPC_SIGNATURES) {
            assert.ok(
              userAppearanceNormalized.includes(
                `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
              ),
              `User appearance RPC ${sig} revokes inherited grants`,
            );
            assert.ok(
              userAppearanceNormalized.includes(
                `grant execute on function ${sig.toLowerCase()} to service_role;`,
              ),
              `User appearance RPC ${sig} grants EXECUTE only to service_role`,
            );
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
              },
              `${sig} ACL/definer invalid`,
            );
          }
        }

        if (names.includes(BRANCH_360_PHASE1_MIGRATION_NAME)) {
          const m366Normalized = (
            await readFile(path.join(MIGRATION_DIR, BRANCH_360_PHASE1_MIGRATION_NAME), "utf8")
          )
            .replace(/\s+/g, " ")
            .replace(/\(\s+/g, "(")
            .replace(/\s+\)/g, ")")
            .toLowerCase();
          for (const sig of BRANCH_360_PHASE1_RPC_SIGNATURES) {
            assert.ok(
              m366Normalized.includes(
                `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
              ),
              `Migration 366 RPC ${sig} revokes inherited grants`,
            );
            assert.ok(
              m366Normalized.includes(`grant execute on function ${sig.toLowerCase()} to service_role;`),
              `Migration 366 RPC ${sig} grants EXECUTE only to service_role`,
            );
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(row, {
              secdef: true,
              search_path_ok: true,
              owner_bypassrls: true,
              pub_exec: false,
              anon_exec: false,
              auth_exec: false,
              svc_exec: true,
            }, `${sig} ACL/definer invalid`);
          }
          for (const internalSig of BRANCH_360_PHASE1_INTERNAL_SIGNATURES) {
            const { rows: [ir] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.deepEqual(ir, { pub_exec: false, anon_exec: false, auth_exec: false, svc_exec: false }, `${internalSig} must have 0 grants`);
          }
        }

        if (names.includes(BRANCH_360_PHASE2_AND_3_MIGRATION_NAME)) {
          const m367Normalized = (
            await readFile(path.join(MIGRATION_DIR, BRANCH_360_PHASE2_AND_3_MIGRATION_NAME), "utf8")
          )
            .replace(/\s+/g, " ")
            .replace(/\(\s+/g, "(")
            .replace(/\s+\)/g, ")")
            .toLowerCase();
          for (const sig of BRANCH_360_PHASE2_AND_3_ADDED_RPC_SIGNATURES) {
            assert.ok(
              m367Normalized.includes(
                `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
              ),
              `Migration 367 RPC ${sig} revokes inherited grants`,
            );
            assert.ok(
              m367Normalized.includes(`grant execute on function ${sig.toLowerCase()} to service_role;`),
              `Migration 367 RPC ${sig} grants EXECUTE only to service_role`,
            );
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(row, {
              secdef: true,
              search_path_ok: true,
              owner_bypassrls: true,
              pub_exec: false,
              anon_exec: false,
              auth_exec: false,
              svc_exec: true,
            }, `${sig} ACL/definer invalid`);
          }
          for (const retiredSig of BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES) {
            const { rows: [r] } = await client.query(
              "select pg_catalog.to_regprocedure($1) as oid",
              [retiredSig],
            );
            assert.equal(r.oid, null, `Retired RPC must be dropped: ${retiredSig}`);
          }
          for (const internalSig of BRANCH_360_PHASE2_AND_3_INTERNAL_SIGNATURES) {
            const { rows: [ir] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.deepEqual(ir, { pub_exec: false, anon_exec: false, auth_exec: false, svc_exec: false }, `${internalSig} must have 0 grants`);
          }
        }

        if (names.includes(BRANCH_360_PHASE4_AND_5_MIGRATION_NAME)) {
          const m368Normalized = (
            await readFile(path.join(MIGRATION_DIR, BRANCH_360_PHASE4_AND_5_MIGRATION_NAME), "utf8")
          )
            .replace(/\s+/g, " ")
            .replace(/\(\s+/g, "(")
            .replace(/\s+\)/g, ")")
            .toLowerCase();
          for (const sig of BRANCH_360_PHASE4_AND_5_RPC_SIGNATURES) {
            assert.ok(
              m368Normalized.includes(
                `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
              ),
              `Migration 368 RPC ${sig} revokes inherited grants`,
            );
            assert.ok(
              m368Normalized.includes(`grant execute on function ${sig.toLowerCase()} to service_role;`),
              `Migration 368 RPC ${sig} grants EXECUTE only to service_role`,
            );
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(row, {
              secdef: true,
              search_path_ok: true,
              owner_bypassrls: true,
              pub_exec: false,
              anon_exec: false,
              auth_exec: false,
              svc_exec: true,
            }, `${sig} ACL/definer invalid`);
          }
          for (const internalSig of BRANCH_360_PHASE4_AND_5_INTERNAL_SIGNATURES) {
            const { rows: [ir] } = await client.query(
              `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
                 from pg_catalog.pg_proc p
                where p.oid = $1::pg_catalog.regprocedure`,
              [internalSig],
            );
            assert.deepEqual(ir, { pub_exec: false, anon_exec: false, auth_exec: false, svc_exec: false }, `${internalSig} must have 0 grants`);
          }
        }

        if (names.includes(VENDOR_FINANCE_AUTO_PERIOD_EDIT_DELETE_MIGRATION_NAME)) {
          const autoPeriodMigration = await readFile(
            path.join(MIGRATION_DIR, VENDOR_FINANCE_AUTO_PERIOD_EDIT_DELETE_MIGRATION_NAME),
            "utf8",
          );
          const autoPeriodNormalized = autoPeriodMigration
            .replace(/\s+/g, " ")
            .replace(/\(\s+/g, "(")
            .replace(/\s+\)/g, ")")
            .toLowerCase();
          assert.ok(
            autoPeriodNormalized.includes(
              "revoke all on function public.vendor_finance__internal_next_period_code(date, uuid) from public, anon, authenticated, service_role;",
            ),
            "Internal next period code helper revokes all grants",
          );
          for (const sig of [
            "public.finance_create_accounting_period(uuid, uuid, text, text, date, date, uuid, text)",
            ...VENDOR_FINANCE_AUTO_PERIOD_EDIT_DELETE_RPC_SIGNATURES,
          ]) {
            assert.ok(
              autoPeriodNormalized.includes(
                `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
              ),
              `Auto-period RPC ${sig} revokes inherited grants`,
            );
            assert.ok(
              autoPeriodNormalized.includes(
                `grant execute on function ${sig.toLowerCase()} to service_role;`,
              ),
              `Auto-period RPC ${sig} grants EXECUTE only to service_role`,
            );
          }
          for (const fnName of [
            "finance_create_accounting_period",
            "finance_update_accounting_period",
            "finance_delete_accounting_period",
          ]) {
            const { rows: overloadRows } = await client.query(
              `select p.proname
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public'
                  and p.proname = $1`,
              [fnName],
            );
            assert.equal(
              overloadRows.length,
              1,
              `zero PGRST203 overloads allowed on public.${fnName}`,
            );
          }
        }

        if (names.includes(VENDOR_FINANCE_EXPLICIT_PERIOD_MIGRATION_NAME)) {
          const explicitPeriodMigration = await readFile(
            path.join(MIGRATION_DIR, VENDOR_FINANCE_EXPLICIT_PERIOD_MIGRATION_NAME),
            "utf8",
          );
          const explicitPeriodNormalized = explicitPeriodMigration
            .replace(/\s+/g, " ")
            .replace(/\(\s+/g, "(")
            .replace(/\s+\)/g, ")")
            .toLowerCase();
          assert.ok(
            explicitPeriodNormalized.includes(
              "revoke all on function public.vendor_finance__internal_assert_target_period_open(uuid, date) from public, anon, authenticated, service_role;",
            ),
            "Explicit period internal helper revokes all grants",
          );
          for (const sig of VENDOR_FINANCE_EXPLICIT_PERIOD_ADDED_RPC_SIGNATURES) {
            assert.ok(
              explicitPeriodNormalized.includes(
                `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
              ),
              `Explicit period RPC ${sig} revokes inherited grants`,
            );
            assert.ok(
              explicitPeriodNormalized.includes(
                `grant execute on function ${sig.toLowerCase()} to service_role;`,
              ),
              `Explicit period RPC ${sig} grants EXECUTE only to service_role`,
            );
          }
          for (const fnName of [
            "vendor_finance_record_entry",
            "vendor_finance_record_payment_with_offset",
            "vendor_finance_apply_shared_advance_offset",
            "vendor_finance_reverse_entry",
            "vendor_finance_list_vendor_entries",
            "vendor_finance_get_monthly_report",
            "vendor_finance_preview_entries_batch",
            "vendor_finance_record_entries_batch",
          ]) {
            const { rows: overloadRows } = await client.query(
              `select p.proname
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public'
                  and p.proname = $1`,
              [fnName],
            );
            assert.equal(
              overloadRows.length,
              1,
              `zero PGRST203 overloads allowed on public.${fnName}`,
            );
          }
        }

        if (names.includes(VENDOR_FINANCE_LIST_PERIOD_METRICS_MIGRATION_NAME)) {
          const periodMetricsMigration = await readFile(
            path.join(MIGRATION_DIR, VENDOR_FINANCE_LIST_PERIOD_METRICS_MIGRATION_NAME),
            "utf8",
          );
          const periodMetricsNormalized = periodMetricsMigration
            .replace(/\s+/g, " ")
            .replace(/\(\s+/g, "(")
            .replace(/\s+\)/g, ")")
            .toLowerCase();
          for (const sig of VENDOR_FINANCE_LIST_PERIOD_METRICS_ADDED_RPC_SIGNATURES) {
            assert.ok(
              periodMetricsNormalized.includes(
                `revoke all on function ${sig.toLowerCase()} from public, anon, authenticated, service_role;`,
              ),
              `Vendor list period metrics RPC ${sig} revokes inherited grants`,
            );
            assert.ok(
              periodMetricsNormalized.includes(
                `grant execute on function ${sig.toLowerCase()} to service_role;`,
              ),
              `Vendor list period metrics RPC ${sig} grants EXECUTE only to service_role`,
            );
          }
          for (const fnName of ["vendor_finance_list_vendors", "vendor_finance_export_vendors"]) {
            const { rows: overloadRows } = await client.query(
              `select p.proname
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public'
                  and p.proname = $1`,
              [fnName],
            );
            assert.equal(
              overloadRows.length,
              1,
              `zero PGRST203 overloads allowed on public.${fnName}`,
            );
          }
        }

        if (names.includes(VENDOR_FINANCE_ENTRIES_BATCH_MIGRATION_NAME)) {
          for (const spec of [
            {
              sig: "public.vendor_finance_preview_entries_batch(uuid, uuid, jsonb)",
              vol: "s",
            },
            {
              sig: "public.vendor_finance_record_entries_batch(uuid, uuid, jsonb, text, uuid, text)",
              vol: "v",
            },
          ]) {
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      p.provolatile::text as vol,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec,
                      exists (
                        select 1
                          from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
                         where a.grantee = 0 and a.privilege_type = 'EXECUTE'
                      ) as public_acl_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [spec.sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                vol: spec.vol,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
                public_acl_exec: false,
              },
              `${spec.sig} must enforce SECURITY DEFINER, search_path, BYPASSRLS owner, volatility=${spec.vol}, and service_role-only EXECUTE`,
            );
          }

          for (const fnName of [
            "vendor_finance_preview_entries_batch",
            "vendor_finance_record_entries_batch",
          ]) {
            const { rows: overloadRows } = await client.query(
              `select p.proname
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public'
                  and p.proname = $1`,
              [fnName],
            );
            assert.equal(
              overloadRows.length,
              1,
              `zero PGRST203 overloads allowed on public.${fnName}`,
            );
          }

          for (const role of ["anon", "authenticated"]) {
            await client.query(`set role ${role}`);
            try {
              await assert.rejects(
                client.query(
                  "select public.vendor_finance_preview_entries_batch($1::uuid, $2::uuid, '[]'::jsonb)",
                  ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"],
                ),
                (error) => error?.code === "42501",
                `${role} must be denied EXECUTE on vendor_finance_preview_entries_batch`,
              );
              await assert.rejects(
                client.query(
                  "select public.vendor_finance_record_entries_batch($1::uuid, $2::uuid, '[]'::jsonb, 'test', $3::uuid, $4)",
                  [
                    "00000000-0000-4000-8000-000000000001",
                    "00000000-0000-4000-8000-000000000002",
                    "00000000-0000-4000-8000-000000000003",
                    "0".repeat(64),
                  ],
                ),
                (error) => error?.code === "42501",
                `${role} must be denied EXECUTE on vendor_finance_record_entries_batch`,
              );
            } finally {
              await client.query("reset role");
            }
          }
        }

        // CRM V1 Foundation, Phase 2, Phase 3 & Phase 4 strict security boundary: FORCE-RLS 0-grant tables,
        // service_role-only public RPCs, and 0-grant crm__internal_* helpers.
        if (names.includes(CRM_V1_FOUNDATION_MIGRATION_NAME)) {
          const crmPhase2Applied = names.includes(CRM_V1_PHASE2_MIGRATION_NAME);
          const crmPhase3Applied = names.includes(CRM_V1_PHASE3_OMNICHANNEL_MIGRATION_NAME);
          const crmPhase4Applied = names.includes(CRM_V1_PHASE4_DISPATCH_MIGRATION_NAME);
          const crmOffboarding3SourcesApplied = names.includes(CRM_V1_OFFBOARDING_3_SOURCES_MIGRATION_NAME);
          const crmHotfix2Applied = names.includes(CRM_V1_HOTFIX2_MIGRATION_NAME);
          const crmHotfix3Applied = names.includes(CRM_V1_HOTFIX3_MIGRATION_NAME);
          const crmHotfix4Applied = names.includes(CRM_V1_HOTFIX4_MIGRATION_NAME);
          const crmUnifiedPoolApplied = names.includes(CRM_V1_UNIFIED_POOL_MIGRATION_NAME);
          const crmQldaHandoffApplied = names.includes(CRM_QLDA_HANDOFF_MIGRATION_NAME);
          const crmPendingIntakeMismatchApplied = names.includes(CRM_PENDING_INTAKE_MISMATCH_MIGRATION_NAME);
          const crmDisputeQldaAndResolverApplied = names.includes(CRM_DISPUTE_QLDA_AND_RESOLVER_MIGRATION_NAME);
          const crmOaFbAdsAttributionApplied = names.includes(CRM_OA_FB_ADS_ATTRIBUTION_MIGRATION_NAME);
          const crmPushNotificationsApplied = names.includes(CRM_PUSH_NOTIFICATIONS_MIGRATION_NAME);
          const crmVendorOffboardingPmHybridApplied = names.includes(
            CRM_VENDOR_OFFBOARDING_PM_HYBRID_MIGRATION_NAME,
          );
          const crmTelesaleAndPoolCleanupApplied = names.includes(
            CRM_TELESALE_AND_POOL_CLEANUP_MIGRATION_NAME,
          );
          const crmMultiFanpageBranchRoutingApplied = names.includes(
            CRM_MULTI_FANPAGE_BRANCH_ROUTING_MIGRATION_NAME,
          );
          const crmReturnedToWorkSyncAndAuditApplied = names.includes(
            CRM_RETURNED_TO_WORK_SYNC_AND_AUDIT_MIGRATION_NAME,
          );
          const crmBranchLeaderHardScopingApplied = names.includes(
            CRM_BRANCH_LEADER_HARD_SCOPING_MIGRATION_NAME,
          );
          const crmBranchOffboardingRecallApplied = names.includes(
            CRM_BRANCH_OFFBOARDING_RECALL_MIGRATION_NAME,
          );
          const crmTables = [
            "crm_policy_settings",
            "crm_policy_revisions",
            "crm_filter_presets",
            "crm_contacts",
            "crm_contact_phones",
            "crm_campaigns",
            "crm_care_cycles",
            "crm_lead_sources",
            "crm_contact_attempts",
            "crm_appointments",
            "crm_conversions",
            "crm_idempotency_ledger",
            ...(crmPhase2Applied ? ["crm_tags", "crm_care_cycle_tags"] : []),
            ...(crmPhase3Applied
              ? ["crm_channel_accounts", "crm_conversations", "crm_conversation_messages"]
              : []),
            ...(crmPhase4Applied
              ? ["crm_agent_dispatch_weights", "crm_assignment_events"]
              : []),
            ...(crmHotfix2Applied
              ? ["crm_attribution_disputes", "crm_notifications"]
              : []),
            ...(crmPushNotificationsApplied
              ? ["crm_inbox_read_watermarks"]
              : []),
            ...(crmBranchLeaderHardScopingApplied
              ? ["crm_branch_leader_scopes"]
              : []),
          ];
          const botReadOnlyCrmTables = new Set([
            "crm_care_cycles",
            "crm_channel_accounts",
            "crm_contacts",
            "crm_conversations",
            "crm_conversions",
            "crm_lead_sources",
          ]);
          const { rows: crmTableRows } = await client.query(
            `select c.relname,
                    c.relrowsecurity,
                    c.relforcerowsecurity,
                    (
                      select count(*)::integer
                        from pg_catalog.pg_policy pol
                       where pol.polrelid = c.oid
                         and not (
                           pol.polcmd = 'r'
                           and exists (
                             select 1
                               from pg_catalog.pg_roles br
                              where br.rolname = 'bot_reporting_owner'
                                and pol.polroles = array[br.oid]
                           )
                         )
                    ) as non_bot_policy_count,
                    (
                      select count(*)::integer
                        from pg_catalog.pg_policy pol
                        join pg_catalog.pg_roles br on br.rolname = 'bot_reporting_owner'
                       where pol.polrelid = c.oid
                         and pol.polcmd = 'r'
                         and pol.polroles = array[br.oid]
                    ) as bot_select_policy_count,
                    pg_catalog.has_table_privilege('public', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as pub_priv,
                    pg_catalog.has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as anon_priv,
                    pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as auth_priv,
                    pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as service_priv
               from pg_catalog.pg_class c
               join pg_catalog.pg_namespace n on n.oid = c.relnamespace
              where n.nspname = 'public'
                and c.relkind = 'r'
                and c.relname like 'crm\\_%' escape '\\'
              order by c.relname`,
          );
          assert.deepEqual(
            crmTableRows.map((r) => r.relname),
            [...crmTables].sort(),
            `exact ${crmTables.length} crm_* tables must exist in public schema`,
          );
          for (const row of crmTableRows) {
            assert.equal(row.relrowsecurity, true, `${row.relname} has RLS enabled`);
            assert.equal(row.relforcerowsecurity, true, `${row.relname} has FORCE RLS enabled`);
            assert.equal(row.non_bot_policy_count, 0, `${row.relname} has 0 API/client policies (default deny)`);
            assert.equal(
              row.bot_select_policy_count,
              names.includes(BOT_REPORTING_EXECUTIVE_SUITE_MIGRATION_NAME) && botReadOnlyCrmTables.has(row.relname) ? 1 : 0,
              `${row.relname} bot_reporting_owner SELECT policy count mismatch`,
            );
            assert.equal(row.pub_priv, false, `${row.relname} grants nothing to PUBLIC`);
            assert.equal(row.anon_priv, false, `${row.relname} grants nothing to anon`);
            assert.equal(row.auth_priv, false, `${row.relname} grants nothing to authenticated`);
            assert.equal(row.service_priv, false, `${row.relname} grants nothing directly to service_role`);
          }

          await client.query("set role service_role");
          try {
            for (const tbl of crmTables) {
              await assert.rejects(
                client.query(`select count(*) from public.${tbl}`),
                (error) => error?.code === "42501",
                `service_role cannot directly SELECT from public.${tbl}`,
              );
            }
          } finally {
            await client.query("reset role");
          }

          const crmStableRpcs = new Set([
            "public.crm_resolve_actor_access(uuid, uuid)",
            "public.crm_get_policy_and_presets_v1(uuid, uuid)",
            "public.crm_list_campaigns_v1(uuid, uuid, boolean, text)",
            "public.crm_get_today_workspace_v1(uuid, uuid)",
            "public.crm_list_care_cycles_v1(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer)",
            "public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)",
            "public.crm_list_reconcile_queue_v1(uuid, uuid, text, integer, integer)",
            "public.crm_list_offboarding_candidates_v1(uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer)",
            "public.crm_get_analytics_summary_v1(uuid, uuid, date, date, text, uuid, text)",
            ...(crmPhase2Applied
              ? [
                  "public.crm_list_tags_v1(uuid, uuid, boolean)",
                  "public.crm_list_care_cycles_v2(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text)",
                  "public.crm_check_phone_live_v1(uuid, uuid, text)",
                  "public.crm_get_reference_catalogs_v1(uuid, uuid)",
                ]
              : []),
            ...(crmPhase3Applied
              ? [
                  "public.crm_list_channel_accounts_v1(uuid, uuid, boolean)",
                  "public.crm_get_channel_credentials_internal_v1(uuid, text, text, integer)",
                  "public.crm_list_conversations_v1(uuid, uuid, text, text, uuid, boolean, text, integer, integer)",
                  "public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)",
                  "public.crm_list_quick_replies_v1(uuid, uuid, text)",
                ]
              : []),
            ...(crmPhase4Applied
              ? [
                  "public.crm_list_dispatch_weights_v1(uuid, uuid)",
                  "public.crm_peek_idempotency_v1(uuid, uuid, text, text)",
                ]
              : []),
            ...(crmOffboarding3SourcesApplied
              ? [
                  "public.crm_list_care_cycles_v3(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text)",
                  "public.crm_list_offboarding_candidates_v2(uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer, text)",
                ]
              : []),
            ...(crmHotfix2Applied
              ? [
                  "public.crm_list_offboarding_candidates_v3(uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer, text, boolean)",
                  "public.crm_list_notifications_v1(uuid, uuid, integer)",
                  "public.crm_lookup_entries_for_dispute_v1(uuid, uuid, text, uuid)",
                  "public.crm_list_attribution_disputes_v1(uuid, uuid, text, integer, integer)",
                ]
              : []),
            ...(crmUnifiedPoolApplied
              ? [
                  "public.crm_list_care_cycles_v4(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text, text, text, integer, boolean, boolean, text)",
                ]
              : []),
            ...(crmQldaHandoffApplied
              ? [
                  "public.crm_list_pm_pending_handoffs_v1(uuid, uuid, text)",
                ]
              : []),
            ...(crmPushNotificationsApplied
              ? [
                  "public.crm_inbox_resolve_push_targets_internal_v1(uuid, text, uuid)",
                ]
              : []),
            ...(crmMultiFanpageBranchRoutingApplied
              ? [
                  "public.crm_list_care_cycles_v5(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text, text, text, integer, boolean, boolean, text, uuid, uuid)",
                ]
              : []),
            ...(crmBranchLeaderHardScopingApplied
              ? [
                  "public.crm_list_branch_leader_scopes_v1(uuid, uuid)",
                ]
              : []),
          ]);

          const expectedCrmRpcs = [
            ...CRM_V1_FOUNDATION_RPC_SIGNATURES,
            ...(crmPhase2Applied ? CRM_V1_PHASE2_RPC_SIGNATURES : []),
            ...(crmPhase3Applied ? CRM_V1_PHASE3_OMNICHANNEL_RPC_SIGNATURES : []),
            ...(crmPhase4Applied ? CRM_V1_PHASE4_DISPATCH_ADDED_RPC_SIGNATURES : []),
            ...(crmOffboarding3SourcesApplied ? CRM_V1_OFFBOARDING_3_SOURCES_RPC_SIGNATURES : []),
            ...(crmHotfix2Applied ? CRM_V1_HOTFIX2_RPC_SIGNATURES : []),
            ...(crmUnifiedPoolApplied ? CRM_V1_UNIFIED_POOL_RPC_SIGNATURES : []),
            ...(crmQldaHandoffApplied ? CRM_QLDA_HANDOFF_RPC_SIGNATURES : []),
            ...(crmPendingIntakeMismatchApplied ? CRM_PENDING_INTAKE_MISMATCH_RPC_SIGNATURES : []),
            ...(crmDisputeQldaAndResolverApplied ? CRM_DISPUTE_QLDA_AND_RESOLVER_RPC_SIGNATURES : []),
            ...(crmPushNotificationsApplied ? CRM_PUSH_NOTIFICATIONS_CRM_RPC_SIGNATURES : []),
            ...(crmVendorOffboardingPmHybridApplied
              ? CRM_VENDOR_OFFBOARDING_PM_HYBRID_RPC_SIGNATURES
              : []),
            ...(crmTelesaleAndPoolCleanupApplied
              ? CRM_TELESALE_AND_POOL_CLEANUP_RPC_SIGNATURES
              : []),
            ...(crmMultiFanpageBranchRoutingApplied
              ? CRM_MULTI_FANPAGE_BRANCH_ROUTING_RPC_SIGNATURES
              : []),
            ...(crmReturnedToWorkSyncAndAuditApplied
              ? CRM_RETURNED_TO_WORK_SYNC_AND_AUDIT_RPC_SIGNATURES
              : []),
            ...(crmBranchLeaderHardScopingApplied
              ? CRM_BRANCH_LEADER_HARD_SCOPING_RPC_SIGNATURES
              : []),
            ...(crmBranchOffboardingRecallApplied
              ? CRM_BRANCH_OFFBOARDING_RECALL_RPC_SIGNATURES
              : []),
          ].filter(
            (sig) => !crmPhase4Applied || !CRM_V1_PHASE4_DISPATCH_RETIRED_RPC_SIGNATURES.includes(sig),
          );

          if (crmPhase4Applied) {
            for (const retiredSig of CRM_V1_PHASE4_DISPATCH_RETIRED_RPC_SIGNATURES) {
              const { rows: [retiredRow] } = await client.query(
                "select to_regprocedure($1)::text as reg",
                [retiredSig],
              );
              assert.equal(retiredRow.reg, null, `replaced CRM Phase 4 RPC must be absent (zero PGRST203 overload): ${retiredSig}`);
            }
          }

          const { rows: actualPublicCrmRpcs } = await client.query(
            `select p.oid::pg_catalog.regprocedure::text as sig
               from pg_catalog.pg_proc p
               join pg_catalog.pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public'
                and p.proname like 'crm\\_%' escape '\\'
                and p.proname not like 'crm\\_\\_internal\\_%' escape '\\'
              order by 1`,
          );
          assert.equal(
            actualPublicCrmRpcs.length,
            expectedCrmRpcs.length,
            `exact ${expectedCrmRpcs.length} public crm_* RPCs must exist`,
          );
          if (crmBranchOffboardingRecallApplied) {
            assert.equal(
              actualPublicCrmRpcs.length,
              73,
              "CRM Branch Offboarding Recall & Transfer must have exact 73 public crm_* RPCs",
            );
            for (const sig of CRM_BRANCH_OFFBOARDING_RECALL_RPC_SIGNATURES) {
              assert.ok(
                expectedCrmRpcs.includes(sig),
                `CRM Branch Offboarding Recall & Transfer RPC must remain in expected service_role-only set: ${sig}`,
              );
            }
          } else if (crmBranchLeaderHardScopingApplied) {
            assert.equal(
              actualPublicCrmRpcs.length,
              72,
              "CRM Branch Leader Hard Scoping must have exact 72 public crm_* RPCs",
            );
            for (const sig of CRM_BRANCH_LEADER_HARD_SCOPING_RPC_SIGNATURES) {
              assert.ok(
                expectedCrmRpcs.includes(sig),
                `CRM Branch Leader Hard Scoping RPC must remain in expected service_role-only set: ${sig}`,
              );
            }
          } else if (crmReturnedToWorkSyncAndAuditApplied) {
            assert.equal(
              actualPublicCrmRpcs.length,
              70,
              "CRM Returned-to-Work Sync & Audit must have exact 70 public crm_* RPCs",
            );
            for (const sig of CRM_RETURNED_TO_WORK_SYNC_AND_AUDIT_RPC_SIGNATURES) {
              assert.ok(
                expectedCrmRpcs.includes(sig),
                `CRM Returned-to-Work Sync & Audit RPC must remain in expected service_role-only set: ${sig}`,
              );
            }
          } else if (crmMultiFanpageBranchRoutingApplied) {
            assert.equal(
              actualPublicCrmRpcs.length,
              69,
              "CRM Multi-Fanpage Branch Routing must have exact 69 public crm_* RPCs",
            );
            for (const sig of CRM_MULTI_FANPAGE_BRANCH_ROUTING_RPC_SIGNATURES) {
              assert.ok(
                expectedCrmRpcs.includes(sig),
                `CRM Multi-Fanpage Branch Routing RPC must remain in expected service_role-only set: ${sig}`,
              );
            }
          } else if (crmTelesaleAndPoolCleanupApplied) {
            assert.equal(
              actualPublicCrmRpcs.length,
              67,
              "CRM Telesale & Rule-Based Pool Cleanup must have exact 67 public crm_* RPCs",
            );
            for (const sig of CRM_TELESALE_AND_POOL_CLEANUP_RPC_SIGNATURES) {
              assert.ok(
                expectedCrmRpcs.includes(sig),
                `CRM Telesale & Pool Cleanup RPC must remain in expected service_role-only set: ${sig}`,
              );
            }
          } else if (crmVendorOffboardingPmHybridApplied) {
            assert.equal(
              actualPublicCrmRpcs.length,
              64,
              "CRM Vendor Offboarding PM Hybrid Dispatch must have exact 64 public crm_* RPCs",
            );
            for (const sig of CRM_VENDOR_OFFBOARDING_PM_HYBRID_RPC_SIGNATURES) {
              assert.ok(
                expectedCrmRpcs.includes(sig),
                `CRM Vendor Offboarding PM Hybrid RPC must remain in expected service_role-only set: ${sig}`,
              );
            }
          } else if (crmPushNotificationsApplied) {
            assert.equal(
              actualPublicCrmRpcs.length,
              63,
              "CRM Push Notifications & Read Sync must have exact 63 public crm_* RPCs",
            );
            for (const sig of CRM_PUSH_NOTIFICATIONS_CRM_RPC_SIGNATURES) {
              assert.ok(
                expectedCrmRpcs.includes(sig),
                `CRM Push Notifications RPC must remain in expected service_role-only set: ${sig}`,
              );
            }
          } else if (crmDisputeQldaAndResolverApplied) {
            assert.equal(
              actualPublicCrmRpcs.length,
              61,
              "CRM Dispute QLDA & Delegated Resolver must have exact 61 public crm_* RPCs",
            );
            for (const sig of [
              ...CRM_DISPUTE_QLDA_AND_RESOLVER_RPC_SIGNATURES,
              ...CRM_DISPUTE_QLDA_AND_RESOLVER_REPLACED_RPC_SIGNATURES,
            ]) {
              assert.ok(
                expectedCrmRpcs.includes(sig),
                `CRM Dispute QLDA & Delegated Resolver RPC must remain in expected service_role-only set: ${sig}`,
              );
            }
          } else if (crmPendingIntakeMismatchApplied) {
            assert.equal(
              actualPublicCrmRpcs.length,
              59,
              "CRM Pending Intake Mismatch must have exact 59 public crm_* RPCs",
            );
            for (const sig of CRM_PENDING_INTAKE_MISMATCH_RPC_SIGNATURES) {
              assert.ok(
                expectedCrmRpcs.includes(sig),
                `CRM Pending Intake RPC must remain in expected service_role-only set: ${sig}`,
              );
            }
          } else if (crmQldaHandoffApplied) {
            assert.equal(
              actualPublicCrmRpcs.length,
              58,
              "CRM QLDA Handoff must have exact 58 public crm_* RPCs",
            );
            for (const sig of [
              ...CRM_QLDA_HANDOFF_RPC_SIGNATURES,
              ...CRM_QLDA_HANDOFF_REPLACED_RPC_SIGNATURES,
            ]) {
              assert.ok(
                expectedCrmRpcs.includes(sig),
                `CRM QLDA Handoff RPC must remain in expected service_role-only set: ${sig}`,
              );
            }
          } else if (crmUnifiedPoolApplied) {
            assert.equal(
              actualPublicCrmRpcs.length,
              56,
              "CRM V1 Unified Pool must have exact 56 public crm_* RPCs",
            );
            for (const sig of [
              ...CRM_V1_UNIFIED_POOL_RPC_SIGNATURES,
              ...CRM_V1_UNIFIED_POOL_REPLACED_RPC_SIGNATURES,
            ]) {
              assert.ok(
                expectedCrmRpcs.includes(sig),
                `CRM V1 Unified Pool RPC must remain in expected service_role-only set: ${sig}`,
              );
            }
          } else if (crmHotfix4Applied) {
            assert.equal(
              actualPublicCrmRpcs.length,
              53,
              "CRM V1 Hotfix 4 must preserve exact 53 public crm_* RPCs",
            );
            for (const sig of CRM_V1_HOTFIX4_REPLACED_RPC_SIGNATURES) {
              assert.ok(
                expectedCrmRpcs.includes(sig),
                `CRM V1 Hotfix 4 replaced RPC must remain in expected service_role-only set: ${sig}`,
              );
            }
          }
          const { rows: crmOverloads } = await client.query(
            `select p.proname
               from pg_catalog.pg_proc p
               join pg_catalog.pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public'
                and p.proname like 'crm\\_%' escape '\\'
              group by p.proname
             having count(*) > 1`,
          );
          assert.equal(
            crmOverloads.length,
            0,
            `zero PGRST203 overloads allowed on public.crm_* RPCs: ${crmOverloads.map((r) => r.proname).join(", ")}`,
          );
          if (crmHotfix3Applied) {
            const { rows: missingRecruiterCrmGrants } = await client.query(
              `select g.group_id::text
                 from public.authz_user_groups g
                 join public.organization_departments d
                   on d.department_id = g.department_id
                  and d.is_active = true
                where g.code = 'RECRUITER_OPERATIONS'
                  and g.active = true
                  and g.team_id is null
                  and g.is_system_admin = false
                  and not exists (
                    select 1
                      from public.authz_user_group_module_roles mr
                     where mr.group_id = g.group_id
                       and mr.module_code = 'crm'
                       and mr.role_code = 'CRM_AGENT'
                       and mr.ended_at is null
                  )`,
            );
            assert.equal(
              missingRecruiterCrmGrants.length,
              0,
              "active RECRUITER_OPERATIONS system group must hold active crm:CRM_AGENT grant",
            );
          }

          for (const sig of expectedCrmRpcs) {
            const expectedVol = crmStableRpcs.has(sig) ? "s" : "v";
            const { rows: [row] } = await client.query(
              `select p.prosecdef as secdef,
                      p.provolatile::text as vol,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec,
                      exists (
                        select 1
                          from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
                         where a.grantee = 0 and a.privilege_type = 'EXECUTE'
                      ) as public_acl_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = $1::pg_catalog.regprocedure`,
              [sig],
            );
            assert.deepEqual(
              row,
              {
                secdef: true,
                vol: expectedVol,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: true,
                public_acl_exec: false,
              },
              `${sig} must enforce SECURITY DEFINER, search_path, BYPASSRLS owner, volatility=${expectedVol}, and service_role-only EXECUTE`,
            );
          }

          const { rows: crmInternals } = await client.query(
            `select p.oid::pg_catalog.regprocedure::text as sig,
                    p.prosecdef as secdef,
                    p.proconfig,
                    pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                    pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                    pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                    pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec,
                    exists (
                      select 1
                        from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
                       where a.grantee = 0 and a.privilege_type = 'EXECUTE'
                    ) as public_acl_exec
               from pg_catalog.pg_proc p
               join pg_catalog.pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public'
                and p.proname like 'crm\\_\\_internal\\_%' escape '\\'
              order by 1`,
          );
          const minInternalCount = crmOaFbAdsAttributionApplied
            ? 28
            : crmQldaHandoffApplied
              ? 26
              : crmHotfix2Applied
                ? 23
                : crmPhase4Applied
                  ? 20
                  : crmPhase3Applied
                    ? 15
                    : crmPhase2Applied
                      ? 12
                      : 10;
          assert.ok(crmInternals.length >= minInternalCount, `expected >= ${minInternalCount} crm__internal_* functions, found ${crmInternals.length}`);
          const internalSet = new Set(crmInternals.map((r) => r.sig.replace(/^public\./, "").replace(/,\s*/g, ",")));
          if (crmPhase3Applied) {
            for (const expectedInternal of [
              "crm__internal_trg_conversation_messages_append_only()",
              "crm__internal_extract_first_vn_phone(text)",
              "crm__internal_redact_phones_in_text(text)",
            ]) {
              assert.ok(
                internalSet.has(expectedInternal),
                `CRM Phase 3 internal helper public.${expectedInternal} must exist with 0 execute grants`,
              );
            }
          }
          if (crmPhase4Applied) {
            for (const expectedInternal of [
              "crm__internal_user_can_operate_leads(uuid)",
              "crm__internal_pick_weighted_agent(uuid,uuid[],jsonb)",
              "crm__internal_resolve_offboarding_priority_recruiter(uuid)",
              "crm__internal_resolve_web_lead_priority_pm(text,uuid)",
              "crm__internal_trg_employment_status_offboarding()",
            ]) {
              assert.ok(
                internalSet.has(expectedInternal),
                `CRM Phase 4 internal helper public.${expectedInternal} must exist with 0 execute grants`,
              );
            }
          }
          if (crmHotfix2Applied) {
            for (const expectedInternal of [
              "crm__internal_is_bod_viewer_only(uuid)",
              "crm__internal_user_can_manage_crm(uuid)",
              "crm__internal_is_any_active_project_manager(uuid,date)",
              "crm__internal_sync_entry_conversion(uuid)",
            ]) {
              assert.ok(
                internalSet.has(expectedInternal),
                `CRM Hotfix 2 internal helper public.${expectedInternal} must exist with 0 execute grants`,
              );
            }
          }
          if (crmQldaHandoffApplied) {
            for (const expectedInternal of [
              "crm__internal_resolve_user_display_name(uuid)",
              "crm__internal_entry_latest_status(uuid)",
              "crm__internal_entry_eligible_for_cycle(uuid,uuid)",
              "crm__internal_sync_entry_conversion(uuid)",
            ]) {
              assert.ok(
                internalSet.has(expectedInternal),
                `CRM QLDA Handoff internal helper public.${expectedInternal} must exist with 0 execute grants`,
              );
            }
            const { rows: [canViewRow] } = await client.query(
              `select p.prosecdef as secdef,
                      ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as search_path_ok,
                      (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec,
                      exists (
                        select 1
                          from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
                         where a.grantee = 0 and a.privilege_type = 'EXECUTE'
                      ) as public_acl_exec
                 from pg_catalog.pg_proc p
                 join pg_catalog.pg_roles r on r.oid = p.proowner
                where p.oid = 'public.worker_identity__internal_can_view_profile(uuid, uuid, uuid)'::pg_catalog.regprocedure`,
            );
            assert.deepEqual(
              canViewRow,
              {
                secdef: true,
                search_path_ok: true,
                owner_bypassrls: true,
                pub_exec: false,
                anon_exec: false,
                auth_exec: false,
                svc_exec: false,
                public_acl_exec: false,
              },
              "worker_identity__internal_can_view_profile must keep SECURITY DEFINER, locked search_path, BYPASSRLS owner, and 0 EXECUTE grants",
            );
          }
          if (crmOaFbAdsAttributionApplied) {
            for (const expectedInternal of [
              "crm__internal_resolve_cycle_acquisition_channel(text,text,uuid,text,timestamp with time zone,timestamp with time zone)",
              "crm__internal_trg_conversion_ads_sync()",
            ]) {
              assert.ok(
                internalSet.has(expectedInternal),
                `CRM OA/FB Ads Attribution internal helper public.${expectedInternal} must exist with 0 execute grants`,
              );
            }
          }
          for (const row of crmInternals) {
            assert.equal(row.pub_exec, false, `${row.sig} denies PUBLIC EXECUTE`);
            assert.equal(row.anon_exec, false, `${row.sig} denies anon EXECUTE`);
            assert.equal(row.auth_exec, false, `${row.sig} denies authenticated EXECUTE`);
            assert.equal(row.svc_exec, false, `${row.sig} denies service_role EXECUTE`);
            assert.equal(row.public_acl_exec, false, `${row.sig} has zero grantee=0 EXECUTE`);
            if (row.secdef) {
              assert.ok(
                Array.isArray(row.proconfig) &&
                  (row.proconfig.includes("search_path=pg_catalog, public") ||
                    row.proconfig.includes("search_path=pg_catalog")),
                `${row.sig} SECURITY DEFINER internal helper must lock search_path`,
              );
            }
          }

          for (const role of ["anon", "authenticated"]) {
            await client.query(`set role ${role}`);
            try {
              await assert.rejects(
                client.query(
                  "select public.crm_resolve_actor_access($1::uuid, $2::uuid)",
                  ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"],
                ),
                (error) => error?.code === "42501",
                `${role} must be denied EXECUTE on crm_resolve_actor_access`,
              );
              if (crmPhase3Applied) {
                for (const sig of CRM_V1_PHASE3_OMNICHANNEL_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse phase3 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (crmPhase4Applied) {
                for (const sig of CRM_V1_PHASE4_DISPATCH_ADDED_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse phase4 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (crmOffboarding3SourcesApplied) {
                for (const sig of CRM_V1_OFFBOARDING_3_SOURCES_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse offboarding 3-sources RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (crmHotfix2Applied) {
                for (const sig of CRM_V1_HOTFIX2_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse hotfix2 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (crmHotfix3Applied) {
                for (const sig of CRM_V1_HOTFIX3_REPLACED_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse hotfix3 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (crmHotfix4Applied) {
                for (const sig of CRM_V1_HOTFIX4_REPLACED_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse hotfix4 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (crmUnifiedPoolApplied) {
                for (const sig of CRM_V1_UNIFIED_POOL_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse unified pool RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (crmQldaHandoffApplied) {
                for (const sig of [
                  ...CRM_QLDA_HANDOFF_RPC_SIGNATURES,
                  ...CRM_QLDA_HANDOFF_REPLACED_RPC_SIGNATURES,
                ]) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse qlda handoff RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (crmOaFbAdsAttributionApplied) {
                for (const sig of CRM_OA_FB_ADS_ATTRIBUTION_UPDATED_CRM_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse oa/fb ads attribution RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(PROJECT_HUB_360_MIGRATION_NAME)) {
                for (const sig of PROJECT_HUB_360_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse project hub RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(PROJECT_HUB_360_MEDIA_MIGRATION_NAME)) {
                for (const sig of PROJECT_HUB_360_MEDIA_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse project hub media RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(SECURITY_AUDIT_HARDENING_MIGRATION_NAME)) {
                for (const sig of SECURITY_AUDIT_HARDENING_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse security audit hardening RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(CRM_PUSH_NOTIFICATIONS_MIGRATION_NAME)) {
                for (const sig of CRM_PUSH_NOTIFICATIONS_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse push notifications RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(CRM_VENDOR_OFFBOARDING_PM_HYBRID_MIGRATION_NAME)) {
                for (const sig of CRM_VENDOR_OFFBOARDING_PM_HYBRID_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse vendor offboarding PM hybrid RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(CRM_TELESALE_AND_POOL_CLEANUP_MIGRATION_NAME)) {
                for (const sig of CRM_TELESALE_AND_POOL_CLEANUP_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse telesale & pool cleanup RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(APPROVAL_HUB_PHASE1_MIGRATION_NAME)) {
                for (const sig of APPROVAL_HUB_PHASE1_RPC_SIGNATURES.filter(
                  (s) =>
                    !names.includes(BRANCH_360_PHASE2_AND_3_MIGRATION_NAME) ||
                    !BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES.includes(s),
                )) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse approval hub phase 1 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(APPROVAL_HUB_PHASE2_MIGRATION_NAME)) {
                for (const sig of APPROVAL_HUB_PHASE2_RPC_SIGNATURES.filter(
                  (s) =>
                    !names.includes(BRANCH_360_PHASE2_AND_3_MIGRATION_NAME) ||
                    !BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES.includes(s),
                )) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse approval hub phase 2 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(WORKDAY_PAYROLL_PHASE3_MIGRATION_NAME)) {
                for (const sig of WORKDAY_PAYROLL_PHASE3_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse workday payroll phase 3 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(APPROVAL_WORKDAY_PHASE4A_MIGRATION_NAME)) {
                for (const sig of APPROVAL_WORKDAY_PHASE4A_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse approval workday phase 4a RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(APPROVAL_WORKDAY_PHASE5_MIGRATION_NAME)) {
                for (const sig of APPROVAL_WORKDAY_PHASE5_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse approval workday phase 5 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(WORKER_COMPLAINTS_AND_REFERRALS_MIGRATION_NAME)) {
                for (const sig of WORKER_COMPLAINTS_AND_REFERRALS_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse worker complaints & referrals RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(WORKER_COMPLAINTS_GOVERNANCE_V2_MIGRATION_NAME)) {
                for (const sig of WORKER_COMPLAINTS_GOVERNANCE_V2_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse worker complaints governance v2 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_MIGRATION_NAME)) {
                for (const sig of JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_ADDED_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 362 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(USER_PERSONAL_APPEARANCE_PREFERENCES_MIGRATION_NAME)) {
                for (const sig of USER_PERSONAL_APPEARANCE_PREFERENCES_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse user appearance RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(BRANCH_360_PHASE1_MIGRATION_NAME)) {
                for (const sig of BRANCH_360_PHASE1_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 366 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(BRANCH_360_PHASE2_AND_3_MIGRATION_NAME)) {
                for (const sig of BRANCH_360_PHASE2_AND_3_ADDED_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 367 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(BRANCH_360_PHASE4_AND_5_MIGRATION_NAME)) {
                for (const sig of BRANCH_360_PHASE4_AND_5_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 368 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(VENDOR_FINANCE_TAX_LEDGER_MIGRATION_NAME)) {
                for (const sig of [
                  ...VENDOR_FINANCE_TAX_LEDGER_ADDED_RPC_SIGNATURES,
                  ...VENDOR_FINANCE_TAX_LEDGER_INTERNAL_SIGNATURES,
                ]) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 373 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(WORKER_BORROWED_CCCD_MIGRATION_NAME)) {
                for (const sig of [
                  ...WORKER_BORROWED_CCCD_ADDED_RPC_SIGNATURES,
                  ...WORKER_BORROWED_CCCD_INTERNAL_SIGNATURES,
                ]) {
                  if (
                    names.includes(WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_MIGRATION_NAME) &&
                    WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_DIRECTORY_RETIRED_SIGNATURES.includes(sig)
                  ) {
                    continue;
                  }
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 374 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(APPROVAL_ADMIN_TEMPLATE_TOGGLE_AND_DELETE_VERSION_MIGRATION_NAME)) {
                for (const sig of APPROVAL_ADMIN_TEMPLATE_TOGGLE_AND_DELETE_VERSION_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 379 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(APPROVAL_CUSTOM_APPROVER_GROUPS_MIGRATION_NAME)) {
                for (const sig of APPROVAL_CUSTOM_APPROVER_GROUPS_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 380 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(CRM_MULTI_FANPAGE_BRANCH_ROUTING_MIGRATION_NAME)) {
                for (const sig of CRM_MULTI_FANPAGE_BRANCH_ROUTING_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 383 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(ASSETS_UX_UPGRADES_MIGRATION_NAME)) {
                for (const sig of ASSETS_UX_UPGRADES_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 386 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(WORKER_BANK_QR_MIGRATION_NAME)) {
                for (const sig of WORKER_BANK_QR_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 387 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(ADMIN_DELETE_EPISODE_MIGRATION_NAME)) {
                for (const sig of ADMIN_DELETE_EPISODE_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 388 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(SALARY_ADVANCE_ADMIN_BOD_EDIT_MIGRATION_NAME)) {
                for (const sig of SALARY_ADVANCE_ADMIN_BOD_EDIT_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 391 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(SALARY_ADVANCE_DISBURSING_ACCOUNTANTS_MIGRATION_NAME)) {
                for (const sig of SALARY_ADVANCE_DISBURSING_ACCOUNTANTS_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 392 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(SALARY_ADVANCE_DISBURSEMENT_BATCHES_MIGRATION_NAME)) {
                for (const sig of SALARY_ADVANCE_DISBURSEMENT_BATCHES_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 393 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(WORKER_PORTAL_SALARY_ADVANCES_MIGRATION_NAME)) {
                for (const sig of WORKER_PORTAL_SALARY_ADVANCES_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse worker portal salary advances RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(CRM_RETURNED_TO_WORK_SYNC_AND_AUDIT_MIGRATION_NAME)) {
                for (const sig of CRM_RETURNED_TO_WORK_SYNC_AND_AUDIT_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse crm returned-to-work audit RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(CRM_BRANCH_LEADER_HARD_SCOPING_MIGRATION_NAME)) {
                for (const sig of CRM_BRANCH_LEADER_HARD_SCOPING_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse crm branch leader scoping RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(CRM_BRANCH_OFFBOARDING_RECALL_MIGRATION_NAME)) {
                for (const sig of CRM_BRANCH_OFFBOARDING_RECALL_RPC_SIGNATURES) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse crm branch transfer RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_MIGRATION_NAME)) {
                for (const sig of [
                  ...PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_RPC_SIGNATURES,
                  ...PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_INTERNAL_SIGNATURES,
                ]) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 411 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_MIGRATION_NAME)) {
                for (const sig of [
                  ...PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_RPC_SIGNATURES,
                  ...PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_INTERNAL_SIGNATURES,
                ]) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 412 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(ACCOUNTING_KPI_QUANTITATIVE_ENGINE_MIGRATION_NAME)) {
                for (const sig of [
                  ...ACCOUNTING_KPI_QUANTITATIVE_ENGINE_RPC_SIGNATURES,
                  ...ACCOUNTING_KPI_QUANTITATIVE_ENGINE_INTERNAL_SIGNATURES,
                ]) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 413 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(WORKER_APP_NOTIFICATIONS_V2_MIGRATION_NAME)) {
                for (const sig of [
                  ...WORKER_APP_NOTIFICATIONS_V2_RPC_SIGNATURES,
                  ...WORKER_APP_NOTIFICATIONS_V2_INTERNAL_SIGNATURES,
                ]) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 418 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_MIGRATION_NAME)) {
                for (const sig of [
                  ...WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_RPC_SIGNATURES,
                  ...WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_DIRECTORY_ADDED_SIGNATURES,
                  ...WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_INTERNAL_SIGNATURES,
                ]) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 419 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_MIGRATION_NAME)) {
                for (const sig of [
                  ...UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_RPC_SIGNATURES,
                  ...UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_INTERNAL_SIGNATURES,
                ]) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 421 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_MIGRATION_NAME)) {
                for (const sig of [
                  ...WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_RPC_SIGNATURES,
                  ...WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_INTERNAL_SIGNATURES,
                ]) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 422 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(UNIFIED_PAYROLL_LEDGER_WAVE3_MIGRATION_NAME)) {
                for (const sig of [
                  ...UNIFIED_PAYROLL_LEDGER_WAVE3_RPC_SIGNATURES,
                  ...UNIFIED_PAYROLL_LEDGER_WAVE3_INTERNAL_SIGNATURES,
                ]) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 423 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(BCC_RECONCILIATION_WAVE4_MIGRATION_NAME)) {
                for (const sig of [
                  ...BCC_RECONCILIATION_WAVE4_RPC_SIGNATURES,
                  ...BCC_RECONCILIATION_WAVE4_INTERNAL_SIGNATURES,
                ]) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 424 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
              if (names.includes(WORKER_GUEST_SELF_REGISTRATION_MIGRATION_NAME)) {
                for (const sig of [
                  ...WORKER_GUEST_SELF_REGISTRATION_RPC_SIGNATURES,
                  ...WORKER_GUEST_SELF_REGISTRATION_INTERNAL_SIGNATURES,
                ]) {
                  const match = /^(public\.[^(]+)\((.*)\)$/.exec(sig);
                  assert.ok(match, `parse migration 425 RPC sig ${sig}`);
                  const argTypes = match[2] ? match[2].split(",").map((s) => s.trim()) : [];
                  const nullArgs = argTypes.map((t) => `null::${t}`).join(", ");
                  await assert.rejects(
                    client.query(`select ${match[1]}(${nullArgs})`),
                    (error) => error?.code === "42501",
                    `${role} must be denied EXECUTE on ${sig}`,
                  );
                }
              }
            } finally {
              await client.query("reset role");
            }
          }
        }

        await client.query("begin");
        try {
          await client.query("alter role s0_t1c_runner nobypassrls");
          await client.query(
            "alter function public.partner_account_preflight_conflicts_admin(uuid, uuid) owner to s0_t1c_runner",
          );
          await client.query("set local role service_role");
          await assert.rejects(
            client.query(
              "select public.partner_account_preflight_conflicts_admin('00000000-0000-4000-8000-000000000001'::uuid, '00000000-0000-4000-8000-000000000002'::uuid)",
            ),
            (error) => error?.code === "42501",
            "Partner preflight RPC must fail closed if owner lacks BYPASSRLS / actor fails",
          );
        } finally {
          await client.query("rollback");
        }
      }

      // Real PostgreSQL concurrency proof for duplicate CCCD self-withdraw under service_role:
      // two concurrent creators self-withdrawing the two episodes of a 2-row ON duplicate pair
      // must serialize without deadlock so exactly one withdraws and the survivor stays active.
      // (Skipped once ELIMINATE_DUPLICATE_CCCD_MIGRATION_NAME drops direct_entry_self_withdraw_duplicate_cccd.)
      if (!eliminateDuplicateCccdApplied) {
        const dupTeam = "00000000-0000-4000-8000-000000009911";
        const dupRec = "00000000-0000-4000-8000-000000009921";
        const c1Auth = "00000000-0000-4000-8000-000000009931";
        const c1App = "00000000-0000-4000-8000-000000009941";
        const c2Auth = "00000000-0000-4000-8000-000000009932";
        const c2App = "00000000-0000-4000-8000-000000009942";
        const e1 = "00000000-0000-4000-8000-000000009951";
        const e2 = "00000000-0000-4000-8000-000000009952";
        await client.query(
          "insert into public.teams (team_id, code, display_name) values ($1, 'DUP_RACE_TEAM', 'Dup Race Team')",
          [dupTeam],
        );
        await client.query(
          "insert into public.direct_entry_projects (project_id, display_name) values ('dup_race_proj', 'Dup Race Project')",
        );
        await client.query(
          "insert into public.recruiters (recruiter_id, display_name) values ($1, 'Dup Race Recruiter')",
          [dupRec],
        );
        await client.query(
          "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1, 'hrp', '2020-01-01', true)",
          [dupRec],
        );
        await client.query(
          "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1, $2, '2020-01-01', true)",
          [dupRec, dupTeam],
        );
        await client.query("insert into auth.users (id) values ($1), ($2)", [c1Auth, c2Auth]);
        await client.query(
          "insert into public.direct_entry_app_users (app_user_id, auth_subject, enabled, display_name) values ($1, $2, true, 'Creator One'), ($3, $4, true, 'Creator Two')",
          [c1App, c1Auth, c2App, c2Auth],
        );
        for (const [idx, creatorApp, entryId] of [[1, c1App, e1], [2, c2App, e2]]) {
          const candId = `00000000-0000-4000-8000-00000000996${idx}`;
          const subId = `00000000-0000-4000-8000-00000000997${idx}`;
          const reasonId = `00000000-0000-4000-8000-00000000998${idx}`;
          await client.query("begin");
          await client.query("insert into public.direct_entry_candidates (candidate_id) values ($1)", [candId]);
          await client.query(
            "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1, $2, 'DRAFT')",
            [subId, creatorApp],
          );
          await client.query(
            `insert into public.direct_entries (
               entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
               employee_code, worker_details, recruiter_id, team_id, provider_type, labor_type
             ) values ($1, $2, $3, $4, 'dup_race_proj', '2026-10-10', $5, $6::jsonb, $7, $8, 'hrp', 'TEMPORARY')`,
            [
              entryId, subId, candId, creatorApp, `hrp-2026-99990${idx}`,
              JSON.stringify({
                display_name: `Race Worker ${idx}`,
                date_of_birth: { state: "unknown" },
                national_id: { state: "provided", value: "088200009999" },
                address: { state: "unknown" },
                phone: { state: "unknown" },
              }),
              dupRec, dupTeam,
            ],
          );
          await client.query(
            "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1, $2, 'seed ON')",
            [reasonId, creatorApp],
          );
          await client.query(
            `insert into public.direct_entry_employment_status_events
               (entry_id, status, effective_date, version, actor_user_id, reason_id)
             values ($1, 'ON', '2026-10-10', 1, $2, $3)`,
            [entryId, creatorApp, reasonId],
          );
          await client.query("commit");
        }

        const conn1 = await connect(port, databaseName, "dup-race-1");
        const conn2 = await connect(port, databaseName, "dup-race-2");
        try {
          await conn1.query("set role service_role");
          await conn2.query("set role service_role");
          const settled = await Promise.allSettled([
            conn1.query(
              "select public.direct_entry_self_withdraw_duplicate_cccd($1::uuid, $2::uuid, $3::uuid, 1, 'race 1', 'idem-race-1')",
              [c1Auth, c1App, e1],
            ),
            conn2.query(
              "select public.direct_entry_self_withdraw_duplicate_cccd($1::uuid, $2::uuid, $3::uuid, 1, 'race 2', 'idem-race-2')",
              [c2Auth, c2App, e2],
            ),
          ]);
          const fulfilled = settled.filter((r) => r.status === "fulfilled");
          const rejected = settled.filter((r) => r.status === "rejected");
          assert.equal(fulfilled.length, 1, "exactly one concurrent self-withdraw succeeds on a 2-row duplicate pair");
          assert.equal(rejected.length, 1, "the second concurrent self-withdraw fails closed");
          assert.equal(rejected[0].reason?.code, "PT409");
          assert.match(String(rejected[0].reason?.message), /not an active duplicate/i);

          const { rows: survivors } = await client.query(
            "select count(*)::int as n from public.direct_entries where entry_id = any($1::uuid[]) and voided_at is null",
            [[e1, e2]],
          );
          assert.equal(survivors[0].n, 1, "exactly one active episode survives");
        } finally {
          await conn1.end().catch(() => {});
          await conn2.end().catch(() => {});
        }
      }

      // Trigger calls do not consult function EXECUTE ACL at row-update time.
      await client.query(
        "create table public.s0_t1c_updated_at_probe(updated_at timestamptz not null);"
          + " insert into public.s0_t1c_updated_at_probe values ('2000-01-01 UTC');"
          + " create trigger s0_t1c_updated_at_before_update before update on public.s0_t1c_updated_at_probe"
          + " for each row execute function public.set_updated_at();"
          + " grant select, update on public.s0_t1c_updated_at_probe to service_role;"
          + " create table public.s0_t1c_immutable_probe(id integer primary key);"
          + " insert into public.s0_t1c_immutable_probe values (1);"
          + " create trigger s0_t1c_immutable_before_update before update or delete on public.s0_t1c_immutable_probe"
          + " for each row execute function public.direct_entry_reject_immutable_change();"
          + " grant select, update, delete on public.s0_t1c_immutable_probe to service_role;",
      );
      await client.query("set role service_role");
      const { rows: updatedAtRows } = await client.query(
        "update public.s0_t1c_updated_at_probe set updated_at='2001-01-01 UTC' returning updated_at",
      );
      await client.query("reset role");
      assert.notEqual(new Date(updatedAtRows.at(-1).updated_at).toISOString(), "2001-01-01T00:00:00.000Z",
        "the existing updated_at trigger still fires without a direct service_role EXECUTE grant");
      await client.query("set role service_role");
      await assert.rejects(
        client.query("update public.s0_t1c_immutable_probe set id=1 where id=1"),
        (error) => error?.code === "55000" && error.message.includes("append-only"),
        "the immutable trigger still rejects a mutation without direct function EXECUTE",
      );
      await client.query("reset role");

      // Keep a lightweight static guard on the actor source boundary this ACL change relies on.
      const actorRepository = await readFile(path.join(ROOT, "src", "lib", "direct-entry", "actor-context-repository.ts"), "utf8");
      const actorAuth = await readFile(path.join(ROOT, "src", "lib", "auth", "direct-entry-v2.ts"), "utf8");
      const supabaseServer = await readFile(path.join(ROOT, "src", "lib", "supabase", "server.ts"), "utf8");
      assert.match(actorRepository, /createServiceSupabaseClient\(\)/);
      assert.match(actorRepository, /p_auth_subject:\s*authSubject/);
      assert.match(actorAuth, /input\.session\.auth_subject/);
      assert.match(supabaseServer, /SUPABASE_SECRET_KEY/);

      t.diagnostic(`Mini BI RPC ACL: source functions=${before.length}, SECURITY DEFINER=${sourceSecurityDefiner}, anon=${sourceAnon}, authenticated=${sourceAuthenticated}, PUBLIC=${sourcePublic}, service_role=${sourceService.length}; source service grants removed=${removedSourceService.length}, allowlist grants added=${allowlistMissingFromSource.length}; allowlisted service_role=${serviceOids.length}, client/PUBLIC EXECUTE=0`);
    } finally {
      await client?.query("reset role").catch(() => {});
      await client?.end().catch(() => {});
      await admin?.query("select pg_terminate_backend(pid) from pg_stat_activity where datname = $1", [databaseName]).catch(() => {});
      await admin?.query(`drop database if exists ${databaseName}`).catch(() => {});
      await admin?.end().catch(() => {});
      if (serverStarted) {
        const pgCtlPath = pgCtl;
        spawnSync(pgCtlPath, ["-D", dataDir, "-m", "fast", "-w", "stop"], {
          encoding: "utf8", windowsHide: true, stdio: "ignore",
        });
      }
      await rm(tempDir, { recursive: true, force: true });
    }
  });
