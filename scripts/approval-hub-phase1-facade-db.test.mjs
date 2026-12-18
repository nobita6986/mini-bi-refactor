/**
 * Approval Hub Phase 1 Inbox Facade — Real PostgreSQL 18 Acceptance Suite.
 *
 * Pure ESM (`node --test`). Covers Migration #351:
 *   1. ACL & hygiene: 0 CR bytes, `service_role`-only EXECUTE on
 *      `approval_hub_list_inbox_v1` & `approval_hub_get_counts_v1`,
 *      0 EXECUTE on all 3 `approval__internal_*` helpers, `anon`/`authenticated` denied.
 *   2. Actor gate & input validation: Partner, Worker, disabled, and mismatched
 *      auth_subject blocked (`42501` `APPROVAL_FORBIDDEN`); invalid query args
 *      rejected (`22023` `APPROVAL_INVALID_QUERY`).
 *   3. All 6 legacy queues (`SALARY_ADVANCE`, `LEAVE_REQUEST`,
 *      `ATTENDANCE_EXPLANATION`, `CRM_DISPUTE`, `CHANGE_REQUEST`, `WORK_REPORT`)
 *      across `ADMIN`, `QLDA_A`, `ACCT_A`, `DEPT_HEAD_A`, `TEAM_LEADER_A`,
 *      and regular `STAFF_A` with ZERO cross-project / cross-unit leakage,
 *      accurate `by_source` & tab counts, `.MS"Z"` timestamps, and 0 raw PII.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const TEST_DB = "approval_hub_phase1_test";
const ISO_MS_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

let seq = 1;
function nextUuid() {
  return `a1000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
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

async function connect(port, database = "postgres", appName = "approval_hub_p1_test") {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database,
    application_name: appName,
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  return client;
}

async function serviceRpc(client, fn, args, casts) {
  const placeholders = args.map((_, i) => `$${i + 1}::${casts[i]}`).join(", ");
  await client.query("set role service_role");
  try {
    const { rows } = await client.query(`select public.${fn}(${placeholders}) as res`, args);
    return rows[0].res;
  } finally {
    await client.query("reset role");
  }
}

async function expectServiceRpcError(client, fn, args, casts, expectedCode, label) {
  const placeholders = args.map((_, i) => `$${i + 1}::${casts[i]}`).join(", ");
  await client.query("set role service_role");
  try {
    await assert.rejects(
      client.query(`select public.${fn}(${placeholders})`, args),
      (err) => err?.code === expectedCode,
      `${label} (expected SQLSTATE ${expectedCode})`,
    );
  } finally {
    await client.query("reset role");
  }
}

async function listInbox(client, actor, opts = {}) {
  return serviceRpc(
    client,
    "approval_hub_list_inbox_v1",
    [
      actor.auth,
      actor.app,
      opts.tab ?? "ACTION_REQUIRED",
      opts.source_kind ?? null,
      opts.project_id ?? null,
      opts.search ?? null,
      opts.limit ?? 50,
      opts.offset ?? 0,
    ],
    ["text", "uuid", "text", "text", "text", "text", "integer", "integer"],
  );
}

async function getCounts(client, actor) {
  return serviceRpc(
    client,
    "approval_hub_get_counts_v1",
    [actor.auth, actor.app],
    ["text", "uuid"],
  );
}

const initdb = binary("initdb");
const pgCtl = binary("pg_ctl");
const hasPg = Boolean(initdb && pgCtl);

describe(
  "Migration #351: Approval Hub Phase 1 Inbox Facade (PG18)",
  { skip: !hasPg && "PostgreSQL binaries not found" },
  () => {
    let tempDir;
    let dataDir;
    let port;
    let admin;
    let client;
    let serverStarted = false;

    const ADMIN = { auth: nextUuid(), app: nextUuid(), name: "Full Admin AH" };
    const QLDA_A = { auth: nextUuid(), app: nextUuid(), name: "QLDA Project A" };
    const QLDA_B = { auth: nextUuid(), app: nextUuid(), name: "QLDA Project B" };
    const ACCT_A = { auth: nextUuid(), app: nextUuid(), name: "Accountant Project A" };
    const ACCT_B = { auth: nextUuid(), app: nextUuid(), name: "Accountant Project B" };
    const DEPT_HEAD_A = { auth: nextUuid(), app: nextUuid(), name: "Dept Head A" };
    const DEPT_HEAD_B = { auth: nextUuid(), app: nextUuid(), name: "Dept Head B" };
    const TL_A = { auth: nextUuid(), app: nextUuid(), name: "Team Leader A" };
    const TL_B = { auth: nextUuid(), app: nextUuid(), name: "Team Leader B" };
    const STAFF_A = { auth: nextUuid(), app: nextUuid(), name: "Staff A" };
    const STAFF_B = { auth: nextUuid(), app: nextUuid(), name: "Staff B" };
    const PARTNER_U = { auth: nextUuid(), app: nextUuid(), name: "Partner External" };
    const WORKER_U = { auth: nextUuid(), app: nextUuid(), name: "Worker External" };
    const DISABLED_U = { auth: nextUuid(), app: nextUuid(), name: "Disabled User" };

    const PRJ_A = "ah_p1_prj_a";
    const PRJ_B = "ah_p1_prj_b";
    const TEAM_A = nextUuid();
    const TEAM_B = nextUuid();
    const REC_A = nextUuid();
    const REC_B = nextUuid();

    const IDS = {};

    async function seedOrgUser(user, empCode, deptId, { enabled = true } = {}) {
      await client.query("insert into auth.users (id) values ($1::uuid)", [user.auth]);
      await client.query(
        `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
         values ($1::uuid, $2::uuid, $3, $4, true, 1)`,
        [user.app, user.auth, user.name, enabled],
      );
      if (empCode && deptId) {
        const personId = nextUuid();
        await client.query(
          `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
           values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
          [personId, empCode, user.name],
        );
        await client.query(
          `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
           values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'AH phase1 seed')`,
          [user.app, personId],
        );
        await client.query(
          `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
           values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'AH phase1 dept')`,
          [personId, deptId],
        );
        user.personId = personId;
      }
    }

    async function seedEntry({ projectId, createdBy, teamId, recId, empCode, displayName, cccd }) {
      const candidateId = nextUuid();
      const submissionId = nextUuid();
      const entryId = nextUuid();
      await client.query("begin");
      await client.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candidateId]);
      await client.query(
        `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, version)
         values ($1::uuid, $2::uuid, 'DRAFT', 1)`,
        [submissionId, createdBy],
      );
      const details = {
        display_name: displayName,
        date_of_birth: { state: "provided", value: "1995-05-05" },
        national_id: { state: "provided", value: cccd },
        address: { state: "provided", value: "Ha Noi" },
        phone: { state: "provided", value: "0988777666" },
      };
      await client.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id,
           first_work_date, employee_code, worker_details, recruiter_id, team_id,
           provider_type, labor_type, version
         ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, '2026-10-01', $6, $7::jsonb, $8::uuid, $9::uuid, 'hrp', 'TEMPORARY', 1)`,
        [entryId, submissionId, candidateId, createdBy, projectId, empCode, JSON.stringify(details), recId, teamId],
      );
      await client.query(
        `update public.direct_entry_submissions
            set state = 'SUBMITTED',
                submitted_at = now(),
                version = 2
          where submission_id = $1::uuid`,
        [submissionId],
      );
      await client.query("commit");
      return entryId;
    }

    before(async () => {
      tempDir = await mkdtemp(path.join(os.tmpdir(), "approval-hub-p1-pg-"));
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

      // Fetch active departments
      const { rows: deptRows } = await client.query(
        `select department_id::text as id, system_key
           from public.organization_departments
          where is_active = true
          order by system_key nulls last`,
      );
      const deptRec = deptRows.find((d) => d.system_key === "RECRUITMENT")?.id ?? deptRows[0].id;
      const deptMkt = deptRows.find((d) => d.system_key === "MARKETING")?.id ?? deptRows[0].id;
      const deptAcct = deptRows.find((d) => d.system_key === "ACCOUNTING")?.id ?? deptRows[0].id;
      const deptIt = deptRows.find((d) => d.system_key === "IT")?.id ?? deptRows[0].id;

      // Seed users
      await seedOrgUser(ADMIN, "HRP9001", deptRec);
      await seedOrgUser(QLDA_A, "HRP9002", deptRec);
      await seedOrgUser(QLDA_B, "HRP9003", deptRec);
      await seedOrgUser(ACCT_A, "HRP9004", deptAcct);
      await seedOrgUser(ACCT_B, "HRP9005", deptAcct);
      await seedOrgUser(DEPT_HEAD_A, "HRP9006", deptMkt);
      await seedOrgUser(DEPT_HEAD_B, "HRP9007", deptIt);
      await seedOrgUser(TL_A, "HRP9008", deptRec);
      await seedOrgUser(TL_B, "HRP9009", deptRec);
      await seedOrgUser(STAFF_A, "HRP9010", deptRec);
      await seedOrgUser(STAFF_B, "HRP9011", deptRec);
      await seedOrgUser(PARTNER_U, null, null);
      await seedOrgUser(WORKER_U, null, null);
      await seedOrgUser(DISABLED_U, "HRP9012", deptRec, { enabled: false });

      // SYSTEM_ADMIN membership
      const { rows: [sysGrp] } = await client.query(
        "select group_id from public.authz_user_groups where code = 'SYSTEM_ADMIN'",
      );
      await client.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
         values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed AH Admin', true, 'PROTECTED_OWNER_ADMIN')`,
        [sysGrp.group_id, ADMIN.app],
      );

      // Partner & Worker external accounts
      await client.query(
        `insert into public.vendors (vendor_id, display_name, active, version)
         values ('vnd_ah_p1', 'Vendor AH P1', true, 1)`,
      );
      await client.query(
        `update public.partner_accounts
            set app_user_id = $1::uuid,
                username = 'partner.ah.p1',
                account_state = 'ACTIVE',
                activated_at = now(),
                must_change_password = false
          where vendor_id = 'vnd_ah_p1'`,
        [PARTNER_U.app],
      );
      await client.query(
        `insert into public.worker_accounts (
           cccd_normalized, cccd_last4, internal_login_code, app_user_id,
           display_name, account_state, activated_at
         ) values ('001199887766', '7766', 'nld_aaaaaaaaaaaaaaaaaaaaaaaaaaaa0001', $1::uuid, 'Worker AH P1', 'ACTIVE', now())`,
        [WORKER_U.app],
      );

      // Projects & Teams & Recruiters
      await client.query(
        `insert into public.direct_entry_projects (project_id, display_name, active, version)
         values ($1, 'Dự án Alpha', true, 1), ($2, 'Dự án Beta', true, 1)`,
        [PRJ_A, PRJ_B],
      );
      await client.query(
        `insert into public.teams (team_id, code, display_name, active)
         values ($1::uuid, 'TEAM_AH_A', 'Nhóm Alpha', true), ($2::uuid, 'TEAM_AH_B', 'Nhóm Beta', true)`,
        [TEAM_A, TEAM_B],
      );
      await client.query(
        `insert into public.recruiters (recruiter_id, display_name, active)
         values ($1::uuid, 'Recruiter AH A', true), ($2::uuid, 'Recruiter AH B', true)`,
        [REC_A, REC_B],
      );

      // Team memberships & Team Leader assignments & Recruiter links
      const REC_TLA = nextUuid();
      const REC_TLB = nextUuid();
      await client.query(
        `insert into public.recruiters (recruiter_id, display_name, active)
         values ($1::uuid, 'Recruiter TL A', true), ($2::uuid, 'Recruiter TL B', true)`,
        [REC_TLA, REC_TLB],
      );
      for (const [appUserId, recId] of [
        [QLDA_A.app, REC_A],
        [QLDA_B.app, REC_B],
        [TL_A.app, REC_TLA],
        [TL_B.app, REC_TLB],
      ]) {
        await client.query(
          `insert into public.direct_entry_app_user_recruiter_links (
             app_user_id, recruiter_id, verified, is_current, valid_from
           ) values ($1::uuid, $2::uuid, true, true, '2025-01-01')`,
          [appUserId, recId],
        );
      }
      for (const recId of [REC_A, REC_B, REC_TLA, REC_TLB]) {
        await client.query(
          `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
           values ($1::uuid, 'hrp', '2025-01-01', true)`,
          [recId],
        );
      }
      for (const [recId, teamId] of [
        [REC_A, TEAM_A],
        [REC_TLA, TEAM_A],
        [REC_B, TEAM_B],
        [REC_TLB, TEAM_B],
      ]) {
        await client.query(
          `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
           values ($1::uuid, $2::uuid, '2025-01-01', true)`,
          [recId, teamId],
        );
      }
      await client.query(
        `insert into public.direct_entry_team_leader_assignments (
           team_id, leader_app_user_id, leader_recruiter_id, valid_from, is_current
         ) values ($1::uuid, $2::uuid, $3::uuid, '2025-01-01', true),
                ($4::uuid, $5::uuid, $6::uuid, '2025-01-01', true)`,
        [TEAM_A, TL_A.app, REC_TLA, TEAM_B, TL_B.app, REC_TLB],
      );

      // Department heads (MKT -> DEPT_HEAD_A, IT -> DEPT_HEAD_B)
      await client.query(
        `insert into public.organization_department_heads (department_id, person_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed Head A'),
                ($3::uuid, $4::uuid, '2025-01-01T00:00:00Z', 'Seed Head B')`,
        [deptMkt, DEPT_HEAD_A.personId, deptIt, DEPT_HEAD_B.personId],
      );

      // Project Managers & Project Accountants
      await client.query(
        `insert into public.direct_entry_project_manager_assignments (
           project_id, manager_recruiter_id, valid_from, is_current
         ) values ($1, $2::uuid, '2025-01-01', true),
                ($3, $4::uuid, '2025-01-01', true)`,
        [PRJ_A, REC_A, PRJ_B, REC_B],
      );
      await client.query("begin");
      await client.query("set local vendor_finance.admin_write_marker = 'on'");
      await client.query(
        `insert into public.vendor_finance_project_accountants (
           project_id, accountant_user_id, version, valid_from, assigned_by_user_id, assign_reason
         ) values ($1, $2::uuid, 1, '2025-01-01', $3::uuid, 'Seed Acct A'),
                ($4, $5::uuid, 1, '2025-01-01', $3::uuid, 'Seed Acct B')`,
        [PRJ_A, ACCT_A.app, ADMIN.app, PRJ_B, ACCT_B.app],
      );
      await client.query("commit");

      // Team Leader A capability groups: report_review + report_view + change_review + team_manager_assign at CONTEXT_TEAM TEAM_A
      const grpTlA = nextUuid();
      await client.query(
        `insert into public.authz_user_groups (group_id, code, name, department_id, team_id, active, is_system_admin)
         values ($1::uuid, 'GRP_AH_TLA', 'TL A Group', $2::uuid, $3::uuid, true, false)`,
        [grpTlA, deptRec, TEAM_A],
      );
      for (const cap of ["report_review", "report_view", "change_review", "team_manager_assign"]) {
        await client.query(
          `insert into public.authz_user_group_capabilities (group_id, capability, started_at, reason)
           values ($1::uuid, $2, '2025-01-01T00:00:00Z', 'Seed TL A caps')`,
          [grpTlA, cap],
        );
      }
      await client.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
         values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed TL A caps')`,
        [grpTlA, TL_A.app],
      );

      // Restricted reason for change requests
      const { rows: [reasonRow] } = await client.query(
        `insert into public.direct_entry_restricted_reasons (actor_user_id, reason_text)
         values ($1::uuid, 'Dieu chinh thong tin ho so')
         returning reason_id::text as id`,
        [ADMIN.app],
      );
      const reasonId = reasonRow.id;

      // Seed direct entries on PRJ_A and PRJ_B
      const entryA1 = await seedEntry({
        projectId: PRJ_A, createdBy: QLDA_A.app, teamId: TEAM_A, recId: REC_A,
        empCode: "hrp-2026-990001", displayName: "Nguyen Van Cong Nhan A", cccd: "001200990001",
      });
      const entryA2 = await seedEntry({
        projectId: PRJ_A, createdBy: STAFF_A.app, teamId: TEAM_A, recId: REC_A,
        empCode: "hrp-2026-990002", displayName: "Tran Thi Trung Ho So", cccd: "001200990002",
      });
      const entryB1 = await seedEntry({
        projectId: PRJ_B, createdBy: QLDA_B.app, teamId: TEAM_B, recId: REC_B,
        empCode: "hrp-2026-990003", displayName: "Le Van Cong Nhan B", cccd: "001200990003",
      });

      // 1. SALARY_ADVANCE (PRJ_A by QLDA_A, PRJ_B by QLDA_B)
      IDS.saA = nextUuid();
      IDS.saB = nextUuid();
      await client.query("begin");
      await client.query("set local salary_advance.write_marker = 'on'");
      await client.query(
        `insert into public.salary_advance_requests (
           request_id, project_id, worker_entry_id, requested_amount_vnd, initial_content,
           request_state, created_by_user_id, last_actor_user_id
         ) values ($1::uuid, $2, $3::uuid, 1500000, 'Tam ung luong Alpha', 'OPEN', $4::uuid, $4::uuid),
                  ($5::uuid, $6, $7::uuid, 2500000, 'Tam ung luong Beta', 'OPEN', $8::uuid, $8::uuid)`,
        [IDS.saA, PRJ_A, entryA1, QLDA_A.app, IDS.saB, PRJ_B, entryB1, QLDA_B.app],
      );
      await client.query("commit");

      // 2. LEAVE_REQUEST (STAFF_A -> TL_A, STAFF_B -> TL_B, MKT staff -> DEPT_HEAD_A)
      IDS.lvA = nextUuid();
      IDS.lvB = nextUuid();
      IDS.lvDeptA = nextUuid();
      await client.query(
        `insert into public.leave_requests (
           request_id, app_user_id, status, pay_treatment, employment_status_snapshot,
           unit_kind_snapshot, requested_units, reason, route_kind,
           primary_approver_app_user_id, routed_team_id, routed_team_name
         ) values
           ($1::uuid, $2::uuid, 'PENDING', 'PAID_LEAVE', 'OFFICIAL', 'RECRUITMENT', 2, 'Nghi phep ca nhan A', 'TEAM_LEADER', $3::uuid, $4::uuid, 'Nhóm Alpha'),
           ($5::uuid, $6::uuid, 'PENDING', 'PAID_LEAVE', 'OFFICIAL', 'RECRUITMENT', 2, 'Nghi phep ca nhan B', 'TEAM_LEADER', $7::uuid, $8::uuid, 'Nhóm Beta')`,
        [IDS.lvA, STAFF_A.app, TL_A.app, TEAM_A, IDS.lvB, STAFF_B.app, TL_B.app, TEAM_B],
      );
      await client.query(
        `insert into public.leave_requests (
           request_id, app_user_id, status, pay_treatment, employment_status_snapshot,
           unit_kind_snapshot, requested_units, reason, route_kind,
           primary_approver_app_user_id, routed_department_id, routed_department_name
         ) values ($1::uuid, $2::uuid, 'PENDING', 'PAID_LEAVE', 'OFFICIAL', 'MARKETING', 1, 'Nghi phep Dept A', 'DEPARTMENT_HEAD', $3::uuid, $4::uuid, 'Marketing')`,
        [IDS.lvDeptA, STAFF_B.app, DEPT_HEAD_A.app, deptMkt],
      );

      // 3. ATTENDANCE_EXPLANATION (STAFF_A -> TL_A, STAFF_B -> TL_B, and Dept A -> DEPT_HEAD_A)
      IDS.aeA = nextUuid();
      IDS.aeB = nextUuid();
      IDS.aeDeptA = nextUuid();
      await client.query(
        `insert into public.attendance_explanations (
           explanation_id, app_user_id, business_date, slot_code, slot_index, slot_label,
           session_code, target_time, grace_before_minutes, grace_after_minutes,
           policy_version_used, original_slot_status, reason, status,
           unit_kind_snapshot, route_kind, primary_approver_app_user_id,
           routed_team_id, routed_team_name
         ) values
           ($1::uuid, $2::uuid, '2026-12-10', 'SLOT_1', 1, 'Vào sáng', 'AM', '08:00', 15, 15, 1, 'MISSING', 'Quen bam may A', 'PENDING', 'RECRUITMENT', 'TEAM_LEADER', $3::uuid, $4::uuid, 'Nhóm Alpha'),
           ($5::uuid, $6::uuid, '2026-12-10', 'SLOT_1', 1, 'Vào sáng', 'AM', '08:00', 15, 15, 1, 'MISSING', 'Quen bam may B', 'PENDING', 'RECRUITMENT', 'TEAM_LEADER', $7::uuid, $8::uuid, 'Nhóm Beta')`,
        [IDS.aeA, STAFF_A.app, TL_A.app, TEAM_A, IDS.aeB, STAFF_B.app, TL_B.app, TEAM_B],
      );
      await client.query(
        `insert into public.attendance_explanations (
           explanation_id, app_user_id, business_date, slot_code, slot_index, slot_label,
           session_code, target_time, grace_before_minutes, grace_after_minutes,
           policy_version_used, original_slot_status, reason, status,
           unit_kind_snapshot, route_kind, primary_approver_app_user_id,
           routed_department_id, routed_department_name
         ) values ($1::uuid, $2::uuid, '2026-12-11', 'SLOT_2', 2, 'Ra trưa', 'AM', '12:00', 15, 15, 1, 'OUT_OF_GRACE', 'Hop khach hang Dept A', 'PENDING', 'MARKETING', 'DEPARTMENT_HEAD', $3::uuid, $4::uuid, 'Marketing')`,
        [IDS.aeDeptA, STAFF_B.app, DEPT_HEAD_A.app, deptMkt],
      );

      // 4. CRM_DISPUTE (entryA1 on PRJ_A by QLDA_A, claimant STAFF_B; entryB1 on PRJ_B by QLDA_B, claimant STAFF_A)
      IDS.crmA = nextUuid();
      IDS.crmB = nextUuid();
      await client.query(
        `insert into public.crm_attribution_disputes (
           dispute_id, entry_id, claimant_app_user_id, current_entry_recruiter_id,
           status, reason, qlda_response_status
         ) values
           ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'OPEN', 'Khieu nai ghi nhan cong nhan Alpha', 'PENDING'),
           ($5::uuid, $6::uuid, $7::uuid, $8::uuid, 'OPEN', 'Khieu nai ghi nhan cong nhan Beta', 'PENDING')`,
        [IDS.crmA, entryA1, STAFF_B.app, REC_A, IDS.crmB, entryB1, STAFF_A.app, REC_B],
      );

      // 5. CHANGE_REQUEST (PRJ_A by QLDA_A, PRJ_A ENTRY_VOID by STAFF_A, PRJ_B by QLDA_B)
      IDS.crStaffA = nextUuid();
      IDS.crQldaA = nextUuid();
      IDS.crQldaB = nextUuid();
      await client.query(
        `insert into public.direct_entry_change_requests (request_id, proposer_user_id, state, version, idempotency_key, request_hash, reason_id)
         values
           ($1::uuid, $2::uuid, 'PENDING', 1, 'ah_cr_sa', repeat('a', 64), $3::uuid),
           ($4::uuid, $5::uuid, 'PENDING', 1, 'ah_cr_qa', repeat('b', 64), $3::uuid),
           ($6::uuid, $7::uuid, 'PENDING', 1, 'ah_cr_qb', repeat('c', 64), $3::uuid)`,
        [IDS.crStaffA, STAFF_A.app, reasonId, IDS.crQldaA, QLDA_A.app, IDS.crQldaB, QLDA_B.app],
      );
      await client.query(
        `insert into public.direct_entry_change_request_items (request_id, entry_id, target_kind, expected_version, proposal)
         values
           ($1::uuid, $2::uuid, 'ENTRY_VOID', 1, '{"reason":"Trung ho so"}'),
           ($3::uuid, $4::uuid, 'ENTRY_FIELD', 1, '{"display_name":"Updated Name A"}'),
           ($5::uuid, $6::uuid, 'ENTRY_FIELD', 1, '{"display_name":"Updated Name B"}')`,
        [IDS.crStaffA, entryA2, IDS.crQldaA, entryA1, IDS.crQldaB, entryB1],
      );

      // 6. WORK_REPORT (STAFF_A in TEAM_A, STAFF_B in TEAM_B)
      const tplId = nextUuid();
      const tplVerId = nextUuid();
      const asgnId = nextUuid();
      const obA = nextUuid();
      const obB = nextUuid();
      const subA = nextUuid();
      const subB = nextUuid();
      const revA = nextUuid();
      const revB = nextUuid();
      IDS.wrA = obA;
      IDS.wrB = obB;

      await client.query(
        `insert into public.work_report_templates (template_id, template_code, display_name, default_frequency, status, created_by_user_id)
         values ($1::uuid, 'AH_DAILY_TEST', 'Báo cáo ngày AH', 'DAILY', 'ACTIVE', $2::uuid)`,
        [tplId, ADMIN.app],
      );
      const minimalWrSchema = {
        version: "work-report-schema/1.0",
        sections: [
          {
            section_key: "daily_kpi",
            label: "Kết quả trong ngày",
            description: null,
            sort_order: 10,
            fields: [
              {
                field_key: "calls_made",
                section_key: "daily_kpi",
                sort_order: 10,
                label: "Số cuộc gọi",
                description: null,
                field_type: "integer",
                required: true,
                default_value: 0,
                validation: { min_value: 0, max_value: 10000, allow_zero: true },
                options: null,
                is_metric: true,
                metric_spec: {
                  metric_key: "calls_made",
                  unit: "cuộc",
                  aggregations: ["SUM", "AVG", "COUNT_VALID"],
                  null_policy: "EXCLUDE_FROM_AVG",
                  zero_policy: "INCLUDE_AS_ZERO",
                  compatible_group: "recruitment_daily_calls_made_v1",
                },
                is_dimension: false,
              },
            ],
          },
        ],
      };
      const minimalWrContract = {
        version: "work-report-metrics/1.0",
        metrics: [
          {
            metric_key: "calls_made",
            field_key: "calls_made",
            field_type: "integer",
            unit: "cuộc",
            aggregations: ["SUM", "AVG", "COUNT_VALID"],
            null_policy: "EXCLUDE_FROM_AVG",
            zero_policy: "INCLUDE_AS_ZERO",
            compatible_group: "recruitment_daily_calls_made_v1",
          },
        ],
      };
      await client.query(
        `insert into public.work_report_template_versions (
           version_id, template_id, version_no, status, requires_review,
           schema_json, metric_contract_json, schema_checksum, published_by_user_id, published_at
         ) values ($1::uuid, $2::uuid, 1, 'PUBLISHED', true, $3::jsonb, $4::jsonb, repeat('d', 64), $5::uuid, now())`,
        [tplVerId, tplId, JSON.stringify(minimalWrSchema), JSON.stringify(minimalWrContract), ADMIN.app],
      );
      await client.query(
        `update public.work_report_templates set current_published_version_id = $1::uuid where template_id = $2::uuid`,
        [tplVerId, tplId],
      );
      await client.query(
        `insert into public.work_report_assignments (
           assignment_id, template_id, template_version_id, target_kind, target_team_id,
           frequency, effective_from, assigned_by_user_id
         ) values ($1::uuid, $2::uuid, $3::uuid, 'TEAM', $4::uuid, 'DAILY', '2026-01-01', $5::uuid)`,
        [asgnId, tplId, tplVerId, TEAM_A, ADMIN.app],
      );
      await client.query(
        `insert into public.work_report_obligations (
           obligation_id, template_id, template_version_id, assignment_id, assignee_app_user_id,
           snapshot_team_id, snapshot_team_code, snapshot_team_display_name,
           period_type, period_key, period_start_date, period_end_date, due_at, obligation_status
         ) values
           ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, 'TEAM_AH_A', 'Nhóm Alpha', 'DAILY', '2026-12-10', '2026-12-10', '2026-12-10', now() + interval '1 day', 'ACTIVE'),
           ($7::uuid, $2::uuid, $3::uuid, $4::uuid, $8::uuid, $9::uuid, 'TEAM_AH_B', 'Nhóm Beta', 'DAILY', '2026-12-10', '2026-12-10', '2026-12-10', now() + interval '1 day', 'ACTIVE')`,
        [obA, tplId, tplVerId, asgnId, STAFF_A.app, TEAM_A, obB, STAFF_B.app, TEAM_B],
      );
      await client.query(
        `insert into public.work_report_submissions (
           submission_id, obligation_id, template_id, template_version_id, assignee_app_user_id,
           submitted_by_user_id, submitted_team_id, state, first_submitted_at, latest_submitted_at, version
         ) values
           ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $5::uuid, $6::uuid, 'PENDING_REVIEW', now(), now(), 1),
           ($7::uuid, $8::uuid, $3::uuid, $4::uuid, $9::uuid, $9::uuid, $10::uuid, 'PENDING_REVIEW', now(), now(), 1)`,
        [subA, obA, tplId, tplVerId, STAFF_A.app, TEAM_A, subB, obB, STAFF_B.app, TEAM_B],
      );
      await client.query(
        `insert into public.work_report_submission_revisions (
           revision_id, submission_id, obligation_id, template_version_id, revision_no,
           payload_json, payload_checksum, created_by_user_id
         ) values
           ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 1, '{}', repeat('e', 64), $5::uuid),
           ($6::uuid, $7::uuid, $8::uuid, $4::uuid, 1, '{}', repeat('f', 64), $9::uuid)`,
        [revA, subA, obA, tplVerId, STAFF_A.app, revB, subB, obB, STAFF_B.app],
      );
      await client.query(
        `update public.work_report_submissions set current_revision_id = case when submission_id = $1::uuid then $2::uuid else $3::uuid end where submission_id in ($1::uuid, $4::uuid)`,
        [subA, revA, revB, subB],
      );
    });

    after(async () => {
      if (client) await client.end().catch(() => {});
      if (admin) await admin.end().catch(() => {});
      if (serverStarted) {
        spawnSync(pgCtl, ["-D", dataDir, "-m", "immediate", "stop"], { stdio: "ignore", windowsHide: true });
      }
      if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    });

    it("1. enforces 0 CR bytes, service_role-only RPC ACLs, and 0 grants on internal helpers", async () => {
      const migPath = path.join(MIGRATION_DIR, "20261215140000_approval_hub_phase1_inbox_facade.sql");
      const rawBuf = await readFile(migPath);
      assert.equal(rawBuf.includes(13), false, "#351 must have 0 CR bytes");

      for (const sig of [
        "public.approval_hub_list_inbox_v1(text, uuid, text, text, text, text, integer, integer, uuid)",
        "public.approval_hub_get_counts_v1(text, uuid)",
      ]) {
        const { rows: [row] } = await client.query(
          `select p.prosecdef,
                  ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as sp_ok,
                  pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                  pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                  pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                  pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
             from pg_catalog.pg_proc p
            where p.oid = $1::pg_catalog.regprocedure`,
          [sig],
        );
        assert.deepEqual(row, {
          prosecdef: true,
          sp_ok: true,
          pub_exec: false,
          anon_exec: false,
          auth_exec: false,
          svc_exec: true,
        });
      }

      for (const sig of [
        "public.approval__internal_assert_internal_actor(text, uuid)",
        "public.approval__internal_user_summary(uuid)",
        "public.approval__internal_inbox_rows(uuid, uuid, text, text, text)",
      ]) {
        const { rows: [row] } = await client.query(
          `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                  pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                  pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                  pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
             from pg_catalog.pg_proc p
            where p.oid = $1::pg_catalog.regprocedure`,
          [sig],
        );
        assert.deepEqual(row, {
          pub_exec: false,
          anon_exec: false,
          auth_exec: false,
          svc_exec: false,
        });
      }
    });

    it("2. blocks Partner, Worker, disabled, and mismatched actors (42501) and rejects bad query args (22023)", async () => {
      for (const [label, actor] of [
        ["Partner account", PARTNER_U],
        ["Worker account", WORKER_U],
        ["Disabled account", DISABLED_U],
        ["Mismatched auth_subject", { auth: STAFF_A.auth, app: STAFF_B.app }],
        ["Malformed auth_subject", { auth: "not-a-uuid", app: STAFF_A.app }],
      ]) {
        await expectServiceRpcError(
          client,
          "approval_hub_get_counts_v1",
          [actor.auth, actor.app],
          ["text", "uuid"],
          "42501",
          `${label} counts`,
        );
        await expectServiceRpcError(
          client,
          "approval_hub_list_inbox_v1",
          [actor.auth, actor.app, "ACTION_REQUIRED", null, null, null, 50, 0],
          ["text", "uuid", "text", "text", "text", "text", "integer", "integer"],
          "42501",
          `${label} inbox`,
        );
      }

      for (const badOpts of [
        { tab: "UNKNOWN_TAB" },
        { source_kind: "INVALID_KIND" },
        { project_id: "bad project!" },
        { limit: 0 },
        { limit: 101 },
        { offset: -1 },
      ]) {
        await expectServiceRpcError(
          client,
          "approval_hub_list_inbox_v1",
          [
            STAFF_A.auth,
            STAFF_A.app,
            badOpts.tab ?? "ACTION_REQUIRED",
            badOpts.source_kind ?? null,
            badOpts.project_id ?? null,
            null,
            badOpts.limit ?? 50,
            badOpts.offset ?? 0,
          ],
          ["text", "uuid", "text", "text", "text", "text", "integer", "integer"],
          "22023",
          `Invalid query ${JSON.stringify(badOpts)}`,
        );
      }
    });

    it("3. regular HRP employee sees ONLY own submitted items on MY_SUBMITTED and ZERO on ACTION_REQUIRED / MONITORING", async () => {
      const counts = await getCounts(client, STAFF_A);
      assert.equal(counts.action_required_total, 0);
      assert.equal(counts.monitoring_total, 0);
      assert.equal(counts.my_submitted_open, 5);
      assert.deepEqual(counts.by_source, {
        SALARY_ADVANCE: 0,
        LEAVE_REQUEST: 0,
        ATTENDANCE_EXPLANATION: 0,
        CRM_DISPUTE: 0,
        CHANGE_REQUEST: 0,
        WORK_REPORT: 0,
        PROCUREMENT_EXPENSE: 0,
        STAFF_SALARY_ADVANCE: 0,
        WORKDAY_RECONCILIATION: 0,
        WORKER_DISPUTE: 0,
      });

      const ar = await listInbox(client, STAFF_A, { tab: "ACTION_REQUIRED" });
      assert.equal(ar.total_count, 0);
      assert.equal(ar.items.length, 0);

      const mon = await listInbox(client, STAFF_A, { tab: "MONITORING" });
      assert.equal(mon.total_count, 0);
      assert.equal(mon.items.length, 0);

      const mine = await listInbox(client, STAFF_A, { tab: "MY_SUBMITTED" });
      assert.equal(mine.total_count, 5);
      const mineIds = new Set(mine.items.map((i) => i.source_id));
      assert.deepEqual(mineIds, new Set([IDS.lvA, IDS.aeA, IDS.wrA, IDS.crStaffA, IDS.crmB]));
      for (const item of mine.items) {
        assert.equal(item.action_required, false);
        assert.deepEqual(item.quick_actions, []);
        assert.match(item.created_at, ISO_MS_UTC_RE);
        assert.match(item.updated_at, ISO_MS_UTC_RE);
      }

      // Ensure 0 raw CCCD or phone leakage in JSON output
      const rawJson = JSON.stringify(mine);
      assert.equal(rawJson.includes("001200990001"), false);
      assert.equal(rawJson.includes("0988777666"), false);
    });

    it("4. Team Leader A & Dept Head A see ONLY assigned unit items with zero cross-team / cross-dept leakage", async () => {
      const tlCounts = await getCounts(client, TL_A);
      assert.equal(tlCounts.by_source.LEAVE_REQUEST, 1);
      assert.equal(tlCounts.by_source.ATTENDANCE_EXPLANATION, 1);
      assert.equal(tlCounts.by_source.WORK_REPORT, 1);
      assert.equal(tlCounts.by_source.CHANGE_REQUEST, 2);
      assert.equal(tlCounts.by_source.SALARY_ADVANCE, 0);
      assert.equal(tlCounts.by_source.CRM_DISPUTE, 0);
      assert.equal(tlCounts.action_required_total, 5);

      const tlInbox = await listInbox(client, TL_A, { tab: "ACTION_REQUIRED" });
      const tlIds = new Set(tlInbox.items.map((i) => i.source_id));
      assert.deepEqual(tlIds, new Set([IDS.lvA, IDS.aeA, IDS.wrA, IDS.crQldaA, IDS.crStaffA]));
      assert.equal(tlIds.has(IDS.lvB), false);
      assert.equal(tlIds.has(IDS.aeB), false);
      assert.equal(tlIds.has(IDS.wrB), false);
      assert.equal(tlIds.has(IDS.crQldaB), false);
      for (const item of tlInbox.items) {
        assert.equal(item.action_required, true);
        assert.deepEqual(item.quick_actions, ["APPROVE", "REJECT"]);
      }

      const dhInbox = await listInbox(client, DEPT_HEAD_A, { tab: "ACTION_REQUIRED" });
      const dhIds = new Set(dhInbox.items.map((i) => i.source_id));
      assert.deepEqual(dhIds, new Set([IDS.lvDeptA, IDS.aeDeptA]));
      assert.equal(dhIds.has(IDS.lvA), false);
      assert.equal(dhIds.has(IDS.lvB), false);
    });

    it("5. Project Accountant A & QLDA A see ONLY assigned project items with zero cross-project leakage", async () => {
      const acctCounts = await getCounts(client, ACCT_A);
      assert.equal(acctCounts.action_required_total, 1);
      assert.equal(acctCounts.by_source.SALARY_ADVANCE, 1);
      assert.equal(acctCounts.monitoring_total, 1);

      const acctInbox = await listInbox(client, ACCT_A, { tab: "ACTION_REQUIRED" });
      assert.equal(acctInbox.items.length, 1);
      assert.equal(acctInbox.items[0].source_id, IDS.saA);
      assert.equal(acctInbox.items[0].project_id, PRJ_A);
      assert.equal(acctInbox.items[0].amount_vnd, "1500000");
      assert.deepEqual(acctInbox.items[0].quick_actions, ["APPROVE", "REJECT"]);

      const qldaCounts = await getCounts(client, QLDA_A);
      assert.equal(qldaCounts.action_required_total, 1);
      assert.equal(qldaCounts.by_source.CRM_DISPUTE, 1);
      assert.equal(qldaCounts.my_submitted_open, 2);

      const qldaAr = await listInbox(client, QLDA_A, { tab: "ACTION_REQUIRED" });
      assert.equal(qldaAr.items.length, 1);
      assert.equal(qldaAr.items[0].source_id, IDS.crmA);
      assert.equal(qldaAr.items[0].project_id, PRJ_A);
      assert.deepEqual(qldaAr.items[0].quick_actions, ["QLDA_HANDLED", "QLDA_DECLINED"]);
      assert.equal(qldaAr.items[0].deep_link_path, "/direct-entry/workers?tab=crm-handoff");

      const qldaMon = await listInbox(client, QLDA_A, { tab: "MONITORING" });
      const qldaMonIds = new Set(qldaMon.items.map((i) => i.source_id));
      assert.deepEqual(qldaMonIds, new Set([IDS.saA, IDS.crmA, IDS.crQldaA, IDS.crStaffA]));
      assert.equal(qldaMonIds.has(IDS.saB), false);
      assert.equal(qldaMonIds.has(IDS.crmB), false);
      assert.equal(qldaMonIds.has(IDS.crQldaB), false);
    });

    it("6. Full Admin sees company-wide MONITORING across all 6 sources, filters, search, and pagination", async () => {
      const adminCounts = await getCounts(client, ADMIN);
      const sumBySource = Object.values(adminCounts.by_source).reduce((a, b) => a + b, 0);
      assert.equal(adminCounts.action_required_total, sumBySource);
      // Full Admin sees all 15 seeded items across all 6 sources in MONITORING
      assert.equal(adminCounts.monitoring_total, 15);
      // Full Admin cannot approve SALARY_ADVANCE (accountant-only), so by_source.SALARY_ADVANCE = 0
      assert.equal(adminCounts.by_source.SALARY_ADVANCE, 0);

      const monAll = await listInbox(client, ADMIN, { tab: "MONITORING" });
      assert.equal(monAll.total_count, 15);
      const sourceKinds = new Set(monAll.items.map((i) => i.source_kind));
      assert.deepEqual(
        sourceKinds,
        new Set([
          "SALARY_ADVANCE",
          "LEAVE_REQUEST",
          "ATTENDANCE_EXPLANATION",
          "CRM_DISPUTE",
          "CHANGE_REQUEST",
          "WORK_REPORT",
        ]),
      );

      // Project filter
      const prjAOnly = await listInbox(client, ADMIN, { tab: "MONITORING", project_id: PRJ_A });
      assert.ok(prjAOnly.total_count >= 4);
      for (const item of prjAOnly.items) {
        assert.equal(item.project_id, PRJ_A);
      }

      // Source kind filter + search
      const searchSa = await listInbox(client, ADMIN, {
        tab: "MONITORING",
        source_kind: "SALARY_ADVANCE",
        search: "Beta",
      });
      assert.equal(searchSa.total_count, 1);
      assert.equal(searchSa.items[0].source_id, IDS.saB);

      // Pagination
      const p1 = await listInbox(client, ADMIN, { tab: "MONITORING", limit: 5, offset: 0 });
      assert.equal(p1.items.length, 5);
      assert.equal(p1.has_more, true);
      const p3 = await listInbox(client, ADMIN, { tab: "MONITORING", limit: 5, offset: 10 });
      assert.equal(p3.items.length, 5);
      assert.equal(p3.has_more, false);
    });
  },
);
