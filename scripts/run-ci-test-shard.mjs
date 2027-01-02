#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";

import { assertZeroOrphanTests } from "./ci-test-manifest.mjs";

const PGLITE_SHARD_COUNT = 10;
const POSTGRES_SHARD_COUNT = 3;
const POSTGRES_TARGET = "postgres";
const POSTGRES_TEST_FILES = new Set([
  "scripts/s0-t1-c-rpc-acl.test.mjs",
  "scripts/s0-a-schema-migrations-acl.test.mjs",
  "scripts/p3-1-w02a-concurrency.test.mjs",
  "scripts/pre-w2-hf-project-team-authority-concurrency.test.mjs",
  "scripts/w2-s1-stage-recovery-concurrency.test.mjs",
  "scripts/pre-w2-hf-draft-submission-delete-concurrency.test.mjs",
  "scripts/attendance-wp1-concurrency.test.mjs",
  "scripts/org-shell-01-departments-concurrency.test.mjs",
  "scripts/vfin-01-concurrency.test.mjs",
  "scripts/vfin-02-project-ledgers-concurrency.test.mjs",
  "scripts/vfin-04-shared-advance-concurrency.test.mjs",
  "scripts/leave-management-wp1-concurrency.test.mjs",
  "scripts/w2s2-salary-advance-wp1-concurrency.test.mjs",
  "scripts/offboarding-report-performance-pg.test.mjs",
  "scripts/recruitment-location-catalog-concurrency.test.mjs",
  "scripts/recruitment-posts-concurrency.test.mjs",
  "scripts/wp1-s1-immediate-assignments-concurrency.test.mjs",
  "scripts/wp3-person-account-org-concurrency.test.mjs",
  "scripts/wp5-role-access-foundation-concurrency.test.mjs",
  "scripts/wp5b2-role-access-cutover-concurrency.test.mjs",
  "scripts/wp7a-leave-explanations-org-authz-concurrency.test.mjs",
  "scripts/wp7b-attendance-org-scope-concurrency.test.mjs",
  "scripts/hf-nwc-acl-postcondition-repair.test.mjs",
  "scripts/wp8a-finance-org-authz-concurrency.test.mjs",
  "scripts/wp8b1-shared-admin-guards-concurrency.test.mjs",
  "scripts/wp8b2-location-posts-offboarding-concurrency.test.mjs",
  "scripts/wp8d-nav-readonly-concurrency.test.mjs",
  "scripts/wp8c1-contextual-tl-pm-guards-concurrency.test.mjs",
  "scripts/wp8c2-entry-worker-access-concurrency.test.mjs",
  "scripts/wp8d2-work-report-access-concurrency.test.mjs",
  "scripts/wp9-org-obligations-concurrency.test.mjs",
  "scripts/wp13-pr0-backend-filters-reason-concurrency.test.mjs",
  "scripts/pr28-unified-user-directory-concurrency.test.mjs",
  "scripts/pr28-permission-groups-concurrency.test.mjs",
  "scripts/pr28-cleanup-preflight-concurrency.test.mjs",
  "scripts/wp10-2-immediate-org-assignment-concurrency.test.mjs",
  "scripts/wp10-cross-department-recruitment-db.test.mjs",
  "scripts/wp10-3-leave-org-cutover-db.test.mjs",
  "scripts/wp10-4-org-department-heads-cutover-db.test.mjs",
  "scripts/wp10-5-actor-session-cutover-db.test.mjs",
  "scripts/wp10-6-immediate-work-report-assignment-db.test.mjs",
  "scripts/wp10-7-1b-drop-leave-department-approvers-db.test.mjs",
  "scripts/hf-block-move-unassign-team-leader-concurrency.test.mjs",
  "scripts/wp10-6-pause-windows-concurrency.test.mjs",
  "scripts/wp10-7-2a-retire-leave-unit-kind-db.test.mjs",
  "scripts/wp10-7-2b-drop-leave-profile-unit-kind-db.test.mjs",
  "scripts/wp10-7-3a-tl-effective-rollover-db.test.mjs",
  "scripts/wp10-7-3b-team-leader-authz-managed-cutover-db.test.mjs",
  "scripts/hf-direct-entry-catalog-privileged-edit-db.test.mjs",
  "scripts/wp10-7-3c-retire-legacy-grant-mirror-and-fallback-db.test.mjs",
  "scripts/wp10-7-3d-archive-restore-db.test.mjs",
  "scripts/vendor-referrer-attribution-db.test.mjs",
  "scripts/hf-dashboard-reporting-options-perf-db.test.mjs",
  "scripts/collaborators-integration-db.test.mjs",
  "scripts/partner-accounts-vendor-portal-db.test.mjs",
  "scripts/partner-vendor-finance-db.test.mjs",
  "scripts/worker-portal-phase1-db.test.mjs",
  "scripts/worker-attendance-dot2-db.test.mjs",
  "scripts/worker-portal-phase1-integration-db.test.mjs",
  "scripts/reporting-overview-db.test.mjs",
  "scripts/finance-v2-ctv-periods-overdue-db.test.mjs",
  "scripts/finance-v2-period-close-concurrency.test.mjs",
  "scripts/worker-identity-phase1-db.test.mjs",
  "scripts/worker-identity-phase2-db.test.mjs",
  "scripts/worker-identity-phase3-db.test.mjs",
  "scripts/worker-identity-phase4-acceptance.test.mjs",
  "scripts/worker-identity-phase6-rehearsal.test.mjs",
  "scripts/worker-identity-r3-db.test.mjs",
  "scripts/worker-identity-r4-auto-merge-db.test.mjs",
  "scripts/hrp-staff-profile-phase1-db.test.mjs",
  "scripts/hrp-staff-profile-phase2-db.test.mjs",
  "scripts/hrp-staff-profile-phase4-rehearsal.test.mjs",
  "scripts/hrp-auto-employee-code-and-backfill-db.test.mjs",
  "scripts/hrp-unify-joined-on-work-start-db.test.mjs",
  "scripts/hrp-tech-fixes-db.test.mjs",
    "scripts/eliminate-duplicate-cccd-db.test.mjs",
  "scripts/crm-v1-foundation-db.test.mjs",
  "scripts/crm-v1-phase2-db.test.mjs",
  "scripts/crm-v1-phase3-db.test.mjs",
  "scripts/crm-v1-phase4-db.test.mjs",
  "scripts/crm-v1-hotfix2-db.test.mjs",
  "scripts/bi-home-summary-db.test.mjs",
  "scripts/crm-qlda-handoff-db.test.mjs",
  "scripts/worker-temporary-loan-db.test.mjs",
  "scripts/worker-status-reopen-overlap-db.test.mjs",
  "scripts/crm-ads-attribution-credit-db.test.mjs",
  "scripts/pending-intake-cancel-and-batch-view-db.test.mjs",
  "scripts/mobile-satellite-compat-db.test.mjs",
  "scripts/project-hub-360-db.test.mjs",
  "scripts/security-audit-hardening-db.test.mjs",
  "scripts/bot-reporting-summary-db.test.mjs",
  "scripts/bot-reporting-executive-suite-db.test.mjs",
  "scripts/crm-push-notifications-db.test.mjs",
  "scripts/crm-vendor-offboarding-pm-hybrid-db.test.mjs",
  "scripts/crm-telesale-and-pool-cleanup-db.test.mjs",
  "scripts/approval-hub-phase1-facade-db.test.mjs",
  "scripts/approval-hub-phase2-engine-db.test.mjs",
  "scripts/workday-payroll-phase3-db.test.mjs",
  "scripts/approval-workday-phase4a-db.test.mjs",
  "scripts/approval-workday-phase5-db.test.mjs",
  "scripts/crm-sync-entry-conversion-perf-db.test.mjs",
  "scripts/worker-complaints-and-referrals-db.test.mjs",
  "scripts/approval-hub-inbox-perf-db.test.mjs",
  "scripts/branch-360-phases-2-to-5-db.test.mjs",
  "scripts/vendor-finance-tax-ledger-db.test.mjs",
  "scripts/worker-borrowed-cccd-db.test.mjs",
  "scripts/crm-branch-leader-hard-scoping-db.test.mjs",
  "scripts/project-payroll-schedule-and-workday-check-db.test.mjs",
  "scripts/project-payroll-payslips-and-advance-reconcile-db.test.mjs",
  "scripts/accounting-kpi-quantitative-engine-db.test.mjs",
  "scripts/vietnamese-search-fold-db.test.mjs",
  "scripts/worker-app-notifications-db.test.mjs",
  "scripts/worker-account-username-multi-login-db.test.mjs",
  "scripts/unified-payroll-wave1-db.test.mjs",
  "scripts/unified-payroll-wave2-db.test.mjs",
  "scripts/unified-payroll-wave3-db.test.mjs",
  "scripts/unified-payroll-wave4-db.test.mjs",
  "scripts/worker-guest-self-registration-db.test.mjs",
]);
// shortcut: median suite durations (s) from green CI runs #517, #518, #519, #522, #523
// (49071627960, 49074183288, 49075086111, 49090835940, 49091314951);
// refresh when shard times drift. Unmeasured/new suites fall back to 1s.
const PGLITE_TEST_WEIGHTS = {
  "test:pre-w2-hf-d3-a-account-personnel-db": 115.8,
  "test:p3-w05a": 97.4,
  "test:p1.6-i04c3-s01": 93.9,
  "test:p3-1-hf-r1-duplicate-cccd-submit-confirmation": 83.5,
  "test:p3-1-hf-duplicate-cccd-report": 71.9,
  "test:org-appearance": 63.2,
  "test:p2.5-w02": 61.7,
  "test:r1-current-state-authorization": 60.1,
  "test:p1.6-i04c2b": 57.8,
  "test:pr28-cleanup-preflight": 55.3,
  "test:wp2a-effective-access-shadow": 51.9,
  "test:wp8d2-work-report-access": 51,
  "test:org-maintenance": 50.6,
  "test:pre-w2-hf-project-team-authority-db": 49.3,
  "test:t0-import": 46.7,
  "test:portal-branding": 45.5,
  "test:wp-hr-bulletins-foundation": 43.8,
  "test:p2.5-hf-create-rehire": 41.8,
  "test:pre-w2-p1-worker-export-backend": 40.6,
  "test:wp3-person-account-org": 39.6,
  "test:wp8c1-contextual-tl-pm-guards": 39.6,
  "test:p2-de-dim-hotfix": 38.2,
  "test:p2.5-w03": 37.3,
  "test:wp8b2-location-posts-offboarding": 36.4,
  "test:wp10-6-pause-windows": 36.3,
  "test:hf-block-move-unassign-team-leader": 35.8,
  "test:wp9-org-obligations": 35.8,
  "test:p2.5-w05": 34.6,
  "test:pre-w2-hf-d2-active-duplicate-cccd-semantics": 34.4,
  "test:p2.5-hf-r2": 32.8,
  "test:p1.6-w03": 32.3,
  "test:p2.5-hf-r5": 31.9,
  "test:pr28-unified-user-directory": 29.9,
  "test:wp8b1-shared-admin-guards": 29.9,
  "test:pr28-permission-groups": 27.6,
  "test:p3-w07a-r2-contract-hotfix": 27,
  "test:wp7b-attendance-org-scope": 26.8,
  "test:p2.5-hf-r3": 26.2,
  "test:wp7a-leave-explanations-org-authz": 23,
  "test:p2.5-hf-r1": 22.3,
  "test:hf-worker-edit-history": 22.2,
  "test:vfin-02": 21.8,
  "test:wp8c2-entry-worker-access": 21.5,
  "test:pre-wave2-cccd-review": 21.4,
  "test:w2-s1-backend": 21.3,
  "test:ai-reports-retirement": 20.2,
  "test:p2.5-w06a": 19.6,
  "test:p3-1-w03a-r2-account-read": 19.6,
  "test:p3-1-w03a-app-user-lifecycle": 19.5,
  "test:p3-w05b-a-team-reporting": 19.2,
  "test:p3-1-w01a-capability-contract": 19,
  "test:pre-w2-hf-c-global-duplicate-cccd-read-access": 18.8,
  "test:attendance-wp1": 18.5,
  "test:p3-1-w02c-labor-type-catalog": 18.5,
  "test:p2.5-status-default": 18,
  "test:f1-work-reports": 17.6,
  "test:p1.6-w04-s04c-s03b3-r1": 17.4,
  "test:p3-1-w01b-personnel": 17.2,
  "test:wp13-pr0-backend": 17.2,
  "test:attendance-monthly-matrix": 17.1,
  "test:leave-management-wp1": 17.1,
  "test:f1-5-work-reports-wp1": 17,
  "test:wp5b2-role-access-cutover": 17,
  "test:p1.6-w04-s04c-s02b": 16.7,
  "test:f1.5-work-reports-wp3": 16.5,
  "test:cccd-qr-stage1": 16.3,
  "test:r2-1": 16.3,
  "test:p3-1-w01c-a-team-catalog": 16.2,
  "test:recruitment-location-catalog": 16.2,
  "test:p3-1-w02b-vendor-catalog": 16.1,
  "test:p3-1-w02c-r2-labor-type-display": 15.6,
  "test:wp5-role-access-foundation": 15.6,
  "test:p1.6-w04-s04c-s02c": 15.3,
  "test:p3-1-w02c-r3-own-draft-display": 15.1,
  "test:p3-1-w01c-b-team-membership": 14.6,
  "test:p2.5-reviewer-hotfix": 14.4,
  "test:wf01": 14,
  "test:wp8d-nav-readonly": 12.5,
  "test:recruitment-posts": 12.3,
  "test:p3-1-w01d-a1a-leader-schema": 11.9,
  "test:attendance-admin-report": 10.8,
  "test:salary-advance-wp1": 10.3,
  "test:hf-duplicate-entry-void-download": 10.2,
  "test:p3-1-w01d-a2-leader-server": 10.2,
  "test:wp8a-finance-org-authz": 10.2,
  "test:offboarding-report": 9.5,
  "test:pr28-integrations-retirement": 9.4,
  "test:public-job-applications": 9.3,
  "test:vfin-bulk-import-db": 8.9,
  "test:vfin-01": 8.4,
  "test:work-reports-reader-contract": 8.1,
  "test:wp-hr-bulletins-api": 8,
  "test:wp10-2-immediate-org-assignment": 8,
  "test:hf-account-create-replay": 7.9,
  "test:org-shell-01": 7.6,
  "test:p3-1-w01d-a1b2-leader-write": 7.2,
  "test:p3-w07b-project-scope": 7,
  "test:wf04": 7,
  "test:wf02": 6.8,
  "test:f2-work-reports-wp3": 6.7,
  "test:wp1-s1-immediate-assignments": 6.3,
  "test:p3-1-hf-recruiter-alias": 6.2,
  "test:pre-w2-hf-draft-submission-delete": 5.8,
  "test:p3-w07a-r3-vendor-doc-upload": 5.7,
  "test:wp13-pr2-unified-personnel": 5.6,
  "test:detailed-recruitment-matrix": 5.5,
  "test:wf03": 5.4,
  "test:main": 5.3,
  "test:p1.6-w04-s03a": 4.9,
  "test:postgrest-conflict-sqlstate": 4.5,
  "test:p3-w07a-r4": 4.2,
  "test:p3-1-w01d-a1b1-leader-read": 3.9,
  "test:worker-identity-phase5": 3.9,
  "test:project-hub-api": 3.4,
  "test:p3-1-w02a-team-leader-project-manager": 3.3,
  "test:p2.5-w06": 2.9,
  "test:p3-1-w02c-ui-dynamic-catalog": 2.4,
  "test:p1.6-w04-s04a": 2.3,
  "test:recruitment-posts-ui": 2.3,
  "test:p1.6-w04-s03cd": 2.1,
  "test:wp4-org-person-admin-ui": 2.1,
  "test:crm-v1-phase3-unit": 1.9,
  "test:p1.6-i04c3-r3a": 1.9,
  "test:worker-portal-ui": 1.8,
  "test:worker-complaints-referrals-ui": 1.5,
  "test:project-hub-ui": 1.8,
  "test:crm-v1-phase4-unit": 1.6,
  "test:w2-s1-worker-portrait-ui": 1.6,
  "test:r2-2": 1.5,
  "test:apply-migrations": 1.4,
  "test:public-jobs-portal": 1.4,
  "test:wp6-effective-access-ui": 1.4,
  "test:wp-hr-bulletins-ui": 1.3,
  "test:bi-home-unit": 1.2,
  "test:server": 1.2,
  "test:hf-vpsttt-object-storage": 1,
  "test:hrp-staff-profile-phase3": 1,
  "test:wp13-pr1-navigation": 1,
  "test:p3-1-hf-admin-direct-catalog-navigation": 0.8,
  "test:vfin-01-ui": 0.8,
  "test:vfin-bulk-import": 0.8,
  "test:p3-1-hf-mobile-theme-menu": 0.7,
  "test:collaborators-ctv": 0.6,
  "test:f1-work-reports-wp3": 0.6,
  "test:p1.6-i04c3-r2": 0.6,
  "test:worker-attendance-dot2": 0.6,
  "test:crm-v1-workspace-api": 0.5,
  "test:p1.6-w04-s04b-s01": 0.5,
  "test:partner-accounts-vendor-portal": 0.5,
  "test:pre-w2-hf-d3-bc-account-personnel": 0.5,
  "test:app-nav-02a": 0.4,
  "test:crm-v1-hotfix2-unit": 0.4,
  "test:p1.6-w04-s04c-s02a": 0.4,
  "test:p3-1-w04-a1-a2": 0.4,
  "test:satellite-compat": 0.4,
  "test:spreadsheet-security": 0.4,
  "test:worker-identity-phase2": 0.4,
  "test:worker-identity-phase3": 0.4,
  "test:worker-identity-phase4": 0.4,
  "test:crm-n8n-ingest": 0.3,
  "test:org-shell-01-ui": 0.3,
  "test:p1.6-w04-s04b-r2a": 0.3,
  "test:p3-w06b": 0.3,
  "test:p3-w09a": 0.3,
  "test:partner-vendor-finance": 0.3,
  "test:pre-w2-hf-project-team-batch": 0.3,
  "test:reporting-overview": 0.3,
  "test:salary-advance-wp2-ui": 0.3,
  "test:f2-work-reports-wp1": 0.2,
  "test:hrp-staff-profile-phase2": 0.2,
  "test:leave-management-wp2-ui": 0.2,
  "test:p1.6-i04c3-r3b": 0.2,
  "test:p1.6-i04c3-r4-s02": 0.2,
  "test:p1.6-w01": 0.2,
  "test:p1.6-w04-s03b": 0.2,
  "test:p1.6-w04-s04c-s03b1": 0.2,
  "test:p1.6-w04-s04c-s03b2": 0.2,
  "test:p3-1-hf-change-request-panel": 0.2,
  "test:p3-1-w04-a3-membership-ui": 0.2,
  "test:p3-1-w04-a4-team-ui": 0.2,
  "test:p3-1-w04-b-team-leader-ui": 0.2,
  "test:p3-1-w04-c-vendor-ui": 0.2,
  "test:p3-1-w04-d-labor-type-ui": 0.2,
  "test:p3-1-w05-a-existing-account-ui": 0.2,
  "test:p3-w06c": 0.2,
  "test:p3-w06d": 0.2,
  "test:pending-intake-cancel-unit": 0.2,
  "test:pre-w2-hf-project-team-authority-ui": 0.2,
  "test:pre-w2-hf-ui-labels": 0.2,
  "test:pre-w2-p1-worker-export-ui": 0.2,
  "test:pre-w2-p2-worker-name-correction": 0.2,
  "test:worker-portal-phase1": 0.2,
  "test:p1.6-w02": 0.1,
  "test:p1.6-w04-s02": 0.1,
  "test:branch-360-phase1-db": 8,
  "test:branch-360-phase1-api": 1,
  "test:branch-360-phase1-ui": 1,
  "test:branch-360-phases-2-to-5-api": 1.5,
  "test:branch-360-phases-2-to-5-ui": 1.5,
  "test:worker-notifications-api": 1.2,
  "test:worker-notifications-ui": 1.2,
  "test:factory-bcc-engine": 2.5,
  "test:unified-payroll-wave1-api-ui": 2.0,
  "test:wave3-excel-outputs": 2.0,
  "test:unified-payroll-wave3-api-ui": 2.5,
  "test:wave4-bcc-bank-parser": 2.0,
  "test:unified-payroll-wave4-api-ui": 2.5,
  "test:worker-guest-self-registration-api-ui": 2.0,
};
const POSTGRES_TEST_WEIGHTS = {
  "test:hf-nwc-acl-postcondition": 241.1,
  "test:security-audit-hardening-db": 42,
  "test:wp10-7-3c-retire-legacy-grant-mirror-and-fallback": 35.3,
  "test:wp10-7-1b-drop-leave-department-approvers": 29.6,
  "test:worker-identity-phase6": 26.9,
  "test:wp10-6-immediate-work-report-assignment": 25.4,
  "test:worker-identity-phase1": 23.4,
  "test:wp10-5-actor-session-cutover": 20.8,
  "test:eliminate-duplicate-cccd": 17.9,
  "test:wp10-7-3b-team-leader-authz-managed-cutover": 17.2,
  "test:bot-reporting-executive-suite-db": 22,
  "test:bot-reporting-summary-db": 17,
  "test:wp10-7-3d-archive-restore": 16.5,
  "test:crm-v1-hotfix2": 15.8,
  "test:crm-qlda-handoff": 15.3,
  "test:wp7b-attendance-org-scope": 15.3,
  "test:offboarding-report": 13.5,
  "test:vendor-referrer-attribution": 13.3,
  "test:hrp-unify-joined-on-work-start": 10.9,
  "test:worker-identity-phase4": 9.8,
  "test:pr28-cleanup-preflight": 9.5,
  "test:hrp-auto-employee-code-and-backfill": 9.4,
  "test:wp10-7-2b-drop-leave-profile-unit-kind": 9.1,
  "test:finance-v2-db": 8.9,
  "test:vfin-tax-ledger-db": 9,
  "test:worker-identity-phase3": 8.7,
  "test:project-hub-360-db": 8.5,
  "test:bi-home-db": 8,
  "test:crm-v1-phase4": 8,
  "test:crm-vendor-offboarding-pm-hybrid-db": 8,
  "test:crm-telesale-and-pool-cleanup-db": 9,
  "test:worker-attendance-dot2": 8,
  "test:worker-identity-phase2": 7.7,
  "test:worker-temporary-loan": 7.5,
  "test:s0-t1-c-rpc-acl": 7.4,
  "test:crm-v1-foundation": 7.1,
  "test:mobile-satellite-compat-db": 7,
  "test:hrp-tech-fixes": 6.7,
  "test:partner-accounts-vendor-portal": 6.7,
  "test:reporting-overview": 6.7,
  "test:hrp-staff-profile-phase1": 6.5,
  "test:wp10-2-immediate-org-assignment": 6.4,
  "test:crm-v1-phase2-db": 6.3,
  "test:pr28-permission-groups": 6.3,
  "test:worker-portal-phase1": 6.3,
  "test:crm-v1-phase3": 6.2,
  "test:wp10-4-org-department-heads": 6.2,
  "test:attendance-wp1": 5.9,
  "test:collaborators-integration": 5.9,
  "test:hrp-staff-profile-phase2": 5.9,
  "test:hrp-staff-profile-phase4": 5.9,
  "test:worker-identity-r4": 5.9,
  "test:worker-status-reopen-overlap": 5.9,
  "test:wp8d2-work-report-access": 5.9,
  "test:crm-ads-attribution-credit": 5.8,
  "test:partner-vendor-finance": 5.8,
  "test:pending-intake-cancel-db": 5.8,
  "test:worker-portal-phase1-integration-db": 5.7,
  "test:wp9-org-obligations": 5.7,
  "test:wp10-3-leave-org-cutover": 5.6,
  "test:wp10-7-3a-tl-effective-rollover": 5.6,
  "test:hf-dashboard-reporting-options-perf": 5.5,
  "test:worker-identity-r3": 5.5,
  "test:wp10-7-2a-retire-leave-unit-kind": 5.2,
  "test:wp10-cross-department-recruitment": 4.5,
  "test:wp5b2-role-access-cutover": 4.5,
  "test:hf-block-move-unassign-team-leader": 4.4,
  "test:wp8c2-entry-worker-access": 4.4,
  "test:wp10-6-pause-windows": 4.3,
  "test:wp7a-leave-explanations-org-authz": 4.3,
  "test:pre-w2-hf-project-team-authority-db": 4.2,
  "test:salary-advance-wp1": 4.2,
  "test:s0-a-schema-migrations-acl": 4.1,
  "test:wp3-person-account-org": 4.1,
  "test:wp5-role-access-foundation": 4.1,
  "test:hf-direct-entry-catalog-privileged-edit": 4,
  "test:org-shell-01": 4,
  "test:pre-w2-hf-draft-submission-delete": 3.9,
  "test:p3-1-w02a-team-leader-project-manager": 3.8,
  "test:pr28-unified-user-directory": 3.8,
  "test:w2-s1-backend": 3.8,
  "test:wp8a-finance-org-authz": 3.8,
  "test:recruitment-posts": 3.7,
  "test:wp8b2-location-posts-offboarding": 3.7,
  "test:wp8c1-contextual-tl-pm-guards": 3.7,
  "test:wp8d-nav-readonly": 3.7,
  "test:leave-management-wp1": 3.6,
  "test:wp8b1-shared-admin-guards": 3.6,
  "test:vfin-02": 3.5,
  "test:wp13-pr0-backend": 3.5,
  "test:recruitment-location-catalog": 3.2,
  "test:wp1-s1-immediate-assignments": 3.1,
  "test:worker-complaints-referrals-db": 12,
  "test:vfin-01": 2.5,
  "test:crm-sync-entry-conversion-perf-db": 20,
  "test:approval-hub-inbox-perf-db": 20,
  "test:branch-360-phases-2-to-5-db": 18,
  "test:project-payroll-schedule-db": 10,
  "test:project-payroll-payslips-db": 12,
  "test:accounting-kpi-db": 10,
  "test:worker-account-username-multi-login-db": 10,
  "test:unified-payroll-wave1-db": 12,
  "test:unified-payroll-wave2-db": 12,
  "test:unified-payroll-wave3-db": 12,
  "test:unified-payroll-wave4-db": 12,
  "test:worker-guest-self-registration-db": 12,
};

