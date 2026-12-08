/**
 * Phase 6.1 Worker Identity — Real PostgreSQL 18 End-to-End Rehearsal Suite.
 *
 * Wraps the 5-stage Phase 6.1 rehearsal against an isolated ephemeral PG18 cluster
 * (`LC_COLLATE='C'`, `LC_CTYPE='C'`, all 295 migrations applied, torn down cleanly):
 *   1. Stage 1 — Phase 1 Read-Only Dry-Run (`REPEATABLE READ READ ONLY`, zero mutations).
 *   2. Stage 2 — BEFORE Reconciliation Snapshot across identity, episodes, downstream, history/perms, & 3 reporting paths.
 *   3. Stage 3 — Backfill Apply (Run #1) + Idempotent Re-Run (Run #2: 0 new profiles/aliases/holds/modified entries).
 *   4. Stage 4 — AFTER Reconciliation Audit (`BEFORE === AFTER`, 100% legacy `hrp-` resolution, 0 historical recruitment drift).
 *   5. Stage 5 — Safe Rollback Rehearsal (`POST_ROLLBACK === BEFORE`, pre-existing 0-ep profile intact) + Run #3 repeatable re-apply + fail-closed post-mutation rollback barrier.
 *   6. PII-Safety & Zero-Leakage verification on JSON + Markdown reports + trigger integrity + clean temp-cluster teardown.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  applyWorkerIdentityBackfill,
  bootEphemeralPg18Cluster,
  captureReconciliationSnapshot,
  compareReconciliationSnapshots,
  parsePeriodKeys,
  renderPhase6RehearsalMarkdown,
  rollbackWorkerIdentityBackfill,
  runPhase6Rehearsal,
  seedPhase6RehearsalFixture,
} from "./worker-identity-phase6-rehearsal.mjs";
import { legacyWorkerDateSql, runWorkerIdentityDryRun } from "./worker-identity-phase1-dry-run.mjs";

const REHEARSAL_SCRIPT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "worker-identity-phase6-rehearsal.mjs",
);

function runRehearsalCli(args) {
  return spawnSync(process.execPath, [REHEARSAL_SCRIPT, ...args], {
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 10 * 1024 * 1024,
  });
}

function hasPg18Binaries() {
  const binDir =
    process.env.P3_1_W02A_PG_BIN ??
    (process.platform === "win32" ? "C:\\Program Files\\PostgreSQL\\18\\bin" : "");
  for (const name of ["initdb", "pg_ctl"]) {
    const candidate = binDir
      ? path.join(binDir, `${name}${process.platform === "win32" ? ".exe" : ""}`)
      : name;
    const res = spawnSync(candidate, ["--version"], { encoding: "utf8", windowsHide: true });
    if (res.error || res.status !== 0) return false;
  }
  return true;
}

const HAS_PG18 = hasPg18Binaries();

describe("Phase 6.1 Worker Identity Rehearsal — Dry-Run, Idempotent Backfill, Audit & Rollback (PG18, LC_COLLATE=C)", { skip: !HAS_PG18 }, () => {
  let cluster = null;
  let fixture = null;
  let stage1DryRun = null;
  let beforeSnap = null;
  let run1 = null;
  let afterRun1 = null;
  let run2 = null;
  let afterRun2 = null;
  let rollback1 = null;
  let postRollback = null;
  let run3 = null;
  let afterRun3 = null;

  before(async () => {
    cluster = await bootEphemeralPg18Cluster();
    fixture = await seedPhase6RehearsalFixture(cluster.client);
  });

  after(async () => {
    const tmpDir = cluster?.tmpDir;
    if (cluster) {
      await cluster.cleanup();
      cluster = null;
    }
    if (tmpDir) {
      await assert.rejects(() => access(tmpDir), "Temp PG18 directory must be cleanly removed after teardown");
    }
  });

  it("Stage 1 & 2: Phase 1 read-only dry-run & BEFORE snapshot match realistic UAT-like dataset on LC_COLLATE=C", async () => {
    assert.deepEqual(cluster.locale, { collate: "C", ctype: "C" });
    assert.ok(cluster.migrationsCount >= 295, `Expected >=295 migrations applied, got ${cluster.migrationsCount}`);

    stage1DryRun = await runWorkerIdentityDryRun(cluster.client, { sourceMode: "fixture" });
    assert.equal(stage1DryRun.readOnlyVerified, true);
    assert.equal(stage1DryRun.transactionIsolation, "REPEATABLE READ READ ONLY");

    const s = stage1DryRun.summary;
    assert.equal(s.totalRows, 24);
    assert.equal(s.activeSubmitted, 20);
    assert.equal(s.unsubmittedDraft, 2, "1 DRAFT + 1 REVIEW");
    assert.equal(s.deletedOrVoided, 2, "1 VOIDED + 1 DELETED submission");

    assert.equal(s.activeBuckets.PROVISIONAL_SINGLE_CCCD12, 3);
    assert.equal(s.activeBuckets.PROVISIONAL_CLUSTER_CLEAN, 9, "2 (Ánh) + 2 (A+B) + 2 (future) + 3 (A/B/C)");
    assert.equal(s.activeBuckets.REVIEW_IDENTITY_CONFLICT, 2, "conflicting names on same CCCD");
    assert.equal(s.activeBuckets.REVIEW_MISSING_DOB, 2, "missing or invalid DOB in multi-episode cluster");
    assert.equal(s.activeBuckets.LEGACY_CMND_9, 2, "valid 9-digit CMNDs");
    assert.equal(s.activeBuckets.MISSING_OR_INVALID_CCCD, 2, "000000000 CMND + omitted CCCD");

    // Verify legacyWorkerDateSql calendar validation across ISO, DD/MM/YYYY, leap-year, and malformed inputs
    const { rows: [dateCheck] } = await cluster.client.query(`
      select
        ${legacyWorkerDateSql("'1994-04-12'")} as valid_iso,
        ${legacyWorkerDateSql("'12/04/1994'")} as valid_dmy,
        ${legacyWorkerDateSql("'29/02/2024'")} as valid_leap,
        ${legacyWorkerDateSql("'2002-28-12'")} as invalid_swapped_iso,
        ${legacyWorkerDateSql("'29/02/2023'")} as invalid_non_leap,
        ${legacyWorkerDateSql("'31/02/2024'")} as invalid_feb_31,
        ${legacyWorkerDateSql("'not-a-date'")} as invalid_garbage
    `);
    assert.deepEqual(dateCheck, {
      valid_iso: "1994-04-12",
      valid_dmy: "1994-04-12",
      valid_leap: "2024-02-29",
      invalid_swapped_iso: null,
      invalid_non_leap: null,
      invalid_feb_31: null,
      invalid_garbage: null,
    });

    // Multi-episode group with invalid DOB (31/02/2024) must route to REVIEW_MISSING_DOB in dry-run
    const invalidClusterEntry = fixture.seededEntries.find((entry) => entry.tag === "missing_dob_2");
    const invalidClusterRow = stage1DryRun.rowClassifications.find((r) => r.entry_id === invalidClusterEntry.entryId);
    assert.equal(invalidClusterRow?.proposed_basis, "MISSING_DOB_IN_CLUSTER");
    assert.equal(invalidClusterRow?.approval_status, "HOLD_MISSING_DOB");

    assert.equal(s.projected.projected_root_profiles, 7, "3 single + 4 clean multi-episode clusters");
    assert.equal(s.projected.projected_aliases, 12, "3 single + 9 clean multi-episode episodes");
    assert.equal(s.projected.pending_review_holds, 2, "1 conflict + 1 missing DOB");

    beforeSnap = await captureReconciliationSnapshot(cluster.client, {
      actors: fixture.actors,
      periods: fixture.periods,
      preExistingWorkerId: fixture.preExistingProfile.workerId,
    });

    assert.equal(beforeSnap.identity.activeProfiles, 1, "Only pre-existing 0-episode canonical profile exists before backfill");
    assert.equal(beforeSnap.identity.zeroEpisodeProfiles, 1);
    assert.equal(beforeSnap.identity.counterLastValue, 1);
    assert.equal(beforeSnap.episodes.total, 24);
    assert.equal(beforeSnap.episodes.mapped, 0);
    assert.equal(beforeSnap.episodes.unmapped, 24);
    assert.equal(beforeSnap.episodes.activeByEmploymentStatus.ON_FUTURE, 1, "1 future-dated ON episode");
    assert.equal(beforeSnap.downstream.workerAccounts.active, 1);
    assert.equal(beforeSnap.downstream.workerAccountEntryLinks.verified, 1);
    assert.equal(beforeSnap.downstream.workerAttendanceEvents.total, 1);
    assert.equal(beforeSnap.downstream.salaryAdvanceRequests.total, 1);
    assert.equal(beforeSnap.downstream.documents.byType.CCCD_FRONT, 2);
    assert.equal(beforeSnap.downstream.documents.byType.CCCD_BACK, 2);
    assert.equal(beforeSnap.downstream.documents.byType.WORKER_PORTRAIT, 2);
    assert.equal(beforeSnap.downstream.documents.byType.EMPLOYMENT_CONTRACT, 2);
    assert.equal(beforeSnap.historyAndPerms.workerEditHistorySearchCount, 3);
    assert.equal(beforeSnap.historyAndPerms.nonAdminDeniedHistory, true);
    assert.equal(beforeSnap.historyAndPerms.nonAdminDeniedHolds, true);
    assert.equal(beforeSnap.recruitment.sqlTotalsByChannel.hrp_direct > 0, true);
    assert.equal(beforeSnap.recruitment.sqlTotalsByChannel.hrp_ctv > 0, true);
    assert.equal(beforeSnap.recruitment.sqlTotalsByChannel.vendor > 0, true);
    assert.equal(beforeSnap.recruitment.partnerVendorSummary.totalWorkers > 0, true);

    // Cross-path parity across SQL, scoped_facts, reporting_overview & partner_vendor_recruitment_summary
    for (const p of fixture.periods) {
      const sf = beforeSnap.recruitment.scopedFactsByPeriod[p.key];
      const ov = beforeSnap.recruitment.reportingOverviewByPeriod[p.key];
      const pv = beforeSnap.recruitment.partnerVendorSummary.byPeriod[p.key];
      assert.deepEqual(sf.byChannel, ov.byChannel, `scoped_facts vs reporting_overview channel parity for ${p.key}`);
      assert.equal(pv?.total ?? 0, ov.byChannel.vendor, `partner_vendor_recruitment_summary vs overview vendor parity for ${p.key}`);
    }
  });

  it("Stage 3: Transactional backfill apply (Run #1) matches dry-run projections & Run #2 is strictly idempotent (0 deltas)", async () => {
    const snapOpts = {
      actors: fixture.actors,
      periods: fixture.periods,
      preExistingWorkerId: fixture.preExistingProfile.workerId,
    };

    run1 = await applyWorkerIdentityBackfill(cluster.client, {
      runLabel: "test-run1",
      actorUserId: fixture.actors.admin.app,
      dryRunSummary: stage1DryRun.summary,
    });
    assert.equal(run1.status, "APPLIED");
    assert.equal(run1.createdProfiles, 7);
    assert.equal(run1.createdAliases, 12);
    assert.equal(run1.createdHolds, 2);
    assert.equal(run1.linkedEntries, 12);
    assert.equal(run1.counterBefore, 1);
    assert.equal(run1.counterAfter, 8);

    // Malformed legacy dates stay intact in direct_entries.worker_details while canonical worker_profiles stores NULL
    const malformedDatesEntry = fixture.seededEntries.find((entry) => entry.tag === "single_no_dob_off");
    const { rows: [dates] } = await cluster.client.query(`
      select e.worker_details->'date_of_birth'->>'value' as stored_dob,
             e.worker_details->'national_id_issued_at'->>'value' as stored_issue_date,
             p.date_of_birth, p.national_id_issued_at
        from public.direct_entries e
        join public.worker_profiles p on p.worker_id = e.worker_id
       where e.entry_id = $1
    `, [malformedDatesEntry.entryId]);
    assert.equal(dates.stored_dob, "2002-28-12");
    assert.equal(dates.stored_issue_date, "29/02/2023");
    assert.equal(dates.date_of_birth, null);
    assert.equal(dates.national_id_issued_at, null);

    // Valid leap-year DD/MM/YYYY (29/02/2024) is accepted into worker_profiles.national_id_issued_at
    const leapDateEntry = fixture.seededEntries.find((entry) => entry.tag === "single_qr_verified");
    const { rows: [leapDates] } = await cluster.client.query(`
      select e.worker_details->'national_id_issued_at'->>'value' as stored_issue_date,
             p.date_of_birth::text as profile_dob,
             p.national_id_issued_at::text as profile_issue_date
        from public.direct_entries e
        join public.worker_profiles p on p.worker_id = e.worker_id
       where e.entry_id = $1
    `, [leapDateEntry.entryId]);
    assert.equal(leapDates.stored_issue_date, "29/02/2024");
    assert.equal(leapDates.profile_dob, "1997-01-19");
    assert.equal(leapDates.profile_issue_date, "2024-02-29");

    // Multi-episode invalid DOB (31/02/2024) stays preserved in worker_details, unlinked, and quarantined in LEGACY_MISSING_DOB hold
    const invalidMultiDobEntry = fixture.seededEntries.find((entry) => entry.tag === "missing_dob_2");
    const { rows: [invalidDobState] } = await cluster.client.query(`
      select e.worker_id,
             e.worker_details->'date_of_birth'->>'value' as stored_dob,
             h.hold_status,
             h.hold_reason
        from public.direct_entries e
        join public.worker_identity_review_holds h on h.national_id_normalized = '001095100302'
       where e.entry_id = $1
    `, [invalidMultiDobEntry.entryId]);
    assert.equal(invalidDobState.worker_id, null);
    assert.equal(invalidDobState.stored_dob, "31/02/2024");
    assert.equal(invalidDobState.hold_status, "OPEN");
    assert.equal(invalidDobState.hold_reason, "LEGACY_MISSING_DOB");

    afterRun1 = await captureReconciliationSnapshot(cluster.client, snapOpts);

    // Verify leading-zero CCCD 001234567890 + Vietnamese case/whitespace/NFD + DD/MM/YYYY (12/04/1994) variants consolidated into 1 VERIFIED NLD- profile
    const { rows: anhRows } = await cluster.client.query(`
      select wp.worker_id::text, wp.worker_code, wp.identity_status, wp.national_id_normalized,
             wp.date_of_birth::text as profile_dob,
             count(e.entry_id)::int as episode_count
        from public.worker_profiles wp
        join public.direct_entries e on e.worker_id = wp.worker_id
       where wp.national_id_normalized = '001234567890'
       group by wp.worker_id, wp.worker_code, wp.identity_status, wp.national_id_normalized, wp.date_of_birth
    `);
    assert.equal(anhRows.length, 1);
    assert.equal(anhRows[0].identity_status, "VERIFIED");
    assert.equal(anhRows[0].national_id_normalized, "001234567890");
    assert.equal(anhRows[0].profile_dob, "1994-04-12");
    assert.equal(anhRows[0].episode_count, 2);

    // Verify active A+B, future-dated, and A/B/C clusters each mapped to 1 profile with CONFIRMED preserved
    for (const [cccd, expectedEpisodes] of [
      ["001095100201", 2],
      ["001095100202", 2],
      ["001095100203", 3],
    ]) {
      const { rows } = await cluster.client.query(`
        select count(distinct e.worker_id)::int as worker_cnt,
               count(*)::int as ep_cnt,
               bool_and(e.intake_confirmation_status = 'CONFIRMED') as all_confirmed
          from public.direct_entries e
          join public.worker_profiles wp on wp.worker_id = e.worker_id
         where wp.national_id_normalized = $1
      `, [cccd]);
      assert.equal(rows[0].worker_cnt, 1, `CCCD ${cccd} must map to 1 canonical worker`);
      assert.equal(rows[0].ep_cnt, expectedEpisodes, `CCCD ${cccd} must preserve all ${expectedEpisodes} episodes`);
      assert.equal(rows[0].all_confirmed, true, `Historical episodes for ${cccd} must stay CONFIRMED (0 drift)`);
    }

    // Verify quarantined conflict CCCD fails closed against profile creation (PT409 WORKER_IDENTITY_REVIEW_REQUIRED)
    await cluster.client.query("begin; set local role service_role");
    try {
      await assert.rejects(
        () =>
          cluster.client.query(
            "select public.worker_identity_create_profile_guarded('PENDING_VERIFICATION', 'Conflict Test', '001095100301', 'CCCD_12')",
          ),
        (err) => err.code === "PT409" && /WORKER_IDENTITY_REVIEW_REQUIRED/.test(err.message),
      );
    } finally {
      await cluster.client.query("rollback");
    }

    // Run #2 immediately: MUST be 100% idempotent (0 new profiles, 0 new aliases, 0 new holds, 0 modified entries)
    run2 = await applyWorkerIdentityBackfill(cluster.client, {
      runLabel: "test-run2-idempotency",
      actorUserId: fixture.actors.admin.app,
      dryRunSummary: stage1DryRun.summary,
    });
    assert.equal(run2.status, "APPLIED");
    assert.equal(run2.createdProfiles, 0);
    assert.equal(run2.createdAliases, 0);
    assert.equal(run2.createdHolds, 0);
    assert.equal(run2.linkedEntries, 0);
    assert.equal(run2.counterBefore, run2.counterAfter);

    afterRun2 = await captureReconciliationSnapshot(cluster.client, snapOpts);
    assert.deepEqual(afterRun2.identity, afterRun1.identity);
    assert.deepEqual(afterRun2.episodes, afterRun1.episodes);
  });

  it("Stage 4: AFTER reconciliation audit asserts BEFORE === AFTER across episodes, status, 100% hrp- resolution, downstream, edit history & all 3 reporting paths", () => {
    const audit1 = compareReconciliationSnapshots(beforeSnap, afterRun1, "after_apply");
    assert.equal(audit1.ok, true, `Run #1 audit drift:\n${audit1.diffs.join("\n")}`);

    const audit2 = compareReconciliationSnapshots(beforeSnap, afterRun2, "after_apply");
    assert.equal(audit2.ok, true, `Run #2 audit drift:\n${audit2.diffs.join("\n")}`);

    assert.equal(afterRun1.legacyCodeResolution.resolvedPercent, 100);
    assert.equal(afterRun1.legacyCodeResolution.resolvedViaAlias, 12);
    assert.equal(afterRun1.legacyCodeResolution.resolvedUnmapped, 12);
    assert.equal(afterRun1.legacyCodeResolution.mismatchedTargets, 0);
    assert.equal(afterRun1.legacyCodeResolution.nldResolvedFound, 8);
    assert.equal(afterRun1.identity.transferNotifications, 0);
  });

  it("Stage 5: Safe rollback restores POST_ROLLBACK === BEFORE, Run #3 re-applies cleanly, and post-apply mutation blocks unsafe rollback", async () => {
    const snapOpts = {
      actors: fixture.actors,
      periods: fixture.periods,
      preExistingWorkerId: fixture.preExistingProfile.workerId,
    };

    rollback1 = await rollbackWorkerIdentityBackfill(cluster.client, run1.runId);
    assert.equal(rollback1.status, "ROLLED_BACK");
    assert.equal(rollback1.unlinkedEntries, 12);
    assert.equal(rollback1.deletedAliases, 12);
    assert.equal(rollback1.deletedHolds, 2);
    assert.equal(rollback1.deletedRevisions, 7);
    assert.equal(rollback1.deletedProfiles, 7);
    assert.equal(rollback1.counterRewound, true);
    assert.equal(rollback1.counterAfterRollback, 1);

    postRollback = await captureReconciliationSnapshot(cluster.client, snapOpts);
    const auditRb = compareReconciliationSnapshots(beforeSnap, postRollback, "exact_rollback");
    assert.equal(auditRb.ok, true, `Rollback mismatch:\n${auditRb.diffs.join("\n")}`);
    assert.equal(postRollback.identity.preExistingProfileIntact.worker_code, fixture.preExistingProfile.workerCode);

    // Run #3: clean re-apply proves repeatable recovery
    run3 = await applyWorkerIdentityBackfill(cluster.client, {
      runLabel: "test-run3-reapply",
      actorUserId: fixture.actors.admin.app,
      dryRunSummary: stage1DryRun.summary,
    });
    assert.equal(run3.createdProfiles, run1.createdProfiles);
    assert.equal(run3.createdAliases, run1.createdAliases);
    assert.equal(run3.createdHolds, run1.createdHolds);
    assert.equal(run3.linkedEntries, run1.linkedEntries);
    assert.equal(run3.counterAfter, run1.counterAfter);

    afterRun3 = await captureReconciliationSnapshot(cluster.client, snapOpts);
    const audit3 = compareReconciliationSnapshots(beforeSnap, afterRun3, "after_apply");
    assert.equal(audit3.ok, true, `Run #3 audit drift:\n${audit3.diffs.join("\n")}`);

    // Fail-closed rollback safety barrier: simulate a live edit (version = 2) on one backfilled profile
    const { rows: [mutated] } = await cluster.client.query(
      "update public.worker_profiles set version = version + 1 where worker_id <> $1::uuid returning worker_id::text",
      [fixture.preExistingProfile.workerId],
    );
    assert.ok(mutated?.worker_id);
    await assert.rejects(
      () => rollbackWorkerIdentityBackfill(cluster.client, run3.runId),
      /BACKFILL_ROLLBACK_BLOCKED_POST_APPLY_MUTATIONS/,
    );
  });

  it("Standalone end-to-end runner (`runPhase6Rehearsal`) passes all 5 stages, emits zero PII in JSON/Markdown, and tears down cleanly", async () => {
    const result = await runPhase6Rehearsal({ ephemeral: true });
    assert.equal(result.verdict, "FULL_PASS");
    assert.equal(result.allPassed, true);
    assert.equal(result.executedChecksPassed, true);
    assert.equal(result.fullCoverage, true);
    assert.equal(result.skippedGroups.length, 0);
    assert.equal(result.coverage.reportingScopedFactsAndOverview.status, "PASSED");
    assert.equal(result.coverage.reportingScopedFactsAndOverview.periodsCheckedCount, 3);
    assert.equal(result.coverage.editHistoryAndPermissions.status, "PASSED");
    assert.equal(result.coverage.partnerVendorSummary.status, "PASSED");
    assert.equal(result.coverage.partnerVendorSummary.periodsCheckedCount, 3);
    for (const [groupName, group] of Object.entries(result.coverage)) {
      assert.equal(group.status, "PASSED", `Expected ephemeral coverage group ${groupName} to be PASSED`);
    }
    assert.equal(result.environment.liveDatabasesTouched, false);
    assert.equal(result.environment.liveWebhookTouched, false);
    assert.deepEqual(result.environment.locale, { collate: "C", ctype: "C" });

    const jsonText = JSON.stringify(result, null, 2);
    const mdText = renderPhase6RehearsalMarkdown(result);

    const forbiddenPii = [
      "001234567890",
      "001095100201",
      "001095100202",
      "001095100203",
      "001095100101",
      "001095100102",
      "001095100103",
      "001095100301",
      "001095100302",
      "001999000001",
      "246813579",
      "135792468",
      "1994-04-12",
      "1996-08-20",
      "0901000001",
      "Nguyễn Văn Ánh",
      "Phạm Thị Lan",
      "Lê Văn Cường",
      "Lê Văn Dũng",
      "Trịnh Thị Nga",
    ];

    for (const [label, text] of [
      ["JSON", jsonText],
      ["Markdown", mdText],
    ]) {
      assert.equal(/\b\d{12}\b/.test(text), false, `${label} must not contain raw 12-digit numbers`);
      for (const literal of forbiddenPii) {
        assert.equal(text.includes(literal), false, `${label} leaked PII literal: ${literal}`);
      }
    }

    assert.match(mdText, /FULL_PASS/);
    assert.match(mdText, /Coverage & Skipped Checks Table/);
    assert.match(mdText, /BEFORE/);
    assert.match(mdText, /AFTER Run #1/);
    assert.match(mdText, /AFTER Run #2/);
    assert.match(mdText, /POST-ROLLBACK/);
    assert.match(mdText, /AFTER Run #3/);
    assert.match(mdText, /LEGACY_IDENTITY_CONFLICT/);
    assert.match(mdText, /LEGACY_MISSING_DOB/);
    assert.match(mdText, /--confirm-isolated-copy/);
    assert.match(mdText, /--admin-app-user-id/);
    assert.match(mdText, /--non-admin-app-user-id/);
    assert.match(mdText, /--partner-app-user-id/);
    assert.match(mdText, /--periods/);
  });

  it("External isolated-copy CLI WITHOUT actor/period flags fails closed (PARTIAL_INCOMPLETE, exit != 0, skips reported)", async () => {
    const extCluster = await bootEphemeralPg18Cluster();
    const extTmpDir = extCluster.tmpDir;
    try {
      await seedPhase6RehearsalFixture(extCluster.client);

      const cliRes = runRehearsalCli([
        "--database-url",
        extCluster.databaseUrl,
        "--confirm-isolated-copy",
        "--json",
      ]);

      assert.notEqual(cliRes.status, 0, "External rehearsal omitting actor/period flags MUST fail closed (exit !== 0)");
      assert.match(cliRes.stderr, /PARTIAL_INCOMPLETE/);
      assert.match(cliRes.stderr, /reportingScopedFactsAndOverview/);
      assert.match(cliRes.stderr, /editHistoryAndPermissions/);
      assert.match(cliRes.stderr, /partnerVendorSummary/);

      const result = JSON.parse(cliRes.stdout);
      assert.equal(result.allPassed, false);
      assert.equal(result.executedChecksPassed, true);
      assert.equal(result.fullCoverage, false);
      assert.equal(result.verdict, "PARTIAL_INCOMPLETE");
      assert.deepEqual(
        [...result.skippedGroups].sort(),
        ["editHistoryAndPermissions", "partnerVendorSummary", "reportingScopedFactsAndOverview"],
      );
      assert.equal(result.coverage.reportingScopedFactsAndOverview.status, "SKIPPED_MISSING_INPUT");
      assert.equal(result.coverage.reportingScopedFactsAndOverview.periodsCheckedCount, 0);
      assert.equal(result.coverage.editHistoryAndPermissions.status, "SKIPPED_MISSING_INPUT");
      assert.equal(result.coverage.partnerVendorSummary.status, "SKIPPED_MISSING_INPUT");
      assert.equal(result.coverage.partnerVendorSummary.periodsCheckedCount, 0);
      assert.equal(result.coverage.dryRun.status, "PASSED");
      assert.equal(result.coverage.identityAndEpisodes.status, "PASSED");
      assert.equal(result.coverage.legacyCodeResolution.status, "PASSED");
      assert.equal(result.coverage.linkedSubsystems.status, "PASSED");
      assert.equal(result.coverage.reportingSqlBaseline.status, "PASSED");
      assert.equal(result.coverage.idempotencyAndRollback.status, "PASSED");

      const mdText = renderPhase6RehearsalMarkdown(result);
      assert.match(mdText, /PARTIAL_INCOMPLETE/);
      assert.match(mdText, /SKIPPED_MISSING_INPUT/);
      assert.match(mdText, /reportingScopedFactsAndOverview/);
      assert.match(mdText, /editHistoryAndPermissions/);
      assert.match(mdText, /partnerVendorSummary/);
      assert.match(mdText, /0 periods checked/);
      assert.match(mdText, /--admin-app-user-id/);
      assert.match(mdText, /--non-admin-app-user-id/);
      assert.match(mdText, /--partner-app-user-id/);

      // Rewind Run #3 and verify --allow-partial permits exit 0 WITHOUT flipping allPassed to true
      await rollbackWorkerIdentityBackfill(extCluster.client, result.runs.run3.runId);
      const partialRes = runRehearsalCli([
        "--database-url",
        extCluster.databaseUrl,
        "--confirm-isolated-copy",
        "--allow-partial",
        "--json",
      ]);
      assert.equal(partialRes.status, 0, "--allow-partial should permit exit code 0 on PARTIAL_INCOMPLETE");
      const partialJson = JSON.parse(partialRes.stdout);
      assert.equal(partialJson.allPassed, false, "--allow-partial MUST NEVER flip allPassed to true");
      assert.equal(partialJson.verdict, "PARTIAL_INCOMPLETE");
      assert.equal(partialJson.skippedGroups.length, 3);

      // Unknown actor UUID MUST fail fast with ACTOR_NOT_FOUND
      const badActorRes = runRehearsalCli([
        "--database-url",
        extCluster.databaseUrl,
        "--confirm-isolated-copy",
        "--admin-app-user-id",
        "00000000-0000-4000-8000-000000000999",
        "--json",
      ]);
      assert.notEqual(badActorRes.status, 0);
      assert.match(badActorRes.stderr, /ACTOR_NOT_FOUND/);
    } finally {
      await extCluster.cleanup();
    }
    await assert.rejects(() => access(extTmpDir), "External test 6 temp PG18 dir must be removed");
  });

  it("External isolated-copy CLI WITH full actor & period flags achieves FULL_PASS (exit 0, 3 periods, 0 skipped) plus --config/--auto-periods/--skip-partner-check", async () => {
    // Pure period parsing checks including exact 2026-10,2026-11,2026-12 month ranges and leap-year February
    assert.deepEqual(parsePeriodKeys("2026-10,2026-11,2026-12"), [
      { key: "2026-10", from: "2026-10-01", to: "2026-10-31" },
      { key: "2026-11", from: "2026-11-01", to: "2026-11-30" },
      { key: "2026-12", from: "2026-12-01", to: "2026-12-31" },
    ]);
    assert.deepEqual(parsePeriodKeys("2024-02"), [{ key: "2024-02", from: "2024-02-01", to: "2024-02-29" }]);
    assert.throws(() => parsePeriodKeys("2026-13"), /Invalid period key/);
    assert.throws(() => parsePeriodKeys(""), /Invalid period key/);

    const extCluster = await bootEphemeralPg18Cluster();
    const extTmpDir = extCluster.tmpDir;
    const cfgDir = await mkdtemp(path.join(os.tmpdir(), "worker-id-p6-cfg-"));
    try {
      const extFixture = await seedPhase6RehearsalFixture(extCluster.client);
      const periodsArg = extFixture.periods.map((p) => p.key).join(",");

      // Full external CLI run (auto-resolving auth_subject from direct_entry_app_users for all 3 actors)
      const fullRes = runRehearsalCli([
        "--database-url",
        extCluster.databaseUrl,
        "--confirm-isolated-copy",
        "--admin-app-user-id",
        extFixture.actors.admin.app,
        "--non-admin-app-user-id",
        extFixture.actors.viewer.app,
        "--partner-app-user-id",
        extFixture.actors.partner.app,
        "--periods",
        periodsArg,
        "--json",
      ]);

      assert.equal(fullRes.status, 0, `Expected exit 0, got ${fullRes.status}. stderr:\n${fullRes.stderr}`);
      const fullJson = JSON.parse(fullRes.stdout);
      assert.equal(fullJson.allPassed, true);
      assert.equal(fullJson.executedChecksPassed, true);
      assert.equal(fullJson.fullCoverage, true);
      assert.equal(fullJson.verdict, "FULL_PASS");
      assert.equal(fullJson.skippedGroups.length, 0);
      assert.equal(fullJson.coverage.reportingScopedFactsAndOverview.status, "PASSED");
      assert.equal(fullJson.coverage.reportingScopedFactsAndOverview.periodsCheckedCount, 3);
      assert.equal(fullJson.coverage.editHistoryAndPermissions.status, "PASSED");
      assert.equal(fullJson.coverage.partnerVendorSummary.status, "PASSED");
      assert.equal(fullJson.coverage.partnerVendorSummary.periodsCheckedCount, 3);
      for (const [groupName, group] of Object.entries(fullJson.coverage)) {
        assert.equal(group.status, "PASSED", `Expected external full coverage group ${groupName} to be PASSED`);
      }

      // Rewind Run #3 and verify --config JSON + --auto-periods + --skip-partner-check
      await rollbackWorkerIdentityBackfill(extCluster.client, fullJson.runs.run3.runId);
      const cfgPath = path.join(cfgDir, "rehearsal-config.json");
      await writeFile(
        cfgPath,
        JSON.stringify({
          adminAppUserId: extFixture.actors.admin.app,
          nonAdminAppUserId: extFixture.actors.viewer.app,
          autoPeriods: true,
          skipPartnerCheck: true,
        }),
        "utf8",
      );

      const cfgRes = runRehearsalCli([
        "--database-url",
        extCluster.databaseUrl,
        "--confirm-isolated-copy",
        "--config",
        cfgPath,
        "--json",
      ]);
      assert.equal(cfgRes.status, 0, `Expected exit 0 with --config, got ${cfgRes.status}. stderr:\n${cfgRes.stderr}`);
      const cfgJson = JSON.parse(cfgRes.stdout);
      assert.equal(cfgJson.allPassed, true);
      assert.equal(cfgJson.verdict, "FULL_PASS");
      assert.equal(cfgJson.skippedGroups.length, 0);
      assert.deepEqual(cfgJson.explicitlySkippedGroups, ["partnerVendorSummary"]);
      assert.equal(cfgJson.coverage.reportingScopedFactsAndOverview.status, "PASSED");
      assert.ok(cfgJson.coverage.reportingScopedFactsAndOverview.periodsCheckedCount >= 3);
      assert.equal(cfgJson.coverage.editHistoryAndPermissions.status, "PASSED");
      assert.equal(cfgJson.coverage.partnerVendorSummary.status, "SKIPPED_EXPLICIT");
      assert.equal(cfgJson.coverage.partnerVendorSummary.periodsCheckedCount, 0);
    } finally {
      await rm(cfgDir, { recursive: true, force: true }).catch(() => {});
      await extCluster.cleanup();
    }
    await assert.rejects(() => access(extTmpDir), "External test 7 temp PG18 dir must be removed");
  });
});
