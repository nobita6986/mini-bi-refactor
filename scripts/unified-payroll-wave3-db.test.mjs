/**
 * Unified Payroll Wave 3 (PR 3 / Migration #423) — Real PostgreSQL 18 Acceptance Suite.
 *
 * Pure ESM (`node --test`). Verifies:
 *   1. Migration #423 hygiene (strict LF, 0 '@', 0 SAVEPOINT, 0 ALTER DEFAULT PRIVILEGES,
 *      0 DROP CASCADE), 2 new Group B tables (FORCE RLS, 0 client policies, 0 table grants),
 *      `vendor_id_snapshot` column is `text` (matching `public.vendors.vendor_id`),
 *      12 service_role-only RPCs, 3 internal helpers with 0 EXECUTE grants, and S0-T1-C
 *      postconditions.
 *   2. HRP vs Vendor deduction item auto-routing (`WORKER_PAYSLIP_HRP` vs
 *      `VENDOR_SETTLEMENT_DEDUCTION`), PM forbidden (`42501`), and soft delete.
 *   3. Flexible salary advance `deduct_in_period_month` & `recovery_disposition`
 *      (`NORMAL_DEDUCT` | `CARRYOVER_NEXT_PERIOD` | `PM_RECOVERY`).
 *   4. Unified Ledger Frame v2 (70% pre-filled: BCC hours, advances, weekly paid W1..W5,
 *      overpaid weekly warning when weekly hours > BCC hours, HRP vs Vendor deductions,
 *      leading-zero bank STK) & Import Unified Payslip Batch v2 (negative carryover creation,
 *      disposition switching, next-period pull & auto-settlement, reject revert).
 *   5. Bank Payout List (`payable_with_bank` vs `missing_bank_warnings`, leading-zero STK,
 *      excluding negative & vendor rows by default) & Vendor Settlement Summary (per-vendor
 *      LCN, vendor-routed deductions, net payable).
 *   6. Branch Finance Cash Out (informational ONLY, `is_pnl_included = false`, zero P&L
 *      pollution) & P&L `AUTO_SYNC` (`WORKER_PAYROLL_HRP` ONLY, zero vendor rows, zero
 *      double-counting of advances/weekly, idempotent no-op, atomic void-and-replace on revision).
 *   7. Worker Portal Wave 3 breakdown (`weekly_paid_w1..w5_vnd`, deductions, `net_disposition`),
 *      `worker_portal_list_workday_checks_v1` (`daily_breakdown_json` & `shift_hours_json`),
 *      and ironclad Worker Evidence PII Isolation (`worker_portal_get_payslip_evidence_context_v1`
 *      allows ONLY own `WORKER_VISIBLE` + `PM_INDIVIDUAL_PROOF`, strictly rejects `PM_GROUP_SHEET`,
 *      `DISBURSEMENT_BILL`, and other workers' proofs).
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
  runMigrationApply,
  S0_T1_C_MIGRATION_NAME,
  UNIFIED_PAYROLL_LEDGER_WAVE3_INTERNAL_SIGNATURES,
  UNIFIED_PAYROLL_LEDGER_WAVE3_MIGRATION_NAME,
  UNIFIED_PAYROLL_LEDGER_WAVE3_RPC_SIGNATURES,
  verifyS0T1CSecurityPostconditions,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const TEST_DB = "unified_payroll_wave3_423_test";

let seq = 1;
function nextUuid() {
  return `e4230000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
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

describe("Wave 3 — Unified Ledger, Bank Payout, Vendor Settlement, Branch P&L & Portal (Migration #423, PG18)", () => {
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

  const ADMIN = { sub: nextUuid(), uid: nextUuid(), name: "System Admin 423" };
  const ACCT_A = { sub: nextUuid(), uid: nextUuid(), name: "Project Accountant 423" };
  const DISBURSER = { sub: nextUuid(), uid: nextUuid(), name: "Disbursing Accountant 423" };
  const QLDA_A = { sub: nextUuid(), uid: nextUuid(), name: "QLDA Project 423" };

  const PRJ_A = "m423_value_factory";
  const VENDOR_ALPHA = "VND_423_ALPHA";

  let branchId;
  let teamId;
  let recHrpId;
  let recVendorId;

  let wHrp1; // Payable + valid bank (leading zero STK) + overpaid weekly warning
  let wHrp2; // Payable + missing bank
  let wHrp3; // Negative net (-5,000,000 VND) -> carryover next period
  let wVendor1; // Vendor worker -> excluded from bank payout & Branch P&L HRP

  let workerAccount1;
  let workerAccount2;

  let reconM1Id;
  let ppM1Id;
  let ppM2Id;
  let subM1W1Id;
  let bccBatchM1Id;

  let advReqM1Id;
  let advReqShiftId;
  let m1PayslipBatchId;
  let m1RowHrp1Id;
  let m1RowHrp3Id;

  async function seedInternalUser(u, empCode, deptId) {
    await client.query("insert into auth.users (id) values ($1::uuid) on conflict do nothing", [u.sub]);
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
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'm423 seed')`,
      [u.uid, personId],
    );
    await client.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'm423 seed')`,
      [personId, deptId],
    );
  }

  async function seedRecruiter({ displayName, personnelCode = null, appUserId = null, providerType = "hrp", vendorId = null }) {
    const rid = nextUuid();
    await client.query(
      `insert into public.recruiters (recruiter_id, display_name, personnel_code, active, version)
       values ($1::uuid, $2, $3, true, 1)`,
      [rid, displayName, personnelCode],
    );
    await client.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, vendor_id, valid_from, is_current)
       values ($1::uuid, $2, $3, '2025-01-01', true)`,
      [rid, providerType, vendorId],
    );
    if (providerType === "hrp") {
      await client.query(
        `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
         values ($1::uuid, $2::uuid, '2025-01-01', true)`,
        [rid, teamId],
      );
    }
    if (appUserId) {
      await client.query(
        `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, is_current, valid_from)
         values ($1::uuid, $2::uuid, true, true, '2025-01-01')`,
        [appUserId, rid],
      );
    }
    return rid;
  }

  async function seedWorkerEntry({
    fullName,
    workerCode,
    cccd12,
    empCode,
    recruiterId,
    providerType = "hrp",
    vendorId = null,
    firstWorkDate = "2026-09-01",
    bankAccountNumber = null,
    bankName = null,
  }) {
    const workerId = nextUuid();
    const candidateId = nextUuid();
    const submissionId = nextUuid();
    const entryId = nextUuid();

    await client.query("begin");
    await client.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candidateId]);
    await client.query(
      `insert into public.worker_profiles (
         worker_id, worker_code, identity_status, national_id_normalized, national_id_kind,
         display_name, display_name_norm, profile_candidate_id, version
       ) values (
         $1::uuid, $2, 'VERIFIED', $3, 'CCCD_12', $4, public.worker_identity_normalize_name($4), $5::uuid, 1
       )`,
      [workerId, workerCode, cccd12, fullName, candidateId],
    );
    await client.query(
      `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, version)
       values ($1::uuid, $2::uuid, 'DRAFT', 1)`,
      [submissionId, ADMIN.uid],
    );
    const details = {
      display_name: fullName,
      date_of_birth: { state: "provided", value: "1997-04-10" },
      national_id: { state: "provided", value: cccd12 },
      address: { state: "provided", value: "Bac Ninh" },
      phone: { state: "provided", value: "0912345670" },
    };
    const { rows: [{ vendor_team_id: vendorTeamId }] } = await client.query(
      "select public.direct_entry_system_vendor_team_id() as vendor_team_id",
    );
    const effectiveTeamId = providerType === "vendor" ? vendorTeamId : teamId;
    await client.query(
      `insert into public.direct_entries (
         entry_id, submission_id, candidate_id, created_by_user_id, project_id,
         first_work_date, employee_code, worker_details, recruiter_id, team_id,
         provider_type, vendor_id, labor_type, worker_id, version
       ) values (
         $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5,
         $6::date, $7, $8::jsonb, $9::uuid, $10::uuid,
         $11, $12, 'TEMPORARY', $13::uuid, 1
       )`,
      [
        entryId,
        submissionId,
        candidateId,
        ADMIN.uid,
        PRJ_A,
        firstWorkDate,
        empCode,
        JSON.stringify(details),
        recruiterId,
        effectiveTeamId,
        providerType,
        vendorId,
        workerId,
      ],
    );
    if (bankAccountNumber && bankName) {
      await client.query(
        `insert into public.direct_entry_payments (
           entry_id, state, account_number, bank_name, account_holder_name, version
         ) values ($1::uuid, 'provided', $2, $3, $4, 1)`,
        [entryId, bankAccountNumber, bankName, fullName.toUpperCase()],
      );
    }
    await client.query(
      `update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = version + 1 where submission_id = $1::uuid`,
      [submissionId],
    );
    const reasonId = nextUuid();
    await client.query(
      `insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text)
       values ($1::uuid, $2::uuid, 'm423 seed ON')`,
      [reasonId, ADMIN.uid],
    );
    await client.query(
      `insert into public.direct_entry_employment_status_events (
         entry_id, status, effective_date, version, actor_user_id, reason_id
       ) values ($1::uuid, 'ON', $2::date, 1, $3::uuid, $4::uuid)`,
      [entryId, firstWorkDate, ADMIN.uid, reasonId],
    );
    await client.query("commit");
    return { workerId, entryId, workerCode, empCode, fullName, cccd12 };
  }

  async function seedWorkerPortalAccount(w) {
    const authSub = nextUuid();
    const appUserId = nextUuid();
    const workerAccountId = nextUuid();
    await client.query("insert into auth.users (id) values ($1::uuid) on conflict do nothing", [authSub]);
    await client.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [appUserId, authSub, w.fullName],
    );
    await client.query(
      `insert into public.worker_accounts (
         worker_account_id, cccd_normalized, cccd_last4, internal_login_code,
         app_user_id, display_name, account_state, activated_at
       ) values ($1::uuid, $2, $3, $4, $5::uuid, $6, 'ACTIVE', now())`,
      [workerAccountId, w.cccd12, w.cccd12.slice(-4), `nld_${sha256Hex(w.cccd12).slice(0, 32)}`, appUserId, w.fullName],
    );
    await client.query(
      `insert into public.worker_account_entry_links (
         worker_account_id, entry_id, link_state,
         verified_cccd_snapshot, verified_entry_version, verified_at, verified_by_app_user_id
       ) values ($1::uuid, $2::uuid, 'VERIFIED', $3, 1, now(), $4::uuid)
       on conflict do nothing`,
      [workerAccountId, w.entryId, w.cccd12, ADMIN.uid],
    );
    return { authSub, appUserId, workerAccountId };
  }

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "unified-payroll-wave3-"));
    dataDir = path.join(tempDir, "data");
    port = await freePort();

    runBin(
      initdb,
      ["-D", dataDir, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--no-locale"],
      { ignoreOutput: true },
    );
    runBin(
      pgCtl,
      [
        "-D",
        dataDir,
        "-l",
        path.join(tempDir, "pg.log"),
        "-o",
        `-h 127.0.0.1 -p ${port}${process.platform === "win32" ? "" : ` -k ${tempDir}`}`,
        "-w",
        "start",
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
      create table auth.users (id uuid primary key);
      create table public.schema_migrations (
        version text primary key,
        checksum text not null,
        applied_at timestamptz not null default now()
      );
    `);

    const applyResult = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: `postgres://postgres@127.0.0.1:${port}/${TEST_DB}` }),
      createClient: (url) => new Client({ connectionString: url }),
      log() {},
    });
    assert.ok(applyResult.appliedCount >= 423, `expected >= 423 migrations applied, got ${applyResult.appliedCount}`);

    // Lookup departments & groups
    const { rows: depts } = await client.query(
      "select department_id, system_key from public.organization_departments where is_active = true",
    );
    const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
    const { rows: grps } = await client.query(
      "select group_id, code from public.authz_user_groups where active = true",
    );
    const grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));

    await seedInternalUser(ADMIN, "M423-ADM", deptByKey.MANAGEMENT_BOD);
    await seedInternalUser(ACCT_A, "M423-ACT", deptByKey.ACCOUNTING);
    await seedInternalUser(DISBURSER, "M423-DSB", deptByKey.ACCOUNTING);
    await seedInternalUser(QLDA_A, "M423-PM", deptByKey.RECRUITMENT);

    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values
         ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'm423 admin'),
         ($3::uuid, $4::uuid, 'ADMIN_ASSIGNMENT', 'm423 acct'),
         ($3::uuid, $5::uuid, 'ADMIN_ASSIGNMENT', 'm423 disb'),
         ($6::uuid, $7::uuid, 'ADMIN_ASSIGNMENT', 'm423 pm')`,
      [
        grpByCode.SYSTEM_ADMIN, ADMIN.uid,
        grpByCode.ACCOUNTING_OPERATIONS, ACCT_A.uid, DISBURSER.uid,
        grpByCode.RECRUITER_OPERATIONS, QLDA_A.uid,
      ],
    );

    // Seed Branch, Team, Project, Vendor, Accountants, PM
    branchId = nextUuid();
    await client.query(
      `insert into public.attendance_branches (
         branch_id, branch_code, display_name, branch_kind, lifecycle_status,
         address, latitude, longitude, active, version, created_by_user_id, updated_by_user_id
       ) values (
         $1::uuid, 'BN_423', 'Chi nhánh Bắc Ninh 423', 'BRANCH', 'ACTIVE',
         'Bac Ninh', 21.18, 106.07, true, 1, $2::uuid, $2::uuid
       )`,
      [branchId, ADMIN.uid],
    );

    teamId = nextUuid();
    await client.query(
      "insert into public.teams (team_id, code, display_name, active, version) values ($1::uuid, 'M423_TEAM', 'Đội 423', true, 1)",
      [teamId],
    );
    await client.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version, branch_id)
       values ($1, 'Dự án Value 423', true, 1, $2::uuid)`,
      [PRJ_A, branchId],
    );
    await client.query(
      `insert into public.direct_entry_project_team_scopes (project_id, team_id, valid_from, is_current, version, granted_by_user_id)
       values ($1, $2::uuid, '2025-01-01', true, 1, $3::uuid)`,
      [PRJ_A, teamId, ADMIN.uid],
    );
    await client.query(
      `insert into public.vendors (vendor_id, display_name, active, version)
       values ($1, 'Vendor Alpha 423', true, 1)`,
      [VENDOR_ALPHA],
    );

    // Assign PM & Project Accountant & Disburser via official tables/RPCs
    const { rows: [{ today_vn: todayVn }] } = await client.query(
      "select public.direct_entry_authorization_date()::text as today_vn",
    );
    await svcRpc(
      client,
      "salary_advance_manage_disbursing_accountant",
      "$1::uuid, $2::uuid, 'ASSIGN', $3::uuid, 'Seed Disburser 423'",
      [ADMIN.sub, ADMIN.uid, DISBURSER.uid],
    );
    await svcRpc(
      client,
      "vendor_finance_assign_project_accountant_admin",
      "$1::uuid, $2::uuid, $3, $4::uuid, 0, $5::date, 'Seed PA 423', $6::uuid, $7",
      [ADMIN.sub, ADMIN.uid, PRJ_A, ACCT_A.uid, todayVn, nextUuid(), sha256Hex("m423-pa")],
    );

    const qldaRecId = await seedRecruiter({ displayName: QLDA_A.name, appUserId: QLDA_A.uid, providerType: "hrp" });
    await client.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ($1, $2::uuid, '2025-01-01', true)`,
      [PRJ_A, qldaRecId],
    );

    recHrpId = await seedRecruiter({ displayName: "Nguyễn Tuyển 423", personnelCode: "TD423_1", providerType: "hrp" });
    recVendorId = await seedRecruiter({ displayName: "Vendor Alpha Rep", personnelCode: "VND423_1", providerType: "vendor", vendorId: VENDOR_ALPHA });

    wHrp1 = await seedWorkerEntry({
      fullName: "Nguyễn Văn Một",
      workerCode: "NLD-0423001",
      cccd12: "026097004231",
      empCode: "hrp-2026-423001",
      recruiterId: recHrpId,
      providerType: "hrp",
      bankAccountNumber: "00123456789",
      bankName: "Vietcombank",
    });
    wHrp2 = await seedWorkerEntry({
      fullName: "Trần Thị Hai",
      workerCode: "NLD-0423002",
      cccd12: "026097004232",
      empCode: "hrp-2026-423002",
      recruiterId: recHrpId,
      providerType: "hrp",
      bankAccountNumber: null,
      bankName: null,
    });
    wHrp3 = await seedWorkerEntry({
      fullName: "Lê Văn Ba",
      workerCode: "NLD-0423003",
      cccd12: "026097004233",
      empCode: "hrp-2026-423003",
      recruiterId: recHrpId,
      providerType: "hrp",
      bankAccountNumber: "00998877665",
      bankName: "MB Bank",
    });
    wVendor1 = await seedWorkerEntry({
      fullName: "Phạm Văn Vendor",
      workerCode: "NLD-0423004",
      cccd12: "026097004234",
      empCode: "hrp-2026-423004",
      recruiterId: recVendorId,
      providerType: "vendor",
      vendorId: VENDOR_ALPHA,
      bankAccountNumber: "00776655443",
      bankName: "BIDV",
    });

    workerAccount1 = await seedWorkerPortalAccount(wHrp1);
    workerAccount2 = await seedWorkerPortalAccount(wHrp2);

    // Seed two recon periods & project pay periods: 2026-10 (M1) & 2026-11 (M2)
    const perM1 = await svcRpc(
      client,
      "workday_payroll_upsert_period_v1",
      "$1, $2::uuid, null, $3, $4, $5::date, $6::date, 'OPEN'",
      [ADMIN.sub, ADMIN.uid, "2026-10", "Tháng 10/2026", "2026-10-01", "2026-10-31"],
    );
    reconM1Id = perM1.period.period_id;

    await svcRpc(
      client,
      "workday_payroll_upsert_period_v1",
      "$1, $2::uuid, null, $3, $4, $5::date, $6::date, 'OPEN'",
      [ADMIN.sub, ADMIN.uid, "2026-11", "Tháng 11/2026", "2026-11-01", "2026-11-30"],
    );

    const ppM1Res = await svcRpc(
      client,
      "workday_payroll_upsert_project_pay_period_v1",
      "$1, $2::uuid, $3, 'TEMPORARY', '2026-10', $4::date, $5::date, 'OPEN', true, null",
      [ADMIN.sub, ADMIN.uid, PRJ_A, "2026-10-01", "2026-10-31"],
    );
    ppM1Id = ppM1Res.period.project_pay_period_id;
    const m1Subs = ppM1Res.subperiods ?? ppM1Res.period?.subperiods;
    subM1W1Id = m1Subs[0].subperiod_id;

    const ppM2Res = await svcRpc(
      client,
      "workday_payroll_upsert_project_pay_period_v1",
      "$1, $2::uuid, $3, 'TEMPORARY', '2026-11', $4::date, $5::date, 'OPEN', true, null",
      [ADMIN.sub, ADMIN.uid, PRJ_A, "2026-11-01", "2026-11-30"],
    );
    ppM2Id = ppM2Res.period.project_pay_period_id;

    // Seed PUBLISHED BCC batch in M1 (Worker 1 has 40h BCC, daily_breakdown_json & shift hours)
    bccBatchM1Id = nextUuid();
    await client.query(
      `insert into public.payroll_import_batches (
         batch_id, period_id, project_pay_period_id, scope_project_id, revision,
         file_name, file_sha256, r2_object_key, file_size_bytes, schema_version,
         status, is_stale, published_at, published_by_app_user_id, uploaded_by_app_user_id
       ) values (
         $1::uuid, $2::uuid, $3::uuid, $4, 1,
         'bcc_m1.xlsx', $5, 'bcc/m423/m1.xlsx', 4096, 'bcc_universal_v2',
         'PUBLISHED', false, now(), $6::uuid, $6::uuid
       )`,
      [bccBatchM1Id, reconM1Id, ppM1Id, PRJ_A, sha256Hex("bcc_m1"), ADMIN.uid],
    );
    const bccDailyW1 = {
      "2026-10-01": { regular_day_100_h: 8, ot_day_150_h: 2 },
      "2026-10-02": { regular_day_100_h: 8, ot_day_150_h: 2 },
      "2026-10-03": { regular_day_100_h: 8, ot_day_150_h: 2 },
      "2026-10-04": { regular_day_100_h: 8, ot_day_150_h: 2 },
    };
    await client.query(
      `insert into public.payroll_import_rows (
         batch_id, period_id, project_id, sheet_name, row_index,
         resolved_worker_id, resolved_entry_id, resolved_recruiter_id,
         factory_worker_code_raw, employee_code_raw, worker_name_raw, worker_name_norm, company_raw,
         match_tier, total_workdays, hc_workdays, total_hours,
         regular_day_100_h, ot_day_150_h, meal_count, daily_breakdown_json
       ) values
         ($1::uuid, $2::uuid, $3, 'Sheet1', 1, $4::uuid, $5::uuid, $6::uuid, $7, $8, $9, public.worker_identity_normalize_name($9), 'Value 423',
          'AUTO_DETERMINISTIC', 4.0, 4.0, 40.0, 32.0, 8.0, 4, $10::jsonb),
         ($1::uuid, $2::uuid, $3, 'Sheet1', 2, $11::uuid, $12::uuid, $6::uuid, $13, $14, $15, public.worker_identity_normalize_name($15), 'Value 423',
          'AUTO_DETERMINISTIC', 20.0, 20.0, 160.0, 160.0, 0, 20, null),
         ($1::uuid, $2::uuid, $3, 'Sheet1', 3, $16::uuid, $17::uuid, $18::uuid, $19, $20, $21, public.worker_identity_normalize_name($21), 'Value 423',
          'AUTO_DETERMINISTIC', 22.0, 22.0, 176.0, 176.0, 0, 22, null)`,
      [
        bccBatchM1Id, reconM1Id, PRJ_A,
        wHrp1.workerId, wHrp1.entryId, recHrpId, wHrp1.workerCode, wHrp1.empCode, wHrp1.fullName, JSON.stringify(bccDailyW1),
        wHrp2.workerId, wHrp2.entryId, wHrp2.workerCode, wHrp2.empCode, wHrp2.fullName,
        wVendor1.workerId, wVendor1.entryId, recVendorId, wVendor1.workerCode, wVendor1.empCode, wVendor1.fullName,
      ],
    );

    // Seed PAID weekly payslip batch in M1 Week 1 for Worker 1: 56 hours (> 40h BCC => OVERPAID_WEEKLY_WARNING!) & 2,000,000 VND
    const wkBatchRes = await svcRpc(
      client,
      "workday_payroll_create_weekly_payslip_batch_v1",
      "$1, $2::uuid, $3, $4::uuid, null, 'PM_HANDOVER', null, null, null, null, $5::jsonb",
      [
        ACCT_A.sub,
        ACCT_A.uid,
        PRJ_A,
        subM1W1Id,
        JSON.stringify([
          {
            worker_entry_id: wHrp1.entryId,
            total_work_hours: 56,
            total_workdays: 7,
            base_salary_vnd: 2000000,
            net_pay_vnd: 2000000,
            payout_channel: "PM_HANDOVER",
          },
        ]),
      ],
    );
    const wkBatchId = wkBatchRes.batch.payslip_batch_id;
    await svcRpc(client, "workday_payroll_publish_payslip_batch_v1", "$1, $2::uuid, $3::uuid", [
      ACCT_A.sub, ACCT_A.uid, wkBatchId,
    ]);
    await svcRpc(
      client,
      "workday_payroll_mark_payslip_batch_paid_v1",
      "$1, $2::uuid, $3::uuid, $4, 'unc_w1.jpg', 'image/jpeg', 2048, $5, 'Chi luong tuan 1'",
      [DISBURSER.sub, DISBURSER.uid, wkBatchId, "payroll/m423/unc_w1.jpg", sha256Hex("unc_w1")],
    );

    // Seed 2 APPROVED + DISBURSED salary advances in M1 (Oct 2026):
    // - advReqM1Id: 1,500,000 VND for Worker 2 (deducted in 2026-10)
    // - advReqShiftId: 1,000,000 VND for Worker 3 (created 2026-10-30, later shifted to 2026-11!)
    advReqM1Id = nextUuid();
    advReqShiftId = nextUuid();
    await client.query("begin");
    await client.query("select pg_catalog.set_config('salary_advance.write_marker', 'on', true)");
    await client.query(
      `insert into public.salary_advance_requests (
         request_id, project_id, worker_entry_id, requested_amount_vnd, initial_content,
         request_state, evidence_review_state, created_by_user_id, decided_by_user_id,
         decided_at, disbursed_at, disbursed_by_user_id, last_actor_user_id, version
       ) values
         ($1::uuid, $2, $3::uuid, 1500000, 'Ung luong dot 1', 'APPROVED', 'NOT_UPLOADED',
          $4::uuid, $5::uuid, '2026-10-15T04:00:00Z', '2026-10-15T05:00:00Z', $6::uuid, $6::uuid, 2),
         ($7::uuid, $2, $8::uuid, 1000000, 'Ung luong cuoi thang', 'APPROVED', 'NOT_UPLOADED',
          $4::uuid, $5::uuid, '2026-10-30T04:00:00Z', '2026-10-30T05:00:00Z', $6::uuid, $6::uuid, 2)`,
      [advReqM1Id, PRJ_A, wHrp2.entryId, QLDA_A.uid, ACCT_A.uid, DISBURSER.uid, advReqShiftId, wHrp3.entryId],
    );
    await client.query("commit");
  });

  after(async () => {
    await client?.end().catch(() => {});
    await admin?.end().catch(() => {});
    if (serverStarted) {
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

  it("1. Migration #423 hygiene, Group B RLS/ACLs, text vendor_id_snapshot, and S0-T1-C postconditions", async () => {
    const sqlText = await readFile(path.join(MIGRATION_DIR, UNIFIED_PAYROLL_LEDGER_WAVE3_MIGRATION_NAME), "utf8");
    assert.equal(sqlText.includes("\r"), false, "strict LF (0 CR)");
    assert.equal(sqlText.includes("@"), false, "zero literal @ anywhere in SQL");
    assert.equal(/\bsavepoint\b/i.test(sqlText), false, "zero SAVEPOINT");
    assert.equal(/\balter\s+default\s+privileges\b/i.test(sqlText), false, "zero ALTER DEFAULT PRIVILEGES");
    assert.equal(/\bdrop\s+.*\bcascade\b/i.test(sqlText), false, "zero DROP CASCADE");

    // Verify 2 new Group B tables
    for (const tbl of ["project_payroll_negative_carryovers", "project_payroll_deduction_items"]) {
      const { rows: [r] } = await client.query(
        `select c.relrowsecurity as rls,
                c.relforcerowsecurity as force_rls,
                (select count(*)::int from pg_catalog.pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as pol_cnt,
                pg_catalog.has_table_privilege('public', c.oid, 'SELECT') as pub_sel,
                pg_catalog.has_table_privilege('anon', c.oid, 'SELECT') as anon_sel,
                pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT') as auth_sel,
                pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT') as svc_sel
           from pg_catalog.pg_class c
           join pg_catalog.pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relname = $1`,
        [tbl],
      );
      assert.deepEqual(r, {
        rls: true,
        force_rls: true,
        pol_cnt: 0,
        pub_sel: false,
        anon_sel: false,
        auth_sel: false,
        svc_sel: false,
      }, `${tbl} must be Group B`);
    }

    // Verify vendor_id_snapshot is TEXT on both payslip_rows and deduction_items
    const { rows: vCols } = await client.query(
      `select table_name, data_type
         from information_schema.columns
        where table_schema = 'public'
          and column_name = 'vendor_id_snapshot'
          and table_name in ('project_payroll_payslip_rows', 'project_payroll_deduction_items')
        order by table_name`,
    );
    assert.deepEqual(vCols, [
      { table_name: "project_payroll_deduction_items", data_type: "text" },
      { table_name: "project_payroll_payslip_rows", data_type: "text" },
    ]);

    // Verify 12 service_role-only RPCs & 3 internal helpers
    for (const sig of UNIFIED_PAYROLL_LEDGER_WAVE3_RPC_SIGNATURES) {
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

    for (const sig of UNIFIED_PAYROLL_LEDGER_WAVE3_INTERNAL_SIGNATURES) {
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

    // S0-T1-C full postconditions pass
    const s0Sql = await readFile(path.join(MIGRATION_DIR, S0_T1_C_MIGRATION_NAME), "utf8");
    const { rows: migRows } = await client.query("select version from public.schema_migrations");
    const flags = buildS0T1CAppliedFlags(new Set(migRows.map((m) => m.version)));
    assert.equal(flags.unifiedPayrollLedgerWave3Applied, true);
    const post = await verifyS0T1CSecurityPostconditions(client, s0Sql, flags);
    assert.equal(post.ok, true, `S0-T1-C postconditions failed: ${JSON.stringify(post)}`);
  });

  it("2. HRP vs Vendor deduction auto-routing & PM forbidden gate", async () => {
    // PM cannot upsert deduction items
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_upsert_deduction_items_v1",
        "$1, $2::uuid, $3::uuid, $4::jsonb",
        [QLDA_A.sub, QLDA_A.uid, ppM1Id, JSON.stringify([{ worker_entry_id: wHrp1.entryId, item_type: "UNIFORM", amount_vnd: 100000 }])],
      ),
      (err) => err?.code === "42501",
    );

    const up = await svcRpc(
      client,
      "workday_payroll_upsert_deduction_items_v1",
      "$1, $2::uuid, $3::uuid, $4::jsonb",
      [
        ACCT_A.sub,
        ACCT_A.uid,
        ppM1Id,
        JSON.stringify([
          { worker_entry_id: wHrp1.entryId, item_type: "UNIFORM", amount_vnd: 150000, note: "Ao dong phuc" },
          { worker_entry_id: wHrp1.entryId, item_type: "LATE_EARLY", amount_vnd: 50000, note: "Di muon 2 lan" },
          { worker_entry_id: wVendor1.entryId, item_type: "IC_CARD", amount_vnd: 350000, note: "Mat the IC" },
          { worker_entry_id: wHrp2.entryId, item_type: "LOCKER_KEY", amount_vnd: 80000, note: "To delete" },
        ]),
      ],
    );
    assert.equal(up.upserted_count, 4);
    assert.equal(up.summary.hrp_count, 3);
    assert.equal(up.summary.hrp_total_vnd, "280000");
    assert.equal(up.summary.vendor_count, 1);
    assert.equal(up.summary.vendor_total_vnd, "350000");
    assert.equal(up.summary.by_vendor.length, 1);
    assert.equal(up.summary.by_vendor[0].vendor_id, VENDOR_ALPHA);
    assert.equal(up.summary.by_vendor[0].total_amount_vnd, "350000");

    const vendorItem = up.items.find((it) => it.worker_entry_id === wVendor1.entryId);
    assert.equal(vendorItem.routing_target, "VENDOR_SETTLEMENT_DEDUCTION");
    assert.equal(vendorItem.provider_type_snapshot, "vendor");
    assert.equal(vendorItem.vendor_id_snapshot, VENDOR_ALPHA);

    const delTarget = up.items.find((it) => it.worker_entry_id === wHrp2.entryId);
    const delRes = await svcRpc(
      client,
      "workday_payroll_delete_deduction_item_v1",
      "$1, $2::uuid, $3::uuid",
      [ACCT_A.sub, ACCT_A.uid, delTarget.deduction_item_id],
    );
    assert.equal(delRes.deleted, true);

    const listed = await svcRpc(
      client,
      "workday_payroll_list_deduction_items_v1",
      "$1, $2::uuid, $3::uuid, null",
      [ACCT_A.sub, ACCT_A.uid, ppM1Id],
    );
    assert.equal(listed.summary.hrp_total_vnd, "200000");
    assert.equal(listed.summary.vendor_total_vnd, "350000");
  });

  it("3. Flexible advance deduct_in_period_month shifting & recovery_disposition", async () => {
    // PM cannot adjust advance deduct period
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_set_advance_deduct_period_v1",
        "$1, $2::uuid, $3::uuid, '2026-11', 'NORMAL_DEDUCT', 'PM try'",
        [QLDA_A.sub, QLDA_A.uid, advReqShiftId],
      ),
      (err) => err?.code === "42501",
    );

    // Shift advReqShiftId (1,000,000 VND for Worker 3) from 2026-10 to 2026-11
    const shifted = await svcRpc(
      client,
      "workday_payroll_set_advance_deduct_period_v1",
      "$1, $2::uuid, $3::uuid, '2026-11', 'NORMAL_DEDUCT', 'Chi 30/10 tru vao T11'",
      [ACCT_A.sub, ACCT_A.uid, advReqShiftId],
    );
    assert.equal(shifted.deduct_in_period_month, "2026-11");
    assert.equal(shifted.recovery_disposition, "NORMAL_DEDUCT");

    const frameM1 = await svcRpc(
      client,
      "workday_payroll_get_unified_ledger_frame_v2",
      "$1, $2::uuid, $3::uuid",
      [ACCT_A.sub, ACCT_A.uid, ppM1Id],
    );
    const w3M1 = frameM1.rows.find((r) => r.worker_id === wHrp3.workerId);
    assert.equal(w3M1.system_advance_deduction_vnd, "0", "Shifted advance excluded from M1");
    const w2M1 = frameM1.rows.find((r) => r.worker_id === wHrp2.workerId);
    assert.equal(w2M1.system_advance_deduction_vnd, "1500000", "Unshifted M1 advance kept in M1");

    const frameM2 = await svcRpc(
      client,
      "workday_payroll_get_unified_ledger_frame_v2",
      "$1, $2::uuid, $3::uuid",
      [ACCT_A.sub, ACCT_A.uid, ppM2Id],
    );
    const w3M2 = frameM2.rows.find((r) => r.worker_id === wHrp3.workerId);
    assert.equal(w3M2.system_advance_deduction_vnd, "1000000", "Shifted advance appears in M2");

    // Verify overpaid weekly warning & HRP vs Vendor deduction split on M1 frame
    const w1M1 = frameM1.rows.find((r) => r.worker_id === wHrp1.workerId);
    assert.equal(w1M1.bank_account_number, "00123456789");
    assert.equal(w1M1.has_valid_bank, true);
    assert.equal(w1M1.weekly_paid_w1_vnd, "2000000");
    assert.equal(w1M1.system_weekly_paid_total_vnd, "2000000");
    assert.equal(Number(w1M1.weekly_vs_bcc_diff_hours), 16);
    assert.equal(w1M1.overpaid_weekly_warning, true);
    assert.equal(w1M1.uniform_gear_deduction_vnd, "150000");
    assert.equal(w1M1.late_penalty_deduction_vnd, "50000");

    const wV1M1 = frameM1.rows.find((r) => r.worker_id === wVendor1.workerId);
    assert.equal(wV1M1.provider_type, "vendor");
    assert.equal(wV1M1.vendor_id, VENDOR_ALPHA);
    assert.equal(wV1M1.uniform_gear_deduction_vnd, "0", "Vendor deduction NEVER hits worker LCN");
    assert.equal(wV1M1.vendor_routed_deduction_vnd, "350000");
    assert.equal(frameM1.vendor_deductions_summary[0].total_amount_vnd, "350000");
  });

  it("4. Unified Import v2, negative carryover lifecycle (next-period pull + settle + reject revert), Bank Payout & Vendor Settlement", async () => {
    const impM1 = await svcRpc(
      client,
      "workday_payroll_import_unified_payslip_batch_v2",
      "$1, $2::uuid, $3::uuid, $4::uuid, 'lcn_m1_v2.xlsx', $5, 'payslips/m423/m1_v2.xlsx', 12000, $6::jsonb",
      [
        ACCT_A.sub,
        ACCT_A.uid,
        ppM1Id,
        bccBatchM1Id,
        sha256Hex("lcn_m1_v2"),
        JSON.stringify([
          {
            worker_entry_id: wHrp1.entryId,
            total_work_hours: 40,
            total_workdays: 4,
            base_salary_vnd: 5000000,
            overtime_salary_vnd: 1000000,
            allowance_bonus_vnd: 500000,
            gross_income_vnd: 6500000,
            imported_advance_deduction_vnd: 0,
            uniform_gear_deduction_vnd: 150000,
            late_penalty_deduction_vnd: 50000,
            net_pay_vnd: 4300000,
            payout_channel: "PM_HANDOVER",
          },
          {
            worker_entry_id: wHrp2.entryId,
            total_work_hours: 160,
            total_workdays: 20,
            base_salary_vnd: 7000000,
            gross_income_vnd: 7000000,
            imported_advance_deduction_vnd: 1500000,
            net_pay_vnd: 5500000,
          },
          {
            worker_entry_id: wHrp3.entryId,
            total_work_hours: 0,
            total_workdays: 0,
            base_salary_vnd: 0,
            gross_income_vnd: 0,
            imported_advance_deduction_vnd: 5000000,
            net_pay_vnd: -5000000,
          },
          {
            worker_entry_id: wVendor1.entryId,
            total_work_hours: 176,
            total_workdays: 22,
            base_salary_vnd: 8000000,
            gross_income_vnd: 8000000,
            uniform_gear_deduction_vnd: 350000, // Server MUST force to 0 for vendor!
            net_pay_vnd: 8000000,
          },
        ]),
      ],
    );

    m1PayslipBatchId = impM1.batch.payslip_batch_id;
    assert.equal(impM1.batch.status, "VALIDATED");
    assert.equal(impM1.batch.summary_json.matched_worker_count, 4);
    assert.equal(impM1.batch.summary_json.unmatched_worker_count, 0);
    assert.equal(impM1.batch.summary_json.total_gross_vnd, "21500000");
    assert.equal(impM1.batch.summary_json.total_system_advance_vnd, "1500000");
    assert.equal(impM1.batch.summary_json.total_imported_advance_vnd, "6500000");
    assert.equal(impM1.batch.summary_json.total_other_deduction_vnd, "200000");
    assert.equal(impM1.batch.summary_json.total_net_pay_vnd, "12800000");
    assert.equal(impM1.batch.summary_json.hrp_row_count, 3);
    assert.equal(impM1.batch.summary_json.vendor_row_count, 1);
    assert.equal(impM1.batch.summary_json.negative_row_count, 1);
    assert.equal(impM1.batch.summary_json.overpaid_weekly_count, 1);

    const rHrp1 = impM1.rows.find((r) => r.resolved_worker_id === wHrp1.workerId);
    const rHrp3 = impM1.rows.find((r) => r.resolved_worker_id === wHrp3.workerId);
    const rVend1 = impM1.rows.find((r) => r.resolved_worker_id === wVendor1.workerId);
    m1RowHrp1Id = rHrp1.payslip_row_id;
    m1RowHrp3Id = rHrp3.payslip_row_id;

    assert.equal(rHrp1.overpaid_weekly_warning, true);
    assert.equal(rHrp1.weekly_paid_w1_vnd, "2000000");
    assert.equal(rHrp3.net_disposition, "NEGATIVE_CARRYOVER_NEXT");
    assert.equal(rHrp3.negative_carryover_disposition, "CARRYOVER_NEXT_PERIOD");
    assert.equal(rVend1.provider_type_snapshot, "vendor");
    assert.equal(rVend1.vendor_id_snapshot, VENDOR_ALPHA);
    assert.equal(rVend1.uniform_gear_deduction_vnd, "0", "Server strips HRP uniform deduction on vendor row");

    // Bank Payout List: Worker 1 in payable_with_bank (leading zero intact), Worker 2 in missing_bank_warnings,
    // Worker 3 (negative) and Vendor Worker 4 excluded by default!
    const bankList = await svcRpc(
      client,
      "workday_payroll_get_bank_payout_list_v1",
      "$1, $2::uuid, $3::uuid, false",
      [ACCT_A.sub, ACCT_A.uid, m1PayslipBatchId],
    );
    assert.equal(bankList.payable_with_bank.length, 1);
    assert.equal(bankList.payable_with_bank[0].account_number, "00123456789");
    assert.equal(bankList.payable_with_bank[0].bank_name, "Vietcombank");
    assert.equal(bankList.payable_with_bank[0].amount_vnd, "4300000");
    assert.equal(bankList.missing_bank_warnings.length, 1);
    assert.equal(bankList.missing_bank_warnings[0].worker_id, wHrp2.workerId);
    assert.deepEqual(bankList.missing_bank_warnings[0].missing_fields, ["account_number", "bank_name"]);
    assert.equal(bankList.excluded_non_payable_count, 1);
    assert.equal(bankList.excluded_vendor_count, 1);

    // Vendor Settlement Summary: Vendor Alpha has 8,000,000 LCN - 350,000 vendor deduction = 7,650,000 net payable
    const vendorSummary = await svcRpc(
      client,
      "workday_payroll_get_vendor_settlement_summary_v1",
      "$1, $2::uuid, $3::uuid, $4::uuid",
      [ACCT_A.sub, ACCT_A.uid, ppM1Id, m1PayslipBatchId],
    );
    assert.equal(vendorSummary.vendors.length, 1);
    assert.equal(vendorSummary.vendors[0].vendor_id, VENDOR_ALPHA);
    assert.equal(vendorSummary.vendors[0].worker_count, 1);
    assert.equal(vendorSummary.vendors[0].gross_lcn_vnd, "8000000");
    assert.equal(vendorSummary.vendors[0].vendor_deduction_items_vnd, "350000");
    assert.equal(vendorSummary.vendors[0].net_payable_vnd, "7650000");

    // Disposition toggle on negative carryover: PM_RECOVERY excludes from M2 frame, then CARRYOVER_NEXT_PERIOD pulls 5,000,000 into M2!
    const toPm = await svcRpc(
      client,
      "workday_payroll_save_negative_carryover_disposition_v1",
      "$1, $2::uuid, $3::uuid, 'PM_RECOVERY', 'QLDA thu hoi'",
      [ACCT_A.sub, ACCT_A.uid, m1RowHrp3Id],
    );
    assert.equal(toPm.disposition, "PM_RECOVERY");
    assert.equal(toPm.net_disposition, "PM_RECOVERY");

    const m2FrameWhilePm = await svcRpc(
      client,
      "workday_payroll_get_unified_ledger_frame_v2",
      "$1, $2::uuid, $3::uuid",
      [ACCT_A.sub, ACCT_A.uid, ppM2Id],
    );
    assert.equal(m2FrameWhilePm.rows.find((r) => r.worker_id === wHrp3.workerId).prev_negative_carryover_vnd, "0");

    await svcRpc(
      client,
      "workday_payroll_save_negative_carryover_disposition_v1",
      "$1, $2::uuid, $3::uuid, 'CARRYOVER_NEXT_PERIOD', 'Goi ky T11'",
      [ACCT_A.sub, ACCT_A.uid, m1RowHrp3Id],
    );
    const m2FrameCarry = await svcRpc(
      client,
      "workday_payroll_get_unified_ledger_frame_v2",
      "$1, $2::uuid, $3::uuid",
      [ACCT_A.sub, ACCT_A.uid, ppM2Id],
    );
    assert.equal(m2FrameCarry.rows.find((r) => r.worker_id === wHrp3.workerId).prev_negative_carryover_vnd, "5000000");

    // Import M2 consuming the 5,000,000 carryover -> marks M1 carryover SETTLED, then reject M2 -> reverts to CARRYOVER_NEXT_PERIOD!
    const impM2 = await svcRpc(
      client,
      "workday_payroll_import_unified_payslip_batch_v2",
      "$1, $2::uuid, $3::uuid, null, null, null, null, null, $4::jsonb",
      [
        ACCT_A.sub,
        ACCT_A.uid,
        ppM2Id,
        JSON.stringify([
          {
            worker_entry_id: wHrp3.entryId,
            base_salary_vnd: 9000000,
            gross_income_vnd: 9000000,
            imported_advance_deduction_vnd: 1000000,
            prev_negative_carryover_vnd: 5000000,
            net_pay_vnd: 3000000,
          },
        ]),
      ],
    );
    const { rows: [settledNc] } = await client.query(
      "select disposition, target_payslip_row_id from public.project_payroll_negative_carryovers where source_payslip_row_id = $1::uuid",
      [m1RowHrp3Id],
    );
    assert.equal(settledNc.disposition, "SETTLED");
    assert.ok(settledNc.target_payslip_row_id);

    await svcRpc(
      client,
      "workday_payroll_reject_payslip_batch_v1",
      "$1, $2::uuid, $3::uuid, 'Test reject revert carryover'",
      [ACCT_A.sub, ACCT_A.uid, impM2.batch.payslip_batch_id],
    );
    const { rows: [revertedNc] } = await client.query(
      "select disposition, target_payslip_row_id from public.project_payroll_negative_carryovers where source_payslip_row_id = $1::uuid",
      [m1RowHrp3Id],
    );
    assert.equal(revertedNc.disposition, "CARRYOVER_NEXT_PERIOD");
    assert.equal(revertedNc.target_payslip_row_id, null);
  });

  it("5. Branch Finance Cash Out (non-P&L) & idempotent + atomic void-and-replace P&L AUTO_SYNC (zero double-count)", async () => {
    // Cash Out summary BEFORE P&L sync:
    // Disbursed advances in 2026-10: advReqM1Id (1,500,000); advReqShiftId was shifted to 2026-11!
    // Paid weekly in 2026-10: 2,000,000
    // Total Cash Out = 3,500,000 (strictly informational, is_pnl_included = false)
    const cashBefore = await svcRpc(
      client,
      "branch_finance_get_payroll_cashout_summary_v1",
      "$1::uuid, $2::uuid, $3::uuid, '2026-10'",
      [ADMIN.sub, ADMIN.uid, branchId],
    );
    assert.equal(cashBefore.is_pnl_included, false);
    assert.equal(cashBefore.totals.advances_disbursed_vnd, 1500000);
    assert.equal(cashBefore.totals.weekly_payroll_paid_vnd, 2000000);
    assert.equal(cashBefore.totals.total_cashout_vnd, 3500000);
    assert.equal(cashBefore.totals.pnl_synced_hrp_vnd, 0);

    // P&L has 0 worker_payroll_hrp_vnd (Cash Out NEVER added to P&L!)
    const pnlBefore = await svcRpc(
      client,
      "branch_finance_get_period_pnl_v1",
      "$1::uuid, $2::uuid, $3::uuid, '2026-10'",
      [ADMIN.sub, ADMIN.uid, branchId],
    );
    assert.equal(pnlBefore.summary.worker_payroll_hrp_vnd, 0);

    // Publish M1 unified payslip batch (HRP gross = 6,500,000 + 7,000,000 + 0 = 13,500,000; Vendor 8,000,000 excluded!)
    await svcRpc(client, "workday_payroll_publish_payslip_batch_v1", "$1, $2::uuid, $3::uuid", [
      ACCT_A.sub, ACCT_A.uid, m1PayslipBatchId,
    ]);

    // Sync #1 -> CREATED with exact HRP accrued payroll (13,500,000; ZERO vendor, ZERO advances/weekly double-count!)
    const sync1 = await svcRpc(
      client,
      "branch_finance_sync_payroll_period_v1",
      "$1::uuid, $2::uuid, $3::uuid, 'Chot ky T10'",
      [ADMIN.sub, ADMIN.uid, ppM1Id],
    );
    assert.equal(sync1.action, "CREATED");
    assert.equal(sync1.source_kind, "AUTO_SYNC");
    assert.equal(sync1.source_ref, `payroll_period:${ppM1Id}`);
    assert.equal(sync1.line_kind, "WORKER_PAYROLL_HRP");
    assert.equal(sync1.hrp_accrued_vnd, 13500000);
    assert.equal(sync1.hrp_row_count, 3);
    assert.equal(sync1.vendor_excluded_count, 1);

    // Sync #2 (repeat) -> NOOP_UNCHANGED, same entry_id!
    const sync2 = await svcRpc(
      client,
      "branch_finance_sync_payroll_period_v1",
      "$1::uuid, $2::uuid, $3::uuid, 'Repeat sync'",
      [ADMIN.sub, ADMIN.uid, ppM1Id],
    );
    assert.equal(sync2.action, "NOOP_UNCHANGED");
    assert.equal(sync2.entry_id, sync1.entry_id);

    const pnlAfter1 = await svcRpc(
      client,
      "branch_finance_get_period_pnl_v1",
      "$1::uuid, $2::uuid, $3::uuid, '2026-10'",
      [ADMIN.sub, ADMIN.uid, branchId],
    );
    assert.equal(pnlAfter1.summary.worker_payroll_hrp_vnd, 13500000);

    // Publish Revision 2 with revised HRP gross (14,000,000) -> Sync #3 atomically VOIDS old & INSERTS new!
    const impRev2 = await svcRpc(
      client,
      "workday_payroll_import_unified_payslip_batch_v2",
      "$1, $2::uuid, $3::uuid, $4::uuid, null, null, null, null, $5::jsonb",
      [
        ACCT_A.sub,
        ACCT_A.uid,
        ppM1Id,
        bccBatchM1Id,
        JSON.stringify([
          {
            worker_entry_id: wHrp1.entryId,
            total_work_hours: 40,
            total_workdays: 4,
            base_salary_vnd: 5500000,
            overtime_salary_vnd: 1000000,
            allowance_bonus_vnd: 500000,
            gross_income_vnd: 7000000,
            uniform_gear_deduction_vnd: 150000,
            late_penalty_deduction_vnd: 50000,
            net_pay_vnd: 4800000,
            payout_channel: "PM_HANDOVER",
          },
          {
            worker_entry_id: wHrp2.entryId,
            base_salary_vnd: 7000000,
            gross_income_vnd: 7000000,
            imported_advance_deduction_vnd: 1500000,
            net_pay_vnd: 5500000,
          },
          {
            worker_entry_id: wVendor1.entryId,
            base_salary_vnd: 8000000,
            gross_income_vnd: 8000000,
            net_pay_vnd: 8000000,
          },
        ]),
      ],
    );
    m1PayslipBatchId = impRev2.batch.payslip_batch_id;
    m1RowHrp1Id = impRev2.rows.find((r) => r.resolved_worker_id === wHrp1.workerId).payslip_row_id;

    await svcRpc(client, "workday_payroll_publish_payslip_batch_v1", "$1, $2::uuid, $3::uuid", [
      ACCT_A.sub, ACCT_A.uid, m1PayslipBatchId,
    ]);

    const sync3 = await svcRpc(
      client,
      "branch_finance_sync_payroll_period_v1",
      "$1::uuid, $2::uuid, $3::uuid, 'Dieu chinh rev 2'",
      [ADMIN.sub, ADMIN.uid, ppM1Id],
    );
    assert.equal(sync3.action, "REPLACED");
    assert.equal(sync3.voided_entry_id, sync1.entry_id);
    assert.notEqual(sync3.entry_id, sync1.entry_id);
    assert.equal(sync3.hrp_accrued_vnd, 14000000);

    const { rows: activeEntries } = await client.query(
      `select entry_id, amount_vnd, voided_at
         from public.branch_finance_entries
        where source_kind = 'AUTO_SYNC' and source_ref = $1
        order by created_at asc`,
      [`payroll_period:${ppM1Id}`],
    );
    assert.equal(activeEntries.length, 2);
    assert.ok(activeEntries[0].voided_at !== null, "Old AUTO_SYNC entry must be voided");
    assert.equal(activeEntries[1].voided_at, null, "New AUTO_SYNC entry must be active");
    assert.equal(Number(activeEntries[1].amount_vnd), 14000000);

    const pnlAfter2 = await svcRpc(
      client,
      "branch_finance_get_period_pnl_v1",
      "$1::uuid, $2::uuid, $3::uuid, '2026-10'",
      [ADMIN.sub, ADMIN.uid, branchId],
    );
    assert.equal(pnlAfter2.summary.worker_payroll_hrp_vnd, 14000000);
  });

  it("6. Worker Portal Wave 3 breakdown, BCC daily/shift checks, and ironclad Worker Evidence PII Isolation", async () => {
    // Mark M1 Rev 2 PAID & upload all 3 evidence roles: DISBURSEMENT_BILL, PM_GROUP_SHEET, PM_INDIVIDUAL_PROOF
    await svcRpc(
      client,
      "workday_payroll_mark_payslip_batch_paid_v1",
      "$1, $2::uuid, $3::uuid, $4, 'unc_m1.jpg', 'image/jpeg', 2048, $5, 'Chi luong T10'",
      [DISBURSER.sub, DISBURSER.uid, m1PayslipBatchId, "payroll/m423/unc_m1.jpg", sha256Hex("unc_m1")],
    );

    const disbEv = await svcRpc(
      client,
      "workday_payroll_add_payment_evidence_v1",
      "$1, $2::uuid, $3::uuid, 'DISBURSEMENT_BILL', 'payroll/m423/unc_extra.jpg', 'unc_extra.jpg', 'image/jpeg', 1024, $4, 'UNC tong', null",
      [DISBURSER.sub, DISBURSER.uid, m1PayslipBatchId, sha256Hex("unc_extra")],
    );
    const groupEv = await svcRpc(
      client,
      "workday_payroll_add_payment_evidence_v1",
      "$1, $2::uuid, $3::uuid, 'PM_GROUP_SHEET', 'payroll/m423/group_sheet.jpg', 'group_sheet.jpg', 'image/jpeg', 4096, $4, 'Giay ky nhan tap the', $5::uuid[]",
      [QLDA_A.sub, QLDA_A.uid, m1PayslipBatchId, sha256Hex("group_sheet"), [m1RowHrp1Id]],
    );
    const indivEv = await svcRpc(
      client,
      "workday_payroll_add_payment_evidence_v1",
      "$1, $2::uuid, $3::uuid, 'PM_INDIVIDUAL_PROOF', 'payroll/m423/indiv_w1.jpg', 'indiv_w1.jpg', 'image/jpeg', 2048, $4, 'Bill le W1', $5::uuid[]",
      [QLDA_A.sub, QLDA_A.uid, m1PayslipBatchId, sha256Hex("indiv_w1"), [m1RowHrp1Id]],
    );

    // 6A. worker_portal_list_payslips_v1 exposes Wave 3 breakdown & ONLY PM_INDIVIDUAL_PROOF
    const w1Payslips = await svcRpc(
      client,
      "worker_portal_list_payslips_v1",
      "$1, $2::uuid",
      [workerAccount1.authSub, reconM1Id],
    );
    const monthlyItem = w1Payslips.items.find((it) => it.batch_kind === "MONTHLY");
    assert.ok(monthlyItem, "Worker 1 sees MONTHLY payslip");
    assert.equal(monthlyItem.period_month, "2026-10");
    assert.equal(monthlyItem.weekly_paid_w1_vnd, "2000000");
    assert.equal(monthlyItem.system_weekly_paid_total_vnd, "2000000");
    assert.equal(monthlyItem.uniform_gear_deduction_vnd, "150000");
    assert.equal(monthlyItem.late_penalty_deduction_vnd, "50000");
    assert.equal(monthlyItem.net_disposition, "PAYABLE");
    assert.equal(monthlyItem.worker_visible_evidences.length, 1, "ONLY PM_INDIVIDUAL_PROOF exposed");
    assert.equal(monthlyItem.worker_visible_evidences[0].evidence_id, indivEv.evidence.evidence_id);

    // 6B. worker_portal_get_payslip_evidence_context_v1 ironclad PII isolation
    const okCtx = await svcRpc(
      client,
      "worker_portal_get_payslip_evidence_context_v1",
      "$1, $2::uuid, $3::uuid",
      [workerAccount1.authSub, m1RowHrp1Id, indivEv.evidence.evidence_id],
    );
    assert.equal(okCtx.evidence_role, "PM_INDIVIDUAL_PROOF");
    assert.equal(okCtx.visibility, "WORKER_VISIBLE");
    assert.equal(okCtx.storage_key, "payroll/m423/indiv_w1.jpg");

    // REJECT PM_GROUP_SHEET
    await assert.rejects(
      svcRpc(
        client,
        "worker_portal_get_payslip_evidence_context_v1",
        "$1, $2::uuid, $3::uuid",
        [workerAccount1.authSub, m1RowHrp1Id, groupEv.evidence.evidence_id],
      ),
      (err) => err?.code === "42501",
      "PM_GROUP_SHEET MUST NEVER be accessible to workers",
    );

    // REJECT DISBURSEMENT_BILL
    await assert.rejects(
      svcRpc(
        client,
        "worker_portal_get_payslip_evidence_context_v1",
        "$1, $2::uuid, $3::uuid",
        [workerAccount1.authSub, m1RowHrp1Id, disbEv.evidence.evidence_id],
      ),
      (err) => err?.code === "42501",
      "DISBURSEMENT_BILL MUST NEVER be accessible to workers",
    );

    // REJECT another worker (Worker 2) trying to access Worker 1's individual proof
    await assert.rejects(
      svcRpc(
        client,
        "worker_portal_get_payslip_evidence_context_v1",
        "$1, $2::uuid, $3::uuid",
        [workerAccount2.authSub, m1RowHrp1Id, indivEv.evidence.evidence_id],
      ),
      (err) => err?.code === "42501",
      "Other worker MUST NEVER access Worker 1's individual proof",
    );

    // 6C. worker_portal_list_workday_checks_v1 surfaces daily_breakdown_json & shift_hours_json
    const w1Checks = await svcRpc(
      client,
      "worker_portal_list_workday_checks_v1",
      "$1, $2::uuid",
      [workerAccount1.authSub, reconM1Id],
    );
    assert.equal(w1Checks.items.length, 1);
    assert.equal(w1Checks.items[0].daily_breakdown_json["2026-10-01"].regular_day_100_h, 8);
    assert.equal(Number(w1Checks.items[0].shift_hours_json.regular_day_100_h), 32);
    assert.equal(Number(w1Checks.items[0].shift_hours_json.ot_day_150_h), 8);
    assert.equal(Number(w1Checks.items[0].shift_hours_json.meal_count), 4);
  });
});