const rawArgs = process.argv.slice(2);
const listOnly = rawArgs.includes("--list");
const positionalArgs = rawArgs.filter((arg) => arg !== "--list");
const isPostgres = positionalArgs[0] === POSTGRES_TARGET;
const targetShardCount = isPostgres ? POSTGRES_SHARD_COUNT : PGLITE_SHARD_COUNT;
const expectedArgCount = isPostgres ? 2 : 1;
const shardArg = isPostgres ? positionalArgs[1] : positionalArgs[0];
const shard = /^\d+$/.test(shardArg ?? "") ? Number(shardArg) : Number.NaN;

if (positionalArgs.length !== expectedArgCount ||
    !Number.isInteger(shard) || shard < 1 || shard > targetShardCount) {
  throw new Error(
    `Target must be <1..${PGLITE_SHARD_COUNT}> or `
      + `${POSTGRES_TARGET} <1..${POSTGRES_SHARD_COUNT}> (optional --list).`,
  );
}

const packageJson = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
const rootCommands = packageJson.scripts.test.split(/\s*&&\s*/).map((part) => {
  const match = /^pnpm (test:[a-zA-Z0-9._-]+)$/.exec(part.trim());
  if (match === null) {
    throw new Error(`Unsupported command in package.json scripts.test: ${part}`);
  }
  return match[1];
});

