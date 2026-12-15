/**
 * Workday Payroll & Reconciliation Phase 3 — Real PostgreSQL 18 Acceptance Suite.
 *
 * Pure ESM (`node --test`). Covers Migration #353:
 *   1. Hygiene, FORCE RLS, 0 client policies/grants, 20 service_role RPCs, 7 internal helpers.
 *   2. Independent `workday_recon_periods`, `payroll_company_aliases`, `payroll_recruiter_aliases` (`SYSTEM_POOL`).
 *   3. Immutable `workday_recon_policies` versioning & rule operator CHECK + trigger (`55000`).
 *   4. Batch creation, alias resolution, rematch (preserving `CONFIRMED_MANUAL`), publish marking prior revision `is_stale = true`.
 *   5. `workday_payroll_get_matching_context_v1` (same-name disambiguation, `TEMPORARY_LOAN` episode, SHA-256 `national_id_hash`, attendance dates) & 0 `extracted_cccd_hash` exposure in `list_rows`.
 *   6. RBAC isolation: Recruiter / QLDA read-only on own project, `42501` on out-of-scope project and all write RPCs.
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
  runMigrationApply,
  WORKDAY_PAYROLL_PHASE3_INTERNAL_SIGNATURES,
  WORKDAY_PAYROLL_PHASE3_MIGRATION_NAME,
  WORKDAY_PAYROLL_PHASE3_RPC_SIGNATURES,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const TEST_DB = "workday_payroll_phase3_test";

let seq = 1;
function nextUuid() {
  return `c3000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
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

describe("Workday Payroll & Reconciliation Phase 3 (PostgreSQL 18)", () => {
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

  const ADMIN = { sub: nextUuid(), uid: nextUuid(), name: "System Admin" };
  const FIN_A = { sub: nextUuid(), uid: nextUuid(), name: "Finance Admin A" };
  const QLDA_A = { sub: nextUuid(), uid: nextUuid(), name: "QLDA Alpha" };
  const REC_A = { sub: nextUuid(), uid: nextUuid(), name: "Recruiter A" };
  const REC_B = { sub: nextUuid(), uid: nextUuid(), name: "Recruiter B" };
  const STAFF_UNPRIV = { sub: nextUuid(), uid: nextUuid(), name: "Unprivileged Staff" };
  const PARTNER_U = { sub: nextUuid(), uid: nextUuid(), name: "Partner Blocked" };

  const PRJ_A = "wd_p3_prj_a";
  const PRJ_B = "wd_p3_prj_b";

  let recAId;
  let recBId;
  let teamAId;
  let worker1Id;
  let worker2Id;
  let periodId;
  let batchRev1Id;
  let batchRev2Id;

  async function seedUser(u, empCode, deptId) {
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
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'phase3 seed link')`,
      [u.uid, personId],
    );
    await client.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'phase3 seed dept')`,
      [personId, deptId],
    );
  }

  async function seedWorkerAndEntry({
    workerId,
    workerCode,
    fullName,
    cccd12,
    projectId,
    recruiterId,
    createdByUid,
    firstWorkDate,
    empCode,
    assignmentKind = "STANDARD",
    loanHomeEntryId = null,
  }) {
    const candidateId = nextUuid();
    const submissionId = nextUuid();
    const entryId = nextUuid();

    await client.query("begin");
    await client.query(`insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)`, [candidateId]);
    await client.query(
      `insert into public.worker_profiles (
         worker_id, worker_code, identity_status, national_id_normalized, national_id_kind,
         display_name, display_name_norm, profile_candidate_id, version
       ) values ($1::uuid, $2, 'VERIFIED', $3, 'CCCD_12', $4, public.worker_identity_normalize_name($4), $5::uuid, 1)
       on conflict (worker_id) do nothing`,
      [workerId, workerCode, cccd12, fullName, candidateId],
    );
    await client.query(
      `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, version)
       values ($1::uuid, $2::uuid, 'DRAFT', 1)`,
      [submissionId, createdByUid],
    );
    const details = {
      display_name: fullName,
      date_of_birth: { state: "provided", value: "1995-05-05" },
      national_id: { state: "provided", value: cccd12 },
      address: { state: "provided", value: "Bac Ninh" },
      phone: { state: "provided", value: "0988111222" },
    };
    await client.query(
      `insert into public.direct_entries (
         entry_id, submission_id, candidate_id, created_by_user_id, project_id,
         first_work_date, employee_code, worker_details, recruiter_id, team_id,
         provider_type, labor_type, worker_id, assignment_kind, loan_home_entry_id, version
       ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date, $7, $8::jsonb, $9::uuid, $10::uuid, 'hrp', 'TEMPORARY', $11::uuid, $12, $13::uuid, 1)`,
      [
        entryId,
        submissionId,
        candidateId,
        createdByUid,
        projectId,
        firstWorkDate,
        empCode,
        JSON.stringify(details),
        recruiterId,
        teamAId,
        workerId,
        assignmentKind,
        loanHomeEntryId,
      ],
    );
    await client.query(
      `update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = 2 where submission_id = $1::uuid`,
      [submissionId],
    );
    await client.query("commit");
    return entryId;
  }

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "workday-p3-pg-"));
    dataDir = path.join(tempDir, "data");
    port = await freePort();

    runBin(initdb, ["-D", dataDir, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--no-locale"], { ignoreOutput: true });
    runBin(pgCtl, [
      "-D", dataDir,
      "-l", path.join(tempDir, "pg.log"),
      "-w", "-o", `-F -k "" -h 127.0.0.1 -p ${port}`,
      "start",
    ], { ignoreOutput: true });
    serverStarted = true;

    admin = await connect(port, "postgres");
    await admin.query(`create database ${TEST_DB}`);

    client = await connect(port, TEST_DB);
    await client.query(
      "create role anon nologin; create role authenticated nologin;"
        + " create role service_role nologin bypassrls;"
        + " create schema auth; create table auth.users (id uuid primary key);"
        + " create table public.schema_migrations (version text primary key, checksum text not null, applied_at timestamptz not null default now());",
    );

    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({
        databaseUrl: `postgresql://postgres@127.0.0.1:${port}/${TEST_DB}`,
        projectRef: "local",
        usesPooler: false,
      }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: console.error,
    });

    const { rows: deptRows } = await client.query(
      `select department_id::text as id, system_key from public.organization_departments where is_active = true order by system_key nulls last`,
    );
    const deptRecId = deptRows.find((d) => d.system_key === "RECRUITMENT")?.id ?? deptRows[0].id;
    const deptAcctId = deptRows.find((d) => d.system_key === "ACCOUNTING")?.id ?? deptRows[0].id;

    for (const [u, code, dept] of [
      [ADMIN, "HRP7001", deptRecId],
      [FIN_A, "HRP7002", deptAcctId],
      [QLDA_A, "HRP7003", deptRecId],
      [REC_A, "HRP7004", deptRecId],
      [REC_B, "HRP7005", deptRecId],
      [STAFF_UNPRIV, "HRP7006", deptRecId],
      [PARTNER_U, "PART701", deptRecId],
    ]) {
      await seedUser(u, code, dept);
    }

    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, started_at, assigned_by_app_user_id)
       select g.group_id, $1::uuid, now() - interval '1 day', $1::uuid
         from public.authz_user_groups g
        where g.is_system_admin = true`,
      [ADMIN.uid],
    );

    // Grant APPROVAL_FINANCE_REVIEWER to FIN_A
    const finGrp = nextUuid();
    await client.query(
      `insert into public.authz_user_groups (group_id, code, name, department_id, team_id, is_system_admin, active)
       values ($1::uuid, 'GRP_WD_FIN', 'Workday Finance', $2::uuid, null, false, true)`,
      [finGrp, deptAcctId],
    );
    await client.query(
      `insert into public.authz_user_group_module_roles (group_id, module_code, role_code, started_at, reason)
       values ($1::uuid, 'approvals', 'APPROVAL_FINANCE_REVIEWER', now() - interval '1 day', 'phase3 fin role')`,
      [finGrp],
    );
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, started_at, assigned_by_app_user_id)
       values ($1::uuid, $2::uuid, now() - interval '1 day', $3::uuid)`,
      [finGrp, FIN_A.uid, ADMIN.uid],
    );

    // Partner user
    await client.query(`insert into public.vendors (vendor_id, display_name, active, version) values ('vnd_wd_p3', 'Vendor WD P3', true, 1)`);
    await client.query(
      `update public.partner_accounts set app_user_id = $1::uuid, username = 'partner.wd.p3', account_state = 'ACTIVE', activated_at = now(), must_change_password = false where vendor_id = 'vnd_wd_p3'`,
      [PARTNER_U.uid],
    );

    // Projects, Teams, Recruiters, and QLDA_A -> PRJ_A
    await client.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Cong ty Alpha VN', true, 1), ($2, 'Cong ty Beta Tech', true, 1)`,
      [PRJ_A, PRJ_B],
    );

    teamAId = nextUuid();
    await client.query(
      `insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'WD_TEAM_A', 'Workday Team A', true)`,
      [teamAId],
    );
    recAId = nextUuid();
    recBId = nextUuid();
    const recQldaId = nextUuid();
    await client.query(
      `insert into public.recruiters (recruiter_id, display_name, active)
       values ($1::uuid, 'Rec A', true), ($2::uuid, 'Rec B', true), ($3::uuid, 'QLDA Alpha Rec', true)`,
      [recAId, recBId, recQldaId],
    );
    await client.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, is_current, valid_from)
       values ($1::uuid, $2::uuid, true, true, '2026-01-01'),
              ($3::uuid, $4::uuid, true, true, '2026-01-01'),
              ($5::uuid, $6::uuid, true, true, '2026-01-01')`,
      [REC_A.uid, recAId, REC_B.uid, recBId, QLDA_A.uid, recQldaId],
    );
    await client.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', '2026-01-01', true),
              ($2::uuid, 'hrp', '2026-01-01', true),
              ($3::uuid, 'hrp', '2026-01-01', true)`,
      [recAId, recBId, recQldaId],
    );
    await client.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, '2026-01-01', true),
              ($3::uuid, $2::uuid, '2026-01-01', true),
              ($4::uuid, $2::uuid, '2026-01-01', true)`,
      [recAId, teamAId, recBId, recQldaId],
    );
    await client.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ($1, $2::uuid, '2026-01-01', true)`,
      [PRJ_A, recQldaId],
    );

    // Seed two same-name workers ("Nguyen Van An") in PRJ_A under REC_A vs REC_B, plus TEMPORARY_LOAN to PRJ_B for worker1
    worker1Id = nextUuid();
    worker2Id = nextUuid();
    const entry1Id = await seedWorkerAndEntry({
      workerId: worker1Id,
      workerCode: "NLD-0000101",
      fullName: "Nguyễn Văn An",
      cccd12: "001095000101",
      projectId: PRJ_A,
      recruiterId: recAId,
      createdByUid: REC_A.uid,
      firstWorkDate: "2026-10-01",
      empCode: "hrp-2026-000101",
    });
    await seedWorkerAndEntry({
      workerId: worker2Id,
      workerCode: "NLD-0000102",
      fullName: "Nguyễn Văn An",
      cccd12: "001095000102",
      projectId: PRJ_A,
      recruiterId: recBId,
      createdByUid: REC_B.uid,
      firstWorkDate: "2026-10-05",
      empCode: "hrp-2026-000102",
    });
    const loanEntryId = await seedWorkerAndEntry({
      workerId: worker1Id,
      workerCode: "NLD-0000101",
      fullName: "Nguyễn Văn An",
      cccd12: "001095000101",
      projectId: PRJ_B,
      recruiterId: recAId,
      createdByUid: REC_A.uid,
      firstWorkDate: "2026-10-12",
      empCode: "hrp-2026-000103",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: entry1Id,
    });

    // Seed attendance check-in event in PRJ_B for worker1 loan episode
    const waId = nextUuid();
    await client.query(
      `insert into public.worker_accounts (
         worker_account_id, cccd_normalized, cccd_last4, internal_login_code, display_name, account_state
       ) values ($1::uuid, '001095000101', '0101', 'nld_bbbbbbbbbbbbbbbbbbbbbbbbbbbb0101', 'Nguyễn Văn An', 'PROVISIONING')`,
      [waId],
    );
    await client.query(
      `insert into public.worker_attendance_events (
         worker_account_id, entry_id, employee_code_snapshot, project_id, project_version_snapshot,
         punch_type, shift_business_date, recorded_at, latitude, longitude, accuracy_meters, gps_captured_at,
         project_latitude_snapshot, project_longitude_snapshot, radius_meters_used, distance_meters_exact,
         client_request_id, request_fingerprint
       ) values (
         $1::uuid, $2::uuid, 'hrp-2026-000103', $3, 1,
         'CHECK_IN', '2026-10-14', '2026-10-14T01:00:00Z', 21.0, 105.8, 10.0, '2026-10-14T01:00:00Z',
         21.0, 105.8, 500, 12.5, $4::uuid, $5
       )`,
      [waId, loanEntryId, PRJ_B, nextUuid(), sha256Hex("att-1")],
    );
  });

  after(async () => {
    await client?.end().catch(() => {});
    await admin?.end().catch(() => {});
    if (serverStarted && dataDir) {
      spawnSync(pgCtl, ["-D", dataDir, "-m", "immediate", "stop"], { windowsHide: true, stdio: "ignore" });
    }
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. enforces hygiene, FORCE RLS, ACL, and blocks external/unprivileged actors", async () => {
    const sqlBuf = await readFile(path.join(MIGRATION_DIR, WORKDAY_PAYROLL_PHASE3_MIGRATION_NAME));
    assert.equal(sqlBuf.includes(13), false, "#353 must contain 0 CR bytes");
    assert.equal(sqlBuf.includes(64), false, "#353 must contain 0 @ bytes");

    const { rows: tbls } = await client.query(
      `select c.relname, c.relrowsecurity, c.relforcerowsecurity,
              (select count(*)::int from pg_policies pol where pol.schemaname = 'public' and pol.tablename = c.relname) as pol_cnt
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relname in (
            'workday_recon_periods', 'payroll_company_aliases', 'payroll_recruiter_aliases',
            'workday_recon_policies', 'payroll_import_batches', 'payroll_import_rows',
            'payroll_import_row_metrics'
          )`,
    );
    assert.equal(tbls.length, 7);
    for (const t of tbls) {
      assert.equal(t.relrowsecurity, true);
      assert.equal(t.relforcerowsecurity, true);
      assert.equal(t.pol_cnt, 0);
    }

    for (const sig of WORKDAY_PAYROLL_PHASE3_RPC_SIGNATURES) {
      const { rows: [p] } = await client.query(
        `select pg_catalog.has_function_privilege('public', $1::regprocedure, 'EXECUTE') as pub_e,
                pg_catalog.has_function_privilege('anon', $1::regprocedure, 'EXECUTE') as anon_e,
                pg_catalog.has_function_privilege('authenticated', $1::regprocedure, 'EXECUTE') as auth_e,
                pg_catalog.has_function_privilege('service_role', $1::regprocedure, 'EXECUTE') as svc_e`,
        [sig],
      );
      assert.deepEqual(p, { pub_e: false, anon_e: false, auth_e: false, svc_e: true }, `ACL for ${sig}`);
    }
    for (const sig of WORKDAY_PAYROLL_PHASE3_INTERNAL_SIGNATURES) {
      const { rows: [p] } = await client.query(
        `select pg_catalog.has_function_privilege('public', $1::regprocedure, 'EXECUTE') as pub_e,
                pg_catalog.has_function_privilege('service_role', $1::regprocedure, 'EXECUTE') as svc_e`,
        [sig],
      );
      assert.deepEqual(p, { pub_e: false, svc_e: false }, `0 grants for internal ${sig}`);
    }

    for (const blocked of [PARTNER_U, STAFF_UNPRIV]) {
      await assert.rejects(
        svcRpc(client, "workday_payroll_get_actor_access_v1", "$1, $2::uuid", [blocked.sub, blocked.uid]),
        (err) => err?.code === "42501" && /WORKDAY_FORBIDDEN|APPROVAL_FORBIDDEN/.test(err.message),
      );
    }
  });

  it("2. manages independent workday_recon_periods, company aliases, and recruiter aliases incl. SYSTEM_POOL", async () => {
    const pRes = await svcRpc(
      client,
      "workday_payroll_upsert_period_v1",
      "$1, $2::uuid, null::uuid, '2026-10', 'Ky cong Thang 10/2026', '2026-10-01'::date, '2026-10-31'::date, 'OPEN'",
      [FIN_A.sub, FIN_A.uid],
    );
    periodId = pRes.period.period_id;
    assert.equal(pRes.period.status, "OPEN");

    // Verify independent of finance_accounting_periods
    const { rows: [finPerCount] } = await client.query(
      `select count(*)::int as cnt from public.finance_accounting_periods where period_code = '2026-10'`,
    );
    assert.equal(finPerCount.cnt, 0);

    const ca1 = await svcRpc(
      client,
      "workday_payroll_upsert_company_alias_v1",
      "$1, $2::uuid, null::uuid, 'Công ty TNHH Alpha (VN)', null, $3, true",
      [FIN_A.sub, FIN_A.uid, PRJ_A],
    );
    assert.equal(ca1.alias.normalized_alias, "cong ty tnhh alpha vn");
    assert.equal(ca1.alias.project_id, PRJ_A);

    const ra1 = await svcRpc(
      client,
      "workday_payroll_upsert_recruiter_alias_v1",
      "$1, $2::uuid, null::uuid, 'Nhân viên A (TĐ)', null, $3::uuid, $4, null, true",
      [FIN_A.sub, FIN_A.uid, REC_A.uid, recAId],
    );
    assert.equal(ra1.alias.normalized_alias, "nhan vien a td");
    assert.equal(ra1.alias.app_user_id, REC_A.uid);

    const raPool = await svcRpc(
      client,
      "workday_payroll_upsert_recruiter_alias_v1",
      "$1, $2::uuid, null::uuid, 'Nguồn MKT Chung', null, null::uuid, null, 'SYSTEM_POOL', true",
      [FIN_A.sub, FIN_A.uid],
    );
    assert.equal(raPool.alias.pool_code, "SYSTEM_POOL");
  });

  it("3. enforces immutable workday_recon_policies versioning and rule operator CHECK", async () => {
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_create_policy_version_v1",
        "$1, $2::uuid, $3, 'TEMPORARY', '2026-10-01'::date, null::date, 1, 0, 300000, $4::jsonb",
        [FIN_A.sub, FIN_A.uid, PRJ_A, JSON.stringify([{ rule_code: "BAD", label: "Bad", metric: "total_workdays", operator: "==", threshold: 10 }])],
      ),
      (err) => err?.code === "22023" && /WORKDAY_INVALID_POLICY/.test(err.message),
    );

    const v1 = await svcRpc(
      client,
      "workday_payroll_create_policy_version_v1",
      "$1, $2::uuid, $3, 'TEMPORARY', '2026-10-01'::date, null::date, 25, 6, 350000, $4::jsonb",
      [FIN_A.sub, FIN_A.uid, PRJ_A, JSON.stringify([{ rule_code: "MIN_DAYS", label: "Toi thieu 15 cong", metric: "total_workdays", operator: ">=", threshold: 15 }])],
    );
    assert.equal(v1.policy.version, 1);
    assert.equal(v1.policy.is_active, true);

    const v2 = await svcRpc(
      client,
      "workday_payroll_create_policy_version_v1",
      "$1, $2::uuid, $3, 'TEMPORARY', '2026-10-15'::date, null::date, 25, 6, 360000, $4::jsonb",
      [FIN_A.sub, FIN_A.uid, PRJ_A, JSON.stringify([{ rule_code: "MIN_DAYS", label: "Toi thieu 18 cong", metric: "total_workdays", operator: ">=", threshold: 18 }])],
    );
    assert.equal(v2.policy.version, 2);

    const activePols = await svcRpc(client, "workday_payroll_list_policies_v1", "$1, $2::uuid, $3, true", [FIN_A.sub, FIN_A.uid, PRJ_A]);
    assert.equal(activePols.policies.length, 1);
    assert.equal(activePols.policies[0].version, 2);

    // Direct SQL mutation on rules or DELETE blocked with 55000
    await assert.rejects(
      client.query(`update public.workday_recon_policies set cutoff_start_day = 10 where policy_id = $1::uuid`, [v2.policy.policy_id]),
      (err) => err?.code === "55000",
    );
    await assert.rejects(
      client.query(`delete from public.workday_recon_policies where policy_id = $1::uuid`, [v1.policy.policy_id]),
      (err) => err?.code === "55000",
    );
  });

  it("4. creates batches, resolves aliases, preserves manual match on rematch, and marks prior published revision stale", async () => {
    const cccdHash1 = sha256Hex("001095000101");
    const rowsRev1 = [
      {
        row_index: 1,
        company_raw: "Công ty TNHH Alpha (VN)",
        worker_name_raw: "Nguyễn Văn An",
        extracted_cccd_hash: cccdHash1,
        join_date: "2026-10-01",
        recruiter_raw: "Nhân viên A (TĐ)",
        prev_month_workdays: 2,
        hc_workdays: 20,
        cn_workdays: 2,
        holiday_workdays: 0,
        total_workdays: 22,
        total_hours: 176,
      },
      {
        row_index: 2,
        company_raw: "Công ty TNHH Alpha (VN)",
        worker_name_raw: "Nguyễn Văn An",
        join_date: "2026-10-05",
        recruiter_raw: "MKT",
        hc_workdays: 18,
        total_workdays: 18,
        total_hours: 144,
      },
      {
        row_index: 3,
        company_raw: "Cong ty Beta Unmapped",
        project_id: PRJ_B,
        worker_name_raw: "Nguyễn Văn An",
        join_date: "2026-10-12",
        recruiter_raw: "Nhân viên A (TĐ)",
        total_workdays: 12,
        total_hours: 96,
      },
    ];

    const b1 = await svcRpc(
      client,
      "workday_payroll_create_batch_v1",
      "$1, $2::uuid, $3::uuid, 't10_r1.xlsx', $4, 'workday/t10/r1.xlsx', 4096, 'schema_v1', '{}'::jsonb, $5::jsonb",
      [FIN_A.sub, FIN_A.uid, periodId, sha256Hex("file-r1"), JSON.stringify(rowsRev1)],
    );
    batchRev1Id = b1.batch.batch_id;
    assert.equal(b1.batch.revision, 1);
    assert.equal(b1.batch.summary_json.total_rows, 3);

    const listB1 = await svcRpc(
      client,
      "workday_payroll_list_rows_v1",
      "$1, $2::uuid, $3::uuid, null, null, null, 50, 0",
      [FIN_A.sub, FIN_A.uid, batchRev1Id],
    );
    assert.equal(listB1.rows[0].project_id, PRJ_A);
    assert.equal(listB1.rows[0].resolved_recruiter_user_id, REC_A.uid);
    assert.equal(listB1.rows[0].has_duplicate_name_in_project, true);
    assert.equal(listB1.rows[0].has_extracted_cccd, true);
    assert.equal(Object.hasOwn(listB1.rows[0], "extracted_cccd_hash"), false, "NEVER expose extracted_cccd_hash to readers");
    assert.equal(listB1.rows[1].recruiter_pool_code, "SYSTEM_POOL");
    assert.ok(listB1.rows[0].metrics.some((m) => m.metric_code === "PREV_MONTH_WORKDAYS" && m.business_month === "2026-09"));

    // Confirm row 1 manually, then rematch -> CONFIRMED_MANUAL must stay untouched while row 2 updates
    const conf = await svcRpc(
      client,
      "workday_payroll_confirm_row_match_v1",
      "$1, $2::uuid, $3::uuid, $4::uuid",
      [FIN_A.sub, FIN_A.uid, listB1.rows[0].row_id, worker1Id],
    );
    assert.equal(conf.row.match_tier, "CONFIRMED_MANUAL");

    await svcRpc(
      client,
      "workday_payroll_rematch_batch_v1",
      "$1, $2::uuid, $3::uuid, $4::jsonb",
      [
        FIN_A.sub,
        FIN_A.uid,
        batchRev1Id,
        JSON.stringify([
          { row_index: 1, resolved_worker_id: worker2Id, match_tier: "AMBIGUOUS", match_score: 50 },
          { row_index: 2, resolved_worker_id: worker2Id, match_tier: "AUTO_DETERMINISTIC", match_score: 88 },
          { row_index: 3, resolved_worker_id: worker1Id, match_tier: "AUTO_DETERMINISTIC", match_score: 92 },
        ]),
      ],
    );
    const afterRematch = await svcRpc(
      client,
      "workday_payroll_list_rows_v1",
      "$1, $2::uuid, $3::uuid, null, null, null, 50, 0",
      [FIN_A.sub, FIN_A.uid, batchRev1Id],
    );
    assert.equal(afterRematch.rows[0].match_tier, "CONFIRMED_MANUAL");
    assert.equal(afterRematch.rows[0].resolved_worker_id, worker1Id);
    assert.equal(afterRematch.rows[1].match_tier, "AUTO_DETERMINISTIC");

    // Publish rev 1, then create & publish rev 2 -> rev 1 & its rows become is_stale = true
    const pub1 = await svcRpc(client, "workday_payroll_publish_batch_v1", "$1, $2::uuid, $3::uuid", [
      FIN_A.sub, FIN_A.uid, batchRev1Id,
    ]);
    assert.equal(pub1.batch.status, "PUBLISHED");
    assert.equal(pub1.batch.is_stale, false);

    const b2 = await svcRpc(
      client,
      "workday_payroll_create_batch_v1",
      "$1, $2::uuid, $3::uuid, 't10_r2.xlsx', $4, 'workday/t10/r2.xlsx', 4096, 'schema_v1', '{}'::jsonb, $5::jsonb",
      [FIN_A.sub, FIN_A.uid, periodId, sha256Hex("file-r2"), JSON.stringify(rowsRev1)],
    );
    batchRev2Id = b2.batch.batch_id;
    assert.equal(b2.batch.revision, 2);

    const pub2 = await svcRpc(client, "workday_payroll_publish_batch_v1", "$1, $2::uuid, $3::uuid", [
      FIN_A.sub, FIN_A.uid, batchRev2Id,
    ]);
    assert.equal(pub2.stale_batch_count, 1);

    const rev1Batch = await svcRpc(client, "workday_payroll_get_batch_v1", "$1, $2::uuid, $3::uuid", [
      FIN_A.sub, FIN_A.uid, batchRev1Id,
    ]);
    assert.equal(rev1Batch.batch.is_stale, true);
    const rev1Rows = await svcRpc(
      client,
      "workday_payroll_list_rows_v1",
      "$1, $2::uuid, $3::uuid, null, null, null, 50, 0",
      [FIN_A.sub, FIN_A.uid, batchRev1Id],
    );
    assert.equal(rev1Rows.rows[0].is_stale, true);
  });

  it("5. returns Tier-1 matching context with disambiguated episodes, TEMPORARY_LOAN, attendance, and SHA-256 CCCD digest", async () => {
    const ctx = await svcRpc(
      client,
      "workday_payroll_get_matching_context_v1",
      "$1, $2::uuid, $3::uuid, $4::text[]",
      [FIN_A.sub, FIN_A.uid, periodId, [PRJ_A, PRJ_B]],
    );
    assert.equal(ctx.candidates.length, 2);
    const w1 = ctx.candidates.find((c) => c.worker_id === worker1Id);
    const w2 = ctx.candidates.find((c) => c.worker_id === worker2Id);
    assert.equal(w1.national_id_hash, sha256Hex("001095000101"));
    assert.equal(w1.masked_cccd, "***0101");
    assert.notEqual(w1.episodes[0].recruiter_user_id, w2.episodes[0].recruiter_user_id);

    const loanEp = w1.episodes.find((ep) => ep.episode_type === "TEMPORARY_LOAN");
    assert.ok(loanEp, "TEMPORARY_LOAN episode exposed in matching context");
    assert.equal(loanEp.home_project_id, PRJ_A);
    assert.equal(loanEp.loan_to_project_id, PRJ_B);
    assert.deepEqual(w1.checkin_dates_by_project[PRJ_B], ["2026-10-14"]);
  });

  it("6. enforces strict read-only project scoping for QLDA & Recruiter and blocks out-of-scope or write calls (42501)", async () => {
    for (const reader of [QLDA_A, REC_B]) {
      const access = await svcRpc(client, "workday_payroll_get_actor_access_v1", "$1, $2::uuid", [reader.sub, reader.uid]);
      assert.equal(access.is_project_scoped_readonly, true);
      assert.equal(access.can_manage_payroll, false);

      // Unfiltered list_rows returns ONLY PRJ_A (never PRJ_B)
      const scopedRows = await svcRpc(
        client,
        "workday_payroll_list_rows_v1",
        "$1, $2::uuid, $3::uuid, null, null, null, 50, 0",
        [reader.sub, reader.uid, batchRev2Id],
      );
      assert.equal(scopedRows.read_only, true);
      assert.equal(scopedRows.total_count, 2);
      assert.ok(scopedRows.rows.every((r) => r.project_id === PRJ_A));

      // Requesting PRJ_B throws 42501
      await assert.rejects(
        svcRpc(
          client,
          "workday_payroll_list_rows_v1",
          "$1, $2::uuid, $3::uuid, $4, null, null, 50, 0",
          [reader.sub, reader.uid, batchRev2Id, PRJ_B],
        ),
        (err) => err?.code === "42501" && /WORKDAY_FORBIDDEN/.test(err.message),
      );

      // Requesting matching context for PRJ_B throws 42501
      await assert.rejects(
        svcRpc(
          client,
          "workday_payroll_get_matching_context_v1",
          "$1, $2::uuid, $3::uuid, $4::text[]",
          [reader.sub, reader.uid, periodId, [PRJ_B]],
        ),
        (err) => err?.code === "42501" && /WORKDAY_FORBIDDEN/.test(err.message),
      );

      // Write RPCs forbidden (42501)
      await assert.rejects(
        svcRpc(
          client,
          "workday_payroll_upsert_period_v1",
          "$1, $2::uuid, null::uuid, '2026-11', 'T11', '2026-11-01'::date, '2026-11-30'::date, 'OPEN'",
          [reader.sub, reader.uid],
        ),
        (err) => err?.code === "42501",
      );
      await assert.rejects(
        svcRpc(client, "workday_payroll_confirm_row_match_v1", "$1, $2::uuid, $3::uuid, $4::uuid", [
          reader.sub, reader.uid, scopedRows.rows[0].row_id, worker1Id,
        ]),
        (err) => err?.code === "42501",
      );
      await assert.rejects(
        svcRpc(client, "workday_payroll_publish_batch_v1", "$1, $2::uuid, $3::uuid", [reader.sub, reader.uid, batchRev2Id]),
        (err) => err?.code === "42501",
      );
    }
  });
});
