/**
 * Real PostgreSQL 18 DB integration test for `public.direct_entry_reporting_overview`:
 *   1. `all` scope (`entry_admin @ ALL`, `report_analytics_view @ ALL`) + `change_review @ ALL` denial
 *   2. Overlapping `team` U `managed` U `recruited` deduplication + independent `scope_counts` (`null` ungranted, `0` granted-empty)
 *   3. >1,000 rows (`1,150` rows exact) in a single scope with zero `LIMIT 1000` truncation
 *   4. Authorized-empty `0` / `null` / `[]` JSON contract
 *   5. Unauthorized / disabled / non-authz-managed / partner / worker / revoked `42501` + `22023` + `service_role`-only ACL
 *   6. All 3 recruitment channels (`hrp_direct`, `hrp_ctv`, `vendor`)
 *   7. Pre-period hire still working at `as_of_date` + WF-02 `period_balance` parity
 *   8. Direct `retention_7d` parity against `direct_entry_workforce_reporting_scoped(mode='full').retention.checkpoints.d7`
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

let seq = 1;
let codeSeq = 1;
function nextUuid() {
  return `99700000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}

function binary(name) {
  const binDir =
    process.env.P3_1_W02A_PG_BIN ??
    (process.platform === "win32" ? "C:\\Program Files\\PostgreSQL\\18\\bin" : "");
  const candidate = binDir
    ? path.join(binDir, `${name}${process.platform === "win32" ? ".exe" : ""}`)
    : name;
  const result = spawnSync(candidate, ["--version"], {
    encoding: "utf8",
    windowsHide: true,
  });
  return result.error ? null : candidate;
}

function runBin(file, args, { ignoreOutput = false, logFile = null } = {}) {
  const result = spawnSync(file, args, {
    encoding: "utf8",
    windowsHide: true,
    ...(ignoreOutput ? { stdio: "ignore" } : {}),
  });
  if (result.status !== 0) {
    let extraLog = "";
    if (logFile) {
      try {
        extraLog = readFileSync(logFile, "utf8");
      } catch {
        // log file may not exist yet
      }
    }
    assert.equal(
      result.status,
      0,
      `${path.basename(file)} failed:\n${result.stderr || result.stdout || extraLog}`,
    );
  }
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
  return port;
}

async function connect(port, appName, database = "postgres") {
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

function workerDetails(name) {
  const optional = { state: "unknown" };
  return {
    display_name: name,
    date_of_birth: optional,
    national_id: optional,
    address: optional,
    phone: optional,
  };
}

describe("Reporting Overview RPC (PG18 Integration)", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let db = null;

  let TEAM_A;
  let TEAM_B;
  let TEAM_EMPTY;
  let TEAM_LARGE;
  let TEAM_VENDOR;

  let REC_A;
  let REC_A2;
  let REC_B;
  let REC_VND;
  let REC_PM_ONLY;
  let REC_LARGE;

  let PRJ_M = "prj_ov_managed";
  let PRJ_O = "prj_ov_other";
  let PRJ_L = "prj_ov_large";

  let VENDOR_ID = "vnd_ov_1";
  let COLLAB_ID = "ctv_ov_1";

  let DEPT_OPS;
  let GRP_ADMIN;
  let GRP_HR_OP;
  let GRP_RECRUITER;
  let GRP_TEAM_A_VIEW;

  let ACTOR_ADMIN;
  let ACTOR_BOD_VIEW;
  let ACTOR_COMBO; // TL(TEAM_A) + PM(PRJ_M) + Recruiter(REC_A)
  let ACTOR_PM_REC; // PM(PRJ_M) + Recruiter(REC_B) — no team grant
  let ACTOR_TEAM_ONLY; // entry_team @ TEAM_EMPTY (0 rows)
  let ACTOR_CHANGE_REVIEW; // change_review @ ALL only -> must be 42501
  let ACTOR_HR_OP; // HR_OPERATOR -> must be 42501
  let ACTOR_DISABLED;
  let ACTOR_UNMANAGED;
  let ACTOR_PARTNER;
  let ACTOR_WORKER;
  let ACTOR_TEAM_LARGE;

  async function callOverview(actor, { from = null, to = null, provider = "all" } = {}) {
    await db.query("begin; set local statement_timeout = '15s'; set local role service_role");
    try {
      const res = await db.query(
        "select public.direct_entry_reporting_overview($1::uuid, $2::uuid, $3::date, $4::date, $5::text) as payload",
        [actor.auth, actor.app, from, to, provider],
      );
      await db.query("commit");
      return res.rows[0].payload;
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }
  }

  async function callWorkforceFull(actor, filters = {}) {
    await db.query("begin; set local statement_timeout = '15s'; set local role service_role");
    try {
      const res = await db.query(
        "select public.direct_entry_workforce_reporting_scoped($1::uuid, $2::uuid, $3::jsonb) as payload",
        [actor.auth, actor.app, JSON.stringify({ ...filters, mode: "full" })],
      );
      await db.query("commit");
      return res.rows[0].payload;
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }
  }

  async function seedActor({ name, enabled = true, authzManaged = true }) {
    const auth = nextUuid();
    const app = nextUuid();
    await db.query("insert into auth.users (id) values ($1::uuid)", [auth]);
    await db.query(
      "insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version) values ($1::uuid, $2::uuid, $3, $4, $5, 1)",
      [app, auth, name, enabled, authzManaged],
    );
    return { auth, app };
  }

  async function addGroupMember(groupId, appUserId) {
    await db.query(
      "insert into public.authz_user_group_members (group_id, app_user_id, source_kind, is_protected, reason, assigned_by_app_user_id) values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', false, 'test seed', $3::uuid)",
      [groupId, appUserId, ACTOR_ADMIN.app],
    );
  }

  async function seedEntry({
    projectId,
    firstWorkDate,
    recruiterId,
    teamId,
    providerType = "hrp",
    vendorId = null,
    collaboratorId = null,
    laborType = "TEMPORARY",
    submitted = true,
    existingSubmissionId = null,
    deletedAt = null,
    voidedAt = null,
    events = [],
  }) {
    const entryId = nextUuid();
    const subId = existingSubmissionId ?? nextUuid();
    const candId = nextUuid();
    const code = `hrp-2026-${String(900000 + codeSeq++).slice(-6)}`;
    await db.query("begin");
    try {
      await db.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
      if (!existingSubmissionId) {
        await db.query(
          "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at, version) values ($1::uuid, $2::uuid, 'DRAFT', null, 1)",
          [subId, ACTOR_ADMIN.app],
        );
      }
      let voidReasonId = null;
      if (voidedAt !== null) {
        voidReasonId = nextUuid();
        await db.query(
          "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'void test entry')",
          [voidReasonId, ACTOR_ADMIN.app],
        );
      }
      await db.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
           employee_code, worker_details, recruiter_id, team_id, provider_type, vendor_id,
           collaborator_id, labor_type, deleted_at, voided_at, voided_by_user_id, void_reason_id
         ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date, $7, $8::jsonb, $9::uuid, $10::uuid, $11, $12, $13, $14, $15::timestamptz, $16::timestamptz, $17::uuid, $18::uuid)`,
        [
          entryId,
          subId,
          candId,
          ACTOR_ADMIN.app,
          projectId,
          firstWorkDate,
          code,
          JSON.stringify(workerDetails(`Worker ${code}`)),
          recruiterId,
          teamId,
          providerType,
          vendorId,
          collaboratorId,
          laborType,
          deletedAt,
          voidedAt,
          voidedAt !== null ? ACTOR_ADMIN.app : null,
          voidReasonId,
        ],
      );
      if (submitted) {
        await db.query(
          "update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = 2 where submission_id = $1::uuid",
          [subId],
        );
      }
      let version = 1;
      let prevEventId = null;
      for (const ev of events) {
        const reasonId = nextUuid();
        const eventId = nextUuid();
        await db.query(
          "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'overview test event')",
          [reasonId, ACTOR_ADMIN.app],
        );
        await db.query(
          `insert into public.direct_entry_employment_status_events (
             event_id, entry_id, status, effective_date, leave_date, leave_reason_text,
             version, actor_user_id, reason_id, supersedes_event_id
           ) values ($1::uuid, $2::uuid, $3, $4::date, $5::date, $6, $7, $8::uuid, $9::uuid, $10::uuid)`,
          [
            eventId,
            entryId,
            ev.status,
            ev.effectiveDate,
            ev.status === "OFF" ? ev.effectiveDate : null,
            ev.status === "OFF" ? "test leave" : null,
            version++,
            ACTOR_ADMIN.app,
            reasonId,
            ev.supersedesPrev ? prevEventId : null,
          ],
        );
        prevEventId = eventId;
      }
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }
    return { entryId, subId };
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb/pg_ctl must be available");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "reporting-overview-pg-"));
    pgData = path.join(tmpDir, "data");
    pgLog = path.join(tmpDir, "pg.log");
    port = await freePort();

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--no-locale"], {
      ignoreOutput: true,
    });
    runBin(
      pgCtl,
      [
        "-D",
        pgData,
        "-l",
        pgLog,
        "-w",
        "-o",
        `-F -h 127.0.0.1 -p ${port} ${process.platform === "win32" ? "" : '-k "" '}-c deadlock_timeout=100ms -c log_min_messages=warning`,
        "start",
      ],
      { ignoreOutput: true, logFile: pgLog },
    );
    started = true;

    const admin = await connect(port, "reporting-overview-admin");
    clients.push(admin);
    await admin.query("drop database if exists reporting_overview_test");
    await admin.query("create database reporting_overview_test");
    await admin.end();

    db = await connect(port, "reporting-overview-test", "reporting_overview_test");
    clients.push(db);

    await db.query(
      "create role anon nologin; create role authenticated nologin;" +
        " create role service_role nologin bypassrls;" +
        " create schema auth; create table auth.users (id uuid primary key, email text);" +
        " create table public.schema_migrations (version text primary key, checksum text not null, applied_at timestamptz not null default now());",
    );

    const migNames = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    assert.ok(
      migNames.length >= 280 && migNames.includes("20261202160000_reporting_overview_api_rpc.sql"),
      "expected at least 280 migrations including #280",
    );
    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: `postgres://postgres@127.0.0.1:${port}/reporting_overview_test` }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });

    // Seed master data
    TEAM_A = nextUuid();
    TEAM_B = nextUuid();
    TEAM_EMPTY = nextUuid();
    TEAM_LARGE = nextUuid();
    await db.query(
      `insert into public.teams (team_id, code, display_name, active) values
         ($1::uuid, 'TEAM_OV_A', 'Team Overview A', true),
         ($2::uuid, 'TEAM_OV_B', 'Team Overview B', true),
         ($3::uuid, 'TEAM_OV_EMPTY', 'Team Overview Empty', true),
         ($4::uuid, 'TEAM_OV_LARGE', 'Team Overview Large', true)`,
      [TEAM_A, TEAM_B, TEAM_EMPTY, TEAM_LARGE],
    );
    const { rows: [sysVnd] } = await db.query(
      `insert into public.teams (code, display_name, active)
       values ('__system_vendor__', 'Vendor', true)
       on conflict (code) do update set display_name = excluded.display_name
       returning team_id`,
    );
    TEAM_VENDOR = sysVnd.team_id;

    await db.query(
      `insert into public.direct_entry_projects (project_id, display_name, active) values
         ($1, 'Project Managed OV', true),
         ($2, 'Project Other OV', true),
         ($3, 'Project Large OV', true)`,
      [PRJ_M, PRJ_O, PRJ_L],
    );

    await db.query(
      "insert into public.vendors (vendor_id, display_name, active) values ($1, 'Vendor OV', true)",
      [VENDOR_ID],
    );
    await db.query(
      "insert into public.collaborators (collaborator_id, display_name, active) values ($1, 'CTV OV One', true)",
      [COLLAB_ID],
    );

    REC_A = nextUuid();
    REC_A2 = nextUuid();
    REC_B = nextUuid();
    REC_VND = nextUuid();
    REC_PM_ONLY = nextUuid();
    REC_LARGE = nextUuid();
    await db.query(
      `insert into public.recruiters (recruiter_id, display_name, active) values
         ($1::uuid, 'Recruiter OV A', true),
         ($2::uuid, 'Recruiter OV A2', true),
         ($3::uuid, 'Recruiter OV B', true),
         ($4::uuid, 'Recruiter OV Vendor', true),
         ($5::uuid, 'Recruiter OV PM', true),
         ($6::uuid, 'Recruiter OV Large', true)`,
      [REC_A, REC_A2, REC_B, REC_VND, REC_PM_ONLY, REC_LARGE],
    );
    await db.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, vendor_id, valid_from, is_current) values
         ($1::uuid, 'hrp', null, '2020-01-01', true),
         ($2::uuid, 'hrp', null, '2020-01-01', true),
         ($3::uuid, 'hrp', null, '2020-01-01', true),
         ($4::uuid, 'vendor', $7, '2020-01-01', true),
         ($5::uuid, 'hrp', null, '2020-01-01', true),
         ($6::uuid, 'hrp', null, '2020-01-01', true)`,
      [REC_A, REC_A2, REC_B, REC_VND, REC_PM_ONLY, REC_LARGE, VENDOR_ID],
    );
    await db.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values
         ($1::uuid, $6::uuid, '2020-01-01', true),
         ($2::uuid, $6::uuid, '2020-01-01', true),
         ($3::uuid, $7::uuid, '2020-01-01', true),
         ($4::uuid, $7::uuid, '2020-01-01', true),
         ($5::uuid, $8::uuid, '2020-01-01', true)`,
      [REC_A, REC_A2, REC_B, REC_PM_ONLY, REC_LARGE, TEAM_A, TEAM_B, TEAM_LARGE],
    );
    await db.query(
      `insert into public.recruiter_aliases (recruiter_id, reporting_key, valid_from) values
         ($1::uuid, 'recruiter ov a', '2020-01-01'),
         ($2::uuid, 'recruiter ov a2', '2020-01-01'),
         ($3::uuid, 'recruiter ov b', '2020-01-01'),
         ($4::uuid, 'recruiter ov vendor', '2020-01-01'),
         ($5::uuid, 'recruiter ov pm', '2020-01-01'),
         ($6::uuid, 'recruiter ov large', '2020-01-01')`,
      [REC_A, REC_A2, REC_B, REC_VND, REC_PM_ONLY, REC_LARGE],
    );

    // Bootstrap Owner Admin first (to satisfy FK on authz_user_groups / members)
    const adminAuth = nextUuid();
    const adminApp = nextUuid();
    await db.query("insert into auth.users (id) values ($1::uuid)", [adminAuth]);
    await db.query(
      "insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version) values ($1::uuid, $2::uuid, 'Admin OV', true, true, 1)",
      [adminApp, adminAuth],
    );
    ACTOR_ADMIN = { auth: adminAuth, app: adminApp };

    const { rows: depts } = await db.query(
      "select department_id, system_key from public.organization_departments where is_active = true",
    );
    const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
    DEPT_OPS = deptByKey.RECRUITMENT;

    const { rows: groups } = await db.query(
      "select group_id, code from public.authz_user_groups where active = true",
    );
    const byCode = Object.fromEntries(groups.map((g) => [g.code, g.group_id]));
    GRP_ADMIN = byCode.SYSTEM_ADMIN;
    GRP_HR_OP = byCode.HR_CATALOG_OPERATOR;
    GRP_RECRUITER = byCode.RECRUITER_OPERATIONS;

    await db.query(
      "insert into public.authz_user_group_members (group_id, app_user_id, source_kind, is_protected, protected_reason, reason, assigned_by_app_user_id) values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', true, 'PROTECTED_OWNER_ADMIN', 'owner seed', $2::uuid)",
      [GRP_ADMIN, ACTOR_ADMIN.app],
    );

    const makeTeamGroup = async (code, name, teamId, caps) => {
      const gid = nextUuid();
      await db.query(
        "insert into public.authz_user_groups (group_id, department_id, code, name, description, team_id, active) values ($1::uuid, $2::uuid, $3, $4, $4, $5::uuid, true)",
        [gid, DEPT_OPS, code, name, teamId],
      );
      for (const cap of caps) {
        await db.query(
          "insert into public.authz_user_group_capabilities (group_id, capability, reason, granted_by_app_user_id) values ($1::uuid, $2, 'test seed', $3::uuid)",
          [gid, cap, ACTOR_ADMIN.app],
        );
      }
      return gid;
    };

    GRP_TEAM_A_VIEW = await makeTeamGroup("OV_TEAM_EMPTY", "OV Team Empty", TEAM_EMPTY, ["entry_team"]);
    const grpTeamLarge = await makeTeamGroup("OV_TEAM_LARGE", "OV Team Large", TEAM_LARGE, ["entry_team"]);
    const grpTeamChangeReview = await makeTeamGroup("OV_TEAM_CR_ONLY", "OV Team Change Review", TEAM_EMPTY, ["change_review"]);

    // Seed actors
    ACTOR_BOD_VIEW = await seedActor({ name: "System Admin Member OV" });
    await addGroupMember(GRP_ADMIN, ACTOR_BOD_VIEW.app);

    ACTOR_CHANGE_REVIEW = await seedActor({ name: "Change Review Only OV" });
    await addGroupMember(grpTeamChangeReview, ACTOR_CHANGE_REVIEW.app);

    ACTOR_HR_OP = await seedActor({ name: "HR Operator OV" });
    await addGroupMember(GRP_HR_OP, ACTOR_HR_OP.app);

    ACTOR_TEAM_ONLY = await seedActor({ name: "Team Empty OV" });
    await addGroupMember(GRP_TEAM_A_VIEW, ACTOR_TEAM_ONLY.app);

    ACTOR_TEAM_LARGE = await seedActor({ name: "Team Large OV" });
    await addGroupMember(grpTeamLarge, ACTOR_TEAM_LARGE.app);

    ACTOR_COMBO = await seedActor({ name: "Combo TL PM Recruiter" });
    await addGroupMember(GRP_RECRUITER, ACTOR_COMBO.app);
    await db.query(
      "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2020-01-01', true)",
      [ACTOR_COMBO.app, REC_A],
    );
    await db.query(
      "insert into public.direct_entry_team_leader_assignments (team_id, leader_app_user_id, leader_recruiter_id, valid_from, is_current) values ($1::uuid, $2::uuid, $3::uuid, '2020-01-01', true)",
      [TEAM_A, ACTOR_COMBO.app, REC_A],
    );
    await db.query(
      "insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current) values ($1, $2::uuid, '2020-01-01', true)",
      [PRJ_M, REC_A],
    );

    ACTOR_PM_REC = await seedActor({ name: "PM + Recruiter OV" });
    await addGroupMember(GRP_RECRUITER, ACTOR_PM_REC.app);
    await db.query(
      "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2020-01-01', true)",
      [ACTOR_PM_REC.app, REC_B],
    );
    await db.query(
      "insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current) values ($1, $2::uuid, '2020-01-01', true)",
      [PRJ_M, REC_B],
    );

    ACTOR_DISABLED = await seedActor({ name: "Disabled OV", enabled: false });
    await addGroupMember(GRP_ADMIN, ACTOR_DISABLED.app);

    ACTOR_UNMANAGED = await seedActor({ name: "Unmanaged OV", enabled: true, authzManaged: false });

    ACTOR_PARTNER = await seedActor({ name: "Partner OV" });
    await db.query(
      `update public.partner_accounts
          set app_user_id = $1::uuid,
              username = 'vnd_ov_1',
              account_state = 'ACTIVE_MUST_CHANGE_PASSWORD',
              must_change_password = true,
              activated_at = now()
        where vendor_id = $2`,
      [ACTOR_PARTNER.app, VENDOR_ID],
    );

    ACTOR_WORKER = await seedActor({ name: "Worker OV" });
    await db.query(
      `insert into public.worker_accounts (
         worker_account_id, cccd_normalized, cccd_last4, internal_login_code, app_user_id, display_name, account_state, activated_at
       ) values ($1::uuid, '099000000001', '0001', 'nld_00000000000000000000000000000001', $2::uuid, 'Worker OV', 'ACTIVE', now())`,
      [nextUuid(), ACTOR_WORKER.app],
    );

    // Seed dataset for period [2026-10-01, 2026-10-20] (as_of = 2026-10-20):
    // E1: TEAM_A + PRJ_M + REC_A (overlaps all 3 for ACTOR_COMBO; managed-only for ACTOR_PM_REC), hrp_direct, hired 2026-10-05, ON 2026-10-05 (d7=10-12 <= 10-20 -> retained)
    const { subId: subE1 } = await seedEntry({
      projectId: PRJ_M,
      firstWorkDate: "2026-10-05",
      recruiterId: REC_A,
      teamId: TEAM_A,
      providerType: "hrp",
      laborType: "TEMPORARY",
      events: [{ status: "ON", effectiveDate: "2026-10-05" }],
    });
    // E2: TEAM_A + PRJ_O + REC_A2 (team only for ACTOR_COMBO), hrp_ctv, hired 2026-10-05, UNCONFIRMED 2026-10-05 -> ON 2026-10-10 -> OFF 2026-10-15 (d7=10-17 <= 10-20, exited 10-15 <= 10-17 -> exited)
    await seedEntry({
      projectId: PRJ_O,
      firstWorkDate: "2026-10-05",
      recruiterId: REC_A2,
      teamId: TEAM_A,
      providerType: "hrp",
      collaboratorId: COLLAB_ID,
      laborType: "PERMANENT",
      events: [
        { status: "UNCONFIRMED", effectiveDate: "2026-10-05" },
        { status: "ON", effectiveDate: "2026-10-10" },
        { status: "OFF", effectiveDate: "2026-10-15" },
      ],
    });
    // E3: TEAM_VENDOR + PRJ_M + REC_VND (managed only for ACTOR_COMBO & ACTOR_PM_REC), vendor, hired 2026-10-15, ON 2026-10-15 (d7=10-22 > 10-20 -> immature!)
    await seedEntry({
      projectId: PRJ_M,
      firstWorkDate: "2026-10-15",
      recruiterId: REC_VND,
      teamId: TEAM_VENDOR,
      providerType: "vendor",
      vendorId: VENDOR_ID,
      laborType: "TEMPORARY",
      events: [{ status: "ON", effectiveDate: "2026-10-15" }],
    });
    // E4: TEAM_A + PRJ_O + REC_A (team + recruited for ACTOR_COMBO), hrp_direct, hired 2026-10-12, UNCONFIRMED 2026-10-12 (waiting)
    await seedEntry({
      projectId: PRJ_O,
      firstWorkDate: "2026-10-12",
      recruiterId: REC_A,
      teamId: TEAM_A,
      providerType: "hrp",
      laborType: "TEMPORARY",
      events: [{ status: "UNCONFIRMED", effectiveDate: "2026-10-12" }],
    });
    // E5: Pre-period hire (2026-09-20) in TEAM_A + PRJ_O + REC_A2, still ON at as_of=2026-10-20 (excluded from hired_in_period_count, INCLUDED in snapshot working_count & retention!)
    // Includes superseded OFF -> corrected to ON 2026-09-22.
    await seedEntry({
      projectId: PRJ_O,
      firstWorkDate: "2026-09-20",
      recruiterId: REC_A2,
      teamId: TEAM_A,
      providerType: "hrp",
      laborType: "PERMANENT",
      events: [
        { status: "UNCONFIRMED", effectiveDate: "2026-09-20" },
        { status: "ON", effectiveDate: "2026-09-20", supersedesPrev: true },
      ],
    });
    // E6: TEAM_B + PRJ_O + REC_B (recruited only for ACTOR_PM_REC; outside ACTOR_COMBO), hired 2026-10-08, ON 2026-10-08 -> OFF 2026-10-18 (d7=10-15, exited 10-18 > 10-15 -> D7 retained!)
    await seedEntry({
      projectId: PRJ_O,
      firstWorkDate: "2026-10-08",
      recruiterId: REC_B,
      teamId: TEAM_B,
      providerType: "hrp",
      laborType: "TEMPORARY",
      events: [
        { status: "ON", effectiveDate: "2026-10-08" },
        { status: "OFF", effectiveDate: "2026-10-18" },
      ],
    });
    // E7: TEAM_B + PRJ_O + REC_PM_ONLY (outside ACTOR_COMBO and ACTOR_PM_REC), hired 2026-10-10, UNKNOWN (no status events)
    await seedEntry({
      projectId: PRJ_O,
      firstWorkDate: "2026-10-10",
      recruiterId: REC_PM_ONLY,
      teamId: TEAM_B,
      providerType: "hrp",
      laborType: "TEMPORARY",
      events: [],
    });
    // Exclusions: DRAFT, deleted_at, voided_at (must NEVER be counted)
    await seedEntry({
      projectId: PRJ_M,
      firstWorkDate: "2026-10-05",
      recruiterId: REC_A,
      teamId: TEAM_A,
      submitted: false,
      events: [{ status: "ON", effectiveDate: "2026-10-05" }],
    });
    await seedEntry({
      projectId: PRJ_M,
      firstWorkDate: "2026-10-05",
      recruiterId: REC_A,
      teamId: TEAM_A,
      submitted: false,
      existingSubmissionId: subE1,
      deletedAt: "2026-10-06T00:00:00Z",
    });
    await seedEntry({
      projectId: PRJ_M,
      firstWorkDate: "2026-10-05",
      recruiterId: REC_A,
      teamId: TEAM_A,
      voidedAt: "2026-10-06T00:00:00Z",
    });
  });

  after(async () => {
    for (const c of clients) {
      await c.end().catch(() => {});
    }
    if (started && pgCtl) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "fast", "-w", "stop"], {
        encoding: "utf8",
        windowsHide: true,
        stdio: "ignore",
      });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. ACL & invalid inputs: service_role-only EXECUTE, 42501 denials, and 22023 param validation", async () => {
    const { rows: [acl] } = await db.query(
      `select pg_catalog.has_function_privilege('anon', 'public.direct_entry_reporting_overview(uuid, uuid, date, date, text)', 'EXECUTE') as anon_exec,
              pg_catalog.has_function_privilege('authenticated', 'public.direct_entry_reporting_overview(uuid, uuid, date, date, text)', 'EXECUTE') as auth_exec,
              pg_catalog.has_function_privilege('service_role', 'public.direct_entry_reporting_overview(uuid, uuid, date, date, text)', 'EXECUTE') as svc_exec`,
    );
    assert.deepEqual(acl, { anon_exec: false, auth_exec: false, svc_exec: true });

    for (const bad of [
      { auth: null, app: ACTOR_ADMIN.app },
      { auth: ACTOR_ADMIN.auth, app: null },
      { auth: ACTOR_ADMIN.auth, app: ACTOR_BOD_VIEW.app }, // mismatched pair
      ACTOR_DISABLED,
      ACTOR_UNMANAGED,
      ACTOR_PARTNER,
      ACTOR_WORKER,
      ACTOR_CHANGE_REVIEW, // change_review @ ALL alone is denied
      ACTOR_HR_OP, // no scope granted
    ]) {
      await assert.rejects(
        () => callOverview(bad),
        (err) => err?.code === "42501",
        `expected 42501 for actor ${JSON.stringify(bad)}`,
      );
    }

    for (const badParams of [
      { from: "2026-10-01", to: null },
      { from: null, to: "2026-10-20" },
      { from: "2026-10-20", to: "2026-10-01" },
      { from: "2026-10-01", to: "2026-10-20", provider: "invalid_channel" },
    ]) {
      await assert.rejects(
        () => callOverview(ACTOR_ADMIN, badParams),
        (err) => err?.code === "22023",
        `expected 22023 for params ${JSON.stringify(badParams)}`,
      );
    }
  });

  it("2. `all` scope (ADMIN & report_analytics_view @ ALL) + pre-period hire + retention_7d & period_balance parity with WF-02/WF-03", async () => {
    const ov = await callOverview(ACTOR_ADMIN, { from: "2026-10-01", to: "2026-10-20", provider: "all" });
    const bod = await callOverview(ACTOR_BOD_VIEW, { from: "2026-10-01", to: "2026-10-20", provider: "all" });
    assert.deepEqual(bod, ov, "report_analytics_view @ ALL sees identical overview as entry_admin @ ALL");

    assert.deepEqual(ov.meta, {
      as_of_date: "2026-10-20",
      from_date: "2026-10-01",
      to_date: "2026-10-20",
      is_period_filtered: true,
      provider: "all",
      audience_kind: "all",
      granted_scopes: ["all"],
    });

    // In [2026-10-01, 2026-10-20]: E1, E2, E3, E4, E6, E7 = 6 hired (E5 was 2026-09-20)
    assert.equal(ov.kpi.hired_in_period_count, 6);
    assert.deepEqual(ov.kpi.scope_counts, { all: 6, team: null, managed: null, recruited: null });

    // Snapshot at as_of = 2026-10-20 includes pre-period E5 (ON):
    // ON: E1, E5 = 2 | UNCONFIRMED: E4 = 1 | OFF: E2, E6 = 2 | UNKNOWN: E7 = 1 | Wait: E3 is ON at 10-15!
    // Check: E1(ON), E2(OFF), E3(ON), E4(UNCONFIRMED), E5(ON), E6(OFF), E7(UNKNOWN) => ON=3, UNCONFIRMED=1, OFF=2, UNKNOWN=1, total=7
    assert.equal(ov.kpi.eligible_episode_total, 7);
    assert.equal(ov.kpi.working_count, 3);
    assert.equal(ov.kpi.waiting_count, 1);
    assert.equal(ov.kpi.left_count, 2);
    assert.equal(ov.kpi.unknown_count, 1);
    assert.equal(ov.kpi.future_episode_count, 0);
    assert.equal(ov.kpi.working_rate_pct, 42.9);

    // Direct parity against direct_entry_workforce_reporting_scoped(mode='full')
    const wf = await callWorkforceFull(ACTOR_ADMIN, { from: "2026-10-01", to: "2026-10-20" });
    assert.equal(ov.kpi.retention_7d.cohort_episode_total, wf.retention.cohort_episode_total);
    assert.equal(ov.kpi.retention_7d.matured_count, wf.retention.checkpoints.d7.matured_count);
    assert.equal(ov.kpi.retention_7d.immature_count, wf.retention.checkpoints.d7.immature_count);
    assert.equal(ov.kpi.retention_7d.retained_count, wf.retention.checkpoints.d7.retained_count);
    assert.equal(ov.kpi.retention_7d.exited_count, wf.retention.checkpoints.d7.exited_count);
    assert.equal(
      ov.kpi.retention_7d.rate_pct,
      Math.round((wf.retention.checkpoints.d7.retained_count * 1000) / wf.retention.checkpoints.d7.matured_count) / 10,
    );
    // Verify exact cohort numbers: E1(retained), E2(exited), E3(immature), E5(retained), E6(exited 10-18 > d7=10-15 => retained!)
    // => cohort=5, matured=4, immature=1, retained=3, exited=1, rate=75.0
    assert.deepEqual(ov.kpi.retention_7d, {
      checkpoint_days: 7,
      cohort_episode_total: 5,
      matured_count: 4,
      immature_count: 1,
      retained_count: 3,
      exited_count: 1,
      rate_pct: 75,
    });

    // WF-02 Period Balance parity
    assert.equal(ov.period_balance.applicable, true);
    assert.equal(ov.period_balance.opening_eligible_total, wf.balance.totals.opening_eligible_total);
    assert.equal(ov.period_balance.new_episode_total, wf.balance.totals.new_episode_total);
    assert.equal(ov.period_balance.closing_eligible_total, wf.balance.totals.closing_eligible_total);
    for (const st of ["on", "unconfirmed", "off", "unknown"]) {
      assert.equal(ov.period_balance.by_status[st].opening_count, wf.balance.by_status[st].opening_count);
      assert.equal(ov.period_balance.by_status[st].new_episode_inflow_count, wf.balance.by_status[st].new_episode_inflow_count);
      assert.equal(ov.period_balance.by_status[st].transition_inflow_count, wf.balance.by_status[st].transition_inflow_count);
      assert.equal(ov.period_balance.by_status[st].outflow_count, wf.balance.by_status[st].outflow_count);
      assert.equal(ov.period_balance.by_status[st].closing_count, wf.balance.by_status[st].closing_count);
    }

    // Hiring pace: 2026-10-05 has 2 (E1, E2), 10-08=1, 10-10=1, 10-12=1, 10-15=1 => peak=2 on 2026-10-05
    assert.equal(ov.hiring_pace.total_hired, 6);
    assert.equal(ov.hiring_pace.period_days, 20);
    assert.equal(ov.hiring_pace.active_days_count, 5);
    assert.equal(ov.hiring_pace.peak_daily_count, 2);
    assert.equal(ov.hiring_pace.peak_date, "2026-10-05");
  });

  it("3. Overlapping `team` U `managed` U `recruited` deduplication + `null` ungranted scopes", async () => {
    const combo = await callOverview(ACTOR_COMBO, { from: "2026-10-01", to: "2026-10-20" });
    assert.equal(combo.meta.audience_kind, "team");
    assert.deepEqual(combo.meta.granted_scopes, ["team", "managed", "recruited"]);
    // Eligible in period for ACTOR_COMBO: E1 (all 3), E2 (team), E3 (managed), E4 (team + recruited) = 4 unique entries
    assert.equal(combo.kpi.hired_in_period_count, 4);
    assert.deepEqual(combo.kpi.scope_counts, {
      all: null,
      team: 3, // E1, E2, E4
      managed: 2, // E1, E3
      recruited: 2, // E1, E4
    });
    // Pre-period E5 is in TEAM_A so snapshot total = 5 (E1,E2,E3,E4,E5) with working=3 (E1,E3,E5)
    assert.equal(combo.kpi.eligible_episode_total, 5);
    assert.equal(combo.kpi.working_count, 3);

    // PM + Recruiter without team grant -> audience_kind = 'own', team = null
    const pmRec = await callOverview(ACTOR_PM_REC, { from: "2026-10-01", to: "2026-10-20" });
    assert.equal(pmRec.meta.audience_kind, "own");
    assert.deepEqual(pmRec.meta.granted_scopes, ["managed", "recruited"]);
    // Eligible in period for ACTOR_PM_REC: PRJ_M = {E1, E3}, REC_B = {E6} -> union = {E1, E3, E6} = 3
    assert.equal(pmRec.kpi.hired_in_period_count, 3);
    assert.deepEqual(pmRec.kpi.scope_counts, {
      all: null,
      team: null,
      managed: 2, // E1, E3
      recruited: 1, // E6
    });
  });

  it("4. All 3 channels (`hrp_direct`, `hrp_ctv`, `vendor`) filter & breakdown accurately", async () => {
    const chDirect = await callOverview(ACTOR_ADMIN, { from: "2026-10-01", to: "2026-10-20", provider: "hrp_direct" });
    const chCtv = await callOverview(ACTOR_ADMIN, { from: "2026-10-01", to: "2026-10-20", provider: "hrp_ctv" });
    const chVendor = await callOverview(ACTOR_ADMIN, { from: "2026-10-01", to: "2026-10-20", provider: "vendor" });

    assert.equal(chDirect.kpi.hired_in_period_count, 4); // E1, E4, E6, E7
    assert.equal(chCtv.kpi.hired_in_period_count, 1); // E2
    assert.equal(chVendor.kpi.hired_in_period_count, 1); // E3
    assert.equal(
      chDirect.kpi.hired_in_period_count + chCtv.kpi.hired_in_period_count + chVendor.kpi.hired_in_period_count,
      6,
    );
    assert.deepEqual(chDirect.breakdowns.by_channel, [
      {
        key: "hrp_direct",
        display: "HRP Trực tiếp",
        count: 4,
        self_count: 4,
        ads_count: 0,
        ads_zalo_oa_count: 0,
        ads_facebook_count: 0,
        share_pct: 100,
      },
    ]);
    assert.deepEqual(chCtv.breakdowns.by_channel, [
      {
        key: "hrp_ctv",
        display: "HRP CTV",
        count: 1,
        self_count: 0,
        ads_count: 0,
        ads_zalo_oa_count: 0,
        ads_facebook_count: 0,
        share_pct: 100,
      },
    ]);
    assert.deepEqual(chVendor.breakdowns.by_channel, [
      {
        key: "vendor",
        display: "Vendor",
        count: 1,
        self_count: 0,
        ads_count: 0,
        ads_zalo_oa_count: 0,
        ads_facebook_count: 0,
        share_pct: 100,
      },
    ]);
  });

  it("5. Authorized empty scope returns valid JSON with 0 counts, null rates, and [] arrays", async () => {
    const emptyRes = await callOverview(ACTOR_TEAM_ONLY, { from: "2026-10-01", to: "2026-10-20" });
    assert.equal(emptyRes.meta.audience_kind, "team");
    assert.deepEqual(emptyRes.meta.granted_scopes, ["team"]);
    assert.equal(emptyRes.kpi.hired_in_period_count, 0);
    assert.deepEqual(emptyRes.kpi.scope_counts, { all: null, team: 0, managed: null, recruited: null });
    assert.equal(emptyRes.kpi.eligible_episode_total, 0);
    assert.equal(emptyRes.kpi.working_rate_pct, null);
    assert.deepEqual(emptyRes.kpi.retention_7d, {
      checkpoint_days: 7,
      cohort_episode_total: 0,
      matured_count: 0,
      immature_count: 0,
      retained_count: 0,
      exited_count: 0,
      rate_pct: null,
    });
    assert.deepEqual(emptyRes.hiring_pace, {
      total_hired: 0,
      period_days: 20,
      active_days_count: 0,
      avg_daily_count: 0,
      peak_daily_count: 0,
      peak_date: null,
      daily_series: [],
    });
    assert.deepEqual(emptyRes.breakdowns, {
      by_channel: [],
      by_project: [],
      by_team: [],
      by_recruiter: [],
      by_employment: [],
    });

    // All-time empty check
    const emptyAllTime = await callOverview(ACTOR_TEAM_ONLY);
    assert.equal(emptyAllTime.meta.is_period_filtered, false);
    assert.deepEqual(emptyAllTime.period_balance, {
      applicable: false,
      reason: "all_time",
      from_date: null,
      to_date: null,
    });
    assert.equal(emptyAllTime.hiring_pace.avg_daily_count, null);
  });

  it("6. >1,000 rows (`1,150` rows exact) in a single scope with zero LIMIT 1000 truncation", async () => {
    await db.query("begin");
    try {
      await db.query(
        `with gen as (
           select
             gs as idx,
             gen_random_uuid() as entry_id,
             gen_random_uuid() as sub_id,
             gen_random_uuid() as cand_id,
             ('2026-11-01'::date + (gs % 10)) as work_date
           from generate_series(1, 1150) gs
         ),
         ins_cand as (
           insert into public.direct_entry_candidates (candidate_id)
           select cand_id from gen
         ),
         ins_sub as (
           insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at, version)
           select sub_id, $1::uuid, 'SUBMITTED', now(), 2 from gen
         )
         insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
           employee_code, worker_details, recruiter_id, team_id, provider_type, labor_type
         )
         select
           entry_id, sub_id, cand_id, $1::uuid, $2, work_date,
           'hrp-2026-' || lpad((100000 + idx)::text, 6, '0'),
           $5::jsonb,
           $3::uuid, $4::uuid, 'hrp', 'TEMPORARY'
         from gen`,
        [ACTOR_ADMIN.app, PRJ_L, REC_LARGE, TEAM_LARGE, JSON.stringify(workerDetails("Bulk Worker"))],
      );
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }

    const largeRes = await callOverview(ACTOR_TEAM_LARGE, { from: "2026-11-01", to: "2026-11-15" });
    assert.equal(largeRes.kpi.hired_in_period_count, 1150);
    assert.equal(largeRes.kpi.scope_counts.team, 1150);
    assert.equal(largeRes.kpi.eligible_episode_total, 1150);
    assert.equal(largeRes.hiring_pace.total_hired, 1150);
    const seriesSum = largeRes.hiring_pace.daily_series.reduce((s, d) => s + d.count, 0);
    assert.equal(seriesSum, 1150);
    assert.equal(largeRes.breakdowns.by_project[0].count, 1150);
  });

  it("7. Revoked membership immediately fails closed with 42501", async () => {
    await db.query(
      "update public.authz_user_group_members set ended_at = now(), ended_reason = 'revoked in test', ended_by_app_user_id = $2::uuid where app_user_id = $1::uuid and ended_at is null",
      [ACTOR_TEAM_ONLY.app, ACTOR_ADMIN.app],
    );
    await assert.rejects(
      () => callOverview(ACTOR_TEAM_ONLY, { from: "2026-10-01", to: "2026-10-20" }),
      (err) => err?.code === "42501",
    );
  });
});
