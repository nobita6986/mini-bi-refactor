/**
 * Unified Payroll Wave 2 (PR 2 / Migration #422) — Real PostgreSQL 18 Acceptance Suite.
 *
 * Pure ESM (`node --test`). Verifies:
 *   1. Migration #422 hygiene (strict LF, 0 '@', 0 SAVEPOINT, 0 ALTER DEFAULT PRIVILEGES,
 *      0 DROP CASCADE), 5 new Group B tables (FORCE RLS, 0 client policies, 0 table grants),
 *      12 service_role-only RPCs, 6 internal helpers with 0 EXECUTE grants, S0-T1-C
 *      postconditions, and the ironclad PII CHECK constraint on payment evidences.
 *   2. Weekly candidates classification (`ELIGIBLE`, `WARNING_HOLDBACK` across OFF/tenure/
 *      holdback window/BCC daily breakdown, and `BLOCKED` across Vendor/Monthly/Duplicate/Overlap).
 *   3. PM weekly nomination flow (PM-only gate, accuracy confirm, holdback PM guarantee,
 *      Rule C partial UNIQUE + cross-subperiod date-overlap guard, AUTO->WEEKLY_PAYROLL lock,
 *      and Accountant return unlocking clean resubmission).
 *   4. Bidirectional Rule B with Salary Advance (`salary_advance_list_project_workers` never
 *      hides weekly workers; `salary_advance_create_request` hard-blocks weekly workers and
 *      auto-locks AUTO->MONTHLY_ADVANCE).
 *   5. Weekly payslip batch creation (Accountant-only, PM forbidden, canonical BI snapshots,
 *      reject staleness release, multi-week publish/paid isolation from monthly cycles).
 *   6. Mode switch (`WEEKLY_PAYROLL <-> MONTHLY_ADVANCE`): Accountant-only, open advance /
 *      open nomination blockers, immutable `status_snapshot_json` & transition history,
 *      and unblocking salary advance after effective date.
 *   7. 2-Tier Payment Evidence & PM Proof Review: multi-image DISBURSEMENT_BILL after PAID,
 *      1-N PM_GROUP_SHEET (`INTERNAL_ONLY`), 1-1 PM_INDIVIDUAL_PROOF (`WORKER_VISIBLE`),
 *      strict Worker Portal PII isolation, and Accountant 1-click group approval / NEEDS_REUPLOAD.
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
  verifyS0T1CSecurityPostconditions,
  WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_INTERNAL_SIGNATURES,
  WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_MIGRATION_NAME,
  WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_RPC_SIGNATURES,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const TEST_DB = "unified_payroll_wave2_422_test";

let seq = 1;
function nextUuid() {
  return `e4220000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}

function sha256Hex(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function addDaysIso(isoDate, deltaDays) {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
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

describe("Wave 2 — Weekly Payroll, Mode Switching & 2-Tier Evidence (Migration #422, PG18)", () => {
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

  const ADMIN = { sub: nextUuid(), uid: nextUuid(), name: "System Admin 422" };
  const ACCT_A = { sub: nextUuid(), uid: nextUuid(), name: "Project Accountant A" };
  const ACCT_B = { sub: nextUuid(), uid: nextUuid(), name: "Project Accountant B" };
  const DISBURSER = { sub: nextUuid(), uid: nextUuid(), name: "Disbursing Accountant 422" };
  const QLDA_A = { sub: nextUuid(), uid: nextUuid(), name: "QLDA Project A" };

  const PRJ_A = "m422_profiber";
  const PRJ_B = "m422_other";
  const VENDOR_A = "vendor_422_alpha";

  let todayVn;
  let teamId;
  let qldaRecId;
  let recHrpId;
  let recVendorId;

  let wEligible1;
  let wEligible2;
  let wRecentHire;
  let wOffWorker;
  let wBccShort;
  let wMonthlyAdv;
  let wVendor;

  let workerAccount1;
  let workerAccount2;

  let reconPeriodId;
  let payPeriodTempId;
  let payPeriodPermId;
  let subW1Id;
  let subW2Id;
  let subW3RecentId;
  let subOverlapPermId;

  let paidWeeklyBatchId;
  let paidWeeklyRow1Id;
  let paidWeeklyRow2Id;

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
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'm422 seed')`,
      [u.uid, personId],
    );
    await client.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'm422 seed')`,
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
    projectId,
    empCode,
    recruiterId,
    providerType = "hrp",
    vendorId = null,
    firstWorkDate,
    employmentStatus = "ON",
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
      date_of_birth: { state: "provided", value: "1998-05-15" },
      national_id: { state: "provided", value: cccd12 },
      address: { state: "provided", value: "Vinh Phuc" },
      phone: { state: "provided", value: "0912345678" },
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
        projectId,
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
    await client.query(
      `update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = version + 1 where submission_id = $1::uuid`,
      [submissionId],
    );
    await client.query(
      `insert into public.direct_entry_employment_status_events (
         entry_id, status, effective_date, leave_date, actor_user_id, version
       ) values ($1::uuid, 'ON', $2::date, null, $3::uuid, 1)`,
      [entryId, firstWorkDate, ADMIN.uid],
    );
    if (employmentStatus === "OFF") {
      await client.query(
        `insert into public.direct_entry_employment_status_events (
           entry_id, status, effective_date, leave_date, leave_reason_text,
           actor_user_id, version
         ) values ($1::uuid, 'OFF', $2::date, $2::date, 'Nghỉ việc cá nhân', $3::uuid, 2)`,
        [entryId, addDaysIso(todayVn, -2), ADMIN.uid],
      );
    }
    await client.query("commit");

    return {
      workerId,
      entryId,
      workerCode,
      empCode,
      fullName,
      cccd12,
      cccdHash: sha256Hex(cccd12),
    };
  }

  async function seedWorkerPortalAccount(worker) {
    const authSub = nextUuid();
    const appUid = nextUuid();
    const waId = nextUuid();
    await client.query("insert into auth.users (id) values ($1::uuid) on conflict do nothing", [authSub]);
    await client.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [appUid, authSub, worker.fullName],
    );
    await client.query(
      `insert into public.worker_accounts (
         worker_account_id, cccd_normalized, cccd_last4, internal_login_code,
         app_user_id, display_name, account_state, activated_at
       ) values ($1::uuid, $2, $3, $4, $5::uuid, $6, 'ACTIVE', now())`,
      [waId, worker.cccd12, worker.cccd12.slice(-4), `nld_${sha256Hex(worker.cccd12).slice(0, 32)}`, appUid, worker.fullName],
    );
    await client.query(
      `insert into public.worker_account_entry_links (
         worker_account_id, entry_id, link_state,
         verified_cccd_snapshot, verified_entry_version, verified_at, verified_by_app_user_id
       ) values ($1::uuid, $2::uuid, 'VERIFIED', $3, 1, now(), $4::uuid)
       on conflict do nothing`,
      [waId, worker.entryId, worker.cccd12, ADMIN.uid],
    );
    return { authSub, appUid, waId };
  }

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "m422-pg18-"));
    dataDir = path.join(tempDir, "pgdata");
    port = await freePort();

    runBin(initdb, ["-D", dataDir, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--no-locale"], {
      ignoreOutput: true,
    });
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
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "m422" }),
      createClient: (u) => new Client({ connectionString: u }),
      log: () => {},
    });
    assert.ok(res.appliedCount >= 422, `Expected >= 422 migrations, got ${res.appliedCount}`);

    const { rows: [{ today_vn: tVn }] } = await client.query(
      "select public.direct_entry_authorization_date()::text as today_vn",
    );
    todayVn = tVn;

    const { rows: depts } = await client.query(
      "select department_id, system_key from public.organization_departments where is_active = true",
    );
    const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));

    await seedInternalUser(ADMIN, "M422-ADM", deptByKey.MANAGEMENT_BOD);
    await seedInternalUser(ACCT_A, "M422-ACA", deptByKey.ACCOUNTING);
    await seedInternalUser(ACCT_B, "M422-ACB", deptByKey.ACCOUNTING);
    await seedInternalUser(DISBURSER, "M422-DIS", deptByKey.ACCOUNTING);
    await seedInternalUser(QLDA_A, "M422-PM", deptByKey.RECRUITMENT);

    const { rows: [sysGrp] } = await client.query(
      "select group_id from public.authz_user_groups where code = 'SYSTEM_ADMIN'",
    );
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'm422 admin')`,
      [sysGrp.group_id, ADMIN.uid],
    );

    const { rows: [acctGrp] } = await client.query(
      "select group_id from public.authz_user_groups where code = 'ACCOUNTING_OPERATIONS'",
    );
    for (const u of [ACCT_A, ACCT_B, DISBURSER]) {
      await client.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
         values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'm422 acct')`,
        [acctGrp.group_id, u.uid],
      );
    }

    // Configure Disbursing Accountant (#405 separation) via official RPC
    await svcRpc(
      client,
      "salary_advance_manage_disbursing_accountant",
      "$1::uuid, $2::uuid, 'ASSIGN', $3::uuid, 'Seed Disburser 422'",
      [ADMIN.sub, ADMIN.uid, DISBURSER.uid],
    );

    teamId = nextUuid();
    await client.query(
      "insert into public.teams (team_id, code, display_name, active, version) values ($1::uuid, 'M422_TEAM', 'M422 Team', true, 1)",
      [teamId],
    );

    await client.query(
      `insert into public.direct_entry_projects (
         project_id, display_name, active, lifecycle_status,
         weekly_payroll_enabled, weekly_holdback_workdays, version
       ) values
         ($1, 'Profiber 422', true, 'ACTIVE', true, 3, 1),
         ($2, 'Other 422', true, 'ACTIVE', true, 3, 1)`,
      [PRJ_A, PRJ_B],
    );

    await client.query(
      `insert into public.direct_entry_project_team_scopes (project_id, team_id, valid_from, is_current, version, granted_by_user_id)
       values ($1, $3::uuid, '2025-01-01', true, 1, $4::uuid), ($2, $3::uuid, '2025-01-01', true, 1, $4::uuid)`,
      [PRJ_A, PRJ_B, teamId, ADMIN.uid],
    );

    await svcRpc(
      client,
      "vendor_finance_assign_project_accountant_admin",
      "$1::uuid, $2::uuid, $3, $4::uuid, 0, $5::date, 'Seed PA A', $6::uuid, $7",
      [ADMIN.sub, ADMIN.uid, PRJ_A, ACCT_A.uid, todayVn, nextUuid(), sha256Hex("m422-pa-a")],
    );
    await svcRpc(
      client,
      "vendor_finance_assign_project_accountant_admin",
      "$1::uuid, $2::uuid, $3, $4::uuid, 0, $5::date, 'Seed PA B', $6::uuid, $7",
      [ADMIN.sub, ADMIN.uid, PRJ_B, ACCT_B.uid, todayVn, nextUuid(), sha256Hex("m422-pa-b")],
    );

    await client.query(
      "insert into public.vendors (vendor_id, display_name, active, version) values ($1, 'Vendor 422 Alpha', true, 1)",
      [VENDOR_A],
    );

    qldaRecId = await seedRecruiter({ displayName: QLDA_A.name, appUserId: QLDA_A.uid });
    recHrpId = await seedRecruiter({ displayName: "Đỗ Tuấn Anh 1", personnelCode: "anh1_422" });
    recVendorId = await seedRecruiter({ displayName: "Vendor 422 Rec", providerType: "vendor", vendorId: VENDOR_A });

    await client.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ($1, $2::uuid, '2025-01-01', true)`,
      [PRJ_A, qldaRecId],
    );

    // Create pay periods & subperiods anchored relative to todayVn so holdback window checks are deterministic!
    const cycleStart = addDaysIso(todayVn, -25);
    const cycleEnd = addDaysIso(todayVn, 4);
    const periodMonth = todayVn.slice(0, 7);

    const reconRes = await svcRpc(
      client,
      "workday_payroll_upsert_period_v1",
      "$1, $2::uuid, null, $3, $4, $5::date, $6::date, 'OPEN'",
      [ADMIN.sub, ADMIN.uid, periodMonth, `Kỳ ${periodMonth}`, cycleStart, cycleEnd],
    );
    reconPeriodId = reconRes.period.period_id;

    const ppTempRes = await svcRpc(
      client,
      "workday_payroll_upsert_project_pay_period_v1",
      "$1, $2::uuid, $3, 'TEMPORARY', $4, $5::date, $6::date, 'OPEN', false, null",
      [ADMIN.sub, ADMIN.uid, PRJ_A, periodMonth, cycleStart, cycleEnd],
    );
    payPeriodTempId = ppTempRes.period.project_pay_period_id;

    // Subperiods:
    //   W1: [today-25 .. today-19] (well past +3 holdback window)
    //   W2: [today-18 .. today-12] (well past +3 holdback window)
    //   W3: [today-5  .. today-1]  (INSIDE holdback window: today < end_date + 3!)
    const spRes = await svcRpc(
      client,
      "workday_payroll_upsert_project_pay_subperiods_v1",
      "$1, $2::uuid, $3::uuid, $4::jsonb",
      [
        ADMIN.sub,
        ADMIN.uid,
        payPeriodTempId,
        JSON.stringify([
          { week_index: 1, label: "Tuần 1", start_date: addDaysIso(todayVn, -25), end_date: addDaysIso(todayVn, -19) },
          { week_index: 2, label: "Tuần 2", start_date: addDaysIso(todayVn, -18), end_date: addDaysIso(todayVn, -12) },
          { week_index: 3, label: "Tuần 3 Gần", start_date: addDaysIso(todayVn, -5), end_date: addDaysIso(todayVn, -1) },
        ]),
      ],
    );
    const subList = spRes.subperiods ?? spRes.period?.subperiods;
    subW1Id = subList[0].subperiod_id;
    subW2Id = subList[1].subperiod_id;
    subW3RecentId = subList[2].subperiod_id;

    // Create a second pay period (PERMANENT track) with an OVERLAPPING subperiod on W1 dates
    const ppPermRes = await svcRpc(
      client,
      "workday_payroll_upsert_project_pay_period_v1",
      "$1, $2::uuid, $3, 'PERMANENT', $4, $5::date, $6::date, 'OPEN', false, null",
      [ADMIN.sub, ADMIN.uid, PRJ_A, periodMonth, cycleStart, cycleEnd],
    );
    payPeriodPermId = ppPermRes.period.project_pay_period_id;
    const spPermRes = await svcRpc(
      client,
      "workday_payroll_upsert_project_pay_subperiods_v1",
      "$1, $2::uuid, $3::uuid, $4::jsonb",
      [
        ADMIN.sub,
        ADMIN.uid,
        payPeriodPermId,
        JSON.stringify([
          { week_index: 1, label: "CT Trùng Tuần 1", start_date: addDaysIso(todayVn, -22), end_date: addDaysIso(todayVn, -16) },
        ]),
      ],
    );
    const permSubList = spPermRes.subperiods ?? spPermRes.period?.subperiods;
    subOverlapPermId = permSubList[0].subperiod_id;

    // Seed workers
    wEligible1 = await seedWorkerEntry({
      fullName: "Nguyễn Văn Đủ Điều Kiện 1",
      workerCode: "NLD-0422001",
      cccd12: "001098422001",
      projectId: PRJ_A,
      empCode: "hrp-2026-422001",
      recruiterId: recHrpId,
      firstWorkDate: addDaysIso(todayVn, -40),
    });
    wEligible2 = await seedWorkerEntry({
      fullName: "Trần Thị Đủ Điều Kiện 2",
      workerCode: "NLD-0422002",
      cccd12: "001098422002",
      projectId: PRJ_A,
      empCode: "hrp-2026-422002",
      recruiterId: recHrpId,
      firstWorkDate: addDaysIso(todayVn, -35),
    });
    wRecentHire = await seedWorkerEntry({
      fullName: "Lê Văn Mới Vào Làm",
      workerCode: "NLD-0422003",
      cccd12: "001098422003",
      projectId: PRJ_A,
      empCode: "hrp-2026-422003",
      recruiterId: recHrpId,
      firstWorkDate: addDaysIso(todayVn, -20), // > W1.end_date - 3 (today-22) -> INSUFFICIENT_HOLDBACK_TENURE on W1
    });
    wOffWorker = await seedWorkerEntry({
      fullName: "Phạm Thị Đã Nghỉ OFF",
      workerCode: "NLD-0422004",
      cccd12: "001098422004",
      projectId: PRJ_A,
      empCode: "hrp-2026-422004",
      recruiterId: recHrpId,
      firstWorkDate: addDaysIso(todayVn, -40),
      employmentStatus: "OFF",
    });
    wBccShort = await seedWorkerEntry({
      fullName: "Hoàng Văn Thiếu Công BCC",
      workerCode: "NLD-0422005",
      cccd12: "001098422005",
      projectId: PRJ_A,
      empCode: "hrp-2026-422005",
      recruiterId: recHrpId,
      firstWorkDate: addDaysIso(todayVn, -40),
    });
    wMonthlyAdv = await seedWorkerEntry({
      fullName: "Vũ Văn Ứng Lương Tháng",
      workerCode: "NLD-0422006",
      cccd12: "001098422006",
      projectId: PRJ_A,
      empCode: "hrp-2026-422006",
      recruiterId: recHrpId,
      firstWorkDate: addDaysIso(todayVn, -40),
    });
    wVendor = await seedWorkerEntry({
      fullName: "Đặng Văn Vendor",
      workerCode: "NLD-0422007",
      cccd12: "001098422007",
      projectId: PRJ_A,
      empCode: "hrp-2026-422007",
      recruiterId: recVendorId,
      providerType: "vendor",
      vendorId: VENDOR_A,
      firstWorkDate: addDaysIso(todayVn, -40),
    });

    workerAccount1 = await seedWorkerPortalAccount(wEligible1);
    workerAccount2 = await seedWorkerPortalAccount(wEligible2);

    // Seed a BCC batch with daily_breakdown_json:
    //   - wEligible1 has 4 worked days AFTER W1.end_date (passes BCC holdback >= 3)
    //   - wBccShort has only 1 worked day AFTER W1.end_date (triggers BCC_HOLDBACK_UNVERIFIED_AFTER_SUBPERIOD!)
    await svcRpc(
      client,
      "workday_payroll_create_bcc_batch_v2",
      "$1, $2::uuid, $3::uuid, $4::uuid, $5, null, 'bcc-w2.xlsx', $6, 'bcc/w2.xlsx', 4096, 'xlsx', null, 'bcc_universal_v2', '{}'::jsonb, $7::jsonb",
      [
        ACCT_A.sub,
        ACCT_A.uid,
        reconPeriodId,
        payPeriodTempId,
        PRJ_A,
        sha256Hex("bcc-w2.xlsx"),
        JSON.stringify([
          {
            row_index: 1,
            company_raw: "Profiber 422",
            worker_name_raw: wEligible1.fullName,
            employee_code_raw: wEligible1.empCode,
            extracted_cccd_hash: wEligible1.cccdHash,
            total_workdays: 10,
            total_hours: 80,
            daily_breakdown_json: {
              [addDaysIso(todayVn, -24)]: { regular_day_100_h: 8 },
              [addDaysIso(todayVn, -23)]: { regular_day_100_h: 8 },
              [addDaysIso(todayVn, -18)]: { regular_day_100_h: 8 },
              [addDaysIso(todayVn, -17)]: { regular_day_100_h: 8 },
              [addDaysIso(todayVn, -16)]: { regular_day_100_h: 8 },
              [addDaysIso(todayVn, -15)]: { regular_day_100_h: 8 },
            },
          },
          {
            row_index: 2,
            company_raw: "Profiber 422",
            worker_name_raw: wBccShort.fullName,
            employee_code_raw: wBccShort.empCode,
            extracted_cccd_hash: wBccShort.cccdHash,
            total_workdays: 3,
            total_hours: 24,
            daily_breakdown_json: {
              [addDaysIso(todayVn, -24)]: { regular_day_100_h: 8 },
              [addDaysIso(todayVn, -23)]: { regular_day_100_h: 8 },
              [addDaysIso(todayVn, -18)]: { regular_day_100_h: 8 },
            },
          },
        ]),
      ],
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

  it("1. verifies Migration #422 hygiene, Group B FORCE RLS, 12 RPCs, 6 helpers, S0-T1-C & ironclad PII CHECK constraint", async () => {
    const sqlText = await readFile(
      path.join(MIGRATION_DIR, WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_MIGRATION_NAME),
      "utf8",
    );
    assert.equal(sqlText.includes("\r"), false, "strict LF: zero CR bytes");
    assert.equal(sqlText.includes("@"), false, "zero literal '@' in migration #422");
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
          and c.relname in (
            'worker_payroll_mode_transitions',
            'project_weekly_payroll_nominations',
            'project_weekly_payroll_nomination_rows',
            'project_payroll_payment_evidences',
            'project_payroll_payment_evidence_rows'
          )
        order by c.relname`,
    );
    assert.equal(tbls.length, 5);
    for (const row of tbls) {
      assert.equal(row.relrowsecurity, true, `${row.relname} RLS enabled`);
      assert.equal(row.relforcerowsecurity, true, `${row.relname} FORCE RLS enabled`);
      assert.equal(row.pol_cnt, 0, `${row.relname} has 0 client policies`);
      assert.equal(row.pub_s, false);
      assert.equal(row.anon_s, false);
      assert.equal(row.auth_s, false);
      assert.equal(row.svc_s, false);
    }

    for (const sig of WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_RPC_SIGNATURES) {
      const { rows: [r] } = await client.query(
        `select p.prosecdef as secdef,
                ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as sp_ok,
                pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_e,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_e,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_e,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_e
           from pg_catalog.pg_proc p
          where p.oid = $1::pg_catalog.regprocedure`,
        [sig],
      );
      assert.deepEqual(r, { secdef: true, sp_ok: true, pub_e: false, anon_e: false, auth_e: false, svc_e: true }, sig);
    }

    for (const sig of WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_INTERNAL_SIGNATURES) {
      const { rows: [r] } = await client.query(
        `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_e,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_e,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_e,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_e
           from pg_catalog.pg_proc p
          where p.oid = $1::pg_catalog.regprocedure`,
        [sig],
      );
      assert.deepEqual(r, { pub_e: false, anon_e: false, auth_e: false, svc_e: false }, sig);
    }

    // S0-T1-C full live postcondition check
    const aclSql = await readFile(path.join(MIGRATION_DIR, S0_T1_C_MIGRATION_NAME), "utf8");
    const { rows: appliedRows } = await client.query("select version from public.schema_migrations");
    const appliedSet = new Set(appliedRows.map((r) => r.version));
    const post = await verifyS0T1CSecurityPostconditions(client, aclSql, buildS0T1CAppliedFlags(appliedSet));
    assert.equal(post.ok, true, `S0-T1-C postconditions failed: ${post.reason} ${JSON.stringify(post.details)}`);
  });

  it("2. verifies Salary Advance auto-lock (AUTO->MONTHLY_ADVANCE) & Weekly Candidates 3-tier classification", async () => {
    // Create a salary advance for wMonthlyAdv -> auto-locks AUTO -> MONTHLY_ADVANCE
    const advRes = await svcRpc(
      client,
      "salary_advance_create_request",
      "$1::uuid, $2::uuid, $3, $4::uuid, '500000', 'Ứng tiền tháng', $5, $6, 'CASH'",
      [QLDA_A.sub, QLDA_A.uid, PRJ_A, wMonthlyAdv.entryId, `idem-adv-${seq++}`, sha256Hex("adv-m422-1")],
    );
    assert.ok(advRes.request.request_id);

    const { rows: [eRow] } = await client.query(
      "select payroll_mode, payroll_mode_effective_from::text as eff from public.direct_entries where entry_id = $1::uuid",
      [wMonthlyAdv.entryId],
    );
    assert.equal(eRow.payroll_mode, "MONTHLY_ADVANCE");
    assert.equal(eRow.eff, todayVn);

    // Inspect W1 candidates (past holdback window)
    const w1Res = await svcRpc(
      client,
      "workday_payroll_list_weekly_candidates_v1",
      "$1, $2::uuid, $3, $4::uuid, null",
      [QLDA_A.sub, QLDA_A.uid, PRJ_A, subW1Id],
    );
    assert.equal(w1Res.can_submit_nomination, true);
    const byId = Object.fromEntries(w1Res.candidates.map((c) => [c.worker_entry_id, c]));

    assert.equal(byId[wEligible1.entryId].eligibility_group, "ELIGIBLE");
    assert.equal(Number(byId[wEligible1.entryId].bcc_post_subperiod_workdays), 4);
    assert.equal(byId[wEligible2.entryId].eligibility_group, "ELIGIBLE");

    assert.equal(byId[wRecentHire.entryId].eligibility_group, "WARNING_HOLDBACK");
    assert.ok(byId[wRecentHire.entryId].holdback_warning_codes.includes("INSUFFICIENT_HOLDBACK_TENURE"));

    assert.equal(byId[wOffWorker.entryId].eligibility_group, "WARNING_HOLDBACK");
    assert.ok(byId[wOffWorker.entryId].holdback_warning_codes.includes("EMPLOYMENT_STATUS_OFF"));

    assert.equal(byId[wBccShort.entryId].eligibility_group, "WARNING_HOLDBACK");
    assert.ok(byId[wBccShort.entryId].holdback_warning_codes.includes("BCC_HOLDBACK_UNVERIFIED_AFTER_SUBPERIOD"));

    assert.equal(byId[wMonthlyAdv.entryId].eligibility_group, "BLOCKED");
    assert.ok(byId[wMonthlyAdv.entryId].block_reason_codes.includes("MONTHLY_ADVANCE_WORKER"));

    assert.equal(byId[wVendor.entryId].eligibility_group, "BLOCKED");
    assert.ok(byId[wVendor.entryId].block_reason_codes.includes("VENDOR_WORKER"));
    assert.equal(byId[wVendor.entryId].block_reason_messages.join(" ").includes("HRP"), false);

    // Inspect W3 candidates (inside +3 holdback window -> HOLDBACK_WINDOW_NOT_MET even for wEligible1!)
    const w3Res = await svcRpc(
      client,
      "workday_payroll_list_weekly_candidates_v1",
      "$1, $2::uuid, $3, $4::uuid, null",
      [QLDA_A.sub, QLDA_A.uid, PRJ_A, subW3RecentId],
    );
    const w3ById = Object.fromEntries(w3Res.candidates.map((c) => [c.worker_entry_id, c]));
    assert.equal(w3ById[wEligible1.entryId].eligibility_group, "WARNING_HOLDBACK");
    assert.ok(w3ById[wEligible1.entryId].holdback_warning_codes.includes("HOLDBACK_WINDOW_NOT_MET"));
  });

  it("3. enforces PM-only weekly nomination, holdback guarantee, Rule C double-pay/overlap guards & Accountant return", async () => {
    // Non-PM (Accountant) cannot submit nomination
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_submit_weekly_nomination_v1",
        "$1, $2::uuid, $3, $4::uuid, true, $5::jsonb, '[]'::jsonb, null",
        [ACCT_A.sub, ACCT_A.uid, PRJ_A, subW1Id, JSON.stringify([{ worker_entry_id: wEligible1.entryId, submitted_work_hours: 48, submitted_workdays: 6 }])],
      ),
      /WEEKLY_NOMINATION_PM_ONLY/,
    );

    // Must confirm accuracy
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_submit_weekly_nomination_v1",
        "$1, $2::uuid, $3, $4::uuid, false, $5::jsonb, '[]'::jsonb, null",
        [QLDA_A.sub, QLDA_A.uid, PRJ_A, subW1Id, JSON.stringify([{ worker_entry_id: wEligible1.entryId, submitted_work_hours: 48, submitted_workdays: 6 }])],
      ),
      /WEEKLY_NOMINATION_ACCURACY_CONFIRM_REQUIRED/,
    );

    // Holdback warning row requires pm_guaranteed = true
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_submit_weekly_nomination_v1",
        "$1, $2::uuid, $3, $4::uuid, true, $5::jsonb, '[]'::jsonb, null",
        [QLDA_A.sub, QLDA_A.uid, PRJ_A, subW1Id, JSON.stringify([{ worker_entry_id: wRecentHire.entryId, submitted_work_hours: 40, submitted_workdays: 5, pm_guaranteed: false }])],
      ),
      /WEEKLY_NOMINATION_PM_GUARANTEE_REQUIRED/,
    );

    // Monthly Advance worker hard-blocked
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_submit_weekly_nomination_v1",
        "$1, $2::uuid, $3, $4::uuid, true, $5::jsonb, '[]'::jsonb, null",
        [QLDA_A.sub, QLDA_A.uid, PRJ_A, subW1Id, JSON.stringify([{ worker_entry_id: wMonthlyAdv.entryId, submitted_work_hours: 48, submitted_workdays: 6 }])],
      ),
      /WEEKLY_NOMINATION_MONTHLY_WORKER_BLOCKED/,
    );

    // Vendor worker hard-blocked
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_submit_weekly_nomination_v1",
        "$1, $2::uuid, $3, $4::uuid, true, $5::jsonb, '[]'::jsonb, null",
        [QLDA_A.sub, QLDA_A.uid, PRJ_A, subW1Id, JSON.stringify([{ worker_entry_id: wVendor.entryId, submitted_work_hours: 48, submitted_workdays: 6 }])],
      ),
      /WEEKLY_NOMINATION_VENDOR_BLOCKED/,
    );

    // Valid nomination with 2 eligible workers + 1 holdback-guaranteed worker
    const nom1 = await svcRpc(
      client,
      "workday_payroll_submit_weekly_nomination_v1",
      "$1, $2::uuid, $3, $4::uuid, true, $5::jsonb, $6::jsonb, 'Đề xuất tuần 1'",
      [
        QLDA_A.sub,
        QLDA_A.uid,
        PRJ_A,
        subW1Id,
        JSON.stringify([
          { worker_entry_id: wEligible1.entryId, submitted_work_hours: 56, submitted_workdays: 7 },
          { worker_entry_id: wEligible2.entryId, submitted_work_hours: 48, submitted_workdays: 6 },
          { worker_entry_id: wRecentHire.entryId, submitted_work_hours: 40, submitted_workdays: 5, pm_guaranteed: true, pm_guarantee_note: "QLDA bảo lãnh NLĐ vẫn đi làm đều" },
        ]),
        JSON.stringify([{ file_name: "bang-cong-tuan1.xlsx", r2_object_key: "nom/tuan1.xlsx" }]),
      ],
    );
    assert.equal(nom1.nomination.status, "SUBMITTED_TO_ACCOUNTANT");
    assert.equal(nom1.rows.length, 3);

    // Auto-locked AUTO -> WEEKLY_PAYROLL
    const { rows: [lockedRow] } = await client.query(
      "select payroll_mode from public.direct_entries where entry_id = $1::uuid",
      [wEligible1.entryId],
    );
    assert.equal(lockedRow.payroll_mode, "WEEKLY_PAYROLL");

    // Rule C: Duplicate same subperiod hard-blocked
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_submit_weekly_nomination_v1",
        "$1, $2::uuid, $3, $4::uuid, true, $5::jsonb, '[]'::jsonb, null",
        [QLDA_A.sub, QLDA_A.uid, PRJ_A, subW1Id, JSON.stringify([{ worker_entry_id: wEligible1.entryId, submitted_work_hours: 48, submitted_workdays: 6 }])],
      ),
      /WEEKLY_NOMINATION_DUPLICATE_SUBPERIOD/,
    );

    // Rule C: Overlapping subperiod across pay periods hard-blocked!
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_submit_weekly_nomination_v1",
        "$1, $2::uuid, $3, $4::uuid, true, $5::jsonb, '[]'::jsonb, null",
        [QLDA_A.sub, QLDA_A.uid, PRJ_A, subOverlapPermId, JSON.stringify([{ worker_entry_id: wEligible1.entryId, submitted_work_hours: 48, submitted_workdays: 6 }])],
      ),
      /WEEKLY_NOMINATION_OVERLAPPING_SUBPERIOD/,
    );

    // PM cannot return nomination
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_return_weekly_nomination_v1",
        "$1, $2::uuid, $3::uuid, 'PM không được tự trả'",
        [QLDA_A.sub, QLDA_A.uid, nom1.nomination.nomination_id],
      ),
      /WORKDAY_FORBIDDEN/,
    );

    // Accountant returns nomination -> rows deactivated -> PM can cleanly resubmit!
    const retRes = await svcRpc(
      client,
      "workday_payroll_return_weekly_nomination_v1",
      "$1, $2::uuid, $3::uuid, 'Thiếu ảnh bảng công gốc'",
      [ACCT_A.sub, ACCT_A.uid, nom1.nomination.nomination_id],
    );
    assert.equal(retRes.nomination.status, "RETURNED_TO_PM");

    const nom2 = await svcRpc(
      client,
      "workday_payroll_submit_weekly_nomination_v1",
      "$1, $2::uuid, $3, $4::uuid, true, $5::jsonb, '[]'::jsonb, 'Đã bổ sung ảnh bảng công'",
      [
        QLDA_A.sub,
        QLDA_A.uid,
        PRJ_A,
        subW1Id,
        JSON.stringify([
          { worker_entry_id: wEligible1.entryId, submitted_work_hours: 56, submitted_workdays: 7 },
          { worker_entry_id: wEligible2.entryId, submitted_work_hours: 48, submitted_workdays: 6 },
        ]),
      ],
    );
    assert.equal(nom2.nomination.status, "SUBMITTED_TO_ACCOUNTANT");

    const listedNoms = await svcRpc(
      client,
      "workday_payroll_list_weekly_nominations_v1",
      "$1, $2::uuid, $3, $4::uuid, $5::uuid, 'SUBMITTED_TO_ACCOUNTANT'",
      [ACCT_A.sub, ACCT_A.uid, PRJ_A, payPeriodTempId, subW1Id],
    );
    assert.equal(listedNoms.nominations.length, 1);
    assert.equal(listedNoms.nominations[0].nomination_id, nom2.nomination.nomination_id);
  });

  it("4. enforces Rule B in Salary Advance: never hides WEEKLY_PAYROLL workers & hard-blocks create_request", async () => {
    const picker = await svcRpc(
      client,
      "salary_advance_list_project_workers",
      "$1::uuid, $2::uuid, $3, null, null, 50",
      [QLDA_A.sub, QLDA_A.uid, PRJ_A],
    );
    const w1Picker = picker.workers.find((w) => w.worker_entry_id === wEligible1.entryId);
    assert.ok(w1Picker, "WEEKLY_PAYROLL worker MUST still appear in salary_advance_list_project_workers");
    assert.equal(w1Picker.payroll_mode, "WEEKLY_PAYROLL");
    assert.equal(w1Picker.eligible, false);
    assert.equal(w1Picker.is_eligible, false);
    assert.equal(w1Picker.ineligible_reason_code, "WEEKLY_PAYROLL_WORKER");
    assert.ok(w1Picker.ineligible_reasons.includes("WEEKLY_PAYROLL_WORKER"));
    assert.ok(w1Picker.ineligible_detail.includes("Tuần 1"), `Expected latest weekly label in detail: ${w1Picker.ineligible_detail}`);
    assert.ok(w1Picker.ineligible_detail.includes("Kế toán dự án"));

    // Hard-block salary_advance_create_request
    await assert.rejects(
      svcRpc(
        client,
        "salary_advance_create_request",
        "$1::uuid, $2::uuid, $3, $4::uuid, '500000', 'Thử ứng lương tuần', $5, $6, 'CASH'",
        [QLDA_A.sub, QLDA_A.uid, PRJ_A, wEligible1.entryId, `idem-blk-${seq++}`, sha256Hex("blk-weekly")],
      ),
      /SALARY_ADVANCE_BLOCKED_WEEKLY_WORKER/,
    );
  });

  it("5. converts nomination to weekly payslip batch (Accountant-only), publishes & marks PAID without touching monthly cycle", async () => {
    const listedNoms = await svcRpc(
      client,
      "workday_payroll_list_weekly_nominations_v1",
      "$1, $2::uuid, $3, $4::uuid, $5::uuid, 'SUBMITTED_TO_ACCOUNTANT'",
      [ACCT_A.sub, ACCT_A.uid, PRJ_A, payPeriodTempId, subW1Id],
    );
    const nomId = listedNoms.nominations[0].nomination_id;

    // PM FORBIDDEN from creating weekly payslip batch!
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_create_weekly_payslip_batch_v1",
        "$1, $2::uuid, $3, $4::uuid, $5::uuid, 'PM_HANDOVER', null, null, null, null, $6::jsonb",
        [
          QLDA_A.sub,
          QLDA_A.uid,
          PRJ_A,
          subW1Id,
          nomId,
          JSON.stringify([
            { worker_entry_id: wEligible1.entryId, base_salary_vnd: 2000000, allowance_bonus_vnd: 200000 },
          ]),
        ],
      ),
      /WORKDAY_FORBIDDEN/,
    );

    // Accountant creates weekly payslip batch directly from nomination
    const created = await svcRpc(
      client,
      "workday_payroll_create_weekly_payslip_batch_v1",
      "$1, $2::uuid, $3, $4::uuid, $5::uuid, 'PM_HANDOVER', null, null, null, null, $6::jsonb",
      [
        ACCT_A.sub,
        ACCT_A.uid,
        PRJ_A,
        subW1Id,
        nomId,
        JSON.stringify([
          { worker_entry_id: wEligible1.entryId, base_salary_vnd: 2100000, allowance_bonus_vnd: 100000, other_deduction_vnd: 0 },
          { worker_entry_id: wEligible2.entryId, base_salary_vnd: 1800000, allowance_bonus_vnd: 0, other_deduction_vnd: 50000 },
        ]),
      ],
    );
    assert.equal(created.batch.batch_kind, "WEEKLY");
    assert.equal(created.batch.subperiod_id, subW1Id);
    assert.equal(created.batch.submitted_by_name, QLDA_A.name);
    assert.equal(created.batch.status, "VALIDATED");
    assert.equal(created.rows.length, 2);
    assert.equal(created.rows[0].recruiter_name_snapshot, "Đỗ Tuấn Anh 1");
    assert.equal(created.rows[0].hire_date_snapshot, addDaysIso(todayVn, -40));
    assert.equal(created.rows[0].pm_proof_status, "PENDING_PROOF");

    paidWeeklyBatchId = created.batch.payslip_batch_id;
    paidWeeklyRow1Id = created.rows.find((r) => r.worker_entry_id === wEligible1.entryId).payslip_row_id;
    paidWeeklyRow2Id = created.rows.find((r) => r.worker_entry_id === wEligible2.entryId).payslip_row_id;

    // Publish W1 weekly batch
    const pub = await svcRpc(
      client,
      "workday_payroll_publish_payslip_batch_v1",
      "$1, $2::uuid, $3::uuid",
      [ACCT_A.sub, ACCT_A.uid, paidWeeklyBatchId],
    );
    assert.equal(pub.batch.status, "PUBLISHED");
    assert.equal(pub.cycle, null, "Weekly publish MUST NOT touch monthly cycle instance");

    // Disbursing Accountant marks W1 PAID with first UNC bill
    const paid = await svcRpc(
      client,
      "workday_payroll_mark_payslip_batch_paid_v1",
      "$1, $2::uuid, $3::uuid, 'unc/w1-bill-1.jpg', 'unc-w1-1.jpg', 'image/jpeg', 120000, $4, 'Chi đợt 1 tuần 1'",
      [DISBURSER.sub, DISBURSER.uid, paidWeeklyBatchId, sha256Hex("unc-w1-1")],
    );
    assert.equal(paid.batch.status, "PAID");
    assert.equal(paid.paid_row_count, 2);
    assert.equal(paid.cycle, null, "Weekly PAID MUST NOT mark monthly cycle PAID");

    // Create + publish a W2 weekly batch in the SAME period -> must NOT collide with W1 PAID!
    const w2Batch = await svcRpc(
      client,
      "workday_payroll_create_weekly_payslip_batch_v1",
      "$1, $2::uuid, $3, $4::uuid, null, 'COMPANY_DIRECT_TRANSFER', null, null, null, null, $5::jsonb",
      [
        ACCT_A.sub,
        ACCT_A.uid,
        PRJ_A,
        subW2Id,
        JSON.stringify([{ worker_entry_id: wEligible2.entryId, total_work_hours: 48, total_workdays: 6, base_salary_vnd: 1900000 }]),
      ],
    );
    assert.equal(w2Batch.rows[0].pm_proof_status, "NOT_REQUIRED");
    const pubW2 = await svcRpc(
      client,
      "workday_payroll_publish_payslip_batch_v1",
      "$1, $2::uuid, $3::uuid",
      [ACCT_A.sub, ACCT_A.uid, w2Batch.batch.payslip_batch_id],
    );
    assert.equal(pubW2.batch.status, "PUBLISHED");
    assert.equal(pubW2.stale_batch_count, 0, "Publishing W2 MUST NOT mark W1 stale!");
  });

  it("6. enforces Accountant-only mode switch with open-item blockers, immutable snapshot & post-switch unlock", async () => {
    // PM is FORBIDDEN from viewing snapshot or switching mode
    await assert.rejects(
      svcRpc(
        client,
        "worker_payroll_mode_get_switch_snapshot_v1",
        "$1, $2::uuid, $3::uuid",
        [QLDA_A.sub, QLDA_A.uid, wEligible1.entryId],
      ),
      /PAYROLL_MODE_SWITCH_FORBIDDEN/,
    );
    await assert.rejects(
      svcRpc(
        client,
        "worker_payroll_mode_switch_v1",
        "$1, $2::uuid, $3::uuid, 'MONTHLY_ADVANCE', $4::date, 'PM thử chuyển'",
        [QLDA_A.sub, QLDA_A.uid, wEligible1.entryId, todayVn],
      ),
      /PAYROLL_MODE_SWITCH_FORBIDDEN/,
    );

    // Out-of-scope Accountant B is FORBIDDEN
    await assert.rejects(
      svcRpc(
        client,
        "worker_payroll_mode_switch_v1",
        "$1, $2::uuid, $3::uuid, 'MONTHLY_ADVANCE', $4::date, 'KT dự án khác'",
        [ACCT_B.sub, ACCT_B.uid, wEligible1.entryId, todayVn],
      ),
      /PAYROLL_MODE_SWITCH_FORBIDDEN/,
    );

    // wMonthlyAdv has an OPEN salary advance -> snapshot reports can_switch = false & switch is blocked!
    const blockedSnap = await svcRpc(
      client,
      "worker_payroll_mode_get_switch_snapshot_v1",
      "$1, $2::uuid, $3::uuid",
      [ACCT_A.sub, ACCT_A.uid, wMonthlyAdv.entryId],
    );
    assert.equal(blockedSnap.snapshot.can_switch, false);
    assert.equal(blockedSnap.snapshot.open_salary_advances_count, 1);
    await assert.rejects(
      svcRpc(
        client,
        "worker_payroll_mode_switch_v1",
        "$1, $2::uuid, $3::uuid, 'WEEKLY_PAYROLL', $4::date, 'Đổi khi còn đơn ứng mở'",
        [ACCT_A.sub, ACCT_A.uid, wMonthlyAdv.entryId, todayVn],
      ),
      /PAYROLL_MODE_SWITCH_BLOCKED_OPEN_ADVANCE/,
    );

    // wEligible1 has PAID weekly W1 and 0 open nominations/advances -> can switch WEEKLY_PAYROLL -> MONTHLY_ADVANCE!
    const okSnap = await svcRpc(
      client,
      "worker_payroll_mode_get_switch_snapshot_v1",
      "$1, $2::uuid, $3::uuid",
      [ACCT_A.sub, ACCT_A.uid, wEligible1.entryId],
    );
    assert.equal(okSnap.snapshot.can_switch, true);
    assert.equal(okSnap.snapshot.latest_weekly_paid_period_label, "Tuần 1");
    assert.equal(okSnap.snapshot.suggested_target_mode, "MONTHLY_ADVANCE");
    assert.equal(okSnap.snapshot.suggested_effective_from_date, addDaysIso(todayVn, -18));

    const switched = await svcRpc(
      client,
      "worker_payroll_mode_switch_v1",
      "$1, $2::uuid, $3::uuid, 'MONTHLY_ADVANCE', $4::date, 'NLĐ xin chuyển sang nhận lương tháng từ tuần 2'",
      [ACCT_A.sub, ACCT_A.uid, wEligible1.entryId, okSnap.snapshot.suggested_effective_from_date],
    );
    assert.equal(switched.transition.from_mode, "WEEKLY_PAYROLL");
    assert.equal(switched.transition.to_mode, "MONTHLY_ADVANCE");
    assert.equal(switched.transition.status_snapshot_json.latest_weekly_paid_period_label, "Tuần 1");
    assert.equal(switched.worker_entry.payroll_mode, "MONTHLY_ADVANCE");

    // Immutable history trigger blocks direct UPDATE / DELETE
    await assert.rejects(
      client.query(
        "update public.worker_payroll_mode_transitions set reason_note = 'tamper' where transition_id = $1::uuid",
        [switched.transition.transition_id],
      ),
      /WORKER_PAYROLL_MODE_TRANSITION_IMMUTABLE/,
    );
    await assert.rejects(
      client.query(
        "delete from public.worker_payroll_mode_transitions where transition_id = $1::uuid",
        [switched.transition.transition_id],
      ),
      /WORKER_PAYROLL_MODE_TRANSITION_IMMUTABLE/,
    );

    // Transitions list works
    const transList = await svcRpc(
      client,
      "worker_payroll_mode_list_transitions_v1",
      "$1, $2::uuid, $3, $4::uuid, 20",
      [ACCT_A.sub, ACCT_A.uid, PRJ_A, wEligible1.entryId],
    );
    assert.equal(transList.transitions.length, 1);

    // Now that wEligible1 switched to MONTHLY_ADVANCE effective after W1 ended, Salary Advance is UNBLOCKED!
    const advAfter = await svcRpc(
      client,
      "salary_advance_create_request",
      "$1::uuid, $2::uuid, $3, $4::uuid, '300000', 'Ứng sau khi chuyển lương tháng', $5, $6, 'CASH'",
      [QLDA_A.sub, QLDA_A.uid, PRJ_A, wEligible1.entryId, `idem-post-${seq++}`, sha256Hex("post-switch-adv")],
    );
    assert.ok(advAfter.request.request_id);
  });

  it("7. verifies 2-Tier Payment Evidence (multi-UNC after PAID, 1-N group sheet, 1-1 individual proof, PII guard & review)", async () => {
    // Ironclad DB CHECK constraint rejects PM_GROUP_SHEET or DISBURSEMENT_BILL with WORKER_VISIBLE
    await assert.rejects(
      client.query(
        `insert into public.project_payroll_payment_evidences (
           payslip_batch_id, project_id, evidence_role, visibility, r2_object_key,
           file_name, mime_type, byte_size, uploaded_by_app_user_id
         ) values ($1::uuid, $2, 'PM_GROUP_SHEET', 'WORKER_VISIBLE', 'bad/key.jpg', 'bad.jpg', 'image/jpeg', 100, $3::uuid)`,
        [paidWeeklyBatchId, PRJ_A, QLDA_A.uid],
      ),
      (err) => err?.code === "23514",
    );
    await assert.rejects(
      client.query(
        `insert into public.project_payroll_payment_evidences (
           payslip_batch_id, project_id, evidence_role, visibility, r2_object_key,
           file_name, mime_type, byte_size, uploaded_by_app_user_id
         ) values ($1::uuid, $2, 'DISBURSEMENT_BILL', 'WORKER_VISIBLE', 'bad/unc.jpg', 'unc.jpg', 'image/jpeg', 100, $3::uuid)`,
        [paidWeeklyBatchId, PRJ_A, DISBURSER.uid],
      ),
      (err) => err?.code === "23514",
    );

    // Disburser adds a 2nd supplemental UNC bill AFTER batch is already PAID!
    const bill2 = await svcRpc(
      client,
      "workday_payroll_add_payment_evidence_v1",
      "$1, $2::uuid, $3::uuid, 'DISBURSEMENT_BILL', 'unc/w1-bill-2.jpg', 'unc-w1-2.jpg', 'image/jpeg', 95000, $4, 'Bổ sung ảnh UNC đợt 2', null",
      [DISBURSER.sub, DISBURSER.uid, paidWeeklyBatchId, sha256Hex("unc-w1-2")],
    );
    assert.equal(bill2.evidence.visibility, "INTERNAL_ONLY");
    assert.equal(bill2.batch_proof_progress.disbursement_bill_count, 2);

    // PM uploads 1-N PM_GROUP_SHEET covering BOTH rows -> INTERNAL_ONLY, flips both to PENDING_REVIEW
    const groupSheet = await svcRpc(
      client,
      "workday_payroll_add_payment_evidence_v1",
      "$1, $2::uuid, $3::uuid, 'PM_GROUP_SHEET', 'pm/group-w1.jpg', 'ky-nhan-tap-the-w1.jpg', 'image/jpeg', 250000, $4, 'Tờ ký nhận 2 NLĐ', $5::uuid[]",
      [QLDA_A.sub, QLDA_A.uid, paidWeeklyBatchId, sha256Hex("grp-w1"), [paidWeeklyRow1Id, paidWeeklyRow2Id]],
    );
    assert.equal(groupSheet.evidence.visibility, "INTERNAL_ONLY");
    assert.equal(groupSheet.batch_proof_progress.pending_review_count, 2);

    // PM_INDIVIDUAL_PROOF rejects > 1 row!
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_add_payment_evidence_v1",
        "$1, $2::uuid, $3::uuid, 'PM_INDIVIDUAL_PROOF', 'pm/ind-bad.jpg', 'bad.jpg', 'image/jpeg', 50000, null, null, $4::uuid[]",
        [QLDA_A.sub, QLDA_A.uid, paidWeeklyBatchId, [paidWeeklyRow1Id, paidWeeklyRow2Id]],
      ),
      /WORKDAY_INDIVIDUAL_PROOF_SINGLE_ROW_ONLY/,
    );

    // PM uploads 1-1 PM_INDIVIDUAL_PROOF for row 1 -> WORKER_VISIBLE
    const indProof1 = await svcRpc(
      client,
      "workday_payroll_add_payment_evidence_v1",
      "$1, $2::uuid, $3::uuid, 'PM_INDIVIDUAL_PROOF', 'pm/ind-row1.jpg', 'bill-le-nld1.jpg', 'image/jpeg', 85000, $4, 'Bill chuyển khoản lẻ NLĐ 1', $5::uuid[]",
      [QLDA_A.sub, QLDA_A.uid, paidWeeklyBatchId, sha256Hex("ind-1"), [paidWeeklyRow1Id]],
    );
    assert.equal(indProof1.evidence.visibility, "WORKER_VISIBLE");

    // Worker 1 portal list: sees ONLY indProof1 — NEVER groupSheet or disbursement bills!
    const w1Portal = await svcRpc(
      client,
      "worker_portal_list_payslips_v1",
      "$1, $2::uuid",
      [workerAccount1.authSub, reconPeriodId],
    );
    assert.equal(w1Portal.items.length, 1);
    assert.equal(w1Portal.items[0].batch_kind, "WEEKLY");
    assert.equal(w1Portal.items[0].worker_visible_evidences.length, 1);
    assert.equal(w1Portal.items[0].worker_visible_evidences[0].evidence_id, indProof1.evidence.evidence_id);

    // Worker 2 portal list: 0 worker_visible_evidences (groupSheet is strictly hidden!)
    const w2Portal = await svcRpc(
      client,
      "worker_portal_list_payslips_v1",
      "$1, $2::uuid",
      [workerAccount2.authSub, reconPeriodId],
    );
    const w2RowW1 = w2Portal.items.find((x) => x.payslip_row_id === paidWeeklyRow2Id);
    assert.ok(w2RowW1);
    assert.deepEqual(w2RowW1.worker_visible_evidences, []);

    // Worker 1 can download own PM_INDIVIDUAL_PROOF context
    const w1Ctx = await svcRpc(
      client,
      "workday_payroll_get_payment_evidence_context_v1",
      "$1, null, $2::uuid",
      [workerAccount1.authSub, indProof1.evidence.evidence_id],
    );
    assert.equal(w1Ctx.storage_key, "pm/ind-row1.jpg");

    // Worker 1 CANNOT download PM_GROUP_SHEET or DISBURSEMENT_BILL
    await assert.rejects(
      svcRpc(client, "workday_payroll_get_payment_evidence_context_v1", "$1, null, $2::uuid", [workerAccount1.authSub, groupSheet.evidence.evidence_id]),
      /WORKER_PORTAL_FORBIDDEN/,
    );
    await assert.rejects(
      svcRpc(client, "workday_payroll_get_payment_evidence_context_v1", "$1, null, $2::uuid", [workerAccount1.authSub, bill2.evidence.evidence_id]),
      /WORKER_PORTAL_FORBIDDEN/,
    );
    // Worker 2 CANNOT download Worker 1's PM_INDIVIDUAL_PROOF
    await assert.rejects(
      svcRpc(client, "workday_payroll_get_payment_evidence_context_v1", "$1, null, $2::uuid", [workerAccount2.authSub, indProof1.evidence.evidence_id]),
      /WORKER_PORTAL_FORBIDDEN/,
    );

    // PM FORBIDDEN from reviewing PM proof
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_review_pm_proof_v1",
        "$1, $2::uuid, $3::uuid, 'APPROVE', null, $4::uuid, null",
        [QLDA_A.sub, QLDA_A.uid, paidWeeklyBatchId, groupSheet.evidence.evidence_id],
      ),
      /WORKDAY_FORBIDDEN/,
    );

    // Accountant requests reupload on row 2 (note required!)
    const rejRes = await svcRpc(
      client,
      "workday_payroll_review_pm_proof_v1",
      "$1, $2::uuid, $3::uuid, 'NEEDS_REUPLOAD', $4::uuid[], null, 'Ảnh mờ chữ ký dòng 2'",
      [ACCT_A.sub, ACCT_A.uid, paidWeeklyBatchId, [paidWeeklyRow2Id]],
    );
    assert.equal(rejRes.pm_proof_status, "NEEDS_REUPLOAD");
    assert.equal(rejRes.batch_proof_progress.needs_reupload_count, 1);

    // Accountant approves ALL rows linked to groupSheet in 1 click!
    const appRes = await svcRpc(
      client,
      "workday_payroll_review_pm_proof_v1",
      "$1, $2::uuid, $3::uuid, 'APPROVE', null, $4::uuid, 'Đã đối chiếu đủ 2 chữ ký'",
      [ACCT_A.sub, ACCT_A.uid, paidWeeklyBatchId, groupSheet.evidence.evidence_id],
    );
    assert.equal(appRes.pm_proof_status, "REVIEWED");
    assert.equal(appRes.updated_count, 2);
    assert.equal(appRes.batch_proof_progress.reviewed_count, 2);

    // List evidences as Accountant includes all 4 (2 bills + 1 group sheet + 1 individual proof)
    const evListAcct = await svcRpc(
      client,
      "workday_payroll_list_payment_evidences_v1",
      "$1, $2::uuid, $3::uuid",
      [ACCT_A.sub, ACCT_A.uid, paidWeeklyBatchId],
    );
    assert.equal(evListAcct.evidences.length, 4);
    assert.equal(evListAcct.batch_proof_progress.reviewed_count, 2);
  });
});
