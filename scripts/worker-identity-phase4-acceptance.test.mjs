/**
 * Phase 4 Worker Identity — Permanent Backend HTTP + Real PG18 Acceptance Suite.
 *
 * Boots an ephemeral PostgreSQL 18 cluster (`LC_COLLATE='C'`, `LC_CTYPE='C'`, all 294 migrations)
 * and wires the real TypeScript HTTP Route Handler / server modules to a real `pg.Pool`
 * Supabase-RPC adapter, verifying exact HTTP statuses, JSON shapes, `Cache-Control: private, no-store`,
 * CSRF, authz, idempotency, concurrency, webhook delivery, attendance #75, reporting invariants,
 * document continuity, edit history, and circulating mobile app compatibility (#614).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client, Pool } from "pg";

import { getWorkerEditHistory } from "../src/lib/admin/worker-edit-history-api.ts";
import { createWorkerEditHistoryRepository } from "../src/lib/admin/worker-edit-history-repository.ts";
import { resolveActor } from "../src/lib/auth/direct-entry-v2.ts";
import { createDirectEntryActorRepository } from "../src/lib/direct-entry/actor-context-repository.ts";
import {
  downloadDirectEntryDocument,
  previewCccdDocument,
  previewWorkerPortraitDocument,
} from "../src/lib/direct-entry/document-finalize-api.ts";
import { duplicateCccdSelfWithdraw } from "../src/lib/direct-entry/duplicate-cccd-self-withdraw-api.ts";
import { createDuplicateCccdSelfWithdrawRepository } from "../src/lib/direct-entry/duplicate-cccd-self-withdraw-repository.ts";
import { postFullProfileBatch } from "../src/lib/direct-entry/full-profile-api.ts";
import { createFullProfileRepository } from "../src/lib/direct-entry/full-profile-repository.ts";
import { privilegedEditEntry } from "../src/lib/direct-entry/privileged-edit-api.ts";
import { createPrivilegedEditRepository } from "../src/lib/direct-entry/privileged-edit-repository.ts";
import { createDirectEntrySessionResponse } from "../src/lib/direct-entry/session-bootstrap.ts";
import { transitionSubmission } from "../src/lib/direct-entry/submission-transition-api.ts";
import { createSubmissionTransitionRepository } from "../src/lib/direct-entry/submission-transition-repository.ts";
import { listWorkers } from "../src/lib/direct-entry/worker-directory-api.ts";
import { createWorkerDirectoryRepository } from "../src/lib/direct-entry/worker-directory-repository.ts";
import { createWorkerExportRepository } from "../src/lib/direct-entry/worker-export-repository.ts";
import { buildWorkerExportXlsx } from "../src/lib/direct-entry/worker-export-xlsx.ts";
import {
  getWorkerProfileDetail,
  patchWorkerProfileIntake,
  postAttachWorkerProject,
  postCreateWorkerProfile,
  postWorkerProfileLookup,
  postWorkerProfilePrivilegedEdit,
  postWorkerProfileSearch,
} from "../src/lib/direct-entry/worker-identity-api.ts";
import {
  postWorkerProfileBatchCommit,
  postWorkerProfileBatchPreview,
} from "../src/lib/direct-entry/worker-identity-batch-server.ts";
import { createWorkerIdentityRepository } from "../src/lib/direct-entry/worker-identity-repository.ts";
import {
  getWorkerReviewHolds,
  postResolveWorkerReviewHold,
} from "../src/lib/direct-entry/worker-identity-review-holds-server.ts";
import {
  getWorkerTransferNotifications,
  postWorkerIdentityCron,
  postWorkerTransferNotificationsRead,
} from "../src/lib/direct-entry/worker-identity-transfer-server.ts";
import { getDirectEntryEntry } from "../src/lib/direct-entry/write-api.ts";
import { createDirectEntryWriteRepository } from "../src/lib/direct-entry/write-repository.ts";
import { handleReportingOverviewGet } from "../src/lib/reporting/reporting-overview-server.ts";
import {
  handleWorkerAttendanceGetContext,
  handleWorkerAttendancePunch,
} from "../src/lib/worker-attendance/api.ts";
import { createWorkerAttendanceRepository } from "../src/lib/worker-attendance/repository.ts";
import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const ORIGIN = "https://bi.example";
const HOST = "bi.example";
const CRON_SECRET = "phase4-acceptance-cron-secret-32chars-minimum";

const PRJ_A = "prj_wid_p4_a";
const PRJ_B = "prj_wid_p4_b";
const PRJ_C = "prj_wid_p4_c";
const PRJ_RPT_A = "prj_wid_p4_rpt_a";
const PRJ_RPT_B = "prj_wid_p4_rpt_b";

const TEAM_MAIN = "98400000-0000-4000-8000-000000000001";
const TEAM_RPT = "98400000-0000-4000-8000-000000000002";
const TEAM_RPT_CODE = "TEAM_WID4_RPT";
const VENDOR_RPT = "V_WID4_RPT";

const SITE_A = { lat: 21.028511, lon: 105.804817 };
const SITE_B = { lat: 10.776889, lon: 106.700806 };
const SITE_C = { lat: 16.047079, lon: 108.20623 };

const VALID_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01,
  0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
]);
const VALID_PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "latin1");
const ALLOWED_MOBILE_TABS = new Set(["managed", "recruited", "team", "uploader", "all"]);
const ALLOWED_EMP_STATUSES = new Set(["ON", "OFF", "UNCONFIRMED"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

let seq = 1;
let cccdSeq = 1;
const nextUuid = () => `98410000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
const nextKey = (prefix) => `wid_p4_${prefix}_${seq++}`;
const nextCccd = () => `004095${String(cccdSeq++).padStart(6, "0")}`;
const sha256 = (val) => createHash("sha256").update(val).digest("hex");

function binary(name) {
  const binDir =
    process.env.P3_1_W02A_PG_BIN ??
    (process.platform === "win32" ? "C:\\Program Files\\PostgreSQL\\18\\bin" : "");
  const candidate = binDir
    ? path.join(binDir, `${name}${process.platform === "win32" ? ".exe" : ""}`)
    : name;
  const res = spawnSync(candidate, ["--version"], { encoding: "utf8", windowsHide: true });
  return res.error ? null : candidate;
}

function runBin(file, args) {
  const res = spawnSync(file, args, { encoding: "utf8", windowsHide: true, stdio: "ignore" });
  assert.equal(res.status, 0, `${path.basename(file)} failed with status ${res.status}`);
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

function jsonReq(urlPath, body, { method = "POST", headers = {} } = {}) {
  return new Request(`${ORIGIN}${urlPath}`, {
    method,
    headers: {
      origin: ORIGIN,
      host: HOST,
      "content-type": "application/json",
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function getReq(urlPath, headers = {}) {
  return new Request(`${ORIGIN}${urlPath}`, { method: "GET", headers: { host: HOST, ...headers } });
}

async function readJsonResponse(res) {
  assert.equal(res.headers.get("cache-control"), "private, no-store", `Missing private, no-store on ${res.status}`);
  const body = await res.json();
  return { status: res.status, body, res };
}

/**
 * Real PostgreSQL Supabase-RPC adapter over `pg.Pool`.
 * Introspects `pg_proc` parameter names & types once per function so named args,
 * JSONB arrays/objects, and PostgREST `details` (PG `err.detail`) match production 1:1.
 */
function createPgSupabaseRpc(pool) {
  const metaCache = new Map();

  async function loadOverloads(client, fnName) {
    if (metaCache.has(fnName)) return metaCache.get(fnName);
    const { rows } = await client.query(
      `select p.oid,
              p.proargnames,
              p.proargmodes,
              array(
                select pg_catalog.format_type(t, null)
                  from unnest(p.proargtypes) with ordinality as u(t, ord)
                 order by ord
              ) as arg_types,
              p.pronargs,
              p.pronargdefaults,
              p.proretset
         from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = $1`,
      [fnName],
    );
    const parsed = rows.map((row) => {
      const names = [];
      const rawNames = row.proargnames ?? [];
      const rawModes = row.proargmodes ?? null;
      for (let i = 0; i < rawNames.length; i += 1) {
        if (!rawModes || rawModes[i] === "i" || rawModes[i] === "b") {
          names.push(rawNames[i]);
        }
      }
      const types = new Map();
      const requiredCount = row.pronargs - row.pronargdefaults;
      const requiredNames = new Set();
      for (let i = 0; i < names.length; i += 1) {
        types.set(names[i], row.arg_types[i]);
        if (i < requiredCount) requiredNames.add(names[i]);
      }
      return { types, requiredNames, proretset: row.proretset };
    });
    metaCache.set(fnName, parsed);
    return parsed;
  }

  return async (fnName, argsObj = {}) => {
    const entries = Object.entries(argsObj).filter(([, v]) => v !== undefined);
    const client = await pool.connect();
    try {
      const overloads = await loadOverloads(client, fnName);
      const match =
        overloads.find(
          (ov) =>
            entries.every(([k]) => ov.types.has(k)) &&
            [...ov.requiredNames].every((req) => entries.some(([k]) => k === req)),
        ) ?? overloads[0];
      assert.ok(match, `RPC public.${fnName} not found in pg_proc`);

      const placeholders = [];
      const values = [];
      for (let i = 0; i < entries.length; i += 1) {
        const [key, val] = entries[i];
        const pgType = match.types.get(key);
        if (pgType === "jsonb" || pgType === "json") {
          values.push(val === null ? null : typeof val === "string" ? val : JSON.stringify(val));
        } else {
          values.push(val);
        }
        placeholders.push(pgType ? `${key} => $${i + 1}::${pgType}` : `${key} => $${i + 1}`);
      }

      const sql = match.proretset
        ? `select * from public.${fnName}(${placeholders.join(", ")})`
        : `select public.${fnName}(${placeholders.join(", ")}) as data`;

      await client.query(
        "begin; set local deadlock_timeout = '100ms'; set local statement_timeout = '15s'; set local role service_role",
      );
      try {
        const res = await client.query(sql, values);
        await client.query("commit");
        return { data: match.proretset ? res.rows : (res.rows[0]?.data ?? null), error: null };
      } catch (err) {
        await client.query("rollback").catch(() => {});
        return {
          data: null,
          error: {
            code: err?.code,
            message: err?.message ?? String(err),
            detail: err?.detail ?? null,
            details: err?.detail ?? null,
            hint: err?.hint ?? null,
          },
        };
      }
    } finally {
      client.release();
    }
  };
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
  for (const ch of ov.breakdowns.by_channel) {
    assert.ok(["hrp_direct", "hrp_ctv", "vendor"].includes(ch.key), `${label}: invalid channel ${ch.key}`);
  }
  if (ov.period_balance.applicable) {
    const pb = ov.period_balance;
    assert.equal(pb.opening_eligible_total + pb.new_episode_total, pb.closing_eligible_total, `${label}: closing eq`);
    assert.equal(pb.transition_inflow_total, pb.transition_outflow_total, `${label}: transition eq`);
    for (const st of ["on", "unconfirmed", "off", "unknown"]) {
      const row = pb.by_status[st];
      assert.equal(
        row.opening_count + row.new_episode_inflow_count + row.transition_inflow_count - row.outflow_count,
        row.closing_count,
        `${label}: period_balance.${st} row equation`,
      );
    }
  }
}