const seenTestInvocations = new Set();
let originalTestCount = 0;
let duplicateTestCount = 0;

const plannedCommands = rootCommands.map((name, index) => {
  const script = packageJson.scripts[name];
  if (typeof script !== "string") {
    throw new Error(`Test command is missing from package.json scripts: ${name}`);
  }

  const commands = script.split(/\s*&&\s*/).flatMap((part) => {
    const tokens = part.trim().split(/\s+/);
    const testFlagIndex = tokens.indexOf("--test");
    if (tokens[0] !== "node" || testFlagIndex < 1 || testFlagIndex === tokens.length - 1) {
      throw new Error(`Unsupported test command in package.json scripts.${name}: ${part}`);
    }

    const nodeArgs = tokens.slice(1, testFlagIndex);
    const testFiles = tokens.slice(testFlagIndex + 1).filter((testFile) => {
      originalTestCount += 1;
      const normalizedPath = path.posix.normalize(testFile.replaceAll("\\", "/"));
      const invocationKey = JSON.stringify([nodeArgs, normalizedPath]);
      if (seenTestInvocations.has(invocationKey)) {
        duplicateTestCount += 1;
        return false;
      }
      seenTestInvocations.add(invocationKey);
      return true;
    });

    return testFiles.length === 0
      ? []
      : [{ nodeArgs, testFiles }];
  });

  return { name, index, commands };
});

