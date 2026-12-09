/**
 * HRP Staff Profile — Auto Employee Code (`HRP0001`..`HRP10000`+), Bulk
 * Normalization & Idempotent Auto Backfill Suite (Real PostgreSQL 18).
 *
 * Pure ESM (`node --test`). Covers:
 *   1. Auto-code runtime allocation (`HRP0001`, `HRP0002`...), idempotency
 *      replay & conflict WITHOUT advancing the sequence, 4->5 digit rollover
 *      (`HRP9999 -> HRP10000`) & collision skipping, explicit code validation
 *      (duplicates, synthetic `hrp-YYYY-NNNNNN`, invalid chars), and real
 *      concurrent `org_department_create_person_admin` calls with blank/NULL
 *      `p_employee_code`.
 *   2. Pre-migration upgrade rehearsal:
 *      - 2.A Bulk normalization of non-compliant codes (`lanbt.td`, `hrp0001`
 *        case-collision, `12312313223`, `landt.kt`) preserving compliant
 *        `^HRP[0-9]{4,}$` codes and leaving `auth.users.email` &
 *        `direct_entry_app_users` untouched.
 *      - 2.B Auto backfill of unlinked internal accounts (`ACTIVE` for enabled,
 *        `INACTIVE` + deactivate metadata for disabled), skipping `ngattt` &
 *        `Admin` (case-insensitive) while NOT skipping real admins/execs,
 *        skipping Partner (Vendor/CTV) & Worker Portal accounts, safe HRP
 *        recruiter binding (skipping vendor/already-bound/duplicate recruiters),
 *        `RECRUITMENT` dept assignment on blocking team assignment, preserving
 *        `leave_employee_profiles` dates, and 100% idempotency on DO-block re-run.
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
const TARGET_MIGRATION = "20261209093000_hrp_staff_profile_auto_employee_code_and_backfill.sql";

const OWNER = {
  auth: "d9300000-0000-4000-8000-000000000001",
  app: "d9300000-0000-4000-8000-000000000002",
  email: "owner.autocode@hrpartner.vn",
  name: "AutoCode Owner",
};
const ADMIN2 = {
  auth: "d9300000-0000-4000-8000-000000000011",
  app: "d9300000-0000-4000-8000-000000000012",
  email: "admin2.autocode@hrpartner.vn",
  name: "AutoCode Admin Two",
};

let seq = 1;
function nextUuid() {
  return `d9310000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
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
async function connect(port, database = "postgres", appName = "hrp_autocode_test") {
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
async function roleRpcOn(client, role, fn, args, casts) {
  const placeholders = args.map((_, i) => `$${i + 1}::${casts[i]}`).join(", ");
  await client.query("begin");
  try {
    await client.query("set local statement_timeout = '15s'");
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

describe("HRP Auto Employee Code & Idempotent Backfill (PG18)", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let db = null;

  async function createPersonOn(client, actor, {
    code = null,
    fullName,
    joinedOn = null,
    deptId = null,
    accountRef = null,
    expectedAccountVersion = null,
    recruiterId = null,
    reason = "Auto-code test",
    idempotencyKey = nextUuid(),
    fingerprint = null,
  }) {
    const fp = fingerprint ?? sha256(JSON.stringify({
      actor: actor.app, code, fullName, joinedOn, deptId, accountRef, expectedAccountVersion, recruiterId, reason,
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

  async function readSeqState(client) {
    const { rows: [row] } = await client.query(
      "select last_value::bigint as last_value, is_called from public.organization_persons_employee_code_seq",
    );
    return { lastValue: Number(row.last_value), isCalled: Boolean(row.is_called) };
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb and pg_ctl binaries are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "hrp-autocode-db-"));
    pgData = path.join(tmpDir, "data");
    pgLog = path.join(tmpDir, "pg.log");

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"], {
      ignoreOutput: true,
    });
    port = await freePort();
    runBin(
      pgCtl,
      [
        "-D", pgData, "-l", pgLog,
        "-o", `-F -h 127.0.0.1 -p ${port} ${process.platform === "win32" ? "" : '-k "" '}-c deadlock_timeout=100ms -c log_min_messages=warning`,
        "-w", "start",
      ],
      { ignoreOutput: true },
    );
    started = true;

    db = await connect(port, "postgres", "hrp_autocode_main");
    clients.push(db);
    await db.query("create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;");
    await initAuthStub(db);

    const dbUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "hrpauto", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });

    // Seed two SYSTEM_ADMIN actors (for sequential + parallel concurrency tests)
    for (const actor of [OWNER, ADMIN2]) {
      await db.query("insert into auth.users(id, email) values ($1::uuid, $2)", [actor.auth, actor.email]);
      await db.query(
        `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
         values ($1::uuid, $2::uuid, $3, true, true, 1)`,
        [actor.app, actor.auth, actor.name],
      );
      await db.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
         select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed test admin'
           from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
        [actor.app],
      );
    }
  });

  after(async () => {
    for (const c of clients) {
      await c.end().catch(() => {});
    }
    if (started && pgCtl) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "fast", "-w", "stop"], {
        encoding: "utf8", windowsHide: true, stdio: "ignore",
      });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. Auto-code sequence, idempotency replay/conflict without advancing sequence, rollover HRP9999->HRP10000, explicit checks & concurrency", async () => {
    // 1a. Strict ACL & SECURITY DEFINER catalog checks
    const { rows: [acl] } = await db.query(`
      select
        pg_catalog.has_sequence_privilege('public', 'public.organization_persons_employee_code_seq', 'USAGE, SELECT, UPDATE') as seq_pub,
        pg_catalog.has_sequence_privilege('anon', 'public.organization_persons_employee_code_seq', 'USAGE, SELECT, UPDATE') as seq_anon,
        pg_catalog.has_sequence_privilege('authenticated', 'public.organization_persons_employee_code_seq', 'USAGE, SELECT, UPDATE') as seq_auth,
        pg_catalog.has_sequence_privilege('service_role', 'public.organization_persons_employee_code_seq', 'USAGE, SELECT, UPDATE') as seq_svc,
        pg_catalog.has_function_privilege('public', 'public.org_department__internal_allocate_employee_code()', 'EXECUTE') as fn_pub,
        pg_catalog.has_function_privilege('anon', 'public.org_department__internal_allocate_employee_code()', 'EXECUTE') as fn_anon,
        pg_catalog.has_function_privilege('authenticated', 'public.org_department__internal_allocate_employee_code()', 'EXECUTE') as fn_auth,
        pg_catalog.has_function_privilege('service_role', 'public.org_department__internal_allocate_employee_code()', 'EXECUTE') as fn_svc
    `);
    assert.deepEqual(acl, {
      seq_pub: false, seq_anon: false, seq_auth: false, seq_svc: false,
      fn_pub: false, fn_anon: false, fn_auth: false, fn_svc: false,
    });

    // 1b. Sequential auto-allocation for NULL, empty string, and whitespace
    const key1 = nextUuid();
    const fp1 = sha256("auto-1");
    const r1 = await createPersonOn(db, OWNER, { code: null, fullName: "Nhân Viên Một", idempotencyKey: key1, fingerprint: fp1 });
    assert.equal(r1.replayed, false);
    assert.equal(r1.person.employee_code, "HRP0001");

    const r2 = await createPersonOn(db, OWNER, { code: "", fullName: "Nhân Viên Hai" });
    assert.equal(r2.person.employee_code, "HRP0002");

    const r3 = await createPersonOn(db, OWNER, { code: "   ", fullName: "Nhân Viên Ba" });
    assert.equal(r3.person.employee_code, "HRP0003");
    assert.deepEqual(await readSeqState(db), { lastValue: 3, isCalled: true });

    // 1c. Idempotent replay returns exact stored HRP0001 WITHOUT advancing sequence
    const replayNull = await createPersonOn(db, OWNER, {
      code: null, fullName: "Nhân Viên Một", idempotencyKey: key1, fingerprint: fp1,
    });
    assert.equal(replayNull.replayed, true);
    assert.equal(replayNull.person.person_id, r1.person.person_id);
    assert.equal(replayNull.person.employee_code, "HRP0001");
    assert.deepEqual(await readSeqState(db), { lastValue: 3, isCalled: true });

    const replayBlank = await createPersonOn(db, OWNER, {
      code: "  ", fullName: "Nhân Viên Một", idempotencyKey: key1, fingerprint: fp1,
    });
    assert.equal(replayBlank.replayed, true);
    assert.equal(replayBlank.person.employee_code, "HRP0001");
    assert.deepEqual(await readSeqState(db), { lastValue: 3, isCalled: true });

    // 1d. Conflicting fingerprint, conflicting payload (even with same fp), or explicit code -> IDEMPOTENCY_CONFLICT WITHOUT advancing sequence
    await assert.rejects(
      createPersonOn(db, OWNER, {
        code: null, fullName: "Nhân Viên Một", idempotencyKey: key1, fingerprint: sha256("different-fp"),
      }),
      (err) => err?.code === "23505" && /IDEMPOTENCY_CONFLICT/.test(err.message),
    );
    await assert.rejects(
      createPersonOn(db, OWNER, {
        code: null, fullName: "Tên Khác Trùng Key", idempotencyKey: key1, fingerprint: fp1,
      }),
      (err) => err?.code === "23505" && /IDEMPOTENCY_CONFLICT/.test(err.message),
    );
    await assert.rejects(
      createPersonOn(db, OWNER, {
        code: "EXP-CONFLICT", fullName: "Nhân Viên Một", idempotencyKey: key1, fingerprint: fp1,
      }),
      (err) => err?.code === "23505" && /IDEMPOTENCY_CONFLICT/.test(err.message),
    );
    assert.deepEqual(await readSeqState(db), { lastValue: 3, isCalled: true });

    // Next fresh call gets HRP0004 (proving zero sequence gap)
    const r4 = await createPersonOn(db, OWNER, { code: null, fullName: "Nhân Viên Bốn" });
    assert.equal(r4.person.employee_code, "HRP0004");

    // 1e. Explicit employee_code still works & rejects duplicates / synthetic / malformed
    const explicit = await createPersonOn(db, OWNER, { code: "CUSTOM-01", fullName: "Nhân Viên Mã Tay" });
    assert.equal(explicit.person.employee_code, "CUSTOM-01");

    await assert.rejects(
      createPersonOn(db, OWNER, { code: "custom-01", fullName: "Trùng Mã Tay" }),
      (err) => err?.code === "PT409" && /DUPLICATE_CODE/.test(err.message),
    );
    await assert.rejects(
      createPersonOn(db, OWNER, { code: "hrp0001", fullName: "Trùng Mã Auto" }),
      (err) => err?.code === "PT409" && /DUPLICATE_CODE/.test(err.message),
    );
    await assert.rejects(
      createPersonOn(db, OWNER, { code: "hrp-2026-000123", fullName: "Mã Công Nhân" }),
      (err) => err?.code === "22023" && /ORG_VALIDATION_ERROR/.test(err.message),
    );
    await assert.rejects(
      createPersonOn(db, OWNER, { code: "A", fullName: "Mã Quá Ngắn" }),
      (err) => err?.code === "22023" && /ORG_VALIDATION_ERROR/.test(err.message),
    );

    // 1f. Rollover HRP9999 -> HRP10000 and collision skipping against existing codes
    await createPersonOn(db, OWNER, { code: "HRP9999", fullName: "Đặt Trước 9999" });
    await createPersonOn(db, OWNER, { code: "hrp10001", fullName: "Đặt Trước 10001 Thường" });
    await db.query("select pg_catalog.setval('public.organization_persons_employee_code_seq', 9997, true)");

    const rollCodes = [];
    for (let i = 0; i < 4; i += 1) {
      const created = await createPersonOn(db, OWNER, { code: null, fullName: `Rollover ${i}` });
      rollCodes.push(created.person.employee_code);
    }
    assert.deepEqual(rollCodes, ["HRP9998", "HRP10000", "HRP10002", "HRP10003"]);

    // 1g. Real concurrent auto-code calls across 6 connections (both distinct & same admin actors)
    const workers = await Promise.all(
      Array.from({ length: 6 }, (_, idx) => connect(port, "postgres", `hrp_auto_race_${idx}`)),
    );
    clients.push(...workers);
    const raceCodes = await Promise.all(
      workers.map((conn, idx) =>
        createPersonOn(conn, idx % 2 === 0 ? OWNER : ADMIN2, {
          code: idx % 3 === 0 ? null : idx % 3 === 1 ? "" : "  ",
          fullName: `Concurrent Auto ${idx}`,
        }).then((res) => res.person.employee_code),
      ),
    );
    assert.equal(raceCodes.length, 6);
    assert.equal(new Set(raceCodes).size, 6, `all concurrent auto-codes must be unique: ${raceCodes.join(",")}`);
    for (const code of raceCodes) {
      assert.match(code, /^HRP[0-9]{4,}$/);
    }
  });

  it("2. Pre-migration upgrade rehearsal: bulk normalization (2.A), auto backfill (2.B), and 100% idempotent DO-block re-run", async () => {
    // Prepare pre-migration directory excluding 20261209093000
    const preMigDir = path.join(tmpDir, "pre-93000-migrations");
    await mkdir(preMigDir, { recursive: true });
    const allSql = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    const preSql = allSql.filter((f) => f < TARGET_MIGRATION);
    for (const file of preSql) {
      await copyFile(path.join(MIGRATION_DIR, file), path.join(preMigDir, file));
    }

    await db.query("create database hrp_upgrade_rehearsal");
    const up = await connect(port, "hrp_upgrade_rehearsal", "hrp_upgrade_setup");
    clients.push(up);
    await initAuthStub(up);

    const upUrl = `postgres://postgres@127.0.0.1:${port}/hrp_upgrade_rehearsal`;
    const preApply = await runMigrationApply({
      directory: preMigDir,
      loadConfig: async () => ({ databaseUrl: upUrl, projectRef: "hrpuppre", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.equal(preApply.appliedCount, preSql.length);

    async function seedUser({ email, displayName, enabled = true, createdAt, updatedAt = createdAt, isSystemAdmin = false }) {
      const authId = nextUuid();
      const appId = nextUuid();
      await up.query("insert into auth.users(id, email) values ($1::uuid, $2)", [authId, email]);
      await up.query(
        `insert into public.direct_entry_app_users
           (app_user_id, auth_subject, display_name, enabled, authz_managed, version, created_at, updated_at)
         values ($1::uuid, $2::uuid, $3, $4, true, 1, $5::timestamptz, $6::timestamptz)`,
        [appId, authId, displayName, enabled, createdAt, updatedAt],
      );
      if (isSystemAdmin) {
        await up.query(
          `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
           select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed admin'
             from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
          [appId],
        );
      }
      return { authId, appId, email };
    }

    // Seed Team, Vendor, and Recruiters for safe binding & blocking team assignment tests
    const teamId = nextUuid();
    await up.query(
      "insert into public.teams (team_id, code, display_name, active, version) values ($1::uuid, 'TEAM_TD_BF', 'Team Tuyển Dụng BF', true, 1)",
      [teamId],
    );
    await up.query(
      "insert into public.vendors (vendor_id, display_name, active, version) values ('VND_BF_01', 'Vendor Backfill 01', true, 1)",
    );

    async function seedRecruiter({ displayName, providerType = "hrp", vendorId = null }) {
      const recId = nextUuid();
      await up.query(
        "insert into public.recruiters (recruiter_id, display_name, active, version) values ($1::uuid, $2, true, 1)",
        [recId, displayName],
      );
      await up.query(
        `insert into public.recruiter_provider_memberships
           (recruiter_id, provider_type, vendor_id, valid_from, is_current)
         values ($1::uuid, $2, $3, '2023-01-01', true)`,
        [recId, providerType, vendorId],
      );
      return recId;
    }

    const recAlreadyBound = await seedRecruiter({ displayName: "Recruiter Đã Gắn" });
    const recHrpTeam = await seedRecruiter({ displayName: "Trần Tuyển Dụng" });
    const recDisabledHrp = await seedRecruiter({ displayName: "Lê Rec Đã Khóa" });
    const recVendor = await seedRecruiter({ displayName: "Vendor Rec 01", providerType: "vendor", vendorId: "VND_BF_01" });
    const recSharedDup = await seedRecruiter({ displayName: "Recruiter Trùng Đôi" });

    await up.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, '2024-01-01', true)`,
      [recHrpTeam, teamId],
    );

    // --- 2.A Pre-existing organization_persons (mix of non-compliant, compliant, case-collision) ---
    const uLinkedLan = await seedUser({
      email: "lanbt.td@hrpartner.vn",
      displayName: "Bùi Thị Lan",
      createdAt: "2024-01-05T00:00:00Z",
    });

    const pOldLogin = nextUuid();
    const pCompliant2 = nextUuid();
    const pLowerCollide = nextUuid();
    const pDraftNum = nextUuid();
    const pCompliant7 = nextUuid();
    const pExistingBound = nextUuid();

    await up.query(
      `insert into public.organization_persons
         (person_id, employee_code, full_name, joined_on, status, recruiter_id, version, created_at, updated_at)
       values
         ($1::uuid, 'lanbt.td',    'Bùi Thị Lan',        '2024-01-10', 'ACTIVE', null,     1, '2024-01-10T00:00:00Z', '2024-01-10T00:00:00Z'),
         ($2::uuid, 'HRP0002',     'Chuẩn Sẵn Hai',      '2024-02-01', 'ACTIVE', null,     3, '2024-02-01T00:00:00Z', '2024-02-01T00:00:00Z'),
         ($3::uuid, 'hrp0001',     'Chữ Thường Đụng 1',  '2024-03-01', 'ACTIVE', null,     1, '2024-03-01T00:00:00Z', '2024-03-01T00:00:00Z'),
         ($4::uuid, '12312313223', 'Nháp Số Thử',        null,         'ACTIVE', null,     1, '2025-05-01T00:00:00Z', '2025-05-01T00:00:00Z'),
         ($5::uuid, 'HRP0007',     'Chuẩn Sẵn Bảy',      '2024-04-01', 'ACTIVE', null,     2, '2024-04-01T00:00:00Z', '2024-04-01T00:00:00Z'),
         ($6::uuid, 'landt.kt',    'Đỗ Thị Lan KT',      '2025-06-01', 'ACTIVE', $7::uuid, 1, '2025-06-01T00:00:00Z', '2025-06-01T00:00:00Z')`,
      [pOldLogin, pCompliant2, pLowerCollide, pDraftNum, pCompliant7, pExistingBound, recAlreadyBound],
    );
    await up.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2024-01-10T00:00:00Z', 'Pre-existing link')`,
      [uLinkedLan.appId, pOldLogin],
    );

    // --- 2.B Unlinked accounts (eligible, excluded, disabled, external, recruiter edge cases) ---
    const uSkipNgattt = await seedUser({
      email: "ngattt@hrpartner.vn", displayName: "System Root", createdAt: "2024-01-01T00:00:00Z", isSystemAdmin: true,
    });
    const uSkipAdmin = await seedUser({
      email: "Admin@hrpartner.vn", displayName: "Tech Admin", createdAt: "2024-01-02T00:00:00Z", isSystemAdmin: true,
    });
    const uRealExec = await seedUser({
      email: "giamdoc@hrpartner.vn", displayName: "Nguyễn Giám Đốc", createdAt: "2024-01-03T00:00:00Z", isSystemAdmin: true,
    });
    const uEnabledTeam = await seedUser({
      email: "tuyendung1@hrpartner.vn", displayName: "tuyendung1", createdAt: "2024-01-04T00:00:00Z",
    });
    const uDisabledInternal = await seedUser({
      email: "nghi.viec@hrpartner.vn",
      displayName: "Lê Đã Khóa",
      enabled: false,
      createdAt: "2024-01-06T00:00:00Z",
      updatedAt: "2026-04-01T08:00:00Z",
    });
    const uVendorRecLink = await seedUser({
      email: "acct.vendorrec@hrpartner.vn", displayName: "Phạm VendorRec", createdAt: "2024-01-07T00:00:00Z",
    });
    const uBoundRecLink = await seedUser({
      email: "acct.boundrec@hrpartner.vn", displayName: "Vũ BoundRec", createdAt: "2024-01-08T00:00:00Z",
    });
    const uDupRec1 = await seedUser({
      email: "dup.rec1@hrpartner.vn",
      displayName: "Trùng Rec Cũ Khóa",
      enabled: false,
      createdAt: "2024-01-09T00:00:00Z",
      updatedAt: "2024-06-01T00:00:00Z",
    });
    const uDupRec2 = await seedUser({
      email: "dup.rec2@hrpartner.vn", displayName: "Trùng Rec Hiện Tại", createdAt: "2024-01-10T00:00:00Z",
    });

    // Recruiter links for backfill candidates
    await up.query(
      `insert into public.direct_entry_app_user_recruiter_links
         (app_user_id, recruiter_id, verified, valid_from, valid_to, is_current, suspended_by_account_disable)
       values
         ($1::uuid, $2::uuid, true, '2024-01-04', null,         true,  false),
         ($3::uuid, $4::uuid, true, '2024-01-06', null,         false, true),
         ($5::uuid, $6::uuid, true, '2024-01-07', null,         true,  false),
         ($7::uuid, $8::uuid, true, '2024-01-08', null,         false, true),
         ($9::uuid,  $11::uuid, true, '2024-01-09', '2024-06-01', false, true),
         ($10::uuid, $11::uuid, true, '2024-06-01', null,         true,  false)`,
      [
        uEnabledTeam.appId, recHrpTeam,
        uDisabledInternal.appId, recDisabledHrp,
        uVendorRecLink.appId, recVendor,
        uBoundRecLink.appId, recAlreadyBound,
        uDupRec1.appId, uDupRec2.appId, recSharedDup,
      ],
    );
    // Give uDisabledInternal a suspended TL assignment too — verifies INACTIVE person does NOT fail PERSON_NOT_ACTIVE
    await up.query(
      `insert into public.direct_entry_team_leader_assignments
         (team_id, leader_recruiter_id, leader_app_user_id, valid_from, is_current, suspended_by_account_disable)
       values ($1::uuid, $2::uuid, $3::uuid, '2024-01-06', false, true)`,
      [teamId, recDisabledHrp, uDisabledInternal.appId],
    );

    // Seed leave_employee_profiles with historical dates for uEnabledTeam — dates MUST remain untouched!
    await up.query(
      `insert into public.leave_employee_profiles
         (app_user_id, employment_status, work_start_date, official_effective_date, row_version, updated_by_app_user_id)
       values ($1::uuid, 'OFFICIAL', '2023-08-15', '2023-10-15', 4, $2::uuid)`,
      [uEnabledTeam.appId, uRealExec.appId],
    );

    // External accounts: Partner Vendor, Partner CTV, Worker Portal -> ALL MUST BE SKIPPED
    const uPartnerVendor = await seedUser({
      email: "vnd_bf_01@hrpartner.vn", displayName: "Partner Vendor", createdAt: "2024-01-11T00:00:00Z",
    });
    await up.query(
      `update public.partner_accounts
          set app_user_id = $1::uuid, username = 'vnd_bf_01', account_state = 'ACTIVE',
              activated_at = now(), must_change_password = false
        where vendor_id = 'VND_BF_01'`,
      [uPartnerVendor.appId],
    );

    const uPartnerCtv = await seedUser({
      email: "ctv_bf_01@hrpartner.vn", displayName: "Partner CTV", createdAt: "2024-01-12T00:00:00Z",
    });
    await up.query(
      "insert into public.collaborators (collaborator_id, display_name, active, version) values ('CTV_BF_01', 'CTV Backfill 01', true, 1)",
    );
    await up.query(
      `update public.partner_accounts
          set app_user_id = $1::uuid, username = 'ctv_bf_01', account_state = 'ACTIVE',
              activated_at = now(), must_change_password = false
        where collaborator_id = 'CTV_BF_01'`,
      [uPartnerCtv.appId],
    );

    const workerLoginCode = `nld_${sha256("worker:079200012345").slice(0, 32)}`;
    const uWorkerPortal = await seedUser({
      email: `${workerLoginCode}@hrpartner.vn`, displayName: "Worker Portal User", createdAt: "2024-01-13T00:00:00Z",
    });
    await up.query(
      `insert into public.worker_accounts
         (cccd_normalized, cccd_last4, internal_login_code, app_user_id, display_name, account_state, activated_at)
       values ('079200012345', '2345', $1, $2::uuid, 'Worker Portal User', 'ACTIVE', now())`,
      [workerLoginCode, uWorkerPortal.appId],
    );

    // Snapshot auth.users.email & direct_entry_app_users BEFORE applying 20261209093000
    const { rows: emailsBefore } = await up.query("select id::text, email from auth.users order by id");
    const { rows: appUsersBefore } = await up.query(
      "select app_user_id::text, display_name, enabled, version from public.direct_entry_app_users order by app_user_id",
    );

    // Apply target migration 20261209093000 via official runner (bounded at TARGET_MIGRATION)
    const targetMigDir = path.join(tmpDir, "upto-93000-migrations");
    await mkdir(targetMigDir, { recursive: true });
    for (const file of allSql.filter((f) => f <= TARGET_MIGRATION)) {
      await copyFile(path.join(MIGRATION_DIR, file), path.join(targetMigDir, file));
    }
    const upgradeApply = await runMigrationApply({
      directory: targetMigDir,
      loadConfig: async () => ({ databaseUrl: upUrl, projectRef: "hrpuppost", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.equal(upgradeApply.appliedCount, 1, "only the target migration should be applied");

    // Verify auth.users.email & direct_entry_app_users untouched
    const { rows: emailsAfter } = await up.query("select id::text, email from auth.users order by id");
    const { rows: appUsersAfter } = await up.query(
      "select app_user_id::text, display_name, enabled, version from public.direct_entry_app_users order by app_user_id",
    );
    assert.deepEqual(emailsAfter, emailsBefore, "auth.users.email must never be modified");
    assert.deepEqual(appUsersAfter, appUsersBefore, "direct_entry_app_users must never be modified");

    // Verify 2.A normalized codes & preserved compliant rows
    const { rows: normPersons } = await up.query(
      `select person_id::text, employee_code, version
         from public.organization_persons
        where person_id = any($1::uuid[])`,
      [[pOldLogin, pCompliant2, pLowerCollide, pDraftNum, pCompliant7, pExistingBound]],
    );
    const byPid = Object.fromEntries(normPersons.map((r) => [r.person_id, r]));
    assert.equal(byPid[pOldLogin].employee_code, "HRP0001");
    assert.equal(byPid[pOldLogin].version, 2);
    assert.equal(byPid[pCompliant2].employee_code, "HRP0002");
    assert.equal(byPid[pCompliant2].version, 3, "already-compliant HRP0002 must stay untouched");
    assert.equal(byPid[pLowerCollide].employee_code, "HRP0003");
    assert.equal(byPid[pDraftNum].employee_code, "HRP0004");
    assert.equal(byPid[pExistingBound].employee_code, "HRP0005");
    assert.equal(byPid[pCompliant7].employee_code, "HRP0007");
    assert.equal(byPid[pCompliant7].version, 2, "already-compliant HRP0007 must stay untouched");

    // Verify 2.B backfilled accounts & skipped accounts
    const { rows: allLinks } = await up.query(`
      select l.app_user_id::text, l.source_kind, l.ended_at,
             p.person_id::text, p.employee_code, p.full_name, p.status,
             p.recruiter_id::text, p.deactivated_at, p.deactivate_reason,
             (
               select d.code
                 from public.organization_person_department_memberships m
                 join public.organization_departments d on d.department_id = m.department_id
                where m.person_id = p.person_id and m.ended_at is null
                limit 1
             ) as active_dept_code
        from public.organization_account_person_links l
        join public.organization_persons p on p.person_id = l.person_id
       where l.ended_at is null
    `);
    const linkByUser = Object.fromEntries(allLinks.map((r) => [r.app_user_id, r]));

    // Skipped accounts: ngattt, Admin (case-insensitive), Vendor Partner, CTV Partner, Worker Portal
    for (const skipped of [uSkipNgattt, uSkipAdmin, uPartnerVendor, uPartnerCtv, uWorkerPortal]) {
      assert.equal(linkByUser[skipped.appId], undefined, `account ${skipped.email} must NOT be backfilled`);
    }

    // Backfilled in deterministic created_at order starting after max(7) => HRP0008..HRP0014
    assert.equal(linkByUser[uRealExec.appId]?.employee_code, "HRP0008");
    assert.equal(linkByUser[uRealExec.appId]?.status, "ACTIVE");
    assert.equal(linkByUser[uRealExec.appId]?.full_name, "Nguyễn Giám Đốc");
    assert.equal(linkByUser[uRealExec.appId]?.source_kind, "BACKFILL_CURRENT_STATE_ONLY");

    assert.equal(linkByUser[uEnabledTeam.appId]?.employee_code, "HRP0009");
    assert.equal(linkByUser[uEnabledTeam.appId]?.status, "ACTIVE");
    assert.equal(linkByUser[uEnabledTeam.appId]?.full_name, "Trần Tuyển Dụng", "recruiter display_name used when u.display_name == login_id");
    assert.equal(linkByUser[uEnabledTeam.appId]?.recruiter_id, recHrpTeam);
    assert.equal(linkByUser[uEnabledTeam.appId]?.active_dept_code, "RECRUITMENT");

    assert.equal(linkByUser[uDisabledInternal.appId]?.employee_code, "HRP0010");
    assert.equal(linkByUser[uDisabledInternal.appId]?.status, "INACTIVE");
    assert.equal(linkByUser[uDisabledInternal.appId]?.recruiter_id, recDisabledHrp);
    assert.equal(
      new Date(linkByUser[uDisabledInternal.appId]?.deactivated_at).toISOString(),
      "2026-04-01T08:00:00.000Z",
    );
    assert.equal(
      linkByUser[uDisabledInternal.appId]?.deactivate_reason,
      "Backfill tự động cho tài khoản nội bộ đã khóa đăng nhập",
    );
    assert.equal(linkByUser[uDisabledInternal.appId]?.active_dept_code, null);

    assert.equal(linkByUser[uVendorRecLink.appId]?.employee_code, "HRP0011");
    assert.equal(linkByUser[uVendorRecLink.appId]?.recruiter_id, null, "vendor recruiter must be skipped safely");

    assert.equal(linkByUser[uBoundRecLink.appId]?.employee_code, "HRP0012");
    assert.equal(linkByUser[uBoundRecLink.appId]?.recruiter_id, null, "already-bound recruiter must be skipped safely");

    assert.equal(linkByUser[uDupRec1.appId]?.employee_code, "HRP0013");
    assert.equal(linkByUser[uDupRec1.appId]?.status, "INACTIVE");
    assert.equal(linkByUser[uDupRec1.appId]?.recruiter_id, null, "suspended link must skip recruiter currently owned by another account");

    assert.equal(linkByUser[uDupRec2.appId]?.employee_code, "HRP0014");
    assert.equal(linkByUser[uDupRec2.appId]?.status, "ACTIVE");
    assert.equal(linkByUser[uDupRec2.appId]?.recruiter_id, recSharedDup, "current owner binds the HRP recruiter cleanly");

    // Verify leave_employee_profiles dates preserved & row_version bumped on org classification change
    const { rows: [leaveAfter] } = await up.query(
      `select work_start_date::text, official_effective_date::text, row_version
         from public.leave_employee_profiles where app_user_id = $1::uuid`,
      [uEnabledTeam.appId],
    );
    assert.equal(leaveAfter.work_start_date, "2023-08-15");
    assert.equal(leaveAfter.official_effective_date, "2023-10-15");
    assert.equal(leaveAfter.row_version, 5);

    // --- Verify 100% idempotency when DO-block logic is re-executed ---
    const migrationText = await readFile(path.join(MIGRATION_DIR, TARGET_MIGRATION), "utf8");
    const doMatch = migrationText.match(/do \$normalize_and_backfill\$[\s\S]*?\$normalize_and_backfill\$;/);
    assert.ok(doMatch, "must locate $normalize_and_backfill$ DO block in migration");

    const snapQuery = async () => ({
      persons: (await up.query("select person_id::text, employee_code, full_name, status, recruiter_id::text, version from public.organization_persons order by person_id")).rows,
      links: (await up.query("select app_user_id::text, person_id::text, source_kind, ended_at from public.organization_account_person_links order by link_id")).rows,
      memberships: (await up.query("select person_id::text, department_id::text, source_kind, ended_at from public.organization_person_department_memberships order by membership_id")).rows,
      leave: (await up.query("select app_user_id::text, work_start_date::text, official_effective_date::text, row_version from public.leave_employee_profiles order by app_user_id")).rows,
      seq: await readSeqState(up),
    });

    const beforeRerun = await snapQuery();
    await up.query(doMatch[0]);
    const afterRerun = await snapQuery();
    assert.deepEqual(afterRerun, beforeRerun, "re-executing normalization & backfill DO block must be 100% idempotent");
  });
});
