/**
 * Worker Guest Self-Registration — Real Isolated PostgreSQL 18 Acceptance Suite (Migration #425).
 *
 * Pure ESM (`node --test`). Covers:
 *   1. Migration #425 hygiene (CR=0, zero '@', zero SAVEPOINT/ALTER DEFAULT PRIVILEGES/DROP CASCADE),
 *      Group B FORCE RLS + 0 policies + 0 grants on `worker_self_registration_intents`,
 *      exact service_role-only RPC ACLs, 0 grants on internal helper, and S0-T1-C postconditions.
 *   2. Self-register without CCCD (LEGACY_UNVERIFIED profile, NULL cccd_*, auto GT-XXXXXXXX, 0 CRM leads).
 *   3. Self-register with CCCD (PENDING_VERIFICATION profile, masked CCCD, auto GT-XXXXXXXX, 0 CRM leads)
 *      and linking an existing unlinked canonical worker_profiles row.
 *   4. Multi-identifier login resolution: 10-digit VN phone, +84 phone, login_username, CCCD, worker_code.
 *   5. Null-safe session/profile/referrals/profile_status/BI referral list (0 episodes, NULL CCCD).
 *   6. Immediate referral creation (`worker_portal_create_referral_v1`) & self-referral phone guard.
 *   7. Validation errors (22023), duplicate phone/username/CCCD conflicts (PT409),
 *      `worker_account_self_register_fail` rollback & retry, wrong token guard (42501).
 *   8. `ADMIN_PROVISIONED` & `SELF_REGISTERED` table CHECK invariants strictly enforced (23514).
 *   9. Admin/BoD CCCD backfill from NULL -> 12 digits upgrades profile LEGACY_UNVERIFIED -> PENDING_VERIFICATION.
 *  10. `worker_identity_list_workers_filtered(..., p_has_worker_account_only => true)` includes
 *      CCCD-less SELF_REGISTERED accounts when linked to a submitted episode.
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
  WORKER_GUEST_SELF_REGISTRATION_INTERNAL_SIGNATURES,
  WORKER_GUEST_SELF_REGISTRATION_MIGRATION_NAME,
  WORKER_GUEST_SELF_REGISTRATION_RPC_SIGNATURES,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const TEST_DB = "worker_guest_self_reg_425_test";

let seq = 1;
function nextUuid() {
  return `e4250000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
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

async function trySvcRpc(client, fnName, argsSql, params) {
  try {
    const data = await svcRpc(client, fnName, argsSql, params);
    return { ok: true, data };
  } catch (err) {
    return { ok: false, code: err?.code ?? "ERR", message: err?.message ?? String(err) };
  }
}

describe("Worker Guest Self-Registration (Migration #425, Real PG18)", () => {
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

  const ADMIN = { sub: nextUuid(), uid: nextUuid(), name: "Admin M425" };
  const BOD = { sub: nextUuid(), uid: nextUuid(), name: "BoD M425" };
  const STAFF = { sub: nextUuid(), uid: nextUuid(), name: "Staff M425" };
  const GUEST_NO_CCCD = {
    displayName: "  Nguyễn   Văn  Khách ",
    expectedDisplayName: "Nguyễn Văn Khách",
    phone: "0912345678",
    username: "khach.no.cccd",
    authSub: nextUuid(),
    sessionId: nextUuid(),
    accountId: null,
    appUserId: null,
    workerId: null,
    workerCode: null,
    internalCode: null,
    referralCode: null,
  };
  const GUEST_WITH_CCCD = {
    displayName: "Trần Thị Có CCCD",
    phone: "0987654321",
    username: "khach_cccd",
    cccd: "001200042502",
    authSub: nextUuid(),
    accountId: null,
    workerId: null,
    workerCode: null,
    internalCode: null,
    referralCode: null,
  };
  const EXISTING_PROFILE = {
    workerId: nextUuid(),
    workerCode: "NLD-0009888",
    cccd: "001200042599",
    displayName: "Lê Đã Có Hồ Sơ",
  };
  const TEAM_ID = nextUuid();
  const REC_ID = nextUuid();
  const PRJ_ID = "m425_prj_test";

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "worker-selfreg-425-"));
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
        if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
      end
      $$;
      create schema if not exists auth;
      create table if not exists auth.users (id uuid primary key, email text);
      create table if not exists auth.sessions (
        id uuid primary key,
        user_id uuid not null references auth.users(id) on delete cascade,
        created_at timestamptz not null default now(),
        not_after timestamptz null
      );
      create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
      create or replace function auth.role() returns text language sql stable as $$ select 'service_role'::text $$;
    `);

    const dbUrl = `postgresql://postgres@127.0.0.1:${port}/${TEST_DB}`;
    const applyRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "m425" }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: console.error,
    });
    assert.ok(applyRes.appliedCount >= 425, `Expected >= 425 applied migrations, got ${applyRes.appliedCount}`);

    // Seed Admin, BoD, and Staff actors
    const { rows: deptRows } = await client.query(
      `select department_id::text as id, system_key from public.organization_departments where is_active = true`,
    );
    const deptRecId = deptRows.find((d) => d.system_key === "RECRUITMENT")?.id ?? deptRows[0].id;
    const deptBodId = deptRows.find((d) => d.system_key === "MANAGEMENT_BOD")?.id ?? deptRecId;

    await client.query(
      `insert into auth.users (id, email) values
         ($1::uuid, 'admin425@hrpartner.vn'),
         ($2::uuid, 'bod425@hrpartner.vn'),
         ($3::uuid, 'staff425@hrpartner.vn')`,
      [ADMIN.sub, BOD.sub, STAFF.sub],
    );
    await client.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values
         ($1::uuid, $2::uuid, $3, true, true, 1),
         ($4::uuid, $5::uuid, $6, true, true, 1),
         ($7::uuid, $8::uuid, $9, true, true, 1)`,
      [ADMIN.uid, ADMIN.sub, ADMIN.name, BOD.uid, BOD.sub, BOD.name, STAFF.uid, STAFF.sub, STAFF.name],
    );
    for (const [u, empCode, deptId] of [
      [ADMIN, "HRP42501", deptRecId],
      [BOD, "HRP42502", deptBodId],
      [STAFF, "HRP42503", deptRecId],
    ]) {
      const personId = nextUuid();
      await client.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
         values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
        [personId, empCode, u.name],
      );
      await client.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'm425 seed')`,
        [u.uid, personId],
      );
      await client.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'm425 seed')`,
        [personId, deptId],
      );
    }
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, started_at, assigned_by_app_user_id)
       select g.group_id, $1::uuid, now() - interval '1 day', $1::uuid
         from public.authz_user_groups g
        where g.is_system_admin = true`,
      [ADMIN.uid],
    );
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, started_at, assigned_by_app_user_id)
       select g.group_id, $1::uuid, now() - interval '1 day', $2::uuid
         from public.authz_user_groups g
        where g.code = 'LEAVE_BOD_APPROVER'`,
      [BOD.uid, ADMIN.uid],
    );

    // Seed team, project, recruiter for directory & referral tests
    await client.query(
      `insert into public.teams (team_id, code, display_name) values ($1::uuid, 'M425_TEAM', 'Team M425')`,
      [TEAM_ID],
    );
    await client.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Dự án M425', true, 1)`,
      [PRJ_ID],
    );
    await client.query(
      `insert into public.recruiters (recruiter_id, display_name, active, version)
       values ($1::uuid, 'NVTD M425', true, 1)`,
      [REC_ID],
    );
    await client.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', '2025-01-01', true)`,
      [REC_ID],
    );
    await client.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, '2025-01-01', true)`,
      [REC_ID, TEAM_ID],
    );

    // Seed an existing unlinked canonical worker profile matching EXISTING_PROFILE.cccd
    await client.query(
      `insert into public.worker_profiles (
         worker_id, worker_code, identity_status, national_id_normalized, national_id_kind,
         display_name, display_name_norm, phone, version
       ) values (
         $1::uuid, $2, 'PENDING_VERIFICATION', $3, 'CCCD_12',
         $4, public.worker_identity_normalize_name($4), null, 1
       )`,
      [EXISTING_PROFILE.workerId, EXISTING_PROFILE.workerCode, EXISTING_PROFILE.cccd, EXISTING_PROFILE.displayName],
    );
  });

  after(async () => {
    await client?.end().catch(() => {});
    await admin?.end().catch(() => {});
    if (serverStarted && pgCtl) {
      spawnSync(pgCtl, ["-D", dataDir, "-m", "fast", "-w", "stop"], {
        encoding: "utf8",
        windowsHide: true,
        stdio: "ignore",
      });
    }
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. Migration hygiene, Group B FORCE RLS, ACLs, and S0-T1-C security postconditions", async () => {
    const sqlText = await readFile(path.join(MIGRATION_DIR, WORKER_GUEST_SELF_REGISTRATION_MIGRATION_NAME), "utf8");
    assert.equal(sqlText.includes("\r"), false, "strict LF (CR=0)");
    assert.equal(sqlText.includes("@"), false, "zero literal '@' characters");
    assert.equal(/\bsavepoint\b/i.test(sqlText), false, "zero SAVEPOINT");
    assert.equal(/\balter\s+default\s+privileges\b/i.test(sqlText), false, "zero ALTER DEFAULT PRIVILEGES");
    assert.equal(/\bdrop\b[\s\S]{0,60}\bcascade\b/i.test(sqlText), false, "zero DROP CASCADE");

    // Check Group B table hardening
    const { rows: [tbl] } = await client.query(
      `select c.relrowsecurity as rls, c.relforcerowsecurity as force_rls,
              (select count(*)::int from pg_catalog.pg_policy p where p.polrelid = c.oid) as policy_count
         from pg_catalog.pg_class c
        where c.oid = 'public.worker_self_registration_intents'::pg_catalog.regclass`,
    );
    assert.deepEqual(tbl, { rls: true, force_rls: true, policy_count: 0 });

    for (const role of ["public", "anon", "authenticated", "service_role"]) {
      const { rows: [priv] } = await client.query(
        `select (
           pg_catalog.has_table_privilege($1, 'public.worker_self_registration_intents', 'SELECT') or
           pg_catalog.has_table_privilege($1, 'public.worker_self_registration_intents', 'INSERT') or
           pg_catalog.has_table_privilege($1, 'public.worker_self_registration_intents', 'UPDATE') or
           pg_catalog.has_table_privilege($1, 'public.worker_self_registration_intents', 'DELETE')
         ) as any_priv`,
        [role],
      );
      assert.equal(priv.any_priv, false, `${role} must have 0 table grants on worker_self_registration_intents`);
    }

    // RPC ACLs
    for (const sig of WORKER_GUEST_SELF_REGISTRATION_RPC_SIGNATURES) {
      const { rows: [row] } = await client.query(
        `select p.prosecdef as secdef,
                ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as sp_ok,
                pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc
           from pg_catalog.pg_proc p
          where p.oid = $1::pg_catalog.regprocedure`,
        [sig],
      );
      assert.deepEqual(row, { secdef: true, sp_ok: true, pub: false, anon: false, auth: false, svc: true }, sig);
    }

    for (const sig of WORKER_GUEST_SELF_REGISTRATION_INTERNAL_SIGNATURES) {
      const { rows: [row] } = await client.query(
        `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc
           from pg_catalog.pg_proc p
          where p.oid = $1::pg_catalog.regprocedure`,
        [sig],
      );
      assert.deepEqual(row, { pub: false, anon: false, auth: false, svc: false }, sig);
    }

    // Full S0-T1-C postcondition check
    const { rows: appliedRows } = await client.query("select version from public.schema_migrations");
    const appliedSet = new Set(appliedRows.map((r) => r.version));
    const s0Sql = await readFile(path.join(MIGRATION_DIR, S0_T1_C_MIGRATION_NAME), "utf8");
    const post = await verifyS0T1CSecurityPostconditions(client, s0Sql, buildS0T1CAppliedFlags(appliedSet));
    assert.equal(post.ok, true, post.details ? JSON.stringify(post.details) : "S0-T1-C postcondition must pass");
  });

  it("2. Self-register WITHOUT CCCD creates LEGACY_UNVERIFIED profile, GT-XXXXXXXX, and 0 CRM leads", async () => {
    const begin = await svcRpc(
      client,
      "worker_account_self_register_begin",
      "$1::text, $2::text, $3::text, $4::text, $5::text",
      [GUEST_NO_CCCD.displayName, GUEST_NO_CCCD.phone, GUEST_NO_CCCD.username, null, "idem-guest-no-cccd-1"],
    );
    assert.ok(begin.intent_id);
    assert.match(begin.intent_token, /^[a-f0-9]{64}$/);
    assert.match(begin.internal_login_code, /^nld_[a-f0-9]{32}$/);
    assert.equal(begin.internal_email, `${begin.internal_login_code}@hrpartner.vn`);
    assert.equal(begin.display_name, GUEST_NO_CCCD.expectedDisplayName);
    assert.equal(begin.registration_phone, GUEST_NO_CCCD.phone);
    assert.equal(begin.login_username, GUEST_NO_CCCD.username);
    assert.equal(begin.cccd_normalized, null);

    // Simulate GoTrue user + session creation
    await client.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      GUEST_NO_CCCD.authSub,
      begin.internal_email,
    ]);
    await client.query(
      "insert into auth.sessions (id, user_id, created_at) values ($1::uuid, $2::uuid, now() + interval '5 seconds')",
      [GUEST_NO_CCCD.sessionId, GUEST_NO_CCCD.authSub],
    );

    // Wrong token must fail with 42501
    const badTok = await trySvcRpc(
      client,
      "worker_account_self_register_finalize",
      "$1::uuid, $2::text, $3::uuid",
      [begin.intent_id, "0".repeat(64), GUEST_NO_CCCD.authSub],
    );
    assert.equal(badTok.ok, false);
    assert.equal(badTok.code, "42501");

    const fin = await svcRpc(
      client,
      "worker_account_self_register_finalize",
      "$1::uuid, $2::text, $3::uuid",
      [begin.intent_id, begin.intent_token, GUEST_NO_CCCD.authSub],
    );
    GUEST_NO_CCCD.accountId = fin.worker_account_id;
    GUEST_NO_CCCD.appUserId = fin.app_user_id;
    GUEST_NO_CCCD.workerId = fin.worker_id;
    GUEST_NO_CCCD.workerCode = fin.worker_code;
    GUEST_NO_CCCD.internalCode = begin.internal_login_code;
    GUEST_NO_CCCD.referralCode = fin.referral_code;

    assert.equal(fin.account_origin, "SELF_REGISTERED");
    assert.equal(fin.login_username, GUEST_NO_CCCD.username);
    assert.equal(fin.registration_phone, GUEST_NO_CCCD.phone);
    assert.match(fin.worker_code, /^NLD-[0-9]{7,}$/);
    assert.match(fin.referral_code, /^GT-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{8}$/);
    assert.equal(fin.cccd_masked, null);
    assert.equal(fin.cccd_last4, null);

    // Verify worker_profiles state
    const { rows: [wp] } = await client.query(
      `select identity_status, national_id_kind, national_id_normalized, phone
         from public.worker_profiles where worker_id = $1::uuid`,
      [fin.worker_id],
    );
    assert.deepEqual(wp, {
      identity_status: "LEGACY_UNVERIFIED",
      national_id_kind: null,
      national_id_normalized: null,
      phone: GUEST_NO_CCCD.phone,
    });

    // Verify ZERO CRM leads created
    const { rows: [crmCount] } = await client.query(
      `select (select count(*)::int from public.crm_contacts) as contacts,
              (select count(*)::int from public.crm_care_cycles) as cycles`,
    );
    assert.deepEqual(crmCount, { contacts: 0, cycles: 0 });

    // Cannot overwrite APPLIED intent via fail
    const failAfter = await svcRpc(
      client,
      "worker_account_self_register_fail",
      "$1::uuid, $2::text, $3::text",
      [begin.intent_id, begin.intent_token, "LATE_ERROR"],
    );
    assert.deepEqual(failAfter, { ok: false, intent_id: begin.intent_id, state: "APPLIED" });
  });

  it("3. Self-register WITH CCCD creates PENDING_VERIFICATION and can link existing unlinked profile", async () => {
    const begin = await svcRpc(
      client,
      "worker_account_self_register_begin",
      "$1::text, $2::text, $3::text, $4::text, $5::text",
      [GUEST_WITH_CCCD.displayName, GUEST_WITH_CCCD.phone, GUEST_WITH_CCCD.username, GUEST_WITH_CCCD.cccd, "idem-guest-cccd-1"],
    );
    await client.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      GUEST_WITH_CCCD.authSub,
      begin.internal_email,
    ]);
    const fin = await svcRpc(
      client,
      "worker_account_self_register_finalize",
      "$1::uuid, $2::text, $3::uuid",
      [begin.intent_id, begin.intent_token, GUEST_WITH_CCCD.authSub],
    );
    GUEST_WITH_CCCD.accountId = fin.worker_account_id;
    GUEST_WITH_CCCD.workerId = fin.worker_id;
    GUEST_WITH_CCCD.workerCode = fin.worker_code;
    GUEST_WITH_CCCD.internalCode = begin.internal_login_code;
    GUEST_WITH_CCCD.referralCode = fin.referral_code;

    assert.equal(fin.account_origin, "SELF_REGISTERED");
    assert.equal(fin.cccd_masked, "********2502");
    assert.equal(fin.cccd_last4, "2502");
    assert.match(fin.referral_code, /^GT-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{8}$/);

    const { rows: [wp] } = await client.query(
      `select identity_status, national_id_kind, national_id_normalized
         from public.worker_profiles where worker_id = $1::uuid`,
      [fin.worker_id],
    );
    assert.deepEqual(wp, {
      identity_status: "PENDING_VERIFICATION",
      national_id_kind: "CCCD_12",
      national_id_normalized: GUEST_WITH_CCCD.cccd,
    });

    // Linking existing unlinked canonical profile matching CCCD
    const linkAuthSub = nextUuid();
    const beginLink = await svcRpc(
      client,
      "worker_account_self_register_begin",
      "$1::text, $2::text, $3::text, $4::text, $5::text",
      [EXISTING_PROFILE.displayName, "0933445566", "linked.guest", EXISTING_PROFILE.cccd, null],
    );
    await client.query("insert into auth.users (id, email) values ($1::uuid, $2)", [linkAuthSub, beginLink.internal_email]);
    const finLink = await svcRpc(
      client,
      "worker_account_self_register_finalize",
      "$1::uuid, $2::text, $3::uuid",
      [beginLink.intent_id, beginLink.intent_token, linkAuthSub],
    );
    assert.equal(finLink.worker_id, EXISTING_PROFILE.workerId);
    assert.equal(finLink.worker_code, EXISTING_PROFILE.workerCode);

    const { rows: [linkedWp] } = await client.query(
      "select phone from public.worker_profiles where worker_id = $1::uuid",
      [EXISTING_PROFILE.workerId],
    );
    assert.equal(linkedWp.phone, "0933445566");

    // Still ZERO CRM leads created
    const { rows: [crmCount] } = await client.query(
      `select (select count(*)::int from public.crm_contacts) as contacts,
              (select count(*)::int from public.crm_care_cycles) as cycles`,
    );
    assert.deepEqual(crmCount, { contacts: 0, cycles: 0 });
  });

  it("4. Multi-identifier login resolves phone (+84 & 09), username, CCCD, and worker_code", async () => {
    for (const ident of [
      GUEST_NO_CCCD.phone,
      "+84912345678",
      GUEST_NO_CCCD.username,
      GUEST_NO_CCCD.username.toUpperCase(),
      GUEST_NO_CCCD.workerCode,
    ]) {
      const res = await svcRpc(client, "worker_account_resolve_login_identifier", "$1::text", [ident]);
      assert.equal(res.found, true, `Expected login match for ${ident}`);
      assert.equal(res.internal_login_code, GUEST_NO_CCCD.internalCode, ident);
      assert.equal(res.auth_email, `${GUEST_NO_CCCD.internalCode}@hrpartner.vn`, ident);
      assert.equal(res.account_state, "ACTIVE", ident);
      assert.equal(res.enabled, true, ident);
    }

    for (const ident of [GUEST_WITH_CCCD.cccd, GUEST_WITH_CCCD.phone, GUEST_WITH_CCCD.username, GUEST_WITH_CCCD.workerCode]) {
      const res = await svcRpc(client, "worker_account_resolve_login_identifier", "$1::text", [ident]);
      assert.equal(res.found, true, `Expected login match for ${ident}`);
      assert.equal(res.internal_login_code, GUEST_WITH_CCCD.internalCode, ident);
    }
  });

  it("5. Null-safe session, profile, status, referrals creation, self-referral guard & BI referral list", async () => {
    const sess = await svcRpc(
      client,
      "worker_account_verify_session",
      "$1::uuid, $2::uuid",
      [GUEST_NO_CCCD.authSub, GUEST_NO_CCCD.sessionId],
    );
    assert.equal(sess.ok, true);
    assert.equal(sess.is_worker, true);
    assert.equal(sess.account_origin, "SELF_REGISTERED");
    assert.equal(sess.registration_phone, GUEST_NO_CCCD.phone);
    assert.equal(sess.login_username, GUEST_NO_CCCD.username);
    assert.equal(sess.referral_code, GUEST_NO_CCCD.referralCode);
    assert.equal(sess.cccd_masked, null);
    assert.equal(sess.cccd_last4, null);

    const prof = await svcRpc(
      client,
      "worker_portal_get_profile",
      "$1::uuid, $2::uuid",
      [GUEST_NO_CCCD.authSub, GUEST_NO_CCCD.appUserId],
    );
    assert.equal(prof.account_origin, "SELF_REGISTERED");
    assert.equal(prof.registration_phone, GUEST_NO_CCCD.phone);
    assert.equal(prof.login_username, GUEST_NO_CCCD.username);
    assert.equal(prof.referral_code, GUEST_NO_CCCD.referralCode);
    assert.equal(prof.cccd_masked, null);
    assert.equal(prof.cccd_last4, null);
    assert.equal(prof.verified_episode_count, 0);

    const status = await svcRpc(
      client,
      "worker_account_get_profile_status",
      "$1::uuid, $2::uuid, $3::uuid",
      [ADMIN.sub, ADMIN.uid, GUEST_NO_CCCD.workerId],
    );
    assert.equal(status.existing_account.account_origin, "SELF_REGISTERED");
    assert.equal(status.existing_account.registration_phone, GUEST_NO_CCCD.phone);
    assert.equal(status.existing_account.referral_code, GUEST_NO_CCCD.referralCode);
    assert.equal(status.existing_account.cccd_masked, null);
    assert.equal(status.existing_account.cccd_last4, null);

    // Self-referral using own registration_phone is blocked
    const selfRef = await trySvcRpc(
      client,
      "worker_portal_create_referral_v1",
      "$1::uuid, $2::uuid, $3::text, $4::text, $5::uuid, $6::text, $7::text",
      [
        GUEST_NO_CCCD.authSub,
        GUEST_NO_CCCD.appUserId,
        "Tự Giới Thiệu",
        GUEST_NO_CCCD.phone,
        null,
        null,
        "self_ref_idem_key_0001",
      ],
    );
    assert.equal(selfRef.ok, false);
    assert.equal(selfRef.code, "22023");
    assert.match(selfRef.message, /WORKER_REFERRAL_SELF_FORBIDDEN/);

    // Immediate referral creation succeeds with 0 episodes and NULL CCCD
    const createdRef = await svcRpc(
      client,
      "worker_portal_create_referral_v1",
      "$1::uuid, $2::uuid, $3::text, $4::text, $5::uuid, $6::text, $7::text",
      [
        GUEST_NO_CCCD.authSub,
        GUEST_NO_CCCD.appUserId,
        "Bạn Được Giới Thiệu",
        "0909888777",
        null,
        "Bạn cùng quê",
        "guest_ref_idem_key_0001",
      ],
    );
    assert.equal(createdRef.idempotent_replay, false);
    assert.equal(createdRef.referral.candidate_name, "Bạn Được Giới Thiệu");

    const refList = await svcRpc(
      client,
      "worker_portal_get_referrals_v1",
      "$1::uuid, $2::uuid, $3::int, $4::int",
      [GUEST_NO_CCCD.authSub, GUEST_NO_CCCD.appUserId, 20, 0],
    );
    assert.equal(refList.referral_code, GUEST_NO_CCCD.referralCode);
    assert.equal(refList.account_origin, "SELF_REGISTERED");
    assert.equal(refList.registration_phone, GUEST_NO_CCCD.phone);
    assert.equal(refList.cccd_masked, null);
    assert.equal(refList.total, 1);

    const biList = await svcRpc(
      client,
      "worker_portal_bi_list_referrals_v1",
      "$1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::text, $7::int, $8::int",
      [ADMIN.sub, ADMIN.uid, null, null, null, GUEST_NO_CCCD.phone, 20, 0],
    );
    assert.equal(biList.total, 1);
    assert.equal(biList.items[0].referred_by_account_origin, "SELF_REGISTERED");
    assert.equal(biList.items[0].referred_by_registration_phone, GUEST_NO_CCCD.phone);
    assert.equal(biList.items[0].referred_by_login_username, GUEST_NO_CCCD.username);
    assert.equal(biList.items[0].referred_by_cccd_masked, null);
    assert.equal(biList.items[0].referred_by_cccd_last4, null);
  });

  it("6. Validation errors, duplicate PT409 conflicts, fail/retry, and table CHECK invariants", async () => {
    const cases = [
      [["A", "0911111222", "valid.user1", null, null], "22023", /WORKER_DISPLAY_NAME_INVALID/],
      [["Nguyễn Hợp Lệ", "12345", "valid.user2", null, null], "22023", /WORKER_PHONE_INVALID/],
      [["Nguyễn Hợp Lệ", "0911111223", "0911111223", null, null], "22023", /WORKER_USERNAME_INVALID/],
      [["Nguyễn Hợp Lệ", "0911111224", "valid.user3", "000000000000", null], "22023", /WORKER_CCCD_INVALID/],
      [["Nguyễn Hợp Lệ", GUEST_NO_CCCD.phone, "unique.user1", null, null], "PT409", /WORKER_PHONE_TAKEN/],
      [["Nguyễn Hợp Lệ", "0911111225", GUEST_NO_CCCD.username, null, null], "PT409", /WORKER_USERNAME_TAKEN/],
      [["Nguyễn Hợp Lệ", "0911111226", "unique.user2", GUEST_WITH_CCCD.cccd, null], "PT409", /WORKER_CCCD_TAKEN/],
    ];
    for (const [params, expectedCode, expectedRe] of cases) {
      const r = await trySvcRpc(
        client,
        "worker_account_self_register_begin",
        "$1::text, $2::text, $3::text, $4::text, $5::text",
        params,
      );
      assert.equal(r.ok, false, `Expected failure for ${JSON.stringify(params)}`);
      assert.equal(r.code, expectedCode, r.message);
      assert.match(r.message, expectedRe);
    }

    // Fail intent frees phone/username/cccd for retry
    const retryBegin = await svcRpc(
      client,
      "worker_account_self_register_begin",
      "$1::text, $2::text, $3::text, $4::text, $5::text",
      ["Nguyễn Thử Lại", "0966777888", "retry.user", "001200042577", "idem-retry-1"],
    );
    const failed = await svcRpc(
      client,
      "worker_account_self_register_fail",
      "$1::uuid, $2::text, $3::text",
      [retryBegin.intent_id, retryBegin.intent_token, "AUTH_CREATE_FAILED"],
    );
    assert.deepEqual(failed, { ok: true, intent_id: retryBegin.intent_id, state: "FAILED" });

    const retryAgain = await svcRpc(
      client,
      "worker_account_self_register_begin",
      "$1::text, $2::text, $3::text, $4::text, $5::text",
      ["Nguyễn Thử Lại", "0966777888", "retry.user", "001200042577", "idem-retry-1"],
    );
    assert.notEqual(retryAgain.intent_id, retryBegin.intent_id);
    await svcRpc(
      client,
      "worker_account_self_register_fail",
      "$1::uuid, $2::text, $3::text",
      [retryAgain.intent_id, retryAgain.intent_token, "CLEANUP"],
    );

    // Table CHECK invariants: ADMIN_PROVISIONED still requires CCCD & provision_intent_id;
    // SELF_REGISTERED requires login_username & registration_phone.
    await assert.rejects(
      client.query(
        `insert into public.worker_accounts (
           internal_login_code, account_origin, display_name, account_state, cccd_normalized, cccd_last4, provision_intent_id
         ) values ('nld_42500000000000000000000000000091', 'ADMIN_PROVISIONED', 'Bad Admin', 'PROVISIONING', null, null, null)`,
      ),
      (err) => err?.code === "23514",
    );
    await assert.rejects(
      client.query(
        `insert into public.worker_accounts (
           internal_login_code, account_origin, display_name, account_state, cccd_normalized, cccd_last4, login_username, registration_phone
         ) values ('nld_42500000000000000000000000000092', 'SELF_REGISTERED', 'Bad Guest', 'PROVISIONING', null, null, null, '0955111222')`,
      ),
      (err) => err?.code === "23514",
    );
    await assert.rejects(
      client.query(
        `insert into public.worker_accounts (
           internal_login_code, account_origin, display_name, account_state, cccd_normalized, cccd_last4, login_username, registration_phone
         ) values ('nld_42500000000000000000000000000093', 'SELF_REGISTERED', 'Bad Guest', 'PROVISIONING', null, null, 'bad.guest', null)`,
      ),
      (err) => err?.code === "23514",
    );
  });

  it("7. Directory filter includes CCCD-less SELF_REGISTERED account & Admin/BoD backfills CCCD NULL -> 12 digits", async () => {
    // Link a submitted episode without CCCD to GUEST_NO_CCCD's worker profile
    const subId = nextUuid();
    const candId = nextUuid();
    const entryId = nextUuid();
    await client.query("begin");
    try {
      await client.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
      await client.query(
        "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
        [subId, ADMIN.uid],
      );
      await client.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
           employee_code, worker_details, recruiter_id, team_id, provider_type, labor_type, worker_id
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, '2026-12-01'::date,
           'hrp-2026-004250', $6::jsonb, $7::uuid, $8::uuid, 'hrp', 'TEMPORARY', $9::uuid
         )`,
        [
          entryId,
          subId,
          candId,
          ADMIN.uid,
          PRJ_ID,
          JSON.stringify({
            display_name: GUEST_NO_CCCD.expectedDisplayName,
            date_of_birth: { state: "unknown" },
            national_id: { state: "omitted" },
            address: { state: "unknown" },
            phone: { state: "provided", value: GUEST_NO_CCCD.phone },
          }),
          REC_ID,
          TEAM_ID,
          GUEST_NO_CCCD.workerId,
        ],
      );
      await client.query(
        "update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = version + 1 where submission_id = $1::uuid",
        [subId],
      );
      await client.query("commit");
    } catch (err) {
      await client.query("rollback").catch(() => {});
      throw err;
    }

    const dirRes = await svcRpc(
      client,
      "worker_identity_list_workers_filtered",
      "$1::uuid, 'all', null, null, $2::text, null, 25, null, null, null, null, null, null, null, null, true, false, true",
      [ADMIN.uid, PRJ_ID],
    );
    assert.equal(dirRes.items.length, 1);
    assert.equal(dirRes.items[0].worker_account_origin, "SELF_REGISTERED");
    assert.equal(dirRes.items[0].worker_registration_phone, GUEST_NO_CCCD.phone);
    assert.equal(dirRes.items[0].worker_login_username, GUEST_NO_CCCD.username);
    assert.equal(dirRes.items[0].worker_account_has_cccd, false);

    // Unauthorized staff cannot backfill CCCD
    const denied = await trySvcRpc(
      client,
      "worker_account_correct_cccd_admin",
      "$1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::text",
      [STAFF.sub, STAFF.uid, GUEST_NO_CCCD.accountId, "001200042588", "Denied probe", "cccd-bf-denied"],
    );
    assert.equal(denied.ok, false);
    assert.equal(denied.code, "42501");

    // BoD backfills CCCD from NULL -> 12 digits
    const backfilled = await svcRpc(
      client,
      "worker_account_correct_cccd_admin",
      "$1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::text",
      [BOD.sub, BOD.uid, GUEST_NO_CCCD.accountId, "001200042588", "Bổ sung CCCD NLĐ tự đăng ký", "cccd-bf-bod-1"],
    );
    assert.equal(backfilled.ok, true);
    assert.equal(backfilled.previous_cccd_masked, null);
    assert.equal(backfilled.cccd_masked, "********2588");
    assert.equal(backfilled.cccd_last4, "2588");
    assert.equal(backfilled.identity_status, "PENDING_VERIFICATION");

    // Login by newly backfilled CCCD now succeeds
    const cccdLogin = await svcRpc(client, "worker_account_resolve_login_identifier", "$1::text", ["001200042588"]);
    assert.equal(cccdLogin.found, true);
    assert.equal(cccdLogin.internal_login_code, GUEST_NO_CCCD.internalCode);
  });
});
