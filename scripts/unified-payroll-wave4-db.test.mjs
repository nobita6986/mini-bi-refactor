/**
 * Unified Payroll Wave 4 (PR 4 / Migration #424) — Real PostgreSQL 18 Acceptance Suite.
 *
 * Pure ESM (`node --test`). Verifies:
 *   1. Migration #424 hygiene (strict LF, 0 '@', 0 SAVEPOINT, 0 ALTER DEFAULT PRIVILEGES,
 *      0 DROP CASCADE), `direct_entries.factory_employee_code` columns/check/indexes,
 *      5 service_role-only RPCs, 3 internal helpers with 0 EXECUTE grants, and S0-T1-C
 *      security postconditions.
 *   2. Item 1 — `factory_employee_code` per-entry (per project/stint) rule:
 *        - Auto-backfill NULL-only inside `workday_payroll_create_bcc_batch_v2`
 *          (excludes internal `hrp-`/`NLD-` & junk `0`/`-`/`#N/A` codes).
 *        - Priority matching: CCCD -> current `factory_employee_code` ->
 *          `factory_employee_code_history` -> `employee_code` -> exact name
 *          (marking `has_duplicate_name_in_project = true` on >1 match and blocking auto-backfill).
 *        - Same-entry code change appends old code to `factory_employee_code_history` (deduped).
 *        - Transfer rule: new `direct_entries` row in Project B starts with `NULL`
 *          while Project A entry keeps old factory code intact, then auto-fills from Project B BCC.
 *        - `workday_payroll_get_unified_ledger_frame_v2` exposes `factory_employee_code`.
 *   3. Item 2 — BCC Reconciliation Diff & Idempotent Batch `ON -> OFF` Sync:
 *        - All 5 buckets accurate + `summary.missing_bank_count`.
 *        - Cross-project `other_project_match` + `is_legacy_pre_bi_hint` on `unmatched_bcc_rows`.
 *        - Authz: Project Accountant & PM allowed; unrelated recruiter & wrong-project denied (42501).
 *        - `workday_payroll_apply_bcc_offboarding_v1` respects `leave_date = effective_date`,
 *          writes audit event, idempotently skips already-OFF rows, handles backdated `leave_date`.
 *   4. Item 3 — Bulk Bank STK Backfill Preview & Apply:
 *        - Authz: Accountant & Admin allowed; PM-only denied (42501).
 *        - VN bank catalog alias resolution (`TMCP Kỹ thương` -> `TCB`, `TMCP Công thương` -> `ICB`,
 *          `TMCP Ngoại thương` -> `VCB`, `TMCP Quân đội`/`MB Bank` -> `MB`, `Nông nghiệp` -> `VBA`,
 *          `Đầu tư và Phát triển` -> `BIDV`, `Thịnh Vượng` -> `VPB`,
 *          `TMCP Thịnh Vượng và Phát Triển` -> `PGB`, `Tiên Phong` -> `TPB`,
 *          `Lộc Phát`/`Bưu điện` -> `LPB`, `Hàng Hải` -> `MSB`, `Sài Gòn - Hà Nội` -> `SHB`,
 *          `Shinhan` -> `SHBVN`, unknown -> `bank_id = NULL` keeping raw `bank_name`).
 *        - Preview classifies `WILL_FILL | ALREADY_MATCHES | CONFLICT_EXISTING_BANK | AMBIGUOUS_NAME | UNMATCHED`.
 *        - Leading-zero STK preserved (`0969261911`).
 *        - Apply skips conflicts by default; overwrites ONLY when `p_allow_overwrite AND item.overwrite`.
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
  BCC_RECONCILIATION_WAVE4_INTERNAL_SIGNATURES,
  BCC_RECONCILIATION_WAVE4_MIGRATION_NAME,
  BCC_RECONCILIATION_WAVE4_RPC_SIGNATURES,
  buildS0T1CAppliedFlags,
  runMigrationApply,
  S0_T1_C_MIGRATION_NAME,
  verifyS0T1CSecurityPostconditions,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const TEST_DB = "unified_payroll_wave4_424_test";

let seq = 1;
function nextUuid() {
  return `e4240000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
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

describe("Wave 4 — Factory Code, BCC Reconciliation & Bank STK Backfill (Migration #424, PG18)", () => {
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

  const ADMIN = { sub: nextUuid(), uid: nextUuid(), name: "System Admin 424" };
  const ACCT_A = { sub: nextUuid(), uid: nextUuid(), name: "Project Accountant A 424" };
  const PM_A = { sub: nextUuid(), uid: nextUuid(), name: "Project Manager A 424" };
  const REC_USER = { sub: nextUuid(), uid: nextUuid(), name: "Recruiter Only 424" };

  const PRJ_A = "m424_jahwa_factory";
  const PRJ_B = "m424_shinsung_factory";

  let teamId;
  let recHrpId;
  let reconPeriodId;
  let ppAId;
  let ppBId;

  let wAutoFill;      // Project A: NULL factory_employee_code -> auto-filled from BCC
  let wCodeChange;    // Project A: starts with W22600001 -> updated to V22600001 (history!)
  let wLeftInBcc;     // Project A: BCC has leave_date <= period_end, BI still ON
  let wOffWorked;     // Project A: BI OFF before period_start, yet BCC has hours > 0
  let wGhostOn;       // Project A: BI ON, absent from BCC
  let wOtherProj;     // Project B: worker matched cross-project from Project A unmatched BCC row
  let wTransferA;     // Project A entry with factory code W22609999 -> later transferred to Project B
  let wTransferB;     // Project B entry for same worker_id -> MUST start with factory_employee_code = NULL

  let bccBatchAId;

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
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'm424 seed')`,
      [u.uid, personId],
    );
    await client.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'm424 seed')`,
      [personId, deptId],
    );
  }

  async function seedWorkerEntry({
    projectId,
    existingWorkerId = null,
    fullName,
    workerCode,
    cccd12,
    empCode,
    firstWorkDate = "2026-09-01",
    initialStatus = "ON",
    leaveDate = null,
    bankAccountNumber = null,
    bankId = null,
    bankName = null,
    laborType = "TEMPORARY",
    factoryCode = null,
  }) {
    let workerId = existingWorkerId;
    const candidateId = nextUuid();
    const submissionId = nextUuid();
    const entryId = nextUuid();

    await client.query("begin");
    await client.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candidateId]);
    if (!workerId) {
      workerId = nextUuid();
      await client.query(
        `insert into public.worker_profiles (
           worker_id, worker_code, identity_status, national_id_normalized, national_id_kind,
           display_name, display_name_norm, profile_candidate_id, version
         ) values (
           $1::uuid, $2, 'VERIFIED', $3, 'CCCD_12', $4, public.worker_identity_normalize_name($4), $5::uuid, 1
         )`,
        [workerId, workerCode, cccd12, fullName, candidateId],
      );
    }
    await client.query(
      `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, version)
       values ($1::uuid, $2::uuid, 'DRAFT', 1)`,
      [submissionId, ADMIN.uid],
    );
    const details = {
      display_name: fullName,
      date_of_birth: { state: "provided", value: "1996-05-12" },
      national_id: { state: "provided", value: cccd12 },
      address: { state: "provided", value: "Vinh Phuc" },
      phone: { state: "provided", value: "0987654321" },
    };
    await client.query(
      `insert into public.direct_entries (
         entry_id, submission_id, candidate_id, created_by_user_id, project_id,
         first_work_date, employee_code, worker_details, recruiter_id, team_id,
         provider_type, labor_type, worker_id, factory_employee_code, version
       ) values (
         $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5,
         $6::date, $7, $8::jsonb, $9::uuid, $10::uuid,
         'hrp', $11, $12::uuid, $13, 1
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
        recHrpId,
        teamId,
        laborType,
        workerId,
        factoryCode,
      ],
    );
    if (bankAccountNumber || bankName) {
      await client.query(
        `insert into public.direct_entry_payments (
           entry_id, state, account_number, bank_id, bank_name, account_holder_name, version
         ) values ($1::uuid, 'provided', $2, $3, $4, $5, 1)`,
        [entryId, bankAccountNumber, bankId, bankName, fullName.toUpperCase()],
      );
    }
    await client.query(
      `update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = version + 1 where submission_id = $1::uuid`,
      [submissionId],
    );
    const reasonId = nextUuid();
    await client.query(
      `insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text)
       values ($1::uuid, $2::uuid, 'm424 seed status')`,
      [reasonId, ADMIN.uid],
    );
    if (initialStatus === "OFF") {
      await client.query(
        `insert into public.direct_entry_employment_status_events (
           entry_id, status, effective_date, leave_date, leave_reason_text,
           version, actor_user_id, reason_id, supersedes_event_id
         ) values ($1::uuid, 'ON', $2::date, null, null, 1, $3::uuid, $4::uuid, null)`,
        [entryId, firstWorkDate, ADMIN.uid, reasonId],
      );
      await client.query(
        `insert into public.direct_entry_employment_status_events (
           entry_id, status, effective_date, leave_date, leave_reason_text,
           version, actor_user_id, reason_id, supersedes_event_id
         ) values ($1::uuid, 'OFF', $2::date, $2::date, 'Resigned prior period', 2, $3::uuid, $4::uuid, null)`,
        [entryId, leaveDate, ADMIN.uid, reasonId],
      );
    } else {
      await client.query(
        `insert into public.direct_entry_employment_status_events (
           entry_id, status, effective_date, leave_date, leave_reason_text,
           version, actor_user_id, reason_id, supersedes_event_id
         ) values ($1::uuid, 'ON', $2::date, null, null, 1, $3::uuid, $4::uuid, null)`,
        [entryId, firstWorkDate, ADMIN.uid, reasonId],
      );
    }
    await client.query("commit");
    return { workerId, entryId, empCode, cccd12, cccdHash: sha256Hex(cccd12), fullName };
  }

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "wave4-pg18-"));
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
        "-o", `-h 127.0.0.1 -p ${port}${process.platform === "win32" ? "" : ` -k ${tempDir}`}`,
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
      create table auth.users (id uuid primary key);
      create table public.schema_migrations (
        version text primary key,
        checksum text not null,
        applied_at timestamptz not null default now()
      );
    `);

    const databaseUrl = `postgres://postgres@127.0.0.1:${port}/${TEST_DB}`;
    const applyRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl, projectRef: "wave4", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    assert.equal(applyRes.appliedCount, applyRes.totalCount, "All migrations including #424 apply cleanly");

    const { rows: depts } = await client.query(
      "select department_id, system_key from public.organization_departments where is_active = true",
    );
    const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
    const { rows: grps } = await client.query(
      "select group_id, code from public.authz_user_groups where active = true",
    );
    const grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));

    await seedInternalUser(ADMIN, "EMP-424-ADM", deptByKey.MANAGEMENT_BOD);
    await seedInternalUser(ACCT_A, "EMP-424-ACCT", deptByKey.ACCOUNTING);
    await seedInternalUser(PM_A, "EMP-424-PM", deptByKey.RECRUITMENT);
    await seedInternalUser(REC_USER, "EMP-424-REC", deptByKey.RECRUITMENT);
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values
         ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'm424 admin'),
         ($3::uuid, $4::uuid, 'ADMIN_ASSIGNMENT', 'm424 acct'),
         ($5::uuid, $6::uuid, 'ADMIN_ASSIGNMENT', 'm424 pm'),
         ($5::uuid, $7::uuid, 'ADMIN_ASSIGNMENT', 'm424 rec')`,
      [
        grpByCode.SYSTEM_ADMIN, ADMIN.uid,
        grpByCode.ACCOUNTING_OPERATIONS, ACCT_A.uid,
        grpByCode.RECRUITER_OPERATIONS, PM_A.uid, REC_USER.uid,
      ],
    );

    teamId = nextUuid();
    await client.query(
      "insert into public.teams (team_id, code, display_name, active, version) values ($1::uuid, 'm424_team', 'Đội 424', true, 1)",
      [teamId],
    );
    await client.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Jahwa Vina', true, 1), ($2, 'Shinsung Vina', true, 1)`,
      [PRJ_A, PRJ_B],
    );
    await client.query(
      `insert into public.direct_entry_project_team_scopes (project_id, team_id, valid_from, is_current, version, granted_by_user_id)
       values ($1, $3::uuid, '2025-01-01', true, 1, $4::uuid), ($2, $3::uuid, '2025-01-01', true, 1, $4::uuid)`,
      [PRJ_A, PRJ_B, teamId, ADMIN.uid],
    );

    // Seed Project Accountant & Project Manager scopes for PRJ_A only
    const { rows: [{ today_vn: todayVn }] } = await client.query(
      "select public.direct_entry_authorization_date()::text as today_vn",
    );
    await svcRpc(
      client,
      "vendor_finance_assign_project_accountant_admin",
      "$1::uuid, $2::uuid, $3, $4::uuid, 0, $5::date, 'Seed PA 424', $6::uuid, $7",
      [ADMIN.sub, ADMIN.uid, PRJ_A, ACCT_A.uid, todayVn, nextUuid(), sha256Hex("m424-pa")],
    );

    const pmRecId = nextUuid();
    await client.query(
      `insert into public.recruiters (recruiter_id, display_name, personnel_code, active, version)
       values ($1::uuid, $2, 'PM424', true, 1)`,
      [pmRecId, PM_A.name],
    );
    await client.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', '2025-01-01', true)`,
      [pmRecId],
    );
    await client.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, '2025-01-01', true)`,
      [pmRecId, teamId],
    );
    await client.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, is_current, valid_from)
       values ($1::uuid, $2::uuid, true, true, '2025-01-01')`,
      [PM_A.uid, pmRecId],
    );
    await client.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ($1, $2::uuid, '2025-01-01', true)`,
      [PRJ_A, pmRecId],
    );

    recHrpId = nextUuid();
    await client.query(
      `insert into public.recruiters (recruiter_id, display_name, personnel_code, active, version)
       values ($1::uuid, 'NVTD 424', 'REC424', true, 1)`,
      [recHrpId],
    );
    await client.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', '2025-01-01', true)`,
      [recHrpId],
    );
    await client.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, '2025-01-01', true)`,
      [recHrpId, teamId],
    );
    await client.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, is_current, valid_from)
       values ($1::uuid, $2::uuid, true, true, '2025-01-01')`,
      [REC_USER.uid, recHrpId],
    );

    // Seed catalog banks for resolution checks
    await client.query(
      `insert into public.direct_entry_banks (bank_id, display_name, active)
       values ('VCB', 'Vietcombank', true), ('TCB', 'Techcombank', true), ('MB', 'MBBank', true)
       on conflict (bank_id) do nothing`,
    );

    // Create recon period & project pay periods (Dec 2026: 2026-12-01..2026-12-31)
    const pRes = await svcRpc(
      client,
      "workday_payroll_upsert_period_v1",
      "$1, $2::uuid, null, $3, $4, $5::date, $6::date, 'OPEN'",
      [ADMIN.sub, ADMIN.uid, "2026-12", "Tháng 12/2026", "2026-12-01", "2026-12-31"],
    );
    reconPeriodId = pRes?.period?.period_id ?? pRes?.period_id;

    const ppARes = await svcRpc(
      client,
      "workday_payroll_upsert_project_pay_period_v1",
      "$1, $2::uuid, $3, 'TEMPORARY', '2026-12', $4::date, $5::date, 'OPEN', true, null",
      [ADMIN.sub, ADMIN.uid, PRJ_A, "2026-12-01", "2026-12-31"],
    );
    ppAId = ppARes?.period?.project_pay_period_id ?? ppARes?.project_pay_period_id;

    const ppBRes = await svcRpc(
      client,
      "workday_payroll_upsert_project_pay_period_v1",
      "$1, $2::uuid, $3, 'TEMPORARY', '2026-12', $4::date, $5::date, 'OPEN', true, null",
      [ADMIN.sub, ADMIN.uid, PRJ_B, "2026-12-01", "2026-12-31"],
    );
    ppBId = ppBRes?.period?.project_pay_period_id ?? ppBRes?.project_pay_period_id;

    // Seed workers
    wAutoFill = await seedWorkerEntry({
      projectId: PRJ_A,
      fullName: "Trần Văn An",
      workerCode: "NLD-4240001",
      cccd12: "026200000001",
      empCode: "hrp-2026-424001",
      firstWorkDate: "2026-09-01",
    });
    wCodeChange = await seedWorkerEntry({
      projectId: PRJ_A,
      fullName: "Lê Thị Bình",
      workerCode: "NLD-4240002",
      cccd12: "026200000002",
      empCode: "hrp-2026-424002",
      firstWorkDate: "2026-09-01",
      factoryCode: "W22600001",
      bankAccountNumber: "0123456789",
      bankId: "VCB",
      bankName: "Vietcombank",
    });
    wLeftInBcc = await seedWorkerEntry({
      projectId: PRJ_A,
      fullName: "Phạm Văn Cường",
      workerCode: "NLD-4240003",
      cccd12: "026200000003",
      empCode: "hrp-2026-424003",
      firstWorkDate: "2026-09-01",
      initialStatus: "ON",
    });
    wOffWorked = await seedWorkerEntry({
      projectId: PRJ_A,
      fullName: "Hoàng Thị Dung",
      workerCode: "NLD-4240004",
      cccd12: "026200000004",
      empCode: "hrp-2026-424004",
      firstWorkDate: "2026-08-01",
      initialStatus: "OFF",
      leaveDate: "2026-11-15",
    });
    wGhostOn = await seedWorkerEntry({
      projectId: PRJ_A,
      fullName: "Đỗ Văn Em",
      workerCode: "NLD-4240005",
      cccd12: "026200000005",
      empCode: "hrp-2026-424005",
      firstWorkDate: "2026-10-10",
      initialStatus: "ON",
      laborType: "PERMANENT",
    });
    await seedWorkerEntry({
      projectId: PRJ_A,
      fullName: "Nguyễn Trùng Tên",
      workerCode: "NLD-4240006",
      cccd12: "026200000006",
      empCode: "hrp-2026-424006",
      firstWorkDate: "2026-09-10",
    });
    await seedWorkerEntry({
      projectId: PRJ_A,
      fullName: "Nguyễn Trùng Tên",
      workerCode: "NLD-4240007",
      cccd12: "026200000007",
      empCode: "hrp-2026-424007",
      firstWorkDate: "2026-09-12",
    });
    wOtherProj = await seedWorkerEntry({
      projectId: PRJ_B,
      fullName: "Vũ Khác Dự Án",
      workerCode: "NLD-4240008",
      cccd12: "026200000008",
      empCode: "hrp-2026-424008",
      firstWorkDate: "2026-10-01",
      initialStatus: "ON",
    });
    // Transfer worker: OFF in Project A (keeps W22609999), new entry ON in Project B (starts NULL!)
    wTransferA = await seedWorkerEntry({
      projectId: PRJ_A,
      fullName: "Ngô Chuyển Dự Án",
      workerCode: "NLD-4240009",
      cccd12: "026200000009",
      empCode: "hrp-2026-424009",
      firstWorkDate: "2026-08-01",
      initialStatus: "OFF",
      leaveDate: "2026-11-20",
      factoryCode: "W22609999",
    });
    wTransferB = await seedWorkerEntry({
      projectId: PRJ_B,
      existingWorkerId: wTransferA.workerId,
      fullName: "Ngô Chuyển Dự Án",
      workerCode: "NLD-4240009",
      cccd12: "026200000009",
      empCode: "hrp-2026-424010",
      firstWorkDate: "2026-12-01",
      initialStatus: "ON",
      factoryCode: null,
    });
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

  it("1. Migration #424 hygiene, columns/constraints/indexes, RPC ACLs & S0-T1-C postconditions", async () => {
    const sqlText = await readFile(path.join(MIGRATION_DIR, BCC_RECONCILIATION_WAVE4_MIGRATION_NAME), "utf8");
    assert.equal(sqlText.includes("\r"), false, "strict LF (CR=0)");
    assert.equal(sqlText.includes("@"), false, "zero literal '@' characters");
    assert.equal(/\bsavepoint\b/i.test(sqlText), false, "zero SAVEPOINT");
    assert.equal(/\balter\s+default\s+privileges\b/i.test(sqlText), false, "zero ALTER DEFAULT PRIVILEGES");
    assert.equal(/\bdrop\s+.*\bcascade\b/i.test(sqlText), false, "zero DROP CASCADE");

    // Verify S0-T1-C postconditions across the full 424-migration schema
    const migNames = (await readFile(path.join(MIGRATION_DIR, S0_T1_C_MIGRATION_NAME), "utf8"));
    const allSql = (await import("node:fs/promises")).readdir(MIGRATION_DIR).then((xs) => xs.filter((x) => x.endsWith(".sql")).sort());
    const flags = buildS0T1CAppliedFlags(new Set(await allSql));
    assert.equal(flags.bccReconciliationWave4Applied, true);
    const post = await verifyS0T1CSecurityPostconditions(client, migNames, flags);
    assert.equal(post.ok, true, post.reason ?? "S0-T1-C postconditions must hold");

    // Verify new RPCs are service_role-only & internal helpers have 0 grants
    for (const sig of BCC_RECONCILIATION_WAVE4_RPC_SIGNATURES) {
      const { rows: [r] } = await client.query(
        `select p.prosecdef,
                pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
           from pg_catalog.pg_proc p where p.oid = $1::pg_catalog.regprocedure`,
        [sig],
      );
      assert.deepEqual(r, { prosecdef: true, pub_exec: false, anon_exec: false, auth_exec: false, svc_exec: true }, sig);
    }
    for (const sig of BCC_RECONCILIATION_WAVE4_INTERNAL_SIGNATURES) {
      const { rows: [r] } = await client.query(
        `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
           from pg_catalog.pg_proc p where p.oid = $1::pg_catalog.regprocedure`,
        [sig],
      );
      assert.deepEqual(r, { pub_exec: false, anon_exec: false, auth_exec: false, svc_exec: false }, sig);
    }

    // Verify transfer baseline: wTransferA keeps W22609999, wTransferB starts NULL
    const { rows: transferRows } = await client.query(
      "select entry_id, factory_employee_code from public.direct_entries where entry_id = any($1::uuid[])",
      [[wTransferA.entryId, wTransferB.entryId]],
    );
    const byId = Object.fromEntries(transferRows.map((r) => [r.entry_id, r.factory_employee_code]));
    assert.equal(byId[wTransferA.entryId], "W22609999");
    assert.equal(byId[wTransferB.entryId], null, "Transferred entry in Project B MUST start NULL");
  });

  it("2. Item 1: BCC matching priority, auto-backfill NULL-only, internal-code exclusion, history append & transfer isolation", async () => {
    const bccRows = [
      // Matched by CCCD -> NULL factory_employee_code auto-filled to W22603520
      {
        row_index: 1,
        worker_name_raw: "Trần Văn An",
        extracted_cccd_hash: wAutoFill.cccdHash,
        factory_worker_code_raw: "W22603520",
        total_hours: 180,
        total_workdays: 22,
      },
      // Matched by current factory_employee_code -> candidate overwrite to V22600001 (NOT auto-overwritten!)
      {
        row_index: 2,
        worker_name_raw: "Lê Thị Bình",
        factory_worker_code_raw: "W22600001",
        total_hours: 160,
        total_workdays: 20,
      },
      // Matched by employee_code, factory_worker_code_raw is BI internal code -> MUST NOT backfill hrp-xxx
      {
        row_index: 3,
        worker_name_raw: "Phạm Văn Cường",
        employee_code_raw: wLeftInBcc.empCode,
        factory_worker_code_raw: "hrp-2026-424003",
        leave_date: "2026-12-20",
        total_hours: 120,
        total_workdays: 15,
      },
      // BI OFF before period yet worked in BCC -> bucket 3
      {
        row_index: 4,
        worker_name_raw: "Hoàng Thị Dung",
        extracted_cccd_hash: wOffWorked.cccdHash,
        factory_worker_code_raw: "NLD-4240004",
        total_hours: 48,
        total_workdays: 6,
      },
      // Duplicate name in project with NO CCCD/code -> AMBIGUOUS + has_duplicate_name_in_project = true
      {
        row_index: 5,
        worker_name_raw: "Nguyễn Trùng Tên",
        factory_worker_code_raw: "W22688888",
        total_hours: 80,
        total_workdays: 10,
      },
      // Unmatched row matching worker in Project B (other_project_match!)
      {
        row_index: 6,
        worker_name_raw: "Vũ Khác Dự Án",
        extracted_cccd_hash: wOtherProj.cccdHash,
        factory_worker_code_raw: "V99900001",
        join_date: "2026-12-05",
        total_hours: 100,
        total_workdays: 12,
      },
      // Unmatched legacy row joined >30 days before period_start (is_legacy_pre_bi_hint = true)
      {
        row_index: 7,
        worker_name_raw: "Người Cũ Trước BI",
        factory_worker_code_raw: "OLD00123",
        join_date: "2026-06-01",
        total_hours: 170,
        total_workdays: 21,
      },
    ];

    const res = await svcRpc(
      client,
      "workday_payroll_create_bcc_batch_v2",
      "$1, $2::uuid, $3::uuid, $4::uuid, $5, null, $6, $7, $8, $9::bigint, 'xlsx', null, 'bcc_universal_v2', '{}'::jsonb, $10::jsonb",
      [
        ACCT_A.sub, ACCT_A.uid, reconPeriodId, ppAId, PRJ_A,
        "jahwa_dec_2026.xlsx", sha256Hex("jahwa-dec-2026"), "workday/m424/jahwa-dec.xlsx", 20480,
        JSON.stringify(bccRows),
      ],
    );
    bccBatchAId = res.batch.batch_id;
    assert.equal(res.matching_summary.auto_backfilled_factory_codes_count, 1, "Only wAutoFill NULL code auto-filled");

    const { rows: afterAuto } = await client.query(
      "select entry_id, factory_employee_code, factory_employee_code_history from public.direct_entries where entry_id = any($1::uuid[])",
      [[wAutoFill.entryId, wCodeChange.entryId, wLeftInBcc.entryId, wOffWorked.entryId]],
    );
    const mapAuto = Object.fromEntries(afterAuto.map((r) => [r.entry_id, r]));
    assert.equal(mapAuto[wAutoFill.entryId].factory_employee_code, "W22603520");
    assert.equal(mapAuto[wCodeChange.entryId].factory_employee_code, "W22600001");
    assert.equal(mapAuto[wLeftInBcc.entryId].factory_employee_code, null, "hrp- internal code rejected");
    assert.equal(mapAuto[wOffWorked.entryId].factory_employee_code, null, "NLD- internal code rejected");

    // Verify duplicate name row has has_duplicate_name_in_project = true & match_tier = AMBIGUOUS
    const { rows: [dupRow] } = await client.query(
      "select match_tier, has_duplicate_name_in_project, resolved_entry_id from public.payroll_import_rows where batch_id = $1::uuid and row_index = 5",
      [bccBatchAId],
    );
    assert.equal(dupRow.match_tier, "AMBIGUOUS");
    assert.equal(dupRow.has_duplicate_name_in_project, true);
    assert.equal(dupRow.resolved_entry_id, null);

    // When p_overwrite_existing = false, existing codes MUST NOT be overwritten (even with per-item overwrite: true or omitted)
    const backfillSkipped = await svcRpc(
      client,
      "workday_payroll_backfill_factory_codes_v1",
      "$1, $2::uuid, $3::uuid, $4::jsonb, false",
      [
        PM_A.sub, PM_A.uid, bccBatchAId,
        JSON.stringify([
          { entry_id: wCodeChange.entryId, factory_employee_code: "V22600001" },
          { entry_id: wCodeChange.entryId, factory_employee_code: "V22600001", overwrite: true },
          { entry_id: wLeftInBcc.entryId, factory_employee_code: "hrp-2026-999999" },
        ]),
      ],
    );
    assert.equal(backfillSkipped.overwritten_count, 0, "p_overwrite_existing = false must block overwrites");
    assert.equal(backfillSkipped.skipped_existing_count, 2);
    assert.equal(backfillSkipped.skipped_invalid_count, 1);

    // Same-entry code change with p_overwrite_existing = true appends old code W22600001 -> factory_employee_code_history
    const backfillRes = await svcRpc(
      client,
      "workday_payroll_backfill_factory_codes_v1",
      "$1, $2::uuid, $3::uuid, $4::jsonb, true",
      [
        PM_A.sub, PM_A.uid, bccBatchAId,
        JSON.stringify([
          { entry_id: wCodeChange.entryId, factory_employee_code: "V22600001" },
          { entry_id: wLeftInBcc.entryId, factory_employee_code: "hrp-2026-999999" },
        ]),
      ],
    );
    assert.equal(backfillRes.overwritten_count, 1);
    assert.equal(backfillRes.skipped_invalid_count, 1);

    const { rows: [changedEntry] } = await client.query(
      "select factory_employee_code, factory_employee_code_history, factory_employee_code_updated_at from public.direct_entries where entry_id = $1::uuid",
      [wCodeChange.entryId],
    );
    assert.equal(changedEntry.factory_employee_code, "V22600001");
    assert.deepEqual(changedEntry.factory_employee_code_history, ["W22600001"]);
    assert.ok(changedEntry.factory_employee_code_updated_at);

    // Re-import in Project A matching by HISTORICAL factory code W22600001!
    const histBatch = await svcRpc(
      client,
      "workday_payroll_create_bcc_batch_v2",
      "$1, $2::uuid, $3::uuid, $4::uuid, $5, null, $6, $7, $8, $9::bigint, 'xlsx', null, 'bcc_universal_v2', '{}'::jsonb, $10::jsonb",
      [
        ACCT_A.sub, ACCT_A.uid, reconPeriodId, ppAId, PRJ_A,
        "jahwa_hist_match.xlsx", sha256Hex("jahwa-hist"), "workday/m424/jahwa-hist.xlsx", 10240,
        JSON.stringify([{ row_index: 1, worker_name_raw: "Lê Thị Bình", factory_worker_code_raw: "W22600001", total_hours: 100 }]),
      ],
    );
    const { rows: [histRow] } = await client.query(
      "select resolved_entry_id, match_tier, match_score::numeric::float8 as score from public.payroll_import_rows where batch_id = $1::uuid and row_index = 1",
      [histBatch.batch.batch_id],
    );
    assert.equal(histRow.resolved_entry_id, wCodeChange.entryId, "Matches via factory_employee_code_history");
    assert.equal(histRow.match_tier, "AUTO_DETERMINISTIC");
    assert.equal(histRow.score, 98.5);

    // Project B BCC auto-fills wTransferB while wTransferA keeps W22609999 untouched!
    const prjBBatch = await svcRpc(
      client,
      "workday_payroll_create_bcc_batch_v2",
      "$1, $2::uuid, $3::uuid, $4::uuid, $5, null, $6, $7, $8, $9::bigint, 'xlsx', null, 'bcc_universal_v2', '{}'::jsonb, $10::jsonb",
      [
        ADMIN.sub, ADMIN.uid, reconPeriodId, ppBId, PRJ_B,
        "shinsung_dec_2026.xlsx", sha256Hex("shinsung-dec"), "workday/m424/shinsung-dec.xlsx", 10240,
        JSON.stringify([{
          row_index: 1,
          worker_name_raw: "Ngô Chuyển Dự Án",
          extracted_cccd_hash: wTransferB.cccdHash,
          factory_worker_code_raw: "V22600099",
          total_hours: 160,
        }]),
      ],
    );
    assert.equal(prjBBatch.matching_summary.auto_backfilled_factory_codes_count, 1);

    const { rows: tAfter } = await client.query(
      "select entry_id, factory_employee_code from public.direct_entries where entry_id = any($1::uuid[])",
      [[wTransferA.entryId, wTransferB.entryId]],
    );
    const tMap = Object.fromEntries(tAfter.map((r) => [r.entry_id, r.factory_employee_code]));
    assert.equal(tMap[wTransferA.entryId], "W22609999", "Old project entry code never overwritten");
    assert.equal(tMap[wTransferB.entryId], "V22600099", "New project entry auto-filled from Project B BCC");

    // Unified Ledger Frame v2 exposes factory_employee_code
    const ledger = await svcRpc(
      client,
      "workday_payroll_get_unified_ledger_frame_v2",
      "$1, $2::uuid, $3::uuid",
      [ACCT_A.sub, ACCT_A.uid, ppAId],
    );
    const rowCodeChange = ledger.rows.find((r) => r.worker_entry_id === wCodeChange.entryId);
    assert.ok(rowCodeChange);
    assert.equal(rowCodeChange.factory_employee_code, "V22600001");
    assert.deepEqual(rowCodeChange.factory_employee_code_history, ["W22600001"]);
  });

  it("3. Item 2: Reconciliation diff (all 5 buckets + authz) & idempotent apply_bcc_offboarding_v1", async () => {
    // Unauthorized recruiter blocked (42501)
    await assert.rejects(
      () => svcRpc(client, "workday_payroll_get_bcc_reconciliation_diff_v1", "$1, $2::uuid, $3::uuid", [REC_USER.sub, REC_USER.uid, bccBatchAId]),
      (err) => err.code === "42501",
    );

    // PM of Project A allowed
    const diff = await svcRpc(
      client,
      "workday_payroll_get_bcc_reconciliation_diff_v1",
      "$1, $2::uuid, $3::uuid",
      [PM_A.sub, PM_A.uid, bccBatchAId],
    );

    // Bucket 1: factory_code_candidates (wCodeChange now has V22600001 vs BCC W22600001)
    assert.ok(diff.factory_code_candidates.some((c) => c.entry_id === wCodeChange.entryId && c.change_kind === "OVERWRITE_CHANGED"));

    // Bucket 2: bcc_left_but_bi_still_on
    assert.equal(diff.bcc_left_but_bi_still_on.length, 1);
    assert.equal(diff.bcc_left_but_bi_still_on[0].entry_id, wLeftInBcc.entryId);
    assert.equal(diff.bcc_left_but_bi_still_on[0].bcc_leave_date, "2026-12-20");

    // Bucket 3: bi_off_before_period_but_worked
    assert.equal(diff.bi_off_before_period_but_worked.length, 1);
    assert.equal(diff.bi_off_before_period_but_worked[0].entry_id, wOffWorked.entryId);

    // Bucket 4: ghost_on_in_bi (includes wGhostOn tagged PERMANENT)
    const ghost = diff.ghost_on_in_bi.find((g) => g.entry_id === wGhostOn.entryId);
    assert.ok(ghost, "wGhostOn must appear in ghost_on_in_bi");
    assert.equal(ghost.labor_type, "PERMANENT");

    // Bucket 5: unmatched_bcc_rows (cross-project match & legacy pre-BI hint)
    const otherMatchRow = diff.unmatched_bcc_rows.find((u) => u.worker_name_raw === "Vũ Khác Dự Án");
    assert.ok(otherMatchRow?.other_project_match);
    assert.equal(otherMatchRow.other_project_match.project_id, PRJ_B);
    assert.equal(otherMatchRow.other_project_match.match_by, "CCCD");
    const legacyRow = diff.unmatched_bcc_rows.find((u) => u.worker_name_raw === "Người Cũ Trước BI");
    assert.equal(legacyRow?.is_legacy_pre_bi_hint, true);

    assert.ok(diff.summary.missing_bank_count >= 1);

    // Apply offboarding (includes 1 valid ON->OFF and 1 wrong-project entry that must be skipped)
    const off1 = await svcRpc(
      client,
      "workday_payroll_apply_bcc_offboarding_v1",
      "$1, $2::uuid, $3::uuid, $4::jsonb",
      [
        ACCT_A.sub, ACCT_A.uid, bccBatchAId,
        JSON.stringify([
          { entry_id: wLeftInBcc.entryId, leave_date: "2026-12-20" },
          { entry_id: wOtherProj.entryId, leave_date: "2026-12-20" },
        ]),
      ],
    );
    assert.equal(off1.applied_count, 1);
    assert.equal(off1.already_off_count, 0);
    assert.equal(off1.skipped_count, 1);

    // Idempotent second call -> already_off_count = 1, applied_count = 0
    const off2 = await svcRpc(
      client,
      "workday_payroll_apply_bcc_offboarding_v1",
      "$1, $2::uuid, $3::uuid, $4::jsonb",
      [
        ACCT_A.sub, ACCT_A.uid, bccBatchAId,
        JSON.stringify([{ entry_id: wLeftInBcc.entryId, leave_date: "2026-12-20" }]),
      ],
    );
    assert.equal(off2.applied_count, 0);
    assert.equal(off2.already_off_count, 1);

    const { rows: [ev] } = await client.query(
      "select status, effective_date::text, leave_date::text, leave_reason_text, version from public.direct_entry_employment_status_events where entry_id = $1::uuid order by version desc limit 1",
      [wLeftInBcc.entryId],
    );
    assert.equal(ev.status, "OFF");
    assert.equal(ev.effective_date, "2026-12-20");
    assert.equal(ev.leave_date, "2026-12-20");
    assert.equal(ev.version, 2);
    assert.ok(ev.leave_reason_text.length > 0);

    const { rows: [aud] } = await client.query(
      "select action, outcome from public.direct_entry_audit_events where action = 'workday_payroll_apply_bcc_offboarding' and resource_ref = $1",
      [wLeftInBcc.entryId],
    );
    assert.deepEqual(aud, { action: "workday_payroll_apply_bcc_offboarding", outcome: "APPLIED" });
  });

  it("4. Item 3: Bulk bank STK backfill preview & apply (aliases, conflict safety, ambiguous block, leading zeros, authz)", async () => {
    // PM-only must be rejected (42501) on bank backfill
    await assert.rejects(
      () => svcRpc(client, "workday_payroll_preview_bank_backfill_v1", "$1, $2::uuid, $3, '[]'::jsonb", [PM_A.sub, PM_A.uid, PRJ_A]),
      (err) => err.code === "42501",
    );

    const preview = await svcRpc(
      client,
      "workday_payroll_preview_bank_backfill_v1",
      "$1, $2::uuid, $3, $4::jsonb",
      [
        ACCT_A.sub, ACCT_A.uid, PRJ_A,
        JSON.stringify([
          // WILL_FILL with leading zero STK + VN full name alias -> TCB
          { row_index: 1, worker_name: "Trần Văn An", factory_code: "W22603520", account_number: "0969261911", bank_raw: "Ngân hàng TMCP Kỹ thương Việt Nam" },
          // ALREADY_MATCHES (wCodeChange already has VCB 0123456789)
          { row_index: 2, worker_name: "Lê Thị Bình", cccd_hash: wCodeChange.cccdHash, account_number: "0123456789", bank_raw: "Ngân hàng TMCP Ngoại thương Việt Nam" },
          // CONFLICT_EXISTING_BANK (wCodeChange has VCB 0123456789, input has MB 9999999999)
          { row_index: 3, worker_name: "Lê Thị Bình", cccd_hash: wCodeChange.cccdHash, account_number: "9999999999", bank_raw: "MB Bank" },
          // AMBIGUOUS_NAME (two active workers named Nguyễn Trùng Tên)
          { row_index: 4, worker_name: "Nguyễn Trùng Tên", account_number: "0888777666", bank_raw: "Agribank" },
          // UNMATCHED
          { row_index: 5, worker_name: "Không Tồn Tại", account_number: "0111222333", bank_raw: "Ngân hàng Lạ ABC" },
          // WILL_FILL with unknown bank -> bank_id = NULL, bank_name kept raw
          { row_index: 6, worker_name: "Đỗ Văn Em", employee_code: wGhostOn.empCode, account_number: "0001122334", bank_raw: "Ngân hàng Địa Phương XYZ" },
          // Alias sanity checks
          { row_index: 7, worker_name: "Hoàng Thị Dung", cccd_hash: wOffWorked.cccdHash, account_number: "0555666777", bank_raw: "Ngân hàng TMCP Thịnh Vượng và Phát Triển" },
        ]),
      ],
    );

    assert.equal(preview.summary.will_fill_count, 3);
    assert.equal(preview.summary.already_matches_count, 1);
    assert.equal(preview.summary.conflict_existing_bank_count, 1);
    assert.equal(preview.summary.ambiguous_name_count, 1);
    assert.equal(preview.summary.unmatched_count, 1);

    const r1 = preview.rows[0];
    assert.equal(r1.classification, "WILL_FILL");
    assert.equal(r1.resolved_bank_id, "TCB");
    assert.equal(r1.account_number, "0969261911");

    const r3 = preview.rows[2];
    assert.equal(r3.classification, "CONFLICT_EXISTING_BANK");
    assert.equal(r3.resolved_bank_id, "MB");
    assert.equal(r3.existing_account_masked, "******6789", "Masked last-4 only");

    assert.equal(preview.rows[3].classification, "AMBIGUOUS_NAME");
    assert.equal(preview.rows[3].entry_id, null);
    assert.equal(preview.rows[4].classification, "UNMATCHED");
    assert.equal(preview.rows[4].resolved_bank_id, null);
    assert.equal(preview.rows[4].resolved_bank_name, "Ngân hàng Lạ ABC");
    assert.equal(preview.rows[5].resolved_bank_id, null);
    assert.equal(preview.rows[5].resolved_bank_name, "Ngân hàng Địa Phương XYZ");
    assert.equal(preview.rows[6].resolved_bank_id, "PGB", "PGBank full name resolves to PGB, not VPB");

    // Verify all core VN aliases in SQL helper via apply on non-conflicting + conflict safety check
    const applySafe = await svcRpc(
      client,
      "workday_payroll_apply_bank_backfill_v1",
      "$1, $2::uuid, $3, $4::jsonb, false",
      [
        ACCT_A.sub, ACCT_A.uid, PRJ_A,
        JSON.stringify([
          { entry_id: wAutoFill.entryId, account_number: "0969261911", bank_raw: "Ngân hàng TMCP Kỹ thương Việt Nam" },
          { entry_id: wGhostOn.entryId, account_number: "0001122334", bank_raw: "Ngân hàng Địa Phương XYZ" },
          { entry_id: wCodeChange.entryId, account_number: "9999999999", bank_raw: "MB Bank", overwrite: true },
          { entry_id: wOtherProj.entryId, account_number: "0777888999", bank_raw: "VPBank" },
        ]),
      ],
    );
    assert.equal(applySafe.filled_count, 2);
    assert.equal(applySafe.overwritten_count, 0);
    assert.equal(applySafe.skipped_conflict_count, 1, "Conflict skipped when p_allow_overwrite = false");
    assert.equal(applySafe.skipped_invalid_count, 1, "Cross-project entry rejected");

    const { rows: payCheck } = await client.query(
      "select entry_id, state, account_number, bank_id, bank_name from public.direct_entry_payments where entry_id = any($1::uuid[])",
      [[wAutoFill.entryId, wGhostOn.entryId, wCodeChange.entryId]],
    );
    const pm = Object.fromEntries(payCheck.map((r) => [r.entry_id, r]));
    assert.equal(pm[wAutoFill.entryId].account_number, "0969261911");
    assert.equal(pm[wAutoFill.entryId].bank_id, "TCB");
    assert.equal(pm[wGhostOn.entryId].account_number, "0001122334");
    assert.equal(pm[wGhostOn.entryId].bank_id, null);
    assert.equal(pm[wGhostOn.entryId].bank_name, "Ngân hàng Địa Phương XYZ");
    assert.equal(pm[wCodeChange.entryId].account_number, "0123456789", "Existing STK untouched");

    // Explicit overwrite allowed ONLY when BOTH p_allow_overwrite = true AND item.overwrite = true
    const applyOverwrite = await svcRpc(
      client,
      "workday_payroll_apply_bank_backfill_v1",
      "$1, $2::uuid, $3, $4::jsonb, true",
      [
        ACCT_A.sub, ACCT_A.uid, PRJ_A,
        JSON.stringify([
          { entry_id: wCodeChange.entryId, account_number: "9999999999", bank_raw: "MB Bank", overwrite: true },
        ]),
      ],
    );
    assert.equal(applyOverwrite.overwritten_count, 1);

    const { rows: [overwritten] } = await client.query(
      "select account_number, bank_id, version from public.direct_entry_payments where entry_id = $1::uuid",
      [wCodeChange.entryId],
    );
    assert.equal(overwritten.account_number, "9999999999");
    assert.equal(overwritten.bank_id, "MB");
    assert.equal(overwritten.version, 2);

    // Quick matrix check of all requested VN bank aliases
    const aliasExpectations = [
      ["TMCP Công thương Việt Nam", "ICB"],
      ["Nông nghiệp và Phát triển Nông thôn", "VBA"],
      ["Đầu tư và Phát triển Việt Nam", "BIDV"],
      ["Việt Nam Thịnh Vượng", "VPB"],
      ["TMCP Tiên Phong", "TPB"],
      ["TMCP Lộc Phát", "LPB"],
      ["Bưu điện Liên Việt", "LPB"],
      ["TMCP Hàng Hải", "MSB"],
      ["TMCP Sài Gòn - Hà Nội", "SHB"],
      ["Ngân hàng TNHH MTV Shinhan Việt Nam", "SHBVN"],
    ];
    const aliasRes = await svcRpc(
      client,
      "workday_payroll_preview_bank_backfill_v1",
      "$1, $2::uuid, $3, $4::jsonb",
      [
        ACCT_A.sub, ACCT_A.uid, PRJ_A,
        JSON.stringify(
          aliasExpectations.map(([bankRaw], i) => ({
            row_index: i + 1,
            worker_name: "Test Alias",
            account_number: `010000000${i}`,
            bank_raw: bankRaw,
          })),
        ),
      ],
    );
    for (let i = 0; i < aliasExpectations.length; i++) {
      assert.equal(
        aliasRes.rows[i].resolved_bank_id,
        aliasExpectations[i][1],
        `Alias "${aliasExpectations[i][0]}" must resolve to ${aliasExpectations[i][1]}`,
      );
    }
  });
});
