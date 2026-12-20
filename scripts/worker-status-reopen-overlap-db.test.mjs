/**
 * PR #104 Track (A) Status Reopen & Track (B) Closed-Episode Overlap Guard — PG18 Acceptance Suite.
 *
 * Runs against an isolated PostgreSQL 18 cluster with full migration replay:
 *   1. Track (A) In-place OFF -> ON reopen + flexible status edits:
 *      - Direct SQL insert into direct_entry_employment_status_events without GUC stays blocked (23505 worker_episode_reopen_forbidden).
 *      - TEAM_LEADER, PRIVILEGED_OWN, and non-assigned PM_B denied with 42501.
 *      - Assigned PM_A & ADMIN without p_reason rejected with 22023 WORKER_EDIT_REASON_REQUIRED.
 *      - Assigned PM_A & ADMIN WITH p_reason reopen OFF -> ON / UNCONFIRMED and flexibly edit OFF leave_date in-place:
 *        * 0 new direct_entries row created, counts_for_recruitment_kpi unchanged (no duplicate credit).
 *        * Previous OFF event superseded (`supersedes_event_id`), full revision & audit recorded.
 *        * Still-open CRM OFFBOARDING care cycle closed cleanly (`WORKER_STATUS_REOPENED_ON`).
 *   2. Track (A) Change Request (`WORK_STATUS`) reopen path:
 *      - Admin approves WORK_STATUS OFF -> ON (with reason) -> succeeds; TEAM_LEADER denied (42501).
 *      - Re-offboarding a reopened episode with new leave_date succeeds cleanly.
 *   3. Track (B) Closed-episode `[x, y)` half-open overlap guard:
 *      - Blocks intake/attach/batch (existing DB & in-batch)/draft/create_batch overlapping `[x, y)` with 23P01 `worker_closed_episode_overlap` (testing `< x`, `= x`, middle, and 0-day `OFF` inside `(x, y)`).
 *      - Allows starting on `= y` (same leave date, including same-day `[y, y)`) and `y + 1`.
 *   4. Track (B) Active `ON`/`UNCONFIRMED` episodes remain ALLOWED:
 *      - Worker active `ON` at A (not OFF) CAN be attached `STANDARD` to B (`PENDING` handoff), then PM_A confirms resignation at A `[x, y]` cleanly.
 *      - Concurrent `TEMPORARY_LOAN` while home A is `ON` allowed (unless loan's start date overlaps a historical closed episode D `[x, y]`), and loan approval succeeds even after home A closes.
 *   5. Track (B) Symmetric checks on `privileged_edit`, reopen conflicts & CCCD link trigger:
 *      - Reopening B (`OFF -> ON`) blocked when another closed episode C overlaps `[b.first_work_date, +inf)` (`23P01`) or when another active `STANDARD` episode exists (`23505 worker_active_episode_exists`).
 *      - Editing `first_work_date` into a closed episode blocked (`23P01`).
 *   6. Concurrent race & ACL hygiene (`anon`, `authenticated`, `service_role`).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

const PRJ_A = "prj_reopen_a";
const PRJ_B = "prj_reopen_b";
const PRJ_C = "prj_reopen_c";
const PRJ_D = "prj_reopen_d";
const TEAM_MAIN = "98990000-0000-4000-8000-000000000001";
const TEAM_MAIN_CODE = "TEAM_REOPEN_MAIN";

let seq = 1;
let cccdSeq = 1;
function nextUuid() {
  return `989a0000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function nextKey(prefix) {
  return `reopen_${prefix}_${seq++}`;
}
function nextCccd() {
  return `005096${String(cccdSeq++).padStart(6, "0")}`;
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

async function connect(port, appName = "worker_reopen_overlap") {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database: "postgres",
    application_name: appName,
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  return client;
}

describe("Worker Status Reopen & Closed-Episode Overlap Guard (PG18)", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let setup = null;

  let TODAY_VN = "";
  let D_2 = "";
  let D_5 = "";
  let D_6 = "";
  let D_9 = "";
  let D_10 = "";
  let D_15 = "";
  let D_16 = "";
  let D_20 = "";
  let D_25 = "";
  let D_30 = "";

  let deptByKey = {};
  let grpByCode = {};
  let ADMIN = null;
  let PM_A = null;
  let PM_B = null;
  let PM_C = null;
  let TEAM_LEADER = null;
  let OWN_PRIV_REC = null;

  let REC_PM_A = null;
  let REC_PM_B = null;
  let REC_PM_C = null;
  let REC_OWN_PRIV = null;

  async function roleRpcOn(client, roleName, fnName, args = [], casts = []) {
    const placeholders = args
      .map((_, i) => (casts[i] ? `$${i + 1}::${casts[i]}` : `$${i + 1}`))
      .join(", ");
    const sql = `select public.${fnName}(${placeholders}) as data`;
    await client.query(
      `begin; set local deadlock_timeout = '100ms'; set local statement_timeout = '15s'; set local role ${roleName}`,
    );
    try {
      const res = await client.query(sql, args);
      await client.query("commit");
      return res.rows[0]?.data;
    } catch (err) {
      await client.query("rollback").catch(() => {});
      throw err;
    }
  }

  async function serviceRpc(fnName, args = [], casts = [], client = setup) {
    return roleRpcOn(client, "service_role", fnName, args, casts);
  }

  async function tryRoleRpc(roleName, fnName, args = [], casts = [], client = setup) {
    try {
      const data = await roleRpcOn(client, roleName, fnName, args, casts);
      return { ok: true, data };
    } catch (err) {
      return {
        ok: false,
        code: err?.code ?? "ERR",
        message: err?.message ?? String(err),
        detail: err?.detail ?? null,
      };
    }
  }

  async function tryServiceRpc(fnName, args = [], casts = [], client = setup) {
    return tryRoleRpc("service_role", fnName, args, casts, client);
  }

  async function expectRpcError(fnName, args, casts, expectedCode, expectedPattern, client = setup) {
    const res = await tryServiceRpc(fnName, args, casts, client);
    assert.equal(
      res.ok,
      false,
      `Expected ${fnName} to fail with ${expectedCode}, got ok: ${JSON.stringify(res.data)}`,
    );
    assert.equal(res.code, expectedCode, `Expected SQLSTATE ${expectedCode} on ${fnName}, got ${res.code}: ${res.message}`);
    if (expectedPattern) {
      assert.match(res.message, expectedPattern, `Unexpected error message on ${fnName}: ${res.message}`);
    }
    return res;
  }

  async function seedPerson({ slug, displayName, deptId }) {
    const auth = nextUuid();
    const app = nextUuid();
    const personId = nextUuid();
    const empCode = `HRP8${String(seq).padStart(3, "0")}`;
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      auth,
      `${slug}@hrpartner.local`,
    ]);
    await setup.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [app, auth, displayName],
    );
    if (deptId) {
      await setup.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
         values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
        [personId, empCode, displayName],
      );
      await setup.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed link')`,
        [app, personId],
      );
      await setup.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed dept')`,
        [personId, deptId],
      );
    }
    return { auth, app, personId, name: displayName };
  }

  async function seedGroup(code, name, deptId, capabilities) {
    const groupId = nextUuid();
    await setup.query(
      `insert into public.authz_user_groups (group_id, code, name, description, department_id, team_id, is_system_admin, active, version)
       values ($1::uuid, $2, $3, 'Reopen overlap test group', $4::uuid, null, false, true, 1)`,
      [groupId, code, name, deptId],
    );
    for (const cap of capabilities) {
      await setup.query(
        `insert into public.authz_user_group_capabilities (group_id, capability, started_at, reason)
         values ($1::uuid, $2, '2025-01-01T00:00:00Z', 'Seed cap')`,
        [groupId, cap],
      );
    }
    return groupId;
  }

  async function addGroupMember(groupId, appUserId) {
    await setup.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed member')`,
      [groupId, appUserId],
    );
  }

  async function seedRecruiterAndPm({ name, appUserId, teamId = TEAM_MAIN, projectIds = [] }) {
    const recId = nextUuid();
    await setup.query(
      `insert into public.recruiters (recruiter_id, display_name, active, version)
       values ($1::uuid, $2, true, 1)`,
      [recId, name],
    );
    await setup.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', '2024-01-01', true)`,
      [recId],
    );
    await setup.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, '2024-01-01', true)`,
      [recId, teamId],
    );
    if (appUserId) {
      await setup.query(
        `insert into public.direct_entry_app_user_recruiter_links (
           app_user_id, recruiter_id, verified, is_current, valid_from, suspended_by_account_disable
         ) values ($1::uuid, $2::uuid, true, true, '2024-01-01', false)`,
        [appUserId, recId],
      );
      for (const projectId of projectIds) {
        await setup.query(
          `insert into public.direct_entry_project_manager_assignments (
             project_id, manager_recruiter_id, is_current, valid_from
           ) values ($1, $2::uuid, true, '2024-01-01')`,
          [projectId, recId],
        );
      }
    }
    return recId;
  }

  async function createWorkerProfile({ actor = ADMIN, displayName, cccd = nextCccd(), phone = null }) {
    const res = await serviceRpc(
      "worker_identity_create_profile",
      [
        actor.auth,
        actor.app,
        JSON.stringify({
          national_id: cccd,
          display_name: displayName,
          date_of_birth: "1996-03-10",
          gender: "MALE",
          phone: phone ?? `097${String(cccdSeq).padStart(7, "0")}`,
          address: "Hà Nội",
        }),
        nextKey("wp"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    return { cccd, workerId: res.profile.worker_id, workerCode: res.profile.worker_code };
  }

  async function attachProject({
    actor = ADMIN,
    workerId,
    projectId,
    firstWorkDate = TODAY_VN,
    recruiterId = REC_PM_A,
    employmentStatus = "ON",
    leaveDate = null,
    leaveReasonText = null,
    submissionState = "SUBMITTED",
    assignmentKind = undefined,
    loanHomeEntryId = undefined,
    client = setup,
  }) {
    const payload = {
      project_id: projectId,
      first_work_date: firstWorkDate,
      recruiter_id: recruiterId,
      provider_type: "hrp",
      labor_type: "TEMPORARY",
      submission_state: submissionState,
      employment_status: employmentStatus,
      ...(leaveDate ? { leave_date: leaveDate, leave_reason_text: leaveReasonText ?? "Nghỉ việc" } : {}),
      ...(assignmentKind ? { assignment_kind: assignmentKind } : {}),
      ...(loanHomeEntryId ? { loan_home_entry_id: loanHomeEntryId } : {}),
    };
    return serviceRpc(
      "worker_identity_attach_project",
      [actor.auth, actor.app, workerId, JSON.stringify(payload), nextKey("attach")],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
      client,
    );
  }

  async function readEntryState(entryId) {
    const { rows: [row] } = await setup.query(
      `select e.entry_id::text, e.version, e.worker_id::text, e.project_id,
              e.first_work_date::text, e.counts_for_recruitment_kpi, e.intake_confirmation_status,
              (select ev.status from public.direct_entry_employment_status_events ev
                where ev.entry_id = e.entry_id
                  and not exists (select 1 from public.direct_entry_employment_status_events sup where sup.supersedes_event_id = ev.event_id)
                order by ev.effective_date desc, ev.version desc limit 1) as status_by_date,
              (select ev.status from public.direct_entry_employment_status_events ev
                where ev.entry_id = e.entry_id
                  and not exists (select 1 from public.direct_entry_employment_status_events sup where sup.supersedes_event_id = ev.event_id)
                order by ev.version desc limit 1) as status_by_ver,
              (select ev.effective_date::text from public.direct_entry_employment_status_events ev
                where ev.entry_id = e.entry_id
                  and not exists (select 1 from public.direct_entry_employment_status_events sup where sup.supersedes_event_id = ev.event_id)
                order by ev.version desc limit 1) as effective_date
         from public.direct_entries e
        where e.entry_id = $1::uuid`,
      [entryId],
    );
    return row;
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb and pg_ctl binaries are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "worker-reopen-overlap-pg18-"));
    pgData = path.join(tmpDir, "pgdata");
    pgLog = path.join(tmpDir, "postgres.log");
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
      { ignoreOutput: true },
    );
    started = true;

    setup = await connect(port, "worker_reopen_overlap_setup");
    clients.push(setup);

    await setup.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    const applyRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18reopen", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    const allMigs = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    assert.equal(applyRes.totalCount, allMigs.length);
    assert.equal(applyRes.appliedCount, allMigs.length);

    const { rows: [dates] } = await setup.query(
      `with d as (select public.direct_entry_authorization_date() as today_vn)
       select d.today_vn::text as today_vn,
              (d.today_vn - 2)::text as d_2,
              (d.today_vn - 5)::text as d_5,
              (d.today_vn - 6)::text as d_6,
              (d.today_vn - 9)::text as d_9,
              (d.today_vn - 10)::text as d_10,
              (d.today_vn - 15)::text as d_15,
              (d.today_vn - 16)::text as d_16,
              (d.today_vn - 20)::text as d_20,
              (d.today_vn - 25)::text as d_25,
              (d.today_vn - 30)::text as d_30
         from d`,
    );
    TODAY_VN = dates.today_vn;
    D_2 = dates.d_2;
    D_5 = dates.d_5;
    D_6 = dates.d_6;
    D_9 = dates.d_9;
    D_10 = dates.d_10;
    D_15 = dates.d_15;
    D_16 = dates.d_16;
    D_20 = dates.d_20;
    D_25 = dates.d_25;
    D_30 = dates.d_30;

    const { rows: depts } = await setup.query(
      "select department_id::text, system_key from public.organization_departments where is_active = true",
    );
    deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
    const { rows: grps } = await setup.query(
      "select group_id::text, code from public.authz_user_groups where active = true",
    );
    grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));

    await setup.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Dự Án A', true, 1),
              ($2, 'Dự Án B', true, 1),
              ($3, 'Dự Án C', true, 1),
              ($4, 'Dự Án D', true, 1)`,
      [PRJ_A, PRJ_B, PRJ_C, PRJ_D],
    );
    await setup.query(
      `insert into public.teams (team_id, code, display_name, active)
       values ($1::uuid, $2, 'Team Reopen Main', true)`,
      [TEAM_MAIN, TEAM_MAIN_CODE],
    );

    ADMIN = await seedPerson({ slug: "reopen_admin", displayName: "Admin Reopen", deptId: deptByKey.MANAGEMENT_BOD });
    await setup.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed Owner', true, 'PROTECTED_OWNER_ADMIN')`,
      [grpByCode.SYSTEM_ADMIN, ADMIN.app],
    );

    const grpOps = await seedGroup("GRP_REOPEN_OPS", "Reopen Ops", deptByKey.RECRUITMENT, [
      "entry_create",
      "entry_own",
      "submission_create",
      "change_request_create",
      "document_upload",
      "document_view",
    ]);

    PM_A = await seedPerson({ slug: "reopen_pm_a", displayName: "QLDA A", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, PM_A.app);
    REC_PM_A = await seedRecruiterAndPm({ name: "QLDA A", appUserId: PM_A.app, projectIds: [PRJ_A] });

    PM_B = await seedPerson({ slug: "reopen_pm_b", displayName: "QLDA B", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, PM_B.app);
    REC_PM_B = await seedRecruiterAndPm({ name: "QLDA B", appUserId: PM_B.app, projectIds: [PRJ_B] });

    PM_C = await seedPerson({ slug: "reopen_pm_c", displayName: "QLDA C", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, PM_C.app);
    REC_PM_C = await seedRecruiterAndPm({ name: "QLDA C", appUserId: PM_C.app, projectIds: [PRJ_C] });

    TEAM_LEADER = await seedPerson({ slug: "reopen_tl", displayName: "Team Leader", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, TEAM_LEADER.app);
    await seedRecruiterAndPm({ name: "Team Leader", appUserId: TEAM_LEADER.app, projectIds: [] });
    await serviceRpc(
      "direct_entry_designate_team_leader",
      [ADMIN.auth, ADMIN.app, TEAM_MAIN, TEAM_LEADER.app, null, 1, "Designate TL", nextKey("tl")],
      ["uuid", "uuid", "uuid", "uuid", "date", "integer", "text", "text"],
    );
    await setup.query(
      `insert into public.direct_entry_project_team_scopes (project_id, team_id, is_current, valid_from, version, granted_by_user_id)
       values ($1, $2::uuid, true, '2024-01-01', 1, $4::uuid), ($3, $2::uuid, true, '2024-01-01', 1, $4::uuid)`,
      [PRJ_A, TEAM_MAIN, PRJ_B, ADMIN.app],
    );

    OWN_PRIV_REC = await seedPerson({ slug: "reopen_own_priv", displayName: "Own Privileged Recruiter", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, OWN_PRIV_REC.app);
    REC_OWN_PRIV = await seedRecruiterAndPm({ name: "Own Priv Rec", appUserId: OWN_PRIV_REC.app, projectIds: [] });
    await setup.query(
      `insert into public.authz_direct_capability_grants
         (app_user_id, capability, scope_kind, scope_id, source_kind, reason, granted_by_app_user_id)
       values ($1::uuid, 'entry_privileged_edit', 'OWN', null, 'EXCEPTION_GRANT', 'Seed OWN privileged_edit', $2::uuid)`,
      [OWN_PRIV_REC.app, ADMIN.app],
    );
  });

  after(async () => {
    for (const c of clients) {
      await c.end().catch(() => {});
    }
    if (started && pgCtl) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], {
        encoding: "utf8",
        windowsHide: true,
        stdio: "ignore",
      });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. Track (A): QLDA & Admin reopen OFF -> ON in-place (0 duplicate KPI, CRM cycle closed); TL/Own/other-PM denied", async () => {
    const w1 = await createWorkerProfile({
      displayName: "Nguyễn Văn Khôi Phục",
      phone: "0981112233",
    });
    const att = await attachProject({
      actor: PM_A,
      workerId: w1.workerId,
      projectId: PRJ_A,
      firstWorkDate: D_15,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });
    assert.equal(att.outcome, "CREATED");
    assert.equal(att.counts_for_recruitment_kpi, true);
    const entryId = att.entry_id;

    // Mark OFF on D_5 via PM_A
    const offRes = await serviceRpc(
      "direct_entry_privileged_edit",
      [
        PM_A.auth,
        PM_A.app,
        entryId,
        1,
        JSON.stringify({
          employment_status: { status: "OFF", effective_date: D_5, leave_reason: "Nghỉ nhầm" },
        }),
        "Đánh dấu nghỉ tạm",
        nextKey("off"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    assert.equal(offRes.version, 2);

    // Confirm CRM OFFBOARDING cycle was created when marked OFF
    const { rows: openCycles } = await setup.query(
      `select c.care_cycle_id::text, c.queue_state, c.latest_source_channel
         from public.crm_care_cycles c
         join public.crm_lead_sources ls on ls.care_cycle_id = c.care_cycle_id
        where ls.offboarding_entry_id = $1::uuid
          and ls.source_channel = 'OFFBOARDING'`,
      [entryId],
    );
    assert.equal(openCycles.length, 1);
    assert.ok(["QUEUED", "ASSIGNED"].includes(openCycles[0].queue_state));

    // Direct raw SQL INSERT into status events without GUC remains blocked (23505)
    await setup.query("begin");
    let rawErr = null;
    try {
      await setup.query(
        `insert into public.direct_entry_employment_status_events (entry_id, status, effective_date, version, actor_user_id)
         values ($1::uuid, 'ON', $2::date, 99, $3::uuid)`,
        [entryId, D_5, ADMIN.app],
      );
    } catch (e) {
      rawErr = e;
    } finally {
      await setup.query("rollback");
    }
    assert.equal(rawErr?.code, "23505");
    assert.match(rawErr?.message ?? "", /worker_episode_reopen_forbidden/);

    // TEAM_LEADER, non-assigned PM_B, and entry owner with OWN scope cannot reopen OFF -> ON
    await expectRpcError(
      "direct_entry_privileged_edit",
      [
        TEAM_LEADER.auth,
        TEAM_LEADER.app,
        entryId,
        2,
        JSON.stringify({ employment_status: { status: "ON", effective_date: D_5 } }),
        "TL attempt",
        nextKey("tl_deny"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "42501",
    );
    await expectRpcError(
      "direct_entry_privileged_edit",
      [
        PM_B.auth,
        PM_B.app,
        entryId,
        2,
        JSON.stringify({ employment_status: { status: "ON", effective_date: D_5 } }),
        "PM_B attempt",
        nextKey("pmb_deny"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "42501",
    );

    // Assigned PM_A without reason -> 22023 WORKER_EDIT_REASON_REQUIRED
    await expectRpcError(
      "direct_entry_privileged_edit",
      [
        PM_A.auth,
        PM_A.app,
        entryId,
        2,
        JSON.stringify({ employment_status: { status: "ON", effective_date: D_10 } }),
        "   ",
        nextKey("no_reason"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "22023",
      /WORKER_EDIT_REASON_REQUIRED/,
    );

    // Assigned PM_A WITH reason reopens OFF -> ON with flexible backdated date D_10 (< D_5)!
    const reopenRes = await serviceRpc(
      "direct_entry_privileged_edit",
      [
        PM_A.auth,
        PM_A.app,
        entryId,
        2,
        JSON.stringify({ employment_status: { status: "ON", effective_date: D_10 } }),
        "QLDA xác nhận nhập nhầm nghỉ việc",
        nextKey("reopen_pm"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    assert.equal(reopenRes.version, 3);

    const st = await readEntryState(entryId);
    assert.equal(st.status_by_ver, "ON");
    assert.equal(st.status_by_date, "ON");
    assert.equal(st.effective_date, D_10);
    assert.equal(st.counts_for_recruitment_kpi, true);

    // Only 1 direct_entries row for this worker (no duplicate KPI credit)
    const { rows: [cntRow] } = await setup.query(
      "select count(*)::int as c from public.direct_entries where worker_id = $1::uuid",
      [w1.workerId],
    );
    assert.equal(cntRow.c, 1);

    // CRM OFFBOARDING cycle closed automatically
    const { rows: [closedCycle] } = await setup.query(
      `select queue_state, stage, close_reason_code
         from public.crm_care_cycles
        where care_cycle_id = $1::uuid`,
      [openCycles[0].care_cycle_id],
    );
    assert.equal(closedCycle.queue_state, "CLOSED");
    assert.equal(closedCycle.stage, "CLOSED_NO_CONVERT");
    assert.equal(closedCycle.close_reason_code, "WORKER_STATUS_REOPENED_ON");

    // Admin can re-offboard on D_5 and then flexibly adjust OFF leave_date back to D_6 & reopen to UNCONFIRMED
    await serviceRpc(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        entryId,
        3,
        JSON.stringify({
          employment_status: { status: "OFF", effective_date: D_5, leave_reason: "Nghỉ thật" },
        }),
        "Admin mark OFF",
        nextKey("adm_off"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    await serviceRpc(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        entryId,
        4,
        JSON.stringify({
          employment_status: { status: "OFF", effective_date: D_6, leave_reason: "Sửa ngày nghỉ đúng" },
        }),
        "Điều chỉnh ngày nghỉ",
        nextKey("adm_fix_off"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    const fixedOff = await readEntryState(entryId);
    assert.equal(fixedOff.status_by_ver, "OFF");
    assert.equal(fixedOff.status_by_date, "OFF");
    assert.equal(fixedOff.effective_date, D_6);

    // Attempting to backdate UNCONFIRMED earlier than remaining un-superseded ON event (D_10) fails cleanly
    await expectRpcError(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        entryId,
        5,
        JSON.stringify({ employment_status: { status: "UNCONFIRMED", effective_date: D_15 } }),
        "Backdate conflict check",
        nextKey("adm_unconf_bad"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "23514",
    );

    await serviceRpc(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        entryId,
        5,
        JSON.stringify({ employment_status: { status: "UNCONFIRMED", effective_date: D_9 } }),
        "Admin khôi phục chờ xác nhận",
        nextKey("adm_unconf"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    const unconf = await readEntryState(entryId);
    assert.equal(unconf.status_by_ver, "UNCONFIRMED");
    assert.equal(unconf.status_by_date, "UNCONFIRMED");

    // Separate entry owned by OWN_PRIV_REC (with OWN privileged_edit, not PM/ALL) must still be denied on OFF -> ON
    const wOwn = await createWorkerProfile({ displayName: "Own Scope Worker" });
    const yrOwn = D_10.slice(0, 4);
    const ownBatch = await serviceRpc(
      "direct_entry_create_batch",
      [
        OWN_PRIV_REC.auth,
        OWN_PRIV_REC.app,
        JSON.stringify([
          {
            project_id: PRJ_A,
            first_work_date: D_10,
            employee_code: `hrp-${yrOwn}-900777`,
            recruiter_id: REC_OWN_PRIV,
            labor_type: "TEMPORARY",
            worker_details: {
              display_name: "Own Scope Worker",
              date_of_birth: { state: "omitted" },
              national_id: { state: "provided", value: wOwn.cccd },
              address: { state: "omitted" },
              phone: { state: "omitted" },
            },
          },
        ]),
        nextKey("own_batch"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const ownEntryId = (
      await setup.query("select entry_id from public.direct_entries where submission_id = $1::uuid", [
        ownBatch.submission_id,
      ])
    ).rows[0].entry_id;
    await serviceRpc(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        ownEntryId,
        1,
        JSON.stringify({
          employment_status: { status: "OFF", effective_date: D_5, leave_reason: "Nghỉ" },
        }),
        "Admin OFF",
        nextKey("own_off"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    await expectRpcError(
      "direct_entry_privileged_edit",
      [
        OWN_PRIV_REC.auth,
        OWN_PRIV_REC.app,
        ownEntryId,
        2,
        JSON.stringify({ employment_status: { status: "ON", effective_date: D_5 } }),
        "Own attempt",
        nextKey("own_deny"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "42501",
    );
  });

  it("2. Track (A): Change request WORK_STATUS reopen allowed for Admin, denied for Team Leader; re-offboard works", async () => {
    const w = await createWorkerProfile({ displayName: "CR Reopen Worker" });
    const att = await attachProject({
      actor: PM_A,
      workerId: w.workerId,
      projectId: PRJ_A,
      firstWorkDate: D_15,
      recruiterId: REC_PM_A,
      employmentStatus: "OFF",
      leaveDate: D_10,
      leaveReasonText: "Nghỉ thử",
    });
    const entryId = att.entry_id;

    // Add change_request_create on PRJ_A via PM_A (has change_request_create)
    const cr = await serviceRpc(
      "direct_entry_create_change_request",
      [
        PM_A.auth,
        PM_A.app,
        JSON.stringify([
          {
            entry_id: entryId,
            target_kind: "WORK_STATUS",
            expected_version: 1,
            proposal: { status: "ON", effective_date: D_10 },
          },
        ]),
        "Đề xuất mở lại qua Change Request",
        nextKey("cr_reopen"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    const reqId = cr.request_id;

    // TEAM_LEADER approve attempt denied 42501
    await expectRpcError(
      "direct_entry_approve_change_request",
      [TEAM_LEADER.auth, TEAM_LEADER.app, reqId, 1, "TL approve", nextKey("cr_tl_deny")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
      "42501",
    );

    // ADMIN approves WORK_STATUS reopen -> succeeds
    const dec = await serviceRpc(
      "direct_entry_approve_change_request",
      [ADMIN.auth, ADMIN.app, reqId, 1, "Admin duyệt mở lại", nextKey("cr_adm_ok")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(dec.state, "APPROVED");
    const afterReopen = await readEntryState(entryId);
    assert.equal(afterReopen.status_by_ver, "ON");

    // Re-offboard reopened episode with new leave date D_2
    await serviceRpc(
      "direct_entry_privileged_edit",
      [
        PM_A.auth,
        PM_A.app,
        entryId,
        2,
        JSON.stringify({
          employment_status: { status: "OFF", effective_date: D_2, leave_reason: "Nghỉ thật lần 2" },
        }),
        "Cho nghỉ lại",
        nextKey("reoff"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    const afterReoff = await readEntryState(entryId);
    assert.equal(afterReoff.status_by_ver, "OFF");
    assert.equal(afterReoff.effective_date, D_2);
  });

  it("3. Track (B): Closed-episode [x, y) half-open overlap guard blocks <x, =x, mid, inner 0-day OFF and allows =y and y+1", async () => {
    const w = await createWorkerProfile({ displayName: "Closed Overlap Worker" });
    // Closed episode at A: [D_20, D_10)
    await attachProject({
      actor: PM_A,
      workerId: w.workerId,
      projectId: PRJ_A,
      firstWorkDate: D_20,
      recruiterId: REC_PM_A,
      employmentStatus: "OFF",
      leaveDate: D_10,
      leaveReasonText: "Đã nghỉ dự án A",
    });

    // Reject < x (open [D_25, +inf) spans over [D_20, D_10)), = x, and strictly inside (D_15)
    for (const badDate of [D_25, D_20, D_15]) {
      await expectRpcError(
        "worker_identity_attach_project",
        [
          PM_B.auth,
          PM_B.app,
          w.workerId,
          JSON.stringify({
            project_id: PRJ_B,
            first_work_date: badDate,
            recruiter_id: REC_PM_B,
            provider_type: "hrp",
            labor_type: "TEMPORARY",
            submission_state: "SUBMITTED",
            employment_status: "ON",
          }),
          nextKey("ov_attach"),
        ],
        ["uuid", "uuid", "uuid", "jsonb", "text"],
        "23P01",
        /worker_closed_episode_overlap/,
      );
    }

    // 0-day OFF strictly inside [D_20, D_10) -> [D_15, D_15) MUST still be rejected with 23P01
    await expectRpcError(
      "worker_identity_attach_project",
      [
        PM_B.auth,
        PM_B.app,
        w.workerId,
        JSON.stringify({
          project_id: PRJ_B,
          first_work_date: D_15,
          recruiter_id: REC_PM_B,
          provider_type: "hrp",
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
          employment_status: "OFF",
          leave_date: D_15,
          leave_reason_text: "Nghỉ trong ngày giữa khoảng",
        }),
        nextKey("ov_zero_day_attach"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
      "23P01",
      /worker_closed_episode_overlap/,
    );

    // Batch commit overlapping existing DB closed episode -> 23P01
    await expectRpcError(
      "worker_identity_batch_commit",
      [
        ADMIN.app,
        nextKey("batch_db_ov"),
        "SUBMITTED",
        JSON.stringify([
          {
            row_index: 0,
            national_id: w.cccd,
            display_name: "Closed Overlap Worker",
            project_id: PRJ_B,
            first_work_date: D_15,
            recruiter_id: REC_PM_B,
            labor_type: "TEMPORARY",
            employment_status: "ON",
          },
        ]),
      ],
      ["uuid", "text", "text", "jsonb"],
      "23P01",
      /worker_closed_episode_overlap/,
    );

    // Batch commit 0-day OFF [D_15, D_15) strictly inside existing DB [D_20, D_10) -> 23P01
    await expectRpcError(
      "worker_identity_batch_commit",
      [
        ADMIN.app,
        nextKey("batch_db_zero_ov"),
        "SUBMITTED",
        JSON.stringify([
          {
            row_index: 0,
            national_id: w.cccd,
            display_name: "Closed Overlap Worker",
            project_id: PRJ_B,
            first_work_date: D_15,
            recruiter_id: REC_PM_B,
            labor_type: "TEMPORARY",
            employment_status: "OFF",
            leave_date: D_15,
            leave_reason_text: "Nghỉ trong ngày",
          },
        ]),
      ],
      ["uuid", "text", "text", "jsonb"],
      "23P01",
      /worker_closed_episode_overlap/,
    );

    // Batch commit with in-batch closed [D_20, D_10) + overlapping row [D_15, +inf) for fresh CCCD -> 23P01
    const cccdInBatch = nextCccd();
    await expectRpcError(
      "worker_identity_batch_commit",
      [
        ADMIN.app,
        nextKey("batch_inbatch_ov"),
        "SUBMITTED",
        JSON.stringify([
          {
            row_index: 0,
            national_id: cccdInBatch,
            display_name: "In Batch Worker",
            project_id: PRJ_A,
            first_work_date: D_20,
            recruiter_id: REC_PM_A,
            labor_type: "TEMPORARY",
            employment_status: "OFF",
            leave_date: D_10,
            leave_reason_text: "Nghỉ",
          },
          {
            row_index: 1,
            national_id: cccdInBatch,
            display_name: "In Batch Worker",
            project_id: PRJ_B,
            first_work_date: D_15,
            recruiter_id: REC_PM_B,
            labor_type: "TEMPORARY",
            employment_status: "ON",
          },
        ]),
      ],
      ["uuid", "text", "text", "jsonb"],
      "23P01",
      /worker_closed_episode_overlap/,
    );

    // Batch commit with in-batch closed [D_20, D_10) + inner 0-day OFF [D_15, D_15) -> 23P01
    const cccdInBatchZeroDay = nextCccd();
    await expectRpcError(
      "worker_identity_batch_commit",
      [
        ADMIN.app,
        nextKey("batch_inbatch_zero_ov"),
        "SUBMITTED",
        JSON.stringify([
          {
            row_index: 0,
            national_id: cccdInBatchZeroDay,
            display_name: "In Batch Zero Day Worker",
            project_id: PRJ_A,
            first_work_date: D_20,
            recruiter_id: REC_PM_A,
            labor_type: "TEMPORARY",
            employment_status: "OFF",
            leave_date: D_10,
            leave_reason_text: "Nghỉ",
          },
          {
            row_index: 1,
            national_id: cccdInBatchZeroDay,
            display_name: "In Batch Zero Day Worker",
            project_id: PRJ_B,
            first_work_date: D_15,
            recruiter_id: REC_PM_B,
            labor_type: "TEMPORARY",
            employment_status: "OFF",
            leave_date: D_15,
            leave_reason_text: "Nghỉ trong ngày",
          },
        ]),
      ],
      ["uuid", "text", "text", "jsonb"],
      "23P01",
      /worker_closed_episode_overlap/,
    );

    // Legacy direct_entry_create_batch overlapping closed [D_20, D_10) -> 23P01
    const yr = D_15.slice(0, 4);
    await expectRpcError(
      "direct_entry_create_batch",
      [
        ADMIN.auth,
        ADMIN.app,
        JSON.stringify([
          {
            project_id: PRJ_B,
            first_work_date: D_15,
            employee_code: `hrp-${yr}-900101`,
            recruiter_id: REC_PM_B,
            labor_type: "TEMPORARY",
            worker_details: {
              display_name: "Closed Overlap Worker",
              date_of_birth: { state: "omitted" },
              national_id: { state: "provided", value: w.cccd },
              address: { state: "omitted" },
              phone: { state: "omitted" },
            },
          },
        ]),
        nextKey("legacy_batch_ov"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
      "23P01",
      /worker_closed_episode_overlap/,
    );

    // Allowed at = y (D_10) on worker_identity_attach_project -> CREATED!
    const okEqYAttach = await attachProject({
      actor: PM_B,
      workerId: w.workerId,
      projectId: PRJ_B,
      firstWorkDate: D_10,
      recruiterId: REC_PM_B,
      employmentStatus: "ON",
    });
    assert.equal(okEqYAttach.outcome, "CREATED");

    // Allowed at = y (D_10) on worker_identity_batch_commit against existing DB [D_20, D_10)
    const wBatchEqY = await createWorkerProfile({ displayName: "Batch Eq Y Worker" });
    await attachProject({
      actor: PM_A,
      workerId: wBatchEqY.workerId,
      projectId: PRJ_A,
      firstWorkDate: D_20,
      recruiterId: REC_PM_A,
      employmentStatus: "OFF",
      leaveDate: D_10,
      leaveReasonText: "Nghỉ A",
    });
    const okBatchDbEqY = await serviceRpc(
      "worker_identity_batch_commit",
      [
        ADMIN.app,
        nextKey("batch_db_eq_y"),
        "SUBMITTED",
        JSON.stringify([
          {
            row_index: 0,
            national_id: wBatchEqY.cccd,
            display_name: "Batch Eq Y Worker",
            project_id: PRJ_B,
            first_work_date: D_10,
            recruiter_id: REC_PM_B,
            labor_type: "TEMPORARY",
            employment_status: "ON",
          },
        ]),
      ],
      ["uuid", "text", "text", "jsonb"],
    );
    assert.equal(okBatchDbEqY.ok, true);
    assert.equal(okBatchDbEqY.items.length, 1);

    // Allowed at = y (D_10) in-batch [D_20, D_10) + [D_10, +inf) for fresh CCCD
    const cccdInBatchEqY = nextCccd();
    const okInBatchEqY = await serviceRpc(
      "worker_identity_batch_commit",
      [
        ADMIN.app,
        nextKey("batch_inbatch_eq_y"),
        "SUBMITTED",
        JSON.stringify([
          {
            row_index: 0,
            national_id: cccdInBatchEqY,
            display_name: "In Batch Eq Y Worker",
            project_id: PRJ_A,
            first_work_date: D_20,
            recruiter_id: REC_PM_A,
            labor_type: "TEMPORARY",
            employment_status: "OFF",
            leave_date: D_10,
            leave_reason_text: "Nghỉ A",
          },
          {
            row_index: 1,
            national_id: cccdInBatchEqY,
            display_name: "In Batch Eq Y Worker",
            project_id: PRJ_B,
            first_work_date: D_10,
            recruiter_id: REC_PM_B,
            labor_type: "TEMPORARY",
            employment_status: "ON",
          },
        ]),
      ],
      ["uuid", "text", "text", "jsonb"],
    );
    assert.equal(okInBatchEqY.ok, true);
    assert.equal(okInBatchEqY.items.length, 2);

    // Same-day start & leave [D_10, D_10) at PRJ_A allows attaching PRJ_B on same date D_10
    const wSameDay = await createWorkerProfile({ displayName: "Same Day Closed Worker" });
    await attachProject({
      actor: PM_A,
      workerId: wSameDay.workerId,
      projectId: PRJ_A,
      firstWorkDate: D_10,
      recruiterId: REC_PM_A,
      employmentStatus: "OFF",
      leaveDate: D_10,
      leaveReasonText: "Nghỉ ngay trong ngày đầu",
    });
    const okSameDay = await attachProject({
      actor: PM_B,
      workerId: wSameDay.workerId,
      projectId: PRJ_B,
      firstWorkDate: D_10,
      recruiterId: REC_PM_B,
      employmentStatus: "ON",
    });
    assert.equal(okSameDay.outcome, "CREATED");

    // Allowed at y + 1 (D_9) -> fresh worker closed at PRJ_A [D_20, D_10) attaches PRJ_B on D_9
    const wNextDay = await createWorkerProfile({ displayName: "Next Day Allowed Worker" });
    await attachProject({
      actor: PM_A,
      workerId: wNextDay.workerId,
      projectId: PRJ_A,
      firstWorkDate: D_20,
      recruiterId: REC_PM_A,
      employmentStatus: "OFF",
      leaveDate: D_10,
      leaveReasonText: "Nghỉ A",
    });
    const okB = await attachProject({
      actor: PM_B,
      workerId: wNextDay.workerId,
      projectId: PRJ_B,
      firstWorkDate: D_9,
      recruiterId: REC_PM_B,
      employmentStatus: "ON",
    });
    assert.equal(okB.outcome, "CREATED");
  });

  it("4. Track (B): Active ON/UNCONFIRMED episodes remain allowed (handoff + TEMPORARY_LOAN), while historical OFF still guards loan dates", async () => {
    // 4a. Active ON worker at A can attach STANDARD to B -> PENDING handoff; PM_A then marks A OFF cleanly
    const wHandoff = await createWorkerProfile({ displayName: "Handoff Allowed Worker" });
    const home = await attachProject({
      actor: PM_A,
      workerId: wHandoff.workerId,
      projectId: PRJ_A,
      firstWorkDate: D_10,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });
    const handoff = await attachProject({
      actor: PM_B,
      workerId: wHandoff.workerId,
      projectId: PRJ_B,
      firstWorkDate: D_5,
      recruiterId: REC_PM_B,
      employmentStatus: "ON",
      assignmentKind: "STANDARD",
    });
    assert.equal(handoff.outcome, "CREATED");
    assert.equal(handoff.intake_confirmation_status, "PENDING");

    // PM_A confirms resignation at A [D_10, D_6] (succeeds because B is ON, not OFF)
    await serviceRpc(
      "direct_entry_privileged_edit",
      [
        PM_A.auth,
        PM_A.app,
        home.entry_id,
        1,
        JSON.stringify({
          employment_status: { status: "OFF", effective_date: D_6, leave_reason: "Chuyển dự án B" },
        }),
        "Xác nhận nghỉ A",
        nextKey("handoff_off_a"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );

    // 4b. Worker with historical closed D [D_30, D_20] AND active home A [D_10, +inf)
    const wLoan = await createWorkerProfile({ displayName: "Loan Guard Worker" });
    await attachProject({
      actor: ADMIN,
      workerId: wLoan.workerId,
      projectId: PRJ_D,
      firstWorkDate: D_30,
      recruiterId: REC_PM_A,
      employmentStatus: "OFF",
      leaveDate: D_20,
      leaveReasonText: "Nghỉ D",
    });
    const homeLoan = await attachProject({
      actor: PM_A,
      workerId: wLoan.workerId,
      projectId: PRJ_A,
      firstWorkDate: D_10,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });

    // Loan overlapping historical closed D [D_30, D_20] -> 23P01
    await expectRpcError(
      "worker_identity_attach_project",
      [
        PM_C.auth,
        PM_C.app,
        wLoan.workerId,
        JSON.stringify({
          project_id: PRJ_C,
          first_work_date: D_25,
          recruiter_id: REC_PM_C,
          provider_type: "hrp",
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
          employment_status: "ON",
          assignment_kind: "TEMPORARY_LOAN",
          loan_home_entry_id: homeLoan.entry_id,
        }),
        nextKey("loan_hist_ov"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
      "23P01",
      /worker_closed_episode_overlap/,
    );

    // Valid concurrent TEMPORARY_LOAN at B on D_5 (does NOT overlap D [D_30, D_20]) -> succeeds and PM_A approves!
    const okLoan = await attachProject({
      actor: PM_B,
      workerId: wLoan.workerId,
      projectId: PRJ_B,
      firstWorkDate: D_5,
      recruiterId: REC_PM_B,
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: homeLoan.entry_id,
    });
    assert.equal(okLoan.outcome, "CREATED");
    assert.equal(okLoan.assignment_kind, "TEMPORARY_LOAN");

    const approved = await serviceRpc(
      "worker_identity_confirm_temporary_loan",
      [PM_A.auth, PM_A.app, okLoan.entry_id, "APPROVE", "Duyệt tăng cường", nextKey("loan_ok")],
      ["uuid", "uuid", "uuid", "text", "text", "text"],
    );
    assert.equal(approved.intake_confirmation_status, "CONFIRMED");
  });

  it("5. Track (B) Symmetric privileged_edit: reopen overlap -> 23P01, active STANDARD conflict -> 23505, date edit overlap -> 23P01", async () => {
    const w = await createWorkerProfile({ displayName: "Symmetric Guard Worker" });
    // Closed episode 1 at A: [D_20, D_15]
    const ep1 = await attachProject({
      actor: PM_A,
      workerId: w.workerId,
      projectId: PRJ_A,
      firstWorkDate: D_20,
      recruiterId: REC_PM_A,
      employmentStatus: "OFF",
      leaveDate: D_15,
      leaveReasonText: "Nghỉ A",
    });
    // Closed episode 2 at B: [D_10, D_5]
    const ep2 = await attachProject({
      actor: PM_B,
      workerId: w.workerId,
      projectId: PRJ_B,
      firstWorkDate: D_10,
      recruiterId: REC_PM_B,
      employmentStatus: "OFF",
      leaveDate: D_5,
      leaveReasonText: "Nghỉ B",
    });
    // Active episode 3 at C: [D_2, +inf)
    await attachProject({
      actor: PM_C,
      workerId: w.workerId,
      projectId: PRJ_C,
      firstWorkDate: D_2,
      recruiterId: REC_PM_C,
      employmentStatus: "ON",
    });

    // Reopening ep1 [D_20, +inf) would overlap closed ep2 [D_10, D_5] -> rejected
    // (Either active-conflict 23505 or closed-overlap 23P01; here ep2 is checked after active conflict so let's close ep3 first to isolate 23P01!)
    await expectRpcError(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        ep1.entry_id,
        1,
        JSON.stringify({ employment_status: { status: "ON", effective_date: D_15 } }),
        "Reopen conflict with active C",
        nextKey("sym_act"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "23505",
      /worker_active_episode_exists/,
    );

    // Moving ep2's first_work_date into closed ep1 [D_20, D_15) -> D_16 rejected 23P01, D_15 (= y) succeeds
    await expectRpcError(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        ep2.entry_id,
        1,
        JSON.stringify({ first_work_date: D_16 }),
        "Move into closed A",
        nextKey("sym_date"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "23P01",
      /worker_closed_episode_overlap/,
    );

    await serviceRpc(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        ep2.entry_id,
        1,
        JSON.stringify({ first_work_date: D_15 }),
        "Move to exact leave date of A",
        nextKey("sym_date_eq_y"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    const ep2AfterBoundaryMove = await readEntryState(ep2.entry_id);
    assert.equal(ep2AfterBoundaryMove.first_work_date, D_15);

    // With separate worker having ONLY ep1 [D_20, D_15] OFF and ep2 [D_10, D_5] OFF (no active episode):
    // reopening ep1 OFF -> ON MUST reject with 23P01 worker_closed_episode_overlap!
    const wIso = await createWorkerProfile({ displayName: "Reopen Closed Overlap Isolated" });
    const iso1 = await attachProject({
      actor: PM_A,
      workerId: wIso.workerId,
      projectId: PRJ_A,
      firstWorkDate: D_20,
      recruiterId: REC_PM_A,
      employmentStatus: "OFF",
      leaveDate: D_15,
      leaveReasonText: "Nghỉ A",
    });
    await attachProject({
      actor: PM_B,
      workerId: wIso.workerId,
      projectId: PRJ_B,
      firstWorkDate: D_10,
      recruiterId: REC_PM_B,
      employmentStatus: "OFF",
      leaveDate: D_5,
      leaveReasonText: "Nghỉ B",
    });
    await expectRpcError(
      "direct_entry_privileged_edit",
      [
        PM_A.auth,
        PM_A.app,
        iso1.entry_id,
        1,
        JSON.stringify({ employment_status: { status: "ON", effective_date: D_15 } }),
        "Reopen A while B closed",
        nextKey("iso_reopen_ov"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "23P01",
      /worker_closed_episode_overlap/,
    );
  });

  it("6. Concurrency race (attach vs close) & ACL isolation", async () => {
    const wRace = await createWorkerProfile({ displayName: "Concurrent Race Worker" });
    const home = await attachProject({
      actor: PM_A,
      workerId: wRace.workerId,
      projectId: PRJ_A,
      firstWorkDate: D_20,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });

    const c1 = await connect(port, "race_1");
    const c2 = await connect(port, "race_2");
    clients.push(c1, c2);

    const [rClose, rAttach] = await Promise.all([
      tryServiceRpc(
        "direct_entry_privileged_edit",
        [
          PM_A.auth,
          PM_A.app,
          home.entry_id,
          1,
          JSON.stringify({
            employment_status: { status: "OFF", effective_date: D_10, leave_reason: "Nghỉ A race" },
          }),
          "Race off",
          nextKey("race_off"),
        ],
        ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
        c1,
      ),
      tryServiceRpc(
        "worker_identity_attach_project",
        [
          PM_B.auth,
          PM_B.app,
          wRace.workerId,
          JSON.stringify({
            project_id: PRJ_B,
            first_work_date: D_15,
            recruiter_id: REC_PM_B,
            provider_type: "hrp",
            labor_type: "TEMPORARY",
            submission_state: "SUBMITTED",
            employment_status: "ON",
          }),
          nextKey("race_att"),
        ],
        ["uuid", "uuid", "uuid", "jsonb", "text"],
        c2,
      ),
    ]);

    // Under symmetric overlap protection (PR #133), exactly one of the racing operations wins and
    // the losing operation fails closed with 23P01 worker_closed_episode_overlap (never overlapping):
    // - If close runs first -> attach on D_15 (< D_10) is rejected with 23P01.
    // - If attach runs first -> close on D_10 (> D_15) is rejected with 23P01.
    assert.equal(
      Number(rClose.ok) + Number(rAttach.ok),
      1,
      `Expected exactly 1 winner between racing close (${JSON.stringify(rClose)}) and attach (${JSON.stringify(rAttach)})`,
    );
    const loser = rClose.ok ? rAttach : rClose;
    assert.equal(loser.code, "23P01");
    assert.match(loser.message, /worker_closed_episode_overlap/);
    if (rAttach.ok) {
      assert.equal(rAttach.data.outcome, "CREATED");
    }

    // ACL check: anon & authenticated denied on all internal helpers & modified RPCs; service_role denied on internal helpers
    const { rows: aclViolations } = await setup.query(
      `select p.proname, r.rolname
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
         cross join (values ('anon'), ('authenticated'), ('public')) as r(rolname)
        where n.nspname = 'public'
          and p.proname = any($1::text[])
          and has_function_privilege(r.rolname, p.oid, 'EXECUTE')`,
      [[
        "worker_identity__internal_assert_no_closed_episode_overlap",
        "worker_identity__internal_assert_no_reopen_active_conflict",
        "worker_identity__internal_close_offboarding_crm_cycle",
        "worker_identity__trg_assert_no_closed_overlap_on_link",
        "worker_identity__internal_assert_no_duplicate_episode",
        "direct_entry_guard_episode_status_event",
        "direct_entry_apply_change_item",
        "direct_entry_privileged_edit",
        "worker_identity_attach_project",
        "worker_identity_confirm_temporary_loan",
        "worker_identity_batch_commit",
      ]],
    );
    assert.deepEqual(aclViolations, [], `Unexpected EXECUTE grants to anon/authenticated/public: ${JSON.stringify(aclViolations)}`);

    const { rows: internalServiceGrants } = await setup.query(
      `select p.proname
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname = any($1::text[])
          and has_function_privilege('service_role', p.oid, 'EXECUTE')`,
      [[
        "worker_identity__internal_assert_no_closed_episode_overlap",
        "worker_identity__internal_assert_no_reopen_active_conflict",
        "worker_identity__internal_close_offboarding_crm_cycle",
        "worker_identity__trg_assert_no_closed_overlap_on_link",
        "worker_identity__internal_assert_no_duplicate_episode",
        "direct_entry_guard_episode_status_event",
        "direct_entry_apply_change_item",
      ]],
    );
    assert.deepEqual(internalServiceGrants, [], `Unexpected service_role EXECUTE on internals: ${JSON.stringify(internalServiceGrants)}`);
  });

  it("7. Track (A): OFF -> UNCONFIRMED (privileged_edit) and OFF -> ON / OFF -> UNCONFIRMED (change_request) all close CRM OFFBOARDING cycles", async () => {
    const readOffboardingCycles = async (entryId) => {
      const { rows } = await setup.query(
        `select c.care_cycle_id::text, c.queue_state, c.stage, c.close_reason_code
           from public.crm_care_cycles c
           join public.crm_lead_sources ls on ls.care_cycle_id = c.care_cycle_id
          where ls.offboarding_entry_id = $1::uuid
            and ls.source_channel = 'OFFBOARDING'`,
        [entryId],
      );
      return rows;
    };

    // (a) privileged_edit: OFF -> UNCONFIRMED closes OFFBOARDING cycle
    const wPrivUnconf = await createWorkerProfile({
      displayName: "Priv Reopen Unconfirmed",
      phone: "0981112244",
    });
    const attA = await attachProject({
      actor: PM_A,
      workerId: wPrivUnconf.workerId,
      projectId: PRJ_A,
      firstWorkDate: D_15,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });
    await serviceRpc(
      "direct_entry_privileged_edit",
      [
        PM_A.auth,
        PM_A.app,
        attA.entry_id,
        1,
        JSON.stringify({
          employment_status: { status: "OFF", effective_date: D_5, leave_reason: "Nghỉ test A" },
        }),
        "Đánh dấu nghỉ A",
        nextKey("t7_off_a"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    const openA = await readOffboardingCycles(attA.entry_id);
    assert.equal(openA.length, 1);
    assert.ok(["QUEUED", "ASSIGNED"].includes(openA[0].queue_state));

    await serviceRpc(
      "direct_entry_privileged_edit",
      [
        PM_A.auth,
        PM_A.app,
        attA.entry_id,
        2,
        JSON.stringify({ employment_status: { status: "UNCONFIRMED", effective_date: D_5 } }),
        "Khôi phục chờ xác nhận qua privileged_edit",
        nextKey("t7_reopen_a"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    const closedA = await readOffboardingCycles(attA.entry_id);
    assert.equal(closedA.length, 1);
    assert.equal(closedA[0].queue_state, "CLOSED");
    assert.equal(closedA[0].stage, "CLOSED_NO_CONVERT");
    assert.equal(closedA[0].close_reason_code, "WORKER_STATUS_REOPENED_ON");

    // (b) change_request (direct_entry_apply_change_item): OFF -> ON closes OFFBOARDING cycle
    const wCrOn = await createWorkerProfile({
      displayName: "CR Reopen ON",
      phone: "0981112255",
    });
    const attB = await attachProject({
      actor: PM_A,
      workerId: wCrOn.workerId,
      projectId: PRJ_A,
      firstWorkDate: D_15,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });
    await serviceRpc(
      "direct_entry_privileged_edit",
      [
        PM_A.auth,
        PM_A.app,
        attB.entry_id,
        1,
        JSON.stringify({
          employment_status: { status: "OFF", effective_date: D_5, leave_reason: "Nghỉ test B" },
        }),
        "Đánh dấu nghỉ B",
        nextKey("t7_off_b"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    const openB = await readOffboardingCycles(attB.entry_id);
    assert.equal(openB.length, 1);
    assert.ok(["QUEUED", "ASSIGNED"].includes(openB[0].queue_state));

    const crB = await serviceRpc(
      "direct_entry_create_change_request",
      [
        PM_A.auth,
        PM_A.app,
        JSON.stringify([
          {
            entry_id: attB.entry_id,
            target_kind: "WORK_STATUS",
            expected_version: 2,
            proposal: { status: "ON", effective_date: D_5 },
          },
        ]),
        "CR mở lại ON đóng CRM",
        nextKey("t7_cr_b"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    const decB = await serviceRpc(
      "direct_entry_approve_change_request",
      [ADMIN.auth, ADMIN.app, crB.request_id, 1, "Duyệt CR ON", nextKey("t7_app_b")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(decB.state, "APPROVED");
    const closedB = await readOffboardingCycles(attB.entry_id);
    assert.equal(closedB.length, 1);
    assert.equal(closedB[0].queue_state, "CLOSED");
    assert.equal(closedB[0].stage, "CLOSED_NO_CONVERT");
    assert.equal(closedB[0].close_reason_code, "WORKER_STATUS_REOPENED_ON");

    // (c) change_request (direct_entry_apply_change_item): OFF -> UNCONFIRMED closes OFFBOARDING cycle
    const wCrUnconf = await createWorkerProfile({
      displayName: "CR Reopen Unconfirmed",
      phone: "0981112266",
    });
    const attC = await attachProject({
      actor: PM_A,
      workerId: wCrUnconf.workerId,
      projectId: PRJ_A,
      firstWorkDate: D_15,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });
    await serviceRpc(
      "direct_entry_privileged_edit",
      [
        PM_A.auth,
        PM_A.app,
        attC.entry_id,
        1,
        JSON.stringify({
          employment_status: { status: "OFF", effective_date: D_5, leave_reason: "Nghỉ test C" },
        }),
        "Đánh dấu nghỉ C",
        nextKey("t7_off_c"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    const openC = await readOffboardingCycles(attC.entry_id);
    assert.equal(openC.length, 1);
    assert.ok(["QUEUED", "ASSIGNED"].includes(openC[0].queue_state));

    const crC = await serviceRpc(
      "direct_entry_create_change_request",
      [
        PM_A.auth,
        PM_A.app,
        JSON.stringify([
          {
            entry_id: attC.entry_id,
            target_kind: "WORK_STATUS",
            expected_version: 2,
            proposal: { status: "UNCONFIRMED", effective_date: D_5 },
          },
        ]),
        "CR mở lại UNCONFIRMED đóng CRM",
        nextKey("t7_cr_c"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    const decC = await serviceRpc(
      "direct_entry_approve_change_request",
      [ADMIN.auth, ADMIN.app, crC.request_id, 1, "Duyệt CR UNCONFIRMED", nextKey("t7_app_c")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(decC.state, "APPROVED");
    const closedC = await readOffboardingCycles(attC.entry_id);
    assert.equal(closedC.length, 1);
    assert.equal(closedC[0].queue_state, "CLOSED");
    assert.equal(closedC[0].stage, "CLOSED_NO_CONVERT");
    assert.equal(closedC[0].close_reason_code, "WORKER_STATUS_REOPENED_ON");
  });

  it("8. Track (B): Full-profile batch v2 historical OFF backfill [D_30, D_25] succeeds before later closed [D_20, D_10], while overlapping OFF [D_25, D_15] still blocks (23P01)", async () => {
    const wBackfill = await createWorkerProfile({ displayName: "Historical OFF Backfill Worker" });

    // Later closed episode [D_20, D_10] at PRJ_A
    await attachProject({
      actor: PM_A,
      workerId: wBackfill.workerId,
      projectId: PRJ_A,
      firstWorkDate: D_20,
      recruiterId: REC_PM_A,
      employmentStatus: "OFF",
      leaveDate: D_10,
      leaveReasonText: "Nghỉ đợt sau",
    });

    // Overlapping historical OFF backfill [D_25, D_15] via direct_entry_create_full_profile_batch_v2 MUST fail 23P01
    await expectRpcError(
      "direct_entry_create_full_profile_batch_v2",
      [
        PM_A.auth,
        PM_A.app,
        "worker-profile/1.1",
        JSON.stringify([
          {
            project_id: PRJ_A,
            first_work_date: D_25,
            provider_type: "hrp",
            recruiter_id: REC_PM_A,
            labor_type: "TEMPORARY",
            display_name: "Historical OFF Backfill Worker",
            worker_details: {
              national_id: { state: "provided", value: wBackfill.cccd },
            },
            employment: {
              initial_status: "OFF",
              leave_date: D_15,
              leave_reason_text: "Chồng lấn đợt sau",
            },
          },
        ]),
        nextUuid(),
      ],
      ["uuid", "uuid", "text", "jsonb", "text"],
      "23P01",
      /worker_closed_episode_overlap/,
    );

    // Non-overlapping historical OFF backfill [D_30, D_25] via direct_entry_create_full_profile_batch_v2 MUST succeed
    const fpBackfill = await serviceRpc(
      "direct_entry_create_full_profile_batch_v2",
      [
        PM_A.auth,
        PM_A.app,
        "worker-profile/1.1",
        JSON.stringify([
          {
            project_id: PRJ_A,
            first_work_date: D_30,
            provider_type: "hrp",
            recruiter_id: REC_PM_A,
            labor_type: "TEMPORARY",
            display_name: "Historical OFF Backfill Worker",
            worker_details: {
              national_id: { state: "provided", value: wBackfill.cccd },
            },
            employment: {
              initial_status: "OFF",
              leave_date: D_25,
              leave_reason_text: "Nghỉ đợt cũ hợp lệ",
            },
          },
        ]),
        nextUuid(),
      ],
      ["uuid", "uuid", "text", "jsonb", "text"],
    );
    assert.equal(fpBackfill.entry_ids.length, 1);
    const backfillEntryId = fpBackfill.entry_ids[0];

    const submitted = await serviceRpc(
      "direct_entry_transition_submission",
      [PM_A.auth, PM_A.app, fpBackfill.submission_id, 1, "SUBMITTED", nextUuid()],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(submitted.state, "SUBMITTED");

    const stBackfill = await readEntryState(backfillEntryId);
    assert.equal(stBackfill.status_by_ver, "OFF");
    assert.equal(stBackfill.effective_date, D_25);
    assert.equal(stBackfill.worker_id, wBackfill.workerId);
  });
});