const uniqueTestCount = plannedCommands.reduce(
  (total, plan) => total + plan.commands.reduce(
    (commandTotal, command) => commandTotal + command.testFiles.length,
    0,
  ),
  0,
);

if (uniqueTestCount !== seenTestInvocations.size) {
  throw new Error("CI test de-duplication produced an inconsistent test plan.");
}

const normalizeTestPath = (testFile) => path.posix.normalize(testFile.replaceAll("\\", "/"));
const selectPlans = (predicate) => plannedCommands.flatMap((plan) => {
  const commands = plan.commands.flatMap((command) => {
    const testFiles = command.testFiles.filter(predicate);
    return testFiles.length === 0 ? [] : [{ ...command, testFiles }];
  });
  return commands.length === 0 ? [] : [{ ...plan, commands }];
});
const postgresPlans = selectPlans((testFile) => POSTGRES_TEST_FILES.has(normalizeTestPath(testFile)));
const pglitePlans = selectPlans((testFile) => !POSTGRES_TEST_FILES.has(normalizeTestPath(testFile)));
const countTests = (plans) => plans.reduce(
  (total, plan) => total + plan.commands.reduce(
    (commandTotal, command) => commandTotal + command.testFiles.length,
    0,
  ),
  0,
);
const postgresTestCount = countTests(postgresPlans);
const pgliteTestCount = countTests(pglitePlans);

