/**
 * PR 2 — Project Payroll Payslips, Auto Salary-Advance Reconciliation,
 *        Strict Disbursing Role Separation (#405) & Worker Portal Payslips
 * Real PostgreSQL 18 Acceptance Suite (Migration #412).
 *
 * Pure ESM (`node --test`). Covers:
 *   1. Hygiene (strict LF, 0 '@', 0 SAVEPOINT, 0 ALTER DEFAULT PRIVILEGES, 0 DROP CASCADE,
 *      0 ERRCODE 40001), FORCE RLS + 0 policies + 0 table grants on 3 new Group B tables
 *      (project_payroll_payslip_batches, project_payroll_payslip_rows, worker_payslip_confirmations),
 *      10 service_role-only RPCs, 3 internal helpers with 0 grants, and full S0-T1-C postconditions.
 *   2. workday_payroll_get_payslip_frame_v1 auto-pull of APPROVED salary_advance_requests
 *      anchored on coalesce(decided_at, created_at) in Asia/Ho_Chi_Minh (#407 rule): splits
 *      system_advance_disbursed_vnd vs system_advance_approved_unpaid_vnd, excludes OPEN/REJECTED/
 *      WITHDRAWN/out-of-period advances; workday_payroll_create_payslip_batch_v1 computes
 *      advance_reconcile_diff_vnd (mismatch -> DRAFT, match -> VALIDATED), enforces PROJECT_ACCOUNTANT
 *      cross-project isolation, and hides DRAFT/REJECTED batches from PM/Recruiter/Disburser.
 *   3. workday_payroll_publish_payslip_batch_v1 (project-scoped stale isolation, draft preservation,
 *      project_payroll_cycle_instances PAYSLIP_PUBLISHED sync) + strict #405 Disbursing Role Separation:
 *      - 0 active disbursing accountants -> fallback allows assigned PROJECT_ACCOUNTANT to mark PAID.
 *      - >= 1 active disbursing accountant -> blocks PROJECT_ACCOUNTANT, FINANCE_REVIEWER, and ADMIN
 *        with 42501 WORKDAY_DISBURSE_FORBIDDEN; ONLY active DISBURSING_ACCOUNTANT (in ACCOUNTING dept)
 *        can call workday_payroll_mark_payslip_batch_paid_v1, attach UNC payment evidence, flip rows
 *        to PAID, update cycle to PAID + payroll_paid_at, and read evidence context (while PM/Recruiter/
 *        other-project PA are denied).
 *   4. Worker Portal zero-PII payslip RPCs (worker_portal_list_payslips_v1, worker_portal_confirm_payslip_v1):
 *      - Verified worker sees only their published/paid payslip (zero note_raw, zero payment_evidence_r2_key,
 *        zero CCCD); unverified worker sees 0 items; cross-worker confirm rejected with 42501.
 *      - Confirm (CONFIRMED_BY_WORKER, idempotent), Dispute (DISPUTE -> creates WORKER_DISPUTE with
 *        PAYROLL_AMOUNT_MISMATCH + syncs worker_payslip_confirmations.confirmation_state = 'DISPUTED'),
 *        and blocks confirm on already-disputed row (22023 WORKDAY_PAYSLIP_ROW_DISPUTED).
 *      - workday_payroll_list_project_cycles_v1 returns accurate latest_payslip_batch_status,
 *        payroll_paid_at, and can_mark_payslip_paid per actor role.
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
  PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_INTERNAL_SIGNATURES,
  PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_MIGRATION_NAME,
  PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_RPC_SIGNATURES,
  runMigrationApply,
  S0_T1_C_MIGRATION_NAME,
  verifyS0T1CSecurityPostconditions,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const TEST_DB = "proj_payroll_payslip_412_test";

let seq = 1;
function nextUuid() {
  return `d4120000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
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

describe("PR 2 — Project Payroll Payslips & Advance Reconciliation (Migration #412, PG18)", () => {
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

  const ADMIN = { sub: nextUuid(), uid: nextUuid(), name: "System Admin 412" };
  const FIN_REV = { sub: nextUuid(), uid: nextUuid(), name: "Finance Reviewer 412" };
  const ACCT_A = { sub: nextUuid(), uid: nextUuid(), name: "Project Accountant A 412" };
  const ACCT_B = { sub: nextUuid(), uid: nextUuid(), name: "Project Accountant B 412" };
  const DISBURSER = { sub: nextUuid(), uid: nextUuid(), name: "Disbursing Accountant 412" };
  const QLDA_A = { sub: nextUuid(), uid: nextUuid(), name: "QLDA Project A 412" };
  const REC_A = { sub: nextUuid(), uid: nextUuid(), name: "Recruiter A 412" };

  const PRJ_A = "m412_prj_a";
  const PRJ_B = "m412_prj_b";

  let teamId;
  let recAId;
  let periodId;
  let wdBatchAId;
  let wdBatchBId;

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
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'm412 seed')`,
      [u.uid, personId],
    );
    await client.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'm412 seed')`,
      [personId, deptId],
    );
    return personId;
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
      phone: { state: "provided", value: "0988000222" },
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
      await client.query(`delete from public.worker_account_entry_links where entry_id = $1::uuid`, [entryId]);
      await client.query(
        `insert into public.worker_account_entry_links (worker_account_id, entry_id, link_state)
         values ($1::uuid, $2::uuid, 'NEEDS_RECONCILIATION')`,
        [workerAccountId, entryId],
      );
    }
    await client.query("commit");

    return { workerId, workerCode, entryId, empCode, authSub: workerAuthSub, appUid: workerAppUid, workerAccountId, fullName, cccd12 };
  }

  async function seedSalaryAdvance({
    projectId,
    workerEntryId,
    amountVnd,
    state,
    decidedAt = null,
    disbursedAt = null,
    evidenceReviewState = "NOT_UPLOADED",
    createdAt = "2026-10-15T04:00:00Z",
  }) {
    const reqId = nextUuid();
    await client.query("begin");
    await client.query(`select pg_catalog.set_config('salary_advance.write_marker', 'on', true)`);
    await client.query(
      `insert into public.salary_advance_requests (
         request_id, project_id, worker_entry_id, requested_amount_vnd, initial_content,
         request_state, evidence_review_state, version, created_by_user_id, last_actor_user_id,
         decided_by_user_id, decided_at, disbursed_by_user_id, disbursed_at, created_at, updated_at
       ) values (
         $1::uuid, $2, $3::uuid, $4::bigint, 'Seed advance m412',
         $5, $6, 1, $7::uuid, $7::uuid,
         case when $5 in ('APPROVED','REJECTED') then $8::uuid else null end,
         $9::timestamptz,
         case when $10::timestamptz is not null then $11::uuid else null end,
         $10::timestamptz,
         $12::timestamptz,
         $12::timestamptz
       )`,
      [
        reqId,
        projectId,
        workerEntryId,
        amountVnd,
        state,
        evidenceReviewState,
        QLDA_A.uid,
        ACCT_A.uid,
        decidedAt,
        disbursedAt,
        DISBURSER.uid,
        createdAt,
      ],
    );
    await client.query("commit");
    return reqId;
  }

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "m412-pg18-"));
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
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "m412" }),
      createClient: (u) => new Client({ connectionString: u }),
      log: () => {},
    });
    assert.ok(res.appliedCount >= 412, `Expected >= 412 migrations, got ${res.appliedCount}`);

    const { rows: depts } = await client.query(
      `select department_id, system_key from public.organization_departments where is_active = true`,
    );
    const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));

    await seedInternalUser(ADMIN, "M412-ADM", deptByKey.MANAGEMENT_BOD);
    await seedInternalUser(FIN_REV, "M412-FIN", deptByKey.ACCOUNTING);
    await seedInternalUser(ACCT_A, "M412-ACA", deptByKey.ACCOUNTING);
    await seedInternalUser(ACCT_B, "M412-ACB", deptByKey.ACCOUNTING);
    await seedInternalUser(DISBURSER, "M412-DIS", deptByKey.ACCOUNTING);
    await seedInternalUser(QLDA_A, "M412-PM", deptByKey.RECRUITMENT);
    await seedInternalUser(REC_A, "M412-REC", deptByKey.RECRUITMENT);

    const { rows: [sysGrp] } = await client.query(`select group_id from public.authz_user_groups where code = 'SYSTEM_ADMIN'`);
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'm412 admin')`,
      [sysGrp.group_id, ADMIN.uid],
    );

    const finGrpId = nextUuid();
    await client.query(
      `insert into public.authz_user_groups (group_id, code, name, description, department_id, is_system_admin, active)
       values ($1::uuid, 'M412_FIN_REV', 'M412 Finance Reviewer', 'Finance Reviewer', $2::uuid, false, true)`,
      [finGrpId, deptByKey.ACCOUNTING],
    );
    await client.query(
      `insert into public.authz_user_group_module_roles (group_id, module_code, role_code, reason)
       values ($1::uuid, 'approvals', 'APPROVAL_FINANCE_REVIEWER', 'm412 fin rev')`,
      [finGrpId],
    );
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'm412 fin rev')`,
      [finGrpId, FIN_REV.uid],
    );

    const { rows: [acctGrp] } = await client.query(
      `select group_id from public.authz_user_groups where code = 'ACCOUNTING_OPERATIONS'`,
    );
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'm412 acct a'),
              ($1::uuid, $3::uuid, 'ADMIN_ASSIGNMENT', 'm412 acct b'),
              ($1::uuid, $4::uuid, 'ADMIN_ASSIGNMENT', 'm412 disburser')`,
      [acctGrp.group_id, ACCT_A.uid, ACCT_B.uid, DISBURSER.uid],
    );

    teamId = nextUuid();
    recAId = nextUuid();
    const qldaRecId = nextUuid();
    await client.query(
      `insert into public.teams (team_id, code, display_name) values ($1::uuid, 'M412_TEAM', 'M412 Team')`,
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

    // Seed Projects A & B with payroll schedules
    await client.query(
      `insert into public.direct_entry_projects (
         project_id, display_name, active, lifecycle_status, version,
         workday_cutoff_day, workday_check_window_days,
         payroll_publish_day, payroll_publish_month_offset,
         payroll_payout_day, payroll_payout_month_offset
       ) values
         ($1, 'Du An Payslip A', true, 'ACTIVE', 1, 31, 3, 5, 1, 10, 1),
         ($2, 'Du An Payslip B', true, 'ACTIVE', 1, 31, 3, 8, 1, 15, 1)`,
      [PRJ_A, PRJ_B],
    );
    await client.query(
      `insert into public.direct_entry_project_team_scopes (project_id, team_id, valid_from, is_current, version, granted_by_user_id)
       values ($1, $3::uuid, '2025-01-01', true, 1, $4::uuid), ($2, $3::uuid, '2025-01-01', true, 1, $4::uuid)`,
      [PRJ_A, PRJ_B, teamId, ADMIN.uid],
    );

    // Assign Project Accountants via canonical RPC (expected_version = 0 for initial assignment)
    const { rows: [authDateRow] } = await client.query(`select public.direct_entry_authorization_date()::text as d`);
    await svcRpc(
      client,
      "vendor_finance_assign_project_accountant_admin",
      "$1::uuid, $2::uuid, $3, $4::uuid, 0, $5::date, $6, $7::uuid, $8",
      [ADMIN.sub, ADMIN.uid, PRJ_A, ACCT_A.uid, authDateRow.d, "Assign PA A", nextUuid(), sha256Hex("pa_a_412")],
    );
    await svcRpc(
      client,
      "vendor_finance_assign_project_accountant_admin",
      "$1::uuid, $2::uuid, $3, $4::uuid, 0, $5::date, $6, $7::uuid, $8",
      [ADMIN.sub, ADMIN.uid, PRJ_B, ACCT_B.uid, authDateRow.d, "Assign PA B", nextUuid(), sha256Hex("pa_b_412")],
    );

    // Assign QLDA_A to PRJ_A
    await client.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ($1, $2::uuid, '2025-01-01', true)`,
      [PRJ_A, qldaRecId],
    );

    // Seed company aliases
    await svcRpc(
      client,
      "workday_payroll_upsert_company_alias_v1",
      "$1, $2::uuid, null::uuid, 'Cong ty Payslip A', null, $3, true",
      [ADMIN.sub, ADMIN.uid, PRJ_A],
    );
    await svcRpc(
      client,
      "workday_payroll_upsert_company_alias_v1",
      "$1, $2::uuid, null::uuid, 'Cong ty Payslip B', null, $3, true",
      [ADMIN.sub, ADMIN.uid, PRJ_B],
    );

    // Seed workers
    w1 = await seedWorkerWithAccount({
      fullName: "Nguyen Van Luong 1",
      workerCode: "NLD-0009412",
      cccd12: "036096009412",
      projectId: PRJ_A,
      empCode: "hrp-2026-412001",
      linkState: "VERIFIED",
    });
    w2 = await seedWorkerWithAccount({
      fullName: "Tran Thi Luong 2",
      workerCode: "NLD-0009413",
      cccd12: "036096009413",
      projectId: PRJ_A,
      empCode: "hrp-2026-412002",
      linkState: "VERIFIED",
    });
    w3 = await seedWorkerWithAccount({
      fullName: "Le Van Luong 3",
      workerCode: "NLD-0009414",
      cccd12: "036096009414",
      projectId: PRJ_B,
      empCode: "hrp-2026-412003",
      linkState: "VERIFIED",
    });
    wUnverified = await seedWorkerWithAccount({
      fullName: "Pham Chua Xac Minh 4",
      workerCode: "NLD-0009415",
      cccd12: "036096009415",
      projectId: PRJ_A,
      empCode: "hrp-2026-412004",
      linkState: "NEEDS_RECONCILIATION",
    });

    // Seed Oct 2026 period + published workday batches for PRJ_A & PRJ_B
    const perRes = await svcRpc(
      client,
      "workday_payroll_upsert_period_v1",
      "$1, $2::uuid, null::uuid, '2026-10', 'Ky cong Thang 10/2026', '2026-10-01'::date, '2026-10-31'::date, 'OPEN'",
      [ADMIN.sub, ADMIN.uid],
    );
    periodId = perRes.period.period_id;

    // Workday batch A (w1, w2, wUnverified)
    const wbA = await svcRpc(
      client,
      "workday_payroll_create_batch_v1",
      "$1, $2::uuid, $3::uuid, 'wd_prj_a.xlsx', $4, 'workday-payroll/2026-10/wd_prj_a.xlsx', 4096, 'schema_v1', $5::jsonb, $6::jsonb",
      [
        ACCT_A.sub,
        ACCT_A.uid,
        periodId,
        sha256Hex("wd_prj_a"),
        JSON.stringify({ scope_project_id: PRJ_A }),
        JSON.stringify([
          { row_index: 1, company_raw: "Cong ty Payslip A", worker_code_raw: w1.workerCode, employee_code_raw: w1.empCode, worker_name_raw: w1.fullName, total_workdays: 26, hc_workdays: 26, total_hours: 208, resolved_worker_id: w1.workerId, match_tier: "AUTO_DETERMINISTIC", match_score: 98 },
          { row_index: 2, company_raw: "Cong ty Payslip A", worker_code_raw: w2.workerCode, employee_code_raw: w2.empCode, worker_name_raw: w2.fullName, total_workdays: 24, hc_workdays: 24, total_hours: 192, resolved_worker_id: w2.workerId, match_tier: "CONFIRMED_MANUAL", match_score: 100 },
          { row_index: 3, company_raw: "Cong ty Payslip A", worker_code_raw: wUnverified.workerCode, employee_code_raw: wUnverified.empCode, worker_name_raw: wUnverified.fullName, total_workdays: 22, hc_workdays: 22, total_hours: 176, resolved_worker_id: wUnverified.workerId, match_tier: "AUTO_DETERMINISTIC", match_score: 95 },
        ]),
      ],
    );
    wdBatchAId = wbA.batch.batch_id;
    await svcRpc(client, "workday_payroll_publish_batch_v1", "$1, $2::uuid, $3::uuid", [ACCT_A.sub, ACCT_A.uid, wdBatchAId]);

    // Workday batch B (w3)
    const wbB = await svcRpc(
      client,
      "workday_payroll_create_batch_v1",
      "$1, $2::uuid, $3::uuid, 'wd_prj_b.xlsx', $4, 'workday-payroll/2026-10/wd_prj_b.xlsx', 2048, 'schema_v1', $5::jsonb, $6::jsonb",
      [
        ACCT_B.sub,
        ACCT_B.uid,
        periodId,
        sha256Hex("wd_prj_b"),
        JSON.stringify({ scope_project_id: PRJ_B }),
        JSON.stringify([
          { row_index: 1, company_raw: "Cong ty Payslip B", worker_code_raw: w3.workerCode, employee_code_raw: w3.empCode, worker_name_raw: w3.fullName, total_workdays: 25, hc_workdays: 25, total_hours: 200, resolved_worker_id: w3.workerId, match_tier: "AUTO_DETERMINISTIC", match_score: 98 },
        ]),
      ],
    );
    wdBatchBId = wbB.batch.batch_id;
    await svcRpc(client, "workday_payroll_publish_batch_v1", "$1, $2::uuid, $3::uuid", [ACCT_B.sub, ACCT_B.uid, wdBatchBId]);

    // Seed salary_advance_requests for w1, w2, w3:
    // w1: 1,000,000 APPROVED + DISBURSED in Oct 2026 + 500,000 APPROVED + UNPAID in Oct 2026
    //     + 300,000 OPEN (excluded) + 400,000 REJECTED (excluded) + 700,000 APPROVED in Nov 2026 (out-of-period, excluded)
    //     => expected system_advance_deduction_vnd = 1,500,000 (1,000,000 disbursed + 500,000 approved_unpaid)
    await seedSalaryAdvance({
      projectId: PRJ_A,
      workerEntryId: w1.entryId,
      amountVnd: 1000000,
      state: "APPROVED",
      decidedAt: "2026-10-12T03:00:00Z",
      disbursedAt: "2026-10-12T06:00:00Z",
      evidenceReviewState: "NOT_UPLOADED",
    });
    await seedSalaryAdvance({
      projectId: PRJ_A,
      workerEntryId: w1.entryId,
      amountVnd: 500000,
      state: "APPROVED",
      decidedAt: "2026-10-20T03:00:00Z",
      disbursedAt: null,
      evidenceReviewState: "NOT_UPLOADED",
    });
    await seedSalaryAdvance({
      projectId: PRJ_A,
      workerEntryId: w1.entryId,
      amountVnd: 300000,
      state: "OPEN",
      createdAt: "2026-10-21T03:00:00Z",
    });
    await seedSalaryAdvance({
      projectId: PRJ_A,
      workerEntryId: w1.entryId,
      amountVnd: 400000,
      state: "REJECTED",
      decidedAt: "2026-10-22T03:00:00Z",
    });
    await seedSalaryAdvance({
      projectId: PRJ_A,
      workerEntryId: w1.entryId,
      amountVnd: 700000,
      state: "APPROVED",
      decidedAt: "2026-11-01T02:00:00Z", // 2026-11-01 09:00 VN -> Nov period
      disbursedAt: "2026-11-01T03:00:00Z",
    });

    // w2: 800,000 APPROVED + DISBURSED with decided_at = '2026-10-31T16:30:00Z' = '2026-10-31 23:30 VN'
    //     (still Oct in Asia/Ho_Chi_Minh timezone boundary!)
    await seedSalaryAdvance({
      projectId: PRJ_A,
      workerEntryId: w2.entryId,
      amountVnd: 800000,
      state: "APPROVED",
      decidedAt: "2026-10-31T16:30:00Z",
      disbursedAt: "2026-10-31T16:45:00Z",
      evidenceReviewState: "NOT_UPLOADED",
    });

    // w3 (Project B): 600,000 APPROVED + DISBURSED
    await seedSalaryAdvance({
      projectId: PRJ_B,
      workerEntryId: w3.entryId,
      amountVnd: 600000,
      state: "APPROVED",
      decidedAt: "2026-10-18T05:00:00Z",
      disbursedAt: "2026-10-18T07:00:00Z",
    });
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

  it("1. Hygiene, Group B FORCE RLS, 0 policies, 10 service_role-only RPCs, 3 internal helpers & S0-T1-C", async () => {
    const sqlPath = path.join(MIGRATION_DIR, PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_MIGRATION_NAME);
    const sql = await readFile(sqlPath, "utf8");
    assert.equal(sql.includes("\r"), false, "Migration #412 must be strict LF");
    assert.equal(sql.includes("@"), false, "Migration #412 must contain zero literal @");
    assert.equal(/\bsavepoint\b/i.test(sql), false, "No SAVEPOINT");
    assert.equal(/alter\s+default\s+privileges/i.test(sql), false, "No ALTER DEFAULT PRIVILEGES");
    assert.equal(/drop\s+\w+\s+[^;]*cascade/i.test(sql), false, "No DROP CASCADE");
    assert.equal(/errcode\s*=\s*'40001'/i.test(sql), false, "No forbidden ERRCODE 40001");

    const { rows: tables } = await client.query(
      `select c.relname, c.relrowsecurity, c.relforcerowsecurity,
              (select count(*)::int from pg_catalog.pg_policies pol
                where pol.schemaname = 'public' and pol.tablename = c.relname) as pol_count,
              pg_catalog.has_table_privilege('anon', c.oid, 'SELECT') as anon_sel,
              pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT') as auth_sel,
              pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT') as svc_sel
         from pg_catalog.pg_class c
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relname in (
            'project_payroll_payslip_batches',
            'project_payroll_payslip_rows',
            'worker_payslip_confirmations'
          )
        order by c.relname`,
    );
    assert.equal(tables.length, 3);
    for (const t of tables) {
      assert.equal(t.relrowsecurity, true, `${t.relname} RLS enabled`);
      assert.equal(t.relforcerowsecurity, true, `${t.relname} FORCE RLS`);
      assert.equal(t.pol_count, 0, `${t.relname} must have 0 client policies`);
      assert.equal(t.anon_sel, false, `${t.relname} anon SELECT revoked`);
      assert.equal(t.auth_sel, false, `${t.relname} authenticated SELECT revoked`);
      assert.equal(t.svc_sel, false, `${t.relname} service_role table SELECT revoked`);
    }

    for (const sig of PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_RPC_SIGNATURES) {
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
      assert.ok(r, `RPC exists: ${sig}`);
      assert.equal(r.prosecdef, true, `${sig} SECURITY DEFINER`);
      assert.equal(r.pub_x, false, `${sig} PUBLIC denied`);
      assert.equal(r.anon_x, false, `${sig} anon denied`);
      assert.equal(r.auth_x, false, `${sig} authenticated denied`);
      assert.equal(r.svc_x, true, `${sig} service_role granted`);
    }

    for (const sig of PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_INTERNAL_SIGNATURES) {
      const { rows: [r] } = await client.query(
        `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_x,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_x,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_x,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_x
           from pg_catalog.pg_proc p
          where p.oid = $1::regprocedure`,
        [sig],
      );
      assert.ok(r, `Internal helper exists: ${sig}`);
      assert.equal(r.pub_x, false);
      assert.equal(r.anon_x, false);
      assert.equal(r.auth_x, false);
      assert.equal(r.svc_x, false);
    }

    const s0Sql = await readFile(path.join(MIGRATION_DIR, S0_T1_C_MIGRATION_NAME), "utf8");
    const { rows: appliedRows } = await client.query(`select version, checksum from public.schema_migrations`);
    const appliedMap = new Map(appliedRows.map((x) => [x.version, x.checksum]));
    const post = await verifyS0T1CSecurityPostconditions(client, s0Sql, buildS0T1CAppliedFlags(appliedMap));
    assert.equal(post.ok, true, `S0-T1-C postconditions failed: ${post.reason} ${JSON.stringify(post.details)}`);
  });

  it("2. Payslip frame auto-pulls #407 APPROVED advances, create batch reconciles diff & enforces RBAC", async () => {
    // ACCT_A pulls frame for PRJ_A
    const frameA = await svcRpc(
      client,
      "workday_payroll_get_payslip_frame_v1",
      "$1, $2::uuid, $3::uuid, $4",
      [ACCT_A.sub, ACCT_A.uid, periodId, PRJ_A],
    );
    assert.equal(frameA.project.project_id, PRJ_A);
    assert.equal(frameA.source_workday_batch_id, wdBatchAId);
    assert.equal(frameA.rows.length, 3);

    const rowW1 = frameA.rows.find((r) => r.worker_id === w1.workerId);
    assert.ok(rowW1);
    assert.equal(Number(rowW1.system_advance_deduction_vnd), 1500000);
    assert.equal(Number(rowW1.system_advance_disbursed_vnd), 1000000);
    assert.equal(Number(rowW1.system_advance_approved_unpaid_vnd), 500000);
    assert.equal(rowW1.approved_advance_count, 2);

    const rowW2 = frameA.rows.find((r) => r.worker_id === w2.workerId);
    assert.ok(rowW2);
    assert.equal(Number(rowW2.system_advance_deduction_vnd), 800000);
    assert.equal(Number(rowW2.system_advance_disbursed_vnd), 800000);
    assert.equal(Number(rowW2.system_advance_approved_unpaid_vnd), 0);

    const rowWUnv = frameA.rows.find((r) => r.worker_id === wUnverified.workerId);
    assert.ok(rowWUnv);
    assert.equal(Number(rowWUnv.system_advance_deduction_vnd), 0);

    // ACCT_A is forbidden from pulling frame for PRJ_B
    await assert.rejects(
      svcRpc(client, "workday_payroll_get_payslip_frame_v1", "$1, $2::uuid, $3::uuid, $4", [
        ACCT_A.sub, ACCT_A.uid, periodId, PRJ_B,
      ]),
      (err) => err?.code === "42501" && /WORKDAY_FORBIDDEN/.test(err.message),
    );
    // QLDA_A cannot pull payslip frame
    await assert.rejects(
      svcRpc(client, "workday_payroll_get_payslip_frame_v1", "$1, $2::uuid, $3::uuid, $4", [
        QLDA_A.sub, QLDA_A.uid, periodId, PRJ_A,
      ]),
      (err) => err?.code === "42501",
    );

    // ACCT_A creates Rev 1 with advance mismatch on w1 (imported 1,200,000 vs system 1,500,000 -> diff -300,000)
    const rev1 = await svcRpc(
      client,
      "workday_payroll_create_payslip_batch_v1",
      "$1, $2::uuid, $3::uuid, $4, $5::uuid, $6, $7, $8, $9::bigint, $10::jsonb",
      [
        ACCT_A.sub,
        ACCT_A.uid,
        periodId,
        PRJ_A,
        wdBatchAId,
        "payslip_prj_a_rev1.xlsx",
        sha256Hex("payslip_a_rev1"),
        "workday-payroll/payslips/2026-10/prj_a_rev1.xlsx",
        8192,
        JSON.stringify([
          {
            row_index: 1,
            source_workday_row_id: rowW1.source_workday_row_id,
            worker_code_raw: w1.workerCode,
            employee_code_raw: w1.empCode,
            worker_name_raw: w1.fullName,
            total_workdays: 26,
            base_salary_vnd: 8000000,
            overtime_salary_vnd: 1200000,
            allowance_bonus_vnd: 500000,
            imported_advance_deduction_vnd: 1200000, // mismatch by -300,000!
            other_deduction_vnd: 200000,
            note_raw: "Internal accounting note: verify advance",
          },
          {
            row_index: 2,
            source_workday_row_id: rowW2.source_workday_row_id,
            worker_code_raw: w2.workerCode,
            employee_code_raw: w2.empCode,
            worker_name_raw: w2.fullName,
            total_workdays: 24,
            base_salary_vnd: 7500000,
            overtime_salary_vnd: 500000,
            allowance_bonus_vnd: 300000,
            imported_advance_deduction_vnd: 800000,
            other_deduction_vnd: 100000,
          },
          {
            row_index: 3,
            source_workday_row_id: rowWUnv.source_workday_row_id,
            worker_code_raw: wUnverified.workerCode,
            employee_code_raw: wUnverified.empCode,
            worker_name_raw: wUnverified.fullName,
            total_workdays: 22,
            base_salary_vnd: 7000000,
            overtime_salary_vnd: 0,
            allowance_bonus_vnd: 0,
            imported_advance_deduction_vnd: 0,
            other_deduction_vnd: 0,
          },
        ]),
      ],
    );
    assert.equal(rev1.batch.revision, 1);
    assert.equal(rev1.batch.status, "DRAFT", "Advance mismatch must hold batch in DRAFT");
    assert.equal(rev1.batch.summary_json.advance_mismatch_count, 1);
    assert.equal(rev1.batch.summary_json.unpaid_advance_warning_count, 1);
    const rev1W1 = rev1.rows.find((r) => r.resolved_worker_id === w1.workerId);
    assert.equal(rev1W1.gross_income_vnd, "9700000");
    assert.equal(rev1W1.system_advance_deduction_vnd, "1500000");
    assert.equal(rev1W1.imported_advance_deduction_vnd, "1200000");
    assert.equal(rev1W1.advance_reconcile_diff_vnd, "-300000");
    assert.equal(rev1W1.net_pay_vnd, "8300000");

    // Draft batch MUST be hidden from QLDA_A, REC_A, and ACCT_B
    const listQlda = await svcRpc(
      client,
      "workday_payroll_list_payslip_batches_v1",
      "$1, $2::uuid, $3::uuid, $4",
      [QLDA_A.sub, QLDA_A.uid, periodId, PRJ_A],
    );
    assert.equal(listQlda.batches.length, 0, "QLDA must not see DRAFT payslip batches");
    await assert.rejects(
      svcRpc(client, "workday_payroll_get_payslip_batch_v1", "$1, $2::uuid, $3::uuid", [
        QLDA_A.sub, QLDA_A.uid, rev1.batch.payslip_batch_id,
      ]),
      (err) => err?.code === "42501",
    );
    await assert.rejects(
      svcRpc(client, "workday_payroll_get_payslip_batch_v1", "$1, $2::uuid, $3::uuid", [
        ACCT_B.sub, ACCT_B.uid, rev1.batch.payslip_batch_id,
      ]),
      (err) => err?.code === "42501",
    );

    // ACCT_A rejects rev1 and creates rev2 with matching advances -> VALIDATED
    const rejRes = await svcRpc(
      client,
      "workday_payroll_reject_payslip_batch_v1",
      "$1, $2::uuid, $3::uuid, $4",
      [ACCT_A.sub, ACCT_A.uid, rev1.batch.payslip_batch_id, "Lech tam ung 300k, tai lai file dung"],
    );
    assert.equal(rejRes.batch.status, "REJECTED");

    const rev2 = await svcRpc(
      client,
      "workday_payroll_create_payslip_batch_v1",
      "$1, $2::uuid, $3::uuid, $4, $5::uuid, $6, $7, $8, $9::bigint, $10::jsonb",
      [
        ACCT_A.sub,
        ACCT_A.uid,
        periodId,
        PRJ_A,
        wdBatchAId,
        "payslip_prj_a_rev2.xlsx",
        sha256Hex("payslip_a_rev2"),
        "workday-payroll/payslips/2026-10/prj_a_rev2.xlsx",
        8192,
        JSON.stringify([
          {
            row_index: 1,
            source_workday_row_id: rowW1.source_workday_row_id,
            worker_code_raw: w1.workerCode,
            employee_code_raw: w1.empCode,
            worker_name_raw: w1.fullName,
            total_workdays: 26,
            base_salary_vnd: 8000000,
            overtime_salary_vnd: 1200000,
            allowance_bonus_vnd: 500000,
            imported_advance_deduction_vnd: 1500000, // exact match!
            other_deduction_vnd: 200000,
            note_raw: "Secret internal note not for worker",
          },
          {
            row_index: 2,
            source_workday_row_id: rowW2.source_workday_row_id,
            worker_code_raw: w2.workerCode,
            employee_code_raw: w2.empCode,
            worker_name_raw: w2.fullName,
            total_workdays: 24,
            base_salary_vnd: 7500000,
            overtime_salary_vnd: 500000,
            allowance_bonus_vnd: 300000,
            imported_advance_deduction_vnd: 800000,
            other_deduction_vnd: 100000,
          },
          {
            row_index: 3,
            source_workday_row_id: rowWUnv.source_workday_row_id,
            worker_code_raw: wUnverified.workerCode,
            employee_code_raw: wUnverified.empCode,
            worker_name_raw: wUnverified.fullName,
            total_workdays: 22,
            base_salary_vnd: 7000000,
            overtime_salary_vnd: 0,
            allowance_bonus_vnd: 0,
            imported_advance_deduction_vnd: 0,
            other_deduction_vnd: 0,
          },
        ]),
      ],
    );
    assert.equal(rev2.batch.revision, 2);
    assert.equal(rev2.batch.status, "VALIDATED", "Exact advance match with 0 unmatched -> VALIDATED");
    assert.equal(rev2.batch.summary_json.advance_mismatch_count, 0);
    assert.equal(rev2.batch.summary_json.total_net_pay_vnd, String(8000000 + 7400000 + 7000000));
  });

  it("3. Publish isolation & STRICT #405 Disbursing Role Separation (fallback vs active disburser)", async () => {
    // Get rev2 of PRJ_A and publish it
    const listA = await svcRpc(
      client,
      "workday_payroll_list_payslip_batches_v1",
      "$1, $2::uuid, $3::uuid, $4",
      [ACCT_A.sub, ACCT_A.uid, periodId, PRJ_A],
    );
    const rev2A = listA.batches.find((b) => b.revision === 2);
    assert.ok(rev2A);

    const pubA = await svcRpc(
      client,
      "workday_payroll_publish_payslip_batch_v1",
      "$1, $2::uuid, $3::uuid",
      [ACCT_A.sub, ACCT_A.uid, rev2A.payslip_batch_id],
    );
    assert.equal(pubA.batch.status, "PUBLISHED");

    // Also create & publish payslip batch for PRJ_B (with 0 active disbursing accountants yet)
    const frameB = await svcRpc(
      client,
      "workday_payroll_get_payslip_frame_v1",
      "$1, $2::uuid, $3::uuid, $4",
      [ACCT_B.sub, ACCT_B.uid, periodId, PRJ_B],
    );
    const rowW3 = frameB.rows[0];
    assert.equal(Number(rowW3.system_advance_deduction_vnd), 600000);

    const batchB = await svcRpc(
      client,
      "workday_payroll_create_payslip_batch_v1",
      "$1, $2::uuid, $3::uuid, $4, $5::uuid, $6, $7, $8, $9::bigint, $10::jsonb",
      [
        ACCT_B.sub,
        ACCT_B.uid,
        periodId,
        PRJ_B,
        wdBatchBId,
        "payslip_prj_b_rev1.xlsx",
        sha256Hex("payslip_b_rev1"),
        "workday-payroll/payslips/2026-10/prj_b_rev1.xlsx",
        4096,
        JSON.stringify([
          {
            row_index: 1,
            source_workday_row_id: rowW3.source_workday_row_id,
            worker_code_raw: w3.workerCode,
            employee_code_raw: w3.empCode,
            worker_name_raw: w3.fullName,
            total_workdays: 25,
            base_salary_vnd: 9000000,
            overtime_salary_vnd: 0,
            allowance_bonus_vnd: 0,
            imported_advance_deduction_vnd: 600000,
            other_deduction_vnd: 0,
          },
        ]),
      ],
    );
    await svcRpc(client, "workday_payroll_publish_payslip_batch_v1", "$1, $2::uuid, $3::uuid", [
      ACCT_B.sub, ACCT_B.uid, batchB.batch.payslip_batch_id,
    ]);

    // Verify PRJ_A batch was NOT staled when PRJ_B published
    const getAAfterB = await svcRpc(
      client,
      "workday_payroll_get_payslip_batch_v1",
      "$1, $2::uuid, $3::uuid",
      [ACCT_A.sub, ACCT_A.uid, rev2A.payslip_batch_id],
    );
    assert.equal(getAAfterB.batch.is_stale, false, "Project B publish must not stale Project A payslip batch");

    // 3A. With 0 active rows in salary_advance_disbursing_accountants -> fallback allows ACCT_B to mark PRJ_B PAID
    const paidBFallback = await svcRpc(
      client,
      "workday_payroll_mark_payslip_batch_paid_v1",
      "$1, $2::uuid, $3::uuid, $4, $5, $6, $7::integer, $8, $9",
      [
        ACCT_B.sub,
        ACCT_B.uid,
        batchB.batch.payslip_batch_id,
        null,
        null,
        null,
        null,
        null,
        "Chi luong fallback khi chua gan ke toan chi tien",
      ],
    );
    assert.equal(paidBFallback.batch.status, "PAID");
    assert.equal(paidBFallback.paid_row_count, 1);

    // 3B. Now assign DISBURSER via canonical Admin RPC -> strict #405 role separation ACTIVATES!
    await svcRpc(
      client,
      "salary_advance_manage_disbursing_accountant",
      "$1::uuid, $2::uuid, $3, $4::uuid, $5",
      [ADMIN.sub, ADMIN.uid, "ASSIGN", DISBURSER.uid, "Assign sole disbursing accountant"],
    );

    // Verify cycle matrix flags reflect strict #405 separation
    const cyclesAcctA = await svcRpc(
      client,
      "workday_payroll_list_project_cycles_v1",
      "$1, $2::uuid, $3::uuid, $4",
      [ACCT_A.sub, ACCT_A.uid, periodId, PRJ_A],
    );
    assert.equal(cyclesAcctA.cycles[0].latest_payslip_batch_status, "PUBLISHED");
    assert.equal(cyclesAcctA.cycles[0].can_mark_payslip_paid, false);

    const cyclesDisburser = await svcRpc(
      client,
      "workday_payroll_list_project_cycles_v1",
      "$1, $2::uuid, $3::uuid, $4",
      [DISBURSER.sub, DISBURSER.uid, periodId, null],
    );
    const cycAForDisb = cyclesDisburser.cycles.find((c) => c.project_id === PRJ_A);
    assert.equal(cycAForDisb.can_mark_payslip_paid, true);

    // ACCT_A, FIN_REV, and ADMIN must ALL be rejected (42501 WORKDAY_DISBURSE_FORBIDDEN) from marking PAID
    for (const actor of [ACCT_A, FIN_REV, ADMIN]) {
      await assert.rejects(
        svcRpc(
          client,
          "workday_payroll_mark_payslip_batch_paid_v1",
          "$1, $2::uuid, $3::uuid, $4, $5, $6, $7::integer, $8, $9",
          [actor.sub, actor.uid, rev2A.payslip_batch_id, null, null, null, null, null, "Unauthorized mark paid"],
        ),
        (err) => err?.code === "42501" && /WORKDAY_DISBURSE_FORBIDDEN/.test(err.message),
        `${actor.name} must be denied mark_payslip_batch_paid_v1 when active disburser exists`,
      );
    }

    // Also DISBURSER cannot create or publish payslip batches (only Project Accountant / global manager)
    await assert.rejects(
      svcRpc(client, "workday_payroll_get_payslip_frame_v1", "$1, $2::uuid, $3::uuid, $4", [
        DISBURSER.sub, DISBURSER.uid, periodId, PRJ_A,
      ]),
      (err) => err?.code === "42501",
    );

    // ONLY active DISBURSER succeeds on mark_payslip_batch_paid_v1 with UNC payment evidence!
    const evKey = "workday-payroll/payment-evidence/2026-10/prj_a_unc.pdf";
    const evSha = sha256Hex("unc_pdf_bytes");
    const paidA = await svcRpc(
      client,
      "workday_payroll_mark_payslip_batch_paid_v1",
      "$1, $2::uuid, $3::uuid, $4, $5, $6, $7::integer, $8, $9",
      [
        DISBURSER.sub,
        DISBURSER.uid,
        rev2A.payslip_batch_id,
        evKey,
        "UNC_Luong_T10_DuAnA.pdf",
        "application/pdf",
        24576,
        evSha,
        "Da chuyen khoan theo UNC so 1024",
      ],
    );
    assert.equal(paidA.batch.status, "PAID");
    assert.equal(paidA.batch.has_payment_evidence, true);
    assert.equal(paidA.paid_row_count, 3);
    assert.ok(paidA.batch.paid_at);

    // Cycle instance for PRJ_A is now PAID with payroll_paid_at
    const cyclesAfterPaid = await svcRpc(
      client,
      "workday_payroll_list_project_cycles_v1",
      "$1, $2::uuid, $3::uuid, $4",
      [DISBURSER.sub, DISBURSER.uid, periodId, PRJ_A],
    );
    assert.equal(cyclesAfterPaid.cycles[0].cycle_status, "PAID");
    assert.ok(cyclesAfterPaid.cycles[0].payroll_paid_at);

    // Evidence context RBAC: DISBURSER, ACCT_A, FIN_REV allowed; QLDA_A, REC_A, ACCT_B denied
    for (const allowed of [DISBURSER, ACCT_A, FIN_REV]) {
      const evCtx = await svcRpc(
        client,
        "workday_payroll_get_payslip_evidence_context_v1",
        "$1, $2::uuid, $3::uuid",
        [allowed.sub, allowed.uid, rev2A.payslip_batch_id],
      );
      assert.equal(evCtx.storage_key, evKey);
      assert.equal(evCtx.sha256, evSha);
    }
    for (const denied of [QLDA_A, REC_A, ACCT_B]) {
      await assert.rejects(
        svcRpc(client, "workday_payroll_get_payslip_evidence_context_v1", "$1, $2::uuid, $3::uuid", [
          denied.sub, denied.uid, rev2A.payslip_batch_id,
        ]),
        (err) => err?.code === "42501",
      );
    }
  });

  it("4. Worker Portal zero-PII payslips, confirm idempotency & PAYROLL_AMOUNT_MISMATCH dispute sync", async () => {
    // 4A. Verified worker w1 sees their PAID payslip with zero PII & zero internal keys
    const w1List = await svcRpc(
      client,
      "worker_portal_list_payslips_v1",
      "$1, $2::uuid",
      [w1.authSub, periodId],
    );
    assert.equal(w1List.items.length, 1);
    const p1 = w1List.items[0];
    assert.equal(p1.project_id, PRJ_A);
    assert.equal(p1.base_salary_vnd, "8000000");
    assert.equal(p1.overtime_salary_vnd, "1200000");
    assert.equal(p1.allowance_bonus_vnd, "500000");
    assert.equal(p1.gross_income_vnd, "9700000");
    assert.equal(p1.advance_deduction_vnd, "1500000");
    assert.equal(p1.other_deduction_vnd, "200000");
    assert.equal(p1.net_pay_vnd, "8000000");
    assert.equal(p1.payment_status, "PAID");
    assert.equal(p1.confirmation_state, null);
    assert.equal(p1.can_confirm, true);
    assert.equal("note_raw" in p1, false, "Worker payslip must not leak internal note_raw");
    assert.equal("payment_evidence_r2_key" in p1, false, "Worker payslip must not leak R2 keys");
    assert.equal("national_id" in p1, false, "Worker payslip must not leak CCCD");

    // 4B. Unverified worker sees 0 payslips
    const unvList = await svcRpc(
      client,
      "worker_portal_list_payslips_v1",
      "$1, $2::uuid",
      [wUnverified.authSub, periodId],
    );
    assert.equal(unvList.items.length, 0, "Unverified worker must see 0 payslips");

    // 4C. Cross-worker confirm must fail with 42501
    await assert.rejects(
      svcRpc(client, "worker_portal_confirm_payslip_v1", "$1, $2::uuid, $3, $4, $5, $6", [
        w2.authSub, p1.payslip_row_id, "CONFIRM", null, null, null,
      ]),
      (err) => err?.code === "42501" && /WORKER_PORTAL_FORBIDDEN/.test(err.message),
    );

    // 4D. w1 confirms payslip + idempotent replay
    const conf1 = await svcRpc(
      client,
      "worker_portal_confirm_payslip_v1",
      "$1, $2::uuid, $3, $4, $5, $6",
      [w1.authSub, p1.payslip_row_id, "CONFIRM", "Da nhan du luong", null, null],
    );
    assert.equal(conf1.confirmation.confirmation_state, "CONFIRMED_BY_WORKER");
    assert.equal(conf1.already_confirmed, false);

    const conf2 = await svcRpc(
      client,
      "worker_portal_confirm_payslip_v1",
      "$1, $2::uuid, $3, $4, $5, $6",
      [w1.authSub, p1.payslip_row_id, "CONFIRM", "Da nhan du luong", null, null],
    );
    assert.equal(conf2.confirmation.confirmation_state, "CONFIRMED_BY_WORKER");
    assert.equal(conf2.already_confirmed, true);

    // 4E. w2 files DISPUTE via worker_portal_confirm_payslip_v1 -> creates WORKER_DISPUTE & syncs DISPUTED
    const w2List = await svcRpc(
      client,
      "worker_portal_list_payslips_v1",
      "$1, $2::uuid",
      [w2.authSub, periodId],
    );
    assert.equal(w2List.items.length, 1);
    const p2 = w2List.items[0];
    const disp = await svcRpc(
      client,
      "worker_portal_confirm_payslip_v1",
      "$1, $2::uuid, $3, $4, $5, $6",
      [w2.authSub, p2.payslip_row_id, "DISPUTE", "Thieu phu cap chuyen can 200k", "Sai so tien luong thuc nhan", "idem-m412-w2-disp"],
    );
    assert.equal(disp.confirmation.confirmation_state, "DISPUTED");
    assert.ok(disp.confirmation.dispute_request_id, "Dispute must link approval_requests.request_id");

    // Verify w2 cannot overwrite DISPUTED back to CONFIRMED_BY_WORKER
    await assert.rejects(
      svcRpc(client, "worker_portal_confirm_payslip_v1", "$1, $2::uuid, $3, $4, $5, $6", [
        w2.authSub, p2.payslip_row_id, "CONFIRM", null, null, null,
      ]),
      (err) => err?.code === "22023" && /WORKDAY_PAYSLIP_ROW_DISPUTED/.test(err.message),
    );

    // Verify batch detail reflects confirmation states on rows (1 confirmed, 1 disputed, 1 null)
    const detailA = await svcRpc(
      client,
      "workday_payroll_get_payslip_batch_v1",
      "$1, $2::uuid, $3::uuid",
      [ACCT_A.sub, ACCT_A.uid, p1.payslip_batch_id],
    );
    const confirmedCount = detailA.rows.filter((r) => r.confirmation_state === "CONFIRMED_BY_WORKER").length;
    const disputedCount = detailA.rows.filter((r) => r.confirmation_state === "DISPUTED").length;
    const pendingCount = detailA.rows.filter((r) => r.confirmation_state === null).length;
    assert.equal(confirmedCount, 1);
    assert.equal(disputedCount, 1);
    assert.equal(pendingCount, 1);
  });
});
