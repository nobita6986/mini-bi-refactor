/**
 * Eliminate Duplicate CCCD & Retire Withdraw — Real Isolated PostgreSQL 18 Acceptance Suite.
 *
 * Pure ESM (`node --conditions=react-server --test`) against an isolated native PG18 cluster.
 *
 * Covers:
 *   1. Migration hygiene & S0-T1-C ACL/allowlist postconditions (strict LF, 0 '@', 0 SAVEPOINT,
 *      0 DROP CASCADE, 0 anon/authenticated/PUBLIC EXECUTE, idempotent re-run).
 *   2. Pre-cutover upgrade rehearsal (`<= 20261209094000` -> seed duplicates & valid multi-episodes
 *      -> apply `20261210083000`):
 *      - Cluster 1: child-ref ranking (`direct_entry_payments`) + repointing `transfer_source_entry_id`
 *        without spurious unlinking/holds + void revision & zero-PII audit event
 *      - Cluster 2: status rank `ON (3) > OFF (2) > UNCONFIRMED (1)`
 *      - Cluster 3: `CONFIRMED > PENDING` and `worker_id IS NOT NULL > NULL` and `created_at ASC`
 *      - Valid multi-episode control across different `project_id` OR different `first_work_date`
 *        preserved intact (`voided_at IS NULL`)
 *   3. Fail-closed `PT409` checks on an isolated DB whenever `loser` carries financial/operational
 *      child rows alongside `winner` (`worker_attendance_events`, `salary_advance_requests`,
 *      `direct_entry_payments`, active `worker_account_entry_links`), plus dynamic `crm_conversions`
 *      repointing (including `unique_violation` safety).
 *   4. Mobile compatibility lock (#614): `direct_entry_read_projection`, `direct_entry_list_workers`,
 *      `worker_identity_list_workers_filtered`, and `worker_identity_get_worker_directory_by_entry`
 *      all emit `"can_self_withdraw": false`.
 *   5. Cleaned `direct_entry_transition_submission_apply` submits without duplicate-CCCD preflight
 *      while enforcing `WORKER_DUPLICATE_EPISODE` (`PT409`), all 6 retired signatures are absent
 *      from `pg_proc` (`42883` on call), and `duplicate_cccd_withdraw` capability enum stays intact.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import {
  buildS0T1CAppliedFlags,
  ELIMINATE_DUPLICATE_CCCD_MIGRATION_NAME,
  ELIMINATE_DUPLICATE_CCCD_RETIRED_RPC_SIGNATURES,
  migrationSqlForTransaction,
  runMigrationApply,
  S0_T1_C_MIGRATION_NAME,
  verifyS0T1CSecurityPostconditions,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const PRE_CUTOFF_MIGRATION = "20261209094000_hrp_staff_profile_unify_joined_on_and_work_start_date.sql";

const OWNER = {
  auth: "edcc0000-0000-4000-8000-000000000001",
  app: "edcc0000-0000-4000-8000-000000000002",
  email: "owner.elimdup@hrpartner.vn",
  name: "ElimDup Owner",
};
const OP_USER = {
  auth: "edcc0000-0000-4000-8000-000000000011",
  app: "edcc0000-0000-4000-8000-000000000012",
  email: "op.elimdup@hrpartner.vn",
  name: "ElimDup Operator",
};

let seq = 1;
function nextUuid() {
  return `edcc1000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function nextKey(prefix) {
  return `elimdup_${prefix}_${seq++}`;
}
function nextCode() {
  return `hrp-2026-${String(880000 + seq++)}`;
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
async function connect(port, database = "postgres", appName = "elim_dup_cccd_test") {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database,
    application_name: appName,
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  return client;
}
async function initRoleAndAuthStubs(client) {
  await client.query(
    "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;",
  ).catch(() => {});
  await client.query(
    "create schema if not exists auth;" +
      " create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
      " create table if not exists auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
  );
}
async function serviceRpc(client, fnName, args = [], casts = []) {
  const placeholders = args.map((_, i) => (casts[i] ? `$${i + 1}::${casts[i]}` : `$${i + 1}`)).join(", ");
  await client.query("begin; set local statement_timeout = '15s'; set local role service_role");
  try {
    const res = await client.query(`select public.${fnName}(${placeholders}) as data`, args);
    await client.query("commit");
    return res.rows[0]?.data;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  }
}

describe("Eliminate Duplicate CCCD & Retire Withdraw — PG18 Acceptance Suite", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let allMigs = [];
  let preCutoffMigs = [];
  let preCutoffDir = "";
  let targetOnlyDir = "";
  let dbMainUrl = "";
  let dbMain = null;

  const PRJ_A = "elimdup-prj-a";
  const PRJ_B = "elimdup-prj-b";
  const TEAM_A = "edcc2000-0000-4000-8000-000000000001";
  const REC_A = "edcc3000-0000-4000-8000-000000000001";
  const BANK_ID = "VCB";

  let seededWinner1 = null;
  let seededLoser1 = null;
  let seededTransferTarget = null;
  let seededWinner2On = null;
  let seededLoser2Off = null;
  let seededLoser2Unconf = null;
  let seededWinner3Conf = null;
  let seededLoser3Pending = null;
  let seededWinner4Linked = null;
  let seededLoser4NullWorker = null;
  let multiEpEntries = [];

  async function seedBaseFixture(client) {
    await client.query(
      `insert into auth.users (id, email) values ($1::uuid, $2), ($3::uuid, $4) on conflict do nothing`,
      [OWNER.auth, OWNER.email, OP_USER.auth, OP_USER.email],
    );
    await client.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1), ($4::uuid, $5::uuid, $6, true, true, 1)`,
      [OWNER.app, OWNER.auth, OWNER.name, OP_USER.app, OP_USER.auth, OP_USER.name],
    );
    const { rows: [sysGrp] } = await client.query(
      `select group_id::text from public.authz_user_groups where code = 'SYSTEM_ADMIN' limit 1`,
    );
    assert.ok(sysGrp?.group_id, "SYSTEM_ADMIN group must exist");
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed elimdup'), ($1::uuid, $3::uuid, 'ADMIN_ASSIGNMENT', 'Seed elimdup')`,
      [sysGrp.group_id, OWNER.app, OP_USER.app],
    );

    await client.query(
      `insert into public.teams (team_id, code, display_name, active, version)
       values ($1::uuid, 'TEAM_ELIMDUP', 'Team ElimDup', true, 1)`,
      [TEAM_A],
    );
    await client.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'ElimDup Project A', true, 1), ($2, 'ElimDup Project B', true, 1)`,
      [PRJ_A, PRJ_B],
    );
    await client.query(
      `insert into public.recruiters (recruiter_id, display_name, personnel_code, personnel_position, active)
       values ($1::uuid, 'ElimDup Recruiter', 'ED_REC_01', 'STAFF', true)`,
      [REC_A],
    );
    await client.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', '2025-01-01', true)`,
      [REC_A],
    );
    await client.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, '2025-01-01', true)`,
      [REC_A, TEAM_A],
    );
    await client.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current)
       values ($1::uuid, $2::uuid, true, '2025-01-01', true)`,
      [OP_USER.app, REC_A],
    );
    await client.query(
      `insert into public.direct_entry_banks (bank_id, display_name, active)
       values ($1, 'Vietcombank', true) on conflict (bank_id) do nothing`,
      [BANK_ID],
    );
  }

  async function seedSubmittedEntry(client, {
    cccd,
    displayName = "Nguyễn Văn Test",
    projectId = PRJ_A,
    firstWorkDate = "2026-03-01",
    status = "ON",
    intakeStatus = "CONFIRMED",
    workerId = null,
    transferSourceEntryId = null,
    createdAt = "2026-03-01T08:00:00Z",
    withPayment = false,
  }) {
    const candId = nextUuid();
    const subId = nextUuid();
    const entryId = nextUuid();
    const empCode = nextCode();
    await client.query("begin");
    try {
      await client.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
      await client.query(
        `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state)
         values ($1::uuid, $2::uuid, 'DRAFT')`,
        [subId, OP_USER.app],
      );
      await client.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
           employee_code, worker_details, recruiter_id, team_id, provider_type, labor_type,
           worker_id, intake_confirmation_status, transfer_source_entry_id, created_at, version
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date,
           $7, $8::jsonb, $9::uuid, $10::uuid, 'hrp', 'TEMPORARY',
           $11::uuid, $12, $13::uuid, $14::timestamptz, 1
         )`,
        [
          entryId,
          subId,
          candId,
          OP_USER.app,
          projectId,
          firstWorkDate,
          empCode,
          JSON.stringify({
            display_name: displayName,
            gender: { state: "provided", value: "MALE" },
            date_of_birth: { state: "provided", value: "1995-05-05" },
            national_id: { state: "provided", value: cccd },
            address: { state: "provided", value: "Hà Nội" },
            phone: { state: "provided", value: "0900000001" },
          }),
          REC_A,
          TEAM_A,
          workerId,
          intakeStatus,
          transferSourceEntryId,
          createdAt,
        ],
      );
      if (withPayment) {
        await client.query(
          `insert into public.direct_entry_payments (
             entry_id, state, account_number, bank_id, bank_name, account_holder_name, version
           ) values ($1::uuid, 'provided', '0123456789', $2, 'Vietcombank', $3, 1)`,
          [entryId, BANK_ID, displayName],
        );
      }
      if (status) {
        const { rows: [rr] } = await client.query(
          `insert into public.direct_entry_restricted_reasons (actor_user_id, reason_text)
           values ($1::uuid, 'Seed status') returning reason_id::text`,
          [OP_USER.app],
        );
        await client.query(
          `insert into public.direct_entry_employment_status_events (
             entry_id, status, effective_date, leave_date, leave_reason_text, version, actor_user_id, reason_id
           ) values ($1::uuid, 'UNCONFIRMED', $2::date, null, null, 1, $3::uuid, $4::uuid)`,
          [entryId, firstWorkDate, OP_USER.app, rr.reason_id],
        );
        if (status !== "UNCONFIRMED") {
          await client.query(
            `insert into public.direct_entry_employment_status_events (
               entry_id, status, effective_date, leave_date, leave_reason_text, version, actor_user_id, reason_id
             ) values ($1::uuid, $2, $3::date, $4::date, $5, 2, $6::uuid, $7::uuid)`,
            [
              entryId,
              status,
              firstWorkDate,
              status === "OFF" ? firstWorkDate : null,
              status === "OFF" ? "Nghỉ việc" : null,
              OP_USER.app,
              rr.reason_id,
            ],
          );
        }
      }
      await client.query(
        `update public.direct_entry_submissions
            set state = 'SUBMITTED', submitted_at = now(), version = 2
          where submission_id = $1::uuid`,
        [subId],
      );
      await client.query("commit");
    } catch (err) {
      await client.query("rollback").catch(() => {});
      throw err;
    }
    return entryId;
  }

  async function seedWorkerProfileRow(cccd, displayName) {
    const workerId = nextUuid();
    await dbMain.query(
      `insert into public.worker_profiles (
         worker_id, worker_code, identity_status, national_id_kind, national_id_normalized,
         display_name, display_name_norm, created_by_user_id
       ) values ($1::uuid, $2, 'VERIFIED', 'CCCD_12', $3, $4, lower(btrim($4)), $5::uuid)`,
      [workerId, `NLD-${String(seq++).padStart(7, "0")}`, cccd, displayName, OWNER.app],
    );
    return workerId;
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 binaries (initdb/pg_ctl) required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "elim-dup-cccd-pg18-"));
    pgData = path.join(tmpDir, "pgdata");
    pgLog = path.join(tmpDir, "pg.log");
    port = await freePort();

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C", "--no-sync"], {
      ignoreOutput: true,
    });
    runBin(pgCtl, [
      "-D", pgData,
      "-l", pgLog,
      "-o", `-F -h 127.0.0.1 -p ${port} ${process.platform === "win32" ? "" : '-k "" '}-c fsync=off -c full_page_writes=off`,
      "-w",
      "start",
    ], { ignoreOutput: true });
    started = true;

    allMigs = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    assert.ok(allMigs.includes(ELIMINATE_DUPLICATE_CCCD_MIGRATION_NAME), "20261210083000 migration must exist");
    preCutoffMigs = allMigs.filter((f) => f <= PRE_CUTOFF_MIGRATION);
    preCutoffDir = path.join(tmpDir, "pre-cutoff-migs");
    await mkdir(preCutoffDir, { recursive: true });
    for (const f of preCutoffMigs) {
      await copyFile(path.join(MIGRATION_DIR, f), path.join(preCutoffDir, f));
    }
    targetOnlyDir = path.join(tmpDir, "target-only-migs");
    await mkdir(targetOnlyDir, { recursive: true });
    for (const f of [...preCutoffMigs, ELIMINATE_DUPLICATE_CCCD_MIGRATION_NAME]) {
      await copyFile(path.join(MIGRATION_DIR, f), path.join(targetOnlyDir, f));
    }

    dbMainUrl = `postgresql://postgres@127.0.0.1:${port}/postgres`;
    dbMain = await connect(port, "postgres", "elim_dup_main");
    clients.push(dbMain);
    await initRoleAndAuthStubs(dbMain);

    await runMigrationApply({
      directory: preCutoffDir,
      loadConfig: async () => ({ databaseUrl: dbMainUrl, projectRef: "pg18main", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    await seedBaseFixture(dbMain);
  });

  after(async () => {
    for (const c of clients) {
      await c.end().catch(() => {});
    }
    if (started && pgCtl) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "-w", "stop"], {
        encoding: "utf8",
        windowsHide: true,
        stdio: "ignore",
      });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. Migration SQL passes strict hygiene checks (LF, zero @, zero SAVEPOINT/DROP CASCADE)", async () => {
    const sql = await readFile(path.join(MIGRATION_DIR, ELIMINATE_DUPLICATE_CCCD_MIGRATION_NAME), "utf8");
    assert.equal(sql.includes("\r"), false, "migration must have strict LF line endings (0 CR bytes)");
    assert.equal(sql.replace(/--[^\n]*/g, "").includes("@"), false, "zero literal '@' outside comments");
    assert.equal(/\bsavepoint\b/i.test(sql), false, "zero SAVEPOINT");
    assert.equal(/\balter\s+default\s+privileges\b/i.test(sql), false, "zero ALTER DEFAULT PRIVILEGES");
    assert.equal(/\bbtree_gist\b/i.test(sql), false, "zero btree_gist");
    assert.equal(/\bdrop\s+.*\bcascade\b/i.test(sql), false, "zero DROP ... CASCADE");
  });

  it("2. Pre-cutover cleanup ranks winners deterministically, repoints transfer links, voids losers, preserves multi-episode workers, and passes S0-T1-C", async () => {
    // Cluster 1: child-ref ranking (withPayment beats earlier row) + transfer_source_entry_id repoint
    seededLoser1 = await seedSubmittedEntry(dbMain, {
      cccd: "001095001001",
      displayName: "Cluster One Dup",
      projectId: PRJ_A,
      firstWorkDate: "2026-03-01",
      status: "ON",
      createdAt: "2026-03-01T07:00:00Z",
      withPayment: false,
    });
    seededWinner1 = await seedSubmittedEntry(dbMain, {
      cccd: "001095001001",
      displayName: "Cluster One Dup",
      projectId: PRJ_A,
      firstWorkDate: "2026-03-01",
      status: "ON",
      createdAt: "2026-03-01T09:00:00Z",
      withPayment: true,
    });
    seededTransferTarget = await seedSubmittedEntry(dbMain, {
      cccd: "001095001002",
      displayName: "Transfer Target Row",
      projectId: PRJ_B,
      firstWorkDate: "2026-03-10",
      status: "ON",
      intakeStatus: "PENDING",
      transferSourceEntryId: seededLoser1,
    });
    // Give winner a second child ref (transfer + payment = 2 > loser's 1 transfer ref) so winner beats loser even with later createdAt
    await seedSubmittedEntry(dbMain, {
      cccd: "001095001003",
      displayName: "Winner Transfer Target",
      projectId: PRJ_B,
      firstWorkDate: "2026-03-11",
      status: "ON",
      intakeStatus: "PENDING",
      transferSourceEntryId: seededWinner1,
    });

    // Cluster 2: status rank ON (3) > OFF (2) > UNCONFIRMED (1)
    seededLoser2Off = await seedSubmittedEntry(dbMain, {
      cccd: "001095002001",
      displayName: "Cluster Two Status",
      projectId: PRJ_A,
      firstWorkDate: "2026-03-02",
      status: "OFF",
      createdAt: "2026-03-02T07:00:00Z",
    });
    seededLoser2Unconf = await seedSubmittedEntry(dbMain, {
      cccd: "001095002001",
      displayName: "Cluster Two Status",
      projectId: PRJ_A,
      firstWorkDate: "2026-03-02",
      status: "UNCONFIRMED",
      createdAt: "2026-03-02T08:00:00Z",
    });
    seededWinner2On = await seedSubmittedEntry(dbMain, {
      cccd: "001095002001",
      displayName: "Cluster Two Status",
      projectId: PRJ_A,
      firstWorkDate: "2026-03-02",
      status: "ON",
      createdAt: "2026-03-02T09:00:00Z",
    });

    // Cluster 3: CONFIRMED > PENDING
    seededLoser3Pending = await seedSubmittedEntry(dbMain, {
      cccd: "001095003001",
      displayName: "Cluster Three Conf",
      projectId: PRJ_A,
      firstWorkDate: "2026-03-03",
      status: "ON",
      intakeStatus: "PENDING",
      createdAt: "2026-03-03T07:00:00Z",
    });
    seededWinner3Conf = await seedSubmittedEntry(dbMain, {
      cccd: "001095003001",
      displayName: "Cluster Three Conf",
      projectId: PRJ_A,
      firstWorkDate: "2026-03-03",
      status: "ON",
      intakeStatus: "CONFIRMED",
      createdAt: "2026-03-03T09:00:00Z",
    });

    // Cluster 4: worker_id IS NOT NULL > NULL
    const w4 = await seedWorkerProfileRow("001095004001", "Cluster Four Worker");
    seededLoser4NullWorker = await seedSubmittedEntry(dbMain, {
      cccd: "001095004001",
      displayName: "Cluster Four Worker",
      projectId: PRJ_A,
      firstWorkDate: "2026-03-04",
      status: "ON",
      workerId: null,
      createdAt: "2026-03-04T07:00:00Z",
    });
    seededWinner4Linked = await seedSubmittedEntry(dbMain, {
      cccd: "001095004001",
      displayName: "Cluster Four Worker",
      projectId: PRJ_A,
      firstWorkDate: "2026-03-04",
      status: "ON",
      workerId: w4,
      createdAt: "2026-03-04T09:00:00Z",
    });

    // Valid multi-episode control: different project OR different first_work_date
    const wMulti = await seedWorkerProfileRow("001095005001", "Multi Episode Worker");
    multiEpEntries.push(
      await seedSubmittedEntry(dbMain, {
        cccd: "001095005001",
        displayName: "Multi Episode Worker",
        projectId: PRJ_A,
        firstWorkDate: "2026-03-05",
        workerId: wMulti,
      }),
      await seedSubmittedEntry(dbMain, {
        cccd: "001095005001",
        displayName: "Multi Episode Worker",
        projectId: PRJ_B,
        firstWorkDate: "2026-03-05",
        workerId: wMulti,
      }),
      await seedSubmittedEntry(dbMain, {
        cccd: "001095005001",
        displayName: "Multi Episode Worker",
        projectId: PRJ_A,
        firstWorkDate: "2026-03-06",
        workerId: wMulti,
      }),
    );

    // Apply 20261210083000 via runMigrationApply + verify idempotent re-run
    const applyRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbMainUrl, projectRef: "pg18main", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    assert.equal(applyRes.appliedCount, allMigs.length - preCutoffMigs.length);

    const rerunRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbMainUrl, projectRef: "pg18main", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    assert.equal(rerunRes.appliedCount, 0, "migration re-run must be 100% idempotent");

    // Verify winners active & losers voided
    const { rows: entryStates } = await dbMain.query(
      `select e.entry_id::text, e.voided_at is not null as is_voided,
              e.void_reason_id is not null as has_reason,
              e.transfer_source_entry_id::text, e.intake_confirmation_status,
              r.reason_text
         from public.direct_entries e
         left join public.direct_entry_restricted_reasons r on r.reason_id = e.void_reason_id
        where e.entry_id = any($1::uuid[])`,
      [[
        seededWinner1, seededLoser1, seededTransferTarget,
        seededWinner2On, seededLoser2Off, seededLoser2Unconf,
        seededWinner3Conf, seededLoser3Pending,
        seededWinner4Linked, seededLoser4NullWorker,
        ...multiEpEntries,
      ]],
    );
    const byId = new Map(entryStates.map((r) => [r.entry_id, r]));

    for (const winId of [seededWinner1, seededWinner2On, seededWinner3Conf, seededWinner4Linked, ...multiEpEntries]) {
      assert.equal(byId.get(winId)?.is_voided, false, `winner/multi-episode ${winId} must remain active`);
    }
    for (const loseId of [seededLoser1, seededLoser2Off, seededLoser2Unconf, seededLoser3Pending, seededLoser4NullWorker]) {
      assert.equal(byId.get(loseId)?.is_voided, true, `loser ${loseId} must be voided`);
      assert.equal(byId.get(loseId)?.has_reason, true, `loser ${loseId} must have void_reason_id`);
      assert.equal(
        byId.get(loseId)?.reason_text,
        "Tự động rút trùng CCCD lịch sử (cleanup 20261210083000)",
      );
    }

    assert.equal(
      byId.get(seededTransferTarget)?.transfer_source_entry_id,
      seededWinner1,
      "transfer_source_entry_id must repoint from loser to winner",
    );
    assert.equal(byId.get(seededTransferTarget)?.intake_confirmation_status, "PENDING");

    // Verify no spurious SOURCE_ENTRY_VOIDED hold was opened on seededTransferTarget
    const { rows: spuriousHolds } = await dbMain.query(
      `select count(*)::int as cnt from public.worker_identity_review_holds
        where target_entry_id = $1::uuid and hold_reason = 'SOURCE_ENTRY_VOIDED'`,
      [seededTransferTarget],
    );
    assert.equal(spuriousHolds[0].cnt, 0, "repointed transfer target must NOT receive SOURCE_ENTRY_VOIDED hold");

    // Verify zero raw PII in audit events produced by cleanup
    const { rows: auditRows } = await dbMain.query(
      `select action, capability, resource_ref, outcome, changed_fields
         from public.direct_entry_audit_events
        where action = 'historical_duplicate_cccd_cleanup'`,
    );
    assert.equal(auditRows.length, 5, "exact 5 voided losers must emit 5 audit rows");
    for (const row of auditRows) {
      assert.equal(row.outcome, "APPLIED");
      assert.deepEqual(row.changed_fields, ["ENTRY_VOID"]);
    }

    // Verify S0-T1-C security postconditions
    const s0Sql = await readFile(path.join(MIGRATION_DIR, S0_T1_C_MIGRATION_NAME), "utf8");
    const postcond = await verifyS0T1CSecurityPostconditions(
      dbMain,
      s0Sql,
      buildS0T1CAppliedFlags(new Set(allMigs)),
    );
    assert.equal(postcond.ok, true, `S0-T1-C postcondition failed: ${postcond.reason}`);
  });

  it("3. Fail-closed PT409 on conflicting loser children & safe dynamic crm_conversions repointing", async () => {
    await dbMain.query("create database elim_dup_failclosed");
    const failDb = await connect(port, "elim_dup_failclosed", "elim_dup_failclosed");
    clients.push(failDb);
    await initRoleAndAuthStubs(failDb);

    await runMigrationApply({
      directory: preCutoffDir,
      loadConfig: async () => ({
        databaseUrl: `postgresql://postgres@127.0.0.1:${port}/elim_dup_failclosed`,
        projectRef: "pg18fail",
        usesPooler: false,
      }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    await seedBaseFixture(failDb);

    // Seed cluster where BOTH winner and loser have direct_entry_payments (conflicting financial rows)
    const eA = await seedSubmittedEntry(failDb, {
      cccd: "001095009001",
      displayName: "Conflict Bank A",
      projectId: PRJ_A,
      firstWorkDate: "2026-04-01",
      withPayment: true,
      createdAt: "2026-04-01T08:00:00Z",
    });
    const eB = await seedSubmittedEntry(failDb, {
      cccd: "001095009001",
      displayName: "Conflict Bank B",
      projectId: PRJ_A,
      firstWorkDate: "2026-04-01",
      withPayment: false,
      createdAt: "2026-04-01T09:00:00Z",
    });

    const migSql = migrationSqlForTransaction(
      await readFile(path.join(MIGRATION_DIR, ELIMINATE_DUPLICATE_CCCD_MIGRATION_NAME), "utf8"),
    );

    // First verify salary_advance_requests fail-closed on loser
    await failDb.query("begin");
    await failDb.query("select pg_catalog.set_config('salary_advance.write_marker', 'on', true)");
    await failDb.query(
      `insert into public.salary_advance_requests (
         project_id, worker_entry_id, requested_amount_vnd, initial_content, created_by_user_id, last_actor_user_id
       ) values ($1, $2::uuid, 500000, 'Ứng lương test', $3::uuid, $3::uuid)`,
      [PRJ_A, eB, OP_USER.app],
    );
    await assert.rejects(
      () => failDb.query(migSql),
      (err) => err?.code === "PT409",
      "must fail closed with PT409 when loser holds salary_advance_requests",
    );
    await failDb.query("rollback");

    // Next verify direct_entry_payments fail-closed on loser
    await failDb.query(
      `insert into public.direct_entry_payments (
         entry_id, state, account_number, bank_id, bank_name, account_holder_name, version
       ) values ($1::uuid, 'provided', '0123456789', $2, 'Vietcombank', 'Conflict Bank B', 1)`,
      [eB, BANK_ID],
    );
    await failDb.query("begin");
    await assert.rejects(
      () => failDb.query(migSql),
      (err) => err?.code === "PT409",
      "must fail closed with PT409 when loser holds conflicting payment rows alongside winner",
    );
    await failDb.query("rollback");

    // Verify neither row was distorted
    const { rows: intactRows } = await failDb.query(
      "select count(*)::int as cnt from public.direct_entries where entry_id = any($1::uuid[]) and voided_at is null",
      [[eA, eB]],
    );
    assert.equal(intactRows[0].cnt, 2, "rollback leaves both conflicting entries intact");

    // Now test clean DB with crm_conversions present (non-conflicting + unique_violation conflict)
    await dbMain.query("create database elim_dup_crm");
    const crmDb = await connect(port, "elim_dup_crm", "elim_dup_crm");
    clients.push(crmDb);
    await initRoleAndAuthStubs(crmDb);
    await runMigrationApply({
      directory: preCutoffDir,
      loadConfig: async () => ({
        databaseUrl: `postgresql://postgres@127.0.0.1:${port}/elim_dup_crm`,
        projectRef: "pg18crm",
        usesPooler: false,
      }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    await seedBaseFixture(crmDb);

    await crmDb.query(
      `create table public.crm_conversions (
         conversion_id uuid primary key default gen_random_uuid(),
         entry_id uuid null unique,
         candidate_entry_id uuid null
       )`,
    );
    const crmLose = await seedSubmittedEntry(crmDb, {
      cccd: "001095007001",
      displayName: "CRM Worker",
      projectId: PRJ_A,
      firstWorkDate: "2026-04-02",
      status: "OFF",
    });
    const crmWin = await seedSubmittedEntry(crmDb, {
      cccd: "001095007001",
      displayName: "CRM Worker",
      projectId: PRJ_A,
      firstWorkDate: "2026-04-02",
      status: "ON",
      withPayment: true,
    });
    await crmDb.query(
      `insert into public.crm_conversions (entry_id, candidate_entry_id)
       values ($1::uuid, $1::uuid), (null, $1::uuid)`,
      [crmLose],
    );
    await crmDb.query(
      `insert into public.crm_conversions (entry_id, candidate_entry_id) values ($1::uuid, null)`,
      [crmWin],
    );

    const crmApply = await runMigrationApply({
      directory: targetOnlyDir,
      loadConfig: async () => ({
        databaseUrl: `postgresql://postgres@127.0.0.1:${port}/elim_dup_crm`,
        projectRef: "pg18crm",
        usesPooler: false,
      }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    assert.equal(crmApply.appliedCount, 1);

    const { rows: crmRows } = await crmDb.query(
      "select entry_id::text, candidate_entry_id::text from public.crm_conversions",
    );
    assert.equal(
      crmRows.filter((r) => r.candidate_entry_id === crmWin).length,
      2,
      "non-unique candidate_entry_id rows repoint to winner",
    );
    assert.equal(
      crmRows.filter((r) => r.entry_id === crmWin).length,
      1,
      "unique_violation on entry_id is safely skipped without aborting cleanup",
    );
  });

  it("4. Mobile compatibility lock (#614): read_projection, list_workers, list_workers_filtered, and get_worker_directory_by_entry all emit can_self_withdraw=false", async () => {
    const readProj = await serviceRpc(
      dbMain,
      "direct_entry_read_projection",
      [OWNER.auth, OWNER.app, seededWinner1],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(Object.hasOwn(readProj, "can_self_withdraw"), true);
    assert.equal(readProj.can_self_withdraw, false);

    const listRes = await serviceRpc(
      dbMain,
      "direct_entry_list_workers",
      [OWNER.auth, OWNER.app, "all", PRJ_A, null, null, null, 25, null, null, null, null, null],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "integer", "text", "date", "date", "text", "text"],
    );
    assert.ok(listRes.items.length > 0);
    for (const item of listRes.items) {
      assert.equal(item.can_self_withdraw, false);
    }

    const filteredRes = await serviceRpc(
      dbMain,
      "worker_identity_list_workers_filtered",
      [OWNER.app, "all", null, null, PRJ_A, null, 25, null, null, null, null, null, null, null, null, true],
      ["uuid", "text", "uuid", "text", "text", "text", "integer", "date", "uuid", "text", "text", "date", "date", "text", "text", "boolean"],
    );
    assert.ok(filteredRes.items.length > 0);
    for (const item of filteredRes.items) {
      assert.equal(item.can_self_withdraw, false);
    }

    const byEntryRes = await serviceRpc(
      dbMain,
      "worker_identity_get_worker_directory_by_entry",
      [OWNER.app, "all", seededWinner1, PRJ_A, null],
      ["uuid", "text", "uuid", "text", "date"],
    );
    assert.equal(byEntryRes.items.length, 1);
    assert.equal(byEntryRes.items[0].can_self_withdraw, false);
  });

  it("5. Cleaned submission transition submits directly without preflight, preserves duplicate-episode guard, drops retired RPCs, and retains duplicate_cccd_withdraw enum", async () => {
    // Same CCCD (on an already worker_id-linked worker) on a DIFFERENT project submits directly via direct_entry_transition_submission (0 preflight required)
    const diffProjDraft = await serviceRpc(
      dbMain,
      "direct_entry_create_batch",
      [
        OP_USER.auth,
        OP_USER.app,
        JSON.stringify([{
          project_id: PRJ_B,
          first_work_date: "2026-03-04",
          employee_code: nextCode(),
          worker_details: {
            display_name: "Cluster Four Linked",
            gender: { state: "provided", value: "MALE" },
            date_of_birth: { state: "provided", value: "1995-05-05" },
            national_id: { state: "provided", value: "001095004001" },
            address: { state: "provided", value: "Hà Nội" },
            phone: { state: "provided", value: "0900000004" },
          },
          recruiter_id: REC_A,
          labor_type: "TEMPORARY",
        }]),
        nextKey("diff_prj_batch"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const diffSubRes = await serviceRpc(
      dbMain,
      "direct_entry_transition_submission",
      [OP_USER.auth, OP_USER.app, diffProjDraft.submission_id, 1, "SUBMITTED", nextKey("diff_prj_submit")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(diffSubRes.state, "SUBMITTED");

    // Same (CCCD, PRJ_A, 2026-03-04) blocked at create_batch by WORKER_DUPLICATE_EPISODE
    await assert.rejects(
      () =>
        serviceRpc(
          dbMain,
          "direct_entry_create_batch",
          [
            OP_USER.auth,
            OP_USER.app,
            JSON.stringify([{
              project_id: PRJ_A,
              first_work_date: "2026-03-04",
              employee_code: nextCode(),
              worker_details: {
                display_name: "Cluster Four Linked",
                gender: { state: "provided", value: "MALE" },
                date_of_birth: { state: "provided", value: "1995-05-05" },
                national_id: { state: "provided", value: "001095004001" },
                address: { state: "provided", value: "Hà Nội" },
                phone: { state: "provided", value: "0900000004" },
              },
              recruiter_id: REC_A,
              labor_type: "TEMPORARY",
            }]),
            nextKey("same_ep_batch"),
          ],
          ["uuid", "uuid", "jsonb", "text"],
        ),
      (err) => err?.code === "PT409" && /WORKER_DUPLICATE_EPISODE/.test(err?.message ?? ""),
    );

    // Also verify two competing drafts for a fresh episode (PRJ_A, 2026-03-06): first submits cleanly without preflight, second fails at transition_apply with WORKER_DUPLICATE_EPISODE
    const makeEpDraft = (key) =>
      serviceRpc(
        dbMain,
        "direct_entry_create_batch",
        [
          OP_USER.auth,
          OP_USER.app,
          JSON.stringify([{
            project_id: PRJ_A,
            first_work_date: "2026-03-06",
            employee_code: nextCode(),
            worker_details: {
              display_name: "Cluster Four Linked",
              gender: { state: "provided", value: "MALE" },
              date_of_birth: { state: "provided", value: "1995-05-05" },
              national_id: { state: "provided", value: "001095004001" },
              address: { state: "provided", value: "Hà Nội" },
              phone: { state: "provided", value: "0900000004" },
            },
            recruiter_id: REC_A,
            labor_type: "TEMPORARY",
          }]),
          nextKey(key),
        ],
        ["uuid", "uuid", "jsonb", "text"],
      );
    const epDraft1 = await makeEpDraft("ep_draft_1");
    const epDraft2 = await makeEpDraft("ep_draft_2");
    const epSub1 = await serviceRpc(
      dbMain,
      "direct_entry_transition_submission",
      [OP_USER.auth, OP_USER.app, epDraft1.submission_id, 1, "SUBMITTED", nextKey("ep_sub_1")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(epSub1.state, "SUBMITTED");
    await assert.rejects(
      () =>
        serviceRpc(
          dbMain,
          "direct_entry_transition_submission_duplicate_cccd_confirmed",
          [OP_USER.auth, OP_USER.app, epDraft2.submission_id, 1, "SUBMITTED", nextKey("ep_sub_2"), "0".repeat(64), 1],
          ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "integer"],
        ),
      (err) => err?.code === "PT409" && /WORKER_DUPLICATE_EPISODE/.test(err?.message ?? ""),
    );

    // All 6 dropped signatures absent from pg_proc & calling raises 42883
    const retiredAll = [
      ...ELIMINATE_DUPLICATE_CCCD_RETIRED_RPC_SIGNATURES,
      "public.direct_entry_submission_duplicate_cccd_state(uuid)",
      "public.direct_entry_assert_duplicate_cccd_report_actor(uuid, uuid)",
    ];
    for (const sig of retiredAll) {
      const { rows: [r] } = await dbMain.query("select pg_catalog.to_regprocedure($1) as oid", [sig]);
      assert.equal(r.oid, null, `retired routine must be absent: ${sig}`);
    }
    await assert.rejects(
      () => serviceRpc(dbMain, "direct_entry_duplicate_cccd_report", [OWNER.auth, OWNER.app, 1, 25], ["uuid", "uuid", "integer", "integer"]),
      (err) => err?.code === "42883",
    );
    await assert.rejects(
      () => serviceRpc(dbMain, "direct_entry_self_withdraw_duplicate_cccd", [OWNER.auth, OWNER.app, seededWinner1, 1, "x", "k"], ["uuid", "uuid", "uuid", "integer", "text", "text"]),
      (err) => err?.code === "42883",
    );
    await assert.rejects(
      () => serviceRpc(dbMain, "direct_entry_submission_duplicate_cccd_preflight", [OWNER.auth, OWNER.app, diffProjDraft.submission_id], ["uuid", "uuid", "uuid"]),
      (err) => err?.code === "42883",
    );

    // duplicate_cccd_withdraw capability stays in SQL authz capability check constraints
    const { rows: [capRow] } = await dbMain.query(
      `select (
         exists (
           select 1
             from pg_catalog.pg_constraint c
            where c.conrelid = 'public.authz_role_capabilities'::regclass
              and pg_catalog.pg_get_constraintdef(c.oid) like '%duplicate_cccd_withdraw%'
         )
         and exists (
           select 1
             from pg_catalog.pg_constraint c
            where c.conrelid = 'public.authz_direct_capability_grants'::regclass
              and pg_catalog.pg_get_constraintdef(c.oid) like '%duplicate_cccd_withdraw%'
         )
       ) as in_check`,
    );
    assert.equal(capRow?.in_check, true, "duplicate_cccd_withdraw must stay in SQL authz capability check constraints");
  });
});