describe("Phase 4 Worker Identity — Backend HTTP + PG18 Acceptance Suite", () => {
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let pool = null;
  let pgRpc = null;

  let actorRepo = null;
  let identityRepo = null;
  let directoryRepo = null;
  let writeRepo = null;
  let privEditRepo = null;
  let fullProfileRepo = null;
  let transitionRepo = null;
  let selfWithdrawRepo = null;
  let editHistoryRepo = null;
  let attendanceRepo = null;

  const finalDocs = new Map();
  const attendancePhotos = new Map();
  const mockDocStorage = {
    available: () => true,
    readFinal: async (key) => finalDocs.get(key) ?? null,
    createDownloadUrl: async ({ storage_key }) => ({
      url: `https://r2.example/signed/${encodeURIComponent(storage_key)}`,
    }),
  };
  const mockAttendanceStorage = {
    bucket: () => "hrp-worker-attendance-preview",
    environment: () => "preview",
    putPhoto: async ({ key, bytes }) => {
      attendancePhotos.set(key, Buffer.from(bytes));
    },
    readObject: async (key) => attendancePhotos.get(key) ?? null,
    deleteObject: async (key) => {
      attendancePhotos.delete(key);
    },
  };

  let TODAY_VN = "";
  let YESTERDAY_VN = "";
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
  let ADMIN_2 = null;
  let PM_A = null;
  let PM_A_NEW = null;
  let PM_B = null;
  let PM_C = null;
  let VIEWER = null;
  let OUTSIDER = null;
  let DISABLED = null;
  let PARTNER = null;

  let REC_PM_A = null;
  let REC_PM_A_NEW = null;
  let REC_PM_B = null;
  let REC_PM_C = null;
  let REC_RPT_A = null;
  let REC_RPT_VND = null;

  async function mustRpc(name, args) {
    const { data, error } = await pgRpc(name, args);
    assert.equal(error, null, `RPC ${name} failed: ${error?.code} ${error?.message}`);
    return data;
  }

  async function seedAuthSession(authSubject) {
    const sessionId = nextUuid();
    await pool.query(
      `insert into auth.sessions (id, user_id, created_at, not_after)
       values ($1::uuid, $2::uuid, pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp() + interval '1 day')`,
      [sessionId, authSubject],
    );
    return sessionId;
  }

  function sessionFor(actor, existingSessionId = null) {
    return async () => {
      if (!actor) {
        return { actor: { ok: false, reason: "UNAUTHENTICATED" }, response_headers: {} };
      }
      const sessionId = existingSessionId ?? (await seedAuthSession(actor.auth));
      const resolved = await resolveActor({
        session: {
          auth_subject: actor.auth,
          session_id: sessionId,
          provider: "supabase",
          authenticated_at: new Date().toISOString(),
        },
        repository: actorRepo,
        at: new Date().toISOString(),
      });
      return { actor: resolved, response_headers: {} };
    };
  }

  function identityDeps(actor) {
    return { resolveSession: sessionFor(actor), repository: identityRepo };
  }
  function batchDeps(actor) {
    return { resolveSession: sessionFor(actor), rpc: pgRpc };
  }
  function holdDeps(actor) {
    return { resolveSession: sessionFor(actor), rpc: pgRpc };
  }
  function notifDeps(actor) {
    return { resolveSession: sessionFor(actor), rpc: pgRpc };
  }
  function dirDeps(actor) {
    return { resolveSession: sessionFor(actor), repository: directoryRepo };
  }
  function writeDeps(actor) {
    return { resolveSession: sessionFor(actor), repository: writeRepo };
  }
  function docDeps(actor) {
    return { resolveSession: sessionFor(actor), repository: writeRepo, storage: mockDocStorage };
  }
  function privEditDeps(actor) {
    return { resolveSession: sessionFor(actor), repository: privEditRepo };
  }
  function editHistDeps(actor) {
    return { resolveSession: sessionFor(actor), repository: editHistoryRepo };
  }

  async function callOverview(actor, query = "") {
    return handleReportingOverviewGet(getReq(`/api/reporting/overview${query}`), {
      guardSession: async () => {
        const s = await sessionFor(actor)();
        if (!s.actor.ok) {
          return {
            ok: false,
            response: Response.json(
              { ok: false, code: s.actor.reason === "UNAUTHENTICATED" ? "UNAUTHENTICATED" : "ACTOR_NOT_AVAILABLE" },
              { status: s.actor.reason === "UNAUTHENTICATED" ? 401 : 403, headers: { "Cache-Control": "private, no-store" } },
            ),
          };
        }
        return { ok: true, actor: s.actor.actor };
      },
      callOverviewRpc: (args) => pgRpc("direct_entry_reporting_overview", args),
    });
  }

  async function seedPerson({ slug, displayName, deptId, enabled = true }) {
    const auth = nextUuid();
    const app = nextUuid();
    const personId = nextUuid();
    await pool.query("insert into auth.users (id, email) values ($1::uuid, $2)", [auth, `${slug}@hrpartner.local`]);
    await pool.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, $4, true, 1)`,
      [app, auth, displayName, enabled],
    );
    if (deptId) {
      await pool.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
         values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
        [personId, `EMP-WID4-${slug.toUpperCase()}-${seq}`, displayName],
      );
      await pool.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed link')`,
        [app, personId],
      );
      await pool.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed dept')`,
        [personId, deptId],
      );
    }
    return { auth, app, name: displayName };
  }

  async function seedGroup(code, name, deptId, capabilities, teamId = null) {
    const groupId = nextUuid();
    await pool.query(
      `insert into public.authz_user_groups (group_id, code, name, description, department_id, team_id, is_system_admin, active, version)
       values ($1::uuid, $2, $3, 'Phase 4 test group', $4::uuid, $5::uuid, false, true, 1)`,
      [groupId, code, name, deptId, teamId],
    );
    for (const cap of capabilities) {
      await pool.query(
        `insert into public.authz_user_group_capabilities (group_id, capability, started_at, reason)
         values ($1::uuid, $2, '2025-01-01T00:00:00Z', 'Seed cap')`,
        [groupId, cap],
      );
    }
    return groupId;
  }

  async function addGroupMember(groupId, appUserId) {
    await pool.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed member')`,
      [groupId, appUserId],
    );
  }

  async function seedRecruiterAndPm({ name, appUserId, teamId = TEAM_MAIN, projectIds = [] }) {
    const recId = nextUuid();
    await pool.query("insert into public.recruiters (recruiter_id, display_name, active, version) values ($1::uuid, $2, true, 1)", [
      recId,
      name,
    ]);
    await pool.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2024-01-01', true)",
      [recId],
    );
    await pool.query(
      "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2024-01-01', true)",
      [recId, teamId],
    );
    if (appUserId) {
      await pool.query(
        `insert into public.direct_entry_app_user_recruiter_links
           (app_user_id, recruiter_id, verified, is_current, valid_from, suspended_by_account_disable)
         values ($1::uuid, $2::uuid, true, true, '2024-01-01', false)`,
        [appUserId, recId],
      );
      for (const prjId of projectIds) {
        await pool.query(
          `insert into public.direct_entry_project_manager_assignments
             (project_id, manager_recruiter_id, is_current, valid_from)
           values ($1, $2::uuid, true, '2024-01-01')`,
          [prjId, recId],
        );
      }
    }
    return recId;
  }

  async function httpCreateProfile({ actor = ADMIN, cccd = nextCccd(), displayName, dob = "1995-05-15", phone = "0904000111" }) {
    const { status, body } = await readJsonResponse(
      await postCreateWorkerProfile(
        jsonReq(
          "/api/direct-entry/worker-profiles",
          {
            national_id: cccd,
            display_name: displayName,
            date_of_birth: dob,
            gender: "MALE",
            phone,
            address: "Hà Nội",
          },
          { headers: { "idempotency-key": nextKey("http_create") } },
        ),
        "true",
        identityDeps(actor),
      ),
    );
    assert.equal(status, 201, `createProfile failed: ${JSON.stringify(body)}`);
    return { cccd, workerId: body.profile.worker_id, workerCode: body.profile.worker_code, body };
  }

  async function httpAttachProject({
    actor = ADMIN,
    workerId,
    projectId,
    firstWorkDate = TODAY_VN,
    recruiterId = REC_PM_A,
    submissionState = "SUBMITTED",
    employmentStatus = "ON",
  }) {
    const { status, body } = await readJsonResponse(
      await postAttachWorkerProject(
        jsonReq(
          `/api/direct-entry/worker-profiles/${workerId}/projects`,
          {
            project_id: projectId,
            first_work_date: firstWorkDate,
            recruiter_id: recruiterId,
            labor_type: "TEMPORARY",
            submission_state: submissionState,
            employment_status: employmentStatus,
          },
          { headers: { "idempotency-key": nextKey("http_attach") } },
        ),
        workerId,
        "true",
        identityDeps(actor),
      ),
    );
    assert.equal(status, 201, `attachProject failed: ${JSON.stringify(body)}`);
    return body;
  }

  async function httpOffboardEntry({
    actor = ADMIN,
    entryId,
    version = 1,
    effectiveDate = TODAY_VN,
    leaveReason = "NLĐ đã chuyển dự án",
    reason = "Offboard via HTTP privileged-edit",
    idempotencyKey = nextKey("http_off"),
  }) {
    return readJsonResponse(
      await privilegedEditEntry(
        jsonReq(
          `/api/direct-entry/entries/${entryId}/privileged-edit`,
          {
            expected_entry_version: version,
            patch: {
              employment_status: {
                status: "OFF",
                effective_date: effectiveDate,
                leave_reason: leaveReason,
              },
            },
            reason,
          },
          { headers: { "idempotency-key": idempotencyKey } },
        ),
        entryId,
        "true",
        privEditDeps(actor),
      ),
    );
  }

  async function seedReadyDocumentOnEntry(entryId, documentType, bytes, mimeType) {
    const { rows: [entry] } = await pool.query(
      "select version from public.direct_entries where entry_id = $1::uuid",
      [entryId],
    );
    const reserved = await writeRepo.reserveDocumentUpload({
      auth_subject: ADMIN.auth,
      app_user_id: ADMIN.app,
      entry_id: entryId,
      expected_entry_version: entry.version,
      document_type: documentType,
      idempotency_key: nextUuid(),
      size_bytes: bytes.byteLength,
      mime_type: mimeType,
      reason: `Seed ${documentType}`,
    });
    assert.equal(reserved.ok, true, `reserve ${documentType} failed: ${JSON.stringify(reserved)}`);
    const finalized = await writeRepo.finalizeDocument({
      auth_subject: ADMIN.auth,
      app_user_id: ADMIN.app,
      entry_id: entryId,
      document_id: reserved.data.document_id,
      expected_entry_version: reserved.data.entry_version,
      idempotency_key: nextUuid(),
      outcome: "validated",
      checksum_sha256: sha256(bytes),
      size_bytes: bytes.byteLength,
      mime_type: mimeType,
    });
    assert.equal(finalized.ok, true, `finalize ${documentType} failed: ${JSON.stringify(finalized)}`);
    finalDocs.set(reserved.data.storage_key, Buffer.from(bytes));
    return { docId: reserved.data.document_id, storageKey: reserved.data.storage_key };
  }

  async function readEntryState(entryId) {
    const { rows: [row] } = await pool.query(
      `select e.entry_id::text, e.version, e.worker_id::text, e.project_id, e.employee_code,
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

  async function dbNowIso() {
    const { rows: [r] } = await pool.query("select pg_catalog.clock_timestamp() as ts");
    return new Date(r.ts).toISOString();
  }

  function buildPunchFormReq(metadata, photoBytes = VALID_JPEG) {
    const form = new FormData();
    form.append("metadata", JSON.stringify(metadata));
    if (photoBytes !== null) {
      form.append("photo", new File([photoBytes], "punch.jpg", { type: "image/jpeg" }));
    }
    return new Request(`${ORIGIN}/api/worker/attendance/punch`, {
      method: "POST",
      headers: { origin: ORIGIN, host: HOST },
      body: form,
    });
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb and pg_ctl binaries are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "worker-id-p4-accept-"));
    pgData = path.join(tmpDir, "pgdata");
    pgLog = path.join(tmpDir, "postgres.log");
    port = await freePort();

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--no-locale"]);
    runBin(pgCtl, [
      "-D",
      pgData,
      "-l",
      pgLog,
      "-w",
      "-o",
      `-F -h 127.0.0.1 -p ${port} ${process.platform === "win32" ? "" : '-k "" '}-c deadlock_timeout=100ms -c log_min_messages=warning`,
      "start",
    ]);
    started = true;

    pool = new Pool({
      host: "127.0.0.1",
      port,
      user: "postgres",
      database: "postgres",
      max: 10,
      connectionTimeoutMillis: 5000,
    });

    await pool.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    const applyRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18widp4", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    const allMigs = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    assert.equal(applyRes.totalCount, allMigs.length);
    assert.equal(applyRes.appliedCount, allMigs.length);

    const { rows: [locale] } = await pool.query(
      "select datcollate, datctype from pg_catalog.pg_database where datname = current_database()",
    );
    assert.equal(locale.datcollate, "C");
    assert.equal(locale.datctype, "C");

    pgRpc = createPgSupabaseRpc(pool);
    actorRepo = createDirectEntryActorRepository(
      (authSubject) => pgRpc("direct_entry_resolve_actor_context", { p_auth_subject: authSubject }),
      pgRpc,
    );
    identityRepo = createWorkerIdentityRepository(pgRpc);
    directoryRepo = createWorkerDirectoryRepository(pgRpc, false);
    writeRepo = createDirectEntryWriteRepository(pgRpc);
    privEditRepo = createPrivilegedEditRepository(pgRpc);
    fullProfileRepo = createFullProfileRepository(pgRpc);
    transitionRepo = createSubmissionTransitionRepository(pgRpc);
    selfWithdrawRepo = createDuplicateCccdSelfWithdrawRepository(pgRpc);
    editHistoryRepo = createWorkerEditHistoryRepository(pgRpc);
    attendanceRepo = createWorkerAttendanceRepository(pgRpc);

    const { rows: [dates] } = await pool.query(
      `with d as (select public.direct_entry_authorization_date() as today_vn)
       select d.today_vn::text as today_vn,
              (d.today_vn - 1)::text as yesterday_vn,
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
    FUTURE_3D_VN = dates.future_3d_vn;
    CUR_MONTH_START = dates.cur_month_start;
    CUR_MONTH_END = dates.cur_month_end;
    PREV_MONTH_START = dates.prev_month_start;
    PREV_MONTH_END = dates.prev_month_end;
    PREV_MONTH_A_START = dates.prev_month_a_start;
    PREV_MONTH_HIST_DATE = dates.prev_month_hist_date;
    PREV_MONTH_TRANSFER_DATE = dates.prev_month_transfer_date;

    const { rows: depts } = await pool.query(
      "select department_id::text, system_key from public.organization_departments where is_active = true",
    );
    deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
    const { rows: grps } = await pool.query(
      "select group_id::text, code from public.authz_user_groups where active = true",
    );
    grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));

    await pool.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Dự Án P4 A', true, 1),
              ($2, 'Dự Án P4 B', true, 1),
              ($3, 'Dự Án P4 C', true, 1),
              ($4, 'Dự Án Báo Cáo P4 A', true, 1),
              ($5, 'Dự Án Báo Cáo P4 B', true, 1)`,
      [PRJ_A, PRJ_B, PRJ_C, PRJ_RPT_A, PRJ_RPT_B],
    );
    await pool.query(
      `insert into public.teams (team_id, code, display_name, active)
       values ($1::uuid, 'TEAM_WID4_MAIN', 'Team WID4 Main', true),
              ($2::uuid, $3, 'Team WID4 Reporting', true)`,
      [TEAM_MAIN, TEAM_RPT, TEAM_RPT_CODE],
    );

    ADMIN = await seedPerson({ slug: "admin_p4", displayName: "Admin Phase4", deptId: deptByKey.MANAGEMENT_BOD });
    await pool.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed Owner', true, 'PROTECTED_OWNER_ADMIN')`,
      [grpByCode.SYSTEM_ADMIN, ADMIN.app],
    );
    ADMIN_2 = await seedPerson({ slug: "admin2_p4", displayName: "Admin2 Phase4", deptId: deptByKey.MANAGEMENT_BOD });
    await addGroupMember(grpByCode.SYSTEM_ADMIN, ADMIN_2.app);

    for (const [prjId, label, site] of [
      [PRJ_A, "Site A Hanoi", SITE_A],
      [PRJ_B, "Site B HCMC", SITE_B],
      [PRJ_C, "Site C Danang", SITE_C],
    ]) {
      await mustRpc("direct_entry_update_project_location", {
        p_auth_subject: ADMIN.auth,
        p_app_user_id: ADMIN.app,
        p_project_id: prjId,
        p_expected_version: 1,
        p_address: label,
        p_latitude: site.lat,
        p_longitude: site.lon,
        p_radius_meters: 200,
        p_clear: false,
        p_reason: `Coords ${label}`,
        p_idempotency_key: nextUuid(),
      });
    }

    const grpOps = await seedGroup("GRP_WID4_OPS", "Phase 4 Ops", deptByKey.RECRUITMENT, [
      "entry_create",
      "entry_own",
      "submission_create",
      "change_request_create",
      "document_upload",
      "document_view",
    ]);
    const grpViewer = await seedGroup(
      "GRP_WID4_VIEWER",
      "Phase 4 Read-Only Viewer",
      deptByKey.RECRUITMENT,
      ["change_review"],
      TEAM_MAIN,
    );

    PM_A = await seedPerson({ slug: "pm_a_p4", displayName: "PM Dự Án A", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, PM_A.app);
    REC_PM_A = await seedRecruiterAndPm({ name: "Recruiter PM A", appUserId: PM_A.app, projectIds: [PRJ_A] });

    PM_A_NEW = await seedPerson({ slug: "pm_a_new_p4", displayName: "PM Dự Án A Mới", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, PM_A_NEW.app);
    REC_PM_A_NEW = await seedRecruiterAndPm({ name: "Recruiter PM A New", appUserId: PM_A_NEW.app, projectIds: [] });

    PM_B = await seedPerson({ slug: "pm_b_p4", displayName: "PM Dự Án B", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, PM_B.app);
    REC_PM_B = await seedRecruiterAndPm({ name: "Recruiter PM B", appUserId: PM_B.app, projectIds: [PRJ_B] });

    PM_C = await seedPerson({ slug: "pm_c_p4", displayName: "PM Dự Án C", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, PM_C.app);
    REC_PM_C = await seedRecruiterAndPm({ name: "Recruiter PM C", appUserId: PM_C.app, projectIds: [PRJ_C] });

    VIEWER = await seedPerson({ slug: "viewer_p4", displayName: "Viewer ReadOnly", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpViewer, VIEWER.app);

    OUTSIDER = await seedPerson({ slug: "outsider_p4", displayName: "User X Outsider", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpOps, OUTSIDER.app);

    DISABLED = await seedPerson({
      slug: "disabled_p4",
      displayName: "Disabled Staff",
      deptId: deptByKey.RECRUITMENT,
      enabled: false,
    });

    REC_RPT_A = await seedRecruiterAndPm({ name: "Recruiter RPT A", appUserId: null, teamId: TEAM_MAIN });

    await mustRpc("direct_entry_create_vendor", {
      p_auth_subject: ADMIN.auth,
      p_app_user_id: ADMIN.app,
      p_expected_version: 0,
      p_vendor_id: VENDOR_RPT,
      p_display_name: "Vendor P4 RPT",
      p_valid_from: "2025-01-01",
      p_reason: "Seed P4 vendor",
      p_idempotency_key: nextKey("cv_rpt"),
    });
    const { rows: [vndRec] } = await pool.query(
      "select recruiter_id::text from public.recruiter_provider_memberships where vendor_id = $1 and is_current = true",
      [VENDOR_RPT],
    );
    REC_RPT_VND = vndRec.recruiter_id;

    const pb = await mustRpc("partner_account_provision_begin", {
      p_auth_subject: ADMIN.auth,
      p_actor_app_user_id: ADMIN.app,
      p_partner_kind: "VENDOR",
      p_partner_id: VENDOR_RPT,
      p_reason: "Begin vendor partner",
      p_idempotency_key: nextKey("pb_rpt"),
    });
    const partnerAuth = nextUuid();
    await pool.query("insert into auth.users (id, email) values ($1::uuid, $2)", [partnerAuth, "vendor.p4@hrpartner.local"]);
    const pf = await mustRpc("partner_account_provision_finalize", {
      p_auth_subject: ADMIN.auth,
      p_actor_app_user_id: ADMIN.app,
      p_partner_kind: "VENDOR",
      p_partner_id: VENDOR_RPT,
      p_intent_id: pb.intent_id,
      p_intent_token: pb.intent_token,
      p_created_auth_subject: partnerAuth,
      p_activation_code_hash: null,
      p_activation_expires_at: null,
      p_idempotency_key: nextKey("pf_rpt"),
    });
    PARTNER = { auth: partnerAuth, app: pf.app_user_id };
  });

  after(async () => {
    if (pool) await pool.end().catch(() => {});
    if (started && pgCtl && pgData) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], { stdio: "ignore", windowsHide: true });
    }
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  });

  it("1. Legacy hrp- alias lookup/search, zero-episode profile (AT-04), and NEEDS_RECONCILIATION (AT-05)", async () => {
    // CSRF cross-origin rejection on lookup
    const csrfRes = await readJsonResponse(
      await postWorkerProfileLookup(
        jsonReq("/api/direct-entry/worker-profiles/lookup", { national_id: nextCccd() }, { headers: { origin: "https://evil.example" } }),
        "true",
        identityDeps(ADMIN),
      ),
    );
    assert.equal(csrfRes.status, 403);
    assert.equal(csrfRes.body.code, "CSRF_REJECTED");

    // AT-04: Zero-episode profile: lookup NOT_FOUND -> create -> searchable -> detail 0 episodes -> +0 reporting headcount/hire
    const ovBefore = await readJsonResponse(await callOverview(ADMIN, `?from=${CUR_MONTH_START}&to=${CUR_MONTH_END}&provider=all`));
    assert.equal(ovBefore.status, 200);

    const zeroCccd = "001095000004";
    const lookupNotFound = await readJsonResponse(
      await postWorkerProfileLookup(
        jsonReq("/api/direct-entry/worker-profiles/lookup", { national_id: zeroCccd }),
        "true",
        identityDeps(PM_A),
      ),
    );
    assert.equal(lookupNotFound.status, 200);
    assert.equal(lookupNotFound.body.status, "NOT_FOUND");
    assert.equal(lookupNotFound.body.national_id, zeroCccd);

    const zeroProfile = await httpCreateProfile({ actor: PM_A, cccd: zeroCccd, displayName: "Nguyễn Hồ Sơ Trống AT04" });
    assert.match(zeroProfile.workerCode, /^NLD-[0-9]{7,}$/);
    assert.equal(zeroProfile.body.profile.episode_count, 0);

    const searchZero = await readJsonResponse(
      await postWorkerProfileSearch(
        jsonReq("/api/direct-entry/worker-profiles/search", { code: zeroProfile.workerCode }),
        "true",
        identityDeps(PM_A),
      ),
    );
    assert.equal(searchZero.status, 200);
    assert.equal(searchZero.body.items.length, 1);
    assert.equal(searchZero.body.items[0].worker_id, zeroProfile.workerId);
    assert.equal(searchZero.body.items[0].episode_count, 0);

    const detailZero = await readJsonResponse(
      await getWorkerProfileDetail(
        getReq(`/api/direct-entry/worker-profiles/${zeroProfile.workerId}`),
        zeroProfile.workerId,
        "true",
        identityDeps(PM_A),
      ),
    );
    assert.equal(detailZero.status, 200);
    assert.equal(detailZero.body.profile.episodes.length, 0);

    const ovAfterZero = await readJsonResponse(await callOverview(ADMIN, `?from=${CUR_MONTH_START}&to=${CUR_MONTH_END}&provider=all`));
    assert.equal(ovAfterZero.body.data.kpi.hired_in_period_count, ovBefore.body.data.kpi.hired_in_period_count);
    assert.equal(ovAfterZero.body.data.kpi.eligible_episode_total, ovBefore.body.data.kpi.eligible_episode_total);

    // Legacy hrp- alias lookup & search: attach episode + add legacy alias in worker_code_aliases
    const legacyW = await httpCreateProfile({ actor: ADMIN, displayName: "Trần Mã Cũ HRP Alias" });
    const legacyEp = await httpAttachProject({ workerId: legacyW.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const legacyAlias = "hrp-2025-000101";
    await pool.query(
      `insert into public.worker_code_aliases (alias_code, alias_kind, worker_id, entry_id)
       values ($1, 'LEGACY_ENTRY_CODE', $2::uuid, $3::uuid)`,
      [legacyAlias, legacyW.workerId, legacyEp.entry_id],
    );

    for (const code of [legacyEp.employee_code, legacyAlias, legacyW.workerCode]) {
      const sRes = await readJsonResponse(
        await postWorkerProfileSearch(
          jsonReq("/api/direct-entry/worker-profiles/search", { code }),
          "true",
          identityDeps(PM_A),
        ),
      );
      assert.equal(sRes.status, 200, `search by ${code}`);
      assert.equal(sRes.body.items.length, 1, `expected 1 profile for ${code}`);
      assert.equal(sRes.body.items[0].worker_id, legacyW.workerId);
      assert.equal(sRes.body.items[0].matched_via, "CODE");
    }

    // AT-05: Unmapped legacy entry (worker_id IS NULL) -> lookup returns NEEDS_RECONCILIATION & create blocked with 409
    const reconCccd = "005095000005";
    const candId = nextUuid();
    const subId = nextUuid();
    const unmappedEntryId = nextUuid();
    const txClient = await pool.connect();
    try {
      await txClient.query("begin");
      await txClient.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
      await txClient.query(
        "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
        [subId, ADMIN.app],
      );
      await txClient.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
           employee_code, worker_details, recruiter_id, team_id, provider_type, labor_type, version
         ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date, 'hrp-2025-000505', $7::jsonb, $8::uuid, $9::uuid, 'hrp', 'TEMPORARY', 1)`,
        [
          unmappedEntryId,
          subId,
          candId,
          ADMIN.app,
          PRJ_A,
          YESTERDAY_VN,
          JSON.stringify({
            display_name: "Lê Chưa Đối Chiếu AT05",
            national_id: { state: "provided", value: reconCccd },
            date_of_birth: { state: "unknown" },
            address: { state: "unknown" },
            phone: { state: "unknown" },
          }),
          REC_PM_A,
          TEAM_MAIN,
        ],
      );
      await txClient.query(
        "update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = 2 where submission_id = $1::uuid",
        [subId],
      );
      const { rows: [rUnmapped] } = await txClient.query(
        "insert into public.direct_entry_restricted_reasons (actor_user_id, reason_text) values ($1::uuid, 'Seed legacy AT05 ON') returning reason_id::text",
        [ADMIN.app],
      );
      await txClient.query(
        `insert into public.direct_entry_employment_status_events
           (entry_id, status, effective_date, version, actor_user_id, reason_id)
         values ($1::uuid, 'ON', $2::date, 1, $3::uuid, $4::uuid)`,
        [unmappedEntryId, YESTERDAY_VN, ADMIN.app, rUnmapped.reason_id],
      );
      await txClient.query("commit");
    } catch (err) {
      await txClient.query("rollback").catch(() => {});
      throw err;
    } finally {
      txClient.release();
    }

    const reconLookup = await readJsonResponse(
      await postWorkerProfileLookup(
        jsonReq("/api/direct-entry/worker-profiles/lookup", { national_id: reconCccd }),
        "true",
        identityDeps(PM_A),
      ),
    );
    assert.equal(reconLookup.status, 200);
    assert.equal(reconLookup.body.status, "NEEDS_RECONCILIATION");
    assert.equal(reconLookup.body.reconciliation.reason, "UNMAPPED_LEGACY_ENTRIES");
    assert.equal(reconLookup.body.reconciliation.unmapped_entry_count, 1);

    const reconCreate = await readJsonResponse(
      await postCreateWorkerProfile(
        jsonReq(
          "/api/direct-entry/worker-profiles",
          { national_id: reconCccd, display_name: "Thử Tạo Khi Cần Đối Chiếu" },
          { headers: { "idempotency-key": nextKey("at05_block") } },
        ),
        "true",
        identityDeps(PM_A),
      ),
    );
    assert.equal(reconCreate.status, 409);
    assert.equal(reconCreate.body.code, "WORKER_IDENTITY_REVIEW_REQUIRED");
  });

  it("2. Role matrix across lookup/create/intake-edit/privileged-edit/attach/offboard/review-holds/notifications", async () => {
    const roleCccd = "002095000202";
    const w = await httpCreateProfile({ actor: PM_A, cccd: roleCccd, displayName: "Phạm Ma Trận Quyền" });

    // VIEWER before any TEAM_MAIN episode -> 403 WORKER_PROFILE_ACCESS_DENIED (zero PII leak)
    const viewerPre = await readJsonResponse(
      await postWorkerProfileLookup(
        jsonReq("/api/direct-entry/worker-profiles/lookup", { national_id: roleCccd }),
        "true",
        identityDeps(VIEWER),
      ),
    );
    assert.equal(viewerPre.status, 403);
    assert.equal(viewerPre.body.code, "WORKER_PROFILE_ACCESS_DENIED");
    assert.equal(JSON.stringify(viewerPre.body).includes(roleCccd), false);

    // VIEWER cannot create, intake-edit, or attach
    assert.equal(
      (await readJsonResponse(
        await postCreateWorkerProfile(
          jsonReq("/api/direct-entry/worker-profiles", { national_id: nextCccd(), display_name: "Viewer Blocked" }, { headers: { "idempotency-key": nextKey("v_cr") } }),
          "true",
          identityDeps(VIEWER),
        ),
      )).status,
      403,
    );
    assert.equal(
      (await readJsonResponse(
        await patchWorkerProfileIntake(
          jsonReq(`/api/direct-entry/worker-profiles/${w.workerId}`, { expected_version: 1, patch: { phone: "0999888777" } }, { method: "PATCH", headers: { "idempotency-key": nextKey("v_ed") } }),
          w.workerId,
          "true",
          identityDeps(VIEWER),
        ),
      )).status,
      403,
    );
    assert.equal(
      (await readJsonResponse(
        await postAttachWorkerProject(
          jsonReq(
            `/api/direct-entry/worker-profiles/${w.workerId}/projects`,
            { project_id: PRJ_A, first_work_date: TODAY_VN, recruiter_id: REC_PM_A, labor_type: "TEMPORARY" },
            { headers: { "idempotency-key": nextKey("v_att") } },
          ),
          w.workerId,
          "true",
          identityDeps(VIEWER),
        ),
      )).status,
      403,
    );

    // Attach TEAM_MAIN episode on PRJ_A so VIEWER is now in-scope: lookup & detail MUST mask CCCD (national_id === null)
    const epA1 = await httpAttachProject({ actor: PM_A, workerId: w.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const viewerInScope = await readJsonResponse(
      await postWorkerProfileLookup(
        jsonReq("/api/direct-entry/worker-profiles/lookup", { national_id: roleCccd }),
        "true",
        identityDeps(VIEWER),
      ),
    );
    assert.equal(viewerInScope.status, 200);
    assert.equal(viewerInScope.body.status, "EXISTING_PROFILE");
    assert.equal(viewerInScope.body.national_id, null);
    assert.equal(viewerInScope.body.profile.national_id, null);
    assert.equal(viewerInScope.body.national_id_masked, "002******202");
    assert.equal(viewerInScope.body.profile.allowed_actions.can_intake_edit, false);
    assert.equal(JSON.stringify(viewerInScope.body).includes(roleCccd), false);

    // Intake PATCH by PM_A: personal field update -> 200; CCCD mutation -> 403 WORKER_CCCD_IMMUTABLE_IN_INTAKE
    const intakeOk = await readJsonResponse(
      await patchWorkerProfileIntake(
        jsonReq(
          `/api/direct-entry/worker-profiles/${w.workerId}`,
          { expected_version: 1, patch: { phone: "0911222333" } },
          { method: "PATCH", headers: { "idempotency-key": nextKey("intake_ok") } },
        ),
        w.workerId,
        "true",
        identityDeps(PM_A),
      ),
    );
    assert.equal(intakeOk.status, 200);
    assert.equal(intakeOk.body.version, 2);

    const intakeCccdBlocked = await readJsonResponse(
      await patchWorkerProfileIntake(
        jsonReq(
          `/api/direct-entry/worker-profiles/${w.workerId}`,
          { expected_version: 2, patch: { national_id: "002095000299" } },
          { method: "PATCH", headers: { "idempotency-key": nextKey("intake_cccd") } },
        ),
        w.workerId,
        "true",
        identityDeps(PM_A),
      ),
    );
    assert.equal(intakeCccdBlocked.status, 403);
    assert.equal(intakeCccdBlocked.body.code, "WORKER_CCCD_IMMUTABLE_IN_INTAKE");

    // Privileged CCCD edit by ADMIN -> 200 keeping same worker_id / worker_code
    const newCccd = "002095000288";
    const privCccdOk = await readJsonResponse(
      await postWorkerProfilePrivilegedEdit(
        jsonReq(
          `/api/direct-entry/worker-profiles/${w.workerId}/privileged-edit`,
          { expected_version: 2, patch: { national_id: newCccd }, reason: "Sửa sai số CCCD theo bản gốc" },
          { headers: { "idempotency-key": nextKey("priv_cccd") } },
        ),
        w.workerId,
        "true",
        identityDeps(ADMIN),
      ),
    );
    assert.equal(privCccdOk.status, 200);
    assert.equal(privCccdOk.body.worker_id, w.workerId);
    assert.equal(privCccdOk.body.profile.worker_code, w.workerCode);
    assert.equal(privCccdOk.body.profile.national_id, newCccd);
    assert.equal(privCccdOk.body.synced_entry_count, 1);

    // Offboarding role matrix on PRJ_A: PM_B=403, User_X(OUTSIDER)=403, PM_A_revoked=403, PM_A_NEW=200, PM_A=200
    assert.equal((await httpOffboardEntry({ actor: PM_B, entryId: epA1.entry_id })).status, 403);
    assert.equal((await httpOffboardEntry({ actor: OUTSIDER, entryId: epA1.entry_id })).status, 403);

    // Reassign PRJ_A from PM_A -> PM_A_NEW so PM_A becomes PM_A_revoked
    const { rows: [pVer1] } = await pool.query("select version from public.direct_entry_projects where project_id = $1", [PRJ_A]);
    await mustRpc("direct_entry_assign_project_manager", {
      p_auth_subject: ADMIN.auth,
      p_app_user_id: ADMIN.app,
      p_project_id: PRJ_A,
      p_manager_recruiter_id: REC_PM_A_NEW,
      p_valid_from: TODAY_VN,
      p_expected_project_version: pVer1.version,
      p_reason: "Add PM A New",
      p_idempotency_key: nextKey("asgn_pma_new"),
    });
    const { rows: [pmAAssign] } = await pool.query(
      "select assignment_id::text, version from public.direct_entry_project_manager_assignments where project_id = $1 and manager_recruiter_id = $2::uuid and is_current = true",
      [PRJ_A, REC_PM_A],
    );
    const { rows: [pVer2] } = await pool.query("select version from public.direct_entry_projects where project_id = $1", [PRJ_A]);
    await mustRpc("direct_entry_unassign_project_manager", {
      p_auth_subject: ADMIN.auth,
      p_app_user_id: ADMIN.app,
      p_assignment_id: pmAAssign.assignment_id,
      p_expected_version: pmAAssign.version,
      p_expected_project_version: pVer2.version,
      p_reason: "Revoke PM A",
      p_idempotency_key: nextKey("unassign_pma"),
    });

    assert.equal((await httpOffboardEntry({ actor: PM_A, entryId: epA1.entry_id })).status, 403, "PM_A_revoked must be 403");
    const offByNewPm = await httpOffboardEntry({ actor: PM_A_NEW, entryId: epA1.entry_id, version: 2 });
    assert.equal(offByNewPm.status, 200, `PM_A_new must get 200: ${JSON.stringify(offByNewPm.body)}`);

    // Restore PM_A on PRJ_A and verify PM_A = 200 on a second PRJ_A episode
    const { rows: [pVer3] } = await pool.query("select version from public.direct_entry_projects where project_id = $1", [PRJ_A]);
    await mustRpc("direct_entry_assign_project_manager", {
      p_auth_subject: ADMIN.auth,
      p_app_user_id: ADMIN.app,
      p_project_id: PRJ_A,
      p_manager_recruiter_id: REC_PM_A,
      p_valid_from: TODAY_VN,
      p_expected_project_version: pVer3.version,
      p_reason: "Restore PM A",
      p_idempotency_key: nextKey("restore_pma"),
    });
    const { rows: [pmANewAssign] } = await pool.query(
      "select assignment_id::text, version from public.direct_entry_project_manager_assignments where project_id = $1 and manager_recruiter_id = $2::uuid and is_current = true",
      [PRJ_A, REC_PM_A_NEW],
    );
    const { rows: [pVer4] } = await pool.query("select version from public.direct_entry_projects where project_id = $1", [PRJ_A]);
    await mustRpc("direct_entry_unassign_project_manager", {
      p_auth_subject: ADMIN.auth,
      p_app_user_id: ADMIN.app,
      p_assignment_id: pmANewAssign.assignment_id,
      p_expected_version: pmANewAssign.version,
      p_expected_project_version: pVer4.version,
      p_reason: "Cleanup PM A New",
      p_idempotency_key: nextKey("clean_pma_new"),
    });

    const w2 = await httpCreateProfile({ actor: ADMIN, displayName: "Phạm Offboard PM A" });
    const epA2 = await httpAttachProject({ actor: ADMIN, workerId: w2.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const offByPmA = await httpOffboardEntry({ actor: PM_A, entryId: epA2.entry_id });
    assert.equal(offByPmA.status, 200, "PM_A must get 200");

    // Review-holds & notifications role matrix
    for (const denied of [PM_B, OUTSIDER, VIEWER, PARTNER, DISABLED]) {
      const hRes = await readJsonResponse(
        await getWorkerReviewHolds(getReq("/api/direct-entry/worker-profiles/review-holds"), "true", holdDeps(denied)),
      );
      assert.equal(hRes.status, 403, `review-holds must reject non-admin ${denied.name ?? "partner"}`);
    }
    const adminHolds = await readJsonResponse(
      await getWorkerReviewHolds(getReq("/api/direct-entry/worker-profiles/review-holds"), "true", holdDeps(ADMIN)),
    );
    assert.equal(adminHolds.status, 200);

    assert.equal(
      (await readJsonResponse(
        await getWorkerTransferNotifications(getReq("/api/direct-entry/worker-profiles/notifications"), "true", notifDeps(null)),
      )).status,
      401,
    );
    for (const denied of [DISABLED, PARTNER]) {
      assert.equal(
        (await readJsonResponse(
          await getWorkerTransferNotifications(getReq("/api/direct-entry/worker-profiles/notifications"), "true", notifDeps(denied)),
        )).status,
        403,
      );
    }
    assert.equal(
      (await readJsonResponse(
        await getWorkerTransferNotifications(getReq("/api/direct-entry/worker-profiles/notifications"), "true", notifDeps(PM_A)),
      )).status,
      200,
    );
  });

  it("3. Lost-response retry (Idempotency-Key) on Step 1 & Step 2, 409 IDEMPOTENCY_CONFLICT, and 2-connection CCCD concurrency", async () => {
    const cccd1 = nextCccd();
    const k1 = nextKey("step1_retry");
    const step1Body = { national_id: cccd1, display_name: "Hoàng Idempotency Step1", date_of_birth: "1996-03-03" };

    // Step 1 create -> 201 -> replay same key -> 200 replayed -> mismatched payload -> 409 IDEMPOTENCY_CONFLICT
    const r1 = await readJsonResponse(
      await postCreateWorkerProfile(
        jsonReq("/api/direct-entry/worker-profiles", step1Body, { headers: { "idempotency-key": k1 } }),
        "true",
        identityDeps(PM_A),
      ),
    );
    assert.equal(r1.status, 201);
    assert.equal(r1.body.replayed, false);
    const workerId = r1.body.profile.worker_id;
    const workerCode = r1.body.profile.worker_code;

    const r1Replay = await readJsonResponse(
      await postCreateWorkerProfile(
        jsonReq("/api/direct-entry/worker-profiles", step1Body, { headers: { "idempotency-key": k1 } }),
        "true",
        identityDeps(PM_A),
      ),
    );
    assert.equal(r1Replay.status, 200);
    assert.equal(r1Replay.body.replayed, true);
    assert.equal(r1Replay.body.profile.worker_id, workerId);
    assert.equal(r1Replay.body.profile.worker_code, workerCode);

    const r1Conflict = await readJsonResponse(
      await postCreateWorkerProfile(
        jsonReq("/api/direct-entry/worker-profiles", { ...step1Body, display_name: "Tên Khác Conflict" }, { headers: { "idempotency-key": k1 } }),
        "true",
        identityDeps(PM_A),
      ),
    );
    assert.equal(r1Conflict.status, 409);
    assert.equal(r1Conflict.body.code, "IDEMPOTENCY_CONFLICT");

    // Step 2 attach -> missing key 400 -> 201 -> replay 200 -> mismatched payload 409 IDEMPOTENCY_CONFLICT
    const k2 = nextKey("step2_retry");
    const step2Body = {
      project_id: PRJ_A,
      first_work_date: TODAY_VN,
      recruiter_id: REC_PM_A,
      labor_type: "TEMPORARY",
      submission_state: "SUBMITTED",
    };
    const r2NoKey = await readJsonResponse(
      await postAttachWorkerProject(
        jsonReq(`/api/direct-entry/worker-profiles/${workerId}/projects`, step2Body),
        workerId,
        "true",
        identityDeps(PM_A),
      ),
    );
    assert.equal(r2NoKey.status, 400);
    assert.equal(r2NoKey.body.code, "IDEMPOTENCY_KEY_INVALID");

    const r2 = await readJsonResponse(
      await postAttachWorkerProject(
        jsonReq(`/api/direct-entry/worker-profiles/${workerId}/projects`, step2Body, { headers: { "idempotency-key": k2 } }),
        workerId,
        "true",
        identityDeps(PM_A),
      ),
    );
    assert.equal(r2.status, 201);
    assert.equal(r2.body.replayed, false);

    const r2Replay = await readJsonResponse(
      await postAttachWorkerProject(
        jsonReq(`/api/direct-entry/worker-profiles/${workerId}/projects`, step2Body, { headers: { "idempotency-key": k2 } }),
        workerId,
        "true",
        identityDeps(PM_A),
      ),
    );
    assert.equal(r2Replay.status, 200);
    assert.equal(r2Replay.body.replayed, true);
    assert.equal(r2Replay.body.entry_id, r2.body.entry_id);
    assert.equal(r2Replay.body.employee_code, r2.body.employee_code);

    const r2Conflict = await readJsonResponse(
      await postAttachWorkerProject(
        jsonReq(
          `/api/direct-entry/worker-profiles/${workerId}/projects`,
          { ...step2Body, first_work_date: YESTERDAY_VN },
          { headers: { "idempotency-key": k2 } },
        ),
        workerId,
        "true",
        identityDeps(PM_A),
      ),
    );
    assert.equal(r2Conflict.status, 409);
    assert.equal(r2Conflict.body.code, "IDEMPOTENCY_CONFLICT");

    // 2-connection concurrency on same leading-zero CCCD -> 1 canonical NLD-, 0 deadlocks
    const raceCccd = "003095999888";
    const [race1, race2] = await Promise.all([
      postCreateWorkerProfile(
        jsonReq(
          "/api/direct-entry/worker-profiles",
          { national_id: raceCccd, display_name: "Đua Tạo Hồ Sơ 1" },
          { headers: { "idempotency-key": nextKey("race_1") } },
        ),
        "true",
        identityDeps(PM_A),
      ).then(readJsonResponse),
      postCreateWorkerProfile(
        jsonReq(
          "/api/direct-entry/worker-profiles",
          { national_id: raceCccd, display_name: "Đua Tạo Hồ Sơ 2" },
          { headers: { "idempotency-key": nextKey("race_2") } },
        ),
        "true",
        identityDeps(PM_B),
      ).then(readJsonResponse),
    ]);
    assert.deepEqual([race1.status, race2.status].sort(), [200, 201]);
    assert.deepEqual([race1.body.outcome, race2.body.outcome].sort(), ["CREATED", "EXISTING_PROFILE"]);
    assert.equal(race1.body.profile.worker_id, race2.body.profile.worker_id);
    assert.equal(race1.body.profile.worker_code, race2.body.profile.worker_code);

    const { rows: [cntRow] } = await pool.query(
      "select count(*)::int as cnt from public.worker_profiles where national_id_normalized = $1",
      [raceCccd],
    );
    assert.equal(cntRow.cnt, 1, "Strictly 1 canonical NLD- profile must be created under concurrency");
  });

  it("4. Transfer A -> B (ON + PENDING), PM notifications, cron (503/401 + 200 activation + mock HTTP webhook failure backoff -> retry DELIVERED) & PM deep-link", async () => {
    const w = await httpCreateProfile({ actor: ADMIN, displayName: "Vũ Chuyển Dự Án Cron" });
    const epA = await httpAttachProject({ workerId: w.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const epB = await httpAttachProject({ workerId: w.workerId, projectId: PRJ_B, firstWorkDate: TODAY_VN, recruiterId: REC_PM_B });
    assert.equal(epB.intake_confirmation_status, "PENDING");
    assert.equal(epB.transfer_source_entry_id, epA.entry_id);
    assert.deepEqual(epB.conflicting_episode, { entry_id: epA.entry_id, project_id: PRJ_A, project_name: "Dự Án P4 A" });

    // Future-dated transfer for cron activation check
    const wFut = await httpCreateProfile({ actor: ADMIN, displayName: "Vũ Chuyển Tương Lai Cron" });
    await httpAttachProject({ workerId: wFut.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const epBFut = await httpAttachProject({ workerId: wFut.workerId, projectId: PRJ_B, firstWorkDate: FUTURE_3D_VN, recruiterId: REC_PM_B });
    assert.equal((await readEntryState(epBFut.entry_id)).transfer_activation_pending, true);

    // PM_A sees unread notification via GET /api/direct-entry/worker-profiles/notifications
    const notifBefore = await readJsonResponse(
      await getWorkerTransferNotifications(getReq("/api/direct-entry/worker-profiles/notifications"), "true", notifDeps(PM_A)),
    );
    assert.equal(notifBefore.status, 200);
    const alertItem = notifBefore.body.items.find((n) => n.target_entry_id === epB.entry_id);
    assert.ok(alertItem, "PM_A must receive transfer notification for epB");
    assert.equal(alertItem.deep_link_path, `/direct-entry/workers?scope=managed&project_id=${PRJ_A}&entry_id=${epA.entry_id}`);

    // PM_B cannot mark PM_A's notification read; PM_A marks it read
    const pmBMark = await readJsonResponse(
      await postWorkerTransferNotificationsRead(
        jsonReq("/api/direct-entry/worker-profiles/notifications", { notification_id: alertItem.notification_id }),
        "true",
        notifDeps(PM_B),
      ),
    );
    assert.equal(pmBMark.status, 200);
    assert.equal(pmBMark.body.updated_count, 0);

    const pmAMark = await readJsonResponse(
      await postWorkerTransferNotificationsRead(
        jsonReq("/api/direct-entry/worker-profiles/notifications", { notification_id: alertItem.notification_id }),
        "true",
        notifDeps(PM_A),
      ),
    );
    assert.equal(pmAMark.status, 200);
    assert.equal(pmAMark.body.updated_count, 1);

    // Cron fail-closed auth: 503 when CRON_SECRET missing, 401 when bearer wrong
    const cron503 = await readJsonResponse(
      await postWorkerIdentityCron(jsonReq("/api/cron/worker-identity", {}), { env: {}, rpc: pgRpc }),
    );
    assert.equal(cron503.status, 503);
    assert.equal(cron503.body.code, "CRON_NOT_CONFIGURED");

    const cron401 = await readJsonResponse(
      await postWorkerIdentityCron(
        jsonReq("/api/cron/worker-identity", {}, { headers: { "x-cron-secret": "wrong-secret" } }),
        { env: { CRON_SECRET }, rpc: pgRpc },
      ),
    );
    assert.equal(cron401.status, 401);
    assert.equal(cron401.body.code, "UNAUTHORIZED");

    // Local real HTTP mock webhook server: 503 on first wave -> backoff -> 200 on retry -> DELIVERED
    let webhookShouldFail = true;
    const receivedWebhooks = [];
    const webhookServer = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const rawBody = Buffer.concat(chunks).toString("utf8");
      receivedWebhooks.push({ headers: req.headers, body: JSON.parse(rawBody), rawBody });
      if (webhookShouldFail) {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false }));
      } else {
        res.writeHead(200, { "content-type": "application/json", "x-message-id": "hook-msg-p4-delivered" });
        res.end(JSON.stringify({ ok: true }));
      }
    });
    await new Promise((resolve) => webhookServer.listen(0, "127.0.0.1", resolve));
    const webhookPort = webhookServer.address().port;
    const cronEnv = {
      CRON_SECRET,
      HRP_TRANSFER_NOTIFY_WEBHOOK_URL: `http://127.0.0.1:${webhookPort}/transfer-hook`,
      HRP_TRANSFER_NOTIFY_API_KEY: "p4-hook-secret",
    };
    try {
      const cronFailWave = await readJsonResponse(
        await postWorkerIdentityCron(
          jsonReq("/api/cron/worker-identity", { as_of_date: FUTURE_3D_VN, limit: 25 }, { headers: { "x-cron-secret": CRON_SECRET } }),
          { env: cronEnv, rpc: pgRpc },
        ),
      );
      assert.equal(cronFailWave.status, 200);
      assert.equal(cronFailWave.body.activation.pending_transfer_count, 1);
      assert.equal(cronFailWave.body.delivery.outbound_channel, "webhook");
      assert.ok(cronFailWave.body.delivery.failed >= 2);
      assert.equal(cronFailWave.body.delivery.delivered, 0);
      assert.equal((await readEntryState(epBFut.entry_id)).intake_confirmation_status, "PENDING");

      // Verify zero raw CCCD leaked to webhook + x-api-key + Idempotency-Key present
      assert.ok(receivedWebhooks.length >= 2);
      for (const hook of receivedWebhooks) {
        assert.equal(hook.headers["x-api-key"], "p4-hook-secret");
        assert.ok(hook.headers["idempotency-key"]);
        assert.equal(hook.rawBody.includes(w.cccd), false, "Webhook must NEVER leak raw CCCD");
        assert.equal(hook.rawBody.includes(wFut.cccd), false, "Webhook must NEVER leak raw CCCD");
      }

      // Verify failure backoff persisted in DB
      const { rows: [backoffRow] } = await pool.query(
        `select channel_state, attempt_count, last_error, next_attempt_at > pg_catalog.clock_timestamp() as in_future
           from public.worker_identity_transfer_notifications
          where notification_id = $1::uuid`,
        [alertItem.notification_id],
      );
      assert.equal(backoffRow.channel_state, "OUTBOX_PENDING");
      assert.equal(backoffRow.attempt_count, 1);
      assert.equal(backoffRow.last_error, "HTTP_503");
      assert.equal(backoffRow.in_future, true);

      // Fast-forward retry window and switch webhook to 200 -> DELIVERED
      await pool.query(
        `update public.worker_identity_transfer_notifications
            set next_attempt_at = pg_catalog.clock_timestamp() - interval '1 second'
          where channel_state = 'OUTBOX_PENDING'`,
      );
      webhookShouldFail = false;

      const cronRetryWave = await readJsonResponse(
        await postWorkerIdentityCron(
          jsonReq("/api/cron/worker-identity", { as_of_date: FUTURE_3D_VN, limit: 25 }, { headers: { "x-cron-secret": CRON_SECRET } }),
          { env: cronEnv, rpc: pgRpc },
        ),
      );
      assert.equal(cronRetryWave.status, 200);
      assert.ok(cronRetryWave.body.delivery.delivered >= 2);
      assert.equal(cronRetryWave.body.delivery.failed, 0);

      const { rows: [deliveredRow] } = await pool.query(
        "select channel_state, external_message_id, delivered_at from public.worker_identity_transfer_notifications where notification_id = $1::uuid",
        [alertItem.notification_id],
      );
      assert.equal(deliveredRow.channel_state, "DELIVERED");
      assert.equal(deliveredRow.external_message_id, "hook-msg-p4-delivered");
      assert.ok(deliveredRow.delivered_at);
    } finally {
      await new Promise((resolve) => webhookServer.close(resolve));
    }

    // PM deep-link GET /api/direct-entry/workers?scope=managed&project_id=PRJ_A&entry_id=epA
    const deepLinkOk = await readJsonResponse(
      await listWorkers(
        getReq(`/api/direct-entry/workers?scope=managed&project_id=${PRJ_A}&entry_id=${epA.entry_id}`),
        "true",
        dirDeps(PM_A),
      ),
    );
    assert.equal(deepLinkOk.status, 200);
    assert.equal(deepLinkOk.body.items.length, 1);
    assert.equal(deepLinkOk.body.items[0].entry_id, epA.entry_id);
    assert.equal(deepLinkOk.body.items[0].worker_id, w.workerId);
    assert.equal(deepLinkOk.body.items[0].worker_code, w.workerCode);

    const deepLinkDenied = await readJsonResponse(
      await listWorkers(
        getReq(`/api/direct-entry/workers?scope=managed&project_id=${PRJ_A}&entry_id=${epA.entry_id}`),
        "true",
        dirDeps(PM_B),
      ),
    );
    assert.equal(deepLinkDenied.status, 403);
    assert.equal(deepLinkDenied.body.code, "WORKER_DIRECTORY_DENIED");
  });

  it("5. Attendance #75 mid-shift transfer: B valid punch closes A atomically (A stays ON), GPS failure leaves A open, Project C blocked", async () => {
    const w = await httpCreateProfile({ actor: ADMIN, displayName: "Đặng Chấm Công MidShift P4" });
    const epA = await httpAttachProject({ workerId: w.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });

    // Provision ACTIVE worker portal account + session
    const beg = await mustRpc("worker_account_provision_begin", {
      p_auth_subject: ADMIN.auth,
      p_actor_app_user_id: ADMIN.app,
      p_entry_id: epA.entry_id,
      p_expected_entry_version: 1,
      p_reason: "Provision P4 attendance worker",
      p_idempotency_key: nextKey("wa_beg"),
    });
    const workerAuth = nextUuid();
    await pool.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      workerAuth,
      `${beg.internal_login_code}@worker.hrpartner.local`,
    ]);
    const fin = await mustRpc("worker_account_provision_finalize", {
      p_auth_subject: ADMIN.auth,
      p_actor_app_user_id: ADMIN.app,
      p_entry_id: epA.entry_id,
      p_intent_id: beg.intent_id,
      p_intent_token: beg.intent_token,
      p_created_auth_subject: workerAuth,
      p_idempotency_key: nextKey("wa_fin"),
    });
    const workerSessionId = nextUuid();
    await pool.query(
      `insert into auth.sessions (id, user_id, created_at, not_after)
       select $1::uuid, $2::uuid, greatest(wa.session_revoked_before, pg_catalog.clock_timestamp()), null
         from public.worker_accounts wa where wa.worker_account_id = $3::uuid`,
      [workerSessionId, workerAuth, fin.worker_account_id],
    );
    const workerActor = { auth: workerAuth, app: fin.app_user_id };
    const attFlags = { workerPortalEnabled: "true", workerAttendanceEnabled: "true" };
    const attDeps = {
      resolveSession: sessionFor(workerActor, workerSessionId),
      repository: attendanceRepo,
      storage: mockAttendanceStorage,
    };

    // Check-in at Project A -> open shift at A
    const ciA = await readJsonResponse(
      await handleWorkerAttendancePunch(
        buildPunchFormReq({
          client_request_id: nextUuid(),
          punch_type: "CHECK_IN",
          entry_id: epA.entry_id,
          latitude: SITE_A.lat,
          longitude: SITE_A.lon,
          accuracy_meters: 10,
          gps_captured_at: await dbNowIso(),
        }),
        attFlags,
        attDeps,
      ),
    );
    assert.equal(ciA.status, 200);
    const checkinAId = ciA.body.event_id;

    // Transfer to B (ON + PENDING linked to A) + unrelated Project C (ambiguous hold)
    const epB = await httpAttachProject({ workerId: w.workerId, projectId: PRJ_B, firstWorkDate: TODAY_VN, recruiterId: REC_PM_B });
    const epC = await httpAttachProject({ workerId: w.workerId, projectId: PRJ_C, firstWorkDate: TODAY_VN, recruiterId: REC_PM_C });

    // GET /api/worker/attendance/context: open_shift=null, stale_open_shift=PROJECT_CHANGED_MID_SHIFT, eligible=[B], C ineligible
    const ctx = await readJsonResponse(
      await handleWorkerAttendanceGetContext(getReq("/api/worker/attendance/context"), attFlags, attDeps),
    );
    assert.equal(ctx.status, 200);
    assert.equal(ctx.body.open_shift, null);
    assert.equal(ctx.body.stale_open_shift?.status, "PROJECT_CHANGED_MID_SHIFT");
    assert.equal(ctx.body.stale_open_shift?.event_id, checkinAId);
    assert.deepEqual(ctx.body.eligible_episodes.map((e) => e.entry_id), [epB.entry_id]);
    assert.equal(ctx.body.ineligible_episodes.find((e) => e.entry_id === epC.entry_id)?.reason, "OPEN_SHIFT_PROJECT_MISMATCH");

    // GPS failure at B (using Site A coords -> out of radius) -> 400 and A's shift stays OPEN
    const badGps = await readJsonResponse(
      await handleWorkerAttendancePunch(
        buildPunchFormReq({
          client_request_id: nextUuid(),
          punch_type: "CHECK_IN",
          entry_id: epB.entry_id,
          latitude: SITE_A.lat,
          longitude: SITE_A.lon,
          accuracy_meters: 10,
          gps_captured_at: await dbNowIso(),
        }),
        attFlags,
        attDeps,
      ),
    );
    assert.equal(badGps.status, 400);
    assert.equal(badGps.body.code, "WORKER_ATTENDANCE_OUT_OF_RADIUS");
    const { rows: [aStillOpen] } = await pool.query(
      "select count(*)::int as cnt from public.worker_attendance_events where auto_closed_prior_checkin_id = $1::uuid",
      [checkinAId],
    );
    assert.equal(aStillOpen.cnt, 0, "GPS failure at B must leave A's shift open");

    // Project C blocked (409)
    const blockC = await readJsonResponse(
      await handleWorkerAttendancePunch(
        buildPunchFormReq({
          client_request_id: nextUuid(),
          punch_type: "CHECK_IN",
          entry_id: epC.entry_id,
          latitude: SITE_C.lat,
          longitude: SITE_C.lon,
          accuracy_meters: 10,
          gps_captured_at: await dbNowIso(),
        }),
        attFlags,
        attDeps,
      ),
    );
    assert.equal(blockC.status, 409);

    // Valid punch at B -> 200, closes A's shift atomically with PROJECT_CHANGED_MID_SHIFT, while A stays ON
    const ciB = await readJsonResponse(
      await handleWorkerAttendancePunch(
        buildPunchFormReq({
          client_request_id: nextUuid(),
          punch_type: "CHECK_IN",
          entry_id: epB.entry_id,
          latitude: SITE_B.lat,
          longitude: SITE_B.lon,
          accuracy_meters: 10,
          gps_captured_at: await dbNowIso(),
        }),
        attFlags,
        attDeps,
      ),
    );
    assert.equal(ciB.status, 200);
    const { rows: [evB] } = await pool.query(
      "select punch_type, auto_closed_prior_checkin_id::text, auto_closed_prior_reason from public.worker_attendance_events where event_id = $1::uuid",
      [ciB.body.event_id],
    );
    assert.equal(evB.punch_type, "CHECK_IN");
    assert.equal(evB.auto_closed_prior_checkin_id, checkinAId, "Valid B check-in must atomically close A's open shift");
    assert.equal(evB.auto_closed_prior_reason, "PROJECT_CHANGED_MID_SHIFT");
    assert.equal((await readEntryState(epA.entry_id)).latest_status, "ON", "Episode A employment status MUST stay ON");
  });

  it("6. A -> OFF auto-confirms B, cross-month recruitment count + Android GET /api/reporting/overview invariants, B worked-then-OFF (+1 OFF), B voided (+0)", async () => {
    // Baseline historical normal vendor episode in previous month
    const wHist = await httpCreateProfile({ actor: ADMIN, displayName: "Báo Cáo Tháng Trước Baseline" });
    await httpAttachProject({ workerId: wHist.workerId, projectId: PRJ_RPT_B, firstWorkDate: PREV_MONTH_HIST_DATE, recruiterId: REC_RPT_VND });

    // Cross-month transfer A -> B starting in previous month (vendor recruiter for isolated overview check)
    const wCross = await httpCreateProfile({ actor: ADMIN, displayName: "Báo Cáo Chuyển Tháng" });
    const aCross = await httpAttachProject({ workerId: wCross.workerId, projectId: PRJ_RPT_A, firstWorkDate: PREV_MONTH_A_START, recruiterId: REC_RPT_A });
    const bCross = await httpAttachProject({ workerId: wCross.workerId, projectId: PRJ_RPT_B, firstWorkDate: PREV_MONTH_TRANSFER_DATE, recruiterId: REC_RPT_VND });
    assert.equal(bCross.intake_confirmation_status, "PENDING");

    // Before A -> OFF: prev month vendor hired = 1 (baseline only), cur month = 0; working_count includes PENDING B (=2)
    const prevBefore = await readJsonResponse(await callOverview(ADMIN, `?from=${PREV_MONTH_START}&to=${PREV_MONTH_END}&provider=vendor`));
    const curBefore = await readJsonResponse(await callOverview(ADMIN, `?from=${CUR_MONTH_START}&to=${CUR_MONTH_END}&provider=vendor`));
    const allCurBefore = await readJsonResponse(await callOverview(ADMIN, `?from=${CUR_MONTH_START}&to=${CUR_MONTH_END}&provider=all`));
    assert.equal(prevBefore.status, 200);
    assert.equal(curBefore.status, 200);
    assertAndroidOverviewInvariants(prevBefore.body.data, "prev_before_vendor");
    assertAndroidOverviewInvariants(curBefore.body.data, "cur_before_vendor");
    assertAndroidOverviewInvariants(allCurBefore.body.data, "cur_before_all");
    assert.equal(prevBefore.body.data.kpi.hired_in_period_count, 1);
    assert.equal(prevBefore.body.data.kpi.working_count, 2);
    assert.equal(curBefore.body.data.kpi.hired_in_period_count, 0);

    // Offboard A today (current month) -> B auto-confirms -> prev month stays 1, current month becomes +1!
    assert.equal((await httpOffboardEntry({ actor: ADMIN, entryId: aCross.entry_id })).status, 200);
    const stBCross = await readEntryState(bCross.entry_id);
    assert.equal(stBCross.intake_confirmation_status, "CONFIRMED");
    assert.ok(stBCross.intake_confirmed_at);

    const prevAfter = await readJsonResponse(await callOverview(ADMIN, `?from=${PREV_MONTH_START}&to=${PREV_MONTH_END}&provider=vendor`));
    const curAfter = await readJsonResponse(await callOverview(ADMIN, `?from=${CUR_MONTH_START}&to=${CUR_MONTH_END}&provider=vendor`));
    assertAndroidOverviewInvariants(prevAfter.body.data, "prev_after_vendor");
    assertAndroidOverviewInvariants(curAfter.body.data, "cur_after_vendor");
    assert.equal(prevAfter.body.data.kpi.hired_in_period_count, 1, "Prev month stays +0 for confirmed cross-month B");
    assert.equal(curAfter.body.data.kpi.hired_in_period_count, 1, "Current month credits +1 for confirmed cross-month B");

    const partnerSumCur = await mustRpc("partner_vendor_recruitment_summary", {
      p_auth_subject: PARTNER.auth,
      p_app_user_id: PARTNER.app,
      p_date_from: CUR_MONTH_START,
      p_date_to: CUR_MONTH_END,
      p_project_id: PRJ_RPT_B,
      p_group_by: "month",
    });
    assert.equal(partnerSumCur.total_workers, 1);

    // Edge case 1: B worked-then-OFF before A leaves -> +0 while A ON -> A OFF => +1 while B stays OFF
    const wOffFirst = await httpCreateProfile({ actor: ADMIN, displayName: "B Nghỉ Trước A" });
    const aOff = await httpAttachProject({ workerId: wOffFirst.workerId, projectId: PRJ_RPT_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_RPT_A });
    const bOff = await httpAttachProject({ workerId: wOffFirst.workerId, projectId: PRJ_RPT_B, firstWorkDate: TODAY_VN, recruiterId: REC_RPT_VND });
    assert.equal((await httpOffboardEntry({ actor: ADMIN, entryId: bOff.entry_id, leaveReason: "Nghỉ sớm ở B" })).status, 200);

    const curMid = await readJsonResponse(await callOverview(ADMIN, `?from=${CUR_MONTH_START}&to=${CUR_MONTH_END}&provider=vendor`));
    assertAndroidOverviewInvariants(curMid.body.data, "cur_mid_vendor");
    assert.equal(curMid.body.data.kpi.hired_in_period_count, 1, "OFF + PENDING B must remain +0 before A leaves");

    assert.equal((await httpOffboardEntry({ actor: ADMIN, entryId: aOff.entry_id })).status, 200);
    const stBOffFinal = await readEntryState(bOff.entry_id);
    assert.equal(stBOffFinal.intake_confirmation_status, "CONFIRMED");
    assert.equal(stBOffFinal.latest_status, "OFF", "Confirmed worked-then-OFF B must stay OFF");
    const curOffDone = await readJsonResponse(await callOverview(ADMIN, `?from=${CUR_MONTH_START}&to=${CUR_MONTH_END}&provider=vendor`));
    assertAndroidOverviewInvariants(curOffDone.body.data, "cur_off_done_vendor");
    assert.equal(curOffDone.body.data.kpi.hired_in_period_count, 2, "Worked-then-OFF B credits +1 once A leaves");

    // Edge case 2: B voided before A leaves -> stays +0 after A leaves
    const wVoid = await httpCreateProfile({ actor: ADMIN, displayName: "B Bị Hủy Trước A" });
    const aVoid = await httpAttachProject({ workerId: wVoid.workerId, projectId: PRJ_RPT_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_RPT_A });
    const bVoid = await httpAttachProject({ actor: ADMIN_2, workerId: wVoid.workerId, projectId: PRJ_RPT_B, firstWorkDate: TODAY_VN, recruiterId: REC_RPT_VND });
    const voidCr = await mustRpc("direct_entry_create_change_request", {
      p_auth_subject: ADMIN_2.auth,
      p_app_user_id: ADMIN_2.app,
      p_items: [{ entry_id: bVoid.entry_id, target_kind: "ENTRY_VOID", expected_version: 1, proposal: {} }],
      p_reason: "Hủy nhầm đợt B",
      p_idempotency_key: nextKey("void_b_cr"),
    });
    await mustRpc("direct_entry_approve_change_request", {
      p_auth_subject: ADMIN.auth,
      p_app_user_id: ADMIN.app,
      p_request_id: voidCr.request_id,
      p_expected_version: 1,
      p_reason: "Duyệt hủy đợt B",
      p_idempotency_key: nextKey("void_b_app"),
    });
    assert.equal((await httpOffboardEntry({ actor: ADMIN, entryId: aVoid.entry_id })).status, 200);

    const curAfterVoid = await readJsonResponse(await callOverview(ADMIN, `?from=${CUR_MONTH_START}&to=${CUR_MONTH_END}&provider=vendor`));
    assertAndroidOverviewInvariants(curAfterVoid.body.data, "cur_after_void_vendor");
    assert.equal(curAfterVoid.body.data.kpi.hired_in_period_count, 2, "Voided B must contribute +0 even after A leaves");
  });

  it("7. Multi-source A/B/C hold, KEPT_PENDING stays OPEN, ASSIGN_SOURCE (ON/OFF), CONFIRMED_TARGET gating & SOURCE_ENTRY_VOIDED", async () => {
    const w = await httpCreateProfile({ actor: ADMIN, displayName: "Ngô Song Song ABC Hold" });
    const epA = await httpAttachProject({ workerId: w.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const epB = await httpAttachProject({ workerId: w.workerId, projectId: PRJ_B, firstWorkDate: TODAY_VN, recruiterId: REC_PM_B });
    const epC = await httpAttachProject({ workerId: w.workerId, projectId: PRJ_C, firstWorkDate: TODAY_VN, recruiterId: REC_PM_C });

    assert.equal(epC.intake_confirmation_status, "PENDING");
    assert.equal(epC.transfer_source_entry_id, null);
    assert.ok(epC.reconciliation_hold_id);

    const openList = await readJsonResponse(
      await getWorkerReviewHolds(getReq("/api/direct-entry/worker-profiles/review-holds?status=OPEN"), "true", holdDeps(ADMIN)),
    );
    assert.equal(openList.status, 200);
    const hold = openList.body.items.find((h) => h.hold_id === epC.reconciliation_hold_id);
    assert.ok(hold, "OPEN hold must appear in review-holds list");
    assert.equal(hold.hold_reason, "AMBIGUOUS_MULTI_SOURCE_TRANSFER");
    assert.equal(hold.target_entry_id, epC.entry_id);
    assert.deepEqual([...hold.source_entry_ids].sort(), [epA.entry_id, epB.entry_id].sort());
    assert.equal(hold.active_cross_project_on_count, 2);
    assert.equal(hold.can_confirm_target_now, false);
    assert.equal(hold.source_entries.length, 2);
    assert.ok(hold.source_entries.every((s) => s.latest_status === "ON" && s.voided === false));

    // Contradictory payloads fail with 400 WORKER_REVIEW_HOLD_PAYLOAD_INVALID
    for (const badPayload of [
      { resolution: "KEPT_PENDING", confirm_target_entry: true },
      { resolution: "DISMISSED", confirm_target_entry: true },
      { resolution: "CONFIRMED_TARGET", confirm_target_entry: false },
      { resolution: "CONFIRMED_TARGET" },
      { resolution: "ASSIGN_SOURCE" },
      { resolution: "ASSIGN_SOURCE", source_entry_id: epA.entry_id, confirm_target_entry: true },
    ]) {
      const badRes = await readJsonResponse(
        await postResolveWorkerReviewHold(
          jsonReq(`/api/direct-entry/worker-profiles/review-holds/${hold.hold_id}/resolve`, badPayload),
          hold.hold_id,
          "true",
          holdDeps(ADMIN),
        ),
      );
      assert.equal(badRes.status, 400, `contradictory payload must be 400: ${JSON.stringify(badPayload)}`);
      assert.equal(badRes.body.code, "WORKER_REVIEW_HOLD_PAYLOAD_INVALID");
    }

    // PR #87 Fix #1: CONFIRMED_TARGET while A & B are still ON MUST fail with 409 REVIEW_HOLD_SOURCE_STILL_ACTIVE
    const blockedConfirm = await readJsonResponse(
      await postResolveWorkerReviewHold(
        jsonReq(`/api/direct-entry/worker-profiles/review-holds/${hold.hold_id}/resolve`, {
          resolution: "CONFIRMED_TARGET",
          note: "Không được xác nhận khi nguồn ON",
          confirm_target_entry: true,
        }),
        hold.hold_id,
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(blockedConfirm.status, 409);
    assert.equal(blockedConfirm.body.code, "REVIEW_HOLD_SOURCE_STILL_ACTIVE");

    // PR #87 Fix #1: DISMISSED / RESOLVED on unlinked PENDING transfer hold MUST fail with 409 REVIEW_HOLD_TRANSFER_UNRESOLVED
    for (const forbiddenRes of ["DISMISSED", "RESOLVED"]) {
      const blockedDrop = await readJsonResponse(
        await postResolveWorkerReviewHold(
          jsonReq(`/api/direct-entry/worker-profiles/review-holds/${hold.hold_id}/resolve`, {
            resolution: forbiddenRes,
            note: "Không được bỏ qua",
          }),
          hold.hold_id,
          "true",
          holdDeps(ADMIN),
        ),
      );
      assert.equal(blockedDrop.status, 409, `${forbiddenRes} on active unlinked transfer hold must be 409`);
      assert.equal(blockedDrop.body.code, "REVIEW_HOLD_TRANSFER_UNRESOLVED");
    }

    // PR #87 Fix #1: KEPT_PENDING keeps hold_status = OPEN and stays visible in OPEN list
    const keptPending = await readJsonResponse(
      await postResolveWorkerReviewHold(
        jsonReq(`/api/direct-entry/worker-profiles/review-holds/${hold.hold_id}/resolve`, {
          resolution: "KEPT_PENDING",
          note: "Chờ PM A và PM B xác nhận",
          confirm_target_entry: false,
        }),
        hold.hold_id,
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(keptPending.status, 200);
    assert.equal(keptPending.body.hold_status, "OPEN");
    assert.equal(keptPending.body.resolved_by_user_id, null);
    assert.equal(keptPending.body.resolved_at, null);
    assert.equal(keptPending.body.target_entry_confirmed, false);
    assert.equal(keptPending.body.resolution_note, "[KEPT_PENDING] Chờ PM A và PM B xác nhận");

    const stillOpenList = await readJsonResponse(
      await getWorkerReviewHolds(getReq("/api/direct-entry/worker-profiles/review-holds?status=OPEN"), "true", holdDeps(ADMIN)),
    );
    assert.equal(
      stillOpenList.body.items.some((h) => h.hold_id === hold.hold_id && h.resolution_note === "[KEPT_PENDING] Chờ PM A và PM B xác nhận"),
      true,
      "KEPT_PENDING hold must stay OPEN in GET /review-holds?status=OPEN",
    );

    // Invalid source_entry_id (target itself) -> 400 WORKER_REVIEW_HOLD_SOURCE_INVALID
    const invalidAssign = await readJsonResponse(
      await postResolveWorkerReviewHold(
        jsonReq(`/api/direct-entry/worker-profiles/review-holds/${hold.hold_id}/resolve`, {
          resolution: "ASSIGN_SOURCE",
          source_entry_id: epC.entry_id,
          note: "Nguồn không hợp lệ",
        }),
        hold.hold_id,
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(invalidAssign.status, 400);
    assert.equal(invalidAssign.body.code, "WORKER_REVIEW_HOLD_SOURCE_INVALID");

    // ASSIGN_SOURCE choosing still-ON epA -> links C->A, notifies PM_A, keeps C PENDING (+0), marks hold RESOLVED
    const assigned = await readJsonResponse(
      await postResolveWorkerReviewHold(
        jsonReq(`/api/direct-entry/worker-profiles/review-holds/${hold.hold_id}/resolve`, {
          resolution: "ASSIGN_SOURCE",
          source_entry_id: epA.entry_id,
          note: "NLĐ chuyển từ Dự án A",
        }),
        hold.hold_id,
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(assigned.status, 200);
    assert.equal(assigned.body.hold_status, "RESOLVED");
    assert.equal(assigned.body.resolution, "ASSIGN_SOURCE");
    assert.equal(assigned.body.assigned_source_entry_id, epA.entry_id);
    assert.equal(assigned.body.source_current_status, "ON");
    assert.equal(assigned.body.target_entry_confirmed, false);
    assert.equal(assigned.body.target_intake_confirmation_status, "PENDING");
    assert.equal(assigned.body.target_intake_confirmed_at, null);
    assert.ok((assigned.body.notifications_enqueued_count ?? 0) >= 1);

    // Re-resolving already-resolved hold returns 409
    const doubleResolve = await readJsonResponse(
      await postResolveWorkerReviewHold(
        jsonReq(`/api/direct-entry/worker-profiles/review-holds/${hold.hold_id}/resolve`, {
          resolution: "CONFIRMED_TARGET",
          confirm_target_entry: true,
        }),
        hold.hold_id,
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(doubleResolve.status, 409);

    const openAfter = await readJsonResponse(
      await getWorkerReviewHolds(getReq("/api/direct-entry/worker-profiles/review-holds?status=OPEN"), "true", holdDeps(ADMIN)),
    );
    assert.equal(openAfter.body.items.some((h) => h.hold_id === hold.hold_id), false);
    const resolvedList = await readJsonResponse(
      await getWorkerReviewHolds(getReq("/api/direct-entry/worker-profiles/review-holds?status=RESOLVED"), "true", holdDeps(ADMIN)),
    );
    assert.equal(resolvedList.body.items.some((h) => h.hold_id === hold.hold_id && h.resolved_by_user_id === ADMIN.app), true);

    // PM_A offboards epA -> epC auto-confirms (+1)!
    assert.equal((await httpOffboardEntry({ actor: PM_A, entryId: epA.entry_id, leaveReason: "Nghỉ sau khi gán nguồn" })).status, 200);
    const stCConfirmed = await readEntryState(epC.entry_id);
    assert.equal(stCConfirmed.intake_confirmation_status, "CONFIRMED");
    assert.ok(stCConfirmed.intake_confirmed_at);

    // Worked-then-OFF hold target C2: blocked while A2/B2 are ON; succeeds once BOTH A2 and B2 are OFF, keeping latest_status = OFF
    const wOff = await httpCreateProfile({ actor: ADMIN, displayName: "Ngô Song Song Nghỉ Trước Đối Chiếu" });
    const epA2 = await httpAttachProject({ workerId: wOff.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const epB2 = await httpAttachProject({ workerId: wOff.workerId, projectId: PRJ_B, firstWorkDate: TODAY_VN, recruiterId: REC_PM_B });
    const epC2 = await httpAttachProject({ workerId: wOff.workerId, projectId: PRJ_C, firstWorkDate: TODAY_VN, recruiterId: REC_PM_C });
    assert.equal(epC2.intake_confirmation_status, "PENDING");
    assert.ok(epC2.reconciliation_hold_id);

    const offC2 = await httpOffboardEntry({ actor: PM_C, entryId: epC2.entry_id, leaveReason: "Nghỉ trước khi đối chiếu hold" });
    assert.equal(offC2.status, 200);
    assert.equal((await readEntryState(epC2.entry_id)).latest_status, "OFF");

    // Still blocked while A2 & B2 are ON
    const blockedOffC2 = await readJsonResponse(
      await postResolveWorkerReviewHold(
        jsonReq(`/api/direct-entry/worker-profiles/review-holds/${epC2.reconciliation_hold_id}/resolve`, {
          resolution: "CONFIRMED_TARGET",
          confirm_target_entry: true,
        }),
        epC2.reconciliation_hold_id,
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(blockedOffC2.status, 409);
    assert.equal(blockedOffC2.body.code, "REVIEW_HOLD_SOURCE_STILL_ACTIVE");

    // Offboard both A2 and B2 -> active_cross_project_on_count drops to 0 -> can_confirm_target_now = true
    assert.equal((await httpOffboardEntry({ actor: PM_A, entryId: epA2.entry_id, leaveReason: "A2 nghỉ" })).status, 200);
    assert.equal((await httpOffboardEntry({ actor: PM_B, entryId: epB2.entry_id, leaveReason: "B2 nghỉ" })).status, 200);

    const openC2 = await readJsonResponse(
      await getWorkerReviewHolds(getReq("/api/direct-entry/worker-profiles/review-holds?status=OPEN"), "true", holdDeps(ADMIN)),
    );
    const holdC2 = openC2.body.items.find((h) => h.hold_id === epC2.reconciliation_hold_id);
    assert.equal(holdC2?.active_cross_project_on_count, 0);
    assert.equal(holdC2?.can_confirm_target_now, true);

    const resolvedOff = await readJsonResponse(
      await postResolveWorkerReviewHold(
        jsonReq(`/api/direct-entry/worker-profiles/review-holds/${epC2.reconciliation_hold_id}/resolve`, {
          resolution: "CONFIRMED_TARGET",
          note: "NLĐ đã đi làm ở C trước khi nghỉ",
          confirm_target_entry: true,
        }),
        epC2.reconciliation_hold_id,
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(resolvedOff.status, 200);
    assert.equal(resolvedOff.body.hold_status, "RESOLVED");
    assert.equal(resolvedOff.body.target_entry_confirmed, true);
    assert.equal(resolvedOff.body.target_intake_confirmation_status, "CONFIRMED");
    assert.ok(resolvedOff.body.target_intake_confirmed_at);

    const stC2Final = await readEntryState(epC2.entry_id);
    assert.equal(stC2Final.intake_confirmation_status, "CONFIRMED");
    assert.ok(stC2Final.intake_confirmed_at);
    assert.equal(stC2Final.latest_status, "OFF", "Resolving worked-then-OFF hold target must keep latest_status = OFF");

    // PR #87 Fix #1 HTTP acceptance: voiding source A opens SOURCE_ENTRY_VOIDED hold (NEVER auto-confirms B)
    const wSv = await httpCreateProfile({ actor: ADMIN, displayName: "Ngô Nguồn Bị Hủy HTTP" });
    const svA = await httpAttachProject({ actor: PM_A, workerId: wSv.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const svB = await httpAttachProject({ workerId: wSv.workerId, projectId: PRJ_B, firstWorkDate: TODAY_VN, recruiterId: REC_PM_B });
    assert.equal(svB.intake_confirmation_status, "PENDING");
    assert.equal(svB.transfer_source_entry_id, svA.entry_id);

    const crSv = await mustRpc("direct_entry_create_change_request", {
      p_auth_subject: PM_A.auth,
      p_app_user_id: PM_A.app,
      p_items: [{ entry_id: svA.entry_id, target_kind: "ENTRY_VOID", expected_version: 1, proposal: {} }],
      p_reason: "Hủy đợt nguồn A sai",
      p_idempotency_key: nextKey("cr_sv_a"),
    });
    await mustRpc("direct_entry_approve_change_request", {
      p_auth_subject: ADMIN.auth,
      p_app_user_id: ADMIN.app,
      p_request_id: crSv.request_id,
      p_expected_version: 1,
      p_reason: "Duyệt hủy nguồn A",
      p_idempotency_key: nextKey("cr_sv_a_app"),
    });
    const stSvB = await readEntryState(svB.entry_id);
    assert.equal(stSvB.intake_confirmation_status, "PENDING", "Voiding source A must keep B PENDING");
    assert.equal(stSvB.intake_confirmed_at, null);
    assert.equal(stSvB.transfer_source_entry_id, null);

    const svHolds = await readJsonResponse(
      await getWorkerReviewHolds(getReq("/api/direct-entry/worker-profiles/review-holds?status=OPEN"), "true", holdDeps(ADMIN)),
    );
    const svHold = svHolds.body.items.find((h) => h.target_entry_id === svB.entry_id);
    assert.ok(svHold, "SOURCE_ENTRY_VOIDED hold must appear in GET /review-holds?status=OPEN");
    assert.equal(svHold.hold_reason, "SOURCE_ENTRY_VOIDED");
    assert.equal(svHold.active_cross_project_on_count, 0);
    assert.equal(svHold.can_confirm_target_now, true);
    assert.equal(svHold.source_entries.find((s) => s.entry_id === svA.entry_id)?.voided, true);

    // PR #87 R2 Fix 1 HTTP acceptance: editing B.first_work_date via privileged-edit while SOURCE_ENTRY_VOIDED hold is OPEN
    // must keep B PENDING (intake_confirmed_at: null), hold OPEN, and reporting overview hired_in_period_count unchanged (+0).
    const ovBeforeDateEdit = await readJsonResponse(
      await callOverview(ADMIN, `?from=${YESTERDAY_VN}&to=${TODAY_VN}&provider=all`),
    );
    assert.equal(ovBeforeDateEdit.status, 200);
    const dateEditRes = await readJsonResponse(
      await privilegedEditEntry(
        jsonReq(
          `/api/direct-entry/entries/${svB.entry_id}/privileged-edit`,
          {
            expected_entry_version: 1,
            patch: { first_work_date: YESTERDAY_VN },
            reason: "Sửa ngày bắt đầu B khi SOURCE_ENTRY_VOIDED hold đang OPEN",
          },
          { headers: { "idempotency-key": nextKey("r2_svb_date_edit") } },
        ),
        svB.entry_id,
        "true",
        privEditDeps(ADMIN),
      ),
    );
    assert.equal(dateEditRes.status, 200, `privileged-edit first_work_date failed: ${JSON.stringify(dateEditRes.body)}`);

    const stSvBAfterDateEdit = await readEntryState(svB.entry_id);
    assert.equal(stSvBAfterDateEdit.intake_confirmation_status, "PENDING", "HTTP privileged-edit date change under OPEN hold must keep B PENDING");
    assert.equal(stSvBAfterDateEdit.intake_confirmed_at, null);
    assert.equal(stSvBAfterDateEdit.transfer_source_entry_id, null);

    const svHoldsAfterDateEdit = await readJsonResponse(
      await getWorkerReviewHolds(getReq("/api/direct-entry/worker-profiles/review-holds?status=OPEN"), "true", holdDeps(ADMIN)),
    );
    assert.equal(
      svHoldsAfterDateEdit.body.items.some((h) => h.hold_id === svHold.hold_id && h.hold_status === "OPEN"),
      true,
      "SOURCE_ENTRY_VOIDED hold must stay OPEN after privileged-edit date change",
    );

    const ovAfterDateEdit = await readJsonResponse(
      await callOverview(ADMIN, `?from=${YESTERDAY_VN}&to=${TODAY_VN}&provider=all`),
    );
    assert.equal(ovAfterDateEdit.status, 200);
    assert.equal(
      ovAfterDateEdit.body.data.kpi.hired_in_period_count,
      ovBeforeDateEdit.body.data.kpi.hired_in_period_count,
      "GET /api/reporting/overview hired_in_period_count must stay unchanged (+0) under OPEN hold",
    );

    const svConfirmed = await readJsonResponse(
      await postResolveWorkerReviewHold(
        jsonReq(`/api/direct-entry/worker-profiles/review-holds/${svHold.hold_id}/resolve`, {
          resolution: "CONFIRMED_TARGET",
          note: "Xác nhận tiếp nhận B sau khi nguồn A đã hủy",
          confirm_target_entry: true,
        }),
        svHold.hold_id,
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(svConfirmed.status, 200);
    assert.equal(svConfirmed.body.hold_status, "RESOLVED");
    assert.equal(svConfirmed.body.target_entry_confirmed, true);
    assert.equal((await readEntryState(svB.entry_id)).intake_confirmation_status, "CONFIRMED");

    // PR #87 R2 Fix 2 HTTP acceptance: 3-project batch A -> B -> C -> A cycle returns HTTP 409 REVIEW_HOLD_SOURCE_CYCLE,
    // leaving hold_C OPEN, C unlinked PENDING, and 0 notifications to PM_A.
    const cycCccd = nextCccd();
    const makeBatchRow3 = (projectId, recruiterId) => ({
      project_id: projectId,
      first_work_date: TODAY_VN,
      recruiter_id: recruiterId,
      provider_type: "hrp",
      labor_type: "TEMPORARY",
      display_name: "Nguyễn Lô Ba Dự Án Cycle HTTP",
      worker_details: {
        gender: { state: "provided", value: "MALE" },
        date_of_birth: { state: "provided", value: "1994-06-20" },
        national_id: { state: "provided", value: cycCccd },
        national_id_issued_at: { state: "omitted" },
        national_id_issued_place: { state: "provided", value: "Bộ Công An" },
        address: { state: "provided", value: "Hà Nội" },
        phone: { state: "provided", value: "0904888003" },
      },
      general_note: { state: "omitted" },
      payment: null,
      employment: { initial_status: "ON" },
    });

    const batch3Draft = await mustRpc("direct_entry_create_full_profile_batch_v2", {
      p_auth_subject: ADMIN.auth,
      p_app_user_id: ADMIN.app,
      p_contract_version: "worker-profile/1.2",
      p_rows: [
        makeBatchRow3(PRJ_A, REC_PM_A),
        makeBatchRow3(PRJ_B, REC_PM_B),
        makeBatchRow3(PRJ_C, REC_PM_C),
      ],
      p_idempotency_key: nextUuid(),
    });
    assert.equal(batch3Draft.entry_ids.length, 3);

    const { rows: [dup3State] } = await pool.query(
      "select public.direct_entry_submission_duplicate_cccd_state($1::uuid) as st",
      [batch3Draft.submission_id],
    );
    const sub3Res = Number(dup3State.st.conflict_count) > 0
      ? await mustRpc("direct_entry_transition_submission_duplicate_cccd_confirmed", {
          p_auth_subject: ADMIN.auth,
          p_app_user_id: ADMIN.app,
          p_submission_id: batch3Draft.submission_id,
          p_expected_version: batch3Draft.version,
          p_target_state: "SUBMITTED",
          p_idempotency_key: nextKey("r2_http_batch3"),
          p_ack_fingerprint: dup3State.st.fingerprint,
          p_ack_conflict_count: Number(dup3State.st.conflict_count),
        })
      : await mustRpc("direct_entry_transition_submission", {
          p_auth_subject: ADMIN.auth,
          p_app_user_id: ADMIN.app,
          p_submission_id: batch3Draft.submission_id,
          p_expected_version: batch3Draft.version,
          p_target_state: "SUBMITTED",
          p_idempotency_key: nextKey("r2_http_batch3"),
        });
    assert.equal(sub3Res.state, "SUBMITTED");

    const { rows: batch3Entries } = await pool.query(
      `select entry_id::text, project_id
         from public.direct_entries
        where entry_id = any($1::uuid[])`,
      [batch3Draft.entry_ids],
    );
    const cycA = batch3Entries.find((e) => e.project_id === PRJ_A).entry_id;
    const cycB = batch3Entries.find((e) => e.project_id === PRJ_B).entry_id;
    const cycC = batch3Entries.find((e) => e.project_id === PRJ_C).entry_id;

    const { rows: cycHolds } = await pool.query(
      `select hold_id::text, target_entry_id::text
         from public.worker_identity_review_holds
        where target_entry_id = any($1::uuid[]) and hold_status = 'OPEN'`,
      [[cycA, cycB, cycC]],
    );
    assert.equal(cycHolds.length, 3);
    const holdAId = cycHolds.find((h) => h.target_entry_id === cycA).hold_id;
    const holdBId = cycHolds.find((h) => h.target_entry_id === cycB).hold_id;
    const holdCId = cycHolds.find((h) => h.target_entry_id === cycC).hold_id;

    const resAB = await readJsonResponse(
      await postResolveWorkerReviewHold(
        jsonReq(`/api/direct-entry/worker-profiles/review-holds/${holdAId}/resolve`, {
          resolution: "ASSIGN_SOURCE",
          source_entry_id: cycB,
          note: "Gán A từ B",
        }),
        holdAId,
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(resAB.status, 200);
    assert.equal(resAB.body.hold_status, "RESOLVED");

    const resBC = await readJsonResponse(
      await postResolveWorkerReviewHold(
        jsonReq(`/api/direct-entry/worker-profiles/review-holds/${holdBId}/resolve`, {
          resolution: "ASSIGN_SOURCE",
          source_entry_id: cycC,
          note: "Gán B từ C",
        }),
        holdBId,
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(resBC.status, 200);
    assert.equal(resBC.body.hold_status, "RESOLVED");

    const openCycleList = await readJsonResponse(
      await getWorkerReviewHolds(getReq("/api/direct-entry/worker-profiles/review-holds?status=OPEN"), "true", holdDeps(ADMIN)),
    );
    assert.equal(openCycleList.status, 200);
    const holdCItem = openCycleList.body.items.find((h) => h.hold_id === holdCId);
    assert.ok(holdCItem, "hold_C must be OPEN before cycle check");
    assert.equal(
      holdCItem.source_entries.find((s) => s.entry_id === cycA)?.would_create_cycle,
      true,
      "GET /review-holds must project would_create_cycle: true for cycA on hold_C",
    );

    const resCA = await readJsonResponse(
      await postResolveWorkerReviewHold(
        jsonReq(`/api/direct-entry/worker-profiles/review-holds/${holdCId}/resolve`, {
          resolution: "ASSIGN_SOURCE",
          source_entry_id: cycA,
          note: "Thử gắn vòng A->B->C->A",
        }),
        holdCId,
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(resCA.status, 409, `Cycle assignment must return HTTP 409, got ${JSON.stringify(resCA.body)}`);
    assert.equal(resCA.body.code, "REVIEW_HOLD_SOURCE_CYCLE");

    const openAfterCycle = await readJsonResponse(
      await getWorkerReviewHolds(getReq("/api/direct-entry/worker-profiles/review-holds?status=OPEN"), "true", holdDeps(ADMIN)),
    );
    assert.equal(
      openAfterCycle.body.items.some((h) => h.hold_id === holdCId && h.hold_status === "OPEN"),
      true,
      "hold_C must remain OPEN after 409 REVIEW_HOLD_SOURCE_CYCLE",
    );
    const stCycC = await readEntryState(cycC);
    assert.equal(stCycC.transfer_source_entry_id, null);
    assert.equal(stCycC.intake_confirmation_status, "PENDING");
    const { rows: [pmANotifs] } = await pool.query(
      `select count(*)::int as cnt
         from public.worker_identity_transfer_notifications
        where source_entry_id = $1::uuid or target_entry_id = $2::uuid`,
      [cycA, cycC],
    );
    assert.equal(pmANotifs.cnt, 0, "0 notifications may be sent to PM_A when cycle is rejected");
  });

  it("8. Excel batch-preview & batch-commit: leading-zero CCCD 001234567890, mixed valid/invalid atomic rollback with row_index, valid commit, idempotent replay + 409 conflict", async () => {
    const existingW = await httpCreateProfile({ actor: ADMIN, displayName: "Đỗ Có Sẵn Batch" });
    await httpAttachProject({ workerId: existingW.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });

    const batchReconCccd = "008095000008";
    await pool.query(
      `insert into public.worker_identity_review_holds (hold_status, hold_reason, national_id_normalized)
       values ('OPEN', 'MANUAL_REVIEW', $1)`,
      [batchReconCccd],
    );

    const leadingZeroCccd = "001234567890";
    const previewRes = await readJsonResponse(
      await postWorkerProfileBatchPreview(
        jsonReq("/api/direct-entry/worker-profiles/batch-preview", {
          rows: [
            { row_index: 0, national_id: leadingZeroCccd, project_id: PRJ_B, first_work_date: TODAY_VN },
            { row_index: 1, national_id: existingW.cccd, project_id: PRJ_B, first_work_date: TODAY_VN },
            { row_index: 2, national_id: existingW.cccd, project_id: PRJ_A, first_work_date: YESTERDAY_VN },
            { row_index: 3, national_id: batchReconCccd, project_id: PRJ_B, first_work_date: TODAY_VN },
            { row_index: 4, national_id: "12345", project_id: PRJ_B, first_work_date: TODAY_VN },
          ],
        }),
        "true",
        batchDeps(ADMIN),
      ),
    );
    assert.equal(previewRes.status, 200);
    const byIdx = Object.fromEntries(previewRes.body.rows.map((r) => [r.row_index, r]));
    assert.equal(byIdx[0].status, "CREATE_NEW");
    assert.equal(byIdx[0].national_id_normalized, leadingZeroCccd);
    assert.equal(byIdx[1].status, "USE_EXISTING");
    assert.equal(byIdx[1].worker_id, existingW.workerId);
    assert.equal(byIdx[1].will_pend_confirmation, true);
    assert.equal(byIdx[2].status, "DUPLICATE_EPISODE");
    assert.equal(byIdx[3].status, "NEEDS_RECONCILIATION");
    assert.equal(byIdx[4].status, "INVALID_CCCD");

    // Mixed valid (row 0) + invalid duplicate episode (row 1) -> atomic rollback with exact row_index: 1
    const rollbackCccd = "001234567891";
    const mixedRes = await readJsonResponse(
      await postWorkerProfileBatchCommit(
        jsonReq(
          "/api/direct-entry/worker-profiles/batch-commit",
          {
            submission_state: "SUBMITTED",
            rows: [
              {
                row_index: 0,
                national_id: rollbackCccd,
                display_name: "Phải Rollback Row0",
                project_id: PRJ_B,
                first_work_date: TODAY_VN,
                recruiter_id: REC_PM_B,
                labor_type: "TEMPORARY",
              },
              {
                row_index: 1,
                national_id: existingW.cccd,
                display_name: "Trùng Đợt Row1",
                project_id: PRJ_A,
                first_work_date: YESTERDAY_VN,
                recruiter_id: REC_PM_A,
                labor_type: "TEMPORARY",
              },
            ],
          },
          { headers: { "idempotency-key": nextKey("batch_mixed") } },
        ),
        "true",
        batchDeps(ADMIN),
      ),
    );
    assert.equal(mixedRes.status, 409);
    assert.equal(mixedRes.body.code, "WORKER_DUPLICATE_EPISODE");
    assert.equal(mixedRes.body.row_index, 1);

    const { rows: [rolledBack] } = await pool.query(
      "select count(*)::int as cnt from public.worker_profiles where national_id_normalized = $1",
      [rollbackCccd],
    );
    assert.equal(rolledBack.cnt, 0, "Atomic batch rollback must NOT persist row 0 profile");

    // Valid-only commit (leading-zero 001234567890 + existing transfer row) + idempotent replay + 409 conflict
    const batchKey = nextKey("batch_valid");
    const validCommitBody = {
      submission_state: "SUBMITTED",
      rows: [
        {
          row_index: 0,
          national_id: leadingZeroCccd,
          display_name: "Lê Số Không Đầu Excel",
          date_of_birth: "1994-04-04",
          gender: "FEMALE",
          project_id: PRJ_B,
          first_work_date: TODAY_VN,
          recruiter_id: REC_PM_B,
          labor_type: "TEMPORARY",
        },
        {
          row_index: 1,
          national_id: existingW.cccd,
          display_name: "Đỗ Có Sẵn Batch",
          project_id: PRJ_B,
          first_work_date: TODAY_VN,
          recruiter_id: REC_PM_B,
          labor_type: "TEMPORARY",
        },
      ],
    };
    const commit1 = await readJsonResponse(
      await postWorkerProfileBatchCommit(
        jsonReq("/api/direct-entry/worker-profiles/batch-commit", validCommitBody, { headers: { "idempotency-key": batchKey } }),
        "true",
        batchDeps(ADMIN),
      ),
    );
    assert.equal(commit1.status, 201);
    assert.equal(commit1.body.replayed, false);
    assert.equal(commit1.body.items.length, 2);
    assert.equal(commit1.body.items[0].created_profile, true);
    assert.equal(commit1.body.items[0].intake_confirmation_status, "CONFIRMED");
    assert.equal(commit1.body.items[1].created_profile, false);
    assert.equal(commit1.body.items[1].worker_id, existingW.workerId);
    assert.equal(commit1.body.items[1].intake_confirmation_status, "PENDING");

    // Verify leading-zero CCCD persisted intact in DB
    const { rows: [lzRow] } = await pool.query(
      "select national_id_normalized from public.worker_profiles where worker_id = $1::uuid",
      [commit1.body.items[0].worker_id],
    );
    assert.equal(lzRow.national_id_normalized, leadingZeroCccd);

    const commitReplay = await readJsonResponse(
      await postWorkerProfileBatchCommit(
        jsonReq("/api/direct-entry/worker-profiles/batch-commit", validCommitBody, { headers: { "idempotency-key": batchKey } }),
        "true",
        batchDeps(ADMIN),
      ),
    );
    assert.equal(commitReplay.status, 200);
    assert.equal(commitReplay.body.replayed, true);
    assert.equal(commitReplay.body.submission_id, commit1.body.submission_id);
    assert.deepEqual(commitReplay.body.items, commit1.body.items);

    const commitConflict = await readJsonResponse(
      await postWorkerProfileBatchCommit(
        jsonReq(
          "/api/direct-entry/worker-profiles/batch-commit",
          { ...validCommitBody, submission_state: "DRAFT" },
          { headers: { "idempotency-key": batchKey } },
        ),
        "true",
        batchDeps(ADMIN),
      ),
    );
    assert.equal(commitConflict.status, 409);
    assert.equal(commitConflict.body.code, "IDEMPOTENCY_CONFLICT");
  });

  it("9. Identity doc continuity (CCCD/portrait inherited, contract isolated, scope denied) + GET /api/admin/worker-edit-history?employee_code=NLD-...", async () => {
    const w = await httpCreateProfile({ actor: ADMIN, displayName: "Trịnh Kế Thừa Giấy Tờ" });
    const epA = await httpAttachProject({ workerId: w.workerId, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_A });
    const epB = await httpAttachProject({ workerId: w.workerId, projectId: PRJ_B, firstWorkDate: TODAY_VN, recruiterId: REC_PM_B });

    const frontDoc = await seedReadyDocumentOnEntry(epA.entry_id, "CCCD_FRONT", VALID_JPEG, "image/jpeg");
    const backDoc = await seedReadyDocumentOnEntry(epA.entry_id, "CCCD_BACK", VALID_JPEG, "image/jpeg");
    const portraitDoc = await seedReadyDocumentOnEntry(epA.entry_id, "WORKER_PORTRAIT", VALID_JPEG, "image/jpeg");
    const contractDoc = await seedReadyDocumentOnEntry(epA.entry_id, "EMPLOYMENT_CONTRACT", VALID_PDF, "application/pdf");

    // PM_B (only has access to PRJ_B, NOT PRJ_A) reads episode B -> inherits CCCD_FRONT, CCCD_BACK, WORKER_PORTRAIT; NO EMPLOYMENT_CONTRACT
    const detailB = await readJsonResponse(await getDirectEntryEntry(epB.entry_id, "true", writeDeps(PM_B)));
    assert.equal(detailB.status, 200);
    assert.equal(detailB.body.entry.worker_id, w.workerId);
    assert.equal(detailB.body.entry.worker_code, w.workerCode);
    const docsB = detailB.body.entry.documents;
    assert.equal(docsB.find((d) => d.document_type === "CCCD_FRONT")?.document_id, frontDoc.docId);
    assert.equal(docsB.find((d) => d.document_type === "CCCD_FRONT")?.inherited_from_entry_id, epA.entry_id);
    assert.equal(docsB.find((d) => d.document_type === "CCCD_BACK")?.document_id, backDoc.docId);
    assert.equal(docsB.find((d) => d.document_type === "CCCD_BACK")?.inherited_from_entry_id, epA.entry_id);
    assert.equal(docsB.some((d) => d.document_type === "EMPLOYMENT_CONTRACT"), false, "EMPLOYMENT_CONTRACT must NOT be inherited");
    assert.equal(detailB.body.entry.worker_portrait?.current?.document_id, portraitDoc.docId);

    // direct_entry_document_direct_context via HTTP preview/download handlers on episode B
    const cccdPreviewOk = await previewCccdDocument(
      getReq(`/api/direct-entry/entries/${epB.entry_id}/documents/${frontDoc.docId}/cccd-preview`),
      epB.entry_id,
      frontDoc.docId,
      "true",
      docDeps(PM_B),
    );
    assert.equal(cccdPreviewOk.status, 200);
    assert.equal(cccdPreviewOk.headers.get("cache-control"), "private, no-store");

    const portraitPreviewOk = await previewWorkerPortraitDocument(
      getReq(`/api/direct-entry/entries/${epB.entry_id}/documents/${portraitDoc.docId}/preview`),
      epB.entry_id,
      portraitDoc.docId,
      "true",
      docDeps(PM_B),
    );
    assert.equal(portraitPreviewOk.status, 200);

    // Contract from A cannot be downloaded through B (404)
    const contractBlocked = await readJsonResponse(
      await downloadDirectEntryDocument(
        getReq(`/api/direct-entry/entries/${epB.entry_id}/documents/${contractDoc.docId}/download`),
        epB.entry_id,
        contractDoc.docId,
        "true",
        docDeps(PM_B),
      ),
    );
    assert.equal(contractBlocked.status, 404);

    // Unauthorized OUTSIDER cannot read inherited CCCD through B (404)
    const outsiderBlocked = await readJsonResponse(
      await previewCccdDocument(
        getReq(`/api/direct-entry/entries/${epB.entry_id}/documents/${frontDoc.docId}/cccd-preview`),
        epB.entry_id,
        frontDoc.docId,
        "true",
        docDeps(OUTSIDER),
      ),
    );
    assert.equal(outsiderBlocked.status, 404);

    // Profile edit + GET /api/admin/worker-edit-history?employee_code=NLD-... returns profile_revisions
    const editRes = await readJsonResponse(
      await postWorkerProfilePrivilegedEdit(
        jsonReq(
          `/api/direct-entry/worker-profiles/${w.workerId}/privileged-edit`,
          { expected_version: 1, patch: { display_name: "Trịnh Kế Thừa Đã Sửa" }, reason: "Cập nhật họ tên" },
          { headers: { "idempotency-key": nextKey("hist_edit") } },
        ),
        w.workerId,
        "true",
        identityDeps(ADMIN),
      ),
    );
    assert.equal(editRes.status, 200);

    const histByCode = await readJsonResponse(
      await getWorkerEditHistory(
        getReq(`/api/admin/worker-edit-history?employee_code=${encodeURIComponent(w.workerCode)}`),
        editHistDeps(ADMIN),
      ),
    );
    assert.equal(histByCode.status, 200);
    assert.ok(Array.isArray(histByCode.body.data.profile_revisions));
    assert.ok(histByCode.body.data.profile_revisions.length >= 2);
    assert.equal(histByCode.body.data.profile_revisions[0].worker_code, w.workerCode);
    assert.ok(histByCode.body.data.profile_revisions[0].changed_fields.includes("display_name"));

    const histDenied = await readJsonResponse(
      await getWorkerEditHistory(
        getReq(`/api/admin/worker-edit-history?employee_code=${encodeURIComponent(w.workerCode)}`),
        editHistDeps(OUTSIDER),
      ),
    );
    assert.equal(histDenied.status, 403);
  });

  it("10. Mobile compatibility (#614): session allowed_worker_tabs, legacy full-profile/1.2, DRAFT & REVIEW -> SUBMITTED guard, self-withdraw, directory enums", async () => {
    // 10a. GET /api/direct-entry/session: allowed_worker_tabs strictly unique subset of 5 mobile keys
    for (const actor of [ADMIN, PM_A, VIEWER, OUTSIDER]) {
      const sRes = await readJsonResponse(await createDirectEntrySessionResponse("true", sessionFor(actor)));
      assert.equal(sRes.status, 200);
      assert.equal(sRes.body.ok, true);
      const tabs = sRes.body.actor.allowed_worker_tabs ?? [];
      assert.equal(new Set(tabs).size, tabs.length, "allowed_worker_tabs must have no duplicates");
      for (const tab of tabs) {
        assert.ok(ALLOWED_MOBILE_TABS.has(tab), `Illegal mobile tab key: ${tab}`);
      }
    }

    // 10b. Legacy POST /api/direct-entry/batches/full-profile (worker-profile/1.2)
    const mobCccd = "006095000614";
    const fullProfReq = jsonReq(
      "/api/direct-entry/batches/full-profile",
      {
        contract_version: "worker-profile/1.2",
        rows: [
          {
            project_id: PRJ_A,
            first_work_date: YESTERDAY_VN,
            provider_type: "hrp",
            recruiter_id: REC_PM_A,
            labor_type: "TEMPORARY",
            display_name: "Nguyễn Mobile Compat 12",
            worker: {
              gender: { state: "provided", value: "MALE" },
              date_of_birth: { state: "provided", value: "1995-06-14" },
              national_id: { state: "provided", value: mobCccd },
              national_id_issued_at: { state: "omitted" },
              national_id_issued_place: { state: "omitted" },
              address: { state: "provided", value: "Hà Nội" },
              phone: { state: "provided", value: "0906140614" },
            },
            general_note: { state: "omitted" },
            payment: { state: "omitted" },
            employment: { initial_status: "ON" },
          },
        ],
      },
      { headers: { "idempotency-key": nextUuid() } },
    );
    const fpRes = await readJsonResponse(
      await postFullProfileBatch(fullProfReq, "true", {
        resolveSession: sessionFor(PM_A),
        repository: fullProfileRepo,
      }),
    );
    assert.equal(fpRes.status, 201, `full-profile/1.2 failed: ${JSON.stringify(fpRes.body)}`);
    assert.equal(fpRes.body.ok, true);
    assert.equal(fpRes.body.state, "DRAFT");
    assert.equal(fpRes.body.entry_ids.length, 1);
    assert.ok(fpRes.body.employee_codes[0] && !UUID_RE.test(fpRes.body.employee_codes[0]));

    // 10c. DRAFT -> SUBMITTED on full-profile/1.2 + submit guard on BOTH DRAFT -> SUBMITTED and legacy REVIEW -> SUBMITTED
    const subId = fpRes.body.submission_id;
    const toSubKey = nextUuid();
    const subRes = await readJsonResponse(
      await transitionSubmission(
        jsonReq(
          `/api/direct-entry/submissions/${subId}/transition`,
          { expected_version: fpRes.body.version, target_state: "SUBMITTED", idempotency_key: toSubKey },
          { headers: { "idempotency-key": toSubKey } },
        ),
        subId,
        "true",
        { resolveSession: sessionFor(PM_A), repository: transitionRepo },
      ),
    );
    assert.equal(subRes.status, 200);
    assert.equal(subRes.body.state, "SUBMITTED");

    // Submit guard: unmapped DRAFT & legacy REVIEW with OPEN hold cannot transition to SUBMITTED (409 WORKER_IDENTITY_REVIEW_REQUIRED)
    const guardCccd = "006095000699";
    const guardCand = nextUuid();
    const guardSubId = nextUuid();
    const guardEntryId = nextUuid();
    const txGuard = await pool.connect();
    try {
      await txGuard.query("begin");
      await txGuard.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [guardCand]);
      await txGuard.query(
        "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
        [guardSubId, PM_A.app],
      );
      await txGuard.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
           employee_code, worker_details, recruiter_id, team_id, provider_type, labor_type, version
         ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date, 'hrp-2026-000699', $7::jsonb, $8::uuid, $9::uuid, 'hrp', 'TEMPORARY', 1)`,
        [
          guardEntryId,
          guardSubId,
          guardCand,
          PM_A.app,
          PRJ_A,
          TODAY_VN,
          JSON.stringify({
            display_name: "Nguyễn Chặn Nộp Hold",
            national_id: { state: "provided", value: guardCccd },
            date_of_birth: { state: "unknown" },
            address: { state: "unknown" },
            phone: { state: "unknown" },
          }),
          REC_PM_A,
          TEAM_MAIN,
        ],
      );
      await txGuard.query("commit");
    } catch (err) {
      await txGuard.query("rollback").catch(() => {});
      throw err;
    } finally {
      txGuard.release();
    }
    const { rows: [guardHold] } = await pool.query(
      `insert into public.worker_identity_review_holds (hold_status, hold_reason, national_id_normalized)
       values ('OPEN', 'MANUAL_REVIEW', $1)
       returning hold_id::text`,
      [guardCccd],
    );
    const guardDraftKey = nextUuid();
    const guardDraftRes = await readJsonResponse(
      await transitionSubmission(
        jsonReq(
          `/api/direct-entry/submissions/${guardSubId}/transition`,
          { expected_version: 1, target_state: "SUBMITTED", idempotency_key: guardDraftKey },
          { headers: { "idempotency-key": guardDraftKey } },
        ),
        guardSubId,
        "true",
        { resolveSession: sessionFor(PM_A), repository: transitionRepo },
      ),
    );
    assert.equal(guardDraftRes.status, 409);
    assert.equal(guardDraftRes.body.code, "WORKER_IDENTITY_REVIEW_REQUIRED");

    // Legacy REVIEW -> SUBMITTED also enforces the same hold guard, then succeeds once hold is resolved
    const revCand = nextUuid();
    const guardRevSubId = nextUuid();
    const guardRevEntryId = nextUuid();
    const txRev = await pool.connect();
    try {
      await txRev.query("begin");
      await txRev.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [revCand]);
      await txRev.query(
        "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'REVIEW')",
        [guardRevSubId, PM_A.app],
      );
      await txRev.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
           employee_code, worker_details, recruiter_id, team_id, provider_type, labor_type, version
         ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date, 'hrp-2026-000698', $7::jsonb, $8::uuid, $9::uuid, 'hrp', 'TEMPORARY', 1)`,
        [
          guardRevEntryId,
          guardRevSubId,
          revCand,
          PM_A.app,
          PRJ_A,
          YESTERDAY_VN,
          JSON.stringify({
            display_name: "Nguyễn Chặn Nộp Review Hold",
            national_id: { state: "provided", value: guardCccd },
            date_of_birth: { state: "unknown" },
            address: { state: "unknown" },
            phone: { state: "unknown" },
          }),
          REC_PM_A,
          TEAM_MAIN,
        ],
      );
      const { rows: [rRev] } = await txRev.query(
        "insert into public.direct_entry_restricted_reasons (actor_user_id, reason_text) values ($1::uuid, 'Seed legacy REVIEW ON') returning reason_id::text",
        [PM_A.app],
      );
      await txRev.query(
        `insert into public.direct_entry_employment_status_events
           (entry_id, status, effective_date, version, actor_user_id, reason_id)
         values ($1::uuid, 'ON', $2::date, 1, $3::uuid, $4::uuid)`,
        [guardRevEntryId, YESTERDAY_VN, PM_A.app, rRev.reason_id],
      );
      await txRev.query("commit");
    } catch (err) {
      await txRev.query("rollback").catch(() => {});
      throw err;
    } finally {
      txRev.release();
    }
    const guardRevKey = nextUuid();
    const guardRevRes = await readJsonResponse(
      await transitionSubmission(
        jsonReq(
          `/api/direct-entry/submissions/${guardRevSubId}/transition`,
          { expected_version: 1, target_state: "SUBMITTED", idempotency_key: guardRevKey },
          { headers: { "idempotency-key": guardRevKey } },
        ),
        guardRevSubId,
        "true",
        { resolveSession: sessionFor(PM_A), repository: transitionRepo },
      ),
    );
    assert.equal(guardRevRes.status, 409);
    assert.equal(guardRevRes.body.code, "WORKER_IDENTITY_REVIEW_REQUIRED");

    const resGuardHold = await readJsonResponse(
      await postResolveWorkerReviewHold(
        jsonReq(`/api/direct-entry/worker-profiles/review-holds/${guardHold.hold_id}/resolve`, {
          resolution: "RESOLVED",
          note: "Đã đối chiếu cho phép nộp REVIEW -> SUBMITTED",
        }),
        guardHold.hold_id,
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(resGuardHold.status, 200);

    const revSubmitKey = nextUuid();
    const revSubmitRes = await readJsonResponse(
      await transitionSubmission(
        jsonReq(
          `/api/direct-entry/submissions/${guardRevSubId}/transition`,
          { expected_version: 1, target_state: "SUBMITTED", idempotency_key: revSubmitKey },
          { headers: { "idempotency-key": revSubmitKey } },
        ),
        guardRevSubId,
        "true",
        { resolveSession: sessionFor(PM_A), repository: transitionRepo },
      ),
    );
    assert.equal(revSubmitRes.status, 200);
    assert.equal(revSubmitRes.body.state, "SUBMITTED");
    assert.ok((await readEntryState(guardRevEntryId)).worker_id, "Resolved REVIEW -> SUBMITTED entry must link to worker_id");

    // 10d. Self-withdraw (Rút trùng) on legacy same-project same-day duplicate cluster: can_self_withdraw=true -> POST /self-withdraw 200
    const swCccd = "006095000688";
    const swEntries = [];
    const txSw = await pool.connect();
    try {
      await txSw.query("begin");
      for (const codeSuffix of ["688001", "688002"]) {
        const cId = nextUuid();
        const sId = nextUuid();
        const eId = nextUuid();
        await txSw.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [cId]);
        await txSw.query(
          "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
          [sId, PM_A.app],
        );
        await txSw.query(
          `insert into public.direct_entries (
             entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
             employee_code, worker_details, recruiter_id, team_id, provider_type, labor_type, version
           ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date, $7, $8::jsonb, $9::uuid, $10::uuid, 'hrp', 'TEMPORARY', 1)`,
          [
            eId,
            sId,
            cId,
            PM_A.app,
            PRJ_A,
            YESTERDAY_VN,
            `hrp-2025-${codeSuffix}`,
            JSON.stringify({
              display_name: "Nguyễn Rút Trùng Mobile",
              national_id: { state: "provided", value: swCccd },
              date_of_birth: { state: "unknown" },
              address: { state: "unknown" },
              phone: { state: "unknown" },
            }),
            REC_PM_A,
            TEAM_MAIN,
          ],
        );
        await txSw.query(
          "update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = 2 where submission_id = $1::uuid",
          [sId],
        );
        const { rows: [rRow] } = await txSw.query(
          "insert into public.direct_entry_restricted_reasons (actor_user_id, reason_text) values ($1::uuid, 'Seed dup ON') returning reason_id::text",
          [PM_A.app],
        );
        await txSw.query(
          `insert into public.direct_entry_employment_status_events
             (entry_id, status, effective_date, version, actor_user_id, reason_id)
           values ($1::uuid, 'ON', $2::date, 1, $3::uuid, $4::uuid)`,
          [eId, YESTERDAY_VN, PM_A.app, rRow.reason_id],
        );
        swEntries.push(eId);
      }
      await txSw.query("commit");
    } catch (err) {
      await txSw.query("rollback").catch(() => {});
      throw err;
    } finally {
      txSw.release();
    }

    const ep2Detail = await readJsonResponse(await getDirectEntryEntry(swEntries[1], "true", writeDeps(PM_A)));
    assert.equal(ep2Detail.status, 200);
    assert.equal(ep2Detail.body.entry.can_self_withdraw, true);

    // PR #87 Fix #3: GET /api/direct-entry/workers?search=<cccd> MUST NOT match raw CCCD
    const cccdGetBlocked = await readJsonResponse(
      await listWorkers(
        getReq(`/api/direct-entry/workers?scope=managed&project_id=${PRJ_A}&search=${swCccd}`),
        "true",
        dirDeps(PM_A),
      ),
    );
    assert.equal(cccdGetBlocked.status, 200);
    assert.equal(cccdGetBlocked.body.items.length, 0, "GET /api/direct-entry/workers?search= must NEVER match CCCD");

    // Non-intake VIEWER searching in-scope worker via POST /worker-profiles/search receives masked CCCD & null phone/address
    const viewerCccdSearch = await readJsonResponse(
      await postWorkerProfileSearch(
        jsonReq("/api/direct-entry/worker-profiles/search", { query: "002095000288" }),
        "true",
        identityDeps(VIEWER),
      ),
    );
    assert.equal(viewerCccdSearch.status, 200);
    assert.equal(viewerCccdSearch.body.items.length, 1);
    assert.equal(viewerCccdSearch.body.items[0].national_id, null);
    assert.equal(viewerCccdSearch.body.items[0].phone, null);
    assert.equal(viewerCccdSearch.body.items[0].address, null);
    assert.equal(viewerCccdSearch.body.items[0].national_id_masked, "002******288");

    // Phase 5: directory RPCs emit additive can_self_withdraw=true across list, filtered, and by-entry paths (searching by name, NOT CCCD)
    const swNameQuery = encodeURIComponent("Nguyễn Rút Trùng Mobile");
    for (const [label, url] of [
      ["list", `/api/direct-entry/workers?scope=managed&project_id=${PRJ_A}&search=${swNameQuery}`],
      [
        "filtered",
        `/api/direct-entry/workers?scope=managed&project_id=${PRJ_A}&intake_confirmation_status=CONFIRMED&search=${swNameQuery}`,
      ],
      ["by-entry", `/api/direct-entry/workers?scope=managed&project_id=${PRJ_A}&entry_id=${swEntries[1]}`],
    ]) {
      const dirRes = await readJsonResponse(await listWorkers(getReq(url), "true", dirDeps(PM_A)));
      assert.equal(dirRes.status, 200, `pre-withdraw ${label}`);
      const row = dirRes.body.items.find((r) => r.entry_id === swEntries[1]);
      assert.equal(row?.can_self_withdraw, true, `pre-withdraw ${label} must emit can_self_withdraw=true`);
    }

    const swRes = await readJsonResponse(
      await duplicateCccdSelfWithdraw(
        jsonReq("/api/direct-entry/duplicate-cccd-report/self-withdraw", {
          entry_id: swEntries[1],
          expected_entry_version: 1,
          idempotency_key: nextUuid(),
          reason: "Rút trùng tạo nhầm",
        }),
        "true",
        { resolveSession: sessionFor(PM_A), repository: selfWithdrawRepo },
      ),
    );
    assert.equal(swRes.status, 200);
    assert.equal(swRes.body.ok, true);
    assert.equal(swRes.body.entry_id, swEntries[1]);
    assert.ok((await readEntryState(swEntries[1])).voided_at);

    const ep1AfterSw = await readJsonResponse(await getDirectEntryEntry(swEntries[0], "true", writeDeps(PM_A)));
    assert.equal(ep1AfterSw.status, 200);
    assert.equal(ep1AfterSw.body.entry.can_self_withdraw, false);

    for (const [label, url] of [
      ["list", `/api/direct-entry/workers?scope=managed&project_id=${PRJ_A}&search=${swNameQuery}`],
      [
        "filtered",
        `/api/direct-entry/workers?scope=managed&project_id=${PRJ_A}&intake_confirmation_status=CONFIRMED&search=${swNameQuery}`,
      ],
      ["by-entry", `/api/direct-entry/workers?scope=managed&project_id=${PRJ_A}&entry_id=${swEntries[0]}`],
    ]) {
      const dirRes = await readJsonResponse(await listWorkers(getReq(url), "true", dirDeps(PM_A)));
      assert.equal(dirRes.status, 200, `post-withdraw ${label}`);
      const row = dirRes.body.items.find((r) => r.entry_id === swEntries[0]);
      assert.equal(row?.can_self_withdraw, false, `post-withdraw ${label} must emit can_self_withdraw=false`);
    }

    // 10e. GET /api/direct-entry/workers: employment_status strictly in ON|OFF|UNCONFIRMED, non-empty non-UUID employee_code
    const dirAll = await readJsonResponse(
      await listWorkers(getReq("/api/direct-entry/workers?scope=all&page_size=50"), "true", dirDeps(ADMIN)),
    );
    assert.equal(dirAll.status, 200);
    assert.ok(dirAll.body.items.length > 0);
    for (const item of dirAll.body.items) {
      assert.ok(UUID_RE.test(item.entry_id), `entry_id must be UUID: ${item.entry_id}`);
      assert.ok(item.employee_code && !UUID_RE.test(item.employee_code), `employee_code non-UUID: ${item.employee_code}`);
      assert.ok(ALLOWED_EMP_STATUSES.has(item.employment_status), `Illegal employment_status: ${item.employment_status}`);
      assert.equal(typeof item.can_self_withdraw, "boolean", `can_self_withdraw must be boolean on ${item.entry_id}`);
    }

    // 10f. Phase 5: direct_entry_export_workers emits worker_code (NLD-) alongside employee_code into exported .xlsx
    const exportRepo = createWorkerExportRepository(pgRpc);
    const exported = await exportRepo.exportWorkers({
      auth_subject: ADMIN.auth,
      app_user_id: ADMIN.app,
      scope: "all",
      project_id: null,
      recruiter_id: null,
      employment_status: null,
      reason: "Phase 5 worker_code export roundtrip check",
    });
    assert.equal(exported.ok, true);
    assert.equal(exported.envelope.status, "ok");
    const linkedExportRow = exported.envelope.rows.find((r) => typeof r.worker_code === "string" && /^NLD-\d{7,}$/.test(r.worker_code));
    assert.ok(linkedExportRow, "direct_entry_export_workers must populate worker_code (NLD-) on linked workers");
    const xlsxBytes = await buildWorkerExportXlsx([linkedExportRow]);
    const excel = (await import("exceljs")).default;
    const wb = new excel.Workbook();
    await wb.xlsx.load(Buffer.from(xlsxBytes));
    const sheet = wb.getWorksheet("Người lao động");
    assert.equal(sheet.getRow(1).getCell(1).value, "Mã NLĐ");
    assert.equal(sheet.getRow(1).getCell(2).value, "Mã nhân viên");
    assert.equal(sheet.getRow(2).getCell(1).value, linkedExportRow.worker_code);
    assert.equal(sheet.getRow(2).getCell(2).value, linkedExportRow.employee_code);
  });

  it("11. PR #87 UAT Hotfix HTTP + PG18: paginated review holds, real legacy merge (+ 2-conn race), OFF-source transfer guard, accent-insensitive search & pre-pagination only_unattached", async () => {
    async function seedLegacyUnmappedEntry({
      cccd,
      projectId,
      firstWorkDate,
      displayName,
      dob = "1993-07-09",
      gender = "MALE",
      phone = "0905111222",
      address = "Hà Nội",
      issuedAt = "2022-09-07",
      issuedPlace = "Cục CSQLHC",
      status = "ON",
    }) {
      const candId = nextUuid();
      const subId = nextUuid();
      const entryId = nextUuid();
      const reasonId = nextUuid();
      const empCode = `hrp-2025-${String(900000 + seq++).padStart(6, "0")}`;
      const client = await pool.connect();
      try {
        await client.query("begin");
        await client.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
        await client.query(
          `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at)
           values ($1::uuid, $2::uuid, 'SUBMITTED', now())`,
          [subId, ADMIN.app],
        );
        await client.query(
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
              date_of_birth: { state: "provided", value: dob },
              gender: { state: "provided", value: gender },
              phone: { state: "provided", value: phone },
              address: { state: "provided", value: address },
              national_id_issued_at: { state: "provided", value: issuedAt },
              national_id_issued_place: { state: "provided", value: issuedPlace },
            }),
            REC_PM_A,
            TEAM_MAIN,
          ],
        );
        await client.query("commit");
      } catch (err) {
        await client.query("rollback").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
      await pool.query(
        `insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text)
         values ($1::uuid, $2::uuid, 'Seed UAT hotfix legacy status')`,
        [reasonId, ADMIN.app],
      );
      await pool.query(
        `insert into public.direct_entry_employment_status_events (
           entry_id, status, effective_date, version, actor_user_id, reason_id
         ) values ($1::uuid, 'ON', $2::date, 1, $3::uuid, $4::uuid)`,
        [entryId, firstWorkDate, ADMIN.app, reasonId],
      );
      if (status === "OFF") {
        await pool.query(
          `insert into public.direct_entry_employment_status_events (
             entry_id, status, effective_date, version, actor_user_id, reason_id, leave_date, leave_reason_text
           ) values ($1::uuid, 'OFF', $2::date, 2, $3::uuid, $4::uuid, $2::date, 'Nghỉ việc cũ')`,
          [entryId, firstWorkDate, ADMIN.app, reasonId],
        );
      }
      return { entryId, empCode };
    }

    // 11a. 60+ OPEN review holds pagination + enriched source_entries + accurate ON/OFF counts
    const legacyCccd = nextCccd();
    const leg1 = await seedLegacyUnmappedEntry({
      cccd: legacyCccd,
      projectId: PRJ_A,
      firstWorkDate: PREV_MONTH_HIST_DATE,
      displayName: "Nguyễn Văn Gộp 1",
      dob: "1991-09-07",
      status: "OFF",
    });
    const leg2 = await seedLegacyUnmappedEntry({
      cccd: legacyCccd,
      projectId: PRJ_B,
      firstWorkDate: YESTERDAY_VN,
      displayName: "Nguyễn Văn Gộp 2",
      dob: "1991-07-09",
      status: "OFF",
    });
    const leg3 = await seedLegacyUnmappedEntry({
      cccd: legacyCccd,
      projectId: PRJ_C,
      firstWorkDate: TODAY_VN,
      displayName: "Nguyễn Văn Gộp 3",
      dob: "1991-09-07",
      status: "ON",
    });

    const extraHoldIds = [];
    for (let i = 0; i < 59; i += 1) {
      const { rows: [r] } = await pool.query(
        `insert into public.worker_identity_review_holds (
           national_id_normalized, hold_status, hold_reason, source_entry_ids, created_at
         ) values ($1, 'OPEN', 'LEGACY_MISSING_DOB', '{}'::uuid[], now() - ($2 || ' seconds')::interval)
         returning hold_id::text`,
        [nextCccd(), String(100 + i)],
      );
      extraHoldIds.push(r.hold_id);
    }

    const { rows: [legacyHold] } = await pool.query(
      `insert into public.worker_identity_review_holds (
         national_id_normalized, hold_status, hold_reason, source_entry_ids, created_at
       ) values ($1, 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$2::uuid, $3::uuid, $4::uuid], now() + interval '5 seconds')
       returning hold_id::text`,
      [legacyCccd, leg1.entryId, leg2.entryId, leg3.entryId],
    );

    const p1 = await readJsonResponse(
      await getWorkerReviewHolds(
        getReq("/api/direct-entry/worker-profiles/review-holds?status=OPEN&limit=50&offset=0"),
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(p1.status, 200);
    assert.equal(p1.body.limit, 50);
    assert.equal(p1.body.offset, 0);
    assert.ok(p1.body.total_count >= 60, `Expected total_count >= 60, got ${p1.body.total_count}`);
    assert.equal(p1.body.items.length, 50);

    const p2 = await readJsonResponse(
      await getWorkerReviewHolds(
        getReq("/api/direct-entry/worker-profiles/review-holds?status=OPEN&limit=50&offset=50"),
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(p2.status, 200);
    assert.equal(p2.body.total_count, p1.body.total_count);
    assert.equal(p2.body.items.length, p1.body.total_count - 50);

    const holdItem = p1.body.items.find((x) => x.hold_id === legacyHold.hold_id);
    assert.ok(holdItem);
    assert.equal(holdItem.active_source_on_count, 1);
    assert.equal(holdItem.off_source_count, 2);
    assert.equal(holdItem.unconfirmed_source_count, 0);
    assert.equal(holdItem.source_entries.find((s) => s.entry_id === leg3.entryId)?.display_name, "Nguyễn Văn Gộp 3");

    // 11b. Bare MERGED rejected (400), RECONCILE_MERGE succeeds (200) and decrements total_count by 1
    const bareMerged = await readJsonResponse(
      await postResolveWorkerReviewHold(
        jsonReq(`/api/direct-entry/worker-profiles/review-holds/${legacyHold.hold_id}/resolve`, {
          resolution: "MERGED",
          note: "Bare merge",
        }),
        legacyHold.hold_id,
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(bareMerged.status, 400);
    assert.equal(bareMerged.body.code, "WORKER_REVIEW_HOLD_LEGACY_MERGE_REQUIRED");

    const reconciled = await readJsonResponse(
      await postResolveWorkerReviewHold(
        jsonReq(`/api/direct-entry/worker-profiles/review-holds/${legacyHold.hold_id}/resolve`, {
          resolution: "RECONCILE_MERGE",
          entry_ids: [leg1.entryId, leg2.entryId, leg3.entryId],
          profile_mode: "CREATE_NEW",
          display_name: "Nguyễn Văn Gộp",
          date_of_birth: "1991-09-07",
          gender: "MALE",
          phone: "0905111222",
          address: "Hà Nội",
          national_id_issued_at: "2022-09-07",
          national_id_issued_place: "Cục CSQLHC",
          note: "Xác nhận gộp 3 đợt",
        }),
        legacyHold.hold_id,
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(reconciled.status, 200, `RECONCILE_MERGE failed: ${JSON.stringify(reconciled.body)}`);
    assert.equal(reconciled.body.hold_status, "RESOLVED");
    assert.equal(reconciled.body.resolution, "RECONCILE_MERGE");
    assert.equal(reconciled.body.attached_count, 3);
    assert.equal(reconciled.body.aliases_created_count, 3);
    assert.match(reconciled.body.worker_code, /^NLD-\d{7,}$/);

    const p1After = await readJsonResponse(
      await getWorkerReviewHolds(
        getReq("/api/direct-entry/worker-profiles/review-holds?status=OPEN&limit=50&offset=0"),
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(p1After.body.total_count, p1.body.total_count - 1);

    // 11c. 2-request concurrent HTTP RECONCILE_MERGE race -> 1x 200 + 1x 409 REVIEW_HOLD_ALREADY_RESOLVED
    const raceCccd = nextCccd();
    const raceEp1 = await seedLegacyUnmappedEntry({ cccd: raceCccd, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, displayName: "Đua HTTP 1" });
    const raceEp2 = await seedLegacyUnmappedEntry({ cccd: raceCccd, projectId: PRJ_B, firstWorkDate: TODAY_VN, displayName: "Đua HTTP 2" });
    const { rows: [raceHold] } = await pool.query(
      `insert into public.worker_identity_review_holds (
         national_id_normalized, hold_status, hold_reason, source_entry_ids
       ) values ($1, 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$2::uuid, $3::uuid])
       returning hold_id::text`,
      [raceCccd, raceEp1.entryId, raceEp2.entryId],
    );
    const racePayload = {
      resolution: "RECONCILE_MERGE",
      entry_ids: [raceEp1.entryId, raceEp2.entryId],
      profile_mode: "CREATE_NEW",
      display_name: "Đua HTTP Chuẩn",
      date_of_birth: "1995-05-05",
      gender: "FEMALE",
      note: "Concurrent HTTP merge",
    };
    const [httpR1, httpR2] = await Promise.all([
      readJsonResponse(
        await postResolveWorkerReviewHold(
          jsonReq(`/api/direct-entry/worker-profiles/review-holds/${raceHold.hold_id}/resolve`, racePayload),
          raceHold.hold_id,
          "true",
          holdDeps(ADMIN),
        ),
      ),
      readJsonResponse(
        await postResolveWorkerReviewHold(
          jsonReq(`/api/direct-entry/worker-profiles/review-holds/${raceHold.hold_id}/resolve`, racePayload),
          raceHold.hold_id,
          "true",
          holdDeps(ADMIN),
        ),
      ),
    ]);
    const okRace = [httpR1, httpR2].filter((r) => r.status === 200);
    const conflictRace = [httpR1, httpR2].filter((r) => r.status === 409);
    assert.equal(okRace.length, 1);
    assert.equal(conflictRace.length, 1);
    assert.equal(conflictRace[0].body.code, "REVIEW_HOLD_ALREADY_RESOLVED");

    await pool.query(
      "update public.worker_identity_review_holds set hold_status = 'RESOLVED', resolved_at = now(), resolution_note = '[CLEANUP]' where hold_id = any($1::uuid[])",
      [extraHoldIds],
    );

    // 11d. Transfer hold: picking OFF source while another cross-project ON source exists -> HTTP 409 REVIEW_HOLD_SOURCE_STILL_ACTIVE
    const wBypass = await httpCreateProfile({ displayName: "Bùi Chặn Lách OFF" });
    const bA = await httpAttachProject({ workerId: wBypass.workerId, projectId: PRJ_A, firstWorkDate: PREV_MONTH_HIST_DATE, recruiterId: REC_PM_A });
    await httpAttachProject({ workerId: wBypass.workerId, projectId: PRJ_B, firstWorkDate: YESTERDAY_VN, recruiterId: REC_PM_B });
    const bC = await httpAttachProject({ workerId: wBypass.workerId, projectId: PRJ_C, firstWorkDate: TODAY_VN, recruiterId: REC_PM_C });
    assert.ok(bC.reconciliation_hold_id);
    await httpOffboardEntry({ entryId: bA.entry_id, leaveReason: "Nghỉ A" });

    const blockedOff = await readJsonResponse(
      await postResolveWorkerReviewHold(
        jsonReq(`/api/direct-entry/worker-profiles/review-holds/${bC.reconciliation_hold_id}/resolve`, {
          resolution: "ASSIGN_SOURCE",
          source_entry_id: bA.entry_id,
          note: "Thử chọn A đã OFF khi B đang ON",
        }),
        bC.reconciliation_hold_id,
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(blockedOff.status, 409);
    assert.equal(blockedOff.body.code, "REVIEW_HOLD_SOURCE_STILL_ACTIVE");
    assert.equal((await readEntryState(bC.entry_id)).intake_confirmation_status, "PENDING");

    // 11e. Accent-insensitive Vietnamese search + offboarded counts + pre-pagination only_unattached=true
    const unattached = await httpCreateProfile({ displayName: "Đỗ Chưa Gắn Dự Án" });
    await pool.query(
      "update public.worker_profiles set updated_at = now() - interval '30 days' where worker_id = $1::uuid",
      [unattached.workerId],
    );

    const offWorker = await httpCreateProfile({ displayName: "Nguyễn Văn Ánh" });
    const offEp = await httpAttachProject({ workerId: offWorker.workerId, projectId: PRJ_A, firstWorkDate: PREV_MONTH_HIST_DATE, recruiterId: REC_PM_A });
    await httpOffboardEntry({ entryId: offEp.entry_id, leaveReason: "Nghỉ việc" });

    for (let i = 0; i < 30; i += 1) {
      const filler = await httpCreateProfile({ displayName: `Hồ Sơ Đã Gắn ${String(i + 1).padStart(2, "0")}` });
      await httpAttachProject({ workerId: filler.workerId, projectId: PRJ_A, firstWorkDate: TODAY_VN, recruiterId: REC_PM_A });
    }

    const fuzzyRes = await readJsonResponse(
      await postWorkerProfileSearch(
        jsonReq("/api/direct-entry/worker-profiles/search", { query: "nguyen van anh", page_size: 20, offset: 0 }),
        "true",
        identityDeps(ADMIN),
      ),
    );
    assert.equal(fuzzyRes.status, 200);
    const fuzzyHit = fuzzyRes.body.items.find((x) => x.worker_id === offWorker.workerId);
    assert.ok(fuzzyHit, "Accentless search 'nguyen van anh' must match 'Nguyễn Văn Ánh'");
    assert.equal(fuzzyHit.episode_count, 1);
    assert.equal(fuzzyHit.active_episode_count, 0);
    assert.equal(fuzzyHit.off_episode_count, 1);

    const unattachedRes = await readJsonResponse(
      await postWorkerProfileSearch(
        jsonReq("/api/direct-entry/worker-profiles/search", { only_unattached: true, page_size: 25, offset: 0 }),
        "true",
        identityDeps(ADMIN),
      ),
    );
    assert.equal(unattachedRes.status, 200);
    assert.ok(unattachedRes.body.items.every((x) => x.episode_count === 0));
    assert.ok(
      unattachedRes.body.items.some((x) => x.worker_id === unattached.workerId),
      "Pre-pagination only_unattached must return 0-episode worker positioned past 30 attached workers on page 1",
    );
  });

  it("12. PR #87 UAT Hotfix R2 HTTP + PG18 (T0 Bugs #1-#3): fail-closed hold scope/CCCD, partial-merge OPEN hold + 409 REVIEW_HOLD_LEGACY_UNRESOLVED, and post-resolve account auto-link", async () => {
    async function seedLegacyEntry({ cccd, projectId, firstWorkDate, displayName, dob = "1993-08-19" }) {
      const candId = nextUuid();
      const subId = nextUuid();
      const entryId = nextUuid();
      const reasonId = nextUuid();
      const empCode = `hrp-2025-${String(950000 + seq++).padStart(6, "0")}`;
      const client = await pool.connect();
      try {
        await client.query("begin");
        await client.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
        await client.query(
          `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at)
           values ($1::uuid, $2::uuid, 'SUBMITTED', now())`,
          [subId, ADMIN.app],
        );
        await client.query(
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
              date_of_birth: { state: "provided", value: dob },
              gender: { state: "provided", value: "MALE" },
              phone: { state: "provided", value: "0906111222" },
              address: { state: "provided", value: "Hà Nội" },
            }),
            REC_PM_A,
            TEAM_MAIN,
          ],
        );
        await client.query("commit");
      } catch (err) {
        await client.query("rollback").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
      await pool.query(
        `insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text)
         values ($1::uuid, $2::uuid, 'Seed R2 HTTP legacy status')`,
        [reasonId, ADMIN.app],
      );
      await pool.query(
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
      const loginCode = `nld_${sha256(`p4_r2_${cccd}_${seq++}`).slice(0, 32)}`;
      await pool.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
        authId,
        `${loginCode}@worker.hrpartner.local`,
      ]);
      await pool.query(
        `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
         values ($1::uuid, $2::uuid, $3, true, true, 1)`,
        [appUserId, authId, displayName],
      );
      await pool.query(
        `insert into public.worker_accounts (
           worker_account_id, cccd_normalized, cccd_last4, internal_login_code,
           app_user_id, display_name, account_state, activated_at
         ) values ($1::uuid, $2, $3, $4, $5::uuid, $6, 'ACTIVE', now())`,
        [workerAccountId, cccd, cccd.slice(-4), loginCode, appUserId, displayName],
      );
      return { workerAccountId, appUserId, authId };
    }

    // 12a. Bug #1 HTTP: out-of-scope entry with NULL CCCD or mismatched CCCD -> HTTP 400, 0 mutations, hold stays OPEN
    const b1Cccd = nextCccd();
    const b1In = await seedLegacyEntry({ cccd: b1Cccd, projectId: PRJ_A, firstWorkDate: YESTERDAY_VN, displayName: "HTTP Bug1 In" });
    const b1Null = await seedLegacyEntry({ cccd: null, projectId: PRJ_B, firstWorkDate: TODAY_VN, displayName: "HTTP Bug1 Null CCCD" });
    const b1Diff = await seedLegacyEntry({ cccd: nextCccd(), projectId: PRJ_C, firstWorkDate: TODAY_VN, displayName: "HTTP Bug1 Diff CCCD" });
    const { rows: [b1Hold] } = await pool.query(
      `insert into public.worker_identity_review_holds (
         national_id_normalized, hold_status, hold_reason, source_entry_ids
       ) values ($1, 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$2::uuid])
       returning hold_id::text`,
      [b1Cccd, b1In.entryId],
    );

    for (const bad of [b1Null, b1Diff]) {
      const rej = await readJsonResponse(
        await postResolveWorkerReviewHold(
          jsonReq(`/api/direct-entry/worker-profiles/review-holds/${b1Hold.hold_id}/resolve`, {
            resolution: "RECONCILE_MERGE",
            entry_ids: [b1In.entryId, bad.entryId],
            profile_mode: "CREATE_NEW",
            display_name: "HTTP Bug1 Canonical",
            date_of_birth: "1993-08-19",
            gender: "MALE",
          }),
          b1Hold.hold_id,
          "true",
          holdDeps(ADMIN),
        ),
      );
      assert.equal(rej.status, 400, `Expected 400 for bad entry ${bad.entryId}, got ${JSON.stringify(rej.body)}`);
    }
    const { rows: [b1Prof] } = await pool.query(
      "select count(*)::int as cnt from public.worker_profiles where national_id_normalized = $1",
      [b1Cccd],
    );
    assert.equal(b1Prof.cnt, 0);
    assert.equal((await readEntryState(b1In.entryId)).worker_id, null);
    assert.equal((await readEntryState(b1Null.entryId)).worker_id, null);
    assert.equal((await readEntryState(b1Diff.entryId)).worker_id, null);

    // 12b. Bug #2 + Bug #3b HTTP: 2-episode hold [E1, E2] with ACTIVE worker_account -> partial [E1] stays OPEN,
    //      GET /review-holds exposes existing_canonical_worker_code, direct RESOLVED/DISMISSED return 409
    //      REVIEW_HOLD_LEGACY_UNRESOLVED, then USE_EXISTING [E2] resolves & auto-links BOTH E1 & E2!
    const b2Cccd = nextCccd();
    const b2Acc = await seedActiveWorkerAccount(b2Cccd, "HTTP Bug2+3B");
    const b2E1 = await seedLegacyEntry({ cccd: b2Cccd, projectId: PRJ_A, firstWorkDate: PREV_MONTH_HIST_DATE, displayName: "HTTP Bug2 Dot 1" });
    const b2E2 = await seedLegacyEntry({ cccd: b2Cccd, projectId: PRJ_B, firstWorkDate: TODAY_VN, displayName: "HTTP Bug2 Dot 2" });
    const { rows: [b2Hold] } = await pool.query(
      `insert into public.worker_identity_review_holds (
         national_id_normalized, hold_status, hold_reason, source_entry_ids, created_at
       ) values ($1, 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$2::uuid, $3::uuid], now() + interval '10 seconds')
       returning hold_id::text`,
      [b2Cccd, b2E1.entryId, b2E2.entryId],
    );

    const part1 = await readJsonResponse(
      await postResolveWorkerReviewHold(
        jsonReq(`/api/direct-entry/worker-profiles/review-holds/${b2Hold.hold_id}/resolve`, {
          resolution: "RECONCILE_MERGE",
          entry_ids: [b2E1.entryId],
          profile_mode: "CREATE_NEW",
          display_name: "Nguyễn HTTP Phần 1",
          date_of_birth: "1993-08-19",
          gender: "MALE",
          note: "Gộp đợt 1 trước",
        }),
        b2Hold.hold_id,
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(part1.status, 200, `Partial reconcile failed: ${JSON.stringify(part1.body)}`);
    assert.equal(part1.body.hold_status, "OPEN");
    assert.equal(part1.body.attached_count, 1);
    assert.deepEqual(part1.body.remaining_entry_ids, [b2E2.entryId]);
    assert.equal(part1.body.remaining_count, 1);
    assert.equal(part1.body.account_links_created_count, 0);
    assert.match(part1.body.worker_code, /^NLD-\d{7,}$/);

    const listedAfterPart1 = await readJsonResponse(
      await getWorkerReviewHolds(
        getReq("/api/direct-entry/worker-profiles/review-holds?status=OPEN&limit=50&offset=0"),
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(listedAfterPart1.status, 200);
    const holdCard = listedAfterPart1.body.items.find((x) => x.hold_id === b2Hold.hold_id);
    assert.ok(holdCard, "Partially reconciled hold must appear in GET /review-holds");
    assert.equal(holdCard.existing_canonical_worker_id, part1.body.worker_id);
    assert.equal(holdCard.existing_canonical_worker_code, part1.body.worker_code);
    assert.deepEqual(holdCard.source_entry_ids, [b2E2.entryId]);

    for (const directRes of ["RESOLVED", "DISMISSED"]) {
      const blocked = await readJsonResponse(
        await postResolveWorkerReviewHold(
          jsonReq(`/api/direct-entry/worker-profiles/review-holds/${b2Hold.hold_id}/resolve`, {
            resolution: directRes,
            note: `Direct ${directRes} while E2 unlinked`,
          }),
          b2Hold.hold_id,
          "true",
          holdDeps(ADMIN),
        ),
      );
      assert.equal(blocked.status, 409, `${directRes} must return HTTP 409`);
      assert.equal(blocked.body.code, "REVIEW_HOLD_LEGACY_UNRESOLVED");
    }

    const part2 = await readJsonResponse(
      await postResolveWorkerReviewHold(
        jsonReq(`/api/direct-entry/worker-profiles/review-holds/${b2Hold.hold_id}/resolve`, {
          resolution: "RECONCILE_MERGE",
          entry_ids: [b2E2.entryId],
          profile_mode: "USE_EXISTING",
          existing_worker_id: part1.body.worker_id,
          note: "Gộp nốt đợt 2",
        }),
        b2Hold.hold_id,
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(part2.status, 200, `Second reconcile failed: ${JSON.stringify(part2.body)}`);
    assert.equal(part2.body.hold_status, "RESOLVED");
    assert.equal(part2.body.remaining_count, 0);
    assert.deepEqual(part2.body.remaining_entry_ids, []);
    assert.equal(part2.body.account_links_created_count, 2);

    const { rows: b2Links } = await pool.query(
      `select entry_id::text, worker_account_id::text, link_state
         from public.worker_account_entry_links
        where entry_id = any($1::uuid[])`,
      [[b2E1.entryId, b2E2.entryId]],
    );
    assert.equal(b2Links.length, 2);
    for (const row of b2Links) {
      assert.equal(row.worker_account_id, b2Acc.workerAccountId);
      assert.equal(row.link_state, "VERIFIED");
    }

    // 12c. Bug #3a HTTP: full reconcile auto-links E1 (VERIFIED) while keeping REVOKED E2 strictly REVOKED
    const b3Cccd = nextCccd();
    const b3Acc = await seedActiveWorkerAccount(b3Cccd, "HTTP Bug3A Revoked");
    const b3E1 = await seedLegacyEntry({ cccd: b3Cccd, projectId: PRJ_A, firstWorkDate: PREV_MONTH_HIST_DATE, displayName: "HTTP Bug3A Dot 1" });
    const b3E2 = await seedLegacyEntry({ cccd: b3Cccd, projectId: PRJ_B, firstWorkDate: TODAY_VN, displayName: "HTTP Bug3A Dot 2" });
    await pool.query(
      `insert into public.worker_account_entry_links (
         worker_account_id, entry_id, link_state, verified_cccd_snapshot, verified_entry_version,
         verified_at, verified_by_app_user_id, revoked_at, revoked_by_app_user_id, revocation_reason
       ) values ($1::uuid, $2::uuid, 'REVOKED', $3, 1, now() - interval '1 day', $4::uuid, now(), $4::uuid, 'Thu hồi liên kết cũ')`,
      [b3Acc.workerAccountId, b3E2.entryId, b3Cccd, ADMIN.app],
    );
    const { rows: [b3Hold] } = await pool.query(
      `insert into public.worker_identity_review_holds (
         national_id_normalized, hold_status, hold_reason, source_entry_ids
       ) values ($1, 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$2::uuid, $3::uuid])
       returning hold_id::text`,
      [b3Cccd, b3E1.entryId, b3E2.entryId],
    );

    const b3Res = await readJsonResponse(
      await postResolveWorkerReviewHold(
        jsonReq(`/api/direct-entry/worker-profiles/review-holds/${b3Hold.hold_id}/resolve`, {
          resolution: "RECONCILE_MERGE",
          entry_ids: [b3E1.entryId, b3E2.entryId],
          profile_mode: "CREATE_NEW",
          display_name: "HTTP Bug3A Canonical",
          date_of_birth: "1994-04-04",
          gender: "MALE",
          note: "Gộp với 1 liên kết REVOKED",
        }),
        b3Hold.hold_id,
        "true",
        holdDeps(ADMIN),
      ),
    );
    assert.equal(b3Res.status, 200, `Bug3A reconcile failed: ${JSON.stringify(b3Res.body)}`);
    assert.equal(b3Res.body.hold_status, "RESOLVED");
    assert.equal(b3Res.body.remaining_count, 0);
    assert.equal(b3Res.body.account_links_created_count, 1);

    const { rows: b3E1Links } = await pool.query(
      "select worker_account_id::text, link_state from public.worker_account_entry_links where entry_id = $1::uuid",
      [b3E1.entryId],
    );
    assert.equal(b3E1Links.length, 1);
    assert.equal(b3E1Links[0].worker_account_id, b3Acc.workerAccountId);
    assert.equal(b3E1Links[0].link_state, "VERIFIED");

    const { rows: b3E2Links } = await pool.query(
      "select link_state, revoked_at from public.worker_account_entry_links where entry_id = $1::uuid",
      [b3E2.entryId],
    );
    assert.equal(b3E2Links.length, 1);
    assert.equal(b3E2Links[0].link_state, "REVOKED");
    assert.ok(b3E2Links[0].revoked_at);
  });
});
