import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

import {
  assertValidWp1073dCatalogSnapshot,
  assertWp1073dVerifiedArchiveArtifacts,
  isWp1073dMigrationName,
  loadAndVerifyWp1073dArchiveManifest,
  normalizeWp1073dArchiveExpectation,
  verifyWp1073dArchiveInTransaction,
  verifyWp1073dRestoreSqlOnDisk,
  WP10_7_3D_LOCK_ORDER_SQL,
  WP10_7_3D_MIGRATION_PATTERN,
  WP10_7_3D_MIGRATION_SUFFIX,
} from "./wp10-7-3d-legacy-grants-archive.mjs";

export {
  assertValidWp1073dCatalogSnapshot,
  assertWp1073dVerifiedArchiveArtifacts,
  isWp1073dMigrationName,
  loadAndVerifyWp1073dArchiveManifest,
  verifyWp1073dArchiveInTransaction,
  WP10_7_3D_MIGRATION_PATTERN,
  WP10_7_3D_MIGRATION_SUFFIX,
};

export const S0_T1_C_MIGRATION_NAME =
  "20261020180000_s0_t1_c_rpc_acl_allowlist.sql";
export const S0_T1_C_PRE_PR92_CHECKSUM =
  "7382013e39521601ae1c08de22e7579dc289a8e113ea8c362f8be6ba66e3417f";
export const S0_T1_C_CURRENT_CHECKSUM =
  "f4caf15770299af1b4527350b2f137ff805d35b01960a62a2442a24a87681126";
export const R1_2_MIGRATION_NAME =
  "20261021100000_r1_2_worker_management_uat_fixes.sql";
export const R1_2_SERVICE_RPC_SIGNATURE =
  "public.direct_entry_list_workers(uuid, uuid, text, text, uuid, text, text, integer, text)";
export const F1_WORK_REPORTS_MIGRATION_NAME =
  "20261021160000_f1_work_reports_foundation.sql";
export const F1_WORK_REPORTS_ASSIGNMENT_OPTIONS_MIGRATION_NAME =
  "20261021180000_f1_work_reports_scoped_assignment_options.sql";
export const F1_WORK_REPORTS_ASSIGNMENT_OPTIONS_RPC_SIGNATURE =
  "public.work_report_list_assignment_options(uuid, uuid, uuid)";
export const F1_WORK_REPORTS_ASSIGNMENT_TRACKING_MIGRATION_NAME =
  "20261021200000_f1_work_reports_assignment_tracking.sql";
export const F1_WORK_REPORTS_ASSIGNMENT_TRACKING_RPC_SIGNATURE =
  "public.work_report_list_assignments(uuid, uuid, uuid)";
export const F1_5_WORK_REPORTS_ANALYTICS_MIGRATION_NAME =
  "20261021210000_f1_5_work_reports_analytics.sql";
export const F1_5_WORK_REPORTS_ANALYTICS_RPC_SIGNATURES = Object.freeze([
  "public.work_report_analytics_overview(uuid, uuid, uuid, uuid, date, date, uuid, uuid, text)",
  "public.work_report_analytics_breakdown(uuid, uuid, uuid, uuid, date, date, uuid, uuid, text, text, integer, integer)",
  "public.work_report_analytics_contributions(uuid, uuid, uuid, uuid, date, date, uuid, uuid, text, text, text, uuid, uuid, text, text, integer)",
  "public.work_report_reconcile_metric_projection(uuid, uuid, uuid)",
]);
export const F2_WORK_REPORTS_REVIEW_AND_DELEGATION_MIGRATION_NAME =
  "20261022000000_f2_work_reports_review_and_delegation.sql";
export const F2_WORK_REPORTS_REVIEW_AND_DELEGATION_RPC_SIGNATURES = Object.freeze([
  "public.work_report_create_delegation(uuid, uuid, text, uuid, uuid, text, uuid, timestamp with time zone, timestamp with time zone, text)",
  "public.work_report_decide_review(uuid, uuid, uuid, text, text, integer, text)",
  "public.work_report_get_review_submission(uuid, uuid, uuid)",
  "public.work_report_list_delegations(uuid, uuid)",
  "public.work_report_list_pending_reviews(uuid, uuid, uuid, text, integer)",
  "public.work_report_revoke_delegation(uuid, uuid, uuid, integer, text)",
]);
export const WF01_WORKFORCE_SNAPSHOT_MIGRATION_NAME =
  "20261022090000_wf01_workforce_snapshot_and_transitions.sql";
export const WF01_WORKFORCE_SNAPSHOT_RPC_SIGNATURE =
  "public.direct_entry_workforce_reporting_scoped(uuid, uuid, jsonb)";
export const PROJECT_TEAM_SCOPE_SEARCH_MIGRATION_NAME =
  "20261023100000_hf_project_team_scope_fuzzy_search.sql";
export const PROJECT_TEAM_SCOPE_SEARCH_RPC_SIGNATURE =
  "public.direct_entry_list_project_team_scopes_admin(uuid, uuid, text, uuid, boolean, integer, integer, text)";
export const WF02_WORKFORCE_BALANCE_WAITING_MIGRATION_NAME =
  "20261022110000_wf02_workforce_balance_and_waiting_metrics.sql";
export const WF03_WORKFORCE_TENURE_RETENTION_MIGRATION_NAME =
  "20261022130000_wf03_workforce_tenure_presence_and_retention.sql";
export const DUPLICATE_CCCD_SELF_SERVICE_MIGRATION_NAME =
  "20261023110000_hf_duplicate_cccd_self_service_actions.sql";
export const DUPLICATE_CCCD_SELF_SERVICE_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_duplicate_cccd_report(uuid, uuid, integer, integer, boolean)",
  "public.direct_entry_self_withdraw_duplicate_cccd(uuid, uuid, uuid, integer, text, text)",
]);
export const WORK_REPORTS_READER_CONTRACT_MIGRATION_NAME =
  "20261023120000_work_reports_reader_contract.sql";
export const WORK_REPORTS_READER_CONTRACT_RPC_SIGNATURES = Object.freeze([
  "public.work_report_list_readable_submissions(uuid, uuid, uuid, uuid, date, date, uuid, uuid, text, text, integer)",
]);
export const ATTENDANCE_WP1_MIGRATION_NAME =
  "20261023180000_attendance_wp1_checkin_sync.sql";
export const ATTENDANCE_WP1_RPC_SIGNATURES = Object.freeze([
  "public.attendance_lookup_checkin_idempotency(uuid, uuid, uuid, text)",
  "public.attendance_record_checkin(uuid, uuid, uuid, text, double precision, double precision, double precision, text, text, timestamp with time zone, text, timestamp with time zone, bigint, text, text, text, integer, text, timestamp with time zone)",
]);
export const OFFBOARDING_REPORT_MIGRATION_NAME =
  "20261024100000_offboarding_report.sql";
export const OFFBOARDING_REPORT_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_offboarding_report(uuid, uuid, integer, integer)",
  "public.direct_entry_offboarding_report_export(uuid, uuid)",
]);
export const ATTENDANCE_ADMIN_REPORT_MIGRATION_NAME =
  "20261023223000_attendance_admin_report_and_hq_location.sql";
export const ATTENDANCE_ADMIN_REPORT_RPC_SIGNATURES = Object.freeze([
  "public.attendance_admin_report(uuid, uuid, date, date, integer, integer, text)",
  "public.attendance_set_hq_location(uuid, uuid, double precision, double precision, integer, uuid, text)",
]);
export const ASYNC_DOCUMENTS_ATTENDANCE_PHOTO_MIGRATION_NAME =
  "20261024120000_hf_async_documents_and_attendance_photo_viewer.sql";
export const ASYNC_DOCUMENTS_ATTENDANCE_PHOTO_RPC_SIGNATURE =
  "public.attendance_admin_checkin_photo(uuid, uuid, uuid)";
export const HF_OFFBOARDING_SUPPRESSION_AND_ATTENDANCE_FILTER_MIGRATION_NAME =
  "20261024140000_hf_offboarding_suppression_and_attendance_employee_filter.sql";
export const HF_OFFBOARDING_SUPPRESSION_AND_ATTENDANCE_FILTER_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_offboarding_hide_snapshot(uuid, uuid, uuid, uuid, text, text)",
  "public.attendance_admin_report(uuid, uuid, date, date, integer, integer, text, uuid)",
]);
export const HF_OFFBOARDING_REPORT_QUERY_PERFORMANCE_MIGRATION_NAME =
  "20261102090000_hf_offboarding_report_query_performance.sql";
export const ATTENDANCE_SELF_HISTORY_MIGRATION_NAME =
  "20261025130000_attendance_self_history.sql";
export const ATTENDANCE_SELF_HISTORY_RPC_SIGNATURES = Object.freeze([
  "public.attendance_self_history(uuid, uuid, date, date, integer, integer)",
  "public.attendance_self_checkin_photo(uuid, uuid, uuid)",
]);
export const ORG_SHELL_01_DEPARTMENTS_MIGRATION_NAME =
  "20261025090000_org_shell_01_departments.sql";
export const ORG_SHELL_01_DEPARTMENTS_RPC_SIGNATURES = Object.freeze([
  "public.org_department_list_departments_admin(uuid, uuid)",
  "public.org_department_get_department_admin(uuid, uuid, uuid)",
  "public.org_department_list_accounting_memberships_admin(uuid, uuid, text, boolean, integer, integer)",
  "public.org_department_list_accounting_candidates_admin(uuid, uuid, text, integer, integer)",
  "public.org_department_assign_accounting_member(uuid, uuid, uuid, integer, date, text, uuid, text)",
  "public.org_department_end_accounting_member(uuid, uuid, uuid, integer, date, text, uuid, text)",
  "public.org_department_list_recruitment_teams_admin(uuid, uuid, text, boolean, integer, integer)",
]);
export const VFIN_01_BACKEND_MIGRATION_NAME =
  "20261025120000_vfin_01_vendor_finance_backend.sql";
export const VFIN_01_BACKEND_RPC_SIGNATURES = Object.freeze([
  "public.vendor_finance_get_actor_access(uuid, uuid)",
  "public.vendor_finance_list_vendors(uuid, uuid, text, text, text, integer, integer)",
  "public.vendor_finance_get_vendor(uuid, uuid, text)",
  "public.vendor_finance_list_vendor_entries(uuid, uuid, text, bigint, text, integer)",
  "public.vendor_finance_get_entry(uuid, uuid, uuid)",
  "public.vendor_finance_list_vendor_reconciliations(uuid, uuid, text, integer, integer)",
  "public.vendor_finance_record_entry(uuid, uuid, text, text, text, date, text, uuid, text)",
  "public.vendor_finance_reverse_entry(uuid, uuid, uuid, date, text, uuid, text)",
  "public.vendor_finance_preview_opening_batch(uuid, uuid, date, jsonb)",
  "public.vendor_finance_apply_opening_batch(uuid, uuid, date, jsonb, text, uuid, text)",
  "public.vendor_finance_create_reconciliation(uuid, uuid, text, date, text, text, uuid, text)",
  "public.vendor_finance_reserve_evidence(uuid, uuid, text, uuid, text, integer, text, integer, uuid, text)",
  "public.vendor_finance_complete_evidence(uuid, uuid, uuid, text, text)",
  "public.vendor_finance_get_evidence_download(uuid, uuid, uuid)",
  "public.vendor_finance_mark_evidence_cleaned(uuid, uuid, uuid)",
]);
export const HF_WORK_REPORTS_GROUPS_AND_ANALYTICS_OPTIONS_MIGRATION_NAME =
  "20261025150000_hf_work_reports_groups_and_analytics_options.sql";
export const HF_WORK_REPORTS_GROUPS_AND_ANALYTICS_OPTIONS_RPC_SIGNATURES = Object.freeze([
  "public.work_report_list_groups(uuid, uuid)",
  "public.work_report_create_group(uuid, uuid, text, text, uuid[], text)",
  "public.work_report_update_group(uuid, uuid, uuid, integer, text, text, uuid[], text)",
  "public.work_report_set_group_active(uuid, uuid, uuid, integer, boolean, text)",
  "public.work_report_create_group_assignment(uuid, uuid, uuid, uuid, text, boolean, integer, time without time zone, boolean, date, date, text)",
  "public.work_report_analytics_filter_options(uuid, uuid)",
]);
export const VFIN_02_PROJECT_LEDGERS_MIGRATION_NAME =
  "20261026090000_vfin_02_project_accountant_ledgers.sql";
export const HF_VFIN_02_IMPLICIT_VENDOR_PROJECT_MIGRATION_NAME =
  "20261026120000_hf_vfin_02_implicit_vendor_project_eligibility.sql";
export const VFIN_02_PROJECT_LEDGERS_RPC_SIGNATURES = Object.freeze([
  "public.vendor_finance_get_actor_access(uuid, uuid)",
  "public.vendor_finance_list_actor_context_options(uuid, uuid)",
  "public.vendor_finance_list_vendors(uuid, uuid, text, text, text, text, uuid, text, integer, integer)",
  "public.vendor_finance_get_vendor(uuid, uuid, text, text, uuid, text)",
  "public.vendor_finance_list_vendor_entries(uuid, uuid, text, bigint, text, integer, text, uuid, text, text)",
  "public.vendor_finance_get_entry(uuid, uuid, uuid)",
  "public.vendor_finance_list_vendor_reconciliations(uuid, uuid, text, integer, integer, text, uuid, text)",
  "public.vendor_finance_record_entry(uuid, uuid, text, text, text, text, date, text, uuid, text)",
  "public.vendor_finance_reverse_entry(uuid, uuid, uuid, date, text, uuid, text)",
  "public.vendor_finance_preview_opening_batch(uuid, uuid, text, date, jsonb)",
  "public.vendor_finance_apply_opening_batch(uuid, uuid, text, date, jsonb, text, uuid, text)",
  "public.vendor_finance_create_reconciliation(uuid, uuid, text, text, uuid, date, text, text, uuid, text)",
  "public.vendor_finance_get_monthly_report(uuid, uuid, text, text, uuid, text)",
  "public.vendor_finance_reserve_evidence(uuid, uuid, text, uuid, text, integer, text, integer, uuid, text)",
  "public.vendor_finance_complete_evidence(uuid, uuid, uuid, text, text)",
  "public.vendor_finance_get_evidence_download(uuid, uuid, uuid)",
  "public.vendor_finance_mark_evidence_cleaned(uuid, uuid, uuid)",
  "public.vendor_finance_list_project_accountants_admin(uuid, uuid, text, boolean, integer, integer)",
  "public.vendor_finance_assign_project_accountant_admin(uuid, uuid, text, uuid, integer, date, text, uuid, text)",
  "public.vendor_finance_end_project_accountant_admin(uuid, uuid, uuid, integer, date, text, uuid, text)",
  "public.vendor_finance_list_project_vendors_admin(uuid, uuid, text, text, boolean, integer, integer)",
  "public.vendor_finance_set_project_vendor_link_admin(uuid, uuid, text, text, boolean, integer, text, uuid, text)",
  "public.vendor_finance_list_global_roles_admin(uuid, uuid, text, boolean, integer, integer)",
  "public.vendor_finance_assign_global_role_admin(uuid, uuid, uuid, text, integer, date, text, uuid, text)",
  "public.vendor_finance_end_global_role_admin(uuid, uuid, uuid, integer, date, text, uuid, text)",
]);
export const HF_VFIN_02_IMPLICIT_VENDOR_PROJECT_RPC_SIGNATURES = Object.freeze(
  VFIN_02_PROJECT_LEDGERS_RPC_SIGNATURES.filter((signature) =>
    !signature.startsWith("public.vendor_finance_list_project_vendors_admin(") &&
    !signature.startsWith("public.vendor_finance_set_project_vendor_link_admin("),
  ),
);
export const CCCD_QR_ASYNC_STAGE1_MIGRATION_NAME =
  "20261026150000_cccd_qr_async_stage1.sql";
export const CCCD_QR_ASYNC_STAGE1_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_prepare_cccd_qr_extraction(uuid, uuid, uuid, uuid, text)",
  "public.direct_entry_complete_cccd_qr_extraction(uuid, uuid, uuid, uuid, text, text, text, jsonb, boolean, integer, text)",
  "public.direct_entry_get_cccd_qr_extractions(uuid, uuid, uuid, uuid)",
]);
export const PRE_WAVE2_CCCD_REVIEW_MIGRATION_NAME =
  "20261026180000_pre_wave2_cccd_reconciliation_and_review.sql";
export const PRE_WAVE2_CCCD_REVIEW_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_list_cccd_review_queue(uuid, uuid, text, integer, integer)",
  "public.direct_entry_resolve_cccd_review(uuid, uuid, uuid, integer, text, jsonb, text)",
]);
export const CCCD_REVIEW_MANUAL_RESOLUTION_MIGRATION_NAME =
  "20261026220000_hf_cccd_review_manual_resolution.sql";
export const CCCD_REVIEW_MANUAL_RESOLUTION_RPC_SIGNATURE =
  "public.direct_entry_apply_cccd_manual_resolution(uuid, uuid, uuid, integer, jsonb, text)";
export const WORK_REPORTS_ANDROID_SYNC_AND_UX_MIGRATION_NAME =
  "20261026230000_work_reports_android_sync_and_ux.sql";
export const WORK_REPORTS_ANDROID_SYNC_AND_UX_RPC_SIGNATURE =
  "public.work_report_get_assignment_detail(uuid, uuid, uuid)";
export const ADMIN_LINK_EXISTING_PERSONNEL_ACCOUNT_MIGRATION_NAME =
  "20261026233000_admin_link_existing_personnel_account.sql";
export const ADMIN_LINK_EXISTING_PERSONNEL_ACCOUNT_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_account_operation_recruiter_link_status(uuid, uuid, uuid[])",
  "public.direct_entry_account_operation_recruiter_link_candidates(uuid, uuid, uuid)",
  "public.direct_entry_account_operation_link_recruiter(uuid, uuid, uuid, integer, uuid, integer, text, text)",
]);
export const VFIN_03_CONTRACT_TYPE_LEDGERS_MIGRATION_NAME =
  "20261027090000_vfin_03_vendor_contract_type_ledgers.sql";
export const VFIN_03_CONTRACT_TYPE_LEDGERS_RPC_SIGNATURES = Object.freeze([
  "public.vendor_finance_get_actor_access(uuid, uuid)",
  "public.vendor_finance_list_actor_context_options(uuid, uuid)",
  "public.vendor_finance_list_vendors(uuid, uuid, text, text, text, text, uuid, text, text, integer, integer)",
  "public.vendor_finance_get_vendor(uuid, uuid, text, text, uuid, text, text)",
  "public.vendor_finance_list_vendor_entries(uuid, uuid, text, bigint, text, integer, text, uuid, text, text, text)",
  "public.vendor_finance_get_entry(uuid, uuid, uuid)",
  "public.vendor_finance_list_vendor_reconciliations(uuid, uuid, text, integer, integer, text, uuid, text, text)",
  "public.vendor_finance_record_entry(uuid, uuid, text, text, text, text, text, date, text, uuid, text)",
  "public.vendor_finance_reverse_entry(uuid, uuid, uuid, date, text, uuid, text)",
  "public.vendor_finance_preview_opening_batch(uuid, uuid, text, text, date, jsonb)",
  "public.vendor_finance_apply_opening_batch(uuid, uuid, text, text, date, jsonb, text, uuid, text)",
  "public.vendor_finance_create_reconciliation(uuid, uuid, text, text, uuid, text, date, text, text, uuid, text)",
  "public.vendor_finance_classify_unclassified_subledger(uuid, uuid, text, text, uuid, text, text, uuid, text)",
  "public.vendor_finance_get_monthly_report(uuid, uuid, text, text, uuid, text, text)",
  "public.vendor_finance_reserve_evidence(uuid, uuid, text, uuid, text, integer, text, integer, uuid, text)",
  "public.vendor_finance_complete_evidence(uuid, uuid, uuid, text, text)",
  "public.vendor_finance_get_evidence_download(uuid, uuid, uuid)",
  "public.vendor_finance_mark_evidence_cleaned(uuid, uuid, uuid)",
  "public.vendor_finance_list_project_accountants_admin(uuid, uuid, text, boolean, integer, integer)",
  "public.vendor_finance_assign_project_accountant_admin(uuid, uuid, text, uuid, integer, date, text, uuid, text)",
  "public.vendor_finance_end_project_accountant_admin(uuid, uuid, uuid, integer, date, text, uuid, text)",
  "public.vendor_finance_list_global_roles_admin(uuid, uuid, text, boolean, integer, integer)",
  "public.vendor_finance_assign_global_role_admin(uuid, uuid, uuid, text, integer, date, text, uuid, text)",
  "public.vendor_finance_end_global_role_admin(uuid, uuid, uuid, integer, date, text, uuid, text)",
]);
export const LEAVE_MANAGEMENT_WP1_MIGRATION_NAME =
  "20261027120000_leave_management_wp1_foundation.sql";
export const LEAVE_MANAGEMENT_WP1_RPC_SIGNATURES = Object.freeze([
  "public.leave_management_get_my_summary(uuid, uuid, integer)",
  "public.leave_management_create_request(uuid, uuid, jsonb, text, text, text)",
  "public.leave_management_withdraw_request(uuid, uuid, uuid, integer, text, text, text)",
  "public.leave_management_list_approval_inbox(uuid, uuid, text, integer, integer)",
  "public.leave_management_decide_request(uuid, uuid, uuid, text, integer, text, text, text)",
  "public.leave_management_get_admin_overview(uuid, uuid, text, integer, integer)",
  "public.leave_management_update_policy_admin(uuid, uuid, integer, integer, integer, text, text, text)",
  "public.leave_management_upsert_employee_profile_admin(uuid, uuid, uuid, boolean, text, text, date, date, date, integer, integer, text, text, text)",
  "public.leave_management_set_department_approver_admin(uuid, uuid, text, uuid, date, integer, text, text, text)",
  "public.leave_management_manage_module_grant_admin(uuid, uuid, text, uuid, text, integer, text, text, text)",
  "public.leave_management_preview_opening_batch(uuid, uuid, integer, jsonb)",
  "public.leave_management_apply_opening_batch(uuid, uuid, integer, jsonb, text, text, text)",
  "public.leave_management_monthly_report(uuid, uuid, text, text, text, integer, integer)",
]);
export const LEAVE_ADMIN_ACCOUNT_STATUS_FILTER_MIGRATION_NAME =
  "20261028130000_hf_leave_admin_account_status_filter.sql";
export const LEAVE_ADMIN_ACCOUNT_STATUS_FILTER_RPC_SIGNATURE =
  "public.leave_management_get_admin_overview(uuid, uuid, text, integer, integer, text)";
export const SALARY_ADVANCE_WP1_MIGRATION_NAME =
  "20261029120000_w2s2_salary_advance_wp1.sql";
export const SALARY_ADVANCE_WP1_RPC_SIGNATURES = Object.freeze([
  "public.salary_advance_get_actor_context(uuid, uuid)",
  "public.salary_advance_list_project_workers(uuid, uuid, text, text, text, integer)",
  "public.salary_advance_list_requests(uuid, uuid, text, text, text, text, text, text, integer)",
  "public.salary_advance_get_request_detail(uuid, uuid, uuid)",
  "public.salary_advance_create_request(uuid, uuid, text, uuid, text, text, text, text)",
  "public.salary_advance_post_message(uuid, uuid, uuid, integer, text, text, text)",
  "public.salary_advance_transition_request(uuid, uuid, uuid, text, integer, text, text, text)",
  "public.salary_advance_reserve_evidence(uuid, uuid, uuid, integer, text, integer, text, text, text, text)",
  "public.salary_advance_get_evidence_finalize_context(uuid, uuid, uuid, uuid, integer, text, text)",
  "public.salary_advance_finalize_evidence(uuid, uuid, uuid, uuid, integer, text, text)",
  "public.salary_advance_review_evidence(uuid, uuid, uuid, integer, integer, text, uuid, integer, text, text, text)",
  "public.salary_advance_get_evidence_preview_context(uuid, uuid, uuid, integer)",
  "public.salary_advance_get_worker_portrait_context(uuid, uuid, uuid, uuid)",
]);
export const HF_SALARY_ADVANCE_ACTOR_DISPLAY_NAME_MIGRATION_NAME =
  "20261029150000_hf_salary_advance_actor_display_name.sql";
export const HF_SALARY_ADVANCE_ACTOR_DISPLAY_NAME_RPC_SIGNATURE =
  "public.salary_advance_create_request(uuid, uuid, text, uuid, text, text, text, text, text)";
export const HF_SALARY_ADVANCE_VENDOR_EXCLUSION_AND_WORKER_HISTORY_MIGRATION_NAME =
  "20261030150000_hf_salary_advance_vendor_exclusion_and_worker_history.sql";
export const HF_SALARY_ADVANCE_VENDOR_EXCLUSION_AND_WORKER_HISTORY_RPC_SIGNATURE =
  "public.salary_advance_list_worker_history(uuid, uuid, uuid, text, text, text, text, text, integer)";
export const HF_SALARY_ADVANCE_PM_WORKER_HISTORY_MIGRATION_NAME =
  "20261030180000_hf_salary_advance_pm_worker_history.sql";
export const HF_SALARY_ADVANCE_PM_WORKER_HISTORY_RPC_SIGNATURE =
  "public.salary_advance_list_project_worker_history(uuid, uuid, text, uuid, text, text, text, text, text, integer)";
export const T1A_HOTFIX_WORKER_DETAIL_AND_SALARY_ADVANCE_ACCESS_MIGRATION_NAME =
  "20261108140000_t1a_hotfix_worker_detail_and_salary_advance_access.sql";
export const T1A_HOTFIX_SALARY_ADVANCE_ACTOR_ACCESS_RPC_SIGNATURE =
  "public.salary_advance_get_actor_access(uuid, uuid)";
export const HF_DUPLICATE_CCCD_RESIGNED_WITHDRAW_AND_WORKER_FILTERS_MIGRATION_NAME =
  "20261031100000_hf_duplicate_cccd_resigned_withdraw_and_worker_filters.sql";
export const HF_DUPLICATE_CCCD_RESIGNED_WITHDRAW_AND_WORKER_FILTERS_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_list_workers(uuid, uuid, text, text, uuid, text, text, integer, text, date, date, text)",
  "public.direct_entry_export_workers(uuid, uuid, text, text, uuid, text, text, text, date, date, text)",
]);
export const DASHBOARD_DETAILED_RECRUITMENT_MATRIX_CATALOG_MIGRATION_NAME =
  "20261031140000_dashboard_detailed_recruitment_matrix_catalog.sql";
export const DASHBOARD_DETAILED_RECRUITMENT_MATRIX_CATALOG_RPC_SIGNATURE =
  "public.direct_entry_reporting_detailed_matrix_catalog(uuid, uuid)";
export const WORKER_EDIT_HISTORY_ADMIN_MIGRATION_NAME =
  "20261031120000_worker_edit_history_admin.sql";
export const MISSING_DOCUMENT_WORKERS_REVIEW_RPC_SIGNATURE =
  "public.direct_entry_list_missing_document_workers(uuid, uuid, text, text, text, text, integer, integer)";
export const WORKER_EDIT_HISTORY_ADMIN_RPC_SIGNATURES = Object.freeze([
  "public.worker_edit_history_search(uuid, uuid, text, text, date, date, text, text, text, integer, text)",
  "public.worker_edit_history_get_revision(uuid, uuid, uuid, uuid)",
  MISSING_DOCUMENT_WORKERS_REVIEW_RPC_SIGNATURE,
]);
export const ATTENDANCE_MONTHLY_MATRIX_BRANCHES_PROJECT_COORDS_MIGRATION_NAME =
  "20261102120000_attendance_monthly_matrix_branches_and_project_coords.sql";
export const ATTENDANCE_MONTHLY_MATRIX_BRANCHES_PROJECT_COORDS_RPC_SIGNATURES = Object.freeze([
  "public.attendance_list_branches_admin(uuid, uuid, boolean)",
  "public.attendance_upsert_branch_admin(uuid, uuid, uuid, text, text, text, double precision, double precision, boolean, integer, uuid, text)",
  "public.attendance_assign_employee_branch_admin(uuid, uuid, uuid, uuid, date, integer, uuid, text)",
  "public.attendance_unassign_employee_branch_admin(uuid, uuid, uuid, date, integer, uuid, text)",
  "public.attendance_monthly_matrix_report(uuid, uuid, text, uuid, uuid, text, integer, integer)",
  "public.direct_entry_update_project_location(uuid, uuid, text, integer, text, numeric, numeric, integer, boolean, text, text)",
  "public.hrp_sync_catalog(uuid, uuid, uuid)",
]);
export const ATTENDANCE_SLOT_POLICY_AND_FOUR_SLOT_MATRIX_MIGRATION_NAME =
  "20261103100000_attendance_slot_policy_and_four_slot_matrix.sql";
export const ATTENDANCE_SLOT_POLICY_AND_FOUR_SLOT_MATRIX_RPC_SIGNATURES = Object.freeze([
  "public.attendance_get_slot_policies_admin(uuid, uuid)",
  "public.attendance_create_slot_policy_admin(uuid, uuid, date, text, integer, integer, text, integer, integer, text, integer, integer, text, integer, integer, integer, uuid, text)",
]);
export const ATTENDANCE_FLEXIBLE_SLOT_POLICY_MIGRATION_NAME =
  "20261103120000_attendance_flexible_slot_policy.sql";
export const ATTENDANCE_FLEXIBLE_SLOT_POLICY_RPC_SIGNATURES = Object.freeze([
  "public.attendance_create_slot_policy_admin(uuid, uuid, date, jsonb, integer, uuid, text)",
]);
export const ATTENDANCE_EXPLANATIONS_WAVE2_MIGRATION_NAME =
  "20261103150000_attendance_explanations_wave2.sql";
