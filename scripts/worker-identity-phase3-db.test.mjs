/**
 * Phase 3 Worker Identity — Real PostgreSQL 18 Acceptance & Concurrency Suite.
 *
 * Runs against an isolated PG18 cluster with UAT-equivalent locale (`LC_COLLATE='C'`,
 * `LC_CTYPE='C'`) and full migration replay, verifying:
 *   1. 3.1a Normal transfer A -> B (ON + PENDING), additive attach metadata, directory search & PM deep-link isolation.
 *   2. 3.1b Future-dated B + Asia/Ho_Chi_Minh cron activation (both A-still-ON and A-OFF-before-start subcases).
 *   3. 3.1c Multi-source / parallel work (A, B, C) AMBIGUOUS_MULTI_SOURCE_TRANSFER review hold & 0 PM notifications.
 *   4. 3.1d Attendance #75 mid-shift transfer priority + auto-link + GPS/photo rollback + unrelated Project C barrier.
 *   5. 3.2  PM notification event_key dedup, backoff/retry/FAILED/in_app_only, PM reassignment, read isolation & resolution.
 *   6. 3.3a A -> OFF auto-confirm across privileged_edit, apply_employment_status & change_request + replay, 2-conn concurrency & future-leave guard.
 *   7. 3.3b Cross-month recruitment period + unified 5 SQL reporting paths + Android overview arithmetic invariants + headcount preservation.
 *   8. 3.3c Edge cases: B voided/never-submitted (+0, TARGET_VOIDED) & B worked-then-OFF before A leaves (+1, staying OFF).
 *   9. 3.4  ACL & security isolation on all 6 new worker_identity_* RPCs, transfer notifications table & internal/trigger functions.
 *  10. P1 #2 regressions: 2-row cross-project batch submit & same-day dual future activation (0 PENDING<->PENDING 2-cycles, AMBIGUOUS_MULTI_SOURCE_TRANSFER hold, 0 PM alerts).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

const PRJ_A = "prj_wid_p3_a";
const PRJ_B = "prj_wid_p3_b";
const PRJ_C = "prj_wid_p3_c";
const PRJ_RPT_A = "prj_wid_p3_rpt_a";
const PRJ_RPT_B = "prj_wid_p3_rpt_b";

const TEAM_MAIN = "98900000-0000-4000-8000-000000000001";
const TEAM_RPT = "98900000-0000-4000-8000-000000000002";
const TEAM_RPT_CODE = "TEAM_WID3_RPT";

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
  return `98910000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function nextKey(prefix) {
  return `wid_p3_${prefix}_${seq++}`;
}
function nextCccd() {
  return `003095${String(cccdSeq++).padStart(6, "0")}`;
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

async function connect(port, appName = "worker_identity_phase3") {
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

function assertAndroidOverviewInvariants(ov, label) {
  assert.ok(
    ov.meta.dedupe_key === undefined || ov.meta.dedupe_key === "entry_id",
    `${label}: meta.dedupe_key must be omitted or 'entry_id'`,
  );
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
  assert.equal(dailySum, ov.kpi.hired_in_period_count, `${label}: daily_series sum == hired_in_period_count`);

  for (const [name, rows] of Object.entries(ov.breakdowns)) {
    const sum = rows.reduce((acc, r) => acc + r.count, 0);
    assert.equal(sum, ov.kpi.hired_in_period_count, `${label}: breakdown ${name} sum == hired_in_period_count`);
  }
  for (const ch of ov.breakdowns.by_channel) {
    assert.ok(["hrp_direct", "hrp_ctv", "vendor"].includes(ch.key), `${label}: valid channel key ${ch.key}`);
  }

  if (ov.period_balance.applicable) {
    const pb = ov.period_balance;
    assert.equal(
      pb.opening_eligible_total + pb.new_episode_total,
      pb.closing_eligible_total,
      `${label}: period_balance opening + new == closing`,
    );
    assert.equal(
      pb.transition_inflow_total,
      pb.transition_outflow_total,
      `${label}: period_balance transition inflow == outflow`,
    );
    let openSum = 0;
    let newSum = 0;
    let closeSum = 0;
    for (const st of ["on", "unconfirmed", "off", "unknown"]) {
      const row = pb.by_status[st];
      assert.equal(
        row.net_change,
        row.new_episode_inflow_count + row.transition_inflow_count - row.outflow_count,
        `${label}: period_balance.${st}.net_change exact`,
      );
      assert.equal(
        row.opening_count + row.net_change,
        row.closing_count,
        `${label}: period_balance.${st}.opening + net == closing`,
      );
      openSum += row.opening_count;
      newSum += row.new_episode_inflow_count;
      closeSum += row.closing_count;
    }
    assert.equal(openSum, pb.opening_eligible_total, `${label}: by_status opening sum`);
    assert.equal(newSum, pb.new_episode_total, `${label}: by_status new sum`);
    assert.equal(closeSum, pb.closing_eligible_total, `${label}: by_status closing sum`);
  }
}

describe("Phase 3 Worker Identity Transfers, Notifications & Reporting (PG18, LC_COLLATE=C)", () => {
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
  let TOMORROW_VN = "";
  let FUTURE_2D_VN = "";
  let FUTURE_3D_VN = "";
  let PREV_MONTH_START = "";
  let PREV_MONTH_END = "";
  let PREV_MONTH_A_START = "";
  let PREV_MONTH_HIST_DATE = "";
  let PREV_MONTH_TRANSFER_DATE = "";
  let CUR_MONTH_START = "";
  let CUR_MONTH_END = "";

  let deptByKey = {};
  let grpByCode = {};
  let ADMIN = null;
  let PM_A = null;
  let PM_A_NEW = null;
  let PM_B = null;
  let PM_C = null;
  let OUTSIDER = null;
  let DISABLED = null;
  let PARTNER_RPT = null;

  let REC_PM_A = null;
  let REC_PM_A_NEW = null;
  let REC_PM_B = null;
  let REC_PM_C = null;
  let REC_RPT_A = null;
  let REC_RPT_B = null;
  let REC_RPT_VND = null;
  const VENDOR_RPT = "V_WID3_RPT";

  async function roleRpcOn(client, roleName, fnName, args = [], casts = []) {
    const placeholders = args
      .map((_, i) => (casts[i] ? `$${i + 1}::${casts[i]}` : `$${i + 1}`))
      .join(", ");
    const sql = `select public.${fnName}(${placeholders}) as data`;
    await client.query(`begin; set local deadlock_timeout = '100ms'; set local statement_timeout = '15s'; set local role ${roleName}`);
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

  async function tryServiceRpc(fnName, args = [], casts = [], client = setup) {
    try {
      const data = await roleRpcOn(client, "service_role", fnName, args, casts);
      return { ok: true, data };
    } catch (err) {
      return {
        ok: false,
        code: err?.code ?? "ERR",
        message: err?.message ?? String(err),
      };
    }
  }

  async function expectRpcError(fnName, args, casts, expectedCode, expectedPattern, client = setup) {
    const res = await tryServiceRpc(fnName, args, casts, client);
    assert.equal(
      res.ok,
      false,
      `Expected ${fnName} to fail with ${expectedCode}, but it succeeded: ${JSON.stringify(res.data)}`,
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
    const empCode = `EMP-WID3-${slug.toUpperCase()}-${seq}`;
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
    return { auth, app, name: displayName };
  }

  async function seedGroup(code, name, deptId, capabilities, teamId = null) {
    const groupId = nextUuid();
    await setup.query(
      `insert into public.authz_user_groups (group_id, code, name, description, department_id, team_id, is_system_admin, active, version)
       values ($1::uuid, $2, $3, 'Phase 3 test group', $4::uuid, $5::uuid, false, true, 1)`,
      [groupId, code, name, deptId, teamId],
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

  async function createWorkerProfile({
    actor = ADMIN,
    cccd = nextCccd(),
    displayName,
    dob = "1995-05-15",
    gender = "MALE",
    phone = "0903000111",
    address = "Hà Nội",
  }) {
    const res = await serviceRpc(
      "worker_identity_create_profile",
      [
        actor.auth,
        actor.app,
        JSON.stringify({ national_id: cccd, display_name: displayName, date_of_birth: dob, gender, phone, address }),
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
    laborType = "TEMPORARY",
    submissionState = "SUBMITTED",
    employmentStatus = "ON",
    leaveDate = null,
    leaveReasonText = null,
    client = setup,
  }) {
    const payload = {
      project_id: projectId,
      first_work_date: firstWorkDate,
      recruiter_id: recruiterId,
      labor_type: laborType,
      submission_state: submissionState,
      employment_status: employmentStatus,
      ...(leaveDate ? { leave_date: leaveDate } : {}),
      ...(leaveReasonText ? { leave_reason_text: leaveReasonText } : {}),
    };
    return serviceRpc(
      "worker_identity_attach_project",
      [actor.auth, actor.app, workerId, JSON.stringify(payload), nextKey("attach")],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
      client,
    );
  }

  async function provisionWorkerAccountWithSession(entryId, expectedVersion = 1) {
    const beg = await serviceRpc(
      "worker_account_provision_begin",
      [ADMIN.auth, ADMIN.app, entryId, expectedVersion, "Provision worker account", nextKey("wa_beg")],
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

  function punchArgs({
    worker,
    entryId = null,
    punchType = "CHECK_IN",
    pairedCheckinId = null,
    clientRequestId = nextUuid(),
    lat,
    lon,
    gpsCapturedAt,
    photoRequired = true,
    photoStorageKey = undefined,
    photoSha256 = VALID_JPEG_SHA,
    photoSizeBytes = VALID_JPEG.byteLength,
    photoMimeType = "image/jpeg",
    storageBucket = "hrp-worker-attendance-preview",
  }) {
    const key =
      photoStorageKey !== undefined
        ? photoStorageKey
        : photoRequired
          ? `preview/active/${worker.workerAccountId}/${clientRequestId}.jpg`
          : null;
    const hash = photoRequired ? photoSha256 : null;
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
        photoRequired,
        key,
        hash,
        photoRequired ? photoSizeBytes : null,
        photoRequired ? photoMimeType : null,
        storageBucket,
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

  async function markEntryOff({
    actor = ADMIN,
    entryId,
    version = 1,
    effectiveDate = TODAY_VN,
    leaveReason = "NLĐ đã chuyển dự án",
    reason = "Offboard entry",
    idempotencyKey = nextKey("off"),
    client = setup,
  }) {
    return serviceRpc(
      "direct_entry_privileged_edit",
      [
        actor.auth,
        actor.app,
        entryId,
        version,
        JSON.stringify({
          employment_status: { status: "OFF", effective_date: effectiveDate, leave_reason: leaveReason },
        }),
        reason,
        idempotencyKey,
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      client,
    );
  }

  async function readEntryState(entryId) {
    const { rows: [row] } = await setup.query(
      `select e.entry_id::text, e.version, e.worker_id::text, e.project_id, e.recruiter_id::text,
              e.employee_code, e.provider_type, e.intake_confirmation_status,
              e.intake_confirmed_at, e.transfer_source_entry_id::text, e.transfer_activation_pending,
              e.voided_at,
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

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb and pg_ctl binaries are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "worker-id-p3-pg18-"));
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

    setup = await connect(port, "worker_id_p3_setup");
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
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18widp3", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    const allMigs = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    assert.equal(applyRes.totalCount, allMigs.length);
    assert.equal(applyRes.appliedCount, allMigs.length);

    // Verify UAT-equivalent C locale
    const { rows: [locale] } = await setup.query(
      "select datcollate as collate_val, datctype as ctype_val from pg_catalog.pg_database where datname = current_database()",
    );
    assert.equal(locale.collate_val, "C");
    assert.equal(locale.ctype_val, "C");

    // Compute Asia/Ho_Chi_Minh calendar anchors dynamically so CI stays deterministic on any wall-clock date
    const { rows: [dates] } = await setup.query(
      `with d as (select public.direct_entry_authorization_date() as today_vn)
       select d.today_vn::text as today_vn,
              (d.today_vn - 1)::text as yesterday_vn,
              (d.today_vn + 1)::text as tomorrow_vn,
              (d.today_vn + 2)::text as future_2d_vn,
              (d.today_vn + 3)::text as future_3d_vn,
              date_trunc('month', d.today_vn)::date::text as cur_month_start,
              ((date_trunc('month', d.today_vn) + interval '1 month' - interval '1 day')::date)::text as cur_month_end,
              (date_trunc('month', d.today_vn) - interval '1 month')::date::text as prev_month_start,
              (date_trunc('month', d.today_vn)::date - 1)::text as prev_month_end,
              ((date_trunc('month', d.today_vn) - interval '1 month')::date + 4)::text as prev_month_a_start,
              ((date_trunc('month', d.today_vn) - interval '1 month')::date + 9)::text as prev_month_hist_date,
              ((date_trunc('month', d.today_vn) - interval '1 month')::date + 24)::text as prev_month_transfer_date
         from d`,
    );
    TODAY_VN = dates.today_vn;
    YESTERDAY_VN = dates.yesterday_vn;
    TOMORROW_VN = dates.tomorrow_vn;
    FUTURE_2D_VN = dates.future_2d_vn;
    FUTURE_3D_VN = dates.future_3d_vn;
    CUR_MONTH_START = dates.cur_month_start;
    CUR_MONTH_END = dates.cur_month_end;
    PREV_MONTH_START = dates.prev_month_start;
    PREV_MONTH_END = dates.prev_month_end;
    PREV_MONTH_A_START = dates.prev_month_a_start;
    PREV_MONTH_HIST_DATE = dates.prev_month_hist_date;
    PREV_MONTH_TRANSFER_DATE = dates.prev_month_transfer_date;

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
       values ($1, 'Dự Án Phase3 A', true, 1),
              ($2, 'Dự Án Phase3 B', true, 1),
              ($3, 'Dự Án Phase3 C', true, 1),
              ($4, 'Dự Án Báo Cáo A', true, 1),
              ($5, 'Dự Án Báo Cáo B', true, 1)`,
      [PRJ_A, PRJ_B, PRJ_C, PRJ_RPT_A, PRJ_RPT_B],
    );
    await setup.query(
      `insert into public.teams (team_id, code, display_name, active)
       values ($1::uuid, 'TEAM_WID3_MAIN', 'Team WID3 Main', true),
              ($2::uuid, $3, 'Team WID3 Reporting', true)`,
      [TEAM_MAIN, TEAM_RPT, TEAM_RPT_CODE],
    );

    ADMIN = await seedPerson({ slug: "admin", displayName: "Admin Phase3", deptId: deptByKey.MANAGEMENT_BOD });
    await setup.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed Owner', true, 'PROTECTED_OWNER_ADMIN')`,
      [grpByCode.SYSTEM_ADMIN, ADMIN.app],
    );

    // Confirm GPS coordinates on Projects A, B, C for Attendance #75
    for (const [prjId, label, site] of [
      [PRJ_A, "Site A Hanoi", SITE_A],
      [PRJ_B, "Site B HCMC", SITE_B],
      [PRJ_C, "Site C Danang", SITE_C],
    ]) {
      await serviceRpc(
        "direct_entry_update_project_location",
        [ADMIN.auth, ADMIN.app, prjId, 1, label, site.lat, site.lon, 200, false, `Coords ${label}`, nextUuid()],
        ["uuid", "uuid", "text", "integer", "text", "numeric", "numeric", "integer", "boolean", "text", "text"],
      );
    }

    const grpOps = await seedGroup("GRP_WID3_OPS", "Phase 3 Ops", deptByKey.RECRUITMENT, [
      "entry_create",
      "entry_own",
      "submission_create",
      "change_request_create",
      "document_upload",
      "document_view",
    ]);

    PM_A = await seedPerson({ slug: "pm_a", displayName: "PM Dự Án A", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, PM_A.app);
    REC_PM_A = await seedRecruiterAndPm({ name: "Recruiter PM A", appUserId: PM_A.app, projectIds: [PRJ_A] });

    PM_A_NEW = await seedPerson({ slug: "pm_a_new", displayName: "PM Dự Án A Mới", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, PM_A_NEW.app);
    REC_PM_A_NEW = await seedRecruiterAndPm({ name: "Recruiter PM A New", appUserId: PM_A_NEW.app, projectIds: [] });

    PM_B = await seedPerson({ slug: "pm_b", displayName: "PM Dự Án B", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, PM_B.app);
    REC_PM_B = await seedRecruiterAndPm({ name: "Recruiter PM B", appUserId: PM_B.app, projectIds: [PRJ_B] });

    PM_C = await seedPerson({ slug: "pm_c", displayName: "PM Dự Án C", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, PM_C.app);
    REC_PM_C = await seedRecruiterAndPm({ name: "Recruiter PM C", appUserId: PM_C.app, projectIds: [PRJ_C] });

    OUTSIDER = await seedPerson({ slug: "outsider", displayName: "Outsider Staff", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, OUTSIDER.app);

    DISABLED = await seedPerson({
      slug: "disabled",
      displayName: "Disabled Staff",
      deptId: deptByKey.RECRUITMENT,
      enabled: false,
    });

    // Dedicated reporting recruiters (HRP team + Vendor partner) for isolated Scenario 7 checks
    REC_RPT_A = await seedRecruiterAndPm({ name: "Recruiter RPT A", appUserId: null, teamId: TEAM_MAIN });
    REC_RPT_B = await seedRecruiterAndPm({ name: "Recruiter RPT B", appUserId: null, teamId: TEAM_RPT });

    await serviceRpc(
      "direct_entry_create_vendor",
      [ADMIN.auth, ADMIN.app, 0, VENDOR_RPT, "Vendor Phase3 RPT", "2025-01-01", "Seed reporting vendor", nextKey("cv_rpt")],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text"],
    );
    const { rows: [vndRec] } = await setup.query(
      "select recruiter_id::text from public.recruiter_provider_memberships where vendor_id = $1 and is_current = true",
      [VENDOR_RPT],
    );
    REC_RPT_VND = vndRec.recruiter_id;

    const pb = await serviceRpc(
      "partner_account_provision_begin",
      [ADMIN.auth, ADMIN.app, "VENDOR", VENDOR_RPT, "Begin vendor partner", nextKey("pb_rpt")],
      ["uuid", "uuid", "text", "text", "text", "text"],
    );
    const partnerAuth = nextUuid();
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      partnerAuth,
      "vendor.p3rpt@hrpartner.local",
    ]);
    const pf = await serviceRpc(
      "partner_account_provision_finalize",
      [ADMIN.auth, ADMIN.app, "VENDOR", VENDOR_RPT, pb.intent_id, pb.intent_token, partnerAuth, null, null, nextKey("pf_rpt")],
      ["uuid", "uuid", "text", "text", "uuid", "uuid", "uuid", "text", "timestamptz", "text"],
    );
    PARTNER_RPT = { auth: partnerAuth, app: pf.app_user_id };
  });

  after(async () => {
    for (const c of clients) {
      await c.end().catch(() => {});
    }
    if (started && pgCtl && pgData) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], { stdio: "ignore", windowsHide: true });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. 3.1a Normal transfer A -> B (ON + PENDING), additive attach fields, directory search & PM deep-link isolation", async () => {
    const w = await createWorkerProfile({ displayName: "Nguyễn Chuyển Dự Án 31A" });

    const epA = await attachProject({
      workerId: w.workerId,
      projectId: PRJ_A,
      firstWorkDate: YESTERDAY_VN,
      recruiterId: REC_PM_A,
    });
    assert.equal(epA.intake_confirmation_status, "CONFIRMED");
    assert.equal(epA.transfer_source_entry_id, null);
    assert.equal(epA.conflicting_episode, null);

    // Attach B on Project B with different recruiter while A is effective ON
    const epB = await attachProject({
      workerId: w.workerId,
      projectId: PRJ_B,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_B,
    });
    assert.equal(epB.worker_id, w.workerId);
    assert.equal(epB.worker_code, w.workerCode);
    assert.notEqual(epB.entry_id, epA.entry_id);
    assert.notEqual(epB.employee_code, epA.employee_code);
    assert.equal(epB.intake_confirmation_status, "PENDING");
    assert.equal(epB.intake_confirmed_at, null);
    assert.equal(epB.transfer_source_entry_id, epA.entry_id);
    assert.deepEqual(epB.conflicting_episode, {
      entry_id: epA.entry_id,
      project_id: PRJ_A,
      project_name: "Dự Án Phase3 A",
    });
    assert.equal(epB.reconciliation_hold_id, null);

    // Both episodes keep independent project, recruiter, provider, and status history
    const stA = await readEntryState(epA.entry_id);
    const stB = await readEntryState(epB.entry_id);
    assert.equal(stA.worker_id, stB.worker_id);
    assert.equal(stA.project_id, PRJ_A);
    assert.equal(stB.project_id, PRJ_B);
    assert.equal(stA.recruiter_id, REC_PM_A);
    assert.equal(stB.recruiter_id, REC_PM_B);
    assert.equal(stA.latest_status, "ON");
    assert.equal(stB.latest_status, "ON");
    assert.equal(stB.intake_confirmation_status, "PENDING");
    assert.equal(stB.intake_confirmed_at, null);
    assert.equal(stB.transfer_source_entry_id, epA.entry_id);

    // direct_entry_list_workers (backing direct_entry_list_workers_search) exposes B as ON + PENDING
    const listB = await serviceRpc(
      "direct_entry_list_workers",
      [PM_B.auth, PM_B.app, "managed", PRJ_B, null, "ON", null, 25, w.workerCode, null, null, null, null],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "integer", "text", "date", "date", "text", "text"],
    );
    const rowB = listB.items.find((r) => r.entry_id === epB.entry_id);
    assert.ok(rowB, "PM B directory search must include transferred episode B");
    assert.equal(rowB.employment_status, "ON");
    assert.equal(rowB.intake_confirmation_status, "PENDING");
    assert.equal(rowB.intake_confirmed_at, null);
    assert.equal(rowB.transfer_source_entry_id, epA.entry_id);
    assert.equal(rowB.worker_id, w.workerId);
    assert.equal(rowB.worker_code, w.workerCode);

    // worker_identity_get_worker_directory_by_entry: exact 1 row for PM A, 0 rows / 42501 for PM B, outsider & revoked PM A
    const dirPmA = await serviceRpc(
      "worker_identity_get_worker_directory_by_entry",
      [PM_A.app, "managed", epA.entry_id, PRJ_A, null],
      ["uuid", "text", "uuid", "text", "date"],
    );
    assert.equal(dirPmA.items.length, 1);
    assert.equal(dirPmA.items[0].entry_id, epA.entry_id);
    assert.equal(dirPmA.items[0].employment_status, "ON");
    assert.equal(dirPmA.items[0].worker_id, w.workerId);
    assert.equal(dirPmA.items[0].worker_code, w.workerCode);
    assert.equal(dirPmA.has_more, false);
    assert.equal(dirPmA.next_cursor, null);

    // PM B does not manage PRJ_A: 0 rows when project_id is null, 42501 when requesting PRJ_A explicitly
    const dirPmB = await serviceRpc(
      "worker_identity_get_worker_directory_by_entry",
      [PM_B.app, "managed", epA.entry_id, null, null],
      ["uuid", "text", "uuid", "text", "date"],
    );
    assert.equal(dirPmB.items.length, 0);
    assert.equal(dirPmB.summary.total_workers, 0);
    await expectRpcError(
      "worker_identity_get_worker_directory_by_entry",
      [PM_B.app, "managed", epA.entry_id, PRJ_A, null],
      ["uuid", "text", "uuid", "text", "date"],
      "42501",
    );

    // Unrelated user (no managed projects) -> 42501
    await expectRpcError(
      "worker_identity_get_worker_directory_by_entry",
      [OUTSIDER.app, "managed", epA.entry_id, PRJ_A, null],
      ["uuid", "text", "uuid", "text", "date"],
      "42501",
    );

    // Revoke a temporary PM who still manages PRJ_C -> 0 rows with null project_id and 42501 with PRJ_A
    const tempPm = await seedPerson({ slug: "temp_pm_31a", displayName: "Temp Revoked PM", deptId: deptByKey.RECRUITMENT });
    const tempRec = await seedRecruiterAndPm({ name: "Rec Temp PM 31a", appUserId: tempPm.app, projectIds: [PRJ_A, PRJ_C] });
    const beforeRevoke = await serviceRpc(
      "worker_identity_get_worker_directory_by_entry",
      [tempPm.app, "managed", epA.entry_id, PRJ_A, null],
      ["uuid", "text", "uuid", "text", "date"],
    );
    assert.equal(beforeRevoke.items.length, 1);

    const { rows: [tempAssign] } = await setup.query(
      "select assignment_id::text, version from public.direct_entry_project_manager_assignments where project_id = $1 and manager_recruiter_id = $2::uuid and is_current = true",
      [PRJ_A, tempRec],
    );
    const { rows: [prjAVer] } = await setup.query(
      "select version from public.direct_entry_projects where project_id = $1",
      [PRJ_A],
    );
    await serviceRpc(
      "direct_entry_unassign_project_manager",
      [ADMIN.auth, ADMIN.app, tempAssign.assignment_id, tempAssign.version, prjAVer.version, "Revoke temp PM A", nextKey("rev_tmp")],
      ["uuid", "uuid", "uuid", "integer", "integer", "text", "text"],
    );
    const afterRevokeNull = await serviceRpc(
      "worker_identity_get_worker_directory_by_entry",
      [tempPm.app, "managed", epA.entry_id, null, null],
      ["uuid", "text", "uuid", "text", "date"],
    );
    assert.equal(afterRevokeNull.items.length, 0, "Revoked PM A must see 0 rows for entry A");
    await expectRpcError(
      "worker_identity_get_worker_directory_by_entry",
      [tempPm.app, "managed", epA.entry_id, PRJ_A, null],
      ["uuid", "text", "uuid", "text", "date"],
      "42501",
    );
  });

  it("2. 3.1b Future-dated B + cron activation (Asia/Ho_Chi_Minh): A-still-ON -> PENDING+alert, A-OFF-before-start -> CONFIRMED+0 alerts", async () => {
    // Subcase 1: A stays ON until B's future first_work_date (today_vn + 3)
    const w1 = await createWorkerProfile({ displayName: "Trần Tương Lai Đang Làm" });
    const epA1 = await attachProject({
      workerId: w1.workerId,
      projectId: PRJ_A,
      firstWorkDate: YESTERDAY_VN,
      recruiterId: REC_PM_A,
    });
    const epB1 = await attachProject({
      workerId: w1.workerId,
      projectId: PRJ_B,
      firstWorkDate: FUTURE_3D_VN,
      recruiterId: REC_PM_B,
    });

    const stB1Before = await readEntryState(epB1.entry_id);
    assert.equal(stB1Before.transfer_activation_pending, true);
    assert.equal(stB1Before.intake_confirmation_status, "CONFIRMED");
    assert.equal(stB1Before.transfer_source_entry_id, null);

    const { rows: [notifsB1Before] } = await setup.query(
      "select count(*)::int as cnt from public.worker_identity_transfer_notifications where target_entry_id = $1::uuid",
      [epB1.entry_id],
    );
    assert.equal(notifsB1Before.cnt, 0, "Future-dated B must enqueue 0 PM notifications before first_work_date");

    // Subcase 2: B2 has first_work_date = today_vn + 3, but A2 goes OFF before today_vn + 3
    const w2 = await createWorkerProfile({ displayName: "Trần Tương Lai Đã Nghỉ" });
    const epA2 = await attachProject({
      workerId: w2.workerId,
      projectId: PRJ_A,
      firstWorkDate: YESTERDAY_VN,
      recruiterId: REC_PM_A,
    });
    const epB2 = await attachProject({
      workerId: w2.workerId,
      projectId: PRJ_B,
      firstWorkDate: FUTURE_3D_VN,
      recruiterId: REC_PM_B,
    });
    assert.equal((await readEntryState(epB2.entry_id)).transfer_activation_pending, true);

    await markEntryOff({
      entryId: epA2.entry_id,
      leaveReason: "Nghỉ trước khi sang B2",
      reason: "A2 off before B2 start",
    });

    // Run cron activation as of today_vn + 3
    const act = await serviceRpc(
      "worker_identity_activate_due_transfers",
      [FUTURE_3D_VN],
      ["date"],
    );
    assert.equal(act.ok, true);
    assert.equal(act.as_of_date, FUTURE_3D_VN);
    assert.equal(act.processed_count, 2);
    assert.equal(act.pending_transfer_count, 1);
    assert.equal(act.confirmed_count, 1);
    assert.equal(act.notifications_enqueued_count, 1);

    // Subcase 1 verification: B1 is now PENDING linked to A1 with strictly 1 PM-A notification
    const stB1After = await readEntryState(epB1.entry_id);
    assert.equal(stB1After.transfer_activation_pending, false);
    assert.equal(stB1After.intake_confirmation_status, "PENDING");
    assert.equal(stB1After.transfer_source_entry_id, epA1.entry_id);
    assert.equal(stB1After.intake_confirmed_at, null);
    const { rows: notifsB1After } = await setup.query(
      "select recipient_app_user_id::text, source_entry_id::text, channel_state from public.worker_identity_transfer_notifications where target_entry_id = $1::uuid",
      [epB1.entry_id],
    );
    assert.equal(notifsB1After.length, 1);
    assert.equal(notifsB1After[0].recipient_app_user_id, PM_A.app);
    assert.equal(notifsB1After[0].source_entry_id, epA1.entry_id);

    // Subcase 2 verification: B2 stays CONFIRMED with intake_confirmed_at = null (uses first_work_date) and 0 notifications
    const stB2After = await readEntryState(epB2.entry_id);
    assert.equal(stB2After.transfer_activation_pending, false);
    assert.equal(stB2After.intake_confirmation_status, "CONFIRMED");
    assert.equal(stB2After.intake_confirmed_at, null);
    assert.equal(stB2After.transfer_source_entry_id, null);
    const { rows: [notifsB2After] } = await setup.query(
      "select count(*)::int as cnt from public.worker_identity_transfer_notifications where target_entry_id = $1::uuid",
      [epB2.entry_id],
    );
    assert.equal(notifsB2After.cnt, 0);

    // Replay idempotency: second call on same date processes 0 rows
    const replay = await serviceRpc("worker_identity_activate_due_transfers", [FUTURE_3D_VN], ["date"]);
    assert.equal(replay.processed_count, 0);
    assert.equal(replay.notifications_enqueued_count, 0);
  });

  it("3. 3.1c Multi-source / parallel work (A, B, C) reconciliation hold: C unlinked PENDING, 0 PM alerts, all 3 intact", async () => {
    const w = await createWorkerProfile({ displayName: "Lê Song Song A B C" });

    const epA = await attachProject({
      workerId: w.workerId,
      projectId: PRJ_A,
      firstWorkDate: YESTERDAY_VN,
      recruiterId: REC_PM_A,
    });
    const epB = await attachProject({
      workerId: w.workerId,
      projectId: PRJ_B,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_B,
    });
    assert.equal(epB.intake_confirmation_status, "PENDING");
    assert.equal(epB.transfer_source_entry_id, epA.entry_id);

    // Now both A and B are effective ON -> attach C on Project C
    const epC = await attachProject({
      workerId: w.workerId,
      projectId: PRJ_C,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_C,
    });
    assert.equal(epC.intake_confirmation_status, "PENDING");
    assert.equal(epC.transfer_source_entry_id, null);
    assert.equal(epC.conflicting_episode, null);
    assert.ok(epC.reconciliation_hold_id, "C must open an AMBIGUOUS_MULTI_SOURCE_TRANSFER review hold");

    const { rows: holds } = await setup.query(
      `select hold_id::text, hold_status, hold_reason, worker_id::text, target_entry_id::text,
              source_entry_ids::text[] as source_ids
         from public.worker_identity_review_holds
        where target_entry_id = $1::uuid`,
      [epC.entry_id],
    );
    assert.equal(holds.length, 1);
    assert.equal(holds[0].hold_id, epC.reconciliation_hold_id);
    assert.equal(holds[0].hold_status, "OPEN");
    assert.equal(holds[0].hold_reason, "AMBIGUOUS_MULTI_SOURCE_TRANSFER");
    assert.equal(holds[0].worker_id, w.workerId);
    assert.deepEqual([...holds[0].source_ids].sort(), [epA.entry_id, epB.entry_id].sort());

    const { rows: [cNotifs] } = await setup.query(
      "select count(*)::int as cnt from public.worker_identity_transfer_notifications where target_entry_id = $1::uuid",
      [epC.entry_id],
    );
    assert.equal(cNotifs.cnt, 0, "ZERO PM notifications may be sent for ambiguous multi-source C");

    // All 3 episodes + status histories remain intact
    for (const [ep, prj] of [
      [epA, PRJ_A],
      [epB, PRJ_B],
      [epC, PRJ_C],
    ]) {
      const st = await readEntryState(ep.entry_id);
      assert.equal(st.project_id, prj);
      assert.equal(st.latest_status, "ON");
      assert.equal(st.voided_at, null);
    }
  });

  it("4. 3.1d Attendance #75 mid-shift transfer + auto-link + GPS/photo rollback + Project C barrier + A stays ON", async () => {
    const w = await createWorkerProfile({ displayName: "Phạm Chấm Công Giữa Ca" });

    // Episode A + ACTIVE worker account linked to A
    const epA = await attachProject({
      workerId: w.workerId,
      projectId: PRJ_A,
      firstWorkDate: YESTERDAY_VN,
      recruiterId: REC_PM_A,
    });
    const workerAcc = await provisionWorkerAccountWithSession(epA.entry_id, 1);

    // Worker checks in at Project A -> open shift at A
    const ciA = punchArgs({
      worker: workerAcc,
      entryId: epA.entry_id,
      lat: SITE_A.lat,
      lon: SITE_A.lon,
      gpsCapturedAt: await dbNowIso(),
    });
    const ciARes = await serviceRpc("worker_attendance_record_punch", ciA.args, ciA.casts);
    assert.equal(ciARes.action, "CONFIRMED");

    // Attach B (ON + PENDING linked to A) -> auto-linked VERIFIED to ACTIVE worker account
    const epB = await attachProject({
      workerId: w.workerId,
      projectId: PRJ_B,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_B,
    });
    assert.equal(epB.intake_confirmation_status, "PENDING");
    assert.equal(epB.transfer_source_entry_id, epA.entry_id);

    const { rows: [linkB] } = await setup.query(
      "select link_state from public.worker_account_entry_links where worker_account_id = $1::uuid and entry_id = $2::uuid",
      [workerAcc.workerAccountId, epB.entry_id],
    );
    assert.equal(linkB?.link_state, "VERIFIED", "Active worker account must auto-link VERIFIED to B on submit");

    const { rows: [autoEvent] } = await setup.query(
      "select event_type from public.worker_account_events where worker_account_id = $1::uuid and entry_id = $2::uuid and event_type = 'ENTRY_LINK_AUTO_VERIFIED'",
      [workerAcc.workerAccountId, epB.entry_id],
    );
    assert.ok(autoEvent, "Auto-link must record ENTRY_LINK_AUTO_VERIFIED audit event");

    // Also attach unrelated Project C (auto-linked VERIFIED, ON, ambiguous hold -> not linked to A)
    const epC = await attachProject({
      workerId: w.workerId,
      projectId: PRJ_C,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_C,
    });
    const { rows: [linkC] } = await setup.query(
      "select link_state from public.worker_account_entry_links where worker_account_id = $1::uuid and entry_id = $2::uuid",
      [workerAcc.workerAccountId, epC.entry_id],
    );
    assert.equal(linkC?.link_state, "VERIFIED");

    // worker_attendance_get_context: open_shift = null, stale_open_shift = PROJECT_CHANGED_MID_SHIFT, eligible = [B] (NOT C)
    const ctx = await serviceRpc(
      "worker_attendance_get_context",
      [workerAcc.authSubject, workerAcc.appUserId, workerAcc.sessionId, 16],
      ["uuid", "uuid", "uuid", "integer"],
    );
    assert.equal(ctx.open_shift, null);
    assert.equal(ctx.stale_open_shift?.status, "PROJECT_CHANGED_MID_SHIFT");
    assert.equal(ctx.stale_open_shift?.event_id, ciARes.event_id);
    assert.equal(ctx.stale_open_shift?.current_entry_project_id, PRJ_B);
    assert.deepEqual(
      ctx.eligible_episodes.map((e) => e.entry_id),
      [epB.entry_id],
    );
    const ineligC = ctx.ineligible_episodes.find((e) => e.entry_id === epC.entry_id);
    assert.equal(ineligC?.reason, "OPEN_SHIFT_PROJECT_MISMATCH");

    // Bad GPS (out of radius: at A's coordinates instead of B's) on punch at B fails & leaves A's shift OPEN
    const badGps = punchArgs({
      worker: workerAcc,
      entryId: epB.entry_id,
      lat: SITE_A.lat,
      lon: SITE_A.lon,
      gpsCapturedAt: await dbNowIso(),
    });
    await expectRpcError("worker_attendance_record_punch", badGps.args, badGps.casts, "22023");

    // Bad photo (missing photo metadata when photoRequired = true) on punch at B fails & leaves A's shift OPEN
    const badPhoto = punchArgs({
      worker: workerAcc,
      entryId: epB.entry_id,
      lat: SITE_B.lat,
      lon: SITE_B.lon,
      gpsCapturedAt: await dbNowIso(),
      photoRequired: true,
      photoStorageKey: null,
      photoSha256: null,
      photoSizeBytes: null,
      photoMimeType: null,
    });
    await expectRpcError("worker_attendance_record_punch", badPhoto.args, badPhoto.casts, "22023");

    // Punch at unrelated Project C fails PT409 WORKER_ATTENDANCE_OPEN_SHIFT_EXISTS & leaves A's shift OPEN
    const punchC = punchArgs({
      worker: workerAcc,
      entryId: epC.entry_id,
      lat: SITE_C.lat,
      lon: SITE_C.lon,
      gpsCapturedAt: await dbNowIso(),
    });
    await expectRpcError(
      "worker_attendance_record_punch",
      punchC.args,
      punchC.casts,
      "PT409",
      /WORKER_ATTENDANCE_OPEN_SHIFT_EXISTS/,
    );

    // Confirm A's open shift is STILL unclosed after all 3 failed punches
    const { rows: [unclosedA] } = await setup.query(
      "select count(*)::int as cnt from public.worker_attendance_events where auto_closed_prior_checkin_id = $1::uuid",
      [ciARes.event_id],
    );
    assert.equal(unclosedA.cnt, 0, "Failed punches must roll back and leave A's shift OPEN");

    // Valid punch at B atomically closes A with PROJECT_CHANGED_MID_SHIFT and checks in at B; A stays ON
    const goodB = punchArgs({
      worker: workerAcc,
      entryId: epB.entry_id,
      lat: SITE_B.lat,
      lon: SITE_B.lon,
      gpsCapturedAt: await dbNowIso(),
    });
    const goodBRes = await serviceRpc("worker_attendance_record_punch", goodB.args, goodB.casts);
    assert.equal(goodBRes.action, "CONFIRMED");
    assert.equal(goodBRes.entry_id, epB.entry_id);
    assert.equal(goodBRes.auto_closed_prior_checkin_id, ciARes.event_id);

    const { rows: [evB] } = await setup.query(
      "select punch_type, auto_closed_prior_checkin_id::text, auto_closed_prior_reason from public.worker_attendance_events where event_id = $1::uuid",
      [goodBRes.event_id],
    );
    assert.equal(evB.punch_type, "CHECK_IN");
    assert.equal(evB.auto_closed_prior_checkin_id, ciARes.event_id);
    assert.equal(evB.auto_closed_prior_reason, "PROJECT_CHANGED_MID_SHIFT");

    const stAAfterPunch = await readEntryState(epA.entry_id);
    assert.equal(stAAfterPunch.latest_status, "ON", "Mid-shift attendance transfer MUST keep A employment_status = ON");
  });

  it("5. 3.2 PM Notification event_key dedup, backoff/retry/FAILED, PM reassignment, read isolation & resolution", async () => {
    const w = await createWorkerProfile({ displayName: "Hoàng Thông Báo PM" });
    const epA = await attachProject({
      workerId: w.workerId,
      projectId: PRJ_A,
      firstWorkDate: YESTERDAY_VN,
      recruiterId: REC_PM_A,
    });
    const epB = await attachProject({
      workerId: w.workerId,
      projectId: PRJ_B,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_B,
    });

    const expectedEventKey = `transfer:${epA.entry_id}:${epB.entry_id}`;
    const expectedDeepLink = `/direct-entry/workers?scope=managed&project_id=${PRJ_A}&entry_id=${epA.entry_id}`;

    // Trigger repeated sync (re-running internal sync via superuser / activation) -> strictly 1 notification per (event_key, recipient)
    await setup.query(
      "select public.worker_identity__internal_sync_transfer_notifications($1::uuid, $2::uuid)",
      [epA.entry_id, epB.entry_id],
    );
    await serviceRpc("worker_identity_activate_due_transfers", [TODAY_VN], ["date"]);

    const { rows: notifs } = await setup.query(
      `select notification_id::text, event_key, recipient_app_user_id::text, worker_display_name,
              action_summary, deep_link_path, channel_state, attempt_count, max_attempts
         from public.worker_identity_transfer_notifications
        where event_key = $1`,
      [expectedEventKey],
    );
    assert.equal(notifs.length, 1, "Strict 1 notification per (event_key, recipient_app_user_id)");
    const n1 = notifs[0];
    assert.equal(n1.recipient_app_user_id, PM_A.app);
    assert.equal(n1.deep_link_path, expectedDeepLink);
    assert.equal(n1.channel_state, "OUTBOX_PENDING");
    // Zero raw CCCD leakage
    for (const field of [n1.event_key, n1.worker_display_name, n1.action_summary, n1.deep_link_path]) {
      assert.equal(field.includes(w.cccd), false, "Notification payload must never contain raw CCCD");
    }

    // Drain any prior unclaimed notifications from earlier tests so claim focuses cleanly on n1
    await setup.query(
      "update public.worker_identity_transfer_notifications set next_attempt_at = now() + interval '1 day' where notification_id <> $1::uuid and resolved_at is null",
      [n1.notification_id],
    );

    // Claim #1 -> fail (p_success = false) -> attempt_count = 1, next_attempt_at > now(), backoff blocks immediate re-claim
    const claim1 = await serviceRpc("worker_identity_claim_notification_deliveries", [25, "cron-1"], ["integer", "text"]);
    assert.equal(claim1.items.length, 1);
    assert.equal(claim1.items[0].notification_id, n1.notification_id);
    assert.equal(claim1.items[0].attempt_count, 1);
    assert.equal(claim1.items[0].deep_link_path, expectedDeepLink);

    const fail1 = await serviceRpc(
      "worker_identity_complete_notification_delivery",
      [n1.notification_id, false, null, "HTTP 503 webhook timeout", false],
      ["uuid", "boolean", "text", "text", "boolean"],
    );
    assert.equal(fail1.attempt_count, 1);
    assert.equal(fail1.channel_state, "OUTBOX_PENDING");

    const { rows: [afterFail1] } = await setup.query(
      "select channel_state, attempt_count, last_error, (next_attempt_at > now()) as in_backoff, delivered_at from public.worker_identity_transfer_notifications where notification_id = $1::uuid",
      [n1.notification_id],
    );
    assert.equal(afterFail1.attempt_count, 1);
    assert.equal(afterFail1.last_error, "HTTP 503 webhook timeout");
    assert.equal(afterFail1.in_backoff, true, "Failed retryable delivery must schedule future next_attempt_at backoff");
    assert.equal(afterFail1.delivered_at, null);

    // Immediate re-claim during backoff returns 0 items
    const claimBlocked = await serviceRpc("worker_identity_claim_notification_deliveries", [25, "cron-1"], ["integer", "text"]);
    assert.equal(claimBlocked.items.length, 0);

    // Advance backoff window -> Claim #2 -> succeed (p_success = true) -> DELIVERED + delivered_at != null
    await setup.query(
      "update public.worker_identity_transfer_notifications set next_attempt_at = now() - interval '1 second' where notification_id = $1::uuid",
      [n1.notification_id],
    );
    const claim2 = await serviceRpc("worker_identity_claim_notification_deliveries", [25, "cron-2"], ["integer", "text"]);
    assert.equal(claim2.items.length, 1);
    assert.equal(claim2.items[0].attempt_count, 2);

    const ok2 = await serviceRpc(
      "worker_identity_complete_notification_delivery",
      [n1.notification_id, true, "ext-msg-3201", null, false],
      ["uuid", "boolean", "text", "text", "boolean"],
    );
    assert.equal(ok2.channel_state, "DELIVERED");
    const { rows: [afterOk2] } = await setup.query(
      "select channel_state, delivered_at, external_message_id, last_error from public.worker_identity_transfer_notifications where notification_id = $1::uuid",
      [n1.notification_id],
    );
    assert.equal(afterOk2.channel_state, "DELIVERED");
    assert.ok(afterOk2.delivered_at);
    assert.equal(afterOk2.external_message_id, "ext-msg-3201");
    assert.equal(afterOk2.last_error, null);

    // Also verify terminal FAILED transition at max_attempts AND in_app_only -> IN_APP_READY on a separate alert
    const wFail = await createWorkerProfile({ displayName: "Vũ Hết Lần Thử" });
    const epFailA = await attachProject({ workerId: wFail.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const epFailB = await attachProject({ workerId: wFail.workerId, projectId: PRJ_B, firstWorkDate: TODAY_VN, recruiterId: REC_PM_B });
    const { rows: [nFail] } = await setup.query(
      "select notification_id::text from public.worker_identity_transfer_notifications where source_entry_id = $1::uuid and target_entry_id = $2::uuid",
      [epFailA.entry_id, epFailB.entry_id],
    );
    await setup.query(
      "update public.worker_identity_transfer_notifications set attempt_count = max_attempts - 1, next_attempt_at = now() - interval '1 second' where notification_id = $1::uuid",
      [nFail.notification_id],
    );
    const claimLast = await serviceRpc("worker_identity_claim_notification_deliveries", [25, "cron-exhaust"], ["integer", "text"]);
    assert.ok(claimLast.items.some((i) => i.notification_id === nFail.notification_id));
    const exhausted = await serviceRpc(
      "worker_identity_complete_notification_delivery",
      [nFail.notification_id, false, null, "Permanent 500", false],
      ["uuid", "boolean", "text", "text", "boolean"],
    );
    assert.equal(exhausted.channel_state, "FAILED");
    assert.equal(exhausted.attempt_count, 5);

    // Reassign Project A PM from PM_A -> PM_A_NEW (assign PM_A_NEW, then unassign PM_A)
    const { rows: [prjAVer1] } = await setup.query("select version from public.direct_entry_projects where project_id = $1", [PRJ_A]);
    await serviceRpc(
      "direct_entry_assign_project_manager",
      [ADMIN.auth, ADMIN.app, PRJ_A, REC_PM_A_NEW, TODAY_VN, prjAVer1.version, "Assign PM A New", nextKey("asgn_pma_new")],
      ["uuid", "uuid", "text", "uuid", "date", "integer", "text", "text"],
    );
    const { rows: [pmAAssign] } = await setup.query(
      "select assignment_id::text, version from public.direct_entry_project_manager_assignments where project_id = $1 and manager_recruiter_id = $2::uuid and is_current = true",
      [PRJ_A, REC_PM_A],
    );
    const { rows: [prjAVer2] } = await setup.query("select version from public.direct_entry_projects where project_id = $1", [PRJ_A]);
    await serviceRpc(
      "direct_entry_unassign_project_manager",
      [ADMIN.auth, ADMIN.app, pmAAssign.assignment_id, pmAAssign.version, prjAVer2.version, "Reassign PM A -> New", nextKey("unasgn_pma")],
      ["uuid", "uuid", "uuid", "integer", "integer", "text", "text"],
    );

    // PM_A's alert is SUPERSEDED_PM_CHANGED (resolved_at != null); PM_A_NEW has 1 fresh active alert
    const { rows: afterReassign } = await setup.query(
      `select notification_id::text, recipient_app_user_id::text, channel_state, resolved_at, resolution_reason
         from public.worker_identity_transfer_notifications
        where event_key = $1
        order by created_at asc`,
      [expectedEventKey],
    );
    assert.equal(afterReassign.length, 2);
    const oldPmAlert = afterReassign.find((r) => r.recipient_app_user_id === PM_A.app);
    const newPmAlert = afterReassign.find((r) => r.recipient_app_user_id === PM_A_NEW.app);
    assert.equal(oldPmAlert.channel_state, "SUPERSEDED_PM_CHANGED");
    assert.ok(oldPmAlert.resolved_at);
    assert.equal(oldPmAlert.resolution_reason, "PM_REASSIGNED");
    assert.equal(newPmAlert.channel_state, "OUTBOX_PENDING");
    assert.equal(newPmAlert.resolved_at, null);

    // Test in_app_only degradation on PM_A_NEW's alert
    await serviceRpc(
      "worker_identity_complete_notification_delivery",
      [newPmAlert.notification_id, true, null, null, true],
      ["uuid", "boolean", "text", "text", "boolean"],
    );

    // Strict actor isolation on list & mark_read
    const listPmB = await serviceRpc("worker_identity_list_transfer_notifications", [PM_B.app, false, 30], ["uuid", "boolean", "integer"]);
    assert.equal(listPmB.items.length, 0);
    assert.equal(listPmB.unread_count, 0);

    const listRevokedPmA = await serviceRpc("worker_identity_list_transfer_notifications", [PM_A.app, false, 30], ["uuid", "boolean", "integer"]);
    assert.equal(listRevokedPmA.items.length, 0, "Revoked PM A must see 0 active transfer notifications");

    const listPmANew = await serviceRpc("worker_identity_list_transfer_notifications", [PM_A_NEW.app, false, 30], ["uuid", "boolean", "integer"]);
    const itemForNew = listPmANew.items.find((i) => i.notification_id === newPmAlert.notification_id);
    assert.ok(itemForNew);
    assert.equal(itemForNew.channel_state, "IN_APP_READY");
    assert.equal(itemForNew.deep_link_path, expectedDeepLink);
    assert.equal(itemForNew.read_at, null);

    // Cross-actor mark_read by PM_B affects 0 rows
    const crossRead = await serviceRpc(
      "worker_identity_mark_transfer_notification_read",
      [PM_B.app, newPmAlert.notification_id],
      ["uuid", "uuid"],
    );
    assert.equal(crossRead.updated_count, 0);

    // Self mark_read by PM_A_NEW affects 1 row
    const selfRead = await serviceRpc(
      "worker_identity_mark_transfer_notification_read",
      [PM_A_NEW.app, newPmAlert.notification_id],
      ["uuid", "uuid"],
    );
    assert.equal(selfRead.updated_count, 1);

    // Disabled / partner actors denied 42501
    for (const denied of [DISABLED, PARTNER_RPT]) {
      await expectRpcError("worker_identity_list_transfer_notifications", [denied.app, false, 30], ["uuid", "boolean", "integer"], "42501");
      await expectRpcError("worker_identity_mark_transfer_notification_read", [denied.app, null], ["uuid", "uuid"], "42501");
    }

    // Mark A OFF -> PM_A_NEW notification resolves (SOURCE_OFF) & directory_by_entry shows A = OFF
    await markEntryOff({
      entryId: epA.entry_id,
      leaveReason: "NLĐ đã chuyển dự án",
      reason: "PM offboard A",
    });

    const { rows: [resolvedNew] } = await setup.query(
      "select channel_state, resolved_at, resolution_reason from public.worker_identity_transfer_notifications where notification_id = $1::uuid",
      [newPmAlert.notification_id],
    );
    assert.equal(resolvedNew.channel_state, "RESOLVED");
    assert.ok(resolvedNew.resolved_at);
    assert.equal(resolvedNew.resolution_reason, "SOURCE_OFF");

    const dirOffA = await serviceRpc(
      "worker_identity_get_worker_directory_by_entry",
      [PM_A_NEW.app, "managed", epA.entry_id, PRJ_A, null],
      ["uuid", "text", "uuid", "text", "date"],
    );
    assert.equal(dirOffA.items.length, 1);
    assert.equal(dirOffA.items[0].employment_status, "OFF");

    // Restore PM_A on PRJ_A (and remove PM_A_NEW) for clean state in subsequent tests
    const { rows: [prjAVer3] } = await setup.query("select version from public.direct_entry_projects where project_id = $1", [PRJ_A]);
    await serviceRpc(
      "direct_entry_assign_project_manager",
      [ADMIN.auth, ADMIN.app, PRJ_A, REC_PM_A, TODAY_VN, prjAVer3.version, "Restore PM A", nextKey("restore_pma")],
      ["uuid", "uuid", "text", "uuid", "date", "integer", "text", "text"],
    );
    const { rows: [pmANewAssign] } = await setup.query(
      "select assignment_id::text, version from public.direct_entry_project_manager_assignments where project_id = $1 and manager_recruiter_id = $2::uuid and is_current = true",
      [PRJ_A, REC_PM_A_NEW],
    );
    const { rows: [prjAVer4] } = await setup.query("select version from public.direct_entry_projects where project_id = $1", [PRJ_A]);
    await serviceRpc(
      "direct_entry_unassign_project_manager",
      [ADMIN.auth, ADMIN.app, pmANewAssign.assignment_id, pmANewAssign.version, prjAVer4.version, "Cleanup PM A New", nextKey("clean_pma_new")],
      ["uuid", "uuid", "uuid", "integer", "integer", "text", "text"],
    );
  });

  it("6. 3.3a A -> OFF auto-confirm across privileged_edit, apply_employment_status & change_request + replay, 2-conn concurrency & future-leave guard", async () => {
    const countConfirmedForEntry = async (entryId) => {
      const facts = await serviceRpc(
        "direct_entry_reporting_scoped_facts",
        [ADMIN.auth, ADMIN.app, JSON.stringify({ from: YESTERDAY_VN, to: TODAY_VN })],
        ["uuid", "uuid", "jsonb"],
      );
      return facts.facts.filter((f) => f.entry_id === entryId).length;
    };

    // Path 1: direct_entry_privileged_edit (A1 -> OFF) + idempotent replay
    const w1 = await createWorkerProfile({ displayName: "Đặng AutoConfirm PrivEdit" });
    const a1 = await attachProject({ workerId: w1.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const b1 = await attachProject({ workerId: w1.workerId, projectId: PRJ_B, firstWorkDate: TODAY_VN, recruiterId: REC_PM_B });
    assert.equal(await countConfirmedForEntry(b1.entry_id), 0);

    const idemKeyA1 = nextKey("pe_off_a1");
    await markEntryOff({
      entryId: a1.entry_id,
      leaveReason: "Nghỉ qua privileged_edit",
      reason: "Offboard A1 via privileged_edit",
      idempotencyKey: idemKeyA1,
    });
    const stB1 = await readEntryState(b1.entry_id);
    assert.equal(stB1.intake_confirmation_status, "CONFIRMED");
    assert.ok(stB1.intake_confirmed_at);
    // Replay privileged_edit with same idempotency key -> same confirmation timestamp, strictly +1
    await markEntryOff({
      entryId: a1.entry_id,
      leaveReason: "Nghỉ qua privileged_edit",
      reason: "Offboard A1 via privileged_edit",
      idempotencyKey: idemKeyA1,
    });
    const stB1Replay = await readEntryState(b1.entry_id);
    assert.equal(new Date(stB1Replay.intake_confirmed_at).getTime(), new Date(stB1.intake_confirmed_at).getTime());
    assert.equal(await countConfirmedForEntry(b1.entry_id), 1);

    // Path 2: direct_entry_apply_draft_employment_status (delegates to direct_entry_apply_employment_status)
    //         verifies DRAFT ON -> OFF + idempotent replay + future leave-date 23514 rejection.
    //         (SUBMITTED rows intentionally fail closed on direct_entry_apply_employment_status as change-request/privileged-edit only.)
    const wDraftStatus = await createWorkerProfile({ displayName: "Đặng ApplyDraftStatus" });
    const dStatus = await attachProject({
      actor: PM_A,
      workerId: wDraftStatus.workerId,
      projectId: PRJ_A,
      firstWorkDate: YESTERDAY_VN,
      recruiterId: REC_PM_A,
      submissionState: "DRAFT",
    });
    await expectRpcError(
      "direct_entry_apply_draft_employment_status",
      [PM_A.auth, PM_A.app, dStatus.entry_id, 1, "OFF", TOMORROW_VN, "Tương lai", "Future leave rejected on draft", nextKey("fut_off_draft")],
      ["uuid", "uuid", "uuid", "integer", "text", "date", "text", "text", "text"],
      "23514",
    );
    const idemKeyDraft = nextKey("apply_off_draft");
    const draftOff1 = await serviceRpc(
      "direct_entry_apply_draft_employment_status",
      [PM_A.auth, PM_A.app, dStatus.entry_id, 1, "OFF", TODAY_VN, "Nghỉ qua apply_employment_status", "Draft off", idemKeyDraft],
      ["uuid", "uuid", "uuid", "integer", "text", "date", "text", "text", "text"],
    );
    const draftOff2 = await serviceRpc(
      "direct_entry_apply_draft_employment_status",
      [PM_A.auth, PM_A.app, dStatus.entry_id, 1, "OFF", TODAY_VN, "Nghỉ qua apply_employment_status", "Draft off", idemKeyDraft],
      ["uuid", "uuid", "uuid", "integer", "text", "date", "text", "text", "text"],
    );
    assert.deepEqual(draftOff2, draftOff1);
    assert.equal((await readEntryState(dStatus.entry_id)).latest_status, "OFF");

    // Path 3: direct_entry_create_change_request + direct_entry_approve_change_request (direct_entry_apply_change_item WORK_STATUS -> OFF)
    const w3 = await createWorkerProfile({ displayName: "Đặng AutoConfirm ChangeItem" });
    const a3 = await attachProject({ workerId: w3.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const b3 = await attachProject({ workerId: w3.workerId, projectId: PRJ_B, firstWorkDate: TODAY_VN, recruiterId: REC_PM_B });
    assert.equal(await countConfirmedForEntry(b3.entry_id), 0);

    const cr3 = await serviceRpc(
      "direct_entry_create_change_request",
      [
        PM_A.auth,
        PM_A.app,
        JSON.stringify([
          {
            entry_id: a3.entry_id,
            target_kind: "WORK_STATUS",
            expected_version: 1,
            proposal: { status: "OFF", effective_date: TODAY_VN, leave_reason: "Nghỉ qua change_request" },
          },
        ]),
        "PM A proposes OFF on A3",
        nextKey("cr_off_a3"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    await serviceRpc(
      "direct_entry_approve_change_request",
      [ADMIN.auth, ADMIN.app, cr3.request_id, 1, "Approve OFF CR on A3", nextKey("cr_app_a3")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const stB3 = await readEntryState(b3.entry_id);
    assert.equal(stB3.intake_confirmation_status, "CONFIRMED");
    assert.ok(stB3.intake_confirmed_at);
    assert.equal(await countConfirmedForEntry(b3.entry_id), 1);

    // Path 4 (PR #87 Fix #1): ENTRY_VOID on source A4 must NOT auto-confirm B4!
    // Resolves PM-of-A alert (SOURCE_VOIDED), keeps B4 PENDING (+0), clears transfer_source_entry_id,
    // opens non-blocking SOURCE_ENTRY_VOIDED review hold, and lets Ops confirm only when 0 active ON sources remain.
    const w4 = await createWorkerProfile({ displayName: "Đặng SourceVoid Hold" });
    const a4 = await attachProject({ actor: PM_A, workerId: w4.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const b4 = await attachProject({ workerId: w4.workerId, projectId: PRJ_B, firstWorkDate: TODAY_VN, recruiterId: REC_PM_B });
    assert.equal(await countConfirmedForEntry(b4.entry_id), 0);

    const cr4 = await serviceRpc(
      "direct_entry_create_change_request",
      [
        PM_A.auth,
        PM_A.app,
        JSON.stringify([{ entry_id: a4.entry_id, target_kind: "ENTRY_VOID", expected_version: 1, proposal: {} }]),
        "Void source A4",
        nextKey("cr_void_a4"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    await serviceRpc(
      "direct_entry_approve_change_request",
      [ADMIN.auth, ADMIN.app, cr4.request_id, 1, "Approve void A4", nextKey("cr_void_app_a4")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const stB4 = await readEntryState(b4.entry_id);
    assert.equal(stB4.intake_confirmation_status, "PENDING", "Voiding source A4 must NOT auto-confirm target B4");
    assert.equal(stB4.intake_confirmed_at, null);
    assert.equal(stB4.transfer_source_entry_id, null);
    assert.equal(await countConfirmedForEntry(b4.entry_id), 0);

    const { rows: [notifA4] } = await setup.query(
      `select channel_state, resolution_reason
         from public.worker_identity_transfer_notifications
        where source_entry_id = $1::uuid and target_entry_id = $2::uuid
        limit 1`,
      [a4.entry_id, b4.entry_id],
    );
    assert.equal(notifA4.channel_state, "RESOLVED");
    assert.equal(notifA4.resolution_reason, "SOURCE_VOIDED");

    const { rows: voidHolds } = await setup.query(
      `select hold_id::text, hold_status, hold_reason, source_entry_ids::text[]
         from public.worker_identity_review_holds
        where target_entry_id = $1::uuid`,
      [b4.entry_id],
    );
    assert.equal(voidHolds.length, 1);
    assert.equal(voidHolds[0].hold_status, "OPEN");
    assert.equal(voidHolds[0].hold_reason, "SOURCE_ENTRY_VOIDED");
    assert.deepEqual(voidHolds[0].source_entry_ids, [a4.entry_id]);

    // SOURCE_ENTRY_VOIDED must NOT block Phase 1/2 lookup or intake profile update
    const lookupWhileVoidHold = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [ADMIN.auth, ADMIN.app, w4.cccd],
      ["uuid", "uuid", "text"],
    );
    assert.equal(lookupWhileVoidHold.status, "EXISTING_PROFILE");
    const updWhileVoidHold = await serviceRpc(
      "worker_identity_update_profile_intake",
      [ADMIN.auth, ADMIN.app, w4.workerId, 1, JSON.stringify({ phone: "0903000444" }), nextKey("upd_void_hold")],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
    );
    assert.equal(updWhileVoidHold.version, 2);

    // Since 0 active cross-project ON sources remain, list shows can_confirm_target_now = true and Ops can confirm B4
    const listVoidHold = await serviceRpc("worker_identity_list_review_holds", [ADMIN.app, "OPEN", 50], ["uuid", "text", "integer"]);
    const holdB4Item = listVoidHold.items.find((h) => h.hold_id === voidHolds[0].hold_id);
    assert.ok(holdB4Item);
    assert.equal(holdB4Item.active_cross_project_on_count, 0);
    assert.equal(holdB4Item.can_confirm_target_now, true);
    assert.equal(holdB4Item.source_entries.length, 1);
    assert.equal(holdB4Item.source_entries[0].entry_id, a4.entry_id);
    assert.equal(holdB4Item.source_entries[0].voided, true);

    const confB4 = await serviceRpc(
      "worker_identity_resolve_review_hold",
      [ADMIN.app, voidHolds[0].hold_id, "CONFIRMED_TARGET", "Nguồn A4 đã hủy nhầm, xác nhận B4", true],
      ["uuid", "uuid", "text", "text", "boolean"],
    );
    assert.equal(confB4.hold_status, "RESOLVED");
    assert.equal(confB4.target_entry_confirmed, true);
    assert.equal((await readEntryState(b4.entry_id)).intake_confirmation_status, "CONFIRMED");
    assert.equal(await countConfirmedForEntry(b4.entry_id), 1);

    // Existing leave-date guard: future leave date (tomorrow_vn) is still rejected on privileged_edit & attach_project
    const wFut = await createWorkerProfile({ displayName: "Đặng Chặn Nghỉ Tương Lai" });
    const aFut = await attachProject({ workerId: wFut.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    await expectRpcError(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        aFut.entry_id,
        1,
        JSON.stringify({ employment_status: { status: "OFF", effective_date: TOMORROW_VN, leave_reason: "Tương lai" } }),
        "Future leave via privileged_edit",
        nextKey("fut_off_2"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "23514",
    );
    await expectRpcError(
      "worker_identity_attach_project",
      [
        ADMIN.auth,
        ADMIN.app,
        wFut.workerId,
        JSON.stringify({
          project_id: PRJ_B,
          first_work_date: TODAY_VN,
          recruiter_id: REC_PM_B,
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
          employment_status: "OFF",
          leave_date: TOMORROW_VN,
          leave_reason_text: "Tương lai",
        }),
        nextKey("fut_off_attach"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
      "22023",
      /OFF_REQUIRES_DATE_AND_REASON/,
    );

    // 2-connection concurrency: simultaneous attach_project(B) vs privileged_edit(A -> OFF) -> 0 40P01 deadlocks & strictly 1 confirmation
    const c1 = await connect(port, "wid_p3_conc_1");
    const c2 = await connect(port, "wid_p3_conc_2");
    clients.push(c1, c2);

    for (let round = 0; round < 4; round += 1) {
      const wRace = await createWorkerProfile({ displayName: `Đua Đồng Thời ${round}` });
      const aRace = await attachProject({ workerId: wRace.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });

      const [resAttach, resOff] = await Promise.all([
        tryServiceRpc(
          "worker_identity_attach_project",
          [
            ADMIN.auth,
            ADMIN.app,
            wRace.workerId,
            JSON.stringify({
              project_id: PRJ_B,
              first_work_date: TODAY_VN,
              recruiter_id: REC_PM_B,
              labor_type: "TEMPORARY",
              submission_state: "SUBMITTED",
            }),
            nextKey(`conc_att_${round}`),
          ],
          ["uuid", "uuid", "uuid", "jsonb", "text"],
          c1,
        ),
        tryServiceRpc(
          "direct_entry_privileged_edit",
          [
            ADMIN.auth,
            ADMIN.app,
            aRace.entry_id,
            1,
            JSON.stringify({ employment_status: { status: "OFF", effective_date: YESTERDAY_VN, leave_reason: "Đua nghỉ" } }),
            `Race off ${round}`,
            nextKey(`conc_off_${round}`),
          ],
          ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
          c2,
        ),
      ]);
      assert.notEqual(resAttach.code, "40P01", `Round ${round} attach deadlocked`);
      assert.notEqual(resOff.code, "40P01", `Round ${round} off deadlocked`);
      assert.equal(resAttach.ok, true, `Round ${round} attach failed: ${JSON.stringify(resAttach)}`);
      assert.equal(resOff.ok, true, `Round ${round} off failed: ${JSON.stringify(resOff)}`);

      // Regardless of winner order, once BOTH commit, A is OFF and B is CONFIRMED with strictly +1 credit
      const stBRace = await readEntryState(resAttach.data.entry_id);
      assert.equal(stBRace.intake_confirmation_status, "CONFIRMED");
      assert.equal(await countConfirmedForEntry(resAttach.data.entry_id), 1);
    }
  });

  it("7. 3.3b Cross-month recruitment period + unified 5 reporting paths + Android overview invariants + headcount preservation", async () => {
    const { rows: [dimKeys] } = await setup.query(
      `select public.direct_entry_reporting_dim_key('Dự Án Báo Cáo B') as prj_key,
              public.direct_entry_reporting_dim_key('Recruiter RPT B') as rec_key`,
    );
    const rptProjectKey = dimKeys.prj_key;
    const rptRecruiterKey = dimKeys.rec_key;

    // Historical normal episodes in previous month (intake_confirmed_at = NULL, CONFIRMED)
    const wHistHrp = await createWorkerProfile({ displayName: "Lịch Sử Tháng Trước HRP" });
    const epHistHrp = await attachProject({
      workerId: wHistHrp.workerId,
      projectId: PRJ_RPT_B,
      firstWorkDate: PREV_MONTH_HIST_DATE,
      recruiterId: REC_RPT_B,
    });
    const wHistVnd = await createWorkerProfile({ displayName: "Lịch Sử Tháng Trước Vendor" });
    const epHistVnd = await attachProject({
      workerId: wHistVnd.workerId,
      projectId: PRJ_RPT_B,
      firstWorkDate: PREV_MONTH_HIST_DATE,
      recruiterId: REC_RPT_VND,
    });
    assert.equal((await readEntryState(epHistHrp.entry_id)).intake_confirmed_at, null);
    assert.equal((await readEntryState(epHistVnd.entry_id)).intake_confirmed_at, null);

    // Transfer pairs starting in previous month (PREV_MONTH_TRANSFER_DATE) while A is ON
    const wTrHrp = await createWorkerProfile({ displayName: "Chuyển Tháng Trước HRP" });
    const aHrp = await attachProject({
      workerId: wTrHrp.workerId,
      projectId: PRJ_RPT_A,
      firstWorkDate: PREV_MONTH_A_START,
      recruiterId: REC_RPT_A,
    });
    const bHrp = await attachProject({
      workerId: wTrHrp.workerId,
      projectId: PRJ_RPT_B,
      firstWorkDate: PREV_MONTH_TRANSFER_DATE,
      recruiterId: REC_RPT_B,
    });
    assert.equal(bHrp.intake_confirmation_status, "PENDING");

    const wTrVnd = await createWorkerProfile({ displayName: "Chuyển Tháng Trước Vendor" });
    const aVnd = await attachProject({
      workerId: wTrVnd.workerId,
      projectId: PRJ_RPT_A,
      firstWorkDate: PREV_MONTH_A_START,
      recruiterId: REC_RPT_A,
    });
    const bVnd = await attachProject({
      workerId: wTrVnd.workerId,
      projectId: PRJ_RPT_B,
      firstWorkDate: PREV_MONTH_TRANSFER_DATE,
      recruiterId: REC_RPT_VND,
    });
    assert.equal(bVnd.intake_confirmation_status, "PENDING");

    const queryFivePaths = async (fromDate, toDate) => {
      const facts = await serviceRpc(
        "direct_entry_reporting_scoped_facts",
        [ADMIN.auth, ADMIN.app, JSON.stringify({ from: fromDate, to: toDate, project: rptProjectKey })],
        ["uuid", "uuid", "jsonb"],
      );
      const options = await serviceRpc("direct_entry_reporting_scoped_options", [ADMIN.auth, ADMIN.app], ["uuid", "uuid"]);
      const drill = await serviceRpc(
        "direct_entry_reporting_team_drill_down",
        [ADMIN.auth, ADMIN.app, teamBucketKey(TEAM_RPT_CODE), JSON.stringify({ from: fromDate, to: toDate }), null, 50],
        ["uuid", "uuid", "text", "jsonb", "text", "integer"],
      );
      const ovAll = await serviceRpc(
        "direct_entry_reporting_overview",
        [ADMIN.auth, ADMIN.app, fromDate, toDate, "all"],
        ["uuid", "uuid", "date", "date", "text"],
      );
      const ovVnd = await serviceRpc(
        "direct_entry_reporting_overview",
        [ADMIN.auth, ADMIN.app, fromDate, toDate, "vendor"],
        ["uuid", "uuid", "date", "date", "text"],
      );
      const partnerSum = await serviceRpc(
        "partner_vendor_recruitment_summary",
        [PARTNER_RPT.auth, PARTNER_RPT.app, fromDate, toDate, PRJ_RPT_B, "month"],
        ["uuid", "uuid", "date", "date", "text", "text"],
      );
      const wfPrev = await serviceRpc(
        "direct_entry_workforce_reporting_scoped",
        [ADMIN.auth, ADMIN.app, JSON.stringify({ from: fromDate, to: toDate, project: rptProjectKey, mode: "full" })],
        ["uuid", "uuid", "jsonb"],
      );
      return { facts, options, drill, ovAll, ovVnd, partnerSum, wfPrev };
    };

    // --- PHASE A: While B_HRP & B_VND are ON + PENDING ---
    const beforePrev = await queryFivePaths(PREV_MONTH_START, PREV_MONTH_END);
    const beforeCur = await queryFivePaths(CUR_MONTH_START, CUR_MONTH_END);

    // 1. scoped_facts: only historical normal episodes (+1 HRP, +1 Vendor); PENDING B = +0
    assert.deepEqual(
      beforePrev.facts.facts.map((f) => f.entry_id).sort(),
      [epHistHrp.entry_id, epHistVnd.entry_id].sort(),
    );
    assert.equal(beforeCur.facts.facts.length, 0);

    // 2. scoped_options: REC_RPT_B = 1 (only H_HRP), PRJ_RPT_B = 2 (H_HRP + H_VND), PENDING B = +0
    const optRecBefore = beforePrev.options.dimensions.find((d) => d.dimension === "recruiter" && d.key === rptRecruiterKey);
    const optPrjBefore = beforePrev.options.dimensions.find((d) => d.dimension === "project" && d.key === rptProjectKey);
    assert.equal(optRecBefore?.recruited_count, 1);
    assert.equal(optPrjBefore?.recruited_count, 2);

    // 3. team_drill_down (TEAM_RPT): prev month = 1 (H_HRP), cur month = 0
    assert.equal(beforePrev.drill.total, 1);
    assert.equal(beforeCur.drill.total, 0);

    // 4. reporting_overview: Android arithmetic invariants hold; vendor hired prev=1, cur=0; headcount STILL includes PENDING B!
    assertAndroidOverviewInvariants(beforePrev.ovAll, "before_prev_all");
    assertAndroidOverviewInvariants(beforeCur.ovAll, "before_cur_all");
    assertAndroidOverviewInvariants(beforePrev.ovVnd, "before_prev_vnd");
    assertAndroidOverviewInvariants(beforeCur.ovVnd, "before_cur_vnd");

    assert.equal(beforePrev.ovVnd.kpi.hired_in_period_count, 1, "Vendor hired prev month counts H_VND only (B_VND is PENDING = +0)");
    assert.equal(beforePrev.ovVnd.hiring_pace.total_hired, 1);
    assert.equal(beforePrev.ovVnd.kpi.working_count, 2, "Headcount working_count MUST still include ON + PENDING B_VND");
    assert.equal(beforePrev.ovVnd.kpi.eligible_episode_total, 2, "Headcount eligible_episode_total MUST include ON + PENDING B_VND");
    assert.equal(beforeCur.ovVnd.kpi.hired_in_period_count, 0);

    // direct_entry_workforce_reporting_scoped on PRJ_RPT_B includes ALL 4 working episodes (2 historical + 2 ON+PENDING)
    assert.equal(beforePrev.wfPrev.snapshot.on_count, 4);
    assert.equal(beforePrev.wfPrev.snapshot.eligible_episode_total, 4);

    // 5. partner_vendor_recruitment_summary: prev month = 1 (H_VND only), cur month = 0
    assert.equal(beforePrev.partnerSum.total_workers, 1);
    assert.equal(beforeCur.partnerSum.total_workers, 0);

    // --- PHASE B: Mark A_HRP and A_VND OFF today (current VN month, leave_date = PREV_MONTH_TRANSFER_DATE <= B.first_work_date) ---
    await markEntryOff({ entryId: aHrp.entry_id, effectiveDate: PREV_MONTH_TRANSFER_DATE, leaveReason: "Nghỉ A HRP", reason: "Off A HRP" });
    await markEntryOff({ entryId: aVnd.entry_id, effectiveDate: PREV_MONTH_TRANSFER_DATE, leaveReason: "Nghỉ A Vendor", reason: "Off A Vendor" });

    const stBHrp = await readEntryState(bHrp.entry_id);
    const stBVnd = await readEntryState(bVnd.entry_id);
    assert.equal(stBHrp.intake_confirmation_status, "CONFIRMED");
    assert.equal(stBVnd.intake_confirmation_status, "CONFIRMED");
    assert.ok(stBHrp.intake_confirmed_at);
    assert.ok(stBVnd.intake_confirmed_at);

    const afterPrev = await queryFivePaths(PREV_MONTH_START, PREV_MONTH_END);
    const afterCur = await queryFivePaths(CUR_MONTH_START, CUR_MONTH_END);

    // Previous month stays strictly historical normal (+1 each); B = +0 in previous month!
    assert.deepEqual(
      afterPrev.facts.facts.map((f) => f.entry_id).sort(),
      [epHistHrp.entry_id, epHistVnd.entry_id].sort(),
    );
    assert.equal(afterPrev.drill.total, 1);
    assert.equal(afterPrev.ovVnd.kpi.hired_in_period_count, 1);
    assert.equal(afterPrev.partnerSum.total_workers, 1);

    // Current month (effective recruitment date = intake_confirmed_at in VN tz = TODAY_VN): B = +1 across ALL 5 paths!
    assert.deepEqual(
      afterCur.facts.facts.map((f) => f.entry_id).sort(),
      [bHrp.entry_id, bVnd.entry_id].sort(),
    );
    for (const row of afterCur.facts.facts) {
      assert.equal(row.business_date, TODAY_VN, "scoped_facts business_date must use VN date of intake_confirmed_at");
    }

    const optRecAfter = afterCur.options.dimensions.find((d) => d.dimension === "recruiter" && d.key === rptRecruiterKey);
    const optPrjAfter = afterCur.options.dimensions.find((d) => d.dimension === "project" && d.key === rptProjectKey);
    assert.equal(optRecAfter?.recruited_count, 2);
    assert.equal(optPrjAfter?.recruited_count, 4);

    assert.equal(afterCur.drill.total, 1);
    assert.equal(afterCur.drill.rows[0].business_date, TODAY_VN);
    assert.equal(afterCur.drill.rows[0].first_work_date, PREV_MONTH_TRANSFER_DATE);

    assertAndroidOverviewInvariants(afterPrev.ovAll, "after_prev_all");
    assertAndroidOverviewInvariants(afterCur.ovAll, "after_cur_all");
    assertAndroidOverviewInvariants(afterPrev.ovVnd, "after_prev_vnd");
    assertAndroidOverviewInvariants(afterCur.ovVnd, "after_cur_vnd");

    assert.equal(afterCur.ovVnd.kpi.hired_in_period_count, 1, "reporting_overview vendor current month = +1 for confirmed B_VND");
    assert.equal(afterCur.ovVnd.hiring_pace.total_hired, 1);
    const prjBreakCur = afterCur.ovAll.breakdowns.by_project.find((p) => p.project_id === PRJ_RPT_B);
    assert.equal(prjBreakCur?.count, 2, "reporting_overview by_project for PRJ_RPT_B current month = +2 (B_HRP + B_VND)");

    assert.equal(afterCur.partnerSum.total_workers, 1, "partner_vendor_recruitment_summary current month = +1 for confirmed B_VND");
    assert.equal(afterCur.partnerSum.by_project[0].project_id, PRJ_RPT_B);
    assert.equal(afterCur.partnerSum.by_project[0].total_workers, 1);
  });

  it("8. 3.3c Edge cases: B voided/never-submitted (+0, TARGET_VOIDED) & B worked-then-OFF before A leaves (+1 staying OFF)", async () => {
    const isCountedInFacts = async (entryId) => {
      const facts = await serviceRpc(
        "direct_entry_reporting_scoped_facts",
        [ADMIN.auth, ADMIN.app, JSON.stringify({ from: YESTERDAY_VN, to: TODAY_VN })],
        ["uuid", "uuid", "jsonb"],
      );
      return facts.facts.some((f) => f.entry_id === entryId);
    };

    // Subcase 1a: B voided BEFORE A goes OFF -> PM notification resolves TARGET_VOIDED, then A goes OFF -> B stays +0
    const wVoid = await createWorkerProfile({ displayName: "Bùi Hủy Hồ Sơ B" });
    const aVoid = await attachProject({ workerId: wVoid.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const bVoid = await attachProject({ actor: PM_B, workerId: wVoid.workerId, projectId: PRJ_B, firstWorkDate: TODAY_VN, recruiterId: REC_PM_B });
    assert.equal(bVoid.intake_confirmation_status, "PENDING");

    const voidCr = await serviceRpc(
      "direct_entry_create_change_request",
      [
        PM_B.auth,
        PM_B.app,
        JSON.stringify([{ entry_id: bVoid.entry_id, target_kind: "ENTRY_VOID", expected_version: 1, proposal: {} }]),
        "Void mistaken transfer B",
        nextKey("void_b_cr"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    await serviceRpc(
      "direct_entry_approve_change_request",
      [ADMIN.auth, ADMIN.app, voidCr.request_id, 1, "Approve void B", nextKey("void_b_app")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );

    const { rows: [voidNotif] } = await setup.query(
      "select channel_state, resolved_at, resolution_reason from public.worker_identity_transfer_notifications where target_entry_id = $1::uuid",
      [bVoid.entry_id],
    );
    assert.equal(voidNotif.channel_state, "RESOLVED");
    assert.ok(voidNotif.resolved_at);
    assert.equal(voidNotif.resolution_reason, "TARGET_VOIDED");

    await markEntryOff({ entryId: aVoid.entry_id, leaveReason: "A nghỉ sau khi hủy B", reason: "Off A after void B" });
    const stBVoid = await readEntryState(bVoid.entry_id);
    assert.ok(stBVoid.voided_at);
    assert.equal(stBVoid.intake_confirmation_status, "PENDING");
    assert.equal(await isCountedInFacts(bVoid.entry_id), false, "Voided B must count +0 even after A goes OFF");

    // Subcase 1b: DRAFT B (never submitted / never ON in reporting) stays +0 and emits 0 notifications
    const wDraft = await createWorkerProfile({ displayName: "Bùi Nháp Chưa Nộp" });
    await attachProject({ workerId: wDraft.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const bDraft = await attachProject({
      workerId: wDraft.workerId,
      projectId: PRJ_B,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_B,
      submissionState: "DRAFT",
    });
    assert.equal(await isCountedInFacts(bDraft.entry_id), false);
    const { rows: [draftNotifs] } = await setup.query(
      "select count(*)::int as cnt from public.worker_identity_transfer_notifications where target_entry_id = $1::uuid",
      [bDraft.entry_id],
    );
    assert.equal(draftNotifs.cnt, 0);

    // Subcase 2: B worked (ON + PENDING), then B transitions to OFF BEFORE A transitions to OFF
    const wOffFirst = await createWorkerProfile({ displayName: "Đỗ Nghỉ B Trước A" });
    const aOffFirst = await attachProject({
      workerId: wOffFirst.workerId,
      projectId: PRJ_A,
      firstWorkDate: YESTERDAY_VN,
      recruiterId: REC_PM_A,
    });
    const bOffFirst = await attachProject({
      workerId: wOffFirst.workerId,
      projectId: PRJ_B,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_B,
    });
    assert.equal(bOffFirst.intake_confirmation_status, "PENDING");

    // Offboarding B while PENDING is strictly blocked (PT409 INTAKE_PENDING_CANNOT_OFFBOARD); once A leaves, B auto-confirms and can then be marked OFF (+1)
    await expectRpcError(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        bOffFirst.entry_id,
        1,
        JSON.stringify({
          employment_status: {
            status: "OFF",
            effective_date: TODAY_VN,
            leave_reason: "Nghỉ sớm tại B",
          },
        }),
        "B off before A blocked",
        nextKey("b_pend_off_blk"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "PT409",
      /INTAKE_PENDING_CANNOT_OFFBOARD/,
    );
    const stBMid = await readEntryState(bOffFirst.entry_id);
    assert.equal(stBMid.latest_status, "ON");
    assert.equal(stBMid.intake_confirmation_status, "PENDING");
    assert.equal(stBMid.intake_confirmed_at, null);
    assert.equal(await isCountedInFacts(bOffFirst.entry_id), false, "PENDING B must remain +0 while A is still ON");

    // Now A transitions to OFF -> B becomes CONFIRMED (+1), and B can subsequently be marked OFF
    await markEntryOff({ entryId: aOffFirst.entry_id, leaveReason: "PM A xác nhận nghỉ", reason: "A off after B" });
    const stBConfirmed = await readEntryState(bOffFirst.entry_id);
    assert.equal(stBConfirmed.intake_confirmation_status, "CONFIRMED");
    assert.ok(stBConfirmed.intake_confirmed_at);
    assert.equal(stBConfirmed.latest_status, "ON");
    await markEntryOff({ entryId: bOffFirst.entry_id, leaveReason: "Nghỉ tại B sau khi xác nhận", reason: "B off after confirm" });
    const stBFinal = await readEntryState(bOffFirst.entry_id);
    assert.equal(stBFinal.intake_confirmation_status, "CONFIRMED");
    assert.equal(stBFinal.latest_status, "OFF");
    assert.equal(await isCountedInFacts(bOffFirst.entry_id), true, "Confirmed B must keep +1 after transitioning to OFF");
  });

  it("9. 3.4 ACL & Security isolation on all 6 new worker_identity_* RPCs, notifications table & internal/trigger helpers", async () => {
    const newRpcs = [
      "public.worker_identity_get_worker_directory_by_entry(uuid, text, uuid, text, date)",
      "public.worker_identity_activate_due_transfers(date)",
      "public.worker_identity_claim_notification_deliveries(integer, text)",
      "public.worker_identity_complete_notification_delivery(uuid, boolean, text, text, boolean)",
      "public.worker_identity_list_transfer_notifications(uuid, boolean, integer)",
      "public.worker_identity_mark_transfer_notification_read(uuid, uuid)",
      "public.worker_identity_assign_review_hold_source(uuid, uuid, uuid, text)",
    ];

    for (const sig of newRpcs) {
      const { rows: [fn] } = await setup.query(
        `select p.prosecdef,
                p.proconfig,
                pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
           from pg_catalog.pg_proc p
          where p.oid = $1::pg_catalog.regprocedure`,
        [sig],
      );
      assert.ok(fn, `RPC missing: ${sig}`);
      assert.equal(fn.prosecdef, true, `${sig} must be SECURITY DEFINER`);
      assert.ok(fn.proconfig?.includes("search_path=pg_catalog, public"), `${sig} must pin search_path`);
      assert.equal(fn.pub_exec, false, `${sig}: 0 PUBLIC EXECUTE`);
      assert.equal(fn.anon_exec, false, `${sig}: 0 anon EXECUTE`);
      assert.equal(fn.auth_exec, false, `${sig}: 0 authenticated EXECUTE`);
      assert.equal(fn.svc_exec, true, `${sig}: service_role EXECUTE required`);
    }

    // Direct runtime call attempts by anon & authenticated must fail with 42501
    for (const role of ["anon", "authenticated"]) {
      for (const [fn, args, casts] of [
        ["worker_identity_activate_due_transfers", [TODAY_VN], ["date"]],
        ["worker_identity_claim_notification_deliveries", [10, "bad"], ["integer", "text"]],
        ["worker_identity_list_transfer_notifications", [PM_A.app, false, 10], ["uuid", "boolean", "integer"]],
        ["worker_identity_get_worker_directory_by_entry", [PM_A.app, "managed", nextUuid(), PRJ_A, null], ["uuid", "text", "uuid", "text", "date"]],
        ["worker_identity_assign_review_hold_source", [ADMIN.app, nextUuid(), nextUuid(), null], ["uuid", "uuid", "uuid", "text"]],
      ]) {
        await assert.rejects(
          () => roleRpcOn(setup, role, fn, args, casts),
          (err) => err?.code === "42501",
          `${role} must be denied EXECUTE on ${fn}`,
        );
      }
    }

    // worker_identity_transfer_notifications: FORCE RLS, 0 policies, 0 direct privileges for public/anon/authenticated/service_role
    const { rows: [tbl] } = await setup.query(
      `select c.relrowsecurity,
              c.relforcerowsecurity,
              (select count(*)::int from pg_catalog.pg_policy pol where pol.polrelid = c.oid) as policy_count,
              pg_catalog.has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as pub_priv,
              pg_catalog.has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as anon_priv,
              pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as auth_priv,
              pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as svc_priv
         from pg_catalog.pg_class c
        where c.oid = 'public.worker_identity_transfer_notifications'::pg_catalog.regclass`,
    );
    assert.deepEqual(tbl, {
      relrowsecurity: true,
      relforcerowsecurity: true,
      policy_count: 0,
      pub_priv: false,
      anon_priv: false,
      auth_priv: false,
      svc_priv: false,
    });

    // All worker_identity__internal_* and worker_identity__trg_* functions: 0 EXECUTE for public/anon/authenticated/service_role
    const { rows: internalAndTrgFns } = await setup.query(
      `select p.oid::pg_catalog.regprocedure::text as sig,
              pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
              pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
              pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
              pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
         from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and (
            p.proname like 'worker\\_identity\\_\\_internal\\_%' escape '\\'
            or p.proname like 'worker\\_identity\\_\\_trg\\_%' escape '\\'
          )
        order by 1`,
    );
    for (const requiredHelper of [
      "worker_identity__internal_lock_worker_transfer_scope",
      "worker_identity__internal_auto_link_worker_account_entry",
      "worker_identity__internal_sync_transfer_notifications",
      "worker_identity__internal_evaluate_transfer_on_start",
      "worker_identity__internal_reconcile_source_off",
      "worker_identity__internal_handle_source_voided",
      "worker_identity__internal_count_active_cross_project_on",
      "worker_identity__internal_would_create_transfer_cycle",
      "worker_identity__trg_status_event_transfer",
      "worker_identity__trg_direct_entry_transfer",
      "worker_identity__trg_submission_transfer",
      "worker_identity__trg_pm_assignment_transfer_notify",
    ]) {
      assert.ok(
        internalAndTrgFns.some((f) => f.sig.includes(requiredHelper)),
        `Expected ${requiredHelper} in internal/trigger ACL check`,
      );
    }
    for (const fn of internalAndTrgFns) {
      assert.equal(fn.pub_exec, false, `${fn.sig}: 0 PUBLIC EXECUTE`);
      assert.equal(fn.anon_exec, false, `${fn.sig}: 0 anon EXECUTE`);
      assert.equal(fn.auth_exec, false, `${fn.sig}: 0 authenticated EXECUTE`);
      assert.equal(fn.svc_exec, false, `${fn.sig}: 0 service_role EXECUTE`);
    }
  });

  it("10. P1 #2 regressions: 2-row cross-project batch submit & same-day dual future activation produce 0 PENDING<->PENDING cycles, AMBIGUOUS_MULTI_SOURCE_TRANSFER holds & 0 PM alerts", async () => {
    // 10(a) 2-row cross-project batch submit (same worker, PRJ_A & PRJ_B in same direct_entry_create_full_profile_batch_v2 submission)
    const batchCccd = nextCccd();
    const makeBatchRow = (projectId, recruiterId) => ({
      project_id: projectId,
      first_work_date: TODAY_VN,
      recruiter_id: recruiterId,
      provider_type: "hrp",
      labor_type: "TEMPORARY",
      display_name: "Nguyễn Nộp Cùng Lô Hai Dự Án",
      worker_details: {
        gender: { state: "provided", value: "MALE" },
        date_of_birth: { state: "provided", value: "1995-07-10" },
        national_id: { state: "provided", value: batchCccd },
        national_id_issued_at: { state: "omitted" },
        national_id_issued_place: { state: "provided", value: "Bộ Công An" },
        address: { state: "provided", value: "Hà Nội" },
        phone: { state: "provided", value: "0903999001" },
      },
      general_note: { state: "omitted" },
      payment: null,
      employment: { initial_status: "ON" },
    });

    const batchDraft = await serviceRpc(
      "direct_entry_create_full_profile_batch_v2",
      [
        ADMIN.auth,
        ADMIN.app,
        "worker-profile/1.2",
        JSON.stringify([makeBatchRow(PRJ_A, REC_PM_A), makeBatchRow(PRJ_B, REC_PM_B)]),
        nextUuid(),
      ],
      ["uuid", "uuid", "text", "jsonb", "text"],
    );
    assert.equal(batchDraft.entry_ids.length, 2);

    const subRes = await serviceRpc(
      "direct_entry_transition_submission",
      [ADMIN.auth, ADMIN.app, batchDraft.submission_id, batchDraft.version, "SUBMITTED", nextKey("p10_batch_sub")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(subRes.state, "SUBMITTED");

    const [batchE1, batchE2] = batchDraft.entry_ids;
    const stBatch1 = await readEntryState(batchE1);
    const stBatch2 = await readEntryState(batchE2);
    assert.ok(stBatch1.worker_id);
    assert.equal(stBatch1.worker_id, stBatch2.worker_id);
    assert.equal(stBatch1.intake_confirmation_status, "PENDING");
    assert.equal(stBatch2.intake_confirmation_status, "PENDING");
    assert.equal(stBatch1.transfer_source_entry_id, null, "Batch entry 1 must not form a PENDING<->PENDING cycle");
    assert.equal(stBatch2.transfer_source_entry_id, null, "Batch entry 2 must not form a PENDING<->PENDING cycle");

    const { rows: batchHolds } = await setup.query(
      `select hold_status, hold_reason, worker_id::text, target_entry_id::text
         from public.worker_identity_review_holds
        where target_entry_id = any($1::uuid[])
        order by target_entry_id asc`,
      [[batchE1, batchE2]],
    );
    assert.equal(batchHolds.length, 2, "Both same-submission cross-project entries must record AMBIGUOUS_MULTI_SOURCE_TRANSFER holds");
    for (const h of batchHolds) {
      assert.equal(h.hold_status, "OPEN");
      assert.equal(h.hold_reason, "AMBIGUOUS_MULTI_SOURCE_TRANSFER");
      assert.equal(h.worker_id, stBatch1.worker_id);
    }

    const { rows: [batchNotifs] } = await setup.query(
      `select count(*)::int as cnt
         from public.worker_identity_transfer_notifications
        where source_entry_id = any($1::uuid[])
           or target_entry_id = any($1::uuid[])`,
      [[batchE1, batchE2]],
    );
    assert.equal(batchNotifs.cnt, 0, "0 PM notifications may be sent for 2-row cross-project batch submit");

    // 10(b) Same-day dual future activation (same worker, PRJ_A & PRJ_B both starting on today_vn + 3)
    const wDualFut = await createWorkerProfile({ displayName: "Trần Kích Hoạt Kép Tương Lai" });
    const futA = await attachProject({
      workerId: wDualFut.workerId,
      projectId: PRJ_A,
      firstWorkDate: FUTURE_3D_VN,
      recruiterId: REC_PM_A,
    });
    const futB = await attachProject({
      workerId: wDualFut.workerId,
      projectId: PRJ_B,
      firstWorkDate: FUTURE_3D_VN,
      recruiterId: REC_PM_B,
    });
    assert.equal((await readEntryState(futA.entry_id)).transfer_activation_pending, true);
    assert.equal((await readEntryState(futB.entry_id)).transfer_activation_pending, true);

    const dualAct = await serviceRpc("worker_identity_activate_due_transfers", [FUTURE_3D_VN], ["date"]);
    assert.equal(dualAct.ok, true);
    assert.equal(dualAct.processed_count, 2);
    assert.equal(dualAct.pending_transfer_count, 0);
    assert.equal(dualAct.ambiguous_hold_count, 2);
    assert.equal(dualAct.notifications_enqueued_count, 0);

    const stFutA = await readEntryState(futA.entry_id);
    const stFutB = await readEntryState(futB.entry_id);
    assert.equal(stFutA.transfer_activation_pending, false);
    assert.equal(stFutB.transfer_activation_pending, false);
    assert.equal(stFutA.intake_confirmation_status, "PENDING");
    assert.equal(stFutB.intake_confirmation_status, "PENDING");
    assert.equal(stFutA.transfer_source_entry_id, null, "Dual future entry A must not form a PENDING<->PENDING cycle");
    assert.equal(stFutB.transfer_source_entry_id, null, "Dual future entry B must not form a PENDING<->PENDING cycle");

    const { rows: futHolds } = await setup.query(
      `select hold_status, hold_reason, worker_id::text, target_entry_id::text
         from public.worker_identity_review_holds
        where target_entry_id = any($1::uuid[])
        order by target_entry_id asc`,
      [[futA.entry_id, futB.entry_id]],
    );
    assert.equal(futHolds.length, 2, "Both same-day future episodes must record AMBIGUOUS_MULTI_SOURCE_TRANSFER holds");
    for (const h of futHolds) {
      assert.equal(h.hold_status, "OPEN");
      assert.equal(h.hold_reason, "AMBIGUOUS_MULTI_SOURCE_TRANSFER");
      assert.equal(h.worker_id, wDualFut.workerId);
    }

    const { rows: [futNotifs] } = await setup.query(
      `select count(*)::int as cnt
         from public.worker_identity_transfer_notifications
        where source_entry_id = any($1::uuid[])
           or target_entry_id = any($1::uuid[])`,
      [[futA.entry_id, futB.entry_id]],
    );
    assert.equal(futNotifs.cnt, 0, "0 PM notifications may be sent for same-day dual future activation");
  });

  it("11. PR #87 Review Fixes (#1 multi-source/KEPT_PENDING/SOURCE_ENTRY_VOIDED, #2 REVOKED auto-link guard, #3 zero-CCCD GET search & viewer/recruiter profile search)", async () => {
    // --- Fix #1a: A/B/C multi-source hold: KEPT_PENDING keeps OPEN, CONFIRMED_TARGET blocked while ON, ASSIGN_SOURCE -> PM notify -> A OFF auto-confirms ---
    const wAbc = await createWorkerProfile({ displayName: "Phạm T0 MultiSource Assign" });
    const epA = await attachProject({ workerId: wAbc.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const epB = await attachProject({ workerId: wAbc.workerId, projectId: PRJ_B, firstWorkDate: TODAY_VN, recruiterId: REC_PM_B });
    const epC = await attachProject({ workerId: wAbc.workerId, projectId: PRJ_C, firstWorkDate: TODAY_VN, recruiterId: REC_PM_C });
    assert.ok(epC.reconciliation_hold_id);

    const openList1 = await serviceRpc("worker_identity_list_review_holds", [ADMIN.app, "OPEN", 50], ["uuid", "text", "integer"]);
    const holdAbc = openList1.items.find((h) => h.hold_id === epC.reconciliation_hold_id);
    assert.ok(holdAbc);
    assert.equal(holdAbc.active_cross_project_on_count, 2);
    assert.equal(holdAbc.can_confirm_target_now, false);
    assert.equal(holdAbc.source_entries.length, 2);
    assert.ok(holdAbc.source_entries.some((s) => s.entry_id === epB.entry_id && s.latest_status === "ON"));
    assert.ok(holdAbc.source_entries.every((s) => s.latest_status === "ON" && s.voided === false));

    // CONFIRMED_TARGET while A & B still ON -> PT409 REVIEW_HOLD_SOURCE_STILL_ACTIVE (hold stays OPEN)
    await expectRpcError(
      "worker_identity_resolve_review_hold",
      [ADMIN.app, holdAbc.hold_id, "CONFIRMED_TARGET", "Cố xác nhận khi nguồn đang ON", true],
      ["uuid", "uuid", "text", "text", "boolean"],
      "PT409",
      /REVIEW_HOLD_SOURCE_STILL_ACTIVE/,
    );

    // DISMISSED / RESOLVED while target C is active unlinked PENDING -> PT409 REVIEW_HOLD_TRANSFER_UNRESOLVED
    for (const badRes of ["DISMISSED", "RESOLVED"]) {
      await expectRpcError(
        "worker_identity_resolve_review_hold",
        [ADMIN.app, holdAbc.hold_id, badRes, "Thử đóng nhầm", false],
        ["uuid", "uuid", "text", "text", "boolean"],
        "PT409",
        /REVIEW_HOLD_TRANSFER_UNRESOLVED/,
      );
    }

    // KEPT_PENDING keeps hold_status = 'OPEN' and updates resolution_note
    const kept = await serviceRpc(
      "worker_identity_resolve_review_hold",
      [ADMIN.app, holdAbc.hold_id, "KEPT_PENDING", "Đang gọi PM đối chiếu", false],
      ["uuid", "uuid", "text", "text", "boolean"],
    );
    assert.equal(kept.hold_status, "OPEN");
    assert.equal(kept.resolved_by_user_id, null);
    assert.equal(kept.resolved_at, null);
    assert.equal(kept.target_entry_confirmed, false);
    assert.equal(kept.resolution_note, "[KEPT_PENDING] Đang gọi PM đối chiếu");

    const openAfterKeep = await serviceRpc("worker_identity_list_review_holds", [ADMIN.app, "OPEN", 50], ["uuid", "text", "integer"]);
    const stillOpen = openAfterKeep.items.find((h) => h.hold_id === holdAbc.hold_id);
    assert.ok(stillOpen, "KEPT_PENDING hold MUST remain visible in OPEN queue");
    assert.equal(stillOpen.resolution_note, "[KEPT_PENDING] Đang gọi PM đối chiếu");

    // Invalid source on assign_review_hold_source -> 22023 REVIEW_HOLD_SOURCE_INVALID
    await expectRpcError(
      "worker_identity_assign_review_hold_source",
      [ADMIN.app, holdAbc.hold_id, epC.entry_id, "Trùng target"],
      ["uuid", "uuid", "uuid", "text"],
      "22023",
      /REVIEW_HOLD_SOURCE_INVALID/,
    );

    // Assign still-ON source A -> links C->A, keeps C PENDING (+0), notifies PM_A, and KEEPS hold OPEN until A actually goes OFF!
    const assignedOn = await serviceRpc(
      "worker_identity_assign_review_hold_source",
      [ADMIN.app, holdAbc.hold_id, epA.entry_id, "Xác định chuyển từ Dự án A"],
      ["uuid", "uuid", "uuid", "text"],
    );
    assert.equal(assignedOn.hold_status, "OPEN");
    assert.equal(assignedOn.resolution, "ASSIGN_SOURCE");
    assert.equal(assignedOn.assigned_source_entry_id, epA.entry_id);
    assert.equal(assignedOn.source_current_status, "ON");
    assert.equal(assignedOn.target_entry_confirmed, false);
    assert.equal(assignedOn.target_intake_confirmation_status, "PENDING");
    assert.equal(assignedOn.target_intake_confirmed_at, null);
    assert.ok(assignedOn.notifications_enqueued_count >= 1);

    // Re-reminding PM_A while still OPEN resets read_at = null and keeps hold OPEN
    await setup.query(
      `update public.worker_identity_transfer_notifications
          set read_at = now()
        where source_entry_id = $1::uuid and target_entry_id = $2::uuid and resolved_at is null`,
      [epA.entry_id, epC.entry_id],
    );
    const reReminded = await serviceRpc(
      "worker_identity_assign_review_hold_source",
      [ADMIN.app, holdAbc.hold_id, epA.entry_id, "Nhắc lại PM A"],
      ["uuid", "uuid", "uuid", "text"],
    );
    assert.equal(reReminded.hold_status, "OPEN");
    assert.ok(reReminded.notifications_enqueued_count >= 1);
    const { rows: [unreadAfterRemind] } = await setup.query(
      `select count(*)::int as cnt
         from public.worker_identity_transfer_notifications
        where source_entry_id = $1::uuid and target_entry_id = $2::uuid and resolved_at is null and read_at is null`,
      [epA.entry_id, epC.entry_id],
    );
    assert.ok(unreadAfterRemind.cnt >= 1, "Re-reminding PM_A must re-light unread notification");

    const stCMid = await readEntryState(epC.entry_id);
    assert.equal(stCMid.transfer_source_entry_id, epA.entry_id);
    assert.equal(stCMid.intake_confirmation_status, "PENDING");
    assert.equal(stCMid.intake_confirmed_at, null);

    // PM_A marks A -> OFF -> C auto-confirms (+1) AND hold auto-closes to RESOLVED!
    await markEntryOff({ actor: PM_A, entryId: epA.entry_id, leaveReason: "Nghỉ sau khi gán nguồn A" });
    const stCFinal = await readEntryState(epC.entry_id);
    assert.equal(stCFinal.intake_confirmation_status, "CONFIRMED");
    assert.ok(stCFinal.intake_confirmed_at);
    const { rows: [holdAbcFinal] } = await setup.query(
      `select hold_status from public.worker_identity_review_holds where hold_id = $1::uuid`,
      [holdAbc.hold_id],
    );
    assert.equal(holdAbcFinal.hold_status, "RESOLVED", "Hold must auto-close to RESOLVED once assigned source goes OFF and target confirms");

    // --- Fix #1b: ASSIGN_SOURCE when chosen source is ALREADY OFF -> immediate confirmation (+1), 0 PM notifications ---
    const wOffSrc = await createWorkerProfile({ displayName: "Phạm T0 Assign AlreadyOff" });
    const sA = await attachProject({ workerId: wOffSrc.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const sB = await attachProject({ workerId: wOffSrc.workerId, projectId: PRJ_B, firstWorkDate: TODAY_VN, recruiterId: REC_PM_B });
    const sC = await attachProject({ workerId: wOffSrc.workerId, projectId: PRJ_C, firstWorkDate: TODAY_VN, recruiterId: REC_PM_C });
    assert.ok(sC.reconciliation_hold_id);

    await markEntryOff({ actor: PM_A, entryId: sA.entry_id, leaveReason: "A đã nghỉ trước khi gán nguồn" });
    // PR #133: Once A is OFF, B auto-confirms and becomes the sole active CONFIRMED ON source
    // (sC.first_work_date >= sB.first_work_date) -> sC's AMBIGUOUS hold auto-assigns B, notifies PM_B,
    // and KEEPS hold OPEN while sC remains PENDING until B goes OFF!
    const stCAfterAOff = await readEntryState(sC.entry_id);
    assert.equal(stCAfterAOff.intake_confirmation_status, "PENDING");
    assert.equal(stCAfterAOff.transfer_source_entry_id, sB.entry_id);
    const { rows: [autoHoldRow] } = await setup.query(
      `select hold_status, resolved_by_user_id, resolution_note
         from public.worker_identity_review_holds
        where hold_id = $1::uuid`,
      [sC.reconciliation_hold_id],
    );
    assert.equal(autoHoldRow.hold_status, "OPEN");
    assert.equal(autoHoldRow.resolved_by_user_id, null);
    assert.match(autoHoldRow.resolution_note ?? "", /^\[AUTO_ASSIGNED_SOLE_ACTIVE_SOURCE\]/);

    // Once B is also OFF, sC auto-confirms immediately AND hold auto-closes to RESOLVED!
    await markEntryOff({ actor: PM_B, entryId: sB.entry_id, leaveReason: "B cũng đã nghỉ trước khi gán nguồn" });
    const stCAutoConfirmed = await readEntryState(sC.entry_id);
    assert.equal(stCAutoConfirmed.intake_confirmation_status, "CONFIRMED");
    assert.ok(stCAutoConfirmed.intake_confirmed_at);
    const { rows: [autoHoldClosed] } = await setup.query(
      `select hold_status from public.worker_identity_review_holds where hold_id = $1::uuid`,
      [sC.reconciliation_hold_id],
    );
    assert.equal(autoHoldClosed.hold_status, "RESOLVED");
    await expectRpcError(
      "worker_identity_assign_review_hold_source",
      [ADMIN.app, sC.reconciliation_hold_id, sA.entry_id, "Cả A và B đã OFF"],
      ["uuid", "uuid", "uuid", "text"],
      "PT409",
      /REVIEW_HOLD_ALREADY_RESOLVED/,
    );

    // --- Fix #2: REVOKED worker_account_entry_links must NOT be auto-re-linked on subsequent triggers ---
    const wRev = await createWorkerProfile({ displayName: "Lê T0 Revoked Link Guard" });
    const revA = await attachProject({ workerId: wRev.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const waRev = await provisionWorkerAccountWithSession(revA.entry_id, 1);
    assert.ok(waRev.workerAccountId);

    const revB = await attachProject({ workerId: wRev.workerId, projectId: PRJ_B, firstWorkDate: TODAY_VN, recruiterId: REC_PM_B });
    const { rows: linksBeforeRevoke } = await setup.query(
      `select link_id::text, link_state
         from public.worker_account_entry_links
        where entry_id = $1::uuid`,
      [revB.entry_id],
    );
    assert.equal(linksBeforeRevoke.length, 1);
    assert.equal(linksBeforeRevoke[0].link_state, "VERIFIED");

    // Admin revokes B's link
    await setup.query(
      `update public.worker_account_entry_links
          set link_state = 'REVOKED',
              revoked_at = now(),
              revoked_by_app_user_id = $2::uuid,
              revocation_reason = 'Thu hồi liên kết bởi Admin'
        where entry_id = $1::uuid`,
      [revB.entry_id, ADMIN.app],
    );

    // Fire trigger + explicit internal call simulation via privileged_edit first_work_date change on B
    await serviceRpc(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        revB.entry_id,
        1,
        JSON.stringify({ first_work_date: YESTERDAY_VN }),
        "Trigger entry update after link revocation",
        nextKey("rev_b_upd"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );

    const { rows: linksAfterTrigger } = await setup.query(
      `select link_state, revoked_at
         from public.worker_account_entry_links
        where entry_id = $1::uuid`,
      [revB.entry_id],
    );
    assert.equal(linksAfterTrigger.length, 1, "Trigger must NOT insert a new VERIFIED link over a REVOKED entry");
    assert.equal(linksAfterTrigger[0].link_state, "REVOKED");
    assert.ok(linksAfterTrigger[0].revoked_at);

    // A brand-new episode C for the same worker (no REVOKED row on C) still auto-links cleanly
    const revC = await attachProject({ workerId: wRev.workerId, projectId: PRJ_C, firstWorkDate: TODAY_VN, recruiterId: REC_PM_C });
    const { rows: linksC } = await setup.query(
      `select link_state from public.worker_account_entry_links where entry_id = $1::uuid`,
      [revC.entry_id],
    );
    assert.equal(linksC.length, 1);
    assert.equal(linksC[0].link_state, "VERIFIED");

    // --- Fix #3: Zero CCCD matching in directory GET ?search= + Recruiter/Viewer profile search & PII masking ---
    const wDir = await createWorkerProfile({
      displayName: "Vũ T0 ZeroCccd Directory",
      phone: "0987654321",
      address: "123 Lê Lợi, Hà Nội",
    });
    const pureRec = await seedPerson({ slug: "pure_rec_fix3", displayName: "Pure Recruiter NoIntake", deptId: deptByKey.RECRUITMENT });
    const pureRecId = await seedRecruiterAndPm({ name: "Rec Pure Fix3", appUserId: pureRec.app, projectIds: [] });

    const dirEp = await attachProject({
      actor: ADMIN,
      workerId: wDir.workerId,
      projectId: PRJ_A,
      firstWorkDate: YESTERDAY_VN,
      recruiterId: pureRecId,
    });

    // Neither direct_entry_list_workers nor worker_identity_list_workers_filtered may match by CCCD in p_search
    const listByCccd = await serviceRpc(
      "direct_entry_list_workers",
      [ADMIN.auth, ADMIN.app, "all", null, null, null, null, 25, wDir.cccd, null, null, null, null],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "integer", "text", "date", "date", "text", "text"],
    );
    assert.equal(listByCccd.items.length, 0, "direct_entry_list_workers must NEVER match raw CCCD via p_search");

    const filteredByCccd = await serviceRpc(
      "worker_identity_list_workers_filtered",
      [ADMIN.app, "all", null, null, null, wDir.cccd, 25, null, null, null, null, null, null, null, null, false],
      ["uuid", "text", "uuid", "text", "text", "text", "integer", "date", "uuid", "text", "text", "date", "date", "text", "text", "boolean"],
    );
    assert.equal(filteredByCccd.items.length, 0, "worker_identity_list_workers_filtered must NEVER match raw CCCD via p_search");

    // Name, employee_code, and NLD- worker_code continue to match
    for (const q of ["ZeroCccd Directory", dirEp.employee_code, wDir.workerCode]) {
      const hit = await serviceRpc(
        "direct_entry_list_workers",
        [ADMIN.auth, ADMIN.app, "all", null, null, null, null, 25, q, null, null, null, null],
        ["uuid", "uuid", "text", "text", "uuid", "text", "text", "integer", "text", "date", "date", "text", "text"],
      );
      assert.ok(hit.items.some((i) => i.entry_id === dirEp.entry_id), `p_search='${q}' must match`);
    }

    // Pure Recruiter (no intake capability) CAN search recruited worker by CCCD via worker_identity_search_profiles,
    // receives ONLY masked CCCD (national_id/phone/address strictly null!), and CANNOT fish out-of-scope profiles!
    const recSearchHit = await serviceRpc(
      "worker_identity_search_profiles",
      [pureRec.auth, pureRec.app, wDir.cccd, null, null, 20, 0],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer"],
    );
    assert.equal(recSearchHit.total, 1);
    assert.equal(recSearchHit.items[0].worker_id, wDir.workerId);
    assert.equal(recSearchHit.items[0].worker_code, wDir.workerCode);
    assert.equal(recSearchHit.items[0].matched_via, "CCCD");
    assert.equal(recSearchHit.items[0].national_id, null, "Non-intake recruiter must NOT receive raw national_id");
    assert.equal(recSearchHit.items[0].phone, null, "Non-intake recruiter must NOT receive raw phone");
    assert.equal(recSearchHit.items[0].address, null, "Non-intake recruiter must NOT receive raw address");
    assert.ok(recSearchHit.items[0].national_id_masked?.includes("******"));

    const recSearchOutOfScope = await serviceRpc(
      "worker_identity_search_profiles",
      [pureRec.auth, pureRec.app, wAbc.cccd, null, null, 20, 0],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer"],
    );
    assert.equal(recSearchOutOfScope.total, 0, "Pure recruiter must NOT fish out-of-scope profiles via CCCD");

    // Follow-up directory filter by matched worker_id returns the exact recruited row
    const recDirByWorkerId = await serviceRpc(
      "worker_identity_list_workers_filtered",
      [pureRec.app, "recruited", wDir.workerId, null, null, null, 25, null, null, null, null, null, null, null, null, false],
      ["uuid", "text", "uuid", "text", "text", "text", "integer", "date", "uuid", "text", "text", "date", "date", "text", "text", "boolean"],
    );
    assert.equal(recDirByWorkerId.items.length, 1);
    assert.equal(recDirByWorkerId.items[0].entry_id, dirEp.entry_id);

    // --- Fix #1c: Voiding source A when ANOTHER cross-project episode D is still ON -> SOURCE_ENTRY_VOIDED lists both A(voided) & D(ON) and blocks CONFIRMED_TARGET ---
    const wVoidMulti = await createWorkerProfile({ displayName: "Phạm T0 VoidSource PlusActive" });
    const vmA = await attachProject({ actor: PM_A, workerId: wVoidMulti.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const vmB = await attachProject({ workerId: wVoidMulti.workerId, projectId: PRJ_B, firstWorkDate: TODAY_VN, recruiterId: REC_PM_B });
    // vmB is linked to vmA (PENDING). Now also attach vmD on PRJ_C (which opens an ambiguous hold for vmD), then void vmA -> vmB gets SOURCE_ENTRY_VOIDED with [vmA, vmD]!
    const vmD = await attachProject({ workerId: wVoidMulti.workerId, projectId: PRJ_C, firstWorkDate: TODAY_VN, recruiterId: REC_PM_C });
    assert.equal((await readEntryState(vmB.entry_id)).transfer_source_entry_id, vmA.entry_id);
    const crVmA = await serviceRpc(
      "direct_entry_create_change_request",
      [
        PM_A.auth,
        PM_A.app,
        JSON.stringify([{ entry_id: vmA.entry_id, target_kind: "ENTRY_VOID", expected_version: 1, proposal: {} }]),
        "Void source vmA with vmD active",
        nextKey("cr_void_vma"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    await serviceRpc(
      "direct_entry_approve_change_request",
      [ADMIN.auth, ADMIN.app, crVmA.request_id, 1, "Approve void vmA", nextKey("cr_void_app_vma")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const listVm = await serviceRpc("worker_identity_list_review_holds", [ADMIN.app, "OPEN", 50], ["uuid", "text", "integer"]);
    const holdVmB = listVm.items.find((h) => h.target_entry_id === vmB.entry_id && h.hold_reason === "SOURCE_ENTRY_VOIDED");
    assert.ok(holdVmB, "Voiding vmA must open SOURCE_ENTRY_VOIDED hold for vmB");
    assert.equal(holdVmB.active_cross_project_on_count, 1, "vmD is still active ON cross-project");
    assert.equal(holdVmB.can_confirm_target_now, false);
    assert.deepEqual([...holdVmB.source_entry_ids].sort(), [vmA.entry_id, vmD.entry_id].sort());
    await expectRpcError(
      "worker_identity_resolve_review_hold",
      [ADMIN.app, holdVmB.hold_id, "CONFIRMED_TARGET", "Không được xác nhận khi vmD còn ON", true],
      ["uuid", "uuid", "text", "text", "boolean"],
      "PT409",
      /REVIEW_HOLD_SOURCE_STILL_ACTIVE/,
    );

    // 9-digit CMND legacy profile search via p_query
    const cmnd9 = "123456789";
    const cmndCreated = await serviceRpc(
      "worker_identity_create_profile_guarded",
      ["LEGACY_UNVERIFIED", "Nguyễn CMND Chín Số", cmnd9, "CMND_9", "1990-01-01", "MALE", null, null, null, null, null, ADMIN.app],
      ["text", "text", "text", "text", "date", "text", "text", "text", "date", "text", "uuid", "uuid"],
    );
    const cmndSearch = await serviceRpc(
      "worker_identity_search_profiles",
      [ADMIN.auth, ADMIN.app, cmnd9, null, null, 20, 0],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer"],
    );
    assert.equal(cmndSearch.total, 1);
    assert.equal(cmndSearch.items[0].worker_id, cmndCreated.worker_id);
    assert.equal(cmndSearch.items[0].matched_via, "CCCD");
  });

  it("12. PR #87 R2 Fixes: open transfer hold preserves PENDING across date edit + due-transfer cron & 3-project batch A->B->C->A recursive cycle guard", async () => {
    // --- 12a: Date edit after source void (both past & future + due-transfer cron) keeps B PENDING (+0 hires) ---
    const wHoldDate = await createWorkerProfile({ displayName: "Phạm R2 OpenHold DateEdit" });
    const hdA = await attachProject({
      actor: PM_A,
      workerId: wHoldDate.workerId,
      projectId: PRJ_A,
      firstWorkDate: YESTERDAY_VN,
      recruiterId: REC_PM_A,
    });
    const hdB = await attachProject({
      workerId: wHoldDate.workerId,
      projectId: PRJ_B,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_B,
    });
    assert.equal(hdB.intake_confirmation_status, "PENDING");
    assert.equal(hdB.transfer_source_entry_id, hdA.entry_id);

    // Void source A -> B stays PENDING (unlinked) with OPEN SOURCE_ENTRY_VOIDED hold
    const crVoidA = await serviceRpc(
      "direct_entry_create_change_request",
      [
        PM_A.auth,
        PM_A.app,
        JSON.stringify([{ entry_id: hdA.entry_id, target_kind: "ENTRY_VOID", expected_version: 1, proposal: {} }]),
        "Void source A before editing B first_work_date",
        nextKey("r2_void_hda"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    await serviceRpc(
      "direct_entry_approve_change_request",
      [ADMIN.auth, ADMIN.app, crVoidA.request_id, 1, "Approve void A for R2 12a", nextKey("r2_void_hda_app")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );

    const checkHoldOpen = async () => {
      const { rows } = await setup.query(
        `select hold_id::text, hold_status, hold_reason
           from public.worker_identity_review_holds
          where target_entry_id = $1::uuid
            and hold_reason = 'SOURCE_ENTRY_VOIDED'`,
        [hdB.entry_id],
      );
      assert.equal(rows.length, 1);
      assert.equal(rows[0].hold_status, "OPEN");
      return rows[0];
    };
    const isBCountedInScopedFacts = async () => {
      const facts = await serviceRpc(
        "direct_entry_reporting_scoped_facts",
        [ADMIN.auth, ADMIN.app, JSON.stringify({ from: YESTERDAY_VN, to: FUTURE_2D_VN })],
        ["uuid", "uuid", "jsonb"],
      );
      return facts.facts.some((f) => f.entry_id === hdB.entry_id);
    };
    const readOverviewHired = async () => {
      const ov = await serviceRpc(
        "direct_entry_reporting_overview",
        [ADMIN.auth, ADMIN.app, YESTERDAY_VN, FUTURE_2D_VN, "all"],
        ["uuid", "uuid", "date", "date", "text"],
      );
      return ov.kpi.hired_in_period_count;
    };

    await checkHoldOpen();
    const baseOverviewHired = await readOverviewHired();
    assert.equal(await isBCountedInScopedFacts(), false, "Pending B with open SOURCE_ENTRY_VOIDED hold must count 0 in scoped_facts");

    // 1) Privileged edit moving B.first_work_date -> today_vn - 1 (YESTERDAY_VN)
    await serviceRpc(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        hdB.entry_id,
        1,
        JSON.stringify({ first_work_date: YESTERDAY_VN }),
        "Edit B first_work_date to yesterday while SOURCE_ENTRY_VOIDED hold is OPEN",
        nextKey("r2_edit_b_past"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );

    const stBPast = await readEntryState(hdB.entry_id);
    assert.equal(stBPast.intake_confirmation_status, "PENDING", "Past date edit under open hold must keep B PENDING");
    assert.equal(stBPast.intake_confirmed_at, null);
    assert.equal(stBPast.transfer_source_entry_id, null);
    assert.equal(stBPast.transfer_activation_pending, false);
    await checkHoldOpen();
    assert.equal(await isBCountedInScopedFacts(), false);
    assert.equal(await readOverviewHired(), baseOverviewHired, "reporting_overview hired_in_period_count must stay +0 after past date edit");

    // 2) Privileged edit moving B.first_work_date -> today_vn + 2 (FUTURE_2D_VN)
    await serviceRpc(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        hdB.entry_id,
        stBPast.version,
        JSON.stringify({ first_work_date: FUTURE_2D_VN }),
        "Move B first_work_date to future while SOURCE_ENTRY_VOIDED hold is OPEN",
        nextKey("r2_edit_b_fut"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );

    const stBFut = await readEntryState(hdB.entry_id);
    assert.equal(stBFut.intake_confirmation_status, "PENDING", "Future date edit under open hold must NEVER flip B to CONFIRMED");
    assert.equal(stBFut.intake_confirmed_at, null);
    assert.equal(stBFut.transfer_source_entry_id, null);
    assert.equal(stBFut.transfer_activation_pending, true);
    await checkHoldOpen();
    assert.equal(await isBCountedInScopedFacts(), false);
    assert.equal(await readOverviewHired(), baseOverviewHired);

    // 3) Due-transfer cron activation on FUTURE_2D_VN must keep B PENDING & count under ambiguous_hold_count (NOT confirmed_count)
    const actFut = await serviceRpc("worker_identity_activate_due_transfers", [FUTURE_2D_VN], ["date"]);
    assert.equal(actFut.ok, true);
    assert.ok(actFut.processed_count >= 1);
    assert.equal(actFut.confirmed_count, 0, "activate_due_transfers must NOT confirm an entry with an OPEN transfer review hold");
    assert.ok(actFut.ambiguous_hold_count >= 1, "HELD_OPEN_REVIEW_HOLD must increment ambiguous_hold_count");
    assert.equal(actFut.notifications_enqueued_count, 0);

    const stBAfterCron = await readEntryState(hdB.entry_id);
    assert.equal(stBAfterCron.intake_confirmation_status, "PENDING");
    assert.equal(stBAfterCron.intake_confirmed_at, null);
    assert.equal(stBAfterCron.transfer_source_entry_id, null);
    assert.equal(stBAfterCron.transfer_activation_pending, false);
    await checkHoldOpen();
    assert.equal(await isBCountedInScopedFacts(), false);
    assert.equal(await readOverviewHired(), baseOverviewHired, "reporting_overview must still count 0 hires for B after due-transfer cron");

    // --- 12b: 3-project batch (PRJ_A, PRJ_B, PRJ_C) recursive source-chain cycle guard (A -> B -> C -> A) ---
    const cycCccd = nextCccd();
    const makeBatchRow3 = (projectId, recruiterId) => ({
      project_id: projectId,
      first_work_date: TODAY_VN,
      recruiter_id: recruiterId,
      provider_type: "hrp",
      labor_type: "TEMPORARY",
      display_name: "Nguyễn Lô Ba Dự Án Cycle",
      worker_details: {
        gender: { state: "provided", value: "MALE" },
        date_of_birth: { state: "provided", value: "1994-05-15" },
        national_id: { state: "provided", value: cycCccd },
        national_id_issued_at: { state: "omitted" },
        national_id_issued_place: { state: "provided", value: "Bộ Công An" },
        address: { state: "provided", value: "Hà Nội" },
        phone: { state: "provided", value: "0903888002" },
      },
      general_note: { state: "omitted" },
      payment: null,
      employment: { initial_status: "ON" },
    });

    const batch3Draft = await serviceRpc(
      "direct_entry_create_full_profile_batch_v2",
      [
        ADMIN.auth,
        ADMIN.app,
        "worker-profile/1.2",
        JSON.stringify([
          makeBatchRow3(PRJ_A, REC_PM_A),
          makeBatchRow3(PRJ_B, REC_PM_B),
          makeBatchRow3(PRJ_C, REC_PM_C),
        ]),
        nextUuid(),
      ],
      ["uuid", "uuid", "text", "jsonb", "text"],
    );
    assert.equal(batch3Draft.entry_ids.length, 3);

    const sub3Res = await serviceRpc(
      "direct_entry_transition_submission",
      [ADMIN.auth, ADMIN.app, batch3Draft.submission_id, batch3Draft.version, "SUBMITTED", nextKey("r2_batch3_sub")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(sub3Res.state, "SUBMITTED");

    const { rows: batch3Entries } = await setup.query(
      `select entry_id::text, project_id
         from public.direct_entries
        where entry_id = any($1::uuid[])`,
      [batch3Draft.entry_ids],
    );
    const cycA = batch3Entries.find((e) => e.project_id === PRJ_A).entry_id;
    const cycB = batch3Entries.find((e) => e.project_id === PRJ_B).entry_id;
    const cycC = batch3Entries.find((e) => e.project_id === PRJ_C).entry_id;

    const { rows: cycHolds } = await setup.query(
      `select hold_id::text, target_entry_id::text, hold_status, hold_reason
         from public.worker_identity_review_holds
        where target_entry_id = any($1::uuid[])`,
      [[cycA, cycB, cycC]],
    );
    assert.equal(cycHolds.length, 3, "3-project batch must open 3 AMBIGUOUS_MULTI_SOURCE_TRANSFER holds");
    for (const h of cycHolds) {
      assert.equal(h.hold_status, "OPEN");
      assert.equal(h.hold_reason, "AMBIGUOUS_MULTI_SOURCE_TRANSFER");
    }
    const holdA = cycHolds.find((h) => h.target_entry_id === cycA);
    const holdB = cycHolds.find((h) => h.target_entry_id === cycB);
    const holdC = cycHolds.find((h) => h.target_entry_id === cycC);

    // Assign hold_A -> B (OK, hold_A stays OPEN while B is still ON, PM_B notified)
    const assignAB = await serviceRpc(
      "worker_identity_assign_review_hold_source",
      [ADMIN.app, holdA.hold_id, cycB, "Gán A chuyển từ B"],
      ["uuid", "uuid", "uuid", "text"],
    );
    assert.equal(assignAB.hold_status, "OPEN");
    assert.equal(assignAB.assigned_source_entry_id, cycB);
    assert.ok(assignAB.notifications_enqueued_count >= 1);
    const { rows: [notifB] } = await setup.query(
      `select count(*)::int as cnt
         from public.worker_identity_transfer_notifications
        where source_entry_id = $1::uuid and target_entry_id = $2::uuid and recipient_app_user_id = $3::uuid`,
      [cycB, cycA, PM_B.app],
    );
    assert.equal(notifB.cnt, 1, "PM_B must be notified for A -> B");

    // Assign hold_B -> C (OK, hold_B stays OPEN while C is still ON, PM_C notified)
    const assignBC = await serviceRpc(
      "worker_identity_assign_review_hold_source",
      [ADMIN.app, holdB.hold_id, cycC, "Gán B chuyển từ C"],
      ["uuid", "uuid", "uuid", "text"],
    );
    assert.equal(assignBC.hold_status, "OPEN");
    assert.equal(assignBC.assigned_source_entry_id, cycC);
    assert.ok(assignBC.notifications_enqueued_count >= 1);
    const { rows: [notifC] } = await setup.query(
      `select count(*)::int as cnt
         from public.worker_identity_transfer_notifications
        where source_entry_id = $1::uuid and target_entry_id = $2::uuid and recipient_app_user_id = $3::uuid`,
      [cycC, cycB, PM_C.app],
    );
    assert.equal(notifC.cnt, 1, "PM_C must be notified for B -> C");

    // Inspect hold_C in worker_identity_list_review_holds -> A (3-cycle) & B (2-cycle) must have would_create_cycle: true
    const openForC = await serviceRpc("worker_identity_list_review_holds", [ADMIN.app, "OPEN", 50], ["uuid", "text", "integer"]);
    const holdCItem = openForC.items.find((h) => h.hold_id === holdC.hold_id);
    assert.ok(holdCItem, "hold_C must remain in OPEN review holds list");
    const srcA = holdCItem.source_entries.find((s) => s.entry_id === cycA);
    const srcB = holdCItem.source_entries.find((s) => s.entry_id === cycB);
    assert.equal(srcA?.would_create_cycle, true, "A must be flagged would_create_cycle: true on hold_C (A->B->C->A)");
    assert.equal(srcB?.would_create_cycle, true, "B must be flagged would_create_cycle: true on hold_C (B<->C)");

    // Attempting hold_C -> A (length-3 cycle) MUST fail atomically with PT409 REVIEW_HOLD_SOURCE_CYCLE
    await expectRpcError(
      "worker_identity_assign_review_hold_source",
      [ADMIN.app, holdC.hold_id, cycA, "Cố tạo vòng A->B->C->A"],
      ["uuid", "uuid", "uuid", "text"],
      "PT409",
      /REVIEW_HOLD_SOURCE_CYCLE/,
    );

    // Attempting hold_C -> B (length-2 cycle) MUST also fail atomically with PT409 REVIEW_HOLD_SOURCE_CYCLE
    await expectRpcError(
      "worker_identity_assign_review_hold_source",
      [ADMIN.app, holdC.hold_id, cycB, "Cố tạo vòng B<->C"],
      ["uuid", "uuid", "uuid", "text"],
      "PT409",
      /REVIEW_HOLD_SOURCE_CYCLE/,
    );

    // Verify atomic rollback: hold_C stays OPEN, C.transfer_source_entry_id === null, 0 notifications to PM_A
    const { rows: [holdCAfter] } = await setup.query(
      `select hold_status, resolved_at, resolved_by_user_id
         from public.worker_identity_review_holds
        where hold_id = $1::uuid`,
      [holdC.hold_id],
    );
    assert.equal(holdCAfter.hold_status, "OPEN");
    assert.equal(holdCAfter.resolved_at, null);
    assert.equal(holdCAfter.resolved_by_user_id, null);

    const stCAfterCycle = await readEntryState(cycC);
    assert.equal(stCAfterCycle.transfer_source_entry_id, null);
    assert.equal(stCAfterCycle.intake_confirmation_status, "PENDING");
    assert.equal(stCAfterCycle.intake_confirmed_at, null);

    const { rows: [notifA] } = await setup.query(
      `select count(*)::int as cnt
         from public.worker_identity_transfer_notifications
        where source_entry_id = $1::uuid
           or target_entry_id = $3::uuid
           or (recipient_app_user_id = $2::uuid and target_entry_id = $3::uuid)`,
      [cycA, PM_A.app, cycC],
    );
    assert.equal(notifA.cnt, 0, "0 notifications may be sent to PM_A when cycle assignment is rejected");
  });

  it("14. UAT Hotfix: paginated review holds (60+ OPEN), enriched legacy episode fields & accurate ON/OFF counts + ACL lock", async () => {
    // 14a. Verify strict ACL on all new PR #87 UAT hotfix functions
    for (const sig of [
      "public.worker_identity_list_review_holds_paged(uuid, text, integer, integer)",
      "public.worker_identity_reconcile_legacy_hold(uuid, uuid, uuid[], text, uuid, text, date, text, text, text, date, text, text)",
      "public.worker_identity_search_profiles_v2(uuid, uuid, text, text, text, integer, integer, boolean, date)",
    ]) {
      const { rows: [fn] } = await setup.query(
        `select p.prosecdef,
                p.proconfig,
                pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
           from pg_catalog.pg_proc p
          where p.oid = $1::pg_catalog.regprocedure`,
        [sig],
      );
      assert.ok(fn, `RPC missing: ${sig}`);
      assert.equal(fn.prosecdef, true, `${sig} must be SECURITY DEFINER`);
      assert.ok(fn.proconfig?.includes("search_path=pg_catalog, public"), `${sig} must pin search_path`);
      assert.equal(fn.pub_exec, false, `${sig}: 0 PUBLIC EXECUTE`);
      assert.equal(fn.anon_exec, false, `${sig}: 0 anon EXECUTE`);
      assert.equal(fn.auth_exec, false, `${sig}: 0 authenticated EXECUTE`);
      assert.equal(fn.svc_exec, true, `${sig}: service_role EXECUTE required`);
    }

    const { rows: [foldFn] } = await setup.query(
      `select p.provolatile,
              p.proconfig,
              pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
              pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
              pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
              pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
         from pg_catalog.pg_proc p
        where p.oid = 'public.worker_identity_fold_vietnamese(text)'::pg_catalog.regprocedure`,
    );
    assert.equal(foldFn.provolatile, "i");
    assert.ok(foldFn.proconfig?.includes("search_path=pg_catalog"));
    assert.equal(foldFn.pub_exec, false);
    assert.equal(foldFn.anon_exec, false);
    assert.equal(foldFn.auth_exec, false);
    assert.equal(foldFn.svc_exec, true);

    async function seedLegacyUnmappedEntry({
      cccd,
      projectId,
      firstWorkDate,
      displayName,
      dob = "1994-03-10",
      gender = "MALE",
      phone = "0912000111",
      address = "Hà Nội",
      issuedAt = "2022-05-01",
      issuedPlace = "Cục CSQLHC",
      status = "ON",
    }) {
      const candId = nextUuid();
      const subId = nextUuid();
      const entryId = nextUuid();
      const reasonId = nextUuid();
      const empCode = `hrp-2025-${String(800000 + seq++).padStart(6, "0")}`;
      await setup.query("begin");
      try {
        await setup.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
        await setup.query(
          `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at)
           values ($1::uuid, $2::uuid, 'SUBMITTED', now())`,
          [subId, ADMIN.app],
        );
        await setup.query(
          `insert into public.direct_entries (
             entry_id, submission_id, candidate_id, created_by_user_id,
             project_id, first_work_date, employee_code, worker_details,
             recruiter_id, team_id, provider_type, labor_type, version,
             intake_confirmation_status, intake_confirmed_at
           ) values (
             $1::uuid, $2::uuid, $3::uuid, $4::uuid,
             $5, $6::date, $7, $8::jsonb,
             $9::uuid, $10::uuid, 'hrp', 'TEMPORARY', 1,
             'CONFIRMED', now()
           )`,
          [
            entryId,
            subId,
            candId,
            ADMIN.app,
            projectId,
            firstWorkDate,
            empCode,
            JSON.stringify({
              display_name: displayName,
              national_id: { state: "provided", value: cccd },
              date_of_birth: dob ? { state: "provided", value: dob } : { state: "omitted" },
              gender: gender ? { state: "provided", value: gender } : { state: "omitted" },
              phone: phone ? { state: "provided", value: phone } : { state: "omitted" },
              address: address ? { state: "provided", value: address } : { state: "omitted" },
              national_id_issued_at: issuedAt ? { state: "provided", value: issuedAt } : { state: "omitted" },
              national_id_issued_place: issuedPlace ? { state: "provided", value: issuedPlace } : { state: "omitted" },
            }),
            REC_PM_A,
            TEAM_MAIN,
          ],
        );
        await setup.query("commit");
      } catch (err) {
        await setup.query("rollback").catch(() => {});
        throw err;
      }
      await setup.query(
        `insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text)
         values ($1::uuid, $2::uuid, 'Seed legacy status')`,
        [reasonId, ADMIN.app],
      );
      await setup.query(
        `insert into public.direct_entry_employment_status_events (
           entry_id, status, effective_date, version, actor_user_id, reason_id
         ) values ($1::uuid, 'ON', $2::date, 1, $3::uuid, $4::uuid)`,
        [entryId, firstWorkDate, ADMIN.app, reasonId],
      );
      if (status === "OFF") {
        await setup.query(
          `insert into public.direct_entry_employment_status_events (
             entry_id, status, effective_date, version, actor_user_id, reason_id, leave_date, leave_reason_text
           ) values ($1::uuid, 'OFF', $2::date, 2, $3::uuid, $4::uuid, $2::date, 'Nghỉ việc cũ')`,
          [entryId, firstWorkDate, ADMIN.app, reasonId],
        );
      }
      return { entryId, empCode };
    }

    // Seed 1 rich 3-episode legacy hold (1 ON + 2 OFF) + 59 extra OPEN legacy holds (>= 60 OPEN total)
    const richCccd = nextCccd();
    const ep1 = await seedLegacyUnmappedEntry({
      cccd: richCccd,
      projectId: PRJ_A,
      firstWorkDate: PREV_MONTH_HIST_DATE,
      displayName: "Nguyễn Văn Gốc",
      dob: "1992-08-14",
      gender: "MALE",
      phone: "0911000222",
      address: "Quận 1, TP.HCM",
      issuedAt: "2021-06-15",
      issuedPlace: "CA TP.HCM",
      status: "OFF",
    });
    const ep2 = await seedLegacyUnmappedEntry({
      cccd: richCccd,
      projectId: PRJ_B,
      firstWorkDate: YESTERDAY_VN,
      displayName: "Nguyễn Văn Gốc (Đợt 2)",
      dob: "1992-08-15",
      gender: "MALE",
      phone: "0911000333",
      address: "Quận 3, TP.HCM",
      issuedAt: "2021-06-15",
      issuedPlace: "Cục CSQLHC",
      status: "OFF",
    });
    const ep3 = await seedLegacyUnmappedEntry({
      cccd: richCccd,
      projectId: PRJ_C,
      firstWorkDate: TODAY_VN,
      displayName: "Nguyễn Văn Gốc (Đợt 3)",
      dob: "1992-08-14",
      gender: "MALE",
      phone: "0911000444",
      address: "Quận 7, TP.HCM",
      issuedAt: "2021-06-15",
      issuedPlace: "Cục CSQLHC",
      status: "ON",
    });

    const extraHoldIds = [];
    for (let i = 0; i < 59; i += 1) {
      const c = nextCccd();
      const { rows: [r] } = await setup.query(
        `insert into public.worker_identity_review_holds (
           national_id_normalized, hold_status, hold_reason, source_entry_ids, created_at
         ) values ($1, 'OPEN', 'LEGACY_MISSING_DOB', '{}'::uuid[], now() - ($2 || ' seconds')::interval)
         returning hold_id::text`,
        [c, String(100 + i)],
      );
      extraHoldIds.push(r.hold_id);
    }

    const { rows: [richHold] } = await setup.query(
      `insert into public.worker_identity_review_holds (
         national_id_normalized, hold_status, hold_reason, source_entry_ids, created_at
       ) values ($1, 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$2::uuid, $3::uuid, $4::uuid], now() + interval '5 seconds')
       returning hold_id::text`,
      [richCccd, ep1.entryId, ep2.entryId, ep3.entryId],
    );

    const page1 = await serviceRpc(
      "worker_identity_list_review_holds_paged",
      [ADMIN.app, "OPEN", 50, 0],
      ["uuid", "text", "integer", "integer"],
    );
    assert.equal(page1.ok, true);
    assert.equal(page1.limit, 50);
    assert.equal(page1.offset, 0);
    assert.ok(page1.total_count >= 60, `Expected total_count >= 60, got ${page1.total_count}`);
    assert.equal(page1.items.length, 50);

    const page2 = await serviceRpc(
      "worker_identity_list_review_holds_paged",
      [ADMIN.app, "OPEN", 50, 50],
      ["uuid", "text", "integer", "integer"],
    );
    assert.equal(page2.ok, true);
    assert.equal(page2.total_count, page1.total_count);
    assert.equal(page2.offset, 50);
    assert.equal(page2.items.length, page1.total_count - 50);

    const ids1 = new Set(page1.items.map((x) => x.hold_id));
    for (const item of page2.items) {
      assert.equal(ids1.has(item.hold_id), false, `Duplicate hold_id across pages: ${item.hold_id}`);
    }

    // Rich 3-episode legacy hold must be on page 1 with exact ON=1, OFF=2, UNCONFIRMED=0 & personal fields
    const richItem = page1.items.find((x) => x.hold_id === richHold.hold_id);
    assert.ok(richItem, "Rich legacy hold must appear on page 1");
    assert.equal(richItem.active_source_on_count, 1, "Must report 1 active ON episode");
    assert.equal(richItem.off_source_count, 2, "Must report 2 OFF episodes");
    assert.equal(richItem.unconfirmed_source_count, 0);
    assert.equal(richItem.source_entries.length, 3);
    const src3 = richItem.source_entries.find((s) => s.entry_id === ep3.entryId);
    assert.equal(src3.display_name, "Nguyễn Văn Gốc (Đợt 3)");
    assert.equal(src3.date_of_birth, "1992-08-14");
    assert.equal(src3.gender, "MALE");
    assert.equal(src3.phone, "0911000444");
    assert.equal(src3.address, "Quận 7, TP.HCM");
    assert.equal(src3.national_id_issued_at, "2021-06-15");
    assert.equal(src3.national_id_issued_place, "Cục CSQLHC");
    assert.equal(src3.worker_id, null);
    assert.equal(src3.latest_status, "ON");

    // 14b. Bare MERGED on legacy hold is rejected with 22023 REVIEW_HOLD_LEGACY_MERGE_REQUIRED, while KEPT_PENDING keeps hold OPEN
    await expectRpcError(
      "worker_identity_resolve_review_hold",
      [ADMIN.app, richHold.hold_id, "MERGED", "Bare merge attempt", false],
      ["uuid", "uuid", "text", "text", "boolean"],
      "22023",
      /REVIEW_HOLD_LEGACY_MERGE_REQUIRED/,
    );
    const kept = await serviceRpc(
      "worker_identity_resolve_review_hold",
      [ADMIN.app, richHold.hold_id, "KEPT_PENDING", "Chờ xác minh thêm", false],
      ["uuid", "uuid", "text", "text", "boolean"],
    );
    assert.equal(kept.hold_status, "OPEN");

    // 14c. Atomic rollback on invalid input leaves hold OPEN & 0 worker_profiles created
    await expectRpcError(
      "worker_identity_reconcile_legacy_hold",
      [
        ADMIN.app, richHold.hold_id, [ep1.entryId, nextUuid()], "CREATE_NEW", null,
        "Nguyễn Văn Gốc", "1992-08-14", "MALE", "0911000444", "Quận 7, TP.HCM", "2021-06-15", "Cục CSQLHC", "Invalid entry",
      ],
      ["uuid", "uuid", "uuid[]", "text", "uuid", "text", "date", "text", "text", "text", "date", "text", "text"],
      "22023",
      /REVIEW_HOLD_RESOLUTION_INVALID/,
    );
    const { rows: [noProfileYet] } = await setup.query(
      "select count(*)::int as cnt from public.worker_profiles where national_id_normalized = $1",
      [richCccd],
    );
    assert.equal(noProfileYet.cnt, 0);

    // 14d. Real atomic legacy merge creates 1 NLD-, attaches all 3 episodes (preserving CONFIRMED), creates 3 hrp- aliases & revision v1
    const merged = await serviceRpc(
      "worker_identity_reconcile_legacy_hold",
      [
        ADMIN.app, richHold.hold_id, [ep1.entryId, ep2.entryId, ep3.entryId], "CREATE_NEW", null,
        "Nguyễn Văn Gốc", "1992-08-14", "MALE", "0911000444", "Quận 7, TP.HCM", "2021-06-15", "Cục CSQLHC", "Đối chiếu CCCD gốc",
      ],
      ["uuid", "uuid", "uuid[]", "text", "uuid", "text", "date", "text", "text", "text", "date", "text", "text"],
    );
    assert.equal(merged.ok, true);
    assert.equal(merged.hold_status, "RESOLVED");
    assert.equal(merged.resolution, "RECONCILE_MERGE");
    assert.equal(merged.created_profile, true);
    assert.match(merged.worker_code, /^NLD-\d{7,}$/);
    assert.equal(merged.attached_count, 3);
    assert.equal(merged.aliases_created_count, 3);

    for (const ep of [ep1, ep2, ep3]) {
      const st = await readEntryState(ep.entryId);
      assert.equal(st.worker_id, merged.worker_id, `${ep.empCode} must link to canonical worker_id`);
      assert.equal(st.intake_confirmation_status, "CONFIRMED", "Historical legacy link must NOT retroactively flip CONFIRMED to PENDING");
      const resolvedCode = await serviceRpc("worker_identity_resolve_code", [ep.empCode], ["text"]);
      assert.equal(resolvedCode.found, true);
      assert.equal(resolvedCode.worker_id, merged.worker_id);
      assert.equal(resolvedCode.worker_code, merged.worker_code);
    }

    const { rows: revRows } = await setup.query(
      `select version, source_flow, actor_user_id::text, reason_note
         from public.worker_profile_revisions
        where worker_id = $1::uuid`,
      [merged.worker_id],
    );
    assert.equal(revRows.length, 1);
    assert.equal(revRows[0].source_flow, "RECONCILE_MERGE");
    assert.equal(revRows[0].actor_user_id, ADMIN.app);
    assert.match(revRows[0].reason_note, /\[RECONCILE_MERGE\]/);

    // Verify OPEN total_count dropped by exactly 1
    const afterResolve = await serviceRpc(
      "worker_identity_list_review_holds_paged",
      [ADMIN.app, "OPEN", 50, 0],
      ["uuid", "text", "integer", "integer"],
    );
    assert.equal(afterResolve.total_count, page1.total_count - 1, "total_count must decrement by 1 after resolving 1 hold");

    // 14e. 2-connection concurrent merge race -> strictly 1 winner + 1 PT409 REVIEW_HOLD_ALREADY_RESOLVED + strictly 1 NLD-
    const raceCccd = nextCccd();
    const rEp1 = await seedLegacyUnmappedEntry({ cccd: raceCccd, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, displayName: "Phạm Thị Đua 1" });
    const rEp2 = await seedLegacyUnmappedEntry({ cccd: raceCccd, projectId: PRJ_B, firstWorkDate: TODAY_VN, displayName: "Phạm Thị Đua 2" });
    const { rows: [raceHold] } = await setup.query(
      `insert into public.worker_identity_review_holds (
         national_id_normalized, hold_status, hold_reason, source_entry_ids
       ) values ($1, 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$2::uuid, $3::uuid])
       returning hold_id::text`,
      [raceCccd, rEp1.entryId, rEp2.entryId],
    );

    const connA = await connect(port, "legacy_merge_race_a");
    const connB = await connect(port, "legacy_merge_race_b");
    clients.push(connA, connB);
    const raceArgs = [
      ADMIN.app, raceHold.hold_id, [rEp1.entryId, rEp2.entryId], "CREATE_NEW", null,
      "Phạm Thị Đua", "1996-04-20", "FEMALE", "0988111222", "Đà Nẵng", "2022-01-10", "Cục CSQLHC", "Concurrent merge",
    ];
    const raceCasts = ["uuid", "uuid", "uuid[]", "text", "uuid", "text", "date", "text", "text", "text", "date", "text", "text"];
    const [race1, race2] = await Promise.all([
      tryServiceRpc("worker_identity_reconcile_legacy_hold", raceArgs, raceCasts, connA),
      tryServiceRpc("worker_identity_reconcile_legacy_hold", raceArgs, raceCasts, connB),
    ]);
    const winners = [race1, race2].filter((r) => r.ok);
    const losers = [race1, race2].filter((r) => !r.ok);
    assert.equal(winners.length, 1, `Expected 1 winner, got ${JSON.stringify([race1, race2])}`);
    assert.equal(losers.length, 1);
    assert.equal(losers[0].code, "PT409");
    assert.match(losers[0].message, /REVIEW_HOLD_ALREADY_RESOLVED/);
    const { rows: [raceProfCnt] } = await setup.query(
      "select count(*)::int as cnt from public.worker_profiles where national_id_normalized = $1 and merged_into_worker_id is null",
      [raceCccd],
    );
    assert.equal(raceProfCnt.cnt, 1, "Concurrent legacy merge must produce strictly 1 canonical NLD- profile");

    // Clean up extra synthetic empty holds so later tests aren't cluttered
    await setup.query(
      "update public.worker_identity_review_holds set hold_status = 'RESOLVED', resolved_at = now(), resolution_note = '[CLEANUP]' where hold_id = any($1::uuid[])",
      [extraHoldIds],
    );
  });

  it("15. UAT Hotfix: assign_review_hold_source blocks picking an OFF source while other cross-project ON sources are still active", async () => {
    const wp = await createWorkerProfile({ displayName: "Lê Văn Đa Nguồn" });
    const srcA = await attachProject({ workerId: wp.workerId, projectId: PRJ_A, firstWorkDate: PREV_MONTH_HIST_DATE, recruiterId: REC_PM_A });
    const srcB = await attachProject({ workerId: wp.workerId, projectId: PRJ_B, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_B });
    const tgtC = await attachProject({ workerId: wp.workerId, projectId: PRJ_C, firstWorkDate: TODAY_VN, recruiterId: REC_PM_C });
    assert.equal(tgtC.intake_confirmation_status, "PENDING");
    assert.ok(tgtC.reconciliation_hold_id, "OPEN AMBIGUOUS_MULTI_SOURCE_TRANSFER hold expected");

    // Mark srcA OFF (leaveDate = YESTERDAY_VN) -> srcB confirms & tgtC auto-links srcB (still PENDING ON).
    // Now attach tgtD on PRJ_A (today) while srcB (PRJ_B, ON) & tgtC (PRJ_C, ON) are both active,
    // OR better: use srcA (PRJ_A) + srcB (PRJ_B) + tgtC (PRJ_C) + keep tgtC's hold OPEN by having a 2nd PENDING hold:
    // Void srcA via PM_A? No, we want srcA = OFF! So attach tgtD on PRJ_B (cannot duplicate active PRJ_B),
    // attach srcA (PRJ_A), srcB (PRJ_B), tgtC (PRJ_C) -> mark srcA OFF on YESTERDAY_VN -> now attach tgtE on PRJ_A (TODAY_VN)
    // and try assigning srcA? Same project PRJ_A. So attach srcB_off on PRJ_B (OFF earlier), then srcB2 (PRJ_B, ON) + tgtC (PRJ_C, ON) + tgtE (PRJ_A, OPEN hold) -> try assigning srcB_off (PRJ_B, OFF) to tgtE (PRJ_A)!
    await markEntryOff({ entryId: srcA.entry_id, effectiveDate: YESTERDAY_VN, leaveReason: "Kết thúc A", reason: "Mark A OFF" });
    await markEntryOff({ entryId: srcB.entry_id, effectiveDate: TODAY_VN, leaveReason: "Kết thúc B", reason: "Mark B OFF" });
    // Now tgtC (PRJ_C) is CONFIRMED ON, srcA (PRJ_A) is OFF, srcB (PRJ_B) is OFF.
    // Re-attach PRJ_A (PENDING ON) & PRJ_B (TODAY_VN -> OPEN AMBIGUOUS hold because PRJ_C & PRJ_A are both ON!)
    const activeA2 = await attachProject({ workerId: wp.workerId, projectId: PRJ_A, firstWorkDate: TODAY_VN, recruiterId: REC_PM_A });
    const tgtB2 = await attachProject({ workerId: wp.workerId, projectId: PRJ_B, firstWorkDate: TODAY_VN, recruiterId: REC_PM_B });
    assert.ok(activeA2.entry_id);
    assert.ok(tgtB2.reconciliation_hold_id, "tgtB2 (PRJ_B) must open AMBIGUOUS hold while tgtC (PRJ_C) & activeA2 (PRJ_A) are both ON");

    // Trying to pick OFF srcA (PRJ_A) for tgtB2 (PRJ_B) while tgtC & activeA2 are still ON MUST fail closed with PT409 REVIEW_HOLD_SOURCE_STILL_ACTIVE!
    await expectRpcError(
      "worker_identity_assign_review_hold_source",
      [ADMIN.app, tgtB2.reconciliation_hold_id, srcA.entry_id, "Cố chọn nguồn A đã nghỉ để lách C & A2 đang ON"],
      ["uuid", "uuid", "uuid", "text"],
      "PT409",
      /REVIEW_HOLD_SOURCE_STILL_ACTIVE/,
    );
    const stB2AfterReject = await readEntryState(tgtB2.entry_id);
    assert.equal(stB2AfterReject.intake_confirmation_status, "PENDING", "Target B2 must remain PENDING");
    assert.equal(stB2AfterReject.transfer_source_entry_id, null);
  });

  it("18. PR #133: auto-resolve on unlinked source void, multi-hold barrier, sole-active auto-assign, leave_date guard & enriched operator context", async () => {
    // 18a: Unlinked blocking source voided -> remaining AMBIGUOUS_MULTI_SOURCE_TRANSFER auto-assigns or auto-confirms
    const wpVoid = await createWorkerProfile({ displayName: "Phạm Tự Động Hủy Nguồn Trùng" });
    const vA = await attachProject({ workerId: wpVoid.workerId, projectId: PRJ_A, firstWorkDate: PREV_MONTH_HIST_DATE, recruiterId: REC_PM_A });
    const vB = await attachProject({ actor: PM_B, workerId: wpVoid.workerId, projectId: PRJ_B, firstWorkDate: TODAY_VN, recruiterId: REC_PM_B });
    const vC = await attachProject({ workerId: wpVoid.workerId, projectId: PRJ_C, firstWorkDate: TODAY_VN, recruiterId: REC_PM_C });
    assert.ok(vC.reconciliation_hold_id);

    // While vA & vB are BOTH ON, verify enriched operator context fields on OPEN hold vC!
    const paged = await serviceRpc(
      "worker_identity_list_review_holds_paged",
      [ADMIN.app, "OPEN", 50, 0],
      ["uuid", "text", "integer", "integer"],
    );
    const holdVC = paged.items.find((h) => h.hold_id === vC.reconciliation_hold_id);
    assert.ok(holdVC, "vC hold should be listed while both vA & vB are ON");
    assert.equal(holdVC.target_first_work_date, TODAY_VN);
    assert.ok(typeof holdVC.target_created_by_display_name === "string" && holdVC.target_created_by_display_name.length > 0);
    assert.ok(typeof holdVC.target_recruiter_display_name === "string" && holdVC.target_recruiter_display_name.length > 0);
    assert.equal(holdVC.other_open_holds_for_worker_count, 0);
    const srcRowA = holdVC.source_entries.find((s) => s.entry_id === vA.entry_id);
    const srcRowB = holdVC.source_entries.find((s) => s.entry_id === vB.entry_id);
    assert.equal(srcRowA?.latest_status, "ON");
    assert.equal(srcRowA?.leave_date, null);
    assert.equal(srcRowB?.latest_status, "ON");
    assert.equal(srcRowB?.intake_confirmation_status, "PENDING");
    assert.ok(typeof srcRowB?.created_by_display_name === "string" && srcRowB.created_by_display_name.length > 0);

    // Void unlinked duplicate vB while vA is ON -> vA is now sole CONFIRMED ON source -> vC auto-links vA!
    const crVoidB = await serviceRpc(
      "direct_entry_create_change_request",
      [
        PM_B.auth,
        PM_B.app,
        JSON.stringify([{ entry_id: vB.entry_id, target_kind: "ENTRY_VOID", expected_version: 1, proposal: {} }]),
        "Hủy đợt B nhập trùng",
        nextKey("pr133_void_b"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    await serviceRpc(
      "direct_entry_approve_change_request",
      [ADMIN.auth, ADMIN.app, crVoidB.request_id, 1, "Duyệt hủy B", nextKey("pr133_void_b_app")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const stVCAfterVoid = await readEntryState(vC.entry_id);
    assert.equal(stVCAfterVoid.intake_confirmation_status, "PENDING");
    assert.equal(stVCAfterVoid.transfer_source_entry_id, vA.entry_id);
    const { rows: [resolvedVC] } = await setup.query(
      "select hold_status, resolved_by_user_id, resolution_note from public.worker_identity_review_holds where hold_id = $1::uuid",
      [vC.reconciliation_hold_id],
    );
    assert.equal(resolvedVC.hold_status, "OPEN");
    assert.equal(resolvedVC.resolved_by_user_id, null);
    assert.match(resolvedVC.resolution_note ?? "", /^\[AUTO_ASSIGNED_SOLE_ACTIVE_SOURCE\]/);

    // Mark vA OFF -> vC auto-confirms immediately AND hold auto-closes to RESOLVED!
    await markEntryOff({ entryId: vA.entry_id, leaveReason: "vA nghỉ", reason: "Off vA" });
    const stVCConfirmed = await readEntryState(vC.entry_id);
    assert.equal(stVCConfirmed.intake_confirmation_status, "CONFIRMED");
    assert.ok(stVCConfirmed.intake_confirmed_at);
    const { rows: [closedVC] } = await setup.query(
      "select hold_status from public.worker_identity_review_holds where hold_id = $1::uuid",
      [vC.reconciliation_hold_id],
    );
    assert.equal(closedVC.hold_status, "RESOLVED");

    // 18b: Multi-hold barrier on same worker: 2 OPEN AMBIGUOUS holds (both PENDING, 0 CONFIRMED sources)
    // report other_open_holds_for_worker_count=1 and NEITHER auto-resolves!
    const wpMulti = await createWorkerProfile({ displayName: "Hoàng Đa Phiếu Chờ" });
    const mA = await attachProject({ actor: PM_A, workerId: wpMulti.workerId, projectId: PRJ_A, firstWorkDate: PREV_MONTH_HIST_DATE, recruiterId: REC_PM_A });
    const mB = await attachProject({ workerId: wpMulti.workerId, projectId: PRJ_B, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_B });
    const mC = await attachProject({ workerId: wpMulti.workerId, projectId: PRJ_C, firstWorkDate: TODAY_VN, recruiterId: REC_PM_C });
    // Attach mD on PRJ_A (today) while mA, mB, mC are all ON -> wait: mA is already PRJ_A, so mark mA OFF on YESTERDAY_VN first,
    // wait: marking mA OFF leaves mB CONFIRMED and auto-links mC to mB! Instead keep mB & mC & mD PENDING by having mA OFF after mD?
    // Attach mC (PRJ_C) and mD (PRJ_B -> already used); so use mB (PENDING on PRJ_B), mC (PENDING on PRJ_C), and mark mA OFF on YESTERDAY_VN:
    // Actually: attach mA (PRJ_A), mB (PRJ_B), mC (PRJ_C) -> then mark mA OFF (leaveDate = YESTERDAY_VN) -> mB confirms, mC auto-links mB.
    // Now attach mD (PRJ_A, TODAY_VN) -> mD sees 2 active cross-project ON (mB + mC) -> OPEN hold!
    // Mark mB OFF (leaveDate = YESTERDAY_VN? mC starts TODAY_VN, so leaveDate = TODAY_VN <= TODAY_VN) -> mC confirms & mD auto-links mC!
    // What if BOTH mC and mD are OPEN AMBIGUOUS holds simultaneously? Keep mA (PRJ_A, ON) + mB (PRJ_B, PENDING) + mC (PRJ_C, PENDING)
    // where mB is NOT linked to mA (by opening 2 holds on same worker with mB=PENDING & mC=PENDING):
    // Create m1 (PRJ_A), m2 (PRJ_B, PENDING linked to m1), m3 (PRJ_C, OPEN hold #1), then void m1 -> m2 gets SOURCE_ENTRY_VOIDED hold #2!
    // Now m2 & m3 are BOTH PENDING ON (neither CONFIRMED) -> both holds stay OPEN with other_open_holds_for_worker_count = 1!
    assert.ok(mA.entry_id && mB.entry_id && mC.entry_id);
    const crVoidMA = await serviceRpc(
      "direct_entry_create_change_request",
      [
        PM_A.auth,
        PM_A.app,
        JSON.stringify([{ entry_id: mA.entry_id, target_kind: "ENTRY_VOID", expected_version: 1, proposal: {} }]),
        "Hủy mA để giữ mB & mC đều PENDING",
        nextKey("pr133_void_ma"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    await serviceRpc(
      "direct_entry_approve_change_request",
      [ADMIN.auth, ADMIN.app, crVoidMA.request_id, 1, "Duyệt hủy mA", nextKey("pr133_void_ma_app")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal((await readEntryState(mB.entry_id)).intake_confirmation_status, "PENDING");
    assert.equal((await readEntryState(mC.entry_id)).intake_confirmation_status, "PENDING");

    const pagedMulti = await serviceRpc(
      "worker_identity_list_review_holds_paged",
      [ADMIN.app, "OPEN", 50, 0],
      ["uuid", "text", "integer", "integer"],
    );
    const holdMC = pagedMulti.items.find((h) => h.hold_id === mC.reconciliation_hold_id);
    assert.ok(holdMC, "mC AMBIGUOUS hold must stay OPEN when sole remaining cross-project ON (mB) is still PENDING");
    assert.equal(holdMC.other_open_holds_for_worker_count, 1);
    assert.equal(holdMC.active_cross_project_on_count, 1);

    // 18d: Sole remaining CONFIRMED ON source (including same-day transfer first_work_date = source.first_work_date) ->
    // auto-links transfer_source_entry_id, notifies that source's QLDA, resolves hold with [AUTO_ASSIGNED_SOLE_ACTIVE_SOURCE],
    // keeps target PENDING, and auto-confirms target once that sole source goes OFF!
    const wpSole = await createWorkerProfile({ displayName: "Hoàng Thị In Auto Sole" });
    const sCompal = await attachProject({ workerId: wpSole.workerId, projectId: PRJ_A, firstWorkDate: PREV_MONTH_HIST_DATE, recruiterId: REC_PM_A });
    const sVitalink = await attachProject({ actor: PM_B, workerId: wpSole.workerId, projectId: PRJ_B, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_B });
    const sActro = await attachProject({ workerId: wpSole.workerId, projectId: PRJ_C, firstWorkDate: TODAY_VN, recruiterId: REC_PM_C });
    assert.ok(sActro.reconciliation_hold_id, "Actro opens AMBIGUOUS hold while Compal & Vitalink are both ON");

    // Mark Compal OFF with leaveDate = YESTERDAY_VN (<= Vitalink first_work_date) -> Vitalink auto-confirms,
    // leaving Vitalink as the SOLE active CONFIRMED source -> Actro automatically links Vitalink,
    // notifies Vitalink's QLDA, and resolves the ambiguity hold while remaining PENDING!
    await markEntryOff({ entryId: sCompal.entry_id, effectiveDate: YESTERDAY_VN, leaveReason: "Compal nghỉ", reason: "Off Compal" });
    assert.equal((await readEntryState(sVitalink.entry_id)).intake_confirmation_status, "CONFIRMED");
    const stActroAfterSole = await readEntryState(sActro.entry_id);
    assert.equal(stActroAfterSole.intake_confirmation_status, "PENDING", "Actro stays PENDING waiting for Vitalink OFF");
    assert.equal(stActroAfterSole.transfer_source_entry_id, sVitalink.entry_id, "Actro must auto-link to sole active source Vitalink");
    const { rows: [soleHoldRow] } = await setup.query(
      "select hold_status, resolved_by_user_id, resolution_note from public.worker_identity_review_holds where hold_id = $1::uuid",
      [sActro.reconciliation_hold_id],
    );
    assert.equal(soleHoldRow.hold_status, "OPEN");
    assert.equal(soleHoldRow.resolved_by_user_id, null);
    assert.match(soleHoldRow.resolution_note ?? "", /^\[AUTO_ASSIGNED_SOLE_ACTIVE_SOURCE\]/);

    // Paged list returns target_transfer_source_entry_id + per-source entry_version & submission_id
    const solePaged = await serviceRpc(
      "worker_identity_list_review_holds_paged",
      [ADMIN.app, "OPEN", 50, 0],
      ["uuid", "text", "integer", "integer"],
    );
    const soleHoldItem = solePaged.items.find((h) => h.hold_id === sActro.reconciliation_hold_id);
    assert.ok(soleHoldItem, "Sole-source auto-reminded hold must remain visible in OPEN list");
    assert.equal(soleHoldItem.target_transfer_source_entry_id, sVitalink.entry_id);
    const vitalinkSrc = soleHoldItem.source_entries.find((s) => s.entry_id === sVitalink.entry_id);
    assert.ok(vitalinkSrc && vitalinkSrc.entry_version >= 1 && vitalinkSrc.submission_id, "Source entry must expose entry_version & submission_id for direct BoD actions");
    const { rows: [soleNotifCount] } = await setup.query(
      "select count(*)::int as cnt from public.worker_identity_transfer_notifications where source_entry_id = $1::uuid and target_entry_id = $2::uuid and resolved_at is null",
      [sVitalink.entry_id, sActro.entry_id],
    );
    assert.ok(soleNotifCount.cnt >= 1, "Vitalink QLDA must receive an active transfer-off notification");

    // 18e: leave_date guard — offboarding an older project CANNOT pick leave_date > next active project's first_work_date,
    // while same-day leave_date = next.first_work_date is ALLOWED!
    const wpGuard = await createWorkerProfile({ displayName: "Chu Thị Mị Leave Guard" });
    const gOld = await attachProject({ workerId: wpGuard.workerId, projectId: PRJ_A, firstWorkDate: PREV_MONTH_HIST_DATE, recruiterId: REC_PM_A });
    const gNew = await attachProject({ workerId: wpGuard.workerId, projectId: PRJ_B, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_B });
    // Attempting to mark gOld OFF with effectiveDate = TODAY_VN (> YESTERDAY_VN) MUST fail closed with 23P01 worker_closed_episode_overlap!
    await assert.rejects(
      () => markEntryOff({ entryId: gOld.entry_id, effectiveDate: TODAY_VN, leaveReason: "Chọn quá ngày vào đợt mới", reason: "Invalid future overlap" }),
      (err) => err?.code === "23P01" && /worker_closed_episode_overlap/i.test(String(err?.message ?? "")),
      "Offboarding with leave_date > next active episode first_work_date must be rejected",
    );
    // Same-day effectiveDate = YESTERDAY_VN (= gNew.first_work_date) succeeds and auto-confirms gNew!
    await markEntryOff({ entryId: gOld.entry_id, effectiveDate: YESTERDAY_VN, leaveReason: "Nghỉ đúng ngày sang dự án mới", reason: "Valid same-day leave" });
    assert.equal((await readEntryState(gNew.entry_id)).intake_confirmation_status, "CONFIRMED");

    // Now Vitalink's QLDA marks Vitalink OFF (on TODAY_VN = Actro.first_work_date) -> Actro auto-confirms AND hold auto-closes!
    await markEntryOff({ actor: PM_B, entryId: sVitalink.entry_id, effectiveDate: TODAY_VN, leaveReason: "Vitalink báo nghỉ", reason: "Off Vitalink" });
    const stActroConfirmed = await readEntryState(sActro.entry_id);
    assert.equal(stActroConfirmed.intake_confirmation_status, "CONFIRMED");
    assert.ok(stActroConfirmed.intake_confirmed_at);
    const { rows: [soleHoldClosed] } = await setup.query(
      "select hold_status from public.worker_identity_review_holds where hold_id = $1::uuid",
      [sActro.reconciliation_hold_id],
    );
    assert.equal(soleHoldClosed.hold_status, "RESOLVED");

    // 18c: Historical legacy multi-CONFIRMED ON cleanup idempotency (Migration #375 Step 4a)
    // Simulate 2 legacy pre-08/12 CONFIRMED ON episodes (by forcing older ep2 CONFIRMED directly under sync GUC),
    // re-run the Migration #375 DO block twice, and verify older ep1 is auto-OFFed (leave_date = ep2.first_work_date - 1)
    // while newest ep2 stays ON and replay is a clean no-op.
    const wpLeg = await createWorkerProfile({ displayName: "Trần Tồn Đọng Lịch Sử" });
    const legOld = await attachProject({ workerId: wpLeg.workerId, projectId: PRJ_A, firstWorkDate: PREV_MONTH_HIST_DATE, recruiterId: REC_PM_A });
    const legNew = await attachProject({ workerId: wpLeg.workerId, projectId: PRJ_B, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_B });
    await setup.query(
      `do $$
       begin
         perform pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);
         update public.direct_entries
            set intake_confirmation_status = 'CONFIRMED',
                intake_confirmed_at = now(),
                transfer_source_entry_id = null
          where entry_id = '${legNew.entry_id}'::uuid;
         perform pg_catalog.set_config('app.worker_identity_transfer_sync', '', true);
       end $$;`,
    );
    assert.equal((await readEntryState(legOld.entry_id)).latest_status, "ON");
    assert.equal((await readEntryState(legNew.entry_id)).latest_status, "ON");

    const mig375Sql = await readFile(
      path.join(MIGRATION_DIR, "20261220203000_review_holds_auto_resolve_and_operator_context.sql"),
      "utf8",
    );
    const doIdx = mig375Sql.indexOf("do $do$");
    assert.ok(doIdx >= 0, "Migration #375 DO block must exist");
    const mig375DoBlock = mig375Sql.slice(doIdx);

    // Run twice to verify both cleanup behavior and strict idempotency
    await setup.query(mig375DoBlock);
    await setup.query(mig375DoBlock);

    const stLegOld = await readEntryState(legOld.entry_id);
    const stLegNew = await readEntryState(legNew.entry_id);
    assert.equal(stLegOld.latest_status, "OFF", "Older legacy CONFIRMED ON episode must be auto-OFFed");
    assert.equal(stLegNew.latest_status, "ON", "Latest legacy CONFIRMED ON episode must remain ON");
    const { rows: [offEv] } = await setup.query(
      `select leave_date::text, leave_reason_text
         from public.direct_entry_employment_status_events
        where entry_id = $1::uuid and status = 'OFF'
        order by version desc limit 1`,
      [legOld.entry_id],
    );
    assert.ok(offEv, "OFF status event must be recorded for older legacy episode");
    assert.match(offEv.leave_reason_text, /^\[AUTO_OFF_LEGACY_DUPLICATE_ON\]/);
    assert.ok(offEv.leave_date < YESTERDAY_VN, `Expected leave_date (${offEv.leave_date}) < kept first_work_date (${YESTERDAY_VN})`);
  });

  it("16. UAT Hotfix: Vietnamese accent-insensitive fuzzy search, exact CCCD/code, offboarded counts & pre-pagination only_unattached", async () => {
    // Direct fold helper checks under LC_CTYPE='C'
    for (const [input, expected] of [
      ["Nguyễn Văn Ánh", "nguyen van anh"],
      ["ĐẶNG THỊ PHƯỢNG", "dang thi phuong"],
      ["  Lê   Đức   Thọ  ", "le duc tho"],
      ["Trần Quốc Toản", "tran quoc toan"],
    ]) {
      const folded = await serviceRpc("worker_identity_fold_vietnamese", [input], ["text"]);
      assert.equal(folded, expected, `worker_identity_fold_vietnamese(${JSON.stringify(input)})`);
    }

    // Create 1 unattached (0-episode) worker first with an older updated_at
    const unattachedWp = await createWorkerProfile({ displayName: "Trần Quốc Toản Chưa Gắn" });
    await setup.query(
      "update public.worker_profiles set updated_at = now() - interval '30 days' where worker_id = $1::uuid",
      [unattachedWp.workerId],
    );

    // Create accented offboarded worker (0 ON, 1 OFF) + accented active worker (1 ON, 0 OFF)
    const offWp = await createWorkerProfile({ displayName: "Nguyễn Văn Ánh" });
    const offEntry = await attachProject({
      workerId: offWp.workerId,
      projectId: PRJ_A,
      firstWorkDate: PREV_MONTH_HIST_DATE,
      recruiterId: REC_PM_A,
    });
    await markEntryOff({ entryId: offEntry.entry_id, leaveReason: "Nghỉ việc", reason: "Offboard search test" });

    const activeWp = await createWorkerProfile({ displayName: "Đặng Thị Phượng" });
    await attachProject({
      workerId: activeWp.workerId,
      projectId: PRJ_A,
      firstWorkDate: TODAY_VN,
      recruiterId: REC_PM_A,
    });

    // Create 30 MORE attached workers updated AFTER unattachedWp so unattachedWp is past page_size=25
    for (let i = 0; i < 30; i += 1) {
      const filler = await createWorkerProfile({ displayName: `Công Nhân Đã Gắn ${String(i + 1).padStart(2, "0")}` });
      await attachProject({
        workerId: filler.workerId,
        projectId: PRJ_A,
        firstWorkDate: TODAY_VN,
        recruiterId: REC_PM_A,
      });
    }

    // Accentless + mixed-case + extra-whitespace fuzzy token search -> Nguyễn Văn Ánh (OFF worker still returned!)
    for (const q of ["nguyen van anh", "NGUYEN   ANH", "Nguyễn Ánh"]) {
      const res = await serviceRpc(
        "worker_identity_search_profiles_v2",
        [ADMIN.auth, ADMIN.app, q, null, null, 20, 0, false, TODAY_VN],
        ["uuid", "uuid", "text", "text", "text", "integer", "integer", "boolean", "date"],
      );
      const hit = res.items.find((x) => x.worker_id === offWp.workerId);
      assert.ok(hit, `Query ${JSON.stringify(q)} must match Nguyễn Văn Ánh`);
      assert.equal(hit.episode_count, 1);
      assert.equal(hit.active_episode_count, 0);
      assert.equal(hit.off_episode_count, 1);
      assert.equal(hit.national_id, offWp.cccd, "Intake admin must receive unmasked national_id");
    }

    // đ/Đ folding -> Đặng Thị Phượng (1 ON, 0 OFF)
    const dangRes = await serviceRpc(
      "worker_identity_search_profiles_v2",
      [ADMIN.auth, ADMIN.app, "dang phuong", null, null, 20, 0, false, TODAY_VN],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer", "boolean", "date"],
    );
    const dangHit = dangRes.items.find((x) => x.worker_id === activeWp.workerId);
    assert.ok(dangHit, "Query 'dang phuong' must match Đặng Thị Phượng");
    assert.equal(dangHit.episode_count, 1);
    assert.equal(dangHit.active_episode_count, 1);
    assert.equal(dangHit.off_episode_count, 0);

    // Exact CCCD, NLD-, and hrp- queries all match accurately
    for (const exactQ of [offWp.cccd, offWp.workerCode, offEntry.employee_code]) {
      const res = await serviceRpc(
        "worker_identity_search_profiles_v2",
        [ADMIN.auth, ADMIN.app, exactQ, null, null, 20, 0, false, TODAY_VN],
        ["uuid", "uuid", "text", "text", "text", "integer", "integer", "boolean", "date"],
      );
      assert.equal(res.total, 1, `Exact query ${exactQ} must match 1 worker`);
      assert.equal(res.items[0].worker_id, offWp.workerId);
    }

    // Pre-pagination only_unattached=true MUST find unattachedWp on page 1 (page_size=25) despite 30+ newer attached workers
    const unattachedRes = await serviceRpc(
      "worker_identity_search_profiles_v2",
      [ADMIN.auth, ADMIN.app, null, null, null, 25, 0, true, TODAY_VN],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer", "boolean", "date"],
    );
    assert.ok(unattachedRes.items.every((x) => x.episode_count === 0), "only_unattached must return strictly 0-episode profiles");
    const foundUnattached = unattachedRes.items.find((x) => x.worker_id === unattachedWp.workerId);
    assert.ok(foundUnattached, "0-episode worker positioned past 30 attached workers must appear on page 1 when only_unattached=true");
    assert.equal(foundUnattached.active_episode_count, 0);
    assert.equal(foundUnattached.off_episode_count, 0);
  });

  it("17. UAT Hotfix R2 (T0 Bugs #1-#3): fail-closed hold scope/CCCD, partial-merge OPEN hold + direct-close guard, and post-resolve worker account auto-link", async () => {
    // Verify internal trigger guards stay SECURITY DEFINER + 0 EXECUTE (including service_role) + 1 overload
    for (const sig of [
      "public.worker_identity__trg_review_holds_guard()",
      "public.worker_identity__trg_worker_profiles_guard()",
    ]) {
      const { rows: [fn] } = await setup.query(
        `select p.prosecdef,
                p.proconfig,
                pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
           from pg_catalog.pg_proc p
          where p.oid = $1::pg_catalog.regprocedure`,
        [sig],
      );
      assert.ok(fn, `Internal trigger fn missing: ${sig}`);
      assert.equal(fn.prosecdef, true);
      assert.ok(fn.proconfig?.includes("search_path=pg_catalog, public"));
      assert.equal(fn.pub_exec, false);
      assert.equal(fn.anon_exec, false);
      assert.equal(fn.auth_exec, false);
      assert.equal(fn.svc_exec, false);
    }

    async function seedLegacyEntry({ cccd, projectId, firstWorkDate, displayName, dob = "1993-04-12" }) {
      const candId = nextUuid();
      const subId = nextUuid();
      const entryId = nextUuid();
      const reasonId = nextUuid();
      const empCode = `hrp-2025-${String(850000 + seq++).padStart(6, "0")}`;
      await setup.query("begin");
      try {
        await setup.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
        await setup.query(
          `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at)
           values ($1::uuid, $2::uuid, 'SUBMITTED', now())`,
          [subId, ADMIN.app],
        );
        await setup.query(
          `insert into public.direct_entries (
             entry_id, submission_id, candidate_id, created_by_user_id,
             project_id, first_work_date, employee_code, worker_details,
             recruiter_id, team_id, provider_type, labor_type, version,
             intake_confirmation_status, intake_confirmed_at
           ) values (
             $1::uuid, $2::uuid, $3::uuid, $4::uuid,
             $5, $6::date, $7, $8::jsonb,
             $9::uuid, $10::uuid, 'hrp', 'TEMPORARY', 1,
             'CONFIRMED', now()
           )`,
          [
            entryId,
            subId,
            candId,
            ADMIN.app,
            projectId,
            firstWorkDate,
            empCode,
            JSON.stringify({
              display_name: displayName,
              national_id: cccd ? { state: "provided", value: cccd } : { state: "omitted" },
              date_of_birth: dob ? { state: "provided", value: dob } : { state: "omitted" },
              gender: { state: "provided", value: "MALE" },
              phone: { state: "provided", value: "0915000111" },
              address: { state: "provided", value: "Hà Nội" },
            }),
            REC_PM_A,
            TEAM_MAIN,
          ],
        );
        await setup.query("commit");
      } catch (err) {
        await setup.query("rollback").catch(() => {});
        throw err;
      }
      await setup.query(
        `insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text)
         values ($1::uuid, $2::uuid, 'Seed R2 legacy status')`,
        [reasonId, ADMIN.app],
      );
      await setup.query(
        `insert into public.direct_entry_employment_status_events (
           entry_id, status, effective_date, version, actor_user_id, reason_id
         ) values ($1::uuid, 'ON', $2::date, 1, $3::uuid, $4::uuid)`,
        [entryId, firstWorkDate, ADMIN.app, reasonId],
      );
      return { entryId, empCode };
    }

    async function seedActiveWorkerAccount(cccd, displayName) {
      const authId = nextUuid();
      const appUserId = nextUuid();
      const workerAccountId = nextUuid();
      const loginCode = `nld_${sha256(`r2_${cccd}_${seq++}`).slice(0, 32)}`;
      await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
        authId,
        `${loginCode}@worker.hrpartner.local`,
      ]);
      await setup.query(
        `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
         values ($1::uuid, $2::uuid, $3, true, true, 1)`,
        [appUserId, authId, displayName],
      );
      await setup.query(
        `insert into public.worker_accounts (
           worker_account_id, cccd_normalized, cccd_last4, internal_login_code,
           app_user_id, display_name, account_state, activated_at
         ) values ($1::uuid, $2, $3, $4, $5::uuid, $6, 'ACTIVE', now())`,
        [workerAccountId, cccd, cccd.slice(-4), loginCode, appUserId, displayName],
      );
      return { workerAccountId, appUserId, authId };
    }

    const reconcileCasts = [
      "uuid", "uuid", "uuid[]", "text", "uuid", "text", "date", "text", "text", "text", "date", "text", "text",
    ];

    // --- Bug #1: Fail-closed scope & CCCD verification (3-valued NULL & mismatched CCCD rejected) ---
    const b1Cccd = nextCccd();
    const b1OtherCccd = nextCccd();
    const b1InScope = await seedLegacyEntry({ cccd: b1Cccd, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, displayName: "Bug1 Trong Phieu" });
    const b1OutNullCccd = await seedLegacyEntry({ cccd: null, projectId: PRJ_B, firstWorkDate: TODAY_VN, displayName: "Bug1 Ngoai Phieu Null CCCD" });
    const b1OutDiffCccd = await seedLegacyEntry({ cccd: b1OtherCccd, projectId: PRJ_C, firstWorkDate: TODAY_VN, displayName: "Bug1 Ngoai Phieu Khac CCCD" });
    const b1OutSameCccd = await seedLegacyEntry({ cccd: b1Cccd, projectId: PRJ_B, firstWorkDate: PREV_MONTH_HIST_DATE, displayName: "Bug1 Ngoai Phieu Cung CCCD" });
    const { rows: [b1Hold] } = await setup.query(
      `insert into public.worker_identity_review_holds (
         national_id_normalized, hold_status, hold_reason, source_entry_ids
       ) values ($1, 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$2::uuid])
       returning hold_id::text`,
      [b1Cccd, b1InScope.entryId],
    );

    for (const badEntry of [b1OutNullCccd, b1OutDiffCccd, b1OutSameCccd]) {
      await expectRpcError(
        "worker_identity_reconcile_legacy_hold",
        [
          ADMIN.app, b1Hold.hold_id, [b1InScope.entryId, badEntry.entryId], "CREATE_NEW", null,
          "Bug1 Canonical", "1993-04-12", "MALE", null, null, null, null, "Attempt out-of-scope entry",
        ],
        reconcileCasts,
        "22023",
        /REVIEW_HOLD_RESOLUTION_INVALID/,
      );
    }

    // Verify 0 profile/link mutations & hold stays OPEN
    const { rows: [b1ProfCnt] } = await setup.query(
      "select count(*)::int as cnt from public.worker_profiles where national_id_normalized = $1",
      [b1Cccd],
    );
    assert.equal(b1ProfCnt.cnt, 0, "Bug #1 rejection must create 0 worker_profiles");
    for (const e of [b1InScope, b1OutNullCccd, b1OutDiffCccd, b1OutSameCccd]) {
      assert.equal((await readEntryState(e.entryId)).worker_id, null, "Bug #1 rejection must mutate 0 entry worker_ids");
    }
    const { rows: [b1HoldRow] } = await setup.query(
      "select hold_status from public.worker_identity_review_holds where hold_id = $1::uuid",
      [b1Hold.hold_id],
    );
    assert.equal(b1HoldRow.hold_status, "OPEN", "Bug #1 hold must remain OPEN");

    // Clean up Bug #1 hold via valid reconcile of in-scope entry only
    const b1Clean = await serviceRpc(
      "worker_identity_reconcile_legacy_hold",
      [
        ADMIN.app, b1Hold.hold_id, [b1InScope.entryId], "CREATE_NEW", null,
        "Bug1 Canonical", "1993-04-12", "MALE", null, null, null, null, "Valid in-scope reconcile",
      ],
      reconcileCasts,
    );
    assert.equal(b1Clean.hold_status, "RESOLVED");
    assert.equal(b1Clean.remaining_count, 0);

    // --- Bug #2: Partial reconcile keeps hold OPEN + existing_canonical_worker_code + direct close PT409 ---
    const b2Cccd = nextCccd();
    const b2E1 = await seedLegacyEntry({ cccd: b2Cccd, projectId: PRJ_A, firstWorkDate: PREV_MONTH_HIST_DATE, displayName: "Bug2 Dot 1" });
    const b2E2 = await seedLegacyEntry({ cccd: b2Cccd, projectId: PRJ_B, firstWorkDate: TODAY_VN, displayName: "Bug2 Dot 2" });
    const { rows: [b2Hold] } = await setup.query(
      `insert into public.worker_identity_review_holds (
         national_id_normalized, hold_status, hold_reason, source_entry_ids, created_at
       ) values ($1, 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$2::uuid, $3::uuid], now() + interval '10 seconds')
       returning hold_id::text`,
      [b2Cccd, b2E1.entryId, b2E2.entryId],
    );

    // Reconcile ONLY [E1] -> E1 gets NLD-, hold stays OPEN with remaining_entry_ids = [E2]
    const b2Part1 = await serviceRpc(
      "worker_identity_reconcile_legacy_hold",
      [
        ADMIN.app, b2Hold.hold_id, [b2E1.entryId], "CREATE_NEW", null,
        "Nguyễn Văn Phần 1", "1994-05-10", "MALE", "0915111222", "Hà Nội", null, null, "Xác minh đợt 1 trước",
      ],
      reconcileCasts,
    );
    assert.equal(b2Part1.ok, true);
    assert.equal(b2Part1.hold_status, "OPEN");
    assert.match(b2Part1.worker_code, /^NLD-\d{7,}$/);
    assert.equal(b2Part1.created_profile, true);
    assert.equal(b2Part1.attached_count, 1);
    assert.deepEqual(b2Part1.attached_entry_ids, [b2E1.entryId]);
    assert.deepEqual(b2Part1.remaining_entry_ids, [b2E2.entryId]);
    assert.equal(b2Part1.remaining_count, 1);
    assert.equal(b2Part1.account_links_created_count, 0);
    assert.equal(b2Part1.resolved_at, null);
    assert.equal(b2Part1.resolved_by_user_id, null);
    assert.match(b2Part1.resolution_note, /^\[RECONCILE_PARTIAL\]/);
    assert.equal((await readEntryState(b2E1.entryId)).worker_id, b2Part1.worker_id);
    assert.equal((await readEntryState(b2E2.entryId)).worker_id, null);

    // list_review_holds_paged returns existing_canonical_worker_id & existing_canonical_worker_code === NLD-...
    const b2Listed = await serviceRpc(
      "worker_identity_list_review_holds_paged",
      [ADMIN.app, "OPEN", 50, 0],
      ["uuid", "text", "integer", "integer"],
    );
    const b2Item = b2Listed.items.find((x) => x.hold_id === b2Hold.hold_id);
    assert.ok(b2Item, "Partially reconciled hold must remain in OPEN review holds list");
    assert.equal(b2Item.hold_status, "OPEN");
    assert.deepEqual(b2Item.source_entry_ids, [b2E2.entryId]);
    assert.equal(b2Item.existing_canonical_worker_id, b2Part1.worker_id);
    assert.equal(b2Item.existing_canonical_worker_code, b2Part1.worker_code);

    // KEPT_PENDING still works cleanly on partially reconciled hold
    const b2Kept = await serviceRpc(
      "worker_identity_resolve_review_hold",
      [ADMIN.app, b2Hold.hold_id, "KEPT_PENDING", "Chờ xác minh đợt 2", false],
      ["uuid", "uuid", "text", "text", "boolean"],
    );
    assert.equal(b2Kept.hold_status, "OPEN");

    // Direct RESOLVED and DISMISSED MUST reject with PT409 REVIEW_HOLD_LEGACY_UNRESOLVED while E2 remains unlinked
    for (const directRes of ["RESOLVED", "DISMISSED"]) {
      await expectRpcError(
        "worker_identity_resolve_review_hold",
        [ADMIN.app, b2Hold.hold_id, directRes, `Attempt direct ${directRes}`, false],
        ["uuid", "uuid", "text", "text", "boolean"],
        "PT409",
        /REVIEW_HOLD_LEGACY_UNRESOLVED/,
      );
    }

    // Reconcile [E2] via USE_EXISTING -> hold becomes RESOLVED, remaining_count === 0
    const b2Part2 = await serviceRpc(
      "worker_identity_reconcile_legacy_hold",
      [
        ADMIN.app, b2Hold.hold_id, [b2E2.entryId], "USE_EXISTING", b2Part1.worker_id,
        null, null, null, null, null, null, null, "Xác minh nốt đợt 2",
      ],
      reconcileCasts,
    );
    assert.equal(b2Part2.ok, true);
    assert.equal(b2Part2.hold_status, "RESOLVED");
    assert.equal(b2Part2.worker_id, b2Part1.worker_id);
    assert.equal(b2Part2.worker_code, b2Part1.worker_code);
    assert.equal(b2Part2.created_profile, false);
    assert.equal(b2Part2.attached_count, 1);
    assert.deepEqual(b2Part2.remaining_entry_ids, []);
    assert.equal(b2Part2.remaining_count, 0);
    assert.equal((await readEntryState(b2E2.entryId)).worker_id, b2Part1.worker_id);

    // --- Bug #3a: Full reconcile auto-links unlinked E1 AFTER hold becomes RESOLVED while preserving REVOKED E2 ---
    const b3aCccd = nextCccd();
    const b3aAcc = await seedActiveWorkerAccount(b3aCccd, "Tài Khoản Bug3A");
    const b3aE1 = await seedLegacyEntry({ cccd: b3aCccd, projectId: PRJ_A, firstWorkDate: PREV_MONTH_HIST_DATE, displayName: "Bug3A Dot 1" });
    const b3aE2 = await seedLegacyEntry({ cccd: b3aCccd, projectId: PRJ_B, firstWorkDate: TODAY_VN, displayName: "Bug3A Dot 2" });
    await setup.query(
      `insert into public.worker_account_entry_links (
         worker_account_id, entry_id, link_state, verified_cccd_snapshot, verified_entry_version,
         verified_at, verified_by_app_user_id, revoked_at, revoked_by_app_user_id, revocation_reason
       ) values ($1::uuid, $2::uuid, 'REVOKED', $3, 1, now() - interval '1 day', $4::uuid, now(), $4::uuid, 'Thu hồi trước khi gộp')`,
      [b3aAcc.workerAccountId, b3aE2.entryId, b3aCccd, ADMIN.app],
    );
    const { rows: [b3aHold] } = await setup.query(
      `insert into public.worker_identity_review_holds (
         national_id_normalized, hold_status, hold_reason, source_entry_ids
       ) values ($1, 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$2::uuid, $3::uuid])
       returning hold_id::text`,
      [b3aCccd, b3aE1.entryId, b3aE2.entryId],
    );

    const b3aRes = await serviceRpc(
      "worker_identity_reconcile_legacy_hold",
      [
        ADMIN.app, b3aHold.hold_id, [b3aE1.entryId, b3aE2.entryId], "CREATE_NEW", null,
        "Tài Khoản Bug3A", "1995-02-02", "MALE", null, null, null, null, "Gộp cả 2 đợt với 1 REVOKED",
      ],
      reconcileCasts,
    );
    assert.equal(b3aRes.hold_status, "RESOLVED");
    assert.equal(b3aRes.remaining_count, 0);
    assert.equal(b3aRes.account_links_created_count, 1, "Only unlinked E1 gets auto-linked; REVOKED E2 must NOT revive");

    const { rows: b3aLinksE1 } = await setup.query(
      "select worker_account_id::text, link_state from public.worker_account_entry_links where entry_id = $1::uuid",
      [b3aE1.entryId],
    );
    assert.equal(b3aLinksE1.length, 1);
    assert.equal(b3aLinksE1[0].worker_account_id, b3aAcc.workerAccountId);
    assert.equal(b3aLinksE1[0].link_state, "VERIFIED");

    const { rows: b3aLinksE2 } = await setup.query(
      "select link_state, revoked_at from public.worker_account_entry_links where entry_id = $1::uuid",
      [b3aE2.entryId],
    );
    assert.equal(b3aLinksE2.length, 1, "REVOKED E2 must NOT get a duplicate VERIFIED link");
    assert.equal(b3aLinksE2[0].link_state, "REVOKED");
    assert.ok(b3aLinksE2[0].revoked_at);

    // --- Bug #3b: Partial [E1] creates 0 links while OPEN, then [E2] via USE_EXISTING creates VERIFIED links for BOTH E1 & E2 ---
    const b3bCccd = nextCccd();
    const b3bAcc = await seedActiveWorkerAccount(b3bCccd, "Tài Khoản Bug3B");
    const b3bE1 = await seedLegacyEntry({ cccd: b3bCccd, projectId: PRJ_A, firstWorkDate: PREV_MONTH_HIST_DATE, displayName: "Bug3B Dot 1" });
    const b3bE2 = await seedLegacyEntry({ cccd: b3bCccd, projectId: PRJ_B, firstWorkDate: TODAY_VN, displayName: "Bug3B Dot 2" });
    const { rows: [b3bHold] } = await setup.query(
      `insert into public.worker_identity_review_holds (
         national_id_normalized, hold_status, hold_reason, source_entry_ids
       ) values ($1, 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$2::uuid, $3::uuid])
       returning hold_id::text`,
      [b3bCccd, b3bE1.entryId, b3bE2.entryId],
    );

    const b3bPart1 = await serviceRpc(
      "worker_identity_reconcile_legacy_hold",
      [
        ADMIN.app, b3bHold.hold_id, [b3bE1.entryId], "CREATE_NEW", null,
        "Tài Khoản Bug3B", "1996-06-06", "FEMALE", null, null, null, null, "Partial 1",
      ],
      reconcileCasts,
    );
    assert.equal(b3bPart1.hold_status, "OPEN");
    assert.equal(b3bPart1.remaining_count, 1);
    assert.equal(b3bPart1.account_links_created_count, 0);
    const { rows: b3bLinksMid } = await setup.query(
      "select link_state from public.worker_account_entry_links where entry_id = any($1::uuid[])",
      [[b3bE1.entryId, b3bE2.entryId]],
    );
    assert.equal(b3bLinksMid.length, 0, "0 account links while legacy hold remains OPEN");

    const b3bPart2 = await serviceRpc(
      "worker_identity_reconcile_legacy_hold",
      [
        ADMIN.app, b3bHold.hold_id, [b3bE2.entryId], "USE_EXISTING", b3bPart1.worker_id,
        null, null, null, null, null, null, null, "Partial 2 completes",
      ],
      reconcileCasts,
    );
    assert.equal(b3bPart2.hold_status, "RESOLVED");
    assert.equal(b3bPart2.remaining_count, 0);
    assert.equal(b3bPart2.account_links_created_count, 2, "Completing partial reconcile must auto-link BOTH E1 and E2");
    const { rows: b3bLinksEnd } = await setup.query(
      `select entry_id::text, worker_account_id::text, link_state
         from public.worker_account_entry_links
        where entry_id = any($1::uuid[])
        order by entry_id asc`,
      [[b3bE1.entryId, b3bE2.entryId]],
    );
    assert.equal(b3bLinksEnd.length, 2);
    for (const row of b3bLinksEnd) {
      assert.equal(row.worker_account_id, b3bAcc.workerAccountId);
      assert.equal(row.link_state, "VERIFIED");
    }

    // --- Bug #3c: Partial [E1] -> remaining [E2] voided -> direct RESOLVED/DISMISSED also auto-links E1 ---
    const b3cCccd = nextCccd();
    const b3cAcc = await seedActiveWorkerAccount(b3cCccd, "Tài Khoản Bug3C Voided");
    const b3cE1 = await seedLegacyEntry({ cccd: b3cCccd, projectId: PRJ_A, firstWorkDate: PREV_MONTH_HIST_DATE, displayName: "Bug3C Dot 1" });
    const b3cE2 = await seedLegacyEntry({ cccd: b3cCccd, projectId: PRJ_B, firstWorkDate: TODAY_VN, displayName: "Bug3C Dot 2 Void" });
    const { rows: [b3cHold] } = await setup.query(
      `insert into public.worker_identity_review_holds (
         national_id_normalized, hold_status, hold_reason, source_entry_ids
       ) values ($1, 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$2::uuid, $3::uuid])
       returning hold_id::text`,
      [b3cCccd, b3cE1.entryId, b3cE2.entryId],
    );

    const b3cPart1 = await serviceRpc(
      "worker_identity_reconcile_legacy_hold",
      [
        ADMIN.app, b3cHold.hold_id, [b3cE1.entryId], "CREATE_NEW", null,
        "Tài Khoản Bug3C", "1997-07-07", "MALE", null, null, null, null, "Partial before void",
      ],
      reconcileCasts,
    );
    assert.equal(b3cPart1.hold_status, "OPEN");
    assert.equal(b3cPart1.account_links_created_count, 0);

    // Void remaining E2 (bypass edit-history version guard directly as test fixture), then close hold via RESOLVED
    await setup.query(
      "update public.direct_entries set voided_at = now(), voided_by_user_id = $2::uuid, version = version + 1 where entry_id = $1::uuid",
      [b3cE2.entryId, ADMIN.app],
    );
    const b3cClosed = await serviceRpc(
      "worker_identity_resolve_review_hold",
      [ADMIN.app, b3cHold.hold_id, "RESOLVED", "Đợt 2 đã huỷ, đóng phiếu", false],
      ["uuid", "uuid", "text", "text", "boolean"],
    );
    assert.equal(b3cClosed.hold_status, "RESOLVED");
    const { rows: b3cLinks } = await setup.query(
      "select worker_account_id::text, link_state from public.worker_account_entry_links where entry_id = $1::uuid",
      [b3cE1.entryId],
    );
    assert.equal(b3cLinks.length, 1, "Closing partially-reconciled hold after voiding remaining E2 must auto-link E1");
    assert.equal(b3cLinks[0].worker_account_id, b3cAcc.workerAccountId);
    assert.equal(b3cLinks[0].link_state, "VERIFIED");
  });
});