if (postgresTestCount !== POSTGRES_TEST_FILES.size ||
    pgliteTestCount + postgresTestCount !== uniqueTestCount) {
  throw new Error("CI test split must cover every unique test exactly once.");
}

const allScheduledFiles = new Set(
  plannedCommands.flatMap((plan) =>
    plan.commands.flatMap((command) => command.testFiles.map(normalizeTestPath)),
  ),
);
assertZeroOrphanTests({
  ciTestFiles: allScheduledFiles,
  postgresTestFiles: POSTGRES_TEST_FILES,
});

const packShards = (plans, shardCount, weights) => {
  const shards = Array.from({ length: shardCount }, () => ({ plans: [], weight: 0 }));
  for (const plan of [...plans].sort((left, right) =>
    (weights[right.name] ?? 1) - (weights[left.name] ?? 1) || left.index - right.index)) {
    const destination = shards.reduce((lightest, candidate) =>
      candidate.weight < lightest.weight ? candidate : lightest);
    destination.plans.push(plan);
    destination.weight += weights[plan.name] ?? 1;
  }
  return shards;
};

const pgliteShards = packShards(pglitePlans, PGLITE_SHARD_COUNT, PGLITE_TEST_WEIGHTS);
const postgresShards = packShards(postgresPlans, POSTGRES_SHARD_COUNT, POSTGRES_TEST_WEIGHTS);