export const ATTENDANCE_EXPLANATIONS_WAVE2_RPC_SIGNATURES = Object.freeze([
  "public.attendance_get_my_explanations_overview(uuid, uuid, date, integer, integer)",
  "public.attendance_submit_explanation(uuid, uuid, date, text, text, text, text)",
  "public.attendance_list_explanation_approval_inbox(uuid, uuid, text, integer, integer)",
  "public.attendance_decide_explanation(uuid, uuid, uuid, text, integer, text, text, text)",
]);
export const ATTENDANCE_MULTI_SLOT_POLICY_PROFILES_MIGRATION_NAME =
  "20261104120000_attendance_multi_slot_policy_profiles.sql";
export const ATTENDANCE_MULTI_SLOT_POLICY_PROFILES_RPC_SIGNATURES = Object.freeze([
  "public.attendance_upsert_slot_policy_profile_admin(uuid, uuid, uuid, text, text, text, boolean, date, jsonb, integer, integer, uuid, text)",
  "public.attendance_assign_employee_slot_policy_admin(uuid, uuid, uuid, uuid, date, integer, uuid, text)",
  "public.attendance_unassign_employee_slot_policy_admin(uuid, uuid, uuid, date, integer, uuid, text)",
]);
export const WORKER_DIRECTORY_LABOR_TYPE_FILTER_MIGRATION_NAME =
  "20261106230000_worker_directory_labor_type_filter.sql";
export const WORKER_DIRECTORY_LABOR_TYPE_FILTER_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_list_workers(uuid, uuid, text, text, uuid, text, text, integer, text, date, date, text, text)",
  "public.direct_entry_export_workers(uuid, uuid, text, text, uuid, text, text, text, date, date, text, text)",
]);
export const VFIN_04_SHARED_VENDOR_ADVANCE_MIGRATION_NAME =
  "20261107120000_vfin_04_shared_vendor_advance.sql";
export const VFIN_04_SHARED_VENDOR_ADVANCE_NEW_RPC_SIGNATURES = Object.freeze([
  "public.vendor_finance_export_vendors(uuid, uuid, text, text, text, text, uuid, text, text)",
  "public.vendor_finance_list_shared_advance_movements(uuid, uuid, text, bigint, text, integer)",
  "public.vendor_finance_fund_shared_advance(uuid, uuid, text, text, date, text, uuid, text)",
  "public.vendor_finance_record_vendor_refund(uuid, uuid, text, text, date, text, uuid, text)",
  "public.vendor_finance_apply_shared_advance_offset(uuid, uuid, text, text, text, text, date, text, uuid, text)",
  "public.vendor_finance_reverse_shared_advance_movement(uuid, uuid, uuid, date, text, uuid, text)",
]);
export const VFIN_04_SHARED_VENDOR_ADVANCE_RPC_SIGNATURES = Object.freeze([
  ...VFIN_03_CONTRACT_TYPE_LEDGERS_RPC_SIGNATURES,
  ...VFIN_04_SHARED_VENDOR_ADVANCE_NEW_RPC_SIGNATURES,
]);
export const VFIN_05_COMBINED_PAYMENT_OFFSET_MIGRATION_NAME =
  "20261108090000_vfin_05_combined_payment_and_offset.sql";
export const VFIN_05_COMBINED_PAYMENT_OFFSET_NEW_RPC_SIGNATURES = Object.freeze([
  "public.vendor_finance_record_payment_with_offset(uuid, uuid, text, text, text, text, text, date, text, uuid, text)",
]);
export const VFIN_05_COMBINED_PAYMENT_OFFSET_RPC_SIGNATURES = Object.freeze([
  ...VFIN_04_SHARED_VENDOR_ADVANCE_RPC_SIGNATURES,
  ...VFIN_05_COMBINED_PAYMENT_OFFSET_NEW_RPC_SIGNATURES,
]);
export const RECRUITMENT_LOCATION_CATALOG_MIGRATION_NAME =
  "20261109200000_recruitment_location_catalog_foundation.sql";
export const RECRUITMENT_LOCATION_CATALOG_RPC_SIGNATURES = Object.freeze([
  "public.administrative_province_list_admin(uuid, uuid, text, boolean, integer, integer)",
  "public.administrative_province_create_admin(uuid, uuid, integer, text, text, text, text)",
  "public.administrative_province_update_admin(uuid, uuid, uuid, integer, text, text, text)",
  "public.administrative_province_set_active_admin(uuid, uuid, uuid, boolean, integer, text, text)",
  "public.industrial_park_list_admin(uuid, uuid, uuid, text, boolean, integer, integer)",
  "public.industrial_park_create_admin(uuid, uuid, integer, text, uuid, text, text, text)",
  "public.industrial_park_update_admin(uuid, uuid, uuid, integer, uuid, text, text, text)",
  "public.industrial_park_set_active_admin(uuid, uuid, uuid, boolean, integer, text, text)",
]);
export const RECRUITMENT_POSTS_MIGRATION_NAME =
  "20261110120000_recruitment_posts_foundation.sql";
export const RECRUITMENT_POSTS_RPC_SIGNATURES = Object.freeze([
  "public.recruitment_post_get_context(uuid, uuid)",
  "public.recruitment_post_list(uuid, uuid, text, uuid, uuid, text, date, date, text, text, integer)",
  "public.recruitment_post_get(uuid, uuid, uuid)",
  "public.recruitment_post_create(uuid, uuid, jsonb, text)",
  "public.recruitment_post_update(uuid, uuid, uuid, integer, jsonb, text)",
  "public.recruitment_post_withdraw(uuid, uuid, uuid, integer, text)",
]);
export const RECRUITMENT_POST_LIST_MINE_MIGRATION_NAME =
  "20261110150000_recruitment_post_list_mine.sql";
export const RECRUITMENT_POST_LIST_MINE_RPC_SIGNATURES = Object.freeze([
  "public.recruitment_post_list_mine(uuid, uuid, text, text, integer)",
]);
export const RECRUITMENT_POST_PUBLIC_FEED_V1_MIGRATION_NAME =
  "20261111190000_recruitment_post_public_feed_v1.sql";
export const RECRUITMENT_POST_PUBLIC_FEED_V1_RPC_SIGNATURES = Object.freeze([
  "public.recruitment_post_public_feed_v1()",
]);
export const RECRUITMENT_POST_LIST_WITH_FACETS_MIGRATION_NAME =
  "20261112150000_recruitment_post_list_with_facets.sql";
export const RECRUITMENT_POST_LIST_WITH_FACETS_RPC_SIGNATURES = Object.freeze([
  "public.recruitment_post_list_with_facets(uuid, uuid, text, uuid, uuid, text, date, date, text, text, integer)",
]);
export const WP2A_EFFECTIVE_ACCESS_SHADOW_MIGRATION_NAME =
  "20261113120000_wp2a_effective_access_candidate_shadow.sql";
export const WP2A_EFFECTIVE_ACCESS_SHADOW_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_authz_resolve_candidate_access(timestamp with time zone, uuid)",
  "public.direct_entry_authz_resolve_current_snapshot(timestamp with time zone, uuid)",
  "public.direct_entry_authz_compare_shadow_access(timestamp with time zone, uuid)",
]);
export const WP3B_PERSON_ACCOUNT_ORG_MIGRATION_NAME =
  "20261114090000_wp3b_person_account_org_foundation.sql";
export const WP3B_SUPERSEDED_ORG_RPC_SIGNATURES = Object.freeze([
  "public.org_department_list_departments_admin(uuid, uuid)",
  "public.org_department_get_department_admin(uuid, uuid, uuid)",
]);
export const WP3B_PERSON_ACCOUNT_ORG_RPC_SIGNATURES = Object.freeze([
  "public.org_department_list_departments_admin(uuid, uuid, boolean, timestamp with time zone)",
  "public.org_department_create_department_admin(uuid, uuid, text, text, text, uuid, text)",
  "public.org_department_get_department_admin(uuid, uuid, uuid, timestamp with time zone)",
  "public.org_department_update_department_admin(uuid, uuid, uuid, integer, text, boolean, text, uuid, text)",
  "public.org_department_list_person_memberships_admin(uuid, uuid, uuid, text, text, timestamp with time zone, integer, integer)",
  "public.org_department_assign_person_member_admin(uuid, uuid, uuid, uuid, integer, text, uuid, text)",
  "public.org_department_end_person_member_admin(uuid, uuid, uuid, uuid, integer, text, uuid, text)",
  "public.org_department_list_department_heads_admin(uuid, uuid, uuid, boolean, timestamp with time zone, integer, integer)",
  "public.org_department_designate_head_admin(uuid, uuid, uuid, uuid, integer, uuid, text, uuid, text)",
  "public.org_department_end_head_admin(uuid, uuid, uuid, integer, uuid, text, uuid, text)",
  "public.org_department_list_persons_admin(uuid, uuid, text, text, uuid, text, timestamp with time zone, integer, integer)",
  "public.org_department_get_person_admin(uuid, uuid, uuid, timestamp with time zone)",
  "public.org_department_create_person_admin(uuid, uuid, text, text, date, uuid, uuid, integer, uuid, text, uuid, text)",
  "public.org_department_update_person_admin(uuid, uuid, uuid, integer, text, text, date, text, text, uuid, text)",
  "public.org_department_transfer_person_member_admin(uuid, uuid, uuid, uuid, integer, uuid, text, uuid, text)",
  "public.org_department_set_account_type_admin(uuid, uuid, uuid, text, integer, text, uuid, text)",
  "public.org_department_link_account_person_admin(uuid, uuid, uuid, uuid, integer, integer, uuid, text, uuid, text)",
  "public.org_department_unlink_account_person_admin(uuid, uuid, uuid, integer, integer, uuid, text, uuid, text)",
]);
export const WP5B1_ROLE_EFFECTIVE_ACCESS_MIGRATION_NAME =
  "20261114150000_wp5b1_role_effective_access_foundation.sql";
export const WP5B1_ROLE_EFFECTIVE_ACCESS_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_authz_list_roles_admin(uuid, uuid)",
  "public.direct_entry_authz_list_accounts_summary_admin(uuid, uuid, text, text, text, integer, integer)",
  "public.direct_entry_authz_get_account_access_admin(uuid, uuid, uuid)",
  "public.direct_entry_authz_assign_global_role_admin(uuid, uuid, uuid, text, integer, text, uuid, text)",
  "public.direct_entry_authz_revoke_global_role_admin(uuid, uuid, uuid, uuid, integer, text, uuid, text)",
]);
export const WP7B_ATTENDANCE_ORG_SCOPE_MIGRATION_NAME =
  "20261119180000_wp7b_attendance_org_scope_and_leave_nav_probe.sql";
export const WP7B_ATTENDANCE_ORG_SCOPE_RPC_SIGNATURES = Object.freeze([
  "public.leave_management_get_actor_access(uuid, uuid)",
]);
export const WP8D_NAV_READONLY_MIGRATION_NAME =
  "20261120140000_wp8d_nav_readonly.sql";
export const WP8D_NAV_READONLY_RPC_SIGNATURES = Object.freeze([
  "public.work_report_has_active_obligations(uuid, uuid)",
]);
export const WP13_PR0_BACKEND_FILTERS_OPTIONAL_REASON_MIGRATION_NAME =
  "20261121100000_wp13_backend_filters_optional_reason.sql";
export const WP13_PR0_BACKEND_FILTERS_OPTIONAL_REASON_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_list_app_users_filtered_admin(uuid, uuid, text, text, integer, integer, text, text)",
  "public.direct_entry_list_personnel_filtered_admin(uuid, uuid, text, boolean, integer, integer, uuid)",
]);
export const PR28_UNIFIED_USER_DIRECTORY_READER_MIGRATION_NAME =
  "20261121140000_pr28_unified_user_directory_reader.sql";
export const PR28_UNIFIED_USER_DIRECTORY_READER_RPC_SIGNATURES = Object.freeze([
  "public.org_department_list_user_directory_admin(uuid, uuid, text, text, text, text, uuid, timestamp with time zone, integer, integer)",
  "public.org_department_get_user_directory_entry_admin(uuid, uuid, uuid, uuid, timestamp with time zone)",
]);
export const PR28_PERMISSION_GROUPS_FOUNDATION_MIGRATION_NAME =
  "20261121150000_pr28_permission_groups_foundation.sql";
export const PR28_PERMISSION_GROUPS_FOUNDATION_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_authz_list_groups_admin(uuid, uuid, uuid, boolean)",
  "public.direct_entry_authz_create_group_admin(uuid, uuid, text, text, text, uuid, uuid, text[], jsonb, text, uuid, text)",
  "public.direct_entry_authz_update_group_admin(uuid, uuid, uuid, integer, text, text, uuid, uuid, boolean, text[], jsonb, text, uuid, text)",
  "public.direct_entry_authz_assign_group_member_admin(uuid, uuid, uuid, uuid, integer, text, uuid, text)",
  "public.direct_entry_authz_remove_group_member_admin(uuid, uuid, uuid, uuid, integer, text, uuid, text)",
  "public.direct_entry_authz_get_account_groups_admin(uuid, uuid, uuid)",
]);
export const PR28_CLEANUP_MIGRATION_NAME =
  "20261121160000_pr28_retire_integrations_and_account_type_cleanup.sql";
export const PR28_CLEANUP_RETIRED_RPC_SIGNATURES = Object.freeze([
  "public.hrp_sync_catalog(uuid, uuid, uuid)",
  "public.org_department_set_account_type_admin(uuid, uuid, uuid, text, integer, text, uuid, text)",
  "public.direct_entry_authz_resolve_current_snapshot(timestamp with time zone, uuid)",
  "public.direct_entry_authz_resolve_candidate_access(timestamp with time zone, uuid)",
  "public.direct_entry_authz_compare_shadow_access(timestamp with time zone, uuid)",
  "public.direct_entry_authz_list_roles_admin(uuid, uuid)",
  "public.direct_entry_authz_list_accounts_summary_admin(uuid, uuid, text, text, text, integer, integer)",
  "public.direct_entry_authz_get_account_access_admin(uuid, uuid, uuid)",
  "public.direct_entry_authz_assign_global_role_admin(uuid, uuid, uuid, text, integer, text, uuid, text)",
  "public.direct_entry_authz_revoke_global_role_admin(uuid, uuid, uuid, uuid, integer, text, uuid, text)",
  "public.direct_entry_list_app_users_filtered_admin(uuid, uuid, text, text, integer, integer, text, text)",
  "public.leave_management_get_admin_overview(uuid, uuid, text, integer, integer)",
  "public.leave_management_manage_module_grant_admin(uuid, uuid, text, uuid, text, integer, text, text, text)",
  "public.leave_management_upsert_employee_profile_admin(uuid, uuid, uuid, boolean, text, text, date, date, date, integer, integer, text, text, text)",
  "public.vendor_finance_list_global_roles_admin(uuid, uuid, text, boolean, integer, integer)",
  "public.vendor_finance_assign_global_role_admin(uuid, uuid, uuid, text, integer, date, text, uuid, text)",
  "public.vendor_finance_end_global_role_admin(uuid, uuid, uuid, integer, date, text, uuid, text)",
]);
export const PR28_CLEANUP_ADDED_RPC_SIGNATURES = Object.freeze([
  "public.leave_management_upsert_employee_profile_admin(uuid, uuid, uuid, text, text, date, date, date, integer, integer, text, text, text)",
]);
export const HF_WORKER_EDIT_HISTORY_NAMES_AND_EMPLOYEE_CODE_MIGRATION_NAME =
  "20261126120000_hf_worker_edit_history_names_and_employee_code.sql";
export const HF_WORKER_EDIT_HISTORY_RETIRED_RPC_SIGNATURES = Object.freeze([
  "public.worker_edit_history_search(uuid, uuid, text, text, date, date, text, text, text, integer, text)",
]);
export const HF_WORKER_EDIT_HISTORY_ADDED_RPC_SIGNATURES = Object.freeze([
  "public.worker_edit_history_search(uuid, uuid, text, text, date, date, text, text, text, integer, text, text)",
]);
export const HF_BLOCK_MOVE_UNASSIGN_TEAM_LEADER_MIGRATION_NAME =
  "20261126130000_hf_block_move_unassign_active_team_leader.sql";
export const HF_BLOCK_MOVE_UNASSIGN_TEAM_LEADER_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_list_team_leaders_suspended(uuid, uuid, uuid, text, integer, integer)",
]);
export const VENDOR_REFERRER_ATTRIBUTION_MIGRATION_NAME =
  "20261128090000_vendor_referrer_attribution.sql";
export const RETIRE_VENDOR_REFERRER_FLOW_MIGRATION_NAME =
  "20261129010000_retire_vendor_referrer_flow.sql";
export const VENDOR_REFERRER_ATTRIBUTION_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_vendor_referrer_get_actor_access(uuid, uuid)",
  "public.direct_entry_vendor_referrer_list_candidates(uuid, uuid, text, integer)",
  "public.direct_entry_vendor_referrer_list_vendors(uuid, uuid, text, boolean, integer, integer)",
  "public.direct_entry_vendor_referrer_get_history(uuid, uuid, text)",
  "public.direct_entry_vendor_referrer_assign(uuid, uuid, text, uuid, date, uuid, text, text)",
  "public.direct_entry_vendor_referrer_revoke(uuid, uuid, text, date, uuid, text, text)",
  "public.direct_entry_vendor_referrer_monthly_report(uuid, uuid, text, uuid, text, text)",
]);
export const WP10_7_2B_MIGRATION_NAME =
  "20261126210000_wp10_7_2b_drop_leave_profile_unit_kind.sql";
export const WORK_REPORT_ASSIGNMENT_ACCESS_PROBE_MIGRATION_NAME =
  "20261127183000_hf_work_report_assignment_access_probe.sql";
export const WORK_REPORT_ASSIGNMENT_ACCESS_PROBE_RPC_SIGNATURE =
  "public.work_report_has_assignment_access(uuid, uuid)";
export const HR_BULLETINS_MIGRATION_NAME =
  "20261127060000_wp_hr_bulletins_foundation.sql";
export const COLLABORATORS_CATALOG_MIGRATION_NAME =
  "20261128140000_collaborators_catalog.sql";
export const COLLABORATORS_CATALOG_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_list_collaborators_admin(uuid, uuid, text, boolean, integer, integer)",
  "public.direct_entry_get_collaborator_admin(uuid, uuid, text)",
  "public.direct_entry_create_collaborator(uuid, uuid, integer, text, text, text, text)",
  "public.direct_entry_update_collaborator(uuid, uuid, text, integer, text, text, text)",
  "public.direct_entry_set_collaborator_active(uuid, uuid, text, boolean, integer, text, text)",
]);
export const PUBLIC_JOBS_PORTAL_MIGRATION_NAME =
  "20261128170000_public_jobs_portal.sql";
export const PUBLIC_JOBS_PORTAL_RPC_SIGNATURES = Object.freeze([
  "public.recruitment_post_public_portal_list_v1(jsonb)",
  "public.recruitment_post_public_portal_get_v1(text)",
]);
export const PUBLIC_JOB_APPLICATIONS_MIGRATION_NAME =
  "20261128220000_public_job_applications.sql";
export const PUBLIC_JOB_APPLICATIONS_RPC_SIGNATURES = Object.freeze([
  "public.recruitment_post_public_portal_apply_v1(text, text, text, text)",
  "public.recruitment_job_application_notifications_v1(uuid, uuid, integer)",
  "public.recruitment_job_application_list_v1(uuid, uuid, uuid, date, date, text, integer, integer)",
  "public.recruitment_job_application_open_v1(uuid, uuid, uuid)",
  "public.recruitment_job_application_export_v1(uuid, uuid, uuid, date, date, text)",
]);
export const PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_MIGRATION_NAME =
  "20261128190000_partner_accounts_and_vendor_portal.sql";
export const PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_ADDED_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_create_vendor(uuid, uuid, integer, text, text, date, text, text, text, text)",
  "public.direct_entry_update_vendor(uuid, uuid, text, integer, text, text, text, text, text)",
  "public.direct_entry_create_collaborator(uuid, uuid, integer, text, text, text, text, text, text)",
  "public.direct_entry_update_collaborator(uuid, uuid, text, integer, text, text, text, text, text)",
  "public.partner_account_preflight_conflicts_admin(uuid, uuid)",
  "public.partner_account_provision_begin(uuid, uuid, text, text, text, text)",
  "public.partner_account_provision_finalize(uuid, uuid, text, text, uuid, uuid, uuid, text, timestamp with time zone, text)",
  "public.partner_account_rotate_activation_admin(uuid, uuid, text, text, text, timestamp with time zone, text, text)",
  "public.partner_account_activate_begin(text, text, integer)",
  "public.partner_account_activate_finalize(uuid, uuid, text)",
  "public.partner_account_activate_release(uuid, uuid, text)",
  "public.partner_account_verify_session(uuid, uuid)",
  "public.partner_account_mark_password_changed(uuid, uuid)",
  "public.partner_portal_get_profile(uuid, uuid)",
  "public.partner_portal_update_profile(uuid, uuid, text, text, text, integer, text)",
  "public.partner_vendor_recruitment_summary(uuid, uuid, date, date, text, text)",
  "public.partner_vendor_list_workers(uuid, uuid, text, text, date, date, integer, integer)",
]);
export const PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_RETIRED_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_create_vendor(uuid, uuid, integer, text, text, date, text, text)",
  "public.direct_entry_update_vendor(uuid, uuid, text, integer, text, text, text)",
  "public.direct_entry_create_collaborator(uuid, uuid, integer, text, text, text, text)",
  "public.direct_entry_update_collaborator(uuid, uuid, text, integer, text, text, text)",
]);
export const PARTNER_VENDOR_FINANCE_PORTAL_MIGRATION_NAME =
  "20261130090000_partner_vendor_finance_portal.sql";
export const PARTNER_VENDOR_FINANCE_PORTAL_RPC_SIGNATURES = Object.freeze([
  "public.partner_vendor_finance_overview(uuid, uuid, text, text)",
  "public.partner_vendor_finance_list_transactions(uuid, uuid, text, text, text, text, integer, integer)",
  "public.partner_vendor_finance_monthly_report(uuid, uuid, text, text, text)",
]);
export const WORKER_ACCOUNT_PROVISIONING_AUTHZ_MIGRATION_NAME =
  "20261201110000_worker_account_provisioning_authz.sql";
export const WORKER_ACCOUNT_PROVISIONING_AUTHZ_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_authz_list_account_direct_capabilities_admin(uuid, uuid, uuid)",
  "public.direct_entry_authz_grant_direct_capability_admin(uuid, uuid, uuid, text, text, uuid, text)",
  "public.direct_entry_authz_revoke_direct_capability_admin(uuid, uuid, uuid, text, text, uuid, text)",
]);
export const WORKER_PORTAL_PHASE1_ACCOUNTS_AND_LINKS_MIGRATION_NAME =
  "20261201120000_worker_portal_phase1_accounts_and_links.sql";
export const WORKER_PORTAL_PHASE1_ACCOUNTS_AND_LINKS_RPC_SIGNATURES = Object.freeze([
  "public.worker_account_resolve_login_identifier(text)",
  "public.worker_account_verify_session(uuid, uuid)",
  "public.worker_account_mark_password_changed(uuid, uuid)",
  "public.worker_account_get_entry_status(uuid, uuid, uuid)",
  "public.worker_account_provision_begin(uuid, uuid, uuid, integer, text, text)",
  "public.worker_account_provision_finalize(uuid, uuid, uuid, uuid, uuid, uuid, text)",
  "public.worker_account_reconcile_entry_link(uuid, uuid, uuid, text, integer, boolean, uuid, text, text)",
  "public.worker_account_set_locked_admin(uuid, uuid, uuid, boolean, text, text)",
  "public.worker_account_password_reset_begin(uuid, uuid, uuid, text, text)",
  "public.worker_account_password_reset_finalize(uuid, uuid, uuid, uuid, uuid, text, text, text)",
  "public.worker_account_correct_cccd_admin(uuid, uuid, uuid, text, text, text)",
  "public.worker_portal_get_profile(uuid, uuid)",
  "public.worker_portal_list_episodes(uuid, uuid, integer, integer)",
  "public.worker_portal_get_episode_detail(uuid, uuid, uuid)",
]);
export const WORKER_ATTENDANCE_MIGRATION_NAME =
  "20261201170000_worker_attendance_dot2.sql";
export const WORKER_ATTENDANCE_RPC_SIGNATURES = Object.freeze([
  "public.worker_attendance_get_context(uuid, uuid, uuid, integer)",
  "public.worker_attendance_record_punch(uuid, uuid, uuid, uuid, text, uuid, uuid, text, double precision, double precision, double precision, timestamp with time zone, boolean, text, text, bigint, text, text, double precision, integer, integer, boolean, text, integer)",
  "public.worker_attendance_list_history(uuid, uuid, uuid, integer)",
  "public.worker_attendance_get_photo(uuid, uuid, uuid, uuid)",
  "public.worker_attendance_reconciliation_list(uuid, uuid, date, date, text, integer, integer, integer)",
]);
export const WORKER_DIRECTORY_ACCOUNT_ACTIONS_MIGRATION_NAME = "20261201150000_worker_directory_account_actions.sql";
export const WORKER_DIRECTORY_ACCOUNT_ACTIONS_RPC_SIGNATURE =
  "public.direct_entry_list_workers_with_account_state(uuid, uuid, text, text, uuid, text, text, integer, text, date, date, text, text)";
export const WORKER_PORTAL_QUICK_APPLY_CONTACT_MIGRATION_NAME =
  "20261201180000_worker_portal_quick_apply_contact.sql";
export const WORKER_PORTAL_QUICK_APPLY_CONTACT_RPC_SIGNATURE =
  "public.worker_portal_get_apply_contact(uuid, uuid)";
export const REPORTING_OVERVIEW_API_MIGRATION_NAME =
  "20261202160000_reporting_overview_api_rpc.sql";
export const REPORTING_OVERVIEW_API_RPC_SIGNATURE =
  "public.direct_entry_reporting_overview(uuid, uuid, date, date, text)";
export const FINANCE_V2_SCHEMA_MIGRATION_NAME =
  "20261203120000_finance_v2_schema_tax_periods_ctv.sql";
export const FINANCE_V2_RPCS_MIGRATION_NAME =
  "20261203120100_finance_v2_rpcs_ctv_periods_overdue.sql";
export const FINANCE_V2_RETIRED_RPC_SIGNATURES = Object.freeze([
  "public.vendor_finance_preview_opening_batch(uuid, uuid, text, text, date, jsonb)",
  "public.vendor_finance_apply_opening_batch(uuid, uuid, text, text, date, jsonb, text, uuid, text)",
  "public.direct_entry_create_vendor(uuid, uuid, integer, text, text, date, text, text, text, text)",
  "public.direct_entry_update_vendor(uuid, uuid, text, integer, text, text, text, text, text)",
  "public.direct_entry_create_collaborator(uuid, uuid, integer, text, text, text, text, text, text)",
  "public.direct_entry_update_collaborator(uuid, uuid, text, integer, text, text, text, text, text)",
  "public.vendor_finance_list_vendors(uuid, uuid, text, text, text, text, uuid, text, text, integer, integer)",
  "public.vendor_finance_export_vendors(uuid, uuid, text, text, text, text, uuid, text, text)",
  "public.vendor_finance_get_vendor(uuid, uuid, text, text, uuid, text, text)",
  "public.vendor_finance_list_vendor_entries(uuid, uuid, text, bigint, text, integer, text, uuid, text, text, text)",
  "public.vendor_finance_list_vendor_reconciliations(uuid, uuid, text, integer, integer, text, uuid, text, text)",
  "public.vendor_finance_list_shared_advance_movements(uuid, uuid, text, bigint, text, integer)",
  "public.vendor_finance_get_monthly_report(uuid, uuid, text, text, uuid, text, text)",
  "public.vendor_finance_record_entry(uuid, uuid, text, text, text, text, text, date, text, uuid, text)",
  "public.vendor_finance_record_payment_with_offset(uuid, uuid, text, text, text, text, text, date, text, uuid, text)",
  "public.vendor_finance_fund_shared_advance(uuid, uuid, text, text, date, text, uuid, text)",
  "public.vendor_finance_record_vendor_refund(uuid, uuid, text, text, date, text, uuid, text)",
  "public.vendor_finance_apply_shared_advance_offset(uuid, uuid, text, text, text, text, date, text, uuid, text)",
  "public.vendor_finance_create_reconciliation(uuid, uuid, text, text, uuid, text, date, text, text, uuid, text)",
  "public.vendor_finance_classify_unclassified_subledger(uuid, uuid, text, text, uuid, text, text, uuid, text)",
  "public.partner_vendor_finance_list_transactions(uuid, uuid, text, text, text, text, integer, integer)",
  "public.partner_vendor_finance_monthly_report(uuid, uuid, text, text, text)",
]);
export const FINANCE_V2_ADDED_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_create_vendor(uuid, uuid, integer, text, text, date, text, text, text, text, text)",
  "public.direct_entry_update_vendor(uuid, uuid, text, integer, text, text, text, text, text, text)",
  "public.direct_entry_create_collaborator(uuid, uuid, integer, text, text, text, text, text, text, text)",
  "public.direct_entry_update_collaborator(uuid, uuid, text, integer, text, text, text, text, text, text)",
  "public.finance_list_accounting_periods(uuid, uuid, text)",
  "public.finance_create_accounting_period(uuid, uuid, text, text, date, date, uuid, text)",
  "public.finance_close_accounting_period(uuid, uuid, uuid, integer, text, uuid, text)",
  "public.finance_reopen_accounting_period(uuid, uuid, uuid, integer, text, uuid, text)",
  "public.vendor_finance_list_vendors(uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean)",
  "public.vendor_finance_export_vendors(uuid, uuid, text, text, text, text, uuid, text, text, text, text, boolean)",
  "public.vendor_finance_get_vendor(uuid, uuid, text, text, uuid, text, text, text, text)",
  "public.vendor_finance_list_vendor_entries(uuid, uuid, text, bigint, text, integer, text, uuid, text, text, text, text, text, uuid, date, date, text)",
  "public.vendor_finance_list_vendor_reconciliations(uuid, uuid, text, integer, integer, text, uuid, text, text, text, text)",
  "public.vendor_finance_list_shared_advance_movements(uuid, uuid, text, bigint, text, integer, text, text)",
  "public.vendor_finance_get_monthly_report(uuid, uuid, text, text, uuid, text, text, text, text, text, uuid, date, date, text)",
  "public.vendor_finance_record_entry(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, date, text)",
  "public.vendor_finance_record_payment_with_offset(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, text)",
  "public.vendor_finance_fund_shared_advance(uuid, uuid, text, text, date, text, uuid, text, text, text)",
  "public.vendor_finance_record_vendor_refund(uuid, uuid, text, text, date, text, uuid, text, text, text)",
  "public.vendor_finance_apply_shared_advance_offset(uuid, uuid, text, text, text, text, date, text, uuid, text, text, text, text)",
  "public.vendor_finance_create_reconciliation(uuid, uuid, text, text, uuid, text, date, text, text, uuid, text, text, text)",
  "public.vendor_finance_classify_unclassified_subledger(uuid, uuid, text, text, uuid, text, text, uuid, text, text, text)",
  "public.partner_vendor_finance_list_transactions(uuid, uuid, text, text, text, text, integer, integer, uuid, date, date, text)",
  "public.partner_vendor_finance_monthly_report(uuid, uuid, text, text, text, uuid, date, date)",
]);
export const FINANCE_V2_UAT_FIX_MIGRATION_NAME =
  "20261203210000_finance_v2_has_entries_and_tax_rpc.sql";
