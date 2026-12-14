/**
 * Đợt 2 Worker Attendance — Production Migration, Storage Recovery & Real PG18 Concurrency Suite.
 *
 * Boots an isolated PostgreSQL 18 cluster (`initdb` + `pg_ctl`), runs `runMigrationApply`
 * over `supabase/migrations/` (including PR #66 Phase 1 + `20261201170000_worker_attendance_dot2.sql`),
 * and verifies:
 *   - Suites 1–6: Episode eligibility, effective-date status, non-superseded & voided_at,
 *     exact unrounded Haversine (199.9m / 200.0m / 200.1m), overnight shift & >16h auto-close,
 *     mid-shift project lock, separate immutable tables & Mock S3 staging 1-day lifecycle (4e/4f/4g),
 *     60-day purge vs LEGAL_HOLD, HR vs QLDA scope & strict ACL boundary, and T1A PR #66
 *     lock/reset/revoke + 2-connection PG concurrency locks (6d/6e).
 *   - Suite 7a: CopyObject -> account locked / process crash before DB write -> 0 events, active/ cleaned.
 *   - Suite 7b: DB committed -> lost response -> inspect keeps active/ -> retry returns exact REPLAY_CONFIRMED + valid photo.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";
import sharp from "sharp";

import {
  handleWorkerAttendanceGetContext,
  handleWorkerAttendancePhoto,
  handleWorkerAttendancePunch,
} from "../src/lib/worker-attendance/api.ts";
import { createWorkerAttendanceRepository } from "../src/lib/worker-attendance/repository.ts";
import { runMigrationApply, WORKER_ATTENDANCE_MIGRATION_NAME } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

const PRJ_ALPHA = "prj_dot2_alpha";
const PRJ_BETA = "prj_dot2_beta";
const PRJ_UNCONFIRMED = "prj_dot2_unconfirmed";
const PRJ_INACTIVE = "prj_dot2_inactive";

const ALPHA_LAT = 21.028511;
const ALPHA_LON = 105.804817;
const BETA_LAT = 10.776889;
const BETA_LON = 106.700806;

const VALID_JPEG = await sharp({
  create: { width: 8, height: 8, channels: 3, background: { r: 22, g: 118, b: 196 } },
})
  .jpeg({ quality: 80 })
  .toBuffer();
const VALID_JPEG_SHA = createHash("sha256").update(VALID_JPEG).digest("hex");

let seq = 1;
let cccdSeq = 1;
function nextUuid() {
  return `b8400000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function nextKey(prefix = "dot2") {
  return `${prefix}_${seq++}`;
}
function nextCccd() {
  return `001096${String(cccdSeq++).padStart(6, "0")}`;
}
function sha256(val) {
  return createHash("sha256").update(String(val), "utf8").digest("hex");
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
function runBin(file, args, { ignoreOutput = false } = {}) {
  const result = spawnSync(file, args, {
    encoding: "utf8",
    windowsHide: true,
    ...(ignoreOutput ? { stdio: "ignore" } : {}),
  });
  assert.equal(
    result.status,
    0,
    `${path.basename(file)} failed:\n${result.stderr || result.stdout}`,
  );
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
function destinationPoint(latDeg, lonDeg, distanceMeters, bearingRad = Math.PI / 4) {
  const R = 6371000.0;
  const delta = distanceMeters / R;
  const lat1 = (latDeg * Math.PI) / 180;
  const lon1 = (lonDeg * Math.PI) / 180;
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(delta) +
      Math.cos(lat1) * Math.sin(delta) * Math.cos(bearingRad),
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(bearingRad) * Math.sin(delta) * Math.cos(lat1),
      Math.cos(delta) - Math.sin(lat1) * Math.sin(lat2),
    );
  return {
    latitude: (lat2 * 180) / Math.PI,
    longitude: (lon2 * 180) / Math.PI,
  };
}
function addIsoSeconds(iso, seconds) {
  return new Date(Date.parse(iso) + seconds * 1000).toISOString();
}
describe("Đợt 2 Worker Attendance — Web attendance and PG18 regressions", () => {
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
  let FUTURE_DAY_VN = "";
  let T_BASE = "";

  let deptByKey = {};
  let grpByCode = {};
  let authToday = "";
  let TEAM_A = null;
  let REC_HR = null;

  let OWNER = null;
  let QLDA_ALPHA = null;
  let PLAIN_STAFF = null;

  let W_SINGLE = null;
  let W_MULTI = null;
  let W_NOT_STARTED = null;
  let W_OFF = null;
  let W_FUTURE_OFF = null;
  let W_SUPERSEDED_OFF = null;
  let W_VOIDED = null;
  let W_INACTIVE_PRJ = null;
  let W_UNCONFIRMED_PRJ = null;
  let W_MIDFLIGHT = null;
  let W_GPS = null;
  let W_SHIFTS = null;
  let W_MIDSHIFT_MOVE = null;
  let W_OTHER = null;
  let W_LIFECYCLE = null;
  let W_T1A_LOCK = null;
  let W_T1A_RESET = null;
  let W_T1A_REVOKE = null;
  let W_T1A_CONC_WAIT = null;
  let W_T1A_CONC_ROWLOCK = null;

  async function roleRpcOn(client, roleName, fnName, args = [], casts = []) {
    const placeholders = args
      .map((_, i) => (casts[i] ? `$${i + 1}::${casts[i]}` : `$${i + 1}`))
      .join(", ");
    const sql = `select public.${fnName}(${placeholders}) as data`;
    await client.query(`begin; set local statement_timeout = '15s'; set local role ${roleName}`);
    try {
      const res = await client.query(sql, args);
      await client.query("commit");
      return res.rows[0]?.data;
    } catch (err) {
      await client.query("rollback").catch(() => {});
      throw err;
    }
  }

  async function roleRpc(roleName, fnName, args = [], casts = []) {
    return roleRpcOn(setup, roleName, fnName, args, casts);
  }

  async function serviceRpc(fnName, args = [], casts = []) {
    return roleRpc("service_role", fnName, args, casts);
  }

  async function tryRoleRpc(roleName, fnName, args = [], casts = []) {
    try {
      const data = await roleRpc(roleName, fnName, args, casts);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, code: err?.code ?? "ERR", message: err?.message ?? String(err) };
    }
  }

  async function tryServiceRpc(fnName, args = [], casts = []) {
    return tryRoleRpc("service_role", fnName, args, casts);
  }

  async function dbNowIso() {
    const { rows: [r] } = await setup.query("select clock_timestamp() as ts");
    return new Date(r.ts).toISOString();
  }

  async function waitForLockWait(appName) {
    for (let i = 0; i < 60; i += 1) {
      const { rows } = await setup.query(
        `select pid, wait_event_type, wait_event
           from pg_catalog.pg_stat_activity
          where application_name = $1
            and state = 'active'`,
        [appName],
      );
      if (rows[0]?.wait_event_type === "Lock") return rows[0];
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`Timed out waiting for ${appName} to block on a PostgreSQL Lock`);
  }

  async function seedPerson({ slug, displayName, deptId }) {
    const auth = nextUuid();
    const app = nextUuid();
    const personId = nextUuid();
    const empCode = `EMP-${slug.toUpperCase()}-${seq}`;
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
    return { auth, app, name: displayName, personId: deptId ? personId : null };
  }

  async function seedWorkerEpisode({
    projectId,
    teamId = TEAM_A,
    recruiterId = REC_HR,
    providerType = "hrp",
    vendorId = null,
    firstWorkDate = YESTERDAY_VN,
    employeeCode,
    cccd = nextCccd(),
    displayName = `Worker ${employeeCode}`,
    birthDate = "1995-05-05",
    status = "ON",
    statusEvents = null,
    submissionState = "SUBMITTED",
    bypassStatusDateTrigger = false,
  }) {
    const entryId = nextUuid();
    const submissionId = nextUuid();
    const candidateId = nextUuid();
    const workerDetails = JSON.stringify({
      display_name: displayName,
      date_of_birth: { state: "provided", value: birthDate },
      national_id: { state: "provided", value: cccd },
      address: { state: "provided", value: "Bắc Ninh, VN" },
      phone: { state: "provided", value: "0912345678" },
    });

    let workerId = null;
    await setup.query("begin");
    try {
      if (cccd !== null) {
        const { rows: [normRow] } = await setup.query(
          `select public.worker_identity_normalize_cccd_12($1) as norm`,
          [cccd],
        );
        if (normRow?.norm) {
          const { rows: [existingWp] } = await setup.query(
            `select worker_id
               from public.worker_profiles
              where national_id_kind = 'CCCD_12'
                and national_id_normalized = $1
                and merged_into_worker_id is null
              limit 1`,
            [normRow.norm],
          );
          if (existingWp) {
            workerId = existingWp.worker_id;
          } else {
            const isoDob = typeof birthDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(birthDate) ? birthDate : null;
            const { rows: [createdWp] } = await setup.query(
              `select public.worker_identity_create_profile_guarded(
                 'VERIFIED', $1, $2, 'CCCD_12', $3::date, null, '0912345678', 'Bắc Ninh, VN',
                 null, null, null, $4::uuid, 'BACKFILL_APPLY'
               )->>'worker_id' as worker_id`,
              [displayName, normRow.norm, isoDob, OWNER.app],
            );
            workerId = createdWp.worker_id;
          }
        }
      }
      await setup.query(
        "insert into public.direct_entry_candidates(candidate_id) values ($1::uuid)",
        [candidateId],
      );
      await setup.query(
        "insert into public.direct_entry_submissions(submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
        [submissionId, OWNER.app],
      );
      await setup.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id,
           first_work_date, employee_code, worker_details, recruiter_id, team_id,
           provider_type, vendor_id, labor_type, worker_id
         ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date, $7, $8::jsonb, $9::uuid, $10::uuid, $11, $12, 'TEMPORARY', $13::uuid)`,
        [
          entryId,
          submissionId,
          candidateId,
          OWNER.app,
          projectId,
          firstWorkDate,
          employeeCode,
          workerDetails,
          recruiterId,
          teamId,
          providerType,
          vendorId,
          workerId,
        ],
      );
      if (submissionState === "SUBMITTED") {
        await setup.query("set constraints all immediate");
        await setup.query(
          "alter table public.direct_entry_submissions disable trigger direct_entry_submission_transition",
        );
        await setup.query(
          "update public.direct_entry_submissions set state = 'REVIEW', version = version + 1 where submission_id = $1::uuid",
          [submissionId],
        );
        await setup.query(
          "alter table public.direct_entry_submissions enable trigger direct_entry_submission_transition",
        );
        await setup.query("set constraints all deferred");
        await setup.query(
          "update public.direct_entry_submissions set state = 'SUBMITTED', version = version + 1, submitted_at = now() where submission_id = $1::uuid",
          [submissionId],
        );
      }

      if (Array.isArray(statusEvents) && statusEvents.length > 0) {
        if (bypassStatusDateTrigger) {
          await setup.query(
            "alter table public.direct_entry_employment_status_events disable trigger direct_entry_status_date_check",
          );
        }
        const insertedEventIds = [];
        for (let idx = 0; idx < statusEvents.length; idx += 1) {
          const ev = statusEvents[idx];
          const { rows: [reasonRow] } = await setup.query(
            "select public.direct_entry_reason($1::uuid, $2) as reason_id",
            [OWNER.app, ev.reason ?? `Seed status ${ev.status}`],
          );
          const supId =
            typeof ev.supersedesIndex === "number"
              ? insertedEventIds[ev.supersedesIndex]
              : null;
          const { rows: [evRow] } = await setup.query(
            `insert into public.direct_entry_employment_status_events (
               entry_id, status, effective_date, leave_date, leave_reason_text,
               version, actor_user_id, reason_id, supersedes_event_id
             ) values ($1::uuid, $2, $3::date, $4::date, $5, $6, $7::uuid, $8::uuid, $9::uuid)
             returning event_id::text as event_id`,
            [
              entryId,
              ev.status,
              ev.effectiveDate,
              ev.leaveDate ?? (ev.status === "OFF" ? ev.effectiveDate : null),
              ev.leaveReasonText ?? (ev.status === "OFF" ? "Nghỉ việc" : null),
              idx + 1,
              OWNER.app,
              reasonRow.reason_id,
              supId,
            ],
          );
          insertedEventIds.push(evRow.event_id);
        }
        if (bypassStatusDateTrigger) {
          await setup.query(
            "alter table public.direct_entry_employment_status_events enable trigger direct_entry_status_date_check",
          );
        }
      } else if (status) {
        const { rows: [reasonRow] } = await setup.query(
          "select public.direct_entry_reason($1::uuid, $2) as reason_id",
          [OWNER.app, `Seed status ${status}`],
        );
        await setup.query(
          `insert into public.direct_entry_employment_status_events (
             entry_id, status, effective_date, leave_date, leave_reason_text,
             version, actor_user_id, reason_id, supersedes_event_id
           ) values ($1::uuid, 'ON', $2::date, null, null, 1, $3::uuid, $4::uuid, null)`,
          [entryId, firstWorkDate, OWNER.app, reasonRow.reason_id],
        );
        if (status === "OFF") {
          const { rows: [offReason] } = await setup.query(
            "select public.direct_entry_reason($1::uuid, $2) as reason_id",
            [OWNER.app, "Worker resigned"],
          );
          await setup.query(
            `insert into public.direct_entry_employment_status_events (
               entry_id, status, effective_date, leave_date, leave_reason_text,
               version, actor_user_id, reason_id, supersedes_event_id
             ) values ($1::uuid, 'OFF', $2::date, $2::date, 'Nghỉ việc', 2, $3::uuid, $4::uuid, null)`,
            [entryId, firstWorkDate, OWNER.app, offReason.reason_id],
          );
        }
      }

      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }
    return { entryId, cccd };
  }

  async function seedWorkerAccount(slug, episodeSpecs) {
    const entryIds = episodeSpecs.map((ep) =>
      typeof ep === "string" ? ep : ep.entryId,
    );
    const authSubject = nextUuid();

    const { rows: verRows } = await setup.query(
      `select entry_id, version from public.direct_entries where entry_id = any($1::uuid[])`,
      [entryIds],
    );
    const verById = new Map(verRows.map((r) => [r.entry_id, Number(r.version)]));

    const beginRes = await serviceRpc(
      "worker_account_provision_begin",
      [OWNER.auth, OWNER.app, entryIds[0], verById.get(entryIds[0]) ?? 1, `Seed worker ${slug}`, nextKey(`wb_${slug}`)],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(beginRes.mode, "PROVISION_AUTH");

    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      authSubject,
      beginRes.auth_email,
    ]);

    const finRes = await serviceRpc(
      "worker_account_provision_finalize",
      [
        OWNER.auth,
        OWNER.app,
        entryIds[0],
        beginRes.intent_id,
        beginRes.intent_token,
        authSubject,
        nextKey(`wf_${slug}`),
      ],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text"],
    );
    assert.equal(finRes.account_state, "ACTIVE");

    for (let idx = 1; idx < entryIds.length; idx += 1) {
      const linkRes = await serviceRpc(
        "worker_account_provision_begin",
        [
          OWNER.auth,
          OWNER.app,
          entryIds[idx],
          verById.get(entryIds[idx]) ?? 1,
          `Link ep ${idx + 1} ${slug}`,
          nextKey(`wl_${slug}`),
        ],
        ["uuid", "uuid", "uuid", "integer", "text", "text"],
      );
      assert.equal(linkRes.mode, "ALREADY_ACTIVE");
    }

    const sessionId = nextUuid();
    await setup.query(
      `insert into auth.sessions (id, user_id, created_at, not_after)
       select $1::uuid, $2::uuid, greatest(wa.session_revoked_before, pg_catalog.clock_timestamp()), null
       from public.worker_accounts wa
       where wa.worker_account_id = $3::uuid`,
      [sessionId, authSubject, finRes.worker_account_id],
    );

    return {
      workerAccountId: finRes.worker_account_id,
      appUserId: finRes.app_user_id,
      authSubject,
      sessionId,
      entryIds,
    };
  }

  function punchArgs({
    worker,
    entryId = null,
    punchType = "CHECK_IN",
    pairedCheckinId = null,
    clientRequestId = nextUuid(),
    fingerprint = null,
    lat = ALPHA_LAT,
    lon = ALPHA_LON,
    accuracy = 12.5,
    gpsCapturedAt = T_BASE,
    photoRequired = true,
    photoStorageKey = null,
    photoSha256 = VALID_JPEG_SHA,
    photoSizeBytes = VALID_JPEG.byteLength,
    photoMimeType = "image/jpeg",
    storageBucket = "hrp-worker-attendance-preview",
    maxAccuracy = 50.0,
    maxGpsAgeS = 60,
    maxShiftHours = 16,
    commit = true,
    expectedProjectId = null,
    expectedProjectVersion = null,
  }) {
    const key = photoRequired
      ? (photoStorageKey ?? `preview/active/${worker.workerAccountId}/${clientRequestId}.jpg`)
      : null;
    const hash = photoRequired ? photoSha256 : null;
    const fp =
      fingerprint ??
      sha256(
        JSON.stringify({
          worker: worker.workerAccountId,
          entryId,
          punchType,
          pairedCheckinId,
          lat,
          lon,
          photoRequired,
        }),
      );
    const args = [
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
      accuracy,
      gpsCapturedAt,
      photoRequired,
      key,
      hash,
      photoRequired ? photoSizeBytes : null,
      photoRequired ? photoMimeType : null,
      storageBucket,
      maxAccuracy,
      maxGpsAgeS,
      maxShiftHours,
      commit,
      expectedProjectId,
      expectedProjectVersion,
    ];
    const casts = [
      "uuid", "uuid", "uuid", "uuid", "text", "uuid", "uuid", "text",
      "double precision", "double precision", "double precision", "timestamptz",
      "boolean", "text", "text", "bigint", "text", "text",
      "double precision", "integer", "integer", "boolean", "text", "integer",
    ];
    return {
      args,
      casts,
      clientRequestId,
      fp,
      photoStorageKey: key,
      photoSha256: hash,
      storageBucket,
    };
  }

  async function doFullPunch({
    worker,
    entryId = null,
    punchType = "CHECK_IN",
    pairedCheckinId = null,
    lat = ALPHA_LAT,
    lon = ALPHA_LON,
    photoRequired = true,
    maxShiftHours = 16,
  }) {
    const gpsTs = await dbNowIso();
    const req = punchArgs({
      worker,
      entryId,
      punchType,
      pairedCheckinId,
      lat,
      lon,
      gpsCapturedAt: gpsTs,
      photoRequired,
      maxShiftHours,
    });
    const res = await serviceRpc("worker_attendance_record_punch", req.args, req.casts);
    assert.equal(res.action, "CONFIRMED");
    return { confirm: res, req };
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb and pg_ctl binaries are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "dot2-worker-att-db-"));
    pgData = path.join(tmpDir, "pgdata");
    pgLog = path.join(tmpDir, "postgres.log");
    port = await freePort();

    runBin(
      initdb,
      ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--no-locale"],
      { ignoreOutput: true },
    );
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

    setup = await connect(port, "dot2-db-setup");
    clients.push(setup);

    await setup.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    const migrationOptions = {
      loadConfig: async () => ({
        databaseUrl,
        projectRef: "pg18dot2db",
        usesPooler: false,
      }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    };
    const allMigs = (await readdir(MIGRATION_DIR))
      .filter((f) => f.endsWith(".sql"))
      .sort();
    const dot2Index = allMigs.indexOf(WORKER_ATTENDANCE_MIGRATION_NAME);
    assert.ok(dot2Index >= 0, `Expected ${WORKER_ATTENDANCE_MIGRATION_NAME} in migrations`);
    const baselineDir = await mkdtemp(path.join(tmpDir, "baseline-"));
    for (const name of allMigs.slice(0, dot2Index)) {
      await copyFile(path.join(MIGRATION_DIR, name), path.join(baselineDir, name));
    }
    const baseline = await runMigrationApply({ ...migrationOptions, directory: baselineDir });
    assert.equal(baseline.appliedCount, dot2Index);
    const applyRes = await runMigrationApply({ ...migrationOptions, directory: MIGRATION_DIR });
    assert.equal(applyRes.appliedCount, allMigs.length - dot2Index);
    assert.equal(applyRes.skippedCount, dot2Index);

    const { rows: [clockRow] } = await setup.query(
      `select
         clock_timestamp() as now_ts,
         (clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date::text as today_vn,
         ((clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date - 1)::text as yesterday_vn,
         ((clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date + 2)::text as future_day_vn,
         public.direct_entry_authorization_date()::text as auth_today`,
    );
    T_BASE = new Date(clockRow.now_ts).toISOString();
    TODAY_VN = clockRow.today_vn;
    YESTERDAY_VN = clockRow.yesterday_vn;
    FUTURE_DAY_VN = clockRow.future_day_vn;
    authToday = clockRow.auth_today;

    const { rows: depts } = await setup.query(
      "select department_id::text, system_key from public.organization_departments where is_active = true",
    );
    deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));

    const { rows: grps } = await setup.query(
      "select group_id::text, code from public.authz_user_groups where active = true",
    );
    grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));

    OWNER = await seedPerson({
      slug: "hr_owner",
      displayName: "HR Admin",
      deptId: deptByKey.MANAGEMENT_BOD,
    });
    await setup.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed HR Admin', true, 'PROTECTED_OWNER_ADMIN')`,
      [grpByCode.SYSTEM_ADMIN, OWNER.app],
    );

    QLDA_ALPHA = await seedPerson({
      slug: "qlda_alpha",
      displayName: "QLDA Alpha",
      deptId: deptByKey.RECRUITMENT,
    });
    PLAIN_STAFF = await seedPerson({
      slug: "plain_staff",
      displayName: "Plain Staff",
      deptId: deptByKey.RECRUITMENT,
    });

    TEAM_A = nextUuid();
    await setup.query(
      "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'DOT2_TEAM_A', 'Dot 2 Team A', true)",
      [TEAM_A],
    );

    REC_HR = nextUuid();
    const recQlda = nextUuid();
    await setup.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'HR Recruiter', true), ($2::uuid, 'QLDA Recruiter', true)",
      [REC_HR, recQlda],
    );
    for (const recId of [REC_HR, recQlda]) {
      await setup.query(
        "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2025-01-01', true)",
        [recId],
      );
      await setup.query(
        "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2025-01-01', true)",
        [recId, TEAM_A],
      );
    }
    await setup.query(
      "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2025-01-01', true)",
      [QLDA_ALPHA.app, recQlda],
    );

    await setup.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Dự Án Alpha (Hanoi)', true, 1),
              ($2, 'Dự Án Beta (HCMC)', true, 1),
              ($3, 'Dự Án Chưa Ghim Tọa Độ', true, 1),
              ($4, 'Dự Án Ngừng Hoạt Động', true, 1)`,
      [PRJ_ALPHA, PRJ_BETA, PRJ_UNCONFIRMED, PRJ_INACTIVE],
    );

    await serviceRpc(
      "direct_entry_update_project_location",
      [OWNER.auth, OWNER.app, PRJ_ALPHA, 1, "Hanoi Site", ALPHA_LAT, ALPHA_LON, 200, false, "Confirm Alpha coords", nextUuid()],
      ["uuid", "uuid", "text", "integer", "text", "numeric", "numeric", "integer", "boolean", "text", "text"],
    );
    await serviceRpc(
      "direct_entry_update_project_location",
      [OWNER.auth, OWNER.app, PRJ_BETA, 1, "HCMC Site", BETA_LAT, BETA_LON, 200, false, "Confirm Beta coords", nextUuid()],
      ["uuid", "uuid", "text", "integer", "text", "numeric", "numeric", "integer", "boolean", "text", "text"],
    );

    const { rows: [prjAlphaRow] } = await setup.query(
      "select version from public.direct_entry_projects where project_id = $1",
      [PRJ_ALPHA],
    );
    await serviceRpc(
      "direct_entry_assign_project_manager",
      [OWNER.auth, OWNER.app, PRJ_ALPHA, recQlda, authToday, prjAlphaRow.version, "Assign QLDA Alpha", nextUuid()],
      ["uuid", "uuid", "text", "uuid", "date", "integer", "text", "text"],
    );

    const eSingle = await seedWorkerEpisode({ projectId: PRJ_ALPHA, employeeCode: "hrp-2026-200001" });
    W_SINGLE = await seedWorkerAccount("w_single", [eSingle]);

    const multiCccd = nextCccd();
    const eMulti1 = await seedWorkerEpisode({ projectId: PRJ_ALPHA, employeeCode: "hrp-2026-200002", cccd: multiCccd, displayName: "Worker Multi" });
    const eMulti2 = await seedWorkerEpisode({ projectId: PRJ_BETA, employeeCode: "hrp-2026-200003", cccd: multiCccd, displayName: "Worker Multi" });
    W_MULTI = await seedWorkerAccount("w_multi", [eMulti1, eMulti2]);

    const eFuture = await seedWorkerEpisode({ projectId: PRJ_ALPHA, firstWorkDate: FUTURE_DAY_VN, employeeCode: "hrp-2026-200004" });
    W_NOT_STARTED = await seedWorkerAccount("w_not_started", [eFuture]);

    const eOff = await seedWorkerEpisode({ projectId: PRJ_ALPHA, employeeCode: "hrp-2026-200005", status: "OFF" });
    W_OFF = await seedWorkerAccount("w_off", [eOff]);

    const eFutureOff = await seedWorkerEpisode({
      projectId: PRJ_ALPHA,
      firstWorkDate: YESTERDAY_VN,
      employeeCode: "hrp-2026-200013",
      bypassStatusDateTrigger: true,
      statusEvents: [
        { status: "ON", effectiveDate: YESTERDAY_VN, reason: "Start active" },
        { status: "OFF", effectiveDate: FUTURE_DAY_VN, reason: "Scheduled off date" },
      ],
    });
    W_FUTURE_OFF = await seedWorkerAccount("w_future_off", [eFutureOff]);

    const eSupersededOff = await seedWorkerEpisode({
      projectId: PRJ_ALPHA,
      firstWorkDate: YESTERDAY_VN,
      employeeCode: "hrp-2026-200014",
      statusEvents: [
        { status: "ON", effectiveDate: YESTERDAY_VN, reason: "Initial ON" },
        { status: "OFF", effectiveDate: TODAY_VN, reason: "Mistaken OFF" },
        { status: "ON", effectiveDate: TODAY_VN, supersedesIndex: 1, reason: "Correct mistaken OFF" },
      ],
    });
    W_SUPERSEDED_OFF = await seedWorkerAccount("w_superseded_off", [eSupersededOff]);

    const eVoided = await seedWorkerEpisode({ projectId: PRJ_ALPHA, employeeCode: "hrp-2026-200015" });
    W_VOIDED = await seedWorkerAccount("w_voided", [eVoided]);

    const eInactivePrj = await seedWorkerEpisode({ projectId: PRJ_INACTIVE, employeeCode: "hrp-2026-200006" });
    W_INACTIVE_PRJ = await seedWorkerAccount("w_inactive_prj", [eInactivePrj]);
    await setup.query(
      "update public.direct_entry_projects set active = false, version = version + 1 where project_id = $1",
      [PRJ_INACTIVE],
    );

    const eUnconfPrj = await seedWorkerEpisode({ projectId: PRJ_UNCONFIRMED, employeeCode: "hrp-2026-200007" });
    W_UNCONFIRMED_PRJ = await seedWorkerAccount("w_unconfirmed_prj", [eUnconfPrj]);

    const eMidflight = await seedWorkerEpisode({ projectId: PRJ_ALPHA, employeeCode: "hrp-2026-200008" });
    W_MIDFLIGHT = await seedWorkerAccount("w_midflight", [eMidflight]);

    const eGps = await seedWorkerEpisode({ projectId: PRJ_ALPHA, employeeCode: "hrp-2026-200009" });
    W_GPS = await seedWorkerAccount("w_gps", [eGps]);

    const eShifts = await seedWorkerEpisode({ projectId: PRJ_ALPHA, employeeCode: "hrp-2026-200010" });
    W_SHIFTS = await seedWorkerAccount("w_shifts", [eShifts]);

    const eMidShiftMove = await seedWorkerEpisode({ projectId: PRJ_ALPHA, employeeCode: "hrp-2026-200016" });
    W_MIDSHIFT_MOVE = await seedWorkerAccount("w_midshift_move", [eMidShiftMove]);

    const eOther = await seedWorkerEpisode({ projectId: PRJ_BETA, employeeCode: "hrp-2026-200011" });
    W_OTHER = await seedWorkerAccount("w_other", [eOther]);

    const eLifecycle = await seedWorkerEpisode({ projectId: PRJ_ALPHA, employeeCode: "hrp-2026-200012" });
    W_LIFECYCLE = await seedWorkerAccount("w_lifecycle", [eLifecycle]);

    const eT1aLock = await seedWorkerEpisode({ projectId: PRJ_ALPHA, employeeCode: "hrp-2026-200017" });
    W_T1A_LOCK = await seedWorkerAccount("w_t1a_lock", [eT1aLock]);

    const eT1aReset = await seedWorkerEpisode({ projectId: PRJ_ALPHA, employeeCode: "hrp-2026-200018" });
    W_T1A_RESET = await seedWorkerAccount("w_t1a_reset", [eT1aReset]);

    const eT1aRevoke = await seedWorkerEpisode({ projectId: PRJ_ALPHA, employeeCode: "hrp-2026-200019" });
    W_T1A_REVOKE = await seedWorkerAccount("w_t1a_revoke", [eT1aRevoke]);

    const eT1aConcWait = await seedWorkerEpisode({ projectId: PRJ_ALPHA, employeeCode: "hrp-2026-200020" });
    W_T1A_CONC_WAIT = await seedWorkerAccount("w_t1a_conc_wait", [eT1aConcWait]);

    const eT1aConcRowLock = await seedWorkerEpisode({ projectId: PRJ_ALPHA, employeeCode: "hrp-2026-200021" });
    W_T1A_CONC_ROWLOCK = await seedWorkerAccount("w_t1a_conc_rowlock", [eT1aConcRowLock]);

  });

  after(async () => {
    for (const c of clients) await c.end().catch(() => {});
    if (started && pgCtl && pgData) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], {
        windowsHide: true,
        stdio: "ignore",
      });
    }
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  });

  it("Suite 1: Episode eligibility, multi-episode selection, effective-date status, non-superseded & voided_at, missing coords, and mid-flight project change", async () => {
    const ctxSingle = await serviceRpc(
      "worker_attendance_get_context",
      [W_SINGLE.authSubject, W_SINGLE.appUserId, W_SINGLE.sessionId, 16],
      ["uuid", "uuid", "uuid", "integer"],
    );
    assert.equal(ctxSingle.worker_account_id, W_SINGLE.workerAccountId);
    assert.equal(ctxSingle.today_vn, TODAY_VN);
    assert.equal(ctxSingle.selection_required, false);
    assert.equal(ctxSingle.eligible_episodes.length, 1);

    const ctxMulti = await serviceRpc(
      "worker_attendance_get_context",
      [W_MULTI.authSubject, W_MULTI.appUserId, W_MULTI.sessionId, 16],
      ["uuid", "uuid", "uuid", "integer"],
    );
    assert.equal(ctxMulti.selection_required, true);
    assert.equal(ctxMulti.eligible_episodes.length, 2);

    const reqMultiNull = punchArgs({ worker: W_MULTI, entryId: null, gpsCapturedAt: await dbNowIso() });
    const resMultiNull = await tryServiceRpc("worker_attendance_record_punch", reqMultiNull.args, reqMultiNull.casts);
    assert.equal(resMultiNull.ok, false);
    assert.equal(resMultiNull.code, "22023");
    assert.match(resMultiNull.message, /WORKER_ATTENDANCE_EPISODE_SELECTION_REQUIRED/);

    const explicitPick = await doFullPunch({ worker: W_MULTI, entryId: W_MULTI.entryIds[1], lat: BETA_LAT, lon: BETA_LON });
    assert.equal(explicitPick.confirm.project_id, PRJ_BETA);

    for (const [worker, expectedDiag, expectedErr] of [
      [W_NOT_STARTED, "NOT_STARTED", "WORKER_ATTENDANCE_EPISODE_NOT_STARTED"],
      [W_OFF, "NOT_ON", "WORKER_ATTENDANCE_EPISODE_NOT_ACTIVE"],
      [W_INACTIVE_PRJ, "PROJECT_INACTIVE", "WORKER_ATTENDANCE_EPISODE_NOT_ACTIVE"],
      [W_UNCONFIRMED_PRJ, "LOCATION_UNCONFIRMED", "WORKER_ATTENDANCE_PROJECT_LOCATION_UNCONFIRMED"],
    ]) {
      const ctx = await serviceRpc(
        "worker_attendance_get_context",
        [worker.authSubject, worker.appUserId, worker.sessionId, 16],
        ["uuid", "uuid", "uuid", "integer"],
      );
      assert.equal(ctx.eligible_episodes.length, 0);
      assert.equal(ctx.ineligible_episodes[0].reason, expectedDiag);

      const req = punchArgs({ worker, gpsCapturedAt: await dbNowIso() });
      const errRes = await tryServiceRpc("worker_attendance_record_punch", req.args, req.casts);
      assert.equal(errRes.ok, false);
      assert.equal(errRes.code, "22023");
      assert.match(errRes.message, new RegExp(expectedErr));
    }

    const midReq = punchArgs({ worker: W_MIDFLIGHT, entryId: W_MIDFLIGHT.entryIds[0], gpsCapturedAt: await dbNowIso(), commit: false });
    const preflight = await serviceRpc("worker_attendance_record_punch", midReq.args, midReq.casts);
    assert.equal(preflight.action, "VALIDATED");

    await setup.query(
      "update public.direct_entries set project_id = $1, version = version + 1 where entry_id = $2::uuid",
      [PRJ_BETA, W_MIDFLIGHT.entryIds[0]],
    );
    const writeArgs = [...midReq.args];
    writeArgs[8] = BETA_LAT;
    writeArgs[9] = BETA_LON;
    writeArgs.splice(-3, 3, true, preflight.project_id, preflight.project_version);
    const midErr = await tryServiceRpc("worker_attendance_record_punch", writeArgs, midReq.casts);
    assert.equal(midErr.ok, false);
    assert.equal(midErr.code, "PT409");
    assert.match(midErr.message, /WORKER_ATTENDANCE_PROJECT_CHANGED/);

    // Scheduled future OFF allows punch today; once effective today it blocks
    const ctxBeforeOff = await serviceRpc(
      "worker_attendance_get_context",
      [W_FUTURE_OFF.authSubject, W_FUTURE_OFF.appUserId, W_FUTURE_OFF.sessionId, 16],
      ["uuid", "uuid", "uuid", "integer"],
    );
    assert.equal(ctxBeforeOff.eligible_episodes.length, 1);
    const punchBeforeOff = await doFullPunch({ worker: W_FUTURE_OFF, photoRequired: false });
    assert.equal(punchBeforeOff.confirm.action, "CONFIRMED");

    const { rows: [offReasonToday] } = await setup.query(
      "select public.direct_entry_reason($1::uuid, $2) as reason_id",
      [OWNER.app, "Effective OFF today"],
    );
    await setup.query(
      "alter table public.direct_entry_employment_status_events disable trigger direct_entry_status_date_check",
    );
    await setup.query(
      `insert into public.direct_entry_employment_status_events (
         entry_id, status, effective_date, leave_date, leave_reason_text,
         version, actor_user_id, reason_id, supersedes_event_id
       ) values ($1::uuid, 'OFF', $2::date, $2::date, 'Nghỉ việc', 3, $3::uuid, $4::uuid, null)`,
      [W_FUTURE_OFF.entryIds[0], TODAY_VN, OWNER.app, offReasonToday.reason_id],
    );
    await setup.query(
      "alter table public.direct_entry_employment_status_events enable trigger direct_entry_status_date_check",
    );
    const ctxOnOffDay = await serviceRpc(
      "worker_attendance_get_context",
      [W_FUTURE_OFF.authSubject, W_FUTURE_OFF.appUserId, W_FUTURE_OFF.sessionId, 16],
      ["uuid", "uuid", "uuid", "integer"],
    );
    assert.equal(ctxOnOffDay.eligible_episodes.length, 0);
    assert.equal(ctxOnOffDay.ineligible_episodes[0].reason, "NOT_ON");
    assert.equal(ctxOnOffDay.ineligible_episodes[0].latest_status, "OFF");

    // Superseded OFF event corrected to ON allows punch
    const punchSup = await doFullPunch({ worker: W_SUPERSEDED_OFF, photoRequired: false });
    assert.equal(punchSup.confirm.action, "CONFIRMED");

    // Voided entry auto-revokes link & fails closed
    const { rows: [voidReasonRow] } = await setup.query(
      "select public.direct_entry_reason($1::uuid, $2) as reason_id",
      [OWNER.app, "Void duplicate entry"],
    );
    await setup.query(
      `update public.direct_entries
          set voided_at = clock_timestamp(),
              voided_by_user_id = $2::uuid,
              void_reason_id = $3::uuid,
              version = version + 1
        where entry_id = $1::uuid`,
      [W_VOIDED.entryIds[0], OWNER.app, voidReasonRow.reason_id],
    );
    const errVoided = await tryServiceRpc(
      "worker_attendance_record_punch",
      punchArgs({ worker: W_VOIDED, entryId: W_VOIDED.entryIds[0], gpsCapturedAt: await dbNowIso() }).args,
      punchArgs({ worker: W_VOIDED }).casts,
    );
    assert.equal(errVoided.ok, false);
    assert.equal(errVoided.code, "P0002");
  });

  it("Suite 2: GPS exact unrounded Haversine boundary (199.90m PASS, 200.00m PASS, 200.10m FAIL) & freshness/accuracy guards", async () => {
    const pt199_90 = destinationPoint(ALPHA_LAT, ALPHA_LON, 199.9);
    const pt200_10 = destinationPoint(ALPHA_LAT, ALPHA_LON, 200.1);

    async function pgDist(pt) {
      const { rows: [r] } = await setup.query(
        "select public.worker_attendance__internal_haversine_meters($1, $2, $3, $4) as d",
        [pt.latitude, pt.longitude, ALPHA_LAT, ALPHA_LON],
      );
      return r.d;
    }

    let lo = 199.99999;
    let hi = 200.00001;
    let pt200_00 = destinationPoint(ALPHA_LAT, ALPHA_LON, 200.0);
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      const cand = destinationPoint(ALPHA_LAT, ALPHA_LON, mid);
      const d = await pgDist(cand);
      if (d <= 200.0) {
        pt200_00 = cand;
        lo = mid;
      } else {
        hi = mid;
      }
    }

    const exact199 = await pgDist(pt199_90);
    const exact200 = await pgDist(pt200_00);
    const exact200_10 = await pgDist(pt200_10);
    console.log(
      "[Suite 2 Exact PG Haversine]",
      JSON.stringify({ exact199_90: exact199, exact200_00: exact200, exact200_10: exact200_10 }),
    );
    assert.ok(exact199 <= 200.0 && Math.abs(exact199 - 199.9) < 0.01);
    assert.ok(exact200 <= 200.0 && Math.abs(exact200 - 200.0) < 1e-4);
    assert.ok(exact200_10 > 200.0 && Math.abs(exact200_10 - 200.1) < 0.01);

    const r199 = await doFullPunch({
      worker: W_GPS,
      punchType: "CHECK_IN",
      lat: pt199_90.latitude,
      lon: pt199_90.longitude,
      photoRequired: false,
    });
    assert.equal(r199.confirm.distance_meters_exact, exact199);

    const r200 = await doFullPunch({
      worker: W_GPS,
      punchType: "CHECK_OUT",
      pairedCheckinId: r199.confirm.event_id,
      lat: pt200_00.latitude,
      lon: pt200_00.longitude,
      photoRequired: false,
    });
    assert.equal(r200.confirm.distance_meters_exact, exact200);

    const nowTs = await dbNowIso();
    for (const [label, opts, code, rx] of [
      ["out-radius", { lat: pt200_10.latitude, lon: pt200_10.longitude, gpsCapturedAt: nowTs }, "22023", /OUT_OF_RADIUS/],
      ["accuracy", { accuracy: 50.01, gpsCapturedAt: nowTs }, "22023", /GPS_ACCURACY_TOO_POOR/],
      ["stale", { gpsCapturedAt: addIsoSeconds(nowTs, -65) }, "22023", /GPS_STALE/],
      ["future", { gpsCapturedAt: addIsoSeconds(nowTs, 40) }, "22023", /GPS_FUTURE_TIMESTAMP/],
    ]) {
      const req = punchArgs({ worker: W_GPS, ...opts });
      const res = await tryServiceRpc("worker_attendance_record_punch", req.args, req.casts);
      assert.equal(res.ok, false, `${label} must fail`);
      assert.equal(res.code, code);
      assert.match(res.message, rx);
    }
  });

  it("Suite 3: Overnight Vào/Ra, double-tap replay, idempotency conflict, duplicate check-in, >16h auto-close, cross-worker & mid-shift project lock", async () => {
    const gpsTs = await dbNowIso();
    const inReq = punchArgs({ worker: W_SHIFTS, punchType: "CHECK_IN", gpsCapturedAt: gpsTs });
    const inRes1 = await serviceRpc("worker_attendance_record_punch", inReq.args, inReq.casts);
    assert.equal(inRes1.action, "CONFIRMED");

    const inResReplay = await serviceRpc("worker_attendance_record_punch", inReq.args, inReq.casts);
    assert.equal(inResReplay.action, "REPLAY_CONFIRMED");
    assert.equal(inResReplay.event_id, inRes1.event_id);

    const conflictReq = punchArgs({
      worker: W_SHIFTS,
      punchType: "CHECK_IN",
      clientRequestId: inReq.clientRequestId,
      fingerprint: sha256("different-payload"),
      gpsCapturedAt: gpsTs,
    });
    const conflictErr = await tryServiceRpc("worker_attendance_record_punch", conflictReq.args, conflictReq.casts);
    assert.equal(conflictErr.ok, false);
    assert.equal(conflictErr.code, "PT409");

    // Duplicate open CHECK_IN blocked
    const dupErr = await tryServiceRpc(
      "worker_attendance_record_punch",
      punchArgs({ worker: W_SHIFTS, punchType: "CHECK_IN", gpsCapturedAt: await dbNowIso() }).args,
      inReq.casts,
    );
    assert.equal(dupErr.ok, false);
    assert.equal(dupErr.code, "PT409");
    assert.match(dupErr.message, /OPEN_SHIFT_EXISTS/);

    // Cross-worker pairing blocked
    const crossErr = await tryServiceRpc(
      "worker_attendance_record_punch",
      punchArgs({
        worker: W_OTHER,
        punchType: "CHECK_OUT",
        pairedCheckinId: inRes1.event_id,
        lat: BETA_LAT,
        lon: BETA_LON,
        gpsCapturedAt: await dbNowIso(),
      }).args,
      inReq.casts,
    );
    assert.equal(crossErr.ok, false);
    assert.equal(crossErr.code, "42501");
    assert.match(crossErr.message, /CROSS_WORKER_PAIRING_FORBIDDEN/);

    // Complete first shift cleanly
    await doFullPunch({
      worker: W_SHIFTS,
      punchType: "CHECK_OUT",
      pairedCheckinId: inRes1.event_id,
      photoRequired: false,
    });

    // Seed yesterday's overnight CHECK_IN (12h ago, shift_business_date = YESTERDAY_VN) -> real CHECK_OUT preserves YESTERDAY_VN
    const nightInId = nextUuid();
    await setup.query(
      `insert into public.worker_attendance_events (
         event_id, worker_account_id, entry_id, employee_code_snapshot, project_id, project_version_snapshot,
         punch_type, paired_checkin_id, shift_business_date, recorded_at,
         latitude, longitude, accuracy_meters, gps_captured_at,
         project_latitude_snapshot, project_longitude_snapshot, radius_meters_used, distance_meters_exact,
         client_request_id, request_fingerprint
       ) values (
         $1::uuid, $2::uuid, $3::uuid, 'hrp-2026-200010', $4, 1,
         'CHECK_IN', null, $5::date, clock_timestamp() - interval '12 hours',
         $6::double precision, $7::double precision, 10, clock_timestamp() - interval '12 hours',
         $6::numeric, $7::numeric, 200, 0.0,
         $8::uuid, $9
       )`,
      [nightInId, W_SHIFTS.workerAccountId, W_SHIFTS.entryIds[0], PRJ_ALPHA, YESTERDAY_VN, ALPHA_LAT, ALPHA_LON, nextUuid(), sha256("night")],
    );
    const nightOut = await doFullPunch({
      worker: W_SHIFTS,
      punchType: "CHECK_OUT",
      pairedCheckinId: nightInId,
      photoRequired: false,
    });
    assert.equal(nightOut.confirm.shift_business_date, YESTERDAY_VN);

    // Seed forgotten CHECK_IN (17h ago > 16h) -> CHECK_OUT fails, new CHECK_IN auto-closes it
    const staleInId = nextUuid();
    await setup.query(
      `insert into public.worker_attendance_events (
         event_id, worker_account_id, entry_id, employee_code_snapshot, project_id, project_version_snapshot,
         punch_type, paired_checkin_id, shift_business_date, recorded_at,
         latitude, longitude, accuracy_meters, gps_captured_at,
         project_latitude_snapshot, project_longitude_snapshot, radius_meters_used, distance_meters_exact,
         client_request_id, request_fingerprint
       ) values (
         $1::uuid, $2::uuid, $3::uuid, 'hrp-2026-200010', $4, 1,
         'CHECK_IN', null, $5::date, clock_timestamp() - interval '17 hours',
         $6::double precision, $7::double precision, 10, clock_timestamp() - interval '17 hours',
         $6::numeric, $7::numeric, 200, 0.0,
         $8::uuid, $9
       )`,
      [staleInId, W_SHIFTS.workerAccountId, W_SHIFTS.entryIds[0], PRJ_ALPHA, YESTERDAY_VN, ALPHA_LAT, ALPHA_LON, nextUuid(), sha256("stale")],
    );
    const ctxStale = await serviceRpc(
      "worker_attendance_get_context",
      [W_SHIFTS.authSubject, W_SHIFTS.appUserId, W_SHIFTS.sessionId, 16],
      ["uuid", "uuid", "uuid", "integer"],
    );
    assert.equal(ctxStale.open_shift, null);
    assert.equal(ctxStale.stale_open_shift.event_id, staleInId);
    assert.equal(ctxStale.stale_open_shift.status, "MISSING_CHECKOUT");

    const lateOutErr = await tryServiceRpc(
      "worker_attendance_record_punch",
      punchArgs({ worker: W_SHIFTS, punchType: "CHECK_OUT", pairedCheckinId: staleInId, gpsCapturedAt: await dbNowIso() }).args,
      inReq.casts,
    );
    assert.equal(lateOutErr.ok, false);
    assert.equal(lateOutErr.code, "PT409");
    assert.match(lateOutErr.message, /SHIFT_PAIR_WINDOW_EXCEEDED/);

    const newDayPunch = await doFullPunch({ worker: W_SHIFTS, punchType: "CHECK_IN", photoRequired: false });
    assert.equal(newDayPunch.confirm.auto_closed_prior_checkin_id, staleInId);

    // Mid-shift project move locks CHECK_OUT to entry + checkin project
    const moveIn = await doFullPunch({ worker: W_MIDSHIFT_MOVE, punchType: "CHECK_IN", photoRequired: false });
    await setup.query(
      "update public.direct_entries set project_id = $1, version = version + 1 where entry_id = $2::uuid",
      [PRJ_BETA, W_MIDSHIFT_MOVE.entryIds[0]],
    );
    const moveOutErr = await tryServiceRpc(
      "worker_attendance_record_punch",
      punchArgs({
        worker: W_MIDSHIFT_MOVE,
        entryId: W_MIDSHIFT_MOVE.entryIds[0],
        punchType: "CHECK_OUT",
        pairedCheckinId: moveIn.confirm.event_id,
        lat: BETA_LAT,
        lon: BETA_LON,
        gpsCapturedAt: await dbNowIso(),
      }).args,
      inReq.casts,
    );
    assert.equal(moveOutErr.ok, false);
    assert.equal(moveOutErr.code, "PT409");
    assert.match(moveOutErr.message, /SHIFT_PROJECT_MISMATCH/);
  });

  it("Suite 4: Separate tables and 60-day photo access derived from shift start", async () => {
    const { rows: [boundary] } = await setup.query(`
      select
        public.worker_attendance__internal_photo_expired('2026-09-01Z', '2026-10-30T23:59:59.999Z') as before,
        public.worker_attendance__internal_photo_expired('2026-09-01Z', '2026-10-31T00:00:00Z') as exact,
        public.worker_attendance__internal_photo_expired('2026-09-01Z', '2026-10-31T00:00:00.001Z') as after
    `);
    assert.deepEqual(boundary, { before: false, exact: false, after: true });
    const { rows: [staffRow] } = await setup.query("select count(*)::int as cnt from public.attendance_checkins");
    assert.equal(staffRow.cnt, 0);

    const updErr = await setup
      .query("update public.worker_attendance_events set project_id = $1 where punch_type = 'CHECK_IN'", [PRJ_BETA])
      .then(() => ({ ok: true }))
      .catch((e) => ({ ok: false, code: e.code }));
    assert.equal(updErr.ok, false);
    assert.equal(updErr.code, "55000");

    const shift = await doFullPunch({ worker: W_LIFECYCLE });
    const checkOut = await doFullPunch({ worker: W_LIFECYCLE, punchType: "CHECK_OUT", pairedCheckinId: shift.confirm.event_id });
    const identity = [W_LIFECYCLE.authSubject, W_LIFECYCLE.appUserId, W_LIFECYCLE.sessionId];
    const photoCasts = ["uuid", "uuid", "uuid", "uuid"];
    const photo = await serviceRpc("worker_attendance_get_photo", [...identity, shift.confirm.event_id], photoCasts);
    assert.equal(photo.state, "AVAILABLE");
    const forbiddenPhoto = await serviceRpc("worker_attendance_get_photo",
      [W_OTHER.authSubject, W_OTHER.appUserId, W_OTHER.sessionId, shift.confirm.event_id], photoCasts);
    assert.deepEqual(forbiddenPhoto, { state: "NONE" });

    // Age the shift in a local fixture while preserving the production immutability check above.
    await setup.query("alter table public.worker_attendance_events disable trigger worker_attendance_events_immutable_trg");
    try {
      await setup.query("update public.worker_attendance_events set recorded_at = statement_timestamp() - interval '60 days 1 minute' where event_id = $1", [shift.confirm.event_id]);
    } finally {
      await setup.query("alter table public.worker_attendance_events enable trigger worker_attendance_events_immutable_trg");
    }

    for (const eventId of [shift.confirm.event_id, checkOut.confirm.event_id]) {
      const expired = await serviceRpc("worker_attendance_get_photo", [...identity, eventId], photoCasts);
      assert.deepEqual(expired, { state: "EXPIRED" });
    }
    const history = await serviceRpc("worker_attendance_list_history", [...identity, 1], ["uuid", "uuid", "uuid", "integer"]);
    assert.equal(history.items[0].status, "COMPLETED");
    assert.equal(history.items[0].checkin_photo_state, "EXPIRED");
    assert.equal(history.items[0].checkout_photo_state, "EXPIRED");
    const { rows } = await setup.query("select count(*)::int as total from public.worker_attendance_photos where event_id in ($1, $2)",
      [shift.confirm.event_id, checkOut.confirm.event_id]);
    assert.equal(rows[0].total, 2);
  });

  it("Suite 5: HR vs QLDA reconciliation scope & strict ACL boundary (anon/authenticated 42501, service_role ONLY)", async () => {
    const hrAll = await serviceRpc(
      "worker_attendance_reconciliation_list",
      [OWNER.auth, OWNER.app, YESTERDAY_VN, TODAY_VN, null, 1, 100, 16],
      ["uuid", "uuid", "date", "date", "text", "integer", "integer", "integer"],
    );
    assert.equal(hrAll.actor_scope, "HR_ALL");
    assert.ok(hrAll.summary.project_changed_mid_shift_count >= 1);
    const movedRow = hrAll.items.find((i) => i.entry_id === W_MIDSHIFT_MOVE.entryIds[0]);
    assert.equal(movedRow?.shift_status, "PROJECT_CHANGED_MID_SHIFT");

    const qldaScoped = await serviceRpc(
      "worker_attendance_reconciliation_list",
      [QLDA_ALPHA.auth, QLDA_ALPHA.app, YESTERDAY_VN, TODAY_VN, null, 1, 100, 16],
      ["uuid", "uuid", "date", "date", "text", "integer", "integer", "integer"],
    );
    assert.equal(qldaScoped.actor_scope, "PROJECT_MANAGER");
    assert.equal(qldaScoped.items.every((i) => i.project_id === PRJ_ALPHA), true);

    const plainErr = await tryServiceRpc(
      "worker_attendance_reconciliation_list",
      [PLAIN_STAFF.auth, PLAIN_STAFF.app, YESTERDAY_VN, TODAY_VN, null, 1, 25, 16],
      ["uuid", "uuid", "date", "date", "text", "integer", "integer", "integer"],
    );
    assert.equal(plainErr.ok, false);
    assert.equal(plainErr.code, "42501");

    for (const role of ["anon", "authenticated"]) {
      for (const [fn, args, casts] of [
        ["worker_attendance_get_context", [W_SINGLE.authSubject, W_SINGLE.appUserId, W_SINGLE.sessionId, 16], ["uuid", "uuid", "uuid", "integer"]],
        ["worker_attendance_get_photo", [W_SINGLE.authSubject, W_SINGLE.appUserId, W_SINGLE.sessionId, nextUuid()], ["uuid", "uuid", "uuid", "uuid"]],
        ["worker_attendance_list_history", [W_SINGLE.authSubject, W_SINGLE.appUserId, W_SINGLE.sessionId, 1], ["uuid", "uuid", "uuid", "integer"]],
      ]) {
        const res = await tryRoleRpc(role, fn, args, casts);
        assert.equal(res.ok, false, `${role} denied ${fn}`);
        assert.equal(res.code, "42501");
      }
      for (const tbl of ["worker_attendance_events", "worker_attendance_photos"]) {
        await setup.query(`begin; set local role ${role}`);
        const err = await setup.query(`select 1 from public.${tbl} limit 1`).then(() => ({ ok: true })).catch((e) => ({ ok: false, code: e.code }));
        await setup.query("rollback").catch(() => {});
        assert.equal(err.ok, false);
        assert.equal(err.code, "42501");
      }
    }
  });

  it("Suite 6: Real T1A Phase 1 mid-flight lock, password-reset begin -> finalize, revoke link & 2-connection PG concurrency lock", async () => {
    const nowTs = await dbNowIso();
    // 6a. Account locked mid-punch -> 42501
    const lockRes = punchArgs({ worker: W_T1A_LOCK, entryId: W_T1A_LOCK.entryIds[0], gpsCapturedAt: nowTs, commit: false });
    await serviceRpc("worker_attendance_record_punch", lockRes.args, lockRes.casts);
    await setup.query("select pg_catalog.pg_sleep(0.02)");
    await serviceRpc(
      "worker_account_set_locked_admin",
      [OWNER.auth, OWNER.app, W_T1A_LOCK.workerAccountId, true, "Lock mid-punch", nextKey("l6a")],
      ["uuid", "uuid", "uuid", "boolean", "text", "text"],
    );
    const lockErr = await tryServiceRpc(
      "worker_attendance_record_punch",
      [...lockRes.args.slice(0, -3), true, null, null],
      lockRes.casts,
    );
    assert.equal(lockErr.ok, false);
    assert.equal(lockErr.code, "42501");

    // 6b. Password reset begin -> finalize -> 42501
    const resetRes = punchArgs({ worker: W_T1A_RESET, entryId: W_T1A_RESET.entryIds[0], gpsCapturedAt: nowTs, commit: false });
    await serviceRpc("worker_attendance_record_punch", resetRes.args, resetRes.casts);
    const pwKey = nextKey("pw6b");
    const pwBegin = await serviceRpc(
      "worker_account_password_reset_begin",
      [OWNER.auth, OWNER.app, W_T1A_RESET.workerAccountId, "Reset mid-punch", pwKey],
      ["uuid", "uuid", "uuid", "text", "text"],
    );
    await setup.query("select pg_catalog.pg_sleep(0.02)");
    await serviceRpc(
      "worker_account_password_reset_finalize",
      [OWNER.auth, OWNER.app, W_T1A_RESET.workerAccountId, pwBegin.intent_id, pwBegin.intent_token, "APPLIED", null, pwKey],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "text", "text", "text"],
    );
    const resetErr = await tryServiceRpc(
      "worker_attendance_record_punch",
      [...resetRes.args.slice(0, -3), true, null, null],
      resetRes.casts,
    );
    assert.equal(resetErr.ok, false);
    assert.equal(resetErr.code, "42501");

    // 6c. REVOKE_LINK -> P0002
    const revRes = punchArgs({ worker: W_T1A_REVOKE, entryId: W_T1A_REVOKE.entryIds[0], gpsCapturedAt: nowTs, commit: false });
    await serviceRpc("worker_attendance_record_punch", revRes.args, revRes.casts);
    await serviceRpc(
      "worker_account_reconcile_entry_link",
      [OWNER.auth, OWNER.app, W_T1A_REVOKE.entryIds[0], "REVOKE_LINK", 1, true, W_T1A_REVOKE.workerAccountId, "Revoke mid-punch", nextKey("rev6c")],
      ["uuid", "uuid", "uuid", "text", "integer", "boolean", "uuid", "text", "text"],
    );
    const revErr = await tryServiceRpc(
      "worker_attendance_record_punch",
      [...revRes.args.slice(0, -3), true, null, null],
      revRes.casts,
    );
    assert.equal(revErr.ok, false);
    assert.equal(revErr.code, "P0002");

    // 6d & 6e. Concurrency locks -> 42501, 0 events
    const wReq6d = punchArgs({ worker: W_T1A_CONC_WAIT, gpsCapturedAt: await dbNowIso() });
    const wRes6d = wReq6d;
    const holdConn = await connect(port, "dot2-db-conc-hold");
    const waitConn = await connect(port, "dot2-db-conc-wait");
    clients.push(holdConn, waitConn);

    await holdConn.query("begin");
    await holdConn.query("select pg_advisory_xact_lock(hashtext('worker-att'), hashtext($1))", [W_T1A_CONC_WAIT.workerAccountId]);
    const waitPromise = roleRpcOn(
      waitConn,
      "service_role",
      "worker_attendance_record_punch",
      [...wRes6d.args.slice(0, -3), true, null, null],
      wRes6d.casts,
    ).then(() => ({ ok: true }), (err) => ({ ok: false, code: err?.code }));

    await waitForLockWait("dot2-db-conc-wait");
    await setup.query("select pg_catalog.pg_sleep(0.02)");
    await serviceRpc(
      "worker_account_set_locked_admin",
      [OWNER.auth, OWNER.app, W_T1A_CONC_WAIT.workerAccountId, true, "Lock while waiting", nextKey("l6d")],
      ["uuid", "uuid", "uuid", "boolean", "text", "text"],
    );
    await holdConn.query("rollback");
    const outcome6d = await waitPromise;
    assert.equal(outcome6d.ok, false);
    assert.equal(outcome6d.code, "42501");

    const wReq6e = punchArgs({ worker: W_T1A_CONC_ROWLOCK, gpsCapturedAt: await dbNowIso() });
    const wRes6e = wReq6e;
    const adminTxConn = await connect(port, "dot2-db-admin-tx");
    const rowWaitConn = await connect(port, "dot2-db-row-wait");
    clients.push(adminTxConn, rowWaitConn);

    await adminTxConn.query("begin");
    await adminTxConn.query("select 1 from public.worker_accounts where worker_account_id = $1::uuid for update", [W_T1A_CONC_ROWLOCK.workerAccountId]);
    await adminTxConn.query(
      "update public.worker_accounts set account_state = 'LOCKED', locked_at = clock_timestamp(), session_revoked_before = clock_timestamp(), version = version + 1 where worker_account_id = $1::uuid",
      [W_T1A_CONC_ROWLOCK.workerAccountId],
    );
    await adminTxConn.query("update public.direct_entry_app_users set enabled = false, version = version + 1 where app_user_id = $1::uuid", [W_T1A_CONC_ROWLOCK.appUserId]);
    const rowPromise = roleRpcOn(
      rowWaitConn,
      "service_role",
      "worker_attendance_record_punch",
      [...wRes6e.args.slice(0, -3), true, null, null],
      wRes6e.casts,
    ).then(() => ({ ok: true }), (err) => ({ ok: false, code: err?.code }));

    await waitForLockWait("dot2-db-row-wait");
    await adminTxConn.query("commit");
    const outcome6e = await rowPromise;
    assert.equal(outcome6e.ok, false);
    assert.equal(outcome6e.code, "42501");

    const { rows: [cntRow] } = await setup.query(
      "select count(*)::int as cnt from public.worker_attendance_events where worker_account_id = any($1::uuid[])",
      [[W_T1A_LOCK.workerAccountId, W_T1A_RESET.workerAccountId, W_T1A_REVOKE.workerAccountId, W_T1A_CONC_WAIT.workerAccountId, W_T1A_CONC_ROWLOCK.workerAccountId]],
    );
    assert.equal(cntRow.cnt, 0);
  });

  it("records one multipart punch through the API and reads the committed photo", async () => {
    const worker = W_SINGLE;
    const repository = createWorkerAttendanceRepository(async (name, inputs) => {
      const keys = Object.keys(inputs);
      try {
        await setup.query("begin; set local role service_role");
        const { rows } = await setup.query(
          `select public.${name}(${keys.map((key, index) => key + " => $" + (index + 1)).join(", ")}) as data`,
          Object.values(inputs),
        );
        await setup.query("commit");
        return { data: rows[0].data, error: null };
      } catch (error) {
        await setup.query("rollback");
        return { data: null, error };
      }
    });
    const objects = new Map();
    const storage = {
      bucket: () => "hrp-worker-attendance-preview",
      environment: () => "preview",
      async putPhoto({ key, bytes }) { objects.set(key, bytes); },
      async readObject(key) { return objects.get(key) ?? null; },
      async deleteObject(key) { objects.delete(key); },
    };
    const deps = {
      repository, storage,
      resolveSession: async () => ({ actor: { ok: true, actor: {
        auth_subject: worker.authSubject, app_user_id: worker.appUserId,
        verified_session_id: worker.sessionId, enabled: true,
        worker_account: {
          worker_account_id: worker.workerAccountId, account_state: "ACTIVE",
          activated_at: "2026-11-30T00:00:00Z",
        },
      } } }),
    };
    const flags = { workerPortalEnabled: "true", workerAttendanceEnabled: "true" };
    const origin = "https://vieclammienbac.com.vn";
    const photo = new File([VALID_JPEG], "photo.jpg", { type: "image/jpeg" });
    const body = new FormData();
    body.set("metadata", JSON.stringify({
      client_request_id: nextUuid(), punch_type: "CHECK_IN", entry_id: worker.entryIds[0],
      latitude: ALPHA_LAT, longitude: ALPHA_LON, accuracy_meters: 15, gps_captured_at: await dbNowIso(),
    }));
    body.set("photo", photo);
    const req = () => new Request(origin + "/api/worker/attendance/punch", {
      method: "POST", headers: { host: new URL(origin).host, origin }, body,
    });
    const response = await handleWorkerAttendancePunch(req(), flags, deps);
    assert.equal(response.status, 200, await response.clone().text());
    const first = await response.json();
    const replay = await handleWorkerAttendancePunch(req(), flags, deps);
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).event_id, first.event_id);
    assert.equal(objects.size, 1);
    const fetched = await handleWorkerAttendancePhoto(
      new Request(origin + "/api/worker/attendance/photos/" + first.event_id), first.event_id, flags, deps,
    );
    assert.equal(fetched.status, 200);
    assert.equal(fetched.headers.get("content-security-policy"), "default-src 'none'; sandbox");
    const fetchedBuf = Buffer.from(await fetched.arrayBuffer());
    const storedBytes = [...objects.values()][0];
    assert.deepEqual(fetchedBuf, Buffer.from(storedBytes));
    const fetchedMeta = await sharp(fetchedBuf).metadata();
    assert.equal(fetchedMeta.format, "jpeg");
    assert.equal(fetchedMeta.width, 8);
    assert.equal(fetchedMeta.height, 8);
    const { rows: [evPhotoRow] } = await setup.query(
      "select sha256 from public.worker_attendance_photos where event_id = $1::uuid",
      [first.event_id],
    );
    assert.equal(evPhotoRow.sha256, createHash("sha256").update(fetchedBuf).digest("hex"));
  });

  it("Suite 8: Reconciliation report v2 scopes, dedup, unlinked entries, revocation, historical project, filters & ACL", async () => {
    // Seed TEAM_B (RECRUITMENT)
    const TEAM_B = nextUuid();
    await setup.query(
      `insert into public.teams (team_id, code, display_name, department_id, active)
       values ($1::uuid, 'DOT2_TEAM_B', 'Dot 2 Team B', $2::uuid, true)`,
      [TEAM_B, deptByKey.RECRUITMENT],
    );

    // 1) HR_CATALOG_OPERATOR (has catalog caps, NOT entry_admin / BoD ALL / PM / TL / DH) -> denied
    const HR_OP_DENIED = await seedPerson({
      slug: "hr_op_denied_s8",
      displayName: "HR Catalog Op",
      deptId: deptByKey.RECRUITMENT,
    });
    await setup.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed HR Catalog Op')`,
      [grpByCode.HR_CATALOG_OPERATOR, HR_OP_DENIED.app],
    );

    // 2) HRP Team Leader on TEAM_A
    const TL_TEAM_A = await seedPerson({
      slug: "tl_team_a_s8",
      displayName: "TL Team A",
      deptId: deptByKey.RECRUITMENT,
    });
    const recTlA = nextUuid();
    await setup.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'TL A Rec', true)",
      [recTlA],
    );
    await setup.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2025-01-01', true)",
      [recTlA],
    );
    await setup.query(
      "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2025-01-01', true)",
      [recTlA, TEAM_A],
    );
    await setup.query(
      "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2025-01-01', true)",
      [TL_TEAM_A.app, recTlA],
    );
    await setup.query(
      "insert into public.direct_entry_team_leader_assignments (team_id, leader_app_user_id, leader_recruiter_id, valid_from, is_current) values ($1::uuid, $2::uuid, $3::uuid, '2025-01-01', true)",
      [TEAM_A, TL_TEAM_A.app, recTlA],
    );

    // 3) HRP Department Head on RECRUITMENT & MARKETING (isolation check)
    const DH_REC = await seedPerson({
      slug: "dh_rec_s8",
      displayName: "DH Recruitment",
      deptId: deptByKey.RECRUITMENT,
    });
    await setup.query(
      `insert into public.organization_department_heads (department_id, person_id, started_at, source_kind, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Seed DH REC')`,
      [deptByKey.RECRUITMENT, DH_REC.personId],
    );

    const DH_MKT = await seedPerson({
      slug: "dh_mkt_s8",
      displayName: "DH Marketing",
      deptId: deptByKey.MARKETING,
    });
    await setup.query(
      `insert into public.organization_department_heads (department_id, person_id, started_at, source_kind, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Seed DH MKT')`,
      [deptByKey.MARKETING, DH_MKT.personId],
    );

    // 4) Combined TL (TEAM_B) + PM (PRJ_BETA)
    const COMBO_TL_PM = await seedPerson({
      slug: "combo_tl_pm_s8",
      displayName: "Combo TL B + PM Beta",
      deptId: deptByKey.RECRUITMENT,
    });
    const recCombo = nextUuid();
    await setup.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'Combo Rec', true)",
      [recCombo],
    );
    await setup.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2025-01-01', true)",
      [recCombo],
    );
    await setup.query(
      "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2025-01-01', true)",
      [recCombo, TEAM_B],
    );
    await setup.query(
      "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2025-01-01', true)",
      [COMBO_TL_PM.app, recCombo],
    );
    await setup.query(
      "insert into public.direct_entry_team_leader_assignments (team_id, leader_app_user_id, leader_recruiter_id, valid_from, is_current) values ($1::uuid, $2::uuid, $3::uuid, '2025-01-01', true)",
      [TEAM_B, COMBO_TL_PM.app, recCombo],
    );
    const { rows: [prjBetaRow] } = await setup.query(
      "select version from public.direct_entry_projects where project_id = $1",
      [PRJ_BETA],
    );
    await serviceRpc(
      "direct_entry_assign_project_manager",
      [OWNER.auth, OWNER.app, PRJ_BETA, recCombo, authToday, prjBetaRow.version, "Assign Combo PM Beta", nextUuid()],
      ["uuid", "uuid", "text", "uuid", "date", "integer", "text", "text"],
    );

    // Seed dedicated workers in Suite 8
    const epTeamAAlpha = await seedWorkerEpisode({
      projectId: PRJ_ALPHA,
      teamId: TEAM_A,
      employeeCode: "hrp-2026-200801",
      displayName: "Nguyễn Thị Lan Anh",
    });
    const wTeamAAlpha = await seedWorkerAccount("s8_teama_01", [epTeamAAlpha]);

    const epTeamBBeta = await seedWorkerEpisode({
      projectId: PRJ_BETA,
      teamId: TEAM_B,
      recruiterId: recCombo,
      employeeCode: "hrp-2026-200802",
      displayName: "Trần Văn Trùng Ca",
    });
    const wTeamBBeta = await seedWorkerAccount("s8_teamb_overlap", [epTeamBBeta]);

    const epTeamBAlpha = await seedWorkerEpisode({
      projectId: PRJ_ALPHA,
      teamId: TEAM_B,
      recruiterId: recCombo,
      employeeCode: "hrp-2026-200803",
      displayName: "Lê Minh Quân",
    });
    const wTeamBAlpha = await seedWorkerAccount("s8_teamb_alpha", [epTeamBAlpha]);

    const epTeamABeta = await seedWorkerEpisode({
      projectId: PRJ_BETA,
      teamId: TEAM_A,
      employeeCode: "hrp-2026-200804",
      displayName: "Phạm TeamA Beta",
    });
    const wTeamABeta = await seedWorkerAccount("s8_teama_beta", [epTeamABeta]);

    // Vendor / __system_vendor__ (teams.department_id IS NULL) worker on PRJ_ALPHA:
    // never enters via team/dept scope, ONLY via HR_ALL or PM of PRJ_ALPHA
    const { rows: [sysVendorTeam] } = await setup.query(
      "select public.direct_entry_system_vendor_team_id() as team_id",
    );
    const vendorIdS8 = "vnd_dot2_s8";
    await setup.query(
      "insert into public.vendors (vendor_id, display_name, active) values ($1, 'Vendor Dot2 S8', true)",
      [vendorIdS8],
    );
    const recVendorS8 = nextUuid();
    await setup.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'Vendor Rec S8', true)",
      [recVendorS8],
    );
    await setup.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, vendor_id, valid_from, is_current) values ($1::uuid, 'vendor', $2, '2025-01-01', true)",
      [recVendorS8, vendorIdS8],
    );
    const epUnlinkedAlpha = await seedWorkerEpisode({
      projectId: PRJ_ALPHA,
      teamId: sysVendorTeam.team_id,
      recruiterId: recVendorS8,
      providerType: "vendor",
      vendorId: vendorIdS8,
      employeeCode: "hrp-2026-200805",
      displayName: "Hoàng Không Nhóm",
    });
    const wUnlinkedAlpha = await seedWorkerAccount("s8_unlinked_01", [epUnlinkedAlpha]);

    const epHistMoved = await seedWorkerEpisode({
      projectId: PRJ_ALPHA,
      teamId: TEAM_A,
      employeeCode: "hrp-2026-200806",
      displayName: "Vũ Lịch Sử",
    });
    const wHistMoved = await seedWorkerAccount("s8_hist_moved", [epHistMoved]);

    const punchNow = await dbNowIso();
    // Punch check-in + check-out for wTeamAAlpha (COMPLETED)
    const ciTeamA = punchArgs({
      worker: wTeamAAlpha,
      entryId: wTeamAAlpha.entryIds[0],
      lat: ALPHA_LAT,
      lon: ALPHA_LON,
      gpsCapturedAt: punchNow,
    });
    const ciTeamARes = await serviceRpc("worker_attendance_record_punch", ciTeamA.args, ciTeamA.casts);
    const coTeamA = punchArgs({
      worker: wTeamAAlpha,
      entryId: wTeamAAlpha.entryIds[0],
      punchType: "CHECK_OUT",
      pairedCheckinId: ciTeamARes.event_id,
      lat: ALPHA_LAT,
      lon: ALPHA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    await serviceRpc("worker_attendance_record_punch", coTeamA.args, coTeamA.casts);

    // Punch check-in for wTeamBBeta (OPEN, overlaps TEAM_B + PRJ_BETA)
    const ciOverlap = punchArgs({
      worker: wTeamBBeta,
      entryId: wTeamBBeta.entryIds[0],
      lat: BETA_LAT,
      lon: BETA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    const ciOverlapRes = await serviceRpc("worker_attendance_record_punch", ciOverlap.args, ciOverlap.casts);

    // Punch check-in for wTeamBAlpha (OPEN, TEAM_B + PRJ_ALPHA)
    const ciTeamBAlpha = punchArgs({
      worker: wTeamBAlpha,
      entryId: wTeamBAlpha.entryIds[0],
      lat: ALPHA_LAT,
      lon: ALPHA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    await serviceRpc("worker_attendance_record_punch", ciTeamBAlpha.args, ciTeamBAlpha.casts);

    // Punch check-in for wTeamABeta (OPEN, TEAM_A + PRJ_BETA)
    const ciTeamABeta = punchArgs({
      worker: wTeamABeta,
      entryId: wTeamABeta.entryIds[0],
      lat: BETA_LAT,
      lon: BETA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    await serviceRpc("worker_attendance_record_punch", ciTeamABeta.args, ciTeamABeta.casts);

    // Punch check-in for wUnlinkedAlpha (OPEN, team_id IS NULL + PRJ_ALPHA)
    const ciUnlinked = punchArgs({
      worker: wUnlinkedAlpha,
      entryId: wUnlinkedAlpha.entryIds[0],
      lat: ALPHA_LAT,
      lon: ALPHA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    await serviceRpc("worker_attendance_record_punch", ciUnlinked.args, ciUnlinked.casts);

    // Punch check-in for wHistMoved on PRJ_ALPHA, then move direct_entries.project_id -> PRJ_BETA
    const ciHist = punchArgs({
      worker: wHistMoved,
      entryId: wHistMoved.entryIds[0],
      lat: ALPHA_LAT,
      lon: ALPHA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    const ciHistRes = await serviceRpc("worker_attendance_record_punch", ciHist.args, ciHist.casts);
    await setup.query(
      "update public.direct_entries set project_id = $1, version = version + 1 where entry_id = $2::uuid",
      [PRJ_BETA, wHistMoved.entryIds[0]],
    );

    const listV2 = (actor, { projectId = null, search = null, status = null, page = 1, pageSize = 100 } = {}) =>
      serviceRpc(
        "worker_attendance_reconciliation_list_v2",
        [actor.auth, actor.app, YESTERDAY_VN, TODAY_VN, projectId, search, status, page, pageSize, 16],
        ["uuid", "uuid", "date", "date", "text", "text", "text", "integer", "integer", "integer"],
      );
    const hasAccess = (actor) =>
      serviceRpc("worker_attendance_has_reconciliation_access", [actor.auth, actor.app], ["uuid", "uuid"]);

    // has_reconciliation_access checks
    assert.equal(await hasAccess(OWNER), true);
    assert.equal(await hasAccess(HR_OP_DENIED), false);
    assert.equal(await hasAccess(QLDA_ALPHA), true);
    assert.equal(await hasAccess(TL_TEAM_A), true);
    assert.equal(await hasAccess(DH_REC), true);
    assert.equal(await hasAccess(DH_MKT), true);
    assert.equal(await hasAccess(COMBO_TL_PM), true);
    assert.equal(await hasAccess(PLAIN_STAFF), false);

    // 1. entry_admin + BoD ALL (OWNER) sees all + worker_full_name + available_projects
    const ownerRes = await listV2(OWNER);
    assert.equal(ownerRes.actor_scope, "HR_ALL");
    assert.ok(ownerRes.scope_sources.includes("ENTRY_ADMIN"));
    assert.ok(ownerRes.scope_sources.includes("ATTENDANCE_ALL"));
    assert.ok(ownerRes.available_projects.some((p) => p.project_id === PRJ_ALPHA));
    assert.ok(ownerRes.available_projects.some((p) => p.project_id === PRJ_BETA));

    // 2. HR_CATALOG_OPERATOR without entry_admin / BoD ALL / PM / TL / DH -> 42501
    const hrOpErr = await tryServiceRpc(
      "worker_attendance_reconciliation_list_v2",
      [HR_OP_DENIED.auth, HR_OP_DENIED.app, YESTERDAY_VN, TODAY_VN, null, null, null, 1, 25, 16],
      ["uuid", "uuid", "date", "date", "text", "text", "text", "integer", "integer", "integer"],
    );
    assert.equal(hrOpErr.ok, false);
    assert.equal(hrOpErr.code, "42501");

    // 3. PM-only (QLDA_ALPHA): sees PRJ_ALPHA (incl. unlinked & historical moved), rejects PRJ_BETA with 42501
    const pmRes = await listV2(QLDA_ALPHA);
    assert.equal(pmRes.actor_scope, "PROJECT_MANAGER");
    assert.deepEqual(pmRes.scope_sources, ["PROJECT_MANAGER"]);
    assert.deepEqual(pmRes.available_projects.map((p) => p.project_id), [PRJ_ALPHA]);
    assert.equal(pmRes.items.every((i) => i.project_id === PRJ_ALPHA), true);
    assert.ok(pmRes.items.some((i) => i.entry_id === wUnlinkedAlpha.entryIds[0]));
    const histInPm = pmRes.items.find((i) => i.checkin_event_id === ciHistRes.event_id);
    assert.equal(histInPm?.project_id, PRJ_ALPHA);
    assert.equal(histInPm?.project_display_name, "Dự Án Alpha (Hanoi)");
    assert.equal(histInPm?.current_entry_project_id, PRJ_BETA);
    assert.equal(histInPm?.shift_status, "PROJECT_CHANGED_MID_SHIFT");
    const pmCrossErr = await tryServiceRpc(
      "worker_attendance_reconciliation_list_v2",
      [QLDA_ALPHA.auth, QLDA_ALPHA.app, YESTERDAY_VN, TODAY_VN, PRJ_BETA, null, null, 1, 25, 16],
      ["uuid", "uuid", "date", "date", "text", "text", "text", "integer", "integer", "integer"],
    );
    assert.equal(pmCrossErr.ok, false);
    assert.equal(pmCrossErr.code, "42501");

    // 4. HRP Team (TL_TEAM_A): sees only TEAM_A shifts (never TEAM_B or unlinked team_id IS NULL)
    const tlRes = await listV2(TL_TEAM_A);
    assert.equal(tlRes.actor_scope, "TEAM_LEADER");
    assert.deepEqual(tlRes.scope_sources, ["TEAM_LEADER"]);
    assert.ok(tlRes.items.some((i) => i.entry_id === wTeamAAlpha.entryIds[0]));
    assert.ok(tlRes.items.some((i) => i.entry_id === wTeamABeta.entryIds[0]));
    assert.equal(tlRes.items.some((i) => i.entry_id === wTeamBBeta.entryIds[0]), false);
    assert.equal(tlRes.items.some((i) => i.entry_id === wTeamBAlpha.entryIds[0]), false);
    assert.equal(tlRes.items.some((i) => i.entry_id === wUnlinkedAlpha.entryIds[0]), false);

    // 5. HRP Dept (DH_REC sees TEAM_A + TEAM_B, excludes unlinked; DH_MKT sees 0 shifts)
    const dhRecRes = await listV2(DH_REC);
    assert.equal(dhRecRes.actor_scope, "DEPARTMENT_HEAD");
    assert.deepEqual(dhRecRes.scope_sources, ["DEPARTMENT_HEAD"]);
    assert.ok(dhRecRes.items.some((i) => i.entry_id === wTeamAAlpha.entryIds[0]));
    assert.ok(dhRecRes.items.some((i) => i.entry_id === wTeamBBeta.entryIds[0]));
    assert.equal(dhRecRes.items.some((i) => i.entry_id === wUnlinkedAlpha.entryIds[0]), false);

    const dhMktRes = await listV2(DH_MKT);
    assert.equal(dhMktRes.actor_scope, "DEPARTMENT_HEAD");
    assert.deepEqual(dhMktRes.scope_sources, ["DEPARTMENT_HEAD"]);
    assert.equal(dhMktRes.summary.total_shifts, 0);
    assert.deepEqual(dhMktRes.items, []);

    // 6. Combined TL (TEAM_B) + PM (PRJ_BETA) + overlapping shift dedup (counted once!)
    const comboRes = await listV2(COMBO_TL_PM);
    assert.equal(comboRes.actor_scope, "COMBINED");
    assert.deepEqual(comboRes.scope_sources, ["PROJECT_MANAGER", "TEAM_LEADER"]);
    const comboS8Ids = comboRes.items
      .filter((i) => i.employee_code_snapshot.startsWith("hrp-2026-2008"))
      .map((i) => i.entry_id)
      .sort();
    assert.deepEqual(
      comboS8Ids,
      [wTeamABeta.entryIds[0], wTeamBAlpha.entryIds[0], wTeamBBeta.entryIds[0]].sort(),
    );
    assert.equal(comboRes.summary.total_shifts, comboRes.items.length);
    assert.equal(
      comboRes.items.filter((i) => i.checkin_event_id === ciOverlapRes.event_id).length,
      1,
    );
    // Unlinked / __system_vendor__ on PRJ_ALPHA is NOT visible to COMBO_TL_PM
    assert.equal(comboRes.items.some((i) => i.entry_id === wUnlinkedAlpha.entryIds[0]), false);
    assert.deepEqual(
      comboRes.available_projects.map((p) => p.project_id).sort(),
      [PRJ_ALPHA, PRJ_BETA].sort(),
    );
    // Filter by project_id = PRJ_ALPHA on COMBO_TL_PM returns only wTeamBAlpha (not 42501)
    const comboPrjAlpha = await listV2(COMBO_TL_PM, { projectId: PRJ_ALPHA });
    assert.deepEqual(comboPrjAlpha.items.map((i) => i.entry_id), [wTeamBAlpha.entryIds[0]]);

    // 7. Search + Status filters consistently filter summary, pagination, and items
    const searchName = await listV2(OWNER, { search: "lan anh" });
    assert.equal(searchName.summary.total_shifts, 1);
    assert.equal(searchName.items[0].worker_full_name, "Nguyễn Thị Lan Anh");
    assert.equal(searchName.items[0].employee_code_snapshot, "hrp-2026-200801");

    const searchCode = await listV2(OWNER, { search: "HRP-2026-200804" });
    assert.equal(searchCode.summary.total_shifts, 1);
    assert.equal(searchCode.items[0].entry_id, wTeamABeta.entryIds[0]);

    const statusFilter = await listV2(COMBO_TL_PM, { status: "OPEN", search: "hrp-2026-2008" });
    assert.equal(statusFilter.summary.total_shifts, 3);
    assert.equal(statusFilter.summary.open_count, 3);
    assert.equal(statusFilter.summary.completed_count, 0);
    assert.equal(statusFilter.pagination.total_count, 3);

    const statusChanged = await listV2(OWNER, { status: "PROJECT_CHANGED_MID_SHIFT", search: "Vũ Lịch Sử" });
    assert.equal(statusChanged.summary.total_shifts, 1);
    assert.equal(statusChanged.summary.project_changed_mid_shift_count, 1);
    assert.equal(statusChanged.items[0].checkin_event_id, ciHistRes.event_id);

    // Invalid status & search -> 22023
    const badStatus = await tryServiceRpc(
      "worker_attendance_reconciliation_list_v2",
      [OWNER.auth, OWNER.app, YESTERDAY_VN, TODAY_VN, null, null, "BAD_STATUS", 1, 25, 16],
      ["uuid", "uuid", "date", "date", "text", "text", "text", "integer", "integer", "integer"],
    );
    assert.equal(badStatus.ok, false);
    assert.equal(badStatus.code, "22023");

    const badSearch = await tryServiceRpc(
      "worker_attendance_reconciliation_list_v2",
      [OWNER.auth, OWNER.app, YESTERDAY_VN, TODAY_VN, null, "abc\u0007", null, 1, 25, 16],
      ["uuid", "uuid", "date", "date", "text", "text", "text", "integer", "integer", "integer"],
    );
    assert.equal(badSearch.ok, false);
    assert.equal(badSearch.code, "22023");

    const tooLongSearch = await tryServiceRpc(
      "worker_attendance_reconciliation_list_v2",
      [OWNER.auth, OWNER.app, YESTERDAY_VN, TODAY_VN, null, "a".repeat(101), null, 1, 25, 16],
      ["uuid", "uuid", "date", "date", "text", "text", "text", "integer", "integer", "integer"],
    );
    assert.equal(tooLongSearch.ok, false);
    assert.equal(tooLongSearch.code, "22023");

    // 8. Revoked PM / TL / DH denied 42501 & has_reconciliation_access = false
    await setup.query(
      "update public.direct_entry_team_leader_assignments set is_current = false, valid_to = $2::date where leader_app_user_id = $1::uuid and is_current = true",
      [TL_TEAM_A.app, authToday],
    );
    assert.equal(await hasAccess(TL_TEAM_A), false);
    const tlRevoked = await tryServiceRpc(
      "worker_attendance_reconciliation_list_v2",
      [TL_TEAM_A.auth, TL_TEAM_A.app, YESTERDAY_VN, TODAY_VN, null, null, null, 1, 25, 16],
      ["uuid", "uuid", "date", "date", "text", "text", "text", "integer", "integer", "integer"],
    );
    assert.equal(tlRevoked.ok, false);
    assert.equal(tlRevoked.code, "42501");

    const { rows: [recDeptVer] } = await setup.query(
      `select d.version, h.head_assignment_id
         from public.organization_departments d
         join public.organization_department_heads h
           on h.department_id = d.department_id and h.ended_at is null
        where d.department_id = $1::uuid`,
      [deptByKey.RECRUITMENT],
    );
    await serviceRpc(
      "org_department_end_head_admin",
      [OWNER.auth, OWNER.app, deptByKey.RECRUITMENT, recDeptVer.version, recDeptVer.head_assignment_id, "Thu hồi trưởng phòng", nextUuid(), sha256("end-rec-head")],
      ["uuid", "uuid", "uuid", "integer", "uuid", "text", "uuid", "text"],
    );
    assert.equal(await hasAccess(DH_REC), false);
    const dhRevoked = await tryServiceRpc(
      "worker_attendance_reconciliation_list_v2",
      [DH_REC.auth, DH_REC.app, YESTERDAY_VN, TODAY_VN, null, null, null, 1, 25, 16],
      ["uuid", "uuid", "date", "date", "text", "text", "text", "integer", "integer", "integer"],
    );
    assert.equal(dhRevoked.ok, false);
    assert.equal(dhRevoked.code, "42501");

    const { rows: [pmAssignRow] } = await setup.query(
      `select a.assignment_id, a.version as assignment_version, p.version as project_version
         from public.direct_entry_project_manager_assignments a
         join public.direct_entry_projects p on p.project_id = a.project_id
         join public.direct_entry_app_user_recruiter_links l on l.recruiter_id = a.manager_recruiter_id
        where l.app_user_id = $1::uuid
          and a.is_current = true
          and a.revoked_at is null
        limit 1`,
      [QLDA_ALPHA.app],
    );
    await serviceRpc(
      "direct_entry_unassign_project_manager",
      [OWNER.auth, OWNER.app, pmAssignRow.assignment_id, pmAssignRow.assignment_version, pmAssignRow.project_version, "Thu hồi QLDA", nextUuid()],
      ["uuid", "uuid", "uuid", "integer", "integer", "text", "text"],
    );
    assert.equal(await hasAccess(QLDA_ALPHA), false);
    const pmRevoked = await tryServiceRpc(
      "worker_attendance_reconciliation_list_v2",
      [QLDA_ALPHA.auth, QLDA_ALPHA.app, YESTERDAY_VN, TODAY_VN, null, null, null, 1, 25, 16],
      ["uuid", "uuid", "date", "date", "text", "text", "text", "integer", "integer", "integer"],
    );
    assert.equal(pmRevoked.ok, false);
    assert.equal(pmRevoked.code, "42501");

    // 9. anon / authenticated denied 42501 on new RPCs and internal helper
    for (const role of ["anon", "authenticated"]) {
      for (const [fn, args, casts] of [
        ["worker_attendance_has_reconciliation_access", [OWNER.auth, OWNER.app], ["uuid", "uuid"]],
        ["worker_attendance_reconciliation_list_v2", [OWNER.auth, OWNER.app, YESTERDAY_VN, TODAY_VN, null, null, null, 1, 25, 16], ["uuid", "uuid", "date", "date", "text", "text", "text", "integer", "integer", "integer"]],
        ["worker_attendance__internal_resolve_reconciliation_scope", [OWNER.auth, OWNER.app], ["uuid", "uuid"]],
      ]) {
        const res = await tryRoleRpc(role, fn, args, casts);
        assert.equal(res.ok, false, `${role} denied ${fn}`);
        assert.equal(res.code, "42501");
      }
    }
  });

  it("Suite 9: Mid-shift project transfer (<16h same/new entry_id, parallel ON block, GPS failure rollback, replay, concurrency & permanent reconciliation status)", async () => {
    // Seed 3rd project PRJ_GAMMA (Da Nang)
    const PRJ_GAMMA = "prj_dot2_gamma";
    const GAMMA_LAT = 16.054407;
    const GAMMA_LON = 108.202167;
    await setup.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Dự Án Gamma (Da Nang)', true, 1)`,
      [PRJ_GAMMA],
    );
    await serviceRpc(
      "direct_entry_update_project_location",
      [OWNER.auth, OWNER.app, PRJ_GAMMA, 1, "Da Nang Site", GAMMA_LAT, GAMMA_LON, 200, false, "Confirm Gamma coords", nextUuid()],
      ["uuid", "uuid", "text", "integer", "text", "numeric", "numeric", "integer", "boolean", "text", "text"],
    );

    const callGetContextApi = async (worker) => {
      const repo = createWorkerAttendanceRepository(async (name, inputs) => {
        const keys = Object.keys(inputs);
        try {
          await setup.query("begin; set local role service_role");
          const { rows } = await setup.query(
            `select public.${name}(${keys.map((k, i) => k + " => $" + (i + 1)).join(", ")}) as data`,
            Object.values(inputs),
          );
          await setup.query("commit");
          return { data: rows[0].data, error: null };
        } catch (error) {
          await setup.query("rollback").catch(() => {});
          return { data: null, error };
        }
      });
      const res = await handleWorkerAttendanceGetContext(
        new Request("https://vieclammienbac.com.vn/api/worker/attendance/context"),
        { workerPortalEnabled: "true", workerAttendanceEnabled: "true" },
        {
          repository: repo,
          resolveSession: async () => ({
            actor: {
              ok: true,
              actor: {
                auth_subject: worker.authSubject,
                app_user_id: worker.appUserId,
                verified_session_id: worker.sessionId,
                enabled: true,
                worker_account: {
                  worker_account_id: worker.workerAccountId,
                  account_state: "ACTIVE",
                  activated_at: "2026-11-30T00:00:00Z",
                },
              },
            },
          }),
        },
      );
      assert.equal(res.status, 200);
      return res.json();
    };

    // 9a. <16h transfer on same entry_id: Alpha -> Beta -> Alpha -> Gamma
    const epSame = await seedWorkerEpisode({
      projectId: PRJ_ALPHA,
      employeeCode: "hrp-2026-200901",
      displayName: "Trần Chuyển Dự Án",
    });
    const wSame = await seedWorkerAccount("s9_same", [epSame]);

    const ciAlpha = punchArgs({
      worker: wSame,
      entryId: wSame.entryIds[0],
      lat: ALPHA_LAT,
      lon: ALPHA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    const ciAlphaRes = await serviceRpc("worker_attendance_record_punch", ciAlpha.args, ciAlpha.casts);

    // Re-punch at same project Alpha (<16h) -> PT409
    const dupAlpha = punchArgs({
      worker: wSame,
      entryId: wSame.entryIds[0],
      lat: ALPHA_LAT,
      lon: ALPHA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    const dupAlphaErr = await tryServiceRpc("worker_attendance_record_punch", dupAlpha.args, dupAlpha.casts);
    assert.equal(dupAlphaErr.ok, false);
    assert.equal(dupAlphaErr.code, "PT409");
    assert.match(dupAlphaErr.message, /WORKER_ATTENDANCE_OPEN_SHIFT_EXISTS/);

    const ctxBefore = await callGetContextApi(wSame);
    assert.equal(ctxBefore.open_shift?.event_id, ciAlphaRes.event_id);
    assert.equal(ctxBefore.open_shift?.project_id, PRJ_ALPHA);
    assert.equal(ctxBefore.open_shift?.checkout_allowed, true);
    assert.equal(ctxBefore.stale_open_shift, null);

    // Admin updates same entry_id -> PRJ_BETA
    await setup.query(
      "update public.direct_entries set project_id = $1, version = version + 1 where entry_id = $2::uuid",
      [PRJ_BETA, wSame.entryIds[0]],
    );

    const ctxAfter = await callGetContextApi(wSame);
    assert.equal(ctxAfter.open_shift, null);
    assert.equal(ctxAfter.stale_open_shift?.event_id, ciAlphaRes.event_id);
    assert.equal(ctxAfter.stale_open_shift?.project_id, PRJ_ALPHA);
    assert.equal(ctxAfter.stale_open_shift?.current_entry_project_id, PRJ_BETA);
    assert.equal(ctxAfter.stale_open_shift?.project_changed_mid_shift, true);
    assert.equal(ctxAfter.stale_open_shift?.status, "PROJECT_CHANGED_MID_SHIFT");
    assert.equal(ctxAfter.eligible_episodes[0]?.project_id, PRJ_BETA);

    console.log("[Suite 9 GET /api/worker/attendance/context BEFORE transfer]", JSON.stringify(ctxBefore));
    console.log("[Suite 9 GET /api/worker/attendance/context AFTER transfer]", JSON.stringify(ctxAfter));

    // 9b. GPS rejected at new project Beta -> leaves old shift at Alpha unclosed!
    const badGpsBeta = punchArgs({
      worker: wSame,
      entryId: wSame.entryIds[0],
      lat: ALPHA_LAT,
      lon: ALPHA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    const badGpsErr = await tryServiceRpc("worker_attendance_record_punch", badGpsBeta.args, badGpsBeta.casts);
    assert.equal(badGpsErr.ok, false);
    assert.equal(badGpsErr.code, "22023");
    assert.match(badGpsErr.message, /WORKER_ATTENDANCE_OUT_OF_RADIUS/);
    const ctxAfterBadGps = await callGetContextApi(wSame);
    assert.equal(ctxAfterBadGps.stale_open_shift?.event_id, ciAlphaRes.event_id);

    // 9c. Valid CHECK_IN at Beta (<16h) -> succeeds & auto-closes Alpha with reason PROJECT_CHANGED_MID_SHIFT
    const ciBeta = punchArgs({
      worker: wSame,
      entryId: wSame.entryIds[0],
      lat: BETA_LAT,
      lon: BETA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    const ciBetaRes = await serviceRpc("worker_attendance_record_punch", ciBeta.args, ciBeta.casts);
    assert.equal(ciBetaRes.action, "CONFIRMED");
    assert.equal(ciBetaRes.auto_closed_prior_checkin_id, ciAlphaRes.event_id);
    const { rows: [betaRow] } = await setup.query(
      "select auto_closed_prior_reason from public.worker_attendance_events where event_id = $1::uuid",
      [ciBetaRes.event_id],
    );
    assert.equal(betaRow.auto_closed_prior_reason, "PROJECT_CHANGED_MID_SHIFT");

    // Idempotency replay on the transfer punch returns REPLAY_CONFIRMED with 0 duplicate events
    const ciBetaReplay = await serviceRpc("worker_attendance_record_punch", ciBeta.args, ciBeta.casts);
    assert.equal(ciBetaReplay.action, "REPLAY_CONFIRMED");
    assert.equal(ciBetaReplay.replayed, true);
    assert.equal(ciBetaReplay.event_id, ciBetaRes.event_id);
    assert.equal(ciBetaReplay.auto_closed_prior_checkin_id, ciAlphaRes.event_id);

    // History: Alpha left OPEN -> MISSING_CHECKOUT, Beta is OPEN
    const histAfterBeta = await serviceRpc(
      "worker_attendance_list_history",
      [wSame.authSubject, wSame.appUserId, wSame.sessionId, 1],
      ["uuid", "uuid", "uuid", "integer"],
    );
    const histAlpha = histAfterBeta.items.find((i) => i.event_id === ciAlphaRes.event_id);
    const histBeta = histAfterBeta.items.find((i) => i.event_id === ciBetaRes.event_id);
    assert.equal(histAlpha?.status, "MISSING_CHECKOUT");
    assert.equal(histBeta?.status, "OPEN");

    // 9d. Transfer back to original Alpha, then to 3rd project Gamma -> old Alpha & Beta shifts stay permanently PROJECT_CHANGED_MID_SHIFT
    await setup.query(
      "update public.direct_entries set project_id = $1, version = version + 1 where entry_id = $2::uuid",
      [PRJ_ALPHA, wSame.entryIds[0]],
    );
    const ciBackAlpha = punchArgs({
      worker: wSame,
      entryId: wSame.entryIds[0],
      lat: ALPHA_LAT,
      lon: ALPHA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    const ciBackAlphaRes = await serviceRpc("worker_attendance_record_punch", ciBackAlpha.args, ciBackAlpha.casts);
    assert.equal(ciBackAlphaRes.auto_closed_prior_checkin_id, ciBetaRes.event_id);

    await setup.query(
      "update public.direct_entries set project_id = $1, version = version + 1 where entry_id = $2::uuid",
      [PRJ_GAMMA, wSame.entryIds[0]],
    );
    const ciGamma = punchArgs({
      worker: wSame,
      entryId: wSame.entryIds[0],
      lat: GAMMA_LAT,
      lon: GAMMA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    const ciGammaRes = await serviceRpc("worker_attendance_record_punch", ciGamma.args, ciGamma.casts);
    assert.equal(ciGammaRes.auto_closed_prior_checkin_id, ciBackAlphaRes.event_id);

    const recList = await serviceRpc(
      "worker_attendance_reconciliation_list_v2",
      [OWNER.auth, OWNER.app, YESTERDAY_VN, TODAY_VN, null, "hrp-2026-200901", null, 1, 25, 16],
      ["uuid", "uuid", "date", "date", "text", "text", "text", "integer", "integer", "integer"],
    );
    assert.equal(recList.summary.total_shifts, 4);
    const recAlpha1 = recList.items.find((i) => i.checkin_event_id === ciAlphaRes.event_id);
    const recBeta = recList.items.find((i) => i.checkin_event_id === ciBetaRes.event_id);
    const recAlpha2 = recList.items.find((i) => i.checkin_event_id === ciBackAlphaRes.event_id);
    const recGamma = recList.items.find((i) => i.checkin_event_id === ciGammaRes.event_id);
    for (const [row, expectedProj] of [
      [recAlpha1, PRJ_ALPHA],
      [recBeta, PRJ_BETA],
      [recAlpha2, PRJ_ALPHA],
    ]) {
      assert.equal(row?.shift_status, "PROJECT_CHANGED_MID_SHIFT");
      assert.equal(row?.project_id, expectedProj);
      assert.equal(row?.checkout_at, null);
      assert.equal(row?.auto_closed, true);
    }
    assert.equal(recGamma?.shift_status, "OPEN");
    assert.equal(recGamma?.project_id, PRJ_GAMMA);

    // 9e. <16h transfer to NEW verified entry_id (old ep1 OFF -> new ep2 ON)
    const epOld = await seedWorkerEpisode({
      projectId: PRJ_ALPHA,
      employeeCode: "hrp-2026-200902",
      displayName: "Lê Chuyển Đợt",
    });
    const wNewEp = await seedWorkerAccount("s9_new_ep", [epOld]);
    const ciEpOld = punchArgs({
      worker: wNewEp,
      entryId: epOld.entryId,
      lat: ALPHA_LAT,
      lon: ALPHA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    const ciEpOldRes = await serviceRpc("worker_attendance_record_punch", ciEpOld.args, ciEpOld.casts);

    // Mark epOld OFF effective TODAY_VN, then onboard & verify epNew (ON at PRJ_BETA)
    const { rows: [offReasonOld] } = await setup.query(
      "select public.direct_entry_reason($1::uuid, 'Transfer out') as reason_id",
      [OWNER.app],
    );
    await setup.query(
      `insert into public.direct_entry_employment_status_events (
         entry_id, status, effective_date, leave_date, leave_reason_text, version, actor_user_id, reason_id
       ) values ($1::uuid, 'OFF', $2::date, $2::date, 'Chuyển dự án', 2, $3::uuid, $4::uuid)`,
      [epOld.entryId, TODAY_VN, OWNER.app, offReasonOld.reason_id],
    );
    const epNew = await seedWorkerEpisode({
      projectId: PRJ_BETA,
      cccd: epOld.cccd,
      firstWorkDate: TODAY_VN,
      employeeCode: "hrp-2026-200903",
      displayName: "Lê Chuyển Đợt",
      status: "ON",
    });
    const epNewStatus = await serviceRpc(
      "worker_account_get_entry_status",
      [OWNER.auth, OWNER.app, epNew.entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(epNewStatus.ui_state, "ALREADY_CREATED");
    assert.equal(epNewStatus.entry_linked, true);

    const ctxNewEp = await callGetContextApi(wNewEp);
    assert.equal(ctxNewEp.open_shift, null);
    assert.equal(ctxNewEp.stale_open_shift?.status, "PROJECT_CHANGED_MID_SHIFT");
    assert.equal(ctxNewEp.stale_open_shift?.current_entry_project_id, PRJ_BETA);

    const ciEpNew = punchArgs({
      worker: wNewEp,
      entryId: null, // auto-selects epNew
      lat: BETA_LAT,
      lon: BETA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    const ciEpNewRes = await serviceRpc("worker_attendance_record_punch", ciEpNew.args, ciEpNew.casts);
    assert.equal(ciEpNewRes.entry_id, epNew.entryId);
    assert.equal(ciEpNewRes.auto_closed_prior_checkin_id, ciEpOldRes.event_id);

    // 9f. Two parallel ON episodes block cross-episode CHECK_IN with PT409
    const parCccd = nextCccd();
    const parEp1 = await seedWorkerEpisode({
      projectId: PRJ_ALPHA,
      cccd: parCccd,
      employeeCode: "hrp-2026-200904",
      displayName: "Phạm Song Song",
    });
    const parEp2 = await seedWorkerEpisode({
      projectId: PRJ_BETA,
      cccd: parCccd,
      employeeCode: "hrp-2026-200905",
      displayName: "Phạm Song Song",
    });
    // Confirm parEp2 as true parallel ON (not a PENDING transfer from parEp1)
    await setup.query(
      `update public.direct_entries
          set transfer_source_entry_id = null,
              intake_confirmation_status = 'CONFIRMED',
              version = version + 1
        where entry_id = $1::uuid`,
      [parEp2.entryId],
    );
    const wParallel = await seedWorkerAccount("s9_parallel", [parEp1, parEp2]);
    const ciPar1 = punchArgs({
      worker: wParallel,
      entryId: parEp1.entryId,
      lat: ALPHA_LAT,
      lon: ALPHA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    await serviceRpc("worker_attendance_record_punch", ciPar1.args, ciPar1.casts);

    const ctxPar = await callGetContextApi(wParallel);
    assert.equal(ctxPar.open_shift?.project_id, PRJ_ALPHA);
    assert.equal(ctxPar.open_shift?.checkout_allowed, true);
    assert.equal(ctxPar.stale_open_shift, null);

    const ciPar2 = punchArgs({
      worker: wParallel,
      entryId: parEp2.entryId,
      lat: BETA_LAT,
      lon: BETA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    const parErr = await tryServiceRpc("worker_attendance_record_punch", ciPar2.args, ciPar2.casts);
    assert.equal(parErr.ok, false);
    assert.equal(parErr.code, "PT409");
    assert.match(parErr.message, /WORKER_ATTENDANCE_OPEN_SHIFT_EXISTS/);

    // 9g. 2-connection PG concurrency race on mid-shift transfer: 1 succeeds + 1 PT409
    const epRace = await seedWorkerEpisode({
      projectId: PRJ_ALPHA,
      employeeCode: "hrp-2026-200906",
      displayName: "Đỗ Đua Chuyển Ca",
    });
    const wRace = await seedWorkerAccount("s9_race", [epRace]);
    const ciRaceOld = punchArgs({
      worker: wRace,
      entryId: wRace.entryIds[0],
      lat: ALPHA_LAT,
      lon: ALPHA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    const ciRaceOldRes = await serviceRpc("worker_attendance_record_punch", ciRaceOld.args, ciRaceOld.casts);

    await setup.query(
      "update public.direct_entries set project_id = $1, version = version + 1 where entry_id = $2::uuid",
      [PRJ_BETA, wRace.entryIds[0]],
    );

    const raceNow = await dbNowIso();
    const raceReq1 = punchArgs({
      worker: wRace,
      entryId: wRace.entryIds[0],
      lat: BETA_LAT,
      lon: BETA_LON,
      gpsCapturedAt: raceNow,
    });
    const raceReq2 = punchArgs({
      worker: wRace,
      entryId: wRace.entryIds[0],
      lat: BETA_LAT,
      lon: BETA_LON,
      gpsCapturedAt: raceNow,
    });

    const raceConn1 = await connect(port, "dot2-s9-race-1");
    const raceConn2 = await connect(port, "dot2-s9-race-2");
    clients.push(raceConn1, raceConn2);

    // Hold worker advisory lock briefly so both connections hit the exact serialization point simultaneously
    const holdRace = await connect(port, "dot2-s9-race-hold");
    clients.push(holdRace);
    await holdRace.query("begin");
    await holdRace.query("select pg_advisory_xact_lock(hashtext('worker-att'), hashtext($1))", [wRace.workerAccountId]);

    const p1 = roleRpcOn(raceConn1, "service_role", "worker_attendance_record_punch", raceReq1.args, raceReq1.casts)
      .then((data) => ({ ok: true, data }), (err) => ({ ok: false, code: err?.code, message: err?.message }));
    const p2 = roleRpcOn(raceConn2, "service_role", "worker_attendance_record_punch", raceReq2.args, raceReq2.casts)
      .then((data) => ({ ok: true, data }), (err) => ({ ok: false, code: err?.code, message: err?.message }));

    await waitForLockWait("dot2-s9-race-1");
    await waitForLockWait("dot2-s9-race-2");
    await holdRace.query("rollback");

    const [r1, r2] = await Promise.all([p1, p2]);
    const successes = [r1, r2].filter((r) => r.ok);
    const failures = [r1, r2].filter((r) => !r.ok);
    assert.equal(successes.length, 1);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].code, "PT409");
    assert.match(failures[0].message, /WORKER_ATTENDANCE_OPEN_SHIFT_EXISTS/);
    assert.equal(successes[0].data.auto_closed_prior_checkin_id, ciRaceOldRes.event_id);

    const { rows: raceEvents } = await setup.query(
      "select event_id, auto_closed_prior_checkin_id, auto_closed_prior_reason from public.worker_attendance_events where worker_account_id = $1::uuid order by recorded_at asc",
      [wRace.workerAccountId],
    );
    assert.equal(raceEvents.length, 2);
    assert.equal(raceEvents[1].auto_closed_prior_checkin_id, ciRaceOldRes.event_id);
    assert.equal(raceEvents[1].auto_closed_prior_reason, "PROJECT_CHANGED_MID_SHIFT");

    // 9h. Mid-shift transfer A -> B with parallel ON episode at C (<16h):
    //     get_context shows ONLY B eligible (C moved to ineligible_episodes with OPEN_SHIFT_PROJECT_MISMATCH),
    //     CHECK_IN at C fails PT409 leaving A unclosed, invalid GPS at B fails leaving A unclosed,
    //     CHECK_IN at B succeeds and stays PROJECT_CHANGED_MID_SHIFT after returning to A.
    const parTransferCccd = nextCccd();
    const epTrA = await seedWorkerEpisode({
      projectId: PRJ_ALPHA,
      cccd: parTransferCccd,
      employeeCode: "hrp-2026-200907",
      displayName: "Nguyễn Song Song B-C",
    });
    const epTrC = await seedWorkerEpisode({
      projectId: PRJ_GAMMA,
      cccd: parTransferCccd,
      employeeCode: "hrp-2026-200908",
      displayName: "Nguyễn Song Song B-C",
    });
    // Confirm epTrC as true parallel ON (not a PENDING transfer from epTrA)
    await setup.query(
      `update public.direct_entries
          set transfer_source_entry_id = null,
              intake_confirmation_status = 'CONFIRMED',
              version = version + 1
        where entry_id = $1::uuid`,
      [epTrC.entryId],
    );
    const wTrBC = await seedWorkerAccount("s9_tr_bc", [epTrA, epTrC]);

    const ciTrA = punchArgs({
      worker: wTrBC,
      entryId: epTrA.entryId,
      lat: ALPHA_LAT,
      lon: ALPHA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    const ciTrARes = await serviceRpc("worker_attendance_record_punch", ciTrA.args, ciTrA.casts);

    // Mark epTrA OFF and onboard epTrB at PRJ_BETA (while epTrC at PRJ_GAMMA stays ON!)
    const { rows: [offTrReason] } = await setup.query(
      "select public.direct_entry_reason($1::uuid, 'Transfer A -> B with parallel C') as reason_id",
      [OWNER.app],
    );
    await setup.query(
      `insert into public.direct_entry_employment_status_events (
         entry_id, status, effective_date, leave_date, leave_reason_text, version, actor_user_id, reason_id
       ) values ($1::uuid, 'OFF', $2::date, $2::date, 'Chuyển sang B', 2, $3::uuid, $4::uuid)`,
      [epTrA.entryId, TODAY_VN, OWNER.app, offTrReason.reason_id],
    );
    const epTrB = await seedWorkerEpisode({
      projectId: PRJ_BETA,
      cccd: parTransferCccd,
      firstWorkDate: TODAY_VN,
      employeeCode: "hrp-2026-200909",
      displayName: "Nguyễn Song Song B-C",
    });
    const epTrBStatus = await serviceRpc(
      "worker_account_get_entry_status",
      [OWNER.auth, OWNER.app, epTrB.entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(epTrBStatus.ui_state, "ALREADY_CREATED");
    assert.equal(epTrBStatus.entry_linked, true);

    const ctxTrBC = await callGetContextApi(wTrBC);
    assert.equal(ctxTrBC.open_shift, null);
    assert.equal(ctxTrBC.stale_open_shift?.status, "PROJECT_CHANGED_MID_SHIFT");
    assert.equal(ctxTrBC.stale_open_shift?.project_id, PRJ_ALPHA);
    assert.equal(ctxTrBC.stale_open_shift?.current_entry_project_id, PRJ_BETA);
    assert.deepEqual(
      ctxTrBC.eligible_episodes.map((ep) => ep.entry_id),
      [epTrB.entryId],
    );
    assert.equal(ctxTrBC.selection_required, false);
    const ineligC = ctxTrBC.ineligible_episodes.find((ep) => ep.entry_id === epTrC.entryId);
    assert.equal(ineligC?.reason, "OPEN_SHIFT_PROJECT_MISMATCH");

    // Attempting CHECK_IN at parallel C (<16h) MUST fail PT409 and leave A unclosed!
    const punchAtC = punchArgs({
      worker: wTrBC,
      entryId: epTrC.entryId,
      lat: GAMMA_LAT,
      lon: GAMMA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    const punchAtCErr = await tryServiceRpc("worker_attendance_record_punch", punchAtC.args, punchAtC.casts);
    assert.equal(punchAtCErr.ok, false);
    assert.equal(punchAtCErr.code, "PT409");
    assert.match(punchAtCErr.message, /WORKER_ATTENDANCE_OPEN_SHIFT_EXISTS/);

    // Invalid GPS at target B fails 22023 and leaves A unclosed!
    const badGpsTrB = punchArgs({
      worker: wTrBC,
      entryId: epTrB.entryId,
      lat: ALPHA_LAT,
      lon: ALPHA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    const badGpsTrBErr = await tryServiceRpc("worker_attendance_record_punch", badGpsTrB.args, badGpsTrB.casts);
    assert.equal(badGpsTrBErr.ok, false);
    assert.equal(badGpsTrBErr.code, "22023");

    // Confirm A is still open/unclosed before valid B check-in
    const { rows: [unclosedA] } = await setup.query(
      "select count(*)::int as cnt from public.worker_attendance_events where auto_closed_prior_checkin_id = $1::uuid",
      [ciTrARes.event_id],
    );
    assert.equal(unclosedA.cnt, 0);

    // Auto-select (p_entry_id = null) + valid GPS at target B succeeds and closes A with PROJECT_CHANGED_MID_SHIFT
    const punchAtB = punchArgs({
      worker: wTrBC,
      entryId: null,
      lat: BETA_LAT,
      lon: BETA_LON,
      gpsCapturedAt: await dbNowIso(),
    });
    const punchAtBRes = await serviceRpc("worker_attendance_record_punch", punchAtB.args, punchAtB.casts);
    assert.equal(punchAtBRes.entry_id, epTrB.entryId);
    assert.equal(punchAtBRes.auto_closed_prior_checkin_id, ciTrARes.event_id);

    // Transfer back to A on a new episode epTrA2 -> old A shift remains permanently PROJECT_CHANGED_MID_SHIFT
    const { rows: [offTrBReason] } = await setup.query(
      "select public.direct_entry_reason($1::uuid, 'Return to A') as reason_id",
      [OWNER.app],
    );
    await setup.query(
      `insert into public.direct_entry_employment_status_events (
         entry_id, status, effective_date, leave_date, leave_reason_text, version, actor_user_id, reason_id
       ) values ($1::uuid, 'OFF', $2::date, $2::date, 'Quay lại A', 2, $3::uuid, $4::uuid)`,
      [epTrB.entryId, TODAY_VN, OWNER.app, offTrBReason.reason_id],
    );
    const epTrA2 = await seedWorkerEpisode({
      projectId: PRJ_ALPHA,
      cccd: parTransferCccd,
      firstWorkDate: TODAY_VN,
      employeeCode: "hrp-2026-200910",
      displayName: "Nguyễn Song Song B-C",
    });
    const epTrA2Status = await serviceRpc(
      "worker_account_get_entry_status",
      [OWNER.auth, OWNER.app, epTrA2.entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(epTrA2Status.ui_state, "ALREADY_CREATED");
    assert.equal(epTrA2Status.entry_linked, true);
    const recTrBC = await serviceRpc(
      "worker_attendance_reconciliation_list_v2",
      [OWNER.auth, OWNER.app, YESTERDAY_VN, TODAY_VN, null, "Nguyễn Song Song B-C", null, 1, 25, 16],
      ["uuid", "uuid", "date", "date", "text", "text", "text", "integer", "integer", "integer"],
    );
    const shiftTrA = recTrBC.items.find((i) => i.checkin_event_id === ciTrARes.event_id);
    assert.equal(shiftTrA?.shift_status, "PROJECT_CHANGED_MID_SHIFT");
    assert.equal(shiftTrA?.project_id, PRJ_ALPHA);

    // 9i. Legacy row (auto_closed_prior_reason IS NULL, ci at A, de.project_id = A, >16h auto-closed by nx at B)
    //     MUST preserve MISSING_CHECKOUT in BOTH list_v2 and export!
    const legCccd = nextCccd();
    const epLegA = await seedWorkerEpisode({
      projectId: PRJ_ALPHA,
      cccd: legCccd,
      employeeCode: "hrp-2026-200911",
      displayName: "Đặng Lỗi Thời",
    });
    const epLegB = await seedWorkerEpisode({
      projectId: PRJ_BETA,
      cccd: legCccd,
      employeeCode: "hrp-2026-200912",
      displayName: "Đặng Lỗi Thời",
    });
    const wLegacy = await seedWorkerAccount("s9_legacy", [epLegA, epLegB]);
    const legOldId = nextUuid();
    const legNewId = nextUuid();
    await setup.query(
      `insert into public.worker_attendance_events (
         event_id, worker_account_id, entry_id, employee_code_snapshot, project_id,
         project_version_snapshot, punch_type, paired_checkin_id, shift_business_date,
         recorded_at, latitude, longitude, accuracy_meters, gps_captured_at,
         project_latitude_snapshot, project_longitude_snapshot, radius_meters_used,
         distance_meters_exact, client_request_id, request_fingerprint,
         auto_closed_prior_checkin_id, auto_closed_prior_reason
       ) values
       (
         $1::uuid, $3::uuid, $4::uuid, 'hrp-2026-200911', $6, 1, 'CHECK_IN', null, $8::date,
         clock_timestamp() - interval '20 hours', $10, $11, 10, clock_timestamp() - interval '20 hours',
         $17, $18, 200, 5.0, $12::uuid, $14, null, null
       ),
       (
         $2::uuid, $3::uuid, $5::uuid, 'hrp-2026-200912', $7, 1, 'CHECK_IN', null, $9::date,
         clock_timestamp(), $15, $16, 10, clock_timestamp(),
         $19, $20, 200, 5.0, $13::uuid, $14, $1::uuid, null
       )`,
      [
        legOldId,
        legNewId,
        wLegacy.workerAccountId,
        epLegA.entryId,
        epLegB.entryId,
        PRJ_ALPHA,
        PRJ_BETA,
        YESTERDAY_VN,
        TODAY_VN,
        ALPHA_LAT,
        ALPHA_LON,
        nextUuid(),
        nextUuid(),
        "b".repeat(64),
        BETA_LAT,
        BETA_LON,
        ALPHA_LAT,
        ALPHA_LON,
        BETA_LAT,
        BETA_LON,
      ],
    );

    const legList = await serviceRpc(
      "worker_attendance_reconciliation_list_v2",
      [OWNER.auth, OWNER.app, YESTERDAY_VN, TODAY_VN, null, "hrp-2026-200911", null, 1, 25, 16],
      ["uuid", "uuid", "date", "date", "text", "text", "text", "integer", "integer", "integer"],
    );
    assert.equal(legList.items.length, 1);
    assert.equal(legList.items[0].checkin_event_id, legOldId);
    assert.equal(legList.items[0].shift_status, "MISSING_CHECKOUT");
    assert.equal(legList.items[0].project_changed_mid_shift, false);
    assert.equal(legList.items[0].current_entry_project_id, PRJ_ALPHA);

    // 9j. PG18 single-snapshot worker_attendance_reconciliation_export (HRP + PM scopes, filters, 422 cap)
    const expAll = await serviceRpc(
      "worker_attendance_reconciliation_export",
      [OWNER.auth, OWNER.app, YESTERDAY_VN, TODAY_VN, null, "hrp-2026-200911", null, 16, 10000],
      ["uuid", "uuid", "date", "date", "text", "text", "text", "integer", "integer"],
    );
    assert.equal(expAll.actor_scope, "HR_ALL");
    assert.equal(expAll.total_count, 1);
    assert.equal(expAll.items[0].checkin_event_id, legOldId);
    assert.equal(expAll.items[0].shift_status, "MISSING_CHECKOUT");

    // Re-assign PM on PRJ_ALPHA temporarily to verify PM scope & cross-project 42501 on export RPC
    const expPmRecId = nextUuid();
    const expPmActor = await seedPerson({
      slug: "exp_pm_alpha_s9",
      displayName: "Export PM Alpha",
      deptId: deptByKey.RECRUITMENT,
    });
    await setup.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'Export PM Rec', true)",
      [expPmRecId],
    );
    await setup.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2025-01-01', true)",
      [expPmRecId],
    );
    await setup.query(
      "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2025-01-01', true)",
      [expPmRecId, TEAM_A],
    );
    await setup.query(
      "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2025-01-01', true)",
      [expPmActor.app, expPmRecId],
    );
    const { rows: [alphaVerRow] } = await setup.query(
      "select version from public.direct_entry_projects where project_id = $1",
      [PRJ_ALPHA],
    );
    await serviceRpc(
      "direct_entry_assign_project_manager",
      [OWNER.auth, OWNER.app, PRJ_ALPHA, expPmRecId, authToday, alphaVerRow.version, "Assign Exp PM Alpha", nextUuid()],
      ["uuid", "uuid", "text", "uuid", "date", "integer", "text", "text"],
    );
    const expPmOk = await serviceRpc(
      "worker_attendance_reconciliation_export",
      [expPmActor.auth, expPmActor.app, YESTERDAY_VN, TODAY_VN, null, null, null, 16, 10000],
      ["uuid", "uuid", "date", "date", "text", "text", "text", "integer", "integer"],
    );
    assert.equal(expPmOk.actor_scope, "PROJECT_MANAGER");
    assert.equal(expPmOk.items.every((i) => i.project_id === PRJ_ALPHA), true);
    assert.ok(expPmOk.total_count >= 2);
    const expPmDenied = await tryServiceRpc(
      "worker_attendance_reconciliation_export",
      [expPmActor.auth, expPmActor.app, YESTERDAY_VN, TODAY_VN, PRJ_BETA, null, null, 16, 10000],
      ["uuid", "uuid", "date", "date", "text", "text", "text", "integer", "integer"],
    );
    assert.equal(expPmDenied.ok, false);
    assert.equal(expPmDenied.code, "42501");

    // Row cap exceeded -> 22023 WORKER_ATTENDANCE_EXPORT_LIMIT_EXCEEDED (repository maps to 422)
    const expCapErr = await tryServiceRpc(
      "worker_attendance_reconciliation_export",
      [OWNER.auth, OWNER.app, YESTERDAY_VN, TODAY_VN, null, null, null, 16, 1],
      ["uuid", "uuid", "date", "date", "text", "text", "text", "integer", "integer"],
    );
    assert.equal(expCapErr.ok, false);
    assert.equal(expCapErr.code, "22023");
    assert.match(expCapErr.message, /WORKER_ATTENDANCE_EXPORT_LIMIT_EXCEEDED/);

    // 9k. anon / authenticated denied 42501 on new RPCs & internal helpers
    for (const role of ["anon", "authenticated"]) {
      for (const [fn, args, casts] of [
        ["worker_attendance__internal_detect_mid_shift_project_change", [wSame.workerAccountId, wSame.entryIds[0], PRJ_ALPHA, TODAY_VN], ["uuid", "uuid", "text", "date"]],
        ["worker_attendance_reconciliation_export", [OWNER.auth, OWNER.app, YESTERDAY_VN, TODAY_VN, null, null, null, 16, 10000], ["uuid", "uuid", "date", "date", "text", "text", "text", "integer", "integer"]],
      ]) {
        const res = await tryRoleRpc(role, fn, args, casts);
        assert.equal(res.ok, false, `${role} denied ${fn}`);
        assert.equal(res.code, "42501");
      }
    }
  });
});