if (pgliteShards.reduce((total, item) => total + countTests(item.plans), 0) !== pgliteTestCount) {
  throw new Error("CI PGlite sharding produced an inconsistent test plan.");
}
if (postgresShards.reduce((total, item) => total + countTests(item.plans), 0) !== postgresTestCount) {
  throw new Error("CI PostgreSQL sharding produced an inconsistent test plan.");
}
if (pgliteShards.some((item) => item.plans.length === 0)) {
  throw new Error("CI PGlite sharding produced an empty shard.");
}
if (postgresShards.some((item) => item.plans.length === 0)) {
  throw new Error("CI PostgreSQL sharding produced an empty shard.");
}

const activeWeights = isPostgres ? POSTGRES_TEST_WEIGHTS : PGLITE_TEST_WEIGHTS;
const selectedShard = (isPostgres ? postgresShards : pgliteShards)[shard - 1];
const selected = selectedShard.plans;

const selectedCommandCount = selected.reduce(
  (total, plan) => total + plan.commands.length,
  0,
);
const selectedTestCount = selected.reduce(
  (total, plan) => total + plan.commands.reduce(
    (commandTotal, command) => commandTotal + command.testFiles.length,
    0,
  ),
  0,
);

console.log(
  `CI test plan: ${pgliteTestCount} PGlite and ${postgresTestCount} real PostgreSQL `
    + `file invocations; `
    + `${duplicateTestCount} exact duplicates removed from ${originalTestCount}`,
);
const targetLabel = isPostgres
  ? `Real PostgreSQL concurrency shard ${shard}/${POSTGRES_SHARD_COUNT}`
  : `PGlite shard ${shard}/${PGLITE_SHARD_COUNT}`;