export const FINANCE_V2_UAT_FIX_RETIRED_RPC_SIGNATURES = Object.freeze([
  "public.vendor_finance_export_vendors(uuid, uuid, text, text, text, text, uuid, text, text, text, text, boolean)",
]);
export const FINANCE_V2_UAT_FIX_ADDED_RPC_SIGNATURES = Object.freeze([
  "public.vendor_finance_export_vendors(uuid, uuid, text, text, text, text, uuid, text, text, text, text, boolean, text)",
  "public.vendor_finance_update_partner_tax_type(uuid, uuid, text, text, text, text, uuid, text)",
]);

export const WORKER_ATTENDANCE_RECONCILIATION_REPORT_MIGRATION_NAME =
  "20261203150000_worker_attendance_reconciliation_report.sql";
export const WORKER_ATTENDANCE_RECONCILIATION_REPORT_RPC_SIGNATURES = Object.freeze([
  "public.worker_attendance_has_reconciliation_access(uuid, uuid)",
  "public.worker_attendance_reconciliation_list_v2(uuid, uuid, date, date, text, text, text, integer, integer, integer)",
]);
export const WORKER_ATTENDANCE_MID_SHIFT_TRANSFER_MIGRATION_NAME =
  "20261203160000_worker_attendance_mid_shift_transfer.sql";
export const WORKER_ATTENDANCE_MID_SHIFT_TRANSFER_RPC_SIGNATURES = Object.freeze([
  "public.worker_attendance_reconciliation_export(uuid, uuid, date, date, text, text, text, integer, integer)",
]);
export const WORKER_IDENTITY_R3_ROOT_ACCOUNT_MIGRATION_NAME =
  "20261207100000_worker_identity_uat_hotfix_r3_root_account_and_merge.sql";
export const WORKER_IDENTITY_R3_ROOT_ACCOUNT_RPC_SIGNATURES = Object.freeze([
  "public.worker_account_backfill_worker_id_links(boolean)",
  "public.worker_account_get_profile_status(uuid, uuid, uuid)",
  "public.worker_account_provision_profile_begin(uuid, uuid, uuid, integer, text, text)",
  "public.worker_account_provision_profile_finalize(uuid, uuid, uuid, uuid, uuid, uuid, text)",
]);
export const HRP_TECH_FIXES_SESSION_PM_FILTER_MIGRATION_NAME =
  "20261208090000_hrp_tech_fixes_session_revoke_pm_and_workforce_filter.sql";
export const HRP_TECH_FIXES_SESSION_PM_FILTER_RPC_SIGNATURE =
  "public.direct_entry_verify_internal_session(uuid, uuid)";
export const ELIMINATE_DUPLICATE_CCCD_MIGRATION_NAME =
  "20261210083000_eliminate_duplicate_cccd_and_retire_withdraw.sql";
export const ELIMINATE_DUPLICATE_CCCD_RETIRED_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_duplicate_cccd_report(uuid, uuid, integer, integer)",
  "public.direct_entry_duplicate_cccd_report(uuid, uuid, integer, integer, boolean)",
  "public.direct_entry_self_withdraw_duplicate_cccd(uuid, uuid, uuid, integer, text, text)",
  "public.direct_entry_submission_duplicate_cccd_preflight(uuid, uuid, uuid)",
]);
export const CRM_V1_FOUNDATION_MIGRATION_NAME =
  "20261209150000_crm_v1_foundation.sql";
export const CRM_V1_FOUNDATION_RPC_SIGNATURES = Object.freeze([
  "public.crm_resolve_actor_access(uuid, uuid)",
  "public.crm_get_policy_and_presets_v1(uuid, uuid)",
  "public.crm_update_policy_settings_v1(uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text)",
  "public.crm_upsert_filter_preset_v1(uuid, uuid, uuid, integer, text, text, jsonb, text)",
  "public.crm_delete_filter_preset_v1(uuid, uuid, uuid, integer, text)",
  "public.crm_list_campaigns_v1(uuid, uuid, boolean, text)",
  "public.crm_upsert_campaign_v1(uuid, uuid, uuid, integer, text, text, text, text, uuid, uuid, boolean, text)",
  "public.crm_create_manual_lead_v1(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, text, integer, text, boolean, boolean, text)",
  "public.crm_ingest_external_lead_v1(text, text, text, text, text, text, uuid, uuid, text, text, integer, text, text, jsonb)",
  "public.crm_get_today_workspace_v1(uuid, uuid)",
  "public.crm_list_care_cycles_v1(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer)",
  "public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)",
  "public.crm_assign_or_claim_cycles_v1(uuid, uuid, text, uuid[], uuid, integer, text, text)",
  "public.crm_record_contact_attempt_v1(uuid, uuid, uuid, integer, text, text, text, boolean, text, timestamp with time zone, text, text, text, boolean, text, text)",
  "public.crm_upsert_appointment_v1(uuid, uuid, uuid, uuid, integer, text, text, timestamp with time zone, text, uuid, text, text, text)",
  "public.crm_link_tier1_worker_conversion_v1(uuid, uuid, uuid, uuid, text, text, text)",
  "public.crm_list_reconcile_queue_v1(uuid, uuid, text, integer, integer)",
  "public.crm_resolve_reconcile_conversion_v1(uuid, uuid, uuid, integer, text, text, uuid, text)",
  "public.crm_list_offboarding_candidates_v1(uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer)",
  "public.crm_enqueue_offboarding_candidates_v1(uuid, uuid, uuid[], boolean, text, uuid, uuid, text)",
  "public.crm_get_analytics_summary_v1(uuid, uuid, date, date, text, uuid, text)",
]);
export const CRM_V1_PHASE2_MIGRATION_NAME =
  "20261209180000_crm_v1_phase2_tags_masking_and_helpers.sql";
export const CRM_V1_PHASE2_RPC_SIGNATURES = Object.freeze([
  "public.crm_list_tags_v1(uuid, uuid, boolean)",
  "public.crm_upsert_tag_v1(uuid, uuid, uuid, integer, text, text, text, text, integer, boolean, text)",
  "public.crm_set_care_cycle_tags_v1(uuid, uuid, uuid[], uuid[], text, text)",
  "public.crm_list_care_cycles_v2(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text)",
  "public.crm_check_phone_live_v1(uuid, uuid, text)",
  "public.crm_convert_tier1_by_cccd_v1(uuid, uuid, uuid, text, text, date, text, text, text, text, text, text)",
  "public.crm_get_reference_catalogs_v1(uuid, uuid)",
]);
export const CRM_V1_PHASE3_OMNICHANNEL_MIGRATION_NAME =
  "20261210120000_crm_v1_phase3_omnichannel_inbox.sql";
export const CRM_V1_PHASE3_OMNICHANNEL_RPC_SIGNATURES = Object.freeze([
  "public.crm_list_channel_accounts_v1(uuid, uuid, boolean)",
  "public.crm_upsert_channel_account_v1(uuid, uuid, uuid, integer, text, text, text, text, text, text, text, timestamp with time zone, timestamp with time zone, text, text, boolean, text)",
  "public.crm_get_channel_credentials_internal_v1(uuid, text, text, integer)",
  "public.crm_update_channel_token_refresh_v1(uuid, text, text, timestamp with time zone, timestamp with time zone, text)",
  "public.crm_ingest_webhook_event_v1(text, text, text, text, text, text, text, jsonb, text, text, text, text, text, timestamp with time zone)",
  "public.crm_list_conversations_v1(uuid, uuid, text, text, uuid, boolean, text, integer, integer)",
  "public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)",
  "public.crm_assign_or_claim_conversation_v1(uuid, uuid, text, uuid, uuid, text, text)",
  "public.crm_record_outbound_message_v1(uuid, uuid, uuid, uuid, uuid, uuid, text, text, text, text, jsonb, text, text, text)",
  "public.crm_attach_phone_to_social_contact_v1(uuid, uuid, uuid, text, boolean, text)",
  "public.crm_list_quick_replies_v1(uuid, uuid, text)",
]);
export const CRM_V1_PHASE4_DISPATCH_MIGRATION_NAME =
  "20261210160000_crm_v1_phase4_priority_reclaim_and_weighted_dispatch.sql";
export const CRM_V1_PHASE4_DISPATCH_RETIRED_RPC_SIGNATURES = Object.freeze([
  "public.crm_update_policy_settings_v1(uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text)",
]);
export const CRM_V1_PHASE4_DISPATCH_ADDED_RPC_SIGNATURES = Object.freeze([
  "public.crm_update_policy_settings_v1(uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text, boolean, integer, boolean, integer, boolean)",
  "public.crm_list_dispatch_weights_v1(uuid, uuid)",
  "public.crm_upsert_dispatch_weight_v1(uuid, uuid, uuid, numeric, boolean, integer, text, integer, text)",
  "public.crm_reclaim_expired_priority_cycles_internal_v1(integer)",
  "public.crm_peek_idempotency_v1(uuid, uuid, text, text)",
]);
export const CRM_V1_OFFBOARDING_3_SOURCES_MIGRATION_NAME =
  "20261210190000_crm_v1_offboarding_3_sources_and_vendor_pool.sql";
export const CRM_V1_OFFBOARDING_3_SOURCES_RPC_SIGNATURES = Object.freeze([
  "public.crm_assign_or_claim_cycles_v2(uuid, uuid, text, uuid[], uuid, integer, text, text, text)",
  "public.crm_list_care_cycles_v3(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text)",
  "public.crm_list_offboarding_candidates_v2(uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer, text)",
]);
export const CRM_V1_HOTFIX2_MIGRATION_NAME =
  "20261210213000_crm_v1_hotfix2_retire_joining_pm_alerts_and_disputes.sql";
export const CRM_V1_HOTFIX2_RPC_SIGNATURES = Object.freeze([
  "public.crm_list_offboarding_candidates_v3(uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer, text, boolean)",
  "public.crm_list_notifications_v1(uuid, uuid, integer)",
  "public.crm_mark_notifications_read_v1(uuid, uuid, uuid[], boolean)",
  "public.crm_lookup_entries_for_dispute_v1(uuid, uuid, text, uuid)",
  "public.crm_create_attribution_dispute_v1(uuid, uuid, uuid, text, uuid, text)",
  "public.crm_list_attribution_disputes_v1(uuid, uuid, text, integer, integer)",
  "public.crm_resolve_attribution_dispute_v1(uuid, uuid, uuid, integer, text, text, text)",
]);
export const CRM_V1_HOTFIX3_MIGRATION_NAME =
  "20261210230000_crm_v1_hotfix3_recruiter_crm_grant_and_reengagement_manage_only.sql";
export const CRM_V1_HOTFIX3_REPLACED_RPC_SIGNATURES = Object.freeze([
  "public.crm_list_offboarding_candidates_v3(uuid, uuid, integer, integer, text[], text, uuid, text, integer, integer, text, boolean)",
  "public.crm_enqueue_offboarding_candidates_v1(uuid, uuid, uuid[], boolean, text, uuid, uuid, text)",
]);
export const CRM_V1_HOTFIX4_MIGRATION_NAME =
  "20261210234500_crm_v1_hotfix4_vendor_pool_manager_only.sql";
export const CRM_V1_HOTFIX4_REPLACED_RPC_SIGNATURES = Object.freeze([
  "public.crm_list_care_cycles_v3(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text)",
  "public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)",
  "public.crm_get_today_workspace_v1(uuid, uuid)",
  "public.crm_assign_or_claim_cycles_v2(uuid, uuid, text, uuid[], uuid, integer, text, text, text)",
  "public.crm_list_conversations_v1(uuid, uuid, text, text, uuid, boolean, text, integer, integer)",
  "public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)",
  "public.crm_assign_or_claim_conversation_v1(uuid, uuid, text, uuid, uuid, text, text)",
]);
export const CRM_V1_UNIFIED_POOL_MIGRATION_NAME =
  "20261211010000_crm_v1_unified_pool_stop_care_and_management_streamline.sql";
export const CRM_V1_UNIFIED_POOL_RPC_SIGNATURES = Object.freeze([
  "public.crm_manage_stop_care_v1(uuid, uuid, text, uuid[], text, text, text)",
  "public.crm_list_care_cycles_v4(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text, text, text, integer, boolean, boolean, text)",
  "public.crm_assign_or_claim_cycles_v3(uuid, uuid, text, uuid[], uuid, integer, text, text, text, text, text, text, uuid, integer, boolean, text)",
]);
export const CRM_V1_UNIFIED_POOL_REPLACED_RPC_SIGNATURES = Object.freeze([
  "public.crm_resolve_actor_access(uuid, uuid)",
  "public.crm_update_policy_settings_v1(uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text, boolean, integer, boolean, integer, boolean)",
  "public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)",
  "public.crm_get_today_workspace_v1(uuid, uuid)",
  "public.crm_list_conversations_v1(uuid, uuid, text, text, uuid, boolean, text, integer, integer)",
  "public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)",
  "public.crm_assign_or_claim_conversation_v1(uuid, uuid, text, uuid, uuid, text, text)",
  "public.crm_record_contact_attempt_v1(uuid, uuid, uuid, integer, text, text, text, boolean, text, timestamp with time zone, text, text, text, boolean, text, text)",
  "public.crm_list_care_cycles_v3(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text)",
  "public.crm_list_care_cycles_v2(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text)",
  "public.crm_list_care_cycles_v1(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer)",
  "public.crm_assign_or_claim_cycles_v2(uuid, uuid, text, uuid[], uuid, integer, text, text, text)",
  "public.crm_assign_or_claim_cycles_v1(uuid, uuid, text, uuid[], uuid, integer, text, text)",
  "public.crm_reclaim_expired_priority_cycles_internal_v1(integer)",
]);
export const BI_UNIVERSAL_HOME_MIGRATION_NAME =
  "20261211090000_bi_universal_home_summary_v1.sql";
export const BI_UNIVERSAL_HOME_RPC_SIGNATURES = Object.freeze([
  "public.bi_home_get_summary_v1(uuid, uuid)",
]);
export const VENDOR_FINANCE_ENTRIES_BATCH_MIGRATION_NAME =
  "20261212003000_vendor_finance_entries_batch_import.sql";
export const VENDOR_FINANCE_ENTRIES_BATCH_RPC_SIGNATURES = Object.freeze([
  "public.vendor_finance_preview_entries_batch(uuid, uuid, jsonb)",
  "public.vendor_finance_record_entries_batch(uuid, uuid, jsonb, text, uuid, text)",
]);
export const VENDOR_FINANCE_EXPLICIT_PERIOD_MIGRATION_NAME =
  "20261212020000_vendor_finance_explicit_period_and_tx_date.sql";
export const VENDOR_FINANCE_EXPLICIT_PERIOD_RETIRED_RPC_SIGNATURES = Object.freeze([
  "public.vendor_finance_record_entry(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, date, text)",
  "public.vendor_finance_record_payment_with_offset(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, text)",
  "public.vendor_finance_apply_shared_advance_offset(uuid, uuid, text, text, text, text, date, text, uuid, text, text, text, text)",
]);
export const VENDOR_FINANCE_EXPLICIT_PERIOD_ADDED_RPC_SIGNATURES = Object.freeze([
  "public.vendor_finance_record_entry(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, date, text, uuid)",
  "public.vendor_finance_record_payment_with_offset(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, text, uuid)",
  "public.vendor_finance_apply_shared_advance_offset(uuid, uuid, text, text, text, text, date, text, uuid, text, text, text, text, uuid)",
]);
export const VENDOR_FINANCE_AUTO_PERIOD_EDIT_DELETE_MIGRATION_NAME =
  "20261212050000_vendor_finance_auto_period_code_edit_delete.sql";
export const VENDOR_FINANCE_AUTO_PERIOD_EDIT_DELETE_RPC_SIGNATURES = Object.freeze([
  "public.finance_update_accounting_period(uuid, uuid, uuid, integer, text, date, date, text, uuid, text)",
  "public.finance_delete_accounting_period(uuid, uuid, uuid, integer, text, uuid, text)",
]);
export const VENDOR_FINANCE_LIST_PERIOD_METRICS_MIGRATION_NAME =
  "20261215093000_vendor_finance_list_period_metrics.sql";
export const VENDOR_FINANCE_LIST_PERIOD_METRICS_RETIRED_RPC_SIGNATURES = Object.freeze([
  "public.vendor_finance_list_vendors(uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean)",
  "public.vendor_finance_export_vendors(uuid, uuid, text, text, text, text, uuid, text, text, text, text, boolean, text)",
]);
export const VENDOR_FINANCE_LIST_PERIOD_METRICS_ADDED_RPC_SIGNATURES = Object.freeze([
  "public.vendor_finance_list_vendors(uuid, uuid, text, text, text, text, uuid, text, text, integer, integer, text, text, text, boolean, text, uuid, text, date, date)",
  "public.vendor_finance_export_vendors(uuid, uuid, text, text, text, text, uuid, text, text, text, text, boolean, text, text, uuid, text, date, date)",
]);
export const CRM_QLDA_HANDOFF_MIGRATION_NAME =
  "20261211120000_crm_qlda_handoff_retire_scheduled_and_cleanups.sql";
export const CRM_QLDA_HANDOFF_RPC_SIGNATURES = Object.freeze([
  "public.crm_list_pm_pending_handoffs_v1(uuid, uuid, text)",
  "public.crm_reject_pm_handoff_v1(uuid, uuid, uuid, text, text)",
]);
export const CRM_QLDA_HANDOFF_REPLACED_RPC_SIGNATURES = Object.freeze([
  "public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)",
  "public.crm_get_conversation_thread_v1(uuid, uuid, uuid, uuid, uuid, integer)",
  "public.crm_upsert_appointment_v1(uuid, uuid, uuid, uuid, integer, text, text, timestamp with time zone, text, uuid, text, text, text)",
  "public.crm_link_tier1_worker_conversion_v1(uuid, uuid, uuid, uuid, text, text, text)",
  "public.crm_convert_tier1_by_cccd_v1(uuid, uuid, uuid, text, text, date, text, text, text, text, text, text)",
]);
export const CRM_PENDING_INTAKE_MISMATCH_MIGRATION_NAME =
  "20261211150000_crm_pending_intake_column_mismatch_review_and_home_handoffs.sql";
export const CRM_PENDING_INTAKE_MISMATCH_RPC_SIGNATURES = Object.freeze([
  "public.crm_acknowledge_intake_mismatch_v1(uuid, uuid, uuid, text, text)",
]);
export const CRM_PENDING_INTAKE_MISMATCH_REPLACED_RPC_SIGNATURES = Object.freeze([
  "public.crm_get_care_cycle_detail_v1(uuid, uuid, uuid)",
  "public.crm_link_tier1_worker_conversion_v1(uuid, uuid, uuid, uuid, text, text, text)",
  "public.crm_list_pm_pending_handoffs_v1(uuid, uuid, text)",
  "public.crm_list_care_cycles_v4(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text, text, text, integer, boolean, boolean, text)",
  "public.crm_get_analytics_summary_v1(uuid, uuid, date, date, text, uuid, text)",
  "public.crm_resolve_attribution_dispute_v1(uuid, uuid, uuid, integer, text, text, text)",
  "public.crm_resolve_reconcile_conversion_v1(uuid, uuid, uuid, integer, text, text, uuid, text)",
  "public.crm_upsert_tag_v1(uuid, uuid, uuid, integer, text, text, text, text, integer, boolean, text)",
  "public.bi_home_get_summary_v1(uuid, uuid)",
]);
export const CRM_DISPUTE_QLDA_AND_RESOLVER_MIGRATION_NAME =
  "20261211184500_crm_dispute_qlda_notify_recheck_and_delegated_resolver.sql";
export const CRM_DISPUTE_QLDA_AND_RESOLVER_RPC_SIGNATURES = Object.freeze([
  "public.crm_recheck_cycle_dispute_status_v1(uuid, uuid, uuid, text)",
  "public.crm_respond_qlda_attribution_dispute_v1(uuid, uuid, uuid, text, text, text)",
]);
export const CRM_DISPUTE_QLDA_AND_RESOLVER_REPLACED_RPC_SIGNATURES = Object.freeze([
  "public.crm_resolve_actor_access(uuid, uuid)",
  "public.crm_list_notifications_v1(uuid, uuid, integer)",
  "public.crm_mark_notifications_read_v1(uuid, uuid, uuid[], boolean)",
  "public.crm_create_attribution_dispute_v1(uuid, uuid, uuid, text, uuid, text)",
  "public.crm_list_reconcile_queue_v1(uuid, uuid, text, integer, integer)",
  "public.crm_list_attribution_disputes_v1(uuid, uuid, text, integer, integer)",
  "public.crm_resolve_attribution_dispute_v1(uuid, uuid, uuid, integer, text, text, text)",
  "public.crm_resolve_reconcile_conversion_v1(uuid, uuid, uuid, integer, text, text, uuid, text)",
  "public.crm_list_pm_pending_handoffs_v1(uuid, uuid, text)",
]);
export const WORKER_IDENTITY_TEMPORARY_LOAN_MIGRATION_NAME =
  "20261211220000_worker_identity_temporary_loan_secondment.sql";
export const WORKER_IDENTITY_TEMPORARY_LOAN_RPC_SIGNATURES = Object.freeze([
  "public.worker_identity_confirm_temporary_loan(uuid, uuid, uuid, text, text, text)",
]);
export const WORKER_STATUS_REOPEN_AND_CLOSED_OVERLAP_MIGRATION_NAME =
  "20261212090000_worker_status_reopen_and_closed_overlap_guard.sql";
export const WORKER_STATUS_REOPEN_AND_CLOSED_OVERLAP_UPDATED_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_privileged_edit(uuid, uuid, uuid, integer, jsonb, text, text)",
  "public.worker_identity_attach_project(uuid, uuid, uuid, jsonb, text)",
  "public.worker_identity_confirm_temporary_loan(uuid, uuid, uuid, text, text, text)",
  "public.worker_identity_batch_commit(uuid, text, text, jsonb)",
  "public.direct_entry_create_full_profile_batch(uuid, uuid, text, jsonb, text)",
]);
export const CRM_OA_FB_ADS_ATTRIBUTION_MIGRATION_NAME =
  "20261212100000_crm_oa_fb_ads_attribution_and_credit_audit_fixes.sql";
export const CRM_OA_FB_ADS_ATTRIBUTION_UPDATED_CRM_RPC_SIGNATURES = Object.freeze([
  "public.crm_ingest_webhook_event_v1(text, text, text, text, text, text, text, jsonb, text, text, text, text, text, timestamp with time zone)",
  "public.crm_attach_phone_to_social_contact_v1(uuid, uuid, uuid, text, boolean, text)",
  "public.crm_assign_or_claim_conversation_v1(uuid, uuid, text, uuid, uuid, text, text)",
]);
export const CRM_OA_FB_ADS_ATTRIBUTION_UPDATED_OTHER_RPC_SIGNATURES = Object.freeze([
  "public.worker_identity_resolve_review_hold(uuid, uuid, text, text, boolean)",
  "public.bi_home_get_summary_v1(uuid, uuid)",
  "public.direct_entry_reporting_scoped_facts(uuid, uuid, jsonb)",
  "public.direct_entry_reporting_team_drill_down(uuid, uuid, text, jsonb, text, integer)",
  "public.direct_entry_reporting_overview(uuid, uuid, date, date, text)",
  "public.direct_entry_export_workers(uuid, uuid, text, text, uuid, text, text, text, date, date, text, text)",
]);
export const PENDING_INTAKE_CANCEL_AND_BATCH_VIEW_MIGRATION_NAME =
  "20261212150000_pending_intake_cancel_and_batch_entries_view.sql";
export const PENDING_INTAKE_CANCEL_AND_BATCH_VIEW_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_list_intake_batches(uuid, uuid, text, boolean, text, integer, text)",
  "public.direct_entry_get_intake_batch_entries(uuid, uuid, uuid)",
  "public.direct_entry_cancel_pending_intake(uuid, uuid, uuid, uuid, text, text)",
]);
export const PR104_HF_UNIFY_MIGRATION_NAME =
  "20261212180000_pr104_hf_unify_worker_directory_loan_kpi_and_step2_ux.sql";
export const PR104_HF_UNIFY_UPDATED_RPC_SIGNATURES = Object.freeze([
  "public.worker_identity_attach_project(uuid, uuid, uuid, jsonb, text)",
  "public.worker_identity_confirm_temporary_loan(uuid, uuid, uuid, text, text, text)",
  "public.worker_identity_resolve_review_hold(uuid, uuid, text, text, boolean)",
  "public.direct_entry_privileged_edit(uuid, uuid, uuid, integer, jsonb, text, text)",
  "public.direct_entry_create_change_request(uuid, uuid, jsonb, text, text)",
  "public.worker_identity_list_workers_filtered(uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean)",
  "public.worker_identity_get_worker_directory_by_entry(uuid, text, uuid, text, date)",
  "public.worker_identity_list_transfer_notifications(uuid, boolean, integer)",
  "public.worker_identity_search_profiles_v2(uuid, uuid, text, text, text, integer, integer, boolean, date)",
  "public.worker_identity_search_profiles(uuid, uuid, text, text, text, integer, integer)",
  "public.worker_identity_get_profile(uuid, uuid, uuid, boolean)",
]);
export const HRP_SELF_PROFILE_BIO_AND_HOME_BANNER_MIGRATION_NAME =
  "20261213083000_hrp_profile_self_edit_bio_and_home_banner.sql";
export const HRP_SELF_PROFILE_BIO_AND_HOME_BANNER_UPDATED_RPC_SIGNATURES = Object.freeze([
  "public.hrp_profile_get_me(uuid, uuid, date, date, date)",
  "public.hrp_profile_get_detail_admin(uuid, uuid, uuid, date, date, date)",
  "public.hrp_profile_update_fields_admin(uuid, uuid, uuid, integer, text, text, text, text, text, text)",
  "public.bi_home_get_summary_v1(uuid, uuid)",
  "public.recruitment_post_get_context(uuid, uuid)",
  "public.recruitment_post_create(uuid, uuid, jsonb, text)",
  "public.recruitment_post_update(uuid, uuid, uuid, integer, jsonb, text)",
]);
export const HRP_SELF_PROFILE_BIO_AND_HOME_BANNER_INTERNAL_SIGNATURES = Object.freeze([
  "public.hrp_profile__internal_build_unified(uuid, uuid, text, boolean, date, date, date)",
  "public.recruitment_post__internal_actor_phone(uuid)",
  "public.recruitment_post__internal_actor_label(uuid)",
  "public.recruitment_post__internal_projection(public.recruitment_project_briefs, uuid)",
]);
export const PROJECT_HUB_360_MIGRATION_NAME =
  "20261213150000_project_hub_360_profile.sql";
export const PROJECT_HUB_360_RPC_SIGNATURES = Object.freeze([
  "public.project_hub_get_filter_catalogs_v1(uuid, uuid)",
  "public.project_hub_list_projects_v1(uuid, uuid, text, text, text, uuid, uuid, uuid, uuid, boolean, boolean, integer, integer)",
  "public.project_hub_get_project_detail_v1(uuid, uuid, text)",
  "public.project_hub_create_project_v1(uuid, uuid, text, text, text, text, text, text, uuid, uuid, text, integer, text, text, text)",
  "public.project_hub_update_profile_v1(uuid, uuid, text, integer, jsonb, text, text)",
  "public.project_hub_update_location_v1(uuid, uuid, text, integer, text, numeric, numeric, integer, boolean, text, text)",
  "public.project_hub_grant_team_scope_v1(uuid, uuid, text, uuid, integer, date, text, text)",
  "public.project_hub_list_timeline_v1(uuid, uuid, text, integer, integer)",
]);
export const PROJECT_HUB_360_INTERNAL_SIGNATURES = Object.freeze([
  "public.direct_entry__internal_sync_project_lifecycle_and_location()",
  "public.direct_entry_clear_authority_on_disable()",
  "public.direct_entry_project_snapshot(public.direct_entry_projects)",
  "public.project_hub__internal_iso_utc(timestamp with time zone)",
  "public.project_hub__internal_normalize_revision_snapshot(jsonb)",
  "public.project_hub__internal_assert_internal_actor(uuid, uuid)",
  "public.project_hub__internal_resolve_display_name(uuid, text)",
  "public.project_hub__internal_resolve_permissions(uuid, uuid, text)",
]);
export const PROJECT_HUB_360_MEDIA_MIGRATION_NAME =
  "20261213173000_project_hub_360_media_albums.sql";
