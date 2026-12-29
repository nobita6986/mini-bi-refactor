/**
 * PR 3 — Accounting KPI Quantitative Engine (Migration #413, PG18).
 *
 * Pure ESM (`node --test`). Covers:
 *   1. Hygiene (strict LF, 0 '@', 0 SAVEPOINT, 0 ALTER DEFAULT PRIVILEGES, 0 DROP CASCADE,
 *      0 ERRCODE 40001), Group B FORCE RLS + 0 policies + 0 table grants on
 *      `accounting_kpi_snapshots`, 3 service_role-only RPCs, 4 internal helpers with 0 grants,
 *      and full S0-T1-C postconditions.
 *   2. PROJECT_ACCOUNTANT 5-metric (100 pt) quantitative scoring:
 *      - ACCT_A on-time across workday publish, check finalization, payslip publish,
 *        0 error/mismatch rows, and within-24h salary advance decision -> 100.00/100.00.
 *      - ACCT_B late workday/payslip publish, advance mismatch row, and late advance decision
 *        -> deterministic reduced score + transparent per-project drill-down breakdown.
 *   3. DISBURSING_ACCOUNTANT 3-metric (100 pt) quantitative scoring + OWNER DECISION #5 (PR #156):
 *      - Explicit proof that a Disbursing Accountant with 0 salary-advance bills uploaded
 *        (`current_evidence_version = 0`, `evidence_review_state = 'NOT_UPLOADED'`) still
 *        achieves 100% (35.00/35.00) on Metric #2 (`salary_advance_disbursement_sla`,
 *        `optional_bill_penalty_applied: false`, `bill_uploaded_count: 0`) when disbursed within 24h SLA!
 *      - Adding a late-disbursed advance (>24h) immediately flips `is_stale = true` /
 *        `has_stale_snapshots = true` via live fingerprint check, and recompute reduces Metric #2 to 23.33.
 *   4. RBAC & Lock Governance:
 *      - Admin/BoD/Finance Reviewer see ALL snapshots and can compute/lock; accountants see ONLY
 *        their own snapshot (`view_scope = 'SELF'`) and are denied compute/lock (42501);
 *        QLDA/Recruiter denied completely (42501).
 *      - Locking period blocks recompute (`PT409 ACCOUNTING_KPI_PERIOD_LOCKED`) even with
 *        `p_force_recompute = true`; unlocking re-enables recompute cleanly.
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
  ACCOUNTING_KPI_QUANTITATIVE_ENGINE_INTERNAL_SIGNATURES,
  ACCOUNTING_KPI_QUANTITATIVE_ENGINE_MIGRATION_NAME,
  ACCOUNTING_KPI_QUANTITATIVE_ENGINE_RPC_SIGNATURES,
  buildS0T1CAppliedFlags,
  runMigrationApply,
  S0_T1_C_MIGRATION_NAME,
  verifyS0T1CSecurityPostconditions,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const TEST_DB = "accounting_kpi_413_test";

let seq = 1;
function nextUuid() {
  return `d4130000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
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

describe("PR 3 — Accounting KPI Quantitative Engine (Migration #413, PG18)", () => {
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

  const ADMIN = { sub: nextUuid(), uid: nextUuid(), name: "System Admin 413" };
  const BOD_USER = { sub: nextUuid(), uid: nextUuid(), name: "BoD Member 413" };
  const FIN_REV = { sub: nextUuid(), uid: nextUuid(), name: "Finance Reviewer 413" };
  const ACCT_A = { sub: nextUuid(), uid: nextUuid(), name: "Project Accountant A 413" };
  const ACCT_B = { sub: nextUuid(), uid: nextUuid(), name: "Project Accountant B 413" };
  const DISBURSER = { sub: nextUuid(), uid: nextUuid(), name: "Disbursing Accountant Quynh 413" };
  const QLDA_A = { sub: nextUuid(), uid: nextUuid(), name: "QLDA Project A 413" };
  const REC_A = { sub: nextUuid(), uid: nextUuid(), name: "Recruiter A 413" };

  const PRJ_A = "m413_prj_a";
  const PRJ_B = "m413_prj_b";
  const PERIOD_CODE = "2026-10";

  let teamId;
  let recAId;
  let periodId;
  let w1;
  let w2;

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
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'm413 seed')`,
      [u.uid, personId],
    );
    await client.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'm413 seed')`,
      [personId, deptId],
    );
  }

  async function seedWorker({ fullName, workerCode, cccd12, projectId, empCode }) {
    const workerId = nextUuid();
    const candidateId = nextUuid();
    const submissionId = nextUuid();
    const entryId = nextUuid();

    await client.query("begin");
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
      phone: { state: "provided", value: "0988000333" },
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
    await client.query("commit");
    return { workerId, workerCode, entryId, empCode, fullName };
  }

  async function seedSalaryAdvance({
    projectId,
    workerEntryId,
    amountVnd,
    decidedByUid,
    createdAt,
    decidedAt,
    disbursedAt = null,
    disbursedByUid = null,
  }) {
    const reqId = nextUuid();
    await client.query("begin");
    await client.query(`select pg_catalog.set_config('salary_advance.write_marker', 'on', true)`);
    await client.query(
      `insert into public.salary_advance_requests (
         request_id, project_id, worker_entry_id, requested_amount_vnd, initial_content,
         request_state, evidence_review_state, current_evidence_version, version,
         created_by_user_id, last_actor_user_id, decided_by_user_id, decided_at,
         disbursed_by_user_id, disbursed_at, created_at, updated_at
       ) values (
         $1::uuid, $2, $3::uuid, $4::bigint, 'Seed advance m413 (no bill)',
         'APPROVED', 'NOT_UPLOADED', 0, 1,
         $5::uuid, $5::uuid, $6::uuid, $7::timestamptz,
         $8::uuid, $9::timestamptz, $10::timestamptz, $10::timestamptz
       )`,
      [
        reqId,
        projectId,
        workerEntryId,
        amountVnd,
        QLDA_A.uid,
        decidedByUid,
        decidedAt,
        disbursedByUid,
        disbursedAt,
        createdAt,
      ],
    );
    await client.query("commit");
    return reqId;
  }

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "m413-pg18-"));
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
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "m413" }),
      createClient: (u) => new Client({ connectionString: u }),
      log: () => {},
    });
    assert.ok(res.appliedCount >= 413, `Expected >= 413 migrations, got ${res.appliedCount}`);

    const { rows: depts } = await client.query(
      `select department_id, system_key from public.organization_departments where is_active = true`,
    );
    const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));

    await seedInternalUser(ADMIN, "M413-ADM", deptByKey.MANAGEMENT_BOD);
    await seedInternalUser(BOD_USER, "M413-BOD", deptByKey.MANAGEMENT_BOD);
    await seedInternalUser(FIN_REV, "M413-FIN", deptByKey.ACCOUNTING);
    await seedInternalUser(ACCT_A, "M413-ACA", deptByKey.ACCOUNTING);
    await seedInternalUser(ACCT_B, "M413-ACB", deptByKey.ACCOUNTING);
    await seedInternalUser(DISBURSER, "M413-DIS", deptByKey.ACCOUNTING);
    await seedInternalUser(QLDA_A, "M413-PM", deptByKey.RECRUITMENT);
    await seedInternalUser(REC_A, "M413-REC", deptByKey.RECRUITMENT);

    const { rows: [sysGrp] } = await client.query(`select group_id from public.authz_user_groups where code = 'SYSTEM_ADMIN'`);
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'm413 admin')`,
      [sysGrp.group_id, ADMIN.uid],
    );

    const finGrpId = nextUuid();
    await client.query(
      `insert into public.authz_user_groups (group_id, code, name, description, department_id, is_system_admin, active)
       values ($1::uuid, 'M413_FIN_REV', 'M413 Finance Reviewer', 'Finance Reviewer', $2::uuid, false, true)`,
      [finGrpId, deptByKey.ACCOUNTING],
    );
    await client.query(
      `insert into public.authz_user_group_module_roles (group_id, module_code, role_code, reason)
       values ($1::uuid, 'approvals', 'APPROVAL_FINANCE_REVIEWER', 'm413 fin rev')`,
      [finGrpId],
    );
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'm413 fin rev')`,
      [finGrpId, FIN_REV.uid],
    );

    const bodGrpId = nextUuid();
    await client.query(
      `insert into public.authz_user_groups (group_id, code, name, description, department_id, is_system_admin, active)
       values ($1::uuid, 'M413_BOD_GRP', 'M413 BoD', 'BoD Approver', $2::uuid, false, true)`,
      [bodGrpId, deptByKey.MANAGEMENT_BOD],
    );
    await client.query(
      `insert into public.authz_user_group_module_roles (group_id, module_code, role_code, reason)
       values ($1::uuid, 'approvals', 'APPROVAL_BOD_APPROVER', 'm413 bod')`,
      [bodGrpId],
    );
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'm413 bod')`,
      [bodGrpId, BOD_USER.uid],
    );

    const { rows: [acctGrp] } = await client.query(
      `select group_id from public.authz_user_groups where code = 'ACCOUNTING_OPERATIONS'`,
    );
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'm413 acct a'),
              ($1::uuid, $3::uuid, 'ADMIN_ASSIGNMENT', 'm413 acct b'),
              ($1::uuid, $4::uuid, 'ADMIN_ASSIGNMENT', 'm413 disburser')`,
      [acctGrp.group_id, ACCT_A.uid, ACCT_B.uid, DISBURSER.uid],
    );

    teamId = nextUuid();
    recAId = nextUuid();
    const qldaRecId = nextUuid();
    await client.query(
      `insert into public.teams (team_id, code, display_name) values ($1::uuid, 'M413_TEAM', 'M413 Team')`,
      [teamId],
    );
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
      `insert into public.direct_entry_projects (
         project_id, display_name, active, lifecycle_status, version,
         workday_cutoff_day, workday_check_window_days,
         payroll_publish_day, payroll_publish_month_offset,
         payroll_payout_day, payroll_payout_month_offset
       ) values
         ($1, 'Du An KPI Alpha', true, 'ACTIVE', 1, 31, 3, 5, 1, 10, 1),
         ($2, 'Du An KPI Beta', true, 'ACTIVE', 1, 31, 3, 5, 1, 10, 1)`,
      [PRJ_A, PRJ_B],
    );
    await client.query(
      `insert into public.direct_entry_project_team_scopes (project_id, team_id, valid_from, is_current, version, granted_by_user_id)
       values ($1, $3::uuid, '2025-01-01', true, 1, $4::uuid), ($2, $3::uuid, '2025-01-01', true, 1, $4::uuid)`,
      [PRJ_A, PRJ_B, teamId, ADMIN.uid],
    );

    // Assign ACCT_A -> PRJ_A, ACCT_B -> PRJ_B via canonical RPC
    const { rows: [authDateRow] } = await client.query(`select public.direct_entry_authorization_date()::text as d`);
    await svcRpc(
      client,
      "vendor_finance_assign_project_accountant_admin",
      "$1::uuid, $2::uuid, $3, $4::uuid, 0, $5::date, 'Assign PA A', $6::uuid, $7",
      [ADMIN.sub, ADMIN.uid, PRJ_A, ACCT_A.uid, authDateRow.d, nextUuid(), sha256Hex("pa_a_413")],
    );
    await svcRpc(
      client,
      "vendor_finance_assign_project_accountant_admin",
      "$1::uuid, $2::uuid, $3, $4::uuid, 0, $5::date, 'Assign PA B', $6::uuid, $7",
      [ADMIN.sub, ADMIN.uid, PRJ_B, ACCT_B.uid, authDateRow.d, nextUuid(), sha256Hex("pa_b_413")],
    );

    // Assign DISBURSER via canonical Admin RPC
    await svcRpc(
      client,
      "salary_advance_manage_disbursing_accountant",
      "$1::uuid, $2::uuid, 'ASSIGN', $3::uuid, 'Assign disburser Quynh'",
      [ADMIN.sub, ADMIN.uid, DISBURSER.uid],
    );

    await client.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ($1, $2::uuid, '2025-01-01', true)`,
      [PRJ_A, qldaRecId],
    );

    await svcRpc(
      client,
      "workday_payroll_upsert_company_alias_v1",
      "$1, $2::uuid, null::uuid, 'Cong ty KPI A', null, $3, true",
      [ADMIN.sub, ADMIN.uid, PRJ_A],
    );
    await svcRpc(
      client,
      "workday_payroll_upsert_company_alias_v1",
      "$1, $2::uuid, null::uuid, 'Cong ty KPI B', null, $3, true",
      [ADMIN.sub, ADMIN.uid, PRJ_B],
    );

    w1 = await seedWorker({
      fullName: "Nguyen KPI Mot",
      workerCode: "NLD-0009431",
      cccd12: "036096009431",
      projectId: PRJ_A,
      empCode: "hrp-2026-413001",
    });
    w2 = await seedWorker({
      fullName: "Tran KPI Hai",
      workerCode: "NLD-0009432",
      cccd12: "036096009432",
      projectId: PRJ_B,
      empCode: "hrp-2026-413002",
    });

    const perRes = await svcRpc(
      client,
      "workday_payroll_upsert_period_v1",
      "$1, $2::uuid, null::uuid, $3, 'Ky cong Thang 10/2026', '2026-10-01'::date, '2026-10-31'::date, 'OPEN'",
      [ADMIN.sub, ADMIN.uid, PERIOD_CODE],
    );
    periodId = perRes.period.period_id;

    // Seed PRJ_A & PRJ_B workday + payslip batches and set deterministic Oct/Nov 2026 timestamps
    const wbA = await svcRpc(
      client,
      "workday_payroll_create_batch_v1",
      "$1, $2::uuid, $3::uuid, 'wd_kpi_a.xlsx', $4, 'workday-payroll/2026-10/wd_kpi_a.xlsx', 2048, 'schema_v1', $5::jsonb, $6::jsonb",
      [
        ACCT_A.sub,
        ACCT_A.uid,
        periodId,
        sha256Hex("wd_kpi_a"),
        JSON.stringify({ scope_project_id: PRJ_A }),
        JSON.stringify([
          { row_index: 1, company_raw: "Cong ty KPI A", worker_code_raw: w1.workerCode, employee_code_raw: w1.empCode, worker_name_raw: w1.fullName, total_workdays: 26, hc_workdays: 26, total_hours: 208, resolved_worker_id: w1.workerId, match_tier: "AUTO_DETERMINISTIC", match_score: 99 },
        ]),
      ],
    );
    await svcRpc(client, "workday_payroll_publish_batch_v1", "$1, $2::uuid, $3::uuid", [ACCT_A.sub, ACCT_A.uid, wbA.batch.batch_id]);

    const wbB = await svcRpc(
      client,
      "workday_payroll_create_batch_v1",
      "$1, $2::uuid, $3::uuid, 'wd_kpi_b.xlsx', $4, 'workday-payroll/2026-10/wd_kpi_b.xlsx', 2048, 'schema_v1', $5::jsonb, $6::jsonb",
      [
        ACCT_B.sub,
        ACCT_B.uid,
        periodId,
        sha256Hex("wd_kpi_b"),
        JSON.stringify({ scope_project_id: PRJ_B }),
        JSON.stringify([
          { row_index: 1, company_raw: "Cong ty KPI B", worker_code_raw: w2.workerCode, employee_code_raw: w2.empCode, worker_name_raw: w2.fullName, total_workdays: 24, hc_workdays: 24, total_hours: 192, resolved_worker_id: w2.workerId, match_tier: "AUTO_DETERMINISTIC", match_score: 99 },
        ]),
      ],
    );
    await svcRpc(client, "workday_payroll_publish_batch_v1", "$1, $2::uuid, $3::uuid", [ACCT_B.sub, ACCT_B.uid, wbB.batch.batch_id]);

    // Seed Salary Advances BEFORE creating payslips:
    // 1. PRJ_A: 2 APPROVED advances, decided in 4h (<=24h), disbursed by DISBURSER in 6h (<=24h), ZERO bills uploaded!
    await seedSalaryAdvance({
      projectId: PRJ_A,
      workerEntryId: w1.entryId,
      amountVnd: 1000000,
      decidedByUid: ACCT_A.uid,
      createdAt: "2026-10-10T02:00:00Z",
      decidedAt: "2026-10-10T06:00:00Z",
      disbursedAt: "2026-10-10T12:00:00Z",
      disbursedByUid: DISBURSER.uid,
    });
    await seedSalaryAdvance({
      projectId: PRJ_A,
      workerEntryId: w1.entryId,
      amountVnd: 500000,
      decidedByUid: ACCT_A.uid,
      createdAt: "2026-10-20T02:00:00Z",
      decidedAt: "2026-10-20T05:00:00Z",
      disbursedAt: "2026-10-20T09:00:00Z",
      disbursedByUid: DISBURSER.uid,
    });
    // 2. PRJ_B: 1 APPROVED advance, decided LATE (48h > 24h), disbursed ON TIME (5h <= 24h) by DISBURSER, ZERO bill uploaded!
    await seedSalaryAdvance({
      projectId: PRJ_B,
      workerEntryId: w2.entryId,
      amountVnd: 800000,
      decidedByUid: ACCT_B.uid,
      createdAt: "2026-10-15T02:00:00Z",
      decidedAt: "2026-10-17T02:00:00Z", // 48h late for ACCT_B!
      disbursedAt: "2026-10-17T07:00:00Z", // 5h on-time for DISBURSER!
      disbursedByUid: DISBURSER.uid,
    });

    // Create & publish payslip A (exact match 1,500,000 -> 0 error rows)
    const frameA = await svcRpc(client, "workday_payroll_get_payslip_frame_v1", "$1, $2::uuid, $3::uuid, $4", [
      ACCT_A.sub, ACCT_A.uid, periodId, PRJ_A,
    ]);
    const psA = await svcRpc(
      client,
      "workday_payroll_create_payslip_batch_v1",
      "$1, $2::uuid, $3::uuid, $4, $5::uuid, 'ps_kpi_a.xlsx', $6, 'workday-payroll/payslips/2026-10/ps_kpi_a.xlsx', 4096, $7::jsonb",
      [
        ACCT_A.sub,
        ACCT_A.uid,
        periodId,
        PRJ_A,
        wbA.batch.batch_id,
        sha256Hex("ps_kpi_a"),
        JSON.stringify([
          {
            row_index: 1,
            source_workday_row_id: frameA.rows[0].source_workday_row_id,
            worker_code_raw: w1.workerCode,
            employee_code_raw: w1.empCode,
            worker_name_raw: w1.fullName,
            total_workdays: 26,
            base_salary_vnd: 9000000,
            imported_advance_deduction_vnd: 1500000, // exact match!
          },
        ]),
      ],
    );
    await svcRpc(client, "workday_payroll_publish_payslip_batch_v1", "$1, $2::uuid, $3::uuid", [
      ACCT_A.sub, ACCT_A.uid, psA.batch.payslip_batch_id,
    ]);

    // Create & publish payslip B (advance mismatch: imported 500,000 vs system 800,000 -> 1 error row)
    const frameB = await svcRpc(client, "workday_payroll_get_payslip_frame_v1", "$1, $2::uuid, $3::uuid, $4", [
      ACCT_B.sub, ACCT_B.uid, periodId, PRJ_B,
    ]);
    const psB = await svcRpc(
      client,
      "workday_payroll_create_payslip_batch_v1",
      "$1, $2::uuid, $3::uuid, $4, $5::uuid, 'ps_kpi_b.xlsx', $6, 'workday-payroll/payslips/2026-10/ps_kpi_b.xlsx', 4096, $7::jsonb",
      [
        ACCT_B.sub,
        ACCT_B.uid,
        periodId,
        PRJ_B,
        wbB.batch.batch_id,
        sha256Hex("ps_kpi_b"),
        JSON.stringify([
          {
            row_index: 1,
            source_workday_row_id: frameB.rows[0].source_workday_row_id,
            worker_code_raw: w2.workerCode,
            employee_code_raw: w2.empCode,
            worker_name_raw: w2.fullName,
            total_workdays: 24,
            base_salary_vnd: 8000000,
            imported_advance_deduction_vnd: 500000, // mismatch -300,000!
          },
        ]),
      ],
    );
    await svcRpc(client, "workday_payroll_publish_payslip_batch_v1", "$1, $2::uuid, $3::uuid", [
      ACCT_B.sub, ACCT_B.uid, psB.batch.payslip_batch_id,
    ]);

    // DISBURSER marks both payslip batches PAID
    await svcRpc(
      client,
      "workday_payroll_mark_payslip_batch_paid_v1",
      "$1, $2::uuid, $3::uuid, null, null, null, null, null, 'Paid A'",
      [DISBURSER.sub, DISBURSER.uid, psA.batch.payslip_batch_id],
    );
    await svcRpc(
      client,
      "workday_payroll_mark_payslip_batch_paid_v1",
      "$1, $2::uuid, $3::uuid, null, null, null, null, null, 'Paid B'",
      [DISBURSER.sub, DISBURSER.uid, psB.batch.payslip_batch_id],
    );

    // Pin deterministic Oct/Nov 2026 cycle timestamps:
    // PRJ_A: ALL ON-TIME (cutoff 2026-10-31, check finalized 2026-11-03, payslip 2026-11-04 <= 11-05, payout 2026-11-09 <= 11-10)
    // PRJ_B: LATE workday (2026-11-02 > 10-31), LATE check (2026-11-07 > 11-03+1d), LATE payslip (2026-11-07 > 11-05), ON-TIME payout (2026-11-10 <= 11-10)
    await client.query(
      `update public.project_payroll_cycle_instances
          set workday_published_at = '2026-10-31T08:00:00Z',
              check_deadline_at = '2026-11-03T16:59:59Z',
              workday_finalized_at = '2026-11-03T18:00:00Z',
              payslip_published_at = '2026-11-04T08:00:00Z',
              payroll_paid_at = '2026-11-09T08:00:00Z'
        where period_id = $1::uuid and project_id = $2`,
      [periodId, PRJ_A],
    );
    await client.query(
      `update public.project_payroll_cycle_instances
          set workday_published_at = '2026-11-02T08:00:00Z',
              check_deadline_at = '2026-11-05T16:59:59Z',
              workday_finalized_at = '2026-11-08T08:00:00Z',
              payslip_published_at = '2026-11-07T08:00:00Z',
              payroll_paid_at = '2026-11-10T08:00:00Z'
        where period_id = $1::uuid and project_id = $2`,
      [periodId, PRJ_B],
    );
  });

  after(async () => {
    await client?.end().catch(() => {});
    await admin?.end().catch(() => {});
    if (serverStarted && pgCtl) {
      spawnSync(pgCtl, ["-D", dataDir, "-m", "immediate", "stop"], { windowsHide: true });
    }
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. Hygiene, Group B FORCE RLS, 0 policies, 3 service_role-only RPCs, 4 helpers & S0-T1-C", async () => {
    const sqlPath = path.join(MIGRATION_DIR, ACCOUNTING_KPI_QUANTITATIVE_ENGINE_MIGRATION_NAME);
    const sql = await readFile(sqlPath, "utf8");
    assert.equal(sql.includes("\r"), false, "Migration #413 must be strict LF");
    assert.equal(sql.includes("@"), false, "Migration #413 must contain zero literal @");
    assert.equal(/\bsavepoint\b/i.test(sql), false, "No SAVEPOINT");
    assert.equal(/alter\s+default\s+privileges/i.test(sql), false, "No ALTER DEFAULT PRIVILEGES");
    assert.equal(/drop\s+\w+\s+[^;]*cascade/i.test(sql), false, "No DROP CASCADE");
    assert.equal(/errcode\s*=\s*'40001'/i.test(sql), false, "No forbidden ERRCODE 40001");

    const { rows: [t] } = await client.query(
      `select c.relrowsecurity, c.relforcerowsecurity,
              (select count(*)::int from pg_catalog.pg_policies pol
                where pol.schemaname = 'public' and pol.tablename = c.relname) as pol_count,
              pg_catalog.has_table_privilege('anon', c.oid, 'SELECT') as anon_sel,
              pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT') as auth_sel,
              pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT') as svc_sel
         from pg_catalog.pg_class c
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = 'accounting_kpi_snapshots'`,
    );
    assert.deepEqual(t, {
      relrowsecurity: true,
      relforcerowsecurity: true,
      pol_count: 0,
      anon_sel: false,
      auth_sel: false,
      svc_sel: false,
    });

    for (const sig of ACCOUNTING_KPI_QUANTITATIVE_ENGINE_RPC_SIGNATURES) {
      const { rows: [r] } = await client.query(
        `select p.prosecdef,
                pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_x,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_x,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_x,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_x
           from pg_catalog.pg_proc p
          where p.oid = $1::regprocedure`,
        [sig],
      );
      assert.deepEqual(r, { prosecdef: true, pub_x: false, anon_x: false, auth_x: false, svc_x: true }, sig);
    }

    for (const sig of ACCOUNTING_KPI_QUANTITATIVE_ENGINE_INTERNAL_SIGNATURES) {
      const { rows: [r] } = await client.query(
        `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_x,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_x,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_x,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_x
           from pg_catalog.pg_proc p
          where p.oid = $1::regprocedure`,
        [sig],
      );
      assert.deepEqual(r, { pub_x: false, anon_x: false, auth_x: false, svc_x: false }, sig);
    }

    const s0Sql = await readFile(path.join(MIGRATION_DIR, S0_T1_C_MIGRATION_NAME), "utf8");
    const { rows: appliedRows } = await client.query(`select version, checksum from public.schema_migrations`);
    const appliedMap = new Map(appliedRows.map((x) => [x.version, x.checksum]));
    const post = await verifyS0T1CSecurityPostconditions(client, s0Sql, buildS0T1CAppliedFlags(appliedMap));
    assert.equal(post.ok, true, `S0-T1-C postconditions failed: ${post.reason} ${JSON.stringify(post.details)}`);
  });

  it("2. PROJECT_ACCOUNTANT 5-metric scoring (100.00 on-time vs 0.00 late/mismatch) & drill-down", async () => {
    const computed = await svcRpc(
      client,
      "accounting_kpi_compute_period_v1",
      "$1::uuid, $2::uuid, $3, false",
      [FIN_REV.sub, FIN_REV.uid, PERIOD_CODE],
    );
    assert.equal(computed.period_code, PERIOD_CODE);
    assert.equal(computed.snapshot_count, 3, "ACCT_A (PA), ACCT_B (PA), DISBURSER (DA)");

    const snapA = computed.snapshots.find(
      (s) => s.accountant_app_user_id === ACCT_A.uid && s.role_kind === "PROJECT_ACCOUNTANT",
    );
    assert.ok(snapA);
    assert.equal(Number(snapA.total_score), 100);
    assert.equal(Number(snapA.metric_scores_json.workday_publish_timeliness.score), 25);
    assert.equal(Number(snapA.metric_scores_json.workday_check_and_dispute_sla.score), 20);
    assert.equal(Number(snapA.metric_scores_json.payslip_publish_timeliness.score), 25);
    assert.equal(Number(snapA.metric_scores_json.payroll_and_advance_accuracy.score), 15);
    assert.equal(Number(snapA.metric_scores_json.advance_approval_and_vendor_reconcile.score), 15);
    assert.equal(snapA.project_breakdown_json.length, 1);
    assert.equal(snapA.project_breakdown_json[0].project_id, PRJ_A);
    assert.equal(snapA.project_breakdown_json[0].workday_status, "ON_TIME");
    assert.equal(snapA.project_breakdown_json[0].check_status, "ON_TIME");
    assert.equal(snapA.project_breakdown_json[0].payslip_status, "ON_TIME");

    const snapB = computed.snapshots.find(
      (s) => s.accountant_app_user_id === ACCT_B.uid && s.role_kind === "PROJECT_ACCOUNTANT",
    );
    assert.ok(snapB);
    assert.equal(Number(snapB.total_score), 0, "All 5 metrics missed/mismatched for ACCT_B");
    assert.equal(snapB.project_breakdown_json[0].workday_status, "LATE");
    assert.equal(snapB.project_breakdown_json[0].check_status, "LATE");
    assert.equal(snapB.project_breakdown_json[0].payslip_status, "LATE");
    assert.equal(snapB.project_breakdown_json[0].advance_mismatch_rows, 1);
    assert.equal(snapB.metric_scores_json.advance_approval_and_vendor_reconcile.advance_on_time_count, 0);
    assert.equal(snapB.metric_scores_json.advance_approval_and_vendor_reconcile.advance_total_count, 1);
  });

  it("3. OWNER DECISION #5 (PR #156): Disbursing Accountant with 0 advance bills achieves 100% when disbursed on time + stale detection", async () => {
    const listed = await svcRpc(
      client,
      "accounting_kpi_list_snapshots_v1",
      "$1::uuid, $2::uuid, $3, 'DISBURSING_ACCOUNTANT'",
      [BOD_USER.sub, BOD_USER.uid, PERIOD_CODE],
    );
    assert.equal(listed.snapshots.length, 1);
    assert.equal(listed.has_stale_snapshots, false);

    const snapD = listed.snapshots[0];
    assert.equal(snapD.accountant_app_user_id, DISBURSER.uid);
    assert.equal(Number(snapD.total_score), 100, "Disbursing Accountant with 0 bills uploaded MUST score 100.00 when timely!");
    assert.equal(Number(snapD.metric_scores_json.payroll_payout_timeliness.score), 40);
    assert.equal(Number(snapD.metric_scores_json.salary_advance_disbursement_sla.score), 35, "Metric #2 MUST be 100% (35/35) with 0 bills uploaded");
    assert.equal(snapD.metric_scores_json.salary_advance_disbursement_sla.total_count, 3);
    assert.equal(snapD.metric_scores_json.salary_advance_disbursement_sla.on_time_count, 3);
    assert.equal(snapD.metric_scores_json.salary_advance_disbursement_sla.bill_uploaded_count, 0);
    assert.equal(snapD.metric_scores_json.salary_advance_disbursement_sla.optional_bill_penalty_applied, false);
    assert.equal(Number(snapD.metric_scores_json.vendor_ap_tax_and_disburse_tasks.score), 25);

    // Now seed 1 LATE-disbursed salary advance (36h > 24h SLA, still 0 bills)
    await seedSalaryAdvance({
      projectId: PRJ_A,
      workerEntryId: w1.entryId,
      amountVnd: 300000,
      decidedByUid: ACCT_A.uid,
      createdAt: "2026-10-22T02:00:00Z",
      decidedAt: "2026-10-22T04:00:00Z",
      disbursedAt: "2026-10-23T16:00:00Z", // 36h late!
      disbursedByUid: DISBURSER.uid,
    });

    // Live fingerprint check immediately flags snapshot as stale BEFORE recompute!
    const staleList = await svcRpc(
      client,
      "accounting_kpi_list_snapshots_v1",
      "$1::uuid, $2::uuid, $3, 'DISBURSING_ACCOUNTANT'",
      [ADMIN.sub, ADMIN.uid, PERIOD_CODE],
    );
    assert.equal(staleList.has_stale_snapshots, true);
    assert.equal(staleList.snapshots[0].is_stale, true);

    // Recompute refreshes score: 3/4 on-time -> round(35 * 3 / 4, 2) = 26.25 -> total = 40 + 26.25 + 25 = 91.25
    const recomputed = await svcRpc(
      client,
      "accounting_kpi_compute_period_v1",
      "$1::uuid, $2::uuid, $3, false",
      [ADMIN.sub, ADMIN.uid, PERIOD_CODE],
    );
    const snapDAfter = recomputed.snapshots.find((s) => s.role_kind === "DISBURSING_ACCOUNTANT");
    assert.equal(snapDAfter.is_stale, false);
    assert.equal(Number(snapDAfter.metric_scores_json.salary_advance_disbursement_sla.score), 26.25);
    assert.equal(snapDAfter.metric_scores_json.salary_advance_disbursement_sla.on_time_count, 3);
    assert.equal(snapDAfter.metric_scores_json.salary_advance_disbursement_sla.late_count, 1);
    assert.equal(snapDAfter.metric_scores_json.salary_advance_disbursement_sla.total_count, 4);
    assert.equal(Number(snapDAfter.total_score), 91.25);
  });

  it("4. RBAC isolation (self-only for accountants, denied for QLDA/Recruiter) & Lock/Unlock governance", async () => {
    // ACCT_A sees ONLY their own snapshot
    const acctAList = await svcRpc(
      client,
      "accounting_kpi_list_snapshots_v1",
      "$1::uuid, $2::uuid, $3, null",
      [ACCT_A.sub, ACCT_A.uid, PERIOD_CODE],
    );
    assert.equal(acctAList.access.view_scope, "SELF");
    assert.equal(acctAList.access.can_compute, false);
    assert.equal(acctAList.access.can_lock, false);
    assert.equal(acctAList.snapshots.length, 1);
    assert.equal(acctAList.snapshots[0].accountant_app_user_id, ACCT_A.uid);

    // DISBURSER sees ONLY their own snapshot
    const disbList = await svcRpc(
      client,
      "accounting_kpi_list_snapshots_v1",
      "$1::uuid, $2::uuid, $3, null",
      [DISBURSER.sub, DISBURSER.uid, PERIOD_CODE],
    );
    assert.equal(disbList.access.view_scope, "SELF");
    assert.equal(disbList.snapshots.length, 1);
    assert.equal(disbList.snapshots[0].accountant_app_user_id, DISBURSER.uid);

    // QLDA_A and REC_A are denied with 42501
    for (const denied of [QLDA_A, REC_A]) {
      await assert.rejects(
        svcRpc(client, "accounting_kpi_list_snapshots_v1", "$1::uuid, $2::uuid, $3, null", [
          denied.sub, denied.uid, PERIOD_CODE,
        ]),
        (err) => err?.code === "42501" && /ACCOUNTING_KPI_FORBIDDEN/.test(err.message),
      );
    }

    // Accountants cannot compute or lock (42501)
    for (const acct of [ACCT_A, DISBURSER]) {
      await assert.rejects(
        svcRpc(client, "accounting_kpi_compute_period_v1", "$1::uuid, $2::uuid, $3, false", [
          acct.sub, acct.uid, PERIOD_CODE,
        ]),
        (err) => err?.code === "42501" && /ACCOUNTING_KPI_FORBIDDEN/.test(err.message),
      );
      await assert.rejects(
        svcRpc(client, "accounting_kpi_set_lock_v1", "$1::uuid, $2::uuid, $3, true, 'Unauthorized lock'", [
          acct.sub, acct.uid, PERIOD_CODE,
        ]),
        (err) => err?.code === "42501" && /ACCOUNTING_KPI_FORBIDDEN/.test(err.message),
      );
    }

    // Empty lock reason rejected with 22023
    await assert.rejects(
      svcRpc(client, "accounting_kpi_set_lock_v1", "$1::uuid, $2::uuid, $3, true, ' '", [
        BOD_USER.sub, BOD_USER.uid, PERIOD_CODE,
      ]),
      (err) => err?.code === "22023" && /ACCOUNTING_KPI_REASON_REQUIRED/.test(err.message),
    );

    // BoD locks the period
    const locked = await svcRpc(
      client,
      "accounting_kpi_set_lock_v1",
      "$1::uuid, $2::uuid, $3, true, 'Chot KPI Thang 10/2026 trinh BGD'",
      [BOD_USER.sub, BOD_USER.uid, PERIOD_CODE],
    );
    assert.equal(locked.is_locked, true);
    assert.equal(locked.updated_count, 3);
    assert.ok(locked.locked_at);

    // Recompute MUST fail closed with PT409 ACCOUNTING_KPI_PERIOD_LOCKED (even with force=true)
    await assert.rejects(
      svcRpc(client, "accounting_kpi_compute_period_v1", "$1::uuid, $2::uuid, $3, true", [
        ADMIN.sub, ADMIN.uid, PERIOD_CODE,
      ]),
      (err) => err?.code === "PT409" && /ACCOUNTING_KPI_PERIOD_LOCKED/.test(err.message),
    );

    // Unlocking re-enables recompute cleanly
    const unlocked = await svcRpc(
      client,
      "accounting_kpi_set_lock_v1",
      "$1::uuid, $2::uuid, $3, false, 'Mo khoa tinh lai sau dieu chinh'",
      [FIN_REV.sub, FIN_REV.uid, PERIOD_CODE],
    );
    assert.equal(unlocked.is_locked, false);

    const afterUnlock = await svcRpc(
      client,
      "accounting_kpi_compute_period_v1",
      "$1::uuid, $2::uuid, $3, true",
      [FIN_REV.sub, FIN_REV.uid, PERIOD_CODE],
    );
    assert.equal(afterUnlock.snapshot_count, 3);
    assert.equal(afterUnlock.is_locked, false);
  });
});
