import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  assertZeroOrphanTests,
  discoverRepoTestFiles,
  NON_CI_CLASSIFIED_TESTS,
  TEST_MANIFEST_CATEGORIES,
} from "./ci-test-manifest.mjs";

function collectActiveCiTestFiles() {
  const pkg = JSON.parse(readFileSync(path.resolve("package.json"), "utf8"));
  const rootCommands = pkg.scripts.test.split(/\s*&&\s*/).map((part) => {
    const match = /^pnpm (test:[a-zA-Z0-9._-]+)$/.exec(part.trim());
    assert.ok(match, `valid root test command: ${part}`);
    return match[1];
  });
  const files = new Set();
  for (const name of rootCommands) {
    const script = pkg.scripts[name];
    assert.equal(typeof script, "string", `missing script ${name}`);
    for (const part of script.split(/\s*&&\s*/)) {
      const tokens = part.trim().split(/\s+/);
      const idx = tokens.indexOf("--test");
      assert.ok(tokens[0] === "node" && idx >= 1 && idx < tokens.length - 1, `valid node --test in ${name}`);
      for (const f of tokens.slice(idx + 1)) {
        files.add(path.posix.normalize(f.replaceAll("\\", "/")));
      }
    }
  }
  return files;
}

test("R2.1 Zero-Orphan Test Manifest: every *.test.mjs file in src/ and scripts/ is either in active CI or explicitly classified", () => {
  const ciTestFiles = collectActiveCiTestFiles();
  const postgresTestFiles = new Set([
    "scripts/s0-t1-c-rpc-acl.test.mjs",
    "scripts/s0-a-schema-migrations-acl.test.mjs",
    "scripts/p3-1-w02a-concurrency.test.mjs",
    "scripts/pre-w2-hf-project-team-authority-concurrency.test.mjs",
    "scripts/w2-s1-stage-recovery-concurrency.test.mjs",
    "scripts/pre-w2-hf-draft-submission-delete-concurrency.test.mjs",
    "scripts/leave-management-wp1-concurrency.test.mjs",
    "scripts/w2s2-salary-advance-wp1-concurrency.test.mjs",
    "scripts/vfin-04-shared-advance-concurrency.test.mjs",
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
    "scripts/wp10-2-immediate-org-assignment-concurrency.test.mjs",
    "scripts/wp10-cross-department-recruitment-db.test.mjs",
    "scripts/wp10-3-leave-org-cutover-db.test.mjs",
    "scripts/wp10-4-org-department-heads-cutover-db.test.mjs",
    "scripts/wp10-5-actor-session-cutover-db.test.mjs",
    "scripts/wp10-6-immediate-work-report-assignment-db.test.mjs",
    "scripts/wp10-7-1b-drop-leave-department-approvers-db.test.mjs",
    "scripts/hf-block-move-unassign-team-leader-concurrency.test.mjs",
    "scripts/wp10-6-pause-windows-concurrency.test.mjs",
    "scripts/wp10-7-3d-archive-restore-db.test.mjs",
    "scripts/vendor-referrer-attribution-db.test.mjs",
    "scripts/collaborators-integration-db.test.mjs",
    "scripts/worker-portal-phase1-db.test.mjs",
    "scripts/worker-attendance-dot2-db.test.mjs",
    "scripts/worker-portal-phase1-integration-db.test.mjs",
    "scripts/reporting-overview-db.test.mjs",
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
    "scripts/crm-qlda-handoff-db.test.mjs",
    "scripts/worker-status-reopen-overlap-db.test.mjs",
    "scripts/crm-ads-attribution-credit-db.test.mjs",
    "scripts/mobile-satellite-compat-db.test.mjs",
    "scripts/crm-push-notifications-db.test.mjs",
    "scripts/crm-vendor-offboarding-pm-hybrid-db.test.mjs",
    "scripts/crm-telesale-and-pool-cleanup-db.test.mjs",
    "scripts/crm-sync-entry-conversion-perf-db.test.mjs",
    "scripts/worker-complaints-and-referrals-db.test.mjs",
    "scripts/vendor-finance-tax-ledger-db.test.mjs",
  ]);

  const summary = assertZeroOrphanTests({
    ciTestFiles,
    postgresTestFiles,
  });

  const allFiles = discoverRepoTestFiles();
  assert.equal(
    summary.activeCiTests + summary.nonCiClassifiedTests,
    allFiles.length,
    "active CI + classified non-CI must partition 100% of repository *.test.mjs files",
  );

  for (const [file, meta] of Object.entries(NON_CI_CLASSIFIED_TESTS)) {
    assert.ok(TEST_MANIFEST_CATEGORIES.includes(meta.category), `valid category for ${file}`);
    assert.ok(typeof meta.rationale === "string" && meta.rationale.length >= 15, `rationale for ${file}`);
  }

  // Verify fail-closed behavior when an unclassified test file is introduced:
  assert.throws(
    () =>
      assertZeroOrphanTests({
        ciTestFiles: new Set([...ciTestFiles].slice(1)),
        postgresTestFiles,
      }),
    /CI Zero-Orphan test manifest check failed/,
  );
});
