/**
 * HRP Staff Profile — Unify `organization_persons.joined_on` and
 * `leave_employee_profiles.work_start_date` Suite (Real PostgreSQL 18).
 *
 * Pure ESM (`node --test`). Covers:
 *   1. Pre-migration upgrade rehearsal & 2-way backfill sync (`20261209094000`):
 *      - `only_leave` -> backfills `organization_persons.joined_on`
 *      - `only_org` (with `leave_employee_profiles` row) -> backfills `work_start_date`
 *      - `only_org` (when `official_effective_date < joined_on`) -> safely skipped
 *      - `only_org` (no `leave_employee_profiles` row) -> no fake leave row created
 *      - `mismatch` -> prioritizes `leave_employee_profiles.work_start_date` (preserves `leave_lots`)
 *      - `both_null` & closed links -> untouched
 *      - 100% idempotent on `$backfill_unify_dates$` DO-block re-run
 *   2. Automatic 2-way sync from `leave_management_upsert_employee_profile_admin` -> `organization_persons.joined_on`
 *   3. Automatic 2-way sync from Org Write RPCs:
 *      - `org_department_create_person_admin` (null -> inherit leave date, explicit -> sync leave + accruals, fail-closed PT400)
 *      - `org_department_update_person_admin` (sync work_start_date + accruals, fail-closed PT400 on null for PROBATION/OFFICIAL & joined_on > official_effective_date, allow null for UNCONFIGURED)
 *      - `org_department_link_account_person_admin` (immediate unification on link in all 3 drift directions)
 *   4. Real PostgreSQL 18 concurrency loop (12 paired rounds of `org_department_update_person_admin`
 *      vs `leave_management_upsert_employee_profile_admin` + concurrent `leave_management_create_request`):
 *      0 deadlocks (`40P01`), every contender rejection strictly `PT409`, 100% synced final dates.
 *   5. Unified read RPCs (`hrp_profile_get_me` / `hrp_profile_get_detail_admin`):
 *      strictly `STABLE` read-only (0 writes to leave tables), `missing_fields` omits
 *      `leave_work_start_date` and emits `joined_on` only when unified date is null,
 *      and `employment_dates` returns unified `joined_on` + backward-compatible keys.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const TARGET_MIGRATION = "20261209094000_hrp_staff_profile_unify_joined_on_and_work_start_date.sql";

const OWNER = {
  auth: "e9400000-0000-4000-8000-000000000001",
  app: "e9400000-0000-4000-8000-000000000002",
  email: "owner.unifydate@hrpartner.vn",
  name: "UnifyDate Owner",
};
const ADMIN2 = {
  auth: "e9400000-0000-4000-8000-000000000011",
  app: "e9400000-0000-4000-8000-000000000012",
  email: "admin2.unifydate@hrpartner.vn",
  name: "UnifyDate Admin Two",
};

let seq = 1;
function nextUuid() {
  return `e9410000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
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
async function connect(port, database = "postgres", appName = "hrp_unify_date_test") {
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
async function initAuthStub(client) {
  await client.query(
    "create schema if not exists auth;" +
      " create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
      " create table if not exists auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
  );
}
async function roleRpcOn(client, role, fn, args, casts, { deadlockTimeout = null } = {}) {
  const placeholders = args.map((_, i) => `$${i + 1}::${casts[i]}`).join(", ");
  await client.query("begin");
  try {
    await client.query("set local statement_timeout = '15s'");
    if (deadlockTimeout) {
      await client.query(`set local deadlock_timeout = '${deadlockTimeout}'`);
    }
    await client.query(`set local role ${role}`);
    const { rows } = await client.query(`select public.${fn}(${placeholders}) as res`, args);
    await client.query("commit");
    return rows[0].res;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  }
}

const CREATE_CASTS = [
  "uuid", "uuid", "text", "text", "date", "uuid",
  "uuid", "integer", "uuid", "text", "uuid", "text",
];
const UPDATE_CASTS = [
  "uuid", "uuid", "uuid", "integer", "text", "text",
  "date", "text", "text", "uuid", "text",
];
const LINK_CASTS = [
  "uuid", "uuid", "uuid", "uuid", "integer", "integer",
  "uuid", "text", "uuid", "text",
];
const UPSERT_LEAVE_CASTS = [
  "uuid", "uuid", "uuid", "text", "text", "date", "date",
  "date", "integer", "integer", "text", "text", "text",
];
const CREATE_LEAVE_REQ_CASTS = ["uuid", "uuid", "jsonb", "text", "text", "text"];

describe("HRP Staff Profile — Unify joined_on & work_start_date (PG18)", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let db = null;
  let todayVn = "";
  let currentYear = 2026;
  let deptByKey = {};

  async function seedAdmin(client, actor) {
    await client.query("insert into auth.users(id, email) values ($1::uuid, $2) on conflict do nothing", [
      actor.auth,
      actor.email,
    ]);
    await client.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)
       on conflict (app_user_id) do nothing`,
      [actor.app, actor.auth, actor.name],
    );
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed unify-date test admin'
         from public.authz_user_groups g
        where g.code = 'SYSTEM_ADMIN'
       on conflict do nothing`,
      [actor.app],
    );
  }

  async function seedInternalUser(client, emailPrefix, displayName) {
    const authId = nextUuid();
    const appId = nextUuid();
    const email = `${emailPrefix}@hrpartner.vn`;
    await client.query("insert into auth.users(id, email) values ($1::uuid, $2)", [authId, email]);
    await client.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [appId, authId, displayName],
    );
    return { auth: authId, app: appId, email, name: displayName };
  }

  async function createPersonOn(client, actor, {
    code = null,
    fullName,
    joinedOn = null,
    deptId = null,
    accountRef = null,
    expectedAccountVersion = null,
    recruiterId = null,
    reason = "Unify date test create",
    idempotencyKey = nextUuid(),
  }) {
    const fp = sha256(JSON.stringify({
      op: "CREATE_PERSON", actor: actor.app, code, fullName, joinedOn, deptId, accountRef, expectedAccountVersion, recruiterId, reason,
    }));
    return roleRpcOn(
      client,
      "service_role",
      "org_department_create_person_admin",
      [
        actor.auth, actor.app, code, fullName, joinedOn, deptId,
        accountRef, expectedAccountVersion, recruiterId, reason, idempotencyKey, fp,
      ],
      CREATE_CASTS,
    );
  }

  async function updatePersonOn(client, actor, {
    personId,
    expectedVersion,
    employeeCode,
    fullName,
    joinedOn,
    status = "ACTIVE",
    reason = "Unify date test update",
    idempotencyKey = nextUuid(),
    deadlockTimeout = null,
  }) {
    const fp = sha256(JSON.stringify({
      op: "UPDATE_PERSON", actor: actor.app, personId, expectedVersion, employeeCode, fullName, joinedOn, status, reason,
    }));
    return roleRpcOn(
      client,
      "service_role",
      "org_department_update_person_admin",
      [
        actor.auth, actor.app, personId, expectedVersion, employeeCode, fullName,
        joinedOn, status, reason, idempotencyKey, fp,
      ],
      UPDATE_CASTS,
      { deadlockTimeout },
    );
  }

  async function linkAccountPersonOn(client, actor, {
    targetAppUserId,
    personId,
    expectedAccountVersion,
    expectedPersonVersion,
    confirmedRecruiterId = null,
    reason = "Unify date test link",
    idempotencyKey = nextUuid(),
  }) {
    const fp = sha256(JSON.stringify({
      op: "LINK_ACCOUNT_PERSON", actor: actor.app, targetAppUserId, personId, expectedAccountVersion, expectedPersonVersion, confirmedRecruiterId, reason,
    }));
    return roleRpcOn(
      client,
      "service_role",
      "org_department_link_account_person_admin",
      [
        actor.auth, actor.app, targetAppUserId, personId,
        expectedAccountVersion, expectedPersonVersion, confirmedRecruiterId, reason, idempotencyKey, fp,
      ],
      LINK_CASTS,
    );
  }

  async function upsertLeaveProfileOn(client, actor, {
    targetAppUserId,
    employmentStatus = "OFFICIAL",
    unitKind = null,
    workStartDate,
    officialEffectiveDate = null,
    nextSeniorityDate = null,
    nextSeniorityUnits = 0,
    expectedRowVersion = 0,
    reason = "Unify date test leave upsert",
    idempotencyKey = `lp:${nextUuid()}`,
    deadlockTimeout = null,
  }) {
    const fp = sha256(JSON.stringify({
      op: "UPSERT_LEAVE_PROFILE",
      actor: actor.app,
      targetAppUserId,
      employmentStatus,
      unitKind,
      workStartDate,
      officialEffectiveDate,
      nextSeniorityDate,
      nextSeniorityUnits,
      expectedRowVersion,
      reason,
    }));
    return roleRpcOn(
      client,
      "service_role",
      "leave_management_upsert_employee_profile_admin",
      [
        actor.auth, actor.app, targetAppUserId, employmentStatus, unitKind,
        workStartDate, officialEffectiveDate, nextSeniorityDate, nextSeniorityUnits,
        expectedRowVersion, reason, idempotencyKey, fp,
      ],
      UPSERT_LEAVE_CASTS,
      { deadlockTimeout },
    );
  }

  async function readPairDates(client, personId, appUserId) {
    const { rows: [p] } = await client.query(
      "select joined_on::text as joined_on, version::int as version, employee_code from public.organization_persons where person_id = $1::uuid",
      [personId],
    );
    const { rows: [lp] } = await client.query(
      "select employment_status, work_start_date::text as work_start_date, official_effective_date::text as official_effective_date, row_version::int as row_version from public.leave_employee_profiles where app_user_id = $1::uuid",
      [appUserId],
    );
    return { person: p ?? null, leave: lp ?? null };
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 binaries (initdb/pg_ctl) are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "hrp-unify-date-pg18-"));
    pgData = path.join(tmpDir, "data");
    pgLog = path.join(tmpDir, "postgres.log");
    port = await freePort();

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"]);
    runBin(pgCtl, ["-D", pgData, "-l", pgLog, "-o", `-p ${port} -k "" -c listen_addresses=127.0.0.1`, "start"], {
      ignoreOutput: true,
    });
    started = true;

    db = await connect(port, "postgres", "hrp_unify_setup");
    clients.push(db);
    await db.query("create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;");
    await initAuthStub(db);

    const dbUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    const applyRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "hrpunify", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.ok(applyRes.appliedCount > 0, "all migrations must apply cleanly");

    await seedAdmin(db, OWNER);
    await seedAdmin(db, ADMIN2);

    const { rows: [dRow] } = await db.query("select public.direct_entry_authorization_date()::text as today");
    todayVn = dRow.today;
    currentYear = Number(todayVn.slice(0, 4));

    const { rows: depts } = await db.query("select department_id::text, system_key from public.organization_departments where system_key is not null");
    deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
  });

  after(async () => {
    for (const c of clients) {
      await c.end().catch(() => {});
    }
    if (started && pgCtl) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], { windowsHide: true, stdio: "ignore" });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. Pre-migration upgrade rehearsal: 2-way backfill (only_leave, only_org, mismatch priority, guard, idempotency)", async () => {
    const preMigDir = path.join(tmpDir, "pre-94000-migrations");
    const upMigDir = path.join(tmpDir, "upto-94000-migrations");
    await mkdir(preMigDir, { recursive: true });
    await mkdir(upMigDir, { recursive: true });

    const allSql = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    const preSql = allSql.filter((f) => f < TARGET_MIGRATION);
    const upSql = allSql.filter((f) => f <= TARGET_MIGRATION);
    for (const file of preSql) {
      await copyFile(path.join(MIGRATION_DIR, file), path.join(preMigDir, file));
    }
    for (const file of upSql) {
      await copyFile(path.join(MIGRATION_DIR, file), path.join(upMigDir, file));
    }

    await db.query("create database hrp_unify_rehearsal");
    const up = await connect(port, "hrp_unify_rehearsal", "hrp_unify_rehearsal");
    clients.push(up);
    await initAuthStub(up);

    const upUrl = `postgres://postgres@127.0.0.1:${port}/hrp_unify_rehearsal`;
    const preApply = await runMigrationApply({
      directory: preMigDir,
      loadConfig: async () => ({ databaseUrl: upUrl, projectRef: "hrpunpre", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.equal(preApply.appliedCount, preSql.length);

    async function seedPair({
      prefix,
      code,
      personJoinedOn,
      hasLeave = true,
      leaveStatus = "OFFICIAL",
      leaveWorkStart = null,
      leaveOfficial = null,
      closedLink = false,
    }) {
      const u = await seedInternalUser(up, prefix, `User ${prefix}`);
      const { rows: [p] } = await up.query(
        `insert into public.organization_persons (employee_code, full_name, joined_on, status, version)
         values ($1, $2, $3::date, 'ACTIVE', 1)
         returning person_id::text`,
        [code, u.name, personJoinedOn],
      );
      await up.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, ended_at, source_kind, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', $3::timestamptz, 'ADMIN_MUTATION', 'Seed backfill pair')`,
        [u.app, p.person_id, closedLink ? "2025-06-01T00:00:00Z" : null],
      );
      if (hasLeave) {
        await up.query(
          `insert into public.leave_employee_profiles (app_user_id, employment_status, work_start_date, official_effective_date, row_version)
           values ($1::uuid, $2, $3::date, $4::date, 2)`,
          [u.app, leaveStatus, leaveWorkStart, leaveOfficial],
        );
      }
      return { user: u, personId: p.person_id };
    }

    // (a) only_leave: p.joined_on is null, lp.work_start_date = 2024-02-01
    const onlyLeave = await seedPair({
      prefix: "bf.onlyleave",
      code: "HRP9001",
      personJoinedOn: null,
      leaveStatus: "OFFICIAL",
      leaveWorkStart: "2024-02-01",
      leaveOfficial: "2024-04-01",
    });
    // (b) only_org with UNCONFIGURED lp row (work_start_date = null)
    const onlyOrgWithLp = await seedPair({
      prefix: "bf.onlyorglp",
      code: "HRP9002",
      personJoinedOn: "2024-04-10",
      leaveStatus: "UNCONFIGURED",
      leaveWorkStart: null,
      leaveOfficial: null,
    });
    // (c) only_org where lp.official_effective_date < p.joined_on (constraint forbids syncing lp)
    const onlyOrgBlocked = await seedPair({
      prefix: "bf.onlyorgblk",
      code: "HRP9003",
      personJoinedOn: "2024-08-15",
      leaveStatus: "UNCONFIGURED",
      leaveWorkStart: null,
      leaveOfficial: "2024-05-01",
    });
    // (d) only_org with NO leave_employee_profiles row
    const onlyOrgNoLp = await seedPair({
      prefix: "bf.onlyorgnolp",
      code: "HRP9004",
      personJoinedOn: "2024-09-01",
      hasLeave: false,
    });
    // (e) mismatch: lp.work_start_date (2024-01-15) wins over p.joined_on (2024-06-01)
    const mismatch = await seedPair({
      prefix: "bf.mismatch",
      code: "HRP9005",
      personJoinedOn: "2024-06-01",
      leaveStatus: "OFFICIAL",
      leaveWorkStart: "2024-01-15",
      leaveOfficial: "2024-03-15",
    });
    // (f) both_null
    const bothNull = await seedPair({
      prefix: "bf.bothnull",
      code: "HRP9006",
      personJoinedOn: null,
      leaveStatus: "UNCONFIGURED",
      leaveWorkStart: null,
      leaveOfficial: null,
    });
    // (g) closed link -> must NOT be touched
    const closedPair = await seedPair({
      prefix: "bf.closed",
      code: "HRP9007",
      personJoinedOn: null,
      leaveStatus: "OFFICIAL",
      leaveWorkStart: "2023-11-01",
      leaveOfficial: "2024-01-01",
      closedLink: true,
    });

    // Apply 20261209094000 via official runner (includes $postcheck$)
    const postApply = await runMigrationApply({
      directory: upMigDir,
      loadConfig: async () => ({ databaseUrl: upUrl, projectRef: "hrpunpost", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.equal(postApply.appliedCount, 1, "only 20261209094000 should be applied");

    const rOnlyLeave = await readPairDates(up, onlyLeave.personId, onlyLeave.user.app);
    assert.equal(rOnlyLeave.person.joined_on, "2024-02-01");
    assert.equal(rOnlyLeave.person.version, 2);
    assert.equal(rOnlyLeave.leave.work_start_date, "2024-02-01");
    assert.equal(rOnlyLeave.leave.row_version, 2, "leave row untouched when only org backfilled");

    const rOnlyOrgLp = await readPairDates(up, onlyOrgWithLp.personId, onlyOrgWithLp.user.app);
    assert.equal(rOnlyOrgLp.person.joined_on, "2024-04-10");
    assert.equal(rOnlyOrgLp.person.version, 1, "person row untouched when only leave backfilled");
    assert.equal(rOnlyOrgLp.leave.work_start_date, "2024-04-10");
    assert.equal(rOnlyOrgLp.leave.row_version, 3);

    const rOnlyOrgBlk = await readPairDates(up, onlyOrgBlocked.personId, onlyOrgBlocked.user.app);
    assert.equal(rOnlyOrgBlk.person.joined_on, "2024-08-15");
    assert.equal(rOnlyOrgBlk.leave.work_start_date, null, "must not violate official_effective_date >= work_start_date");
    assert.equal(rOnlyOrgBlk.leave.row_version, 2);

    const rOnlyOrgNoLp = await readPairDates(up, onlyOrgNoLp.personId, onlyOrgNoLp.user.app);
    assert.equal(rOnlyOrgNoLp.person.joined_on, "2024-09-01");
    assert.equal(rOnlyOrgNoLp.leave, null, "must not fabricate a leave_employee_profiles row");

    const rMismatch = await readPairDates(up, mismatch.personId, mismatch.user.app);
    assert.equal(rMismatch.person.joined_on, "2024-01-15", "leave work_start_date takes priority over conflicting org joined_on");
    assert.equal(rMismatch.person.version, 2);
    assert.equal(rMismatch.leave.work_start_date, "2024-01-15");
    assert.equal(rMismatch.leave.row_version, 2);

    const rBothNull = await readPairDates(up, bothNull.personId, bothNull.user.app);
    assert.equal(rBothNull.person.joined_on, null);
    assert.equal(rBothNull.person.version, 1);
    assert.equal(rBothNull.leave.work_start_date, null);
    assert.equal(rBothNull.leave.row_version, 2);

    const rClosed = await readPairDates(up, closedPair.personId, closedPair.user.app);
    assert.equal(rClosed.person.joined_on, null, "closed link must not backfill org joined_on");
    assert.equal(rClosed.person.version, 1);

    // Verify 100% idempotency on DO-block re-run
    const migSql = await readFile(path.join(MIGRATION_DIR, TARGET_MIGRATION), "utf8");
    const doMatch = migSql.match(/do \$backfill_unify_dates\$[\s\S]*?\$backfill_unify_dates\$;/);
    assert.ok(doMatch, "must locate $backfill_unify_dates$ DO block");

    const snap = async () => ({
      persons: (await up.query("select person_id::text, joined_on::text, version from public.organization_persons order by person_id")).rows,
      leave: (await up.query("select app_user_id::text, work_start_date::text, official_effective_date::text, row_version from public.leave_employee_profiles order by app_user_id")).rows,
    });
    const beforeRerun = await snap();
    await up.query(doMatch[0]);
    const afterRerun = await snap();
    assert.deepEqual(afterRerun, beforeRerun, "re-running backfill DO block must be 100% idempotent");
  });

  it("2. Write sync from leave_management_upsert_employee_profile_admin -> updates organization_persons.joined_on", async () => {
    const u = await seedInternalUser(db, "sync.fromleave", "Sync From Leave");
    const created = await createPersonOn(db, OWNER, {
      fullName: u.name,
      joinedOn: null,
      deptId: deptByKey.IT,
      accountRef: u.app,
      expectedAccountVersion: 1,
    });
    const personId = created.person.person_id;
    assert.equal(created.person.joined_on, null);

    // First upsert (PROBATION) -> sets organization_persons.joined_on and bumps person.version
    const up1 = await upsertLeaveProfileOn(db, OWNER, {
      targetAppUserId: u.app,
      employmentStatus: "PROBATION",
      workStartDate: "2025-03-10",
      officialEffectiveDate: null,
      expectedRowVersion: 0,
    });
    assert.equal(up1.profile.row_version, 1);
    const d1 = await readPairDates(db, personId, u.app);
    assert.equal(d1.person.joined_on, "2025-03-10");
    assert.equal(d1.person.version, 2);
    assert.equal(d1.leave.work_start_date, "2025-03-10");

    // Second upsert keeping SAME work_start_date (upgrading to OFFICIAL) -> person.version must NOT bump
    const up2 = await upsertLeaveProfileOn(db, OWNER, {
      targetAppUserId: u.app,
      employmentStatus: "OFFICIAL",
      workStartDate: "2025-03-10",
      officialEffectiveDate: "2025-05-10",
      expectedRowVersion: 1,
    });
    assert.equal(up2.profile.row_version, 2);
    const d2 = await readPairDates(db, personId, u.app);
    assert.equal(d2.person.joined_on, "2025-03-10");
    assert.equal(d2.person.version, 2, "unchanged work_start_date must not bump organization_persons.version");

    // Third upsert changing work_start_date -> updates organization_persons.joined_on + bumps version
    await upsertLeaveProfileOn(db, OWNER, {
      targetAppUserId: u.app,
      employmentStatus: "OFFICIAL",
      workStartDate: "2025-02-01",
      officialEffectiveDate: "2025-05-10",
      expectedRowVersion: 2,
    });
    const d3 = await readPairDates(db, personId, u.app);
    assert.equal(d3.person.joined_on, "2025-02-01");
    assert.equal(d3.person.version, 3);

    // Fourth upsert setting UNCONFIGURED with work_start_date = null -> clears joined_on cleanly
    await upsertLeaveProfileOn(db, OWNER, {
      targetAppUserId: u.app,
      employmentStatus: "UNCONFIGURED",
      workStartDate: null,
      officialEffectiveDate: null,
      expectedRowVersion: 3,
    });
    const d4 = await readPairDates(db, personId, u.app);
    assert.equal(d4.person.joined_on, null);
    assert.equal(d4.person.version, 4);
    assert.equal(d4.leave.work_start_date, null);
  });

  it("3. Write sync from org_department_create_person_admin, org_department_update_person_admin, and org_department_link_account_person_admin", async () => {
    const beforeMidFeb = todayVn < `${currentYear}-02-15`;
    const startOfYear = beforeMidFeb ? `${currentYear - 1}-12-01` : `${currentYear}-01-01`;
    const earlierInYear = beforeMidFeb ? `${currentYear - 1}-12-15` : `${currentYear}-01-05`;
    const midStart = beforeMidFeb ? `${currentYear}-01-01` : `${currentYear}-02-01`;
    const officialDate = beforeMidFeb ? `${currentYear}-01-01` : `${currentYear}-02-15`;
    const afterOfficial = beforeMidFeb ? `${currentYear}-01-02` : `${currentYear}-02-20`;

    // --- 3A. org_department_create_person_admin ---
    // (i) p_joined_on is null, account already has leave work_start_date -> inherits work_start_date
    const uCreateInherit = await seedInternalUser(db, "org.create.inherit", "Create Inherit User");
    await upsertLeaveProfileOn(db, OWNER, {
      targetAppUserId: uCreateInherit.app,
      employmentStatus: "OFFICIAL",
      workStartDate: `${currentYear - 1}-06-15`,
      officialEffectiveDate: `${currentYear - 1}-08-15`,
      expectedRowVersion: 0,
    });
    const pInherit = await createPersonOn(db, OWNER, {
      fullName: uCreateInherit.name,
      joinedOn: null,
      deptId: deptByKey.MARKETING,
      accountRef: uCreateInherit.app,
      expectedAccountVersion: 1,
    });
    assert.equal(pInherit.person.joined_on, `${currentYear - 1}-06-15`);
    const dInherit = await readPairDates(db, pInherit.person.person_id, uCreateInherit.app);
    assert.equal(dInherit.person.joined_on, `${currentYear - 1}-06-15`);
    assert.equal(dInherit.leave.work_start_date, `${currentYear - 1}-06-15`);

    // (ii) p_joined_on > lp.official_effective_date -> fail-closed PT400 / ORG_VALIDATION_ERROR
    const uCreateInvalid = await seedInternalUser(db, "org.create.invalid", "Create Invalid Date");
    await upsertLeaveProfileOn(db, OWNER, {
      targetAppUserId: uCreateInvalid.app,
      employmentStatus: "OFFICIAL",
      workStartDate: midStart,
      officialEffectiveDate: officialDate,
      expectedRowVersion: 0,
    });
    const { rows: [seqBeforeInvalid] } = await db.query(
      "select last_value::bigint as lv, is_called from public.organization_persons_employee_code_seq",
    );
    await assert.rejects(
      () => createPersonOn(db, OWNER, {
        fullName: uCreateInvalid.name,
        joinedOn: afterOfficial,
        deptId: deptByKey.IT,
        accountRef: uCreateInvalid.app,
        expectedAccountVersion: 1,
      }),
      (err) => err?.code === "PT400" && /ORG_VALIDATION_ERROR/.test(String(err?.message)),
      "create_person with joined_on > official_effective_date must fail closed with PT400 / ORG_VALIDATION_ERROR",
    );
    const { rows: [seqAfterInvalid] } = await db.query(
      "select last_value::bigint as lv, is_called from public.organization_persons_employee_code_seq",
    );
    assert.deepEqual(seqAfterInvalid, seqBeforeInvalid, "rejected create_person must not advance auto-code sequence");

    // (iii) valid p_joined_on earlier than lp.work_start_date -> updates lp.work_start_date + syncs accruals
    const pCreateSync = await createPersonOn(db, OWNER, {
      fullName: uCreateInvalid.name,
      joinedOn: earlierInYear,
      deptId: deptByKey.IT,
      accountRef: uCreateInvalid.app,
      expectedAccountVersion: 1,
    });
    assert.equal(pCreateSync.person.joined_on, earlierInYear);
    const dCreateSync = await readPairDates(db, pCreateSync.person.person_id, uCreateInvalid.app);
    assert.equal(dCreateSync.leave.work_start_date, earlierInYear);
    assert.equal(dCreateSync.leave.row_version, 2);
    const { rows: [createJanLot] } = await db.query(
      `select count(*)::int as cnt
         from public.leave_lots
        where app_user_id = $1::uuid and leave_year = $2::int and accrual_month = 1`,
      [uCreateInvalid.app, currentYear],
    );
    assert.equal(createJanLot.cnt, 1, "sync_employee_accruals must materialize month-1 lot after create_person moved work_start_date into January");

    // --- 3B. org_department_update_person_admin ---
    const uUpd = await seedInternalUser(db, "org.upd.sync", "Org Update Sync User");
    const pUpdRes = await createPersonOn(db, OWNER, {
      fullName: uUpd.name,
      joinedOn: midStart,
      deptId: deptByKey.ACCOUNTING,
      accountRef: uUpd.app,
      expectedAccountVersion: 1,
    });
    const updPersonId = pUpdRes.person.person_id;
    const updCode = pUpdRes.person.employee_code;
    await upsertLeaveProfileOn(db, OWNER, {
      targetAppUserId: uUpd.app,
      employmentStatus: "OFFICIAL",
      workStartDate: midStart,
      officialEffectiveDate: officialDate,
      expectedRowVersion: 0,
    });

    // Fail-closed: clearing joined_on to null while OFFICIAL -> PT400 / ORG_VALIDATION_ERROR
    await assert.rejects(
      () => updatePersonOn(db, OWNER, {
        personId: updPersonId,
        expectedVersion: 1,
        employeeCode: updCode,
        fullName: uUpd.name,
        joinedOn: null,
      }),
      (err) => err?.code === "PT400" && /ORG_VALIDATION_ERROR/.test(String(err?.message)),
      "clearing joined_on to null for OFFICIAL leave profile must fail closed PT400",
    );

    // Fail-closed: moving joined_on past official_effective_date -> PT400 / ORG_VALIDATION_ERROR
    await assert.rejects(
      () => updatePersonOn(db, OWNER, {
        personId: updPersonId,
        expectedVersion: 1,
        employeeCode: updCode,
        fullName: uUpd.name,
        joinedOn: afterOfficial,
      }),
      (err) => err?.code === "PT400" && /ORG_VALIDATION_ERROR/.test(String(err?.message)),
      "setting joined_on > official_effective_date must fail closed PT400",
    );

    // Valid update moving joined_on to Jan 1 -> updates lp.work_start_date, bumps row_version, syncs month-1 accrual lot
    await updatePersonOn(db, OWNER, {
      personId: updPersonId,
      expectedVersion: 1,
      employeeCode: updCode,
      fullName: uUpd.name,
      joinedOn: startOfYear,
    });
    const dUpdAfter = await readPairDates(db, updPersonId, uUpd.app);
    assert.equal(dUpdAfter.person.joined_on, startOfYear);
    assert.equal(dUpdAfter.leave.work_start_date, startOfYear);
    assert.equal(dUpdAfter.leave.row_version, 2);
    const { rows: [updJanLot] } = await db.query(
      `select count(*)::int as cnt
         from public.leave_lots
        where app_user_id = $1::uuid and leave_year = $2::int and accrual_month = 1`,
      [uUpd.app, currentYear],
    );
    assert.equal(updJanLot.cnt, 1, "update_person moving joined_on into January must sync month-1 accrual lot");

    // Fail-closed: clearing joined_on to null while PROBATION -> PT400 / ORG_VALIDATION_ERROR
    const uProb = await seedInternalUser(db, "org.upd.prob", "Org Update Probation");
    const pProbRes = await createPersonOn(db, OWNER, {
      fullName: uProb.name,
      joinedOn: "2025-07-01",
      deptId: deptByKey.IT,
      accountRef: uProb.app,
      expectedAccountVersion: 1,
    });
    await upsertLeaveProfileOn(db, OWNER, {
      targetAppUserId: uProb.app,
      employmentStatus: "PROBATION",
      workStartDate: "2025-07-01",
      officialEffectiveDate: null,
      expectedRowVersion: 0,
    });
    await assert.rejects(
      () => updatePersonOn(db, OWNER, {
        personId: pProbRes.person.person_id,
        expectedVersion: 1,
        employeeCode: pProbRes.person.employee_code,
        fullName: uProb.name,
        joinedOn: null,
      }),
      (err) => err?.code === "PT400" && /ORG_VALIDATION_ERROR/.test(String(err?.message)),
      "clearing joined_on to null for PROBATION leave profile must fail closed PT400",
    );

    // Allowed: clearing joined_on to null when UNCONFIGURED -> syncs lp.work_start_date = null
    await upsertLeaveProfileOn(db, OWNER, {
      targetAppUserId: uProb.app,
      employmentStatus: "UNCONFIGURED",
      workStartDate: "2025-07-01",
      officialEffectiveDate: null,
      expectedRowVersion: 1,
    });
    await updatePersonOn(db, OWNER, {
      personId: pProbRes.person.person_id,
      expectedVersion: 1,
      employeeCode: pProbRes.person.employee_code,
      fullName: uProb.name,
      joinedOn: null,
    });
    const dUnconfCleared = await readPairDates(db, pProbRes.person.person_id, uProb.app);
    assert.equal(dUnconfCleared.person.joined_on, null);
    assert.equal(dUnconfCleared.leave.work_start_date, null);

    // --- 3C. org_department_link_account_person_admin ---
    // (i) person.joined_on = null, account has leave work_start_date -> fills person.joined_on
    const uLinkA = await seedInternalUser(db, "org.link.a", "Link Leave Wins");
    await upsertLeaveProfileOn(db, OWNER, {
      targetAppUserId: uLinkA.app,
      employmentStatus: "OFFICIAL",
      workStartDate: "2024-02-15",
      officialEffectiveDate: "2024-04-15",
      expectedRowVersion: 0,
    });
    const pLinkA = await createPersonOn(db, OWNER, {
      fullName: uLinkA.name,
      joinedOn: null,
      deptId: deptByKey.IT,
    });
    await linkAccountPersonOn(db, OWNER, {
      targetAppUserId: uLinkA.app,
      personId: pLinkA.person.person_id,
      expectedAccountVersion: 1,
      expectedPersonVersion: 1,
    });
    const dLinkA = await readPairDates(db, pLinkA.person.person_id, uLinkA.app);
    assert.equal(dLinkA.person.joined_on, "2024-02-15");
    assert.equal(dLinkA.leave.work_start_date, "2024-02-15");

    // (ii) person.joined_on = '2024-04-20', account has UNCONFIGURED leave row with work_start_date = null -> fills lp.work_start_date
    const uLinkB = await seedInternalUser(db, "org.link.b", "Link Org Fills Leave");
    await upsertLeaveProfileOn(db, OWNER, {
      targetAppUserId: uLinkB.app,
      employmentStatus: "UNCONFIGURED",
      workStartDate: null,
      officialEffectiveDate: null,
      expectedRowVersion: 0,
    });
    const pLinkB = await createPersonOn(db, OWNER, {
      fullName: uLinkB.name,
      joinedOn: "2024-04-20",
      deptId: deptByKey.MARKETING,
    });
    await linkAccountPersonOn(db, OWNER, {
      targetAppUserId: uLinkB.app,
      personId: pLinkB.person.person_id,
      expectedAccountVersion: 1,
      expectedPersonVersion: 1,
    });
    const dLinkB = await readPairDates(db, pLinkB.person.person_id, uLinkB.app);
    assert.equal(dLinkB.person.joined_on, "2024-04-20");
    assert.equal(dLinkB.leave.work_start_date, "2024-04-20");
    assert.equal(dLinkB.leave.row_version, 2);

    // (iii) both exist and differ -> lp.work_start_date takes priority immediately on link
    const uLinkC = await seedInternalUser(db, "org.link.c", "Link Conflict Priority");
    await upsertLeaveProfileOn(db, OWNER, {
      targetAppUserId: uLinkC.app,
      employmentStatus: "OFFICIAL",
      workStartDate: "2024-01-05",
      officialEffectiveDate: "2024-03-05",
      expectedRowVersion: 0,
    });
    const pLinkC = await createPersonOn(db, OWNER, {
      fullName: uLinkC.name,
      joinedOn: "2024-07-01",
      deptId: deptByKey.ACCOUNTING,
    });
    await linkAccountPersonOn(db, OWNER, {
      targetAppUserId: uLinkC.app,
      personId: pLinkC.person.person_id,
      expectedAccountVersion: 1,
      expectedPersonVersion: 1,
    });
    const dLinkC = await readPairDates(db, pLinkC.person.person_id, uLinkC.app);
    assert.equal(dLinkC.person.joined_on, "2024-01-05");
    assert.equal(dLinkC.leave.work_start_date, "2024-01-05");
  });

  it("4. Real PG18 concurrency loop: paired org_department_update_person_admin + leave_management_upsert_employee_profile_admin (+ leave_management_create_request) has 0 deadlocks (40P01) and consistent synced dates", async () => {
    const uRace = await seedInternalUser(db, "conc.unify.race", "Concurrency Race Staff");
    const pRace = await createPersonOn(db, OWNER, {
      fullName: uRace.name,
      joinedOn: "2024-01-10",
      deptId: deptByKey.IT,
      accountRef: uRace.app,
      expectedAccountVersion: 1,
    });
    const personId = pRace.person.person_id;
    const empCode = pRace.person.employee_code;
    await upsertLeaveProfileOn(db, OWNER, {
      targetAppUserId: uRace.app,
      employmentStatus: "OFFICIAL",
      workStartDate: "2024-01-10",
      officialEffectiveDate: "2025-12-31",
      expectedRowVersion: 0,
    });

    const wOrg = await connect(port, "postgres", "unify_race_org");
    const wLeave = await connect(port, "postgres", "unify_race_leave");
    const wReq = await connect(port, "postgres", "unify_race_req");
    clients.push(wOrg, wLeave, wReq);

    let orgWins = 0;
    let leaveWins = 0;
    const rounds = 12;

    for (let i = 1; i <= rounds; i += 1) {
      const snap = await readPairDates(db, personId, uRace.app);
      const dayOrg = String(1 + (i % 20)).padStart(2, "0");
      const dayLeave = String(1 + ((i + 7) % 20)).padStart(2, "0");
      const orgDate = `2024-03-${dayOrg}`;
      const leaveDate = `2024-04-${dayLeave}`;

      const ops = [
        updatePersonOn(wOrg, OWNER, {
          personId,
          expectedVersion: snap.person.version,
          employeeCode: empCode,
          fullName: uRace.name,
          joinedOn: orgDate,
          reason: `Concurrent org round ${i}`,
          deadlockTimeout: "100ms",
        }).then(() => ({ winner: "org", date: orgDate })),
        upsertLeaveProfileOn(wLeave, ADMIN2, {
          targetAppUserId: uRace.app,
          employmentStatus: "OFFICIAL",
          workStartDate: leaveDate,
          officialEffectiveDate: "2025-12-31",
          expectedRowVersion: snap.leave.row_version,
          reason: `Concurrent leave round ${i}`,
          deadlockTimeout: "100ms",
        }).then(() => ({ winner: "leave", date: leaveDate })),
      ];

      // Alternate dispatch order across rounds to exercise both lock arrival timings
      const settled = await Promise.allSettled(i % 2 === 0 ? ops : [ops[1], ops[0]]);
      let roundSuccess = 0;
      for (const item of settled) {
        if (item.status === "fulfilled") {
          roundSuccess += 1;
          if (item.value.winner === "org") orgWins += 1;
          if (item.value.winner === "leave") leaveWins += 1;
        } else {
          assert.notEqual(item.reason?.code, "40P01", `Round ${i}: deadlock 40P01 must never occur`);
          assert.equal(
            item.reason?.code,
            "PT409",
            `Round ${i}: losing concurrent writer must fail with PT409, got ${item.reason?.code} ${item.reason?.message}`,
          );
        }
      }
      assert.equal(roundSuccess, 1, `Round ${i}: exactly 1 concurrent writer must win under OCC`);

      const afterSnap = await readPairDates(db, personId, uRace.app);
      assert.equal(
        afterSnap.person.joined_on,
        afterSnap.leave.work_start_date,
        `Round ${i}: organization_persons.joined_on and leave_employee_profiles.work_start_date must stay identical`,
      );
      assert.ok(
        afterSnap.person.joined_on === orgDate || afterSnap.person.joined_on === leaveDate,
        `Round ${i}: final date must match the winning writer`,
      );
    }

    assert.ok(orgWins + leaveWins === rounds, "every round must have a clean winner");

    // Also verify 0 deadlocks when org_department_update_person_admin races leave_management_create_request
    // (full write path including leave_requests + leave_request_days)
    const snapReq = await readPairDates(db, personId, uRace.app);
    const futureLeaveDate = `${currentYear}-12-20`;
    const reqDaysPayload = JSON.stringify({
      days: [{ leave_date: futureLeaveDate, session_code: "FULL", leave_type: "UNPAID" }],
    });
    const reqResults = await Promise.allSettled([
      updatePersonOn(wOrg, OWNER, {
        personId,
        expectedVersion: snapReq.person.version,
        employeeCode: empCode,
        fullName: uRace.name,
        joinedOn: "2024-02-14",
        reason: "Race against leave_management_create_request",
        deadlockTimeout: "100ms",
      }),
      roleRpcOn(
        wReq,
        "service_role",
        "leave_management_create_request",
        [
          uRace.auth,
          uRace.app,
          reqDaysPayload,
          "Race create leave request",
          `req:${nextUuid()}`,
          sha256(`req-race:${futureLeaveDate}`),
        ],
        CREATE_LEAVE_REQ_CASTS,
        { deadlockTimeout: "100ms" },
      ),
    ]);
    for (const [idx, r] of reqResults.entries()) {
      assert.equal(
        r.status,
        "fulfilled",
        `org_update vs leave_create_request op[${idx}] must succeed with 0 deadlocks and 0 validation errors: ${r.status === "rejected" ? `${r.reason?.code} ${r.reason?.message}` : ""}`,
      );
    }
    const { rows: [createdReqRow] } = await db.query(
      `select count(*)::int as cnt
         from public.leave_requests r
         join public.leave_request_days d on d.request_id = r.request_id
        where r.app_user_id = $1::uuid and d.leave_date = $2::date and d.is_active = true`,
      [uRace.app, futureLeaveDate],
    );
    assert.equal(createdReqRow.cnt, 1, "leave_management_create_request must commit full leave_requests + leave_request_days rows");
    const afterReqRace = await readPairDates(db, personId, uRace.app);
    assert.equal(afterReqRace.person.joined_on, "2024-02-14");
    assert.equal(afterReqRace.leave.work_start_date, "2024-02-14");
  });

  it("5. Unified read RPCs (hrp_profile_get_me / hrp_profile_get_detail_admin): STABLE read-only, unified joined_on, no leave_work_start_date in missing_fields", async () => {
    const snapLeaveTables = async () => {
      const { rows: [s] } = await db.query(
        `select (select count(*)::int from public.leave_lots) as lots,
                (select count(*)::int from public.leave_ledger_entries) as ledger,
                (select count(*)::int from public.leave_request_lot_allocations) as allocs`,
      );
      return s;
    };

    // (a) LINKED person with unified date set, official date missing
    const uRead1 = await seedInternalUser(db, "read.unified.one", "Read Unified One");
    const pRead1 = await createPersonOn(db, OWNER, {
      fullName: uRead1.name,
      joinedOn: "2025-04-01",
      deptId: deptByKey.IT,
      accountRef: uRead1.app,
      expectedAccountVersion: 1,
    });
    const beforeSnap = await snapLeaveTables();

    const me1 = await roleRpcOn(
      db,
      "service_role",
      "hrp_profile_get_me",
      [uRead1.auth, uRead1.app, null, null, null],
      ["uuid", "uuid", "date", "date", "date"],
    );
    const det1 = await roleRpcOn(
      db,
      "service_role",
      "hrp_profile_get_detail_admin",
      [OWNER.auth, OWNER.app, pRead1.person.person_id, null, null, null],
      ["uuid", "uuid", "uuid", "date", "date", "date"],
    );

    assert.deepEqual(await snapLeaveTables(), beforeSnap, "unified read RPCs must stay strictly read-only");
    for (const res of [me1, det1]) {
      assert.equal(res.person.joined_on, "2025-04-01");
      assert.equal(res.employment_dates.joined_on, "2025-04-01");
      assert.equal(res.employment_dates.org_joined_on, "2025-04-01");
      assert.equal(res.employment_dates.leave_work_start_date, "2025-04-01");
      assert.equal(res.employment_dates.date_sync_status, "MATCH");
      assert.equal(res.person.missing_fields.includes("leave_work_start_date"), false);
      assert.equal(res.person.missing_fields.includes("joined_on"), false);
      assert.equal(res.person.missing_fields.includes("leave_official_effective_date"), true);
    }

    // (b) LINKED person with NULL unified date -> emits 'joined_on', NEVER 'leave_work_start_date'
    const uRead2 = await seedInternalUser(db, "read.unified.null", "Read Unified Null");
    const pRead2 = await createPersonOn(db, OWNER, {
      fullName: uRead2.name,
      joinedOn: null,
      deptId: deptByKey.MARKETING,
      accountRef: uRead2.app,
      expectedAccountVersion: 1,
    });
    const me2 = await roleRpcOn(
      db,
      "service_role",
      "hrp_profile_get_me",
      [uRead2.auth, uRead2.app, null, null, null],
      ["uuid", "uuid", "date", "date", "date"],
    );
    assert.equal(me2.person.person_id, pRead2.person.person_id);
    assert.equal(me2.person.joined_on, null);
    assert.equal(me2.employment_dates.joined_on, null);
    assert.equal(me2.employment_dates.org_joined_on, null);
    assert.equal(me2.employment_dates.leave_work_start_date, null);
    assert.equal(me2.employment_dates.date_sync_status, "BOTH_MISSING");
    assert.equal(me2.person.missing_fields.includes("leave_work_start_date"), false);
    assert.equal(me2.person.missing_fields.includes("joined_on"), true);
    assert.equal(me2.person.missing_fields.includes("leave_official_effective_date"), true);

    // (c) UNLINKED_ACCOUNT with leave work_start_date -> unified employment_dates.joined_on returns leave date & MATCH
    const uUnlinked = await seedInternalUser(db, "read.unlinked.lp", "Read Unlinked Leave");
    await upsertLeaveProfileOn(db, OWNER, {
      targetAppUserId: uUnlinked.app,
      employmentStatus: "OFFICIAL",
      workStartDate: "2024-08-01",
      officialEffectiveDate: "2024-10-01",
      expectedRowVersion: 0,
    });
    const meUnlinked = await roleRpcOn(
      db,
      "service_role",
      "hrp_profile_get_me",
      [uUnlinked.auth, uUnlinked.app, null, null, null],
      ["uuid", "uuid", "date", "date", "date"],
    );
    assert.equal(meUnlinked.profile_state, "UNLINKED_ACCOUNT");
    assert.equal(meUnlinked.employment_dates.joined_on, "2024-08-01");
    assert.equal(meUnlinked.employment_dates.org_joined_on, "2024-08-01");
    assert.equal(meUnlinked.employment_dates.leave_work_start_date, "2024-08-01");
    assert.equal(meUnlinked.employment_dates.leave_official_effective_date, "2024-10-01");
    assert.equal(meUnlinked.employment_dates.date_sync_status, "MATCH");
  });
});