export const PROJECT_HUB_360_MEDIA_RPC_SIGNATURES = Object.freeze([
  "public.project_hub_list_media_v1(uuid, uuid, text)",
  "public.project_hub_create_media_album_v1(uuid, uuid, text, text, text, boolean, integer)",
  "public.project_hub_update_media_album_v1(uuid, uuid, text, uuid, integer, jsonb)",
  "public.project_hub_delete_media_album_v1(uuid, uuid, text, uuid, integer, text, uuid)",
  "public.project_hub_register_media_photo_v1(uuid, uuid, text, uuid, uuid, text, boolean, text, text, integer, integer, integer, text, text, boolean)",
  "public.project_hub_update_media_photo_v1(uuid, uuid, text, uuid, jsonb)",
  "public.project_hub_delete_media_photo_v1(uuid, uuid, text, uuid)",
  "public.project_hub_get_media_photo_meta_v1(uuid, uuid, text, uuid)",
  "public.public_jobs_get_project_media_by_slug_v1(text)",
  "public.public_jobs_get_public_photo_meta_v1(uuid)",
]);
export const PROJECT_HUB_360_MEDIA_INTERNAL_SIGNATURES = Object.freeze([
  "public.project_hub__internal_resolve_permissions(uuid, uuid, text)",
  "public.project_hub__internal_assert_manage_media(uuid, uuid, text)",
]);
export const SECURITY_AUDIT_HARDENING_MIGRATION_NAME =
  "20261214100000_security_audit_authz_and_pii_hardening.sql";
export const SECURITY_AUDIT_HARDENING_RPC_SIGNATURES = Object.freeze([
  "public.project_hub_assert_manage_media_v1(uuid, uuid, text)",
]);
export const SECURITY_AUDIT_HARDENING_INTERNAL_SIGNATURES = Object.freeze([
  "public.crm__internal_filter_dispute_evidence(jsonb, uuid)",
]);
export const SECURITY_AUDIT_HARDENING_DROPPED_INTERNAL_SIGNATURES = Object.freeze([
  "public.direct_entry_hf_replace_proc_source(regprocedure, text, text, integer)",
]);
export const BOT_REPORTING_RECRUITMENT_SUMMARY_MIGRATION_NAME =
  "20261214110000_bot_reporting_recruitment_summary_v1.sql";
export const BOT_REPORTING_EXECUTIVE_SUITE_MIGRATION_NAME =
  "20261214153000_bot_reporting_executive_suite_v1.sql";
export const CRM_PUSH_NOTIFICATIONS_MIGRATION_NAME =
  "20261215110000_crm_push_devices_and_read_sync.sql";
export const CRM_PUSH_NOTIFICATIONS_CRM_RPC_SIGNATURES = Object.freeze([
  "public.crm_inbox_mark_conversation_read_v1(text, uuid, uuid, timestamp with time zone)",
  "public.crm_inbox_resolve_push_targets_internal_v1(uuid, text, uuid)",
]);
export const CRM_PUSH_NOTIFICATIONS_DEVICE_RPC_SIGNATURES = Object.freeze([
  "public.push_device_upsert_v1(text, uuid, text, text, text, text, text, text)",
  "public.push_device_delete_v1(text, uuid, text, text)",
  "public.push_device_deactivate_tokens_internal_v1(text[])",
]);
export const CRM_PUSH_NOTIFICATIONS_RPC_SIGNATURES = Object.freeze([
  ...CRM_PUSH_NOTIFICATIONS_DEVICE_RPC_SIGNATURES,
  ...CRM_PUSH_NOTIFICATIONS_CRM_RPC_SIGNATURES,
]);
export const CRM_PUSH_NOTIFICATIONS_INTERNAL_SIGNATURES = Object.freeze([
  "public.push_device__internal_assert_active_hrp_actor(text, uuid)",
  "public.crm__internal_effective_unread_count(integer, timestamp with time zone, uuid, timestamp with time zone, timestamp with time zone)",
  "public.crm__internal_count_unread_conversations_for_user(uuid, boolean)",
  "public.crm__internal_scrub_push_text(text, integer)",
]);
export const CRM_VENDOR_OFFBOARDING_PM_HYBRID_MIGRATION_NAME =
  "20261215133000_crm_vendor_offboarding_pm_hybrid_dispatch.sql";
export const CRM_VENDOR_OFFBOARDING_PM_HYBRID_RPC_SIGNATURES = Object.freeze([
  "public.crm_update_policy_settings_v2(uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text, boolean, integer, boolean, integer, boolean, boolean, integer, integer)",
]);
export const CRM_VENDOR_OFFBOARDING_PM_HYBRID_INTERNAL_SIGNATURES = Object.freeze([
  "public.crm__internal_resolve_vendor_offboarding_priority_pm(text, integer, jsonb)",
]);
export const CRM_TELESALE_AND_POOL_CLEANUP_MIGRATION_NAME =
  "20261215134500_crm_telesale_and_rule_based_pool_cleanup.sql";
export const CRM_TELESALE_AND_POOL_CLEANUP_RPC_SIGNATURES = Object.freeze([
  "public.crm_upsert_dispatch_weight_v2(uuid, uuid, uuid, numeric, boolean, integer, text, integer, text, boolean)",
  "public.crm_update_policy_settings_v3(uuid, uuid, integer, integer, integer, integer, integer, integer, integer, text[], boolean, text, text, boolean, integer, boolean, integer, boolean, boolean, integer, integer, boolean)",
  "public.crm_cleanup_pool_by_standard_rules_v1(uuid, uuid, boolean, boolean, boolean, integer, text, text, text, text, text, uuid, integer, text)",
]);
export const APPROVAL_HUB_PHASE1_MIGRATION_NAME =
  "20261215140000_approval_hub_phase1_inbox_facade.sql";
export const APPROVAL_HUB_PHASE1_RPC_SIGNATURES = Object.freeze([
  "public.approval_hub_list_inbox_v1(text, uuid, text, text, text, text, integer, integer)",
  "public.approval_hub_get_counts_v1(text, uuid)",
]);
export const APPROVAL_HUB_PHASE1_INTERNAL_SIGNATURES = Object.freeze([
  "public.approval__internal_assert_internal_actor(text, uuid)",
  "public.approval__internal_user_summary(uuid)",
  "public.approval__internal_inbox_rows(uuid, uuid, text, text, text)",
]);
export const APPROVAL_HUB_PHASE2_MIGRATION_NAME =
  "20261215150000_approval_hub_phase2_dynamic_workflow_engine.sql";
export const APPROVAL_HUB_PHASE2_RPC_SIGNATURES = Object.freeze([
  "public.approval_get_actor_access_v1(text, uuid)",
  "public.approval_list_templates_v1(text, uuid, boolean)",
  "public.approval_admin_list_versions_v1(text, uuid, uuid)",
  "public.approval_admin_upsert_draft_version_v1(text, uuid, uuid, uuid, text, jsonb)",
  "public.approval_admin_publish_version_v1(text, uuid, uuid)",
  "public.approval_admin_dry_run_version_v1(text, uuid, uuid, jsonb)",
  "public.approval_admin_list_assignee_directory_v1(text, uuid)",
  "public.approval_create_or_update_request_v1(text, uuid, uuid, integer, text, text, text, uuid, numeric, text, jsonb, text)",
  "public.approval_submit_request_v1(text, uuid, uuid, integer, text)",
  "public.approval_withdraw_request_v1(text, uuid, uuid, integer, text)",
  "public.approval_get_request_detail_v1(text, uuid, uuid)",
  "public.approval_decide_task_v1(text, uuid, uuid, uuid, integer, text, text, text, jsonb)",
  "public.approval_add_comment_v1(text, uuid, uuid, text)",
  "public.approval_register_attachment_v1(text, uuid, uuid, uuid, text, text, text, text, integer, text)",
  "public.approval_get_attachment_meta_v1(text, uuid, uuid)",
  "public.approval_delete_attachment_v1(text, uuid, uuid)",
  "public.approval_list_delegations_v1(text, uuid, boolean)",
  "public.approval_upsert_delegation_v1(text, uuid, uuid, text, date, date, text, text)",
  "public.approval_list_notifications_v1(text, uuid, integer)",
  "public.approval_mark_notifications_read_v1(text, uuid, uuid, boolean)",
  "public.approval_resolve_push_targets_internal_v1(uuid[])",
]);
export const APPROVAL_HUB_PHASE2_INTERNAL_SIGNATURES = Object.freeze([
  "public.approval__internal_append_only_guard()",
  "public.approval__internal_guard_delegation_cycle()",
  "public.approval__internal_actor_access(uuid)",
  "public.approval__internal_assert_config_admin(text, uuid)",
  "public.approval__internal_normalize_blueprint(jsonb)",
  "public.approval__internal_validate_json_logic(jsonb, integer)",
  "public.approval__internal_eval_json_logic_value(jsonb, jsonb, integer)",
  "public.approval__internal_eval_run_if(jsonb, jsonb)",
  "public.approval__internal_validate_workflow_nodes(uuid, jsonb, boolean)",
  "public.approval__internal_resolve_node_assignees(jsonb, text, uuid, text)",
  "public.approval__internal_build_request_ctx(approval_requests)",
  "public.approval__internal_request_json(approval_requests)",
  "public.approval__internal_can_view_request(uuid, approval_requests)",
  "public.approval__internal_notify_users(uuid, uuid, uuid[], text, text, text, uuid)",
  "public.approval__internal_advance_request(uuid, integer, integer, uuid)",
  "public.approval__internal_dynamic_inbox_rows(uuid, uuid, text, text, text)",
]);
export const WORKDAY_PAYROLL_PHASE3_MIGRATION_NAME =
  "20261215160000_workday_payroll_phase3_ledger_and_matching.sql";
export const WORKDAY_PAYROLL_PHASE3_RPC_SIGNATURES = Object.freeze([
  "public.workday_payroll_get_actor_access_v1(text, uuid)",
  "public.workday_payroll_list_periods_v1(text, uuid, text)",
  "public.workday_payroll_upsert_period_v1(text, uuid, uuid, text, text, date, date, text)",
  "public.workday_payroll_list_company_aliases_v1(text, uuid, boolean)",
  "public.workday_payroll_upsert_company_alias_v1(text, uuid, uuid, text, text, text, boolean)",
  "public.workday_payroll_delete_company_alias_v1(text, uuid, uuid)",
  "public.workday_payroll_list_recruiter_aliases_v1(text, uuid, boolean)",
  "public.workday_payroll_upsert_recruiter_alias_v1(text, uuid, uuid, text, text, uuid, text, text, boolean)",
  "public.workday_payroll_delete_recruiter_alias_v1(text, uuid, uuid)",
  "public.workday_payroll_list_policies_v1(text, uuid, text, boolean)",
  "public.workday_payroll_create_policy_version_v1(text, uuid, text, text, date, date, integer, integer, numeric, jsonb)",
  "public.workday_payroll_list_batches_v1(text, uuid, uuid)",
  "public.workday_payroll_get_batch_v1(text, uuid, uuid)",
  "public.workday_payroll_create_batch_v1(text, uuid, uuid, text, text, text, bigint, text, jsonb, jsonb)",
  "public.workday_payroll_rematch_batch_v1(text, uuid, uuid, jsonb)",
  "public.workday_payroll_publish_batch_v1(text, uuid, uuid)",
  "public.workday_payroll_reject_batch_v1(text, uuid, uuid, text)",
  "public.workday_payroll_get_matching_context_v1(text, uuid, uuid, text[])",
  "public.workday_payroll_list_rows_v1(text, uuid, uuid, text, text, text, integer, integer)",
  "public.workday_payroll_confirm_row_match_v1(text, uuid, uuid, uuid)",
]);
export const WORKDAY_PAYROLL_PHASE3_INTERNAL_SIGNATURES = Object.freeze([
  "public.workday_payroll__internal_normalize_key(text)",
  "public.workday_payroll__internal_valid_policy_rules(jsonb)",
  "public.workday_payroll__internal_guard_policy_immutability()",
  "public.workday_payroll__internal_resolve_actor_scope(text, uuid)",
  "public.workday_payroll__internal_assert_manager(text, uuid)",
  "public.workday_payroll__internal_recompute_batch_state(uuid)",
  "public.workday_payroll__internal_batch_json(payroll_import_batches)",
]);
export const APPROVAL_WORKDAY_PHASE4A_MIGRATION_NAME =
  "20261215170000_approval_workday_phase4a_recon_and_worker_disputes.sql";
export const APPROVAL_WORKDAY_PHASE4A_RPC_SIGNATURES = Object.freeze([
  "public.approval_submit_workday_reconciliation_batch_v1(text, uuid, uuid, jsonb, text)",
  "public.approval_list_workday_recon_items_v1(text, uuid, uuid)",
  "public.approval_review_workday_recon_item_v1(text, uuid, uuid, text, numeric, text, jsonb, jsonb, uuid, integer)",
  "public.approval_get_workday_partner_export_v1(text, uuid, uuid)",
  "public.workday_payroll_search_workers_v1(text, uuid, text, text, integer)",
  "public.worker_portal_list_disputes_v1(text, uuid)",
  "public.worker_portal_get_dispute_v1(text, uuid)",
  "public.worker_portal_create_dispute_v1(text, uuid, uuid, text, text, numeric, text, text)",
  "public.worker_portal_register_dispute_attachment_v1(text, uuid, text, text, text, text, integer, text)",
]);
export const APPROVAL_WORKDAY_PHASE4A_INTERNAL_SIGNATURES = Object.freeze([
  "public.worker_portal__internal_assert_worker_actor(text)",
  "public.worker_portal__internal_resolve_worker_id(worker_accounts)",
]);
export const APPROVAL_WORKDAY_PHASE5_MIGRATION_NAME =
  "20261215180000_approval_workday_phase5_n8n_ai_sla_and_kpi.sql";
export const APPROVAL_WORKDAY_PHASE5_RPC_SIGNATURES = Object.freeze([
  "public.approval_enqueue_ai_outbox_v1(text, uuid, text, uuid, uuid, uuid, jsonb, text)",
  "public.approval_list_ai_outbox_v1(text, uuid, uuid, uuid)",
  "public.approval_update_ai_outbox_status_v1(uuid, text, jsonb, text)",
  "public.approval_record_ai_precheck_result_v1(uuid, text, text, jsonb, text, jsonb, text)",
  "public.workday_payroll_record_ai_match_suggestion_v1(uuid, jsonb, text, text)",
  "public.approval_scan_sla_escalations_v1(integer)",
  "public.workday_payroll_compute_kpi_snapshots_v1(text, uuid, uuid, text)",
  "public.workday_payroll_list_kpi_snapshots_v1(text, uuid, uuid, text)",
]);
export const APPROVAL_WORKDAY_PHASE5_INTERNAL_SIGNATURES = Object.freeze([
  "public.approval__internal_ai_outbox_json(approval_ai_outbox)",
  "public.workday_payroll__internal_eval_kpi_rules(jsonb, numeric, numeric, numeric, numeric, numeric, numeric)",
  "public.workday_payroll__internal_kpi_snapshot_json(recruiter_payroll_kpi_snapshots, text, text, text)",
]);
export const WORKER_COMPLAINTS_AND_REFERRALS_MIGRATION_NAME =
  "20261216160000_worker_complaints_and_job_referrals.sql";
export const WORKER_COMPLAINTS_INTAKE_REFINEMENTS_MIGRATION_NAME =
  "20261216200000_worker_complaints_intake_refinements.sql";
export const WORKER_COMPLAINTS_GOVERNANCE_V2_MIGRATION_NAME =
  "20261216220000_worker_complaints_governance_appeal_and_analytics.sql";
export const WORKER_COMPLAINTS_GOVERNANCE_V2_RPC_SIGNATURES = Object.freeze([
  "public.worker_portal_appeal_complaint_v1(uuid, uuid, uuid, text, text)",
  "public.worker_portal_bi_list_complaints_v2(uuid, uuid, text, text, text, text, text, text, boolean, text, integer, integer)",
  "public.worker_portal_bi_manage_complaint_v2(uuid, uuid, uuid, integer, text, text, boolean, boolean, uuid, text, text, uuid, text)",
  "public.worker_portal_bi_complaints_analytics_v1(uuid, uuid, date, date)",
]);
export const WORKER_COMPLAINTS_GOVERNANCE_V2_INTERNAL_SIGNATURES = Object.freeze([
  "public.worker_portal__internal_user_is_hr_bod(uuid)",
  "public.worker_portal__internal_staff_contact_json(uuid, text, text, text)",
  "public.worker_portal__internal_complaint_routing_info_json(worker_complaints, text)",
  "public.worker_portal__internal_assignable_staff_json()",
]);
export const JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_MIGRATION_NAME =
  "20261217090000_jobs_contact_phone_and_finance_fixes.sql";
export const JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_RETIRED_RPC_SIGNATURES = Object.freeze([
  "public.partner_vendor_finance_overview(uuid, uuid, text, text)",
]);
export const JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_ADDED_RPC_SIGNATURES = Object.freeze([
  "public.partner_vendor_finance_overview(uuid, uuid, text, text, text, uuid, text, date, date)",
  "public.recruitment_post_public_portal_get_v2(text, boolean)",
]);
export const JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_INTERNAL_SIGNATURES = Object.freeze([
  "public.recruitment_post__internal_resolve_contact(public.recruitment_project_briefs)",
  "public.recruitment_post__internal_portal_item(uuid, boolean)",
]);
export const USER_PERSONAL_APPEARANCE_PREFERENCES_MIGRATION_NAME =
  "20261217204500_user_personal_appearance_preferences.sql";
export const USER_PERSONAL_APPEARANCE_PREFERENCES_RPC_SIGNATURES = Object.freeze([
  "public.user_appearance_preferences_get_v1(uuid, uuid)",
  "public.user_appearance_preferences_save_v1(uuid, uuid, text, text, text, text[])",
]);
export const BRANCH_360_PHASE1_MIGRATION_NAME =
  "20261217224500_branch_360_phase1_foundation.sql";
export const BRANCH_360_PHASE1_RPC_SIGNATURES = Object.freeze([
  "public.branch_check_nav_access_v1(uuid, uuid)",
  "public.branch_list_v1(uuid, uuid, text, text, text)",
  "public.branch_get_detail_v1(uuid, uuid, uuid)",
  "public.branch_upsert_v1(uuid, uuid, uuid, text, text, text, text, text, uuid, text, text, double precision, double precision, integer, date, date, text, integer, uuid, text)",
  "public.branch_update_notes_v1(uuid, uuid, uuid, text, integer, uuid, text)",
  "public.branch_update_lease_v1(uuid, uuid, uuid, text, text, numeric, bigint, bigint, date, date, smallint, integer, uuid, text)",
  "public.branch_assign_leader_v1(uuid, uuid, uuid, uuid, text, date, text, uuid, text)",
  "public.branch_revoke_leader_v1(uuid, uuid, uuid, uuid, date, text, integer, uuid, text)",
  "public.branch_assign_staff_v1(uuid, uuid, uuid, uuid, date, uuid, text)",
  "public.branch_unassign_staff_v1(uuid, uuid, uuid, uuid, date, integer, uuid, text)",
  "public.branch_upsert_warehouse_v1(uuid, uuid, uuid, uuid, text, text, text, uuid, text, text, boolean, integer, uuid, text)",
  "public.branch_set_project_assignment_v1(uuid, uuid, uuid, text, boolean, uuid, text)",
  "public.branch_create_attachment_v1(uuid, uuid, uuid, uuid, text, text, text, text, text, integer, text, uuid, text)",
  "public.branch_get_attachment_access_v1(uuid, uuid, uuid, uuid)",
  "public.branch_delete_attachment_v1(uuid, uuid, uuid, uuid, uuid, text)",
]);
export const BRANCH_360_PHASE1_INTERNAL_SIGNATURES = Object.freeze([
  "public.branch__internal_manager_assignment_no_overlap()",
  "public.branch__internal_iso_utc(timestamp with time zone)",
  "public.branch__internal_person_summary(uuid)",
  "public.branch__internal_ensure_default_warehouses(uuid, uuid)",
  "public.branch__internal_actor_access(uuid, uuid)",
]);
export const BRANCH_360_PHASE2_AND_3_MIGRATION_NAME =
  "20261217231500_branch_360_phase2_approvals_and_phase3_assets.sql";
export const BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES = Object.freeze([
  "public.approval_hub_list_inbox_v1(text, uuid, text, text, text, text, integer, integer)",
  "public.approval_create_or_update_request_v1(text, uuid, uuid, integer, text, text, text, uuid, numeric, text, jsonb, text)",
]);
export const BRANCH_360_PHASE2_AND_3_ADDED_RPC_SIGNATURES = Object.freeze([
  "public.approval_hub_list_inbox_v1(text, uuid, text, text, text, text, integer, integer, uuid)",
  "public.approval_create_or_update_request_v1(text, uuid, uuid, integer, text, text, text, uuid, numeric, text, jsonb, text, uuid)",
  "public.asset_get_access_v1(uuid, uuid)",
  "public.asset_list_v1(uuid, uuid, jsonb)",
  "public.asset_get_detail_v1(uuid, uuid, text)",
  "public.asset_upsert_v1(uuid, uuid, jsonb, uuid)",
  "public.asset_list_pending_intakes_v1(uuid, uuid, uuid)",
  "public.asset_intake_from_approval_v1(uuid, uuid, jsonb, uuid)",
  "public.asset_assign_to_person_v1(uuid, uuid, jsonb, uuid)",
  "public.asset_acknowledge_holding_v1(uuid, uuid, uuid, integer, uuid)",
  "public.asset_return_holding_v1(uuid, uuid, jsonb, uuid)",
  "public.asset_mutate_lifecycle_v1(uuid, uuid, jsonb, uuid)",
  "public.asset_verify_stocktake_v1(uuid, uuid, uuid, text, uuid)",
  "public.asset_list_person_holdings_v1(uuid, uuid, uuid)",
  "public.asset_list_attachments_v1(uuid, uuid, text)",
  "public.asset_create_attachment_v1(uuid, uuid, uuid, uuid, text, text, text, text, text, integer, text, uuid, text)",
  "public.asset_get_attachment_access_v1(uuid, uuid, text, uuid)",
  "public.asset_delete_attachment_v1(uuid, uuid, text, uuid, uuid, text)",
]);
export const BRANCH_360_PHASE2_AND_3_INTERNAL_SIGNATURES = Object.freeze([
  "public.asset__internal_contains_secret(text)",
  "public.asset__internal_assert_no_secret(text)",
  "public.asset__internal_fingerprint(jsonb)",
  "public.asset__internal_guard_secrets_trg()",
  "public.asset__internal_actor_access(uuid, uuid)",
  "public.asset__internal_next_code(text, timestamp with time zone)",
  "public.asset__internal_resolve_asset_id(text)",
  "public.asset__internal_asset_summary_json(uuid)",
  "public.approval__internal_resolve_node_assignees_v2(jsonb, text, uuid, text, uuid)",
  "public.approval__internal_apply_completed_asset_action(uuid, uuid)",
  "public.approval__internal_dynamic_inbox_rows_v2(uuid, uuid, text, text, text, uuid)",
]);
export const BRANCH_360_PHASE4_AND_5_MIGRATION_NAME =
  "20261217233000_branch_360_phase4_finance_and_phase5_governance.sql";
export const BRANCH_360_PHASE4_AND_5_RPC_SIGNATURES = Object.freeze([
  "public.branch_finance_list_overview_v1(uuid, uuid, text)",
  "public.branch_finance_get_period_pnl_v1(uuid, uuid, uuid, text)",
  "public.branch_finance_save_period_plan_v1(uuid, uuid, jsonb, uuid)",
  "public.branch_finance_create_entry_v1(uuid, uuid, jsonb, uuid)",
  "public.branch_finance_void_entry_v1(uuid, uuid, jsonb, uuid)",
  "public.branch_finance_copy_recurring_from_prev_v1(uuid, uuid, jsonb, uuid)",
  "public.approval_get_branch_spend_context_v1(uuid, uuid, uuid, text)",
  "public.asset_enforce_offboarding_guard_v1(uuid, uuid, uuid, uuid, integer, text, text)",
  "public.branch_and_asset_scan_expirations_v1(integer[], integer)",
]);
export const BRANCH_360_PHASE4_AND_5_INTERNAL_SIGNATURES = Object.freeze([
  "public.branch_finance__internal_vn_fold_tokens(text)",
  "public.branch_finance__internal_word_overlap_ratio(text, text)",
  "public.branch_finance__internal_request_period_month(public.approval_requests)",
  "public.branch_finance__internal_split_approval_opex_capex(jsonb, bigint)",
  "public.asset__internal_person_offboarding_guard_trg()",
]);
export const VENDOR_FINANCE_TAX_LEDGER_MIGRATION_NAME =
  "20261219010000_vendor_finance_tax_ledger_and_bod_report.sql";
export const VENDOR_FINANCE_TAX_LEDGER_RETIRED_RPC_SIGNATURES = Object.freeze([
  "public.vendor_finance_update_partner_tax_type(uuid, uuid, text, text, text, text, uuid, text)",
  "public.vendor_finance_record_entry(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, date, text, uuid)",
  "public.vendor_finance_get_monthly_report(uuid, uuid, text, text, uuid, text, text, text, text, text, uuid, date, date, text)",
]);
export const VENDOR_FINANCE_TAX_LEDGER_ADDED_RPC_SIGNATURES = Object.freeze([
  "public.vendor_finance_update_partner_tax_type(uuid, uuid, text, text, text, text, uuid, text, integer)",
  "public.vendor_finance_record_entry(uuid, uuid, text, text, text, text, text, date, text, uuid, text, text, text, date, text, uuid, boolean, integer, text, boolean)",
  "public.vendor_finance_update_entry_tax_v1(uuid, uuid, uuid, boolean, integer, text, boolean, text, uuid, text)",
  "public.vendor_finance_get_monthly_report(uuid, uuid, text, text, uuid, text, text, text, text, text, uuid, date, date, text, text, text)",
  "public.vendor_finance_settle_tax_entries_v1(uuid, uuid, text, uuid[], date, text, uuid, text, uuid, text)",
  "public.vendor_finance_reverse_tax_settlement_v1(uuid, uuid, uuid, date, text, uuid, text)",
  "public.vendor_finance_list_tax_ledger_items_v1(uuid, uuid, text, text, text, text, text, uuid, date, date, integer)",
  "public.vendor_finance_get_bod_tax_backlog_v1(uuid, uuid)",
]);
export const VENDOR_FINANCE_TAX_LEDGER_INTERNAL_SIGNATURES = Object.freeze([
  "public.vendor_finance__internal_immutable_guard()",
  "public.vendor_finance__internal_tax_settlement_write_guard()",
  "public.vendor_finance__internal_entry_integrity_guard()",
  "public.vendor_finance__internal_lock_partner(text, text)",
  "public.vendor_finance__internal_next_tax_document_no(date)",
  "public.vendor_finance__internal_resolve_entry_tax(text, bigint, text, integer, boolean, integer, text)",
  "public.vendor_finance__internal_entry_projection(public.vendor_finance_entries, jsonb, jsonb)",
  "public.vendor_finance__internal_tax_settlement_projection(public.vendor_finance_tax_settlements)",
]);
export const WORKER_BORROWED_CCCD_MIGRATION_NAME =
  "20261220150000_worker_borrowed_cccd_episodes.sql";
export const WORKER_BORROWED_CCCD_RETIRED_RPC_SIGNATURES = Object.freeze([
  "public.worker_identity_list_workers_filtered(uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean)",
]);
export const WORKER_BORROWED_CCCD_ADDED_RPC_SIGNATURES = Object.freeze([
  "public.worker_identity_list_workers_filtered(uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean, boolean)",
]);
export const WORKER_BORROWED_CCCD_INTERNAL_SIGNATURES = Object.freeze([
  "public.direct_entry__internal_cccd_sha256(text)",
  "public.direct_entry__internal_mask_borrowed_cccd(text)",
]);
export const APPROVAL_ADMIN_TEMPLATE_TOGGLE_AND_DELETE_VERSION_MIGRATION_NAME =
  "20261222223000_approval_admin_template_toggle_and_delete_version.sql";
export const APPROVAL_ADMIN_TEMPLATE_TOGGLE_AND_DELETE_VERSION_RPC_SIGNATURES = Object.freeze([
  "public.approval_admin_set_template_active_v1(text, uuid, uuid, boolean)",
  "public.approval_admin_delete_version_v1(text, uuid, uuid, uuid)",
]);
export const APPROVAL_CUSTOM_APPROVER_GROUPS_MIGRATION_NAME =
  "20261222234500_approval_custom_approver_groups.sql";
export const APPROVAL_CUSTOM_APPROVER_GROUPS_RPC_SIGNATURES = Object.freeze([
  "public.approval_admin_upsert_custom_group_v1(text, uuid, uuid, text, text, uuid[])",
  "public.approval_admin_delete_custom_group_v1(text, uuid, uuid)",
]);
export const CRM_MULTI_FANPAGE_BRANCH_ROUTING_MIGRATION_NAME =
  "20261223230000_crm_multi_fanpage_branch_routing_and_ads_metadata.sql";
export const CRM_MULTI_FANPAGE_BRANCH_ROUTING_RPC_SIGNATURES = Object.freeze([
  "public.crm_upsert_channel_account_v2(uuid, uuid, uuid, integer, text, text, text, text, text, text, text, timestamp with time zone, timestamp with time zone, text, text, boolean, text, uuid, text, uuid[], boolean, text)",
  "public.crm_list_care_cycles_v5(uuid, uuid, text, text, text, uuid, text, uuid, uuid, text, boolean, boolean, boolean, integer, integer, uuid[], text, text, text, text, integer, boolean, boolean, text, uuid, uuid)",
]);
export const ASSETS_UX_UPGRADES_MIGRATION_NAME =
  "20261225140000_assets_handover_notifications_holdings_and_quick_stocktake.sql";
export const ASSETS_UX_UPGRADES_RPC_SIGNATURES = Object.freeze([
  "public.asset_list_notifications_v1(uuid, uuid, integer)",
  "public.asset_mark_notifications_read_v1(uuid, uuid, uuid, boolean)",
  "public.asset_bulk_verify_stocktake_v1(uuid, uuid, uuid[], text, uuid)",
  "public.asset_list_active_holdings_v1(uuid, uuid, jsonb)",
]);
export const WORKER_BANK_QR_MIGRATION_NAME =
  "20261225154500_worker_bank_qr_document_and_salary_advance_preview.sql";
export const WORKER_BANK_QR_RPC_SIGNATURES = Object.freeze([
  "public.salary_advance_get_worker_bank_qr_context(uuid, uuid, uuid)",
]);
export const ADMIN_DELETE_EPISODE_MIGRATION_NAME =
  "20261225163000_worker_leave_date_display_and_admin_delete_episode.sql";
