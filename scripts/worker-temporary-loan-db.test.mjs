/**
 * Temporary Loan / Secondment ("Điều động tăng cường tạm thời") — Real PostgreSQL 18 Acceptance & Concurrency Suite.
 *
 * Runs against an isolated PG18 cluster with UAT-equivalent locale (`LC_COLLATE='C'`,
 * `LC_CTYPE='C'`) and full migration replay (326 migrations), verifying:
 *   1. Full end-to-end happy path (A1 + A2 + A3 + A4):
 *      - Home entry A stays ON (0 fake OFF, 0 CRM offboarding cycle).
 *      - PM B lookup exposes privacy-safe `loan_home_candidates`.
 *      - Loan attach creates B = ON + PENDING + counts_for_recruitment_kpi = false + TEMPORARY_LOAN bell to PM A.
 *      - Unauthorized self-approve by PM B / outsider blocked (42501).
 *      - PM A APPROVE keeps A = ON, confirms B with +1 across reporting_overview, scoped_facts/team_drill_down,
 *        hrp_profile_get_me, bi_home_get_summary_v1, and workforce_reporting_scoped (with temporary_loan_on_count = 1
 *        and Mobile Compatibility Lock #614 invariants intact).
 *      - Worker Portal Attendance allows selecting Project A or B (selection_required = true), and Case A2 never
 *        breaks an open shift at A when a pending loan exists.
 *      - Ending B (B -> OFF) leaves A = ON with 0 re-entry, 0 extra KPI for PM A, 0 CRM offboarding cycle.
 *   2. 30-day anti-duplicate KPI window (A3):
 *      - Second loan to SAME Project B within 30 days -> CONFIRMED + counts_for_recruitment_kpi = false (duplicate_kpi_suppressed = true), +0 KPI everywhere.
 *      - Loan to DIFFERENT Project C within 30 days -> counts_for_recruitment_kpi = true (+1 KPI).
 *      - Loan to SAME Project B after > 30 days (40 days later) -> counts_for_recruitment_kpi = true (+1 KPI).
 *   3. Validation guards:
 *      - Vendor & CTV sources rejected (LOAN_INTERNAL_HRP_ONLY).
 *      - UNCONFIRMED status rejected (LOAN_REQUIRES_ACTIVE_STATUS).
 *      - 0 active STANDARD home episodes rejected (LOAN_HOME_ENTRY_REQUIRED).
 *      - Already active at target project rejected (LOAN_ALREADY_ACTIVE_AT_PROJECT).
 *      - Multiple active STANDARD home episodes without explicit loan_home_entry_id rejected (LOAN_HOME_ENTRY_AMBIGUOUS).
 *   4. REJECT decision (current-dated & future-dated) + 1-day shift OFF-before-approve edge case:
 *      - Current-dated REJECT sets B = OFF, A stays ON, +0 KPI, notification resolved LOAN_REJECTED; later A -> OFF does NOT revive/confirm rejected B.
 *      - Future-dated REJECT voids B (`voided_at IS NOT NULL`), A stays ON, +0 KPI.
 *      - 1-day shift: PM B marks B = OFF before PM A opens bell -> notification stays unresolved -> PM A approves next morning -> B becomes CONFIRMED + counts_for_recruitment_kpi = true while staying OFF, A stays ON.
 *   5. Concurrency, Idempotency, Source-OFF reconciliation & ACL isolation:
 *      - Same-key replay succeeds cleanly; opposite decision fails 409 (LOAN_ALREADY_DECIDED).
 *      - 2-connection race (APPROVE vs REJECT) -> strictly 1 succeeds, 1 fails LOAN_ALREADY_DECIDED.
 *      - PM A marking A = OFF while pending loan B waits reconciles B = CONFIRMED respecting 30-day KPI dedup.
 *      - ACL: anon/authenticated denied `worker_identity_confirm_temporary_loan`; all roles incl. service_role denied `worker_identity__internal_loan_kpi_eligible`.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

const PRJ_A = "prj_loan_home_a";
const PRJ_B = "prj_loan_target_b";
const PRJ_C = "prj_loan_target_c";
const PRJ_D = "prj_loan_home_d";
const TEAM_LOAN = "98970000-0000-4000-8000-000000000001";
const TEAM_LOAN_CODE = "TEAM_LOAN_MAIN";
const VENDOR_LOAN = "V_LOAN_TEST";

const SITE_A = { lat: 21.028511, lon: 105.804817 };
const SITE_B = { lat: 10.776889, lon: 106.700806 };
const SITE_C = { lat: 16.047079, lon: 108.20623 };

const VALID_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01,
  0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
]);
const VALID_JPEG_SHA = createHash("sha256").update(VALID_JPEG).digest("hex");

let seq = 1;
let cccdSeq = 1;
function nextUuid() {
  return `98980000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function nextKey(prefix) {
  return `loan_${prefix}_${seq++}`;
}
function nextCccd() {
  return `004095${String(cccdSeq++).padStart(6, "0")}`;
}
function sha256(val) {
  return createHash("sha256").update(String(val), "utf8").digest("hex");
}
function teamBucketKey(code) {
  return `team.${Buffer.from(code, "utf8").toString("base64url")}`;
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

async function connect(port, appName = "worker_temporary_loan") {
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

function assertOverviewInvariants(ov, label) {
  assert.equal(
    ov.kpi.working_count + ov.kpi.waiting_count + ov.kpi.left_count + ov.kpi.unknown_count,
    ov.kpi.eligible_episode_total,
    `${label}: working + waiting + left + unknown == eligible_episode_total`,
  );
  assert.equal(
    ov.hiring_pace.total_hired,
    ov.kpi.hired_in_period_count,
    `${label}: hiring_pace.total_hired == kpi.hired_in_period_count`,
  );
  const dailySum = ov.hiring_pace.daily_series.reduce((sum, d) => sum + d.count, 0);
  assert.equal(dailySum, ov.kpi.hired_in_period_count, `${label}: daily_series sum`);
  for (const [name, rows] of Object.entries(ov.breakdowns)) {
    const sum = rows.reduce((acc, r) => acc + r.count, 0);
    assert.equal(sum, ov.kpi.hired_in_period_count, `${label}: breakdown ${name} sum`);
  }
}

describe("Worker Temporary Loan / Secondment (PG18, LC_COLLATE=C)", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let setup = null;

  let TODAY_VN = "";
  let YESTERDAY_VN = "";
  let DAYS_AGO_5 = "";
  let DAYS_AGO_4 = "";
  let DAYS_AGO_10 = "";
  let DAYS_AGO_40 = "";
  let DAYS_AGO_38 = "";
  let DAYS_AGO_45 = "";
  let TOMORROW_VN = "";

  let deptByKey = {};
  let grpByCode = {};
  let ADMIN = null;
  let PM_A = null;
  let PM_B = null;
  let PM_C = null;
  let PM_D = null;
  let OUTSIDER = null;

  let REC_PM_A = null;
  let REC_PM_B = null;
  let REC_PM_C = null;
  let REC_PM_D = null;
  let REC_VENDOR = null;
  let COLLAB_ID = null;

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

  async function dbNowIso() {
    const { rows: [r] } = await setup.query("select pg_catalog.clock_timestamp() as ts");
    return new Date(r.ts).toISOString();
  }

  async function seedPerson({ slug, displayName, deptId, enabled = true }) {
    const auth = nextUuid();
    const app = nextUuid();
    const personId = nextUuid();
    const empCode = `HRP9${String(seq).padStart(3, "0")}`;
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      auth,
      `${slug}@hrpartner.local`,
    ]);
    await setup.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, $4, true, 1)`,
      [app, auth, displayName, enabled],
    );
    if (deptId) {
      await setup.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
         values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
        [personId, empCode, displayName],
      );
      await setup.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed person link')`,
        [app, personId],
      );
      await setup.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed dept membership')`,
        [personId, deptId],
      );
    }
    return { auth, app, personId, name: displayName };
  }

  async function seedGroup(code, name, deptId, capabilities) {
    const groupId = nextUuid();
    await setup.query(
      `insert into public.authz_user_groups (group_id, code, name, description, department_id, team_id, is_system_admin, active, version)
       values ($1::uuid, $2, $3, 'Temporary loan test group', $4::uuid, null, false, true, 1)`,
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

  async function seedRecruiterAndPm({ name, appUserId, teamId = TEAM_LOAN, projectIds = [] }) {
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
          date_of_birth: "1995-05-15",
          gender: "MALE",
          phone: phone ?? `098${String(cccdSeq).padStart(7, "0")}`,
          address: "Hà Nội",
        }),
        nextKey("create_wp"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    return { cccd, workerId: res.profile.worker_id, workerCode: res.profile.worker_code, raw: res };
  }

  async function attachProject({
    actor = ADMIN,
    workerId,
    projectId,
    firstWorkDate = TODAY_VN,
    recruiterId = REC_PM_A,
    providerType = "hrp",
    collaboratorId = null,
    laborType = "TEMPORARY",
    submissionState = "SUBMITTED",
    employmentStatus = "ON",
    assignmentKind = undefined,
    loanHomeEntryId = undefined,
    loanCountsForRecruitmentKpi = undefined,
    client = setup,
  }) {
    const payload = {
      project_id: projectId,
      first_work_date: firstWorkDate,
      recruiter_id: recruiterId,
      provider_type: providerType,
      ...(collaboratorId ? { collaborator_id: collaboratorId } : {}),
      labor_type: laborType,
      submission_state: submissionState,
      employment_status: employmentStatus,
      ...(assignmentKind ? { assignment_kind: assignmentKind } : {}),
      ...(loanHomeEntryId ? { loan_home_entry_id: loanHomeEntryId } : {}),
      ...(loanCountsForRecruitmentKpi !== undefined
        ? { loan_counts_for_recruitment_kpi: loanCountsForRecruitmentKpi }
        : {}),
    };
    return serviceRpc(
      "worker_identity_attach_project",
      [actor.auth, actor.app, workerId, JSON.stringify(payload), nextKey("attach")],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
      client,
    );
  }

  async function decideLoan({
    actor,
    entryId,
    decision,
    reason = null,
    idempotencyKey = nextKey("loan_dec"),
    client = setup,
  }) {
    return serviceRpc(
      "worker_identity_confirm_temporary_loan",
      [actor.auth, actor.app, entryId, decision, reason, idempotencyKey],
      ["uuid", "uuid", "uuid", "text", "text", "text"],
      client,
    );
  }

  async function markEntryOff({
    actor = ADMIN,
    entryId,
    version,
    effectiveDate = TODAY_VN,
    leaveReason = "Kết thúc tăng cường, trả về dự án chính",
    reason = "End episode",
    client = setup,
  }) {
    let ver = version;
    if (ver === undefined) {
      const { rows: [r] } = await setup.query("select version from public.direct_entries where entry_id = $1::uuid", [entryId]);
      ver = r.version;
    }
    return serviceRpc(
      "direct_entry_privileged_edit",
      [
        actor.auth,
        actor.app,
        entryId,
        ver,
        JSON.stringify({
          employment_status: { status: "OFF", effective_date: effectiveDate, leave_reason: leaveReason },
        }),
        reason,
        nextKey("off"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      client,
    );
  }

  async function readEntryState(entryId) {
    const { rows: [row] } = await setup.query(
      `select e.entry_id::text, e.version, e.worker_id::text, e.project_id, e.recruiter_id::text,
              e.assignment_kind, e.loan_home_entry_id::text, e.counts_for_recruitment_kpi,
              e.intake_confirmation_status, e.intake_confirmed_at,
              e.transfer_source_entry_id::text, e.transfer_activation_pending, e.voided_at,
              (select ev.status from public.direct_entry_employment_status_events ev
                where ev.entry_id = e.entry_id
                  and not exists (select 1 from public.direct_entry_employment_status_events sup where sup.supersedes_event_id = ev.event_id)
                order by ev.effective_date desc, ev.version desc limit 1) as latest_status
         from public.direct_entries e
        where e.entry_id = $1::uuid`,
      [entryId],
    );
    return row;
  }

  async function provisionWorkerAccountWithSession(entryId) {
    const { rows: [er] } = await setup.query("select version from public.direct_entries where entry_id = $1::uuid", [entryId]);
    const beg = await serviceRpc(
      "worker_account_provision_begin",
      [ADMIN.auth, ADMIN.app, entryId, er.version, "Provision worker account", nextKey("wa_beg")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const workerAuth = nextUuid();
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      workerAuth,
      `${beg.internal_login_code}@worker.hrpartner.local`,
    ]);
    const fin = await serviceRpc(
      "worker_account_provision_finalize",
      [ADMIN.auth, ADMIN.app, entryId, beg.intent_id, beg.intent_token, workerAuth, nextKey("wa_fin")],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text"],
    );
    const sessionId = nextUuid();
    await setup.query(
      `insert into auth.sessions (id, user_id, created_at, not_after)
       select $1::uuid, $2::uuid, greatest(wa.session_revoked_before, pg_catalog.clock_timestamp()), null
         from public.worker_accounts wa
        where wa.worker_account_id = $3::uuid`,
      [sessionId, workerAuth, fin.worker_account_id],
    );
    return {
      authSubject: workerAuth,
      appUserId: fin.app_user_id,
      workerAccountId: fin.worker_account_id,
      sessionId,
    };
  }

  function punchArgs({ worker, entryId, punchType, pairedCheckinId = null, lat, lon, gpsCapturedAt }) {
    const clientRequestId = nextUuid();
    const key = `preview/active/${worker.workerAccountId}/${clientRequestId}.jpg`;
    const fp = sha256(JSON.stringify({ worker: worker.workerAccountId, entryId, punchType, lat, lon, clientRequestId }));
    return {
      args: [
        worker.authSubject,
        worker.appUserId,
        worker.sessionId,
        entryId,
        punchType,
        pairedCheckinId,
        clientRequestId,
        fp,
        lat,
        lon,
        12.0,
        gpsCapturedAt,
        true,
        key,
        VALID_JPEG_SHA,
        VALID_JPEG.byteLength,
        "image/jpeg",
        "hrp-worker-attendance-preview",
        50.0,
        60,
        16,
        true,
        null,
        null,
      ],
      casts: [
        "uuid", "uuid", "uuid", "uuid", "text", "uuid", "uuid", "text",
        "double precision", "double precision", "double precision", "timestamptz",
        "boolean", "text", "text", "bigint", "text", "text",
        "double precision", "integer", "integer", "boolean", "text", "integer",
      ],
    };
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb and pg_ctl binaries are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "worker-temp-loan-pg18-"));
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

    setup = await connect(port, "worker_temp_loan_setup");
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
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18loan", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    const allMigs = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    assert.equal(applyRes.totalCount, allMigs.length);
    assert.equal(applyRes.appliedCount, allMigs.length);

    const { rows: [dates] } = await setup.query(
      `with d as (select public.direct_entry_authorization_date() as today_vn)
       select d.today_vn::text as today_vn,
              (d.today_vn - 1)::text as yesterday_vn,
              (d.today_vn - 4)::text as days_ago_4,
              (d.today_vn - 5)::text as days_ago_5,
              (d.today_vn - 10)::text as days_ago_10,
              (d.today_vn - 38)::text as days_ago_38,
              (d.today_vn - 40)::text as days_ago_40,
              (d.today_vn - 45)::text as days_ago_45,
              (d.today_vn + 1)::text as tomorrow_vn
         from d`,
    );
    TODAY_VN = dates.today_vn;
    YESTERDAY_VN = dates.yesterday_vn;
    DAYS_AGO_4 = dates.days_ago_4;
    DAYS_AGO_5 = dates.days_ago_5;
    DAYS_AGO_10 = dates.days_ago_10;
    DAYS_AGO_38 = dates.days_ago_38;
    DAYS_AGO_40 = dates.days_ago_40;
    DAYS_AGO_45 = dates.days_ago_45;
    TOMORROW_VN = dates.tomorrow_vn;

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
       values ($1, 'Dự Án Chính A', true, 1),
              ($2, 'Dự Án Tăng Cường B', true, 1),
              ($3, 'Dự Án Tăng Cường C', true, 1),
              ($4, 'Dự Án Chính D', true, 1)`,
      [PRJ_A, PRJ_B, PRJ_C, PRJ_D],
    );
    await setup.query(
      `insert into public.teams (team_id, code, display_name, active)
       values ($1::uuid, $2, 'Team Loan Main', true)`,
      [TEAM_LOAN, TEAM_LOAN_CODE],
    );

    ADMIN = await seedPerson({ slug: "loan_admin", displayName: "Admin Loan", deptId: deptByKey.MANAGEMENT_BOD });
    await setup.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed Owner', true, 'PROTECTED_OWNER_ADMIN')`,
      [grpByCode.SYSTEM_ADMIN, ADMIN.app],
    );

    for (const [prjId, label, site] of [
      [PRJ_A, "Site A", SITE_A],
      [PRJ_B, "Site B", SITE_B],
      [PRJ_C, "Site C", SITE_C],
    ]) {
      await serviceRpc(
        "direct_entry_update_project_location",
        [ADMIN.auth, ADMIN.app, prjId, 1, label, site.lat, site.lon, 200, false, `Coords ${label}`, nextUuid()],
        ["uuid", "uuid", "text", "integer", "text", "numeric", "numeric", "integer", "boolean", "text", "text"],
      );
    }

    const grpOps = await seedGroup("GRP_LOAN_OPS", "Loan Ops", deptByKey.RECRUITMENT, [
      "entry_create",
      "entry_own",
      "submission_create",
      "change_request_create",
      "document_upload",
      "document_view",
    ]);

    PM_A = await seedPerson({ slug: "loan_pm_a", displayName: "QLDA Dự Án A", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, PM_A.app);
    REC_PM_A = await seedRecruiterAndPm({ name: "QLDA A", appUserId: PM_A.app, projectIds: [PRJ_A] });

    PM_B = await seedPerson({ slug: "loan_pm_b", displayName: "QLDA Dự Án B", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, PM_B.app);
    REC_PM_B = await seedRecruiterAndPm({ name: "QLDA B", appUserId: PM_B.app, projectIds: [PRJ_B] });

    PM_C = await seedPerson({ slug: "loan_pm_c", displayName: "QLDA Dự Án C", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, PM_C.app);
    REC_PM_C = await seedRecruiterAndPm({ name: "QLDA C", appUserId: PM_C.app, projectIds: [PRJ_C] });

    PM_D = await seedPerson({ slug: "loan_pm_d", displayName: "QLDA Dự Án D", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, PM_D.app);
    REC_PM_D = await seedRecruiterAndPm({ name: "QLDA D", appUserId: PM_D.app, projectIds: [PRJ_D] });

    OUTSIDER = await seedPerson({ slug: "loan_outsider", displayName: "Outsider Loan", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, OUTSIDER.app);

    // Seed Vendor + CTV collaborator for HRP-only rejection tests
    await serviceRpc(
      "direct_entry_create_vendor",
      [ADMIN.auth, ADMIN.app, 0, VENDOR_LOAN, "Vendor Loan Test", "2025-01-01", "Seed vendor", nextKey("cv")],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text"],
    );
    const { rows: [vr] } = await setup.query(
      "select recruiter_id::text from public.recruiter_provider_memberships where vendor_id = $1 and is_current = true",
      [VENDOR_LOAN],
    );
    REC_VENDOR = vr.recruiter_id;

    const collabRes = await serviceRpc(
      "direct_entry_create_collaborator",
      [ADMIN.auth, ADMIN.app, 0, "CTV_LOAN_01", "CTV Loan Test", "Seed CTV", nextKey("ctv")],
      ["uuid", "uuid", "integer", "text", "text", "text", "text"],
    );
    COLLAB_ID = collabRes.collaborator?.collaborator_id ?? collabRes.collaborator_id ?? "CTV_LOAN_01";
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

  it("1. End-to-end happy path: keep A=ON, bell confirm by PM A, all KPI + Workforce + Attendance + end loan cleanly", async () => {
    const w1 = await createWorkerProfile({ displayName: "Nguyễn Tăng Cường Một" });

    // Worker starts ON at Project A on DAYS_AGO_10
    const homeAttach = await attachProject({
      actor: PM_A,
      workerId: w1.workerId,
      projectId: PRJ_A,
      firstWorkDate: DAYS_AGO_10,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });
    const entryA = homeAttach.entry_id;
    assert.equal(homeAttach.assignment_kind, "STANDARD");
    assert.equal(homeAttach.counts_for_recruitment_kpi, true);
    assert.equal(homeAttach.intake_confirmation_status, "CONFIRMED");

    // Worker already has a Worker Portal account at home Project A before loan begins
    const workerAcc = await provisionWorkerAccountWithSession(entryA);

    // PM_B looks up W1 by CCCD (PM_B does NOT manage PRJ_A) -> loan_home_candidates exposes PRJ_A safely!
    const lookupByPmB = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [PM_B.auth, PM_B.app, w1.cccd],
      ["uuid", "uuid", "text"],
    );
    assert.equal(lookupByPmB.status, "EXISTING_PROFILE");
    assert.ok(Array.isArray(lookupByPmB.profile.loan_home_candidates));
    assert.equal(lookupByPmB.profile.loan_home_candidates.length, 1);
    assert.equal(lookupByPmB.profile.loan_home_candidates[0].entry_id, entryA);
    assert.equal(lookupByPmB.profile.loan_home_candidates[0].project_id, PRJ_A);
    assert.equal(lookupByPmB.profile.loan_home_candidates[0].project_name, "Dự Án Chính A");

    // Baseline KPIs before loan
    const ovBefore = await serviceRpc(
      "direct_entry_reporting_overview",
      [ADMIN.auth, ADMIN.app, DAYS_AGO_10, TODAY_VN, "all"],
      ["uuid", "uuid", "date", "date", "text"],
    );
    assert.equal(ovBefore.kpi.hired_in_period_count, 1);
    assert.equal(ovBefore.kpi.temporary_loan_active_count, 0);
    assert.equal(ovBefore.kpi.temporary_loan_hired_count, 0);
    assertOverviewInvariants(ovBefore, "before loan");

    const hrpBeforePmB = await serviceRpc(
      "hrp_profile_get_me",
      [PM_B.auth, PM_B.app, DAYS_AGO_10, TODAY_VN, TODAY_VN],
      ["uuid", "uuid", "date", "date", "date"],
    );
    const biHomeBeforePmB = await serviceRpc(
      "bi_home_get_summary_v1",
      [PM_B.auth, PM_B.app],
      ["uuid", "uuid"],
    );

    // PM_B attaches TEMPORARY_LOAN at Project B on DAYS_AGO_5
    const loanAttach = await attachProject({
      actor: PM_B,
      workerId: w1.workerId,
      projectId: PRJ_B,
      firstWorkDate: DAYS_AGO_5,
      recruiterId: REC_PM_B,
      providerType: "hrp",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: entryA,
    });
    const entryB = loanAttach.entry_id;
    assert.equal(loanAttach.assignment_kind, "TEMPORARY_LOAN");
    assert.equal(loanAttach.loan_home_entry_id, entryA);
    assert.equal(loanAttach.intake_confirmation_status, "PENDING");
    assert.equal(loanAttach.counts_for_recruitment_kpi, false);

    // A MUST still be ON, and B is ON + PENDING + counts_for_recruitment_kpi = false
    const stA1 = await readEntryState(entryA);
    const stB1 = await readEntryState(entryB);
    assert.equal(stA1.latest_status, "ON");
    assert.equal(stB1.latest_status, "ON");
    assert.equal(stB1.assignment_kind, "TEMPORARY_LOAN");
    assert.equal(stB1.loan_home_entry_id, entryA);
    assert.equal(stB1.intake_confirmation_status, "PENDING");
    assert.equal(stB1.counts_for_recruitment_kpi, false);

    // Bell notification for PM_A has notification_kind = 'TEMPORARY_LOAN' & target_project_name
    const notifPmA = await serviceRpc(
      "worker_identity_list_transfer_notifications",
      [PM_A.app, false, 30],
      ["uuid", "boolean", "integer"],
    );
    const loanNotif = notifPmA.items.find((n) => n.target_entry_id === entryB);
    assert.ok(loanNotif, "PM A must receive TEMPORARY_LOAN bell notification");
    assert.equal(loanNotif.notification_kind, "TEMPORARY_LOAN");
    assert.equal(loanNotif.target_project_name, "Dự Án Tăng Cường B");
    assert.equal(loanNotif.resolved_at, null);

    // Directory search & detail show pending loan metadata on A and loan metadata on B
    const dirA = await serviceRpc(
      "direct_entry_list_workers",
      [PM_A.auth, PM_A.app, "managed", PRJ_A, null, "ON", null, 25, w1.workerCode, null, null, null, null],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "integer", "text", "date", "date", "text", "text"],
    );
    assert.equal(dirA.items.length, 1);
    assert.equal(dirA.items[0].pending_loan_target_entry_id, entryB);
    assert.equal(dirA.items[0].pending_loan_target_project_name, "Dự Án Tăng Cường B");

    const dirB = await serviceRpc(
      "worker_identity_get_worker_directory_by_entry",
      [PM_B.app, "managed", entryB, PRJ_B, null],
      ["uuid", "text", "uuid", "text", "date"],
    );
    assert.equal(dirB.items.length, 1);
    assert.equal(dirB.items[0].assignment_kind, "TEMPORARY_LOAN");
    assert.equal(dirB.items[0].loan_home_entry_id, entryA);
    assert.equal(dirB.items[0].loan_home_project_name, "Dự Án Chính A");
    assert.equal(dirB.items[0].counts_for_recruitment_kpi, false);

    const readProjB = await serviceRpc(
      "direct_entry_read_projection",
      [PM_B.auth, PM_B.app, entryB],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(readProjB.assignment_kind, "TEMPORARY_LOAN");
    assert.equal(readProjB.loan_home_project_name, "Dự Án Chính A");
    assert.equal(readProjB.counts_for_recruitment_kpi, false);

    // KPI BEFORE approval: B does NOT count yet
    const ovPending = await serviceRpc(
      "direct_entry_reporting_overview",
      [ADMIN.auth, ADMIN.app, DAYS_AGO_10, TODAY_VN, "all"],
      ["uuid", "uuid", "date", "date", "text"],
    );
    assert.equal(ovPending.kpi.hired_in_period_count, 1);
    assert.equal(ovPending.kpi.temporary_loan_hired_count, 0);

    // Security: PM_B cannot self-approve; OUTSIDER cannot approve
    await expectRpcError(
      "worker_identity_confirm_temporary_loan",
      [PM_B.auth, PM_B.app, entryB, "APPROVE", null, nextKey("self_app")],
      ["uuid", "uuid", "uuid", "text", "text", "text"],
      "42501",
      /LOAN_APPROVAL_DENIED/,
    );
    await expectRpcError(
      "worker_identity_confirm_temporary_loan",
      [OUTSIDER.auth, OUTSIDER.app, entryB, "APPROVE", null, nextKey("out_app")],
      ["uuid", "uuid", "uuid", "text", "text", "text"],
      "42501",
      /LOAN_APPROVAL_DENIED/,
    );

    // PM_A APPROVES temporary loan!
    const approved = await decideLoan({
      actor: PM_A,
      entryId: entryB,
      decision: "APPROVE",
      reason: "Dự án A đang ít việc, đồng ý tăng cường",
    });
    assert.equal(approved.decision, "APPROVE");
    assert.equal(approved.changed, true);
    assert.equal(approved.intake_confirmation_status, "CONFIRMED");
    assert.equal(approved.counts_for_recruitment_kpi, true);
    assert.equal(approved.duplicate_kpi_suppressed, false);

    // Verify A STILL ON, B CONFIRMED + KPI=true, bell resolved LOAN_CONFIRMED
    const stA2 = await readEntryState(entryA);
    const stB2 = await readEntryState(entryB);
    assert.equal(stA2.latest_status, "ON");
    assert.equal(stB2.latest_status, "ON");
    assert.equal(stB2.intake_confirmation_status, "CONFIRMED");
    assert.equal(stB2.counts_for_recruitment_kpi, true);

    const notifPmAAfter = await serviceRpc(
      "worker_identity_list_transfer_notifications",
      [PM_A.app, true, 30],
      ["uuid", "boolean", "integer"],
    );
    const resolvedNotif = notifPmAAfter.items.find((n) => n.target_entry_id === entryB);
    assert.ok(resolvedNotif.resolved_at, "Notification must be resolved after approval");
    assert.equal(resolvedNotif.resolution_reason, "LOAN_CONFIRMED");

    // Directory on A now shows active_loan_out_project_name = 'Dự Án Tăng Cường B'
    const dirAAfter = await serviceRpc(
      "worker_identity_list_workers_filtered",
      [PM_A.app, "managed", w1.workerId, null, PRJ_A, null, 25, null, null, "ON", null, null, null, null, null, false],
      ["uuid", "text", "uuid", "text", "text", "text", "integer", "date", "uuid", "text", "text", "date", "date", "text", "text", "boolean"],
    );
    assert.equal(dirAAfter.items[0].pending_loan_target_entry_id, null);
    assert.equal(dirAAfter.items[0].active_loan_out_project_name, "Dự Án Tăng Cường B");

    // Reporting checks after approval: +1 across ALL paths!
    const ovApproved = await serviceRpc(
      "direct_entry_reporting_overview",
      [ADMIN.auth, ADMIN.app, DAYS_AGO_10, TODAY_VN, "all"],
      ["uuid", "uuid", "date", "date", "text"],
    );
    assert.equal(ovApproved.kpi.hired_in_period_count, 2);
    assert.equal(ovApproved.kpi.temporary_loan_active_count, 1);
    assert.equal(ovApproved.kpi.temporary_loan_hired_count, 1);
    assertOverviewInvariants(ovApproved, "after loan approved");

    const wfApproved = await serviceRpc(
      "direct_entry_workforce_reporting_scoped",
      [ADMIN.auth, ADMIN.app, JSON.stringify({ from: DAYS_AGO_10, to: TODAY_VN, mode: "full" })],
      ["uuid", "uuid", "jsonb"],
    );
    assert.equal(wfApproved.snapshot.on_count, 2);
    assert.equal(wfApproved.snapshot.temporary_loan_on_count, 1);
    assert.equal(
      wfApproved.snapshot.on_count + wfApproved.snapshot.unconfirmed_count + wfApproved.snapshot.off_count + wfApproved.snapshot.unknown_count,
      wfApproved.snapshot.eligible_episode_total,
    );

    const drillApproved = await serviceRpc(
      "direct_entry_reporting_team_drill_down",
      [ADMIN.auth, ADMIN.app, teamBucketKey(TEAM_LOAN_CODE), JSON.stringify({ from: DAYS_AGO_10, to: TODAY_VN }), null, 50],
      ["uuid", "uuid", "text", "jsonb", "text", "integer"],
    );
    assert.equal(drillApproved.rows.length, 2, "Team drill-down counts both A and approved loan B");
    assert.equal(drillApproved.total, 2);

    const hrpAfterPmB = await serviceRpc(
      "hrp_profile_get_me",
      [PM_B.auth, PM_B.app, DAYS_AGO_10, TODAY_VN, TODAY_VN],
      ["uuid", "uuid", "date", "date", "date"],
    );
    assert.equal(
      hrpAfterPmB.recruitment_kpi.hired_confirmed_count,
      hrpBeforePmB.recruitment_kpi.hired_confirmed_count + 1,
      "hrp_profile_get_me must count confirmed temporary loan (+1)",
    );

    const biHomeAfterPmB = await serviceRpc(
      "bi_home_get_summary_v1",
      [PM_B.auth, PM_B.app],
      ["uuid", "uuid"],
    );
    assert.equal(
      biHomeAfterPmB.card_recruit_ops.my_hired_month_count,
      biHomeBeforePmB.card_recruit_ops.my_hired_month_count + 1,
      "bi_home_get_summary_v1 must count confirmed temporary loan (+1)",
    );

    // Attendance A4: Worker sees BOTH Project A and Project B (selection_required = true)
    const attCtx = await serviceRpc(
      "worker_attendance_get_context",
      [workerAcc.authSubject, workerAcc.appUserId, workerAcc.sessionId, 16],
      ["uuid", "uuid", "uuid", "integer"],
    );
    assert.equal(attCtx.eligible_episodes.length, 2);
    assert.equal(attCtx.selection_required, true);
    const projectIds = attCtx.eligible_episodes.map((p) => p.project_id).sort();
    assert.deepEqual(projectIds, [PRJ_A, PRJ_B].sort());

    // Worker checks in at Project A, then check-out still works (Case A2 does NOT break open shift for TEMPORARY_LOAN)
    const tIn = await dbNowIso();
    const inArgs = punchArgs({
      worker: workerAcc,
      entryId: entryA,
      punchType: "CHECK_IN",
      lat: SITE_A.lat,
      lon: SITE_A.lon,
      gpsCapturedAt: tIn,
    });
    const checkInRes = await serviceRpc("worker_attendance_record_punch", inArgs.args, inArgs.casts);
    assert.ok(checkInRes.event_id);

    const attCtxOpen = await serviceRpc(
      "worker_attendance_get_context",
      [workerAcc.authSubject, workerAcc.appUserId, workerAcc.sessionId, 16],
      ["uuid", "uuid", "uuid", "integer"],
    );
    assert.ok(attCtxOpen.open_shift, "Open shift at home Project A must stay intact during loan");
    assert.equal(attCtxOpen.stale_open_shift, null);

    const tOut = await dbNowIso();
    const outArgs = punchArgs({
      worker: workerAcc,
      entryId: entryA,
      punchType: "CHECK_OUT",
      pairedCheckinId: checkInRes.event_id,
      lat: SITE_A.lat,
      lon: SITE_A.lon,
      gpsCapturedAt: tOut,
    });
    const checkOutRes = await serviceRpc("worker_attendance_record_punch", outArgs.args, outArgs.casts);
    assert.ok(checkOutRes.event_id);

    // PM_B ends the loan (entryB -> OFF on DAYS_AGO_4)
    await markEntryOff({ actor: PM_B, entryId: entryB, effectiveDate: DAYS_AGO_4 });
    const stA3 = await readEntryState(entryA);
    const stB3 = await readEntryState(entryB);
    assert.equal(stA3.latest_status, "ON", "Home entry A must remain ON after loan ends");
    assert.equal(stB3.latest_status, "OFF", "Loan entry B is now OFF");

    // 0 CRM offboarding cycle created for W1 because A is STILL ON!
    const { rows: crmCycles } = await setup.query(
      `select cc.care_cycle_id
         from public.crm_care_cycles cc
         join public.crm_contacts ct on ct.contact_id = cc.contact_id
        where ct.worker_id = $1::uuid`,
      [w1.workerId],
    );
    assert.equal(crmCycles.length, 0, "Ending temporary loan while home entry is ON must NOT open CRM offboarding cycle");

    // temporary_loan_active_count drops back to 0, hired_in_period_count stays 2 (0 re-entry, 0 extra KPI for PM A)
    const ovEnded = await serviceRpc(
      "direct_entry_reporting_overview",
      [ADMIN.auth, ADMIN.app, DAYS_AGO_10, TODAY_VN, "all"],
      ["uuid", "uuid", "date", "date", "text"],
    );
    assert.equal(ovEnded.kpi.hired_in_period_count, 2);
    assert.equal(ovEnded.kpi.temporary_loan_active_count, 0);
    assert.equal(ovEnded.kpi.temporary_loan_hired_count, 1);

    // 2. 30-day anti-duplicate KPI: Same worker W1 loaned AGAIN to Project B within 30 days (TODAY_VN)
    const loan2 = await attachProject({
      actor: PM_B,
      workerId: w1.workerId,
      projectId: PRJ_B,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_B,
      providerType: "hrp",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: entryA,
    });
    const dec2 = await decideLoan({ actor: PM_A, entryId: loan2.entry_id, decision: "APPROVE" });
    assert.equal(dec2.intake_confirmation_status, "CONFIRMED");
    assert.equal(dec2.counts_for_recruitment_kpi, false, "2nd loan to same project within 30d must NOT earn KPI");
    assert.equal(dec2.duplicate_kpi_suppressed, true);

    const ovAfterDup = await serviceRpc(
      "direct_entry_reporting_overview",
      [ADMIN.auth, ADMIN.app, DAYS_AGO_10, TODAY_VN, "all"],
      ["uuid", "uuid", "date", "date", "text"],
    );
    assert.equal(ovAfterDup.kpi.hired_in_period_count, 2, "Duplicate 30d loan adds +0 to hired_in_period_count");
    assert.equal(ovAfterDup.kpi.temporary_loan_hired_count, 1, "Duplicate 30d loan adds +0 to temporary_loan_hired_count");
    assert.equal(ovAfterDup.kpi.temporary_loan_active_count, 1, "Active loan count reflects currently ON loan");

    const hrpAfterDupPmB = await serviceRpc(
      "hrp_profile_get_me",
      [PM_B.auth, PM_B.app, DAYS_AGO_10, TODAY_VN, TODAY_VN],
      ["uuid", "uuid", "date", "date", "date"],
    );
    assert.equal(
      hrpAfterDupPmB.recruitment_kpi.hired_confirmed_count,
      hrpAfterPmB.recruitment_kpi.hired_confirmed_count,
      "hrp_profile_get_me must NOT double-count 30d duplicate loan",
    );
    const biHomeAfterDupPmB = await serviceRpc(
      "bi_home_get_summary_v1",
      [PM_B.auth, PM_B.app],
      ["uuid", "uuid"],
    );
    assert.equal(
      biHomeAfterDupPmB.card_recruit_ops.my_hired_month_count,
      biHomeAfterPmB.card_recruit_ops.my_hired_month_count,
      "bi_home_get_summary_v1 must NOT double-count 30d duplicate loan",
    );

    // End loan2, then loan W1 to DIFFERENT Project C -> MUST earn +1 KPI!
    await markEntryOff({ actor: PM_B, entryId: loan2.entry_id, effectiveDate: TODAY_VN });
    const loanC = await attachProject({
      actor: PM_C,
      workerId: w1.workerId,
      projectId: PRJ_C,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_C,
      providerType: "hrp",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: entryA,
    });
    const decC = await decideLoan({ actor: PM_A, entryId: loanC.entry_id, decision: "APPROVE" });
    assert.equal(decC.counts_for_recruitment_kpi, true, "Loan to DIFFERENT Project C earns +1 KPI");
    assert.equal(decC.duplicate_kpi_suppressed, false);

    // Clean up W1's loanC
    await markEntryOff({ actor: PM_C, entryId: loanC.entry_id, effectiveDate: TODAY_VN });
  });

  it("2. 30-day boundary: same worker loaned to same project > 30 days later (40 days) earns +1 KPI", async () => {
    const w2 = await createWorkerProfile({ displayName: "Trần Tăng Cường Sau 30 Ngày" });
    const home = await attachProject({
      actor: PM_A,
      workerId: w2.workerId,
      projectId: PRJ_A,
      firstWorkDate: DAYS_AGO_45,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });

    const oldLoan = await attachProject({
      actor: PM_B,
      workerId: w2.workerId,
      projectId: PRJ_B,
      firstWorkDate: DAYS_AGO_40,
      recruiterId: REC_PM_B,
      providerType: "hrp",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: home.entry_id,
    });
    const decOld = await decideLoan({ actor: PM_A, entryId: oldLoan.entry_id, decision: "APPROVE" });
    assert.equal(decOld.counts_for_recruitment_kpi, true);
    // Simulate historical loan whose KPI was actually confirmed 40 days ago (anti-backdate gaming uses intake_confirmed_at!)
    await setup.query("begin");
    try {
      await setup.query("select pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true)");
      await setup.query(
        "update public.direct_entries set intake_confirmed_at = (now() - interval '40 days') where entry_id = $1::uuid",
        [oldLoan.entry_id],
      );
      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }
    await markEntryOff({ actor: PM_B, entryId: oldLoan.entry_id, effectiveDate: DAYS_AGO_38 });

    // 40 days later (> 30 days) -> eligible again!
    const newLoan = await attachProject({
      actor: PM_B,
      workerId: w2.workerId,
      projectId: PRJ_B,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_B,
      providerType: "hrp",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: home.entry_id,
    });
    const decNew = await decideLoan({ actor: PM_A, entryId: newLoan.entry_id, decision: "APPROVE" });
    assert.equal(decNew.counts_for_recruitment_kpi, true, "Loan 40 days after previous loan to same project must earn +1 KPI");
    assert.equal(decNew.duplicate_kpi_suppressed, false);
  });

  it("3. Validation guards: HRP-only, ON status, active home required, duplicate active target, ambiguous home", async () => {
    // 3a. Worker with 0 episodes cannot be loaned
    const wEmpty = await createWorkerProfile({ displayName: "Chưa Có Dự Án Chính" });
    await expectRpcError(
      "worker_identity_attach_project",
      [
        PM_B.auth,
        PM_B.app,
        wEmpty.workerId,
        JSON.stringify({
          project_id: PRJ_B,
          first_work_date: TODAY_VN,
          recruiter_id: REC_PM_B,
          provider_type: "hrp",
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
          employment_status: "ON",
          assignment_kind: "TEMPORARY_LOAN",
        }),
        nextKey("no_home"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
      "22023",
      /LOAN_HOME_ENTRY_REQUIRED/,
    );

    const wVal = await createWorkerProfile({ displayName: "Kiểm Tra Ràng Buộc" });
    const home = await attachProject({
      actor: PM_A,
      workerId: wVal.workerId,
      projectId: PRJ_A,
      firstWorkDate: DAYS_AGO_5,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });

    // 3b. Vendor source rejected
    await expectRpcError(
      "worker_identity_attach_project",
      [
        ADMIN.auth,
        ADMIN.app,
        wVal.workerId,
        JSON.stringify({
          project_id: PRJ_B,
          first_work_date: TODAY_VN,
          recruiter_id: REC_VENDOR,
          provider_type: "vendor",
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
          employment_status: "ON",
          assignment_kind: "TEMPORARY_LOAN",
          loan_home_entry_id: home.entry_id,
        }),
        nextKey("vnd_loan"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
      "22023",
      /LOAN_INTERNAL_HRP_ONLY/,
    );

    // 3c. CTV source rejected
    await expectRpcError(
      "worker_identity_attach_project",
      [
        PM_B.auth,
        PM_B.app,
        wVal.workerId,
        JSON.stringify({
          project_id: PRJ_B,
          first_work_date: TODAY_VN,
          recruiter_id: REC_PM_B,
          provider_type: "ctv",
          collaborator_id: COLLAB_ID,
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
          employment_status: "ON",
          assignment_kind: "TEMPORARY_LOAN",
          loan_home_entry_id: home.entry_id,
        }),
        nextKey("ctv_loan"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
      "22023",
      /LOAN_INTERNAL_HRP_ONLY/,
    );

    // 3d. UNCONFIRMED status rejected
    await expectRpcError(
      "worker_identity_attach_project",
      [
        PM_B.auth,
        PM_B.app,
        wVal.workerId,
        JSON.stringify({
          project_id: PRJ_B,
          first_work_date: TODAY_VN,
          recruiter_id: REC_PM_B,
          provider_type: "hrp",
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
          employment_status: "UNCONFIRMED",
          assignment_kind: "TEMPORARY_LOAN",
          loan_home_entry_id: home.entry_id,
        }),
        nextKey("unconf_loan"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
      "22023",
      /LOAN_REQUIRES_ACTIVE_STATUS/,
    );

    // 3e. Already active at Project A -> loan to Project A rejected
    await expectRpcError(
      "worker_identity_attach_project",
      [
        PM_A.auth,
        PM_A.app,
        wVal.workerId,
        JSON.stringify({
          project_id: PRJ_A,
          first_work_date: TODAY_VN,
          recruiter_id: REC_PM_A,
          provider_type: "hrp",
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
          employment_status: "ON",
          assignment_kind: "TEMPORARY_LOAN",
          loan_home_entry_id: home.entry_id,
        }),
        nextKey("same_prj_loan"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
      "PT409",
      /LOAN_ALREADY_ACTIVE_AT_PROJECT/,
    );

    // 3f. Active loan already exists at PRJ_B -> second active loan at PRJ_B rejected
    await attachProject({
      actor: PM_B,
      workerId: wVal.workerId,
      projectId: PRJ_B,
      firstWorkDate: YESTERDAY_VN,
      recruiterId: REC_PM_B,
      providerType: "hrp",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: home.entry_id,
    });
    await expectRpcError(
      "worker_identity_attach_project",
      [
        PM_B.auth,
        PM_B.app,
        wVal.workerId,
        JSON.stringify({
          project_id: PRJ_B,
          first_work_date: TODAY_VN,
          recruiter_id: REC_PM_B,
          provider_type: "hrp",
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
          employment_status: "ON",
          assignment_kind: "TEMPORARY_LOAN",
          loan_home_entry_id: home.entry_id,
        }),
        nextKey("dup_active_b"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
      "PT409",
      /LOAN_ALREADY_ACTIVE_AT_PROJECT/,
    );

    // 3g. Two active STANDARD home episodes (PRJ_A and PRJ_D) without explicit loan_home_entry_id -> LOAN_HOME_ENTRY_AMBIGUOUS
    const wAmb = await createWorkerProfile({ displayName: "Hai Dự Án Chính" });
    await attachProject({
      actor: PM_A,
      workerId: wAmb.workerId,
      projectId: PRJ_A,
      firstWorkDate: DAYS_AGO_5,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });
    await attachProject({
      actor: PM_D,
      workerId: wAmb.workerId,
      projectId: PRJ_D,
      firstWorkDate: YESTERDAY_VN,
      recruiterId: REC_PM_D,
      employmentStatus: "ON",
    });
    await expectRpcError(
      "worker_identity_attach_project",
      [
        PM_B.auth,
        PM_B.app,
        wAmb.workerId,
        JSON.stringify({
          project_id: PRJ_B,
          first_work_date: TODAY_VN,
          recruiter_id: REC_PM_B,
          provider_type: "hrp",
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
          employment_status: "ON",
          assignment_kind: "TEMPORARY_LOAN",
        }),
        nextKey("amb_home"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
      "PT409",
      /LOAN_HOME_ENTRY_AMBIGUOUS/,
    );
  });

  it("4. REJECT (current & future-dated) + 1-day shift OFF-before-approve edge case", async () => {
    // 4a. Current-dated REJECT sets B = OFF, A = ON, +0 KPI, and later A -> OFF must NOT confirm rejected B
    const wRej = await createWorkerProfile({ displayName: "Từ Chối Hiện Tại" });
    const homeRej = await attachProject({
      actor: PM_A,
      workerId: wRej.workerId,
      projectId: PRJ_A,
      firstWorkDate: DAYS_AGO_5,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });
    const loanRej = await attachProject({
      actor: PM_B,
      workerId: wRej.workerId,
      projectId: PRJ_B,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_B,
      providerType: "hrp",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: homeRej.entry_id,
    });
    const rejRes = await decideLoan({
      actor: PM_A,
      entryId: loanRej.entry_id,
      decision: "REJECT",
      reason: "Dự án A có việc lại",
    });
    assert.equal(rejRes.decision, "REJECT");
    assert.equal(rejRes.changed, true);
    assert.equal(rejRes.counts_for_recruitment_kpi, false);

    const stRejB = await readEntryState(loanRej.entry_id);
    const stRejA = await readEntryState(homeRej.entry_id);
    assert.equal(stRejB.latest_status, "OFF");
    assert.equal(stRejB.intake_confirmation_status, "PENDING");
    assert.equal(stRejB.counts_for_recruitment_kpi, false);
    assert.equal(stRejA.latest_status, "ON");

    // Later PM_A marks homeRej OFF -> rejected loanRej MUST stay unconfirmed & 0 KPI AND worker MUST enter CRM offboarding!
    await markEntryOff({ actor: PM_A, entryId: homeRej.entry_id, effectiveDate: TODAY_VN, leaveReason: "Nghỉ thật" });
    const stRejBAfter = await readEntryState(loanRej.entry_id);
    assert.equal(stRejBAfter.intake_confirmation_status, "PENDING", "Rejected loan must never be revived when home turns OFF");
    assert.equal(stRejBAfter.counts_for_recruitment_kpi, false);

    const { rows: crmCyclesAfterRej } = await setup.query(
      `select cc.care_cycle_id
         from public.crm_care_cycles cc
         join public.crm_contacts ct on ct.contact_id = cc.contact_id
        where ct.worker_id = $1::uuid`,
      [wRej.workerId],
    );
    assert.equal(
      crmCyclesAfterRej.length,
      1,
      "Worker with a rejected current-dated loan MUST still enter CRM offboarding when home project ends",
    );

    // 4b. Future-dated REJECT voids B (`voided_at IS NOT NULL`) AND resolves notification with LOAN_REJECTED (not TARGET_VOIDED!)
    const wFut = await createWorkerProfile({ displayName: "Từ Chối Tương Lai" });
    const homeFut = await attachProject({
      actor: PM_A,
      workerId: wFut.workerId,
      projectId: PRJ_A,
      firstWorkDate: DAYS_AGO_5,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });
    const loanFut = await attachProject({
      actor: PM_B,
      workerId: wFut.workerId,
      projectId: PRJ_B,
      firstWorkDate: TOMORROW_VN,
      recruiterId: REC_PM_B,
      providerType: "hrp",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: homeFut.entry_id,
    });
    const futRejRes = await decideLoan({ actor: PM_A, entryId: loanFut.entry_id, decision: "REJECT" });
    assert.equal(futRejRes.notifications_resolved_count, 1, "Future-dated REJECT must resolve open bell notification before void trigger");
    const stFutB = await readEntryState(loanFut.entry_id);
    assert.ok(stFutB.voided_at, "Future-dated rejected loan must be voided");
    assert.equal(stFutB.counts_for_recruitment_kpi, false);
    const { rows: [futNotif] } = await setup.query(
      `select resolution_reason, resolved_at from public.worker_identity_transfer_notifications where target_entry_id = $1::uuid`,
      [loanFut.entry_id],
    );
    assert.equal(futNotif.resolution_reason, "LOAN_REJECTED", "Future-dated REJECT must label notification LOAN_REJECTED, not TARGET_VOIDED");

    // 4c. 1-day shift edge case: offboarding while PENDING is blocked (PT409 INTAKE_PENDING_CANNOT_OFFBOARD); after PM_A approves, PM_B ends loan (B -> OFF on YESTERDAY_VN) while keeping home A ON!
    const w1Day = await createWorkerProfile({ displayName: "Tăng Cường Một Ngày" });
    const home1Day = await attachProject({
      actor: PM_A,
      workerId: w1Day.workerId,
      projectId: PRJ_A,
      firstWorkDate: DAYS_AGO_5,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });
    const loan1Day = await attachProject({
      actor: PM_B,
      workerId: w1Day.workerId,
      projectId: PRJ_B,
      firstWorkDate: YESTERDAY_VN,
      recruiterId: REC_PM_B,
      providerType: "hrp",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: home1Day.entry_id,
    });
    // Attempting to mark a PENDING 1-day loan OFF before PM_A decides MUST fail closed with PT409 INTAKE_PENDING_CANNOT_OFFBOARD
    await expectRpcError(
      "direct_entry_privileged_edit",
      [
        PM_B.auth,
        PM_B.app,
        loan1Day.entry_id,
        1,
        JSON.stringify({
          employment_status: {
            status: "OFF",
            effective_date: YESTERDAY_VN,
            leave_reason: "Thử báo nghỉ khi tăng cường còn PENDING",
          },
        }),
        "Block offboard pending loan",
        nextKey("loan_pend_off"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "PT409",
      /INTAKE_PENDING_CANNOT_OFFBOARD/,
    );
    const notifBefore = await serviceRpc(
      "worker_identity_list_transfer_notifications",
      [PM_A.app, false, 30],
      ["uuid", "boolean", "integer"],
    );
    const n1Day = notifBefore.items.find((n) => n.target_entry_id === loan1Day.entry_id);
    assert.ok(n1Day && n1Day.resolved_at === null, "1-day loan notification must remain open until PM A decides");

    // PM_A approves -> B becomes CONFIRMED + KPI=true; then PM_B marks 1-day loan OFF on YESTERDAY_VN while keeping A ON!
    const dec1Day = await decideLoan({ actor: PM_A, entryId: loan1Day.entry_id, decision: "APPROVE" });
    assert.equal(dec1Day.intake_confirmation_status, "CONFIRMED");
    assert.equal(dec1Day.counts_for_recruitment_kpi, true);
    await markEntryOff({ actor: PM_B, entryId: loan1Day.entry_id, effectiveDate: YESTERDAY_VN });
    const st1DayB = await readEntryState(loan1Day.entry_id);
    const st1DayA = await readEntryState(home1Day.entry_id);
    assert.equal(st1DayB.latest_status, "OFF");
    assert.equal(st1DayB.intake_confirmation_status, "CONFIRMED");
    assert.equal(st1DayB.counts_for_recruitment_kpi, true);
    assert.equal(st1DayA.latest_status, "ON");
  });

  it("5. Idempotency replay, 2-connection race, source-OFF reconcile with 30d dedup, and ACL isolation", async () => {
    const wRace = await createWorkerProfile({ displayName: "Kiểm Thử Đồng Thời" });
    const homeRace = await attachProject({
      actor: PM_A,
      workerId: wRace.workerId,
      projectId: PRJ_A,
      firstWorkDate: DAYS_AGO_5,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });
    const loanRace = await attachProject({
      actor: PM_B,
      workerId: wRace.workerId,
      projectId: PRJ_B,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_B,
      providerType: "hrp",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: homeRace.entry_id,
    });

    // 5a. Concurrent 2-connection race: PM_A APPROVE vs ADMIN REJECT -> strictly 1 wins, 1 fails LOAN_ALREADY_DECIDED
    const c1 = await connect(port, "loan_race_1");
    const c2 = await connect(port, "loan_race_2");
    clients.push(c1, c2);
    const key1 = nextKey("race_app");
    const key2 = nextKey("race_rej");
    const [r1, r2] = await Promise.all([
      tryServiceRpc(
        "worker_identity_confirm_temporary_loan",
        [PM_A.auth, PM_A.app, loanRace.entry_id, "APPROVE", null, key1],
        ["uuid", "uuid", "uuid", "text", "text", "text"],
        c1,
      ),
      tryServiceRpc(
        "worker_identity_confirm_temporary_loan",
        [ADMIN.auth, ADMIN.app, loanRace.entry_id, "REJECT", null, key2],
        ["uuid", "uuid", "uuid", "text", "text", "text"],
        c2,
      ),
    ]);
    assert.equal([r1.ok, r2.ok].filter(Boolean).length, 1, "Strictly 1 concurrent decision may succeed");
    const loser = r1.ok ? r2 : r1;
    assert.equal(loser.code, "PT409");
    assert.match(loser.message, /LOAN_ALREADY_(CONFIRMED|REJECTED)/);

    // 5b. Replay of winner's same idempotency key succeeds cleanly (already_decided = true / idempotent replay)
    const winner = r1.ok ? { actor: PM_A, decision: "APPROVE", key: key1 } : { actor: ADMIN, decision: "REJECT", key: key2 };
    const replay = await decideLoan({
      actor: winner.actor,
      entryId: loanRace.entry_id,
      decision: winner.decision,
      idempotencyKey: winner.key,
    });
    assert.equal(replay.decision, winner.decision);

    // 5c. Source-OFF reconcile: PM A marks home OFF while pending loan waits -> reconciles loan respecting 30-day KPI dedup
    const wSrcOff = await createWorkerProfile({ displayName: "Nguồn Nghỉ Khi Tăng Cường" });
    const homeSrc = await attachProject({
      actor: PM_A,
      workerId: wSrcOff.workerId,
      projectId: PRJ_A,
      firstWorkDate: DAYS_AGO_10,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });
    // First approved & ended loan to PRJ_B 5 days ago
    const firstB = await attachProject({
      actor: PM_B,
      workerId: wSrcOff.workerId,
      projectId: PRJ_B,
      firstWorkDate: DAYS_AGO_5,
      recruiterId: REC_PM_B,
      providerType: "hrp",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: homeSrc.entry_id,
    });
    await decideLoan({ actor: PM_A, entryId: firstB.entry_id, decision: "APPROVE" });
    await markEntryOff({ actor: PM_B, entryId: firstB.entry_id, effectiveDate: DAYS_AGO_4 });

    // Second loan to SAME PRJ_B today (still PENDING), then PM_A marks homeSrc OFF!
    const secondB = await attachProject({
      actor: PM_B,
      workerId: wSrcOff.workerId,
      projectId: PRJ_B,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_B,
      providerType: "hrp",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: homeSrc.entry_id,
    });
    await markEntryOff({ actor: PM_A, entryId: homeSrc.entry_id, effectiveDate: TODAY_VN, leaveReason: "Đóng dự án A" });
    const stSecondB = await readEntryState(secondB.entry_id);
    assert.equal(stSecondB.intake_confirmation_status, "CONFIRMED", "Source OFF must auto-confirm pending loan");
    assert.equal(
      stSecondB.counts_for_recruitment_kpi,
      false,
      "Source-OFF auto-confirm must still enforce 30-day anti-duplicate KPI rule",
    );

    // 5d. ACL isolation
    for (const role of ["anon", "authenticated"]) {
      const denied = await tryRoleRpc(
        role,
        "worker_identity_confirm_temporary_loan",
        [PM_A.auth, PM_A.app, loanRace.entry_id, "APPROVE", null, nextKey("acl")],
        ["uuid", "uuid", "uuid", "text", "text", "text"],
      );
      assert.equal(denied.ok, false, `${role} must be denied worker_identity_confirm_temporary_loan`);
      assert.equal(denied.code, "42501");
    }
    for (const role of ["anon", "authenticated", "service_role"]) {
      const deniedInt = await tryRoleRpc(
        role,
        "worker_identity__internal_loan_kpi_eligible",
        [wRace.workerId, PRJ_B, loanRace.entry_id, TODAY_VN],
        ["uuid", "text", "uuid", "date"],
      );
      assert.equal(deniedInt.ok, false, `${role} must be denied internal helper worker_identity__internal_loan_kpi_eligible`);
      assert.equal(deniedInt.code, "42501");

      const deniedHomeState = await tryRoleRpc(
        role,
        "worker_identity__internal_home_entry_loan_state",
        [homeRace.entry_id],
        ["uuid"],
      );
      assert.equal(deniedHomeState.ok, false, `${role} must be denied internal helper worker_identity__internal_home_entry_loan_state`);
      assert.equal(deniedHomeState.code, "42501");
    }
  });

  it("6. Review hardening: 0-PM Admin reject/approve, PM reassignment 0 zombies, HRP-only CHECK on privileged_edit, Draft guard, and MAX(version) reject", async () => {
    // 6a. Home project with 0 active PMs -> Full Admin sees pending_loan_target_entry_id & REJECT persists via loan_rejected_at
    const PRJ_NO_PM = "prj_loan_no_pm";
    await setup.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Dự Án Không Có PM', true, 1)`,
      [PRJ_NO_PM],
    );
    const wNoPm = await createWorkerProfile({ displayName: "Không Có PM Dự Án Chính" });
    const homeNoPm = await attachProject({
      actor: ADMIN,
      workerId: wNoPm.workerId,
      projectId: PRJ_NO_PM,
      firstWorkDate: DAYS_AGO_5,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });
    const loanNoPm = await attachProject({
      actor: PM_B,
      workerId: wNoPm.workerId,
      projectId: PRJ_B,
      firstWorkDate: DAYS_AGO_4,
      recruiterId: REC_PM_B,
      providerType: "hrp",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: homeNoPm.entry_id,
    });

    // Even with 0 PM notifications, Full Admin sees pending_loan_target_entry_id on homeNoPm!
    const projHomeNoPm = await serviceRpc(
      "direct_entry_read_projection",
      [ADMIN.auth, ADMIN.app, homeNoPm.entry_id],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(projHomeNoPm.pending_loan_target_entry_id, loanNoPm.entry_id);

    // Create a valid superseded status history chain (v1 ON -> v2 OFF -> v3 ON superseding v2)
    // so MAX(version) is 3 with a superseded row present; REJECT must append v4 OFF cleanly without 23505.
    const { rows: [v2Row] } = await setup.query(
      `insert into public.direct_entry_employment_status_events (
         entry_id, status, effective_date, leave_date, leave_reason_text,
         version, actor_user_id, reason_id, supersedes_event_id
       )
       select entry_id, 'OFF', $2::date, $2::date, 'Tạm đánh dấu nghỉ trước khi điều chỉnh lại',
              2, $3::uuid, reason_id, null
         from public.direct_entry_employment_status_events
        where entry_id = $1::uuid
          and version = 1
       returning event_id, reason_id`,
      [loanNoPm.entry_id, DAYS_AGO_4, ADMIN.app],
    );
    await setup.query(
      `insert into public.direct_entry_employment_status_events (
         entry_id, status, effective_date, leave_date, leave_reason_text,
         version, actor_user_id, reason_id, supersedes_event_id
       )
       values ($1::uuid, 'ON', $2::date, null, null, 3, $3::uuid, $4::uuid, $5::uuid)`,
      [loanNoPm.entry_id, DAYS_AGO_4, ADMIN.app, v2Row.reason_id, v2Row.event_id],
    );

    // Admin rejects loanNoPm (0 PM notifications existed!)
    const adminRej = await decideLoan({ actor: ADMIN, entryId: loanNoPm.entry_id, decision: "REJECT" });
    assert.equal(adminRej.decision, "REJECT");
    assert.equal(adminRej.changed, true);
    const { rows: [afterRejVer] } = await setup.query(
      `select max(version)::int as max_ver
         from public.direct_entry_employment_status_events
        where entry_id = $1::uuid`,
      [loanNoPm.entry_id],
    );
    assert.equal(afterRejVer.max_ver, 4, "REJECT must append MAX(version)+1 status event (v4)");

    // Subsequent APPROVE must fail PT409 LOAN_ALREADY_REJECTED even though 0 notifications existed!
    await expectRpcError(
      "worker_identity_confirm_temporary_loan",
      [ADMIN.auth, ADMIN.app, loanNoPm.entry_id, "APPROVE", null, nextKey("resurrect_try")],
      ["uuid", "uuid", "uuid", "text", "text", "text"],
      "PT409",
      /LOAN_ALREADY_REJECTED/,
    );

    // Assigning a new PM to PRJ_NO_PM after rejection must spawn 0 zombie notifications!
    await setup.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, is_current, valid_from)
       values ($1, $2::uuid, true, '2024-01-01')`,
      [PRJ_NO_PM, REC_PM_D],
    );
    const { rows: zombieNotifs } = await setup.query(
      `select notification_id from public.worker_identity_transfer_notifications where target_entry_id = $1::uuid and resolved_at is null`,
      [loanNoPm.entry_id],
    );
    assert.equal(zombieNotifs.length, 0, "PM assignment after loan rejection must spawn 0 zombie bell alerts");

    // 6b. direct_entry_privileged_edit cannot convert TEMPORARY_LOAN to Vendor or CTV (DB CHECK constraint)
    const wPriv = await createWorkerProfile({ displayName: "Chặn Đổi Nguồn Vendor CTV" });
    const homePriv = await attachProject({
      actor: PM_A,
      workerId: wPriv.workerId,
      projectId: PRJ_A,
      firstWorkDate: DAYS_AGO_5,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });
    const loanPriv = await attachProject({
      actor: PM_B,
      workerId: wPriv.workerId,
      projectId: PRJ_B,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_B,
      providerType: "hrp",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: homePriv.entry_id,
    });
    const vendorEditAttempt = await tryServiceRpc(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        loanPriv.entry_id,
        1,
        JSON.stringify({ recruiter_id: REC_VENDOR }),
        "Try convert loan to vendor",
        nextKey("loan_to_vendor"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    assert.equal(vendorEditAttempt.ok, false, "privileged_edit must NOT allow converting TEMPORARY_LOAN to Vendor");

    const ctvEditAttempt = await tryServiceRpc(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        loanPriv.entry_id,
        1,
        JSON.stringify({ collaborator_id: COLLAB_ID }),
        "Try convert loan to CTV",
        nextKey("loan_to_ctv"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    assert.equal(ctvEditAttempt.ok, false, "privileged_edit must NOT allow setting collaborator_id (CTV) on TEMPORARY_LOAN");

    // 6c. Draft TEMPORARY_LOAN is NOT prematurely auto-confirmed when Home A goes OFF
    const wDraft = await createWorkerProfile({ displayName: "Nháp Tăng Cường Không Tự Xác Nhận" });
    const homeDraft = await attachProject({
      actor: PM_A,
      workerId: wDraft.workerId,
      projectId: PRJ_A,
      firstWorkDate: DAYS_AGO_5,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });
    const draftLoan = await attachProject({
      actor: PM_B,
      workerId: wDraft.workerId,
      projectId: PRJ_B,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_B,
      providerType: "hrp",
      submissionState: "DRAFT",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: homeDraft.entry_id,
    });
    await markEntryOff({ actor: PM_A, entryId: homeDraft.entry_id, effectiveDate: TODAY_VN, leaveReason: "Nghỉ trước khi nộp nháp" });
    const stDraftLoan = await readEntryState(draftLoan.entry_id);
    assert.equal(stDraftLoan.intake_confirmation_status, "PENDING", "Unsubmitted DRAFT loan must NOT be auto-confirmed when home goes OFF");
    assert.equal(stDraftLoan.counts_for_recruitment_kpi, false);
  });

  it("7. (PR #101 HF1) masks out-of-scope phone in lookup/create, keeps intake edit + history intact, rejects '*', and fixes bi_home_get_summary_v1 transfer/loan items", async () => {
    // 7a. PM_A creates worker + episode at PRJ_A with real phone 0395052856
    const wMask = await createWorkerProfile({
      actor: PM_A,
      displayName: "Dương Trung Thành",
      phone: "0395052856",
    });
    const homeA = await attachProject({
      actor: PM_A,
      workerId: wMask.workerId,
      projectId: PRJ_A,
      firstWorkDate: DAYS_AGO_5,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });

    // Out-of-scope intake operator (PM_B) looks up by CCCD -> phone is masked (03****2856), address redacted (SEC-02), pii_redacted=true, can_intake_edit=false
    const outLookup = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [PM_B.auth, PM_B.app, wMask.cccd],
      ["uuid", "uuid", "text"],
    );
    assert.equal(outLookup.status, "EXISTING_PROFILE");
    assert.equal(outLookup.profile.phone, "03****2856");
    assert.equal(outLookup.profile.phone_masked, true);
    assert.equal(outLookup.profile.pii_redacted, true);
    assert.equal(outLookup.profile.address, null);
    assert.equal(outLookup.profile.allowed_actions.can_intake_edit, false);

    // Out-of-scope duplicate create replay -> EXISTING_PROFILE also masks phone
    const dupCreate = await serviceRpc(
      "worker_identity_create_profile",
      [
        PM_B.auth,
        PM_B.app,
        JSON.stringify({
          national_id: wMask.cccd,
          display_name: "Tên Gõ Thử",
          date_of_birth: null,
          gender: null,
          phone: null,
          address: null,
        }),
        nextKey("hf1_dup_mask"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    assert.equal(dupCreate.outcome, "EXISTING_PROFILE");
    assert.equal(dupCreate.profile.phone, "03****2856");
    assert.equal(dupCreate.profile.phone_masked, true);

    // In-scope actors (PM_A, ADMIN) see full phone + phone_masked=false
    for (const inScopeActor of [PM_A, ADMIN]) {
      const inLookup = await serviceRpc(
        "worker_identity_lookup_by_cccd",
        [inScopeActor.auth, inScopeActor.app, wMask.cccd],
        ["uuid", "uuid", "text"],
      );
      assert.equal(inLookup.profile.phone, "0395052856");
      assert.equal(inLookup.profile.phone_masked, false);
    }

    // Active ASSIGNED CRM advisor also sees unmasked phone (on a dedicated profile)
    const wCrm = await createWorkerProfile({
      actor: PM_A,
      displayName: "Ứng Viên CRM Đang Chăm",
      phone: "0911222333",
    });
    const {
      rows: [crmCt],
    } = await setup.query(
      `insert into public.crm_contacts (full_name, full_name_norm, full_name_folded, worker_id)
       values ($1, lower($1), lower($1), $2::uuid)
       returning contact_id`,
      ["Ứng Viên CRM Đang Chăm", wCrm.workerId],
    );
    const {
      rows: [crmCy],
    } = await setup.query(
      `insert into public.crm_care_cycles (
         contact_id, queue_state, stage, assigned_app_user_id, latest_source_channel
       ) values ($1::uuid, 'ASSIGNED', 'CONTACTING', $2::uuid, 'MANUAL')
       returning care_cycle_id`,
      [crmCt.contact_id, PM_B.app],
    );
    const crmLookupOpen = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [PM_B.auth, PM_B.app, wCrm.cccd],
      ["uuid", "uuid", "text"],
    );
    assert.equal(crmLookupOpen.profile.phone, "0911222333");
    assert.equal(crmLookupOpen.profile.phone_masked, false);

    // Once CRM cycle closes, PM_B falls back to masked phone
    await setup.query(
      `update public.crm_care_cycles set queue_state = 'CLOSED', stage = 'CLOSED_NO_CONVERT' where care_cycle_id = $1::uuid`,
      [crmCy.care_cycle_id],
    );
    const crmLookupClosed = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [PM_B.auth, PM_B.app, wCrm.cccd],
      ["uuid", "uuid", "text"],
    );
    assert.equal(crmLookupClosed.profile.phone, "09****2333");
    assert.equal(crmLookupClosed.profile.phone_masked, true);

    // 7b. Out-of-scope intake edit: reject invalid non-masked phone, preserve real phone when masked '***' or omitted, update real phone when valid full phone entered, keep revision history
    await expectRpcError(
      "worker_identity_update_profile_intake",
      [PM_B.auth, PM_B.app, wMask.workerId, 1, JSON.stringify({ phone: "abc12345" }), nextKey("hf1_invalid_phone_err")],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
      "22023",
      /WORKER_PHONE_INVALID/,
    );

    // SEC-01: Out-of-scope PM_B cannot overwrite populated display_name or phone, but can fill a NULL field while preserving masked '***' phone
    await expectRpcError(
      "worker_identity_update_profile_intake",
      [
        PM_B.auth,
        PM_B.app,
        wMask.workerId,
        1,
        JSON.stringify({ display_name: "Dương Trung Thành Mới", phone: "03****2856" }),
        nextKey("hf1_upd_name_denied"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
      "42501",
      /WORKER_PROFILE_ACCESS_DENIED/,
    );
    await expectRpcError(
      "worker_identity_update_profile_intake",
      [PM_B.auth, PM_B.app, wMask.workerId, 1, JSON.stringify({ phone: "0988777666" }), nextKey("hf1_upd_phone_denied")],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
      "42501",
      /WORKER_PROFILE_ACCESS_DENIED/,
    );

    const fillNullOnly = await serviceRpc(
      "worker_identity_update_profile_intake",
      [
        PM_B.auth,
        PM_B.app,
        wMask.workerId,
        1,
        JSON.stringify({ national_id_issued_place: "Cục CSQLHC", phone: "03****2856" }),
        nextKey("hf1_fill_null"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
    );
    assert.equal(fillNullOnly.version, 2);
    assert.deepEqual(fillNullOnly.changed_fields, ["national_id_issued_place"]);
    assert.equal(fillNullOnly.profile.phone, "03****2856");
    assert.equal(fillNullOnly.profile.phone_masked, true);
    assert.equal(fillNullOnly.profile.national_id, null);
    const {
      rows: [wpPreserved],
    } = await setup.query(`select phone from public.worker_profiles where worker_id = $1::uuid`, [wMask.workerId]);
    assert.equal(wpPreserved.phone, "0395052856", "Echoing masked '***' phone must preserve real DB phone untouched");

    // In-scope PM_A can update display_name and phone cleanly
    const updNewPhone = await serviceRpc(
      "worker_identity_update_profile_intake",
      [
        PM_A.auth,
        PM_A.app,
        wMask.workerId,
        2,
        JSON.stringify({ display_name: "Dương Trung Thành Mới", phone: "0988777666" }),
        nextKey("hf1_upd_phone"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
    );
    assert.equal(updNewPhone.version, 3);
    assert.deepEqual(updNewPhone.changed_fields, ["display_name", "phone"]);
    assert.equal(updNewPhone.profile.phone, "0988777666");
    assert.equal(updNewPhone.profile.phone_masked, false);
    const {
      rows: [wpUpdated],
    } = await setup.query(`select phone from public.worker_profiles where worker_id = $1::uuid`, [wMask.workerId]);
    assert.equal(wpUpdated.phone, "0988777666");

    // Subsequent out-of-scope lookup still masks the updated phone
    const outLookupAfterPhone = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [PM_B.auth, PM_B.app, wMask.cccd],
      ["uuid", "uuid", "text"],
    );
    assert.equal(outLookupAfterPhone.profile.phone, "09****7666");
    assert.equal(outLookupAfterPhone.profile.phone_masked, true);

    // 7c. bi_home_get_summary_v1 emits Home Project A entry_id/project_id + target metadata for both TEMPORARY_LOAN and PERMANENT_TRANSFER
    const loanEntry = await attachProject({
      actor: PM_B,
      workerId: wMask.workerId,
      projectId: PRJ_B,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_B,
      providerType: "hrp",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: homeA.entry_id,
    });
    const wStd = await createWorkerProfile({ actor: PM_A, displayName: "Nguyễn Văn Điều Chuyển" });
    const homeStdA = await attachProject({
      actor: PM_A,
      workerId: wStd.workerId,
      projectId: PRJ_A,
      firstWorkDate: DAYS_AGO_5,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });
    const transferStdB = await attachProject({
      actor: PM_B,
      workerId: wStd.workerId,
      projectId: PRJ_B,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_B,
      providerType: "hrp",
      employmentStatus: "ON",
    });

    const homeSummaryA = await serviceRpc(
      "bi_home_get_summary_v1",
      [PM_A.auth, PM_A.app],
      ["uuid", "uuid"],
    );
    const itemsA = homeSummaryA.card_recruit_ops?.pending_items ?? [];
    const loanItem = itemsA.find((it) => it.issue_kind === "TEMPORARY_LOAN_NOTIFICATION" && it.target_entry_id === loanEntry.entry_id);
    assert.ok(loanItem, "Home summary for PM_A must contain TEMPORARY_LOAN_NOTIFICATION");
    assert.equal(loanItem.entry_id, homeA.entry_id, "TEMPORARY_LOAN_NOTIFICATION must point to source_entry_id at Home A");
    assert.equal(loanItem.project_id, PRJ_A, "TEMPORARY_LOAN_NOTIFICATION must point to source_project_id (PRJ_A)");
    assert.equal(loanItem.target_project_id, PRJ_B);
    assert.equal(loanItem.notification_kind, "TEMPORARY_LOAN");
    assert.ok(loanItem.deep_link_path.includes(`project_id=${PRJ_A}`));

    const transferItem = itemsA.find((it) => it.issue_kind === "TRANSFER_NOTIFICATION" && it.target_entry_id === transferStdB.entry_id);
    assert.ok(transferItem, "Home summary for PM_A must contain TRANSFER_NOTIFICATION");
    assert.equal(transferItem.entry_id, homeStdA.entry_id, "TRANSFER_NOTIFICATION must point to source_entry_id at Home A");
    assert.equal(transferItem.project_id, PRJ_A, "TRANSFER_NOTIFICATION must point to source_project_id (PRJ_A)");
    assert.equal(transferItem.target_project_id, PRJ_B);
    assert.equal(transferItem.notification_kind, "PERMANENT_TRANSFER");
  });

  it("8. PR #104 HF: Temporary loan loan_counts_for_recruitment_kpi=false across attach, confirm, reconcile_source_off, resolve_review_hold, and 30d eligibility", async () => {
    const wNoKpi = await createWorkerProfile({ actor: PM_A, displayName: "Phạm Văn Tăng Cường Không KPI" });
    const home1 = await attachProject({
      actor: PM_A,
      workerId: wNoKpi.workerId,
      projectId: PRJ_A,
      firstWorkDate: DAYS_AGO_5,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });

    // Validation: loan_counts_for_recruitment_kpi=false rejected on STANDARD and non-boolean rejected
    await expectRpcError(
      "worker_identity_attach_project",
      [
        PM_B.auth,
        PM_B.app,
        wNoKpi.workerId,
        JSON.stringify({
          project_id: PRJ_B,
          first_work_date: TODAY_VN,
          recruiter_id: REC_PM_B,
          provider_type: "hrp",
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
          employment_status: "ON",
          assignment_kind: "STANDARD",
          loan_counts_for_recruitment_kpi: false,
        }),
        nextKey("hf_std_false"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
      "22023",
      /ATTACH_PAYLOAD_INVALID/,
    );
    await expectRpcError(
      "worker_identity_attach_project",
      [
        PM_B.auth,
        PM_B.app,
        wNoKpi.workerId,
        JSON.stringify({
          project_id: PRJ_B,
          first_work_date: TODAY_VN,
          recruiter_id: REC_PM_B,
          provider_type: "hrp",
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
          employment_status: "ON",
          assignment_kind: "TEMPORARY_LOAN",
          loan_home_entry_id: home1.entry_id,
          loan_counts_for_recruitment_kpi: "false",
        }),
        nextKey("hf_nonbool"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
      "22023",
      /ATTACH_PAYLOAD_INVALID/,
    );

    const ovBefore = await serviceRpc(
      "direct_entry_reporting_overview",
      [ADMIN.auth, ADMIN.app, DAYS_AGO_10, TODAY_VN, "all"],
      ["uuid", "uuid", "date", "date", "text"],
    );

    // Path 1: TEMPORARY_LOAN attach with loan_counts_for_recruitment_kpi = false -> confirm_temporary_loan APPROVE -> +0 KPI
    const loanNoKpi1 = await attachProject({
      actor: PM_B,
      workerId: wNoKpi.workerId,
      projectId: PRJ_B,
      firstWorkDate: DAYS_AGO_4,
      recruiterId: REC_PM_A,
      provider_type: "hrp",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: home1.entry_id,
      loanCountsForRecruitmentKpi: false,
    });
    assert.equal(loanNoKpi1.intake_confirmation_status, "PENDING");
    assert.equal(loanNoKpi1.loan_counts_for_recruitment_kpi, false);

    // Transfer notifications + directory expose loan_counts_for_recruitment_kpi = false
    const notifsPmA = await serviceRpc(
      "worker_identity_list_transfer_notifications",
      [PM_A.app, false, 25],
      ["uuid", "boolean", "integer"],
    );
    const loanNotif = notifsPmA.items.find((n) => n.target_entry_id === loanNoKpi1.entry_id);
    assert.ok(loanNotif, "PM_A must receive loan notification");
    assert.equal(loanNotif.loan_counts_for_recruitment_kpi, false);

    const dirB = await serviceRpc(
      "worker_identity_list_workers_filtered",
      [PM_B.app, "managed", null, null, PRJ_B, null, 25, null, null, null, null, null, null, null, null, false],
      ["uuid", "text", "uuid", "text", "text", "text", "integer", "date", "uuid", "text", "text", "date", "date", "text", "text", "boolean"],
    );
    const dirLoanRow = dirB.items.find((r) => r.entry_id === loanNoKpi1.entry_id);
    assert.equal(dirLoanRow.loan_counts_for_recruitment_kpi, false);

    const decNoKpi = await decideLoan({ actor: PM_A, entryId: loanNoKpi1.entry_id, decision: "APPROVE" });
    assert.equal(decNoKpi.intake_confirmation_status, "CONFIRMED");
    assert.equal(decNoKpi.counts_for_recruitment_kpi, false);
    assert.equal(decNoKpi.duplicate_kpi_suppressed, false);
    assert.equal(decNoKpi.loan_counts_for_recruitment_kpi, false);

    const ovAfterConfirm0 = await serviceRpc(
      "direct_entry_reporting_overview",
      [ADMIN.auth, ADMIN.app, DAYS_AGO_10, TODAY_VN, "all"],
      ["uuid", "uuid", "date", "date", "text"],
    );
    assert.equal(ovAfterConfirm0.kpi.hired_in_period_count, ovBefore.kpi.hired_in_period_count);
    assert.equal(ovAfterConfirm0.kpi.temporary_loan_hired_count, ovBefore.kpi.temporary_loan_hired_count);

    // Subsequent loan for the SAME worker to PRJ_B within 30d with loan_counts_for_recruitment_kpi = true STILL earns +1 KPI
    await markEntryOff({ actor: PM_B, entryId: loanNoKpi1.entry_id, effectiveDate: DAYS_AGO_4 });
    const loanWithKpi = await attachProject({
      actor: PM_B,
      workerId: wNoKpi.workerId,
      projectId: PRJ_B,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_B,
      provider_type: "hrp",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: home1.entry_id,
      loanCountsForRecruitmentKpi: true,
    });
    assert.equal(loanWithKpi.outcome, "CREATED");
    const decWithKpi = await decideLoan({ actor: PM_A, entryId: loanWithKpi.entry_id, decision: "APPROVE" });
    assert.equal(decWithKpi.counts_for_recruitment_kpi, true);
    assert.equal(decWithKpi.duplicate_kpi_suppressed, false);
    assert.equal(decWithKpi.loan_counts_for_recruitment_kpi, true);

    const ovAfterConfirm1 = await serviceRpc(
      "direct_entry_reporting_overview",
      [ADMIN.auth, ADMIN.app, DAYS_AGO_10, TODAY_VN, "all"],
      ["uuid", "uuid", "date", "date", "text"],
    );
    assert.equal(ovAfterConfirm1.kpi.hired_in_period_count, ovBefore.kpi.hired_in_period_count + 1);
    assert.equal(ovAfterConfirm1.kpi.temporary_loan_hired_count, ovBefore.kpi.temporary_loan_hired_count + 1);

    // Path 2: worker_identity__internal_reconcile_source_off (when home marks OFF while loan is PENDING) keeps KPI false
    const wReconcile = await createWorkerProfile({ actor: PM_A, displayName: "Bùi Thị Tăng Cường Hết Nguồn" });
    const home2 = await attachProject({
      actor: PM_A,
      workerId: wReconcile.workerId,
      projectId: PRJ_A,
      firstWorkDate: DAYS_AGO_5,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });
    const loanReconcile = await attachProject({
      actor: PM_C,
      workerId: wReconcile.workerId,
      projectId: PRJ_C,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_A,
      provider_type: "hrp",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: home2.entry_id,
      loanCountsForRecruitmentKpi: false,
    });
    assert.equal(loanReconcile.intake_confirmation_status, "PENDING");
    await markEntryOff({ actor: PM_A, entryId: home2.entry_id, effectiveDate: TODAY_VN });
    const { rows: [reconciledLoanRow] } = await setup.query(
      `select intake_confirmation_status, counts_for_recruitment_kpi, loan_counts_for_recruitment_kpi
         from public.direct_entries where entry_id = $1::uuid`,
      [loanReconcile.entry_id],
    );
    assert.equal(reconciledLoanRow.intake_confirmation_status, "CONFIRMED");
    assert.equal(reconciledLoanRow.counts_for_recruitment_kpi, false);
    assert.equal(reconciledLoanRow.loan_counts_for_recruitment_kpi, false);

    // Path 3: worker_identity_resolve_review_hold CONFIRMED_TARGET on TEMPORARY_LOAN keeps KPI false when loan_counts_for_recruitment_kpi=false
    const wHold = await createWorkerProfile({ actor: PM_A, displayName: "Hoàng Văn Tăng Cường Review Hold" });
    const home3 = await attachProject({
      actor: PM_A,
      workerId: wHold.workerId,
      projectId: PRJ_A,
      firstWorkDate: DAYS_AGO_5,
      recruiterId: REC_PM_A,
      employmentStatus: "ON",
    });
    const loanHold = await attachProject({
      actor: PM_C,
      workerId: wHold.workerId,
      projectId: PRJ_C,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_A,
      provider_type: "hrp",
      employmentStatus: "ON",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: home3.entry_id,
      loanCountsForRecruitmentKpi: false,
    });
    await setup.query("begin; select pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);");
    await setup.query(
      "update public.direct_entries set deleted_at = now(), version = version + 1 where entry_id = $1::uuid",
      [home3.entry_id],
    );
    await setup.query("commit;");
    const { rows: [insertedHold] } = await setup.query(
      `select hold_id::text
         from public.worker_identity_review_holds
        where target_entry_id = $1::uuid
          and hold_status = 'OPEN'`,
      [loanHold.entry_id],
    );
    assert.ok(insertedHold?.hold_id, "Voiding home3 must auto-open a review hold for loanHold");
    const holdRes = await serviceRpc(
      "worker_identity_resolve_review_hold",
      [ADMIN.app, insertedHold.hold_id, "CONFIRMED_TARGET", "Xác nhận tăng cường 0 KPI qua hold", true],
      ["uuid", "uuid", "text", "text", "boolean"],
    );
    assert.equal(holdRes.hold_status, "RESOLVED");
    assert.equal(holdRes.target_entry_confirmed, true);
    const { rows: [holdLoanRow] } = await setup.query(
      `select intake_confirmation_status, counts_for_recruitment_kpi, loan_counts_for_recruitment_kpi
         from public.direct_entries where entry_id = $1::uuid`,
      [loanHold.entry_id],
    );
    assert.equal(holdLoanRow.intake_confirmation_status, "CONFIRMED");
    assert.equal(holdLoanRow.counts_for_recruitment_kpi, false);
    assert.equal(holdLoanRow.loan_counts_for_recruitment_kpi, false);
  });

  it("9. 0-KPI loan keeps the original home recruiter (HRP/CTV/Vendor/inactive), +1 KPI stays HRP-only, and the source is immutable", async () => {
    const LOCKED = /LOAN_ZERO_KPI_RECRUITER_LOCKED/;
    const attachErr = (actor, workerId, payload, code, pattern) =>
      expectRpcError(
        "worker_identity_attach_project",
        [
          actor.auth,
          actor.app,
          workerId,
          JSON.stringify({
            project_id: PRJ_B,
            first_work_date: TODAY_VN,
            labor_type: "TEMPORARY",
            submission_state: "SUBMITTED",
            employment_status: "ON",
            assignment_kind: "TEMPORARY_LOAN",
            ...payload,
          }),
          nextKey("zk_err"),
        ],
        ["uuid", "uuid", "uuid", "jsonb", "text"],
        code,
        pattern,
      );
    const zeroKpiLoan = (workerId, homeEntryId, source) =>
      attachProject({
        actor: PM_B,
        workerId,
        projectId: PRJ_B,
        assignmentKind: "TEMPORARY_LOAN",
        loanHomeEntryId: homeEntryId,
        loanCountsForRecruitmentKpi: false,
        ...source,
      });
    const readSource = async (entryId) => {
      const { rows: [r] } = await setup.query(
        `select recruiter_id::text, team_id::text, provider_type, vendor_id, collaborator_id,
                intake_confirmation_status, counts_for_recruitment_kpi, loan_counts_for_recruitment_kpi, version
           from public.direct_entries where entry_id = $1::uuid`,
        [entryId],
      );
      return r;
    };

    // Home recruiter that later leaves (inactive) and is linked to an active organization person
    const REC_LEFT = await seedRecruiterAndPm({ name: "Người Tuyển Đã Nghỉ" });
    await setup.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, recruiter_id, version)
       values ($1::uuid, 'HRP9LEFT', 'Trần Thị Tuyển Gốc', '2025-01-01', 'ACTIVE', $2::uuid, 1)`,
      [nextUuid(), REC_LEFT],
    );

    const wHrp = await createWorkerProfile({ actor: PM_A, displayName: "Tăng Cường Gốc HRP" });
    const wCtv = await createWorkerProfile({ actor: PM_A, displayName: "Tăng Cường Gốc CTV" });
    const wVnd = await createWorkerProfile({ actor: ADMIN, displayName: "Tăng Cường Gốc Vendor" });
    const wLeft = await createWorkerProfile({ actor: ADMIN, displayName: "Tăng Cường Gốc Đã Nghỉ" });
    const homeHrp = await attachProject({ actor: PM_A, workerId: wHrp.workerId, projectId: PRJ_A, firstWorkDate: DAYS_AGO_5 });
    const homeCtv = await attachProject({
      actor: PM_A,
      workerId: wCtv.workerId,
      projectId: PRJ_A,
      firstWorkDate: DAYS_AGO_5,
      providerType: "ctv",
      collaboratorId: COLLAB_ID,
    });
    const homeVnd = await attachProject({
      actor: ADMIN,
      workerId: wVnd.workerId,
      projectId: PRJ_A,
      firstWorkDate: DAYS_AGO_5,
      recruiterId: REC_VENDOR,
      providerType: "vendor",
    });
    const homeLeft = await attachProject({
      actor: ADMIN,
      workerId: wLeft.workerId,
      projectId: PRJ_D,
      firstWorkDate: DAYS_AGO_5,
      recruiterId: REC_LEFT,
    });
    await setup.query("update public.recruiters set active = false where recruiter_id = $1::uuid", [REC_LEFT]);
    const srcVnd = await readSource(homeVnd.entry_id);
    assert.equal(srcVnd.provider_type, "vendor");
    assert.equal(srcVnd.vendor_id, VENDOR_LOAN);

    // 9a. Out-of-scope masked lookup exposes the 8 home source fields (no phone / CCCD in candidates)
    const expectCandidate = async (cccd, homeEntryId, expected) => {
      const lookup = await serviceRpc("worker_identity_lookup_by_cccd", [PM_B.auth, PM_B.app, cccd], ["uuid", "uuid", "text"]);
      assert.equal(lookup.status, "EXISTING_PROFILE");
      assert.equal(lookup.profile.phone_masked, true);
      const cand = lookup.profile.loan_home_candidates.find((c) => c.entry_id === homeEntryId);
      assert.ok(cand, "home candidate must be listed");
      assert.deepEqual(
        Object.keys(cand).sort(),
        [
          "collaborator_display_name", "collaborator_id", "entry_id", "first_work_date", "project_id", "project_name",
          "provider_type", "recruiter_display_name", "recruiter_id", "team_id", "vendor_display_name", "vendor_id",
        ],
      );
      for (const [k, v] of Object.entries(expected)) assert.equal(cand[k], v, `candidate.${k}`);
      return cand;
    };
    await expectCandidate(wHrp.cccd, homeHrp.entry_id, {
      recruiter_id: REC_PM_A, recruiter_display_name: "QLDA A", provider_type: "hrp", team_id: TEAM_LOAN,
      collaborator_id: null, collaborator_display_name: null, vendor_id: null, vendor_display_name: null,
    });
    await expectCandidate(wCtv.cccd, homeCtv.entry_id, {
      recruiter_id: REC_PM_A, provider_type: "hrp", collaborator_id: COLLAB_ID,
      collaborator_display_name: "CTV Loan Test", vendor_id: null,
    });
    const vndCand = await expectCandidate(wVnd.cccd, homeVnd.entry_id, {
      recruiter_id: REC_VENDOR, provider_type: "vendor", team_id: srcVnd.team_id,
      collaborator_id: null, vendor_id: VENDOR_LOAN, vendor_display_name: "Vendor Loan Test",
    });
    assert.equal(typeof vndCand.recruiter_display_name, "string");
    await expectCandidate(wLeft.cccd, homeLeft.entry_id, {
      recruiter_id: REC_LEFT, recruiter_display_name: "Trần Thị Tuyển Gốc", provider_type: "hrp",
    });

    // 9b. +1 KPI loans stay HRP-direct only (vendor / CTV / inactive rejected)
    await attachErr(ADMIN, wVnd.workerId, {
      recruiter_id: REC_VENDOR, provider_type: "vendor", loan_home_entry_id: homeVnd.entry_id,
    }, "22023", /LOAN_INTERNAL_HRP_ONLY/);
    await attachErr(PM_B, wCtv.workerId, {
      recruiter_id: REC_PM_A, provider_type: "ctv", collaborator_id: COLLAB_ID,
      loan_home_entry_id: homeCtv.entry_id, loan_counts_for_recruitment_kpi: true,
    }, "22023", /LOAN_INTERNAL_HRP_ONLY/);
    await attachErr(PM_B, wLeft.workerId, {
      recruiter_id: REC_LEFT, provider_type: "hrp", loan_home_entry_id: homeLeft.entry_id,
    }, "22023", /RECRUITER_NOT_ACTIVE/);

    // 9c. 0-KPI loans must match the home source exactly
    const zk = { loan_counts_for_recruitment_kpi: false };
    await attachErr(PM_B, wHrp.workerId, {
      ...zk, recruiter_id: REC_PM_B, provider_type: "hrp", loan_home_entry_id: homeHrp.entry_id,
    }, "22023", LOCKED);
    await attachErr(PM_B, wHrp.workerId, {
      ...zk, recruiter_id: REC_PM_A, team_id: nextUuid(), provider_type: "hrp", loan_home_entry_id: homeHrp.entry_id,
    }, "22023", LOCKED);
    await attachErr(PM_B, wHrp.workerId, {
      ...zk, recruiter_id: REC_PM_A, provider_type: "ctv", collaborator_id: COLLAB_ID, loan_home_entry_id: homeHrp.entry_id,
    }, "22023", LOCKED);
    await attachErr(PM_B, wCtv.workerId, {
      ...zk, recruiter_id: REC_PM_A, provider_type: "hrp", loan_home_entry_id: homeCtv.entry_id,
    }, "22023", LOCKED);
    await attachErr(PM_B, wVnd.workerId, {
      ...zk, recruiter_id: REC_VENDOR, provider_type: "hrp", loan_home_entry_id: homeVnd.entry_id,
    }, "22023", LOCKED);
    await attachErr(PM_B, wLeft.workerId, {
      ...zk, recruiter_id: REC_LEFT, provider_type: "hrp", employment_status: "UNCONFIRMED", loan_home_entry_id: homeLeft.entry_id,
    }, "22023", /LOAN_REQUIRES_ACTIVE_STATUS/);

    // Raw INSERT of a 0-KPI loan with a mismatched source is rejected by the trigger
    const { rows: [homeRow] } = await setup.query(
      "select submission_id::text, worker_details from public.direct_entries where entry_id = $1::uuid",
      [homeHrp.entry_id],
    );
    await assert.rejects(
      setup.query(
        `insert into public.direct_entries (
           submission_id, candidate_id, created_by_user_id, project_id, first_work_date, employee_code,
           worker_details, recruiter_id, team_id, provider_type, labor_type, worker_id,
           assignment_kind, loan_home_entry_id, intake_confirmation_status, counts_for_recruitment_kpi,
           loan_counts_for_recruitment_kpi
         ) values (
           $1::uuid, (select candidate_id from public.direct_entries where entry_id = $2::uuid), $3::uuid, $4, $5::date,
           'hrp-2099-999999', $6::jsonb, $7::uuid, $8::uuid, 'hrp', 'TEMPORARY', $9::uuid,
           'TEMPORARY_LOAN', $2::uuid, 'PENDING', false, false
         )`,
        [homeRow.submission_id, homeHrp.entry_id, ADMIN.app, PRJ_B, TODAY_VN, homeRow.worker_details, REC_PM_B, TEAM_LOAN, wHrp.workerId],
      ),
      (err) => err.code === "22023" && LOCKED.test(err.message),
    );

    // 9d. 0-KPI loans from HRP / CTV / Vendor / inactive recruiter copy the home source verbatim
    const loanHrp = await zeroKpiLoan(wHrp.workerId, homeHrp.entry_id, { recruiterId: REC_PM_A, providerType: "hrp" });
    const loanCtv = await zeroKpiLoan(wCtv.workerId, homeCtv.entry_id, {
      recruiterId: REC_PM_A, providerType: "ctv", collaboratorId: COLLAB_ID,
    });
    const loanVnd = await zeroKpiLoan(wVnd.workerId, homeVnd.entry_id, { recruiterId: REC_VENDOR, providerType: "vendor" });
    const loanLeft = await zeroKpiLoan(wLeft.workerId, homeLeft.entry_id, { recruiterId: REC_LEFT, providerType: "hrp" });
    for (const [loan, home] of [[loanHrp, homeHrp], [loanCtv, homeCtv], [loanVnd, homeVnd], [loanLeft, homeLeft]]) {
      assert.equal(loan.outcome, "CREATED");
      assert.equal(loan.intake_confirmation_status, "PENDING");
      assert.equal(loan.loan_counts_for_recruitment_kpi, false);
      const [ls, hs] = [await readSource(loan.entry_id), await readSource(home.entry_id)];
      for (const k of ["recruiter_id", "team_id", "provider_type", "vendor_id", "collaborator_id"]) {
        assert.equal(ls[k], hs[k], `loan ${k} copied from home`);
      }
    }

    // APPROVE by the home PM keeps counts_for_recruitment_kpi = false and the source untouched
    for (const [loan, homePm] of [[loanHrp, PM_A], [loanCtv, PM_A], [loanVnd, PM_A], [loanLeft, PM_D]]) {
      const dec = await decideLoan({ actor: homePm, entryId: loan.entry_id, decision: "APPROVE" });
      assert.equal(dec.intake_confirmation_status, "CONFIRMED");
      assert.equal(dec.counts_for_recruitment_kpi, false);
      assert.equal(dec.loan_counts_for_recruitment_kpi, false);
    }
    assert.equal((await readSource(loanLeft.entry_id)).recruiter_id, REC_LEFT);

    // 9e. Post-creation immutability across every write path
    const privEdit = (entryId, version, patch) =>
      tryServiceRpc(
        "direct_entry_privileged_edit",
        [ADMIN.auth, ADMIN.app, entryId, version, JSON.stringify(patch), "Sửa nguồn tăng cường 0 công", nextKey("zk_pe")],
        ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      );
    let src = await readSource(loanHrp.entry_id);
    for (const patch of [{ recruiter_id: REC_PM_B }, { collaborator_id: COLLAB_ID }]) {
      const res = await privEdit(loanHrp.entry_id, src.version, patch);
      assert.equal(res.ok, false, `privileged_edit ${JSON.stringify(patch)} must be rejected`);
      assert.equal(res.code, "22023");
      assert.match(res.message, LOCKED);
    }
    const ctvSrc = await readSource(loanCtv.entry_id);
    const ctvClear = await privEdit(loanCtv.entry_id, ctvSrc.version, { collaborator_id: null });
    assert.equal(ctvClear.ok, false);
    assert.match(ctvClear.message, LOCKED);

    // Non-recruiter edit (same source echoed back) is still allowed
    const okEdit = await privEdit(loanCtv.entry_id, ctvSrc.version, {
      recruiter_id: REC_PM_A, collaborator_id: COLLAB_ID, labor_type: "PERMANENT",
    });
    assert.equal(okEdit.ok, true, okEdit.message);
    const ctvAfter = await readSource(loanCtv.entry_id);
    assert.equal(ctvAfter.collaborator_id, COLLAB_ID);
    assert.equal(ctvAfter.recruiter_id, REC_PM_A);

    // create_change_request rejects ENTRY_FIELD recruiter / collaborator proposals
    for (const proposal of [{ recruiter_id: REC_PM_B }, { collaborator_id: COLLAB_ID }]) {
      await expectRpcError(
        "direct_entry_create_change_request",
        [
          PM_B.auth,
          PM_B.app,
          JSON.stringify([{ entry_id: loanHrp.entry_id, target_kind: "ENTRY_FIELD", expected_version: src.version, proposal }]),
          "Đề xuất đổi người tuyển",
          nextKey("zk_cr"),
        ],
        ["uuid", "uuid", "jsonb", "text", "text"],
        "22023",
        LOCKED,
      );
    }

    // decide_change_request re-checks pre-existing requests before applying
    const cr = await serviceRpc(
      "direct_entry_create_change_request",
      [
        PM_B.auth,
        PM_B.app,
        JSON.stringify([{ entry_id: loanHrp.entry_id, target_kind: "ENTRY_FIELD", expected_version: src.version, proposal: { labor_type: "PERMANENT" } }]),
        "Đề xuất đổi loại lao động",
        nextKey("zk_cr_ok"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    await setup.query(
      `update public.direct_entry_change_request_items
          set proposal = proposal || jsonb_build_object('recruiter_id', $2::text)
        where request_id = $1::uuid`,
      [cr.request_id, REC_PM_B],
    );
    await expectRpcError(
      "direct_entry_approve_change_request",
      [ADMIN.auth, ADMIN.app, cr.request_id, 1, "Duyệt đề xuất cũ", nextKey("zk_cr_dec")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
      "22023",
      LOCKED,
    );

    // Raw UPDATE is blocked by triggers
    await assert.rejects(
      setup.query(
        "update public.direct_entries set recruiter_id = $2::uuid, version = version + 1 where entry_id = $1::uuid",
        [loanHrp.entry_id, REC_PM_B],
      ),
      (err) => err.code === "22023" && LOCKED.test(err.message),
    );
    await assert.rejects(
      setup.query(
        "update public.direct_entries set vendor_id = null, version = version + 1 where entry_id = $1::uuid",
        [loanVnd.entry_id],
      ),
      (err) => err.code === "22023" && LOCKED.test(err.message),
    );

    // CRM approval sync is a no-op on 0-KPI loans
    const { rows: [crm] } = await setup.query(
      "select public.crm__internal_sync_entry_recruiter_on_approval($1::uuid, $2::uuid, null, null, 'Đối soát CRM') as r",
      [loanHrp.entry_id, PM_B.app],
    );
    assert.equal(crm.r.updated, false);
    assert.equal(crm.r.reason, "LOAN_ZERO_KPI_RECRUITER_LOCKED");

    src = await readSource(loanHrp.entry_id);
    assert.equal(src.recruiter_id, REC_PM_A);
    assert.equal(src.collaborator_id, null);
    assert.equal(src.counts_for_recruitment_kpi, false);

    // OFF after CONFIRMED still works and keeps the source
    await markEntryOff({ actor: PM_B, entryId: loanHrp.entry_id, effectiveDate: TODAY_VN });
    assert.equal((await readEntryState(loanHrp.entry_id)).latest_status, "OFF");
    assert.equal((await readSource(loanHrp.entry_id)).recruiter_id, REC_PM_A);
  });
});
