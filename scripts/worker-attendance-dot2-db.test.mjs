/**
 * Đợt 2 Worker Attendance — Production Migration, Storage Recovery & Real PG18 Concurrency Suite.
 *
 * Boots an isolated PostgreSQL 18 cluster (`initdb` + `pg_ctl`), runs `runMigrationApply`
 * over `supabase/migrations/` (including PR #66 Phase 1 + `20261201130000_worker_attendance_dot2.sql`),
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
import { mkdtemp, readdir, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import {
  confirmWorkerAttendanceIntent,
  runWorkerAttendanceIntentReaper,
  runWorkerAttendancePhotoPurgeReaper,
} from "../src/lib/worker-attendance/confirm-service.ts";
import { createWorkerAttendanceRepository } from "../src/lib/worker-attendance/repository.ts";
import { runMigrationApply } from "./lib/migration-validation.mjs";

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

const VALID_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01,
  0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
]);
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
function addIsoMinutes(iso, minutes) {
  return addIsoSeconds(iso, minutes * 60);
}
function addIsoHours(iso, hours) {
  return addIsoSeconds(iso, hours * 3600);
}

function createMockS3() {
  const store = new Map();
  const keyFor = (bucket, key) => `${bucket}::${key}`;
  return {
    put(bucket, key, obj, createdAtIso = new Date().toISOString()) {
      assert.ok(bucket && key, "bucket and key required");
      const body = obj.body ?? VALID_JPEG;
      store.set(keyFor(bucket, key), {
        bucket,
        key,
        sizeBytes: obj.sizeBytes ?? body.byteLength,
        mimeType: obj.mimeType ?? "image/jpeg",
        sha256: obj.sha256 ?? VALID_JPEG_SHA,
        createdAtMs: Date.parse(createdAtIso),
        body,
      });
    },
    beginPresignedUpload({
      bucket,
      key,
      startedAtIso,
      urlExpiresAtIso,
      sizeBytes,
      mimeType,
      sha256: fileSha,
      body = VALID_JPEG,
    }) {
      if (Date.parse(startedAtIso) > Date.parse(urlExpiresAtIso)) {
        const err = new Error("PRESIGNED_URL_EXPIRED");
        err.code = "PRESIGNED_URL_EXPIRED";
        throw err;
      }
      return {
        bucket,
        key,
        startedAtIso,
        urlExpiresAtIso,
        sizeBytes: sizeBytes ?? body.byteLength,
        mimeType: mimeType ?? "image/jpeg",
        sha256: fileSha ?? VALID_JPEG_SHA,
        body,
        completed: false,
      };
    },
    completePresignedUpload(handle, completedAtIso) {
      assert.ok(handle && !handle.completed);
      handle.completed = true;
      store.set(keyFor(handle.bucket, handle.key), {
        bucket: handle.bucket,
        key: handle.key,
        sizeBytes: handle.sizeBytes,
        mimeType: handle.mimeType,
        sha256: handle.sha256,
        createdAtMs: Date.parse(completedAtIso),
        body: handle.body,
      });
    },
    copy(bucket, srcKey, dstKey, copiedAtIso = new Date().toISOString()) {
      const src = store.get(keyFor(bucket, srcKey));
      assert.ok(src, `Mock S3 copy source missing: ${bucket}::${srcKey}`);
      store.set(keyFor(bucket, dstKey), {
        bucket,
        key: dstKey,
        sizeBytes: src.sizeBytes,
        mimeType: src.mimeType,
        sha256: src.sha256,
        createdAtMs: Date.parse(copiedAtIso),
        body: src.body,
      });
    },
    applyLifecycleRules({ bucket, nowIso, rules }) {
      const nowMs = Date.parse(nowIso);
      const deletedKeys = [];
      for (const item of [...store.values()]) {
        if (item.bucket !== bucket) continue;
        for (const rule of rules) {
          if (
            item.key.startsWith(rule.prefix) &&
            nowMs >= item.createdAtMs + rule.expirationDays * 86400_000
          ) {
            store.delete(keyFor(bucket, item.key));
            deletedKeys.push(item.key);
            break;
          }
        }
      }
      return deletedKeys;
    },
    head(bucket, key) {
      const item = store.get(keyFor(bucket, key));
      if (!item) return null;
      return {
        bucket: item.bucket,
        key: item.key,
        sizeBytes: item.sizeBytes,
        mimeType: item.mimeType,
        sha256: item.sha256,
      };
    },
    get(bucket, key) {
      return store.get(keyFor(bucket, key)) ?? null;
    },
    delete(bucket, key) {
      return store.delete(keyFor(bucket, key));
    },
    asStorageAdapter(bucket = "hrp-worker-attendance-preview") {
      return {
        available: () => true,
        bucket: () => bucket,
        environment: () => "preview",
        async createStagingUploadUrl() {
          throw new Error("NOT_USED");
        },
        async headObject(key) {
          const h = store.get(keyFor(bucket, key));
          if (!h) return { kind: "missing" };
          return {
            kind: "found",
            size_bytes: h.sizeBytes,
            content_type: h.mimeType,
          };
        },
        async readObject(key) {
          const item = store.get(keyFor(bucket, key));
          return item ? item.body : null;
        },
        async copyStagingToActive({ staging_key, active_key }) {
          const src = store.get(keyFor(bucket, staging_key));
          if (!src) throw new Error("SRC_MISSING");
          store.set(keyFor(bucket, active_key), {
            ...src,
            key: active_key,
          });
        },
        async deleteObject(key) {
          store.delete(keyFor(bucket, key));
        },
        async createActiveDownloadUrl() {
          throw new Error("NOT_USED");
        },
      };
    },
  };
}

describe("Đợt 2 Worker Attendance — Production Migration, Active-Copy Recovery & PG18 Regressions", () => {
  const clients = [];
  const s3 = createMockS3();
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
  let W_COPY_LOCK = null;
  let W_COPY_CRASH = null;
  let W_LOST_RES = null;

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

  function createNamedServiceRpc(interceptor) {
    return async (fnName, argsObj) => {
      if (interceptor) {
        const custom = await interceptor(fnName, argsObj);
        if (custom !== undefined) return custom;
      }
      const keys = Object.keys(argsObj);
      const placeholders = keys.map((k, idx) => `${k} := $${idx + 1}`).join(", ");
      const values = keys.map((k) => argsObj[k]);
      const sql = `select public.${fnName}(${placeholders}) as data`;
      await setup.query("begin; set local statement_timeout = '15s'; set local role service_role");
      try {
        const res = await setup.query(sql, values);
        await setup.query("commit");
        return { data: res.rows[0]?.data ?? null, error: null };
      } catch (err) {
        await setup.query("rollback").catch(() => {});
        return {
          data: null,
          error: {
            code: err?.code,
            message: err?.message,
            details: err?.detail ?? null,
          },
        };
      }
    };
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
    return { auth, app, name: displayName };
  }

  async function seedWorkerEpisode({
    projectId,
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

    await setup.query("begin");
    try {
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
           provider_type, labor_type
         ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date, $7, $8::jsonb, $9::uuid, $10::uuid, 'hrp', 'TEMPORARY')`,
        [
          entryId,
          submissionId,
          candidateId,
          OWNER.app,
          projectId,
          firstWorkDate,
          employeeCode,
          workerDetails,
          REC_HR,
          TEAM_A,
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

    const beginRes = await serviceRpc(
      "worker_account_provision_begin",
      [OWNER.auth, OWNER.app, entryIds[0], 1, `Seed worker ${slug}`, nextKey(`wb_${slug}`)],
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
          1,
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

  function reserveArgs({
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
    uploadInflightGraceS = 300,
  }) {
    const key = photoRequired
      ? (photoStorageKey ?? `preview/staging/${worker.workerAccountId}/${clientRequestId}.jpg`)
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
      uploadInflightGraceS,
    ];
    const casts = [
      "uuid", "uuid", "uuid", "uuid", "text", "uuid", "uuid", "text",
      "double precision", "double precision", "double precision", "timestamptz",
      "boolean", "text", "text", "bigint", "text", "text",
      "double precision", "integer", "integer", "integer",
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
    const req = reserveArgs({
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
    const res = await serviceRpc("worker_attendance_reserve_intent", req.args, req.casts);
    if (!photoRequired) {
      assert.equal(res.action, "CONFIRMED");
      return { reserve: res, confirm: res, req };
    }
    assert.equal(res.action, "UPLOAD_PHOTO_REQUIRED");
    s3.put(req.storageBucket, res.photo_storage_key, {
      body: VALID_JPEG,
      sizeBytes: VALID_JPEG.byteLength,
      mimeType: "image/jpeg",
      sha256: VALID_JPEG_SHA,
    });
    const repo = createWorkerAttendanceRepository(createNamedServiceRpc());
    const confOut = await confirmWorkerAttendanceIntent({
      repository: repo,
      storage: s3.asStorageAdapter(req.storageBucket),
      auth_subject: worker.authSubject,
      app_user_id: worker.appUserId,
      session_id: worker.sessionId,
      intent_id: res.intent_id,
    });
    assert.equal(confOut.ok, true);
    assert.equal(confOut.data.action, "CONFIRMED");
    assert.equal(s3.head(req.storageBucket, res.photo_storage_key), null);
    assert.ok(s3.head(req.storageBucket, res.committed_photo_storage_key));
    return { reserve: res, confirm: confOut.data, req };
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
    const applyRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({
        databaseUrl,
        projectRef: "pg18dot2db",
        usesPooler: false,
      }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    const allMigs = (await readdir(MIGRATION_DIR))
      .filter((f) => f.endsWith(".sql"))
      .sort();
    assert.equal(applyRes.totalCount, allMigs.length);
    assert.equal(applyRes.appliedCount, allMigs.length);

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

    const eCopyLock = await seedWorkerEpisode({ projectId: PRJ_ALPHA, employeeCode: "hrp-2026-200022" });
    W_COPY_LOCK = await seedWorkerAccount("w_copy_lock", [eCopyLock]);

    const eCopyCrash = await seedWorkerEpisode({ projectId: PRJ_ALPHA, employeeCode: "hrp-2026-200023" });
    W_COPY_CRASH = await seedWorkerAccount("w_copy_crash", [eCopyCrash]);

    const eLostRes = await seedWorkerEpisode({ projectId: PRJ_ALPHA, employeeCode: "hrp-2026-200024" });
    W_LOST_RES = await seedWorkerAccount("w_lost_res", [eLostRes]);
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

    const reqMultiNull = reserveArgs({ worker: W_MULTI, entryId: null, gpsCapturedAt: await dbNowIso() });
    const resMultiNull = await tryServiceRpc("worker_attendance_reserve_intent", reqMultiNull.args, reqMultiNull.casts);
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

      const req = reserveArgs({ worker, gpsCapturedAt: await dbNowIso() });
      const errRes = await tryServiceRpc("worker_attendance_reserve_intent", req.args, req.casts);
      assert.equal(errRes.ok, false);
      assert.equal(errRes.code, "22023");
      assert.match(errRes.message, new RegExp(expectedErr));
    }

    // Mid-flight project change -> abort -> reaper deletes staging copy
    const midReq = reserveArgs({ worker: W_MIDFLIGHT, entryId: W_MIDFLIGHT.entryIds[0], gpsCapturedAt: await dbNowIso() });
    const midRes = await serviceRpc("worker_attendance_reserve_intent", midReq.args, midReq.casts);
    assert.equal(midRes.action, "UPLOAD_PHOTO_REQUIRED");
    s3.put(midReq.storageBucket, midRes.photo_storage_key, { body: VALID_JPEG });

    await setup.query(
      "update public.direct_entries set project_id = $1, version = version + 1 where entry_id = $2::uuid",
      [PRJ_BETA, W_MIDFLIGHT.entryIds[0]],
    );

    const midConfErr = await tryServiceRpc(
      "worker_attendance_confirm_intent",
      [W_MIDFLIGHT.authSubject, W_MIDFLIGHT.appUserId, W_MIDFLIGHT.sessionId, midRes.intent_id, true],
      ["uuid", "uuid", "uuid", "uuid", "boolean"],
    );
    assert.equal(midConfErr.ok, false);
    assert.equal(midConfErr.code, "PT409");
    assert.match(midConfErr.message, /WORKER_ATTENDANCE_PROJECT_CHANGED/);

    const abortRes = await serviceRpc(
      "worker_attendance_abort_intent",
      [W_MIDFLIGHT.authSubject, W_MIDFLIGHT.appUserId, W_MIDFLIGHT.sessionId, midRes.intent_id, "PROJECT_CHANGED"],
      ["uuid", "uuid", "uuid", "uuid", "text"],
    );
    assert.equal(abortRes.status, "ABORTED");
    assert.equal(abortRes.cleanup_pending, true);

    await setup.query(
      `update public.worker_attendance_intents
          set upload_url_expires_at = clock_timestamp() - interval '6 minutes',
              cleanup_eligible_final_at = clock_timestamp() - interval '1 minute',
              next_reap_after = null
        where intent_id = $1::uuid`,
      [midRes.intent_id],
    );
    const midReap = await runWorkerAttendanceIntentReaper({
      repository: createWorkerAttendanceRepository(createNamedServiceRpc()),
      storage: s3.asStorageAdapter(midReq.storageBucket),
    });
    assert.equal(midReap.finalized >= 1, true);
    assert.equal(s3.head(midReq.storageBucket, midRes.photo_storage_key), null);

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
      "worker_attendance_reserve_intent",
      reserveArgs({ worker: W_VOIDED, entryId: W_VOIDED.entryIds[0], gpsCapturedAt: await dbNowIso() }).args,
      reserveArgs({ worker: W_VOIDED }).casts,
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
      const req = reserveArgs({ worker: W_GPS, ...opts });
      const res = await tryServiceRpc("worker_attendance_reserve_intent", req.args, req.casts);
      assert.equal(res.ok, false, `${label} must fail`);
      assert.equal(res.code, code);
      assert.match(res.message, rx);
    }
  });

  it("Suite 3: Overnight Vào/Ra, double-tap replay, idempotency conflict, confirm retry, duplicate check-in, >16h auto-close, cross-worker & mid-shift project lock", async () => {
    const gpsTs = await dbNowIso();
    const inReq = reserveArgs({ worker: W_SHIFTS, punchType: "CHECK_IN", gpsCapturedAt: gpsTs });
    const inRes1 = await serviceRpc("worker_attendance_reserve_intent", inReq.args, inReq.casts);
    assert.equal(inRes1.action, "UPLOAD_PHOTO_REQUIRED");

    const inResReplay = await serviceRpc("worker_attendance_reserve_intent", inReq.args, inReq.casts);
    assert.equal(inResReplay.action, "REPLAY_RESERVED");
    assert.equal(inResReplay.intent_id, inRes1.intent_id);

    const conflictReq = reserveArgs({
      worker: W_SHIFTS,
      punchType: "CHECK_IN",
      clientRequestId: inReq.clientRequestId,
      fingerprint: sha256("different-payload"),
      gpsCapturedAt: gpsTs,
    });
    const conflictErr = await tryServiceRpc("worker_attendance_reserve_intent", conflictReq.args, conflictReq.casts);
    assert.equal(conflictErr.ok, false);
    assert.equal(conflictErr.code, "PT409");

    s3.put(inReq.storageBucket, inRes1.photo_storage_key, { body: VALID_JPEG });
    const repo = createWorkerAttendanceRepository(createNamedServiceRpc());
    const confOut = await confirmWorkerAttendanceIntent({
      repository: repo,
      storage: s3.asStorageAdapter(inReq.storageBucket),
      auth_subject: W_SHIFTS.authSubject,
      app_user_id: W_SHIFTS.appUserId,
      session_id: W_SHIFTS.sessionId,
      intent_id: inRes1.intent_id,
    });
    assert.equal(confOut.ok, true);
    assert.equal(confOut.data.action, "CONFIRMED");

    // Duplicate open CHECK_IN blocked
    const dupErr = await tryServiceRpc(
      "worker_attendance_reserve_intent",
      reserveArgs({ worker: W_SHIFTS, punchType: "CHECK_IN", gpsCapturedAt: await dbNowIso() }).args,
      inReq.casts,
    );
    assert.equal(dupErr.ok, false);
    assert.equal(dupErr.code, "PT409");
    assert.match(dupErr.message, /OPEN_SHIFT_EXISTS/);

    // Cross-worker pairing blocked
    const crossErr = await tryServiceRpc(
      "worker_attendance_reserve_intent",
      reserveArgs({
        worker: W_OTHER,
        punchType: "CHECK_OUT",
        pairedCheckinId: confOut.data.event_id,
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
      pairedCheckinId: confOut.data.event_id,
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
      "worker_attendance_reserve_intent",
      reserveArgs({ worker: W_SHIFTS, punchType: "CHECK_OUT", pairedCheckinId: staleInId, gpsCapturedAt: await dbNowIso() }).args,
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
      "worker_attendance_reserve_intent",
      reserveArgs({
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

  it("Suite 4: Separate tables, immutability, late staging cleanup + 1-day lifecycle, and 60-day purge vs LEGAL_HOLD", async () => {
    const { rows: [staffRow] } = await setup.query("select count(*)::int as cnt from public.attendance_checkins");
    assert.equal(staffRow.cnt, 0);

    const updErr = await setup
      .query("update public.worker_attendance_events set project_id = $1 where punch_type = 'CHECK_IN'", [PRJ_BETA])
      .then(() => ({ ok: true }))
      .catch((e) => ({ ok: false, code: e.code }));
    assert.equal(updErr.ok, false);
    assert.equal(updErr.code, "55000");

    // 4d. 60-day purge vs LEGAL_HOLD
    const p1In = await doFullPunch({ worker: W_LIFECYCLE, punchType: "CHECK_IN" });
    const p1Out = await doFullPunch({ worker: W_LIFECYCLE, punchType: "CHECK_OUT", pairedCheckinId: p1In.confirm.event_id });
    const holdRes = await serviceRpc(
      "worker_attendance_set_photo_legal_hold",
      [OWNER.auth, OWNER.app, p1Out.confirm.photo_id, true, "Dispute audit"],
      ["uuid", "uuid", "uuid", "boolean", "text"],
    );
    assert.equal(holdRes.lifecycle_status, "LEGAL_HOLD");

    await setup.query(
      `update public.worker_attendance_photos
          set uploaded_at = uploaded_at - interval '61 days',
              expires_at = expires_at - interval '61 days'
        where photo_id = any($1::uuid[])`,
      [[p1In.confirm.photo_id, p1Out.confirm.photo_id]],
    );

    const purgeSummary = await runWorkerAttendancePhotoPurgeReaper({
      repository: createWorkerAttendanceRepository(createNamedServiceRpc()),
      storage: s3.asStorageAdapter("hrp-worker-attendance-preview"),
    });
    assert.equal(purgeSummary.purged >= 1, true);
    assert.equal(s3.head("hrp-worker-attendance-preview", p1In.reserve.committed_photo_storage_key), null);
    assert.ok(s3.head("hrp-worker-attendance-preview", p1Out.reserve.committed_photo_storage_key));

    // 4g. Upload started at t+4m55s (< 5m URL expiry), final DB reaper sweeps at t+10m05s,
    // PUT completes AFTER final sweep at t+12m30s -> lands in preview/staging/, cleaned by 1-day Mock S3 lifecycle
    const ultraReq = reserveArgs({ worker: W_LIFECYCLE, gpsCapturedAt: await dbNowIso() });
    const ultraRes = await serviceRpc("worker_attendance_reserve_intent", ultraReq.args, ultraReq.casts);
    await serviceRpc(
      "worker_attendance_abort_intent",
      [W_LIFECYCLE.authSubject, W_LIFECYCLE.appUserId, W_LIFECYCLE.sessionId, ultraRes.intent_id, "ULTRA_SLOW"],
      ["uuid", "uuid", "uuid", "uuid", "text"],
    );

    const tMockStart = "2026-11-18T00:00:00.000Z";
    const ultraHandle = s3.beginPresignedUpload({
      bucket: ultraReq.storageBucket,
      key: ultraRes.photo_storage_key,
      startedAtIso: addIsoSeconds(addIsoMinutes(tMockStart, 4), 55),
      urlExpiresAtIso: addIsoMinutes(tMockStart, 5),
      body: VALID_JPEG,
    });

    await setup.query(
      `update public.worker_attendance_intents
          set upload_url_expires_at = clock_timestamp() - interval '6 minutes',
              cleanup_eligible_final_at = clock_timestamp() - interval '1 minute',
              next_reap_after = null
        where intent_id = $1::uuid`,
      [ultraRes.intent_id],
    );
    await runWorkerAttendanceIntentReaper({
      repository: createWorkerAttendanceRepository(createNamedServiceRpc()),
      storage: s3.asStorageAdapter(ultraReq.storageBucket),
    });

    const { rows: [reapedUltra] } = await setup.query(
      "select reaped_at from public.worker_attendance_intents where intent_id = $1::uuid",
      [ultraRes.intent_id],
    );
    assert.ok(reapedUltra.reaped_at);

    // PUT completes AFTER final DB reaper sweep
    s3.completePresignedUpload(ultraHandle, addIsoSeconds(addIsoMinutes(tMockStart, 12), 30));
    assert.ok(s3.head(ultraReq.storageBucket, ultraRes.photo_storage_key));
    assert.equal(s3.head(ultraReq.storageBucket, ultraRes.committed_photo_storage_key), null);

    const deletedAt1d = s3.applyLifecycleRules({
      bucket: ultraReq.storageBucket,
      nowIso: addIsoHours(tMockStart, 25),
      rules: [{ prefix: "preview/staging/", expirationDays: 1 }],
    });
    assert.equal(deletedAt1d.includes(ultraRes.photo_storage_key), true);
    assert.equal(s3.head(ultraReq.storageBucket, ultraRes.photo_storage_key), null);
    assert.ok(s3.head("hrp-worker-attendance-preview", p1Out.reserve.committed_photo_storage_key));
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
        ["worker_attendance_inspect_intent_commit_state", [nextUuid()], ["uuid"]],
        ["worker_attendance_claim_expired_intents", [10, 10], ["integer", "integer"]],
      ]) {
        const res = await tryRoleRpc(role, fn, args, casts);
        assert.equal(res.ok, false, `${role} denied ${fn}`);
        assert.equal(res.code, "42501");
      }
      for (const tbl of ["worker_attendance_intents", "worker_attendance_events", "worker_attendance_photos"]) {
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
    const lockRes = await serviceRpc(
      "worker_attendance_reserve_intent",
      reserveArgs({ worker: W_T1A_LOCK, gpsCapturedAt: nowTs }).args,
      reserveArgs({ worker: W_T1A_LOCK }).casts,
    );
    await setup.query("select pg_catalog.pg_sleep(0.02)");
    await serviceRpc(
      "worker_account_set_locked_admin",
      [OWNER.auth, OWNER.app, W_T1A_LOCK.workerAccountId, true, "Lock mid-punch", nextKey("l6a")],
      ["uuid", "uuid", "uuid", "boolean", "text", "text"],
    );
    const lockErr = await tryServiceRpc(
      "worker_attendance_confirm_intent",
      [W_T1A_LOCK.authSubject, W_T1A_LOCK.appUserId, W_T1A_LOCK.sessionId, lockRes.intent_id, true],
      ["uuid", "uuid", "uuid", "uuid", "boolean"],
    );
    assert.equal(lockErr.ok, false);
    assert.equal(lockErr.code, "42501");

    // 6b. Password reset begin -> finalize -> 42501
    const resetRes = await serviceRpc(
      "worker_attendance_reserve_intent",
      reserveArgs({ worker: W_T1A_RESET, gpsCapturedAt: nowTs }).args,
      reserveArgs({ worker: W_T1A_RESET }).casts,
    );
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
      "worker_attendance_confirm_intent",
      [W_T1A_RESET.authSubject, W_T1A_RESET.appUserId, W_T1A_RESET.sessionId, resetRes.intent_id, true],
      ["uuid", "uuid", "uuid", "uuid", "boolean"],
    );
    assert.equal(resetErr.ok, false);
    assert.equal(resetErr.code, "42501");

    // 6c. REVOKE_LINK -> P0002
    const revRes = await serviceRpc(
      "worker_attendance_reserve_intent",
      reserveArgs({ worker: W_T1A_REVOKE, gpsCapturedAt: nowTs }).args,
      reserveArgs({ worker: W_T1A_REVOKE }).casts,
    );
    await serviceRpc(
      "worker_account_reconcile_entry_link",
      [OWNER.auth, OWNER.app, W_T1A_REVOKE.entryIds[0], "REVOKE_LINK", 1, true, W_T1A_REVOKE.workerAccountId, "Revoke mid-punch", nextKey("rev6c")],
      ["uuid", "uuid", "uuid", "text", "integer", "boolean", "uuid", "text", "text"],
    );
    const revErr = await tryServiceRpc(
      "worker_attendance_confirm_intent",
      [W_T1A_REVOKE.authSubject, W_T1A_REVOKE.appUserId, W_T1A_REVOKE.sessionId, revRes.intent_id, true],
      ["uuid", "uuid", "uuid", "uuid", "boolean"],
    );
    assert.equal(revErr.ok, false);
    assert.equal(revErr.code, "P0002");

    // 6d & 6e. Concurrency locks -> 42501, 0 events
    const wReq6d = reserveArgs({ worker: W_T1A_CONC_WAIT, gpsCapturedAt: await dbNowIso() });
    const wRes6d = await serviceRpc("worker_attendance_reserve_intent", wReq6d.args, wReq6d.casts);
    const holdConn = await connect(port, "dot2-db-conc-hold");
    const waitConn = await connect(port, "dot2-db-conc-wait");
    clients.push(holdConn, waitConn);

    await holdConn.query("begin");
    await holdConn.query("select 1 from public.worker_attendance_intents where intent_id = $1::uuid for update", [wRes6d.intent_id]);
    const waitPromise = roleRpcOn(
      waitConn,
      "service_role",
      "worker_attendance_confirm_intent",
      [W_T1A_CONC_WAIT.authSubject, W_T1A_CONC_WAIT.appUserId, W_T1A_CONC_WAIT.sessionId, wRes6d.intent_id, true],
      ["uuid", "uuid", "uuid", "uuid", "boolean"],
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

    const wReq6e = reserveArgs({ worker: W_T1A_CONC_ROWLOCK, gpsCapturedAt: await dbNowIso() });
    const wRes6e = await serviceRpc("worker_attendance_reserve_intent", wReq6e.args, wReq6e.casts);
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
      "worker_attendance_confirm_intent",
      [W_T1A_CONC_ROWLOCK.authSubject, W_T1A_CONC_ROWLOCK.appUserId, W_T1A_CONC_ROWLOCK.sessionId, wRes6e.intent_id, true],
      ["uuid", "uuid", "uuid", "uuid", "boolean"],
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

  it("Suite 7a: CopyObject succeeds -> account locked OR process crashes before DB write -> 0 events and active/ copy cleaned", async () => {
    // 7a-i: Real PG18 + real confirmWorkerAttendanceIntent -> CopyObject succeeds -> Admin locks account -> confirm_intent rejects (42501) -> orchestrator deletes active/ copy
    const req1 = reserveArgs({ worker: W_COPY_LOCK, gpsCapturedAt: await dbNowIso() });
    const res1 = await serviceRpc("worker_attendance_reserve_intent", req1.args, req1.casts);
    s3.put(req1.storageBucket, res1.photo_storage_key, { body: VALID_JPEG });

    const repoLockAfterCopy = createWorkerAttendanceRepository(
      createNamedServiceRpc(async (fnName) => {
        if (fnName === "worker_attendance_confirm_intent") {
          // Confirm CopyObject ALREADY happened to active/ BEFORE confirm_intent runs
          assert.ok(s3.head(req1.storageBucket, res1.committed_photo_storage_key), "active/ copy must exist before lock");
          await serviceRpc(
            "worker_account_set_locked_admin",
            [OWNER.auth, OWNER.app, W_COPY_LOCK.workerAccountId, true, "Lock right after CopyObject", nextKey("l7a")],
            ["uuid", "uuid", "uuid", "boolean", "text", "text"],
          );
        }
        return undefined; // execute real PG RPC afterwards
      }),
    );

    const out7a1 = await confirmWorkerAttendanceIntent({
      repository: repoLockAfterCopy,
      storage: s3.asStorageAdapter(req1.storageBucket),
      auth_subject: W_COPY_LOCK.authSubject,
      app_user_id: W_COPY_LOCK.appUserId,
      session_id: W_COPY_LOCK.sessionId,
      intent_id: res1.intent_id,
    });
    assert.equal(out7a1.ok, false);
    assert.equal(out7a1.status, 403);
    assert.equal(out7a1.code, "WORKER_PORTAL_FORBIDDEN");
    assert.equal(s3.head(req1.storageBucket, res1.committed_photo_storage_key), null, "orphan active/ copy must be deleted immediately");

    const { rows: [ev7a1] } = await setup.query(
      "select count(*)::int as cnt from public.worker_attendance_events where worker_account_id = $1::uuid",
      [W_COPY_LOCK.workerAccountId],
    );
    assert.equal(ev7a1.cnt, 0);

    // 7a-ii: Process crashes AFTER CopyObject BEFORE DB write -> reaper expires intent, inspects DB state, and cleans active/ & staging/
    const req2 = reserveArgs({ worker: W_COPY_CRASH, gpsCapturedAt: await dbNowIso() });
    const res2 = await serviceRpc("worker_attendance_reserve_intent", req2.args, req2.casts);
    s3.put(req2.storageBucket, res2.photo_storage_key, { body: VALID_JPEG });
    s3.copy(req2.storageBucket, res2.photo_storage_key, res2.committed_photo_storage_key);
    assert.ok(s3.head(req2.storageBucket, res2.committed_photo_storage_key));

    await setup.query(
      `update public.worker_attendance_intents
          set expires_at = clock_timestamp() - interval '1 minute',
              upload_url_expires_at = clock_timestamp() - interval '6 minutes',
              cleanup_eligible_final_at = clock_timestamp() - interval '1 minute',
              next_reap_after = null
        where intent_id = $1::uuid`,
      [res2.intent_id],
    );

    const reap7a2 = await runWorkerAttendanceIntentReaper({
      repository: createWorkerAttendanceRepository(createNamedServiceRpc()),
      storage: s3.asStorageAdapter(req2.storageBucket),
    });
    assert.equal(reap7a2.active_deleted >= 1, true);
    assert.equal(s3.head(req2.storageBucket, res2.committed_photo_storage_key), null, "reaper must delete orphan active/ copy");
    assert.equal(s3.head(req2.storageBucket, res2.photo_storage_key), null);

    const { rows: [ev7a2] } = await setup.query(
      "select count(*)::int as cnt from public.worker_attendance_events where worker_account_id = $1::uuid",
      [W_COPY_CRASH.workerAccountId],
    );
    assert.equal(ev7a2.cnt, 0);
  });

  it("Suite 7b: DB committed -> response lost -> inspect preserves active/ -> client retry returns exact REPLAY_CONFIRMED & valid photo", async () => {
    const req = reserveArgs({ worker: W_LOST_RES, gpsCapturedAt: await dbNowIso() });
    const res = await serviceRpc("worker_attendance_reserve_intent", req.args, req.casts);
    s3.put(req.storageBucket, res.photo_storage_key, { body: VALID_JPEG });

    // Simulate PG COMMITTING worker_attendance_confirm_intent, then connection dropping BEFORE caller gets response
    const realRpc = createNamedServiceRpc();
    let realCommittedResult = null;
    const lostResponseRepo = createWorkerAttendanceRepository(async (fnName, argsObj) => {
      const outcome = await realRpc(fnName, argsObj);
      if (fnName === "worker_attendance_confirm_intent") {
        assert.equal(outcome.error, null, "PG must commit confirm_intent");
        realCommittedResult = outcome.data;
        throw new Error("ECONNRESET after PG commit");
      }
      return outcome;
    });

    const firstAttempt = await confirmWorkerAttendanceIntent({
      repository: lostResponseRepo,
      storage: s3.asStorageAdapter(req.storageBucket),
      auth_subject: W_LOST_RES.authSubject,
      app_user_id: W_LOST_RES.appUserId,
      session_id: W_LOST_RES.sessionId,
      intent_id: res.intent_id,
    });
    assert.equal(firstAttempt.ok, false);
    assert.equal(firstAttempt.status, 503);
    assert.equal(firstAttempt.code, "WORKER_ATTENDANCE_COMMIT_INDETERMINATE");

    // CRITICAL: active/ photo MUST STILL BE INTACT because inspectIntentCommitState saw confirmed = true!
    const storedAfterLoss = s3.get(req.storageBucket, res.committed_photo_storage_key);
    assert.ok(storedAfterLoss, "committed active/ photo MUST NOT be deleted when DB commit succeeded");
    assert.deepEqual(storedAfterLoss.body, VALID_JPEG);

    // Even if staging/ is gone before client retries (e.g. deleted by bestEffort or 1d rule), retry still replays from DB + active/
    s3.delete(req.storageBucket, res.photo_storage_key);

    const retryAttempt = await confirmWorkerAttendanceIntent({
      repository: createWorkerAttendanceRepository(realRpc),
      storage: s3.asStorageAdapter(req.storageBucket),
      auth_subject: W_LOST_RES.authSubject,
      app_user_id: W_LOST_RES.appUserId,
      session_id: W_LOST_RES.sessionId,
      intent_id: res.intent_id,
    });
    assert.equal(retryAttempt.ok, true);
    assert.equal(retryAttempt.data.action, "REPLAY_CONFIRMED");
    assert.equal(retryAttempt.data.replayed, true);
    assert.equal(retryAttempt.data.event_id, realCommittedResult.event_id);
    assert.equal(retryAttempt.data.photo_id, realCommittedResult.photo_id);
    assert.equal(retryAttempt.data.recorded_at, realCommittedResult.recorded_at);
    assert.equal(
      retryAttempt.data.committed_photo_storage_key,
      res.committed_photo_storage_key,
    );

    const { rows: [dbCounts] } = await setup.query(
      `select
         (select count(*)::int from public.worker_attendance_events where worker_account_id = $1::uuid) as ev_cnt,
         (select count(*)::int from public.worker_attendance_photos where worker_account_id = $1::uuid) as ph_cnt`,
      [W_LOST_RES.workerAccountId],
    );
    assert.equal(dbCounts.ev_cnt, 1);
    assert.equal(dbCounts.ph_cnt, 1);

    // Reaper pass afterwards must never touch confirmed intent or active/ photo
    await runWorkerAttendanceIntentReaper({
      repository: createWorkerAttendanceRepository(realRpc),
      storage: s3.asStorageAdapter(req.storageBucket),
    });
    assert.ok(s3.head(req.storageBucket, res.committed_photo_storage_key));

    // Also verify transient-outage variant: PG commits confirm_intent -> response lost AND inspect throws ->
    // 0 deletes on active/ -> subsequent client retry STILL returns exact REPLAY_CONFIRMED + valid photo!
    const reqOut = reserveArgs({
      worker: W_LOST_RES,
      punchType: "CHECK_OUT",
      pairedCheckinId: realCommittedResult.event_id,
      gpsCapturedAt: await dbNowIso(),
    });
    const resOut = await serviceRpc("worker_attendance_reserve_intent", reqOut.args, reqOut.casts);
    s3.put(reqOut.storageBucket, resOut.photo_storage_key, { body: VALID_JPEG });

    let outCommitted = null;
    const doubleOutageRepo = createWorkerAttendanceRepository(async (fnName, argsObj) => {
      if (fnName === "worker_attendance_confirm_intent") {
        const outcome = await realRpc(fnName, argsObj);
        assert.equal(outcome.error, null);
        outCommitted = outcome.data;
        throw new Error("ECONNRESET after PG commit");
      }
      if (fnName === "worker_attendance_inspect_intent_commit_state") {
        throw new Error("Transient PG inspect timeout");
      }
      return realRpc(fnName, argsObj);
    });
    const outFirst = await confirmWorkerAttendanceIntent({
      repository: doubleOutageRepo,
      storage: s3.asStorageAdapter(reqOut.storageBucket),
      auth_subject: W_LOST_RES.authSubject,
      app_user_id: W_LOST_RES.appUserId,
      session_id: W_LOST_RES.sessionId,
      intent_id: resOut.intent_id,
    });
    assert.equal(outFirst.ok, false);
    assert.equal(outFirst.code, "WORKER_ATTENDANCE_COMMIT_INDETERMINATE");
    assert.deepEqual(s3.get(reqOut.storageBucket, resOut.committed_photo_storage_key)?.body, VALID_JPEG);

    s3.delete(reqOut.storageBucket, resOut.photo_storage_key);
    const outRetry = await confirmWorkerAttendanceIntent({
      repository: createWorkerAttendanceRepository(realRpc),
      storage: s3.asStorageAdapter(reqOut.storageBucket),
      auth_subject: W_LOST_RES.authSubject,
      app_user_id: W_LOST_RES.appUserId,
      session_id: W_LOST_RES.sessionId,
      intent_id: resOut.intent_id,
    });
    assert.equal(outRetry.ok, true);
    assert.equal(outRetry.data.action, "REPLAY_CONFIRMED");
    assert.equal(outRetry.data.event_id, outCommitted.event_id);
    assert.equal(outRetry.data.photo_id, outCommitted.photo_id);
    assert.ok(s3.head(reqOut.storageBucket, resOut.committed_photo_storage_key));
  });
});