export const ADMIN_DELETE_EPISODE_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_admin_delete_episode(uuid, uuid, uuid, integer, text, text)",
]);
export const SALARY_ADVANCE_ADMIN_BOD_EDIT_MIGRATION_NAME =
  "20261225180000_salary_advance_admin_bod_edit.sql";
export const SALARY_ADVANCE_ADMIN_BOD_EDIT_RPC_SIGNATURES = Object.freeze([
  "public.salary_advance_admin_edit_request(uuid, uuid, uuid, integer, text, text, text, text, text, text, text, text, text)",
]);
export const SALARY_ADVANCE_DISBURSING_ACCOUNTANTS_MIGRATION_NAME =
  "20261226101500_salary_advance_disbursing_accountants.sql";
export const SALARY_ADVANCE_DISBURSING_ACCOUNTANTS_RPC_SIGNATURES = Object.freeze([
  "public.salary_advance_list_disbursing_accountants(uuid, uuid)",
  "public.salary_advance_manage_disbursing_accountant(uuid, uuid, text, uuid, text)",
]);
export const SALARY_ADVANCE_DISBURSEMENT_BATCHES_MIGRATION_NAME =
  "20261226113000_salary_advance_disbursement_batches.sql";
export const SALARY_ADVANCE_DISBURSEMENT_BATCHES_RPC_SIGNATURES = Object.freeze([
  "public.salary_advance_create_disbursement_batch(uuid, uuid, uuid, uuid[], text, text, text, text, integer, text, text, text)",
  "public.salary_advance_list_disbursement_batches(uuid, uuid, text, integer)",
  "public.salary_advance_get_disbursement_batch(uuid, uuid, uuid)",
  "public.salary_advance_update_disbursement_batch(uuid, uuid, uuid, uuid[], text, text)",
  "public.salary_advance_attach_disbursement_batch_bill(uuid, uuid, uuid, text, text, integer, text)",
  "public.salary_advance_get_disbursement_batch_bill_context(uuid, uuid, uuid)",
  "public.salary_advance_delete_disbursement_batch(uuid, uuid, uuid)",
]);
export const WORKER_PORTAL_SALARY_ADVANCES_MIGRATION_NAME =
  "20261226213000_worker_portal_salary_advances.sql";
export const WORKER_PORTAL_SALARY_ADVANCES_RPC_SIGNATURES = Object.freeze([
  "public.worker_portal_list_salary_advances(uuid, uuid, text, integer, integer)",
  "public.worker_portal_get_salary_advance_evidence_preview_context(uuid, uuid, uuid, integer)",
]);
export const CRM_RETURNED_TO_WORK_SYNC_AND_AUDIT_MIGRATION_NAME =
  "20261228100000_crm_worker_returned_to_work_auto_sync_and_audit.sql";
export const CRM_RETURNED_TO_WORK_SYNC_AND_AUDIT_RPC_SIGNATURES = Object.freeze([
  "public.crm_audit_returned_to_work_leads_v1(uuid, uuid, boolean, boolean, boolean, boolean, boolean, boolean, integer, text)",
]);
export const CRM_RETURNED_TO_WORK_SYNC_AND_AUDIT_INTERNAL_SIGNATURES = Object.freeze([
  "public.crm__internal_close_open_cycles_for_returned_worker(uuid, text, boolean)",
]);
export const LEAVE_APPROVAL_INBOX_FILTERS_AND_HISTORY_MIGRATION_NAME =
  "20261229100000_leave_approval_inbox_filters_and_employee_history.sql";
export const LEAVE_APPROVAL_INBOX_FILTERS_AND_HISTORY_RPC_SIGNATURES = Object.freeze([
  "public.leave_management_list_approval_inbox_v2(uuid, uuid, text, integer, integer, text, text, text, date, date)",
  "public.leave_management_get_employee_history(uuid, uuid, uuid, integer, text, text, integer, integer)",
]);
export const LEAVE_APPROVAL_INBOX_FILTERS_AND_HISTORY_INTERNAL_SIGNATURES = Object.freeze([
  "public.leave_management__internal_normalize_search(text)",
]);
export const DIRECT_ENTRY_PERMANENT_OVER_90D_AUDIT_MIGRATION_NAME =
  "20261229220000_direct_entry_permanent_over_90d_audit.sql";
export const DIRECT_ENTRY_PERMANENT_OVER_90D_AUDIT_RPC_SIGNATURES = Object.freeze([
  "public.direct_entry_list_permanent_over_90d_candidates(uuid, uuid, integer)",
  "public.direct_entry_apply_permanent_over_90d_off(uuid, uuid, uuid, integer, date, text, boolean, text)",
]);
export const CRM_BRANCH_LEADER_HARD_SCOPING_MIGRATION_NAME =
  "20261230153000_crm_branch_leader_hard_scoping.sql";
export const CRM_BRANCH_LEADER_HARD_SCOPING_RPC_SIGNATURES = Object.freeze([
  "public.crm_list_branch_leader_scopes_v1(uuid, uuid)",
  "public.crm_set_branch_leader_scopes_v1(uuid, uuid, uuid, uuid[], text)",
]);
export const CRM_BRANCH_LEADER_HARD_SCOPING_INTERNAL_SIGNATURES = Object.freeze([
  "public.crm__internal_user_branch_ids(uuid)",
  "public.crm__internal_user_in_branches(uuid, uuid[])",
  "public.crm__internal_actor_managed_branch_ids(uuid)",
]);
export const CRM_BRANCH_OFFBOARDING_RECALL_MIGRATION_NAME =
  "20261230170000_crm_branch_offboarding_recall_and_backfill.sql";
export const CRM_BRANCH_OFFBOARDING_RECALL_RPC_SIGNATURES = Object.freeze([
  "public.crm_transfer_cycles_to_branch_v1(uuid, uuid, uuid[], uuid, text, text)",
]);
export const CRM_BRANCH_OFFBOARDING_RECALL_INTERNAL_SIGNATURES = Object.freeze([
  "public.crm__internal_user_primary_branch_id(uuid)",
  "public.crm__internal_branch_has_active_telesale(uuid)",
]);
export const PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_MIGRATION_NAME =
  "20261230010000_project_payroll_schedule_and_workday_check.sql";
export const PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_RPC_SIGNATURES = Object.freeze([
  "public.project_hub_update_payroll_schedule_v1(uuid, uuid, text, integer, smallint, smallint, smallint, smallint, smallint, smallint, text, text)",
  "public.workday_payroll_finalize_workday_v1(text, uuid, uuid, boolean)",
  "public.workday_payroll_list_project_cycles_v1(text, uuid, uuid, text)",
  "public.worker_portal_list_workday_checks_v1(text, uuid)",
  "public.worker_portal_confirm_workday_v1(text, uuid, text)",
]);
export const PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_INTERNAL_SIGNATURES = Object.freeze([
  "public.project_hub__internal_payroll_schedule_authority(uuid, text)",
  "public.workday_payroll__internal_resolve_calendar_date(date, smallint, smallint)",
  "public.workday_payroll__internal_assert_project_manager_or_accountant(text, uuid, text)",
  "public.workday_payroll__internal_upsert_project_cycle(uuid, text, uuid, timestamp with time zone, timestamp with time zone)",
]);
export const PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_MIGRATION_NAME =
  "20261230020000_project_payroll_payslips_and_advance_reconcile.sql";
export const PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_RPC_SIGNATURES = Object.freeze([
  "public.workday_payroll_get_payslip_frame_v1(text, uuid, uuid, text)",
  "public.workday_payroll_create_payslip_batch_v1(text, uuid, uuid, text, uuid, text, text, text, bigint, jsonb)",
  "public.workday_payroll_list_payslip_batches_v1(text, uuid, uuid, text)",
  "public.workday_payroll_get_payslip_batch_v1(text, uuid, uuid)",
  "public.workday_payroll_publish_payslip_batch_v1(text, uuid, uuid)",
  "public.workday_payroll_reject_payslip_batch_v1(text, uuid, uuid, text)",
  "public.workday_payroll_mark_payslip_batch_paid_v1(text, uuid, uuid, text, text, text, integer, text, text)",
  "public.workday_payroll_get_payslip_evidence_context_v1(text, uuid, uuid)",
  "public.worker_portal_list_payslips_v1(text, uuid)",
  "public.worker_portal_confirm_payslip_v1(text, uuid, text, text, text, text)",
]);
export const PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_INTERNAL_SIGNATURES = Object.freeze([
  "public.workday_payroll__internal_project_worker_advances(uuid, text)",
  "public.workday_payroll__internal_assert_payslip_disburser(text, uuid, text)",
  "public.workday_payroll__internal_payslip_batch_json(project_payroll_payslip_batches, boolean, boolean, boolean)",
]);
export const ACCOUNTING_KPI_QUANTITATIVE_ENGINE_MIGRATION_NAME =
  "20261230030000_accounting_kpi_quantitative_engine.sql";
export const ACCOUNTING_KPI_QUANTITATIVE_ENGINE_RPC_SIGNATURES = Object.freeze([
  "public.accounting_kpi_compute_period_v1(uuid, uuid, text, boolean)",
  "public.accounting_kpi_list_snapshots_v1(uuid, uuid, text, text)",
  "public.accounting_kpi_set_lock_v1(uuid, uuid, text, boolean, text)",
]);
export const ACCOUNTING_KPI_QUANTITATIVE_ENGINE_INTERNAL_SIGNATURES = Object.freeze([
  "public.accounting_kpi__internal_resolve_actor_access(uuid, uuid)",
  "public.accounting_kpi__internal_compute_project_accountant(text, uuid, date, date, uuid)",
  "public.accounting_kpi__internal_compute_disbursing_accountant(text, uuid, date, date, uuid)",
  "public.accounting_kpi__internal_snapshot_json(accounting_kpi_snapshots, boolean)",
]);
export const WORKER_APP_NOTIFICATIONS_V2_MIGRATION_NAME =
  "20261230233000_worker_app_notifications_v2.sql";
export const WORKER_APP_NOTIFICATIONS_V2_RPC_SIGNATURES = Object.freeze([
  "public.worker_notification_upsert_device_v1(text, text, text, text, text, text, uuid, text, boolean, boolean, text)",
  "public.worker_notification_delete_device_v1(text, text, boolean)",
  "public.worker_notification_deactivate_tokens_internal_v1(text[])",
  "public.worker_notification_list_public_feed_v1(uuid, text, text, integer, integer)",
  "public.worker_notification_track_open_v1(uuid, text)",
  "public.worker_notification_track_apply_v1(uuid, uuid)",
  "public.worker_notification_list_worker_inbox_v1(text, boolean, integer, integer)",
  "public.worker_notification_mark_read_v1(text, uuid)",
  "public.worker_notification_mark_all_read_v1(text)",
  "public.worker_notification_admin_list_campaigns_v1(uuid, uuid, text, text, text, integer, integer)",
  "public.worker_notification_admin_get_campaign_v1(uuid, uuid, uuid)",
  "public.worker_notification_admin_create_campaign_v1(uuid, uuid, jsonb, text)",
  "public.worker_notification_admin_update_campaign_v1(uuid, uuid, uuid, integer, jsonb)",
  "public.worker_notification_admin_estimate_audience_v1(uuid, uuid, jsonb)",
  "public.worker_notification_admin_publish_campaign_v1(uuid, uuid, uuid, integer, timestamp with time zone)",
  "public.worker_notification_admin_cancel_campaign_v1(uuid, uuid, uuid, integer)",
  "public.worker_notification_admin_search_hot_jobs_v1(uuid, uuid, text, uuid, integer)",
  "public.worker_notification_admin_list_filter_options_v1(uuid, uuid)",
  "public.worker_notification_list_test_devices_internal_v1(uuid, uuid, text)",
  "public.worker_notification_claim_delivery_chunk_internal_v1(uuid, integer)",
  "public.worker_notification_record_delivery_results_internal_v1(uuid, jsonb, boolean)",
  "public.worker_notification_create_personal_internal_v1(jsonb)",
  "public.worker_notification_resolve_event_recipients_internal_v1(text, uuid)",
  "public.worker_notification_claim_due_scheduled_campaigns_internal_v1(integer)",
]);
export const WORKER_APP_NOTIFICATIONS_V2_INTERNAL_SIGNATURES = Object.freeze([
  "public.worker_notification__internal_is_valid_deep_link(text)",
  "public.worker_notification__internal_assert_admin_actor(uuid, uuid)",
  "public.worker_notification__internal_project_campaign(worker_notification_campaigns)",
  "public.worker_notification__internal_resolve_audience_devices(jsonb)",
]);
export const WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_MIGRATION_NAME =
  "20261231130000_worker_account_username_and_multi_login.sql";
export const WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_RPC_SIGNATURES = Object.freeze([
  "public.worker_account_set_username_admin(uuid, uuid, text)",
  "public.worker_account_check_username_available_admin(uuid, text, uuid, uuid)",
]);
export const WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_DIRECTORY_RETIRED_SIGNATURES = Object.freeze([
  "public.worker_identity_list_workers_filtered(uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean, boolean)",
]);
export const WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_DIRECTORY_ADDED_SIGNATURES = Object.freeze([
  "public.worker_identity_list_workers_filtered(uuid, text, uuid, text, text, text, integer, date, uuid, text, text, date, date, text, text, boolean, boolean, boolean)",
]);
export const WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_INTERNAL_SIGNATURES = Object.freeze([
  "public.worker_account__internal_assert_admin_or_bod_actor(uuid)",
  "public.worker_account__internal_assert_username_available(text, uuid, uuid)",
]);
export const UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_MIGRATION_NAME =
  "20270101100000_unified_project_pay_cycles_bcc_and_recruiter_aliases.sql";
export const UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_RPC_SIGNATURES = Object.freeze([
  "public.project_hub_update_pay_cycle_config_v1(uuid, uuid, text, integer, text, smallint, text, smallint, smallint, boolean, smallint, smallint[], smallint[], text, text)",
  "public.workday_payroll_list_project_pay_periods_v1(text, uuid, text, text, text, text)",
  "public.workday_payroll_upsert_project_pay_period_v1(text, uuid, text, text, text, date, date, text, boolean, uuid)",
  "public.workday_payroll_upsert_project_pay_subperiods_v1(text, uuid, uuid, jsonb)",
  "public.workday_payroll_list_bcc_profiles_v1(text, uuid, text, text, boolean)",
  "public.workday_payroll_upsert_bcc_profile_v1(text, uuid, uuid, text, text, text, text, jsonb, boolean, boolean)",
  "public.workday_payroll_resolve_recruiter_aliases_v1(text, uuid, text[], text, boolean)",
  "public.workday_payroll_upsert_recruiter_alias_v2(text, uuid, uuid, text, text, uuid, uuid, text, text, text, boolean)",
  "public.workday_payroll_create_bcc_batch_v2(text, uuid, uuid, uuid, text, uuid, text, text, text, bigint, text, text, text, jsonb, jsonb)",
]);
export const UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_INTERNAL_SIGNATURES = Object.freeze([
  "public.workday_payroll__internal_valid_weekdays(smallint[])",
  "public.workday_payroll__internal_guard_subperiod_bounds()",
  "public.workday_payroll__internal_guard_parent_period_bounds()",
  "public.workday_payroll__internal_seed_exact_recruiter_aliases()",
  "public.workday_payroll__internal_pay_period_json(project_pay_periods)",
  "public.workday_payroll__internal_bcc_profile_json(project_bcc_import_profiles)",
]);
export const WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_MIGRATION_NAME =
  "20270102100000_weekly_payroll_mode_switch_and_two_tier_evidence.sql";
export const WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_RPC_SIGNATURES = Object.freeze([
  "public.workday_payroll_list_weekly_candidates_v1(text, uuid, text, uuid, text)",
  "public.workday_payroll_submit_weekly_nomination_v1(text, uuid, text, uuid, boolean, jsonb, jsonb, text)",
  "public.workday_payroll_list_weekly_nominations_v1(text, uuid, text, uuid, uuid, text)",
  "public.workday_payroll_return_weekly_nomination_v1(text, uuid, uuid, text)",
  "public.workday_payroll_create_weekly_payslip_batch_v1(text, uuid, text, uuid, uuid, text, text, text, text, bigint, jsonb)",
  "public.worker_payroll_mode_get_switch_snapshot_v1(text, uuid, uuid)",
  "public.worker_payroll_mode_switch_v1(text, uuid, uuid, text, date, text)",
  "public.worker_payroll_mode_list_transitions_v1(text, uuid, text, uuid, integer)",
  "public.workday_payroll_add_payment_evidence_v1(text, uuid, uuid, text, text, text, text, integer, text, text, uuid[])",
  "public.workday_payroll_list_payment_evidences_v1(text, uuid, uuid)",
  "public.workday_payroll_get_payment_evidence_context_v1(text, uuid, uuid)",
  "public.workday_payroll_review_pm_proof_v1(text, uuid, uuid, text, uuid[], uuid, text)",
]);
export const WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_INTERNAL_SIGNATURES = Object.freeze([
  "public.workday_payroll__internal_guard_mode_transition_immutable()",
  "public.workday_payroll__internal_sync_nomination_row_active()",
  "public.workday_payroll__internal_entry_weekly_activity(uuid)",
  "public.workday_payroll__internal_eval_weekly_candidate(uuid, uuid, date)",
  "public.workday_payroll__internal_build_mode_switch_snapshot(uuid)",
  "public.workday_payroll__internal_batch_proof_progress(uuid)",
]);
export const UNIFIED_PAYROLL_LEDGER_WAVE3_MIGRATION_NAME =
  "20270103100000_unified_payroll_ledger_bank_vendor_and_branch_pnl.sql";
export const UNIFIED_PAYROLL_LEDGER_WAVE3_RPC_SIGNATURES = Object.freeze([
  "public.workday_payroll_get_unified_ledger_frame_v2(text, uuid, uuid)",
  "public.workday_payroll_list_deduction_items_v1(text, uuid, uuid, text)",
  "public.workday_payroll_upsert_deduction_items_v1(text, uuid, uuid, jsonb)",
  "public.workday_payroll_delete_deduction_item_v1(text, uuid, uuid)",
  "public.workday_payroll_set_advance_deduct_period_v1(text, uuid, uuid, text, text, text)",
  "public.workday_payroll_save_negative_carryover_disposition_v1(text, uuid, uuid, text, text)",
  "public.workday_payroll_import_unified_payslip_batch_v2(text, uuid, uuid, uuid, text, text, text, bigint, jsonb)",
  "public.workday_payroll_get_vendor_settlement_summary_v1(text, uuid, uuid, uuid)",
  "public.workday_payroll_get_bank_payout_list_v1(text, uuid, uuid, boolean)",
  "public.branch_finance_get_payroll_cashout_summary_v1(uuid, uuid, uuid, text)",
  "public.branch_finance_sync_payroll_period_v1(uuid, uuid, uuid, text)",
  "public.worker_portal_get_payslip_evidence_context_v1(text, uuid, uuid)",
]);
export const UNIFIED_PAYROLL_LEDGER_WAVE3_INTERNAL_SIGNATURES = Object.freeze([
  "public.workday_payroll__internal_resolve_entry_provider(uuid)",
  "public.workday_payroll__internal_period_worker_advances_v2(uuid)",
  "public.workday_payroll__internal_period_weekly_payouts(uuid)",
]);
export const BCC_RECONCILIATION_WAVE4_MIGRATION_NAME =
  "20270104100000_bcc_reconciliation_factory_code_and_bank_backfill.sql";
export const BCC_RECONCILIATION_WAVE4_RPC_SIGNATURES = Object.freeze([
  "public.workday_payroll_backfill_factory_codes_v1(text, uuid, uuid, jsonb, boolean)",
  "public.workday_payroll_get_bcc_reconciliation_diff_v1(text, uuid, uuid)",
  "public.workday_payroll_apply_bcc_offboarding_v1(text, uuid, uuid, jsonb, text)",
  "public.workday_payroll_preview_bank_backfill_v1(text, uuid, text, jsonb)",
  "public.workday_payroll_apply_bank_backfill_v1(text, uuid, text, jsonb, boolean)",
]);
export const BCC_RECONCILIATION_WAVE4_INTERNAL_SIGNATURES = Object.freeze([
  "public.workday_payroll__internal_is_valid_factory_code(text)",
  "public.workday_payroll__internal_resolve_vn_bank(text)",
  "public.workday_payroll__internal_assert_project_reconciler(text, uuid, text)",
]);
export const WORKER_GUEST_SELF_REGISTRATION_MIGRATION_NAME =
  "20270105100000_worker_guest_self_registration.sql";
export const WORKER_GUEST_SELF_REGISTRATION_RPC_SIGNATURES = Object.freeze([
  "public.worker_account_self_register_begin(text, text, text, text, text)",
  "public.worker_account_self_register_finalize(uuid, text, uuid)",
  "public.worker_account_self_register_fail(uuid, text, text)",
]);
export const WORKER_GUEST_SELF_REGISTRATION_INTERNAL_SIGNATURES = Object.freeze([
  "public.worker_portal__internal_worker_matches_phone(uuid, uuid, text)",
]);
export const WORKER_COMPLAINTS_AND_REFERRALS_RPC_SIGNATURES = Object.freeze([
  "public.worker_portal_list_complaints_v1(uuid, uuid, text, integer, integer)",
  "public.worker_portal_create_complaint_v1(uuid, uuid, text, text, text, uuid, boolean, jsonb, text, uuid)",
  "public.worker_portal_get_complaint_v1(uuid, uuid, uuid)",
  "public.worker_portal_add_complaint_message_v1(uuid, uuid, uuid, text, text)",
  "public.worker_portal_get_complaint_photo_meta_v1(uuid, uuid, uuid, uuid)",
  "public.worker_portal_get_referrals_v1(uuid, uuid, integer, integer)",
  "public.worker_portal_create_referral_v1(uuid, uuid, text, text, uuid, text, text)",
  "public.recruitment_post_public_portal_apply_v2(text, text, text, text, text)",
  "public.worker_portal_bi_get_complaints_access_v1(uuid, uuid)",
  "public.worker_portal_bi_list_complaints_v1(uuid, uuid, text, text, text, text, text, integer, integer)",
  "public.worker_portal_bi_get_complaint_v1(uuid, uuid, uuid)",
  "public.worker_portal_bi_update_complaint_v1(uuid, uuid, uuid, integer, text, text, boolean, text)",
  "public.worker_portal_bi_add_complaint_message_v1(uuid, uuid, uuid, text, text, text)",
  "public.worker_portal_bi_get_complaint_photo_meta_v1(uuid, uuid, uuid, uuid)",
  "public.worker_portal_bi_list_referrals_v1(uuid, uuid, text, text, text, text, integer, integer)",
]);
export const WORKER_COMPLAINTS_AND_REFERRALS_INTERNAL_SIGNATURES = Object.freeze([
  "public.worker_portal__internal_generate_referral_code()",
  "public.worker_portal__internal_trg_worker_accounts_referral_code()",
  "public.worker_portal__internal_mask_referral_phone(text)",
  "public.worker_portal__internal_worker_matches_phone(uuid, uuid, text)",
  "public.worker_portal__internal_derive_referral_progress(uuid)",
  "public.worker_portal__internal_resolve_bi_actor_access(uuid, uuid)",
  "public.worker_portal__internal_complaint_detail_json(worker_complaints, text)",
  "public.worker_portal__internal_route_referral_crm_cycle(jsonb, text, uuid, uuid, uuid, uuid, timestamp with time zone)",
]);
export const HR_BULLETINS_RPC_SIGNATURES = Object.freeze([
  "public.hr_bulletin_list_mobile_feed(uuid, uuid, text, integer, boolean, timestamp with time zone, uuid, integer)",
  "public.hr_bulletin_get_detail(uuid, uuid, uuid, boolean)",
  "public.hr_bulletin_mark_read(uuid, uuid, uuid)",
  "public.hr_bulletin_mark_all_read(uuid, uuid)",
  "public.hr_bulletin_get_attachment_content_meta(uuid, uuid, uuid, uuid)",
  "public.hr_bulletin_list_archive(uuid, uuid, date, date, text, text, text, uuid, text, integer, integer)",
  "public.hr_bulletin_create_admin(uuid, uuid, text, text, text, text, jsonb, text, boolean, text, text)",
  "public.hr_bulletin_update_admin(uuid, uuid, uuid, integer, text, text, text, text, jsonb, text, boolean, text, text)",
  "public.hr_bulletin_set_status_admin(uuid, uuid, uuid, text, integer, text, text)",
  "public.hr_bulletin_set_pinned_admin(uuid, uuid, uuid, boolean, integer, text, text)",
  "public.hr_bulletin_attach_file_admin(uuid, uuid, uuid, integer, uuid, text, text, text, text, bigint, text, integer, integer, integer, text, text, text)",
  "public.hr_bulletin_delete_attachment_admin(uuid, uuid, uuid, uuid, integer, text, text)",
]);
export const RETIRE_AI_REPORTS_MIGRATION_NAME =
  "20261121090000_retire_ai_reports_and_provider_config.sql";
export const RETIRED_AI_REPORTS_RPC_SIGNATURES = Object.freeze([
  "public.ai_provider_config_activate(text, integer, text)",
  "public.ai_provider_config_active()",
  "public.ai_provider_config_current(text)",
  "public.ai_provider_config_disable(text, integer, text)",
  "public.ai_provider_config_rejected(text, integer, text, text)",
  "public.ai_provider_config_save(text, integer, text, text, text, text, jsonb, text, text, text)",
  "public.ai_provider_config_test_result(text, integer, boolean, text, text)",
  "public.ai_provider_config_version(text, integer)",
  "public.ai_report_approve_revision(uuid, integer, text)",
  "public.ai_report_claim(text, integer, integer)",
  "public.ai_report_complete(uuid, uuid, jsonb, jsonb)",
  "public.ai_report_enqueue(text, jsonb, jsonb, text, text, text, text, jsonb, text, text, text, text, text, text, text, integer, text, integer)",
  "public.ai_report_fail(uuid, uuid, text, text, timestamptz, text)",
  "public.ai_report_history(text, text, integer)",
  "public.ai_report_mark_stage(uuid, uuid, text)",
  "public.ai_report_policy_context(text, integer)",
  "public.ai_report_record_usage(jsonb)",
  "public.ai_report_recover_stale(integer)",
  "public.ai_report_regenerate(uuid, text, text)",
  "public.ai_report_reject_revision(uuid, integer, text, text)",
  "public.ai_report_review_capability()",
  "public.ai_report_status(uuid)",
]);
export const F1_WORK_REPORTS_SERVICE_RPC_SIGNATURES = Object.freeze([
  "public.work_report_list_templates(uuid, uuid)",
  "public.work_report_get_template(uuid, uuid, uuid)",
  "public.work_report_create_template(uuid, uuid, text, text, text, text, jsonb, jsonb, text)",
  "public.work_report_update_template_draft(uuid, uuid, uuid, uuid, integer, text, text, text, jsonb, jsonb, text)",
  "public.work_report_clone_template_draft(uuid, uuid, uuid, integer, text)",
  "public.work_report_publish_template(uuid, uuid, uuid, uuid, integer, text)",
  "public.work_report_archive_template(uuid, uuid, uuid, integer, text)",
  "public.work_report_create_assignment(uuid, uuid, uuid, text, uuid, uuid, uuid[], text, boolean, integer, time without time zone, boolean, date, date, text)",
  "public.work_report_set_assignment_state(uuid, uuid, uuid, integer, text, text)",
  "public.work_report_ensure_obligations_for_window(uuid, uuid, date)",
  "public.work_report_change_obligation_status(uuid, uuid, uuid, integer, text, text, timestamp with time zone, text)",
  "public.work_report_list_my_obligations(uuid, uuid, text)",
  "public.work_report_get_submission(uuid, uuid, uuid)",
  "public.work_report_save_draft(uuid, uuid, uuid, jsonb, integer, text)",
  "public.work_report_submit(uuid, uuid, uuid, jsonb, integer, text)",
]);
export const S0_T1_C_TARGET_ROUTINE_PATTERN =
  "^(direct_entry_|worker_edit_history_|worker_account_|worker_portal_|worker_attendance_|worker_notification_|worker_payroll_mode_|work_report_|attendance_|branch_|asset_|org_department_|finance_|vendor_finance_|leave_management_|salary_advance_|hrp_sync_|ai_report_|ai_provider_config_|recruitment_|administrative_province_|industrial_park_|hr_bulletin_|partner_|crm_|push_device_|project_hub_|public_jobs_|approval_|workday_payroll_|accounting_kpi_|user_appearance_|(expand|replace|reject|upsert)_daily_recruitment|record_recruitment_source_failure_|set_updated_at$)";

