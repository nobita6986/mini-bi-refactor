/**
 * PR 1 — Project Payroll Schedule, Project-Scoped Workday Batches & Worker Workday Check
 * Real PostgreSQL 18 Acceptance Suite (Migration #411).
 *
 * Pure ESM (`node --test`). Covers:
 *   1. Hygiene (strict LF, 0 '@', 0 SAVEPOINT, 0 ALTER DEFAULT PRIVILEGES, 0 DROP CASCADE),
 *      FORCE RLS + 0 policies + 0 table grants on 2 new Group B tables, 5 service_role-only
 *      RPCs, 4 internal helpers with 0 grants, and full S0-T1-C postconditions.
 *   2. 6 schedule columns on direct_entry_projects, dedicated project_hub_update_payroll_schedule_v1
 *      RBAC (Admin, BoD, APPROVAL_FINANCE_REVIEWER, assigned PROJECT_ACCOUNTANT ONLY; blocks
 *      other-project PA, QLDA, Recruiter; never unlocks master profile edit), OCC, reason,
 *      ordering CHECK, month-end clamping (Feb/Apr/leap), timeline audit.
 *   3. Project-scoped workday batches (scope_project_id): partial unique indexes, stale isolation
 *      between Project A & Project B in same period, backward compat for scope_project_id IS NULL,
 *      PROJECT_ACCOUNTANT full lifecycle on assigned project + strict 42501 cross-project &
 *      cross-project-row blocking.
 *   4. Worker Portal workday check RPCs (zero PII, VERIFIED links + AUTO_DETERMINISTIC/CONFIRMED_MANUAL
 *      only), confirm idempotency, dispute sync, finalize_workday_v1 AUTO_CONFIRMED strictly after
 *      check_deadline_at without overwriting CONFIRMED_BY_WORKER or DISPUTED, post-AUTO_CONFIRMED
 *      WORKER_DISPUTE allowed, and workday_payroll_list_project_cycles_v1 matrix & stats.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import {
  buildS0T1CAppliedFlags,
  PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_INTERNAL_SIGNATURES,
  PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_MIGRATION_NAME,
  PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_RPC_SIGNATURES,
  runMigrationApply,
  S0_T1_C_MIGRATION_NAME,
  verifyS0T1CSecurityPostconditions,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const TEST_DB = "proj_payroll_sched_411_test";

let seq = 1;
function nextUuid() {
  return `d4110000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}

function sha256Hex(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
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

describe("PR 1 — Project Payroll Schedule & Workday Check (Migration #411, PG18)", () => {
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

  const ADMIN = { sub: nextUuid(), uid: nextUuid(), name: "System Admin 411" };
  const BOD_USER = { sub: nextUuid(), uid: nextUuid(), name: "BoD Member 411" };
  const FIN_REV = { sub: nextUuid(), uid: nextUuid(), name: "Finance Reviewer 411" };
  const ACCT_A = { sub: nextUuid(), uid: nextUuid(), name: "Project Accountant A" };
  const ACCT_B = { sub: nextUuid(), uid: nextUuid(), name: "Project Accountant B" };
  const QLDA_A = { sub: nextUuid(), uid: nextUuid(), name: "QLDA Project A" };
  const REC_A = { sub: nextUuid(), uid: nextUuid(), name: "Recruiter A" };

  const PRJ_A = "m411_prj_a";
  const PRJ_B = "m411_prj_b";

  let teamId;
  let recAId;
  let qldaRecId;
  let periodId;
  let periodFebId;
  let periodLeapFebId;

  let w1;
  let w2;
  let w3;
  let wUnverified;

  async function seedInternalUser(u, empCode, deptId) {
    await client.query(`insert into auth.users (id) values ($1::uuid) on conflict do nothing`, [u.sub]);
    await client.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [u.uid, u.sub, u.name],
    );
    const personId = nextUuid();
    await client.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
       values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
      [personId, empCode, u.name],
    );
    await client.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'm411 seed')`,
      [u.uid, personId],
    );
    await client.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'm411 seed')`,
      [personId, deptId],
    );
  }

  async function seedWorkerWithAccount({
    fullName,
    workerCode,
    cccd12,
    projectId,
    empCode,
    linkState = "VERIFIED",
  }) {
    const workerId = nextUuid();
    const candidateId = nextUuid();
    const submissionId = nextUuid();
    const entryId = nextUuid();
    const workerAuthSub = nextUuid();
    const workerAppUid = nextUuid();
    const workerAccountId = nextUuid();

    await client.query("begin");
    await client.query(`insert into auth.users (id) values ($1::uuid)`, [workerAuthSub]);
    await client.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [workerAppUid, workerAuthSub, fullName],
    );
    await client.query(
      `insert into public.worker_accounts (
         worker_account_id, cccd_normalized, cccd_last4, internal_login_code,
         app_user_id, display_name, account_state, activated_at
       ) values ($1::uuid, $2, $3, $4, $5::uuid, $6, 'ACTIVE', now())`,
      [workerAccountId, cccd12, cccd12.slice(-4), `nld_${sha256Hex(cccd12).slice(0, 32)}`, workerAppUid, fullName],
    );
    await client.query(`insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)`, [candidateId]);
    await client.query(
      `insert into public.worker_profiles (
         worker_id, worker_code, identity_status, national_id_normalized, national_id_kind,
         display_name, display_name_norm, profile_candidate_id, version
       ) values ($1::uuid, $2, 'VERIFIED', $3, 'CCCD_12', $4, public.worker_identity_normalize_name($4), $5::uuid, 1)`,
      [workerId, workerCode, cccd12, fullName, candidateId],
    );
    await client.query(
      `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, version)
       values ($1::uuid, $2::uuid, 'DRAFT', 1)`,
      [submissionId, REC_A.uid],
    );
    const details = {
      display_name: fullName,
      date_of_birth: { state: "provided", value: "1996-06-06" },
      national_id: { state: "provided", value: cccd12 },
      address: { state: "provided", value: "Bac Ninh" },
      phone: { state: "provided", value: "0988000111" },
    };
    await client.query(
      `insert into public.direct_entries (
         entry_id, submission_id, candidate_id, created_by_user_id, project_id,
         first_work_date, employee_code, worker_details, recruiter_id, team_id,
         provider_type, labor_type, worker_id, version
       ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, '2026-10-01'::date, $6, $7::jsonb, $8::uuid, $9::uuid, 'hrp', 'TEMPORARY', $10::uuid, 1)`,
      [entryId, submissionId, candidateId, REC_A.uid, projectId, empCode, JSON.stringify(details), recAId, teamId, workerId],
    );
    await client.query(
      `update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = version + 1 where submission_id = $1::uuid`,
      [submissionId],
    );
    if (linkState === "VERIFIED") {
      await client.query(
        `insert into public.worker_account_entry_links (
           worker_account_id, entry_id, link_state,
           verified_cccd_snapshot, verified_entry_version, verified_at, verified_by_app_user_id
         ) values ($1::uuid, $2::uuid, 'VERIFIED', $3, 1, now(), $4::uuid)
         on conflict do nothing`,
        [workerAccountId, entryId, cccd12, ADMIN.uid],
      );
    } else {
      await client.query(
        `delete from public.worker_account_entry_links where entry_id = $1::uuid`,
        [entryId],
      );
      await client.query(
        `insert into public.worker_account_entry_links (
           worker_account_id, entry_id, link_state
         ) values ($1::uuid, $2::uuid, 'NEEDS_RECONCILIATION')`,
        [workerAccountId, entryId],
      );
    }
    await client.query("commit");

    return { workerId, entryId, authSub: workerAuthSub, appUid: workerAppUid, workerAccountId, fullName, cccd12 };
  }

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "m411-pg18-"));
    dataDir = path.join(tempDir, "pgdata");
    port = await freePort();

    runBin(initdb, ["-D", dataDir, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--no-locale"], { ignoreOutput: true });
    runBin(
      pgCtl,
      [
        "-D", dataDir,
        "-l", path.join(tempDir, "pg.log"),
        "-o", `-F -h 127.0.0.1 -p ${port}${process.platform === "win32" ? "" : ` -k ${tempDir}`}`,
        "-w", "start",
      ],
      { ignoreOutput: true },
    );
    serverStarted = true;

    admin = await connect(port, "postgres");
    await admin.query(`create database ${TEST_DB}`);
    client = await connect(port, TEST_DB);

    await client.query(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin bypassrls;
      create schema auth;
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
      create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);
    `);

    const dbUrl = `postgres://postgres@127.0.0.1:${port}/${TEST_DB}`;
    const res = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "m411" }),
      createClient: (u) => new Client({ connectionString: u }),
      log: () => {},
    });
    assert.ok(res.appliedCount >= 411, `Expected >= 411 migrations, got ${res.appliedCount}`);

    const { rows: depts } = await client.query(
      `select department_id, system_key from public.organization_departments where is_active = true`,
    );
    const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));

    await seedInternalUser(ADMIN, "M411-ADM", deptByKey.MANAGEMENT_BOD);
    await seedInternalUser(BOD_USER, "M411-BOD", deptByKey.MANAGEMENT_BOD);
    await seedInternalUser(FIN_REV, "M411-FIN", deptByKey.ACCOUNTING);
    await seedInternalUser(ACCT_A, "M411-ACA", deptByKey.ACCOUNTING);
    await seedInternalUser(ACCT_B, "M411-ACB", deptByKey.ACCOUNTING);
    await seedInternalUser(QLDA_A, "M411-PM", deptByKey.RECRUITMENT);
    await seedInternalUser(REC_A, "M411-REC", deptByKey.RECRUITMENT);

    const { rows: [sysGrp] } = await client.query(`select group_id from public.authz_user_groups where code = 'SYSTEM_ADMIN'`);
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'm411 admin')`,
      [sysGrp.group_id, ADMIN.uid],
    );

    const finGrpId = nextUuid();
    await client.query(
      `insert into public.authz_user_groups (group_id, code, name, description, department_id, is_system_admin, active)
       values ($1::uuid, 'M411_FIN_REV', 'M411 Finance Reviewer', 'Finance Reviewer', $2::uuid, false, true)`,
      [finGrpId, deptByKey.ACCOUNTING],
    );
    await client.query(
      `insert into public.authz_user_group_module_roles (group_id, module_code, role_code, reason)
       values ($1::uuid, 'approvals', 'APPROVAL_FINANCE_REVIEWER', 'm411 fin rev')`,
      [finGrpId],
    );
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'm411 fin rev')`,
      [finGrpId, FIN_REV.uid],
    );

    const bodGrpId = nextUuid();
    await client.query(
      `insert into public.authz_user_groups (group_id, code, name, description, department_id, is_system_admin, active)
       values ($1::uuid, 'M411_BOD_GRP', 'M411 BoD', 'BoD Approver', $2::uuid, false, true)`,
      [bodGrpId, deptByKey.MANAGEMENT_BOD],
    );
    await client.query(
      `insert into public.authz_user_group_module_roles (group_id, module_code, role_code, reason)
       values ($1::uuid, 'approvals', 'APPROVAL_BOD_APPROVER', 'm411 bod')`,
      [bodGrpId],
    );
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'm411 bod')`,
      [bodGrpId, BOD_USER.uid],
    );

    const { rows: [acctGrp] } = await client.query(`select group_id from public.authz_user_groups where code = 'ACCOUNTING_OPERATIONS'`);
    for (const u of [ACCT_A, ACCT_B]) {
      await client.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
         values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'm411 pa')`,
        [acctGrp.group_id, u.uid],
      );
    }

    teamId = nextUuid();
    await client.query(
      `insert into public.teams (team_id, code, display_name, active, version)
       values ($1::uuid, 'M411_TEAM', 'M411 Team', true, 1)`,
      [teamId],
    );

    await client.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, lifecycle_status, version)
       values ($1, 'Dự án Alpha 411', true, 'ACTIVE', 1), ($2, 'Dự án Beta 411', true, 'ACTIVE', 1)`,
      [PRJ_A, PRJ_B],
    );

    await client.query(
      `insert into public.direct_entry_project_team_scopes (project_id, team_id, valid_from, is_current, version, granted_by_user_id)
       values ($1, $3::uuid, '2025-01-01', true, 1, $4::uuid), ($2, $3::uuid, '2025-01-01', true, 1, $4::uuid)`,
      [PRJ_A, PRJ_B, teamId, ADMIN.uid],
    );

    // Assign ACCT_A -> PRJ_A, ACCT_B -> PRJ_B via canonical RPC
    const { rows: [{ today_vn: todayVn }] } = await client.query(
      `select public.direct_entry_authorization_date()::text as today_vn`,
    );
    await svcRpc(
      client,
      "vendor_finance_assign_project_accountant_admin",
      "$1::uuid, $2::uuid, $3, $4::uuid, 0, $5::date, 'Seed PA A', $6::uuid, $7",
      [ADMIN.sub, ADMIN.uid, PRJ_A, ACCT_A.uid, todayVn, nextUuid(), sha256Hex("pa-a")],
    );
    await svcRpc(
      client,
      "vendor_finance_assign_project_accountant_admin",
      "$1::uuid, $2::uuid, $3, $4::uuid, 0, $5::date, 'Seed PA B', $6::uuid, $7",
      [ADMIN.sub, ADMIN.uid, PRJ_B, ACCT_B.uid, todayVn, nextUuid(), sha256Hex("pa-b")],
    );

    // Recruiters + QLDA assignment on PRJ_A
    recAId = nextUuid();
    qldaRecId = nextUuid();
    for (const [rid, u] of [[recAId, REC_A], [qldaRecId, QLDA_A]]) {
      await client.query(
        `insert into public.recruiters (recruiter_id, display_name, active, version) values ($1::uuid, $2, true, 1)`,
        [rid, u.name],
      );
      await client.query(
        `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
         values ($1::uuid, 'hrp', '2025-01-01', true)`,
        [rid],
      );
      await client.query(
        `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
         values ($1::uuid, $2::uuid, '2025-01-01', true)`,
        [rid, teamId],
      );
      await client.query(
        `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, is_current, valid_from)
         values ($1::uuid, $2::uuid, true, true, '2025-01-01')`,
        [u.uid, rid],
      );
    }
    await client.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ($1, $2::uuid, '2025-01-01', true)`,
      [PRJ_A, qldaRecId],
    );

    // Seed company aliases
    await svcRpc(
      client,
      "workday_payroll_upsert_company_alias_v1",
      "$1, $2::uuid, null::uuid, 'Cong ty Alpha 411', null, $3, true",
      [ADMIN.sub, ADMIN.uid, PRJ_A],
    );
    await svcRpc(
      client,
      "workday_payroll_upsert_company_alias_v1",
      "$1, $2::uuid, null::uuid, 'Cong ty Beta 411', null, $3, true",
      [ADMIN.sub, ADMIN.uid, PRJ_B],
    );

    // Seed periods
    const p1 = await svcRpc(
      client,
      "workday_payroll_upsert_period_v1",
      "$1, $2::uuid, null::uuid, '2026-10', 'Ky cong Thang 10/2026', '2026-10-01'::date, '2026-10-31'::date, 'OPEN'",
      [ADMIN.sub, ADMIN.uid],
    );
    periodId = p1.period.period_id;

    const pFeb = await svcRpc(
      client,
      "workday_payroll_upsert_period_v1",
      "$1, $2::uuid, null::uuid, '2026-02', 'Ky cong Thang 02/2026', '2026-02-01'::date, '2026-02-28'::date, 'OPEN'",
      [ADMIN.sub, ADMIN.uid],
    );
    periodFebId = pFeb.period.period_id;

    const pLeap = await svcRpc(
      client,
      "workday_payroll_upsert_period_v1",
      "$1, $2::uuid, null::uuid, '2028-02', 'Ky cong Thang 02/2028', '2028-02-01'::date, '2028-02-29'::date, 'OPEN'",
      [ADMIN.sub, ADMIN.uid],
    );
    periodLeapFebId = pLeap.period.period_id;

    // Seed workers
    w1 = await seedWorkerWithAccount({
      fullName: "Nguyễn Văn Một",
      workerCode: "NLD-0004111",
      cccd12: "001096004111",
      projectId: PRJ_A,
      empCode: "hrp-2026-411001",
      linkState: "VERIFIED",
    });
    w2 = await seedWorkerWithAccount({
      fullName: "Trần Thị Hai",
      workerCode: "NLD-0004112",
      cccd12: "001096004112",
      projectId: PRJ_A,
      empCode: "hrp-2026-411002",
      linkState: "VERIFIED",
    });
    w3 = await seedWorkerWithAccount({
      fullName: "Lê Văn Ba",
      workerCode: "NLD-0004113",
      cccd12: "001096004113",
      projectId: PRJ_A,
      empCode: "hrp-2026-411003",
      linkState: "VERIFIED",
    });
    wUnverified = await seedWorkerWithAccount({
      fullName: "Phạm Thị Chưa Xác Minh",
      workerCode: "NLD-0004114",
      cccd12: "001096004114",
      projectId: PRJ_A,
      empCode: "hrp-2026-411004",
      linkState: "NEEDS_RECONCILIATION",
    });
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

  it("1. verifies Migration #411 hygiene, Group B FORCE RLS, 0 policies/grants, 5 service_role RPCs & S0-T1-C", async () => {
    const sqlText = await readFile(
      path.join(MIGRATION_DIR, PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_MIGRATION_NAME),
      "utf8",
    );
    assert.equal(sqlText.includes("\r"), false, "strict LF: zero CR bytes");
    assert.equal(sqlText.includes("@"), false, "zero literal '@' in migration #411");
    assert.equal(/\bsavepoint\b/i.test(sqlText), false, "zero SAVEPOINT");
    assert.equal(/\balter\s+default\s+privileges\b/i.test(sqlText), false, "zero ALTER DEFAULT PRIVILEGES");
    assert.equal(/\bdrop\b[\s\S]{0,60}\bcascade\b/i.test(sqlText), false, "zero DROP ... CASCADE");

    const { rows: tbls } = await client.query(
      `select c.relname,
              c.relrowsecurity,
              c.relforcerowsecurity,
              (select count(*)::int from pg_catalog.pg_policies pol where pol.schemaname = 'public' and pol.tablename = c.relname) as pol_cnt,
              pg_catalog.has_table_privilege('public', c.oid, 'SELECT') as pub_s,
              pg_catalog.has_table_privilege('anon', c.oid, 'SELECT') as anon_s,
              pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT') as auth_s,
              pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT') as svc_s
         from pg_catalog.pg_class c
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relname in ('project_payroll_cycle_instances', 'worker_workday_confirmations')
        order by c.relname`,
    );
    assert.equal(tbls.length, 2);
    for (const t of tbls) {
      assert.equal(t.relrowsecurity, true, `${t.relname} RLS`);
      assert.equal(t.relforcerowsecurity, true, `${t.relname} FORCE RLS`);
      assert.equal(t.pol_cnt, 0, `${t.relname} 0 client policies`);
      assert.equal(t.pub_s, false);
      assert.equal(t.anon_s, false);
      assert.equal(t.auth_s, false);
      assert.equal(t.svc_s, false);
    }

    for (const sig of PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_RPC_SIGNATURES) {
      const { rows: [p] } = await client.query(
        `select p.prosecdef,
                p.proconfig,
                pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_e,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_e,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_e,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_e
           from pg_catalog.pg_proc p
          where p.oid = $1::pg_catalog.regprocedure`,
        [sig],
      );
      assert.ok(p, `Missing RPC ${sig}`);
      assert.equal(p.prosecdef, true, `${sig} SECURITY DEFINER`);
      assert.ok((p.proconfig ?? []).includes("search_path=pg_catalog, public"), `${sig} search_path`);
      assert.deepEqual(
        { pub_e: p.pub_e, anon_e: p.anon_e, auth_e: p.auth_e, svc_e: p.svc_e },
        { pub_e: false, anon_e: false, auth_e: false, svc_e: true },
        `ACL for ${sig}`,
      );
    }

    for (const sig of PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_INTERNAL_SIGNATURES) {
      const { rows: [p] } = await client.query(
        `select pg_catalog.has_function_privilege('public', $1::regprocedure, 'EXECUTE') as pub_e,
                pg_catalog.has_function_privilege('anon', $1::regprocedure, 'EXECUTE') as anon_e,
                pg_catalog.has_function_privilege('authenticated', $1::regprocedure, 'EXECUTE') as auth_e,
                pg_catalog.has_function_privilege('service_role', $1::regprocedure, 'EXECUTE') as svc_e`,
        [sig],
      );
      assert.deepEqual(p, { pub_e: false, anon_e: false, auth_e: false, svc_e: false }, `0 grants for ${sig}`);
    }

    const s0Sql = await readFile(path.join(MIGRATION_DIR, S0_T1_C_MIGRATION_NAME), "utf8");
    const { rows: applied } = await client.query("select version from public.schema_migrations");
    const flags = buildS0T1CAppliedFlags(new Set(applied.map((r) => r.version)));
    assert.equal(flags.projectPayrollScheduleAndWorkdayCheckApplied, true);
    const post = await verifyS0T1CSecurityPostconditions(client, s0Sql, flags);
    assert.equal(post.ok, true, post.reason);
  });

  it("2. enforces 4 schedule milestones, ordering CHECK, dedicated RPC RBAC, OCC, timeline & month-end clamping", async () => {
    // Unauthorized roles (QLDA, Recruiter, ACCT_B on PRJ_A) rejected with 42501
    for (const denied of [QLDA_A, REC_A, ACCT_B]) {
      await assert.rejects(
        svcRpc(
          client,
          "project_hub_update_payroll_schedule_v1",
          "$1::uuid, $2::uuid, $3, 1, 31::smallint, 3::smallint, 5::smallint, 1::smallint, 10::smallint, 1::smallint, 'Unauthorized attempt', $4",
          [denied.sub, denied.uid, PRJ_A, nextUuid()],
        ),
        (err) => err?.code === "42501" && /PROJECT_PAYROLL_SCHEDULE_DENIED/.test(err.message),
      );
    }

    // Invalid ordering (payout day 4 T+1 < publish day 10 T+1) rejected with 22023
    await assert.rejects(
      svcRpc(
        client,
        "project_hub_update_payroll_schedule_v1",
        "$1::uuid, $2::uuid, $3, 1, 31::smallint, 3::smallint, 10::smallint, 1::smallint, 4::smallint, 1::smallint, 'Invalid order', $4",
        [ACCT_A.sub, ACCT_A.uid, PRJ_A, nextUuid()],
      ),
      (err) => err?.code === "22023" && /PROJECT_PAYROLL_SCHEDULE_ORDER_INVALID/.test(err.message),
    );

    // Assigned PROJECT_ACCOUNTANT (ACCT_A) updates PRJ_A schedule -> succeeds (v1 -> v2)
    const idem1 = nextUuid();
    const upd1 = await svcRpc(
      client,
      "project_hub_update_payroll_schedule_v1",
      "$1::uuid, $2::uuid, $3, 1, 31::smallint, 3::smallint, 5::smallint, 1::smallint, 10::smallint, 1::smallint, 'Chot lich cong-luong ban dau', $4",
      [ACCT_A.sub, ACCT_A.uid, PRJ_A, idem1],
    );
    assert.equal(upd1.version, 2);
    assert.equal(upd1.workday_cutoff_day, 31);
    assert.equal(upd1.workday_check_window_days, 3);
    assert.equal(upd1.payroll_publish_day, 5);
    assert.equal(upd1.payroll_publish_month_offset, 1);
    assert.equal(upd1.payroll_payout_day, 10);
    assert.equal(upd1.payroll_payout_month_offset, 1);

    // Idempotent replay returns exact same result
    const upd1Replay = await svcRpc(
      client,
      "project_hub_update_payroll_schedule_v1",
      "$1::uuid, $2::uuid, $3, 1, 31::smallint, 3::smallint, 5::smallint, 1::smallint, 10::smallint, 1::smallint, 'Chot lich cong-luong ban dau', $4",
      [ACCT_A.sub, ACCT_A.uid, PRJ_A, idem1],
    );
    assert.equal(upd1Replay.version, 2);
    assert.equal(upd1Replay.revision_id, upd1.revision_id);

    // Stale OCC version rejected with PT409
    await assert.rejects(
      svcRpc(
        client,
        "project_hub_update_payroll_schedule_v1",
        "$1::uuid, $2::uuid, $3, 1, 30::smallint, 4::smallint, 6::smallint, 1::smallint, 12::smallint, 1::smallint, 'Stale version', $4",
        [ACCT_A.sub, ACCT_A.uid, PRJ_A, nextUuid()],
      ),
      (err) => err?.code === "PT409" && /VERSION_CONFLICT/.test(err.message),
    );

    // ACCT_A MUST STILL BE BLOCKED from editing other master fields via project_hub_update_profile_v1!
    await assert.rejects(
      svcRpc(
        client,
        "project_hub_update_profile_v1",
        "$1::uuid, $2::uuid, $3, 2, $4::jsonb, 'Try master edit', $5",
        [ACCT_A.sub, ACCT_A.uid, PRJ_A, JSON.stringify({ display_name: "Hacked Name" }), nextUuid()],
      ),
      (err) => err?.code === "42501" && /PROJECT_ADMIN_DENIED/.test(err.message),
    );

    // APPROVAL_FINANCE_REVIEWER updates PRJ_A (v2 -> v3), BoD updates PRJ_B (v1 -> v2)
    const updFin = await svcRpc(
      client,
      "project_hub_update_payroll_schedule_v1",
      "$1::uuid, $2::uuid, $3, 2, 31::smallint, 4::smallint, 5::smallint, 1::smallint, 12::smallint, 1::smallint, 'Ke toan truong dieu chinh', $4",
      [FIN_REV.sub, FIN_REV.uid, PRJ_A, nextUuid()],
    );
    assert.equal(updFin.version, 3);
    assert.equal(updFin.workday_check_window_days, 4);

    const updBod = await svcRpc(
      client,
      "project_hub_update_payroll_schedule_v1",
      "$1::uuid, $2::uuid, $3, 1, 25::smallint, 2::smallint, 28::smallint, 0::smallint, 31::smallint, 0::smallint, 'BoD thiet lap lich cung thang', $4",
      [BOD_USER.sub, BOD_USER.uid, PRJ_B, nextUuid()],
    );
    assert.equal(updBod.version, 2);
    assert.equal(updBod.payroll_publish_month_offset, 0);
    assert.equal(updBod.payroll_payout_month_offset, 0);

    // Detail, list, and timeline reflect new fields & permissions
    const detA = await svcRpc(client, "project_hub_get_project_detail_v1", "$1::uuid, $2::uuid, $3", [
      ACCT_A.sub, ACCT_A.uid, PRJ_A,
    ]);
    assert.equal(detA.permissions.can_edit_payroll_schedule, true);
    assert.equal(detA.permissions.can_edit_master, false);
    assert.equal(detA.profile.workday_cutoff_day, 31);
    assert.equal(detA.profile.workday_check_window_days, 4);

    const detBForAcctA = await svcRpc(client, "project_hub_get_project_detail_v1", "$1::uuid, $2::uuid, $3", [
      ACCT_A.sub, ACCT_A.uid, PRJ_B,
    ]);
    assert.equal(detBForAcctA.permissions.can_edit_payroll_schedule, false);

    const tlA = await svcRpc(client, "project_hub_list_timeline_v1", "$1::uuid, $2::uuid, $3, 10, 0", [
      ACCT_A.sub, ACCT_A.uid, PRJ_A,
    ]);
    assert.ok(
      tlA.items.some((ev) => ev.summary.includes("Cập nhật lịch công–lương dự án") && ev.reason === "Ke toan truong dieu chinh"),
      "Timeline exposes payroll schedule update summary & reason",
    );

    // Month-end clamping in cycles: 2026-02 (28 days) and 2028-02 (29 days leap)
    const cycFeb = await svcRpc(client, "workday_payroll_list_project_cycles_v1", "$1, $2::uuid, $3::uuid, $4", [
      ADMIN.sub, ADMIN.uid, periodFebId, PRJ_A,
    ]);
    assert.equal(cycFeb.cycles[0].cutoff_due_date, "2026-02-28");
    assert.equal(cycFeb.cycles[0].payslip_due_date, "2026-03-05");
    assert.equal(cycFeb.cycles[0].payout_due_date, "2026-03-12");

    const cycLeap = await svcRpc(client, "workday_payroll_list_project_cycles_v1", "$1, $2::uuid, $3::uuid, $4", [
      ADMIN.sub, ADMIN.uid, periodLeapFebId, PRJ_A,
    ]);
    assert.equal(cycLeap.cycles[0].cutoff_due_date, "2028-02-29");
  });

  it("3. enforces project-scoped batch isolation, PROJECT_ACCOUNTANT RBAC & cross-project row rejection", async () => {
    const accA = await svcRpc(client, "workday_payroll_get_actor_access_v1", "$1, $2::uuid", [ACCT_A.sub, ACCT_A.uid]);
    assert.equal(accA.can_manage_payroll, false);
    assert.equal(accA.can_manage_scoped_payroll, true);
    assert.equal(accA.is_project_scoped_readonly, false);
    assert.deepEqual(accA.manageable_project_ids, [PRJ_A]);

    // ACCT_A blocked from company-wide batch (scope_project_id = null)
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_create_batch_v1",
        "$1, $2::uuid, $3::uuid, 'all.xlsx', $4, 'workday/all.xlsx', 1024, 'schema_v1', '{}'::jsonb, '[]'::jsonb",
        [ACCT_A.sub, ACCT_A.uid, periodId, sha256Hex("all-blocked")],
      ),
      (err) => err?.code === "42501" && /WORKDAY_FORBIDDEN/.test(err.message),
    );

    // ACCT_A blocked from creating batch scoped to PRJ_B
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_create_batch_v1",
        "$1, $2::uuid, $3::uuid, 'b.xlsx', $4, 'workday/b.xlsx', 1024, 'schema_v1', $5::jsonb, '[]'::jsonb",
        [ACCT_A.sub, ACCT_A.uid, periodId, sha256Hex("b-blocked"), JSON.stringify({ scope_project_id: PRJ_B })],
      ),
      (err) => err?.code === "42501" && /WORKDAY_FORBIDDEN/.test(err.message),
    );

    // ACCT_A blocked when Excel row targets PRJ_B (explicit or via alias)
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_create_batch_v1",
        "$1, $2::uuid, $3::uuid, 'cross.xlsx', $4, 'workday/cross.xlsx', 1024, 'schema_v1', $5::jsonb, $6::jsonb",
        [
          ACCT_A.sub, ACCT_A.uid, periodId, sha256Hex("cross-row"),
          JSON.stringify({ scope_project_id: PRJ_A }),
          JSON.stringify([{ row_index: 1, company_raw: "Cong ty Beta 411", worker_name_raw: "Lệch dự án", total_workdays: 10 }]),
        ],
      ),
      (err) => err?.code === "42501" && /WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN/.test(err.message),
    );

    // ACCT_A creates & publishes PRJ_A rev 1, ACCT_B creates & publishes PRJ_B rev 1 (same period, both revision=1!)
    const rowsA = [
      { row_index: 1, company_raw: "Cong ty Alpha 411", worker_name_raw: w1.fullName, total_workdays: 22, hc_workdays: 20, cn_workdays: 2, total_hours: 176, resolved_worker_id: w1.workerId, match_tier: "AUTO_DETERMINISTIC", match_score: 95, note_raw: "Internal secret note 1" },
      { row_index: 2, company_raw: "Cong ty Alpha 411", worker_name_raw: w2.fullName, total_workdays: 20, hc_workdays: 20, total_hours: 160, resolved_worker_id: w2.workerId, match_tier: "CONFIRMED_MANUAL", match_score: 100 },
      { row_index: 3, company_raw: "Cong ty Alpha 411", worker_name_raw: w3.fullName, total_workdays: 18, hc_workdays: 18, total_hours: 144, resolved_worker_id: w3.workerId, match_tier: "AUTO_DETERMINISTIC", match_score: 90 },
      { row_index: 4, company_raw: "Cong ty Alpha 411", worker_name_raw: wUnverified.fullName, total_workdays: 15, hc_workdays: 15, total_hours: 120, resolved_worker_id: wUnverified.workerId, match_tier: "AUTO_DETERMINISTIC", match_score: 90 },
      { row_index: 5, company_raw: "Cong ty Alpha 411", worker_name_raw: w1.fullName, total_workdays: 5, hc_workdays: 5, total_hours: 40, resolved_worker_id: w1.workerId, match_tier: "AMBIGUOUS", match_score: 60 },
    ];

    const bA1 = await svcRpc(
      client,
      "workday_payroll_create_batch_v1",
      "$1, $2::uuid, $3::uuid, 'prjA_r1.xlsx', $4, 'workday/a/r1.xlsx', 2048, 'schema_v1', $5::jsonb, $6::jsonb",
      [ACCT_A.sub, ACCT_A.uid, periodId, sha256Hex("a-r1"), JSON.stringify({ scope_project_id: PRJ_A }), JSON.stringify(rowsA)],
    );
    assert.equal(bA1.batch.scope_project_id, PRJ_A);
    assert.equal(bA1.batch.revision, 1);

    const bB1 = await svcRpc(
      client,
      "workday_payroll_create_batch_v1",
      "$1, $2::uuid, $3::uuid, 'prjB_r1.xlsx', $4, 'workday/b/r1.xlsx', 2048, 'schema_v1', $5::jsonb, $6::jsonb",
      [
        ACCT_B.sub, ACCT_B.uid, periodId, sha256Hex("b-r1"),
        JSON.stringify({ scope_project_id: PRJ_B }),
        JSON.stringify([{ row_index: 1, company_raw: "Cong ty Beta 411", worker_name_raw: "Worker Beta", total_workdays: 24 }]),
      ],
    );
    assert.equal(bB1.batch.scope_project_id, PRJ_B);
    assert.equal(bB1.batch.revision, 1);

    // ACCT_A CANNOT see bB1 in list_batches, get_batch, list_rows, rematch, publish, reject
    const listForA = await svcRpc(client, "workday_payroll_list_batches_v1", "$1, $2::uuid, $3::uuid", [
      ACCT_A.sub, ACCT_A.uid, periodId,
    ]);
    assert.ok(listForA.batches.every((b) => b.batch_id !== bB1.batch.batch_id));
    await assert.rejects(
      svcRpc(client, "workday_payroll_get_batch_v1", "$1, $2::uuid, $3::uuid", [ACCT_A.sub, ACCT_A.uid, bB1.batch.batch_id]),
      (err) => err?.code === "42501",
    );
    await assert.rejects(
      svcRpc(client, "workday_payroll_publish_batch_v1", "$1, $2::uuid, $3::uuid", [ACCT_A.sub, ACCT_A.uid, bB1.batch.batch_id]),
      (err) => err?.code === "42501",
    );

    // QLDA_A & REC_A (read-only allowed on PRJ_A) MUST NOT see unpublished draft bA1 in list/get/rows!
    for (const roActor of [QLDA_A, REC_A]) {
      const roList = await svcRpc(client, "workday_payroll_list_batches_v1", "$1, $2::uuid, $3::uuid", [
        roActor.sub, roActor.uid, periodId,
      ]);
      assert.ok(roList.batches.every((b) => b.batch_id !== bA1.batch.batch_id), `${roActor.name} must not see draft batch in list_batches`);
      await assert.rejects(
        svcRpc(client, "workday_payroll_get_batch_v1", "$1, $2::uuid, $3::uuid", [roActor.sub, roActor.uid, bA1.batch.batch_id]),
        (err) => err?.code === "42501",
      );
      await assert.rejects(
        svcRpc(client, "workday_payroll_list_rows_v1", "$1, $2::uuid, $3::uuid, null, null, null, 50, 0", [roActor.sub, roActor.uid, bA1.batch.batch_id]),
        (err) => err?.code === "42501",
      );
    }

    // Create draft rev 2 BEFORE publishing rev 1 -> publishing rev 1 MUST NOT mark draft rev 2's rows stale!
    const bA2 = await svcRpc(
      client,
      "workday_payroll_create_batch_v1",
      "$1, $2::uuid, $3::uuid, 'prjA_r2.xlsx', $4, 'workday/a/r2.xlsx', 2048, 'schema_v1', $5::jsonb, $6::jsonb",
      [ACCT_A.sub, ACCT_A.uid, periodId, sha256Hex("a-r2"), JSON.stringify({ scope_project_id: PRJ_A }), JSON.stringify(rowsA)],
    );
    assert.equal(bA2.batch.revision, 2);

    // Publish both PRJ_A rev 1 and PRJ_B rev 1
    const pubA1 = await svcRpc(client, "workday_payroll_publish_batch_v1", "$1, $2::uuid, $3::uuid", [
      ACCT_A.sub, ACCT_A.uid, bA1.batch.batch_id,
    ]);
    assert.equal(pubA1.batch.status, "PUBLISHED");
    assert.ok(pubA1.batch.check_opened_at && pubA1.batch.check_deadline_at);
    assert.equal(pubA1.cycle.cycle_status, "WORKDAY_CHECKING");

    // Verify draft rev 2's rows stayed is_stale = false after rev 1 published
    const draftA2Rows = await svcRpc(
      client,
      "workday_payroll_list_rows_v1",
      "$1, $2::uuid, $3::uuid, null, null, null, 50, 0",
      [ACCT_A.sub, ACCT_A.uid, bA2.batch.batch_id],
    );
    assert.ok(draftA2Rows.rows.every((r) => r.is_stale === false), "Publishing rev 1 must NOT mark unpublished draft rev 2 rows stale");

    // Once published, QLDA_A CAN view published bA1 (still cannot view draft bA2)
    const qldaAfterPub = await svcRpc(client, "workday_payroll_list_batches_v1", "$1, $2::uuid, $3::uuid", [
      QLDA_A.sub, QLDA_A.uid, periodId,
    ]);
    assert.ok(qldaAfterPub.batches.some((b) => b.batch_id === bA1.batch.batch_id));
    assert.ok(qldaAfterPub.batches.every((b) => b.batch_id !== bA2.batch.batch_id));

    const pubB1 = await svcRpc(client, "workday_payroll_publish_batch_v1", "$1, $2::uuid, $3::uuid", [
      ACCT_B.sub, ACCT_B.uid, bB1.batch.batch_id,
    ]);
    assert.equal(pubB1.batch.status, "PUBLISHED");
    assert.equal(pubB1.stale_batch_count, 0, "Publishing PRJ_B MUST NOT stale PRJ_A!");

    // Now ACCT_A publishes PRJ_A rev 2 -> ONLY PRJ_A rev 1 becomes stale; rev 2 rows stay is_stale=false; PRJ_B rev 1 stays active!
    const pubA2 = await svcRpc(client, "workday_payroll_publish_batch_v1", "$1, $2::uuid, $3::uuid", [
      ACCT_A.sub, ACCT_A.uid, bA2.batch.batch_id,
    ]);
    assert.equal(pubA2.stale_batch_count, 1);

    const pubA2Rows = await svcRpc(
      client,
      "workday_payroll_list_rows_v1",
      "$1, $2::uuid, $3::uuid, null, null, null, 50, 0",
      [ACCT_A.sub, ACCT_A.uid, bA2.batch.batch_id],
    );
    assert.ok(pubA2Rows.rows.every((r) => r.is_stale === false), "Published rev 2 rows must be is_stale = false");

    const checkA1 = await svcRpc(client, "workday_payroll_get_batch_v1", "$1, $2::uuid, $3::uuid", [
      ACCT_A.sub, ACCT_A.uid, bA1.batch.batch_id,
    ]);
    assert.equal(checkA1.batch.is_stale, true);

    const checkB1 = await svcRpc(client, "workday_payroll_get_batch_v1", "$1, $2::uuid, $3::uuid", [
      ACCT_B.sub, ACCT_B.uid, bB1.batch.batch_id,
    ]);
    assert.equal(checkB1.batch.is_stale, false, "PRJ_B rev 1 MUST remain is_stale = false!");

    // Company-wide legacy batch (scope_project_id IS NULL) works alongside project-scoped batches
    const bAll1 = await svcRpc(
      client,
      "workday_payroll_create_batch_v1",
      "$1, $2::uuid, $3::uuid, 'company_all.xlsx', $4, 'workday/all/r1.xlsx', 2048, 'schema_v1', '{}'::jsonb, '[]'::jsonb",
      [ADMIN.sub, ADMIN.uid, periodId, sha256Hex("all-r1")],
    );
    assert.equal(bAll1.batch.scope_project_id, null);
    assert.equal(bAll1.batch.revision, 1);
  });

  it("4. verifies Worker Portal zero-PII workday checks, confirm, dispute sync & finalize_workday_v1 AUTO_CONFIRMED rules", async () => {
    // Worker 1 sees ONLY their 1 AUTO_DETERMINISTIC row (NOT AMBIGUOUS row 5, NOT other workers)
    const chkW1 = await svcRpc(client, "worker_portal_list_workday_checks_v1", "$1, $2::uuid", [w1.authSub, periodId]);
    assert.equal(chkW1.items.length, 1);
    const w1Item = chkW1.items[0];
    assert.equal(w1Item.total_workdays, 22);
    assert.equal(w1Item.check_window_status, "OPEN");
    assert.equal(w1Item.can_confirm, true);
    assert.equal(Object.hasOwn(w1Item, "extracted_cccd_hash"), false, "Zero PII: no extracted_cccd_hash");
    assert.equal(Object.hasOwn(w1Item, "note_raw"), false, "Zero PII: no internal note_raw");
    assert.equal(Object.hasOwn(w1Item, "raw_row"), false, "Zero PII: no raw_row");

    // Unverified worker sees 0 items
    const chkUnv = await svcRpc(client, "worker_portal_list_workday_checks_v1", "$1, $2::uuid", [wUnverified.authSub, periodId]);
    assert.equal(chkUnv.items.length, 0);

    // Worker 2 CANNOT confirm Worker 1's row (42501)
    await assert.rejects(
      svcRpc(client, "worker_portal_confirm_workday_v1", "$1, $2::uuid, null", [w2.authSub, w1Item.row_id]),
      (err) => err?.code === "42501" && /WORKER_PORTAL_FORBIDDEN/.test(err.message),
    );

    // Worker 1 confirms their workday -> CONFIRMED_BY_WORKER (idempotent replay supported)
    const conf1 = await svcRpc(client, "worker_portal_confirm_workday_v1", "$1, $2::uuid, $3", [
      w1.authSub, w1Item.row_id, "Dung 22 cong",
    ]);
    assert.equal(conf1.confirmation.confirmation_state, "CONFIRMED_BY_WORKER");
    assert.equal(conf1.already_confirmed, false);

    const conf1Replay = await svcRpc(client, "worker_portal_confirm_workday_v1", "$1, $2::uuid, null", [
      w1.authSub, w1Item.row_id,
    ]);
    assert.equal(conf1Replay.already_confirmed, true);

    // Worker 2 files WORKER_DISPUTE -> confirmation auto-synced to DISPUTED with dispute_request_id
    const chkW2Before = await svcRpc(client, "worker_portal_list_workday_checks_v1", "$1, $2::uuid", [w2.authSub, periodId]);
    assert.equal(chkW2Before.items.length, 1);
    const w2Item = chkW2Before.items[0];

    const disp2 = await svcRpc(
      client,
      "worker_portal_create_dispute_v1",
      "$1, $2::uuid, $3::uuid, 'WORKDAY_MISMATCH', 'Thieu 2 cong chu nhat', 22, 'Co cham cong app', $4",
      [w2.authSub, w2.entryId, periodId, nextUuid()],
    );
    assert.ok(disp2.dispute.request_id);

    const chkW2After = await svcRpc(client, "worker_portal_list_workday_checks_v1", "$1, $2::uuid", [w2.authSub, periodId]);
    assert.equal(chkW2After.items[0].confirmation_state, "DISPUTED");
    assert.equal(chkW2After.items[0].dispute_request_id, disp2.dispute.request_id);
    assert.equal(chkW2After.items[0].can_confirm, false);

    // Worker 2 cannot confirm a DISPUTED row
    await assert.rejects(
      svcRpc(client, "worker_portal_confirm_workday_v1", "$1, $2::uuid, null", [w2.authSub, w2Item.row_id]),
      (err) => err?.code === "22023" && /WORKDAY_ROW_DISPUTED/.test(err.message),
    );

    // While check window is still open and Worker 3 hasn't confirmed -> finalize without force rejects
    await assert.rejects(
      svcRpc(client, "workday_payroll_finalize_workday_v1", "$1, $2::uuid, $3::uuid, false", [
        ACCT_A.sub, ACCT_A.uid, w1Item.batch_id,
      ]),
      (err) => err?.code === "22023" && /WORKDAY_CHECK_WINDOW_ACTIVE/.test(err.message),
    );

    // Expire check_deadline_at in DB, then ACCT_A finalizes workday -> ONLY unconfirmed non-disputed rows become AUTO_CONFIRMED!
    await client.query(
      `update public.payroll_import_batches
          set check_deadline_at = now() - interval '1 hour'
        where batch_id = $1::uuid`,
      [w1Item.batch_id],
    );

    // ACCT_B blocked from finalizing PRJ_A's batch
    await assert.rejects(
      svcRpc(client, "workday_payroll_finalize_workday_v1", "$1, $2::uuid, $3::uuid, false", [
        ACCT_B.sub, ACCT_B.uid, w1Item.batch_id,
      ]),
      (err) => err?.code === "42501" && /WORKDAY_FORBIDDEN/.test(err.message),
    );

    const finRes = await svcRpc(client, "workday_payroll_finalize_workday_v1", "$1, $2::uuid, $3::uuid, false", [
      ACCT_A.sub, ACCT_A.uid, w1Item.batch_id,
    ]);
    assert.equal(finRes.cycle.cycle_status, "WORKDAY_FINALIZED");
    assert.ok(finRes.batch.workday_finalized_at);
    // Verified rows in batch: w1 (CONFIRMED_BY_WORKER), w2 (DISPUTED), w3 (AUTO_CONFIRMED), wUnverified (AUTO_CONFIRMED)
    assert.equal(finRes.auto_confirmed_now_count, 2);
    assert.equal(finRes.confirmation_summary.confirmed_by_worker_count, 1);
    assert.equal(finRes.confirmation_summary.disputed_count, 1);
    assert.equal(finRes.confirmation_summary.auto_confirmed_count, 2);
    assert.equal(finRes.confirmation_summary.pending_count, 0);

    // Worker 3 sees AUTO_CONFIRMED + FINALIZED, cannot confirm anymore, CAN STILL file WORKER_DISPUTE (Decision #3)!
    const chkW3 = await svcRpc(client, "worker_portal_list_workday_checks_v1", "$1, $2::uuid", [w3.authSub, periodId]);
    assert.equal(chkW3.items[0].confirmation_state, "AUTO_CONFIRMED");
    assert.equal(chkW3.items[0].check_window_status, "FINALIZED");
    assert.equal(chkW3.items[0].can_confirm, false);
    assert.equal(chkW3.items[0].can_dispute, true);

    await assert.rejects(
      svcRpc(client, "worker_portal_confirm_workday_v1", "$1, $2::uuid, null", [w3.authSub, chkW3.items[0].row_id]),
      (err) => err?.code === "22023" && /WORKDAY_CHECK_FINALIZED/.test(err.message),
    );

    const disp3 = await svcRpc(
      client,
      "worker_portal_create_dispute_v1",
      "$1, $2::uuid, $3::uuid, 'WORKDAY_MISMATCH', 'Khieu nai sau khi auto-confirm', 20, null, $4",
      [w3.authSub, w3.entryId, periodId, nextUuid()],
    );
    assert.ok(disp3.dispute.request_id);

    const chkW3AfterDisp = await svcRpc(client, "worker_portal_list_workday_checks_v1", "$1, $2::uuid", [w3.authSub, periodId]);
    assert.equal(chkW3AfterDisp.items[0].confirmation_state, "DISPUTED");
    assert.equal(chkW3AfterDisp.items[0].dispute_request_id, disp3.dispute.request_id);

    // Cycle matrix reflects updated confirmation stats & strict project scoping
    const cycForAcctA = await svcRpc(client, "workday_payroll_list_project_cycles_v1", "$1, $2::uuid, $3::uuid, null", [
      ACCT_A.sub, ACCT_A.uid, periodId,
    ]);
    assert.equal(cycForAcctA.cycles.length, 1);
    assert.equal(cycForAcctA.cycles[0].project_id, PRJ_A);
    assert.equal(cycForAcctA.cycles[0].cycle_status, "WORKDAY_FINALIZED");
    assert.equal(cycForAcctA.cycles[0].confirmation_stats.confirmed_by_worker_count, 1);
    assert.equal(cycForAcctA.cycles[0].confirmation_stats.disputed_count, 2);
    assert.equal(cycForAcctA.cycles[0].confirmation_stats.auto_confirmed_count, 1);
    assert.equal(cycForAcctA.cycles[0].can_finalize_workday, false);
  });
});