console.log(`${targetLabel}: ${selected.length} package scripts, `
  + `${selectedCommandCount} node commands, ${selectedTestCount} file invocations, `
  + `${selectedShard.weight.toFixed(1)}s estimated`);
if (listOnly) {
  for (const plan of selected) {
    for (const command of plan.commands) {
      console.log(`${plan.name}: node ${[...command.nodeArgs, "--test", ...command.testFiles].join(" ")}`);
    }
  }
  process.exit(0);
}

const summaryPath = process.env.GITHUB_STEP_SUMMARY;
if (summaryPath) {
  appendFileSync(summaryPath,
    `### ${targetLabel} (${selectedShard.weight.toFixed(1)}s estimated)\n\n| Test suite | Actual | Estimated | Result |\n`
      + "|---|---:|---:|---|\n", "utf8");
}

for (const plan of selected) {
  const startedAt = Date.now();
  const finishPlan = (result) => {
    if (!summaryPath) return;
    const actual = ((Date.now() - startedAt) / 1000).toFixed(1);
    const estimated = (activeWeights[plan.name] ?? 1).toFixed(1);
    appendFileSync(summaryPath,
      `| ${plan.name} | ${actual}s | ${estimated}s | ${result} |\n`, "utf8");
  };
  for (const command of plan.commands) {
    const args = [...command.nodeArgs, "--test", ...command.testFiles];
    console.log(
      `\n[CI ${targetLabel}] ${plan.name}: node ${args.join(" ")}`,
    );
    const result = spawnSync(process.execPath, args, { stdio: "inherit" });
    if (result.error) {
      finishPlan("error");
      throw result.error;
    }
    if (result.status !== 0) {
      finishPlan("failed");
      process.exit(result.status ?? 1);
    }
  }
  finishPlan("passed");
}