export function migrationChecksum(text) {
  // Git may materialize SQL files as CRLF on Windows even though the same
  // committed migration was applied from an LF checkout. A migration's
  // identity must not change solely because of the checkout platform.
  const normalized = text.replace(/\r\n?/g, "\n");
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

function skipSqlTrivia(sql, offset) {
  while (offset < sql.length) {
    if (/\s/.test(sql[offset])) {
      offset += 1;
    } else if (sql.startsWith("--", offset)) {
      const newline = sql.indexOf("\n", offset + 2);
      offset = newline === -1 ? sql.length : newline + 1;
    } else if (sql.startsWith("/*", offset)) {
      let depth = 1;
      offset += 2;
      while (depth > 0 && offset < sql.length) {
        if (sql.startsWith("/*", offset)) {
          depth += 1;
          offset += 2;
        } else if (sql.startsWith("*/", offset)) {
          depth -= 1;
          offset += 2;
        } else {
          offset += 1;
        }
      }
      if (depth > 0) throw new Error("Unterminated SQL block comment");
    } else {
      break;
    }
  }
  return offset;
}

function sqlKeyword(statement, offset = 0) {
  const start = skipSqlTrivia(statement, offset);
  const match = /^[A-Za-z_][A-Za-z_0-9$]*/.exec(statement.slice(start));
  return match ? { value: match[0].toUpperCase(), end: start + match[0].length } : null;
}

function isOnlySqlKeyword(statement, expected) {
  const first = sqlKeyword(statement);
  return first?.value === expected && skipSqlTrivia(statement, first.end) === statement.length;
}

function splitTopLevelSqlStatements(sql) {
  const statements = [];
  let start = 0;
  let offset = 0;

  while (offset < sql.length) {
    if (sql.startsWith("--", offset)) {
      const newline = sql.indexOf("\n", offset + 2);
      offset = newline === -1 ? sql.length : newline + 1;
      continue;
    }
    if (sql.startsWith("/*", offset)) {
      offset = skipSqlTrivia(sql, offset);
      continue;
    }
    if (sql[offset] === "'") {
      const prefix = sql.slice(0, offset);
      const escapeString = /[Ee]$/.test(prefix) && !/[A-Za-z_0-9$]$/.test(prefix.slice(0, -1));
      offset += 1;
      let closed = false;
      while (offset < sql.length) {
        if (escapeString && sql[offset] === "\\") {
          offset += 2;
        } else if (sql.startsWith("''", offset)) {
          offset += 2;
        } else if (sql[offset] === "'") {
          offset += 1;
          closed = true;
          break;
        } else {
          offset += 1;
        }
      }
      if (!closed) throw new Error("Unterminated SQL string literal");
      continue;
    }
    if (sql[offset] === '"') {
      offset += 1;
      let closed = false;
      while (offset < sql.length) {
        if (sql.startsWith('""', offset)) {
          offset += 2;
        } else if (sql[offset] === '"') {
          offset += 1;
          closed = true;
          break;
        } else {
          offset += 1;
        }
      }
      if (!closed) throw new Error("Unterminated SQL quoted identifier");
      continue;
    }
    if (sql[offset] === "$") {
      const delimiter = /^\$[A-Za-z_][A-Za-z_0-9]*\$|^\$\$/.exec(sql.slice(offset))?.[0];
      if (delimiter) {
        const close = sql.indexOf(delimiter, offset + delimiter.length);
        if (close === -1) throw new Error("Unterminated SQL dollar-quoted body");
        offset = close + delimiter.length;
        continue;
      }
    }
    if (sql[offset] === ";") {
      statements.push({ text: sql.slice(start, offset), start, end: offset, terminated: true });
      start = offset + 1;
    }
    offset += 1;
  }

  statements.push({ text: sql.slice(start), start, end: sql.length, terminated: false });
  return statements.filter(({ text }) => sqlKeyword(text) !== null);
}

function isTransactionControl(statement) {
  const first = sqlKeyword(statement);
  if (!first) return false;
  if (["BEGIN", "COMMIT", "END", "ROLLBACK", "ABORT", "SAVEPOINT", "RELEASE"].includes(first.value)) {
    return true;
  }
  const second = sqlKeyword(statement, first.end)?.value;
  return (first.value === "START" && second === "TRANSACTION")
    || (first.value === "PREPARE" && second === "TRANSACTION");
}

export function migrationSqlForTransaction(sql) {
  const statements = splitTopLevelSqlStatements(sql);
  const first = statements[0];
  const last = statements.at(-1);
  const hasBegin = first && isTransactionControl(first.text);
  const hasCommit = last && isTransactionControl(last.text);
  const wrapperShape = first && last && statements.length > 2
    && isOnlySqlKeyword(first.text, "BEGIN")
    && isOnlySqlKeyword(last.text, "COMMIT")
    && first.terminated && last.terminated;
  const wrapped = wrapperShape
    && !statements.slice(1, -1).some(({ text }) => isTransactionControl(text));

  if (statements.some(({ text }) => isTransactionControl(text)) && !wrapped) {
    throw new Error(hasBegin || hasCommit
      ? "Migration transaction wrapper must be exactly BEGIN; ... COMMIT;"
      : "Unsupported transaction control in migration SQL");
  }
  return wrapped
    ? sql.slice(first.end + 1, last.start + skipSqlTrivia(last.text, 0))
    : sql;
}

export const POSTGREST_40001_GUARD_BASELINE_MIGRATION_NAME =
  "20261225171500_salary_advance_accountant_disbursement_and_cancel.sql";
export const HF_ELIMINATE_POSTGREST_40001_PT409_MIGRATION_NAME =
  "20261225173000_hf_eliminate_postgrest_40001_infinite_retry_pt409.sql";

export function stripSqlComments(sql) {
  let out = "";
  let offset = 0;

  while (offset < sql.length) {
    if (sql.startsWith("--", offset)) {
      const newline = sql.indexOf("\n", offset + 2);
      if (newline === -1) break;
      out += "\n";
      offset = newline + 1;
      continue;
    }
    if (sql.startsWith("/*", offset)) {
      let depth = 1;
      offset += 2;
      while (depth > 0 && offset < sql.length) {
        if (sql.startsWith("/*", offset)) {
          depth += 1;
          offset += 2;
        } else if (sql.startsWith("*/", offset)) {
          depth -= 1;
          offset += 2;
        } else {
          offset += 1;
        }
      }
      if (depth > 0) throw new Error("Unterminated SQL block comment");
      out += " ";
      continue;
    }
    if (
      sql[offset] === "$" &&
      (offset === 0 || !/[A-Za-z_0-9_$]/.test(sql[offset - 1]))
    ) {
      const delimiter = /^\$[A-Za-z_][A-Za-z_0-9]*\$|^\$\$/.exec(
        sql.slice(offset),
      )?.[0];
      if (delimiter) {
        const close = sql.indexOf(delimiter, offset + delimiter.length);
        if (close === -1) {
          throw new Error("Unterminated SQL dollar-quoted body");
        }
        const inner = sql.slice(offset + delimiter.length, close);
        out += `${delimiter}${stripSqlComments(inner)}${delimiter}`;
        offset = close + delimiter.length;
        continue;
      }
    }
    if (sql[offset] === "'") {
      const start = offset;
      const prefix = sql.slice(0, offset);
      const escapeString = /[Ee]$/.test(prefix) && !/[A-Za-z_0-9$]$/.test(prefix.slice(0, -1));
      let cursor = offset + 1;
      let closed = false;
      while (cursor < sql.length) {
        if (escapeString && sql[cursor] === "\\") {
          cursor += 2;
        } else if (sql.startsWith("''", cursor)) {
          cursor += 2;
        } else if (sql[cursor] === "'") {
          cursor += 1;
          closed = true;
          break;
        } else {
          cursor += 1;
        }
      }
      if (closed) {
        out += sql.slice(start, cursor);
        offset = cursor;
      } else {
        out += sql[offset];
        offset += 1;
      }
      continue;
    }
    if (sql[offset] === '"') {
      const start = offset;
      let cursor = offset + 1;
      let closed = false;
      while (cursor < sql.length) {
        if (sql.startsWith('""', cursor)) {
          cursor += 2;
        } else if (sql[cursor] === '"') {
          cursor += 1;
          closed = true;
          break;
        } else {
          cursor += 1;
        }
      }
      if (closed) {
        out += sql.slice(start, cursor);
        offset = cursor;
      } else {
        out += sql[offset];
        offset += 1;
      }
      continue;
    }
    out += sql[offset];
    offset += 1;
  }

  return out;
}

export function assertNoPostgrest40001ConflictSqlstate(name, sql) {
  if (
    typeof name !== "string" ||
    name <= POSTGREST_40001_GUARD_BASELINE_MIGRATION_NAME ||
    name === HF_ELIMINATE_POSTGREST_40001_PT409_MIGRATION_NAME
  ) {
    return;
  }
  const sqlWithoutComments = stripSqlComments(sql);
  if (/\berrcode\s*=\s*'+40001'+/i.test(sqlWithoutComments)) {
    throw new Error(
      `Forbidden ERRCODE = '40001' in ${name}: PostgREST 14.18 (hasql-transaction) retries SQLSTATE '40001' infinitely without returning HTTP 409. Use ERRCODE = 'PT409' for application conflicts instead.`,
    );
  }
}

export async function readMigrations(directory) {
  const names = (await readdir(directory))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  if (names.length === 0) {
    throw new Error(`No .sql migrations found in ${directory}`);
  }
  return Promise.all(names.map(async (name) => {
    const sql = await readFile(path.join(directory, name), "utf8");
    if (sql.trim() === "") throw new Error(`Migration is empty: ${name}`);
    try {
      migrationSqlForTransaction(sql);
    } catch (error) {
      throw new Error(`Invalid transaction wrapper in ${name}: ${error.message}`, { cause: error });
    }
    assertNoPostgrest40001ConflictSqlstate(name, sql);
    return { name, sql, checksum: migrationChecksum(sql) };
  }));
}

export function extractS0T1CAllowlistSignatures(migrationSql) {
  return [...migrationSql.matchAll(/^\s+'(public\.[^']+)'[,]?$/gm)].map(
    (match) => match[1],
  );
}

/**
 * Build the applied-migration feature flags for S0-T1-C allowlist derivation
 * from the target database's `public.schema_migrations` map (or Set of names).
 */
export function buildS0T1CAppliedFlags(appliedMapOrSet) {
  const has = (name) =>
    appliedMapOrSet instanceof Map || appliedMapOrSet instanceof Set
      ? appliedMapOrSet.has(name)
      : Boolean(appliedMapOrSet && appliedMapOrSet[name]);

  return {
    r1_2Applied: has(R1_2_MIGRATION_NAME),
    f1WorkReportsApplied: has(F1_WORK_REPORTS_MIGRATION_NAME),
    f1AssignmentOptionsApplied: has(F1_WORK_REPORTS_ASSIGNMENT_OPTIONS_MIGRATION_NAME),
    f1AssignmentTrackingApplied: has(F1_WORK_REPORTS_ASSIGNMENT_TRACKING_MIGRATION_NAME),
    f1_5AnalyticsApplied: has(F1_5_WORK_REPORTS_ANALYTICS_MIGRATION_NAME),
    f2ReviewAndDelegationApplied: has(F2_WORK_REPORTS_REVIEW_AND_DELEGATION_MIGRATION_NAME),
    wf01WorkforceSnapshotApplied:
      has(WF01_WORKFORCE_SNAPSHOT_MIGRATION_NAME) ||
      has(WF02_WORKFORCE_BALANCE_WAITING_MIGRATION_NAME) ||
      has(WF03_WORKFORCE_TENURE_RETENTION_MIGRATION_NAME),
    projectTeamScopeSearchApplied: has(PROJECT_TEAM_SCOPE_SEARCH_MIGRATION_NAME),
    duplicateCccdSelfServiceApplied: has(DUPLICATE_CCCD_SELF_SERVICE_MIGRATION_NAME),
    workReportsReaderContractApplied: has(WORK_REPORTS_READER_CONTRACT_MIGRATION_NAME),
    attendanceWp1Applied: has(ATTENDANCE_WP1_MIGRATION_NAME),
    attendanceAdminReportApplied: has(ATTENDANCE_ADMIN_REPORT_MIGRATION_NAME),
    offboardingReportApplied: has(OFFBOARDING_REPORT_MIGRATION_NAME),
    asyncDocumentsAttendancePhotoApplied: has(ASYNC_DOCUMENTS_ATTENDANCE_PHOTO_MIGRATION_NAME),
    hfOffboardingSuppressionAndAttendanceFilterApplied: has(
      HF_OFFBOARDING_SUPPRESSION_AND_ATTENDANCE_FILTER_MIGRATION_NAME,
    ),
    attendanceSelfHistoryApplied: has(ATTENDANCE_SELF_HISTORY_MIGRATION_NAME),
    orgShell01DepartmentsApplied: has(ORG_SHELL_01_DEPARTMENTS_MIGRATION_NAME),
    vfin01BackendApplied: has(VFIN_01_BACKEND_MIGRATION_NAME),
    hfWorkReportsGroupsAndAnalyticsOptionsApplied: has(
      HF_WORK_REPORTS_GROUPS_AND_ANALYTICS_OPTIONS_MIGRATION_NAME,
    ),
    vfin02ProjectLedgersApplied: has(VFIN_02_PROJECT_LEDGERS_MIGRATION_NAME),
    hfVfin02ImplicitVendorProjectApplied: has(
      HF_VFIN_02_IMPLICIT_VENDOR_PROJECT_MIGRATION_NAME,
    ),
    vfin03ContractTypeLedgersApplied: has(VFIN_03_CONTRACT_TYPE_LEDGERS_MIGRATION_NAME),
    cccdQrAsyncStage1Applied: has(CCCD_QR_ASYNC_STAGE1_MIGRATION_NAME),
    preWave2CccdReviewApplied: has(PRE_WAVE2_CCCD_REVIEW_MIGRATION_NAME),
    cccdReviewManualResolutionApplied: has(CCCD_REVIEW_MANUAL_RESOLUTION_MIGRATION_NAME),
    workReportsAndroidSyncAndUxApplied: has(WORK_REPORTS_ANDROID_SYNC_AND_UX_MIGRATION_NAME),
    adminLinkExistingPersonnelAccountApplied: has(
      ADMIN_LINK_EXISTING_PERSONNEL_ACCOUNT_MIGRATION_NAME,
    ),
    leaveManagementWp1Applied: has(LEAVE_MANAGEMENT_WP1_MIGRATION_NAME),
    leaveAdminAccountStatusFilterApplied: has(LEAVE_ADMIN_ACCOUNT_STATUS_FILTER_MIGRATION_NAME),
    salaryAdvanceWp1Applied: has(SALARY_ADVANCE_WP1_MIGRATION_NAME),
    hfSalaryAdvanceActorDisplayNameApplied: has(
      HF_SALARY_ADVANCE_ACTOR_DISPLAY_NAME_MIGRATION_NAME,
    ),
    hfSalaryAdvanceVendorExclusionAndWorkerHistoryApplied: has(
      HF_SALARY_ADVANCE_VENDOR_EXCLUSION_AND_WORKER_HISTORY_MIGRATION_NAME,
    ),
    hfSalaryAdvancePmWorkerHistoryApplied: has(
      HF_SALARY_ADVANCE_PM_WORKER_HISTORY_MIGRATION_NAME,
    ),
    hfDuplicateCccdResignedWithdrawAndWorkerFiltersApplied: has(
      HF_DUPLICATE_CCCD_RESIGNED_WITHDRAW_AND_WORKER_FILTERS_MIGRATION_NAME,
    ),
    dashboardDetailedRecruitmentMatrixCatalogApplied: has(
      DASHBOARD_DETAILED_RECRUITMENT_MATRIX_CATALOG_MIGRATION_NAME,
    ),
    workerEditHistoryAdminApplied: has(WORKER_EDIT_HISTORY_ADMIN_MIGRATION_NAME),
    attendanceMonthlyMatrixBranchesProjectCoordsApplied: has(
      ATTENDANCE_MONTHLY_MATRIX_BRANCHES_PROJECT_COORDS_MIGRATION_NAME,
    ),
    attendanceSlotPolicyAndFourSlotMatrixApplied: has(
      ATTENDANCE_SLOT_POLICY_AND_FOUR_SLOT_MATRIX_MIGRATION_NAME,
    ),
    attendanceFlexibleSlotPolicyApplied: has(ATTENDANCE_FLEXIBLE_SLOT_POLICY_MIGRATION_NAME),
    attendanceExplanationsWave2Applied: has(ATTENDANCE_EXPLANATIONS_WAVE2_MIGRATION_NAME),
    attendanceMultiSlotPolicyProfilesApplied: has(
      ATTENDANCE_MULTI_SLOT_POLICY_PROFILES_MIGRATION_NAME,
    ),
    workerDirectoryLaborTypeFilterApplied: has(WORKER_DIRECTORY_LABOR_TYPE_FILTER_MIGRATION_NAME),
    vfin04SharedVendorAdvanceApplied: has(VFIN_04_SHARED_VENDOR_ADVANCE_MIGRATION_NAME),
    vfin05CombinedPaymentOffsetApplied: has(VFIN_05_COMBINED_PAYMENT_OFFSET_MIGRATION_NAME),
    t1aHotfixWorkerDetailAndSalaryAdvanceAccessApplied: has(
      T1A_HOTFIX_WORKER_DETAIL_AND_SALARY_ADVANCE_ACCESS_MIGRATION_NAME,
    ),
    recruitmentLocationCatalogApplied: has(RECRUITMENT_LOCATION_CATALOG_MIGRATION_NAME),
    recruitmentPostsApplied: has(RECRUITMENT_POSTS_MIGRATION_NAME),
    recruitmentPostListMineApplied: has(RECRUITMENT_POST_LIST_MINE_MIGRATION_NAME),
    recruitmentPostPublicFeedV1Applied: has(RECRUITMENT_POST_PUBLIC_FEED_V1_MIGRATION_NAME),
    recruitmentPostListWithFacetsApplied: has(RECRUITMENT_POST_LIST_WITH_FACETS_MIGRATION_NAME),
    wp2aEffectiveAccessShadowApplied: has(WP2A_EFFECTIVE_ACCESS_SHADOW_MIGRATION_NAME),
    wp3bPersonAccountOrgApplied: has(WP3B_PERSON_ACCOUNT_ORG_MIGRATION_NAME),
    wp5b1RoleEffectiveAccessApplied: has(WP5B1_ROLE_EFFECTIVE_ACCESS_MIGRATION_NAME),
    wp7bAttendanceOrgScopeApplied: has(WP7B_ATTENDANCE_ORG_SCOPE_MIGRATION_NAME),
    wp8dNavReadonlyApplied: has(WP8D_NAV_READONLY_MIGRATION_NAME),
    retireAiReportsApplied: has(RETIRE_AI_REPORTS_MIGRATION_NAME),
    wp13Pr0BackendFiltersOptionalReasonApplied: has(
      WP13_PR0_BACKEND_FILTERS_OPTIONAL_REASON_MIGRATION_NAME,
    ),
    pr28UnifiedUserDirectoryReaderApplied: has(
      PR28_UNIFIED_USER_DIRECTORY_READER_MIGRATION_NAME,
    ),
    pr28PermissionGroupsFoundationApplied: has(
      PR28_PERMISSION_GROUPS_FOUNDATION_MIGRATION_NAME,
    ),
    pr28CleanupApplied: has(PR28_CLEANUP_MIGRATION_NAME),
    hfWorkerEditHistoryNamesAndEmployeeCodeApplied: has(
      HF_WORKER_EDIT_HISTORY_NAMES_AND_EMPLOYEE_CODE_MIGRATION_NAME,
    ),
    hfBlockMoveUnassignTeamLeaderApplied: has(
      HF_BLOCK_MOVE_UNASSIGN_TEAM_LEADER_MIGRATION_NAME,
    ),
    vendorReferrerAttributionApplied: has(
      VENDOR_REFERRER_ATTRIBUTION_MIGRATION_NAME,
    ),
    retireVendorReferrerFlowApplied: has(
      RETIRE_VENDOR_REFERRER_FLOW_MIGRATION_NAME,
    ),
    assignmentAccessProbeApplied: has(WORK_REPORT_ASSIGNMENT_ACCESS_PROBE_MIGRATION_NAME),
    hrBulletinsApplied: has(HR_BULLETINS_MIGRATION_NAME),
    publicJobsApplied: has(PUBLIC_JOBS_PORTAL_MIGRATION_NAME),
    publicJobApplicationsApplied: has(PUBLIC_JOB_APPLICATIONS_MIGRATION_NAME),
    collaboratorsCatalogApplied: has(COLLABORATORS_CATALOG_MIGRATION_NAME),
    partnerAccountsAndVendorPortalApplied: has(
      PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_MIGRATION_NAME,
    ),
    partnerVendorFinancePortalApplied: has(
      PARTNER_VENDOR_FINANCE_PORTAL_MIGRATION_NAME,
    ),
    workerAccountProvisioningAuthzApplied: has(
      WORKER_ACCOUNT_PROVISIONING_AUTHZ_MIGRATION_NAME,
    ),
    workerPortalPhase1AccountsAndLinksApplied: has(
      WORKER_PORTAL_PHASE1_ACCOUNTS_AND_LINKS_MIGRATION_NAME,
    ),
    workerAttendanceDot2Applied: has(
      WORKER_ATTENDANCE_MIGRATION_NAME,
    ),
    workerDirectoryAccountActionsApplied: has(WORKER_DIRECTORY_ACCOUNT_ACTIONS_MIGRATION_NAME),
    workerPortalQuickApplyContactApplied: has(
      WORKER_PORTAL_QUICK_APPLY_CONTACT_MIGRATION_NAME,
    ),
    reportingOverviewApiApplied: has(REPORTING_OVERVIEW_API_MIGRATION_NAME),
    financeV2RpcsApplied: has(FINANCE_V2_RPCS_MIGRATION_NAME),
    financeV2UatFixApplied: has(FINANCE_V2_UAT_FIX_MIGRATION_NAME),
    workerAttendanceReconciliationReportApplied: has(
      WORKER_ATTENDANCE_RECONCILIATION_REPORT_MIGRATION_NAME,
    ),
    workerAttendanceMidShiftTransferApplied: has(
      WORKER_ATTENDANCE_MID_SHIFT_TRANSFER_MIGRATION_NAME,
    ),
    workerIdentityR3RootAccountApplied: has(
      WORKER_IDENTITY_R3_ROOT_ACCOUNT_MIGRATION_NAME,
    ),
    hrpTechFixesSessionPmFilterApplied: has(
      HRP_TECH_FIXES_SESSION_PM_FILTER_MIGRATION_NAME,
    ),
    eliminateDuplicateCccdApplied: has(
      ELIMINATE_DUPLICATE_CCCD_MIGRATION_NAME,
    ),
    crmV1FoundationApplied: has(CRM_V1_FOUNDATION_MIGRATION_NAME),
    crmV1Phase2Applied: has(CRM_V1_PHASE2_MIGRATION_NAME),
    crmV1Phase3OmnichannelApplied: has(CRM_V1_PHASE3_OMNICHANNEL_MIGRATION_NAME),
    crmV1Phase4DispatchApplied: has(CRM_V1_PHASE4_DISPATCH_MIGRATION_NAME),
    crmV1Offboarding3SourcesApplied: has(CRM_V1_OFFBOARDING_3_SOURCES_MIGRATION_NAME),
    crmV1Hotfix2Applied: has(CRM_V1_HOTFIX2_MIGRATION_NAME),
    crmV1UnifiedPoolApplied: has(CRM_V1_UNIFIED_POOL_MIGRATION_NAME),
    vendorFinanceEntriesBatchApplied: has(VENDOR_FINANCE_ENTRIES_BATCH_MIGRATION_NAME),
    vendorFinanceExplicitPeriodApplied: has(VENDOR_FINANCE_EXPLICIT_PERIOD_MIGRATION_NAME),
    vendorFinanceAutoPeriodEditDeleteApplied: has(
      VENDOR_FINANCE_AUTO_PERIOD_EDIT_DELETE_MIGRATION_NAME,
    ),
    vendorFinanceListPeriodMetricsApplied: has(
      VENDOR_FINANCE_LIST_PERIOD_METRICS_MIGRATION_NAME,
    ),
    crmQldaHandoffApplied: has(CRM_QLDA_HANDOFF_MIGRATION_NAME),
    crmPendingIntakeMismatchApplied: has(CRM_PENDING_INTAKE_MISMATCH_MIGRATION_NAME),
    crmDisputeQldaAndResolverApplied: has(CRM_DISPUTE_QLDA_AND_RESOLVER_MIGRATION_NAME),
    workerStatusReopenAndClosedOverlapApplied: has(
      WORKER_STATUS_REOPEN_AND_CLOSED_OVERLAP_MIGRATION_NAME,
    ),
    crmOaFbAdsAttributionApplied: has(CRM_OA_FB_ADS_ATTRIBUTION_MIGRATION_NAME),
    pendingIntakeCancelAndBatchViewApplied: has(
      PENDING_INTAKE_CANCEL_AND_BATCH_VIEW_MIGRATION_NAME,
    ),
    projectHub360Applied: has(PROJECT_HUB_360_MIGRATION_NAME),
    projectHub360MediaApplied: has(PROJECT_HUB_360_MEDIA_MIGRATION_NAME),
    securityAuditHardeningApplied: has(SECURITY_AUDIT_HARDENING_MIGRATION_NAME),
    botReportingRecruitmentSummaryApplied: has(
      BOT_REPORTING_RECRUITMENT_SUMMARY_MIGRATION_NAME,
    ),
    botReportingExecutiveSuiteApplied: has(
      BOT_REPORTING_EXECUTIVE_SUITE_MIGRATION_NAME,
    ),
    crmPushNotificationsApplied: has(
      CRM_PUSH_NOTIFICATIONS_MIGRATION_NAME,
    ),
    crmVendorOffboardingPmHybridApplied: has(
      CRM_VENDOR_OFFBOARDING_PM_HYBRID_MIGRATION_NAME,
    ),
    crmTelesaleAndPoolCleanupApplied: has(
      CRM_TELESALE_AND_POOL_CLEANUP_MIGRATION_NAME,
    ),
    approvalHubPhase1Applied: has(
      APPROVAL_HUB_PHASE1_MIGRATION_NAME,
    ),
    approvalHubPhase2Applied: has(
      APPROVAL_HUB_PHASE2_MIGRATION_NAME,
    ),
    workdayPayrollPhase3Applied: has(
      WORKDAY_PAYROLL_PHASE3_MIGRATION_NAME,
    ),
    approvalWorkdayPhase4aApplied: has(
      APPROVAL_WORKDAY_PHASE4A_MIGRATION_NAME,
    ),
    approvalWorkdayPhase5Applied: has(
      APPROVAL_WORKDAY_PHASE5_MIGRATION_NAME,
    ),
    workerComplaintsAndReferralsApplied: has(
      WORKER_COMPLAINTS_AND_REFERRALS_MIGRATION_NAME,
    ),
    workerComplaintsGovernanceV2Applied: has(
      WORKER_COMPLAINTS_GOVERNANCE_V2_MIGRATION_NAME,
    ),
    jobsContactPhoneAndFinanceFixesApplied: has(
      JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_MIGRATION_NAME,
    ),
    userPersonalAppearancePreferencesApplied: has(
      USER_PERSONAL_APPEARANCE_PREFERENCES_MIGRATION_NAME,
    ),
    branch360Phase1Applied: has(
      BRANCH_360_PHASE1_MIGRATION_NAME,
    ),
    branch360Phase2And3Applied: has(
      BRANCH_360_PHASE2_AND_3_MIGRATION_NAME,
    ),
    branch360Phase4And5Applied: has(
      BRANCH_360_PHASE4_AND_5_MIGRATION_NAME,
    ),
    vendorFinanceTaxLedgerApplied: has(
      VENDOR_FINANCE_TAX_LEDGER_MIGRATION_NAME,
    ),
    approvalAdminTemplateToggleAndDeleteVersionApplied: has(
      APPROVAL_ADMIN_TEMPLATE_TOGGLE_AND_DELETE_VERSION_MIGRATION_NAME,
    ),
    approvalCustomApproverGroupsApplied: has(
      APPROVAL_CUSTOM_APPROVER_GROUPS_MIGRATION_NAME,
    ),
    crmMultiFanpageBranchRoutingApplied: has(
      CRM_MULTI_FANPAGE_BRANCH_ROUTING_MIGRATION_NAME,
    ),
    assetsUxUpgradesApplied: has(
      ASSETS_UX_UPGRADES_MIGRATION_NAME,
    ),
    workerBankQrApplied: has(
      WORKER_BANK_QR_MIGRATION_NAME,
    ),
    adminDeleteEpisodeApplied: has(
      ADMIN_DELETE_EPISODE_MIGRATION_NAME,
    ),
    salaryAdvanceAdminBodEditApplied: has(
      SALARY_ADVANCE_ADMIN_BOD_EDIT_MIGRATION_NAME,
    ),
    salaryAdvanceDisbursingAccountantsApplied: has(
      SALARY_ADVANCE_DISBURSING_ACCOUNTANTS_MIGRATION_NAME,
    ),
    salaryAdvanceDisbursementBatchesApplied: has(
      SALARY_ADVANCE_DISBURSEMENT_BATCHES_MIGRATION_NAME,
    ),
    workerPortalSalaryAdvancesApplied: has(
      WORKER_PORTAL_SALARY_ADVANCES_MIGRATION_NAME,
    ),
    crmReturnedToWorkSyncAndAuditApplied: has(
      CRM_RETURNED_TO_WORK_SYNC_AND_AUDIT_MIGRATION_NAME,
    ),
    leaveApprovalInboxFiltersAndHistoryApplied: has(
      LEAVE_APPROVAL_INBOX_FILTERS_AND_HISTORY_MIGRATION_NAME,
    ),
    directEntryPermanentOver90dAuditApplied: has(
      DIRECT_ENTRY_PERMANENT_OVER_90D_AUDIT_MIGRATION_NAME,
    ),
    crmBranchLeaderHardScopingApplied: has(
      CRM_BRANCH_LEADER_HARD_SCOPING_MIGRATION_NAME,
    ),
    crmBranchOffboardingRecallApplied: has(
      CRM_BRANCH_OFFBOARDING_RECALL_MIGRATION_NAME,
    ),
    projectPayrollScheduleAndWorkdayCheckApplied: has(
      PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_MIGRATION_NAME,
    ),
    projectPayrollPayslipsAndAdvanceReconcileApplied: has(
      PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_MIGRATION_NAME,
    ),
    accountingKpiQuantitativeEngineApplied: has(
      ACCOUNTING_KPI_QUANTITATIVE_ENGINE_MIGRATION_NAME,
    ),
    workerAppNotificationsV2Applied: has(
      WORKER_APP_NOTIFICATIONS_V2_MIGRATION_NAME,
    ),
    workerAccountUsernameAndMultiLoginApplied: has(
      WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_MIGRATION_NAME,
    ),
    unifiedProjectPayCyclesBccAliasesApplied: has(
      UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_MIGRATION_NAME,
    ),
    weeklyPayrollModeSwitchAndEvidenceApplied: has(
      WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_MIGRATION_NAME,
    ),
    unifiedPayrollLedgerWave3Applied: has(
      UNIFIED_PAYROLL_LEDGER_WAVE3_MIGRATION_NAME,
    ),
    bccReconciliationWave4Applied: has(
      BCC_RECONCILIATION_WAVE4_MIGRATION_NAME,
    ),
    workerGuestSelfRegistrationApplied: has(
      WORKER_GUEST_SELF_REGISTRATION_MIGRATION_NAME,
    ),
  };
}

