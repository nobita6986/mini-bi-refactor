/**
 * Unified Payroll Wave 1 (PR 1 / Migration #421) — Real PostgreSQL 18 Acceptance Suite.
 *
 * Pure ESM (`node --test`). Verifies:
 *   1. Migration #421 hygiene (strict LF, 0 '@', 0 SAVEPOINT, 0 ALTER DEFAULT PRIVILEGES,
 *      0 DROP CASCADE), 3 new Group B tables (FORCE RLS, 0 client policies, 0 grants),
 *      9 service_role-only RPCs, 6 internal helpers with 0 grants, and S0-T1-C postconditions.
 *   2. Extended direct_entry_projects (+9 pay-cycle config columns): backward-compat for
 *      project_hub_update_payroll_schedule_v1, RBAC/OCC/idempotency/weekday validation for
 *      project_hub_update_pay_cycle_config_v1, snapshot & project_hub_get_project_detail_v1.
 *   3. project_pay_periods & project_pay_subperiods: auto-date computation (TEMPORARY calendar
 *      month vs PERMANENT anchor day 26), auto-generation of Weeks 1..5 bounded in parent,
 *      DB triggers rejecting out-of-bounds subperiods, overlapping dates, and parent shrinking,
 *      plus Project Accountant isolation.
 *   4. project_bcc_import_profiles: 4 archetypes, default switching per (project_id, labor_track),
 *      and PA isolation.
 *   5. 3-layer payroll_recruiter_aliases: relaxed target CHECK (recruiter_id/vendor without
 *      app_user_id), idempotent safe 1-to-1 seeding (Do Tuan Anh 1 != Do Tuan Anh 3; never
 *      auto-seeding ambiguous names like Hai HR1 / TRUONG HR1), Top-3 suggestions with project
 *      history, and upsert_recruiter_alias_v2 + v1 backward-compat.
 *   6. workday_payroll_create_bcc_batch_v2: matching priority (primary CCCD -> borrowed CCCD
 *      -> employee_code -> worker_code -> normalized name + join_date), canonical shift hour
 *      buckets + daily_breakdown_json, BI recruiter as Source of Truth #1 + recruiter_mismatch,
 *      zero extracted_cccd_hash leakage in list_rows_v1, rematch refresh, and cross-project block.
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
  UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_INTERNAL_SIGNATURES,
  UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_MIGRATION_NAME,
  UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_RPC_SIGNATURES,
  verifyS0T1CSecurityPostconditions,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const TEST_DB = "unified_payroll_wave1_421_test";

let seq = 1;
function nextUuid() {
  return `e4210000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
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

describe("Wave 1 — Unified Project Pay Cycles, BCC Profiles & Recruiter Aliases (Migration #421, PG18)", () => {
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

  const ADMIN = { sub: nextUuid(), uid: nextUuid(), name: "System Admin 421" };
  const FIN_REV = { sub: nextUuid(), uid: nextUuid(), name: "Finance Reviewer 421" };
  const ACCT_A = { sub: nextUuid(), uid: nextUuid(), name: "Project Accountant A" };
  const ACCT_B = { sub: nextUuid(), uid: nextUuid(), name: "Project Accountant B" };
  const QLDA_A = { sub: nextUuid(), uid: nextUuid(), name: "QLDA Project A" };
  const REC_A = { sub: nextUuid(), uid: nextUuid(), name: "Recruiter A" };
  const ANH1_USER = { sub: nextUuid(), uid: nextUuid(), name: "Đỗ Tuấn Anh 1" };
  const ANH3_USER = { sub: nextUuid(), uid: nextUuid(), name: "Đỗ Tuấn Anh 3" };

  const PRJ_A = "m421_jahwa";
  const PRJ_B = "m421_shinsung";
  const VENDOR_ALPHA = "vendor_alpha_421";

  let teamId;
  let qldaRecId;
  let recAnh1Id;
  let recAnh3Id;
  let recThuyId;
  let recLongId;
  let recNamId;
  let recToanId;
  let recNoAppUserId;
  let recVendorAlphaId;
  let recHai1Id;
  let recHai2Id;
  let recTruong1Id;
  let recTruong2Id;

  let wPrimary;
  let wBorrowed;
  let wEmpCode;
  let wWorkerCode;
  let wDup1;
  let wDup2;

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
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'm421 seed')`,
      [u.uid, personId],
    );
    await client.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'm421 seed')`,
      [personId, deptId],
    );
  }

  async function seedRecruiter({
    displayName,
    personnelCode = null,
    appUserId = null,
    providerType = "hrp",
    vendorId = null,
  }) {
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
    cccd12 = null,
    projectId,
    empCode,
    recruiterId,
    providerType = "hrp",
    vendorId = null,
    firstWorkDate = "2026-11-01",
    borrowedHolderName = null,
    borrowedHolderCccd = null,
  }) {
    const workerId = nextUuid();
    const candidateId = nextUuid();
    const submissionId = nextUuid();
    const entryId = nextUuid();
    const isBorrowed = Boolean(borrowedHolderCccd);
    const borrowedHash = borrowedHolderCccd ? sha256Hex(borrowedHolderCccd) : null;

    await client.query("begin");
    await client.query(`insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)`, [candidateId]);
    await client.query(
      `insert into public.worker_profiles (
         worker_id, worker_code, identity_status, national_id_normalized, national_id_kind,
         display_name, display_name_norm, profile_candidate_id, version
       ) values (
         $1::uuid, $2, $3, $4, $5, $6, public.worker_identity_normalize_name($6), $7::uuid, 1
       )`,
      [
        workerId,
        workerCode,
        cccd12 ? "VERIFIED" : "LEGACY_UNVERIFIED",
        cccd12,
        cccd12 ? "CCCD_12" : null,
        fullName,
        candidateId,
      ],
    );
    await client.query(
      `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, version)
       values ($1::uuid, $2::uuid, 'DRAFT', 1)`,
      [submissionId, ADMIN.uid],
    );
    const details = {
      display_name: fullName,
      date_of_birth: { state: "provided", value: "1997-04-12" },
      national_id: cccd12 ? { state: "provided", value: cccd12 } : { state: "unknown" },
      address: { state: "provided", value: "Vinh Phuc" },
      phone: { state: "provided", value: "0988123456" },
    };
    const { rows: [{ vendor_team_id: vendorTeamId }] } = await client.query(
      `select public.direct_entry_system_vendor_team_id() as vendor_team_id`,
    );
    const effectiveTeamId = providerType === "vendor" ? vendorTeamId : teamId;
    await client.query(
      `insert into public.direct_entries (
         entry_id, submission_id, candidate_id, created_by_user_id, project_id,
         first_work_date, employee_code, worker_details, recruiter_id, team_id,
         provider_type, vendor_id, labor_type, worker_id,
         is_borrowed_id, borrowed_holder_full_name, borrowed_holder_cccd_normalized, borrowed_holder_cccd_hash,
         version
       ) values (
         $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5,
         $6::date, $7, $8::jsonb, $9::uuid, $10::uuid,
         $11, $12, 'TEMPORARY', $13::uuid,
         $14, $15, $16, $17,
         1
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
        isBorrowed,
        borrowedHolderName,
        borrowedHolderCccd,
        borrowedHash,
      ],
    );
    await client.query(
      `update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = version + 1 where submission_id = $1::uuid`,
      [submissionId],
    );
    await client.query("commit");

    return {
      workerId,
      entryId,
      workerCode,
      empCode,
      fullName,
      cccd12,
      cccdHash: cccd12 ? sha256Hex(cccd12) : null,
      borrowedHolderCccd,
      borrowedHash,
      recruiterId,
    };
  }

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "m421-pg18-"));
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
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "m421" }),
      createClient: (u) => new Client({ connectionString: u }),
      log: () => {},
    });
    assert.ok(res.appliedCount >= 421, `Expected >= 421 migrations, got ${res.appliedCount}`);

    const { rows: depts } = await client.query(
      `select department_id, system_key from public.organization_departments where is_active = true`,
    );
    const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));

    await seedInternalUser(ADMIN, "M421-ADM", deptByKey.MANAGEMENT_BOD);
    await seedInternalUser(FIN_REV, "M421-FIN", deptByKey.ACCOUNTING);
    await seedInternalUser(ACCT_A, "M421-ACA", deptByKey.ACCOUNTING);
    await seedInternalUser(ACCT_B, "M421-ACB", deptByKey.ACCOUNTING);
    await seedInternalUser(QLDA_A, "M421-PM", deptByKey.RECRUITMENT);
    await seedInternalUser(REC_A, "M421-REC", deptByKey.RECRUITMENT);
    await seedInternalUser(ANH1_USER, "M421-ANH1", deptByKey.RECRUITMENT);
    await seedInternalUser(ANH3_USER, "M421-ANH3", deptByKey.RECRUITMENT);

    const { rows: [sysGrp] } = await client.query(
      `select group_id from public.authz_user_groups where code = 'SYSTEM_ADMIN'`,
    );
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'm421 admin')`,
      [sysGrp.group_id, ADMIN.uid],
    );

    const finGrpId = nextUuid();
    await client.query(
      `insert into public.authz_user_groups (group_id, code, name, description, department_id, is_system_admin, active)
       values ($1::uuid, 'M421_FIN_REV', 'M421 Finance Reviewer', 'Finance Reviewer', $2::uuid, false, true)`,
      [finGrpId, deptByKey.ACCOUNTING],
    );
    await client.query(
      `insert into public.authz_user_group_module_roles (group_id, module_code, role_code, reason)
       values ($1::uuid, 'approvals', 'APPROVAL_FINANCE_REVIEWER', 'm421 fin rev')`,
      [finGrpId],
    );
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'm421 fin rev')`,
      [finGrpId, FIN_REV.uid],
    );

    const { rows: [acctGrp] } = await client.query(
      `select group_id from public.authz_user_groups where code = 'ACCOUNTING_OPERATIONS'`,
    );
    for (const u of [ACCT_A, ACCT_B]) {
      await client.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
         values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'm421 pa')`,
        [acctGrp.group_id, u.uid],
      );
    }

    teamId = nextUuid();
    await client.query(
      `insert into public.teams (team_id, code, display_name, active, version)
       values ($1::uuid, 'M421_TEAM', 'M421 Team', true, 1)`,
      [teamId],
    );

    await client.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, lifecycle_status, version)
       values ($1, 'Jahwa Vina 421', true, 'ACTIVE', 1), ($2, 'Shinsung 421', true, 'ACTIVE', 1)`,
      [PRJ_A, PRJ_B],
    );

    await client.query(
      `insert into public.direct_entry_project_team_scopes (project_id, team_id, valid_from, is_current, version, granted_by_user_id)
       values ($1, $3::uuid, '2025-01-01', true, 1, $4::uuid), ($2, $3::uuid, '2025-01-01', true, 1, $4::uuid)`,
      [PRJ_A, PRJ_B, teamId, ADMIN.uid],
    );

    // Assign ACCT_A -> PRJ_A, ACCT_B -> PRJ_B
    const { rows: [{ today_vn: todayVn }] } = await client.query(
      `select public.direct_entry_authorization_date()::text as today_vn`,
    );
    await svcRpc(
      client,
      "vendor_finance_assign_project_accountant_admin",
      "$1::uuid, $2::uuid, $3, $4::uuid, 0, $5::date, 'Seed PA A', $6::uuid, $7",
      [ADMIN.sub, ADMIN.uid, PRJ_A, ACCT_A.uid, todayVn, nextUuid(), sha256Hex("m421-pa-a")],
    );
    await svcRpc(
      client,
      "vendor_finance_assign_project_accountant_admin",
      "$1::uuid, $2::uuid, $3, $4::uuid, 0, $5::date, 'Seed PA B', $6::uuid, $7",
      [ADMIN.sub, ADMIN.uid, PRJ_B, ACCT_B.uid, todayVn, nextUuid(), sha256Hex("m421-pa-b")],
    );

    // Seed Vendor
    await client.query(
      `insert into public.vendors (vendor_id, display_name, active, version)
       values ($1, 'Vendor Cung Ứng Alpha', true, 1)`,
      [VENDOR_ALPHA],
    );

    // Seed Recruiters: QLDA, REC_A, 6 curated exact prod names, HRP without app_user_id, Vendor, and duplicate first-names
    qldaRecId = await seedRecruiter({ displayName: QLDA_A.name, appUserId: QLDA_A.uid });
    await seedRecruiter({ displayName: REC_A.name, appUserId: REC_A.uid });
    recAnh1Id = await seedRecruiter({ displayName: "Đỗ Tuấn Anh 1", personnelCode: "anh1dt.td", appUserId: ANH1_USER.uid });
    recAnh3Id = await seedRecruiter({ displayName: "Đỗ Tuấn Anh 3", personnelCode: "anh3dt.td", appUserId: ANH3_USER.uid });
    recThuyId = await seedRecruiter({ displayName: "Nguyễn Thị Bích Thủy", personnelCode: "thuynb.td" });
    recLongId = await seedRecruiter({ displayName: "Ma Văn Long", personnelCode: "longmv.td" });
    recNamId = await seedRecruiter({ displayName: "Trần Văn Nam", personnelCode: "namtv.td" });
    recToanId = await seedRecruiter({ displayName: "Nguyễn Văn Toàn", personnelCode: "toannv.td" });
    recNoAppUserId = await seedRecruiter({ displayName: "Lê Hồng Không Account", personnelCode: "honglh.td" });
    recVendorAlphaId = await seedRecruiter({
      displayName: "Vendor Alpha Recruiter",
      providerType: "vendor",
      vendorId: VENDOR_ALPHA,
    });
    // Ambiguous duplicate first-names (MUST NEVER be auto-seeded for Hai HR1 / TRUONG HR1/2)
    recHai1Id = await seedRecruiter({ displayName: "Nguyễn Văn Hải", personnelCode: "hainv.td" });
    recHai2Id = await seedRecruiter({ displayName: "Trần Quang Hải", personnelCode: "haitq.td" });
    recTruong1Id = await seedRecruiter({ displayName: "Lê Văn Trường", personnelCode: "truonglv.td" });
    recTruong2Id = await seedRecruiter({ displayName: "Phạm Xuân Trường", personnelCode: "truongpx.td" });

    // Assign QLDA_A to PRJ_A
    await client.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ($1, $2::uuid, '2025-01-01', true)`,
      [PRJ_A, qldaRecId],
    );

    // Seed workers in PRJ_A for matching tests
    wPrimary = await seedWorkerEntry({
      fullName: "Nguyễn Văn Chính Chủ",
      workerCode: "NLD-0004211",
      cccd12: "001097004211",
      projectId: PRJ_A,
      empCode: "hrp-2026-421001",
      recruiterId: recAnh1Id,
      firstWorkDate: "2026-11-01",
    });
    wBorrowed = await seedWorkerEntry({
      fullName: "Trần Thị Mượn Hồ Sơ",
      workerCode: "NLD-0004212",
      cccd12: null,
      projectId: PRJ_A,
      empCode: "hrp-2026-421002",
      recruiterId: recHai1Id,
      firstWorkDate: "2026-11-02",
      borrowedHolderName: "Lê Văn Cho Mượn",
      borrowedHolderCccd: "001097009999",
    });
    wEmpCode = await seedWorkerEntry({
      fullName: "Hoàng Văn Mã Nhân Viên",
      workerCode: "NLD-0004213",
      cccd12: "001097004213",
      projectId: PRJ_A,
      empCode: "hrp-2026-421003",
      recruiterId: recVendorAlphaId,
      providerType: "vendor",
      vendorId: VENDOR_ALPHA,
      firstWorkDate: "2026-11-03",
    });
    wWorkerCode = await seedWorkerEntry({
      fullName: "Vũ Thị Mã NLĐ",
      workerCode: "NLD-0004214",
      cccd12: "001097004214",
      projectId: PRJ_A,
      empCode: "hrp-2026-421004",
      recruiterId: recThuyId,
      firstWorkDate: "2026-11-04",
    });
    wDup1 = await seedWorkerEntry({
      fullName: "Phạm Minh Đức",
      workerCode: "NLD-0004215",
      cccd12: "001097004215",
      projectId: PRJ_A,
      empCode: "hrp-2026-421005",
      recruiterId: recHai1Id,
      firstWorkDate: "2026-11-05",
    });
    wDup2 = await seedWorkerEntry({
      fullName: "Phạm Minh Đức",
      workerCode: "NLD-0004216",
      cccd12: "001097004216",
      projectId: PRJ_A,
      empCode: "hrp-2026-421006",
      recruiterId: recHai2Id,
      firstWorkDate: "2026-11-10",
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

  it("1. verifies Migration #421 hygiene, Group B FORCE RLS, 0 client policies/grants, 9 RPCs, 6 internal helpers & S0-T1-C", async () => {
    const sqlText = await readFile(
      path.join(MIGRATION_DIR, UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_MIGRATION_NAME),
      "utf8",
    );
    assert.equal(sqlText.includes("\r"), false, "strict LF: zero CR bytes");
    assert.equal(sqlText.includes("@"), false, "zero literal '@' in migration #421");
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
          and c.relname in ('project_pay_periods', 'project_pay_subperiods', 'project_bcc_import_profiles')
        order by c.relname`,
    );
    assert.equal(tbls.length, 3);
    for (const t of tbls) {
      assert.equal(t.relrowsecurity, true, `${t.relname} RLS`);
      assert.equal(t.relforcerowsecurity, true, `${t.relname} FORCE RLS`);
      assert.equal(t.pol_cnt, 0, `${t.relname} 0 client policies`);
      assert.equal(t.pub_s, false);
      assert.equal(t.anon_s, false);
      assert.equal(t.auth_s, false);
      assert.equal(t.svc_s, false);
    }

    for (const sig of UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_RPC_SIGNATURES) {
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

    for (const sig of UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_INTERNAL_SIGNATURES) {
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
    assert.equal(flags.unifiedProjectPayCyclesBccAliasesApplied, true);
    const post = await verifyS0T1CSecurityPostconditions(client, s0Sql, flags);
    assert.equal(post.ok, true, post.reason);
  });

  it("2. extends direct_entry_projects (+9 cycle columns) while preserving schedule v1 & RBAC", async () => {
    // Legacy project_hub_update_payroll_schedule_v1 still works seamlessly
    const legacyRes = await svcRpc(
      client,
      "project_hub_update_payroll_schedule_v1",
      "$1::uuid, $2::uuid, $3, 1, 30::smallint, 3::smallint, 5::smallint, 1::smallint, 10::smallint, 1::smallint, 'Legacy schedule update', $4",
      [ACCT_A.sub, ACCT_A.uid, PRJ_A, nextUuid()],
    );
    assert.equal(legacyRes.version, 2);
    assert.equal(legacyRes.workday_cutoff_day, 30);

    // Unauthorized roles rejected with 42501 on project_hub_update_pay_cycle_config_v1
    for (const denied of [QLDA_A, REC_A, ACCT_B]) {
      await assert.rejects(
        svcRpc(
          client,
          "project_hub_update_pay_cycle_config_v1",
          "$1::uuid, $2::uuid, $3, 2, 'CALENDAR_MONTH', 1::smallint, 'CUSTOM_ANCHOR_DAY', 26::smallint, 90::smallint, true, 3::smallint, array[2,4,6]::smallint[], array[3,5]::smallint[], 'Denied attempt', $4",
          [denied.sub, denied.uid, PRJ_A, nextUuid()],
        ),
        (err) => err?.code === "42501" && /PROJECT_PAYROLL_SCHEDULE_DENIED/.test(err.message),
      );
    }

    // Invalid weekday rejected
    await assert.rejects(
      svcRpc(
        client,
        "project_hub_update_pay_cycle_config_v1",
        "$1::uuid, $2::uuid, $3, 2, 'CALENDAR_MONTH', 1::smallint, 'CUSTOM_ANCHOR_DAY', 26::smallint, 90::smallint, true, 3::smallint, array[0,8]::smallint[], null::smallint[], 'Bad weekdays', $4",
        [ACCT_A.sub, ACCT_A.uid, PRJ_A, nextUuid()],
      ),
      (err) => err?.code === "22023" && /PROJECT_PAY_CYCLE_CONFIG_INVALID/.test(err.message),
    );

    // Assigned Project Accountant ACCT_A updates PRJ_A cycle config (deduplicates/sorts weekdays)
    const idem = nextUuid();
    const upd = await svcRpc(
      client,
      "project_hub_update_pay_cycle_config_v1",
      "$1::uuid, $2::uuid, $3, 2, 'CALENDAR_MONTH', 1::smallint, 'CUSTOM_ANCHOR_DAY', 26::smallint, 180::smallint, true, 4::smallint, array[6,2,4,2]::smallint[], array[5,3]::smallint[], 'Config Jahwa cycle', $4",
      [ACCT_A.sub, ACCT_A.uid, PRJ_A, idem],
    );
    assert.equal(upd.version, 3);
    assert.equal(upd.perm_fee_duration_days, 180);
    assert.equal(upd.weekly_holdback_workdays, 4);
    assert.deepEqual(upd.advance_allowed_weekdays, [2, 4, 6]);
    assert.deepEqual(upd.weekly_payroll_allowed_weekdays, [3, 5]);

    // Idempotent replay
    const replay = await svcRpc(
      client,
      "project_hub_update_pay_cycle_config_v1",
      "$1::uuid, $2::uuid, $3, 2, 'CALENDAR_MONTH', 1::smallint, 'CUSTOM_ANCHOR_DAY', 26::smallint, 180::smallint, true, 4::smallint, array[6,2,4,2]::smallint[], array[5,3]::smallint[], 'Config Jahwa cycle', $4",
      [ACCT_A.sub, ACCT_A.uid, PRJ_A, idem],
    );
    assert.equal(replay.version, 3);

    // project_hub_get_project_detail_v1 exposes all 9 new fields
    const detail = await svcRpc(
      client,
      "project_hub_get_project_detail_v1",
      "$1::uuid, $2::uuid, $3",
      [ACCT_A.sub, ACCT_A.uid, PRJ_A],
    );
    assert.equal(detail.profile.temp_cycle_type, "CALENDAR_MONTH");
    assert.equal(detail.profile.perm_cycle_anchor_day, 26);
    assert.equal(detail.profile.perm_fee_duration_days, 180);
    assert.equal(detail.profile.weekly_holdback_workdays, 4);
    assert.deepEqual(detail.profile.advance_allowed_weekdays, [2, 4, 6]);
    assert.deepEqual(detail.profile.weekly_payroll_allowed_weekdays, [3, 5]);
  });

  it("3. manages project_pay_periods & subperiods with strict bounds, zero-overlap triggers & PA scoping", async () => {
    // TEMPORARY period auto-computes 2026-11-01..2026-11-30 and auto-generates Weeks 1..5 bounded inside
    const tempPeriodRes = await svcRpc(
      client,
      "workday_payroll_upsert_project_pay_period_v1",
      "$1, $2::uuid, $3, 'TEMPORARY', '2026-11', null::date, null::date, 'OPEN', true, null::uuid",
      [ACCT_A.sub, ACCT_A.uid, PRJ_A],
    );
    const tp = tempPeriodRes.period;
    assert.equal(tp.cycle_start_date, "2026-11-01");
    assert.equal(tp.cycle_end_date, "2026-11-30");
    assert.equal(tp.period_code, "2026-11");
    assert.equal(tp.subperiods.length, 5);
    assert.equal(tp.subperiods[0].start_date, "2026-11-01");
    assert.equal(tp.subperiods[0].end_date, "2026-11-07");
    assert.equal(tp.subperiods[4].start_date, "2026-11-29");
    assert.equal(tp.subperiods[4].end_date, "2026-11-30");

    // PERMANENT period auto-computes 2026-10-26..2026-11-25 from perm_cycle_anchor_day = 26
    const permPeriodRes = await svcRpc(
      client,
      "workday_payroll_upsert_project_pay_period_v1",
      "$1, $2::uuid, $3, 'PERMANENT', '2026-11', null::date, null::date, 'OPEN', true, null::uuid",
      [ACCT_A.sub, ACCT_A.uid, PRJ_A],
    );
    assert.equal(permPeriodRes.period.cycle_start_date, "2026-10-26");
    assert.equal(permPeriodRes.period.cycle_end_date, "2026-11-25");
    assert.equal(permPeriodRes.period.subperiods[0].start_date, "2026-10-26");
    assert.equal(permPeriodRes.period.subperiods.at(-1).end_date, "2026-11-25");

    // Subperiod out of parent bounds rejected by trigger
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_upsert_project_pay_subperiods_v1",
        "$1, $2::uuid, $3::uuid, $4::jsonb",
        [
          ACCT_A.sub,
          ACCT_A.uid,
          tp.project_pay_period_id,
          JSON.stringify([
            { week_index: 1, label: "Tuần 1 vượt biên", start_date: "2026-10-31", end_date: "2026-11-07" },
          ]),
        ],
      ),
      (err) => err?.code === "22023" && /SUBPERIOD_OUT_OF_PARENT_BOUNDS/.test(err.message),
    );

    // Overlapping subperiods rejected by trigger
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_upsert_project_pay_subperiods_v1",
        "$1, $2::uuid, $3::uuid, $4::jsonb",
        [
          ACCT_A.sub,
          ACCT_A.uid,
          tp.project_pay_period_id,
          JSON.stringify([
            { week_index: 1, label: "Tuần 1", start_date: "2026-11-01", end_date: "2026-11-08" },
            { week_index: 2, label: "Tuần 2 trùng ngày 08", start_date: "2026-11-08", end_date: "2026-11-14" },
          ]),
        ],
      ),
      (err) => err?.code === "22023" && /SUBPERIOD_DATE_OVERLAP/.test(err.message),
    );

    // Shrinking parent period dates past existing subperiod blocked by parent trigger
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_upsert_project_pay_period_v1",
        "$1, $2::uuid, $3, 'TEMPORARY', '2026-11', '2026-11-05'::date, '2026-11-25'::date, 'OPEN', false, $4::uuid",
        [ACCT_A.sub, ACCT_A.uid, PRJ_A, tp.project_pay_period_id],
      ),
      (err) => err?.code === "22023" && /SUBPERIOD_OUT_OF_PARENT_BOUNDS/.test(err.message),
    );

    // PA B blocked from PRJ_A, QLDA read-only on PRJ_A
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_upsert_project_pay_period_v1",
        "$1, $2::uuid, $3, 'TEMPORARY', '2026-12', null::date, null::date, 'OPEN', false, null::uuid",
        [ACCT_B.sub, ACCT_B.uid, PRJ_A],
      ),
      (err) => err?.code === "42501" && /WORKDAY_FORBIDDEN/.test(err.message),
    );
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_upsert_project_pay_period_v1",
        "$1, $2::uuid, $3, 'TEMPORARY', '2026-12', null::date, null::date, 'OPEN', false, null::uuid",
        [QLDA_A.sub, QLDA_A.uid, PRJ_A],
      ),
      (err) => err?.code === "42501" && /WORKDAY_FORBIDDEN/.test(err.message),
    );

    const qldaList = await svcRpc(
      client,
      "workday_payroll_list_project_pay_periods_v1",
      "$1, $2::uuid, $3, '2026-11', null, null",
      [QLDA_A.sub, QLDA_A.uid, PRJ_A],
    );
    assert.equal(qldaList.periods.length, 2);
    assert.equal(qldaList.can_manage_scoped_payroll, false);
  });

  it("4. manages project_bcc_import_profiles across archetypes & enforces single active default + PA isolation", async () => {
    const p1 = await svcRpc(
      client,
      "workday_payroll_upsert_bcc_profile_v1",
      "$1, $2::uuid, null::uuid, $3, 'TEMPORARY', 'Jahwa Ma trận 6 dòng', 'MULTI_ROW_SHIFT_MATRIX', $4::jsonb, true, true",
      [
        ACCT_A.sub,
        ACCT_A.uid,
        PRJ_A,
        JSON.stringify({ header_row: 6, employee_code_col: 2, worker_name_col: 3, recruiter_col: 4 }),
      ],
    );
    assert.equal(p1.profile.is_default, true);
    assert.equal(p1.profile.archetype, "MULTI_ROW_SHIFT_MATRIX");

    // Second default on same (project_id, labor_track) automatically clears first default
    const p2 = await svcRpc(
      client,
      "workday_payroll_upsert_bcc_profile_v1",
      "$1, $2::uuid, null::uuid, $3, 'TEMPORARY', 'Jahwa DKT Log', 'DAILY_PUNCH_LOG', $4::jsonb, true, true",
      [ACCT_A.sub, ACCT_A.uid, PRJ_A, JSON.stringify({ header_row: 1 })],
    );
    assert.equal(p2.profile.is_default, true);

    const list = await svcRpc(
      client,
      "workday_payroll_list_bcc_profiles_v1",
      "$1, $2::uuid, $3, 'TEMPORARY', false",
      [ACCT_A.sub, ACCT_A.uid, PRJ_A],
    );
    assert.equal(list.profiles.length, 2);
    const defaults = list.profiles.filter((x) => x.is_default);
    assert.equal(defaults.length, 1);
    assert.equal(defaults[0].profile_id, p2.profile.profile_id);

    // ACCT_B blocked on PRJ_A
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_upsert_bcc_profile_v1",
        "$1, $2::uuid, null::uuid, $3, 'TEMPORARY', 'Cross Project Profile', 'FLAT_SUMMARY_ROW', '{}'::jsonb, false, true",
        [ACCT_B.sub, ACCT_B.uid, PRJ_A],
      ),
      (err) => err?.code === "42501" && /WORKDAY_FORBIDDEN/.test(err.message),
    );
  });

  it("5. seeds unambiguous 1-to-1 recruiter aliases (Anh 1 != Anh 3), skips ambiguous names, supports Top-3 suggestions & Vendor/HRP v2 mapping", async () => {
    // Run internal seed helper twice to prove idempotency on populated recruiters/vendors
    const { rows: [seed1] } = await client.query(
      `select public.workday_payroll__internal_seed_exact_recruiter_aliases() as n`,
    );
    assert.ok(seed1.n >= 10, `Expected >= 10 seeded aliases, got ${seed1.n}`);
    const { rows: [seed2] } = await client.query(
      `select public.workday_payroll__internal_seed_exact_recruiter_aliases() as n`,
    );
    assert.equal(seed2.n, 0, "second run must be 100% idempotent (0 new inserts)");

    // Resolve batch including Anh 1, Anh 3, exact curated labels, Vendor, and ambiguous names
    const resolved = await svcRpc(
      client,
      "workday_payroll_resolve_recruiter_aliases_v1",
      "$1, $2::uuid, $3::text[], $4, true",
      [
        ACCT_A.sub,
        ACCT_A.uid,
        [
          "ANH HR1",
          "Đỗ Anh 1",
          "ANH HR3",
          "Đỗ Anh 3",
          "Thủy HR",
          "LONG HR1",
          "NAM HR1",
          "Toàn HR1",
          "Vendor Cung Ứng Alpha",
          "Hải HR1",
          "TRƯỜNG HR1",
          "TRƯỜNG HR2",
          "Huy HR3",
          "Tuấn HR1",
          "TRANG HR2",
        ],
        PRJ_A,
      ],
    );

    const byRaw = Object.fromEntries(resolved.results.map((r) => [r.raw_alias, r]));
    assert.equal(byRaw["ANH HR1"].status, "MAPPED");
    assert.equal(byRaw["ANH HR1"].target_recruiter_id, recAnh1Id);
    assert.equal(byRaw["Đỗ Anh 1"].target_recruiter_id, recAnh1Id);

    assert.equal(byRaw["ANH HR3"].status, "MAPPED");
    assert.equal(byRaw["ANH HR3"].target_recruiter_id, recAnh3Id);
    assert.equal(byRaw["Đỗ Anh 3"].target_recruiter_id, recAnh3Id);
    assert.notEqual(byRaw["ANH HR1"].target_recruiter_id, byRaw["ANH HR3"].target_recruiter_id);

    assert.equal(byRaw["Thủy HR"].target_recruiter_id, recThuyId);
    assert.equal(byRaw["LONG HR1"].target_recruiter_id, recLongId);
    assert.equal(byRaw["NAM HR1"].target_recruiter_id, recNamId);
    assert.equal(byRaw["Toàn HR1"].target_recruiter_id, recToanId);
    assert.equal(byRaw["Vendor Cung Ứng Alpha"].target_recruiter_id, recVendorAlphaId);
    assert.equal(byRaw["Vendor Cung Ứng Alpha"].target_vendor_id, VENDOR_ALPHA);
    assert.equal(byRaw["Vendor Cung Ứng Alpha"].provider_type, "vendor");

    // Ambiguous names MUST stay UNMAPPED (never auto-seeded!)
    for (const amb of ["Hải HR1", "TRƯỜNG HR1", "TRƯỜNG HR2", "Huy HR3", "Tuấn HR1", "TRANG HR2"]) {
      assert.equal(byRaw[amb].status, "UNMAPPED", `${amb} must never be auto-seeded`);
    }

    // Top-3 suggestions for Hải HR1 must include both Hải recruiters, prioritizing recHai1Id (2 entries in PRJ_A vs 1)
    assert.ok(byRaw["Hải HR1"].suggestions.length >= 2);
    assert.equal(byRaw["Hải HR1"].suggestions[0].recruiter_id, recHai1Id);
    assert.equal(byRaw["Hải HR1"].suggestions[0].project_entry_count, 2);

    // Top-3 suggestions for TRƯỜNG HR1 must include both Trường recruiters
    const truongIds = byRaw["TRƯỜNG HR1"].suggestions.map((s) => s.recruiter_id);
    assert.ok(truongIds.includes(recTruong1Id));
    assert.ok(truongIds.includes(recTruong2Id));

    // Directory includes both HRP & Vendor options
    assert.ok(resolved.recruiter_options.some((o) => o.recruiter_id === recVendorAlphaId && o.provider_type === "vendor"));
    assert.ok(resolved.recruiter_options.some((o) => o.recruiter_id === recNoAppUserId && o.app_user_id === null));

    // Upsert v2: map raw alias to HRP recruiter WITHOUT app_user_id (allowed by relaxed CHECK!)
    const mapNoUser = await svcRpc(
      client,
      "workday_payroll_upsert_recruiter_alias_v2",
      "$1, $2::uuid, null::uuid, 'Hồng TD', null, $3::uuid, null::uuid, null, null, 'IMPORT_QUICK_MAP', true",
      [ACCT_A.sub, ACCT_A.uid, recNoAppUserId],
    );
    assert.equal(mapNoUser.alias.target_recruiter_id, recNoAppUserId);
    assert.equal(mapNoUser.alias.app_user_id, null);
    assert.equal(mapNoUser.alias.alias_source, "IMPORT_QUICK_MAP");

    // Upsert v2: map raw alias directly via vendor_id (without app_user_id)
    const mapVendor = await svcRpc(
      client,
      "workday_payroll_upsert_recruiter_alias_v2",
      "$1, $2::uuid, null::uuid, 'ALPHA VENDOR', null, null::uuid, null::uuid, $3, null, 'MANUAL', true",
      [FIN_REV.sub, FIN_REV.uid, VENDOR_ALPHA],
    );
    assert.equal(mapVendor.alias.target_recruiter_id, recVendorAlphaId);
    assert.equal(mapVendor.alias.target_vendor_id, VENDOR_ALPHA);
    assert.equal(mapVendor.alias.provider_type, "vendor");

    // Legacy v1 upsert still works for SYSTEM_POOL
    const legacySys = await svcRpc(
      client,
      "workday_payroll_upsert_recruiter_alias_v1",
      "$1, $2::uuid, null::uuid, 'Kho Chung Cu', null, null::uuid, null, 'SYSTEM_POOL', true",
      [ADMIN.sub, ADMIN.uid],
    );
    assert.equal(legacySys.alias.pool_code, "SYSTEM_POOL");

    // QLDA blocked from upserting aliases
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_upsert_recruiter_alias_v2",
        "$1, $2::uuid, null::uuid, 'QLDA Blocked', null, $3::uuid, null::uuid, null, null, 'MANUAL', true",
        [QLDA_A.sub, QLDA_A.uid, recHai1Id],
      ),
      (err) => err?.code === "42501" && /WORKDAY_FORBIDDEN/.test(err.message),
    );
  });

  it("6. creates BCC batch v2 with priority matching (primary/borrowed CCCD, emp/worker code, name+join), shift buckets & recruiter_mismatch", async () => {
    const periodsList = await svcRpc(
      client,
      "workday_payroll_list_project_pay_periods_v1",
      "$1, $2::uuid, $3, '2026-11', 'TEMPORARY', null",
      [ACCT_A.sub, ACCT_A.uid, PRJ_A],
    );
    const payPeriodId = periodsList.periods[0].project_pay_period_id;

    const profilesList = await svcRpc(
      client,
      "workday_payroll_list_bcc_profiles_v1",
      "$1, $2::uuid, $3, 'TEMPORARY', false",
      [ACCT_A.sub, ACCT_A.uid, PRJ_A],
    );
    const profileId = profilesList.profiles[0].profile_id;

    const rowsInput = [
      // Row 1: Primary CCCD match; BI recruiter is Anh 1, BCC says ANH HR3 -> recruiter_mismatch = true!
      {
        row_index: 1,
        company_raw: "Jahwa Vina",
        worker_name_raw: "Nguyễn Văn Chính Chủ",
        extracted_cccd_hash: wPrimary.cccdHash,
        recruiter_raw: "ANH HR3",
        total_workdays: 24,
        regular_day_100_h: 176,
        regular_night_130_h: 16,
        ot_day_150_h: 20,
        ot_night_150_h: 4,
        ot_night_200_h: 6,
        sunday_day_200_h: 8,
        sunday_night_270_h: 0,
        holiday_day_300_h: 0,
        holiday_night_390_h: 0,
        night_allowance_30_h: 16,
        paid_leave_h: 8,
        unpaid_leave_h: 0,
        absent_h: 0,
        late_minutes: 15,
        early_leave_minutes: 0,
        meal_count: 24,
        daily_breakdown_json: { "2026-11-01": { regular_day_100_h: 8, ot_day_150_h: 2 } },
      },
      // Row 2: Borrowed CCCD match (uses holder's CCCD hash -> resolves Worker B with matched_via_borrowed_cccd = true!)
      {
        row_index: 2,
        company_raw: "Jahwa Vina",
        worker_name_raw: "Lê Văn Cho Mượn",
        extracted_cccd_hash: wBorrowed.borrowedHash,
        recruiter_raw: "Hải HR1",
        total_workdays: 20,
        regular_day_100_h: 160,
      },
      // Row 3: Employee code match (Vendor worker); BCC says ALPHA VENDOR -> recruiter_mismatch = false!
      {
        row_index: 3,
        company_raw: "Jahwa Vina",
        worker_name_raw: "Hoang Van Ma NV",
        employee_code_raw: wEmpCode.empCode,
        recruiter_raw: "ALPHA VENDOR",
        total_workdays: 22,
        regular_day_100_h: 176,
      },
      // Row 4: Worker code match
      {
        row_index: 4,
        company_raw: "Jahwa Vina",
        worker_name_raw: "Vu Thi Ma NLD",
        factory_worker_code_raw: wWorkerCode.workerCode,
        recruiter_raw: "Thủy HR",
        total_workdays: 18,
        regular_day_100_h: 144,
      },
      // Row 5: Duplicate name disambiguated by join_date -> matches wDup1
      {
        row_index: 5,
        company_raw: "Jahwa Vina",
        worker_name_raw: "Phạm Minh Đức",
        join_date: "2026-11-05",
        recruiter_raw: "Hải HR1",
        total_workdays: 15,
        regular_day_100_h: 120,
      },
      // Row 6: Duplicate name WITHOUT join_date -> AMBIGUOUS with 2 candidates
      {
        row_index: 6,
        company_raw: "Jahwa Vina",
        worker_name_raw: "Phạm Minh Đức",
        recruiter_raw: "Hải HR1",
        total_workdays: 10,
        regular_day_100_h: 80,
      },
    ];

    const created = await svcRpc(
      client,
      "workday_payroll_create_bcc_batch_v2",
      "$1, $2::uuid, null::uuid, $3::uuid, $4, $5::uuid, 'Jahwa_T11_Dot1.xls', $6, 'workday/m421/jahwa_dot1.xls', 123456::bigint, 'xls', 'Đợt 1 (01-27)', 'bcc_universal_v2', '{}'::jsonb, $7::jsonb",
      [
        ACCT_A.sub,
        ACCT_A.uid,
        payPeriodId,
        PRJ_A,
        profileId,
        sha256Hex("jahwa-t11-dot1"),
        JSON.stringify(rowsInput),
      ],
    );

    const batch = created.batch;
    assert.equal(batch.project_pay_period_id, payPeriodId);
    assert.equal(batch.bcc_profile_id, profileId);
    assert.equal(batch.source_file_ext, "xls");
    assert.equal(batch.invoice_split_label, "Đợt 1 (01-27)");
    assert.equal(batch.schema_version, "bcc_universal_v2");
    assert.equal(batch.status, "NEEDS_REVIEW"); // Row 6 is AMBIGUOUS
    assert.equal(created.matching_summary.auto_deterministic_count, 5);
    assert.equal(created.matching_summary.ambiguous_count, 1);
    assert.equal(created.matching_summary.recruiter_mismatch_count, 1);
    assert.equal(created.matching_summary.borrowed_cccd_match_count, 1);

    const listed = await svcRpc(
      client,
      "workday_payroll_list_rows_v1",
      "$1, $2::uuid, $3::uuid, null, null, null, 50, 0",
      [ACCT_A.sub, ACCT_A.uid, batch.batch_id],
    );
    assert.equal(listed.total_count, 6);

    const r1 = listed.rows[0];
    assert.equal(r1.resolved_worker_id, wPrimary.workerId);
    assert.equal(r1.resolved_entry_id, wPrimary.entryId);
    assert.equal(r1.resolved_recruiter_id, recAnh1Id, "BI recruiter is Source of Truth #1");
    assert.equal(r1.bcc_recruiter_id, recAnh3Id);
    assert.equal(r1.recruiter_mismatch, true);
    assert.equal(r1.matched_via_borrowed_cccd, false);
    assert.equal(r1.has_extracted_cccd, true);
    assert.equal("extracted_cccd_hash" in r1, false, "zero PII hash leak");
    assert.equal(Number(r1.regular_day_100_h), 176);
    assert.equal(Number(r1.regular_night_130_h), 16);
    assert.equal(Number(r1.ot_day_150_h), 20);
    assert.equal(Number(r1.ot_night_200_h), 6);
    assert.equal(Number(r1.sunday_day_200_h), 8);
    assert.equal(Number(r1.total_hours), 230); // 176+16+20+4+6+8
    assert.equal(r1.late_minutes, 15);
    assert.equal(Number(r1.meal_count), 24);
    assert.deepEqual(r1.daily_breakdown_json, { "2026-11-01": { regular_day_100_h: 8, ot_day_150_h: 2 } });

    const r2 = listed.rows[1];
    assert.equal(r2.resolved_worker_id, wBorrowed.workerId);
    assert.equal(r2.resolved_entry_id, wBorrowed.entryId);
    assert.equal(r2.matched_via_borrowed_cccd, true);
    assert.equal(r2.resolved_recruiter_id, recHai1Id);
    assert.equal(r2.bcc_recruiter_id, null);
    assert.equal(r2.recruiter_mismatch, false);

    const r3 = listed.rows[2];
    assert.equal(r3.resolved_worker_id, wEmpCode.workerId);
    assert.equal(r3.employee_code_raw, wEmpCode.empCode);
    assert.equal(r3.resolved_recruiter_id, recVendorAlphaId);
    assert.equal(r3.bcc_recruiter_id, recVendorAlphaId);
    assert.equal(r3.recruiter_mismatch, false);

    const r4 = listed.rows[3];
    assert.equal(r4.resolved_worker_id, wWorkerCode.workerId);
    assert.equal(r4.resolved_recruiter_id, recThuyId);
    assert.equal(r4.bcc_recruiter_id, recThuyId);
    assert.equal(r4.recruiter_mismatch, false);

    const r5 = listed.rows[4];
    assert.equal(r5.match_tier, "AUTO_DETERMINISTIC");
    assert.equal(r5.resolved_worker_id, wDup1.workerId);

    const r6 = listed.rows[5];
    assert.equal(r6.match_tier, "AMBIGUOUS");
    assert.equal(r6.match_candidates_json.length, 2);
    const dupIds = r6.match_candidates_json.map((c) => c.worker_id);
    assert.ok(dupIds.includes(wDup1.workerId));
    assert.ok(dupIds.includes(wDup2.workerId));

    // Quick-map "Hải HR1" -> recHai2Id (different from r2's BI recruiter recHai1Id) and rematch
    await svcRpc(
      client,
      "workday_payroll_upsert_recruiter_alias_v2",
      "$1, $2::uuid, null::uuid, 'Hải HR1', null, $3::uuid, null::uuid, null, null, 'IMPORT_QUICK_MAP', true",
      [ACCT_A.sub, ACCT_A.uid, recHai2Id],
    );
    const rematched = await svcRpc(
      client,
      "workday_payroll_rematch_batch_v1",
      "$1, $2::uuid, $3::uuid, '[]'::jsonb",
      [ACCT_A.sub, ACCT_A.uid, batch.batch_id],
    );
    assert.equal(rematched.batch.summary_json.recruiter_mismatch_count, 3); // r1, r2, r5 now mismatched!

    const listedAfter = await svcRpc(
      client,
      "workday_payroll_list_rows_v1",
      "$1, $2::uuid, $3::uuid, null, null, 'muon', 50, 0",
      [ACCT_A.sub, ACCT_A.uid, batch.batch_id],
    );
    assert.equal(listedAfter.total_count, 1, "Vietnamese search fold still works on list_rows_v1");
    assert.equal(listedAfter.rows[0].resolved_recruiter_id, recHai1Id, "BI recruiter preserved on rematch");
    assert.equal(listedAfter.rows[0].bcc_recruiter_id, recHai2Id);
    assert.equal(listedAfter.rows[0].recruiter_mismatch, true);

    // Cross-project row forbidden for ACCT_A
    await assert.rejects(
      svcRpc(
        client,
        "workday_payroll_create_bcc_batch_v2",
        "$1, $2::uuid, null::uuid, $3::uuid, $4, null::uuid, 'bad.xlsx', $5, 'workday/m421/bad.xlsx', 100::bigint, 'xlsx', null, 'bcc_universal_v2', '{}'::jsonb, $6::jsonb",
        [
          ACCT_A.sub,
          ACCT_A.uid,
          payPeriodId,
          PRJ_A,
          sha256Hex("bad-cross"),
          JSON.stringify([{ row_index: 1, project_id: PRJ_B, company_raw: "Shinsung", worker_name_raw: "X" }]),
        ],
      ),
      (err) => err?.code === "42501" && /WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN/.test(err.message),
    );
  });
});
