/**
 * Worker Portal Phase 1 — End-to-End Integration Suite (PG18 + T1A Real API + T1B UI Client).
 *
 * Connects:
 *   - Native PostgreSQL 18 cluster with all migrations applied
 *   - T1A real `createWorkerPortalRepository`, `api.ts` handlers, `createDirectEntryActorRepository`,
 *     and `createAuthLoginResponse` (`auth-session-core.ts`)
 *   - T1B real `client.ts` fetch functions and `resolvePostLoginDestination` (`auth-ui.ts`)
 *
 * Covers the 6 required integration scenarios:
 *   1. Direct provisioning on eligible entry WITH CCCD photos (no popup/checkbox/retype/photo gate)
 *   2. Direct provisioning on eligible entry WITHOUT CCCD photos (exact same API operation)
 *   3. Unauthorized blocking (read-only viewer `can_provision: false` + 403 on POST; outsider 403 on GET)
 *   4. Already-created (linked 409 + unlinked 2nd episode link), stale 409 with `current_version`, missing CCCD
 *   5. Real worker login (`login_mode: "worker"`, leading-zero CCCD) + mode isolation + routing
 *   6. Real read-only Worker Portal reads (`profile`, `episodes`, `episodes/[entryId]`) with masked CCCD & 0 secret leakage
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import { createAuthLoginResponse } from "../src/lib/auth/auth-session-core.ts";
import { resolvePostLoginDestination } from "../src/lib/auth/auth-ui.ts";
import { resolveActor } from "../src/lib/auth/direct-entry-v2.ts";
import { createDirectEntryActorRepository } from "../src/lib/direct-entry/actor-context-repository.ts";
import { listWorkers } from "../src/lib/direct-entry/worker-directory-api.ts";
import { createWorkerDirectoryRepository } from "../src/lib/direct-entry/worker-directory-repository.ts";
import {
  handleGetEntryWorkerAccountStatus,
  handleProvisionEntryWorkerAccount,
  handleWorkerPortalGetEpisodeDetail,
  handleWorkerPortalGetProfile,
  handleWorkerPortalListEpisodes,
} from "../src/lib/worker-portal/api.ts";
import {
  fetchWorkerPortalEpisodeDetail,
  fetchWorkerPortalEpisodes,
  fetchWorkerPortalProfile,
  fetchWorkerProvisionStatus,
  submitWorkerAccountProvision,
} from "../src/lib/worker-portal/client.ts";
import { WORKER_INITIAL_PASSWORD } from "../src/lib/worker-portal/contract.ts";
import { createWorkerPortalRepository } from "../src/lib/worker-portal/repository.ts";
import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

const PRJ_A = "prj_wp1_int_a";
const PRJ_B = "prj_wp1_int_b";
const TEAM_A = "99300000-0000-4000-8000-000000000001";
const REC_A = "99300000-0000-4000-8000-000000000002";

let seq = 1;
let codeSeq = 1;
function nextUuid() {
  return `99400000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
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

describe("Worker Portal Phase 1 — Real API + Real PG18 UI Integration", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let setup = null;

  let deptByKey = {};
  let grpByCode = {};
  let OWNER = null;
  let PROVISIONER = null;
  let VIEWER = null;
  let OUTSIDER = null;

  const authStore = new Map();
  let repo = null;
  let actorRepo = null;
  let authDeps = null;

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

  function createNamedServiceRpc() {
    return async (fnName, argsObj = {}) => {
      const entries = Object.entries(argsObj).filter(
        ([, val]) => val !== undefined,
      );
      const placeholders = entries
        .map(([key], idx) => `${key} => $${idx + 1}`)
        .join(", ");
      const values = entries.map(([, val]) => val);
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
            message: err?.message ?? String(err),
            detail: err?.detail ?? null,
            details: err?.detail ?? null,
          },
        };
      }
    };
  }

  async function seedPerson({ slug, displayName, deptId }) {
    const auth = nextUuid();
    const app = nextUuid();
    const personId = nextUuid();
    const empCode = `EMP-WP1-INT-${slug.toUpperCase()}-${seq}`;
    const email = `${slug}@hrpartner.local`;
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      auth,
      email,
    ]);
    authStore.set(email.toLowerCase(), { id: auth, email, password: "HrpPass#Strong1" });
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
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed integration link')`,
        [app, personId],
      );
      await setup.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed integration dept')`,
        [personId, deptId],
      );
    }
    return { auth, app, name: displayName, email };
  }

  async function seedEntry({
    cccd,
    displayName,
    birthDate = "1995-05-05",
    projectId = PRJ_A,
    firstWorkDate = "2026-10-01",
    createdByAppUserId = OWNER.app,
    employmentStatus = "ON",
    withCccdPhotos = false,
  }) {
    const candidateId = nextUuid();
    const submissionId = nextUuid();
    const entryId = nextUuid();
    const empCode = `hrp-2026-${String(920000 + codeSeq++)}`;
    const details = {
      display_name: displayName,
      date_of_birth:
        birthDate === null
          ? { state: "unknown" }
          : { state: "provided", value: birthDate },
      national_id:
        cccd === null ? { state: "unknown" } : { state: "provided", value: cccd },
      address: { state: "provided", value: "Bình Xuyên, Vĩnh Phúc" },
      phone: { state: "provided", value: "0912345678" },
    };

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
                 'VERIFIED', $1, $2, 'CCCD_12', $3::date, null, '0912345678', 'Bình Xuyên, Vĩnh Phúc',
                 null, null, null, $4::uuid, 'BACKFILL_APPLY'
               )->>'worker_id' as worker_id`,
              [displayName, normRow.norm, isoDob, createdByAppUserId],
            );
            workerId = createdWp.worker_id;
          }
        }
      }
      await setup.query(
        "insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)",
        [candidateId],
      );
      await setup.query(
        `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state)
         values ($1::uuid, $2::uuid, 'DRAFT')`,
        [submissionId, createdByAppUserId],
      );
      await setup.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id,
           project_id, first_work_date, employee_code, worker_details,
           recruiter_id, team_id, provider_type, labor_type, version, worker_id
         ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date, $7, $8::jsonb, $9::uuid, $10::uuid, 'hrp', 'TEMPORARY', 1, $11::uuid)`,
        [
          entryId,
          submissionId,
          candidateId,
          createdByAppUserId,
          projectId,
          firstWorkDate,
          empCode,
          JSON.stringify(details),
          REC_A,
          TEAM_A,
          workerId,
        ],
      );
      await setup.query(
        `update public.direct_entry_submissions set state = 'SUBMITTED', version = 2 where submission_id = $1::uuid`,
        [submissionId],
      );
      if (employmentStatus) {
        const { rows: [reasonRow] } = await setup.query(
          `insert into public.direct_entry_restricted_reasons (actor_user_id, reason_text)
           values ($1::uuid, 'Seed integration employment status')
           returning reason_id::text as id`,
          [createdByAppUserId],
        );
        await setup.query(
          `insert into public.direct_entry_employment_status_events (
             entry_id, status, effective_date, leave_date, leave_reason_text,
             version, actor_user_id, reason_id, supersedes_event_id
           ) values ($1::uuid, 'UNCONFIRMED', $2::date, null, null, 1, $3::uuid, $4::uuid, null)`,
          [entryId, firstWorkDate, createdByAppUserId, reasonRow.id],
        );
        if (employmentStatus === "ON" || employmentStatus === "OFF") {
          await setup.query(
            `insert into public.direct_entry_employment_status_events (
               entry_id, status, effective_date, leave_date, leave_reason_text,
               version, actor_user_id, reason_id, supersedes_event_id
             ) values ($1::uuid, 'ON', $2::date, null, null, 2, $3::uuid, $4::uuid, null)`,
            [entryId, firstWorkDate, createdByAppUserId, reasonRow.id],
          );
        }
        if (employmentStatus === "OFF") {
          await setup.query(
            `insert into public.direct_entry_employment_status_events (
               entry_id, status, effective_date, leave_date, leave_reason_text,
               version, actor_user_id, reason_id, supersedes_event_id
             ) values ($1::uuid, 'OFF', ($2::date + 10), ($2::date + 10), 'Nghỉ hết đợt', 3, $3::uuid, $4::uuid, null)`,
            [entryId, firstWorkDate, createdByAppUserId, reasonRow.id],
          );
        }
      }
      if (withCccdPhotos) {
        for (const docType of ["CCCD_FRONT", "CCCD_BACK"]) {
          const docId = nextUuid();
          const objUuid = nextUuid();
          await setup.query(
            `insert into public.direct_entry_document_versions (
               document_id, candidate_id, document_type, version, idempotency_key,
               checksum_sha256, size_bytes, mime_type, storage_key,
               upload_status, scan_status, attempts, created_by_user_id
             ) values ($1::uuid, $2::uuid, $3, 1, $4, $5, 65536, 'image/jpeg', $6, 'READY', 'CLEAN', 1, $7::uuid)`,
            [
              docId,
              candidateId,
              docType,
              `seed_${docId}`,
              sha256(docId),
              `p1.6/${candidateId}/${docType}/1/${objUuid}`,
              createdByAppUserId,
            ],
          );
          await setup.query(
            `insert into public.direct_entry_document_events (
               document_id, version, idempotency_key, request_hash,
               upload_status, scan_status, attempts, validation_status
             ) values ($1::uuid, 1, $2, $3, 'READY', 'CLEAN', 1, 'VALIDATED')`,
            [docId, `ev_${docId}`, sha256(`ev:${docId}`)],
          );
        }
      }
      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }
    return { entryId, submissionId, candidateId, empCode };
  }

  async function seedAuthSession(authSubject) {
    const sessionId = nextUuid();
    await setup.query(
      `insert into auth.sessions (id, user_id, created_at, not_after)
       values ($1::uuid, $2::uuid, clock_timestamp(), clock_timestamp() + interval '1 day')`,
      [sessionId, authSubject],
    );
    return sessionId;
  }

  async function sessionForUser(authSubject) {
    const sessionId = await seedAuthSession(authSubject);
    const resolved = await resolveActor({
      session: {
        auth_subject: authSubject,
        session_id: sessionId,
        provider: "supabase",
        authenticated_at: new Date().toISOString(),
      },
      repository: actorRepo,
      at: new Date().toISOString(),
    });
    return { actor: resolved };
  }

  function makeApiFetchForUser(authSubject, enabledFlag = "true") {
    const deps = {
      resolveSession: () => sessionForUser(authSubject),
      repository: repo,
      auth: authDeps,
    };
    return async (url, init = {}) => {
      const fullUrl = new URL(url, "https://app.example");
      const reqHeaders = new Headers(init.headers ?? {});
      reqHeaders.set("Origin", "https://app.example");
      reqHeaders.set("Host", "app.example");
      const req = new Request(fullUrl.toString(), {
        method: init.method ?? "GET",
        headers: reqHeaders,
        ...(init.body !== undefined ? { body: init.body } : {}),
      });

      const statusMatch = /^\/api\/direct-entry\/entries\/([^/]+)\/worker-account$/.exec(
        fullUrl.pathname,
      );
      if (statusMatch && req.method === "GET") {
        return handleGetEntryWorkerAccountStatus(
          req,
          decodeURIComponent(statusMatch[1]),
          enabledFlag,
          deps,
        );
      }

      const provisionMatch = /^\/api\/direct-entry\/entries\/([^/]+)\/worker-account\/provision$/.exec(
        fullUrl.pathname,
      );
      if (provisionMatch && req.method === "POST") {
        return handleProvisionEntryWorkerAccount(
          req,
          decodeURIComponent(provisionMatch[1]),
          enabledFlag,
          deps,
        );
      }

      if (fullUrl.pathname === "/api/worker/profile" && req.method === "GET") {
        return handleWorkerPortalGetProfile(req, enabledFlag, deps);
      }
      if (fullUrl.pathname === "/api/worker/episodes" && req.method === "GET") {
        return handleWorkerPortalListEpisodes(req, enabledFlag, deps);
      }
      const epDetailMatch = /^\/api\/worker\/episodes\/([^/]+)$/.exec(
        fullUrl.pathname,
      );
      if (epDetailMatch && req.method === "GET") {
        return handleWorkerPortalGetEpisodeDetail(
          req,
          decodeURIComponent(epDetailMatch[1]),
          enabledFlag,
          deps,
        );
      }
      return Response.json({ ok: false, code: "NOT_FOUND" }, { status: 404 });
    };
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb and pg_ctl binaries are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "worker-portal-p1-int-pg18-"));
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

    setup = await connect(port, "worker-portal-p1-int-setup");
    clients.push(setup);

    await setup.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({
        databaseUrl,
        projectRef: "pg18workerportalint",
        usesPooler: false,
      }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });

    const { rows: depts } = await setup.query(
      "select department_id::text, system_key from public.organization_departments where is_active = true",
    );
    deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));

    const { rows: grps } = await setup.query(
      "select group_id::text, code from public.authz_user_groups where active = true",
    );
    grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));

    OWNER = await seedPerson({
      slug: "owner-int",
      displayName: "Owner Admin Integration",
      deptId: deptByKey.MANAGEMENT_BOD,
    });
    await setup.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed Owner', true, 'PROTECTED_OWNER_ADMIN')`,
      [grpByCode.SYSTEM_ADMIN, OWNER.app],
    );

    PROVISIONER = await seedPerson({
      slug: "provisioner-int",
      displayName: "Trần Phụ Trách",
      deptId: deptByKey.RECRUITMENT,
    });
    const grantKey = nextUuid();
    await roleRpcOn(
      setup,
      "service_role",
      "direct_entry_authz_grant_direct_capability_admin",
      [
        OWNER.auth,
        OWNER.app,
        PROVISIONER.app,
        "worker_account_provision",
        "Grant worker_account_provision for integration test",
        grantKey,
        sha256(`grant:${grantKey}`),
      ],
      ["uuid", "uuid", "uuid", "text", "text", "uuid", "text"],
    );

    VIEWER = await seedPerson({
      slug: "viewer-int",
      displayName: "Nhân Viên Chỉ Đọc",
      deptId: deptByKey.RECRUITMENT,
    });
    const viewerGrpKey = nextUuid();
    const viewerGrp = await roleRpcOn(
      setup,
      "service_role",
      "direct_entry_authz_create_group_admin",
      [
        OWNER.auth,
        OWNER.app,
        "GRP_INT_READER",
        "Integration Own Reader",
        "Own entry read only",
        deptByKey.RECRUITMENT,
        null,
        ["entry_own"],
        "[]",
        "Create integration viewer group",
        viewerGrpKey,
        sha256(`vgrp:${viewerGrpKey}`),
      ],
      ["uuid", "uuid", "text", "text", "text", "uuid", "uuid", "text[]", "jsonb", "text", "uuid", "text"],
    );
    const viewerAssignKey = nextUuid();
    await roleRpcOn(
      setup,
      "service_role",
      "direct_entry_authz_assign_group_member_admin",
      [
        OWNER.auth,
        OWNER.app,
        VIEWER.app,
        viewerGrp.group_id,
        1,
        "Assign viewer",
        viewerAssignKey,
        sha256(`va:${viewerAssignKey}`),
      ],
      ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
    );

    OUTSIDER = await seedPerson({
      slug: "outsider-int",
      displayName: "Người Ngoài Phạm Vi",
      deptId: deptByKey.RECRUITMENT,
    });

    await setup.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Dự án Bắc Giang A', true, 1), ($2, 'Dự án Vĩnh Phúc B', true, 1)`,
      [PRJ_A, PRJ_B],
    );
    await setup.query(
      `insert into public.teams (team_id, code, display_name) values ($1::uuid, 'TEAM_INT', 'Đội Miền Bắc')`,
      [TEAM_A],
    );
    await setup.query(
      `insert into public.recruiters (recruiter_id, display_name) values ($1::uuid, 'Lê Tuyển Dụng')`,
      [REC_A],
    );
    await setup.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from)
       values ($1::uuid, 'hrp', '2024-01-01')`,
      [REC_A],
    );
    await setup.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from)
       values ($1::uuid, $2::uuid, '2024-01-01')`,
      [REC_A, TEAM_A],
    );

    const namedRpc = createNamedServiceRpc();
    repo = createWorkerPortalRepository(namedRpc);
    actorRepo = createDirectEntryActorRepository(
      (authSubject) => namedRpc("direct_entry_resolve_actor_context", { p_auth_subject: authSubject }),
      namedRpc,
    );

    authDeps = {
      async createAuthAccount({ login_id, password }) {
        const email = `${login_id}@hrpartner.vn`;
        const key = email.toLowerCase();
        if (authStore.has(key)) {
          return { kind: "already_exists" };
        }
        const id = nextUuid();
        await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [id, email]);
        authStore.set(key, { id, email, password });
        return { kind: "created", auth_subject: id };
      },
      async findAuthUserByLoginId({ login_id }) {
        const email = `${login_id}@hrpartner.vn`;
        const hit = authStore.get(email.toLowerCase());
        return hit ? { kind: "match", auth_subject: hit.id } : { kind: "absent" };
      },
      async readAuthUserProvenance({ auth_subject }) {
        for (const rec of authStore.values()) {
          if (rec.id === auth_subject) {
            return { kind: "match" };
          }
        }
        return { kind: "unknown" };
      },
    };
  });

  after(async () => {
    for (const c of clients) {
      await c.end().catch(() => {});
    }
    if (started && pgCtl && pgData) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], {
        stdio: "ignore",
        windowsHide: true,
      });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("integrates real T1A backend APIs with T1B UI client across photo, no-photo, unauthorized, already-created, stale-409, login, and read-only portal views", async () => {
    const CCCD_PHOTO = "001095000111";
    const CCCD_NO_PHOTO = "001095000222";

    const epWithPhotos = await seedEntry({
      cccd: CCCD_PHOTO,
      displayName: "Nguyễn Văn Có Ảnh",
      projectId: PRJ_A,
      firstWorkDate: "2026-09-01",
      employmentStatus: "OFF",
      withCccdPhotos: true,
    });
    const epSecondSameCccd = await seedEntry({
      cccd: CCCD_PHOTO,
      displayName: "Nguyễn Văn Có Ảnh",
      projectId: PRJ_B,
      firstWorkDate: "2026-10-15",
      employmentStatus: "ON",
      withCccdPhotos: false,
    });
    const epWithoutPhotos = await seedEntry({
      cccd: CCCD_NO_PHOTO,
      displayName: "Phạm Thị Thiếu Ảnh",
      projectId: PRJ_A,
      firstWorkDate: "2026-11-01",
      employmentStatus: "ON",
      withCccdPhotos: false,
    });
    const epViewerOwn = await seedEntry({
      cccd: "001095000333",
      displayName: "Hồ Sơ Người Xem",
      createdByAppUserId: VIEWER.app,
      withCccdPhotos: false,
    });
    const epMissingCccd = await seedEntry({
      cccd: null,
      displayName: "Hồ Sơ Thiếu CCCD",
      withCccdPhotos: false,
    });

    const provFetchOff = makeApiFetchForUser(PROVISIONER.auth, "false");
    const provFetch = makeApiFetchForUser(PROVISIONER.auth, "true");
    const viewerFetch = makeApiFetchForUser(VIEWER.auth, "true");
    const outsiderFetch = makeApiFetchForUser(OUTSIDER.auth, "true");

    const baseLoginDeps = {
      repository: actorRepo,
      resolveActor,
      now: () => new Date().toISOString(),
      async createClient() {
        return {
          auth: {
            async signInWithPassword({ email, password }) {
              const rec = authStore.get(email.toLowerCase());
              if (!rec || rec.password !== password) {
                return { data: { user: null, session: null }, error: { status: 400 } };
              }
              const sid = await seedAuthSession(rec.id);
              return {
                data: {
                  user: { id: rec.id },
                  session: { access_token: `jwt-${rec.id}-${sid}` },
                },
                error: null,
              };
            },
            async getClaims(jwt) {
              const hit = [...authStore.values()].find((r) => jwt?.startsWith(`jwt-${r.id}-`));
              if (!hit) return { data: { claims: null }, error: { message: "bad" } };
              const sid = jwt.slice(`jwt-${hit.id}-`.length);
              return {
                data: { claims: { sub: hit.id, session_id: sid } },
                error: null,
              };
            },
            async signOut() {
              return { error: null };
            },
          },
        };
      },
    };

    // -------------------------------------------------------------------------
    // Case 0: WORKER_PORTAL_ENABLED=false fails closed on provision & worker login
    //         while preserving HRP login
    // -------------------------------------------------------------------------
    const stOff = await fetchWorkerProvisionStatus(epWithPhotos.entryId, provFetchOff);
    assert.equal(stOff.ok, false);
    if (!stOff.ok) {
      assert.equal(stOff.kind, "disabled");
      assert.equal(stOff.status, 404);
    }
    const postOff = await submitWorkerAccountProvision(
      epWithPhotos.entryId,
      {
        expected_entry_version: 1,
        reason: null,
        idempotency_key: "int-off-001",
      },
      provFetchOff,
    );
    assert.equal(postOff.ok, false);
    if (!postOff.ok) {
      assert.equal(postOff.kind, "disabled");
      assert.equal(postOff.status, 404);
    }
    const workerOffLogin = await createAuthLoginResponse(
      new Request("https://app.example/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://app.example",
          Host: "app.example",
        },
        body: JSON.stringify({
          email: CCCD_PHOTO,
          password: WORKER_INITIAL_PASSWORD,
          login_mode: "worker",
        }),
      }),
      { ...baseLoginDeps, workerPortalEnabled: false },
    );
    assert.equal(workerOffLogin.status, 403);
    assert.equal((await workerOffLogin.json()).code, "WORKER_PORTAL_DISABLED");

    const hrpOffLogin = await createAuthLoginResponse(
      new Request("https://app.example/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://app.example",
          Host: "app.example",
        },
        body: JSON.stringify({
          email: PROVISIONER.email,
          password: "HrpPass#Strong1",
          login_mode: "hrp",
        }),
      }),
      { ...baseLoginDeps, workerPortalEnabled: false },
    );
    assert.equal(hrpOffLogin.status, 200);
    assert.equal((await hrpOffLogin.json()).ok, true);

    // -------------------------------------------------------------------------
    // Case 1: Eligible entry WITH CCCD photos -> direct 1-click provision
    // -------------------------------------------------------------------------
    const stPhotoBefore = await fetchWorkerProvisionStatus(epWithPhotos.entryId, provFetch);
    assert.equal(stPhotoBefore.ok, true, `stPhotoBefore failed: ${JSON.stringify(stPhotoBefore)}`);
    if (stPhotoBefore.ok) {
      assert.equal(stPhotoBefore.data.ui_state, "NOT_CREATED");
      assert.equal(stPhotoBefore.data.cccd_valid, true);
      assert.equal(stPhotoBefore.data.can_provision, true);
      assert.equal(stPhotoBefore.data.cccd_masked, "********0111");
    }

    const resPhotoProvision = await submitWorkerAccountProvision(
      epWithPhotos.entryId,
      {
        expected_entry_version: 1,
        reason: null,
        idempotency_key: "int-photo-001",
      },
      provFetch,
    );
    assert.equal(resPhotoProvision.ok, true);
    if (resPhotoProvision.ok) {
      assert.equal(resPhotoProvision.data.mode, "PROVISION_AUTH");
      assert.equal(resPhotoProvision.data.cccd_masked, "********0111");
      assert.equal(resPhotoProvision.data.account_state, "ACTIVE");
      const jsonStr = JSON.stringify(resPhotoProvision.data);
      assert.equal(jsonStr.includes(CCCD_PHOTO), false);
      assert.equal(jsonStr.includes(WORKER_INITIAL_PASSWORD), false);
    }

    const ownerDirectory = await listWorkers(
      new Request("https://app.example/api/direct-entry/workers?scope=all"),
      "true",
      {
        resolveSession: () => sessionForUser(OWNER.auth),
        repository: createWorkerDirectoryRepository(createNamedServiceRpc(), true),
      },
    );
    assert.equal(ownerDirectory.status, 200);
    const { items } = await ownerDirectory.json();
    const linkedRow = items.find((row) => row.entry_id === epWithPhotos.entryId);
    assert.equal(linkedRow?.worker_account_state, "EXISTS");
    assert.equal(linkedRow?.can_reset_worker_password, true);
    assert.equal(linkedRow?.cccd_locked, true);
    const unlinkedRow = items.find((row) => row.entry_id === epSecondSameCccd.entryId);
    assert.equal(unlinkedRow?.worker_account_state, "EXISTS");
    assert.equal(unlinkedRow?.can_reset_worker_password, false);
    assert.equal(unlinkedRow?.cccd_locked, false);

    // -------------------------------------------------------------------------
    // Case 2: Eligible entry WITHOUT CCCD photos -> same operation succeeds
    // -------------------------------------------------------------------------
    const stNoPhotoBefore = await fetchWorkerProvisionStatus(epWithoutPhotos.entryId, provFetch);
    assert.equal(stNoPhotoBefore.ok, true);
    if (stNoPhotoBefore.ok) {
      assert.equal(stNoPhotoBefore.data.ui_state, "NOT_CREATED");
      assert.equal(stNoPhotoBefore.data.cccd_valid, true);
      assert.equal(stNoPhotoBefore.data.can_provision, true);
    }

    const resNoPhotoProvision = await submitWorkerAccountProvision(
      epWithoutPhotos.entryId,
      {
        expected_entry_version: 1,
        reason: null,
        idempotency_key: "int-nophoto-001",
      },
      provFetch,
    );
    assert.equal(resNoPhotoProvision.ok, true);
    if (resNoPhotoProvision.ok) {
      assert.equal(resNoPhotoProvision.data.mode, "PROVISION_AUTH");
      assert.equal(resNoPhotoProvision.data.cccd_masked, "********0222");
    }

    // -------------------------------------------------------------------------
    // Case 3: Unauthorized blocking (read-only viewer & outsider)
    // -------------------------------------------------------------------------
    const stViewerOwn = await fetchWorkerProvisionStatus(epViewerOwn.entryId, viewerFetch);
    assert.equal(stViewerOwn.ok, true);
    if (stViewerOwn.ok) {
      assert.equal(stViewerOwn.data.can_provision, false);
    }
    const postViewerBlocked = await submitWorkerAccountProvision(
      epViewerOwn.entryId,
      {
        expected_entry_version: 1,
        reason: null,
        idempotency_key: "int-viewer-forbidden",
      },
      viewerFetch,
    );
    assert.equal(postViewerBlocked.ok, false);
    if (!postViewerBlocked.ok) {
      assert.equal(postViewerBlocked.kind, "forbidden");
      assert.equal(postViewerBlocked.status, 403);
    }

    const getOutsiderBlocked = await fetchWorkerProvisionStatus(epWithPhotos.entryId, outsiderFetch);
    assert.equal(getOutsiderBlocked.ok, false);
    if (!getOutsiderBlocked.ok) {
      assert.equal(getOutsiderBlocked.kind, "forbidden");
      assert.equal(getOutsiderBlocked.status, 403);
    }

    // -------------------------------------------------------------------------
    // Case 4: Already-created (linked + unlinked 2nd episode), stale 409, missing CCCD
    // -------------------------------------------------------------------------
    const stAlreadyLinked = await fetchWorkerProvisionStatus(epWithPhotos.entryId, provFetch);
    assert.equal(stAlreadyLinked.ok, true);
    if (stAlreadyLinked.ok) {
      assert.equal(stAlreadyLinked.data.ui_state, "ALREADY_CREATED");
      assert.equal(stAlreadyLinked.data.entry_linked, true);
    }
    const duplicatePost = await submitWorkerAccountProvision(
      epWithPhotos.entryId,
      {
        expected_entry_version: 1,
        reason: null,
        idempotency_key: "int-dup-linked",
      },
      provFetch,
    );
    assert.equal(duplicatePost.ok, false);
    if (!duplicatePost.ok) {
      assert.equal(duplicatePost.kind, "already_provisioned");
      assert.equal(duplicatePost.status, 409);
    }

    // 2nd episode for same CCCD: ALREADY_CREATED with entry_linked=false -> stale 409 first -> then link
    const stSecondUnlinked = await fetchWorkerProvisionStatus(epSecondSameCccd.entryId, provFetch);
    assert.equal(stSecondUnlinked.ok, true);
    if (stSecondUnlinked.ok) {
      assert.equal(stSecondUnlinked.data.ui_state, "ALREADY_CREATED");
      assert.equal(stSecondUnlinked.data.entry_linked, false);
    }

    // Simulate concurrent edit bumping version to 2
    await setup.query(
      "update public.direct_entries set version = 2 where entry_id = $1::uuid",
      [epSecondSameCccd.entryId],
    );
    const stalePost = await submitWorkerAccountProvision(
      epSecondSameCccd.entryId,
      {
        expected_entry_version: 1,
        reason: null,
        idempotency_key: "int-stale-409",
      },
      provFetch,
    );
    assert.equal(stalePost.ok, false);
    if (!stalePost.ok) {
      assert.equal(stalePost.kind, "stale_profile");
      assert.equal(stalePost.status, 409);
      assert.equal(stalePost.current_version, 2);
    }

    // Retry with reloaded version=2 -> links 2nd episode as ALREADY_ACTIVE
    const linkSecond = await submitWorkerAccountProvision(
      epSecondSameCccd.entryId,
      {
        expected_entry_version: 2,
        reason: null,
        idempotency_key: "int-link-second-v2",
      },
      provFetch,
    );
    assert.equal(linkSecond.ok, true);
    if (linkSecond.ok) {
      assert.equal(linkSecond.data.mode, "ALREADY_ACTIVE");
    }

    // Missing CCCD status check
    const stMissingCccd = await fetchWorkerProvisionStatus(epMissingCccd.entryId, provFetch);
    assert.equal(stMissingCccd.ok, true);
    if (stMissingCccd.ok) {
      assert.equal(stMissingCccd.data.cccd_valid, false);
      assert.equal(stMissingCccd.data.ui_state, "NEEDS_RECONCILIATION");
      assert.ok(stMissingCccd.data.reconciliation_reasons.includes("MISSING_CCCD"));
    }

    // -------------------------------------------------------------------------
    // Case 5: Real worker login via createAuthLoginResponse + routing (flag ON)
    // -------------------------------------------------------------------------
    const loginDeps = {
      ...baseLoginDeps,
      workerPortalEnabled: true,
    };

    const { rows: [waPhotoRow] } = await setup.query(
      "select auth_subject::text from public.direct_entry_app_users where app_user_id = $1::uuid",
      [resPhotoProvision.data.app_user_id],
    );
    assert.ok(waPhotoRow?.auth_subject);
    const workerAuthEntry =
      [...authStore.values()].find(
        (r) => r.email.startsWith("nld_") && r.id === waPhotoRow.auth_subject,
      ) ?? null;
    assert.ok(workerAuthEntry);

    // SEC-08: Provisioning generates distinct strong random passwords (never static WORKER_INITIAL_PASSWORD)
    assert.equal(typeof workerAuthEntry.password, "string");
    assert.ok(workerAuthEntry.password.length >= 14);
    assert.notEqual(workerAuthEntry.password, WORKER_INITIAL_PASSWORD);
    assert.equal(
      JSON.stringify(resPhotoProvision.data).includes(workerAuthEntry.password),
      false,
    );

    const { rows: [waNoPhotoRowCheck] } = await setup.query(
      "select auth_subject::text from public.direct_entry_app_users where app_user_id = $1::uuid",
      [resNoPhotoProvision.data.app_user_id],
    );
    const workerNoPhotoAuthEntry =
      [...authStore.values()].find(
        (r) => r.email.startsWith("nld_") && r.id === waNoPhotoRowCheck?.auth_subject,
      ) ?? null;
    assert.ok(workerNoPhotoAuthEntry);
    assert.notEqual(workerNoPhotoAuthEntry.password, WORKER_INITIAL_PASSWORD);
    assert.notEqual(workerNoPhotoAuthEntry.password, workerAuthEntry.password);

    // Old static weak password must be rejected with 401
    const staticPwRes = await createAuthLoginResponse(
      new Request("https://app.example/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://app.example",
          Host: "app.example",
        },
        body: JSON.stringify({
          email: CCCD_PHOTO,
          password: WORKER_INITIAL_PASSWORD,
          login_mode: "worker",
        }),
      }),
      loginDeps,
    );
    assert.equal(staticPwRes.status, 401);

    const loginRes = await createAuthLoginResponse(
      new Request("https://app.example/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://app.example",
          Host: "app.example",
        },
        body: JSON.stringify({
          email: CCCD_PHOTO,
          password: workerAuthEntry.password,
          login_mode: "worker",
        }),
      }),
      loginDeps,
    );
    assert.equal(loginRes.status, 200);
    const loginJson = await loginRes.json();
    assert.equal(loginJson.ok, true);
    assert.equal(loginJson.actor.worker_account.cccd_masked, "********0111");
    assert.equal(loginJson.actor.worker_account.verified_episode_count, 2);
    assert.equal(
      resolvePostLoginDestination(loginJson, "/dashboard"),
      "/worker/profile",
    );

    // Cross-mode login mismatch fails closed (worker using HRP tab -> 403 AUTH_LOGIN_MODE_MISMATCH)
    const wrongModeRes = await createAuthLoginResponse(
      new Request("https://app.example/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://app.example",
          Host: "app.example",
        },
        body: JSON.stringify({
          email: workerAuthEntry.email,
          password: workerAuthEntry.password,
          login_mode: "hrp",
        }),
      }),
      loginDeps,
    );
    assert.equal(wrongModeRes.status, 403);

    // -------------------------------------------------------------------------
    // Case 6: Real Worker Portal read-only API reads via T1B client.ts
    // -------------------------------------------------------------------------
    const workerPhotoFetch = makeApiFetchForUser(waPhotoRow.auth_subject);

    const profileRes = await fetchWorkerPortalProfile(workerPhotoFetch);
    assert.equal(profileRes.ok, true);
    if (profileRes.ok) {
      assert.equal(profileRes.data.cccd_masked, "********0111");
      assert.equal(profileRes.data.verified_episode_count, 2);
      assert.equal(profileRes.data.account_state, "ACTIVE");
    }

    const episodesRes = await fetchWorkerPortalEpisodes({ page: 1, pageSize: 25 }, workerPhotoFetch);
    assert.equal(episodesRes.ok, true);
    if (episodesRes.ok) {
      assert.equal(episodesRes.data.total, 2);
      assert.equal(episodesRes.data.episodes.length, 2);
    }

    const ep1Detail = await fetchWorkerPortalEpisodeDetail(epWithPhotos.entryId, workerPhotoFetch);
    assert.equal(ep1Detail.ok, true);
    if (ep1Detail.ok) {
      assert.equal(ep1Detail.data.cccd_masked, "********0111");
      assert.equal(ep1Detail.data.employment_status, "OFF");
      assert.equal("payment" in ep1Detail.data, false);
      assert.equal("documents" in ep1Detail.data, false);
      assert.equal(JSON.stringify(ep1Detail.data).includes(CCCD_PHOTO), false);
    }

    const { rows: [waNoPhotoRow] } = await setup.query(
      "select auth_subject::text from public.direct_entry_app_users where app_user_id = $1::uuid",
      [resNoPhotoProvision.data.app_user_id],
    );
    assert.ok(waNoPhotoRow?.auth_subject);
    const workerNoPhotoFetch = makeApiFetchForUser(waNoPhotoRow.auth_subject);
    const epNoPhotoDetail = await fetchWorkerPortalEpisodeDetail(
      epWithoutPhotos.entryId,
      workerNoPhotoFetch,
    );
    assert.equal(epNoPhotoDetail.ok, true);
    if (epNoPhotoDetail.ok) {
      assert.equal(epNoPhotoDetail.data.cccd_masked, "********0222");
      assert.equal("payment" in epNoPhotoDetail.data, false);
      assert.equal("documents" in epNoPhotoDetail.data, false);
      assert.equal(JSON.stringify(epNoPhotoDetail.data).includes(CCCD_NO_PHOTO), false);
    }

    // Existing ACTIVE worker is also cleanly blocked on portal APIs & login when flag turns OFF
    const workerOffFetch = makeApiFetchForUser(waPhotoRow.auth_subject, "false");
    const profileOffRes = await fetchWorkerPortalProfile(workerOffFetch);
    assert.equal(profileOffRes.ok, false);
    if (!profileOffRes.ok) {
      assert.equal(profileOffRes.kind, "disabled");
      assert.equal(profileOffRes.status, 404);
    }
    const episodesOffRes = await fetchWorkerPortalEpisodes(undefined, workerOffFetch);
    assert.equal(episodesOffRes.ok, false);
    if (!episodesOffRes.ok) {
      assert.equal(episodesOffRes.kind, "disabled");
      assert.equal(episodesOffRes.status, 404);
    }
    const epDetailOffRes = await fetchWorkerPortalEpisodeDetail(epWithPhotos.entryId, workerOffFetch);
    assert.equal(epDetailOffRes.ok, false);
    if (!epDetailOffRes.ok) {
      assert.equal(epDetailOffRes.kind, "disabled");
      assert.equal(epDetailOffRes.status, 404);
    }
    const existingWorkerLoginOff = await createAuthLoginResponse(
      new Request("https://app.example/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://app.example",
          Host: "app.example",
        },
        body: JSON.stringify({
          email: CCCD_PHOTO,
          password: workerAuthEntry.password,
          login_mode: "worker",
        }),
      }),
      { ...baseLoginDeps, workerPortalEnabled: false },
    );
    assert.equal(existingWorkerLoginOff.status, 403);
    assert.equal((await existingWorkerLoginOff.json()).code, "WORKER_PORTAL_DISABLED");
  });
});