/**
 * Derive the canonical `service_role` RPC allowlist dynamically from migration #124 SQL
 * plus whichever post-S0 migrations are present in `flagsOrAppliedMap`.
 * Never hardcodes a permanent routine count.
 */
export function buildExpectedS0T1CAllowlist(migrationSql, flagsOrAppliedMap = {}) {
  const flags =
    flagsOrAppliedMap instanceof Map || flagsOrAppliedMap instanceof Set
      ? buildS0T1CAppliedFlags(flagsOrAppliedMap)
      : flagsOrAppliedMap;

  const {
    r1_2Applied = false,
    f1WorkReportsApplied = false,
    f1AssignmentOptionsApplied = false,
    f1AssignmentTrackingApplied = false,
    f1_5AnalyticsApplied = false,
    f2ReviewAndDelegationApplied = false,
    wf01WorkforceSnapshotApplied = false,
    projectTeamScopeSearchApplied = false,
    duplicateCccdSelfServiceApplied = false,
    workReportsReaderContractApplied = false,
    attendanceWp1Applied = false,
    attendanceAdminReportApplied = false,
    offboardingReportApplied = false,
    asyncDocumentsAttendancePhotoApplied = false,
    hfOffboardingSuppressionAndAttendanceFilterApplied = false,
    attendanceSelfHistoryApplied = false,
    orgShell01DepartmentsApplied = false,
    vfin01BackendApplied = false,
    hfWorkReportsGroupsAndAnalyticsOptionsApplied = false,
    vfin02ProjectLedgersApplied = false,
    hfVfin02ImplicitVendorProjectApplied = false,
    vfin03ContractTypeLedgersApplied = false,
    cccdQrAsyncStage1Applied = false,
    preWave2CccdReviewApplied = false,
    cccdReviewManualResolutionApplied = false,
    workReportsAndroidSyncAndUxApplied = false,
    adminLinkExistingPersonnelAccountApplied = false,
    leaveManagementWp1Applied = false,
    leaveAdminAccountStatusFilterApplied = false,
    salaryAdvanceWp1Applied = false,
    hfSalaryAdvanceActorDisplayNameApplied = false,
    hfSalaryAdvanceVendorExclusionAndWorkerHistoryApplied = false,
    hfSalaryAdvancePmWorkerHistoryApplied = false,
    hfDuplicateCccdResignedWithdrawAndWorkerFiltersApplied = false,
    dashboardDetailedRecruitmentMatrixCatalogApplied = false,
    workerEditHistoryAdminApplied = false,
    attendanceMonthlyMatrixBranchesProjectCoordsApplied = false,
    attendanceSlotPolicyAndFourSlotMatrixApplied = false,
    attendanceFlexibleSlotPolicyApplied = false,
    attendanceExplanationsWave2Applied = false,
    attendanceMultiSlotPolicyProfilesApplied = false,
    workerDirectoryLaborTypeFilterApplied = false,
    vfin04SharedVendorAdvanceApplied = false,
    vfin05CombinedPaymentOffsetApplied = false,
    t1aHotfixWorkerDetailAndSalaryAdvanceAccessApplied = false,
    recruitmentLocationCatalogApplied = false,
    recruitmentPostsApplied = false,
    recruitmentPostListMineApplied = false,
    recruitmentPostPublicFeedV1Applied = false,
    recruitmentPostListWithFacetsApplied = false,
    wp2aEffectiveAccessShadowApplied = false,
    wp3bPersonAccountOrgApplied = false,
    wp5b1RoleEffectiveAccessApplied = false,
    wp7bAttendanceOrgScopeApplied = false,
    wp8dNavReadonlyApplied = false,
    retireAiReportsApplied = false,
    wp13Pr0BackendFiltersOptionalReasonApplied = false,
    pr28UnifiedUserDirectoryReaderApplied = false,
    pr28PermissionGroupsFoundationApplied = false,
    pr28CleanupApplied = false,
    hfWorkerEditHistoryNamesAndEmployeeCodeApplied = false,
    hfBlockMoveUnassignTeamLeaderApplied = false,
    vendorReferrerAttributionApplied = false,
    retireVendorReferrerFlowApplied = false,
    assignmentAccessProbeApplied = false,
    hrBulletinsApplied = false,
    publicJobsApplied = false,
    publicJobApplicationsApplied = false,
    collaboratorsCatalogApplied = false,
    partnerAccountsAndVendorPortalApplied = false,
    partnerVendorFinancePortalApplied = false,
    workerAccountProvisioningAuthzApplied = false,
    workerPortalPhase1AccountsAndLinksApplied = false,
    workerAttendanceDot2Applied = false,
    workerDirectoryAccountActionsApplied = false,
    workerPortalQuickApplyContactApplied = false,
    reportingOverviewApiApplied = false,
    financeV2RpcsApplied = false,
    financeV2UatFixApplied = false,
    workerAttendanceReconciliationReportApplied = false,
    workerAttendanceMidShiftTransferApplied = false,
    workerIdentityR3RootAccountApplied = false,
    hrpTechFixesSessionPmFilterApplied = false,
    eliminateDuplicateCccdApplied = false,
    crmV1FoundationApplied = false,
    crmV1Phase2Applied = false,
    crmV1Phase3OmnichannelApplied = false,
    crmV1Phase4DispatchApplied = false,
    crmV1Offboarding3SourcesApplied = false,
    crmV1Hotfix2Applied = false,
    crmV1UnifiedPoolApplied = false,
    vendorFinanceEntriesBatchApplied = false,
    vendorFinanceExplicitPeriodApplied = false,
    vendorFinanceAutoPeriodEditDeleteApplied = false,
    vendorFinanceListPeriodMetricsApplied = false,
    crmQldaHandoffApplied = false,
    crmPendingIntakeMismatchApplied = false,
    crmDisputeQldaAndResolverApplied = false,
    pendingIntakeCancelAndBatchViewApplied = false,
    projectHub360Applied = false,
    projectHub360MediaApplied = false,
    securityAuditHardeningApplied = false,
    crmPushNotificationsApplied = false,
    crmVendorOffboardingPmHybridApplied = false,
    crmTelesaleAndPoolCleanupApplied = false,
    approvalHubPhase1Applied = false,
    approvalHubPhase2Applied = false,
    workdayPayrollPhase3Applied = false,
    approvalWorkdayPhase4aApplied = false,
    approvalWorkdayPhase5Applied = false,
    workerComplaintsAndReferralsApplied = false,
    workerComplaintsGovernanceV2Applied = false,
    jobsContactPhoneAndFinanceFixesApplied = false,
    userPersonalAppearancePreferencesApplied = false,
    branch360Phase1Applied = false,
    branch360Phase2And3Applied = false,
    branch360Phase4And5Applied = false,
    vendorFinanceTaxLedgerApplied = false,
    approvalAdminTemplateToggleAndDeleteVersionApplied = false,
    approvalCustomApproverGroupsApplied = false,
    crmMultiFanpageBranchRoutingApplied = false,
    assetsUxUpgradesApplied = false,
    workerBankQrApplied = false,
    adminDeleteEpisodeApplied = false,
    salaryAdvanceAdminBodEditApplied = false,
    salaryAdvanceDisbursingAccountantsApplied = false,
    salaryAdvanceDisbursementBatchesApplied = false,
    workerPortalSalaryAdvancesApplied = false,
    crmReturnedToWorkSyncAndAuditApplied = false,
    leaveApprovalInboxFiltersAndHistoryApplied = false,
    directEntryPermanentOver90dAuditApplied = false,
    crmBranchLeaderHardScopingApplied = false,
    crmBranchOffboardingRecallApplied = false,
    projectPayrollScheduleAndWorkdayCheckApplied = false,
    projectPayrollPayslipsAndAdvanceReconcileApplied = false,
    accountingKpiQuantitativeEngineApplied = false,
    workerAppNotificationsV2Applied = false,
    workerAccountUsernameAndMultiLoginApplied = false,
    unifiedProjectPayCyclesBccAliasesApplied = false,
    weeklyPayrollModeSwitchAndEvidenceApplied = false,
    unifiedPayrollLedgerWave3Applied = false,
    bccReconciliationWave4Applied = false,
    workerGuestSelfRegistrationApplied = false,
  } = flags ?? {};

  const rawBaseAllowlist = extractS0T1CAllowlistSignatures(migrationSql);
  if (rawBaseAllowlist.length === 0) {
    return [];
  }
  const baseAllowlist = retireAiReportsApplied
    ? rawBaseAllowlist.filter((sig) => !RETIRED_AI_REPORTS_RPC_SIGNATURES.includes(sig))
    : rawBaseAllowlist;

  return [
    ...baseAllowlist,
    ...(r1_2Applied ? [R1_2_SERVICE_RPC_SIGNATURE] : []),
    ...(f1WorkReportsApplied ? F1_WORK_REPORTS_SERVICE_RPC_SIGNATURES : []),
    ...(f1AssignmentOptionsApplied ? [F1_WORK_REPORTS_ASSIGNMENT_OPTIONS_RPC_SIGNATURE] : []),
    ...(f1AssignmentTrackingApplied ? [F1_WORK_REPORTS_ASSIGNMENT_TRACKING_RPC_SIGNATURE] : []),
    ...(f1_5AnalyticsApplied ? F1_5_WORK_REPORTS_ANALYTICS_RPC_SIGNATURES : []),
    ...(f2ReviewAndDelegationApplied ? F2_WORK_REPORTS_REVIEW_AND_DELEGATION_RPC_SIGNATURES : []),
    ...(wf01WorkforceSnapshotApplied ? [WF01_WORKFORCE_SNAPSHOT_RPC_SIGNATURE] : []),
    ...(projectTeamScopeSearchApplied ? [PROJECT_TEAM_SCOPE_SEARCH_RPC_SIGNATURE] : []),
    ...(duplicateCccdSelfServiceApplied ? DUPLICATE_CCCD_SELF_SERVICE_RPC_SIGNATURES : []),
    ...(workReportsReaderContractApplied ? WORK_REPORTS_READER_CONTRACT_RPC_SIGNATURES : []),
    ...(attendanceWp1Applied ? ATTENDANCE_WP1_RPC_SIGNATURES : []),
    ...(attendanceAdminReportApplied ? ATTENDANCE_ADMIN_REPORT_RPC_SIGNATURES : []),
    ...(offboardingReportApplied ? OFFBOARDING_REPORT_RPC_SIGNATURES : []),
    ...(asyncDocumentsAttendancePhotoApplied
      ? [ASYNC_DOCUMENTS_ATTENDANCE_PHOTO_RPC_SIGNATURE]
      : []),
    ...(hfOffboardingSuppressionAndAttendanceFilterApplied
      ? HF_OFFBOARDING_SUPPRESSION_AND_ATTENDANCE_FILTER_RPC_SIGNATURES
      : []),
    ...(attendanceSelfHistoryApplied ? ATTENDANCE_SELF_HISTORY_RPC_SIGNATURES : []),
    ...(orgShell01DepartmentsApplied
      ? (wp3bPersonAccountOrgApplied
          ? ORG_SHELL_01_DEPARTMENTS_RPC_SIGNATURES.filter(
              (sig) => !WP3B_SUPERSEDED_ORG_RPC_SIGNATURES.includes(sig),
            )
          : ORG_SHELL_01_DEPARTMENTS_RPC_SIGNATURES)
      : []),
    ...(vfin05CombinedPaymentOffsetApplied
      ? VFIN_05_COMBINED_PAYMENT_OFFSET_RPC_SIGNATURES
      : vfin04SharedVendorAdvanceApplied
        ? VFIN_04_SHARED_VENDOR_ADVANCE_RPC_SIGNATURES
        : vfin03ContractTypeLedgersApplied
          ? VFIN_03_CONTRACT_TYPE_LEDGERS_RPC_SIGNATURES
          : hfVfin02ImplicitVendorProjectApplied
            ? HF_VFIN_02_IMPLICIT_VENDOR_PROJECT_RPC_SIGNATURES
            : vfin02ProjectLedgersApplied
              ? VFIN_02_PROJECT_LEDGERS_RPC_SIGNATURES
            : vfin01BackendApplied
              ? VFIN_01_BACKEND_RPC_SIGNATURES
              : []),
    ...(hfWorkReportsGroupsAndAnalyticsOptionsApplied
      ? HF_WORK_REPORTS_GROUPS_AND_ANALYTICS_OPTIONS_RPC_SIGNATURES
      : []),
    ...(cccdQrAsyncStage1Applied
      ? CCCD_QR_ASYNC_STAGE1_RPC_SIGNATURES
      : []),
    ...(preWave2CccdReviewApplied
      ? PRE_WAVE2_CCCD_REVIEW_RPC_SIGNATURES
      : []),
    ...(cccdReviewManualResolutionApplied
      ? [CCCD_REVIEW_MANUAL_RESOLUTION_RPC_SIGNATURE]
      : []),
    ...(workReportsAndroidSyncAndUxApplied
      ? [WORK_REPORTS_ANDROID_SYNC_AND_UX_RPC_SIGNATURE]
      : []),
    ...(adminLinkExistingPersonnelAccountApplied
      ? ADMIN_LINK_EXISTING_PERSONNEL_ACCOUNT_RPC_SIGNATURES
      : []),
    ...(leaveManagementWp1Applied
      ? LEAVE_MANAGEMENT_WP1_RPC_SIGNATURES
      : []),
    ...(leaveAdminAccountStatusFilterApplied
      ? [LEAVE_ADMIN_ACCOUNT_STATUS_FILTER_RPC_SIGNATURE]
      : []),
    ...(salaryAdvanceWp1Applied
      ? SALARY_ADVANCE_WP1_RPC_SIGNATURES
      : []),
    ...(hfSalaryAdvanceActorDisplayNameApplied
      ? [HF_SALARY_ADVANCE_ACTOR_DISPLAY_NAME_RPC_SIGNATURE]
      : []),
    ...(hfSalaryAdvanceVendorExclusionAndWorkerHistoryApplied
      ? [HF_SALARY_ADVANCE_VENDOR_EXCLUSION_AND_WORKER_HISTORY_RPC_SIGNATURE]
      : []),
    ...(hfSalaryAdvancePmWorkerHistoryApplied
      ? [HF_SALARY_ADVANCE_PM_WORKER_HISTORY_RPC_SIGNATURE]
      : []),
    ...(t1aHotfixWorkerDetailAndSalaryAdvanceAccessApplied
      ? [T1A_HOTFIX_SALARY_ADVANCE_ACTOR_ACCESS_RPC_SIGNATURE]
      : []),
    ...(hfDuplicateCccdResignedWithdrawAndWorkerFiltersApplied
      ? HF_DUPLICATE_CCCD_RESIGNED_WITHDRAW_AND_WORKER_FILTERS_RPC_SIGNATURES
      : []),
    ...(dashboardDetailedRecruitmentMatrixCatalogApplied
      ? [DASHBOARD_DETAILED_RECRUITMENT_MATRIX_CATALOG_RPC_SIGNATURE]
      : []),
    ...(workerEditHistoryAdminApplied ? WORKER_EDIT_HISTORY_ADMIN_RPC_SIGNATURES : []),
    ...(attendanceMonthlyMatrixBranchesProjectCoordsApplied
      ? ATTENDANCE_MONTHLY_MATRIX_BRANCHES_PROJECT_COORDS_RPC_SIGNATURES
      : []),
    ...(attendanceSlotPolicyAndFourSlotMatrixApplied
      ? ATTENDANCE_SLOT_POLICY_AND_FOUR_SLOT_MATRIX_RPC_SIGNATURES
      : []),
    ...(attendanceFlexibleSlotPolicyApplied
      ? ATTENDANCE_FLEXIBLE_SLOT_POLICY_RPC_SIGNATURES
      : []),
    ...(attendanceExplanationsWave2Applied
      ? ATTENDANCE_EXPLANATIONS_WAVE2_RPC_SIGNATURES
      : []),
    ...(attendanceMultiSlotPolicyProfilesApplied
      ? ATTENDANCE_MULTI_SLOT_POLICY_PROFILES_RPC_SIGNATURES
      : []),
    ...(workerDirectoryLaborTypeFilterApplied
      ? WORKER_DIRECTORY_LABOR_TYPE_FILTER_RPC_SIGNATURES
      : []),
    ...(recruitmentLocationCatalogApplied
      ? RECRUITMENT_LOCATION_CATALOG_RPC_SIGNATURES
      : []),
    ...(recruitmentPostsApplied
      ? RECRUITMENT_POSTS_RPC_SIGNATURES
      : []),
    ...(recruitmentPostListMineApplied
      ? RECRUITMENT_POST_LIST_MINE_RPC_SIGNATURES
      : []),
    ...(recruitmentPostPublicFeedV1Applied
      ? RECRUITMENT_POST_PUBLIC_FEED_V1_RPC_SIGNATURES
      : []),
    ...(recruitmentPostListWithFacetsApplied
      ? RECRUITMENT_POST_LIST_WITH_FACETS_RPC_SIGNATURES
      : []),
    ...(wp2aEffectiveAccessShadowApplied
      ? WP2A_EFFECTIVE_ACCESS_SHADOW_RPC_SIGNATURES
      : []),
    ...(wp3bPersonAccountOrgApplied
      ? WP3B_PERSON_ACCOUNT_ORG_RPC_SIGNATURES
      : []),
    ...(wp5b1RoleEffectiveAccessApplied
      ? WP5B1_ROLE_EFFECTIVE_ACCESS_RPC_SIGNATURES
      : []),
    ...(wp7bAttendanceOrgScopeApplied
      ? WP7B_ATTENDANCE_ORG_SCOPE_RPC_SIGNATURES
      : []),
    ...(wp8dNavReadonlyApplied
      ? WP8D_NAV_READONLY_RPC_SIGNATURES
      : []),
    ...(wp13Pr0BackendFiltersOptionalReasonApplied
      ? WP13_PR0_BACKEND_FILTERS_OPTIONAL_REASON_RPC_SIGNATURES
      : []),
    ...(pr28UnifiedUserDirectoryReaderApplied
      ? PR28_UNIFIED_USER_DIRECTORY_READER_RPC_SIGNATURES
      : []),
    ...(pr28PermissionGroupsFoundationApplied
      ? PR28_PERMISSION_GROUPS_FOUNDATION_RPC_SIGNATURES
      : []),
    ...(pr28CleanupApplied ? PR28_CLEANUP_ADDED_RPC_SIGNATURES : []),
    ...(hfWorkerEditHistoryNamesAndEmployeeCodeApplied
      ? HF_WORKER_EDIT_HISTORY_ADDED_RPC_SIGNATURES
      : []),
    ...(hfBlockMoveUnassignTeamLeaderApplied
      ? HF_BLOCK_MOVE_UNASSIGN_TEAM_LEADER_RPC_SIGNATURES
      : []),
    ...(vendorReferrerAttributionApplied
      ? VENDOR_REFERRER_ATTRIBUTION_RPC_SIGNATURES
      : []),
    ...(assignmentAccessProbeApplied ? [WORK_REPORT_ASSIGNMENT_ACCESS_PROBE_RPC_SIGNATURE] : []),
    ...(hrBulletinsApplied ? HR_BULLETINS_RPC_SIGNATURES : []),
    ...(publicJobsApplied ? PUBLIC_JOBS_PORTAL_RPC_SIGNATURES : []),
    ...(publicJobApplicationsApplied ? PUBLIC_JOB_APPLICATIONS_RPC_SIGNATURES : []),
    ...(collaboratorsCatalogApplied ? COLLABORATORS_CATALOG_RPC_SIGNATURES : []),
    ...(partnerAccountsAndVendorPortalApplied
      ? PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_ADDED_RPC_SIGNATURES
      : []),
    ...(partnerVendorFinancePortalApplied
      ? PARTNER_VENDOR_FINANCE_PORTAL_RPC_SIGNATURES
      : []),
    ...(workerAccountProvisioningAuthzApplied
      ? WORKER_ACCOUNT_PROVISIONING_AUTHZ_RPC_SIGNATURES
      : []),
    ...(workerPortalPhase1AccountsAndLinksApplied
      ? WORKER_PORTAL_PHASE1_ACCOUNTS_AND_LINKS_RPC_SIGNATURES
      : []),
    ...(workerAttendanceDot2Applied
      ? WORKER_ATTENDANCE_RPC_SIGNATURES
      : []),
    ...(workerDirectoryAccountActionsApplied ? [WORKER_DIRECTORY_ACCOUNT_ACTIONS_RPC_SIGNATURE] : []),
    ...(workerPortalQuickApplyContactApplied
      ? [WORKER_PORTAL_QUICK_APPLY_CONTACT_RPC_SIGNATURE]
      : []),
    ...(reportingOverviewApiApplied ? [REPORTING_OVERVIEW_API_RPC_SIGNATURE] : []),
    ...(financeV2RpcsApplied ? FINANCE_V2_ADDED_RPC_SIGNATURES : []),
    ...(financeV2UatFixApplied ? FINANCE_V2_UAT_FIX_ADDED_RPC_SIGNATURES : []),
    ...(workerAttendanceReconciliationReportApplied
      ? WORKER_ATTENDANCE_RECONCILIATION_REPORT_RPC_SIGNATURES
      : []),
    ...(workerAttendanceMidShiftTransferApplied
      ? WORKER_ATTENDANCE_MID_SHIFT_TRANSFER_RPC_SIGNATURES
      : []),
    ...(workerIdentityR3RootAccountApplied
      ? WORKER_IDENTITY_R3_ROOT_ACCOUNT_RPC_SIGNATURES
      : []),
    ...(hrpTechFixesSessionPmFilterApplied
      ? [HRP_TECH_FIXES_SESSION_PM_FILTER_RPC_SIGNATURE]
      : []),
    ...(crmV1FoundationApplied ? CRM_V1_FOUNDATION_RPC_SIGNATURES : []),
    ...(crmV1Phase2Applied ? CRM_V1_PHASE2_RPC_SIGNATURES : []),
    ...(crmV1Phase3OmnichannelApplied ? CRM_V1_PHASE3_OMNICHANNEL_RPC_SIGNATURES : []),
    ...(crmV1Phase4DispatchApplied ? CRM_V1_PHASE4_DISPATCH_ADDED_RPC_SIGNATURES : []),
    ...(crmV1Offboarding3SourcesApplied ? CRM_V1_OFFBOARDING_3_SOURCES_RPC_SIGNATURES : []),
    ...(crmV1Hotfix2Applied ? CRM_V1_HOTFIX2_RPC_SIGNATURES : []),
    ...(crmV1UnifiedPoolApplied ? CRM_V1_UNIFIED_POOL_RPC_SIGNATURES : []),
    ...(vendorFinanceEntriesBatchApplied ? VENDOR_FINANCE_ENTRIES_BATCH_RPC_SIGNATURES : []),
    ...(vendorFinanceExplicitPeriodApplied ? VENDOR_FINANCE_EXPLICIT_PERIOD_ADDED_RPC_SIGNATURES : []),
    ...(vendorFinanceAutoPeriodEditDeleteApplied ? VENDOR_FINANCE_AUTO_PERIOD_EDIT_DELETE_RPC_SIGNATURES : []),
    ...(vendorFinanceListPeriodMetricsApplied
      ? VENDOR_FINANCE_LIST_PERIOD_METRICS_ADDED_RPC_SIGNATURES
      : []),
    ...(crmQldaHandoffApplied ? CRM_QLDA_HANDOFF_RPC_SIGNATURES : []),
    ...(crmPendingIntakeMismatchApplied ? CRM_PENDING_INTAKE_MISMATCH_RPC_SIGNATURES : []),
    ...(crmDisputeQldaAndResolverApplied ? CRM_DISPUTE_QLDA_AND_RESOLVER_RPC_SIGNATURES : []),
    ...(pendingIntakeCancelAndBatchViewApplied
      ? PENDING_INTAKE_CANCEL_AND_BATCH_VIEW_RPC_SIGNATURES
      : []),
    ...(projectHub360Applied ? PROJECT_HUB_360_RPC_SIGNATURES : []),
    ...(projectHub360MediaApplied ? PROJECT_HUB_360_MEDIA_RPC_SIGNATURES : []),
    ...(securityAuditHardeningApplied ? SECURITY_AUDIT_HARDENING_RPC_SIGNATURES : []),
    ...(crmPushNotificationsApplied ? CRM_PUSH_NOTIFICATIONS_RPC_SIGNATURES : []),
    ...(crmVendorOffboardingPmHybridApplied
      ? CRM_VENDOR_OFFBOARDING_PM_HYBRID_RPC_SIGNATURES
      : []),
    ...(crmTelesaleAndPoolCleanupApplied
      ? CRM_TELESALE_AND_POOL_CLEANUP_RPC_SIGNATURES
      : []),
    ...(approvalHubPhase1Applied ? APPROVAL_HUB_PHASE1_RPC_SIGNATURES : []),
    ...(approvalHubPhase2Applied ? APPROVAL_HUB_PHASE2_RPC_SIGNATURES : []),
    ...(workdayPayrollPhase3Applied ? WORKDAY_PAYROLL_PHASE3_RPC_SIGNATURES : []),
    ...(approvalWorkdayPhase4aApplied ? APPROVAL_WORKDAY_PHASE4A_RPC_SIGNATURES : []),
    ...(approvalWorkdayPhase5Applied ? APPROVAL_WORKDAY_PHASE5_RPC_SIGNATURES : []),
    ...(workerComplaintsAndReferralsApplied
      ? WORKER_COMPLAINTS_AND_REFERRALS_RPC_SIGNATURES
      : []),
    ...(workerComplaintsGovernanceV2Applied
      ? WORKER_COMPLAINTS_GOVERNANCE_V2_RPC_SIGNATURES
      : []),
    ...(jobsContactPhoneAndFinanceFixesApplied
      ? JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_ADDED_RPC_SIGNATURES
      : []),
    ...(userPersonalAppearancePreferencesApplied
      ? USER_PERSONAL_APPEARANCE_PREFERENCES_RPC_SIGNATURES
      : []),
    ...(branch360Phase1Applied
      ? BRANCH_360_PHASE1_RPC_SIGNATURES
      : []),
    ...(branch360Phase2And3Applied
      ? BRANCH_360_PHASE2_AND_3_ADDED_RPC_SIGNATURES
      : []),
    ...(branch360Phase4And5Applied
      ? BRANCH_360_PHASE4_AND_5_RPC_SIGNATURES
      : []),
    ...(vendorFinanceTaxLedgerApplied
      ? VENDOR_FINANCE_TAX_LEDGER_ADDED_RPC_SIGNATURES
      : []),
    ...(approvalAdminTemplateToggleAndDeleteVersionApplied
      ? APPROVAL_ADMIN_TEMPLATE_TOGGLE_AND_DELETE_VERSION_RPC_SIGNATURES
      : []),
    ...(approvalCustomApproverGroupsApplied
      ? APPROVAL_CUSTOM_APPROVER_GROUPS_RPC_SIGNATURES
      : []),
    ...(crmMultiFanpageBranchRoutingApplied
      ? CRM_MULTI_FANPAGE_BRANCH_ROUTING_RPC_SIGNATURES
      : []),
    ...(assetsUxUpgradesApplied
      ? ASSETS_UX_UPGRADES_RPC_SIGNATURES
      : []),
    ...(workerBankQrApplied
      ? WORKER_BANK_QR_RPC_SIGNATURES
      : []),
    ...(adminDeleteEpisodeApplied
      ? ADMIN_DELETE_EPISODE_RPC_SIGNATURES
      : []),
    ...(salaryAdvanceAdminBodEditApplied
      ? SALARY_ADVANCE_ADMIN_BOD_EDIT_RPC_SIGNATURES
      : []),
    ...(salaryAdvanceDisbursingAccountantsApplied
      ? SALARY_ADVANCE_DISBURSING_ACCOUNTANTS_RPC_SIGNATURES
      : []),
    ...(salaryAdvanceDisbursementBatchesApplied
      ? SALARY_ADVANCE_DISBURSEMENT_BATCHES_RPC_SIGNATURES
      : []),
    ...(workerPortalSalaryAdvancesApplied
      ? WORKER_PORTAL_SALARY_ADVANCES_RPC_SIGNATURES
      : []),
    ...(crmReturnedToWorkSyncAndAuditApplied
      ? CRM_RETURNED_TO_WORK_SYNC_AND_AUDIT_RPC_SIGNATURES
      : []),
    ...(leaveApprovalInboxFiltersAndHistoryApplied
      ? LEAVE_APPROVAL_INBOX_FILTERS_AND_HISTORY_RPC_SIGNATURES
      : []),
    ...(directEntryPermanentOver90dAuditApplied
      ? DIRECT_ENTRY_PERMANENT_OVER_90D_AUDIT_RPC_SIGNATURES
      : []),
    ...(crmBranchLeaderHardScopingApplied
      ? CRM_BRANCH_LEADER_HARD_SCOPING_RPC_SIGNATURES
      : []),
    ...(crmBranchOffboardingRecallApplied
      ? CRM_BRANCH_OFFBOARDING_RECALL_RPC_SIGNATURES
      : []),
    ...(projectPayrollScheduleAndWorkdayCheckApplied
      ? PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_RPC_SIGNATURES
      : []),
    ...(projectPayrollPayslipsAndAdvanceReconcileApplied
      ? PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_RPC_SIGNATURES
      : []),
    ...(accountingKpiQuantitativeEngineApplied
      ? ACCOUNTING_KPI_QUANTITATIVE_ENGINE_RPC_SIGNATURES
      : []),
    ...(workerAppNotificationsV2Applied
      ? WORKER_APP_NOTIFICATIONS_V2_RPC_SIGNATURES
      : []),
    ...(workerAccountUsernameAndMultiLoginApplied
      ? WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_RPC_SIGNATURES
      : []),
    ...(unifiedProjectPayCyclesBccAliasesApplied
      ? UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_RPC_SIGNATURES
      : []),
    ...(weeklyPayrollModeSwitchAndEvidenceApplied
      ? WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_RPC_SIGNATURES
      : []),
    ...(unifiedPayrollLedgerWave3Applied
      ? UNIFIED_PAYROLL_LEDGER_WAVE3_RPC_SIGNATURES
      : []),
    ...(bccReconciliationWave4Applied
      ? BCC_RECONCILIATION_WAVE4_RPC_SIGNATURES
      : []),
    ...(workerGuestSelfRegistrationApplied
      ? WORKER_GUEST_SELF_REGISTRATION_RPC_SIGNATURES
      : []),
  ]
    .filter((sig) => !pr28CleanupApplied || !PR28_CLEANUP_RETIRED_RPC_SIGNATURES.includes(sig))
    .filter(
      (sig) =>
        !hfWorkerEditHistoryNamesAndEmployeeCodeApplied ||
        !HF_WORKER_EDIT_HISTORY_RETIRED_RPC_SIGNATURES.includes(sig),
    )
    .filter(
      (sig) =>
        !partnerAccountsAndVendorPortalApplied ||
        !PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_RETIRED_RPC_SIGNATURES.includes(sig),
    )
    .filter(
      (sig) =>
        !retireVendorReferrerFlowApplied ||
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
        !crmV1Phase4DispatchApplied ||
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
    );
}

