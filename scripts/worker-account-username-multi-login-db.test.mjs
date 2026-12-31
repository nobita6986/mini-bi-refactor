/**
 * Worker Account Custom Username, Multi-Identifier Login & Directory Account Filter
 * (Migration #419, Real PostgreSQL 18).
 *
 * Pure ESM (`node --test`). Covers:
 *   1. Migration #419 hygiene (strict LF, 0 SAVEPOINT, 0 ALTER DEFAULT PRIVILEGES, 0 DROP CASCADE),
 *      Group B FORCE RLS on worker_accounts/worker_account_events, exact service_role-only ACLs,
 *      17-arg worker_identity_list_workers_filtered cleanly dropped, and S0-T1-C postconditions.
 *   2. worker_account_set_username_admin & worker_account_check_username_available_admin:
 *      Admin/BoD RBAC enforcement, strict UID format validation, collision checks across
 *      worker_accounts.login_username / worker_profiles.worker_code / direct_entries.employee_code
 *      / auth.users.email, clear to NULL, and non-PII worker_account_events audit rows.
 *   3. worker_account_resolve_login_identifier(text):
 *      Multi-login by 12-digit CCCD, custom login_username (case-insensitive), canonical worker_code
 *      (NLD-*), and episode employee_code (hrp-*); PROVISIONING & opaque nld_<32hex> guards.
 *   4. Status RPCs project login_username, worker_code, and can_manage_username.
 *   5. worker_identity_list_workers_filtered(..., p_has_worker_account_only => true) filters
 *      strictly to workers with an ACTIVE/LOCKED account and updates summary counts accurately.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import {
  buildS0T1CAppliedFlags,
  runMigrationApply,
  S0_T1_C_MIGRATION_NAME,
  verifyS0T1CSecurityPostconditions,
  WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_DIRECTORY_ADDED_SIGNATURES,
  WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_DIRECTORY_RETIRED_SIGNATURES,
  WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_INTERNAL_SIGNATURES,
  WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_MIGRATION_NAME,
  WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_RPC_SIGNATURES,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const TEST_DB = "worker_username_419_test";

let seq = 1;
function nextUuid() {
  return `e4190000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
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

async function connect(port, database) {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database,
  });
  await client.connect();
  return client;
}

async function svcRpc(client, fnName, argsSql, params) {
  await client.query("begin");
  try {
    await client.query("set local role service_role");
    const { rows } = await client.query(`select public.${fnName}(${argsSql}) as res`, params);
    await client.query("commit");
    return rows[0]?.res ?? null;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  }
}

describe("Worker Account Username & Multi-Login (Migration #419, Real PG18)", () => {
  const initdb = binary("initdb");
  const pgCtl = binary("pg_ctl");

  if (!initdb || !pgCtl) {
    it("requires local PostgreSQL 18 binaries", { skip: "PostgreSQL 18 binaries not found" }, () => {});
    return;
  }

  let tempDir;
  let dataDir;
  let port;
  let admin;
  let client;
  let serverStarted = false;

  const ADMIN = { sub: nextUuid(), uid: nextUuid(), name: "Admin M419" };
  const STAFF = { sub: nextUuid(), uid: nextUuid(), name: "Staff M419", email: "staff.hr419@hrpartner.vn" };
  const WORKER_A = {
    sub: nextUuid(),
    uid: nextUuid(),
    accountId: nextUuid(),
    workerId: nextUuid(),
    workerCode: "NLD-0009419",
    entryId: nextUuid(),
    employeeCode: "hrp-2026-009419",
    cccd: "001200041901",
    internalCode: "nld_41900000000000000000000000000001",
    name: "Nguyễn Văn An 419",
  };
  const WORKER_B = {
    sub: nextUuid(),
    uid: nextUuid(),
    accountId: nextUuid(),
    workerId: nextUuid(),
    workerCode: "NLD-0009420",
    entryId: nextUuid(),
    employeeCode: "hrp-2026-009420",
    cccd: "001200041902",
    internalCode: "nld_41900000000000000000000000000002",
    name: "Trần Thị Bình 419",
  };
  const WORKER_NO_ACC = {
    workerId: nextUuid(),
    workerCode: "NLD-0009421",
    entryId: nextUuid(),
    employeeCode: "hrp-2026-009421",
    cccd: "001200041903",
    name: "Lê Văn Chưa Có TK",
  };
  const WORKER_PROV = {
    accountId: nextUuid(),
    workerId: nextUuid(),
    workerCode: "NLD-0009422",
    entryId: nextUuid(),
    employeeCode: "hrp-2026-009422",
    cccd: "001200041904",
    internalCode: "nld_41900000000000000000000000000004",
    name: "Phạm Đang Khởi Tạo",
  };
  const TEAM_ID = nextUuid();
  const REC_ID = nextUuid();
  const PRJ_ID = "m419_prj_test";

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "worker-u419-"));
    dataDir = path.join(tempDir, "pgdata");
    port = await freePort();

    runBin(initdb, ["-D", dataDir, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"], {
      ignoreOutput: true,
    });
    runBin(
      pgCtl,
      ["-D", dataDir, "-o", `-p ${port} -h 127.0.0.1 -k ""`, "-l", path.join(tempDir, "pg.log"), "-w", "start"],
      { ignoreOutput: true },
    );
    serverStarted = true;

    admin = await connect(port, "postgres");
    await admin.query(`create database ${TEST_DB}`);
    client = await connect(port, TEST_DB);

    await client.query(`
      do $$
      begin
        if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
        if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
        if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
      end
      $$;
      create schema if not exists auth;
      create table if not exists auth.users (id uuid primary key, email text);
      create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
      create or replace function auth.role() returns text language sql stable as $$ select 'service_role'::text $$;
    `);

    const dbUrl = `postgresql://postgres@127.0.0.1:${port}/${TEST_DB}`;
    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "m419" }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: console.error,
    });

    // Seed Admin & Staff users
    const { rows: deptRows } = await client.query(
      `select department_id::text as id, system_key from public.organization_departments where is_active = true order by system_key nulls last`,
    );
    const deptRecId = deptRows.find((d) => d.system_key === "RECRUITMENT")?.id ?? deptRows[0].id;

    await client.query(`insert into auth.users (id, email) values ($1::uuid, 'admin419@hrpartner.vn'), ($2::uuid, $3)`, [
      ADMIN.sub,
      STAFF.sub,
      STAFF.email,
    ]);
    await client.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1), ($4::uuid, $5::uuid, $6, true, true, 1)`,
      [ADMIN.uid, ADMIN.sub, ADMIN.name, STAFF.uid, STAFF.sub, STAFF.name],
    );
    for (const [u, empCode] of [
      [ADMIN, "HRP41901"],
      [STAFF, "HRP41902"],
    ]) {
      const personId = nextUuid();
      await client.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
         values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
        [personId, empCode, u.name],
      );
      await client.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'm419 seed')`,
        [u.uid, personId],
      );
      await client.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'm419 seed')`,
        [personId, deptRecId],
      );
    }
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, started_at, assigned_by_app_user_id)
       select g.group_id, $1::uuid, now() - interval '1 day', $1::uuid
         from public.authz_user_groups g
        where g.is_system_admin = true`,
      [ADMIN.uid],
    );

    // Seed Team, Project, Recruiter
    await client.query(
      `insert into public.teams (team_id, code, display_name) values ($1::uuid, 'M419_TEAM', 'Team M419')`,
      [TEAM_ID],
    );
    await client.query(
      `insert into public.direct_entry_projects (project_id, display_name) values ($1, 'Project M419')`,
      [PRJ_ID],
    );
    await client.query(
      `insert into public.recruiters (recruiter_id, display_name) values ($1::uuid, 'Recruiter M419')`,
      [REC_ID],
    );
    await client.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, is_current, valid_from)
       values ($1::uuid, $2::uuid, true, true, '2025-01-01')`,
      [STAFF.uid, REC_ID],
    );
    await client.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ($1, $2::uuid, '2025-01-01', true)`,
      [PRJ_ID, REC_ID],
    );
    await client.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', '2020-01-01', true)`,
      [REC_ID],
    );
    await client.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, '2020-01-01', true)`,
      [REC_ID, TEAM_ID],
    );

    // Helper to seed worker profile + submitted entry
    async function seedWorkerEntry(w) {
      const candId = nextUuid();
      const subId = nextUuid();
      await client.query(
        `insert into public.worker_profiles (
           worker_id, worker_code, identity_status, national_id_kind, national_id_normalized,
           display_name, display_name_norm, version
         ) values ($1::uuid, $2, 'VERIFIED', 'CCCD_12', $3, $4, lower($4), 1)`,
        [w.workerId, w.workerCode, w.cccd, w.name],
      );
      await client.query(`insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)`, [candId]);
      await client.query("begin");
      await client.query(
        `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state)
         values ($1::uuid, $2::uuid, 'DRAFT')`,
        [subId, ADMIN.uid],
      );
      await client.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
           employee_code, worker_details, recruiter_id, team_id, provider_type, labor_type, worker_id
         ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, '2026-10-01', $6, $7::jsonb, $8::uuid, $9::uuid, 'hrp', 'TEMPORARY', $10::uuid)`,
        [
          w.entryId,
          subId,
          candId,
          ADMIN.uid,
          PRJ_ID,
          w.employeeCode,
          JSON.stringify({
            display_name: w.name,
            date_of_birth: { state: "unknown" },
            national_id: { state: "provided", value: w.cccd },
            address: { state: "unknown" },
            phone: { state: "unknown" },
          }),
          REC_ID,
          TEAM_ID,
          w.workerId,
        ],
      );
      await client.query(
        `update public.direct_entry_submissions
            set state = 'SUBMITTED', submitted_at = now(), version = version + 1
          where submission_id = $1::uuid`,
        [subId],
      );
      await client.query("commit");
    }

    for (const w of [WORKER_A, WORKER_B, WORKER_NO_ACC, WORKER_PROV]) {
      await seedWorkerEntry(w);
    }

    // Seed ACTIVE worker accounts for WORKER_A & WORKER_B
    for (const w of [WORKER_A, WORKER_B]) {
      await client.query(
        `insert into auth.users (id, email) values ($1::uuid, $2)`,
        [w.sub, `${w.internalCode}@hrpartner.vn`],
      );
      await client.query(
        `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
         values ($1::uuid, $2::uuid, $3, true, true, 1)`,
        [w.uid, w.sub, w.name],
      );
      await client.query(
        `insert into public.worker_accounts (
           worker_account_id, worker_id, cccd_normalized, cccd_last4, internal_login_code,
           app_user_id, display_name, account_state, activated_at
         ) values ($1::uuid, $2::uuid, $3, right($3, 4), $4, $5::uuid, $6, 'ACTIVE', now())`,
        [w.accountId, w.workerId, w.cccd, w.internalCode, w.uid, w.name],
      );
      await client.query(
        `insert into public.worker_account_entry_links (
           worker_account_id, entry_id, link_state, verified_cccd_snapshot,
           verified_entry_version, verified_at, verified_by_app_user_id
         ) values ($1::uuid, $2::uuid, 'VERIFIED', $3, 1, now(), $4::uuid)`,
        [w.accountId, w.entryId, w.cccd, ADMIN.uid],
      );
    }

    // Seed PROVISIONING account for WORKER_PROV (must not resolve for login nor match has_worker_account_only)
    await client.query(
      `insert into public.worker_accounts (
         worker_account_id, worker_id, cccd_normalized, cccd_last4, internal_login_code,
         app_user_id, display_name, account_state
       ) values ($1::uuid, $2::uuid, $3, right($3, 4), $4, null, $5, 'PROVISIONING')`,
      [WORKER_PROV.accountId, WORKER_PROV.workerId, WORKER_PROV.cccd, WORKER_PROV.internalCode, WORKER_PROV.name],
    );
  });

  after(async () => {
    await client?.end().catch(() => {});
    await admin?.query("select pg_terminate_backend(pid) from pg_stat_activity where datname = $1", [TEST_DB]).catch(() => {});
    await admin?.query(`drop database if exists ${TEST_DB}`).catch(() => {});
    await admin?.end().catch(() => {});
    if (serverStarted) {
      spawnSync(pgCtl, ["-D", dataDir, "-m", "fast", "-w", "stop"], {
        encoding: "utf8",
        windowsHide: true,
        stdio: "ignore",
      });
    }
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  it("1. Migration #419 hygiene, FORCE RLS, ACLs, no overload duplicate, and S0-T1-C postconditions", async () => {
    const migPath = path.join(MIGRATION_DIR, WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_MIGRATION_NAME);
    const rawBuf = await readFile(migPath);
    assert.equal(rawBuf.includes(0x0d), false, "Migration #419 must be strict LF (0 CR bytes)");
    const sqlText = rawBuf.toString("utf8");
    assert.doesNotMatch(sqlText, /\bSAVEPOINT\b/i);
    assert.doesNotMatch(sqlText, /\bALTER\s+DEFAULT\s+PRIVILEGES\b/i);
    assert.doesNotMatch(sqlText, /\bDROP\s+[^;]+\bCASCADE\b/i);

    for (const retired of WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_DIRECTORY_RETIRED_SIGNATURES) {
      const { rows } = await client.query("select pg_catalog.to_regprocedure($1) as oid", [retired]);
      assert.equal(rows[0].oid, null, `${retired} must be dropped`);
    }

    for (const sig of [
      ...WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_RPC_SIGNATURES,
      ...WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_DIRECTORY_ADDED_SIGNATURES,
    ]) {
      const { rows } = await client.query(
        `select p.prosecdef as secdef,
                pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
           from pg_catalog.pg_proc p
          where p.oid = $1::pg_catalog.regprocedure`,
        [sig],
      );
      assert.deepEqual(rows[0], {
        secdef: true,
        pub_exec: false,
        anon_exec: false,
        auth_exec: false,
        svc_exec: true,
      });
    }

    for (const internalSig of WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_INTERNAL_SIGNATURES) {
      const { rows } = await client.query(
        `select pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
           from pg_catalog.pg_proc p
          where p.oid = $1::pg_catalog.regprocedure`,
        [internalSig],
      );
      assert.equal(rows[0].svc_exec, false, `${internalSig} must not grant EXECUTE to service_role`);
    }

    const s0Sql = await readFile(path.join(MIGRATION_DIR, S0_T1_C_MIGRATION_NAME), "utf8");
    const { rows: appliedRows } = await client.query("select version, checksum from public.schema_migrations");
    const appliedMap = new Map(appliedRows.map((r) => [r.version, r.checksum]));
    const post = await verifyS0T1CSecurityPostconditions(
      client,
      s0Sql,
      buildS0T1CAppliedFlags(appliedMap),
    );
    assert.equal(post.ok, true, `S0-T1-C postconditions failed: ${post.reason ?? ""}`);
  });

  it("2. worker_account_set_username_admin enforces Admin/BoD RBAC, strict UID rules, collision checks, clear, and audit", async () => {
    // Non-admin staff rejected 42501
    await assert.rejects(
      svcRpc(client, "worker_account_set_username_admin", "$1::uuid, $2::uuid, $3::text", [
        STAFF.uid,
        WORKER_A.accountId,
        "nguyen.an",
      ]),
      (err) => err?.code === "42501",
    );

    // Invalid UIDs rejected 22023 WORKER_USERNAME_INVALID
    for (const bad of ["ab", "nguyễn.an", "has space", "001200041999", "nld_custom", "__system_vendor__", "_bad"]) {
      await assert.rejects(
        svcRpc(client, "worker_account_set_username_admin", "$1::uuid, $2::uuid, $3::text", [
          ADMIN.uid,
          WORKER_A.accountId,
          bad,
        ]),
        (err) => err?.code === "22023" && String(err.message).includes("WORKER_USERNAME_INVALID"),
        `Expected WORKER_USERNAME_INVALID for "${bad}"`,
      );
    }

    // Valid UID set (trimmed + lowercased)
    const setRes = await svcRpc(client, "worker_account_set_username_admin", "$1::uuid, $2::uuid, $3::text", [
      ADMIN.uid,
      WORKER_A.accountId,
      "  Nguyen.An_419  ",
    ]);
    assert.deepEqual(setRes, {
      worker_account_id: WORKER_A.accountId,
      login_username: "nguyen.an_419",
    });

    // Collision against another worker's login_username -> PT409 WORKER_USERNAME_TAKEN
    await assert.rejects(
      svcRpc(client, "worker_account_set_username_admin", "$1::uuid, $2::uuid, $3::text", [
        ADMIN.uid,
        WORKER_B.accountId,
        "NGUYEN.AN_419",
      ]),
      (err) => err?.code === "PT409" && String(err.message).includes("WORKER_USERNAME_TAKEN"),
    );

    // Collision against another worker's worker_code -> PT409 WORKER_USERNAME_TAKEN
    await assert.rejects(
      svcRpc(client, "worker_account_set_username_admin", "$1::uuid, $2::uuid, $3::text", [
        ADMIN.uid,
        WORKER_B.accountId,
        WORKER_A.workerCode,
      ]),
      (err) => err?.code === "PT409" && String(err.message).includes("WORKER_USERNAME_TAKEN"),
    );

    // Collision against another worker's employee_code -> PT409 WORKER_USERNAME_TAKEN
    await assert.rejects(
      svcRpc(client, "worker_account_set_username_admin", "$1::uuid, $2::uuid, $3::text", [
        ADMIN.uid,
        WORKER_B.accountId,
        WORKER_A.employeeCode,
      ]),
      (err) => err?.code === "PT409" && String(err.message).includes("WORKER_USERNAME_TAKEN"),
    );

    // Collision against staff login (auth.users.email local-part) -> PT409 WORKER_USERNAME_TAKEN
    await assert.rejects(
      svcRpc(client, "worker_account_set_username_admin", "$1::uuid, $2::uuid, $3::text", [
        ADMIN.uid,
        WORKER_B.accountId,
        "staff.hr419",
      ]),
      (err) => err?.code === "PT409" && String(err.message).includes("WORKER_USERNAME_TAKEN"),
    );

    // Audit row recorded without raw CCCD
    const { rows: evRows } = await client.query(
      `select event_type, cccd_masked, payload
         from public.worker_account_events
        where worker_account_id = $1::uuid
        order by created_at desc
        limit 1`,
      [WORKER_A.accountId],
    );
    assert.equal(evRows[0].event_type, "USERNAME_UPDATED");
    assert.equal(evRows[0].cccd_masked, "********1901");
    assert.equal(evRows[0].payload.login_username, "nguyen.an_419");

    // Pre-check RPC succeeds on available username and fails on taken
    const availOk = await svcRpc(
      client,
      "worker_account_check_username_available_admin",
      "$1::uuid, $2::text, $3::uuid, $4::uuid",
      [ADMIN.uid, "tran.binh_419", null, null],
    );
    assert.deepEqual(availOk, { available: true, normalized_username: "tran.binh_419" });
    await assert.rejects(
      svcRpc(
        client,
        "worker_account_check_username_available_admin",
        "$1::uuid, $2::text, $3::uuid, $4::uuid",
        [ADMIN.uid, "nguyen.an_419", null, null],
      ),
      (err) => err?.code === "PT409" && String(err.message).includes("WORKER_USERNAME_TAKEN"),
    );
  });

  it("3. worker_account_resolve_login_identifier resolves CCCD, custom username, worker_code, and employee_code", async () => {
    for (const ident of [
      WORKER_A.cccd,
      "  NGUYEN.AN_419  ",
      WORKER_A.workerCode,
      WORKER_A.workerCode.toLowerCase(),
      WORKER_A.employeeCode,
      WORKER_A.employeeCode.toUpperCase(),
    ]) {
      const resolved = await svcRpc(client, "worker_account_resolve_login_identifier", "$1::text", [ident]);
      assert.deepEqual(
        resolved,
        {
          found: true,
          internal_login_code: WORKER_A.internalCode,
          auth_email: `${WORKER_A.internalCode}@hrpartner.vn`,
          account_state: "ACTIVE",
          enabled: true,
        },
        `Expected login resolution for "${ident}"`,
      );
    }

    // PROVISIONING account must NOT resolve
    for (const provIdent of [WORKER_PROV.cccd, WORKER_PROV.workerCode, WORKER_PROV.employeeCode]) {
      const res = await svcRpc(client, "worker_account_resolve_login_identifier", "$1::text", [provIdent]);
      assert.deepEqual(res, { found: false });
    }

    // Opaque internal login code must NOT resolve directly
    const opaqueRes = await svcRpc(client, "worker_account_resolve_login_identifier", "$1::text", [
      WORKER_A.internalCode,
    ]);
    assert.deepEqual(opaqueRes, { found: false });

    // Clearing username disables login by old username while keeping CCCD & worker_code working
    const clearRes = await svcRpc(client, "worker_account_set_username_admin", "$1::uuid, $2::uuid, $3::text", [
      ADMIN.uid,
      WORKER_A.accountId,
      "   ",
    ]);
    assert.deepEqual(clearRes, { worker_account_id: WORKER_A.accountId, login_username: null });
    assert.deepEqual(
      await svcRpc(client, "worker_account_resolve_login_identifier", "$1::text", ["nguyen.an_419"]),
      { found: false },
    );
    assert.equal(
      (await svcRpc(client, "worker_account_resolve_login_identifier", "$1::text", [WORKER_A.workerCode])).found,
      true,
    );

    // Re-set username for status RPC verification
    await svcRpc(client, "worker_account_set_username_admin", "$1::uuid, $2::uuid, $3::text", [
      ADMIN.uid,
      WORKER_A.accountId,
      "nguyen.an_419",
    ]);
  });

  it("4. Status RPCs project login_username, worker_code, and can_manage_username", async () => {
    const entryStatus = await svcRpc(
      client,
      "worker_account_get_entry_status",
      "$1::uuid, $2::uuid, $3::uuid",
      [ADMIN.sub, ADMIN.uid, WORKER_A.entryId],
    );
    assert.equal(entryStatus.worker_code, WORKER_A.workerCode);
    assert.equal(entryStatus.can_manage_username, true);
    assert.equal(entryStatus.existing_account.login_username, "nguyen.an_419");

    const profileStatus = await svcRpc(
      client,
      "worker_account_get_profile_status",
      "$1::uuid, $2::uuid, $3::uuid",
      [ADMIN.sub, ADMIN.uid, WORKER_A.workerId],
    );
    assert.equal(profileStatus.worker_code, WORKER_A.workerCode);
    assert.equal(profileStatus.can_manage_username, true);
    assert.equal(profileStatus.existing_account.login_username, "nguyen.an_419");
  });

  it("5. worker_identity_list_workers_filtered with p_has_worker_account_only filters strictly to EXISTS accounts", async () => {
    const allRes = await svcRpc(
      client,
      "worker_identity_list_workers_filtered",
      "$1::uuid, 'all', null, null, $2::text, null, 25, null, null, null, null, null, null, null, null, true, false, false",
      [ADMIN.uid, PRJ_ID],
    );
    assert.equal(allRes.summary.total_workers, 4);

    const onlyAccRes = await svcRpc(
      client,
      "worker_identity_list_workers_filtered",
      "$1::uuid, 'all', null, null, $2::text, null, 25, null, null, null, null, null, null, null, null, true, false, true",
      [ADMIN.uid, PRJ_ID],
    );
    assert.equal(onlyAccRes.summary.total_workers, 2);
    const returnedIds = new Set(onlyAccRes.items.map((r) => r.entry_id));
    assert.equal(returnedIds.has(WORKER_A.entryId), true);
    assert.equal(returnedIds.has(WORKER_B.entryId), true);
    assert.equal(returnedIds.has(WORKER_NO_ACC.entryId), false);
    assert.equal(returnedIds.has(WORKER_PROV.entryId), false);
    for (const item of onlyAccRes.items) {
      assert.equal(item.worker_account_state, "EXISTS");
    }
  });
});
