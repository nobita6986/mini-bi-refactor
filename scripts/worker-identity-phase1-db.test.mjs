/**
 * Phase 1 Worker Identity Schema — Real PostgreSQL 18 Suite.
 *
 * Verifies:
 *   1. Existing `direct_entries` + linked status events / worker accounts / salary advances / attendance events survive migration intact (`worker_id IS NULL`).
 *   2. Leading-zero CCCD (`001234567890`) preservation, invalid CCCD rejection (`000000000000`, short/alpha), and Vietnamese NFC diacritic-preserving `worker_identity_normalize_name`.
 *   3. Partial unique index + CHECK constraints reject duplicate 12-digit CCCD across ALL unmerged
 *      statuses (VERIFIED, PENDING_VERIFICATION, LEGACY_UNVERIFIED) and reject invalid (kind, number) pairs.
 *   4. Parallel `pg.Client` connections racing with the same CCCD via `worker_identity_create_profile_guarded`: strictly 1 succeeds, 1 fails cleanly (`23505`), 0 deadlocks, only 1 `NLD-` code consumed.
 *   5. OPEN `worker_identity_review_holds` blocks profile creation under single & 2 concurrent connections (`PT409 WORKER_IDENTITY_REVIEW_REQUIRED`), including `LEGACY_UNVERIFIED` CCCD-12, then succeeds once resolved.
 *   6. Concurrent `worker_identity_allocate_worker_code()` across 6 parallel connections produces strictly unique contiguous `NLD-` codes, and `worker_code` cannot be altered on `UPDATE`.
 *   7. `worker_identity_resolve_code()` for unmapped `hrp-YYYY-NNNNNN`, mapped `hrp-YYYY-NNNNNN`, active `NLD-xxxxxxx`, and merged `NLD-xxxxxxx`.
 *   8. `worker_profile_revisions` rejects `UPDATE` and `DELETE` (`55000`).
 *   9. `anon` & `authenticated` have zero privileges on all new tables and functions.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";
import {
  renderDryRunMarkdown,
  runWorkerIdentityDryRun,
  seedWorkerIdentityDryRunFixture,
} from "./worker-identity-phase1-dry-run.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const PHASE1_MIGRATION = "20261205140000_worker_identity_phase1_schema.sql";

let seq = 1;
function nextUuid() {
  return `98700000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}

function binary(name) {
  const binDir =
    process.env.P3_1_W02A_PG_BIN ??
    (process.platform === "win32" ? "C:\\Program Files\\PostgreSQL\\18\\bin" : "");
  const candidate = binDir
    ? path.join(binDir, `${name}${process.platform === "win32" ? ".exe" : ""}`)
    : name;
  const result = spawnSync(candidate, ["--version"], { encoding: "utf8", windowsHide: true });
  return result.error ? null : candidate;
}

function runBin(file, args, { ignoreOutput = false } = {}) {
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
  await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  return port;
}

async function connect(port, appName = "worker_identity_phase1") {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database: "postgres",
    application_name: appName,
  });
  await client.connect();
  return client;
}

async function callAsServiceRole(client, sql, params = []) {
  await client.query("begin; set local statement_timeout = '15s'; set local role service_role");
  try {
    const res = await client.query(sql, params);
    await client.query("commit");
    return { ok: true, rows: res.rows };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    return { ok: false, code: err?.code ?? "ERR", message: err?.message ?? String(err) };
  }
}

const HAS_PG18 = Boolean(binary("initdb") && binary("pg_ctl"));

describe("Phase 1 Worker Identity Schema (PG18)", { skip: !HAS_PG18 }, () => {
  let tmpDir = null;
  let pgData = null;
  let port = null;
  let pgCtl = null;
  let started = false;
  let setup = null;
  const clients = [];

  const legacyIds = {
    authUserId: nextUuid(),
    appUserId: nextUuid(),
    recruiterId: nextUuid(),
    teamId: nextUuid(),
    candidateId: nextUuid(),
    submissionId: nextUuid(),
    entryId: nextUuid(),
    empCode: "hrp-2026-000101",
    reasonId: nextUuid(),
    workerAccountId: nextUuid(),
    salaryAdvanceId: nextUuid(),
    attendanceEventId: nextUuid(),
  };

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "worker-id-p1-"));
    pgData = path.join(tmpDir, "pgdata");
    port = await freePort();

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "-E", "UTF8"], {
      ignoreOutput: true,
    });
    runBin(pgCtl, ["-D", pgData, "-o", `-p ${port} -h 127.0.0.1 -k ""`, "-w", "start"], {
      ignoreOutput: true,
    });
    started = true;

    setup = await connect(port, "worker_id_p1_setup");
    clients.push(setup);

    await setup.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18workerid", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      beforeApplyMigration: async ({ client, migration }) => {
        if (migration.name !== PHASE1_MIGRATION) return;

        // Seed existing direct_entries + linked status event, worker_account,
        // salary_advance_request, and worker_attendance_event BEFORE applying Phase 1 schema.
        await client.query(
          "insert into auth.users (id, email) values ($1::uuid, 'legacy-seed@c.vn')",
          [legacyIds.authUserId],
        );
        await client.query(
          `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
           values ($1::uuid, $2::uuid, 'Legacy Seeder', true, true, 1)`,
          [legacyIds.appUserId, legacyIds.authUserId],
        );
        await client.query(
          `insert into public.recruiters (recruiter_id, display_name, active, version)
           values ($1::uuid, 'Recruiter Seed', true, 1)`,
          [legacyIds.recruiterId],
        );
        await client.query(
          `insert into public.teams (team_id, code, display_name, active, version)
           values ($1::uuid, 'TEAM_SEED', 'Team Seed', true, 1)`,
          [legacyIds.teamId],
        );
        await client.query(
          `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from)
           values ($1::uuid, 'hrp', '2026-01-01')`,
          [legacyIds.recruiterId],
        );
        await client.query(
          `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from)
           values ($1::uuid, $2::uuid, '2026-01-01')`,
          [legacyIds.recruiterId, legacyIds.teamId],
        );
        await client.query(
          `insert into public.direct_entry_projects (project_id, display_name, active, version)
           values ('prj_legacy_seed', 'Legacy Seed Project', true, 1)`,
        );
        await client.query(
          "insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)",
          [legacyIds.candidateId],
        );
        await client.query(
          `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state)
           values ($1::uuid, $2::uuid, 'DRAFT')`,
          [legacyIds.submissionId, legacyIds.appUserId],
        );
        await client.query(
          `insert into public.direct_entries (
             entry_id, submission_id, candidate_id, created_by_user_id,
             project_id, first_work_date, employee_code, worker_details,
             recruiter_id, team_id, provider_type, labor_type, version
           ) values (
             $1::uuid, $2::uuid, $3::uuid, $4::uuid,
             'prj_legacy_seed', '2026-10-01', $5, $6::jsonb,
             $7::uuid, $8::uuid, 'hrp', 'TEMPORARY', 1
           )`,
          [
            legacyIds.entryId,
            legacyIds.submissionId,
            legacyIds.candidateId,
            legacyIds.appUserId,
            legacyIds.empCode,
            JSON.stringify({
              display_name: "Nguyễn Văn Cũ",
              date_of_birth: { state: "provided", value: "1995-05-05" },
              national_id: { state: "provided", value: "001095000111" },
              address: { state: "provided", value: "Hà Nội" },
              phone: { state: "provided", value: "0900000111" },
            }),
            legacyIds.recruiterId,
            legacyIds.teamId,
          ],
        );
        await client.query(
          `insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text)
           values ($1::uuid, $2::uuid, 'Seed pre-migration reason')`,
          [legacyIds.reasonId, legacyIds.appUserId],
        );
        await client.query(
          `insert into public.direct_entry_employment_status_events (
             entry_id, status, effective_date, version, actor_user_id, reason_id
           ) values ($1::uuid, 'UNCONFIRMED', '2026-10-01', 1, $2::uuid, $3::uuid)`,
          [legacyIds.entryId, legacyIds.appUserId, legacyIds.reasonId],
        );
        await client.query(
          `insert into public.direct_entry_employment_status_events (
             entry_id, status, effective_date, version, actor_user_id, reason_id
           ) values ($1::uuid, 'ON', '2026-10-01', 2, $2::uuid, $3::uuid)`,
          [legacyIds.entryId, legacyIds.appUserId, legacyIds.reasonId],
        );
        await client.query(
          `insert into public.worker_accounts (
             worker_account_id, cccd_normalized, cccd_last4, internal_login_code, display_name, account_state
           ) values ($1::uuid, '001095000111', '0111', 'nld_0123456789abcdef0123456789abcdef', 'Nguyễn Văn Cũ', 'PROVISIONING')`,
          [legacyIds.workerAccountId],
        );
        await client.query("set local salary_advance.write_marker = 'on'");
        await client.query(
          `insert into public.salary_advance_requests (
             request_id, project_id, worker_entry_id, requested_amount_vnd, initial_content, created_by_user_id, last_actor_user_id
           ) values ($1::uuid, 'prj_legacy_seed', $2::uuid, 500000, 'Ứng lương seed', $3::uuid, $3::uuid)`,
          [legacyIds.salaryAdvanceId, legacyIds.entryId, legacyIds.appUserId],
        );
        await client.query("set local salary_advance.write_marker = 'off'");
        await client.query(
          `insert into public.worker_attendance_events (
             event_id, worker_account_id, entry_id, employee_code_snapshot, project_id, project_version_snapshot,
             punch_type, shift_business_date, recorded_at, latitude, longitude, accuracy_meters, gps_captured_at,
             project_latitude_snapshot, project_longitude_snapshot, radius_meters_used, distance_meters_exact,
             client_request_id, request_fingerprint
           ) values (
             $1::uuid, $2::uuid, $3::uuid, $4, 'prj_legacy_seed', 1,
             'CHECK_IN', '2026-10-01', '2026-10-01T01:00:00Z', 21.0285, 105.8542, 10.0, '2026-10-01T01:00:00Z',
             21.0285, 105.8542, 200, 0.0,
             $5::uuid, repeat('a', 64)
           )`,
          [
            legacyIds.attendanceEventId,
            legacyIds.workerAccountId,
            legacyIds.entryId,
            legacyIds.empCode,
            nextUuid(),
          ],
        );
      },
    });
  });

  after(async () => {
    for (const c of clients) {
      await c.end().catch(() => {});
    }
    if (started && pgCtl && pgData) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], {
        encoding: "utf8",
        windowsHide: true,
      });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. Existing direct_entries rows & linked events/accounts/advances/attendance survive migration intact with worker_id IS NULL", async () => {
    const { rows: entryRows } = await setup.query(
      "select entry_id::text, employee_code, worker_id from public.direct_entries where entry_id = $1::uuid",
      [legacyIds.entryId],
    );
    assert.equal(entryRows.length, 1);
    assert.equal(entryRows[0].employee_code, legacyIds.empCode);
    assert.equal(entryRows[0].worker_id, null);

    const { rows: statusRows } = await setup.query(
      "select status from public.direct_entry_employment_status_events where entry_id = $1::uuid order by version desc limit 1",
      [legacyIds.entryId],
    );
    assert.deepEqual(statusRows, [{ status: "ON" }]);

    const { rows: acctRows } = await setup.query(
      "select cccd_normalized from public.worker_accounts where worker_account_id = $1::uuid",
      [legacyIds.workerAccountId],
    );
    assert.deepEqual(acctRows, [{ cccd_normalized: "001095000111" }]);

    const { rows: advRows } = await setup.query(
      "select requested_amount_vnd::text from public.salary_advance_requests where request_id = $1::uuid",
      [legacyIds.salaryAdvanceId],
    );
    assert.deepEqual(advRows, [{ requested_amount_vnd: "500000" }]);

    const { rows: attRows } = await setup.query(
      "select punch_type from public.worker_attendance_events where event_id = $1::uuid",
      [legacyIds.attendanceEventId],
    );
    assert.deepEqual(attRows, [{ punch_type: "CHECK_IN" }]);
  });

  it("2. Leading-zero CCCD preservation, invalid CCCD rejection, and Vietnamese NFC diacritic-preserving normalize_name", async () => {
    const { rows } = await setup.query(
      `select public.worker_identity_normalize_cccd_12('001234567890') as leading_zero,
              public.worker_identity_normalize_cccd_12(' 001.234-567 890 ') as formatted,
              public.worker_identity_normalize_cccd_12('000000000000') as all_zeros,
              public.worker_identity_normalize_cccd_12('123456789') as too_short,
              public.worker_identity_normalize_cccd_12('00123456789a') as has_alpha,
              public.worker_identity_normalize_cccd_12(null) as null_in,
              public.worker_identity_normalize_name('  Nguyễn   Văn   Ánh  ') as nfc_name,
              public.worker_identity_normalize_name('  Nguyê\u0303n   Văn   A\u0301nh  ') as nfd_name`,
    );
    assert.equal(rows[0].leading_zero, "001234567890");
    assert.equal(rows[0].formatted, "001234567890");
    assert.equal(rows[0].all_zeros, null);
    assert.equal(rows[0].too_short, null);
    assert.equal(rows[0].has_alpha, null);
    assert.equal(rows[0].null_in, null);
    assert.equal(rows[0].nfc_name, "nguyễn văn ánh");
    assert.equal(rows[0].nfd_name, "nguyễn văn ánh");
  });

  it("3. Unique index & CHECK constraints enforce 1 unmerged root profile per CCCD-12 across ALL statuses (incl. LEGACY_UNVERIFIED) and reject malformed (kind, number) pairs", async () => {
    const pairs = [
      ["VERIFIED", "VERIFIED", "002000000001"],
      ["PENDING_VERIFICATION", "PENDING_VERIFICATION", "002000000002"],
      ["VERIFIED", "PENDING_VERIFICATION", "002000000003"],
      ["PENDING_VERIFICATION", "VERIFIED", "002000000004"],
      ["VERIFIED", "LEGACY_UNVERIFIED", "002000000005"],
      ["PENDING_VERIFICATION", "LEGACY_UNVERIFIED", "002000000006"],
      ["LEGACY_UNVERIFIED", "VERIFIED", "002000000007"],
      ["LEGACY_UNVERIFIED", "LEGACY_UNVERIFIED", "002000000008"],
    ];

    for (const [firstStatus, secondStatus, cccd] of pairs) {
      const r1 = await callAsServiceRole(
        setup,
        `select public.worker_identity_create_profile_guarded($1, 'Worker One', $2, 'CCCD_12') as data`,
        [firstStatus, cccd],
      );
      assert.equal(r1.ok, true, `first ${firstStatus} insert should succeed: ${r1.message}`);

      const counterBeforeDup = Number(
        (await setup.query("select last_value from public.worker_code_counters where counter_key = 'NLD'"))
          .rows[0].last_value,
      );

      const r2 = await callAsServiceRole(
        setup,
        `select public.worker_identity_create_profile_guarded($1, 'Worker Two', $2, 'CCCD_12') as data`,
        [secondStatus, cccd],
      );
      assert.equal(r2.ok, false, `duplicate ${firstStatus}+${secondStatus} must fail`);
      assert.equal(r2.code, "23505");

      const counterAfterDup = Number(
        (await setup.query("select last_value from public.worker_code_counters where counter_key = 'NLD'"))
          .rows[0].last_value,
      );
      assert.equal(
        counterAfterDup,
        counterBeforeDup,
        `rejected ${firstStatus}+${secondStatus} must not consume NLD- code`,
      );

      // Direct INSERT bypassing guarded RPC must also hit partial unique index 23505
      const rDirect = await callAsServiceRole(
        setup,
        `insert into public.worker_profiles (
           worker_code, identity_status, national_id_normalized, national_id_kind, display_name, display_name_norm
         ) values (public.worker_identity_allocate_worker_code(), $1, $2, 'CCCD_12', 'Direct Dup', 'direct dup')`,
        [secondStatus, cccd],
      );
      assert.equal(rDirect.ok, false, `direct duplicate ${firstStatus}+${secondStatus} must hit unique index`);
      assert.equal(rDirect.code, "23505");
    }

    // Malformed (national_id_kind, national_id_normalized) pairs & active-status CMND/NULL checks must fail closed (23514)
    const invalidPairs = [
      ["LEGACY_UNVERIFIED", null, "002000000091", "NULL kind with non-null number"],
      ["LEGACY_UNVERIFIED", "CCCD_12", null, "CCCD_12 kind with NULL number"],
      ["LEGACY_UNVERIFIED", "CMND_9", null, "CMND_9 kind with NULL number"],
      ["LEGACY_UNVERIFIED", "CCCD_12", "123456789", "CCCD_12 kind with 9 digits"],
      ["LEGACY_UNVERIFIED", "CCCD_12", "000000000000", "CCCD_12 all zeros"],
      ["LEGACY_UNVERIFIED", "CMND_9", "001234567890", "CMND_9 kind with 12 digits"],
      ["LEGACY_UNVERIFIED", "CMND_9", "000000000", "CMND_9 all zeros"],
      ["VERIFIED", "CMND_9", "123456789", "VERIFIED with CMND_9"],
      ["PENDING_VERIFICATION", null, null, "PENDING_VERIFICATION with NULL id"],
    ];
    for (const [status, kind, nid, label] of invalidPairs) {
      const badRow = await callAsServiceRole(
        setup,
        `insert into public.worker_profiles (
           worker_code, identity_status, national_id_kind, national_id_normalized, display_name, display_name_norm
         ) values (public.worker_identity_allocate_worker_code(), $1, $2, $3, 'Bad Pair', 'bad pair')`,
        [status, kind, nid],
      );
      assert.equal(badRow.ok, false, `${label} must fail CHECK constraint`);
      assert.equal(badRow.code, "23514", `${label} expected SQLSTATE 23514, got ${badRow.code}`);
    }
  });

  it("4. Two parallel pg.Client connections racing with the same CCCD: strictly 1 succeeds, 1 fails cleanly, 0 deadlocks", async () => {
    const c1 = await connect(port, "race_cccd_1");
    const c2 = await connect(port, "race_cccd_2");
    clients.push(c1, c2);

    const raceCccd = "003000000099";
    const beforeCounter = Number(
      (await setup.query("select last_value from public.worker_code_counters where counter_key = 'NLD'"))
        .rows[0].last_value,
    );

    const [res1, res2] = await Promise.all([
      callAsServiceRole(
        c1,
        `select public.worker_identity_create_profile_guarded('PENDING_VERIFICATION', 'Race One', $1) as data`,
        [raceCccd],
      ),
      callAsServiceRole(
        c2,
        `select public.worker_identity_create_profile_guarded('VERIFIED', 'Race Two', $1) as data`,
        [raceCccd],
      ),
    ]);

    const outcomes = [res1, res2];
    const successes = outcomes.filter((r) => r.ok);
    const failures = outcomes.filter((r) => !r.ok);
    assert.equal(successes.length, 1, `expected strictly 1 winner, got ${JSON.stringify(outcomes)}`);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].code, "23505");
    assert.ok(outcomes.every((r) => r.code !== "40P01"), "zero deadlocks expected");

    const { rows: profileRows } = await setup.query(
      "select worker_code from public.worker_profiles where national_id_normalized = $1",
      [raceCccd],
    );
    assert.equal(profileRows.length, 1);
    assert.equal(profileRows[0].worker_code, successes[0].rows[0].data.worker_code);

    const afterCounter = Number(
      (await setup.query("select last_value from public.worker_code_counters where counter_key = 'NLD'"))
        .rows[0].last_value,
    );
    assert.equal(afterCounter, beforeCounter + 1, "loser must not consume an extra worker_code");
  });

  it("5. OPEN worker_identity_review_holds blocks creation under single & 2 concurrent connections, then succeeds once resolved", async () => {
    const holdCccd = "004000000088";
    const { rows: [holdRow] } = await setup.query(
      `insert into public.worker_identity_review_holds (national_id_normalized, hold_status, hold_reason, source_entry_ids)
       values ($1, 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$2::uuid])
       returning hold_id::text`,
      [holdCccd, legacyIds.entryId],
    );

    // Single connection blocked with PT409 (both VERIFIED and LEGACY_UNVERIFIED CCCD_12)
    for (const status of ["VERIFIED", "LEGACY_UNVERIFIED"]) {
      const singleBlocked = await callAsServiceRole(
        setup,
        `select public.worker_identity_create_profile_guarded($1, 'Blocked By Hold', $2, 'CCCD_12') as data`,
        [status, holdCccd],
      );
      assert.equal(singleBlocked.ok, false, `${status} must be blocked by OPEN hold`);
      assert.equal(singleBlocked.code, "PT409");
      assert.match(singleBlocked.message, /WORKER_IDENTITY_REVIEW_REQUIRED/);
    }

    // Two concurrent connections both blocked with PT409, zero deadlocks
    const c1 = await connect(port, "hold_race_1");
    const c2 = await connect(port, "hold_race_2");
    clients.push(c1, c2);
    const [h1, h2] = await Promise.all([
      callAsServiceRole(
        c1,
        `select public.worker_identity_create_profile_guarded('PENDING_VERIFICATION', 'Hold Race 1', $1) as data`,
        [holdCccd],
      ),
      callAsServiceRole(
        c2,
        `select public.worker_identity_create_profile_guarded('VERIFIED', 'Hold Race 2', $1) as data`,
        [holdCccd],
      ),
    ]);
    for (const r of [h1, h2]) {
      assert.equal(r.ok, false);
      assert.equal(r.code, "PT409");
      assert.match(r.message, /WORKER_IDENTITY_REVIEW_REQUIRED/);
    }

    // Resolve the hold inside a transaction using the GUC bypass, then mark hold RESOLVED
    await setup.query("begin; set local role service_role; set local app.worker_identity_resolving_hold = 'true'");
    const { rows: [created] } = await setup.query(
      `select public.worker_identity_create_profile_guarded('VERIFIED', 'Resolved Worker', $1) as data`,
      [holdCccd],
    );
    await setup.query(
      `update public.worker_identity_review_holds
          set hold_status = 'RESOLVED',
              resolved_worker_id = $2::uuid,
              resolved_at = now(),
              resolution_note = 'Resolved in PG18 test'
        where hold_id = $1::uuid`,
      [holdRow.hold_id, created.data.worker_id],
    );
    await setup.query("commit");
    assert.match(created.data.worker_code, /^NLD-[0-9]{7,}$/);

    // Subsequent OPEN hold for an already-existing CCCD_12 profile (VERIFIED or LEGACY_UNVERIFIED) fails closed
    const badHold = await callAsServiceRole(
      setup,
      `insert into public.worker_identity_review_holds (national_id_normalized, hold_status, hold_reason)
       values ($1, 'OPEN', 'MANUAL_REVIEW')`,
      [holdCccd],
    );
    assert.equal(badHold.ok, false);
    assert.equal(badHold.code, "PT409");
    assert.match(badHold.message, /WORKER_IDENTITY_PROFILE_ALREADY_EXISTS/);

    const badHoldForLegacy = await callAsServiceRole(
      setup,
      `insert into public.worker_identity_review_holds (national_id_normalized, hold_status, hold_reason)
       values ('002000000007', 'OPEN', 'MANUAL_REVIEW')`,
    );
    assert.equal(badHoldForLegacy.ok, false);
    assert.equal(badHoldForLegacy.code, "PT409");
    assert.match(badHoldForLegacy.message, /WORKER_IDENTITY_PROFILE_ALREADY_EXISTS/);
  });

  it("6. Concurrent worker_identity_allocate_worker_code() across 6 parallel connections produces unique contiguous codes, and worker_code is immutable on UPDATE", async () => {
    const startVal = Number(
      (await setup.query("select last_value from public.worker_code_counters where counter_key = 'NLD'"))
        .rows[0].last_value,
    );

    const pool = await Promise.all(
      Array.from({ length: 6 }, (_, idx) => connect(port, `alloc_worker_${idx}`)),
    );
    clients.push(...pool);

    const results = await Promise.all(
      pool.map((c) => callAsServiceRole(c, "select public.worker_identity_allocate_worker_code() as code")),
    );
    assert.ok(results.every((r) => r.ok), `all 6 allocations must succeed: ${JSON.stringify(results)}`);
    const codes = results.map((r) => r.rows[0].code).sort();
    const expected = Array.from(
      { length: 6 },
      (_, i) => `NLD-${String(startVal + 1 + i).padStart(7, "0")}`,
    );
    assert.deepEqual(codes, expected);

    // Immutability check on worker_profiles.worker_code
    const { rows: [wp] } = await setup.query(
      "select worker_id::text from public.worker_profiles limit 1",
    );
    const updateCode = await callAsServiceRole(
      setup,
      "update public.worker_profiles set worker_code = 'NLD-9999999' where worker_id = $1::uuid",
      [wp.worker_id],
    );
    assert.equal(updateCode.ok, false);
    assert.equal(updateCode.code, "55000");
    assert.match(updateCode.message, /WORKER_CODE_IMMUTABLE/);
  });

  it("7. worker_identity_resolve_code() resolves unmapped hrp-YYYY-NNNNNN, mapped hrp-YYYY-NNNNNN, active NLD-xxxxxxx, and merged NLD-xxxxxxx", async () => {
    // Unmapped legacy entry seeded in before()
    const unmapped = await callAsServiceRole(
      setup,
      "select public.worker_identity_resolve_code($1) as data",
      [legacyIds.empCode],
    );
    assert.equal(unmapped.ok, true);
    assert.equal(unmapped.rows[0].data.found, true);
    assert.equal(unmapped.rows[0].data.resolution_kind, "UNMAPPED_LEGACY_ENTRY");
    assert.equal(unmapped.rows[0].data.worker_id, null);
    assert.equal(unmapped.rows[0].data.entry_id, legacyIds.entryId);

    // Create two profiles W1 and W2, then merge W1 -> W2 and map legacy entry to W2
    const w1Res = await callAsServiceRole(
      setup,
      "select public.worker_identity_create_profile_guarded('LEGACY_UNVERIFIED', 'Old Unverified', '123456789', 'CMND_9') as data",
    );
    const w2Res = await callAsServiceRole(
      setup,
      "select public.worker_identity_create_profile_guarded('VERIFIED', 'Canonical Surviving', '005000000055') as data",
    );
    assert.equal(w1Res.ok, true);
    assert.equal(w2Res.ok, true);
    const w1 = w1Res.rows[0].data;
    const w2 = w2Res.rows[0].data;

    // Active NLD resolution
    const activeRes = await callAsServiceRole(
      setup,
      "select public.worker_identity_resolve_code($1) as data",
      [w2.worker_code],
    );
    assert.equal(activeRes.rows[0].data.found, true);
    assert.equal(activeRes.rows[0].data.resolution_kind, "ACTIVE_WORKER_PROFILE");
    assert.equal(activeRes.rows[0].data.worker_id, w2.worker_id);
    assert.equal(activeRes.rows[0].data.worker_code, w2.worker_code);

    // Merge W1 -> W2 and record MERGED_WORKER_CODE alias + LEGACY_ENTRY_CODE alias
    await setup.query(
      "update public.worker_profiles set merged_into_worker_id = $2::uuid where worker_id = $1::uuid",
      [w1.worker_id, w2.worker_id],
    );
    await setup.query(
      `insert into public.worker_code_aliases (alias_code, alias_kind, worker_id)
       values ($1, 'MERGED_WORKER_CODE', $2::uuid)`,
      [w1.worker_code, w2.worker_id],
    );
    await setup.query(
      `insert into public.worker_code_aliases (alias_code, alias_kind, worker_id, entry_id)
       values ($1, 'LEGACY_ENTRY_CODE', $2::uuid, $3::uuid)`,
      [legacyIds.empCode, w2.worker_id, legacyIds.entryId],
    );

    const mergedRes = await callAsServiceRole(
      setup,
      "select public.worker_identity_resolve_code($1) as data",
      [w1.worker_code],
    );
    assert.equal(mergedRes.rows[0].data.found, true);
    assert.equal(mergedRes.rows[0].data.resolution_kind, "MERGED_WORKER_CODE");
    assert.equal(mergedRes.rows[0].data.worker_id, w2.worker_id);
    assert.equal(mergedRes.rows[0].data.worker_code, w2.worker_code);

    const mappedLegacyRes = await callAsServiceRole(
      setup,
      "select public.worker_identity_resolve_code($1) as data",
      [legacyIds.empCode],
    );
    assert.equal(mappedLegacyRes.rows[0].data.found, true);
    assert.equal(mappedLegacyRes.rows[0].data.resolution_kind, "LEGACY_ENTRY_CODE");
    assert.equal(mappedLegacyRes.rows[0].data.worker_id, w2.worker_id);
    assert.equal(mappedLegacyRes.rows[0].data.worker_code, w2.worker_code);
    assert.equal(mappedLegacyRes.rows[0].data.entry_id, legacyIds.entryId);
  });

  it("8. worker_profile_revisions rejects UPDATE and DELETE (55000)", async () => {
    const { rows: [rev] } = await setup.query(
      "select revision_id::text from public.worker_profile_revisions limit 1",
    );
    assert.ok(rev?.revision_id, "at least one v1 revision should exist");

    // Table ACL blocks service_role UPDATE/DELETE with 42501
    const srUpd = await callAsServiceRole(
      setup,
      "update public.worker_profile_revisions set reason_note = 'tamper' where revision_id = $1::uuid",
      [rev.revision_id],
    );
    assert.equal(srUpd.ok, false);
    assert.equal(srUpd.code, "42501");

    // Even table owner (postgres) hitting BEFORE UPDATE OR DELETE trigger is rejected with 55000
    await assert.rejects(
      () =>
        setup.query(
          "update public.worker_profile_revisions set reason_note = 'tamper' where revision_id = $1::uuid",
          [rev.revision_id],
        ),
      (err) => err?.code === "55000" && /append-only/i.test(err?.message ?? ""),
    );
    await assert.rejects(
      () =>
        setup.query("delete from public.worker_profile_revisions where revision_id = $1::uuid", [
          rev.revision_id,
        ]),
      (err) => err?.code === "55000" && /append-only/i.test(err?.message ?? ""),
    );
  });

  it("9. anon & authenticated have zero privileges on all new tables and functions", async () => {
    const newTables = [
      "worker_code_counters",
      "worker_profiles",
      "worker_identity_review_holds",
      "worker_code_aliases",
      "worker_profile_revisions",
    ];

    const { rows: tableRows } = await setup.query(
      `select c.relname,
              c.relrowsecurity,
              c.relforcerowsecurity,
              pg_catalog.has_table_privilege('public', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as pub_priv,
              pg_catalog.has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as anon_priv,
              pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as auth_priv
         from pg_catalog.pg_class c
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relname = any($1::text[])
        order by c.relname`,
      [newTables],
    );
    assert.equal(tableRows.length, newTables.length);
    for (const row of tableRows) {
      assert.equal(row.relrowsecurity, true, `${row.relname} RLS enabled`);
      assert.equal(row.relforcerowsecurity, true, `${row.relname} FORCE RLS enabled`);
      assert.equal(row.pub_priv, false, `${row.relname} zero public privileges`);
      assert.equal(row.anon_priv, false, `${row.relname} zero anon privileges`);
      assert.equal(row.auth_priv, false, `${row.relname} zero authenticated privileges`);
    }

    const { rows: fnRows } = await setup.query(
      `select p.oid::pg_catalog.regprocedure::text as sig,
              pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
              pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
              pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec
         from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname like 'worker\\_identity\\_%' escape '\\'
        order by 1`,
    );
    assert.ok(fnRows.length >= 8, "all worker_identity functions present");
    for (const fn of fnRows) {
      assert.equal(fn.pub_exec, false, `${fn.sig} zero public EXECUTE`);
      assert.equal(fn.anon_exec, false, `${fn.sig} zero anon EXECUTE`);
      assert.equal(fn.auth_exec, false, `${fn.sig} zero authenticated EXECUTE`);
    }
  });
});

describe("Phase 1 Worker Identity Dry-Run (PG18)", { skip: !HAS_PG18 }, () => {
  let tmpDir = null;
  let pgData = null;
  let port = null;
  let pgCtl = null;
  let started = false;
  let setup = null;

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "worker-id-dryrun-test-"));
    pgData = path.join(tmpDir, "pgdata");
    port = await freePort();

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "-E", "UTF8"], {
      ignoreOutput: true,
    });
    runBin(pgCtl, ["-D", pgData, "-o", `-p ${port} -h 127.0.0.1 -k ""`, "-w", "start"], {
      ignoreOutput: true,
    });
    started = true;

    setup = await connect(port, "worker_id_dryrun_test");
    await setup.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18dryruntest", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });

    await setup.query("begin");
    await seedWorkerIdentityDryRunFixture(setup);
    await setup.query("commit");
  });

  after(async () => {
    if (setup) {
      await setup.end().catch(() => {});
    }
    if (started && pgCtl && pgData) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], {
        encoding: "utf8",
        windowsHide: true,
      });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("10. Dry-run is deterministic across repeated read-only runs, covers all buckets/flags, and leaves NLD counter & worker_profiles untouched", async () => {
    const r1 = await runWorkerIdentityDryRun(setup, { sourceMode: "fixture" });
    const r2 = await runWorkerIdentityDryRun(setup, { sourceMode: "fixture" });

    assert.equal(r1.readOnlyVerified, true);
    assert.equal(r2.readOnlyVerified, true);

    const normalize = (report) => ({
      schemaVersion: report.schemaVersion,
      readOnlyVerified: report.readOnlyVerified,
      sourceMode: report.sourceMode,
      summary: report.summary,
      baselineComparison: report.baselineComparison,
      downstreamMetrics: report.downstreamMetrics,
      clusters: report.clusters,
      rowClassifications: report.rowClassifications,
    });
    assert.deepEqual(normalize(r1), normalize(r2));

    // Zero mutations & sequence preservation check
    const {
      rows: [counterRow],
    } = await setup.query(
      "select last_value::int as last_value from public.worker_code_counters where counter_key = 'NLD'",
    );
    assert.equal(counterRow.last_value, 0);

    const {
      rows: [countsRow],
    } = await setup.query(`
      select
        (select count(*)::int from public.worker_profiles) as profiles,
        (select count(*)::int from public.worker_identity_review_holds) as holds,
        (select count(*)::int from public.worker_code_aliases) as aliases,
        (select count(*)::int from public.worker_profile_revisions) as revisions
    `);
    assert.deepEqual(countsRow, { profiles: 0, holds: 0, aliases: 0, revisions: 0 });

    // Lifecycle & bucket verification
    assert.equal(r1.summary.totalRows, 25);
    assert.equal(r1.summary.activeSubmitted, 20);
    assert.equal(r1.summary.unsubmittedDraft, 2);
    assert.equal(r1.summary.deletedOrVoided, 3);
    assert.deepEqual(r1.summary.activeSubmittedByEmploymentStatus, {
      ON: 11,
      OFF: 7,
      UNCONFIRMED: 1,
      UNKNOWN: 1,
    });
    assert.deepEqual(r1.summary.activeBuckets, {
      PROVISIONAL_SINGLE_CCCD12: 3,
      PROVISIONAL_CLUSTER_CLEAN: 5,
      REVIEW_MISSING_DOB: 2,
      REVIEW_IDENTITY_CONFLICT: 4,
      LEGACY_CMND_9: 2,
      MISSING_OR_INVALID_CCCD: 4,
    });
    assert.deepEqual(r1.summary.legacyCmnd9ByEmploymentStatus, {
      ON: 1,
      OFF: 1,
      UNCONFIRMED: 0,
      UNKNOWN: 0,
    });
    assert.deepEqual(r1.summary.missingOrInvalidByEmploymentStatus, {
      ON: 1,
      OFF: 1,
      UNCONFIRMED: 1,
      UNKNOWN: 1,
    });
    assert.equal(r1.summary.clusterMetrics.sameCccdClusters, 5);
    assert.equal(r1.summary.clusterMetrics.sameCccdEpisodes, 11);
    assert.equal(r1.summary.clusterMetrics.multiProjectClusters, 5);
    assert.equal(r1.summary.clusterMetrics.multiActiveOnClusters, 1);
    assert.equal(r1.summary.clusterMetrics.suspectedDuplicateEpisodeGroups, 1);
    assert.equal(r1.summary.clusterMetrics.suspectedDuplicateEpisodeRows, 2);

    // Every orthogonal flag is exercised
    const allFlags = new Set(r1.rowClassifications.flatMap((row) => row.flags));
    for (const expectedFlag of [
      "VALID_MULTI_EPISODE_HISTORY",
      "SUSPECTED_DUPLICATE_EPISODE",
      "MULTI_ACTIVE_PROJECTS",
      "MISSING_IDENTITY_DOCS",
      "HAS_QR_RECONCILIATION",
      "HAS_VERIFIED_WORKER_ACCOUNT",
      "HAS_SALARY_ADVANCE_REQUESTS",
      "HAS_ATTENDANCE_EVENTS",
    ]) {
      assert.ok(allFlags.has(expectedFlag), `expected orthogonal flag ${expectedFlag} to be present`);
    }

    // Baseline comparison present
    assert.equal(r1.baselineComparison.baseline.totalRows, 4670);
    assert.equal(r1.baselineComparison.baseline.activeSubmitted, 4409);
  });

  it("11. Serialized JSON and Markdown dry-run reports contain zero raw CCCDs, CMNDs, DOBs, phones, or full names", async () => {
    const report = await runWorkerIdentityDryRun(setup, { sourceMode: "fixture" });
    const jsonOutput = JSON.stringify(report, null, 2);
    const mdOutput = renderDryRunMarkdown(report);

    for (const [label, text] of [
      ["JSON", jsonOutput],
      ["Markdown", mdOutput],
    ]) {
      assert.equal(/\b\d{12}\b/.test(text), false, `${label} must not contain any raw 12-digit numbers`);

      const forbiddenLiterals = [
        "001095000101",
        "001095000102",
        "001095000103",
        "001095000201",
        "001095000202",
        "001095000203",
        "001095000204",
        "001095000205",
        "001095000301",
        "001095000401",
        "000000000000",
        "123456789",
        "987654321",
        "1994-03-15",
        "1996-07-20",
        "1991-11-11",
        "1992-01-10",
        "1993-01-10",
        "1990-08-08",
        "0900000001",
        "Nguyễn Văn An",
        "Trần Thị Bình",
        "Lê Văn Cường",
        "Phạm Thị Dung",
        "Hoàng Văn Em",
        "Vũ Văn Cũ",
      ];
      for (const secret of forbiddenLiterals) {
        assert.equal(
          text.includes(secret),
          false,
          `${label} leaked raw PII literal: ${secret}`,
        );
      }
    }

    assert.match(mdOutput, /worker_code_aliases/);
    assert.match(mdOutput, /worker_profile_revisions/);
    assert.match(mdOutput, /worker_identity_review_holds/);
    assert.equal(report.transactionIsolation, "REPEATABLE READ READ ONLY");
    assert.ok(Array.isArray(report.baselineComparison.criteriaNotes) && report.baselineComparison.criteriaNotes.length >= 2);
  });

  it("12. COLLATE \"C\" (UAT-equivalent locale) preserves Vietnamese case-folding & diacritics in normalize_name and read-only role dry-run", async () => {
    await setup.query(
      "create database uat_c_locale template template0 encoding 'UTF8' lc_collate 'C' lc_ctype 'C'",
    );

    const cClient = new Client({
      host: "127.0.0.1",
      port,
      user: "postgres",
      database: "uat_c_locale",
      application_name: "uat_c_locale_test",
    });
    await cClient.connect();
    try {
      await cClient.query(
        "create role readonly_auditor nologin;" +
          " create schema auth;" +
          " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
          " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
      );

      const uatUrl = `postgres://postgres@127.0.0.1:${port}/uat_c_locale`;
      await runMigrationApply({
        directory: MIGRATION_DIR,
        loadConfig: async () => ({ databaseUrl: uatUrl, projectRef: "uatclocale", usesPooler: false }),
        createClient: (url) => new Client({ connectionString: url }),
        log: () => {},
      });

      const { rows: [colMeta] } = await cClient.query(
        "select datcollate, datctype from pg_database where datname = current_database()",
      );
      assert.equal(colMeta.datcollate, "C");
      assert.equal(colMeta.datctype, "C");

      // Explicit COLLATE "C" and full Vietnamese uppercase diacritic table must fold identically
      const fullUpper = "ÀÁẢÃẠĂẰẮẲẴẶÂẦẤẨẪẬĐÈÉẺẼẸÊỀẾỂỄỆÌÍỈĨỊÒÓỎÕỌÔỒỐỔỖỘƠỜỚỞỠỢÙÚỦŨỤƯỪỨỬỮỰỲÝỶỸỴ";
      const fullLower = "àáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ";
      const nfdUpper = "NGUYE\u0302\u0303N VA\u0306N A\u0301NH";
      const { rows: [normRow] } = await cClient.query(
        `select
           public.worker_identity_normalize_name($1::text collate "C") as nfc_upper,
           public.worker_identity_normalize_name($2::text collate "C") as nfc_mixed,
           public.worker_identity_normalize_name($3::text collate "C") as nfd_upper,
           public.worker_identity_normalize_name('  nguyễn   văn  ánh  '::text collate "C") as spaced_lower,
           public.worker_identity_normalize_name($4::text collate "C") as full_vi_upper,
           public.worker_identity_normalize_name('Nguyễn Văn An'::text collate "C") as an_name,
           public.worker_identity_normalize_name('Nguyễn Văn Ân'::text collate "C") as an_hat_name,
           public.worker_identity_normalize_name('Đỗ Thị Mai'::text collate "C") as d_stroke_name,
           public.worker_identity_normalize_name('Dỗ Thị Mai'::text collate "C") as d_plain_name`,
        ["NGUYỄN VĂN ÁNH", "Nguyễn Văn Ánh", nfdUpper, fullUpper],
      );
      assert.equal(normRow.nfc_upper, "nguyễn văn ánh");
      assert.equal(normRow.nfc_mixed, "nguyễn văn ánh");
      assert.equal(normRow.nfd_upper, "nguyễn văn ánh");
      assert.equal(normRow.spaced_lower, "nguyễn văn ánh");
      assert.equal(normRow.full_vi_upper, fullLower);
      assert.notEqual(normRow.an_name, normRow.an_hat_name);
      assert.notEqual(normRow.d_stroke_name, normRow.d_plain_name);

      // Seed direct_entries into uat_c_locale with uppercase/lowercase Vietnamese cluster & diacritic-only mismatch
      const authId = "b1c20000-0000-4000-8000-dead00000001";
      const appId = "b1c20000-0000-4000-8000-dead00000002";
      const recId = "b1c20000-0000-4000-8000-dead00000003";
      const teamId = "b1c20000-0000-4000-8000-dead00000009";
      const subId = "b1c20000-0000-4000-8000-dead00000004";
      const cand1 = "b1c20000-0000-4000-8000-dead00000005";
      const cand2 = "b1c20000-0000-4000-8000-dead00000006";
      const cand3 = "b1c20000-0000-4000-8000-dead00000007";
      const cand4 = "b1c20000-0000-4000-8000-dead00000008";

      await cClient.query("begin");
      await cClient.query("insert into auth.users (id, email) values ($1::uuid, 'uat@c.vn')", [authId]);
      await cClient.query(
        `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
         values ($1::uuid, $2::uuid, 'UAT C Op', true, true, 1)`,
        [appId, authId],
      );
      await cClient.query(
        `insert into public.recruiters (recruiter_id, display_name, active, version)
         values ($1::uuid, 'UAT C Recruiter', true, 1)`,
        [recId],
      );
      await cClient.query(
        `insert into public.teams (team_id, code, display_name, active, version)
         values ($1::uuid, 'TEAM_CLOCALE', 'Team C Locale', true, 1)`,
        [teamId],
      );
      await cClient.query(
        `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from)
         values ($1::uuid, 'hrp', '2026-01-01')`,
        [recId],
      );
      await cClient.query(
        `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from)
         values ($1::uuid, $2::uuid, '2026-01-01')`,
        [recId, teamId],
      );
      await cClient.query(
        `insert into public.direct_entry_projects (project_id, display_name, active, version)
         values ('prj_c1', 'Project C1', true, 1), ('prj_c2', 'Project C2', true, 1)`,
      );
      await cClient.query(
        `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at)
         values ($1::uuid, $2::uuid, 'SUBMITTED', '2026-03-01T00:00:00Z')`,
        [subId, appId],
      );
      for (const cid of [cand1, cand2, cand3, cand4]) {
        await cClient.query(`insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)`, [cid]);
      }

      const seedRows = [
        [cand1, "hrp-2026-880001", "prj_c1", "2026-03-01", "005095000001", "NGUYỄN VĂN ÁNH", "1995-04-12"],
        [cand2, "hrp-2026-880002", "prj_c2", "2026-06-01", "005095000001", "nguyễn văn ánh", "1995-04-12"],
        [cand3, "hrp-2026-880003", "prj_c1", "2026-03-02", "005095000002", "Nguyễn Văn An", "1995-04-12"],
        [cand4, "hrp-2026-880004", "prj_c2", "2026-06-02", "005095000002", "Nguyễn Văn Ân", "1995-04-12"],
      ];
      for (const [cid, code, prj, fwd, cccd, name, dob] of seedRows) {
        await cClient.query(
          `insert into public.direct_entries (
             submission_id, candidate_id, employee_code, project_id, first_work_date,
             recruiter_id, team_id, provider_type, labor_type, version, created_by_user_id, worker_details
           ) values (
             $1::uuid, $2::uuid, $3, $4, $5::date, $6::uuid, $7::uuid, 'hrp', 'TEMPORARY', 1, $8::uuid,
             jsonb_build_object(
               'display_name', $9::text,
               'national_id', jsonb_build_object('state', 'provided', 'value', $10::text),
               'date_of_birth', jsonb_build_object('state', 'provided', 'value', $11::text),
               'address', jsonb_build_object('state', 'provided', 'value', 'Hà Nội'),
               'phone', jsonb_build_object('state', 'provided', 'value', '0900000009')
             )
           )`,
          [subId, cid, code, prj, fwd, recId, teamId, appId, name, cccd, dob],
        );
      }
      await cClient.query("commit");

      // Grant ONLY table SELECT to restricted read-only role (NO service_role function EXECUTE)
      await cClient.query(
        "grant usage on schema public to readonly_auditor;" +
          " grant select on all tables in schema public to readonly_auditor;" +
          " set role readonly_auditor;",
      );

      // Without BYPASSRLS, dry-run must fail closed instead of silently returning 0 rows
      await assert.rejects(
        () => runWorkerIdentityDryRun(cClient, { sourceMode: "database" }),
        /DRY_RUN_RLS_ACTIVE/,
      );

      await cClient.query("reset role");
      await cClient.query("alter role readonly_auditor bypassrls; set role readonly_auditor;");

      const cReport = await runWorkerIdentityDryRun(cClient, { sourceMode: "database" });
      await cClient.query("reset role");

      assert.equal(cReport.transactionIsolation, "REPEATABLE READ READ ONLY");
      assert.equal(cReport.summary.activeBuckets.PROVISIONAL_CLUSTER_CLEAN, 2, "NGUYỄN VĂN ÁNH == nguyễn văn ánh on COLLATE C");
      assert.equal(cReport.summary.activeBuckets.REVIEW_IDENTITY_CONFLICT, 2, "Nguyễn Văn An <> Nguyễn Văn Ân on COLLATE C");
    } finally {
      await cClient.end().catch(() => {});
      await setup.query("drop database if exists uat_c_locale").catch(() => {});
    }
  });

  it("13. Dry-run excludes future-dated/not-yet-effective episodes from active ON count and flags 000000000 CMND as invalid", async () => {
    await setup.query(
      "create database dryrun_regressions template template0 encoding 'UTF8' lc_collate 'C' lc_ctype 'C'",
    );

    const rClient = new Client({
      host: "127.0.0.1",
      port,
      user: "postgres",
      database: "dryrun_regressions",
      application_name: "dryrun_regressions_test",
    });
    await rClient.connect();
    try {
      await rClient.query(
        "drop role if exists readonly_auditor_reg;" +
          " create role readonly_auditor_reg nologin;" +
          " create schema auth;" +
          " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
          " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
      );

      const regUrl = `postgres://postgres@127.0.0.1:${port}/dryrun_regressions`;
      await runMigrationApply({
        directory: MIGRATION_DIR,
        loadConfig: async () => ({ databaseUrl: regUrl, projectRef: "dryrunreg", usesPooler: false }),
        createClient: (url) => new Client({ connectionString: url }),
        log: () => {},
      });

      const authId = "d1e20000-0000-4000-8000-cafe00000001";
      const appId = "d1e20000-0000-4000-8000-cafe00000002";
      const recId = "d1e20000-0000-4000-8000-cafe00000003";
      const teamId = "d1e20000-0000-4000-8000-cafe00000004";
      const reasonId = "d1e20000-0000-4000-8000-cafe00000005";
      const subId = "d1e20000-0000-4000-8000-cafe00000006";

      await rClient.query("begin");
      await rClient.query("insert into auth.users (id, email) values ($1::uuid, 'reg@c.vn')", [authId]);
      await rClient.query(
        `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
         values ($1::uuid, $2::uuid, 'Reg Op', true, true, 1)`,
        [appId, authId],
      );
      await rClient.query(
        `insert into public.recruiters (recruiter_id, display_name, active, version)
         values ($1::uuid, 'Reg Recruiter', true, 1)`,
        [recId],
      );
      await rClient.query(
        `insert into public.teams (team_id, code, display_name, active, version)
         values ($1::uuid, 'TEAM_REG', 'Team Regression', true, 1)`,
        [teamId],
      );
      await rClient.query(
        `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from)
         values ($1::uuid, 'hrp', '2026-01-01')`,
        [recId],
      );
      await rClient.query(
        `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from)
         values ($1::uuid, $2::uuid, '2026-01-01')`,
        [recId, teamId],
      );
      await rClient.query(
        `insert into public.direct_entry_projects (project_id, display_name, active, version)
         values ('prj_reg_1', 'Project Reg 1', true, 1), ('prj_reg_2', 'Project Reg 2', true, 1)`,
      );
      await rClient.query(
        `insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text)
         values ($1::uuid, $2::uuid, 'Regression test reason')`,
        [reasonId, appId],
      );
      await rClient.query(
        `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at)
         values ($1::uuid, $2::uuid, 'SUBMITTED', now())`,
        [subId, appId],
      );

      const cases = [
        // Case A: already started 5 days ago, effective ON
        {
          candId: "d1e20000-0000-4000-8000-cafe00000101",
          entryId: "d1e20000-0000-4000-8000-cafe00000201",
          code: "hrp-2026-990001",
          project: "prj_reg_1",
          dayOffset: -5,
          nid: "005096000001",
          name: "Trần Văn Hùng",
          dob: "1996-05-10",
        },
        // Case B: same worker starts on a 2nd project in +3 days VN time, status ON not yet started/effective
        {
          candId: "d1e20000-0000-4000-8000-cafe00000102",
          entryId: "d1e20000-0000-4000-8000-cafe00000202",
          code: "hrp-2026-990002",
          project: "prj_reg_2",
          dayOffset: 3,
          nid: "005096000001",
          name: "Trần Văn Hùng",
          dob: "1996-05-10",
        },
        // Invalid all-zero 9-digit CMND
        {
          candId: "d1e20000-0000-4000-8000-cafe00000103",
          entryId: "d1e20000-0000-4000-8000-cafe00000203",
          code: "hrp-2026-990003",
          project: "prj_reg_1",
          dayOffset: -2,
          nid: "000000000",
          name: "Lê Thị Hạnh",
          dob: "1994-03-18",
        },
        // Valid 9-digit legacy CMND
        {
          candId: "d1e20000-0000-4000-8000-cafe00000104",
          entryId: "d1e20000-0000-4000-8000-cafe00000204",
          code: "hrp-2026-990004",
          project: "prj_reg_2",
          dayOffset: -1,
          nid: "246813579",
          name: "Phạm Văn Minh",
          dob: "1991-09-22",
        },
      ];

      for (const c of cases) {
        await rClient.query(`insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)`, [
          c.candId,
        ]);
        await rClient.query(
          `insert into public.direct_entries (
             entry_id, submission_id, candidate_id, employee_code, project_id, first_work_date,
             recruiter_id, team_id, provider_type, labor_type, version, created_by_user_id, worker_details
           ) values (
             $1::uuid, $2::uuid, $3::uuid, $4, $5,
             (pg_catalog.now() at time zone 'Asia/Ho_Chi_Minh')::date + $6::int,
             $7::uuid, $8::uuid, 'hrp', 'TEMPORARY', 1, $9::uuid,
             jsonb_build_object(
               'display_name', $10::text,
               'national_id', jsonb_build_object('state', 'provided', 'value', $11::text),
               'date_of_birth', jsonb_build_object('state', 'provided', 'value', $12::text),
               'address', jsonb_build_object('state', 'provided', 'value', 'Hà Nội'),
               'phone', jsonb_build_object('state', 'provided', 'value', '0900000099')
             )
           )`,
          [c.entryId, subId, c.candId, c.code, c.project, c.dayOffset, recId, teamId, appId, c.name, c.nid, c.dob],
        );
        await rClient.query(
          `insert into public.direct_entry_employment_status_events (
             entry_id, status, effective_date, version, actor_user_id, reason_id
           ) values (
             $1::uuid, 'ON',
             (pg_catalog.now() at time zone 'Asia/Ho_Chi_Minh')::date + $2::int,
             1, $3::uuid, $4::uuid
           )`,
          [c.entryId, c.dayOffset, appId, reasonId],
        );
      }
      await rClient.query("commit");

      await rClient.query(
        "grant usage on schema public to readonly_auditor_reg;" +
          " grant select on all tables in schema public to readonly_auditor_reg;" +
          " alter role readonly_auditor_reg bypassrls;" +
          " set role readonly_auditor_reg;",
      );

      const regReport = await runWorkerIdentityDryRun(rClient, { sourceMode: "database" });
      await rClient.query("reset role");

      assert.equal(regReport.transactionIsolation, "REPEATABLE READ READ ONLY");
      assert.equal(regReport.summary.activeSubmitted, 4);

      const futureRows = regReport.rowClassifications.filter(
        (r) => r.employee_code === "hrp-2026-990001" || r.employee_code === "hrp-2026-990002",
      );
      assert.equal(futureRows.length, 2, "both started and future episodes remain in dry-run report");
      for (const row of futureRows) {
        assert.equal(row.proposed_basis, "SAME_CCCD12_NAME_DOB_MATCH");
        assert.equal(row.approval_status, "READY_FOR_PROVISIONAL_LINK");
        assert.equal(row.employment_status, "ON");
        assert.ok(row.flags.includes("VALID_MULTI_EPISODE_HISTORY"));
        assert.equal(row.flags.includes("MULTI_ACTIVE_PROJECTS"), false);
      }

      const futureCluster = regReport.clusters.find((c) => c.bucket === "PROVISIONAL_CLUSTER_CLEAN");
      assert.ok(futureCluster);
      assert.equal(futureCluster.episode_count, 2);
      assert.equal(futureCluster.distinct_project_count, 2);
      assert.equal(futureCluster.active_on_project_count, 1);
      assert.equal(futureCluster.multi_active_on_projects, false);
      assert.equal(regReport.summary.clusterMetrics.multiActiveOnClusters, 0);

      const zeroCmndRow = regReport.rowClassifications.find((r) => r.employee_code === "hrp-2026-990003");
      assert.ok(zeroCmndRow);
      assert.equal(zeroCmndRow.proposed_basis, "MISSING_OR_INVALID_CCCD");
      assert.equal(zeroCmndRow.approval_status, "NEEDS_IDENTITY_VERIFICATION");
      assert.equal(zeroCmndRow.national_id_masked, "<invalid:all_zeros>");

      const zeroCmndCluster = regReport.clusters.find((c) => c.bucket === "MISSING_OR_INVALID_CCCD");
      assert.ok(zeroCmndCluster);
      assert.equal(zeroCmndCluster.id_kind, "INVALID");
      assert.equal(zeroCmndCluster.national_id_masked, "<invalid:all_zeros>");

      const validCmndRow = regReport.rowClassifications.find((r) => r.employee_code === "hrp-2026-990004");
      assert.ok(validCmndRow);
      assert.equal(validCmndRow.proposed_basis, "LEGACY_CMND_9");
      assert.equal(validCmndRow.approval_status, "HOLD_LEGACY_CCCD");
      assert.equal(validCmndRow.national_id_masked, "246***579");

      const validCmndCluster = regReport.clusters.find((c) => c.bucket === "LEGACY_CMND_9");
      assert.ok(validCmndCluster);
      assert.equal(validCmndCluster.id_kind, "CMND_9");
      assert.equal(validCmndCluster.national_id_masked, "246***579");

      assert.equal(regReport.summary.activeBuckets.MISSING_OR_INVALID_CCCD, 1);
      assert.equal(regReport.summary.activeBuckets.LEGACY_CMND_9, 1);

      const serialized = JSON.stringify(regReport);
      assert.equal(serialized.includes("000000000"), false);
      assert.equal(serialized.includes("246813579"), false);
    } finally {
      await rClient.end().catch(() => {});
      await setup.query("drop database if exists dryrun_regressions").catch(() => {});
    }
  });
});