/**
 * Read-only verification of live S0-T1-C security postconditions in the database.
 * Runs unconditionally for migration #124 BOTH when the ledger checksum matches the
 * current digest AND when it carries the verified pre-PR #92 historical digest.
 *
 * Uses a single SELECT statement so it works identically in read-only `--dry-run`
 * and in the apply runner without mutating any table, ACL, or ledger row.
 */
export async function verifyS0T1CSecurityPostconditions(
  client,
  migrationSql,
  flagsOrAppliedMap = {},
) {
  const expectedAllowlist = buildExpectedS0T1CAllowlist(migrationSql, flagsOrAppliedMap);
  if (expectedAllowlist.length === 0) {
    return {
      ok: false,
      reason: "S0-T1-C source allowlist could not be parsed",
    };
  }

  const { rows } = await client.query(
    `select
       (select count(*)::integer
          from pg_catalog.pg_proc p
          join pg_catalog.pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public'
           and p.prokind in ('f', 'p')
           and p.proname ~ $1
           and (
             pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
             or pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
             or exists (
               select 1
                 from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
                where a.grantee = 0 and a.privilege_type = 'EXECUTE'
             )
           )
       ) as exposed_client_or_public_count,
       (select coalesce(
                 array_agg(p.oid::pg_catalog.regprocedure::text order by p.oid::pg_catalog.regprocedure::text),
                 array[]::text[]
               )
          from pg_catalog.pg_proc p
          join pg_catalog.pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public'
           and p.prokind in ('f', 'p')
           and p.proname ~ $1
           and pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
       ) as actual_service_signatures,
       (select coalesce(
                 array_agg(
                   pg_catalog.to_regprocedure(u.sig)::pg_catalog.regprocedure::text
                   order by pg_catalog.to_regprocedure(u.sig)::pg_catalog.regprocedure::text
                 ),
                 array[]::text[]
               )
          from unnest($2::text[]) as u(sig)
         where pg_catalog.to_regprocedure(u.sig) is not null
       ) as expected_service_signatures,
       (select count(*)::integer
          from unnest($2::text[]) as u(sig)
         where pg_catalog.to_regprocedure(u.sig) is null
       ) as missing_allowlist_count,
       (select count(*)::integer
          from pg_catalog.pg_proc p
          join pg_catalog.pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public'
           and p.prokind in ('f', 'p')
           and p.proname ~ $1
           and not pg_catalog.has_function_privilege(p.proowner, p.oid, 'EXECUTE')
       ) as missing_owner_exec_count,
       (select count(*)::integer
          from pg_catalog.pg_proc p
          join pg_catalog.pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public'
           and p.prokind in ('f', 'p')
           and p.proname ~ '^(direct_entry_|worker_edit_history_|attendance_|branch_|asset_|org_department_|finance_|vendor_finance_|leave_management_|salary_advance_|recruitment_location_|recruitment_post_|administrative_province_|industrial_park_|hrp_sync_|partner_|worker_account_|worker_portal_|worker_attendance_|worker_payroll_mode_|crm_|push_device_|project_hub_|public_jobs_|approval_|workday_payroll_|user_appearance_)'
           and p.prosecdef
           and not coalesce(
             'search_path=pg_catalog, public' = any(p.proconfig)
             or 'search_path=pg_catalog' = any(p.proconfig),
             false
           )
       ) as unsafe_secdef_search_path_count,
       (select coalesce(
                 bool_and(
                   r.rolname = 'direct_entry_catalog_bootstrap_executor'
                   and p.prosecdef
                   and coalesce('search_path=pg_catalog, public' = any(p.proconfig), false)
                   and pg_catalog.has_function_privilege('direct_entry_catalog_bootstrap_executor', p.oid, 'EXECUTE')
                 ),
                 false
               )
               and count(*) = 3
               and pg_catalog.has_function_privilege(
                 'service_role',
                 'public.direct_entry_catalog_bootstrap_plan(uuid, uuid)'::pg_catalog.regprocedure,
                 'EXECUTE'
               )
               and pg_catalog.has_function_privilege(
                 'service_role',
                 'public.direct_entry_apply_catalog_bootstrap(uuid, uuid, text, text, text)'::pg_catalog.regprocedure,
                 'EXECUTE'
               )
               and not pg_catalog.has_function_privilege(
                 'service_role',
                 'public.direct_entry_catalog_bootstrap_projection()'::pg_catalog.regprocedure,
                 'EXECUTE'
               )
          from pg_catalog.pg_proc p
          join pg_catalog.pg_namespace n on n.oid = p.pronamespace
          join pg_catalog.pg_roles r on r.oid = p.proowner
         where n.nspname = 'public'
           and p.oid in (
             'public.direct_entry_catalog_bootstrap_plan(uuid, uuid)'::pg_catalog.regprocedure,
             'public.direct_entry_apply_catalog_bootstrap(uuid, uuid, text, text, text)'::pg_catalog.regprocedure,
             'public.direct_entry_catalog_bootstrap_projection()'::pg_catalog.regprocedure
           )
       ) as bootstrap_executor_intact`,
    [S0_T1_C_TARGET_ROUTINE_PATTERN, expectedAllowlist],
  );

  const row = rows[0];
  if (!row) {
    return { ok: false, reason: "S0-T1-C postcondition query returned no row" };
  }

  const actualService = Array.isArray(row.actual_service_signatures)
    ? row.actual_service_signatures
    : [];
  const expectedService = Array.isArray(row.expected_service_signatures)
    ? row.expected_service_signatures
    : [];
  const actualSet = new Set(actualService);
  const expectedSet = new Set(expectedService);
  const extraServiceSignatures = actualService.filter((sig) => !expectedSet.has(sig));
  const missingServiceSignatures = expectedService.filter((sig) => !actualSet.has(sig));

  const details = {
    exposedClientOrPublicCount: row.exposed_client_or_public_count,
    missingAllowlistCount: row.missing_allowlist_count,
    expectedServiceCount: expectedService.length,
    actualServiceCount: actualService.length,
    extraServiceCount: extraServiceSignatures.length,
    missingServiceCount: missingServiceSignatures.length,
    extraServiceSignatures,
    missingServiceSignatures,
    missingOwnerExecCount: row.missing_owner_exec_count,
    unsafeSecdefSearchPathCount: row.unsafe_secdef_search_path_count,
    bootstrapExecutorIntact: row.bootstrap_executor_intact === true,
  };

  if (row.exposed_client_or_public_count !== 0) {
    return {
      ok: false,
      reason: `S0-T1-C postcondition failed: ${row.exposed_client_or_public_count} routine(s) exposed to anon/authenticated/PUBLIC`,
      details,
    };
  }
  if (row.missing_allowlist_count !== 0) {
    return {
      ok: false,
      reason: `S0-T1-C postcondition failed: ${row.missing_allowlist_count} allowlisted signature(s) missing`,
      details,
    };
  }
  if (extraServiceSignatures.length > 0 || missingServiceSignatures.length > 0) {
    return {
      ok: false,
      reason:
        `S0-T1-C postcondition failed: service_role EXECUTE set does not match allowlist ` +
        `(extra=${extraServiceSignatures.length}, missing=${missingServiceSignatures.length})`,
      details,
    };
  }
  if (row.missing_owner_exec_count !== 0) {
    return {
      ok: false,
      reason: `S0-T1-C postcondition failed: ${row.missing_owner_exec_count} routine(s) missing owner EXECUTE`,
      details,
    };
  }
  if (row.unsafe_secdef_search_path_count !== 0) {
    return {
      ok: false,
      reason: `S0-T1-C postcondition failed: ${row.unsafe_secdef_search_path_count} SECURITY DEFINER routine(s) missing locked search_path`,
      details,
    };
  }
  if (row.bootstrap_executor_intact !== true) {
    return {
      ok: false,
      reason: "S0-T1-C postcondition failed: catalog bootstrap executor ownership/ACL/SECURITY DEFINER mismatch",
      details,
    };
  }
  return { ok: true, details };
}

/**
 * Backward-compatible alias for `verifyS0T1CSecurityPostconditions`.
 */
export async function verifyS0T1CHistoricalCompatibility(
  client,
  migrationSql,
  flags = {},
) {
  return verifyS0T1CSecurityPostconditions(client, migrationSql, flags);
}

/**
 * Shared checksum & security postcondition verification used identically by
 * `--dry-run` validation and the migration apply runner.
 *
 * Checksum verification and live ACL postcondition verification are kept distinct:
 *   - `{ status: "match", checksumStatus: "match", postconditionsChecked, postconditionsOk }`
 *     when `appliedChecksum === migration.checksum` (and, for #124, live ACL postconditions pass)
 *   - `{ status: "postcondition_failed", checksumStatus: "match", postconditionsChecked: true, postconditionsOk: false, reason, details }`
 *     when #124's checksum matches the ledger, but live database ACL/hardening postconditions drifted
 *   - `{ status: "compatible_historical", checksumStatus: "historical_pre_pr92", postconditionsChecked: true, postconditionsOk: true }`
 *     ONLY when `migration.name` is #124, `migration.checksum` is `S0_T1_C_CURRENT_CHECKSUM`,
 *     `appliedChecksum` is `S0_T1_C_PRE_PR92_CHECKSUM`, and live security postconditions pass
 *   - `{ status: "mismatch", checksumStatus, reason }` for any unrecognized checksum or
 *     historical #124 failing postconditions (fail-closed)
 */
export async function verifyAppliedMigrationChecksum(
  client,
  migration,
  appliedChecksum,
  appliedMap,
) {
  const isS0T1C = migration.name === S0_T1_C_MIGRATION_NAME;
  if (appliedChecksum === migration.checksum) {
    if (!isS0T1C) {
      return {
        status: "match",
        checksumStatus: "match",
        postconditionsChecked: false,
        postconditionsOk: true,
      };
    }
    const postconditions = await verifyS0T1CSecurityPostconditions(
      client,
      migration.sql,
      buildS0T1CAppliedFlags(appliedMap),
    );
    if (postconditions.ok) {
      return {
        status: "match",
        checksumStatus: "match",
        postconditionsChecked: true,
        postconditionsOk: true,
        details: postconditions.details,
      };
    }
    return {
      status: "postcondition_failed",
      checksumStatus: "match",
      postconditionsChecked: true,
      postconditionsOk: false,
      reason: postconditions.reason,
      details: postconditions.details,
    };
  }
  if (
    isS0T1C &&
    migration.checksum === S0_T1_C_CURRENT_CHECKSUM &&
    appliedChecksum === S0_T1_C_PRE_PR92_CHECKSUM
  ) {
    const postconditions = await verifyS0T1CSecurityPostconditions(
      client,
      migration.sql,
      buildS0T1CAppliedFlags(appliedMap),
    );
    if (postconditions.ok) {
      return {
        status: "compatible_historical",
        checksumStatus: "historical_pre_pr92",
        postconditionsChecked: true,
        postconditionsOk: true,
        details: postconditions.details,
      };
    }
    return {
      status: "mismatch",
      checksumStatus: "historical_pre_pr92",
      postconditionsChecked: true,
      postconditionsOk: false,
      reason: postconditions.reason,
      details: postconditions.details,
    };
  }
  return {
    status: "mismatch",
    checksumStatus: "mismatch",
    postconditionsChecked: false,
    postconditionsOk: false,
    reason: "unrecognized checksum mismatch",
  };
}

export async function runMigrationValidation({
  mode,
  directory,
  loadConfig,
  createClient,
  log = console.log,
}) {
  const migrations = await readMigrations(directory);
  if (mode === "offline") {
    log("OFFLINE VALIDATION (applied/pending status was not checked)");
    for (const migration of migrations) log(`VALID  ${migration.name}`);
    log(`\nOffline validation complete: ${migrations.length} migration(s); no database access.`);
    return { migrations, mismatches: [], postconditionFailures: [] };
  }

  if (mode !== "dry-run") throw new Error(`Unsupported validation mode: ${mode}`);

  const { databaseUrl } = await loadConfig();
  const client = createClient(databaseUrl);
  await client.connect();
  try {
    const { rows: tables } = await client.query(
      "select to_regclass('public.schema_migrations') is not null as exists"
    );

    let applied = new Map();
    if (tables[0]?.exists === true) {
      const { rows } = await client.query(
        "select version, checksum from public.schema_migrations"
      );
      applied = new Map(rows.map((row) => [row.version, row.checksum]));
    } else {
      log("schema_migrations table does not exist; no table was created.");
    }

    const mismatches = [];
    const postconditionFailures = [];
    for (const migration of migrations) {
      const previous = applied.get(migration.name);
      if (previous === undefined) {
        log(`PENDING ${migration.name}`);
        continue;
      }
      const check = await verifyAppliedMigrationChecksum(
        client,
        migration,
        previous,
        applied,
      );
      if (check.status === "match") {
        log(
          check.postconditionsChecked
            ? `APPLIED ${migration.name} (checksum matches; security postconditions verified)`
            : `APPLIED ${migration.name} (checksum matches)`,
        );
      } else if (check.status === "compatible_historical") {
        log(
          `APPLIED ${migration.name} (verified pre-PR #92 historical checksum compatibility)`,
        );
      } else if (check.status === "postcondition_failed") {
        log(
          `POSTCONDITION FAILED ${migration.name} (checksum matches; ${check.reason})`,
        );
        mismatches.push(migration.name);
        postconditionFailures.push({
          migration: migration.name,
          reason: check.reason,
          details: check.details ?? null,
        });
      } else {
        log(
          `CHECKSUM MISMATCH ${migration.name}${check.reason ? ` (${check.reason})` : ""}`,
        );
        mismatches.push(migration.name);
      }
    }
    log(`\nDB-aware dry-run: ${migrations.length} migration(s); read-only.`);
    return { migrations, mismatches, postconditionFailures };
  } finally {
    await client.end();
  }
}

const LEAVE_PROFILE_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_LEAVE_PROFILE_UNIT_KINDS = new Set([
  "UNCLASSIFIED",
  "RECRUITMENT",
  "MARKETING",
  "IT",
  "ACCOUNTING",
  "MANAGEMENT_BOD",
]);
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

function normalizeArchiveParityExpectation({
  expectedRowCount,
  expectedCanonicalSha256,
}) {
  if (!Number.isInteger(expectedRowCount) || expectedRowCount < 0) {
    throw new Error(
      `Invalid WP10-7-2B expectedRowCount: ${String(expectedRowCount)}`,
    );
  }
  if (
    typeof expectedCanonicalSha256 !== "string" ||
    !SHA256_HEX_RE.test(expectedCanonicalSha256)
  ) {
    throw new Error(
      `Invalid WP10-7-2B expectedCanonicalSha256: ${String(expectedCanonicalSha256)}`,
    );
  }
  return {
    expectedRowCount,
    expectedCanonicalSha256: expectedCanonicalSha256.toLowerCase(),
  };
}

/**
 * Parse a `leave_employee_profiles` archive CSV (`app_user_id,unit_kind`),
 * validate UUIDs, allowed `unit_kind` values, and uniqueness, sort ascending
 * by `app_user_id` to match PostgreSQL `ORDER BY app_user_id ASC`, and compute
 * `{ rowCount, canonicalSha256 }` over UTF-8 `app_user_id|unit_kind` lines.
 */
export function parseLeaveProfileUnitKindArchiveCsv(csvText) {
  if (typeof csvText !== "string") {
    throw new Error("WP10-7-2B archive CSV must be a UTF-8 string");
  }
  const lines = csvText.replace(/^\uFEFF/, "").split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  if (lines.length === 0 || lines[0] !== "app_user_id,unit_kind") {
    throw new Error(
      "WP10-7-2B archive CSV must start with exact header: app_user_id,unit_kind",
    );
  }

  const seen = new Set();
  const rows = [];
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    const parts = line.split(",");
    if (parts.length !== 2) {
      throw new Error(
        `WP10-7-2B archive CSV invalid column count on line ${i + 1}`,
      );
    }
    const rawUserId = parts[0];
    const unitKind = parts[1];
    if (!LEAVE_PROFILE_UUID_RE.test(rawUserId)) {
      throw new Error(
        `WP10-7-2B archive CSV invalid app_user_id UUID on line ${i + 1}: ${rawUserId}`,
      );
    }
    if (!VALID_LEAVE_PROFILE_UNIT_KINDS.has(unitKind)) {
      throw new Error(
        `WP10-7-2B archive CSV invalid unit_kind on line ${i + 1}: ${unitKind}`,
      );
    }
    const appUserId = rawUserId.toLowerCase();
    if (seen.has(appUserId)) {
      throw new Error(
        `WP10-7-2B archive CSV duplicate app_user_id on line ${i + 1}: ${appUserId}`,
      );
    }
    seen.add(appUserId);
    rows.push({ appUserId, unitKind });
  }

  rows.sort((a, b) =>
    a.appUserId < b.appUserId ? -1 : a.appUserId > b.appUserId ? 1 : 0,
  );
  const canonicalPayload = rows
    .map((row) => `${row.appUserId}|${row.unitKind}`)
    .join("\n");
  const canonicalSha256 = createHash("sha256")
    .update(canonicalPayload, "utf8")
    .digest("hex");

  return { rowCount: rows.length, canonicalSha256 };
}

/**
 * Load and parse a WP10-7-2B archive CSV file from disk.
 */
export async function loadLeaveProfileUnitKindArchiveCsv(csvPath) {
  if (typeof csvPath !== "string" || csvPath.trim() === "") {
    throw new Error("WP10-7-2B archive CSV path must be a non-empty string");
  }
  const csvText = await readFile(csvPath, "utf8");
  return parseLeaveProfileUnitKindArchiveCsv(csvText);
}

/**
 * Inside an active migration transaction, lock `public.leave_employee_profiles`
 * with `ACCESS EXCLUSIVE` and assert live `(row_count, canonical_sha256)` parity
 * against the pre-drop archive before executing #251.
 */
export async function assertLeaveProfileUnitKindArchiveParityInTx(
  client,
  expected,
) {
  const { expectedRowCount, expectedCanonicalSha256 } =
    normalizeArchiveParityExpectation(expected ?? {});

  await client.query(
    "LOCK TABLE public.leave_employee_profiles IN ACCESS EXCLUSIVE MODE;",
  );
  const { rows } = await client.query(
    `select count(*)::bigint as row_count,
            pg_catalog.encode(
              pg_catalog.sha256(
                pg_catalog.convert_to(
                  coalesce(
                    pg_catalog.string_agg(
                      p.app_user_id::text || '|' || p.unit_kind,
                      E'\\n' order by p.app_user_id asc
                    ),
                    ''
                  ),
                  'UTF8'
                )
              ),
              'hex'
            ) as canonical_sha256
       from public.leave_employee_profiles p`,
  );

  const row = rows?.[0];
  const liveCount = Number(row?.row_count);
  const liveSha256 = String(row?.canonical_sha256 ?? "").toLowerCase();
  if (
    !Number.isInteger(liveCount) ||
    liveCount !== expectedRowCount ||
    liveSha256 !== expectedCanonicalSha256
  ) {
    throw new Error(
      `WP10-7-2B archive parity check failed in transaction: ` +
        `expected (row_count=${expectedRowCount}, canonical_sha256=${expectedCanonicalSha256}), ` +
        `live (row_count=${String(row?.row_count)}, canonical_sha256=${liveSha256 || "<empty>"})`,
    );
  }
}

/**
 * Create a `beforeApplyMigration` hook that enforces live archive parity
 * in the same transaction immediately before applying migration #251.
 */
export function createWp1072bArchiveGuard(expected) {
  const normalized = normalizeArchiveParityExpectation(expected ?? {});
  return async function verifyWp1072bArchiveBeforeApply({
    client,
    migration,
  }) {
    if (migration?.name !== WP10_7_2B_MIGRATION_NAME) {
      return;
    }
    await assertLeaveProfileUnitKindArchiveParityInTx(client, normalized);
  };
}

/**
 * Create a `beforeApplyMigration` hook that fails closed whenever #251 is
 * pending and the caller did not supply explicit archive parity verification.
 */
export function createWp1072bMissingArchiveGuard() {
  return async function rejectMissingWp1072bArchive({ migration }) {
    if (migration?.name !== WP10_7_2B_MIGRATION_NAME) {
      return;
    }
    throw new Error(
      `WP10-7-2B migration (${WP10_7_2B_MIGRATION_NAME}) requires verified archive parity before dropping public.leave_employee_profiles.unit_kind. ` +
        "Re-run scripts/apply-migrations.mjs with --verify-wp10-7-2b-archive <csvPath> --wp10-7-2b-expected-count <n> --wp10-7-2b-expected-sha256 <hex>.",
    );
  };
}

async function assertDirectWp1072bApplyAllowedInTx(client) {
  await client.query(
    "LOCK TABLE public.leave_employee_profiles IN ACCESS EXCLUSIVE MODE;",
  );
  const { rows } = await client.query(
    "select count(*)::bigint as row_count from public.leave_employee_profiles",
  );
  const liveCount = Number(rows?.[0]?.row_count ?? 0);
  if (liveCount > 0) {
    throw new Error(
      `WP10-7-2B migration (${WP10_7_2B_MIGRATION_NAME}) requires verified archive parity when public.leave_employee_profiles has existing rows (live row_count=${liveCount}). ` +
        "Provide createWp1072bArchiveGuard(...) or run scripts/apply-migrations.mjs with --verify-wp10-7-2b-archive <csvPath> --wp10-7-2b-expected-count <n> --wp10-7-2b-expected-sha256 <hex>.",
    );
  }
}

/**
 * Create a `beforeApplyMigration` hook that enforces full archive artifact
 * verification (`catalog_snapshot`, `restore_sql_file`, `restore_sql_sha256`,
 * disk-verified `restore.sql` SHA-256) and live 3-table + bundle archive
 * parity under ACCESS EXCLUSIVE locks inside the same transaction immediately
 * before applying any migration matching `*_wp10_7_3d_drop_direct_entry_legacy_grants.sql`.
 */
export function createWp1073dArchiveGuard(expectedArchive) {
  const normalized = normalizeWp1073dArchiveExpectation(expectedArchive, {
    requireFullArchiveArtifacts: true,
  });
  return async function verifyWp1073dArchiveBeforeApply({
    client,
    migration,
  }) {
    if (!isWp1073dMigrationName(migration?.name)) {
      return;
    }
    if (normalized.restoreSqlPath) {
      await verifyWp1073dRestoreSqlOnDisk(
        normalized.restoreSqlPath,
        normalized.restoreSqlSha256,
      );
    }
    await verifyWp1073dArchiveInTransaction(client, normalized);
  };
}

/**
 * Create a `beforeApplyMigration` hook that fails closed whenever a WP10-7-3D
 * migration is pending and the caller did not supply a verified archive manifest.
 */
export function createWp1073dMissingArchiveGuard() {
  return async function rejectMissingWp1073dArchive({ migration }) {
    if (!isWp1073dMigrationName(migration?.name)) {
      return;
    }
    throw new Error(
      `WP10-7-3D migration (${migration.name}) requires verified 3-table archive parity before dropping ` +
        "public.work_report_team_leader_capability_grants, public.direct_entry_capability_grants, and public.direct_entry_scope_grants. " +
        "Re-run scripts/apply-migrations.mjs with --wp10-7-3d-archive-manifest <manifestPath>.",
    );
  };
}

/**
 * Compose multiple `beforeApplyMigration` hooks sequentially (ignoring null/undefined).
 */
export function composeBeforeApplyMigrationGuards(...guards) {
  const active = guards.filter((guard) => typeof guard === "function");
  if (active.length === 0) {
    return null;
  }
  return async function runComposedBeforeApplyMigrationGuards(context) {
    for (const guard of active) {
      await guard(context);
    }
  };
}

async function assertDirectWp1073dApplyAllowedInTx(client, migrationName) {
  await client.query(WP10_7_3D_LOCK_ORDER_SQL);
  const { rows } = await client.query(`
    select (select count(*)::bigint from public.direct_entry_capability_grants) as cap_count,
           (select count(*)::bigint from public.direct_entry_scope_grants) as scope_count,
           (select count(*)::bigint from public.work_report_team_leader_capability_grants) as bridge_count
  `);
  const row = rows?.[0] ?? {};
  const capCount = Number(row.cap_count ?? 0);
  const scopeCount = Number(row.scope_count ?? 0);
  const bridgeCount = Number(row.bridge_count ?? 0);
  const totalCount = capCount + scopeCount + bridgeCount;
  if (totalCount > 0) {
    throw new Error(
      `WP10-7-3D migration (${migrationName}) requires verified 3-table archive parity when legacy grant tables have existing rows ` +
        `(live counts: capability=${capCount}, scope=${scopeCount}, bridge=${bridgeCount}). ` +
        "Provide createWp1073dArchiveGuard(...) or run scripts/apply-migrations.mjs with --wp10-7-3d-archive-manifest <manifestPath>.",
    );
  }
}

async function defaultRunMigrationInTransaction(client, runMigrationBody) {
  await client.query("begin");
  try {
    await runMigrationBody();
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  }
}

export async function runMigrationApply({
  directory,
  loadConfig,
  createClient,
  log = console.log,
  errorLog = console.error,
  beforeApplyMigration = null,
  runInTransaction = null,
}) {
  const migrations = await readMigrations(directory);
  const { databaseUrl, projectRef = "local", usesPooler = false } = await loadConfig();
  const client = createClient(databaseUrl);
  await client.connect();
  log(
    `Kết nối DB thành công (project ref: ${String(projectRef).slice(0, 4)}***, pooler: ${usesPooler ? "có" : "không"})`,
  );

  await client.query(`
    create table if not exists public.schema_migrations (
      version     text primary key,
      checksum    text not null,
      applied_at  timestamptz not null default now()
    )
  `);

  const { rows: applied } = await client.query(
    "select version, checksum from public.schema_migrations",
  );
  const appliedMap = new Map(applied.map((r) => [r.version, r.checksum]));

  let appliedCount = 0;
  let skippedCount = 0;

  for (const migration of migrations) {
    const previous = appliedMap.get(migration.name);

    if (previous !== undefined) {
      const check = await verifyAppliedMigrationChecksum(
        client,
        migration,
        previous,
        appliedMap,
      );
      if (check.status === "postcondition_failed") {
        await client.end();
        throw new Error(
          `Migration ${migration.name} khớp checksum trong ledger nhưng kiểm tra hậu điều kiện bảo mật thất bại (postcondition failed: ${check.reason}). ` +
            "Chạy công cụ căn chỉnh ACL môi trường (scripts/align-routine-acl.mjs) trước khi áp dụng migration mới.",
        );
      }
      if (check.status === "mismatch") {
        await client.end();
        throw new Error(
          `Migration ${migration.name} đã áp dụng nhưng nội dung đã thay đổi (checksum mismatch${check.reason ? `: ${check.reason}` : ""}). ` +
            "Không sửa file migration đã áp dụng — hãy tạo file migration mới.",
        );
      }
      if (check.status === "compatible_historical") {
        log(
          `SKIP    ${migration.name} (đã áp dụng — tương thích checksum lịch sử trước PR #92 đã xác minh postconditions)`,
        );
      } else if (check.postconditionsChecked) {
        log(`SKIP    ${migration.name} (đã áp dụng — khớp checksum và đạt postconditions bảo mật)`);
      } else {
        log(`SKIP    ${migration.name} (đã áp dụng)`);
      }
      skippedCount += 1;
      continue;
    }

    const txRunner =
      typeof runInTransaction === "function"
        ? runInTransaction
        : defaultRunMigrationInTransaction;

    try {
      await txRunner(client, async () => {
        if (typeof beforeApplyMigration === "function") {
          await beforeApplyMigration({ client, migration });
        } else if (migration.name === WP10_7_2B_MIGRATION_NAME) {
          await assertDirectWp1072bApplyAllowedInTx(client);
        } else if (isWp1073dMigrationName(migration.name)) {
          await assertDirectWp1073dApplyAllowedInTx(client, migration.name);
        }
        await client.query(migrationSqlForTransaction(migration.sql));
        await client.query(
          "insert into public.schema_migrations (version, checksum) values ($1, $2)",
          [migration.name, migration.checksum],
        );
      });
      appliedMap.set(migration.name, migration.checksum);
      log(`APPLY   ${migration.name}`);
      appliedCount += 1;
    } catch (error) {
      await client.end();
      errorLog(`FAILED  ${migration.name}: ${error.message}`);
      throw error;
    }
  }

  log(
    `\nKết quả: ${appliedCount} áp dụng mới, ${skippedCount} bỏ qua, ${migrations.length} tổng.`,
  );

  const { rows: tables } = await client.query(`
    select table_name
      from information_schema.tables
     where table_schema = 'public'
       and table_name in ('data_sources', 'sync_runs', 'daily_recruitment_breakdown', 'sync_errors')
     order by table_name
  `);
  log(
    "Bảng hiện có: " +
      (tables.map((r) => r.table_name).join(", ") || "(không có)"),
  );

  await client.end();
  return { appliedCount, skippedCount, totalCount: migrations.length };
}
